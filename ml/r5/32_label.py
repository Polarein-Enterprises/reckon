"""Round 5: fit the task-duration model on the engine's own day count.

Found while replaying Polarein's Notion tasks (31_notion.py). The Jira label is cycle_wd = max(1, busday_count(start,
finish)), the working days in [start, finish), at least 1: a task finished the day it started and one finished the
next working day both count 1. The engine reports working days in [start, finish] (19.2: same day = 1, next day = 2)
and converts with P = max(1, ceil(exp(q))) + 1, so the learned P50 and P85 can never be below 2 days, and 1-day tasks
(17% of Jira tasks, 89% of Polarein's) are always over-forecast.

Fix tested here: refit the same blend (same inputs, same settings) on y = working days in [start, finish] (Mon-Fri),
min 1, and output P = max(1, ceil(exp(q))). Open tasks are censored at age + 1 on the same count.

Pre-registered (before any 2021 number of this script):
  Everything is scored in the ENGINE's units: integer P50/P85 against working days in [start, finish].
  New-workspace offset for P85 re-chosen on 2020 (unseen workspaces, finished + open half), as round 4 did.
  2021 test, scored once (tasks started 2021-01-01..06-30, unseen workspaces, fit before 2021): replace production if
  the MAE difference (new - production) has a 90% workspace-cluster bootstrap CI below 0 and the P85 coverage
  (finished + open half) is not further from 0.85.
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
_s = importlib.util.spec_from_file_location("r4", os.path.join(ROOT, "ml", "r4", "20_r4.py"))
R = importlib.util.module_from_spec(_s)
_s.loader.exec_module(R)
OUT = os.path.join(ROOT, "ml", "out", "r5")
os.makedirs(OUT, exist_ok=True)
OFF_OLD = json.load(open(os.path.join(ROOT, "ml", "out", "r4", "r4_new_workspace_calibration.json")))["delta"]["0.85"]
MK = R.f1_candidates()["Ridge+LightGBM blend"]


def incl(a, b):
    a = pd.to_datetime(a).values.astype("datetime64[D]")
    b = pd.to_datetime(b).values.astype("datetime64[D]")
    ok = ~(np.isnat(a) | np.isnat(b))
    out = np.full(len(a), np.nan)
    out[ok] = np.maximum(1, np.busday_count(a[ok], b[ok] + np.timedelta64(1, "D")))
    return out


def relabel(df):
    d = df.copy()
    d["cycle_old"] = d.cycle_wd
    d["cycle_wd"] = np.where(d.event, incl(d.t0, d.done), np.nan)
    return d


def fit(df_pool, cut, new):
    f, i = C.make_fit(df_pool[df_pool.t0 < cut], cut)
    if new:
        for x in (f, i):
            x.loc[~x.ev_obs, "y_obs"] += 1  # censored: still running on the cut day, so at least age + 1 on [s, f]
    return MK().fit(f, i)


def engine_p(qlog, new):
    p = np.maximum(1, np.ceil(np.exp(qlog) - 1e-9))
    return p if new else p + 1


def cover(rows, p):
    fin = rows.event.to_numpy()
    y = rows.cycle_wd.to_numpy(float)
    age = incl(rows.t0, pd.Series(R.DUMP, index=rows.index))
    return float(((fin & (y <= p)).sum() + 0.5 * ((~fin) & (age <= p)).sum()) / len(y))


def score(rows, p50, p85):
    fin = rows.event.to_numpy()
    y = rows.cycle_wd.to_numpy(float)[fin]
    ae = np.abs(p50[fin] - y)
    return dict(MAE_wd=float(ae.mean()), MedAE_wd=float(np.median(ae)), within1=float(np.mean(ae <= 1)),
                cov50_fin=float(np.mean(y <= p50[fin])), cov85_fin=float(np.mean(y <= p85[fin])),
                cov85_all=cover(rows, p85), cov50_all=cover(rows, p50), share_y1=float(np.mean(y == 1)),
                MAE_y1=float(ae[y == 1].mean()), mean_p50_y1=float(p50[fin][y == 1].mean())), ae


def main():
    df = relabel(C.load())
    base = df[~df.unseen_r2]
    res = {}
    # ---- 2020: offset for the new model
    v20 = df[(df.t0 >= C.FINAL_CUT) & (df.t0 < C.FRESH_END) & df.unseen_r2]
    m_new = fit(base, C.FINAL_CUT, True)
    q = m_new.predict(v20)
    grid = np.round(np.arange(-1.0, 2.0001, 0.005), 3)
    cov = np.array([cover(v20, engine_p(q[0.85] + g, True)) for g in grid])
    off = float(grid[int(np.argmin(np.abs(cov - 0.85)))])
    m_old = fit(base, C.FINAL_CUT, False)
    qo = m_old.predict(v20)
    res["select_2020"] = dict(offset_new=off,
                              production=score(v20, engine_p(qo[0.5], False), engine_p(qo[0.85] + OFF_OLD, False))[0],
                              new=score(v20, engine_p(q[0.5], True), engine_p(q[0.85] + off, True))[0])
    print("[2020]", json.dumps(res["select_2020"]), flush=True)
    # ---- 2021 test, once
    v21 = df[(df.t0 >= R.CUT21) & (df.t0 < R.END_F1) & df.unseen_r2]
    m_new = fit(base, R.CUT21, True)
    m_old = fit(base, R.CUT21, False)
    q, qo = m_new.predict(v21), m_old.predict(v21)
    sp, ae_p = score(v21, engine_p(qo[0.5], False), engine_p(qo[0.85] + OFF_OLD, False))
    sn, ae_n = score(v21, engine_p(q[0.5], True), engine_p(q[0.85] + off, True))
    ws = v21.ws.to_numpy()[v21.event.to_numpy()]
    ci = C.cluster_boot_diff(pd.Series(ws), ae_n, ae_p)
    ship = bool(ci[1] < 0 and abs(sn["cov85_all"] - 0.85) <= abs(sp["cov85_all"] - 0.85))
    res["test_2021"] = dict(production=sp, new=sn, ci_MAE=ci, ship=ship, n=int(len(v21)), n_fin=int(v21.event.sum()),
                            n_ws=int(v21.ws.nunique()))
    print("[2021]", json.dumps(res["test_2021"]), flush=True)
    json.dump(res, open(os.path.join(OUT, "r5_label.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
