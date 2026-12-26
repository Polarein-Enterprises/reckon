"""Round 5: learn from each workspace's own finished tasks (task duration, F1).

Why. A model fitted on public Jira cannot know a new workspace's habits: on Polarein's own Notion task lists nearly
every task is closed on the day it starts, where the Jira-trained model expects days. The model's inputs carry the
team's pace already, but only partly (ridge coefficient < 1, trees cap it). Reckon sees every task a workspace
finishes, so it can correct itself as evidence arrives.

Method ("residual adaptation"). For a task starting at t0 in workspace w, take the workspace's tasks finished before
t0 (the most recent `window` of them), each with residual r = log(cycle) - c, where c is the model's centre for that
task. With n such tasks and weight a = n / (n + k):
    P50 = c + a * median(r)            + (1 - a) * shift_0.5
    P85 = c + a * quantile_0.85(r)     + (1 - a) * (shift_0.85 + new_workspace_offset)
With no history it is exactly the production model; with much history it is the workspace's own distribution around
the model's centre. Only data available at t0 is used.

Pre-registered (written before any 2021 number of this round was computed):
  Grid: k in {5, 10, 20, 50, 100, 200}, window in {50, 200, 1000}. P50 and P85 tuned separately.
  Selection on 2020 (fit before 2020 on seen workspaces, score 2020 tasks in unseen workspaces):
    P50 setting: lowest MAE (working days) on finished tasks.
    P85 setting: coverage closest to 0.85 over finished and open tasks (open counted half when not yet past the
      bound), ties broken by P85 pinball on finished tasks.
  2021 test, scored once: tasks started 2021-01-01..06-30 in unseen workspaces, model fitted before 2021.
  Ship only if MAE minus production MAE has a 90% workspace-cluster bootstrap CI below 0 and P85 coverage (finished
  and open) is not further from 0.85 than production's. Otherwise keep production.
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
OFF = json.load(open(os.path.join(ROOT, "ml", "out", "r4", "r4_new_workspace_calibration.json")))["delta"]["0.85"]
KS = [5, 10, 20, 50, 100, 200]
WINDOWS = [50, 200, 1000]


def log(*a):
    print(*a, flush=True)


def history(m, df, ws_list):
    """Per workspace: finish times and residuals of its finished tasks, sorted by finish time."""
    h = {}
    d = df[df.ws.isin(ws_list) & df.event].sort_values("done")
    c = m._center(d)[0]
    r = np.log(d.cycle_wd.to_numpy(float)) - c
    for w, idx in d.groupby("ws").indices.items():
        h[w] = (d.done.to_numpy()[idx], r[idx])
    return h


def local_stats(rows, h, window):
    """n, median and 0.85 quantile of the residuals finished before each row's t0 (last `window`)."""
    n = np.zeros(len(rows))
    med = np.zeros(len(rows))
    q85 = np.zeros(len(rows))
    for i, (w, t0) in enumerate(zip(rows.ws.to_numpy(), rows.t0.to_numpy())):
        if w not in h:
            continue
        done, r = h[w]
        j = np.searchsorted(done, t0, side="left")
        s = r[max(0, j - window):j]
        if len(s):
            n[i] = len(s)
            med[i] = np.median(s)
            q85[i] = np.quantile(s, 0.85)
    return n, med, q85


def cover(rows, qlog):
    p = np.exp(qlog)
    fin = rows.event.to_numpy()
    y = rows.cycle_wd.to_numpy(float)
    age = np.maximum(1, C.feat.wd(rows.t0, pd.Series(R.DUMP, index=rows.index))).astype(float)
    return float(((fin & (y <= p)).sum() + 0.5 * ((~fin) & (age <= p)).sum()) / len(y))


def evaluate(m, df, rows, settings):
    """Production and adapted predictions for `rows` (finished and open)."""
    h = history(m, df, rows.ws.unique())
    c = m._center(rows)[0]
    s50, s85 = m.shifts[0.5], m.shifts[0.85] + OFF
    out = {"prod": (c + s50, c + s85)}
    stats = {w: local_stats(rows, h, w) for w in WINDOWS}
    for (k50, w50), (k85, w85) in settings:
        n, med, _ = stats[w50]
        a = n / (n + k50)
        p50 = c + a * med + (1 - a) * s50
        n, _, q85 = stats[w85]
        a = n / (n + k85)
        p85 = c + a * q85 + (1 - a) * s85
        out[((k50, w50), (k85, w85))] = (p50, np.maximum(p50, p85))
    return out, stats


def score(rows, p50, p85):
    fin = rows.event.to_numpy()
    y = rows.cycle_wd.to_numpy(float)[fin]
    ae = np.abs(np.exp(p50[fin]) - y)
    d = np.log(y) - p85[fin]
    pin = float(np.mean(np.maximum(0.85 * d, (0.85 - 1) * d)))
    return dict(MAE_wd=float(ae.mean()), MedAE_wd=float(np.median(ae)), logMAE=float(np.mean(np.abs(p50[fin] - np.log(y)))),
                cov85_all=cover(rows, p85), cov50_all=cover(rows, p50), pinball85_log=pin), ae


def main():
    df = C.load()
    base = df[~df.unseen_r2]
    mk = R.f1_candidates()["Ridge+LightGBM blend"]
    res = {}
    # ---- selection on 2020
    fit, inner = C.make_fit(base[base.t0 < C.FINAL_CUT], C.FINAL_CUT)
    m = mk().fit(fit, inner)
    rows = df[(df.t0 >= C.FINAL_CUT) & (df.t0 < C.FRESH_END) & df.unseen_r2]
    grid = [((k, w), (k, w)) for k in KS for w in WINDOWS]
    preds, stats = evaluate(m, df, rows, grid)
    sel = {}
    for key, (p50, p85) in preds.items():
        sel[str(key)] = score(rows, p50, p85)[0]
    log("[2020] prod", sel["prod"])
    best50 = min([g for g in grid], key=lambda g: sel[str(g)]["MAE_wd"])[0]
    best85 = min([g for g in grid], key=lambda g: (round(abs(sel[str(g)]["cov85_all"] - 0.85), 3), sel[str(g)]["pinball85_log"]))[1]
    chosen = (best50, best85)
    p50, p85 = evaluate(m, df, rows, [chosen])[0][chosen]
    sel["chosen"] = score(rows, p50, p85)[0]
    log("[2020] chosen", chosen, sel["chosen"])
    res["select_2020"] = sel
    res["chosen"] = dict(k50=best50[0], window50=best50[1], k85=best85[0], window85=best85[1])
    res["n_history_2020"] = dict(zip(["p0", "p25", "p50", "p75"], np.percentile(stats[best50[1]][0], [0, 25, 50, 75]).tolist()))
    # ---- 2021 test, once
    fit, inner = C.make_fit(base[base.t0 < R.CUT21], R.CUT21)
    m = mk().fit(fit, inner)
    rows = df[(df.t0 >= R.CUT21) & (df.t0 < R.END_F1) & df.unseen_r2]
    preds, stats = evaluate(m, df, rows, [chosen])
    sp, ae_p = score(rows, *preds["prod"])
    sc, ae_c = score(rows, *preds[chosen])
    ws = rows.ws.to_numpy()[rows.event.to_numpy()]
    ci = C.cluster_boot_diff(pd.Series(ws), ae_c, ae_p)
    lp = np.abs(preds["prod"][0] - np.log(rows.cycle_wd.to_numpy(float)))[rows.event.to_numpy()]
    lc = np.abs(preds[chosen][0] - np.log(rows.cycle_wd.to_numpy(float)))[rows.event.to_numpy()]
    ci_log = C.cluster_boot_diff(pd.Series(ws), lc, lp)
    ship = bool(ci[1] < 0 and abs(sc["cov85_all"] - 0.85) <= abs(sp["cov85_all"] - 0.85))
    res["test_2021"] = dict(production=sp, adapted=sc, ci_MAE=ci, ci_logMAE=ci_log, ship=ship, n=int(len(rows)),
                            n_finished=int(rows.event.sum()), n_ws=int(rows.ws.nunique()))
    log("[2021] production", sp)
    log("[2021] adapted", sc)
    log("[2021] CI MAE", ci, "CI logMAE", ci_log, "ship:", ship)
    json.dump(res, open(os.path.join(OUT, "r5_adapt.json"), "w"), indent=1, default=float)


if __name__ == "__main__":
    main()
