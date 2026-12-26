"""Round 8: a trained finish-date model for every stage (8.4) and milestones (8.5), on Jira releases (REAL labels).
Rules: ml/r7/PREREG.md, "Round 8". Writes ml/out/r7/r8_finish.json; --export adds `finish_any` to
packages/metrics/src/learned/finish_any.json (every release, no holdout)."""
from __future__ import annotations

import importlib.util
import json
import math
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("d60", os.path.join(HERE, "60_duration.py"))
R8 = importlib.util.module_from_spec(_s)
_s.loader.exec_module(R8)
K, C, T7, ALL, E25 = R8.K, R8.C, R8.T7, R8.ALL, R8.E25
P = K.load_mod("prod", "ml", "r2", "17_production.py")
F1 = P.F2.f2  # round-1 origin helpers
QG = (0.05, 0.15, 0.3, 0.5, 0.7, 0.85, 0.95)
FR = (.02, .05, .10, .15, .25, .50, .75, .90, .95)
BASE = ["log_n_done", "log_n_rem", "log_n_started", "log_n_unstarted", "thr60", "thr20", "log_age_wd", "log_scope60",
        "mean_log_age_open", "vpace", "share_started"]
SLOW = "log_slowest"
GM = None
RUNS, HMAX = 10_000, 2000
RNG = np.random.default_rng(8)
I = lambda t: np.busday_count(np.datetime64("2000-01-03"), pd.to_datetime(t).values.astype("datetime64[D]"))  # noqa: E731


def origins(d, min_tasks=8):
    rows, groups = [], {}
    for (ws, fv), g in d[d.fixversion.notna()].groupby(["ws", "fixversion"]):
        if len(g) < min_tasks or not g.event.all():
            continue
        first, last = g.t0.min(), g.done.max()
        got = set()
        for fr in FR:
            o = (first + (last - first) * fr).normalize()
            if o in got or o <= first.normalize():
                continue
            got.add(o)
            open_ = (g.done >= o) & (g.created < o)
            nd, nr = int((g.done < o).sum()), int(open_.sum())
            if nr < 1:
                continue
            groups[ws, fv] = g
            rows.append(dict(ws=ws, fv=fv, origin=o, n_done=nd, n_rem=nr, frac=fr, n_all=len(g), last=last,
                             target=float(np.busday_count(o.date(), last.date()))))
    return pd.DataFrame(rows), groups


def feats(O, groups, d, cen, dist):
    """Inputs as of the origin. `cen` = ln P50 centre per task row, `dist` = residual distribution (duration model)."""
    out = []
    for r in O.itertuples():
        g, o = groups[r.ws, r.fv], r.origin
        od = np.datetime64(o.date())
        oi = int(np.busday_count(np.datetime64("2000-01-03"), od))
        done = g[g.done < o]
        op = g[(g.done >= o) & (g.created < o)]
        st = op[op.t0 < o]
        di = I(done.done)
        h = np.bincount(np.clip(di[(di >= oi - 60) & (di < oi)] - (oi - 60), 0, 59), minlength=60)
        ly = np.log(done.cycle_wd.to_numpy(float))
        age = np.busday_count(st.t0.values.astype("datetime64[D]"), od) if len(st) else np.array([])
        slow = 0.0
        if len(st) and cen is not None:
            c, a = cen[st.index], np.maximum(1, age)
            s0 = dist.S(np.log(a) - c)
            z = np.array([np.interp(1 - .5 * s, dist.u, dist.r) if s > .04 else dist.r[-1] + math.log(.02 / (.5 * s)) / dist.alpha for s in s0])
            slow = float(np.maximum(np.exp(c + z) - a, 0).max())
        out.append(dict(log_n_done=math.log1p(len(done)), log_n_rem=math.log1p(len(op)), log_n_started=math.log1p(len(st)),
                        log_n_unstarted=math.log1p(len(op) - len(st)), thr60=h.sum() / 60, thr20=h[-20:].sum() / 20,
                        log_age_wd=math.log1p(max(0, np.busday_count(g.t0.min().date(), od))),
                        log_scope60=math.log1p(int(((g.created >= o - pd.Timedelta(days=84)) & (g.created < o)).sum())),
                        mean_log_age_open=float(np.log1p(age).mean()) if len(st) else 0.0, vpace=(ly.sum() + 5 * GM) / (len(ly) + 5),
                        share_started=len(st) / max(1, len(op)),
                        log_age_created=math.log1p(max(0, np.busday_count(g.created.min().date(), od))),
                        quiet=int(oi - di.max()) if len(di) else 9999, log_slowest=math.log1p(slow), recent=int(h.sum()), hist=h))
    return pd.concat([O.reset_index(drop=True), pd.DataFrame(out)], axis=1)


def fit(Tr, fs, qs=QG):
    from sklearn.linear_model import QuantileRegressor
    Tr = Tr.sort_values(["origin", "ws", "fv"])
    k = int(len(Tr) * .75)
    a, b = Tr.iloc[:k], Tr.iloc[k:]
    mu, sd = a[fs].mean(), a[fs].std() + 1e-9
    m = dict(features=list(fs), mean=[float(x) for x in mu], sd=[float(x) for x in sd], lo=[float(x) for x in Tr[fs].min()], hi=[float(x) for x in Tr[fs].max()],
             q={}, quantiles=list(qs), n_fit=len(a), n_shift=len(b), releases=int(Tr[["ws", "fv"]].drop_duplicates().shape[0]))
    for q in qs:
        r = QuantileRegressor(quantile=q, alpha=1e-3, solver="highs").fit((a[fs] - mu) / sd, np.log1p(a.target))
        e = np.log1p(b.target).to_numpy() - r.predict((b[fs] - mu) / sd)
        m["q"][str(q)] = dict(coef=[float(x) for x in r.coef_], intercept=float(r.intercept_), shift=P.F2.shift(e, np.zeros(len(e)), q))
    return m


def predict(m, D):
    X = np.clip(D[m["features"]].to_numpy(float), m["lo"], m["hi"])
    Z = (X - np.array(m["mean"])) / np.array(m["sd"])
    L = np.column_stack([np.expm1(Z @ np.array(v["coef"]) + v["intercept"] + v["shift"]) for v in m["q"].values()])
    L = np.sort(np.maximum(L, 0), axis=1)
    return {q: L[:, i] for i, q in enumerate(m["quantiles"])}


def sim(h, n):
    """Raw item-count simulation (7.2 on counts): sorted days."""
    left, days = np.full(RUNS, float(n)), np.full(RUNS, float(HMAX))
    act = np.ones(RUNS, bool)
    for k in range(1, HMAX + 1):
        left[act] -= h[RNG.integers(0, len(h), act.sum())]
        fin = act & (left <= 0)
        days[fin] = k
        act &= ~fin
        if not act.any():
            break
    return days


def pin(y, p, q=.85):
    return np.maximum(q * (y - p), (q - 1) * (y - p))


def score(y, p50, p85):
    return dict(n=len(y), pinball85=float(pin(y, p85).mean()), cov85=float((y <= p85).mean()), MAE50=float(np.abs(y - p50).mean()), MedAE50=float(np.median(np.abs(y - p50))), cov50=float((y <= p50).mean()))


def setup(D, d, old, w):
    """Duration centres (blend weight w on M; w = 0 gives S), fitted before D on seen workspaces, and their residual distribution."""
    p50s, calm, _, _ = R8.models(d, old, D)
    m = d.fixversion.notna().to_numpy()
    cs, cm, _ = p50s(m, E25)
    cen = np.full(len(d), np.nan)
    cen[m] = w * cm + (1 - w) * cs
    ks, km_, _ = p50s(calm, E25)
    yc, fc = K.outcome(d[calm], D)
    return cen, R8.Dist(yc - (w * km_ + (1 - w) * ks), fc)


NOHIST = ["log_n_done", "log_n_rem", "log_n_started", "log_n_unstarted", "share_started", "log_age_created", "log_scope60"]
T15 = [.25, .50, .75]


def load():
    global GM
    R8.models.L = K.load_mod("lab", "ml", "r5", "32_label.py")
    d = K.data().reset_index(drop=True)
    old = R8.models.L.relabel(C.load()).reset_index(drop=True)
    GM = float(np.median(np.log(d.loc[d.event, "cycle_wd"].to_numpy(float))))
    return d, old


def milestone_baseline(D, groups, d):
    """19.3: raw simulation x 19/10 with the slowest-started-task bound, from the release's own or the workspace's throughput."""
    by = {w: g for w, g in d.groupby("ws")}
    out = {f"{s}{q}": np.full(len(D), np.nan) for s in ("rel", "ws") for q in (50, 85)}
    for i, r in enumerate(D.itertuples()):
        g, w, o = groups[r.ws, r.fv], by[r.ws], r.origin
        od = np.datetime64(o.date())
        oi = int(np.busday_count(np.datetime64("2000-01-03"), od))
        op = g[(g.done >= o) & (g.created < o)]
        st = op[op.t0 < o]
        dn = w[w.event & (w.done < o) & (w.done >= o - pd.Timedelta(days=180))]
        tail = np.zeros(RUNS)
        for cls, t0 in zip(st.size_class, st.t0):
            age = max(1, np.busday_count(np.datetime64(t0.date()), od))
            y = dn.y.to_numpy()[(dn.size_class == cls).to_numpy()]
            y = y[y > age]
            if len(y):
                tail = np.maximum(tail, y[RNG.integers(0, len(y), RUNS)] - age)
        for s, src in (("rel", g), ("ws", w)):
            di = I(src.done[src.event & (src.done < o)])
            h = np.bincount(np.clip(di[(di >= oi - 60) & (di < oi)] - (oi - 60), 0, 59), minlength=60)
            if h.sum() == 0:
                continue
            x = np.ceil(1.9 * np.maximum(sim(h, r.n_rem), tail))
            out[f"{s}50"][i], out[f"{s}85"][i] = np.quantile(x, .5, method="higher"), np.quantile(x, .85, method="higher")
    return out


def main():
    d, old = load()
    O, G = origins(d)
    unseen = O.ws.map(d.groupby("ws").unseen.first())
    w = json.load(open(os.path.join(T7.OUT, "r8_duration.json")))["w"] if "--w" not in sys.argv else float(sys.argv[sys.argv.index("--w") + 1])
    Y = pd.Timestamp
    res, V = dict(releases=len(G), origins=len(O), w=w), {}
    fs = None
    for name, cut, hi in (("2019", "2019-01-01", "2020-01-01"), ("2020", "2020-01-01", "2021-01-01"), ("2021", "2021-01-01", "2022-01-01")):
        D = Y(cut)
        cen, dist = setup(D, d, old, w) if fs is None or SLOW in fs else (None, None)  # only log_slowest needs them
        use = ((O["last"] < D) & ~unseen) | ((O.origin >= D) & (O.origin < Y(hi)))
        A = feats(O[use], G, d, cen, dist)
        A["unseen"] = A.ws.map(d.groupby("ws").unseen.first())
        A["old_ok"] = (A.n_done >= 5) & (A.n_rem >= 3) & (A.recent > 0)
        tr, te = A["last"] < D, A.origin >= D
        early = ~A.old_ok
        if name == "2019":
            te &= ~A.unseen
            s = {}
            for tag, f in (("base", BASE), ("base+slow", BASE + [SLOW])):
                p = predict(fit(A[tr & early], f), A[te & early])
                s[tag] = score(A.target[te & early].to_numpy(), p[.5], p[.85])
            fs = BASE + [SLOW] if s["base+slow"]["pinball85"] < s["base"]["pinball85"] else BASE
            res["choice_2019"] = dict(**s, chosen="base+slow" if SLOW in fs else "base")
            print(json.dumps(res, indent=1), flush=True)
            continue
        T = A[te & early].copy()
        p = predict(fit(A[tr & early], fs), T)
        T["ml50"], T["ml85"] = p[.5], p[.85]
        T["c50"], T["c85"] = np.quantile(A.target[tr & early], .5), np.quantile(A.target[tr & early], .85)
        mc, ew = np.full((len(T), 2), np.nan), np.full(len(T), np.nan)
        for i, r in enumerate(T.itertuples()):
            if r.recent:
                if r.n_done >= 10 or r.log_age_wd >= math.log1p(10):  # 7.1
                    x = np.ceil(sim(r.hist, r.n_rem) * 9 / 8)
                    mc[i] = np.quantile(x, .5, method="higher"), np.quantile(x, .85, method="higher")
                e = r.hist.mean()
                for q in r.hist:
                    e += .2 * (q - e)
                ew[i] = min(HMAX, math.ceil(r.n_rem / e)) if e > 0 else np.nan
        T["mc50"], T["mc85"], T["ew50"], T["ew85"] = mc[:, 0], mc[:, 1], ew, ew
        # 8.5: the 27.1 origins of releases with >= 15 tasks
        L = A[te & A.old_ok & (A.n_all >= 15) & A.frac.isin([.25, .5, .75])].copy()
        trL = A[tr & A.old_ok & (A.n_all >= 15) & A.frac.isin([.25, .5, .75])].copy()
        for X in (L, trL):
            q = np.array([np.quantile(sim(h, n), [.5, .85, .95]) for h, n in zip(X['hist'], X.n_rem)])
            for j, k in enumerate(("log_B50", "log_B85", "log_B95")):
                X[k] = np.log1p(q[:, j])
        p = predict(fit(trL, P.PFEATS, (.5, .85, .95)), L)
        L["ml50"], L["ml85"] = p[.5], p[.85]
        for k, v in milestone_baseline(L, G, d).items():
            L[k] = v
        for k, v in milestone_baseline(T, G, d).items():
            T[k] = v
        V[name] = (T, L)
        print(name, len(T), len(L), int(tr.sum()), flush=True)
    T, L = (pd.concat([V["2020"][i], V["2021"][i]], ignore_index=True) for i in (0, 1))

    def versus(X, base):
        x = X[X[f"{base}85"].notna()]
        y = x.target.to_numpy()
        a, b = pin(y, x.ml85.to_numpy()), pin(y, x[f"{base}85"].to_numpy())
        ci = C.cluster_boot_diff(x.ws, a, b)
        return dict(model=score(y, x.ml50.to_numpy(), x.ml85.to_numpy()), baseline=score(y, x[f"{base}50"].to_numpy(), x[f"{base}85"].to_numpy()),
                    ci90_pinball85=ci, ci90_AE50=C.cluster_boot_diff(x.ws, np.abs(y - x.ml50), np.abs(y - x[f"{base}50"])), better=bool(ci[1] < 0), not_worse_1pct=bool(ci[1] <= .01 * b.mean()))
    none = T[T.mc85.isna() & T.ew85.isna()]
    res["8.4"] = dict(vs_mc=versus(T, "mc"), vs_ewma=versus(T, "ew"), vs_constant=versus(T, "c"), where_nothing_answers=versus(none, "c"), per_year={k: versus(v[0], "c") for k, v in V.items()},
                      by_done={str(k): versus(g, "c") for k, g in T.groupby(pd.cut(T.n_done, [-1, 0, 4, 1e9], labels=["0", "1-4", "5+"]), observed=True)})
    res["8.5"] = dict(eligible={b: versus(L, b) for b in ("rel", "ws")}, eligible_unseen={b: versus(L[L.unseen], b) for b in ("rel", "ws")}, early={b: versus(T, b) for b in ("rel", "ws")})
    print(json.dumps({k: res[k] for k in ("8.4", "8.5")}, indent=1))
    json.dump(res, open(os.path.join(T7.OUT, "r8_finish.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
