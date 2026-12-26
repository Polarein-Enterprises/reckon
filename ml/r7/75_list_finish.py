"""Round 10: finish of the work now on the list (REAL labels unless a line says synthetic). Rules: ml/r7/PREREG.md, "Round 10".
Usage: python ml/r7/75_list_finish.py choice            -> ml/out/r7/r10_choice.json (2019 and 2020)
       python ml/r7/75_list_finish.py final work B2 U1  -> ml/out/r7/r10_final.json  (2021, the 2016-2017 tail, health), after the choice is written"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
from multiprocessing import Pool

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("f72", os.path.join(HERE, "72_finish_calendar.py"))
F = importlib.util.module_from_spec(_s)
_s.loader.exec_module(F)
LEVELS = (.05, .15, .30, .50, .70, .85)
SHIFT = 5
l = np.log1p
_b = lambda t, k, **a: {f"load{t}_{k}": 1, f"reg{t}_{k}": 0, f"loadreg{t}_{k}": 1, "vpace": 1, "q60": 1, **a}
SETS = {"A": {"load60_5": 1}, "B1": _b(60, 5), "B2": _b(60, 10), "B3": _b(40, 10), "B4": _b(60, 5, size60_5=1), "B5": _b(60, 10, size60_10=1), "B6": _b(60, 5, batch=0)}
UND = {"U1": {"loadall": 1}, "U2": {"loadall": 1, "age": 1}, "U3": {"open": 1, "done": -1, "age": 1}}
STEADY = ((20, 2), (60, 2.5), (100, 5))
SHARES = (.10, .25, .50, .75, .90, .97)


def shown(P):
    return ((P.done == 0) & (P.started > 0)) | ((P.done > 0) & (P.quiet < 60))


def known(P, D, lab):
    ev = (P[f"{lab}_event"] & (P[f"{lab}_end"] < D)).to_numpy()
    return np.where(ev, P[f"{lab}_T"], np.maximum(0, F.wd(D - 1) - F.wd(P.a) - 1)).astype(float), ev


def inputs(P):
    x = dict(open=l(P.open), done=l(P.done), age=l(P.age), vpace=P.vpace, q60=l(P.quiet / 60), loadall=l(P.open * (P.age + 1) / (P.done + .5)), batch=np.log((P.s60 + .5) / (P.f60 + .5)))
    for t, k in ((60, 5), (60, 10), (40, 10)):
        n = P[f"n{t}"] + k
        x[f"load{t}_{k}"] = l(P.open * n / (P[f"s{t}"] + .5))
        x[f"reg{t}_{k}"] = np.maximum(0, SHIFT + np.log((P[f"f{t}"] + .5) / n))
        x[f"loadreg{t}_{k}"] = x[f"load{t}_{k}"] * x[f"reg{t}_{k}"]
        x[f"size{t}_{k}"] = l(P.open + P.done) * np.maximum(0, SHIFT - x[f"reg{t}_{k}"])
    return pd.DataFrame(x, index=P.index)


def days(q):
    return np.ceil(np.expm1(q) - 1e-9) + 1


def steady():
    """SYNTHETIC projects at a constant pace, as the engine would read them."""
    rows = []
    for tot, wk in STEADY:
        r = wk / 5
        for f in SHARES:
            d = max(1, round(tot * f))
            at = np.ceil((np.arange(d) + 1) / r)  # finish day of each task
            age = int(at[-1])
            dw = age - at
            x = dict(tot=tot, wk=wk, share=f, left=(tot - d) / r, open=tot - d, started=min(5, tot - d), done=d, age=age, quiet=dw.min(), vpace=np.log(5))
            for t in (20, 40, 60):
                x[f"s{t}"], x[f"n{t}"] = np.exp(-dw / t).sum(), (1 - np.exp(-(age + 1) / t)) / (1 - np.exp(-1 / t))
                x[f"f{t}"] = np.exp(-np.unique(dw) / t).sum()
            rows.append(x)
    return pd.DataFrame(rows)


def next_day(P):
    Q = P.assign(quiet=P.quiet + 1, age=P.age + 1)
    for t in (20, 40, 60):
        Q[f"s{t}"] = P[f"s{t}"] * np.exp(-1 / t)
        Q[f"n{t}"] = (1 - np.exp(-(Q.age + 1) / t)) / (1 - np.exp(-1 / t))
        if f"f{t}" in P:
            Q[f"f{t}"] = P[f"f{t}"] * np.exp(-1 / t)
    return Q


def properties(m, te):
    S = steady()
    q = days(F.logs(m, inputs(S)))
    p50, p85 = q[:, 3].reshape(3, 6), q[:, 5].reshape(3, 6)
    left = S.left.to_numpy().reshape(3, 6)
    a = F.logs(m, inputs(te))
    move = days(F.logs(m, inputs(next_day(te)))[:, 3]) + 1 - days(a[:, 3])
    more = min((F.logs(m, inputs(te.assign(open=te.open + 1, started=te.started + s))) - a).min() for s in (0, 1))
    r = dict(steady={f"{t} at {w}": [f"{x:.1f}: {int(u)}/{int(v)}" for x, u, v in zip(left[i], p50[i], p85[i])] for i, (t, w) in enumerate(STEADY)},
             factor=round(float(np.exp(np.abs(np.log(p50 / left)).max())), 2), never_later=bool((np.diff(p50) <= 0).all() and (np.diff(p85) <= 0).all()), p85_at_97=float(p85[:, 5].max()),
             moved_over_3=round(float((np.abs(move) > 3).mean()), 4), more_open_min=float(more))
    r["ok_c"], r["ok_d"], r["ok_e"] = bool(r["factor"] <= 2 and r["never_later"] and r["p85_at_97"] < 40), bool(more >= -1e-9), bool(r["moved_over_3"] <= .01)
    return r


def cells(P):
    n = P.open + P.done
    s = P.done / n
    return {"none done": P.done == 0, "under 50%": (P.done > 0) & (s < .5), "50-90%": (s >= .5) & (s <= .9), "over 90%": s > .9, "3-7 tasks": n < 8, "8-60 tasks": (n >= 8) & (n <= 60), "over 60 tasks": n > 60}


def loss(T, ev, a, b, cap):
    return F.loss(T, ev, np.expm1(a), .5, cap) / 2 + F.loss(T, ev, np.expm1(b), .85, cap) / 2


def good(c):
    return .42 <= c[0] <= .58 and .80 <= c[1] <= .92


def score(P, T, ev, L, cap, base=(), boot=0, by=True):
    lt = l(T)
    ws = pd.factorize(P.ws)[0]
    out = dict(rows=len(P), releases=int(P.rid.nunique()), workspaces=int(P.ws.nunique()), reached=round(float(ev.mean()), 3))
    ls = {k: loss(T, ev, a, b, cap) for k, (a, b) in L.items()}
    rng = np.random.default_rng(5)
    ix = [np.flatnonzero(ws == w) for w in range(ws.max() + 1)]
    n = np.array([len(i) for i in ix])
    dr = rng.integers(0, len(ix), (1000, len(ix)))
    S = {k: np.array([v[i].sum() for i in ix]) for k, v in ls.items()}
    for k, (a, b) in L.items():
        r = out[k] = dict(cov=[round(F.cover(lt, ev, a), 3), round(F.cover(lt, ev, b), 3)], loss=round(float(ls[k].mean()), 3), median=[int(np.median(days(a))), int(np.median(days(b)))])
        if by:
            r["cells"] = {c: [int(m.sum()), round(F.cover(lt[m], ev[m], a[m]), 3), round(F.cover(lt[m], ev[m], b[m]), 3)] for c, m in ((c, m.to_numpy()) for c, m in cells(P).items())}
            r["outside"] = [c for c, v in r["cells"].items() if not good(v[1:])]
        for z in base:
            if z != k:
                r[f"minus {z}"] = [round(float(x), 3) for x in np.quantile((S[k][dr].sum(1) - S[z][dr].sum(1)) / n[dr].sum(1), [.05, .95])]
        if boot:
            v = [[F.cover(lt[i], ev[i], a[i]), F.cover(lt[i], ev[i], b[i])] for i in (np.concatenate([ix[w] for w in d]) for d in dr[:boot])]
            r["cov_ci"] = np.round(np.quantile(v, [.05, .95], axis=0).T, 3).tolist()
    return out


def models(P, D, lab, names):
    tr = P[P.a < D]
    T, ev = known(tr, D, lab)
    z, X = l(T), inputs(tr)
    arith = l(tr.open * tr.n20 / (tr.s20 + .5)).to_numpy()
    M = {"C": [F.km_q(z, ev, t)[0] for t in LEVELS], "PS": [F.km_q(z - arith, ev, t)[0] for t in LEVELS]}
    for n in names:
        M[n] = F.fit(X, z, ev, (SETS | UND)[n], levels=LEVELS)
        M[n]["releases"], M[n]["workspaces"] = int(tr.rid.nunique()), int(tr.ws.nunique())
    return M


def predict(M, te):
    """{name: ln(1 + days) at every level}"""
    X = inputs(te)
    ar = l(te.open * te.n20 / (te.s20 + .5)).to_numpy()[:, None]
    L = {"C": np.tile(M["C"], (len(te), 1)), "PR": np.tile(ar, (1, 6)), "PS": np.sort(np.maximum(0, ar + np.array(M["PS"])), 1)}
    return L | {n: F.logs(m, X) for n, m in M.items() if isinstance(m, dict)}


two = lambda L: {k: (v[:, 3], v[:, 5]) for k, v in L.items()}


def panel():
    P = pd.read_parquet(os.path.join(F.ROOT, "data", "r10_panel.parquet"))
    return P[shown(P)].reset_index(drop=True)


def job(a):
    lab, y = a
    P = panel()
    M = models(P, F.dayno(y), lab, [*SETS, *UND])
    te = P[P.year == y]
    return lab, y, te, predict(M, te), {n: properties(M[n], te) for n in SETS}


def choice():
    res = {}
    with Pool(4) as p:
        got = p.map(job, [(b, y) for b in ("list", "work") for y in (2019, 2020)])
    for lab in ("list", "work"):
        g = [x for x in got if x[0] == lab]
        te = pd.concat([x[2] for x in g])
        L = {k: np.vstack([x[3][k] for x in g]) for k in g[0][3]}
        T, ev = known(te, F.dayno(2021), lab)
        r = res[lab] = dict(pooled=score(te, T, ev, two(L), 250, base=("C", "PS")), properties={x[1]: x[4] for x in g})
        r["passes"] = [n for n in SETS if good(r["pooled"][n]["cov"]) and all(x[4][n][k] for x in g for k in ("ok_c", "ok_d", "ok_e"))]
        c = [(len(r["pooled"][n]["outside"]), n) for n in r["passes"]]
        if c:
            k = [n for o, n in c if o == min(c)[0]]
            best = min(r["pooled"][n]["loss"] for n in k)
            r["chosen"] = next(n for n in k if r["pooled"][n]["loss"] <= 1.01 * best)
        u = [n for n in UND if good(r["pooled"][n]["cov"]) and r["pooled"][n]["loss"] < r["pooled"]["C"]["loss"]]
        if u:
            best = min(r["pooled"][n]["loss"] for n in u)
            r["chosen_undated"] = next(n for n in u if r["pooled"][n]["loss"] <= 1.01 * best)
        print("=====", lab, {k: v for k, v in r["pooled"].items() if not isinstance(v, dict)}, "passes", r["passes"], "chosen", r.get("chosen"), r.get("chosen_undated"))
        for n, v in r["pooled"].items():
            if isinstance(v, dict):
                print(f"{n:3s} cov {v['cov']} loss {v['loss']} median {v['median']} -C {v.get('minus C')} -PS {v.get('minus PS')} outside {v['outside']}")
                print("      ", v["cells"])
        for y, q in r["properties"].items():
            for n, v in q.items():
                print(y, n, {k: w for k, w in v.items() if k != "steady"})
                if n in ("B2", r.get("chosen")):
                    print("      ", v["steady"])
    json.dump(res, open(os.path.join(F.OUT, "r10_choice.json"), "w"), indent=1)


# ------------------------------------------------------------------ health (10.5)
def level(over, plan, grace):
    return np.where(over <= 0, 0, np.where(over <= grace * np.maximum(plan, 1), 1, 2))


def balanced(v, on):
    f = lambda m, x: (v[m] == x).mean() if m.any() else np.nan
    return (f(on, 2) + .5 * f(on, 1) + f(~on, 0) + .5 * f(~on, 1)) / 2


def health(te, Q, T, ev, D):
    """`Q`: ln(1 + days) at every level. Planned lengths drawn from releases finished before the forecast year, by size."""
    P9 = pd.read_parquet(os.path.join(F.ROOT, "data", "r9_panel.parquet"))
    n = (te.open + te.done).to_numpy()
    u = np.random.default_rng(11).random(P9.rid.max() + 1)[te.rid.to_numpy()]
    size = np.select([n < 8, n <= 60], [0, 1], 2)
    plan = np.zeros(len(te))
    for y in te.year.unique():
        b = P9[P9.event & (P9.end < F.dayno(y))].groupby("rid").last()
        s, m = (b.age + b["T"] + 1).to_numpy(), (b.open + b.done).to_numpy()
        pools = [np.sort(s[k]) for k in (m < 8, (m >= 8) & (m <= 60), m > 60)]
        for i in np.flatnonzero((te.year == y).to_numpy()):
            z = pools[size[i]]
            plan[i] = z[int(u[i] * len(z))]
    k = plan - te.age.to_numpy()
    ok = (k > 0) & (ev | (T >= k))
    on = (ev & (T + 1 <= k))[ok]
    d = days(Q)[ok]
    now, new = level(d[:, 5] - k[ok], plan[ok], .1), np.where(d[:, 4] <= k[ok], 0, np.where(d[:, 3] > k[ok], 2, 1))
    ws = pd.factorize(te.ws.to_numpy()[ok])[0]
    ix = [np.flatnonzero(ws == w) for w in range(ws.max() + 1)]
    rng = np.random.default_rng(1)
    B = np.array([(balanced(now[i], on[i]), balanced(new[i], on[i])) for i in (np.concatenate([ix[w] for w in rng.integers(0, len(ix), len(ix))]) for _ in range(300))])
    g = lambda v: dict(balanced_error=round(float(balanced(v, on)), 3), on_time=[round(float((v[on] == x).mean()), 3) for x in (0, 1, 2)], late=[round(float((v[~on] == x).mean()), 3) for x in (0, 1, 2)])
    return dict(rows=int(ok.sum()), releases=int(te.rid[ok].nunique()), on_time=round(float(on.mean()), 3), now=g(now), rule_b=g(new), b_minus_now=np.round(np.quantile(B[:, 1] - B[:, 0], [.05, .95]), 3).tolist())


def final(lab, best, und):
    assert json.load(open(os.path.join(F.OUT, "r10_choice.json")))[lab]["chosen"] == best
    P = panel()
    res = {}
    te = P[P.year == 2021]
    M = models(P, F.dayno(2021), lab, [best, und])
    Q = predict(M, te)
    T, ev = known(te, F.DUMP, lab)
    res["2021"] = score(te, T, ev, two(Q), 130, base=("C", "PS", "PR"), boot=300)
    res["properties"] = properties(M[best], te)
    sm = F.simulate(te)
    can = ~np.isnan(sm[:, 0])
    S = {"S": tuple(np.log1p(np.nan_to_num(sm[:, j]) * 9 / 8)[can] for j in (0, 1)), best: tuple(Q[best][can][:, j] for j in (3, 5))}
    res["where the simulation runs"] = score(te[can], T[can], ev[can], S, 130, base=("S",), boot=100)
    old = te.age.to_numpy() > 261
    res["undated, over a year"] = score(te[old], T[old], ev[old], two({"C": Q["C"][old], und: Q[und][old]}), 130, base=("C",), boot=100, by=False)
    res["undated, up to a year"] = score(te[~old], T[~old], ev[~old], two({"C": Q["C"][~old], und: Q[und][~old]}), 130, base=("C",), boot=100, by=False)
    parts = []
    for y in (2016, 2017):
        x = P[P.year == y]
        parts.append((x, predict(models(P, F.dayno(y), lab, [best, und]), x)))
    x = pd.concat([a for a, _ in parts])
    L = {k: np.vstack([b[k] for _, b in parts]) for k in parts[0][1]}
    Tt, et = known(x, F.DUMP, lab)
    res["tail 2016-2017"] = score(x, Tt, et, two(L), 1000, base=("C", "PS"), boot=200)
    c = [(P[P.year == y], F.dayno(y)) for y in (2019, 2020)]
    te2 = pd.concat([a for a, _ in c])
    q2 = np.vstack([predict(models(P, D, lab, [best]), a)[best] for a, D in c])
    t2, e2 = known(te2, F.dayno(2021), lab)
    res["health 2019-2020"], res["health 2021"] = health(te2, q2, t2, e2, F.dayno(2021)), health(te, Q[best], T, ev, F.DUMP)
    a, f, p = res["2021"][best], res["tail 2016-2017"][best], res["properties"]
    s = res["where the simulation runs"]
    res["accept"] = dict(a=good(a["cov"]) and not a["outside"], b=all(a[f"minus {z}"][1] < 0 for z in ("C", "PS", "PR")) and s[best]["loss"] < s["S"]["loss"], c=p["ok_c"], d=p["ok_d"], e=p["ok_e"],
                         f=good(f["cov"]) and all(f[f"minus {z}"][1] < 0 for z in ("C", "PS")), health=res["health 2021"]["b_minus_now"][1] < 0)
    json.dump(res | {"model": M[best], "undated": M[und]}, open(os.path.join(F.OUT, "r10_final.json"), "w"), indent=1)
    print(json.dumps(res, indent=None).replace('}, "', '},\n "'))


if __name__ == "__main__":
    choice() if sys.argv[1] == "choice" else final(*sys.argv[2:5])
