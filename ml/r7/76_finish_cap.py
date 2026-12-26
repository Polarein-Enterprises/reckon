"""Spec 2.2.1, after a review: one more finished task could move the date later on large lists, because the slope of `regular`,
b_regular + b_load_regular x load, turns positive above a load of -b_regular / b_load_regular. Three fixes without a refit, tried in this order:
  cap    `load` stops at that point inside the interaction, per level. Dates on large lists become far too early (over 60 tasks: P50 0.431 -> 0.378).
  slope  as `cap`, but the rest of `load` keeps multiplying the fitted mean of `regular`. Milder, same direction; untouched days move more.
  past   (shipped) the coefficients stay; the date is the earliest answer over the list as it stood after each of its finish days, with the later
         finishes counted as still open. One more finish only adds an answer, so it can never move the date later. Nothing was tuned.
Scored on the registered tables of 75_list_finish.py `final` (REAL labels, years seen before) to see that nothing got worse.
Usage: python ml/r7/76_finish_cap.py -> ml/out/r7/r10_cap.json"""
from __future__ import annotations

import importlib.util
import json
import os
from multiprocessing import Pool

import numpy as np
import pandas as pd


def _load(name, file):
    s = importlib.util.spec_from_file_location(name, os.path.join(os.path.dirname(os.path.abspath(__file__)), file))
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


G = _load("f75", "75_list_finish.py")
F = G.F
LO, RE, LR = "load40_10", "reg40_10", "loadreg40_10"


def capped(m, X, how):
    f, sd = m["features"], np.array(m["sd"])
    V = np.clip(X[f].to_numpy(float), m["lo"], m["hi"])
    i, j = f.index(RE), f.index(LR)
    out = []
    for k in m["q"].values():
        b, W = np.array(k["coef"]), V.copy()
        r, x = b[i] / sd[i], b[j] / sd[j]
        if r < 0 < x:
            top = np.maximum(0, X[LO] + r / x)  # load beyond the point where the slope of `regular` is 0
            W[:, j] = np.clip((X[LO] - top) * X[RE] + (top * m["mean"][i] if how == "slope" else 0), m["lo"][j], m["hi"][j])
        out.append(((W - np.array(m["mean"])) / sd) @ b + k["intercept"] + k["shift"])
    return np.sort(np.maximum(np.column_stack(out), 0), axis=1)


def past(m, P, H):
    """`H`: per row the working days since each finish (one entry per item)."""
    row, day, cnt = [], [], []
    for i, h in enumerate(H):
        d, c = np.unique(h, return_counts=True)
        d, c = (d[::-1], c[::-1]) if len(d) else (np.array([P.quiet.iloc[i]]), np.array([0]))  # oldest first
        row.append(np.full(len(d), i)), day.append(d), cnt.append(c)
    at = np.r_[0, np.cumsum([len(x) for x in row])[:-1]]
    t = pd.DataFrame(dict(row=np.concatenate(row), day=np.concatenate(day), cnt=np.concatenate(cnt)))
    g = t.assign(s=t.cnt * np.exp(-t.day / 40), f=(t.cnt > 0) * np.exp(-t.day / 40)).groupby("row")[["cnt", "s", "f"]].cumsum()
    Q = P.iloc[t.row].reset_index(drop=True)
    Q = Q.assign(quiet=t.day, s40=g.s, f40=g.f, open=Q.open + g.groupby(t.row).cnt.transform("last") - g.cnt)
    return np.minimum.reduceat(F.logs(m, G.inputs(Q)), at, axis=0)


def predict(m, P, H, how):
    return past(m, P, H) if how == "past" else capped(m, G.inputs(P), how) if how else F.logs(m, G.inputs(P))


def history(P):
    x = pd.read_parquet(os.path.join(F.ROOT, "data", "r9_rows.parquet"))
    x = x[x.is_done & x.rid.isin(P.rid.unique())].sort_values("rid", kind="stable")
    rid, lo, hi, done = (x[c].to_numpy() for c in ("rid", "lo", "hi", "done"))
    a, b = np.searchsorted(rid, P.rid, "left"), np.searchsorted(rid, P.rid, "right")
    return [(F.wd(d) - F.wd(done[i:j][(lo[i:j] <= d) & (d < hi[i:j])])).astype(int) for i, j, d in zip(a, b, P.a)]


def run(y):
    P = G.panel()
    te = P[P.year == y].reset_index(drop=True)
    H = history(te)
    k = np.array([len(h) for h in H])
    assert (k == te.done).all() and np.allclose([np.exp(-h / 40).sum() for h in H], te.s40)
    M = G.models(P, F.dayno(y), "work", ["B3"])
    base = {k: v for k, v in G.predict(M, te).items() if k in ("C", "PS", "PR")}
    m, res = M["B3"], {}
    ok = ((te.open > 1) & (te.done > 0)).to_numpy()  # before the first finish no date is shown
    te1, H1 = te[ok], [h for h, o in zip(H, ok) if o]
    fin = te1.assign(open=te1.open - 1, done=te1.done + 1, quiet=0, s40=te1.s40 + 1, f40=te1.f40 + (te1.quiet > 0))
    if y != 2021:
        ok, fin = None, None
    for how in (None, "cap", "slope", "past"):
        q = predict(m, te, H, how)
        r = res[how or "before"] = dict(q=q)
        r["next"] = predict(m, G.next_day(te), [h + 1 for h in H], how)
        r["more"] = min((predict(m, te.assign(open=te.open + 1, started=te.started + s), H, how) - q).min() for s in (0, 1))
        if ok is not None:
            r["finish"] = G.days(predict(m, fin, [np.r_[h, 0] for h in H1], how)) - G.days(q[ok])
    return te, base, res


def main():
    with Pool(3) as p:
        got = p.map(run, [2021, 2016, 2017])
    res = {}

    def table(parts, how, cap, boot, mask=lambda t: np.ones(len(t), bool)):
        k = [mask(x[0]) for x in parts]
        te = pd.concat([x[0][i] for x, i in zip(parts, k)])
        T, ev = G.known(te, F.DUMP, "work")
        L = {n: np.vstack([x[1][n][i] for x, i in zip(parts, k)]) for n in ("C", "PS", "PR")} | {"B3": np.vstack([x[2][how]["q"][i] for x, i in zip(parts, k)])}
        return G.score(te, T, ev, G.two(L), cap, base=("C", "PS", "PR"), boot=boot)["B3"]

    te, _, r = got[0]
    done = lambda t: (t.done > 0).to_numpy()
    T, ev = G.known(te, F.DUMP, "work")
    for how, v in r.items():
        mv = np.abs(G.days(v["next"][:, 3]) + 1 - G.days(v["q"][:, 3]))
        res[how] = {"2021": table(got[:1], how, 130, 300), "2021, a date is shown": table(got[:1], how, 130, 0, done), "2016-2017": table(got[1:], how, 1000, 0), "2016-2017, a date is shown": table(got[1:], how, 1000, 0, done),
                    "health 2021": G.health(te, v["q"], T, ev, F.DUMP), "untouched day moves P50 more than 3 days": dict(all=round(float((mv > 3).mean()), 4), shown=round(float((mv[done(te)] > 3).mean()), 4), most=float(mv.max())),
                    "one more open task, smallest change": float(v["more"]),
                    "one more finish today gives a later date": {n: dict(share=round(float((v["finish"][:, i] > 0).mean()), 4), most_days=int(v["finish"][:, i].max())) for n, i in (("P50", 3), ("P70", 4), ("P85", 5))},
                    "changed P50": round(float((G.days(v["q"][:, 3]) != G.days(r["before"]["q"][:, 3])).mean()), 4)}
        print("=====", how)
        for k, w in res[how].items():
            print(k, json.dumps(w))
    json.dump(res, open(os.path.join(F.OUT, "r10_cap.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
