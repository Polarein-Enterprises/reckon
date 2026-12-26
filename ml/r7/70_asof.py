"""Round 9: Jira releases as they stood on each day (REAL labels, The Public Jira Dataset v7, CC BY 4.0).
Rules: ml/r7/PREREG.md, "Round 9". Every non-subtask issue is replayed from the changelog: when it was in the release, open, started, done.
Unlike data/tasks.parquet nothing is filtered: tasks never started, unassigned or moved away later were on the list too.

Output (gitignored): data/r9_rows.parquet, one row per issue x stay in a release x open or done spell, days since 1970 (UTC), end exclusive;
data/r9_releases.parquet, one row per release with the published release day (NaN when not released)."""
from __future__ import annotations

import collections
import glob
import importlib.util
import json
import os
from multiprocessing import Pool

import numpy as np
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_s = importlib.util.spec_from_file_location("ft4", os.path.join(ROOT, "ml", "04_features.py"))
FT = importlib.util.module_from_spec(_s)
_s.loader.exec_module(FT)
FAR = 10 ** 6
COLS = ["repo", "project", "created", "resolutiondate", "resolution", "status_now", "cat_now", "status_events", "fixver_events", "fixversions", "subtask"]
EPOCH = pd.Timestamp("1970-01-01")


def day(t) -> int:
    return (pd.Timestamp(t) - EPOCH).days


def part_status(f):
    t = pd.read_parquet(f, columns=["repo", "status_now", "cat_now"])
    return t.groupby(["repo", "status_now", "cat_now"]).size().reset_index(name="n")


def renames(f):
    """Pairs (version name in the history but nowhere now, version name now but not in the history) of one issue: a renamed version."""
    t = pd.read_parquet(f, columns=["repo", "project", "fixver_events", "fixversions", "subtask"])
    t = t[(t.fixver_events.str.len() > 2) & (t.fixversions.str.len() > 2)]
    c = collections.Counter()
    for r in t.itertuples(index=False):
        ev = json.loads(r.fixver_events)
        now = [x[0] for x in json.loads(r.fixversions)]
        left, un = unmatched(ev, now)
        if len(left) == 1 and len(un) == 1:
            c[(f"{r.repo}/{r.project}", left[0], un[0])] += 1
    return c


def unmatched(ev, now):
    net = collections.Counter()
    for _, a, b in ev:
        net[b] += bool(b)
        net[a] -= bool(a)
    return [v for v, n in net.items() if v and n > 0 and v not in now], [v for v in now if net[v] <= 0]


def stays(ev, now, created, m):
    """{version: [(from, to)]} from the changelog and the versions now; `m` renames old names to today's."""
    ev = [(day(t), m.get(a, a) if a else None, m.get(b, b) if b else None) for t, a, b in ev]
    names = set(now) | {x for _, a, b in ev for x in (a, b) if x}
    out = {}
    for v in names:
        mine = [(t, "in" if b == v else "out") for t, a, b in ev if (a == v) != (b == v)]
        inside = bool(mine and mine[0][1] == "out") or (not mine and v in now)
        since, spans = created, []
        for t, k in mine:
            if k == "out" and inside:
                spans.append((since, t))
                inside = False
            elif k == "in" and not inside:
                since, inside = t, True
        if inside:
            spans.append((since, FAR if v in now else since))  # in by the history, not there now: a name we cannot follow
        spans = [(a, b) for a, b in spans if b > a]
        if spans:
            out[v] = spans
    return out


def work(args):
    f, smap, ren = args
    t = pd.read_parquet(f, columns=COLS)
    t = t[~t.subtask & ((t.fixver_events.str.len() > 2) | (t.fixversions.str.len() > 2))]
    rows, rel = [], collections.Counter()
    for i, r in enumerate(t.itertuples(index=False)):
        ws = f"{r.repo}/{r.project}"
        now_all = json.loads(r.fixversions)
        now = [x[0] for x in now_all]
        for n, d, done in now_all:
            rel[(ws, n, d if done else None)] += 1
        created = day(r.created)
        inn = stays(json.loads(r.fixver_events), now, created, ren.get(ws, {}))
        if not inn:
            continue
        st = json.loads(r.status_events)
        seq = [(created, FT.cat_of(smap, r.repo, st[0][1]) if st else r.cat_now)] + [(day(a), FT.cat_of(smap, r.repo, b)) for a, _, b in st]
        if not st and r.cat_now == "done":
            seq = [(created, "new"), (day(r.resolutiondate) if pd.notna(r.resolutiondate) else created, "done")]
        start = next((d for d, c in seq if c == "indeterminate"), None)
        spells = []  # (from, done?)
        for d, c in seq:
            k = c == "done"
            if not spells or spells[-1][1] != k:
                spells.append((d, k))
        res = (r.resolution or "").lower()
        cancelled = r.cat_now == "done" and res not in FT.GOOD_RES
        for v, spans in inn.items():
            for j, (d, k) in enumerate(spells):
                e = spells[j + 1][0] if j + 1 < len(spells) else FAR
                if k and cancelled and e == FAR:
                    continue  # a cancelled task leaves the list
                for a, b in spans:
                    lo, hi = max(a, d), min(b, e)
                    if hi > lo:
                        rows.append((ws, v, f"{os.path.basename(f)[5:10]}-{i}", created, start if start is not None else FAR, d if k else FAR, k, lo, hi))
    return pd.DataFrame(rows, columns=["ws", "fv", "issue", "created", "start", "done", "is_done", "lo", "hi"]), rel


def main():
    fs = sorted(glob.glob(os.path.join(ROOT, "data", "issues", "part-*.parquet")))
    with Pool(4) as p:
        s = pd.concat(p.map(part_status, fs)).groupby(["repo", "status_now", "cat_now"]).n.sum().reset_index().sort_values("n")
        smap = {(r.repo, r.status_now): r.cat_now for r in s.itertuples()}
        cnt = sum(p.map(renames, fs), collections.Counter())
        old = collections.Counter()
        for (ws, a, _), n in cnt.items():
            old[(ws, a)] += n
        ren = collections.defaultdict(dict)
        for (ws, a, b), n in cnt.items():
            if n >= 2 and 2 * n > old[(ws, a)]:
                ren[ws][a] = b
        got = p.map(work, [(f, smap, dict(ren)) for f in fs], chunksize=1)
    x = pd.concat([g[0] for g in got], ignore_index=True)
    rel = sum((g[1] for g in got), collections.Counter())
    rr = pd.DataFrame([(a, b, d, n) for (a, b, d), n in rel.items()], columns=["ws", "fv", "released", "n"]).sort_values("n").drop_duplicates(["ws", "fv"], keep="last")
    rr["released"] = [np.nan if d is None else day(d) for d in rr.released]
    x["rid"] = x.groupby(["ws", "fv"]).ngroup()
    x.sort_values(["rid", "lo"]).to_parquet(os.path.join(ROOT, "data", "r9_rows.parquet"), index=False)
    x.drop_duplicates("rid")[["rid", "ws", "fv"]].merge(rr[["ws", "fv", "released"]], on=["ws", "fv"], how="left").to_parquet(os.path.join(ROOT, "data", "r9_releases.parquet"), index=False)
    print("rows", len(x), "issues", x.issue.nunique(), "releases", x.rid.nunique(), "workspaces", x.ws.nunique(), "renamed versions", sum(map(len, ren.values())))


if __name__ == "__main__":
    main()
