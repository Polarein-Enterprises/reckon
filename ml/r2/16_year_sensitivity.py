"""POST-HOC sensitivity, not part of the pre-registered decision.

Bug: before the fix in models.py, `drop_year=True` never removed `year` (the flag was popped inside the list
comprehension, so only the first feature saw it). Every search, CV and fresh fit therefore used all 36 features.
This script re-runs the 3 CV folds (never the fresh holdout) for the models whose search picked drop_year=True,
now with `year` really dropped, next to the same models with `year` kept (the cached CV results).
Writes ml/out/r2/year_sensitivity.json.
"""
from __future__ import annotations

import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402
from r2 import models as M  # noqa: E402

MODELS = sys.argv[1].split(",") if len(sys.argv) > 1 else ["Ridge", "LGBM", "XGB", "RealMLP"]


def main():
    df = C.load()
    sp = C.splits(df)[1:]
    out_path = os.path.join(C.OUT, "year_sensitivity.json")
    out = json.load(open(out_path)) if os.path.exists(out_path) else {}
    for name in MODELS:
        best = json.load(open(os.path.join(C.OUT, f"search_{name}.json")))["best"]["params"]
        if not best.get("drop_year"):
            print("skip (search kept year)", name)
            continue
        res = out.get(name, {"folds": {}})
        for fold, pool, vs, vu, cut in sp:
            if fold in res["folds"]:
                continue
            fit, inner = C.make_fit(pool, cut)
            t = time.time()
            m = M.REGISTRY[name](**best).fit(fit, inner)
            assert "year" not in m.feats
            ms, mu = C.metrics(vs.cycle_wd, m.predict(vs)), C.metrics(vu.cycle_wd, m.predict(vu))
            kept = json.load(open(os.path.join(C.OUT, f"cv_{name}_{fold}.json")))
            res["folds"][fold] = dict(no_year=dict(seen=ms, unseen=mu, best_iter=m.best_iter),
                                      with_year=dict(seen=kept["val_seen"], unseen=kept["val_unseen"]))
            C.runlog(stage="year_sensitivity", model=name, fold=fold, params=best, val_seen=ms, val_unseen=mu,
                     n_iter=m.n_iter, best_iter=m.best_iter, secs=time.time() - t)
            print(f"[year] {name} {fold} no-year unseen={mu['logMAE']:.4f}/{mu['MAE_wd']:.2f}wd "
                  f"(with year {kept['val_unseen']['logMAE']:.4f}/{kept['val_unseen']['MAE_wd']:.2f}) "
                  f"seen={ms['logMAE']:.4f} (with {kept['val_seen']['logMAE']:.4f}) {time.time() - t:.0f}s", flush=True)
            out[name] = res
            json.dump(out, open(out_path, "w"), indent=1, default=float)
        f = res["folds"].values()
        res["mean"] = {v: {p: sum(x[v][p]["logMAE"] for x in f) / len(f) for p in ("seen", "unseen")}
                       for v in ("no_year", "with_year")}
        res["mean_mae_unseen"] = {v: sum(x[v]["unseen"]["MAE_wd"] for x in f) / len(f) for v in ("no_year", "with_year")}
        out[name] = res
        json.dump(out, open(out_path, "w"), indent=1, default=float)
        print(name, json.dumps(res["mean"]), res["mean_mae_unseen"], flush=True)


if __name__ == "__main__":
    main()
