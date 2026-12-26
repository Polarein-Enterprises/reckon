"""Round 2, F1: hyper-parameter search (Optuna TPE) on the SEARCH split, then grouped time-series CV of every model's
best configuration. Resumable: finished searches / folds are cached in ml/out/r2/. Every trial and fold fit is logged
to ml/out/r2/runs.jsonl with its per-round / per-epoch train and validation loss and learning rate.

Usage: python ml/r2/10_f1_search_cv.py [search|cv|all] [Model,Model,...]
"""
from __future__ import annotations

import json
import os
import sys
import time

import numpy as np
import optuna

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402
from r2 import models as M  # noqa: E402

optuna.logging.set_verbosity(optuna.logging.WARNING)

N_TRIALS = dict(SizeMedian=1, LGBMQ=1, Ridge=12, AFT=10, LGBM=40, XGB=40, Cat=25, XGBAFT=30, RealMLP=10,
                TabMModel=6, FTT=5, AutoGluon=1)
ORDER = ["SizeMedian", "Ridge", "LGBMQ", "AFT", "LGBM", "XGB", "Cat", "XGBAFT", "RealMLP", "TabMModel", "FTT"]

DEFAULTS = dict(
    Ridge=dict(alpha=10.0), AFT=dict(lam=8.0),
    LGBM=dict(objective="l1", lr=.05, num_leaves=63, min_child_samples=50, subsample=.8, colsample=.8, l2=1.0, l1=1e-3,
              max_bin=255),
    XGB=dict(objective="reg:absoluteerror", lr=.05, max_depth=6, min_child_weight=5, subsample=.8, colsample=.8, l2=1.0,
             l1=1e-3, gamma=0.0),
    Cat=dict(loss="MAE", lr=.08, depth=6, l2=3.0, random_strength=1.0, bagging_temperature=1.0, border_count=254),
    XGBAFT=dict(dist="normal", scale=1.0, lr=.05, max_depth=6, min_child_weight=5, subsample=.8, colsample=.8, l2=1.0),
    RealMLP=dict(),  # pytabkit TD defaults
    TabMModel=dict(lr=1e-3, wd=1e-4, n_blocks=2, d_block=256, dropout=.1, n_bins=32, d_emb=16),
    FTT=dict(lr=3e-4, wd=1e-5, n_blocks=2, d_block=64, att_drop=.1, ffn_drop=.1),
)


def space(name, tr):
    p = _space(name, tr)
    if name not in ("SizeMedian", "LGBMQ", "AutoGluon"):
        p["drop_year"] = tr.suggest_categorical("drop_year", [False, True])
    return p


def _space(name, tr):
    if name == "Ridge":
        return dict(alpha=tr.suggest_float("alpha", 1e-2, 1e3, log=True))
    if name == "AFT":
        return dict(lam=tr.suggest_categorical("lam", [0.5, 2.0, 8.0, 32.0, 128.0]))
    if name == "LGBM":
        return dict(objective=tr.suggest_categorical("objective", ["l1", "huber", "l2"]),
                    lr=tr.suggest_float("lr", .01, .15, log=True), num_leaves=tr.suggest_int("num_leaves", 15, 255, log=True),
                    min_child_samples=tr.suggest_int("min_child_samples", 10, 400, log=True),
                    subsample=tr.suggest_float("subsample", .5, 1.0), colsample=tr.suggest_float("colsample", .4, 1.0),
                    l2=tr.suggest_float("l2", 1e-3, 30, log=True), l1=tr.suggest_float("l1", 1e-3, 30, log=True),
                    max_bin=tr.suggest_categorical("max_bin", [63, 255]))
    if name == "XGB":
        return dict(objective=tr.suggest_categorical("objective", ["reg:absoluteerror", "reg:squarederror", "reg:pseudohubererror"]),
                    lr=tr.suggest_float("lr", .01, .15, log=True), max_depth=tr.suggest_int("max_depth", 3, 10),
                    min_child_weight=tr.suggest_float("min_child_weight", 1, 100, log=True),
                    subsample=tr.suggest_float("subsample", .5, 1.0), colsample=tr.suggest_float("colsample", .4, 1.0),
                    l2=tr.suggest_float("l2", 1e-3, 30, log=True), l1=tr.suggest_float("l1", 1e-3, 30, log=True),
                    gamma=tr.suggest_float("gamma", 0, 1))
    if name == "Cat":
        return dict(loss=tr.suggest_categorical("loss", ["MAE", "RMSE", "Huber:delta=1.0"]),
                    lr=tr.suggest_float("lr", .02, .2, log=True), depth=tr.suggest_int("depth", 4, 10),
                    l2=tr.suggest_float("l2", 1, 30, log=True), random_strength=tr.suggest_float("random_strength", .1, 10, log=True),
                    bagging_temperature=tr.suggest_float("bagging_temperature", 0, 2),
                    border_count=tr.suggest_categorical("border_count", [128, 254]))
    if name == "XGBAFT":
        return dict(dist=tr.suggest_categorical("dist", ["normal", "logistic", "extreme"]),
                    scale=tr.suggest_float("scale", .5, 2.0, log=True), lr=tr.suggest_float("lr", .01, .15, log=True),
                    max_depth=tr.suggest_int("max_depth", 3, 10), min_child_weight=tr.suggest_float("min_child_weight", 1, 100, log=True),
                    subsample=tr.suggest_float("subsample", .5, 1.0), colsample=tr.suggest_float("colsample", .4, 1.0),
                    l2=tr.suggest_float("l2", 1e-3, 30, log=True))
    if name == "RealMLP":
        hs = tr.suggest_categorical("arch", ["3x256", "5x64", "1x512"])
        w, n = {"3x256": (256, 3), "5x64": (64, 5), "1x512": (512, 1)}[hs]
        return dict(lr=tr.suggest_float("lr", 2e-2, 3e-1, log=True), p_drop=tr.suggest_categorical("p_drop", [0.0, .15, .3]),
                    wd=tr.suggest_categorical("wd", [0.0, .02]), hidden_width=w, n_hidden_layers=n,
                    plr_sigma=tr.suggest_float("plr_sigma", .05, .5, log=True))
    if name == "TabMModel":
        return dict(lr=tr.suggest_float("lr", 1e-4, 3e-3, log=True), wd=tr.suggest_categorical("wd", [0.0, 1e-4, 1e-3, 1e-2]),
                    n_blocks=tr.suggest_int("n_blocks", 1, 3), d_block=tr.suggest_int("d_block", 64, 384, step=64),
                    dropout=tr.suggest_float("dropout", 0, .5), n_bins=tr.suggest_int("n_bins", 8, 64),
                    d_emb=tr.suggest_int("d_emb", 8, 32, step=8))
    if name == "FTT":
        return dict(lr=tr.suggest_float("lr", 3e-5, 1e-3, log=True), wd=tr.suggest_float("wd", 1e-6, 1e-3, log=True),
                    n_blocks=tr.suggest_int("n_blocks", 1, 3), d_block=tr.suggest_categorical("d_block", [32, 64, 96]),
                    att_drop=tr.suggest_float("att_drop", 0, .4), ffn_drop=tr.suggest_float("ffn_drop", 0, .4))
    return {}


def _curve(m, step=1):
    c = m.curve
    if len(c) > 600:  # thin very long boosting curves for the log (keep best point)
        keep = set(np.linspace(0, len(c) - 1, 600).astype(int)) | {m.best_iter or 0}
        c = [r for i, r in enumerate(c) if i in keep]
    return [{k: (round(v, 6) if isinstance(v, float) else v) for k, v in r.items()} for r in c]


def evaluate(name, params, fit, inner, vs, vu):
    m = M.REGISTRY[name](**params).fit(fit, inner)
    ms, mu = C.metrics(vs.cycle_wd, m.predict(vs)), C.metrics(vu.cycle_wd, m.predict(vu))
    return m, ms, mu


def search(df, names):
    _, pool, vs, vu, cut = C.splits(df)[0]
    fit, inner = C.make_fit(pool, cut)
    for name in names:
        path = os.path.join(C.OUT, f"search_{name}.json")
        if os.path.exists(path):
            print("cached", path, flush=True)
            continue
        trials = []

        def objective(tr):
            params = space(name, tr)
            t = time.time()
            m, ms, mu = evaluate(name, dict(params, _budget=1500) if name in ("TabMModel", "FTT") else params,
                                 fit, inner, vs, vu)
            score = 0.5 * (ms["logMAE"] + mu["logMAE"])
            rec = dict(stage="search", model=name, trial=tr.number, params=params, score=score,
                       val_seen=ms, val_unseen=mu, n_iter=m.n_iter, best_iter=m.best_iter, secs=time.time() - t,
                       budget_hit=getattr(m, "budget_hit", False),
                       rows=dict(fit=len(fit), inner=len(inner), val_seen=len(vs), val_unseen=len(vu)))
            C.runlog(**rec, curve=_curve(m))
            trials.append(rec)
            print(f"[search] {name} #{tr.number} score={score:.4f} seen={ms['logMAE']:.4f} unseen={mu['logMAE']:.4f} "
                  f"iters={m.n_iter} best={m.best_iter} {time.time() - t:.0f}s {params}", flush=True)
            return score

        st = optuna.create_study(direction="minimize", sampler=optuna.samplers.TPESampler(seed=C.SEED, n_startup_trials=8))
        if name in DEFAULTS and DEFAULTS[name]:
            d = dict(DEFAULTS[name])
            if name == "RealMLP":
                d = {}
            st.enqueue_trial({k: v for k, v in d.items()}, skip_if_exists=True)
        if name == "AFT":  # small grid: evaluate every value once
            for lam in [0.5, 2.0, 8.0, 32.0, 128.0]:
                for dy in [False, True]:
                    st.enqueue_trial({"lam": lam, "drop_year": dy}, skip_if_exists=True)
        st.optimize(objective, n_trials=N_TRIALS[name])
        best = min(trials, key=lambda r: r["score"])
        json.dump(dict(model=name, best=best, trials=trials), open(path, "w"), indent=1, default=float)


def cv(df, names):
    sp = C.splits(df)[1:]
    for name in names:
        best = json.load(open(os.path.join(C.OUT, f"search_{name}.json")))["best"]["params"]
        for k, (fold, pool, vs, vu, cut) in enumerate(sp):
            path = os.path.join(C.OUT, f"cv_{name}_{fold}.json")
            if os.path.exists(path):
                print("cached", path, flush=True)
                continue
            fit, inner = C.make_fit(pool, cut)
            t = time.time()
            m, ms, mu = evaluate(name, best, fit, inner, vs, vu)
            rec = dict(stage="cv", model=name, fold=fold, cut=str(cut.date()), params=best, val_seen=ms, val_unseen=mu,
                       n_iter=m.n_iter, best_iter=m.best_iter, secs=time.time() - t,
                       rows=dict(fit=len(fit), inner=len(inner), val_seen=len(vs), val_unseen=len(vu)))
            C.runlog(**rec, curve=_curve(m))
            json.dump(rec, open(path, "w"), indent=1, default=float)
            print(f"[cv] {name} {fold} seen={ms['logMAE']:.4f}/{ms['MAE_wd']:.2f}wd unseen={mu['logMAE']:.4f}/"
                  f"{mu['MAE_wd']:.2f}wd cov80={mu['cov_P10_P90']:.3f} {time.time() - t:.0f}s", flush=True)


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "all"
    names = sys.argv[2].split(",") if len(sys.argv) > 2 else ORDER
    df = C.load()
    if what in ("search", "all"):
        search(df, names)
    if what in ("cv", "all"):
        cv(df, names)
