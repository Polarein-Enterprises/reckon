"""Round 10: production export of the finish models (REAL labels) into packages/metrics/src/learned/stages.json, read by the
TypeScript engine and math-ref/learned.py: finish_work = B3, finish_counts = U1 of 75_list_finish.py, outcome `work`, fitted on every
forecast day on which the engine may show a date or the first finish is still to come. No holdout. The release-ends models of round 9
are removed. The residual tables of 28.1 (65_production.py) are left as they are. B3 did not pass every rule (REPORT.md, section 14)."""
from __future__ import annotations

import importlib.util
import json
import os

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("f75", os.path.join(HERE, "75_list_finish.py"))
G = importlib.util.module_from_spec(_s)
_s.loader.exec_module(G)
F = G.F
OUT = os.path.join(F.ROOT, "packages", "metrics", "src", "learned", "stages.json")
NAMES = {"load40_10": "load", "reg40_10": "regular", "loadreg40_10": "load_regular", "vpace": "vpace", "q60": "quiet", "loadall": "load_all"}


def main():
    P = G.panel()
    T, ev = G.known(P, F.DUMP, "work")
    X = G.inputs(P)
    out = json.load(open(OUT))
    for k in ("finish_any", "finish_counts", "finish_work"):
        out.pop(k, None)
    for key, name in (("finish_work", "B3"), ("finish_counts", "U1")):
        m = F.fit(X, np.log1p(T), ev, (G.SETS | G.UND)[name], levels=G.LEVELS)
        r = lambda v: [round(float(x), 9) for x in v]
        out[key] = dict(features=[NAMES[f] for f in m["features"]], mean=r(m["mean"]), sd=r(m["sd"]), lo=r(m["lo"]), hi=r(m["hi"]), quantiles=list(G.LEVELS),
                        q={str(q): dict(coef=r(m["q"][str(q)]["coef"]), intercept=round(m["q"][str(q)]["intercept"], 9)) for q in G.LEVELS},
                        n_fit=len(P), releases=int(P.rid.nunique()), workspaces=int(P.ws.nunique()))
        if key == "finish_work":
            q = F.logs(m, X)  # beyond P85: one slope for all, the mean gap between P70 and P85
            tail = round(float((q[:, 5] - q[:, 4]).mean() / np.log(2)), 9)
        print(name, len(P), out[key]["releases"], out[key]["workspaces"], {q: np.round(v["coef"], 3).tolist() for q, v in m["q"].items()})
    out["finish_rules"] = dict(min_tasks=3, quiet_days=60, counts_max_age=261, max_log=round(float(np.log1p(10000)), 9), import_same_day=3, tail_slope=tail,
                               pace_days=40, pace_prior_days=10, regular_shift=G.SHIFT)
    out["source"] = "The Public Jira Dataset v7 (CC BY 4.0): residual tables round 8, finish models round 10"
    out["generated_by"] = "ml/r7/65_production.py (residual), ml/r7/73_finish_export.py (finish)"
    json.dump(out, open(OUT, "w"), separators=(",", ":"))


if __name__ == "__main__":
    main()
