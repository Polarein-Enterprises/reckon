"""Round 4: a forward test on 2021, which no earlier round used, plus a pre-registered try at better models.

Why. Rounds 2-3 scored 2020 more than once (REPORT R2.9, R3), and the production models in
packages/metrics/src/learned/models.json were fitted on every year up to the dump. Their own 2021 accuracy cannot be
measured cleanly. Round 4 measures the RECIPE instead: the exact production recipe is refitted on data before
2021-01-01, leaving out the UNSEEN workspaces, and scored on 2021. That is how a model deployed on 1 January 2021
would have done on projects it never saw.

Pre-registered (written before any 2021 number was computed):
  Selection uses 2020 only (fit before 2020, score 2020; already used in round 2, so legal for selection).
  F1 challengers: LightGBM on the 18 Reckon inputs (round-2 tuned settings); ridge + LightGBM blend (mean of the
     log centres, conformal shifts refitted). The challenger with the lower 2020 UNSEEN MAE goes forward.
  F2 challengers: LQRv with log throughput (log1p of thr60, thr20); LightGBM quantile on the same inputs (round-2
     grid choice); blend of LQRv and LightGBM quantile (mean of log1p quantiles). The challenger with the lower 2020
     P85 pinball loss (all origins) goes forward.
  Every linear model clips its inputs to the training [min, max], as the engine does (27.1.2, 27.2.2). (Run 1 of
  this script used a fallback to Monte Carlo x 9/8 instead; it lost to clipping on the out-of-range origins of 2020
  and 2021 (2 each), so the engine clips. The decisions below did not change.)
  2021 test, scored once: F1 = tasks started 2021-01-01..2021-06-30 in UNSEEN workspaces (finished by the dump);
     F2 = origins in 2021 of versions finished by the dump (all workspaces; UNSEEN reported separately).
  Replace the production model only if the challenger beats the production recipe on the 2021 test with the 90%
     cluster-bootstrap CI of the difference below 0 (F1: MAE in working days; F2: P85 pinball loss) and its P85
     coverage is not further from 85%. Otherwise keep the production model.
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
from r2 import models as M  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_s = importlib.util.spec_from_file_location("prod", os.path.join(ROOT, "ml", "r2", "17_production.py"))
P = importlib.util.module_from_spec(_s)
_s.loader.exec_module(P)
F2 = P.F2
OUT = os.path.join(ROOT, "ml", "out", "r4")
os.makedirs(OUT, exist_ok=True)
CUT21 = pd.Timestamp("2021-01-01")
END_F1 = pd.Timestamp("2021-07-01")
DUMP = pd.Timestamp("2022-01-06")
QS = F2.QS
DGBM_PARAMS = dict(num_leaves=4, n_estimators=100, min_child_samples=30, learning_rate=.05)  # round-2 grid choice
RFEATS = P.RFEATS
PFEATS = P.PFEATS
PFEATS_LOG = [("log_thr60" if f == "thr60" else "log_thr20" if f == "thr20" else f) for f in PFEATS]


def log(*a):
    print(*a, flush=True)


# ------------------------------------------------------------------ F1 models
class LGBMR(M.LGBM):
    name = "LightGBM, Reckon inputs"

    def __init__(self, **p):
        super().__init__(**p)
        self.feats = list(RFEATS)


class Blend(M.Base):
    name = "Ridge + LightGBM blend, Reckon inputs"

    def __init__(self, alpha, lgbm_params):
        super().__init__()
        self.r = P.RidgeR(alpha=alpha)
        self.g = LGBMR(**lgbm_params)
        self.feats = list(RFEATS)

    def _fit(self, fit, inner):
        self.r.fit(fit, inner)
        self.g.fit(fit, inner)

    def _center(self, d):
        return 0.5 * (self.r._center(d)[0] + self.g._center(d)[0]), None


def f1_candidates():
    alpha = json.load(open(os.path.join(C.OUT, "search_Ridge.json")))["best"]["params"]["alpha"]
    gp = dict(json.load(open(os.path.join(C.OUT, "search_LGBM.json")))["best"]["params"])
    gp.pop("drop_year", None)
    return {
        "Production ridge": lambda: P.RidgeR(alpha=alpha),
        "LightGBM": lambda: LGBMR(**gp),
        "Ridge+LightGBM blend": lambda: Blend(alpha, gp),
        "Median by size (current)": lambda: M.SizeMedian(),
    }


def coverage_bounds(all_rows, q85_log):
    """P85 coverage over every task started in the window, open ones included: finished tasks are known; an open task
    older than its P85 at the dump is a miss; an open task younger than its P85 is unknown (lower bound counts it as a
    miss, upper bound as covered)."""
    p85 = np.exp(q85_log)
    fin = all_rows.event.to_numpy()
    y = all_rows.cycle_wd.to_numpy(float)
    age = np.maximum(1, C.feat.wd(all_rows.t0, pd.Series(DUMP, index=all_rows.index))).astype(float)
    cov_fin = fin & (y <= p85)
    unknown = (~fin) & (age <= p85)
    n = len(y)
    return dict(n_all=int(n), share_open=float((~fin).mean()), cov85_lower=float(cov_fin.sum() / n),
                cov85_upper=float((cov_fin.sum() + unknown.sum()) / n))


def f1(df, res):
    cands = f1_candidates()
    base = df[~df.unseen_r2]
    # --- selection on 2020
    fit, inner = C.make_fit(base[base.t0 < C.FINAL_CUT], C.FINAL_CUT)
    v20 = df[(df.t0 >= C.FINAL_CUT) & (df.t0 < C.FRESH_END) & df.event]
    sel = {}
    for nm, mk in cands.items():
        m = mk().fit(fit, inner)
        sel[nm] = {p: C.metrics(v.cycle_wd, m.predict(v)) for p, v in [("seen", v20[~v20.unseen_r2]), ("unseen", v20[v20.unseen_r2])]}
        log("[f1 select 2020]", nm, round(sel[nm]["unseen"]["MAE_wd"], 3), round(sel[nm]["unseen"]["cov_P85"], 3))
    chal = min(["LightGBM", "Ridge+LightGBM blend"], key=lambda k: sel[k]["unseen"]["MAE_wd"])
    log("[f1] challenger:", chal)
    # --- 2021 test, once
    fit, inner = C.make_fit(base[base.t0 < CUT21], CUT21)
    win = df[(df.t0 >= CUT21) & (df.t0 < END_F1)]
    tu = win[win.unseen_r2 & win.event]
    ts = win[~win.unseen_r2 & win.event]
    test, preds = {}, {}
    for nm in ["Production ridge", chal, "Median by size (current)"]:
        m = cands[nm]().fit(fit, inner)
        preds[nm] = {"unseen": m.predict(tu), "seen": m.predict(ts)}
        test[nm] = {p: C.metrics(v.cycle_wd, preds[nm][p]) for p, v in [("seen", ts), ("unseen", tu)]}
        allu = win[win.unseen_r2]
        test[nm]["unseen_with_open"] = coverage_bounds(allu, m.predict(allu)[0.85])
        log("[f1 test 2021 unseen]", nm, {k: round(test[nm]["unseen"][k], 3) for k in ("MAE_wd", "MedAE_wd", "logMAE", "cov_P85")})
    y = tu.cycle_wd.to_numpy(float)
    ae = {k: np.abs(np.exp(preds[k]["unseen"][0.5]) - y) for k in preds}
    le = {k: np.abs(preds[k]["unseen"][0.5] - np.log(y)) for k in preds}
    ci = {
        "prod_vs_current_MAE": C.cluster_boot_diff(tu.ws, ae["Production ridge"], ae["Median by size (current)"]),
        "prod_vs_current_logMAE": C.cluster_boot_diff(tu.ws, le["Production ridge"], le["Median by size (current)"]),
        "chal_vs_prod_MAE": C.cluster_boot_diff(tu.ws, ae[chal], ae["Production ridge"]),
        "chal_vs_prod_logMAE": C.cluster_boot_diff(tu.ws, le[chal], le["Production ridge"]),
    }
    cp = abs(test[chal]["unseen"]["cov_P85"] - .85) <= abs(test["Production ridge"]["unseen"]["cov_P85"] - .85)
    replace = ci["chal_vs_prod_MAE"][1] < 0 and cp
    log("[f1 2021 CI]", ci, "replace:", replace)
    res["f1"] = dict(select_2020=sel, challenger=chal, test_2021=test, ci_2021=ci, replace=bool(replace),
                     n_test_unseen=int(len(tu)), n_test_ws=int(tu.ws.nunique()))


# ------------------------------------------------------------------ F2
def origins_2021(df):
    path = os.path.join(OUT, "f2_origins_2021.parquet")
    if os.path.exists(path):
        return pd.read_parquet(path)
    o = F2.f2.origins(df, CUT21, DUMP)
    o["unseen"] = o.ws.map(df.groupby("ws").unseen_r2.first())
    o["cvg"] = o.ws.map(df.groupby("ws").cvg.first())
    o["last"] = o.apply(lambda r: r.origin + pd.offsets.BDay(int(r.target)), axis=1)
    o = F2.origin_features(df, o.reset_index(drop=True))
    o.to_parquet(path)
    return o


def add_cols(df, O):
    gm = float(np.median(np.log(df.loc[df.event, "cycle_wd"].to_numpy(float))))
    O = O.copy()
    O["vpace"] = P.vpace(df, O, gm)
    O["log_thr60"], O["log_thr20"] = np.log1p(O.thr60), np.log1p(O.thr20)
    for q in QS:
        O[f"MC98{int(q * 100)}"] = O[f"B{int(q * 100)}"] * 9 / 8
    return O


def fit_linear(Tr, feats):
    m = P.lqr_fit(Tr, feats)
    m["lo"] = [float(x) for x in Tr[feats].min()]
    m["hi"] = [float(x) for x in Tr[feats].max()]
    return m


def predict_linear(m, V):
    """The engine's rule (27.1.2): inputs clipped to the training [min, max]. Returns the share clipped too."""
    X = V[m["features"]].to_numpy(float)
    out = ((X < np.array(m["lo"])) | (X > np.array(m["hi"]))).any(axis=1)
    Vc = V.assign(**{f: np.clip(X[:, i], m["lo"][i], m["hi"][i]) for i, f in enumerate(m["features"])})
    return P.lqr_predict(m, Vc.fillna({f: 0 for f in m["features"]})), out


def fit_dgbm(Tr, feats):
    import lightgbm as lgb
    Tr = Tr.sort_values("origin")
    k = int(len(Tr) * .75)
    a, b = Tr.iloc[:k], Tr.iloc[k:]
    ya, yb = np.log1p(a.target), np.log1p(b.target)
    ms, sh = {}, {}
    for q in QS:
        ms[q] = lgb.LGBMRegressor(objective="quantile", alpha=q, subsample=.8, subsample_freq=1, colsample_bytree=.8,
                                  random_state=C.SEED, verbose=-1, n_jobs=M.NTHREADS, **DGBM_PARAMS).fit(a[feats], ya)
        sh[q] = F2.shift(yb, ms[q].predict(b[feats]), q)
    return dict(ms=ms, sh=sh, feats=feats)


def predict_dgbm_log(m, V):
    return {q: m["ms"][q].predict(V[m["feats"]]) + m["sh"][q] for q in QS}


def sort_q(d):
    s = np.sort(np.column_stack([d[q] for q in QS]), axis=1)
    return {q: np.maximum(s[:, i], 0) for i, q in enumerate(QS)}


def f2_methods(Tr, V):
    out, fbs = {}, {}
    mA = fit_linear(Tr, PFEATS)
    out["Production LQRv"], fbs["Production LQRv"] = predict_linear(mA, V)
    mB = fit_linear(Tr, PFEATS_LOG)
    out["LQRv, log throughput"], fbs["LQRv, log throughput"] = predict_linear(mB, V)
    mC = fit_dgbm(Tr, PFEATS)
    dl = predict_dgbm_log(mC, V)
    out["LightGBM quantile"] = sort_q({q: np.expm1(dl[q]) for q in QS})
    # blend: mean of log1p quantiles of the linear model (before fallback) and LightGBM, same range rule
    lin = out["Production LQRv"]
    out["LQRv+LightGBM blend"] = sort_q({q: np.expm1(0.5 * (np.log1p(lin[q]) + dl[q])) for q in QS})
    fbs["LQRv+LightGBM blend"] = fbs["Production LQRv"]
    out["MC x 9/8 (current)"] = {q: V[f"MC98{int(q * 100)}"].to_numpy() for q in QS}
    return out, fbs


def f2(df, res):
    O = pd.read_parquet(os.path.join(C.OUT, "f2_origins.parquet"))
    O21 = origins_2021(df)
    O = add_cols(df, pd.concat([O, O21], ignore_index=True).dropna(subset=["B50"]).reset_index(drop=True))
    feats_all = sorted(set(PFEATS) | set(PFEATS_LOG))
    O = O.dropna(subset=feats_all).reset_index(drop=True)
    base = ~O.unseen

    def scored(V, out):
        D = V.copy()
        for k, pr in out.items():
            for q in QS:
                D[f"{k}|{int(q * 100)}"] = pr[q]
        r = {}
        for part, pm in [("all", np.ones(len(D), bool)), ("unseen", D.unseen.to_numpy(bool))]:
            r[part] = {k: F2.score(D[pm].rename(columns={f"{k}|{int(q * 100)}": f"X{int(q * 100)}" for q in QS}), "X") for k in out}
        return r, D

    # --- selection on 2020
    Tr = O[base & (O["last"] < C.FINAL_CUT)]
    V = O[(O.origin >= C.FINAL_CUT) & (O.origin < C.FRESH_END)]
    out, fbs = f2_methods(Tr, V)
    sel, _ = scored(V, out)
    for k in out:
        log("[f2 select 2020]", k, round(sel["all"][k]["pinball85"], 2), round(sel["all"][k]["cov_P85"], 3))
    chal = min(["LQRv, log throughput", "LightGBM quantile", "LQRv+LightGBM blend"], key=lambda k: sel["all"][k]["pinball85"])
    log("[f2] challenger:", chal)
    # --- 2021 test, once
    Tr = O[base & (O["last"] < CUT21)]
    V = O[O.origin >= CUT21].reset_index(drop=True)
    out, fbs = f2_methods(Tr, V)
    keep = ["Production LQRv", chal, "MC x 9/8 (current)"]
    test, D = scored(V, {k: out[k] for k in keep})
    y = V.target.to_numpy(float)

    def pin(p):
        d = y - p
        return np.maximum(.85 * d, -.15 * d)
    ci = {"prod_vs_current_pinball85": C.cluster_boot_diff(V.ws, pin(out["Production LQRv"][0.85]), pin(out["MC x 9/8 (current)"][0.85])),
          "chal_vs_prod_pinball85": C.cluster_boot_diff(V.ws, pin(out[chal][0.85]), pin(out["Production LQRv"][0.85])),
          "prod_vs_current_AE50": C.cluster_boot_diff(V.ws, np.abs(y - out["Production LQRv"][0.5]), np.abs(y - out["MC x 9/8 (current)"][0.5]))}
    cp = abs(test["all"][chal]["cov_P85"] - .85) <= abs(test["all"]["Production LQRv"]["cov_P85"] - .85)
    replace = ci["chal_vs_prod_pinball85"][1] < 0 and cp
    for k in keep:
        log("[f2 test 2021]", k, {m: round(test["all"][k][m], 3) for m in ("pinball85", "cov_P85", "MAE_P50_wd", "MedAE_P50_wd")})
    log("[f2 2021 CI]", ci, "replace:", replace)
    res["f2"] = dict(select_2020=sel, challenger=chal, test_2021=test, ci_2021=ci, replace=bool(replace),
                     n_test=int(len(V)), n_test_unseen=int(V.unseen.sum()), n_versions=int(V[["ws", "fv"]].drop_duplicates().shape[0]),
                     clipped_share_2021=float(fbs["Production LQRv"].mean()), n_train=int(len(Tr)))


def main():
    df = C.load()
    res = {}
    which = sys.argv[1:] or ["f1", "f2"]
    if "f2" in which:
        f2(df, res)
    if "f1" in which:
        f1(df, res)
    path = os.path.join(OUT, "r4_" + "_".join(which) + ".json")
    json.dump(res, open(path, "w"), indent=1, default=float)
    log("wrote", path)


if __name__ == "__main__":
    main()
