"""Round 8: production export (rules 8.1-8.9 decided; REAL Jira labels) -> packages/metrics/src/learned/stages.json,
read by the TypeScript engine and math-ref/learned.py.

residual.standard / residual.blend: Kaplan-Meier distribution of ln(actual days) - ln(P50) on workspaces the models never saw, tasks
  started in the 9 months before the dump (open ones censored); models refitted on the other workspaces with the production recipe.
The finish models of 8.4 / 8.7 are withdrawn (REPORT.md section 13): 73_finish_export.py writes those blocks, and this script keeps them as they are.
"""
from __future__ import annotations

import importlib.util
import json
import os

import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("f61", os.path.join(HERE, "61_finish.py"))
F = importlib.util.module_from_spec(_s)
_s.loader.exec_module(F)
R8, K = F.R8, F.K
OUT = os.path.join(K.ROOT, "packages", "metrics", "src", "learned", "stages.json")


def main():
    d, old = F.load()
    D = K.DUMP + pd.Timedelta(days=1)
    w = json.load(open(os.path.join(F.T7.OUT, "r8_duration.json")))["w"]
    p50s, calm, _, _ = R8.models(d, old, D)
    y, fin = K.outcome(d[calm], D)
    ks, _, _ = p50s(calm, R8.E25)
    kb, km, _ = p50s(calm, R8.EAI)
    dist = {}
    for name, c in (("standard", ks), ("blend", w * km + (1 - w) * kb)):
        q = R8.Dist(y - c, fin)
        dist[name] = dict(u=[round(float(x), 3) for x in q.u], r=[round(float(x), 9) for x in q.r], alpha=round(q.alpha, 9))
    kept = {k: v for k, v in json.load(open(OUT)).items() if k.startswith("finish_")}
    out = dict(schema="reckon.stage_models.v1", source="The Public Jira Dataset v7 (CC BY 4.0), rounds 8 and 9", generated_by="ml/r7/65_production.py, ml/r7/73_finish_export.py",
               blend_weight=w, n_calibration=int(calm.sum()), calibration_workspaces=int(d.ws[calm].nunique()), residual=dist, **kept)
    json.dump(out, open(OUT, "w"), separators=(",", ":"))
    print(out["n_calibration"], sorted(kept), os.path.getsize(OUT), flush=True)


if __name__ == "__main__":
    main()
