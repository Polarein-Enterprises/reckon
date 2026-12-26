"""Round 7c: checks of the ported engine (math-ref twin, spec 1.9.0). Reported only, no decision attached.

--features  the 7 extra variables of 27.2.5 as the engine computes them against the training columns, on 4 Jira workspaces
            (REAL). Kept: tasks whose assignee works in one workspace only and whose start day has no other start or
            finish in it, because training used timestamps and people across workspaces, the engine uses dates and one
            workspace.
--notion    the company's Notion tasks (REAL, small; starts inferred, round 6) replayed through ageing_wip, each task
            forecast from what was known on its start day: the default engine, the engine with duration_model "masked"
            and the AI-filled fields of ai_fill.py, and both with the track-record switch (27.2.4) disabled. The AI fields
            are read from today's text, not from the text as it stood on the start day.
Writes ml/out/r7/r7c_engine_check.json (aggregates only).
"""
from __future__ import annotations

import importlib.util
import json
import math
import os
import sys

import numpy as np
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path[:0] = [os.path.join(ROOT, "math-ref"), os.path.join(ROOT, "ml", "r7")]
import ai_fill as AI  # noqa: E402
import learned  # noqa: E402
import metrics  # noqa: E402
import taskfc  # noqa: E402

OUT = os.path.join(ROOT, "ml", "out", "r7", "r7c_engine_check.json")
EXTRA = ["month_sin", "month_cos", "ws_wip", "team_people", "person_tenure", "person_idle", "person_recent_pace"]


def features():
    d = pd.read_parquet(os.path.join(ROOT, "data", "tasks_r7.parquet"))
    size, one = d.ws.value_counts(), d.groupby("person").ws.nunique()
    iso = lambda x: None if pd.isna(x) else x.date().isoformat()  # noqa: E731
    rows = []
    for w in [w for w in size.index if 300 <= size[w] <= 700][:4]:
        g = d[d.ws == w].sort_values("t0").reset_index(drop=True)
        ts = [{"id": f"t{i:05d}", "status": "done" if r.event else "in_progress", "created_date": iso(r.t0), "title": "x",
               "started_date": iso(r.t0), "completed_date": iso(r.done) if r.event else None, "assignees": [r.person],
               "points_c": None} for i, r in enumerate(g.itertuples())]
        pr = metrics.Project({"schema": "reckon.project.v1", "as_of": "2022-01-10", "project": {"id": "p"}, "tasks": ts, "events": [],
                              "calendar": {"working_weekdays": [1, 2, 3, 4, 5], "holidays": []}})
        ws = learned.Workspace([pr])
        s, f = g.t0.dt.normalize(), g.done.dt.normalize()
        for i in range(20, len(g)):
            if one[g.person[i]] > 1 or (s == s[i]).sum() > 1 or (f == s[i]).any():
                continue
            x = learned.engine_inputs(pr, ws, ts[i])
            rows.append([0.0 if k not in x and np.isnan(g[k][i]) else abs(x.get(k, math.nan) - g[k][i]) for k in EXTRA])
    a = np.array(rows)
    return dict(n=len(a), equal_share={k: float(np.mean(a[:, j] < 1e-9)) for j, k in enumerate(EXTRA)},
                max_gap={k: float(np.max(a[:, j])) for j, k in enumerate(EXTRA)})


def notion():
    s = importlib.util.spec_from_file_location("r6", os.path.join(ROOT, "ml", "r6", "42_train_eval.py"))
    R6 = importlib.util.module_from_spec(s)
    s.loader.exec_module(R6)
    N = R6.n31
    titles = json.load(open(os.path.join(ROOT, "data", "notion", "v2", "titles.json")))
    proj = R6.load()
    ai = {}
    for pid, ts in proj.items():
        for t in ts:
            title = titles.get(t["project"] + "|" + t["id"], "")
            f = dict(AI.type_onehot(AI.classify(title)), blocked=t["blocker"], prio=AI.PRIO.get(t["priority"]),
                     title_len=AI.words(title) if title else None,
                     log_desc_len=None if t["desc_len"] is None else math.log1p(t["desc_len"]),
                     has_acceptance=None if t["uat_len"] is None else int(t["uat_len"] > 0))
            ai[pid, t["id"]] = AI.clean(f)
    lab = [(k, t) for k, ts in proj.items() for t in ts if t["status"] == "done" and t["start"] and t["done"] and t["start"] >= R6.TEST_FROM]
    rows, seen = [], {}
    for day in sorted({t["start"] for _, t in lab}):
        inputs = [N.project_input(k, ts, day) for k, ts in proj.items() if any(u["created"] <= day for u in ts)]
        filled = [dict(p, settings={"mc": {"duration_model": "masked"}},
                       tasks=[dict(t, ai_inputs=ai[p["project"]["id"], t["id"]]) for t in p["tasks"]]) for p in inputs]
        start = [(k, t) for k, t in lab if t["start"] == day]
        for pid in sorted({k for k, _ in start}):
            for name, ps, tmin in (("engine_default", inputs, 10), ("engine_masked_ai", filled, 10),
                                   ("default_no_switch", inputs, 10 ** 9), ("masked_ai_no_switch", filled, 10 ** 9)):
                taskfc.TRACK_MIN = tmin
                res = {r["task_id"]: r for r in taskfc.ageing_wip({"schema": "reckon.task_risk.v1", "project_id": pid, "projects": ps})["tasks"]}
                for k, t in start:
                    if k == pid and t["id"] in res:
                        r = res[t["id"]]
                        rows.append(dict(project=k, id=t["id"], tier=t["tier"], y=max(1, R6.CAL.index(t["start"], t["done"])),
                                         method=name, p50=r["p50_days"], p85=r["p85_days"]))
                        if "inputs" in r:
                            c = seen.setdefault(name, {"model": {}, "known": []})
                            m = r["inputs"]["model"] or "own_history"
                            c["model"][m] = c["model"].get(m, 0) + 1
                            if r["inputs"]["model"] == "masked_46":
                                c["known"].append(r["inputs"]["known"])
    taskfc.TRACK_MIN = 10
    out = dict(answered_by={k: dict(v["model"], known_mean=float(np.mean(v["known"])) if v["known"] else None) for k, v in seen.items()})
    for label, sel in (("tierA", lambda r: r["tier"] == "A"), ("all", lambda r: True), ("tierA_multiday", lambda r: r["tier"] == "A" and r["y"] > 1)):
        m, ks = R6.summarise(rows, sel)
        out[label] = dict(metrics=m, ci95_masked_minus_default=R6.paired_ci(rows, ks, "engine_masked_ai", "engine_default"),
                          ci95_no_switch=R6.paired_ci(rows, ks, "masked_ai_no_switch", "default_no_switch"))
    return out


if __name__ == "__main__":
    out = json.load(open(OUT)) if os.path.exists(OUT) else {}
    if "--features" in sys.argv:
        out["features"] = features()
    if "--notion" in sys.argv:
        out["notion"] = notion()
    json.dump(out, open(OUT, "w"), indent=1)
    print(json.dumps(out, indent=1))
