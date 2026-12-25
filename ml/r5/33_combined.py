"""Round 5: engine day count (32_label.py) + learning from the workspace's own finished tasks, weighted by how
consistent they are ("variance-aware adaptation").

Why a second adaptation. 30_adapt.py used one fixed weight n/(n+k); 2020 chose k = 100 with a 50-task window, so the
weight never passed 1/3. Jira workspaces scatter widely around the model, so their own residuals say little; a team
whose tasks are consistently far from the model (Polarein: 89% of tasks closed the day they start) should be believed
much sooner. The normal-normal empirical-Bayes weight does exactly that:
    a = n tau^2 / (n tau^2 + s^2)
with n the workspace's finished tasks before t0 (last W), s^2 the variance of their log residuals (1.0 when n < 2,
at least 0.01) and tau the spread of true workspace offsets.
    P50 = c + a * median(r) + (1 - a) * shift_0.5
    P85 = c + a * quantile_0.85(r) + (1 - a) * (shift_0.85 + offset),   P = max(1, ceil(exp(q))) on [start, finish].

Pre-registered (before computing any 2021 or Notion number for this variant):
  Grid tau in {0.05, 0.1, 0.15, 0.2, 0.3, 0.5}, W in {50, 200}; P50 (tau, W) by lowest 2020 MAE; P85 (tau, W) by 2020
  coverage (finished + open half) closest to 0.85, ties by pinball.
  Candidate = new day count + this adaptation. Production = 1.6.1 (old day count, no adaptation), in engine units.
  2021 has been looked at by 30_adapt.py and 32_label.py, so it is no longer untouched; Polarein's Notion tasks are
  (they were only used to find the day-count problem, with the production model). Ship the candidate if
    (Jira 2021 MAE difference 90% CI below 0) or (its upper end below +0.25 working days and the Notion replay MAE
    difference 90% CI, resampling start days, below 0), and Jira 2021 P85 coverage is within 0.02 of production's
    distance from 0.85 or closer.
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
TAUS = [0.05, 0.1, 0.15, 0.2, 0.3, 0.5]
WS = [50, 200]
S2_MIN, S2_PRIOR = 0.01, 1.0


def history(m, df, ws_list):
    h = {}
    d = df[df.ws.isin(ws_list) & df.event].sort_values("done")
    r = np.log(d.cycle_wd.to_numpy(float)) - m._center(d)[0]
    for w, idx in d.groupby("ws").indices.items():
        h[w] = (d.done.to_numpy()[idx], r[idx])
    return h


def stats(rows, h, W):
    k = len(rows)
    n, med, q85, s2 = np.zeros(k), np.zeros(k), np.zeros(k), np.full(k, S2_PRIOR)
    for i, (w, t0) in enumerate(zip(rows.ws.to_numpy(), rows.t0.to_numpy())):
        if w not in h:
            continue
        done, r = h[w]
        j = np.searchsorted(done, t0, side="left")
        s = r[max(0, j - W):j]
        if len(s):
            n[i], med[i], q85[i] = len(s), np.median(s), np.quantile(s, 0.85)
            if len(s) >= 2:
                s2[i] = max(S2_MIN, float(np.var(s, ddof=1)))
    return n, med, q85, s2


def adapt(c, shifts, off, st50, st85, tau50, tau85):
    n, med, _, s2 = st50
    a = n * tau50 ** 2 / (n * tau50 ** 2 + s2)
    q50 = c + a * med + (1 - a) * shifts[0.5]
    n, _, q85, s2 = st85
    a = n * tau85 ** 2 / (n * tau85 ** 2 + s2)
    q85 = c + a * q85 + (1 - a) * (shifts[0.85] + off)
    return np.minimum(q50, q85), np.maximum(q50, q85)


def main():
    df = L.relabel(C.load())
    base = df[~df.unseen_r2]
    res = {}
    off = json.load(open(os.path.join(OUT, "r5_label.json")))["select_2020"]["offset_new"]
    # ---- 2020 selection
    v20 = df[(df.t0 >= C.FINAL_CUT) & (df.t0 < C.FRESH_END) & df.unseen_r2]
    m = L.fit(base, C.FINAL_CUT, True)
    h = history(m, df, v20.ws.unique())
    c = m._center(v20)[0]
    st = {W: stats(v20, h, W) for W in WS}
    sel = {}
    for tau in TAUS:
        for W in WS:
            q50, q85 = adapt(c, m.shifts, off, st[W], st[W], tau, tau)
            sel[f"{tau}|{W}"] = L.score(v20, L.engine_p(q50, True), L.engine_p(q85, True))[0]
    b50 = min(sel, key=lambda k: sel[k]["MAE_wd"])
    b85 = min(sel, key=lambda k: abs(sel[k]["cov85_all"] - 0.85))
    t50, w50 = float(b50.split("|")[0]), int(b50.split("|")[1])
    t85, w85 = float(b85.split("|")[0]), int(b85.split("|")[1])
    q50, q85 = adapt(c, m.shifts, off, st[w50], st[w85], t50, t85)
    res["select_2020"] = dict(grid=sel, chosen=dict(tau50=t50, W50=w50, tau85=t85, W85=w85),
                              chosen_score=L.score(v20, L.engine_p(q50, True), L.engine_p(q85, True))[0])
    print("[2020] chosen", res["select_2020"]["chosen"], res["select_2020"]["chosen_score"], flush=True)
    # ---- 2021
    v21 = df[(df.t0 >= R.CUT21) & (df.t0 < R.END_F1) & df.unseen_r2]
    m = L.fit(base, R.CUT21, True)
    mo = L.fit(base, R.CUT21, False)
    h = history(m, df, v21.ws.unique())
    c = m._center(v21)[0]
    q50, q85 = adapt(c, m.shifts, off, stats(v21, h, w50), stats(v21, h, w85), t50, t85)
    qo = mo.predict(v21)
    sp, ae_p = L.score(v21, L.engine_p(qo[0.5], False), L.engine_p(qo[0.85] + L.OFF_OLD, False))
    sn, ae_n = L.score(v21, L.engine_p(q50, True), L.engine_p(q85, True))
    ws = v21.ws.to_numpy()[v21.event.to_numpy()]
    ci = C.cluster_boot_diff(pd.Series(ws), ae_n, ae_p)
    res["test_2021"] = dict(production=sp, candidate=sn, ci_MAE=ci, n_fin=int(v21.event.sum()), n_ws=int(v21.ws.nunique()))
    print("[2021]", json.dumps(res["test_2021"]), flush=True)
    json.dump(res, open(os.path.join(OUT, "r5_combined.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
