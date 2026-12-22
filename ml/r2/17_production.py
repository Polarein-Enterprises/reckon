"""Production models for Reckon's engine, restricted to inputs Reckon actually stores.

The owner asked for only the best model to be built in. The round-2 winners use some inputs that Reckon's task
records do not have (Jira priority, labels, components, comments, issue type, reporter, issue links, description).
Their workspace-level paces also come from whole Jira projects. This script therefore:

  F1  refits ridge (the F1 winner under the rule: nothing beats it) on the Reckon-computable subset RFEATS, and
  F2  refits the linear quantile regression with `team_pace` replaced by `vpace`, the pace of the project's own
      completions before the origin (shrunk to the global median, like team_pace). Reckon can compute this inside
      one project.

Each refit is checked against Reckon's current method under the same protocol (CV folds, then the 2020 holdout).
These checks are POST-HOC: the 2020 holdout was already scored in round 2, so they confirm that the restricted
model keeps the win. They do not select it. Then each is fitted on ALL data (every workspace, every year with
outcomes) and exported to packages/metrics/src/learned/models.json for the TypeScript engine and math-ref.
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
_s = importlib.util.spec_from_file_location("f2r2", os.path.join(ROOT, "ml", "r2", "12_f2.py"))
F2 = importlib.util.module_from_spec(_s)
_s.loader.exec_module(F2)

# Inputs Reckon stores (TaskInput: points_c / size, estimate_hours_c, title, created/started/completed, due_date,
# assignees, assignee events). Workspace-level counts come from all projects passed to the engine.
RFEATS = ["log_points", "has_points", "log_est_h", "has_est", "title_len", "log_wip", "person_pace", "person_n",
          "team_pace", "log_wait", "log_assign_lag", "has_due", "due_slack", "thr_regime", "scope_week", "log_open",
          "log_age", "dow"]
PFEATS = [("vpace" if f == "team_pace" else f) for f in F2.OFEATS]
QS = F2.QS
OUT_JSON = os.path.join(ROOT, "packages", "metrics", "src", "learned", "models.json")


class RidgeR(M.Ridge):
    name = "Ridge, Reckon inputs"

    def __init__(self, **p):
        super().__init__(**p)
        self.feats = list(RFEATS)


def f1(df, res):
    alpha = json.load(open(os.path.join(C.OUT, "search_Ridge.json")))["best"]["params"]["alpha"]
    cv = []
    for fold, pool, vs, vu, cut in C.splits(df)[1:]:
        fit, inner = C.make_fit(pool, cut)
        row = {"fold": fold}
        for nm, m in [("RidgeR", RidgeR(alpha=alpha)), ("SizeMedian", M.SizeMedian())]:
            m.fit(fit, inner)
            row[nm] = {p: C.metrics(v.cycle_wd, m.predict(v)) for p, v in [("seen", vs), ("unseen", vu)]}
        full = json.load(open(os.path.join(C.OUT, f"cv_Ridge_{fold}.json")))
        row["Ridge36"] = {"seen": full["val_seen"], "unseen": full["val_unseen"]}
        cv.append(row)
        print("[f1 cv]", fold, {k: round(row[k]["unseen"]["MAE_wd"], 2) for k in ("RidgeR", "Ridge36", "SizeMedian")}, flush=True)
    tr, vs, vu = C.fresh(df)
    fit, inner = C.make_fit(tr[tr.t0 < C.FINAL_CUT], C.FINAL_CUT)
    fr = {}
    preds = {}
    for nm, m in [("RidgeR", RidgeR(alpha=alpha)), ("SizeMedian", M.SizeMedian()), ("Ridge36", M.Ridge(alpha=alpha, drop_year=True))]:
        m.fit(fit, inner)
        preds[nm] = {p: m.predict(v) for p, v in [("seen", vs), ("unseen", vu)]}
        fr[nm] = {p: C.metrics(v.cycle_wd, preds[nm][p]) for p, v in [("seen", vs), ("unseen", vu)]}
    for p, v in [("seen", vs), ("unseen", vu)]:
        y = v.cycle_wd.to_numpy(float)
        ae = {k: np.abs(np.exp(preds[k][p][0.5]) - y) for k in preds}
        le = {k: np.abs(preds[k][p][0.5] - np.log(y)) for k in preds}
        fr["RidgeR"][p]["ci"] = {
            "MAE_diff_vs_SizeMedian_90CI": C.cluster_boot_diff(v.ws, ae["RidgeR"], ae["SizeMedian"]),
            "logMAE_diff_vs_SizeMedian_90CI": C.cluster_boot_diff(v.ws, le["RidgeR"], le["SizeMedian"]),
            "MAE_diff_vs_Ridge36_90CI": C.cluster_boot_diff(v.ws, ae["RidgeR"], ae["Ridge36"]),
        }
    print("[f1 fresh post-hoc] unseen MAE", {k: round(fr[k]["unseen"]["MAE_wd"], 2) for k in fr},
          fr["RidgeR"]["unseen"]["ci"], flush=True)
    # production fit: every workspace, outcomes up to the dump
    cut = df.done.max().normalize() + pd.Timedelta(days=1)
    pfit, pinner = C.make_fit(df[df.t0 < cut], cut)
    m = RidgeR(alpha=alpha).fit(pfit, pinner)
    d = M.done(pfit)
    gm = float(np.median(np.log(df.loc[df.event, "cycle_wd"].to_numpy(float))))
    res["f1"] = dict(posthoc_cv=cv, posthoc_fresh=fr, alpha=alpha)
    return dict(
        method="ridge on log working-day cycle time + split-conformal shifts",
        features=RFEATS, mean=[float(x) for x in m.mu], sd=[float(x) for x in m.sd],
        coef=[float(x) for x in m.m.coef_], intercept=float(m.m.intercept_),
        shifts={str(k): float(v) for k, v in m.shifts.items()},
        pace_prior_log=gm, pace_shrink_team=5, pace_shrink_person=10,
        n_train=int(len(d)), n_inner=int(len(pinner)), alpha=alpha,
        feature_means_for_missing={f: float(x) for f, x in zip(RFEATS, m.mu)},
    )


def vpace(df, O, gm):
    by = {k: g for k, g in df[df.fixversion.notna()].groupby(["ws", "fixversion"])}
    out = []
    for r in O.itertuples(index=False):
        g = by[(r.ws, r.fv)]
        ly = np.log(g.loc[g.done < r.origin, "cycle_wd"].to_numpy(float))
        out.append((ly.sum() + 5 * gm) / (len(ly) + 5))
    return np.array(out)


def lqr_fit(Tr, feats):
    """fit_direct('LQR') with the parameters kept (same split: last 25% of origins by date for the shifts)."""
    from sklearn.linear_model import QuantileRegressor
    Tr = Tr.sort_values("origin")
    k = int(len(Tr) * .75)
    a, b = Tr.iloc[:k], Tr.iloc[k:]
    ya, yb = np.log1p(a.target), np.log1p(b.target)
    mu, sd = a[feats].mean(), a[feats].std() + 1e-9
    out = dict(features=feats, mean=[float(x) for x in mu], sd=[float(x) for x in sd], q={})
    for q in QS:
        m = QuantileRegressor(quantile=q, alpha=1e-3, solver="highs").fit((a[feats] - mu) / sd, ya)
        sh = F2.shift(yb, m.predict((b[feats] - mu) / sd), q)
        out["q"][str(q)] = dict(coef=[float(x) for x in m.coef_], intercept=float(m.intercept_), shift=sh)
    out["n_fit"], out["n_shift"] = int(len(a)), int(len(b))
    return out


def lqr_predict(P, D):
    Z = (D[P["features"]].to_numpy(float) - np.array(P["mean"])) / np.array(P["sd"])
    cols = [np.expm1(Z @ np.array(P["q"][str(q)]["coef"]) + P["q"][str(q)]["intercept"] + P["q"][str(q)]["shift"]) for q in QS]
    s = np.sort(np.column_stack(cols), axis=1)
    return {q: np.maximum(s[:, i], 0) for i, q in enumerate(QS)}


def f2(df, res):
    O = pd.read_parquet(os.path.join(C.OUT, "f2_origins.parquet")).dropna(subset=["B50"]).reset_index(drop=True)
    gm = float(np.median(np.log(df.loc[df.event, "cycle_wd"].to_numpy(float))))
    O["vpace"] = vpace(df, O, gm)
    base = ~O.unseen
    rows = {}
    checks = [(str(yr), F2.Y(f"{yr}-01-01"), k) for k, yr in enumerate([2017, 2018, 2019])] + [("fresh2020", C.FINAL_CUT, None)]
    for name, cut, k in checks:
        tm = base & (O.last < cut) & ((O.cvg != k) if k is not None else True)
        if k is None:
            vm = (O.origin >= cut) & (O.origin < C.FRESH_END)
        else:
            vm = base & (O.origin >= cut) & (O.origin < cut + C.M12) & (O.last < cut + C.M12)
        V = O[vm].copy()
        for tag, feats in [("LQR", F2.OFEATS), ("LQRv", PFEATS)]:
            P = lqr_fit(O[tm].dropna(subset=feats), feats)
            pr = lqr_predict(P, V.fillna({f: 0 for f in feats}))
            for q in QS:
                V[f"{tag}{int(q * 100)}"] = pr[q]
        for q in QS:
            V[f"MC98{int(q * 100)}"] = V[f"B{int(q * 100)}"] * 9 / 8
        unseen = (V.cvg == k) if k is not None else V.unseen
        rows[name] = {part: {t: F2.score(V[pm], t) for t in ("MC98", "LQR", "LQRv")}
                      for part, pm in [("all", unseen | ~unseen), ("unseen", unseen)]}
        if k is None:
            y = V.target.to_numpy(float)
            pin = lambda p: np.maximum(.85 * (y - p), -.15 * (y - p))  # noqa: E731
            rows[name]["ci_all"] = {
                "pinball85_LQRv_vs_MC98_90CI": C.cluster_boot_diff(V.ws, pin(V.LQRv85.to_numpy()), pin(V.MC9885.to_numpy())),
                "pinball85_LQRv_vs_LQR_90CI": C.cluster_boot_diff(V.ws, pin(V.LQRv85.to_numpy()), pin(V.LQR85.to_numpy())),
                "AE50_LQRv_vs_MC98_90CI": C.cluster_boot_diff(V.ws, np.abs(y - V.LQRv50.to_numpy()), np.abs(y - V.MC9850.to_numpy())),
            }
        print("[f2]", name, {t: (round(rows[name]["all"][t]["pinball85"], 2), round(rows[name]["all"][t]["cov_P85"], 3))
                             for t in ("MC98", "LQR", "LQRv")}, flush=True)
    res["f2"] = dict(posthoc=rows)
    P = lqr_fit(O.dropna(subset=PFEATS), PFEATS)  # production: every origin with an outcome
    P.update(method="linear quantile regression on log(1 + working days to finish) + split-conformal shifts",
             quantiles=QS, pace_prior_log=gm, pace_shrink=5, window_days=F2.f2.WINDOW, runs=F2.RUNS,
             max_days=int(F2.f2.MAXDAYS), min_done=5, min_remaining=3, scope_lookback_calendar_days=84,
             feature_order_note="log_B* use an item-count Monte Carlo over the last window_days working days")
    return P


def main():
    df = C.load()
    res = {}
    m1 = f1(df, res)
    m2 = f2(df, res)
    model = dict(schema="reckon.learned_models.v1", source="The Public Jira Dataset v7 (CC BY 4.0), round 2",
                 generated_by="ml/r2/17_production.py", task_duration=m1, finish_date=m2)
    os.makedirs(os.path.dirname(OUT_JSON), exist_ok=True)
    json.dump(model, open(OUT_JSON, "w"), indent=1)
    json.dump(res, open(os.path.join(C.OUT, "production_checks.json"), "w"), indent=1, default=float)
    C.runlog(stage="production", checks=res)
    print("wrote", OUT_JSON)


if __name__ == "__main__":
    main()
