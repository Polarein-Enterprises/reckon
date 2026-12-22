"""F2 finish-date forecasts per Jira fix version (REAL data), 10,000-run Monte Carlo.

Origins: for each fix version with >= 15 kept tasks, at 25/50/75% of its span (first start -> last finish), where
>= 5 tasks are done and >= 3 remain. Target: working days from the origin to the last completion of the version's
tasks (including tasks added after the origin). Versions are 'projects' here.

Methods (all quantiles P50/P85/P95):
  B  : throughput Monte Carlo (product MATH_SPEC 7.2): daily completions sampled from the version's last 60 wd,
       x 9/8 conformal factor (MATH_SPEC 7.6)  -> the baseline.
  M  : task-level Monte Carlo: each STARTED open task draws its remaining time from the AFT log-normal truncated at
       its age; the unstarted count is burnt down by sampled throughput; finish = max of the two. Then a
       multiplicative conformal factor fitted on calibration origins (< T_CUT, versions finished before T_CUT).
Test origins: t0 >= T_CUT (2019-01-01) and < T_END. Model fitted on data before T_CUT only.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from scipy.stats import norm  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def _load(name, file):
    s = importlib.util.spec_from_file_location(name, os.path.join(HERE, file))
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


tr = _load("train", "06_train.py")
feat = tr.feat
RUNS = 10_000
QS = [0.5, 0.85, 0.95]
RNG = np.random.default_rng(20261222)
WINDOW = 60
MAXDAYS = 2000


def bday_index(ts):
    return np.busday_count(np.datetime64("2000-01-03"), pd.to_datetime(ts).values.astype("datetime64[D]"))


def throughput_days(done_idx, origin_idx, n_remaining, runs=RUNS):
    """Simulated working days to finish n_remaining items, sampling daily completions from last WINDOW wd."""
    lo = origin_idx - WINDOW
    hist = np.bincount(np.clip(done_idx[(done_idx >= lo) & (done_idx < origin_idx)] - lo, 0, WINDOW - 1),
                       minlength=WINDOW)
    if hist.sum() == 0 or n_remaining <= 0:
        return np.full(runs, np.nan if n_remaining > 0 else 0.0)
    days = np.zeros(runs)
    left = np.full(runs, float(n_remaining))
    for d in range(1, MAXDAYS + 1):
        act = left > 0
        if not act.any():
            break
        left[act] -= hist[RNG.integers(0, WINDOW, act.sum())]
        days[act & (left <= 0)] = d
    days[left > 0] = MAXDAYS
    return days


def origins(df, lo, hi, last_before=None):
    out = []
    for (ws, fv), g in df[df.fixversion.notna()].groupby(["ws", "fixversion"]):
        if len(g) < 15 or not g.event.all():
            continue  # need the whole version finished to know the truth
        first, last = g.t0.min(), g.done.max()
        if last_before is not None and last >= last_before:
            continue
        for frac in (0.25, 0.5, 0.75):
            o = first + (last - first) * frac
            o = o.normalize()
            if not (lo <= o < hi):
                continue
            done_before = (g.done < o).sum()
            remaining = g[(g.done >= o) & (g.created < o)]
            if done_before < 5 or len(remaining) < 3:
                continue
            out.append(dict(ws=ws, fv=fv, origin=o, n_done=int(done_before), n_rem=len(remaining),
                            target=float(np.busday_count(o.date(), last.date())), frac=frac))
    return pd.DataFrame(out)


def forecast(df, o_row, aft):
    g = df[(df.ws == o_row.ws) & (df.fixversion == o_row.fv)]
    o = o_row.origin
    oi = bday_index(pd.Series([o]))[0]
    done_idx = bday_index(g.done[g.done < o])
    open_ = g[(g.done >= o) & (g.created < o)]
    started = open_[open_.t0 < o]
    n_unstarted = int((open_.t0 >= o).sum())
    # baseline: all remaining through throughput
    base = throughput_days(done_idx, oi, len(open_))
    # model: started tasks from AFT, truncated at age
    thr = throughput_days(done_idx, oi, n_unstarted) if n_unstarted else np.zeros(RUNS)
    if len(started):
        mu = aft.m.predict_mu(started[tr.ALL].to_numpy(float), started)
        s = aft.m.sigma_
        age = np.maximum(1, np.busday_count(started.t0.values.astype("datetime64[D]"),
                                            np.datetime64(o.date())))
        fa = norm.cdf((np.log(age) - mu) / s)
        u = fa + (1 - fa) * RNG.random((RUNS, len(started)))
        tot = np.exp(mu + s * norm.ppf(np.clip(u, 1e-12, 1 - 1e-12)))
        rem = np.maximum(tot - age, 0).max(axis=1)
    else:
        rem = np.zeros(RUNS)
    model = np.maximum(thr, rem)
    return base, model


def run():
    df = pd.read_parquet("data/tasks.parquet")
    full = tr.censor_at(df[~df.ws.map(tr.holdout_ws)], tr.T_CUT)
    A = tr.censor_at(df[~df.ws.map(tr.holdout_ws)], tr.T_FIT)
    lam = json.load(open(os.path.join(HERE, "out", "f1_results.json")))["chosen"]["aft_lambda"]
    aftA = tr.AFT(lam={"person": lam, "team": lam}).fit(A)
    aftF = tr.AFT(lam={"person": lam, "team": lam}).fit(full)
    cal_o = origins(df, tr.T_FIT, tr.T_CUT, last_before=tr.T_CUT)
    test_o = origins(df, tr.T_CUT, tr.T_END)
    print("origins calib", len(cal_o), "test", len(test_o), flush=True)

    def collect(os_, aft):
        rows = []
        for r in os_.itertuples(index=False):
            b, m = forecast(df, r, aft)
            if np.isnan(b).all():
                continue
            rows.append(dict(**r._asdict(), **{f"B{int(q * 100)}": float(np.quantile(b, q, method="higher")) for q in QS},
                             **{f"M{int(q * 100)}": float(np.quantile(m, q, method="higher")) for q in QS}))
        return pd.DataFrame(rows)

    C = collect(cal_o, aftA)
    T = collect(test_o, aftF)
    # conformal multiplicative factor for M (split conformal on calibration, per quantile)
    fac = {}
    for q in QS:
        k = f"M{int(q * 100)}"
        ratio = np.sort(C.target / np.maximum(C[k], 1))
        n = len(ratio)
        fac[q] = float(ratio[min(n - 1, int(np.ceil((n + 1) * q)) - 1)]) if n else 1.0
    facB = {}
    for q in QS:
        ratio = np.sort(C.target / np.maximum(C[f"B{int(q * 100)}"], 1))
        n = len(ratio)
        facB[q] = float(ratio[min(n - 1, int(np.ceil((n + 1) * q)) - 1)]) if n else 1.0
        T[f"Bf{int(q * 100)}"] = T[f"B{int(q * 100)}"] * facB[q]
    for q in QS:
        T[f"Mc{int(q * 100)}"] = T[f"M{int(q * 100)}"] * fac[q]
        T[f"Bc{int(q * 100)}"] = T[f"B{int(q * 100)}"] * 9 / 8
        C[f"Bc{int(q * 100)}"] = C[f"B{int(q * 100)}"] * 9 / 8

    def score(D, p):
        y = D.target.to_numpy()
        out = dict(n=int(len(D)), versions=int(D[["ws", "fv"]].drop_duplicates().shape[0]))
        out["MAE_P50_wd"] = float(np.mean(np.abs(D[f"{p}50"] - y)))
        out["MedAE_P50_wd"] = float(np.median(np.abs(D[f"{p}50"] - y)))
        out["within50"] = float(np.mean(np.abs(D[f"{p}50"] - y) <= 0.5 * np.maximum(y, 1)))
        for q in QS:
            k = f"{p}{int(q * 100)}"
            out[f"cov_P{int(q * 100)}"] = float(np.mean(y <= D[k]))
            d = y - D[k]
            out[f"pinball{int(q * 100)}"] = float(np.mean(np.maximum(q * d, (q - 1) * d)))
        out["mean_P85_wd"] = float(D[f"{p}85"].mean())
        return out

    res = dict(runs=RUNS, conformal_factor_model=fac, conformal_factor_throughput=facB, n_calib=len(C),
               test={"MC x 9/8 (baseline)": score(T, "Bc"), "MC raw (no factor)": score(T, "B"),
                     "MC x fitted factor (baseline b)": score(T, "Bf"),
                     "Task-level MC with AFT (raw)": score(T, "M"),
                     "Task-level MC with AFT + conformal": score(T, "Mc")},
               calib={"MC x 9/8": score(C, "Bc"), "Task-level MC (raw)": score(C, "M")})
    m = res["test"]["Task-level MC with AFT + conformal"]
    bs = [res["test"]["MC x 9/8 (baseline)"], res["test"]["MC x fitted factor (baseline b)"]]
    res["ship"] = bool(all(m["pinball85"] < b["pinball85"] and m["MAE_P50_wd"] < b["MAE_P50_wd"] for b in bs)
                       and 0.82 <= m["cov_P85"] <= 0.90)
    T.to_parquet(os.path.join(HERE, "out", "f2_test.parquet"), index=False)
    json.dump(res, open(os.path.join(HERE, "out", "f2_results.json"), "w"), indent=1)
    print(json.dumps(res, indent=1))
    example_plot(df, T, aftF, fac, facB)


def example_plot(df, T, aft, fac, facB):
    """Actual vs predicted burn-up for the test version with the median-sized remaining work."""
    if T.empty:
        return
    r = T.iloc[(T.n_rem - T.n_rem.median()).abs().argsort().iloc[0]]
    g = df[(df.ws == r.ws) & (df.fixversion == r.fv)].sort_values("done")
    o = r.origin
    b, m = forecast(df, r, aft)
    oi = bday_index(pd.Series([o]))[0]
    di = bday_index(g.done) - oi
    fig, ax = plt.subplots(figsize=(11, 5.5), dpi=110)
    ax.step(di, np.arange(1, len(g) + 1), where="post", color="#111", lw=2, label="actual completions (REAL)")
    total = len(g)
    xmax = 0
    for arr, lab, col, f in [(b, "MC x 9/8 (product)", "#9ca3af", {q: 9 / 8 for q in QS}),
                             (b, "MC x fitted factor", "#d97706", facB), (m, "task-level MC + conformal", "#2563eb", fac)]:
        for q, ls in [(0.5, "--"), (0.85, "-"), (0.95, ":")]:
            v = np.quantile(arr, q) * f[q]
            xmax = max(xmax, v)
            ax.axvline(v, color=col, ls=ls, lw=1.6, label=f"{lab} P{int(q * 100)} = {v:.0f} wd")
        sc = arr * f[0.5]
        h, e = np.histogram(sc[sc <= np.quantile(sc, .97)], bins=50)
        ax.fill_between(e[:-1], 0, total * h / h.max() * 0.25, step="post", color=col, alpha=.15)
    ax.set_xlim(min(di.min(), 0) - 5, max(xmax, r.target) * 1.15)
    ax.axvline(r.target, color="#111", lw=1, ls="-.")
    ax.axvline(0, color="#dc2626", lw=1)
    ax.text(0, total * 1.02, " forecast origin", color="#dc2626")
    ax.set_xlabel("working days from origin")
    ax.set_ylabel("tasks completed (cumulative)")
    ax.set_title(f"Finish-date forecast vs actual: {r.ws} / version {r.fv}  (actual finish {r.target:.0f} wd after origin)",
                 loc="left", fontsize=11)
    ax.legend(fontsize=8, loc="lower right", frameon=False)
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    fig.tight_layout()
    fig.savefig(os.path.join(HERE, "reports", "f2_example_burnup.png"))


if __name__ == "__main__":
    run()
