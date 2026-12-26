"""Round 9: production export of the finish models (REAL labels) into packages/metrics/src/learned/stages.json, read by the
TypeScript engine and math-ref/learned.py. Replaces the finish_any / finish_nohist blocks of 65_production.py (withdrawn); the
residual tables of 28.1 and the blend weight are left as they are. Every forecast day of data/r9_panel.parquet, no holdout."""
from __future__ import annotations

import importlib.util
import json
import os

import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
_s = importlib.util.spec_from_file_location("f72", os.path.join(HERE, "72_finish_calendar.py"))
F = importlib.util.module_from_spec(_s)
_s.loader.exec_module(F)
OUT = os.path.join(F.ROOT, "packages", "metrics", "src", "learned", "stages.json")


def r_names(names, use):
    return [names[j] for j in use]


def main():
    P = pd.read_parquet(os.path.join(F.ROOT, "data", "r9_panel.parquet"))
    T, ev = F.known(P, F.DUMP)
    X = F.inputs(P)
    out = json.load(open(OUT))
    for k in ("shipped", "finish_any", "finish_nohist"):
        out.pop(k, None)
    levels = F.LEVELS[:-1]  # 0.95 is not identified: too few finishes are ever seen that late
    for key, name in (("finish_any", "L3"), ("finish_counts", "CountsAge")):
        m = F.fit(X, F.np.log1p(T), ev, F.SETS[name])
        use = [j for j in range(len(m["features"])) if any(abs(m["q"][str(q)]["coef"][j]) > 5e-3 for q in levels)]  # inputs the sign limits left at 0
        r = lambda v: [round(v[j], 9) for j in use]
        out[key] = dict(features=r_names(m["features"], use), mean=r(m["mean"]), sd=r(m["sd"]), lo=r(m["lo"]), hi=r(m["hi"]), quantiles=list(levels),
                        q={str(q): dict(coef=r(m["q"][str(q)]["coef"]), intercept=round(m["q"][str(q)]["intercept"], 9)) for q in levels},
                        n_fit=len(P), releases=int(P.rid.nunique()), workspaces=int(P.ws.nunique()))
        if key == "finish_any":
            q = F.logs(m, X)  # beyond P85: one slope for all, the mean gap between P70 and P85
            tail = round(float((q[:, 5] - q[:, 4]).mean() / F.np.log(2)), 9)
        print(name, {q: dict(zip(m["features"], [round(c, 3) for c in v["coef"]])) for q, v in m["q"].items() if q != "0.95"})
    out["finish_rules"] = dict(min_tasks=3, quiet_days=60, counts_max_age=261, max_log=round(float(F.np.log1p(10000)), 9), import_same_day=3, tail_slope=tail)
    out["source"] = "The Public Jira Dataset v7 (CC BY 4.0): residual tables round 8, finish models round 9"
    out["generated_by"] = "ml/r7/65_production.py (residual), ml/r7/73_finish_export.py (finish)"
    json.dump(out, open(OUT, "w"), separators=(",", ":"))


if __name__ == "__main__":
    main()
