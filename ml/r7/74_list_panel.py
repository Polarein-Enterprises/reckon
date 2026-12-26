"""Round 10: when is the work now on the list done? Two outcomes per forecast day of data/r9_panel.parquet (REAL labels, The Public Jira Dataset v7).
Rules: ml/r7/PREREG.md, "Round 10". Output (gitignored): data/r10_panel.parquet = the round 9 rows and inputs plus
  list_end / list_event: first day on which none of the tasks open that day is open on the list any more (closed, or taken off the list);
  work_end / work_event: first day on which tasks closed since (any task of the list, each counted once) + open tasks taken off the list >= tasks open that day.
s40, n40: the decayed finish count of round 9 with 40 working days; f40, f60: the same counting days with a finish, not tasks.
Tasks added later never delay either; publication ends neither. Not reached by the dump = right-censored that day, abandoned releases too."""
from __future__ import annotations

import importlib.util
import os
from multiprocessing import Pool

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("f71", os.path.join(HERE, "71_panel.py"))
B = importlib.util.module_from_spec(_s)
_s.loader.exec_module(B)
FAR, DUMP, wd = B.FAR, B.DUMP, B.wd


def release(args):
    ix, days, (issue, done, isd, lo, hi) = args
    op = ~isd
    # a closing: a done spell that begins on the list (not a task added when already done)
    ci, cd = issue[isd & (lo == done)], lo[isd & (lo == done)]
    closed_at = set(zip(ci.tolist(), cd.tolist()))
    out = []
    for i, a in zip(ix, days):
        now = (lo <= a) & (a < hi)
        o, d = now & op, now & isd
        mine = issue[o]
        # list: the open spells of exactly these tasks, merged from today on
        m = op & np.isin(issue, mine) & (hi > a)
        e = a + 1
        for l, h in sorted(zip(lo[m].tolist(), hi[m].tolist())):
            if l > e:
                break
            e = max(e, h)
        # work: first closing of each task not done today, or an open task leaving the list without one
        c = {}
        k = (cd > a) & ~np.isin(ci, issue[d])
        for t, x in zip(ci[k].tolist(), cd[k].tolist()):
            c[t] = min(x, c.get(t, FAR))
        for t, h in zip(mine.tolist(), hi[o].tolist()):
            if h < FAR and (t, h) not in closed_at:
                c[t] = min(h, c.get(t, FAR))
        v = sorted(c.values())
        n = int(o.sum())
        w = v[n - 1] if len(v) >= n else FAR
        dw = wd(a) - wd(done[d])
        out.append((i, min(e, DUMP), e < DUMP, min(w, DUMP), w < DUMP, float(np.exp(-dw / 40).sum()), float(np.exp(-np.unique(dw) / 40).sum()), float(np.exp(-np.unique(dw) / 60).sum())))
    return out


def main():
    P = pd.read_parquet(os.path.join(B.ROOT, "data", "r9_panel.parquet"))
    x = pd.read_parquet(os.path.join(B.ROOT, "data", "r9_rows.parquet"))
    x = x[x.rid.isin(P.rid.unique())]
    x["issue"] = pd.factorize(x.issue)[0]
    ix = np.flatnonzero(np.diff(x.rid.to_numpy(), prepend=-1))
    ed = np.append(ix[1:], len(x))
    arr = [x[c].to_numpy() for c in ("issue", "done", "is_done", "lo", "hi")]
    where = {int(r): (a, b) for r, a, b in zip(x.rid.to_numpy()[ix], ix, ed)}
    jobs = ((g.index.to_numpy(), g.a.to_numpy(), [c[slice(*where[int(r)])] for c in arr]) for r, g in P.groupby("rid"))
    with Pool(3) as p:
        rows = [y for z in p.imap_unordered(release, jobs, chunksize=100) for y in z]
    L = pd.DataFrame(rows, columns=["i", "list_end", "list_event", "work_end", "work_event", "s40", "f40", "f60"]).set_index("i").sort_index()
    P = P.join(L)
    P["n40"] = (1 - np.exp(-(P.age + 1) / 40)) / (1 - np.exp(-1 / 40))
    w = wd(P.a)
    for k in ("list", "work"):
        P[f"{k}_T"] = np.maximum(0, wd(P[f"{k}_end"]) - w - 1)
    P.to_parquet(os.path.join(B.ROOT, "data", "r10_panel.parquet"), index=False)
    print("rows", len(P), "work later than list:", int((P.work_end > P.list_end).sum()))


if __name__ == "__main__":
    main()
