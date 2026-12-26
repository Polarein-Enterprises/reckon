"""Stream The Public Jira Dataset v7 (Zenodo 15719919, CC BY 4.0) into one compact row per issue.

Every forecast field is replayed from the changelog AS OF t0 (first move into an in-progress status), never read from
the final `fields` (ML_PLAN 3.4.1). Post-hoc fields (review bounces, reopens, linked bugs, final points) are stored
separately with a `post_` prefix and are only ever used for the score, never as forecast inputs.

Output: data/issues/part-XXXXX.parquet (+ data/issues/_state.json for resume).
Usage:  python ml/02_extract.py data/raw/jira.zip [--limit N] [--workers 3]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from multiprocessing import Pool

import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from archive_reader import ENTRY, _entry_offset, iter_docs  # noqa: E402

OUT = "data/issues"
GOOD_RES = {"fixed", "done", "resolved", "complete", "completed", "implemented"}
CANCEL_RES = {"won't fix", "won't do", "duplicate", "invalid", "incomplete", "cannot reproduce", "not a problem",
              "abandoned", "obsolete", "rejected", "out of date", "auto closed", "not a bug", "workaround"}
NEW_NAMES = {"open", "to do", "todo", "backlog", "new", "reopened", "triage", "needs triage", "submitted"}
PROG_NAMES = {"in progress", "in development", "in review", "patch available", "code review", "review", "in qa",
              "testing", "in testing", "development", "coding in progress", "under review", "pull request sent"}
DONE_NAMES = {"resolved", "closed", "done", "complete", "completed", "fixed", "released"}
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
ACCEPT = re.compile(r"acceptance criteria|\bgiven\b.*\bwhen\b.*\bthen\b|definition of done|\bAC:", re.I | re.S)

FIELD_INFO = {}


def load_field_info(zip_path):
    import zlib
    with open(zip_path, "rb") as f:
        off, cs = _entry_offset(f, b"ThePublicJiraDataset/0. DataDefinition/jira_field_information.json")
        f.seek(off)
        fi = json.loads(zlib.decompressobj(-15).decompress(f.read(cs)))
    out = {}
    for repo, fs in fi.items():
        sp = [x for x in fs if str(x.get("name", "")).lower() in ("story points", "story point estimate")]
        out[repo] = {"sp_ids": [x["id"] for x in sp], "sp_names": sorted({x["name"] for x in sp})}
    return out


def ts(s):
    if not s:
        return None
    try:
        return pd.Timestamp(s).tz_convert("UTC").tz_localize(None)
    except Exception:
        try:
            return pd.Timestamp(s)
        except Exception:
            return None


def mask(v):
    if v is None:
        return None
    m = UUID.findall(str(v))
    return m[-1] if m else str(v)


def num(v):
    try:
        x = float(v)
        return x if x == x else None
    except (TypeError, ValueError):
        return None


def value_at(changes, t0, current):
    """Replay one field: value at time t0 from a sorted list of (ts, from, to); `current` if never changed."""
    if not changes:
        return current
    if t0 is None:
        return current
    before = [c for c in changes if c[0] <= t0]
    if before:
        return before[-1][2]
    return changes[0][1]


def process(args):
    repo, raw = args
    import bson
    try:
        d = bson.decode(raw)
    except Exception:
        return None
    f = d.get("fields") or {}
    it = f.get("issuetype") or {}
    st = f.get("status") or {}
    cat_now = ((st.get("statusCategory") or {}).get("key") or "").lower()
    created = ts(f.get("created"))
    hist = ((d.get("changelog") or {}).get("histories")) or []
    ch_total = (d.get("changelog") or {}).get("total")
    ev = []
    for h in hist:
        t = ts(h.get("created"))
        for i in h.get("items") or []:
            ev.append((t, (i.get("field") or "").lower(), i.get("fromString"), i.get("toString"), i.get("from"), i.get("to")))
    ev = [e for e in ev if e[0] is not None]
    ev.sort(key=lambda e: e[0])
    by = {}
    for e in ev:
        by.setdefault(e[1], []).append(e)

    sp_names = [n.lower() for n in FIELD_INFO.get(repo, {}).get("sp_names", [])]
    sp_ids = FIELD_INFO.get(repo, {}).get("sp_ids", [])

    # statuses: (time, from_name, to_name)
    st_ev = [(e[0], (e[2] or "").lower(), (e[3] or "").lower()) for e in by.get("status", [])]
    return dict(repo=repo, key=d.get("key"), project=(f.get("project") or {}).get("key"),
                issuetype=it.get("name"), subtask=bool(it.get("subtask")), created=created,
                resolutiondate=ts(f.get("resolutiondate")), resolution=((f.get("resolution") or {}).get("name") or ""),
                status_now=(st.get("name") or "").lower(), cat_now=cat_now,
                status_events=json.dumps([(str(a), b, c) for a, b, c in st_ev]),
                assignee_events=json.dumps([(str(e[0]), mask(e[4] or e[2]), mask(e[5] or e[3])) for e in by.get("assignee", [])]),
                assignee_now=mask((f.get("assignee") or {}).get("key") or (f.get("assignee") or {}).get("name")),
                reporter=mask((f.get("reporter") or {}).get("key") or (f.get("reporter") or {}).get("name")),
                points_events=json.dumps([(str(e[0]), e[2], e[3]) for n in sp_names for e in by.get(n, [])]),
                points_now=next((num(f.get(i)) for i in sp_ids if num(f.get(i)) is not None), None),
                priority_events=json.dumps([(str(e[0]), e[2], e[3]) for e in by.get("priority", [])]),
                priority_now=(f.get("priority") or {}).get("name"),
                est_events=json.dumps([(str(e[0]), e[4], e[5]) for e in by.get("timeoriginalestimate", [])]),
                est_now=num(f.get("timeoriginalestimate")),
                due_events=json.dumps([(str(e[0]), e[4], e[5]) for e in by.get("duedate", [])]),
                due_now=f.get("duedate"),
                link_events=json.dumps([(str(e[0]), e[2], e[3]) for e in by.get("link", [])]),
                links_now=json.dumps([[(l.get("type") or {}).get("name"),
                                       ((l.get("inwardIssue") or l.get("outwardIssue") or {}).get("fields") or {}).get("issuetype", {}).get("name"),
                                       "in" if l.get("inwardIssue") else "out"] for l in (f.get("issuelinks") or [])]),
                fixver_events=json.dumps([(str(e[0]), e[2], e[3]) for e in by.get("fix version", [])]),
                fixversions=json.dumps([[v.get("name"), v.get("releaseDate"), v.get("released")] for v in (f.get("fixVersions") or [])]),
                labels_first=json.dumps([(str(e[0]), e[2]) for e in by.get("labels", [])[:1]]),
                n_labels_now=len(f.get("labels") or []),
                component_first=json.dumps([(str(e[0]), e[2]) for e in by.get("component", [])[:1]]),
                n_components_now=len(f.get("components") or []),
                components_now=json.dumps([c.get("name") for c in (f.get("components") or [])][:3]),
                summary_len=len((f.get("summary") or "").split()),
                desc_events=json.dumps([(str(e[0]), len(e[2] or ""), bool(ACCEPT.search(e[2] or ""))) for e in by.get("description", [])[:1]]),
                desc_len_now=len(f.get("description") or ""),
                accept_now=bool(ACCEPT.search(f.get("description") or "")),
                comment_times=json.dumps([str(ts(c.get("created"))) for c in (f.get("comments") or (f.get("comment") or {}).get("comments") or [])]),
                n_hist=len(hist), hist_total=ch_total)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("zip")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--part", type=int, default=100_000)
    a = ap.parse_args()
    global FIELD_INFO
    FIELD_INFO = load_field_info(a.zip)
    os.makedirs(OUT, exist_ok=True)
    state_p = os.path.join(OUT, "_state.json")
    state = json.load(open(state_p)) if os.path.exists(state_p) else {"done_docs": 0, "parts": 0}
    skip = state["done_docs"]
    print(f"resume: skipping {skip} docs, {state['parts']} parts written", flush=True)
    t_start = time.time()
    gen = iter_docs(a.zip)
    seen = 0

    def feed():
        nonlocal seen
        for ns, raw, prog in gen:
            seen += 1
            if seen <= skip:
                continue
            feed.prog = prog
            yield ns, raw
            if a.limit and seen >= a.limit:
                return
    feed.prog = 0.0

    rows = []
    n_res = 0
    with Pool(a.workers, initializer=_init, initargs=(FIELD_INFO,)) as pool:
        for r in pool.imap(process, feed(), chunksize=256):
            n_res += 1
            if r is not None:
                rows.append(r)
            if len(rows) >= a.part:
                _flush(rows, state, state_p, skip + n_res)
                print(f"{state['done_docs']} docs, {feed.prog:.1%} of stream, {time.time() - t_start:.0f}s", flush=True)
                rows = []
    if rows:
        _flush(rows, state, state_p, skip + n_res)
    state["complete"] = not a.limit
    json.dump(state, open(state_p, "w"))
    print("done", state, f"{time.time() - t_start:.0f}s", flush=True)


def _init(fi):
    global FIELD_INFO
    FIELD_INFO = fi


def _flush(rows, state, state_p, done_docs):
    df = pd.DataFrame(rows)
    df.to_parquet(os.path.join(OUT, f"part-{state['parts']:05d}.parquet"), index=False)
    state["parts"] += 1
    state["done_docs"] = done_docs
    json.dump(state, open(state_p, "w"))


if __name__ == "__main__":
    main()
