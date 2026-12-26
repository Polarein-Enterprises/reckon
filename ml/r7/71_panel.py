"""Round 9: forecast days on the calendar, inputs from the list as it stood that day, outcome with censoring (REAL labels).
Rules: ml/r7/PREREG.md, "Round 9". Output (gitignored): data/r9_panel.parquet."""
from __future__ import annotations

import json
import os
import re
from multiprocessing import Pool

import numpy as np
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FAR = 10 ** 6
DUMP = (pd.Timestamp("2022-01-05") - pd.Timestamp("1970-01-01")).days
STEP, STILL, ALIVE, MIN_TASKS = 28, 20, 60, 3
PRIOR = json.load(open(os.path.join(ROOT, "packages", "metrics", "src", "learned", "models.json")))["finish_date"]
GM, SHRINK = PRIOR["pace_prior_log"], PRIOR["pace_shrink"]
# lists that are no project: work waits there for a real release
CATCHALL = re.compile(r"backlog|future|unscheduled|unassigned|\bnone\b|\bn/?a\b|\btbd\b|\bnext\b|someday|icebox|wish|pending|\blater\b|not applicable|^any$|^all$|to be |unplanned|parking|triage|\bmaster\b|\btrunk\b|\bcurrent\b", re.I)


def wd(d):
    """Ordinal of the last working day on or before day d (Mon-Fri)."""
    d = np.clip(np.asarray(d, np.int64), -40000, 60000)
    return np.busday_count(np.datetime64("1970-01-01"), (d + 1).astype("datetime64[D]")) - 1


def ends(lo, hi):
    """Maximal stretches [from, to) with at least one open task."""
    o = np.argsort(lo)
    out = []
    for a, b in zip(lo[o], hi[o]):
        if out and a <= out[-1][1]:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def release(args):
    rid, ws, fv, rel, g = args
    created, start, done, isd, lo, hi = g
    op = ~isd
    if len(created) < MIN_TASKS or not op.any():
        return []
    # finish days: no open task on the list for STILL working days; a stretch the data ends too early to judge is censored
    S = ends(lo[op], hi[op])
    fin = [b for i, (a, b) in enumerate(S) if b < DUMP and (wd(S[i + 1][0]) if i + 1 < len(S) else wd(DUMP)) - wd(b) >= STILL]
    a0 = int(lo.min())
    signs = np.unique(np.concatenate([lo, np.where(start < FAR, start, a0), hi[hi < FAR]]))
    rows = []
    rnd = (rid * 2654435761) % STEP
    first = a0 + 1 + (rnd - a0 - 1) % STEP
    for a in range(max(first, 15000), DUMP, STEP):  # a = as_of (end of that day), from early 2011
        a = a + (0 if (a + 3) % 7 < 5 else 2)
        if a >= DUMP or (rel == rel and a >= rel):
            break
        now = (lo <= a) & (a < hi)
        o, d = now & op, now & isd
        no, nd = int(o.sum()), int(d.sum())
        if no < 1 or no + nd < MIN_TASKS:
            continue
        st = o & (start <= a)
        ns = int(st.sum())
        w = int(wd(a))
        last_sign = signs[np.searchsorted(signs, a, side="right") - 1]
        alive = w - int(wd(last_sign)) <= ALIVE
        if (nd == 0 and ns == 0) or not alive:
            continue
        f = next((x for x in fin if x > a), None)
        r = rel if rel == rel else None
        e = min([x for x in (f, r) if x is not None], default=None)
        ev = e is not None and e <= DUMP
        e = e if ev else DUMP
        dw = w - wd(done[d])
        fc = int(created[now].min())
        fs = start[now & (start <= a)]
        begun = min(fc, int(fs.min()) if len(fs) else fc, int(done[d].min()) if nd else fc)
        age = w - int(wd(begun))
        cy = np.log(np.maximum(1, wd(done[d]) - wd(np.minimum(start[d], done[d]))))[start[d] <= done[d]] if nd else np.zeros(0)
        h = np.bincount(dw[dw < 60].astype(int), minlength=60)[::-1] if nd else np.zeros(60, int)
        x = dict(rid=rid, ws=ws, fv=fv, a=a, end=int(e), event=ev, by_release=bool(ev and r is not None and e == r and f != r),
                 T=max(0, int(wd(e)) - w - 1), done=nd, open=no, started=ns, age=age, quiet=int(dw.min()) if nd else age,
                 oldest=w - int(wd(start[st].min())) if ns else 0, sum_log_started=float(np.log1p(w + 1 - wd(start[st])).sum()) if ns else 0.0,
                 vpace=(cy.sum() + SHRINK * GM) / (len(cy) + SHRINK), scope84=int((now & (created > a - 84)).sum()), first_start=int(fs.min()) if len(fs) else a, hist=h.astype(np.int16).tolist(),
                 last_life=int(signs[-1]))
        for t in (20, 60):
            x[f"s{t}"] = float(np.exp(-dw / t).sum())
            x[f"c{t}"] = float(np.exp(-np.maximum(0, w - wd(created[now])) / t).sum())
            x[f"n{t}"] = float((1 - np.exp(-(age + 1) / t)) / (1 - np.exp(-1 / t)))
        rows.append(x)
    return rows


def main():
    x = pd.read_parquet(os.path.join(ROOT, "data", "r9_rows.parquet"))
    r = pd.read_parquet(os.path.join(ROOT, "data", "r9_releases.parquet")).set_index("rid")
    r["n"] = x.groupby("rid").size()
    catch = r.fv.str.contains(CATCHALL)
    use = r[~catch & (r.n >= MIN_TASKS)]
    counts = dict(releases=len(r), catch_all=int(catch.sum()), too_small=int((~catch & (r.n < MIN_TASKS)).sum()), used=len(use))
    x = x[x.rid.isin(use.index)]
    cols = ["created", "start", "done", "is_done", "lo", "hi"]
    ix = np.flatnonzero(np.diff(x.rid.to_numpy(), prepend=-1))
    ed = np.append(ix[1:], len(x))
    arr = [x[c].to_numpy() for c in cols]
    ids = x.rid.to_numpy()[ix]
    jobs = ((int(i), use.ws[i], use.fv[i], float(use.released[i]), [c[a:b] for c in arr]) for i, a, b in zip(ids, ix, ed))
    with Pool(4) as p:
        rows = [y for z in p.imap_unordered(release, jobs, chunksize=200) for y in z]
    P = pd.DataFrame(rows).sort_values(["a", "rid"]).reset_index(drop=True)
    P["year"] = (pd.Timestamp("1970-01-01") + pd.to_timedelta(P.a, unit="D")).dt.year
    P.to_parquet(os.path.join(ROOT, "data", "r9_panel.parquet"), index=False)
    print(counts, "rows", len(P), "releases", P.rid.nunique(), "workspaces", P.ws.nunique())
    print(P.groupby("year").agg(rows=("rid", "size"), releases=("rid", "nunique"), ws=("ws", "nunique"), finished=("event", "mean"), by_release=("by_release", "mean"), open=("open", "median"), done=("done", "median"), Tmed=("T", "median")).round(2).to_string())


if __name__ == "__main__":
    main()
