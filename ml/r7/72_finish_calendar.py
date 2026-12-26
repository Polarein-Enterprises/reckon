"""Round 9: censored, sign-constrained finish models on calendar forecast days (REAL labels). Rules: ml/r7/PREREG.md, "Round 9".
Usage: python ml/r7/72_finish_calendar.py choice   -> ml/out/r7/r9_choice.json (2019 and 2020, outcomes as known on 1 January 2021)
       python ml/r7/72_finish_calendar.py final L4  -> ml/out/r7/r9_final.json  (2021, only after the choice is written)"""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import pandas as pd
from scipy.optimize import minimize

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "ml", "out", "r7")
DUMP = (pd.Timestamp("2022-01-05") - pd.Timestamp("1970-01-01")).days
LEVELS = (.05, .15, .30, .50, .70, .85, .95)
GRID = tuple(round(.05 * i, 2) for i in range(1, 20))
UP, DOWN = 1, -1
SETS = {"K2": {"age": UP, "open": UP},
        "CountsAge": {"open": UP, "started": UP, "unstarted": UP, "done": DOWN, "age": UP},
        "Counts": {"open": UP, "started": UP, "unstarted": UP, "done": DOWN},
        "L": {"open": UP, "started": UP, "unstarted": UP, "done": DOWN, "rate20": DOWN, "rate60": DOWN, "age": UP, "quiet": UP, "oldest": UP, "vpace": UP}}
_L2 = {**SETS["L"], "added60": UP}
_L3 = {**{k: v for k, v in _L2.items() if k != "done"}, "total": UP}
SETS |= {"L2": _L2, "L3": _L3, "L4": {**_L3, "stale": UP}}  # round 9b
ORDER = ["C", "K2", "Counts", "CountsAge", "L", "L2", "L3", "L4"]


def dayno(y):
    return (pd.Timestamp(y, 1, 1) - pd.Timestamp("1970-01-01")).days


def wd(d):
    return np.busday_count(np.datetime64("1970-01-01"), (np.asarray(d, np.int64) + 1).astype("datetime64[D]")) - 1


def inputs(P):
    l = np.log1p
    return pd.DataFrame(dict(open=l(P.open), started=l(P.started), unstarted=l(P.open - P.started), done=l(P.done), age=l(P.age), quiet=l(P.quiet), oldest=l(P.oldest),
                             vpace=P.vpace, rate20=np.log((P.s20 + .5) / P.n20), rate60=np.log((P.s60 + .5) / P.n60),
                             added60=np.log((P.c60 + .5) / P.n60), total=l(P.open + P.done), stale=l(np.maximum(0, P.quiet - 20))), index=P.index)


def known(P, D):
    """(days, finished) as known on day D."""
    ev = (P.event & (P.end < D)).to_numpy()
    c = np.maximum(0, wd(D - 1) - wd(P.a) - 1)
    return np.where(ev, P["T"], c).astype(float), ev


# ------------------------------------------------------------------ censored quantile regression
def _smooth(b, X, y, w, t, linear, h):
    r = y - X @ b
    u = r / h
    mid = np.abs(u) < 1
    loss = np.where(mid, h * (u * u / 4 + (t - .5) * u + .25), np.where(u > 0, t * r, (t - 1) * r))
    g = np.where(mid, u / 2 + t - .5, np.where(u > 0, t, t - 1.0))
    n = len(y)
    return (w @ loss - linear @ b) / n, (-(X.T @ (w * g)) - linear) / n


def fit(X, z, ev, signs, levels=LEVELS):
    """Linear quantiles of z on X with coefficient signs; a censored row past its own level is split between its time and infinity."""
    F = X[list(signs)].to_numpy(float)
    mu, sd = F.mean(0), F.std(0) + 1e-9
    A = np.column_stack([np.ones(len(F)), (F - mu) / sd])
    bounds = [(None, None)] + [(0, None) if s > 0 else (None, 0) if s < 0 else (None, None) for s in signs.values()]
    cross = np.full(len(z), np.nan)
    b = np.r_[np.median(z), np.zeros(F.shape[1])]
    out = {}
    for t in GRID:
        c = ~ev & ~np.isnan(cross)
        w = np.ones(len(z))
        w[c] = (t - cross[c]) / (1 - cross[c])
        lin = t * (A.T @ np.where(c, 1 - w, 0.0))  # the part at infinity pulls up with slope t
        for h in (.3, .05):
            b = minimize(_smooth, b, (A, z, w, t, lin, h), jac=True, method="L-BFGS-B", bounds=bounds, options=dict(maxiter=400)).x
        new = ~ev & np.isnan(cross) & (A @ b >= z)
        cross[new] = t
        if t in levels:
            out[t] = b.copy()
    return dict(features=list(signs), mean=mu.tolist(), sd=sd.tolist(), lo=F.min(0).tolist(), hi=F.max(0).tolist(), quantiles=list(levels), q={str(t): dict(coef=b[1:].tolist(), intercept=float(b[0]), shift=0.0) for t, b in out.items()}, n_fit=len(z))


def logs(m, X, clip=True):
    F = X[m["features"]].to_numpy(float)
    if clip:
        F = np.clip(F, m["lo"], m["hi"])
    Z = (F - np.array(m["mean"])) / np.array(m["sd"])
    return np.sort(np.maximum(np.column_stack([Z @ np.array(k["coef"]) + k["intercept"] + k["shift"] for k in m["q"].values()]), 0), axis=1)


# ------------------------------------------------------------------ scores under censoring
def km(r, ev):
    o = np.lexsort((~ev, r))
    r, ev = r[o], ev[o]
    return r, 1 - np.cumprod(np.where(ev, 1 - 1 / (len(r) - np.arange(len(r))), 1.0))


def km_q(r, ev, t):
    x, F = km(r, ev)
    k = np.searchsorted(F, t - 1e-12)
    return float(x[min(len(x) - 1, k)]), bool(k < len(x))


def cover(lt, ev, lq):
    x, F = km(lt - lq, ev)
    k = np.searchsorted(x, 1e-9, side="right")
    return float(F[k - 1]) if k else 0.0


def loss(T, ev, q, t, cap):
    """Pinball of min(T, cap) per row, times inverse-probability-of-censoring weight."""
    y, p = np.minimum(T, cap), np.minimum(q, cap)
    seen = ev | (T >= cap)
    x, G = km(T, ~ev)  # distribution of the follow-up
    k = np.searchsorted(x, y, side="left") - 1  # P(follow-up >= y)
    g = np.where(k >= 0, 1 - G[np.maximum(k, 0)], 1.0)
    w = np.where(seen, 1 / np.maximum(g, .02), 0.0)
    return np.where(y > p, t * (y - p), (1 - t) * (p - y)) * w


def score(P, D, L, cap, base=None, boot=0, seed=5):
    """L = {name: (ln P50, ln P85)}; coverage by Kaplan-Meier, loss, workspace intervals."""
    T, ev = known(P, D)
    lt = np.log1p(T)
    ws = P.ws.astype("category").cat.codes.to_numpy()
    out = dict(rows=len(P), releases=int(P.rid.nunique()), workspaces=int(P.ws.nunique()), unfinished=round(float(1 - ev.mean()), 3))
    ls = {k: loss(T, ev, np.expm1(a), .5, cap) / 2 + loss(T, ev, np.expm1(b), .85, cap) / 2 for k, (a, b) in L.items()}
    for k, (a, b) in L.items():
        out[k] = dict(cov50=round(cover(lt, ev, a), 3), cov85=round(cover(lt, ev, b), 3), loss=round(float(ls[k].mean()), 3), med50=round(float(np.median(np.expm1(a))) + 1), med85=round(float(np.median(np.expm1(b))) + 1))
    if boot:
        rng = np.random.default_rng(seed)
        ix = [np.flatnonzero(ws == w) for w in range(ws.max() + 1)]
        acc = {k: [] for k in L}
        S = {k: np.array([v[i].sum() for i in ix]) for k, v in ls.items()}
        n = np.array([len(i) for i in ix])
        draws = rng.integers(0, len(ix), (1000, len(ix)))
        for b, dr in enumerate(draws[:boot]):
            i = np.concatenate([ix[w] for w in dr])
            for k, (p, q) in L.items():
                acc[k].append((cover(lt[i], ev[i], p[i]), cover(lt[i], ev[i], q[i])))
        for k in L:
            v = np.quantile(np.array(acc[k]), [.05, .95], axis=0)
            out[k]["cov50_ci"], out[k]["cov85_ci"] = [round(float(x), 3) for x in v[:, 0]], [round(float(x), 3) for x in v[:, 1]]
            for r in (base or []):
                if r != k and r in L:
                    dd = (S[k][draws].sum(1) - S[r][draws].sum(1)) / n[draws].sum(1)
                    out[k][f"minus_{r}"] = [round(float(x), 3) for x in np.quantile(dd, [.05, .95])]
    return out


# ------------------------------------------------------------------ candidates
def models(P, D, sets=SETS):
    tr = P[P.a < D]
    T, ev = known(tr, D)
    z, X = np.log1p(T), inputs(tr)
    late = (tr.a >= D - 365).to_numpy()
    M = {"C": dict(const=[km_q(z, ev, t)[0] for t in LEVELS])}
    if late.any():
        M["C+"] = dict(const=[km_q(z[late], ev[late], t)[0] for t in LEVELS])
    for n, s in sets.items():
        m = fit(X, z, ev, s)
        m["releases"], m["workspaces"] = int(tr.rid.nunique()), int(tr.ws.nunique())
        M[n] = m
        q = logs(m, X[late])
        g = json.loads(json.dumps(m))
        g["reached"] = []
        for j, t in enumerate(LEVELS):
            v, ok = km_q(z[late] - q[:, j], ev[late], t)
            g["q"][str(t)]["shift"] = v
            g["reached"].append(ok)
        M[n + "+"] = g
    return M


def predict(m, X, js=(3, 5)):
    if "const" in m:
        return tuple(np.full(len(X), m["const"][j]) for j in js)
    q = logs(m, X)
    return tuple(q[:, j] for j in js)


def simulate(P, runs=400, cap=2000):
    """Item-count simulation of 7.2 on the last 60 working days, P50 / P85 in days after as_of (NaN when nothing finished)."""
    rng = np.random.default_rng(9)
    out = np.full((len(P), 3), np.nan)
    for i, (h, n) in enumerate(zip(P["hist"], P["open"])):
        h = np.asarray(h)
        if h.sum() == 0:
            continue
        left, d, days = np.full(runs, float(n)), 0, np.full(runs, float(cap))
        K = 200
        while d < cap:
            c = np.cumsum(h[rng.integers(0, 60, (runs, K))], axis=1)
            hit = (c >= left[:, None])
            f = hit.any(1) & (days == cap)
            days[f] = np.minimum(cap, d + hit[f].argmax(1) + 1)
            if (days < cap).all():
                break
            left -= c[:, -1]
            left[days < cap] = 1e18
            d += K
        out[i] = np.quantile(days, [.5, .85, .95])
    return out


def main(mode):
    P = pd.read_parquet(os.path.join(ROOT, "data", "r9_panel.parquet"))
    if mode == "choice":
        D1, cap, res = dayno(2021), 250, {}
        parts = []
        for y in (2019, 2020):
            M = models(P, dayno(y))
            te = P[(P.year == y)]
            X = inputs(te)
            L = {k: predict(m, X) for k, m in M.items()}
            res[str(y)] = score(te, D1, L, cap)
            res[str(y)]["reached"] = {k: m["reached"] for k, m in M.items() if "reached" in m}
            parts.append((te, L))
            print(y, json.dumps(res[str(y)], indent=0), flush=True)
        te = pd.concat([a for a, _ in parts])
        L = {k: tuple(np.concatenate([p[1][k][j] for p in parts]) for j in (0, 1)) for k in parts[0][1]}
        res["pooled"] = score(te, D1, L, cap, base=["C", "K2"], boot=200)
        dn, tot, qt = te.done.to_numpy(), (te.done + te.open).to_numpy(), te.quiet.to_numpy()
        for k, m in dict(nothing_finished=dn == 0, quiet=(dn > 0) & (qt >= 60), over_60=tot > 60, small=tot < 8).items():
            res[k] = score(te[m], D1, {n: tuple(v[m] for v in q) for n, q in L.items()}, cap)
        json.dump(res, open(os.path.join(OUT, "r9_choice.json"), "w"), indent=1)

    if mode == "final":
        assert os.path.exists(os.path.join(OUT, "r9_choice.json"))
        y, cap, best = 2021, 130, sys.argv[2]
        M = models(P, dayno(y), {k: SETS[k] for k in ("K2", "CountsAge", best)})
        te = P[P.year == y]
        X = inputs(te)
        L = {k: predict(m, X) for k, m in M.items() if not k.endswith("+")}
        D1 = DUMP
        full = lambda m, names, **k: score(te[m], D1, {n: tuple(v[m] for v in L[n]) for n in names}, cap, **k)
        rec = ((te.quiet < 60) & (te.done > 0)).to_numpy()
        done, op = te.done.to_numpy(), te.open.to_numpy()
        el = (done >= 5) & (op >= 3) & rec
        sm = simulate(te)
        f27 = recipe27(dayno(y))
        L["S"] = tuple(np.log1p(np.nan_to_num(sm[:, j], nan=0) * 9 / 8) for j in (0, 1))
        L["R"] = f27(te, sm)
        res = {"all": full(np.ones(len(te), bool), ("C", "K2", "CountsAge", best), base=["C", "K2"], boot=200)}
        st = dict(nothing_finished=done == 0, quiet=(done > 0) & ~rec, case_27_1=el, small=done + op < 8, tasks_8_60=(done + op >= 8) & (done + op <= 60), over_60=done + op > 60,
                  age_over_1y=(te.age > 261).to_numpy(), age_to_1y=(te.age <= 261).to_numpy(), undated_ok=done >= 1)
        for k, m in st.items():
            res[k] = full(m, ("C", "K2", "CountsAge", best), base=["C", "K2"], boot=100)
        res["simulation_can_run"] = full(rec, (best, "S"), base=["S"], boot=200)
        res["where_27_1_answers"] = full(el, (best, "S", "R"), base=["R", "S"], boot=200)
        for nm, z in (("without_abandoned", te[(te.event) | (wd(D1) - wd(te.last_life) <= 130)]), ("published_is_censoring", te)):
            q = {n: predict(M[n], inputs(z)) for n in (best, "CountsAge")}
            zz = z.copy()
            if nm == "published_is_censoring":
                zz["event"] = z.event & ~z.by_release
                T = z["T"].to_numpy(float)
                ev = zz.event.to_numpy()
                res[nm] = {n: dict(cov50=round(cover(np.log1p(T), ev, a), 3), cov85=round(cover(np.log1p(T), ev, b), 3)) for n, (a, b) in q.items()}
            else:
                res[nm] = score(zz, D1, q, cap)
        w = te.ws.map(te.ws.value_counts(normalize=True))
        res["largest_workspace_share"] = round(float(w.max()), 3)
        per = 1 / te.groupby("rid").a.transform("size")
        seen = wd(D1) - wd(te.a) - 1
        T, ev = known(te, D1)
        for n in (best, "CountsAge"):
            for j, t in ((0, "50"), (1, "85")):
                q = np.expm1(L[n][j])
                ok = seen >= q  # follow-up long enough to know the answer
                res.setdefault("known_answers", {})[f"{n}_{t}"] = dict(rows=int(ok.sum()), cover=round(float(((T <= q) & ev)[ok].mean()), 3), per_release=round(float(np.average(((T <= q) & ev)[ok], weights=per[ok])), 3))
        json.dump(res, open(os.path.join(OUT, "r9_final.json"), "w"), indent=1)
        for k, v in res.items():
            print(k, {a: b for a, b in v.items() if not isinstance(b, dict)} if isinstance(v, dict) else v)
            if isinstance(v, dict):
                for a, b in v.items():
                    if isinstance(b, dict):
                        print("   ", a, b)


def recipe27(D):
    """The 27.1 recipe of rounds 2-4 refitted before D: finished releases of 15+ tasks, final list, origins at 25/50/75% of the span."""
    import importlib.util
    s = importlib.util.spec_from_file_location("f61", os.path.join(ROOT, "ml", "r7", "61_finish.py"))
    F = importlib.util.module_from_spec(s)
    s.loader.exec_module(F)
    d, _ = F.load()
    O, G = F.origins(d)
    d0 = pd.Timestamp("1970-01-01") + pd.Timedelta(days=D)
    n = O.apply(lambda r: len(G[r.ws, r.fv]), axis=1)
    last = O.apply(lambda r: G[r.ws, r.fv].done.max(), axis=1)
    O = O[(n >= 15) & O.frac.isin([.25, .5, .75]) & (last < d0)]
    A = F.feats(O, G, d, None, None)
    A = A[(A.n_done >= 5) & (A.n_rem >= 3) & (A.recent > 0)].reset_index(drop=True)
    q = simulate(pd.DataFrame(dict(hist=list(A["hist"]), open=np.round(np.expm1(A.log_n_rem)).astype(int))))
    for j, k in enumerate(("log_B50", "log_B85", "log_B95")):
        A[k] = np.log1p(q[:, j])
    m = F.fit(A, F.P.PFEATS, (.5, .85, .95))
    l = np.log1p

    def f(P, sm):
        h = np.vstack(P["hist"].to_numpy())
        a = wd(P.a) - wd(P.first_start) + 1
        X = pd.DataFrame(dict(log_n_done=l(P.done), log_n_rem=l(P.open), log_n_started=l(P.started), log_n_unstarted=l(P.open - P.started), thr60=h.sum(1) / 60, thr20=h[:, -20:].sum(1) / 20,
                              log_age_wd=l(np.maximum(0, a)), log_scope60=l(P.scope84), mean_log_age_open=np.where(P.started > 0, P.sum_log_started / np.maximum(1, P.started), 0), vpace=P.vpace,
                              share_started=P.started / np.maximum(1, P.open)))
        for j, k in enumerate(("log_B50", "log_B85", "log_B95")):
            X[k] = l(np.nan_to_num(sm[:, j]))
        p = F.predict(m, X)
        return np.log1p(p[.5]), np.log1p(p[.85])
    return f


if __name__ == "__main__":
    main(sys.argv[1])
