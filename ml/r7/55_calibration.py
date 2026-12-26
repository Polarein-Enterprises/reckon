"""Round 7b: Kaplan-Meier calibration of the masked model, tested against the shipped 1.7.0 recipe (REAL Jira labels).
Rules: ml/r7/PREREG.md, "Round 7b". Writes ml/out/r7/r7b_calibration.json."""
from __future__ import annotations

import importlib.util
import json
import os
import sys

import lightgbm as lgb
import numpy as np
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "ml"))
from r2 import common as C  # noqa: E402


def load_mod(name, *path):
    s = importlib.util.spec_from_file_location(name, os.path.join(ROOT, *path))
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


T7 = load_mod("t7", "ml", "r7", "51_train_eval.py")
ALL = T7.ALL
ENGINE25 = T7.ENGINE18 + ["month_sin", "month_cos", "ws_wip", "team_people", "person_tenure", "person_idle",
                          "person_recent_pace"]
AI = ["type_bug", "type_story", "type_task", "type_improvement", "type_feature", "type_epic", "type_other", "prio",
      "log_desc_len", "has_acceptance"]
ENGINE_AI = ENGINE25 + AI
SIZES = {"small": dict(num_leaves=31, n_estimators=800), "big": dict(num_leaves=63, n_estimators=1200)}
TAUS = (0.5, 0.85)
DUMP = pd.Timestamp("2022-01-05")
WINDOWS = {"W1": ("2021-01-01", "2021-03-01"), "W2": ("2021-04-01", "2021-06-01"), "W3": ("2021-10-01", "2021-12-01")}


def km(r, ev):
    """Kaplan-Meier distribution of r (ev False = right-censored; events go before censorings at ties)."""
    r, ev = np.asarray(r, float), np.asarray(ev, bool)
    o = np.lexsort((~ev, r))
    r, ev = r[o], ev[o]
    at_risk = len(r) - np.arange(len(r))
    return r, 1 - np.cumprod(np.where(ev, 1 - 1 / at_risk, 1.0))


def km_quantiles(r, ev):
    x, F = km(r, ev)
    return {t: float(x[min(len(x) - 1, np.searchsorted(F, t - 1e-12))]) for t in TAUS}


def km_at0(r, ev):
    x, F = km(r, ev)
    k = np.searchsorted(x, 1e-9, side="right")
    return float(F[k - 1]) if k else 0.0


def outcome(d, at):
    """(ln days, finished) as known on day `at`: open tasks carry their age."""
    fin = (d.event & (d.done < at)).to_numpy()
    a = d.t0.values.astype("datetime64[D]")
    age = np.maximum(1, np.busday_count(a, np.datetime64(at.date())))
    return np.log(np.where(fin, np.nan_to_num(d.y.to_numpy(), nan=1.0), age)), fin


def mask_engine(X, rng):
    """Training masks: 20% full, 25% engine25 + each other field with its own row rate, 15% engine25, 10% engine18,
    20% random keep-k (3..46), 10% notion_ai."""
    n, p = X.shape
    u = rng.random(n)
    has = {k: np.isin(ALL, v) for k, v in dict(e25=ENGINE25, e18=T7.ENGINE18, no=T7.NOTION_AI).items()}
    keep = np.ones((n, p), bool)
    s = (u >= .20) & (u < .45)
    keep[s] = has["e25"] | (rng.random((s.sum(), p)) < rng.random((s.sum(), 1)))
    for lo, hi, k in ((.45, .60, "e25"), (.60, .70, "e18"), (.90, 1.01, "no")):
        keep[(u >= lo) & (u < hi)] = has[k]
    s = (u >= .70) & (u < .90)
    rank = np.argsort(np.argsort(rng.random((s.sum(), p)), axis=1), axis=1)
    keep[s] = rank < rng.integers(3, p + 1, (s.sum(), 1))
    return np.where(keep, X, np.nan), keep.sum(1)


def fit_model(fit, size, seed=2021):
    X, y = fit[ALL].to_numpy(float), np.log(fit.y.to_numpy())
    Xm, _ = mask_engine(X, np.random.default_rng(seed))
    prm = {**T7.PRM, **SIZES[size]}
    return lgb.LGBMRegressor(**prm).fit(np.vstack([X, Xm]), np.concatenate([y, y]))


def calibrate(model, cal, at, seed=99, copies=4):
    """Shift pair per availability bucket, from masked copies of the calibration tasks."""
    X = cal[ALL].to_numpy(float)
    y, fin = outcome(cal, at)
    rng = np.random.default_rng(seed)
    R, E, K = [y - model.predict(X)], [fin], [np.full(len(X), len(ALL))]
    for i in range(copies):
        Xm, k = mask_engine(X, rng)
        R.append(y - model.predict(Xm)), E.append(fin), K.append(k)
    for lo, hi in ((8, 14), (3, 7)):  # small buckets are rare in the mix: fill them
        rank = np.argsort(np.argsort(rng.random(X.shape), axis=1), axis=1)
        k = rng.integers(lo, hi + 1, len(X))
        R.append(y - model.predict(np.where(rank < k[:, None], X, np.nan))), E.append(fin), K.append(k)
    R, E = np.concatenate(R), np.concatenate(E)
    b = np.array([T7.bucket(k) for k in np.concatenate(K)])
    return {i: km_quantiles(R[b == i], E[b == i]) for i in range(len(T7.BUCKETS))}


def data():
    d = pd.read_parquet(os.path.join(ROOT, "data", "tasks_r7.parquet"))
    d["unseen"] = C.load().unseen_r2.to_numpy()
    d["y"] = T7.start_finish_days(d)
    return d


def main():
    L = load_mod("lab", "ml", "r5", "32_label.py")
    d = data()
    old = L.relabel(C.load())
    assert (old.key.to_numpy() == d.key.to_numpy()).all()
    off = json.load(open(os.path.join(L.OUT, "r5_label.json")))["select_2020"]["offset_new"]
    subs = {k: v for k, v in T7.subsets().items() if k.startswith(("k10", "k5"))}
    sets = {"engine18": T7.ENGINE18, "engine25": ENGINE25, "engine_ai": ENGINE_AI, "full": ALL, **subs}
    out, err, size = {}, {}, None
    for w, (a, b) in WINDOWS.items():
        D, E = pd.Timestamp(a), pd.Timestamp(b)
        fit = d[~d.unseen & (d.t0 >= "2015-01-01") & (d.t0 < D - pd.DateOffset(months=3)) & d.event & (d.done < D)]
        cal = d[d.unseen & (d.t0 >= D - pd.DateOffset(months=9)) & (d.t0 < D)]
        m = ((d.t0 >= D) & (d.t0 < E)).to_numpy()
        te = d[m]
        ylog, fin = outcome(te, DUMP + pd.Timedelta(days=1))
        un = te.unseen.to_numpy()
        yd = np.exp(ylog)
        preds = {}
        q = L.fit(old[~old.unseen_r2], D, True).predict(old[m])
        preds["v170"] = (L.engine_p(q[0.5], True), L.engine_p(q[0.85] + off, True))
        for sz in (("small", "big") if size is None else (size,)):
            mod = fit_model(fit, sz)
            sh = calibrate(mod, cal, D)
            for s, feats in sets.items():
                X = np.where(np.isin(ALL, feats), te[ALL].to_numpy(float), np.nan)
                c, h = mod.predict(X), sh[T7.bucket(len(feats))]
                preds[f"{sz}:{s}"] = tuple(T7.to_int(c + h[t]) for t in TAUS)
        if size is None:
            mae = {z: float(np.abs(preds[f"{z}:engine25"][0] - yd)[fin & un].mean()) for z in SIZES}
            size = "small" if mae["small"] <= 1.01 * mae["big"] else "big"
            out["size_choice"] = dict(W1_engine25_MAE=mae, chosen=size)
        res = dict(n=int(m.sum()), n_unseen=int(un.sum()), unseen_ws=int(te.ws[un].nunique()), n_fit=len(fit),
                   n_cal=len(cal), cal_open=float(1 - outcome(cal, D)[1].mean()), test_open_unseen=float(1 - fin[un].mean()))
        for name, (p50, p85) in preds.items():
            e = np.abs(p50 - yd)
            row = {}
            for g, sel in (("unseen", un), ("all", np.ones(len(te), bool))):
                row[g] = dict(MAE=float(e[sel & fin].mean()), cov85=km_at0((ylog - np.log(p85))[sel], fin[sel]),
                              cov50=km_at0((ylog - np.log(p50))[sel], fin[sel]), mean_p85=float(p85[sel].mean()))
            res[name] = row
            err[w, name] = e[un & fin]
        err[w, "ws"] = te.ws.to_numpy()[un & fin]
        out[w] = res
        print(w, {k: v for k, v in res.items() if not isinstance(v, dict)})
        for k, v in res.items():
            if isinstance(v, dict):
                print("  ", k, {g: {x: round(z, 3) for x, z in r.items()} for g, r in v.items()}, flush=True)
    pool = lambda n: np.concatenate([err["W1", n], err["W2", n]])  # noqa: E731
    base = pool("v170")
    mean = lambda w, p: float(np.mean([v["unseen"]["cov85"] for k, v in out[w].items() if k.startswith(f"{size}:{p}_")]))  # noqa: E731
    S1 = {f"{w}:{s}": out[w][f"{size}:{s}"]["unseen"]["cov85"] for w in ("W1", "W2") for s in ("engine25", "engine_ai")}
    S1k = {f"{w}:{k}": mean(w, k) for w in ("W1", "W2") for k in ("k10", "k5")}
    cis = {s: C.cluster_boot_diff(pool("ws"), pool(f"{size}:{s}"), base) for s in ("engine25", "engine_ai", "full")}
    rules = dict(S1=all(abs(v - .85) <= .04 for v in S1.values()) and all(abs(v - .85) <= .05 for v in S1k.values()),
                 S2=cis["engine25"][1] <= .01 * base.mean(), S3=cis["engine_ai"][1] <= .01 * base.mean())
    out["decision"] = dict(coverage=S1, coverage_k=S1k, pooled_MAE_v170=float(base.mean()),
                           pooled_MAE={s: float(pool(f"{size}:{s}").mean()) for s in cis}, ci90_minus_v170=cis,
                           rules={k: bool(v) for k, v in rules.items()}, ship=bool(all(rules.values())))
    print(json.dumps(out["decision"], indent=1), out["size_choice"])
    json.dump(out, open(os.path.join(T7.OUT, "r7b_calibration.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
