"""Round 7c: production fit of the masked 46-variable duration model (REAL Jira labels), 7b recipe unchanged.

Deploy day D = the day after the dump. Trees: seen workspaces, started 2015 .. D - 3 months, finished before D, 31 leaves
x 800 trees. P50 / P85 shifts: Kaplan-Meier quantiles per availability bucket on the unseen workspaces (never in the
tree fit) started in the 9 months before D, open tasks censored at their age.
Writes packages/metrics/src/learned/masked.json, read by the TypeScript engine and math-ref/learned.py.

One change to the recipe, for train/serve parity: every input is put on the engines' 2^-20 grid and in single precision
BEFORE fitting (27.2.2). Fitted on raw doubles, LightGBM split between values that differ only in the last bits (a pace
of 0 against 1e-16), and the engine's snap then changed 1,035 of 3,000 check rows, by up to 0.43 in ln(days). With the
grid in training the snap changes nothing. `--parity` re-scores W1 and W2 of 7b both ways (seen windows: a check that
the change is neutral, not a test).

Size: thresholds and leaves are written with as few digits as keep the walk the same. The engines round every input to
single precision, so any threshold between the largest single <= t and the next single splits identically; leaves keep
12 decimals (800 trees x 5e-13 < 1e-9). Both are checked below against LightGBM itself.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
from types import SimpleNamespace

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("cal7", os.path.join(HERE, "55_calibration.py"))
K = importlib.util.module_from_spec(_s)
_s.loader.exec_module(K)
sys.path.insert(0, HERE)
import ai_fill as AI  # noqa: E402

P = K.load_mod("prod", "ml", "r2", "17_production.py")
ROOT, ALL, T7 = K.ROOT, K.ALL, K.T7
OUT_JSON = os.path.join(ROOT, "packages", "metrics", "src", "learned", "masked.json")
SIZE = "small"
D = K.DUMP + pd.Timedelta(days=1)
REAL = {"log_points", "log_est_h", "log_desc_len", "log_wip", "person_pace", "person_n", "team_pace", "log_wait",
        "log_assign_lag", "thr_regime", "scope_week", "log_open", "log_age", "person_type_pace", "team_type_pace",
        "team_prio_pace", "person_recent_pace", "person_tenure", "person_idle", "team_people", "ws_wip", "month_sin",
        "month_cos"}


def short_threshold(t):
    lo = np.float32(t)
    if float(lo) > t:
        lo = np.nextafter(lo, np.float32(-np.inf))
    hi = float(np.nextafter(lo, np.float32(np.inf)))
    for p in range(1, 18):
        c = float(f"{t:.{p}g}")
        if float(lo) <= c < hi:
            return c
    return t


def num(x):
    return int(x) if float(x).is_integer() and abs(x) < 1e15 else x


def engine_input(X):
    X = np.where(np.isnan(X), X, np.floor(X * 1048576.0 + 0.5) / 1048576.0)
    return X.astype(np.float32).astype(float)


def parity():
    subs = {k: v for k, v in T7.subsets().items() if k.startswith(("k10", "k5"))}
    sets = {"engine25": K.ENGINE25, "engine_ai": K.ENGINE_AI, "full": ALL, **subs}
    raw = K.data()
    grid = raw.copy()
    grid[ALL] = engine_input(raw[ALL].to_numpy(float))
    out = {}
    for w in ("W1", "W2"):
        a, b = (pd.Timestamp(x) for x in K.WINDOWS[w])
        for tag, d in (("raw", raw), ("grid", grid)):
            fit = d[~d.unseen & (d.t0 >= "2015-01-01") & (d.t0 < a - pd.DateOffset(months=3)) & d.event & (d.done < a)]
            cal = d[d.unseen & (d.t0 >= a - pd.DateOffset(months=9)) & (d.t0 < a)]
            te = d[d.unseen & (d.t0 >= a) & (d.t0 < b)]
            y, fin = K.outcome(te, D)
            mod = K.fit_model(fit, SIZE)
            sh = K.calibrate(mod, cal, a)
            r = {}
            for s, feats in sets.items():
                X = np.where(np.isin(ALL, feats), engine_input(te[ALL].to_numpy(float)), np.nan)  # as the engine serves
                c, h = mod.predict(X), sh[T7.bucket(len(feats))]
                p50, p85 = T7.to_int(c + h[.5]), T7.to_int(c + h[.85])
                r[s] = (float(np.abs(p50 - np.exp(y))[fin].mean()), K.km_at0(y - np.log(p85), fin))
            for k in ("k10", "k5"):
                r[k] = tuple(float(np.mean([v[i] for q, v in r.items() if q.startswith(k + "_")])) for i in (0, 1))
            out[f"{w}:{tag}"] = {k: dict(MAE=v[0], cov85=v[1]) for k, v in r.items() if "_" not in k or k == "engine_ai"}
            print(w, tag, {k: (round(v["MAE"], 2), round(v["cov85"], 3)) for k, v in out[f"{w}:{tag}"].items()}, flush=True)
    json.dump(out, open(os.path.join(T7.OUT, "r7c_parity.json"), "w"), indent=1)


def main():
    assert list(AI.SCHEMA) and set(AI.SCHEMA) == set(ALL)
    d = K.data()
    d[ALL] = engine_input(d[ALL].to_numpy(float))
    fit = d[~d.unseen & (d.t0 >= "2015-01-01") & (d.t0 < D - pd.DateOffset(months=3)) & d.event & (d.done < D)]
    cal = d[d.unseen & (d.t0 >= D - pd.DateOffset(months=9)) & (d.t0 < D)]
    assert not set(fit.ws) & set(cal.ws)
    mod = K.fit_model(fit, SIZE)
    sh = K.calibrate(mod, cal, D)
    n_trees = K.SIZES[SIZE]["n_estimators"]
    full = P.dump_trees(SimpleNamespace(m=mod, best_iter=n_trees))
    small = [dict(f=t["f"], t=[num(short_threshold(x)) for x in t["t"]], l=t["l"], r=t["r"], m=t["m"],
                  v=[num(round(x, 12)) for x in t["v"]]) for t in full]
    assert {m // 2 for t in full for m in t["m"]} <= {0, 2}, "missing types"
    # the exported walk against LightGBM, on masked rows of every kind
    rng = np.random.default_rng(5)
    Xm, k = K.mask_engine(cal[ALL].to_numpy(float), rng)
    keep = np.argsort(rng.random(Xm.shape), axis=1)[:, :5]
    X5 = np.full_like(Xm, np.nan)
    np.put_along_axis(X5, keep, np.take_along_axis(cal[ALL].to_numpy(float), keep, 1), 1)
    X = np.vstack([Xm[rng.permutation(len(Xm))[:2500]], X5[:500]])
    Xe = engine_input(X)
    lgb = mod.predict(Xe)
    gap = float(np.max(np.abs(P.tree_predict(small, Xe) - lgb)))
    snap = np.abs(mod.predict(X) - lgb)
    print("max |exported walk - lightgbm| on", len(X), "rows:", gap)
    print("snap + float32 against raw doubles: rows changed", int((snap > 1e-9).sum()), "max", float(snap.max()))
    assert gap < 1e-9, gap
    assert snap.max() == 0, "inputs were gridded before the fit, so the engines' snap must change nothing"
    for s in sh.values():
        assert s[0.5] < s[0.85]
    Xf = fit[ALL].to_numpy(float)
    out = dict(
        schema="reckon.masked_duration.v1", source="The Public Jira Dataset v7 (CC BY 4.0), round 7",
        generated_by="ml/r7/57_production.py", day_count="start_finish_inclusive", features=ALL,
        integer=[f for f in ALL if f not in REAL], types=[f for f in ALL if f.startswith("type_")],
        lo=[num(x) for x in np.nanmin(Xf, axis=0)], hi=[num(x) for x in np.nanmax(Xf, axis=0)],
        buckets=[dict(min_known=lo, shift_50=sh[i][0.5], shift_85=sh[i][0.85], confidence=c)
                 for i, ((lo, _), c) in enumerate(zip(T7.BUCKETS, ("high", "medium", "low", "very_low")))],
        n_train=len(fit), n_calibration=len(cal), calibration_workspaces=int(cal.ws.nunique()),
        fit_before=str((D - pd.DateOffset(months=3)).date()), trees=small)
    json.dump(out, open(OUT_JSON, "w"), separators=(",", ":"))
    chk = dict(walk_gap=gap, rows=len(X), snap_rows_changed=int((snap > 1e-9).sum()), snap_max=float(snap.max()),
               n_train=len(fit), n_cal=len(cal), cal_ws=out["calibration_workspaces"], cal_open=float(1 - K.outcome(cal, D)[1].mean()),
               buckets=out["buckets"], bytes=os.path.getsize(OUT_JSON), trees=len(small))
    json.dump(chk, open(os.path.join(T7.OUT, "r7c_production.json"), "w"), indent=1)
    print(json.dumps(chk, indent=1))


if __name__ == "__main__":
    parity() if "--parity" in sys.argv else main()
