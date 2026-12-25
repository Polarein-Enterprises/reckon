"""Round 4, after the decision: the blend's own numbers against Reckon's current method (median by size), on 2021
(the test already scored by 20_r4.py) and 2020. Post-hoc: these describe the chosen model, they selected nothing."""
from __future__ import annotations

import importlib.util
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402
from r2 import models as M  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_s = importlib.util.spec_from_file_location("r4", os.path.join(ROOT, "ml", "r4", "20_r4.py"))
R = importlib.util.module_from_spec(_s)
_s.loader.exec_module(R)


def main():
    df = C.load()
    base = df[~df.unseen_r2]
    cands = R.f1_candidates()
    res = {}
    for name, cut, lo, hi in [("2020", C.FINAL_CUT, C.FINAL_CUT, C.FRESH_END), ("2021", R.CUT21, R.CUT21, R.END_F1)]:
        fit, inner = C.make_fit(base[base.t0 < cut], cut)
        v = df[(df.t0 >= lo) & (df.t0 < hi) & df.event & df.unseen_r2]
        y = v.cycle_wd.to_numpy(float)
        pr = {k: cands[k]().fit(fit, inner).predict(v) for k in ["Ridge+LightGBM blend", "Median by size (current)", "Production ridge"]}
        ae = {k: np.abs(np.exp(p[0.5]) - y) for k, p in pr.items()}
        le = {k: np.abs(p[0.5] - np.log(y)) for k, p in pr.items()}
        res[name] = dict(
            metrics={k: C.metrics(y, p) for k, p in pr.items()},
            blend_vs_current_MAE=C.cluster_boot_diff(v.ws, ae["Ridge+LightGBM blend"], ae["Median by size (current)"]),
            blend_vs_current_logMAE=C.cluster_boot_diff(v.ws, le["Ridge+LightGBM blend"], le["Median by size (current)"]),
            blend_vs_ridge_MAE=C.cluster_boot_diff(v.ws, ae["Ridge+LightGBM blend"], ae["Production ridge"]),
            n=int(len(v)), n_ws=int(v.ws.nunique()))
        print(name, {k: res[name][k] for k in res[name] if k != "metrics"},
              {k: round(m["MAE_wd"], 3) for k, m in res[name]["metrics"].items()}, flush=True)
    json.dump(res, open(os.path.join(R.OUT, "r4_blend_checks.json"), "w"), indent=1, default=float)


if __name__ == "__main__":
    main()
