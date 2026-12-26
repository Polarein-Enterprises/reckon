"""Round 4, calibration for new workspaces (post-decision; see ml/r4/REPORT.md).

The 2021 test showed the learned P85 covering about 80% of finished tasks in unseen workspaces (74-75% counting tasks
still open at the dump), against 85% intended: the split-conformal shifts come from the newest months of the fitted
workspaces, whose errors are smaller than a new workspace's. Every Reckon customer is a new workspace.

Fix chosen on 2020 only: an offset delta_q added to shift_q so that coverage over 2020 tasks in unseen workspaces,
finished and open (open ones counted half when not yet past the bound), equals q. Then scored on 2021. The 2021
coverage gap was seen before this step, so 2021 is no longer an untouched test for it; it is reported as a check.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_s = importlib.util.spec_from_file_location("r4", os.path.join(ROOT, "ml", "r4", "20_r4.py"))
R = importlib.util.module_from_spec(_s)
_s.loader.exec_module(R)
QS = (0.5, 0.85)


def cover(rows, qlog):
    p = np.exp(qlog)
    fin = rows.event.to_numpy()
    y = rows.cycle_wd.to_numpy(float)
    age = np.maximum(1, C.feat.wd(rows.t0, pd.Series(R.DUMP, index=rows.index))).astype(float)
    known = fin & (y <= p)
    unknown = (~fin) & (age <= p)
    return float((known.sum() + 0.5 * unknown.sum()) / len(y)), float((fin & (y <= p)).sum() / max(1, fin.sum()))


def main():
    df = C.load()
    base = df[~df.unseen_r2]
    name = "Ridge+LightGBM blend"
    out = {}
    fit, inner = C.make_fit(base[base.t0 < C.FINAL_CUT], C.FINAL_CUT)
    m = R.f1_candidates()[name]().fit(fit, inner)
    v20 = df[(df.t0 >= C.FINAL_CUT) & (df.t0 < C.FRESH_END) & df.unseen_r2]
    p20 = m.predict(v20)
    grid = np.round(np.arange(-1.0, 2.0001, 0.005), 3)
    delta = {}
    for q in QS:
        cov = np.array([cover(v20, p20[q] + d)[0] for d in grid])
        delta[q] = float(grid[int(np.argmin(np.abs(cov - q)))])
        out[f"select_2020_q{q}"] = dict(before=cover(v20, p20[q]), after=cover(v20, p20[q] + delta[q]), delta=delta[q], n=int(len(v20)), share_open=float((~v20.event).mean()))
        print("[2020]", q, out[f"select_2020_q{q}"], flush=True)
    fit, inner = C.make_fit(base[base.t0 < R.CUT21], R.CUT21)
    m = R.f1_candidates()[name]().fit(fit, inner)
    v21 = df[(df.t0 >= R.CUT21) & (df.t0 < R.END_F1) & df.unseen_r2]
    p21 = m.predict(v21)
    for q in QS:
        out[f"check_2021_q{q}"] = dict(before=cover(v21, p21[q]), after=cover(v21, p21[q] + delta[q]), n=int(len(v21)), share_open=float((~v21.event).mean()))
        print("[2021]", q, out[f"check_2021_q{q}"], flush=True)
    sm = R.f1_candidates()["Median by size (current)"]().fit(fit, inner).predict(v21)
    out["check_2021_current"] = {q: cover(v21, sm[q]) for q in QS}
    print("[2021 current]", out["check_2021_current"], flush=True)
    out["delta"] = delta
    json.dump(out, open(os.path.join(R.OUT, "r4_new_workspace_calibration.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
