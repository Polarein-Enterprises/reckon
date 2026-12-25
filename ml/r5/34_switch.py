"""Round 5: let each workspace's own track record choose between the learned model and its own recent history.

Why. On Polarein's Notion tasks the size-class sample of 19.2 (the workspace's own recent cycle times) was far closer
than the Jira-trained model (31_notion.py: P50 error 0.24 vs 2.10 working days), while on Jira the learned model is
better (round 4). Neither suits every team. Reckon can see which one has been right for THIS workspace: for each task
the workspace finished, both forecasts as they stood on its start day can be recomputed and compared with what happened.

Rule ("track-record switch"), fixed in advance with no tuning:
  For a task starting on day t0: take the workspace's last W = 20 tasks finished before t0 for which both methods had
  an answer on their own start day. If there are at least N = 10 of them and the size-class sample's mean absolute
  P50 error over them is lower than the learned model's, use the size-class sample's P50 and P85 for this task (when
  it has an answer for it); otherwise the learned model.

Pre-registered tests (before any number for this rule was computed):
  Jira: tasks started 2021-07-01..09-30 in workspaces never fitted (no earlier round scored this window), model refitted
     on data before 2021-07-01 with the production recipe, everything in engine units.
  Notion: Polarein's 9 task databases, replayed day by day (31_notion.py rows).
  Ship if the Jira MAE difference (switch - production) has a 90% workspace-cluster CI with upper end below +0.25 working
  days, the Notion MAE difference has a 90% CI (resampling start days) below 0, and Jira P85 coverage (finished + open
  half) is not further from 0.85 than production's by more than 0.02.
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
_s = importlib.util.spec_from_file_location("lab", os.path.join(ROOT, "ml", "r5", "32_label.py"))
L = importlib.util.module_from_spec(_s)
_s.loader.exec_module(L)
R = L.R
OUT = L.OUT
W, N = 20, 10
LOOKBACK = pd.Timedelta(days=180)
MIN_CLASS = 5
Q3 = (pd.Timestamp("2021-07-01"), pd.Timestamp("2021-10-01"))


def type1(sorted_x, p):
    """quantile_type1 of the engine: the ceil(p n)-th smallest value."""
    n = len(sorted_x)
    return sorted_x[max(0, int(np.ceil(p * n - 1e-12)) - 1)]


def empirical(df, rows):
    """19.2 size-class sample on each row's start date: same workspace and class, finished in the 180 days up to the
    start date, at least 5; engine units (working days in [start, finish])."""
    d = df[df.event].sort_values("done")
    g = {k: (v.done.dt.normalize().to_numpy(), v.cycle_wd.to_numpy(float)) for k, v in d.groupby(["ws", "size_class"])}
    p50, p85 = np.full(len(rows), np.nan), np.full(len(rows), np.nan)
    for i, (w, c, t0) in enumerate(zip(rows.ws.to_numpy(), rows.size_class.to_numpy(), rows.t0.dt.normalize().to_numpy())):
        if (w, c) not in g:
            continue
        done, y = g[(w, c)]
        lo, hi = np.searchsorted(done, t0 - LOOKBACK.to_timedelta64(), "left"), np.searchsorted(done, t0, "right")
        s = np.sort(y[lo:hi])
        if len(s) >= MIN_CLASS:
            p50[i], p85[i] = type1(s, 0.5), type1(s, 0.85)
    return p50, p85


def switch(target, hist, l50, l85, e50, e85):
    """target/hist: frames with ws, t0, done, y and the four forecasts. Returns the switch's P50, P85 and use flag."""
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
        if j - max(0, j - W) >= N and ee[max(0, j - W):j].mean() < el[max(0, j - W):j].mean():
            out50[i], out85[i], use[i] = e50[i], max(e50[i], e85[i]), True
    return out50, out85, use


def jira():
    df = L.relabel(C.load())
    base = df[~df.unseen_r2]
    m = L.fit(base, Q3[0], False)
    pool = df[df.unseen_r2 & (df.t0 >= Q3[0] - pd.Timedelta(days=400)) & (df.t0 < Q3[1])].copy()
    q = m.predict(pool)
    pool["l50"] = L.engine_p(q[0.5], False)
    pool["l85"] = L.engine_p(q[0.85] + L.OFF_OLD, False)
    pool["e50"], pool["e85"] = empirical(df, pool)
    pool["y"] = pool.cycle_wd
    hist = pool[pool.event].copy()
    tgt = pool[(pool.t0 >= Q3[0])].copy()
    s50, s85, use = switch(tgt, hist, tgt.l50.to_numpy(), tgt.l85.to_numpy(), tgt.e50.to_numpy(), tgt.e85.to_numpy())
    sp, ae_p = L.score(tgt, tgt.l50.to_numpy(), tgt.l85.to_numpy())
    ss, ae_s = L.score(tgt, s50, s85)
    e_ok = tgt.e50.notna().to_numpy()
    se, _ = L.score(tgt[e_ok], tgt.e50.to_numpy()[e_ok], np.maximum(tgt.e50, tgt.e85).to_numpy()[e_ok])
    ws = tgt.ws.to_numpy()[tgt.event.to_numpy()]
    ci = C.cluster_boot_diff(pd.Series(ws), ae_s, ae_p)
    return dict(production=sp, switch=ss, size_class_only_where_available=se, share_switched=float(use.mean()),
                ci_MAE=ci, n=int(len(tgt)), n_fin=int(tgt.event.sum()), n_ws=int(tgt.ws.nunique()))


def notion():
    rows = json.load(open(os.path.join(ROOT, "data", "notion", "replay_rows.json")))["duration"]
    by = {}
    for r in rows:
        if r["method"] in ("learned", "factor"):
            by.setdefault((r["project"], r["id"]), dict(ws="polarein", t0=pd.Timestamp(r["start"]),
                                                       done=pd.Timestamp(r["done"]), y=r["y"]))[r["method"]] = r
    t = pd.DataFrame([dict(v, l50=v["learned"]["p50"], l85=v["learned"]["p85"],
                           e50=(v["factor"]["p50"] if "factor" in v and v["factor"]["p50"] is not None else np.nan),
                           e85=(v["factor"]["p85"] if "factor" in v and v["factor"]["p85"] is not None else np.nan))
                      for v in by.values() if "learned" in v])
    t["event"] = True
    s50, s85, use = switch(t, t, t.l50.to_numpy(float), t.l85.to_numpy(float), t.e50.to_numpy(float), t.e85.to_numpy(float))
    y = t.y.to_numpy(float)
    ae_p, ae_s = np.abs(t.l50 - y).to_numpy(), np.abs(s50 - y)
    days = t.t0.dt.strftime("%Y-%m-%d").to_numpy()
    ci = C.cluster_boot_diff(pd.Series(days), ae_s, ae_p)
    f = lambda p50, p85: dict(MAE_wd=float(np.mean(np.abs(p50 - y))), within1=float(np.mean(np.abs(p50 - y) <= 1)),
                              exact=float(np.mean(p50 == y)), cov85=float(np.mean(y <= p85)), cov50=float(np.mean(y <= p50)))
    return dict(production=f(t.l50.to_numpy(float), t.l85.to_numpy(float)), switch=f(s50, s85), share_switched=float(use.mean()),
                ci_MAE=ci, n=int(len(t)), n_start_days=int(len(set(days))),
                first_switch=str(t.t0[use].min().date()) if use.any() else None)


def main():
    res = dict(jira_2021q3=jira(), notion=notion())
    j, n = res["jira_2021q3"], res["notion"]
    res["ship"] = bool(j["ci_MAE"][1] < 0.25 and n["ci_MAE"][1] < 0 and
                       abs(j["switch"]["cov85_all"] - 0.85) <= abs(j["production"]["cov85_all"] - 0.85) + 0.02)
    print(json.dumps(res, indent=1))
    json.dump(res, open(os.path.join(OUT, "r5_switch.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
