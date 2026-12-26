"""F1 task-duration models on The Public Jira Dataset (REAL data): baselines, hierarchical AFT, LightGBM quantile,
CQR calibration, ablation (on the calibration slice), and ONE pass over the held-out test sets.

Time design (no information after T_CUT is used for fitting):
  model_A  : fit on t0 < T_FIT (censored at T_FIT)      -> choose hyper-params, CQR shifts, ablation on CALIB
  CALIB    : t0 in [T_FIT, T_CAL), outcomes observed up to T_CUT (still-open rows dropped and counted)
  final    : refit on t0 < T_CUT (censored at T_CUT), shifts from model_A
  TEST_A   : t0 in [T_CUT, T_END) in training workspaces           (time split)
  TEST_B   : t0 in [T_CUT, T_END) in HELD-OUT workspaces (20%)       (time + whole-project holdout)
Writes ml/out/f1_results.json, ml/out/f1_predictions.parquet, model artefacts in ml/out/models/.
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import time

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from models.aft import HierAFT  # noqa: E402

import importlib.util  # noqa: E402
_spec = importlib.util.spec_from_file_location("feat", os.path.join(HERE, "04_features.py"))
feat = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(feat)
FEATURES, ALL = feat.FEATURES, feat.ALL_FEATURES

T_FIT, T_CAL, T_CUT, T_END = map(pd.Timestamp, ["2017-07-01", "2018-01-01", "2019-01-01", "2020-01-01"])
TAUS = [0.1, 0.5, 0.85, 0.9]
LAMS = [0.5, 2.0, 8.0, 32.0, 128.0]
NS = [75, 150, 400]
OUT = os.path.join(HERE, "out")
SEED = 20261222
LOG = []


def log(*a):
    s = " ".join(str(x) for x in a)
    print(s, flush=True)
    LOG.append(s)


def holdout_ws(ws):
    return int(hashlib.sha256(ws.encode()).hexdigest(), 16) % 5 == 0


def censor_at(df, cut):
    """Rows with t0 < cut; outcome observed only up to cut."""
    d = df[df.t0 < cut].copy()
    seen = d.event & (d.done < cut)
    age = np.maximum(1, feat.wd(d.t0, pd.Series(cut, index=d.index)))
    d["y_obs"] = np.where(seen, d.cycle_wd, age)
    d["ev_obs"] = seen
    return d


# ------------------------------------------------------------------ models
class SizeMedian:
    """Product baseline (MATH_SPEC 19.2): empirical type-1 quantiles of completed cycle times by size class,
    from the workspace pool (180 days before the cut) if >= 10 completions, else workspace all-time, else global."""
    name = "baseline: median by size"

    def fit(self, d, cut):
        c = d[d.ev_obs]
        recent = c[c.done >= cut - pd.Timedelta(days=180)]
        self.tabs = []
        for src, keys in [(recent, ["ws", "size_class"]), (c, ["ws", "size_class"]), (c, ["ws"]), (c, ["size_class"])]:
            g = src.groupby(keys).y_obs
            q = g.quantile([t for t in TAUS], interpolation="higher").unstack()
            q = q[g.size() >= 10]
            self.tabs.append((keys, q))
        self.glob = {t: np.quantile(c.y_obs, t, method="higher") for t in TAUS}
        return self

    def predict(self, d):
        out = {t: np.full(len(d), np.nan) for t in TAUS}
        for keys, q in self.tabs:
            idx = pd.MultiIndex.from_frame(d[keys]) if len(keys) > 1 else pd.Index(d[keys[0]])
            m = q.reindex(idx)
            for t in TAUS:
                v = m[t].to_numpy()
                fill = np.isnan(out[t]) & ~np.isnan(v)
                out[t][fill] = v[fill]
        for t in TAUS:
            out[t][np.isnan(out[t])] = self.glob[t]
        return {t: np.log(np.maximum(out[t], 1)) for t in TAUS}


class RidgeQ:
    name = "baseline: ridge"

    def __init__(self, feats=ALL):
        self.feats = feats

    def fit(self, d, cut=None):
        c = d[d.ev_obs]
        X = c[self.feats].to_numpy(float)
        self.mu, self.sd = X.mean(0), X.std(0) + 1e-9
        self.m = Ridge(alpha=10.0).fit((X - self.mu) / self.sd, np.log(c.y_obs))
        r = np.log(c.y_obs) - self.m.predict((X - self.mu) / self.sd)
        self.rq = {t: np.quantile(r, t) for t in TAUS}
        return self

    def predict(self, d):
        p = self.m.predict((d[self.feats].to_numpy(float) - self.mu) / self.sd)
        return {t: p + self.rq[t] for t in TAUS}

    def weights(self):
        return dict(zip(self.feats, self.m.coef_))


class AFT:
    name = "AFT (hierarchical log-normal, censored)"

    def __init__(self, feats=ALL, lam=None):
        self.feats, self.lam = feats, lam

    def fit(self, d, cut=None):
        self.m = HierAFT(groups=("person", "team"), lam=self.lam or {"person": 2.0, "team": 2.0}, maxiter=300)
        self.m.fit(d[self.feats].to_numpy(float), d, np.log(d.y_obs.to_numpy(float)), d.ev_obs.to_numpy())
        return self

    def predict(self, d):
        return self.m.predict_quantiles(d[self.feats].to_numpy(float), d, TAUS)


class GBM:
    name = "LightGBM quantile"

    def __init__(self, feats=ALL, n_estimators=300, taus=TAUS):
        self.feats, self.n, self.taus = feats, n_estimators, taus

    def fit(self, d, cut=None):
        c = d[d.ev_obs]
        X, y = c[self.feats], np.log(c.y_obs)
        self.ms = {}
        for t in self.taus:
            self.ms[t] = lgb.LGBMRegressor(objective="quantile", alpha=t, n_estimators=self.n, learning_rate=0.05,
                                           num_leaves=31, min_child_samples=50, subsample=0.8, subsample_freq=1,
                                           colsample_bytree=0.9, random_state=SEED,
                                           verbose=-1, n_jobs=4).fit(X, y)
        return self

    def predict(self, d):
        p = {t: self.ms[t].predict(d[self.feats]) for t in self.taus}
        s = np.sort(np.column_stack([p[t] for t in self.taus]), axis=1)  # no crossing
        return {t: s[:, i] for i, t in enumerate(self.taus)}


# ------------------------------------------------------------------ metrics
def pinball(y, q, t):
    d = y - q
    return np.mean(np.maximum(t * d, (t - 1) * d))


def metrics(y_wd, pred_log):
    y = np.asarray(y_wd, float)
    q = {t: np.exp(pred_log[t]) for t in TAUS}
    err = q[0.5] - y
    return dict(n=int(len(y)), MAE_wd=float(np.mean(np.abs(err))), MedAE_wd=float(np.median(np.abs(err))),
                within50=float(np.mean(np.abs(err) <= 0.5 * y)),
                pinball10=float(pinball(y, q[0.1], .1)), pinball50=float(pinball(y, q[0.5], .5)),
                pinball90=float(pinball(y, q[0.9], .9)),
                cov_P10_P90=float(np.mean((y >= q[0.1]) & (y <= q[0.9]))), cov_P85=float(np.mean(y <= q[0.85])),
                pinball_log50=float(pinball(np.log(y), pred_log[0.5], .5)))


def cqr_shifts(y_log, pred):
    n = len(y_log)
    out = {}
    for t in TAUS:
        r = np.sort(y_log - pred[t])
        k = min(n - 1, int(np.ceil((n + 1) * t)) - 1)
        out[t] = float(r[k])
    return out


def apply(pred, s):
    q = np.sort(np.column_stack([pred[t] + s[t] for t in TAUS]), axis=1)
    return {t: q[:, i] for i, t in enumerate(TAUS)}


def cluster_boot_diff(df, col_a, col_b, n=1000, seed=SEED):
    """90% CI of mean(|err_a|) - mean(|err_b|), resampling workspaces."""
    rng = np.random.default_rng(seed)
    g = df.groupby("ws")
    sa, sb, cnt = g[col_a].sum().to_numpy(), g[col_b].sum().to_numpy(), g.size().to_numpy()
    k = len(cnt)
    diffs = []
    for _ in range(n):
        i = rng.integers(0, k, k)
        diffs.append((sa[i].sum() - sb[i].sum()) / cnt[i].sum())
    return [float(np.quantile(diffs, .05)), float(np.quantile(diffs, .95))]


# ------------------------------------------------------------------ main
def main(path="data/tasks.parquet", sample_frac=None):
    t_start = time.time()
    os.makedirs(os.path.join(OUT, "models"), exist_ok=True)
    df = pd.read_parquet(path)
    df["hold"] = df.ws.map(holdout_ws)
    if sample_frac:
        df = df[df.ws.map(lambda w: int(hashlib.md5(w.encode()).hexdigest(), 16) % 1000 < sample_frac * 1000)]
    res = {"design": dict(T_FIT=str(T_FIT), T_CAL=str(T_CAL), T_CUT=str(T_CUT), T_END=str(T_END),
                          holdout="sha256(ws) % 5 == 0 (20% of workspaces)", seed=SEED,
                          data="The Public Jira Dataset v7, Zenodo 15719919, CC BY 4.0 (REAL)")}
    tr_ws = df[~df.hold]
    A = censor_at(tr_ws, T_FIT)
    cal = tr_ws[(tr_ws.t0 >= T_FIT) & (tr_ws.t0 < T_CAL)]
    cal_open = int((~(cal.event & (cal.done < T_CUT))).sum())
    cal = cal[cal.event & (cal.done < T_CUT)]
    full = censor_at(tr_ws, T_CUT)
    testA = df[~df.hold & (df.t0 >= T_CUT) & (df.t0 < T_END)]
    testB = df[df.hold & (df.t0 >= T_CUT) & (df.t0 < T_END)]
    res["rows"] = dict(total=len(df), fit_A=len(A), fit_A_censored=int((~A.ev_obs).sum()), calib=len(cal),
                       calib_dropped_open=cal_open, fit_final=len(full), fit_final_censored=int((~full.ev_obs).sum()),
                       testA_all=len(testA), testA_scored=int(testA.event.sum()),
                       testB_all=len(testB), testB_scored=int(testB.event.sum()),
                       workspaces_train=int(tr_ws.ws.nunique()), workspaces_holdout=int(df[df.hold].ws.nunique()))
    log("rows", json.dumps(res["rows"]))

    # ---- hyper-parameters on CALIB (model_A)
    best = {}
    yc = np.log(cal.cycle_wd.to_numpy(float))
    tune = {}
    for lam in LAMS:
        m = AFT(lam={"person": lam, "team": lam}).fit(A)
        tune[f"aft_lam_{lam}"] = pinball(yc, m.predict(cal)[0.5], .5)
        log("tune", f"aft lam={lam}", tune[f"aft_lam_{lam}"], f"{time.time() - t_start:.0f}s")
    lam = min(LAMS, key=lambda l: tune[f"aft_lam_{l}"])
    for n in NS:
        m = GBM(n_estimators=n, taus=[0.5]).fit(A)
        tune[f"gbm_n_{n}"] = pinball(yc, m.predict(cal)[0.5], .5)
        log("tune", f"gbm n={n}", tune[f"gbm_n_{n}"])
    n_est = min(NS, key=lambda n: tune[f"gbm_n_{n}"])
    best.update(aft_lambda=lam, gbm_n_estimators=n_est)
    res["tuning_on_calib"] = tune
    res["chosen"] = best

    makers = {"baseline: median by size": lambda: SizeMedian(), "baseline: ridge": lambda: RidgeQ(),
              "AFT": lambda: AFT(lam={"person": lam, "team": lam}), "LightGBM": lambda: GBM(n_estimators=n_est)}
    # ---- CQR shifts from model_A on CALIB, and calib metrics
    shifts, calib_metrics = {}, {}
    for name, mk in makers.items():
        mA = mk().fit(A, T_FIT)
        pc = mA.predict(cal)
        shifts[name] = cqr_shifts(yc, pc)
        calib_metrics[name] = metrics(cal.cycle_wd, pc)
        log("calib", name, json.dumps({k: round(v, 3) for k, v in calib_metrics[name].items()}))
    res["cqr_shifts_log"] = shifts
    res["calib_metrics_raw"] = calib_metrics

    # ---- ablation on CALIB (not test): drop one group, refit model_A
    abl = {}
    for g, cols in FEATURES.items():
        keep = [f for f in ALL if f not in cols]
        for nm, mk in [("AFT", lambda k=keep: AFT(feats=k, lam={"person": lam, "team": lam})),
                       ("LightGBM", lambda k=keep: GBM(feats=k, n_estimators=n_est, taus=[0.5]))]:
            p = mk().fit(A).predict(cal)
            abl[f"{nm} -{g}"] = dict(MAE_wd=float(np.mean(np.abs(np.exp(p[0.5]) - cal.cycle_wd))),
                                     pinball_log50=float(pinball(yc, p[0.5], .5)))
            log("ablation", nm, g, abl[f"{nm} -{g}"])
    for nm in ["AFT", "LightGBM"]:
        abl[f"{nm} (all)"] = dict(MAE_wd=calib_metrics[nm]["MAE_wd"], pinball_log50=calib_metrics[nm]["pinball_log50"])
    # random effects ablation for AFT
    p = AFT(lam={"person": 1e6, "team": 1e6}).fit(A).predict(cal)
    abl["AFT -random effects"] = dict(MAE_wd=float(np.mean(np.abs(np.exp(p[0.5]) - cal.cycle_wd))),
                                      pinball_log50=float(pinball(yc, p[0.5], .5)))
    res["ablation_on_calib"] = abl

    # ---- final fits (t0 < T_CUT) and the ONE test pass
    finals = {name: mk().fit(full, T_CUT) for name, mk in makers.items()}
    tests = {"TEST_A (time split, seen workspaces)": testA[testA.event],
             "TEST_B (time split + held-out workspaces)": testB[testB.event]}
    ids = pd.concat(tests.values()).key.astype(str).sort_values()
    res["test_ids_sha256"] = hashlib.sha256("\n".join(ids).encode()).hexdigest()
    res["test"] = {}
    preds = []
    for tname, td in tests.items():
        res["test"][tname] = {}
        errs = td[["ws", "key", "cycle_wd", "size_class", "repo"]].copy()
        for name, m in finals.items():
            pr = apply(m.predict(td), shifts[name])
            res["test"][tname][name] = metrics(td.cycle_wd, pr)
            errs[f"ae::{name}"] = np.abs(np.exp(pr[0.5]) - td.cycle_wd)
            for t in TAUS:
                errs[f"q{int(t * 100)}::{name}"] = np.exp(pr[t])
        bb = min(["baseline: median by size", "baseline: ridge"], key=lambda b: res["test"][tname][b]["MAE_wd"])
        for name in ["AFT", "LightGBM"]:
            res["test"][tname][name]["MAE_diff_vs_best_baseline_90CI"] = cluster_boot_diff(errs, f"ae::{name}", f"ae::{bb}")
            res["test"][tname][name]["best_baseline"] = bb
        # per-repository MAE
        res["test"][tname]["per_repo_MAE"] = {n: errs.groupby("repo")[f"ae::{n}"].mean().round(2).to_dict() for n in finals}
        errs["test"] = tname
        preds.append(errs)
        log("TEST", tname, json.dumps({n: {k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items()}
                                       for n, r in res["test"][tname].items() if n != "per_repo_MAE"}))
    pd.concat(preds).to_parquet(os.path.join(OUT, "f1_predictions.parquet"), index=False)

    # ---- weights / importances
    aft = finals["AFT"].m
    res["weights"] = {
        "AFT_coef_per_sd_log_time": {f: float(b) for f, b in zip(ALL, aft.beta_[1:])},
        "AFT_sigma": aft.sigma_, "AFT_variance_parts": aft.variance_parts(),
        "ridge_coef_per_sd": {f: float(v) for f, v in finals["baseline: ridge"].weights().items()},
        "gbm_gain_share_P50": {},
    }
    g = finals["LightGBM"].ms[0.5].booster_.feature_importance("gain")
    res["weights"]["gbm_gain_share_P50"] = {f: float(v / g.sum()) for f, v in zip(ALL, g)}
    try:
        import shap
        smp = full[full.ev_obs].sample(min(20000, int(full.ev_obs.sum())), random_state=SEED)
        sv = shap.TreeExplainer(finals["LightGBM"].ms[0.5]).shap_values(smp[ALL])
        res["weights"]["gbm_mean_abs_shap_P50"] = {f: float(v) for f, v in zip(ALL, np.abs(sv).mean(0))}
    except Exception as e:  # noqa: BLE001
        res["weights"]["gbm_mean_abs_shap_P50"] = None
        log("shap failed", e)

    # ---- ship decision (ML_PLAN 5, adapted: P50 MAE and pinball vs both baselines on held-out data, CI < 0)
    ship = {}
    for name in ["AFT", "LightGBM"]:
        ok = True
        for tname in tests:
            r = res["test"][tname]
            b1, b2 = r["baseline: median by size"], r["baseline: ridge"]
            beats = (r[name]["MAE_wd"] < min(b1["MAE_wd"], b2["MAE_wd"]) and
                     r[name]["pinball50"] < min(b1["pinball50"], b2["pinball50"]) and
                     r[name]["MAE_diff_vs_best_baseline_90CI"][1] < 0 and abs(r[name]["cov_P10_P90"] - .8) <= .05)
            ok &= beats
        ship[name] = bool(ok)
    res["ship"] = ship
    res["log"] = LOG
    res["runtime_s"] = time.time() - t_start
    json.dump(res, open(os.path.join(OUT, "f1_results.json"), "w"), indent=1, default=float)
    # artefacts (winners only)
    for name, ok in ship.items():
        if ok and name == "AFT":
            json.dump(dict(schema="reckon.model.v1", kind="task_duration", family="aft_lognormal", features=ALL,
                           mean=aft.mean_.tolist(), sd=aft.sd_.tolist(), coef=aft.beta_.tolist(), sigma=aft.sigma_,
                           conformal=shifts["AFT"], note="person/team effects are workspace-local and not exported",
                           trained_on=res["design"]["data"], licence="CC BY 4.0",
                           attribution="Montgomery, Lueders, Maalej, MSR 2022; doi:10.5281/zenodo.15719919"),
                      open(os.path.join(OUT, "models", "task-duration.aft.v1.json"), "w"), indent=1)
        if ok and name == "LightGBM":
            for t, m in finals["LightGBM"].ms.items():
                m.booster_.save_model(os.path.join(OUT, "models", f"task-duration.gbm.q{int(t * 100)}.txt"))
    log("done", f"{time.time() - t_start:.0f}s", json.dumps(ship))


if __name__ == "__main__":
    main(*(sys.argv[1:2] or []), sample_frac=float(sys.argv[2]) if len(sys.argv) > 2 else None)
