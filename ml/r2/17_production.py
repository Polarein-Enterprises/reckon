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


# Round 4 (ml/r4/22_new_workspace_calibration.py): added to the P85 shift so P85 covers 85% of tasks in workspaces the
# model never saw, chosen on 2020 (2021 check: 75% -> 82%, open tasks counted half). P50 is left as fitted: the same
# offset there raised its error on finished 2021 tasks (MAE 15.64 -> 15.81 working days).
# 1.7.0 (ml/r5/32_label.py, 36_label_confirm.py): the duration model is fitted on the engine's own day count, working
# days in [start, finish] (same day = 1), and its P85 offset was re-chosen on 2020 for that count.
NEW_WS_OFFSET_085 = json.load(open(os.path.join(os.path.dirname(C.OUT), "r5", "r5_label.json")))["select_2020"]["offset_new"]


def start_finish_days(df):
    """Working days (Mon-Fri) in [start, finish], at least 1; NaN for open tasks."""
    a = pd.to_datetime(df.t0).values.astype("datetime64[D]")
    b = pd.to_datetime(df.done).values.astype("datetime64[D]")
    out = np.full(len(df), np.nan)
    ok = df.event.to_numpy() & ~np.isnat(b)
    out[ok] = np.maximum(1, np.busday_count(a[ok], b[ok] + np.timedelta64(1, "D")))
    return out


class LGBMR(M.LGBM):
    """LightGBM on the Reckon inputs, round-2 tuned settings (Round 4 challenger, same class as ml/r4/20_r4.py)."""
    name = "LightGBM, Reckon inputs"

    def __init__(self, **p):
        super().__init__(**p)
        self.feats = list(RFEATS)


class Blend(M.Base):
    """Round 4 winner: mean of the ridge and LightGBM log centres, conformal shifts on the blended centre."""
    name = "Ridge + LightGBM blend, Reckon inputs"

    def __init__(self, alpha, lgbm_params):
        super().__init__()
        self.r = RidgeR(alpha=alpha)
        self.g = LGBMR(**lgbm_params)
        self.feats = list(RFEATS)

    def _fit(self, fit, inner):
        self.r.fit(fit, inner)
        self.g.fit(fit, inner)

    def _center(self, d):
        return 0.5 * (self.r._center(d)[0] + self.g._center(d)[0]), None


MISSING = {"None": 0, "Zero": 1, "NaN": 2}


def dump_trees(lg):
    """LightGBM trees (first best_iter) as flat arrays the engines walk (27.2.2). Node arrays: f feature index,
    t threshold, l/r child (>= 0 internal node, < 0 leaf ~index), m = 2 x missing type (0 None, 1 Zero, 2 NaN) +
    default_left; v leaf values (raw score; the base score is inside the first tree's leaves)."""
    info = lg.m.booster_.dump_model(num_iteration=lg.best_iter)["tree_info"]
    out = []
    for t in info:
        f, th, lc, rc, mm, v = [], [], [], [], [], []

        def walk(nd):
            if "leaf_value" in nd:
                v.append(float(nd["leaf_value"]))
                return ~(len(v) - 1)
            assert nd["decision_type"] == "<=", nd["decision_type"]
            i = len(f)
            f.append(int(nd["split_feature"]))
            th.append(float(nd["threshold"]))
            lc.append(0)
            rc.append(0)
            mm.append(2 * MISSING[nd["missing_type"]] + (1 if nd["default_left"] else 0))
            lc[i] = walk(nd["left_child"])
            rc[i] = walk(nd["right_child"])
            return i
        walk(t["tree_structure"])
        out.append(dict(f=f, t=th, l=lc, r=rc, m=mm, v=v))
    return out


def tree_predict(trees, X, snap=False):
    """Reference walk of dump_trees (float32 inputs, as LightGBM saw them in training)."""
    X = np.asarray(X, float)
    if snap:  # the engines' 2^-20 grid (27.2.2)
        X = np.where(np.isnan(X), X, np.floor(X * 1048576.0 + 0.5) / 1048576.0)
    X = X.astype(np.float32).astype(float)
    out = np.zeros(len(X))
    for k, x in enumerate(X):
        s = 0.0
        for tr in trees:
            if not tr["f"]:
                s += tr["v"][0]
                continue
            i = 0
            while i >= 0:
                fv = x[tr["f"][i]]
                mt, dl = divmod(tr["m"][i], 2)
                if np.isnan(fv) and mt != 2:
                    fv = 0.0
                if (mt == 1 and -1e-35 <= fv <= 1e-35) or (mt == 2 and np.isnan(fv)):
                    i = tr["l"][i] if dl else tr["r"][i]
                else:
                    i = tr["l"][i] if fv <= tr["t"][i] else tr["r"][i]
            s += tr["v"][~i]
        out[k] = s
    return out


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
    dfi = df.assign(cycle_wd=start_finish_days(df))  # 1.7.0: target on [start, finish]
    pfit, pinner = C.make_fit(dfi[dfi.t0 < cut], cut)
    pfit.loc[~pfit.ev_obs, "y_obs"] += 1  # censored: still running on the cut day, so at least age + 1 on [s, f]
    gp = dict(json.load(open(os.path.join(C.OUT, "search_LGBM.json")))["best"]["params"])
    gp.pop("drop_year", None)
    b = Blend(alpha, gp).fit(pfit, pinner)
    m = b.r
    trees = dump_trees(b.g)
    chk = pinner.sample(min(3000, len(pinner)), random_state=C.SEED)
    gap = float(np.max(np.abs(tree_predict(trees, b.g.X(chk)) - b.g._center(chk)[0])))
    print("[f1 production] trees", len(trees), "max |walk - lightgbm|", gap, flush=True)
    assert gap < 1e-9, gap
    snapped = float(np.max(np.abs(tree_predict(trees, b.g.X(chk), snap=True) - b.g._center(chk)[0])))
    print("[f1 production] max |snapped walk - lightgbm|", snapped, flush=True)
    d = M.done(pfit)
    Xd = m.X(d).astype(float)  # 27.2.2: inputs are clipped to the range of the fitted tasks (NaN stays missing)
    lo, hi = np.nanmin(Xd, axis=0), np.nanmax(Xd, axis=0)
    gm = float(np.median(np.log(df.loc[df.event, "cycle_wd"].to_numpy(float))))
    res["f1"] = dict(posthoc_cv=cv, posthoc_fresh=fr, alpha=alpha)
    return dict(
        method="mean of ridge and LightGBM centres on log working days in [start, finish] + split-conformal shifts (Rounds 4-5)",
        day_count="start_finish_inclusive",
        features=RFEATS, mean=[float(x) for x in m.mu], sd=[float(x) for x in m.sd],
        coef=[float(x) for x in m.m.coef_], intercept=float(m.m.intercept_),
        shifts={str(k): float(v) + (NEW_WS_OFFSET_085 if k == 0.85 else 0.0) for k, v in b.shifts.items()},
        new_workspace_offset_085=NEW_WS_OFFSET_085,
        ridge_shifts={str(k): float(v) for k, v in m.shifts.items()},
        gbm=dict(params=gp, best_iter=int(b.g.best_iter), n_trees=len(trees), trees=trees),
        pace_prior_log=gm, pace_shrink_team=5, pace_shrink_person=10,
        n_train=int(len(d)), n_inner=int(len(pinner)), alpha=alpha,
        feature_means_for_missing={f: float(x) for f, x in zip(RFEATS, m.mu)},
        lo=[float(x) for x in lo], hi=[float(x) for x in hi],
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
    # 27.1.4 range rule: the engine answers only for inputs inside [lo, hi] of every origin used here
    out["lo"] = [float(x) for x in Tr[feats].min()]
    out["hi"] = [float(x) for x in Tr[feats].max()]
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
        for q in QS:
            V[f"MC98{int(q * 100)}"] = V[f"B{int(q * 100)}"] * 9 / 8
        for tag, feats in [("LQR", F2.OFEATS), ("LQRv", PFEATS)]:
            P = lqr_fit(O[tm].dropna(subset=feats), feats)
            pr = lqr_predict(P, V.fillna({f: 0 for f in feats}))
            if tag == "LQRv":  # the engine clips inputs to the fitted range (27.1.2)
                X = V[feats].to_numpy(float)
                out = ((X < np.array(P["lo"])) | (X > np.array(P["hi"]))).any(axis=1)
                rows.setdefault("clipped_share", {})[name] = float(out.mean())
                pr = lqr_predict(P, V.assign(**{f: np.clip(X[:, i], P["lo"][i], P["hi"][i]) for i, f in enumerate(feats)}).fillna({f: 0 for f in feats}))
            for q in QS:
                V[f"{tag}{int(q * 100)}"] = pr[q]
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
    json.dump(model, open(OUT_JSON, "w"), separators=(",", ":"))  # compact: the engine bundles this file
    json.dump(res, open(os.path.join(C.OUT, "production_checks.json"), "w"), indent=1, default=float)
    C.runlog(stage="production", checks=res)
    print("wrote", OUT_JSON)


if __name__ == "__main__":
    main()
