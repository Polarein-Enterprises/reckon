"""Round 2: accuracy vs amount of training data, on the most recent CV fold (cut 2019-01-01) -- never the fresh holdout.
Random subsets of the fold's training rows (5..100%); same searched configurations; same inner slice.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402
from r2 import models as M  # noqa: E402

FRACS = [0.05, 0.1, 0.25, 0.5, 1.0]


def main():
    df = C.load()
    fold, pool, vs, vu, cut = C.splits(df)[-1]
    fit, inner = C.make_fit(pool, cut)
    fresh = json.load(open(os.path.join(C.OUT, "f1_fresh.json"))) if os.path.exists(os.path.join(C.OUT, "f1_fresh.json")) else None
    cand = fresh["candidate"] if fresh else sys.argv[1]
    out = dict(cut=str(cut.date()), fold=fold, candidate=cand, curves={})
    for name in dict.fromkeys([cand, "LGBM", "Ridge", "SizeMedian"]):
        params = json.load(open(os.path.join(C.OUT, f"search_{name}.json")))["best"]["params"]
        pts = []
        for f in FRACS:
            sub = fit.sample(frac=f, random_state=C.SEED) if f < 1 else fit
            t = time.time()
            m = M.REGISTRY[name](**params).fit(sub, inner)
            r = dict(frac=f, n_fit=int(sub.ev_obs.sum()), seen=C.metrics(vs.cycle_wd, m.predict(vs)),
                     unseen=C.metrics(vu.cycle_wd, m.predict(vu)), n_iter=m.n_iter, best_iter=m.best_iter)
            pts.append(r)
            C.runlog(stage="learning_curve", model=name, frac=f, **{k: r[k] for k in ("n_fit", "seen", "unseen", "n_iter", "best_iter")})
            print(f"[lc] {name} {f} n={r['n_fit']} seen={r['seen']['MAE_wd']:.2f} unseen={r['unseen']['MAE_wd']:.2f} "
                  f"{time.time() - t:.0f}s", flush=True)
        out["curves"][name] = pts
    json.dump(out, open(os.path.join(C.OUT, "learning_curve.json"), "w"), indent=1, default=float)


if __name__ == "__main__":
    main()
