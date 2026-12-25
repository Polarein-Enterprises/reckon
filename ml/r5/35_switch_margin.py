"""Round 5: the track-record switch with a clear-evidence margin (follows 34_switch.py, which failed its Jira test).

34_switch.py switched on any lower error, so on Jira it switched for 41% of tasks on noise (20 heavy-tailed errors)
and lost 0.22 working days of MAE (CI upper end +0.55 > +0.25). The fix decided BEFORE looking at the test below: switch
only when the size-class sample's mean absolute P50 error over the last 20 tasks is at most HALF the learned model's
(and N >= 10, W = 20 as before). Nothing else changes.

Pre-registered tests:
  Jira guard: tasks started 2021-07-01..09-30 in the workspaces that WERE fitted (seen), model refitted on data before
     2021-07-01 (production recipe). No round has scored this window for these workspaces. The unseen workspaces of
     the same window were used by 34_switch.py, so they are reported only as a check.
  Notion: as 34_switch.py (the rule changed, the data did not).
  Ship if the Jira-guard MAE difference (switch - production) has a 90% workspace-cluster CI with upper end below
  +0.25 working days, the Notion MAE difference CI is below 0, and Jira-guard P85 coverage (finished + open half) is
  not further from 0.85 than production's by more than 0.02.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_s = importlib.util.spec_from_file_location("sw", os.path.join(ROOT, "ml", "r5", "34_switch.py"))
S = importlib.util.module_from_spec(_s)
_s.loader.exec_module(S)
L = S.L
RATIO = 0.5


def switch(target, hist, l50, l85, e50, e85):
    out50, out85 = l50.copy(), l85.copy()
    use = np.zeros(len(target), bool)
    hist = hist[hist.e50.notna()].sort_values("done")
    by = {w: (g.done.to_numpy(), np.abs(g.l50.to_numpy() - g.y.to_numpy()), np.abs(g.e50.to_numpy() - g.y.to_numpy()))
          for w, g in hist.groupby("ws")}
    for i, (w, t0) in enumerate(zip(target.ws.to_numpy(), target.t0.to_numpy())):
        if w not in by or np.isnan(e50[i]):
            continue
        done, el, ee = by[w]
        j = np.searchsorted(done, t0, "left")
        a = max(0, j - S.W)
        if j - a >= S.N and ee[a:j].mean() <= RATIO * el[a:j].mean():
            out50[i], out85[i], use[i] = e50[i], max(e50[i], e85[i]), True
    return out50, out85, use


def jira(seen):
    df = L.relabel(C.load())
    base = df[~df.unseen_r2]
    m = L.fit(base, S.Q3[0], False)
    part = (~df.unseen_r2) if seen else df.unseen_r2
    pool = df[part & (df.t0 >= S.Q3[0] - pd.Timedelta(days=400)) & (df.t0 < S.Q3[1])].copy()
    q = m.predict(pool)
    pool["l50"] = L.engine_p(q[0.5], False)
    pool["l85"] = L.engine_p(q[0.85] + L.OFF_OLD, False)
    pool["e50"], pool["e85"] = S.empirical(df, pool)
    pool["y"] = pool.cycle_wd
    hist = pool[pool.event & (pool.done < S.Q3[1] + pd.Timedelta(days=400))].copy()
    tgt = pool[pool.t0 >= S.Q3[0]].copy()
    s50, s85, use = switch(tgt, hist, tgt.l50.to_numpy(), tgt.l85.to_numpy(), tgt.e50.to_numpy(), tgt.e85.to_numpy())
    sp, ae_p = L.score(tgt, tgt.l50.to_numpy(), tgt.l85.to_numpy())
    ss, ae_s = L.score(tgt, s50, s85)
    ws = tgt.ws.to_numpy()[tgt.event.to_numpy()]
    return dict(production=sp, switch=ss, share_switched=float(use.mean()), ci_MAE=C.cluster_boot_diff(pd.Series(ws), ae_s, ae_p),
                n=int(len(tgt)), n_fin=int(tgt.event.sum()), n_ws=int(tgt.ws.nunique()))


def main():
    S.switch = switch  # notion() calls S.switch
    res = dict(jira_guard_2021q3_seen=jira(True), check_2021q3_unseen=jira(False), notion=S.notion(), ratio=RATIO)
    j, n = res["jira_guard_2021q3_seen"], res["notion"]
    res["ship"] = bool(j["ci_MAE"][1] < 0.25 and n["ci_MAE"][1] < 0 and
                       abs(j["switch"]["cov85_all"] - 0.85) <= abs(j["production"]["cov85_all"] - 0.85) + 0.02)
    print(json.dumps(res, indent=1))
    json.dump(res, open(os.path.join(S.OUT, "r5_switch_margin.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
