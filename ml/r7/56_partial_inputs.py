"""Round 7c: 1.7.0 against the masked model when only some variables are known, plus diagnostics (REAL Jira labels).
Rules: ml/r7/PREREG.md, "Round 7c". Same windows, trees, seeds and calibration as 55_calibration.py.
Writes ml/out/r7/r7c_partial.json."""
from __future__ import annotations

import importlib.util
import json
import os

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("cal7", os.path.join(HERE, "55_calibration.py"))
K = importlib.util.module_from_spec(_s)
_s.loader.exec_module(K)
C, T7, ALL, E18, E25 = K.C, K.T7, K.ALL, K.T7.ENGINE18, K.ENGINE25
EXTRA = [f for f in E25 if f not in E18]
BARE = [f for f in E18 if f not in ("title_len", "log_wip", "person_pace", "person_n", "log_wait", "log_assign_lag")]
SIZE = "small"  # chosen in 7b


def blend_centre(m, d, known):
    """The engine's 1.7.0 centre (27.2.2) with inputs outside `known` missing."""
    feats = m.feats
    X = d[feats].to_numpy(float)
    miss = np.array([f not in known for f in feats])
    Z = (np.clip(X, m.lo, m.hi) - m.r.mu) / m.r.sd
    Z[:, miss] = 0.0
    ridge = m.r.m.intercept_ + Z @ m.r.m.coef_
    Xg = X.astype(np.float32)
    Xg[:, miss] = 0.0  # LightGBM reads NaN as 0 when training had none (missing type None), as the engine does
    return 0.5 * (ridge + m.g.m.predict(Xg, num_iteration=m.g.best_iter))


def main():
    L = K.load_mod("lab", "ml", "r5", "32_label.py")
    d = K.data()
    old = L.relabel(C.load())
    assert (old.key.to_numpy() == d.key.to_numpy()).all()
    off = json.load(open(os.path.join(L.OUT, "r5_label.json")))["select_2020"]["offset_new"]
    subs = {k: v for k, v in T7.subsets().items() if k.startswith(("k10", "k5"))}
    sets = {"engine18": E18, "bare": BARE, **subs}
    diag = {f"e18+{f}": E18 + [f] for f in EXTRA} | {f"e25-{f}": [g for g in E25 if g != f] for f in EXTRA} | {"engine25": E25}
    out, err = {}, {}
    for w, (a, b) in K.WINDOWS.items():
        D, E = pd.Timestamp(a), pd.Timestamp(b)
        fit = d[~d.unseen & (d.t0 >= "2015-01-01") & (d.t0 < D - pd.DateOffset(months=3)) & d.event & (d.done < D)]
        calm = (d.unseen & (d.t0 >= D - pd.DateOffset(months=9)) & (d.t0 < D)).to_numpy()
        m = ((d.t0 >= D) & (d.t0 < E) & d.unseen).to_numpy()
        te, teo, cal, calo = d[m], old[m], d[calm], old[calm]
        ylog, fin = K.outcome(te, K.DUMP + pd.Timedelta(days=1))
        yd = np.exp(ylog)
        ws = te.ws.to_numpy()
        v = L.fit(old[~old.unseen_r2], D, True)
        fo, _ = C.make_fit(old[~old.unseen_r2 & (old.t0 < D)], D)
        Xf = fo.loc[fo.ev_obs, v.feats].to_numpy(float)
        v.lo, v.hi = Xf.min(0), Xf.max(0)
        mod = K.fit_model(fit, SIZE)
        sh = K.calibrate(mod, cal, D)
        yc, fc = K.outcome(cal, D)
        kmq = K.km_quantiles(yc - blend_centre(v, calo, E18), fc)
        res = {}

        def add(name, p50, p85):
            e = np.abs(p50 - yd)
            res[name] = dict(MAE=float(e[fin].mean()), cov85=K.km_at0(ylog - np.log(p85), fin),
                             cov50=K.km_at0(ylog - np.log(p50), fin), mean_p85=float(p85.mean()))
            err[w, name] = e[fin]
        for s, feats in sets.items():
            c = blend_centre(v, teo, feats)
            add(f"v170:{s}", T7.to_int(c + v.shifts[0.5]), T7.to_int(c + v.shifts[0.85] + off))
        c = blend_centre(v, teo, E18)
        add("v170_km:engine18", T7.to_int(c + kmq[0.5]), T7.to_int(c + kmq[0.85]))
        for s, feats in {**sets, **diag}.items():
            X = np.where(np.isin(ALL, feats), te[ALL].to_numpy(float), np.nan)
            c, h = mod.predict(X), sh[T7.bucket(len(feats))]
            add(f"masked:{s}", T7.to_int(c + h[.5]), T7.to_int(c + h[.85]))
        err[w, "ws"] = ws[fin]
        # which workspaces carry the engine25 loss
        g = pd.DataFrame(dict(ws=ws[fin], d=err[w, "masked:engine25"] - err[w, "masked:engine18"])).groupby("ws").d.agg(["sum", "size"])
        top = g["sum"].abs().sort_values(ascending=False).index[:3]
        out[w] = dict(n=int(m.sum()), n_finished=int(fin.sum()), n_ws=len(set(ws)), v170_shifts=dict(p50=v.shifts[.5], p85=v.shifts[.85] + off),
                      v170_km_shifts={str(t): q for t, q in kmq.items()},
                      engine25_minus_engine18=dict(total=float(g["sum"].sum()), top3=[dict(sum=float(g["sum"][i]), n=int(g["size"][i])) for i in top]),
                      results=res)
        print(w, {k: x for k, x in out[w].items() if k != "results"})
        for k, r in res.items():
            print("  ", k, {x: round(z, 3) for x, z in r.items()}, flush=True)

    def pool(name, wins=("W1", "W2")):
        ks = [k for k in sets if k.startswith(name + "_")] if name in ("k10", "k5") else [name]
        return lambda model: np.concatenate([np.mean([err[w, f"{model}:{k}"] for k in ks], axis=0) for w in wins])
    W = np.concatenate([err["W1", "ws"], err["W2", "ws"]])
    dec = {}
    for s in ("k10", "k5", "bare", "engine18"):
        p = pool(s)
        a, b = p("masked"), p("v170")
        ci = C.cluster_boot_diff(W, a, b)
        dec[s] = dict(MAE_masked=float(a.mean()), MAE_v170=float(b.mean()), ci90=ci, ok=bool(ci[1] <= .01 * b.mean()))
    a, b = pool("engine18")("v170_km"), pool("engine18")("v170")
    dec["diag_v170_km"] = dict(MAE_km=float(a.mean()), MAE_v170=float(b.mean()), ci90=C.cluster_boot_diff(W, a, b))
    dec["P1"] = dec["k10"]["ok"] and dec["k5"]["ok"]
    out["decision"] = dec
    print(json.dumps(dec, indent=1))
    json.dump(out, open(os.path.join(T7.OUT, "r7c_partial.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
