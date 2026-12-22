"""Round 2, F1: ONE pass over the fresh holdout (t0 in 2020, never scored before), every model with its searched
configuration, fitted on all non-UNSEEN workspaces with outcomes known at 2020-01-01.

Pre-registered decision rule (written before this script was run):
  candidate  = the non-baseline model with the lowest mean CV logMAE on unseen-workspace folds (chosen from CV only).
  recommend  = candidate beats BOTH Reckon's current method (median by size) AND ridge on UNSEEN workspaces of the fresh
               holdout: workspace-cluster bootstrap 90% CI of the MAE (working days) difference entirely below 0 against
               each, AND the same for logMAE; and it is not worse than either on seen workspaces (point MAE).
  Otherwise: "nothing wins".
"""
from __future__ import annotations

import glob
import hashlib
import json
import os
import sys
import time

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402
from r2 import models as M  # noqa: E402

MODELS = ["SizeMedian", "Ridge", "LGBMQ", "AFT", "LGBM", "XGB", "Cat", "XGBAFT", "RealMLP", "TabMModel", "FTT", "AutoGluon"]
BASE = ["SizeMedian", "Ridge"]


def cv_table():
    rows = {}
    for f in glob.glob(os.path.join(C.OUT, "cv_*_cv*.json")):
        r = json.load(open(f))
        d = rows.setdefault(r["model"], dict(unseen=[], seen=[], unseen_mae=[], seen_mae=[]))
        d["unseen"].append(r["val_unseen"]["logMAE"])
        d["seen"].append(r["val_seen"]["logMAE"])
        d["unseen_mae"].append(r["val_unseen"]["MAE_wd"])
        d["seen_mae"].append(r["val_seen"]["MAE_wd"])
    return {m: {k: float(np.mean(v)) for k, v in d.items()} | {"folds": len(d["unseen"])} for m, d in rows.items()}


def importance(m, samp):
    """Normalised importance of the recommended/candidate model: mean |SHAP| for tree models, |coef| for linear."""
    X = samp[m.feats]
    try:
        import shap
        if isinstance(m, M.LGBM):
            sv = shap.TreeExplainer(m.m).shap_values(X)
            return "mean |SHAP| (log time)", dict(zip(m.feats, np.abs(sv).mean(0)))
        if isinstance(m, M.XGB):
            import xgboost as xgb
            sv = m.m.predict(xgb.DMatrix(X), pred_contribs=True, iteration_range=(0, m.best_iter + 1))[:, :-1]
            return "mean |SHAP| (log time)", dict(zip(m.feats, np.abs(sv).mean(0)))
        if isinstance(m, M.Cat):
            from catboost import Pool
            sv = m.m.get_feature_importance(Pool(X), type="ShapValues")[:, :-1]
            return "mean |SHAP| (log time)", dict(zip(m.feats, np.abs(sv).mean(0)))
    except Exception as e:  # noqa: BLE001
        print("shap failed", e)
    if hasattr(m, "importance"):
        return "native importance", m.importance()
    return None, {}


def perm_importance(m, d, n_rep=2, seed=C.SEED):
    """Permutation importance on logMAE (model-agnostic; used for neural / ensemble candidates)."""
    rng = np.random.default_rng(seed)
    y = np.log(d.cycle_wd.to_numpy(float))
    base = np.mean(np.abs(m.predict(d)[0.5] - y))
    out = {}
    for f in C.ALL:
        inc = []
        for _ in range(n_rep):
            dd = d.copy()
            dd[f] = rng.permutation(dd[f].to_numpy())
            inc.append(np.mean(np.abs(m.predict(dd)[0.5] - y)) - base)
        out[f] = float(max(0.0, np.mean(inc)))
    return "permutation increase in logMAE", out


def main():
    t0 = time.time()
    df = C.load()
    pool, fs, fu = C.fresh(df)
    fit, inner = C.make_fit(pool, C.FINAL_CUT)
    ids = "\n".join(sorted(pd.concat([fs, fu]).key.astype(str)))
    cvt = cv_table()
    cand = min([m for m in cvt if m not in BASE], key=lambda m: cvt[m]["unseen"])
    res = dict(design=C.__doc__, rows=dict(fit=len(fit), fit_done=int(fit.ev_obs.sum()), inner=len(inner),
                                           fresh_seen=len(fs), fresh_unseen=len(fu),
                                           unseen_workspaces=int(fu.ws.nunique()), seen_workspaces=int(fs.ws.nunique())),
               fresh_ids_sha256=hashlib.sha256(ids.encode()).hexdigest(), cv=cvt, candidate=cand, fresh={}, models={})
    preds = {"seen": fs[["ws", "key", "cycle_wd", "size_class", "points", "repo"]].copy(),
             "unseen": fu[["ws", "key", "cycle_wd", "size_class", "points", "repo"]].copy()}
    fitted = {}
    for name in MODELS:
        sp = os.path.join(C.OUT, f"search_{name}.json")
        if not os.path.exists(sp):
            print("skip (no search)", name)
            continue
        params = json.load(open(sp))["best"]["params"]
        t = time.time()
        m = M.REGISTRY[name](**params).fit(fit, inner)
        fitted[name] = m
        r = {}
        for part, d in [("seen", fs), ("unseen", fu)]:
            q = m.predict(d)
            r[part] = C.metrics(d.cycle_wd, q)
            for tau in C.TAUS:
                preds[part][f"q{int(tau * 100)}::{name}"] = np.exp(q[tau])
        res["fresh"][name] = r
        res["models"][name] = dict(params=params, n_iter=m.n_iter, best_iter=m.best_iter, secs=time.time() - t,
                                   shifts=m.shifts)
        C.runlog(stage="final", model=name, params=params, fresh_seen=r["seen"], fresh_unseen=r["unseen"],
                 n_iter=m.n_iter, best_iter=m.best_iter, secs=time.time() - t,
                 curve=[{k: (round(v, 6) if isinstance(v, float) else v) for k, v in c.items()} for c in m.curve[:6000]])
        print(f"[fresh] {name} seen MAE={r['seen']['MAE_wd']:.2f} log={r['seen']['logMAE']:.4f} | unseen MAE="
              f"{r['unseen']['MAE_wd']:.2f} log={r['unseen']['logMAE']:.4f} cov80={r['unseen']['cov_P10_P90']:.3f} "
              f"{time.time() - t:.0f}s", flush=True)
    # bootstrap CIs vs both baselines, every model, both parts
    for part, d in [("seen", fs), ("unseen", fu)]:
        P = preds[part]
        y = P.cycle_wd.to_numpy(float)
        for name in res["fresh"]:
            ci = {}
            for b in BASE:
                ae_m = np.abs(P[f"q50::{name}"] - y)
                ae_b = np.abs(P[f"q50::{b}"] - y)
                le_m = np.abs(np.log(P[f"q50::{name}"]) - np.log(y))
                le_b = np.abs(np.log(P[f"q50::{b}"]) - np.log(y))
                ci[f"MAE_diff_vs_{b}_90CI"] = C.cluster_boot_diff(P.ws, ae_m, ae_b)
                ci[f"logMAE_diff_vs_{b}_90CI"] = C.cluster_boot_diff(P.ws, le_m, le_b)
            res["fresh"][name][part]["ci"] = ci
            res["fresh"][name][part]["MAE_wd_90CI"] = C.cluster_boot_diff(P.ws, np.abs(P[f"q50::{name}"] - y), np.zeros(len(y)))
    # decision
    u, s = res["fresh"][cand]["unseen"], res["fresh"][cand]["seen"]
    wins = all(u["ci"][f"{k}_diff_vs_{b}_90CI"][1] < 0 for b in BASE for k in ("MAE", "logMAE"))
    not_worse_seen = all(s["MAE_wd"] <= res["fresh"][b]["seen"]["MAE_wd"] for b in BASE)
    res["decision"] = dict(candidate=cand, beats_both_on_unseen_with_CI=bool(wins), not_worse_on_seen=bool(not_worse_seen),
                           recommend=bool(wins and not_worse_seen))
    # importance for the candidate (and for LGBM, the round-1 family, for continuity)
    samp = fit[fit.ev_obs].sample(min(20000, int(fit.ev_obs.sum())), random_state=C.SEED)
    imp = {}
    for name in dict.fromkeys([cand, "LGBM", "Ridge"]):
        if name not in fitted:
            continue
        kind, v = importance(fitted[name], samp)
        if kind is None or isinstance(fitted[name], (M._Torch, M.RealMLP, M.AutoGluon)):
            kind, v = perm_importance(fitted[name], fu.sample(min(4000, len(fu)), random_state=C.SEED))
        tot = sum(abs(x) for x in v.values()) or 1.0
        imp[name] = dict(kind=kind, share={k: float(abs(x) / tot) for k, x in v.items()})
    res["importance"] = imp
    json.dump(dict(model=cand, kind=imp.get(cand, {}).get("kind"), share=imp.get(cand, {}).get("share", {})),
              open(os.path.join(C.OUT, "importance.json"), "w"), indent=1)
    pd.concat([preds["seen"].assign(part="seen"), preds["unseen"].assign(part="unseen")]).to_parquet(
        os.path.join(C.OUT, "f1_fresh_predictions.parquet"), index=False)
    res["runtime_s"] = time.time() - t0
    json.dump(res, open(os.path.join(C.OUT, "f1_fresh.json"), "w"), indent=1, default=float)
    print(json.dumps(res["decision"]))


if __name__ == "__main__":
    main()
