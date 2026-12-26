"""Round 8: task duration (8.1), chance of finishing by a date (8.2) and team history (8.3) on Jira (REAL labels).
Rules: ml/r7/PREREG.md, "Round 8". Writes ml/out/r7/r8_duration.json. V0 chooses, W1 + W2 decide, W3 is reported."""
from __future__ import annotations

import importlib.util
import json
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("p56", os.path.join(HERE, "56_partial_inputs.py"))
Q = importlib.util.module_from_spec(_s)
_s.loader.exec_module(Q)
K, C, T7, ALL = Q.K, Q.C, Q.T7, Q.ALL
E18, E25, EAI = T7.ENGINE18, K.ENGINE25, K.ENGINE_AI
WIN = {"V0": ("2020-07-01", "2020-09-01"), **K.WINDOWS}
END = K.DUMP + pd.Timedelta(days=1)
WS = (0.25, 0.5, 0.75)
W8, N8, MINP, LAST = 20, 10, 5, 60


def ceil_days(q):
    return np.maximum(1, np.ceil(np.exp(q) - 1e-9))


class Dist:
    """Residual distribution (Kaplan-Meier) with a Pareto tail beyond its 0.98 quantile."""

    def __init__(self, r, ev):
        x, F = K.km(r, ev)
        self.u = np.concatenate([np.arange(0.005, 0.98, 0.005), [0.98]])
        self.r = np.array([x[min(len(x) - 1, np.searchsorted(F, t - 1e-12))] for t in self.u])
        a, b = np.interp(.90, self.u, self.r), self.r[-1]
        self.alpha = float(np.log(0.10 / 0.02) / max(b - a, 1e-6))

    def S(self, z):
        z = np.asarray(z, float)
        s = 1 - np.interp(z, self.r, self.u, left=0.0)
        return np.where(z > self.r[-1], 0.02 * np.exp(-self.alpha * np.clip(z - self.r[-1], 0, 50)), s)


def models(d, old, D):
    """S and M refitted at D on seen workspaces; centre functions and calibration."""
    L = models.L
    fit = d[~d.unseen & (d.t0 >= "2015-01-01") & (d.t0 < D - pd.DateOffset(months=3)) & d.event & (d.done < D)]
    calm = (d.unseen & (d.t0 >= D - pd.DateOffset(months=9)) & (d.t0 < D)).to_numpy()
    v = L.fit(old[~old.unseen_r2], D, True)
    fo, _ = C.make_fit(old[~old.unseen_r2 & (old.t0 < D)], D)
    Xf = fo.loc[fo.ev_obs, v.feats].to_numpy(float)
    v.lo, v.hi = Xf.min(0), Xf.max(0)
    mod = K.fit_model(fit, Q.SIZE)
    sh = K.calibrate(mod, d[calm], D)

    def p50s(mask, feats, sfeats=E18):
        """ln P50 of S (its own inputs) and of M (feats)."""
        X = np.where(np.isin(ALL, feats), d.loc[mask, ALL].to_numpy(float), np.nan)
        return (Q.blend_centre(v, old[mask], sfeats) + v.shifts[0.5],
                mod.predict(X) + sh[T7.bucket(len(feats))][.5], mod.predict(X) + sh[T7.bucket(len(feats))][.85])
    return p50s, calm, v, sh


def brier_rows(d, w, D, E):
    """Open, started tasks on each Monday, with horizon r and outcome."""
    te = d[d.unseen & (d.t0 >= D - pd.Timedelta(days=400)) & (d.t0 < E)]
    out = []
    for o in pd.date_range(D, E, freq="W-MON", inclusive="left"):
        a = te[(te.t0.dt.normalize() <= o) & ~(te.event & (te.done.dt.normalize() <= o))]
        if not len(a):
            continue
        s, od = a.t0.values.astype("datetime64[D]"), np.datetime64(o.date())
        age = np.maximum(1, np.busday_count(s, od + 1))
        due = a.due.values.astype("datetime64[D]")
        rd = np.where(np.isnat(due), -1, np.busday_count(od + 1, np.where(np.isnat(due), od, due) + 1))
        for kind, r in (("r5", np.full(len(a), 5)), ("r20", np.full(len(a), 20)), ("due", rd)):
            ok = (r > 0) & (r <= 250)
            tgt = np.busday_offset(np.full(ok.sum(), od), r[ok], roll="backward")
            known = tgt <= np.datetime64(K.DUMP.date())
            y = (a.event.to_numpy()[ok] & (a.done.values.astype("datetime64[D]")[ok] <= tgt)).astype(float)
            out.append(pd.DataFrame(dict(i=a.index[ok], ws=a.ws.to_numpy()[ok], cls=a.size_class.to_numpy()[ok], o=o, age=age[ok], r=r[ok], kind=kind, y=y))[known])
    return pd.concat(out, ignore_index=True)


def km_class(d, rows):
    """19.1 on the task's own workspace."""
    res = np.full(len(rows), np.nan)
    by = {k: g for k, g in d.groupby(["ws", "size_class"])}
    for (ws, cls, o), g in rows.groupby(["ws", "cls", "o"]):
        h = by[ws, cls]
        s, f = h.t0.values.astype("datetime64[D]"), h.done.values.astype("datetime64[D]")
        od = np.datetime64(o.date())
        fin = h.event.to_numpy() & (f <= od)
        dn = h.y.to_numpy()[fin & (f >= od - 180)]
        op = np.maximum(1, np.busday_count(s[(s <= od) & ~fin], od + 1))
        if len(dn) < 10:
            continue
        dn, op = np.sort(dn), np.sort(op)
        for i, a, r in zip(g.index, g.age, g.r):
            if (dn > a).sum() < 3:
                continue
            c = 1.0
            for t in np.unique(dn[(dn > a) & (dn <= a + r)]):
                c *= 1 - (dn == t).sum() / ((dn >= t).sum() + (op >= t).sum())
            res[i] = 1 - c
    return res


def ols(c, y):
    v = np.var(c)
    b = 0.0 if v < 1e-12 else min(1.0, max(0.0, float(np.mean((c - c.mean()) * (y - y.mean())) / v)))
    return y.mean() - b * c.mean(), b


def q1(x, p):
    x = np.sort(x)
    return x[max(0, int(np.ceil(p * len(x) - 1e-12)) - 1)]


def adjusted(c, hc, hy):
    """8.3: P50 and P85 (ln) of a task with centre c after the team's finished tasks hc, hy (latest LAST)."""
    a, b = ols(hc, hy)
    e = hy - a - b * hc
    return a + b * c + q1(e, .5), a + b * c + q1(e, .85)


def team(tgt, hist):
    """tgt / hist: ws, t0, done, y, c (ln P50), p50, p85, e50, e85 (own sample). Day resolution. Returns both rules' answers."""
    hist = hist.sort_values("done", kind="stable").reset_index(drop=True)
    n = len(hist)
    adj = np.full(n, np.nan)
    G = {}
    for w, g in hist.groupby("ws"):
        dn, c, ly = g.done.to_numpy(), g.c.to_numpy(), np.log(g.y.to_numpy())
        for i, t0, ci in zip(g.index, g.t0.to_numpy(), c):
            j = np.searchsorted(dn, t0, "left")
            if j >= MINP:
                adj[i] = ceil_days(adjusted(ci, c[max(0, j - LAST):j], ly[max(0, j - LAST):j])[0])
        y = g.y.to_numpy()
        G[w] = dict(dn=dn, c=c, ly=ly, el=np.abs(g.p50.to_numpy() - y), ea=np.abs(adj[g.index] - y), eo=np.abs(g.e50.to_numpy() - y))
    o = {k: tgt[a].to_numpy(float).copy() for k, a in (("own50", "p50"), ("own85", "p85"), ("adj50", "p50"), ("adj85", "p85"))}
    fo, fa = np.zeros(len(tgt), bool), np.zeros(len(tgt), bool)
    for i, (w, t0, c, e50, e85) in enumerate(zip(tgt.ws, tgt.t0.to_numpy(), tgt.c, tgt.e50, tgt.e85)):
        g = G.get(w)
        if g is None:
            continue
        j = np.searchsorted(g["dn"], t0, "left")
        for err, flag in ((g["eo"], fo), (g["ea"], fa)):
            k = np.flatnonzero(~np.isnan(err[:j]))[-W8:]
            flag[i] = len(k) >= N8 and 2 * err[k].sum() <= g["el"][k].sum()
        if fo[i] and not np.isnan(e50):
            o["own50"][i], o["own85"][i] = e50, max(e50, e85)
        else:
            fo[i] = False
        if fa[i]:
            a, b = adjusted(c, g["c"][max(0, j - LAST):j], g["ly"][max(0, j - LAST):j])
            o["adj50"][i], o["adj85"][i] = ceil_days(a), ceil_days(max(a, b))
    return o, fo, fa


def main():
    models.L = K.load_mod("lab", "ml", "r5", "32_label.py")
    SW = K.load_mod("sw", "ml", "r5", "34_switch.py")
    d = K.data().reset_index(drop=True)
    old = models.L.relabel(C.load())
    old["unseen_r2"] = old.unseen_r2.to_numpy()
    assert (old.key.to_numpy() == d.key.to_numpy()).all()
    old = old.reset_index(drop=True)
    off = json.load(open(os.path.join(models.L.OUT, "r5_label.json")))["select_2020"]["offset_new"]
    subs = {k: v for k, v in T7.subsets().items() if k.startswith(("k10", "k5"))}
    out, err, w8 = {}, {}, None
    for w, (a, b) in WIN.items():
        D, E = pd.Timestamp(a), pd.Timestamp(b)
        p50s, calm, v, sh = models(d, old, D)
        m = ((d.t0 >= D) & (d.t0 < E) & d.unseen).to_numpy()
        te = d[m]
        yl, fin = K.outcome(te, END)
        yd = np.exp(yl)
        yc, fc = K.outcome(d[calm], D)
        res = {}

        def add(name, c50, c85):
            p, q = ceil_days(c50), ceil_days(c85)
            e = np.abs(p - yd)
            res[name] = dict(MAE=float(e[fin].mean()), MedAE=float(np.median(e[fin])), cov85=K.km_at0(yl - np.log(q), fin), cov50=K.km_at0(yl - np.log(p), fin), mean_p85=float(q.mean()))
            err[w, name] = e[fin]
        dist = {}
        for s, feats, sf in [("engine25", E25, E18), ("engine_ai", EAI, E18)] + [(k, f, f) for k, f in subs.items()]:
            cs, cm, cm85 = p50s(m, feats, sf)
            ks, km_, _ = p50s(calm, feats, sf)
            add(f"S:{s}", cs, cs - v.shifts[.5] + v.shifts[.85] + off)
            add(f"M:{s}", cm, cm85)
            for x in (WS if w8 is None else (w8,)):
                r = Dist(yc - (x * km_ + (1 - x) * ks), fc)
                c = x * cm + (1 - x) * cs
                add(f"B{x}:{s}", c, c + np.interp(.85, r.u, r.r))
                dist[x, s] = r
        if w8 is None:
            w8 = min(WS, key=lambda x: res[f"B{x}:engine25"]["MAE"])
            out["w"] = w8
        err[w, "ws"] = te.ws.to_numpy()[fin]
        # 8.2
        R = brier_rows(d, w, D, E)
        ix = np.unique(R.i)
        msk = np.zeros(len(d), bool)
        msk[ix] = True
        cs, cm, _ = p50s(msk, E25)
        cen = {"S": pd.Series(cs, index=np.flatnonzero(msk)), "B": pd.Series(w8 * cm + (1 - w8) * cs, index=np.flatnonzero(msk))}
        ks, _, _ = p50s(calm, E25)
        ds = {"S": Dist(yc - ks, fc), "B": dist[w8, "engine25"]}
        for q in ("S", "B"):
            c = cen[q].loc[R.i].to_numpy()
            R[q] = 1 - ds[q].S(np.log(R.age + R.r) - c) / ds[q].S(np.log(R.age) - c)
        R["KM"] = km_class(d, R)
        err[w, "R"] = R
        # 8.3, all workspaces
        t = ((d.t0 >= D - pd.Timedelta(days=400)) & (d.t0 < E)).to_numpy()
        cs, cm, _ = p50s(t, E25)
        P = d.loc[t, ["ws", "t0", "done", "event", "y", "size_class", "unseen"]].copy()
        P["t0"], P["done"] = P.t0.dt.normalize(), P.done.dt.normalize()
        P["e50"], P["e85"] = SW.empirical(old, P)
        for q, c, k85 in (("S", cs, v.shifts[.85] + off - v.shifts[.5]), ("B", w8 * cm + (1 - w8) * cs, float(np.interp(.85, dist[w8, "engine25"].u, dist[w8, "engine25"].r)))):
            P["c"], P["p50"], P["p85"] = c, ceil_days(c), ceil_days(c + k85)
            T = P[P.t0 >= D]
            o, fo, fa = team(T, P[P.event & P.done.notna()])
            f = T.event.to_numpy()
            yl2, fin2 = K.outcome(d.loc[T.index], END)
            for nm, p5, p8, fl in (("none", T.p50, T.p85, fa & False), ("own", o["own50"], o["own85"], fo), ("adj", o["adj50"], o["adj85"], fa)):
                e = np.abs(np.asarray(p5) - T.y.to_numpy())[f]
                res[f"team_{q}:{nm}"] = dict(MAE=float(e.mean()), cov85=K.km_at0(yl2 - np.log(np.asarray(p8, float)), fin2), fired=float(fl.mean()))
                err[w, f"team_{q}:{nm}"] = e
            for nm, fl in (("own", fo), ("adj", fa)):  # where a rule fires: every answer on those rows
                g = fl[f]
                res[f"team_{q}:where_{nm}_fires"] = dict(n=int(g.sum()), **{x: float(err[w, f"team_{q}:{x}"][g].mean()) if g.any() else None for x in ("none", "own", "adj")})
        err[w, "team_ws"] = T.ws.to_numpy()[f]
        out[w] = dict(n=int(m.sum()), finished=int(fin.sum()), workspaces=int(te.ws.nunique()), results=res)
        print(w, out[w]["n"], out[w]["finished"], out[w]["workspaces"])
        for k, r in res.items():
            if not k.split(":")[1].startswith("k"):
                print("  ", k, {x: None if z is None else round(z, 3) for x, z in r.items()}, flush=True)
    B = f"B{w8}"
    pool = lambda n: np.concatenate([err[x, n] for x in ("W1", "W2")])  # noqa: E731
    kk = lambda q, k: np.mean([pool(f"{q}:{s}") for s in subs if s.startswith(k + "_")], 0)  # noqa: E731
    W = pool("ws")
    dec = {}
    for s in ("engine25", "engine_ai"):
        x, y = pool(f"{B}:{s}"), pool("S:engine25")
        cov = [out[q]["results"][f"{B}:{s}"]["cov85"] for q in ("W1", "W2")]
        ci = C.cluster_boot_diff(W, x, y)
        dec[f"8.1:{s}"] = dict(blend=float(x.mean()), S=float(y.mean()), M=float(pool(f"M:{s}").mean()), ci90=ci, cov85=cov, ok=bool(ci[1] <= .01 * y.mean() and all(abs(c - .85) <= .04 for c in cov)))
    for k in ("k10", "k5"):
        x, y = kk(B, k), kk("S", k)
        ci = C.cluster_boot_diff(W, x, y)
        dec[f"8.1:{k}"] = dict(blend=float(x.mean()), S=float(y.mean()), M=float(kk("M", k).mean()), ci90=ci, ok=bool(ci[1] <= .01 * y.mean()),
                               cov85={q: [float(np.mean([out[z]["results"][f"{q}:{s}"]["cov85"] for s in subs if s.startswith(k + "_")])) for z in ("W1", "W2")] for q in (B, "S", "M")})
    R = pd.concat([err["W1", "R"], err["W2", "R"]], ignore_index=True)
    base = err["V0", "R"].groupby("kind").y.mean()
    R["const"] = R.kind.map(base)
    sq = lambda q, r: ((r[q] - r.y) ** 2).to_numpy()  # noqa: E731
    for q in ("S", "B"):
        r = R[R.KM.notna()]
        z = R[R.KM.isna()]
        ci = C.cluster_boot_diff(r.ws, sq(q, r), sq("KM", r))
        dec[f"8.2:{q}"] = dict(rows=len(r), tasks=int(r.i.nunique()), brier=float(sq(q, r).mean()), brier_km=float(sq("KM", r).mean()), brier_const=float(sq("const", r).mean()), ci90=ci, ok=bool(ci[1] <= .005),
                               per_kind={k: dict(n=len(g), model=float(sq(q, g).mean()), km=float(sq("KM", g).mean()), const=float(sq("const", g).mean())) for k, g in r.groupby("kind")},
                               no_km=dict(rows=len(z), model=float(sq(q, z).mean()), const=float(sq("const", z).mean()), ci90=C.cluster_boot_diff(z.ws, sq(q, z), sq("const", z))),
                               calibration=[dict(n=len(g), predicted=float(g[q].mean()), happened=float(g.y.mean())) for _, g in R.groupby(pd.cut(R[q], np.linspace(0, 1, 11), include_lowest=True), observed=True)])
    dec["8.2:km_calibration"] = [dict(n=len(g), predicted=float(g.KM.mean()), happened=float(g.y.mean())) for _, g in R[R.KM.notna()].groupby(pd.cut(R.KM[R.KM.notna()], np.linspace(0, 1, 11), include_lowest=True), observed=True)]
    for q in ("S", "B"):
        x, y = pool(f"team_{q}:adj"), pool(f"team_{q}:own")
        ci = C.cluster_boot_diff(pool("team_ws"), x, y)
        dec[f"8.3:{q}"] = dict(adj=float(x.mean()), own=float(y.mean()), none=float(pool(f"team_{q}:none").mean()), n=len(x), ci90=ci, ok_jira=bool(ci[1] <= .01 * y.mean()))
    out["decision"] = dec
    print(json.dumps(dec, indent=1))
    json.dump(out, open(os.path.join(T7.OUT, "r8_duration.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
