"""Round 2, F2: project (fix-version) finish date, 10,000-run Monte Carlo methods vs learned alternatives.

Origins as in round 1 (25/50/75% of each version's span, >= 5 done and >= 3 remaining, whole version finished).
Target: working days from origin to the version's last completion.

Methods (P50 / P85 / P95):
  MC98    MC x 9/8                   Reckon's current method (throughput Monte Carlo x 9/8)
  MCF     MC x fitted factor          per-quantile multiplicative split-conformal factor (round-1 baseline b)
  TAFT    task-level MC, hier. AFT    started tasks from the AFT (truncated at age) + throughput for unstarted, conformal
  TGBM    task-level MC, LightGBM     same, task time = LightGBM centre + inner-slice residual, truncated at age, conformal
  LQR     linear quantile regression on origin features (log target), split-conformal  ('ridge' analogue)
  DGBM    LightGBM quantile regression on origin features (log target), searched, split-conformal (CQR)

Design (mirrors F1): search split = origins in 2016 (fit on versions finished before 2016); CV folds = origin years
2017, 2018, 2019, fit on versions finished before the fold year with cv-group k held out (seen / unseen);
fresh holdout = origins in 2020 (versions finished by the dump), fitted on everything finished before 2020-01-01 in
non-UNSEEN workspaces. Every MC uses 10,000 runs. Factors and conformal shifts use only origins before the cut.
"""
from __future__ import annotations

import importlib.util
import itertools
import json
import os
import sys
import time

import numpy as np
import pandas as pd
from scipy.stats import norm

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402
from r2 import models as M  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_s = importlib.util.spec_from_file_location("f2r1", os.path.join(HERE, "07_finish_mc.py"))
f2 = importlib.util.module_from_spec(_s)
_s.loader.exec_module(f2)
QS = [0.5, 0.85, 0.95]
RUNS = f2.RUNS
Y = pd.Timestamp
OFEATS = ["log_n_done", "log_n_rem", "log_n_started", "log_n_unstarted", "thr60", "thr20", "log_age_wd",
          "log_scope60", "mean_log_age_open", "team_pace", "log_B50", "log_B85", "log_B95", "share_started"]
GRID = [dict(num_leaves=nl, n_estimators=ne, min_child_samples=mc, learning_rate=.05)
        for nl, ne, mc in itertools.product([4, 8, 16], [100, 300, 600], [10, 30])]


def all_origins(df):
    o = f2.origins(df, Y("2005-01-01"), Y("2021-01-01"))
    o["unseen"] = o.ws.map(df.groupby("ws").unseen_r2.first())
    o["cvg"] = o.ws.map(df.groupby("ws").cvg.first())
    o["last"] = o.apply(lambda r: r.origin + pd.offsets.BDay(int(r.target)), axis=1)
    return o.reset_index(drop=True)


def origin_features(df, o):
    """Features known at the origin (no use of the version's end or of the origin's span fraction).
    team_pace comes from the latest task started before the origin (round-2 leak fix)."""
    rows = []
    by = {k: g for k, g in df[df.fixversion.notna()].groupby(["ws", "fixversion"])}
    for r in o.itertuples(index=False):
        g = by[(r.ws, r.fv)]
        oo = r.origin
        oi = f2.bday_index(pd.Series([oo]))[0]
        done = g[g.done < oo]
        di = f2.bday_index(done.done)
        open_ = g[(g.done >= oo) & (g.created < oo)]
        started = open_[open_.t0 < oo]
        age_open = np.busday_count(started.t0.values.astype("datetime64[D]"), np.datetime64(oo.date())) if len(started) else []
        b = f2.throughput_days(di, oi, len(open_))
        rows.append(dict(log_n_done=np.log1p(len(done)), log_n_rem=np.log1p(len(open_)),
                         log_n_started=np.log1p(len(started)), log_n_unstarted=np.log1p(len(open_) - len(started)),
                         thr60=float(((di >= oi - 60) & (di < oi)).sum()) / 60, thr20=float(((di >= oi - 20) & (di < oi)).sum()) / 20,
                         log_age_wd=np.log1p(max(0, np.busday_count(g.t0.min().date(), oo.date()))),
                         log_scope60=np.log1p(int(((g.created >= oo - pd.Timedelta(days=84)) & (g.created < oo)).sum())),
                         mean_log_age_open=float(np.mean(np.log1p(age_open))) if len(started) else 0.0,
                         team_pace=float(g[g.t0 < oo].sort_values("t0").team_pace.iloc[-1]), share_started=len(started) / max(1, len(open_)),
                         **{f"log_B{int(q * 100)}": np.log1p(np.quantile(b, q)) if not np.isnan(b).all() else np.nan for q in QS},
                         **{f"B{int(q * 100)}": float(np.quantile(b, q)) if not np.isnan(b).all() else np.nan for q in QS}))
    return pd.concat([o, pd.DataFrame(rows)], axis=1)


# ------------------------------------------------------------------ task-level MC
def task_mc(df, r, f1, kind):
    """kind 'aft': AFT log-normal truncated at age. kind 'gbm': LightGBM centre + empirical inner residuals truncated."""
    g = df[(df.ws == r.ws) & (df.fixversion == r.fv)]
    o = r.origin
    oi = f2.bday_index(pd.Series([o]))[0]
    done_idx = f2.bday_index(g.done[g.done < o])
    open_ = g[(g.done >= o) & (g.created < o)]
    started = open_[open_.t0 < o]
    n_un = int((open_.t0 >= o).sum())
    thr = f2.throughput_days(done_idx, oi, n_un) if n_un else np.zeros(RUNS)
    if not len(started):
        return thr
    age = np.maximum(1, np.busday_count(started.t0.values.astype("datetime64[D]"), np.datetime64(o.date())))
    la = np.log(age)
    if kind == "aft":
        mu = f1.m.predict_mu(started[C.ALL].to_numpy(float), started)
        s = f1.m.sigma_
        fa = norm.cdf((la - mu) / s)
        u = fa + (1 - fa) * f2.RNG.random((RUNS, len(started)))
        tot = np.exp(mu + s * norm.ppf(np.clip(u, 1e-12, 1 - 1e-12)))
    else:
        mu, _ = f1._center(started)
        res = f1.resid_sorted
        tot = np.empty((RUNS, len(started)))
        for j in range(len(started)):  # sample residuals from the part of the distribution consistent with age
            lo = np.searchsorted(res, la[j] - mu[j])
            tail = res[lo:] if lo < len(res) else res[-1:]
            tot[:, j] = np.exp(mu[j] + tail[f2.RNG.integers(0, len(tail), RUNS)])
    rem = np.maximum(tot - age, 0).max(axis=1)
    return np.maximum(thr, rem)


def f1_models(df, cut, pool):
    fit, inner = C.make_fit(pool, cut)
    lam = json.load(open(os.path.join(C.OUT, "search_AFT.json")))["best"]["params"]["lam"]
    aft = M.AFT(lam=lam).fit(fit, inner)
    gbm = M.LGBM(**json.load(open(os.path.join(C.OUT, "search_LGBM.json")))["best"]["params"]).fit(fit, inner)
    c, _ = gbm._center(inner)
    gbm.resid_sorted = np.sort(np.log(inner.y_obs.to_numpy(float)) - c)
    return aft, gbm


def mc_quantiles(df, O, f1s):
    out = []
    for r in O.itertuples(index=False):
        a = task_mc(df, r, f1s[0], "aft")
        b = task_mc(df, r, f1s[1], "gbm")
        out.append({**{f"TAFT_raw{int(q * 100)}": float(np.quantile(a, q, method="higher")) for q in QS},
                    **{f"TGBM_raw{int(q * 100)}": float(np.quantile(b, q, method="higher")) for q in QS}})
    return pd.DataFrame(out, index=O.index)


def factor(target, pred, q):
    r = np.sort(np.asarray(target) / np.maximum(np.asarray(pred), 1))
    n = len(r)
    return float(r[min(n - 1, int(np.ceil((n + 1) * q)) - 1)]) if n else 1.0


def shift(target_log, pred_log, q):
    r = np.sort(np.asarray(target_log) - np.asarray(pred_log))
    n = len(r)
    return float(r[min(n - 1, int(np.ceil((n + 1) * q)) - 1)]) if n else 0.0


def fit_direct(Tr, kind, params=None):
    """Quantile models on log(target+1); last 25% of training origins (by date) held out for CQR shifts."""
    import lightgbm as lgb
    from sklearn.linear_model import QuantileRegressor
    Tr = Tr.sort_values("origin")
    k = int(len(Tr) * .75)
    a, b = Tr.iloc[:k], Tr.iloc[k:]
    ya, yb = np.log1p(a.target), np.log1p(b.target)
    mu, sd = a[OFEATS].mean(), a[OFEATS].std() + 1e-9
    ms, sh = {}, {}
    for q in QS:
        if kind == "LQR":
            m = QuantileRegressor(quantile=q, alpha=1e-3, solver="highs").fit((a[OFEATS] - mu) / sd, ya)
            pb = m.predict((b[OFEATS] - mu) / sd)
        else:
            m = lgb.LGBMRegressor(objective="quantile", alpha=q, subsample=.8, subsample_freq=1, colsample_bytree=.8,
                                  random_state=C.SEED, verbose=-1, n_jobs=M.NTHREADS, **params).fit(a[OFEATS], ya)
            pb = m.predict(b[OFEATS])
        ms[q], sh[q] = m, shift(yb, pb, q)

    def predict(D):
        out = {}
        for q in QS:
            X = (D[OFEATS] - mu) / sd if kind == "LQR" else D[OFEATS]
            out[q] = np.expm1(ms[q].predict(X) + sh[q])
        s = np.sort(np.column_stack([out[q] for q in QS]), axis=1)
        return {q: np.maximum(s[:, i], 0) for i, q in enumerate(QS)}
    return predict


def score(D, p):
    y = D.target.to_numpy(float)
    o = dict(n=int(len(D)), versions=int(D[["ws", "fv"]].drop_duplicates().shape[0]))
    e = D[f"{p}50"].to_numpy() - y
    o.update(MAE_P50_wd=float(np.mean(np.abs(e))), MedAE_P50_wd=float(np.median(np.abs(e))),
             within50=float(np.mean(np.abs(e) <= .5 * np.maximum(y, 1))))
    for q in QS:
        d = y - D[f"{p}{int(q * 100)}"].to_numpy()
        o[f"cov_P{int(q * 100)}"] = float(np.mean(d <= 0))
        o[f"pinball{int(q * 100)}"] = float(np.mean(np.maximum(q * d, (q - 1) * d)))
    return o


METHODS = ["MC98", "MCF", "TAFT", "TGBM", "LQR", "DGBM"]


def run_split(df, O, cut, train_mask, val_mask, dparams, f1_pool_mask):
    """Fit everything with information before `cut`; return val frame with all method quantiles."""
    pool = df[f1_pool_mask & (df.t0 < cut)]
    f1_now = f1_models(df, cut, pool)
    f1_prev = f1_models(df, cut - C.M12, pool)
    cal = O[train_mask & (O.origin >= cut - C.M12) & (O.last < cut)]
    cal = pd.concat([cal, mc_quantiles(df, cal, f1_prev)], axis=1)
    V = O[val_mask].copy()
    V = pd.concat([V, mc_quantiles(df, V, f1_now)], axis=1)
    for q in QS:
        k = int(q * 100)
        V[f"MC98{k}"] = V[f"B{k}"] * 9 / 8
        V[f"MCF{k}"] = V[f"B{k}"] * factor(cal.target, cal[f"B{k}"], q)
        V[f"TAFT{k}"] = V[f"TAFT_raw{k}"] * factor(cal.target, cal[f"TAFT_raw{k}"], q)
        V[f"TGBM{k}"] = V[f"TGBM_raw{k}"] * factor(cal.target, cal[f"TGBM_raw{k}"], q)
    Tr = O[train_mask & (O.last < cut)].dropna(subset=OFEATS)
    for kind, prm in [("LQR", None), ("DGBM", dparams)]:
        pr = fit_direct(Tr, kind, prm)(V.fillna({f: 0 for f in OFEATS}))
        for q in QS:
            V[f"{kind}{int(q * 100)}"] = pr[q]
    return V, dict(n_train=len(Tr), n_cal=len(cal))


def main():
    t0 = time.time()
    df = C.load()
    path = os.path.join(C.OUT, "f2_origins.parquet")
    if os.path.exists(path):
        O = pd.read_parquet(path)
    else:
        O = origin_features(df, all_origins(df))
        O.to_parquet(path, index=False)
    O = O.dropna(subset=["B50"]).reset_index(drop=True)
    print("origins", len(O), O.origin.dt.year.value_counts().sort_index().to_dict(), flush=True)
    base = ~O.unseen
    res = dict(design=__doc__, runs=RUNS, search=[], cv={}, fresh={})
    # ---- search DGBM grid on the 2016 split (fit on versions finished before 2016)
    cut = Y("2016-01-01")
    Tr = O[base & (O.cvg != 2) & (O.last < cut)].dropna(subset=OFEATS)
    Va = O[base & (O.origin >= cut) & (O.origin < cut + C.M12) & (O.last < cut + C.M12)]
    for i, prm in enumerate(GRID):
        pr = fit_direct(Tr, "DGBM", prm)(Va)
        V = Va.copy()
        for q in QS:
            V[f"D{int(q * 100)}"] = pr[q]
        s = score(V, "D")
        rec = dict(stage="f2_search", trial=i, params=prm, val=s, objective=s["pinball85"])
        C.runlog(**rec)
        res["search"].append(rec)
        print(f"[f2 search] #{i} pinball85={s['pinball85']:.2f} cov85={s['cov_P85']:.2f} {prm}", flush=True)
    best = min(res["search"], key=lambda r: r["objective"])["params"]
    res["dgbm_params"] = best
    # ---- CV folds
    for k, yr in enumerate([2017, 2018, 2019]):
        cut = Y(f"{yr}-01-01")
        tm = base & (O.cvg != k)
        vm = base & (O.origin >= cut) & (O.origin < cut + C.M12) & (O.last < cut + C.M12)
        f1m = ~df.unseen_r2 & (df.cvg != k)
        V, info = run_split(df, O, cut, tm, vm, best, f1m)
        res["cv"][str(yr)] = {"info": info}
        for part, pm in [("seen", V.cvg != k), ("unseen", V.cvg == k)]:
            res["cv"][str(yr)][part] = {m: score(V[pm], m) for m in METHODS}
        print(f"[f2 cv] {yr}", json.dumps({m: round(res['cv'][str(yr)]['unseen'][m]['pinball85'], 2) for m in METHODS}),
              f"{time.time() - t0:.0f}s", flush=True)
        C.runlog(stage="f2_cv", fold=yr, result=res["cv"][str(yr)])
    # ---- fresh holdout, once
    cut = C.FINAL_CUT
    vm = (O.origin >= cut) & (O.origin < C.FRESH_END)
    V, info = run_split(df, O, cut, base, vm, best, ~df.unseen_r2)
    res["fresh"]["info"] = info
    for part, pm in [("seen", ~V.unseen), ("unseen", V.unseen), ("all", V.unseen | ~V.unseen)]:
        res["fresh"][part] = {m: score(V[pm], m) for m in METHODS}
    # CIs (version-cluster bootstrap over workspaces) of pinball85 and P50 MAE vs MC x 9/8 and vs LQR
    rng = np.random.default_rng(C.SEED)
    for part, pm in [("seen", ~V.unseen), ("unseen", V.unseen), ("all", V.unseen | ~V.unseen)]:
        D = V[pm]
        y = D.target.to_numpy(float)
        for m in METHODS:
            ci = {}
            for b in ["MC98", "LQR"]:
                for met, f in [("pinball85", lambda p: np.maximum(.85 * (y - p), -.15 * (y - p))),
                               ("AE50", lambda p: np.abs(y - p))]:
                    a_ = f(D[f"{m}{85 if met == 'pinball85' else 50}"].to_numpy())
                    b_ = f(D[f"{b}{85 if met == 'pinball85' else 50}"].to_numpy())
                    ci[f"{met}_diff_vs_{b}_90CI"] = C.cluster_boot_diff(D.ws, a_, b_)
            res["fresh"][part][m]["ci"] = ci
    cvu = {m: float(np.mean([res["cv"][y_]["unseen"][m]["pinball85"] for y_ in res["cv"]])) for m in METHODS}
    cand = min([m for m in METHODS if m not in ("MC98", "LQR")], key=lambda m: cvu[m])
    u = res["fresh"]["unseen"][cand]
    wins = all(u["ci"][f"{met}_diff_vs_{b}_90CI"][1] < 0 for b in ["MC98", "LQR"] for met in ("pinball85", "AE50"))
    res["decision"] = dict(cv_mean_unseen_pinball85=cvu, candidate=cand, beats_both_on_unseen_with_CI=bool(wins),
                           cov_P85_fresh_all=res["fresh"]["all"][cand]["cov_P85"],
                           recommend=bool(wins and .80 <= res["fresh"]["all"][cand]["cov_P85"] <= .90))
    V.to_parquet(os.path.join(C.OUT, "f2_fresh.parquet"), index=False)
    res["runtime_s"] = time.time() - t0
    json.dump(res, open(os.path.join(C.OUT, "f2_r2.json"), "w"), indent=1, default=float)
    print(json.dumps(res["decision"]), json.dumps({m: res["fresh"]["all"][m]["cov_P85"] for m in METHODS}))


if __name__ == "__main__":
    main()
