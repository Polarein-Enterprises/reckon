"""Round 7, step 2: one model for 46 variables that still works when only 10 or 5 are known (REAL Jira labels).

Pre-registered in ml/r7/PREREG.md (rules R1-R5). Models: plain (A), masked (B), oracle per subset (C), team median (D).
Writes ml/out/r7/r7_eval.json and, for the inference service, the masked model to ml/out/r7/model/.
With R7_CENSOR=1 (POST-HOC, decided after the pre-registered run): the calibration slice also holds the tasks started
in 2021-01..06 that were still open on 2021-10-01, counted the way the test counts them: a miss for an interval end their age on 2021-10-01 already passed, left out
otherwise (the pre-registered slice kept
only finished tasks, which favours short ones and made every model, the oracle included, cover about 0.80 instead of
0.85). Trees are unchanged (same seed); only the conformal shifts move. Output: r7_eval_posthoc.json.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import sys
import time

import lightgbm as lgb
import numpy as np
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "ml"))
from r2 import common as C  # noqa: E402

spec = importlib.util.spec_from_file_location("f7", os.path.join(ROOT, "ml", "r7", "50_features.py"))
F7 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(F7)
ALL = F7.ALL46
ENGINE18 = ["log_points", "has_points", "log_est_h", "has_est", "title_len", "log_wip", "person_pace", "person_n",
            "team_pace", "log_wait", "log_assign_lag", "has_due", "due_slack", "thr_regime", "scope_week", "log_open",
            "log_age", "dow"]
NOTION_AI = ["type_bug", "type_story", "type_task", "type_improvement", "type_feature", "type_epic", "type_other",
             "prio", "title_len", "log_desc_len", "has_acceptance", "has_due", "due_slack", "log_wip", "person_pace",
             "person_n", "team_pace", "log_wait", "thr_regime", "scope_week", "log_open", "log_age", "dow",
             "person_type_pace", "team_type_pace", "team_prio_pace", "person_recent_pace", "person_tenure",
             "person_idle", "team_people", "ws_wip", "month_sin", "month_cos"]
BUCKETS = [(30, 99), (15, 29), (8, 14), (0, 7)]
OUT = os.path.join(ROOT, "ml", "out", "r7")
os.makedirs(os.path.join(OUT, "model"), exist_ok=True)
FIT_END, CAL0, OBS = pd.Timestamp("2021-01-01"), pd.Timestamp("2021-07-01"), pd.Timestamp("2021-10-01")
TEST = (pd.Timestamp("2021-10-01"), pd.Timestamp("2021-12-01"))
DATA_END = pd.Timestamp("2022-01-05")
CENSOR = os.environ.get("R7_CENSOR") == "1"
PRM = dict(objective="l1", learning_rate=0.05, num_leaves=63, min_child_samples=50, subsample=0.8, subsample_freq=1,
           colsample_bytree=0.8, verbose=-1, n_jobs=4)


def start_finish_days(df):
    a = pd.to_datetime(df.t0).values.astype("datetime64[D]")
    b = pd.to_datetime(df.done).values.astype("datetime64[D]")
    out = np.full(len(df), np.nan)
    ok = df.event.to_numpy() & ~np.isnat(b)
    out[ok] = np.maximum(1, np.busday_count(a[ok], b[ok] + np.timedelta64(1, "D")))
    return out


def subsets():
    rng = np.random.default_rng(7)
    out = {"full": list(ALL), "engine18": ENGINE18, "notion_ai": NOTION_AI}
    for k in (20, 10, 5):
        for j in range(5):
            out[f"k{k}_{j}"] = sorted(rng.choice(ALL, k, replace=False).tolist(), key=ALL.index)
    return out


def bucket(n):
    for i, (lo, hi) in enumerate(BUCKETS):
        if lo <= n <= hi:
            return i
    return len(BUCKETS) - 1


def mask_rows(X, rng):
    """Availability masks for training: 30% full, 50% random keep-k (k ~ U{3..46}), 10% notion_ai, 10% engine18."""
    X = X.copy()
    n, p = X.shape
    u = rng.random(n)
    idx = {f: i for i, f in enumerate(ALL)}
    keep = np.ones((n, p), bool)
    r = (u >= .3) & (u < .8)
    ks = rng.integers(3, p + 1, n)
    order = np.argsort(rng.random((n, p)), axis=1)
    rank = np.empty_like(order)
    np.put_along_axis(rank, order, np.arange(p)[None].repeat(n, 0), axis=1)
    keep[r] = rank[r] < ks[r, None]
    for lo, hi, names in ((.8, .9, NOTION_AI), (.9, 1.01, ENGINE18)):
        sel = (u >= lo) & (u < hi)
        m = np.zeros(p, bool)
        m[[idx[f] for f in names]] = True
        keep[sel] = m
    X[~keep] = np.nan
    return X, keep.sum(1)


LB = {"lb": None}


def cconf(center, ylog):
    """Split-conformal shifts; with open tasks (ylog NaN, LB['lb'] their log age) coverage is counted as in the
    test: finished tasks below the end / (finished + open tasks already older than the end)."""
    lb = LB["lb"]
    center, ylog = np.asarray(center), np.asarray(ylog)
    if lb is None or len(lb) != len(ylog) or not np.isnan(ylog).any():
        return C.conformal(center, ylog[~np.isnan(ylog)] if np.isnan(ylog).any() else ylog) if not np.isnan(ylog).any() else C.conformal(center[~np.isnan(ylog)], ylog[~np.isnan(ylog)])
    fin = ~np.isnan(ylog)
    rf = np.sort(ylog[fin] - center[fin])
    ro = np.sort(lb[~fin] - center[~fin])
    out = {}
    for t in C.TAUS:
        lo, hi = 0, len(rf) - 1
        while lo < hi:  # smallest k with coverage(rf[k]) >= t; coverage rises with q
            k = (lo + hi) // 2
            q = rf[k]
            cov = (k + 1) / (len(rf) + len(ro) - np.searchsorted(ro, q, side="right"))
            if cov >= t:
                hi = k
            else:
                lo = k + 1
        out[t] = float(rf[lo])
    return out


def conformal_by_bucket(c, ylog, nknown):
    sh = {}
    for b in range(len(BUCKETS)):
        m = np.array([bucket(k) == b for k in nknown])
        if m.sum() < 200:
            m = np.ones(len(c), bool)
        full_lb = LB["lb"]
        if full_lb is not None and len(full_lb) == len(ylog):
            LB["lb"] = full_lb[m]
        sh[b] = cconf(c[m], ylog[m])
        LB["lb"] = full_lb
    return sh


def to_int(q):
    return np.maximum(1, np.ceil(np.exp(q) - 1e-9))


def score(name, ws, y, open_age, p50, p85, ref=None):
    fin = ~np.isnan(y)
    e50 = np.abs(p50[fin] - y[fin])
    d = y[fin] - p85[fin]
    miss_open = (~fin) & (open_age > p85)
    cov = (np.sum(y[fin] <= p85[fin])) / (fin.sum() + miss_open.sum())
    return dict(model=name, n=int(fin.sum()), MAE=float(e50.mean()), MedAE=float(np.median(e50)),
                pinball85=float(np.mean(np.maximum(.85 * d, -.15 * d))), cov85=float(cov),
                within1=float(np.mean(e50 <= 1)))


def main():
    t0 = time.time()
    df = pd.read_parquet(os.path.join(ROOT, "data", "tasks_r7.parquet"))
    unseen = {w for w in df.ws.unique() if int(hashlib.sha256(("r2|" + w).encode()).hexdigest(), 16) % 5 == 0}
    df["y"] = start_finish_days(df)
    seen_by = df.event & (df.done < OBS)
    pool = df[~df.ws.isin(unseen) & (df.t0 < CAL0) & seen_by]
    fit = pool[pool.t0 < FIT_END]
    fit = fit[fit.t0 >= pd.Timestamp("2015-01-01")]
    cal = pool[pool.t0 >= FIT_END]
    if CENSOR:
        calo = df[~df.ws.isin(unseen) & (df.t0 >= FIT_END) & (df.t0 < CAL0) & ~seen_by]
        cal = pd.concat([cal, calo])
    test = df[(df.t0 >= TEST[0]) & (df.t0 < TEST[1])].copy()
    test_y = np.where(test.event & (test.done <= DATA_END), test.y, np.nan)
    test_age = np.maximum(1, np.busday_count(test.t0.values.astype("datetime64[D]"), np.datetime64("2022-01-06")))
    print("fit", len(fit), "cal", len(cal), "test", len(test), "finished", int((~np.isnan(test_y)).sum()), flush=True)
    rng = np.random.default_rng(2021)
    Xf, yf = fit[ALL].to_numpy(float), np.log(fit.y.to_numpy())
    Xc = cal[ALL].to_numpy(float)
    seen_c = cal.event.to_numpy() & (cal.done < OBS).to_numpy()
    age_c = np.maximum(1, np.busday_count(cal.t0.values.astype("datetime64[D]"), np.datetime64(OBS.date())))
    # finished: log label; open on OBS: minus log(age) (a lower bound, flagged by the sign trick below via LB)
    yc = np.where(seen_c, np.log(np.nan_to_num(cal.y.to_numpy(), nan=1.0)), np.nan)
    LB["lb"] = np.where(seen_c, np.nan, np.log(age_c))

    A = lgb.LGBMRegressor(n_estimators=900, **PRM).fit(Xf, yf)
    Xm, _ = mask_rows(Xf, rng)
    B = lgb.LGBMRegressor(n_estimators=1200, **PRM).fit(np.vstack([Xf, Xm]), np.concatenate([yf, yf]))
    print("A, B fitted", round(time.time() - t0), flush=True)
    # calibration: A on full cal; B per availability bucket on masked copies of cal
    shA = cconf(A.predict(Xc), yc)
    Xcm, kc = mask_rows(Xc, np.random.default_rng(99))
    Xcal = np.vstack([Xc, Xcm])
    kcal = np.concatenate([np.full(len(Xc), len(ALL)), kc])
    lb1 = LB["lb"]
    if lb1 is not None:
        LB["lb"] = np.concatenate([lb1, lb1])
    shB = conformal_by_bucket(B.predict(Xcal), np.concatenate([yc, yc]), kcal)
    LB["lb"] = lb1
    D_sh = cconf(cal.team_pace.to_numpy(), yc)

    res, rows, ERR = {}, [], {}
    ws = test.ws.to_numpy()
    fin = ~np.isnan(test_y)
    for sname, feats in subsets().items():
        cols = [ALL.index(f) for f in feats]
        Xt = np.full((len(test), len(ALL)), np.nan)
        Xt[:, cols] = test[feats].to_numpy(float)
        ca, cb = A.predict(Xt), B.predict(Xt)
        b = bucket(len(feats))
        P = {"plain": (ca + shA[.5], ca + shA[.85]), "masked": (cb + shB[b][.5], cb + shB[b][.85])}
        O = lgb.LGBMRegressor(n_estimators=500, **PRM).fit(Xf[:, cols], yf)
        sO = cconf(O.predict(Xc[:, cols]), yc)
        co = O.predict(test[feats].to_numpy(float))
        P["oracle"] = (co + sO[.5], co + sO[.85])
        if "team_pace" in feats:
            tp = test.team_pace.to_numpy()
            P["team_median"] = (tp + D_sh[.5], tp + D_sh[.85])
        else:  # no team history known: the workspace-wide median of the calibration slice
            g = cconf(np.zeros(len(yc)), yc)
            P["team_median"] = (np.full(len(test), g[.5]), np.full(len(test), g[.85]))
        out = {}
        err = {}
        for m, (q50, q85) in P.items():
            p50, p85 = to_int(np.minimum(q50, q85)), to_int(np.maximum(q50, q85))
            out[m] = score(m, ws, test_y, test_age, p50, p85)
            err[m] = np.abs(p50[fin] - test_y[fin])
        for a, bb in (("masked", "plain"), ("masked", "oracle"), ("masked", "team_median")):
            out[f"ci90_{a}_minus_{bb}"] = C.cluster_boot_diff(ws[fin], err[a], err[bb])
        res[sname] = dict(n_vars=len(feats), vars=feats, **out)
        ERR[sname] = err
        print(sname, {m: round(out[m]["MAE"], 3) for m in P}, {m: round(out[m]["cov85"], 3) for m in P},
              round(time.time() - t0), flush=True)

    def agg(prefix, key="MAE"):
        ks = [k for k in res if k.startswith(prefix)]
        return {m: float(np.mean([res[k][m][key] for k in ks])) for m in ("plain", "masked", "oracle", "team_median")}
    summary = {f"k{k}": dict(MAE=agg(f"k{k}_"), cov85=agg(f"k{k}_", "cov85")) for k in (20, 10, 5)}
    for s in ("full", "engine18", "notion_ai"):
        summary[s] = dict(MAE={m: res[s][m]["MAE"] for m in ("plain", "masked", "oracle", "team_median")},
                          cov85={m: res[s][m]["cov85"] for m in ("plain", "masked", "oracle", "team_median")})

    def ci_k(prefix, other):
        """Per task, the mean error over the k-subsets; paired cluster bootstrap of masked minus other."""
        ks = [k for k in ERR if k.startswith(prefix)]
        ea = np.mean([ERR[k]["masked"] for k in ks], axis=0)
        eb = np.mean([ERR[k][other] for k in ks], axis=0)
        return C.cluster_boot_diff(ws[fin], ea, eb)
    for k in (20, 10, 5):
        summary[f"k{k}"]["ci90_masked_minus_plain"] = ci_k(f"k{k}_", "plain")
        summary[f"k{k}"]["ci90_masked_minus_team_median"] = ci_k(f"k{k}_", "team_median")
    R1 = all(summary[f"k{k}"]["ci90_masked_minus_plain"][1] < 0 for k in (10, 5))
    R2 = all(summary[s]["MAE"]["masked"] <= 1.03 * summary[s]["MAE"]["oracle"] for s in ("k20", "k10", "k5", "notion_ai"))
    R3 = all(abs(summary[s]["cov85"]["masked"] - .85) <= .03 for s in ("k20", "k10", "k5", "engine18", "notion_ai", "full"))
    R4 = res["full"]["ci90_masked_minus_plain"][1] <= .01 * res["full"]["plain"]["MAE"]
    R5 = all(summary[f"k{k}"]["ci90_masked_minus_team_median"][1] < 0 for k in (20, 10, 5))
    rules = dict(R1=bool(R1), R2=bool(R2), R3=bool(R3), R4=bool(R4), R5=bool(R5))
    out = dict(label="REAL labels, Public Jira Dataset; test = tasks started 2021-10-01..11-30 (never scored before)",
               n_fit=len(fit), n_cal=len(cal), n_test=len(test), n_test_finished=int(fin.sum()), summary=summary,
               rules=rules, ship=all(rules.values()), shifts_masked={str(k): v for k, v in shB.items()},
               buckets=BUCKETS, per_subset=res, runtime_s=round(time.time() - t0))
    json.dump(out, open(os.path.join(OUT, "r7_eval_posthoc.json" if CENSOR else "r7_eval.json"), "w"), indent=1, default=float)
    if CENSOR:  # post-hoc run: the shipped model keeps the pre-registered (finished-only) shifts
        print(json.dumps(dict(summary=summary, rules=rules), indent=1, default=float))
        return
    B.booster_.save_model(os.path.join(OUT, "model", "masked_lgbm.txt"))
    json.dump(dict(features=ALL, buckets=BUCKETS, shifts={str(k): {str(t): v for t, v in s.items()} for k, s in shB.items()},
                   label="working days in [start, finish], Mon-Fri, same day = 1", fit_until=str(FIT_END.date())),
              open(os.path.join(OUT, "model", "masked_meta.json"), "w"), indent=1)
    print(json.dumps(dict(summary=summary, rules=rules), indent=1, default=float))


if __name__ == "__main__":
    main()
