"""Round 8, rule 8.9: the any-stage (8.4) and no-history (8.7) finish models on releases of 3-7 tasks. REAL."""
import importlib.util, json, os
import numpy as np, pandas as pd
_s = importlib.util.spec_from_file_location("n63", os.path.join(os.path.dirname(os.path.abspath(__file__)), "63_nohistory_quiet.py"))
N = importlib.util.module_from_spec(_s); _s.loader.exec_module(N)
F = N.F
d, _ = F.load()
O, G = F.origins(d, 3)
unseen = O.ws.map(d.groupby("ws").unseen.first())
R = []
for y in (2020, 2021):
    D, E = pd.Timestamp(y, 1, 1), pd.Timestamp(y + 1, 1, 1)
    A = F.feats(O[((O["last"] < D) & ~unseen & (O.n_all >= 8)) | ((O.origin >= D) & (O.origin < E) & (O.n_all < 8))], G, d, None, None)
    tr, te = A["last"] < D, (A.origin >= D) & (A.n_all < 8)
    tr &= A.n_all >= 8
    old = (A.n_done >= 5) & (A.n_rem >= 3) & (A.recent > 0)
    for tag, ok, fs in (("any", ~old, F.BASE), ("nohist", A.n_done >= 1, F.NOHIST)):
        T = A[te & ok].copy()
        p = F.predict(F.fit(A[tr & ok], fs), T)
        T["m50"], T["m85"], T["const50"], T["const85"], T["tag"] = p[.5], p[.85], np.quantile(A.target[tr & ok], .5), np.quantile(A.target[tr & ok], .85), tag
        R.append(T)
R = pd.concat(R, ignore_index=True)
out = {}
for t, g in R.groupby("tag"):
    r = N.pair(g.reset_index(drop=True), "m", "const")
    r["ok"] = bool(.75 <= r["m"]["cov85"] <= .95 and r["ci90_pinball85"][1] <= 0)
    out[t] = r
json.dump(out, open(os.path.join(F.T7.OUT, "r8_small.json"), "w"), indent=1)
print(json.dumps(out))
