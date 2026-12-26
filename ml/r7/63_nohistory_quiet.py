"""Round 8: finish without recorded finish dates (8.7) and 27.1 after a quiet spell (8.8), Jira releases (REAL).
Rules: ml/r7/PREREG.md. Writes ml/out/r7/r8_nohistory.json."""
from __future__ import annotations

import importlib.util
import json
import os

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("f61", os.path.join(HERE, "61_finish.py"))
F = importlib.util.module_from_spec(_s)
_s.loader.exec_module(F)
C, P, pin, score = F.C, F.P, F.pin, F.score


def with_sim(X):
    q = np.array([np.quantile(F.sim(h, n), [.5, .85, .95]) for h, n in zip(X["hist"], X.n_rem)])
    for j, k in enumerate(("log_B50", "log_B85", "log_B95")):
        X[k] = np.log1p(q[:, j])
    X["f50"], X["f85"] = np.ceil(q[:, 0] * 9 / 8), np.ceil(q[:, 1] * 9 / 8)
    return X


def pair(X, a, b):
    y = X.target.to_numpy()
    x, z = pin(y, X[a + "85"].to_numpy()), pin(y, X[b + "85"].to_numpy())
    ci = C.cluster_boot_diff(X.ws, x, z)
    return dict({a: score(y, X[a + "50"].to_numpy(), X[a + "85"].to_numpy()), b: score(y, X[b + "50"].to_numpy(), X[b + "85"].to_numpy())},
                ci90_pinball85=ci, ci90_AE50=C.cluster_boot_diff(X.ws, np.abs(y - X[a + "50"]), np.abs(y - X[b + "50"])), better=bool(ci[1] < 0))


def main():
    d, _ = F.load()
    O, G = F.origins(d)
    unseen = O.ws.map(d.groupby("ws").unseen.first())
    N, Q = [], []
    for year in (2020, 2021):
        D, E = pd.Timestamp(year, 1, 1), pd.Timestamp(year + 1, 1, 1)
        A = F.feats(O[((O["last"] < D) & ~unseen) | ((O.origin >= D) & (O.origin < E))], G, d, None, None)
        tr, te = A["last"] < D, A.origin >= D
        ok = A.n_done >= 1
        T = A[te & ok].copy()
        for tag, fs in (("nohist", F.NOHIST), ("withhist", F.BASE)):
            p = F.predict(F.fit(A[tr & ok], fs), T)
            T[tag + "50"], T[tag + "85"] = p[.5], p[.85]
        T["const50"], T["const85"] = np.quantile(A.target[tr & ok], .5), np.quantile(A.target[tr & ok], .85)
        T["year"] = year
        N.append(T)
        el = (A.n_done >= 5) & (A.n_rem >= 3) & (A.recent > 0)
        qt = A.n_done.between(10, 80) & A.n_rem.between(5, 40) & (A.quiet >= 10)
        L, R = with_sim(A[te & el & qt].copy()), with_sim(A[tr & el & (A.n_all >= 15) & A.frac.isin(F.T15)].copy())
        m = F.fit(R, P.PFEATS, (.5, .85, .95))
        p = F.predict(m, L)
        L["lqr50"], L["lqr85"] = p[.5], p[.85]
        S = R[qt.loc[R.index]]  # the subgroup's own shift
        e = F.predict(m, S)
        k = [P.F2.shift(np.log1p(S.target).to_numpy() - np.log1p(e[z]), np.zeros(len(S)), z) for z in (.5, .85)]
        L["sub50"], L["sub85"] = np.expm1(np.log1p(p[.5]) + k[0]), np.expm1(np.log1p(p[.85]) + k[1])
        L["year"] = year
        Q.append(L)
        print(year, len(T), len(L), len(S), k, flush=True)
    T, L = pd.concat(N, ignore_index=True), pd.concat(Q, ignore_index=True)
    out = dict(nohist=dict(all=pair(T, "nohist", "const"), price=pair(T, "nohist", "withhist"), unseen=pair(T[~T.ws.isin(d.ws[~d.unseen])], "nohist", "const"),
                           per_year={str(y): pair(g, "nohist", "const") for y, g in T.groupby("year")},
                           by_open={str(k): pair(g, "nohist", "const") for k, g in T.groupby(pd.cut(T.n_rem, [0, 5, 20, 1e9], labels=["1-5", "6-20", "21+"]), observed=True)}))
    a, py = out["nohist"]["all"], out["nohist"]["per_year"]
    out["nohist"]["ship"] = bool(a["better"] and .80 <= a["nohist"]["cov85"] <= .95 and .35 <= a["nohist"]["cov50"] <= .65 and all(v["nohist"]["cov85"] >= .75 for v in py.values()))
    q = dict(n=len(L), releases=int(L[["ws", "fv"]].drop_duplicates().shape[0]), vs_factor=pair(L, "lqr", "f"), per_year={str(y): pair(g, "lqr", "f") for y, g in L.groupby("year")}, actual=[float(x) for x in np.quantile(L.target, [.5, .85])])
    s = q["vs_factor"]["lqr"]
    q["overshoots"] = bool(len(L) >= 100 and (s["cov85"] > .93 or s["cov50"] > .65))
    if q["overshoots"]:
        q["subgroup_shift"] = pair(L, "sub", "lqr")
    out["quiet"] = q
    json.dump(out, open(os.path.join(F.T7.OUT, "r8_nohistory.json"), "w"), indent=1)
    print(json.dumps(out))


if __name__ == "__main__":
    main()
