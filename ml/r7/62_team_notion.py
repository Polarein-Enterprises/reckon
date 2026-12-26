"""Round 8, rule 8.3(i): team adjustment against the own-sample switch on the company's Notion tasks (REAL, small; starts
inferred, round 6). Engine twin, day by day, 18-input model. Aggregates only -> ml/out/r7/r8_team_notion.json."""
from __future__ import annotations

import importlib.util
import json
import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path[:0] = [os.path.join(ROOT, "math-ref")]


def mod(n, p):
    s = importlib.util.spec_from_file_location(n, os.path.join(ROOT, "ml", p))
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


R6 = mod("r6", "r6/42_train_eval.py")
R8 = mod("d60", "r7/60_duration.py")
import learned  # noqa: E402
import metrics  # noqa: E402
import taskfc  # noqa: E402

D = learned.DUR


def centre(x):
    c = D["intercept"]
    for k, v, m, sd, lo, hi in zip(D["coef"], x, D["mean"], D["sd"], D["lo"], D["hi"]):
        if v == v:
            c += k * ((min(max(v, lo), hi) - m) / sd)
    return .5 * (c + learned.gbm_centre(x)) + D["shifts"]["0.5"]


def main():
    N = R6.n31
    proj = R6.load()
    lab = [(k, t) for k, ts in proj.items() for t in ts if t["status"] == "done" and t["start"] and t["done"] and t["start"] >= R6.TEST_FROM]
    rows, fired = [], {"own": 0, "adj": 0}
    for day in sorted({t["start"] for _, t in lab}):
        inputs = [N.project_input(k, ts, day) for k, ts in proj.items() if any(u["created"] <= day for u in ts)]
        prs = [metrics.Project(p) for p in inputs]
        ws = learned.Workspace(prs)
        hist = sorted((metrics.d(t["completed_date"]), p.id, t["id"], metrics.d(t["started_date"]), max(1, p.cal.index(metrics.d(t["started_date"]), metrics.d(t["completed_date"]))),
                       centre(learned.duration_features(p, ws, t))) for p in prs for t in p.items if t["status"] == "done" and t.get("started_date") and t.get("completed_date"))
        dn = np.array([np.datetime64(h[0]) for h in hist], "datetime64[D]")
        c, y = np.array([h[5] for h in hist]), np.array([h[4] for h in hist], float)
        # evidence: latest 20 checked tasks
        ea, el, n = 0., 0., 0
        for i in range(len(hist) - 1, -1, -1):
            if n == R8.W8:
                break
            j = int(np.searchsorted(dn, np.datetime64(hist[i][3]), "left"))
            if j < R8.MINP:
                continue
            a = max(0, j - R8.LAST)
            ea += abs(float(R8.ceil_days(R8.adjusted(c[i], c[a:j], np.log(y[a:j]))[0])) - y[i])
            el += abs(math.ceil(math.exp(c[i])) - y[i])
            n += 1
        use = n >= R8.N8 and 2 * ea <= el
        start = [(k, t) for k, t in lab if t["start"] == day]
        for pid in sorted({k for k, _ in start}):
            r = taskfc.ageing_wip({"schema": "reckon.task_risk.v1", "project_id": pid, "projects": inputs})
            res = {q["task_id"]: q for q in r["tasks"]}
            pr = next(p for p in prs if p.id == pid)
            for k, t in start:
                if k != pid or t["id"] not in res:
                    continue
                q = res[t["id"]]
                base = dict(project=k, id=t["id"], tier=t["tier"], y=max(1, R6.CAL.index(t["start"], t["done"])))
                rows.append(dict(base, method="own_switch", p50=q["p50_days"], p85=q["p85_days"]))
                x = learned.duration_features(pr, ws, next(u for u in pr.items if u["id"] == t["id"]))
                p50, p85 = learned.duration_quantiles(x)
                rows.append(dict(base, method="model_only", p50=p50, p85=p85))
                if use:
                    a, b = R8.adjusted(centre(x), c[-R8.LAST:], np.log(y[-R8.LAST:]))
                    p50, p85 = int(R8.ceil_days(a)), int(R8.ceil_days(max(a, b)))
                fired["adj"] += use
                fired["own"] += r["track_record"]["switched"]
                rows.append(dict(base, method="team_adjusted", p50=p50, p85=p85))
    out = dict(fired=fired, tasks=len(rows) // 3)
    for nm, sel in (("tierA", lambda r: r["tier"] == "A"), ("all", lambda r: True), ("tierA_multiday", lambda r: r["tier"] == "A" and r["y"] > 1)):
        m, ks = R6.summarise(rows, sel)
        out[nm] = dict(metrics=m, ci95_adj_minus_own=R6.paired_ci(rows, ks, "team_adjusted", "own_switch"))
    json.dump(out, open(os.path.join(ROOT, "ml", "out", "r7", "r8_team_notion.json"), "w"), indent=1, default=float)
    print(json.dumps(out, indent=1, default=float))


if __name__ == "__main__":
    main()
