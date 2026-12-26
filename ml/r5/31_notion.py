"""Round 5: Reckon's forecasts replayed on Polarein's own Notion task lists (REAL data, small).

Data: 9 Notion task databases in Polarein's standard task format (Task, Status, Owner, Priority, Planned Start,
Planned End, Actual Completion, ...), read through the Notion connector on 25 Dec 2026 and kept in
data/notion/tasks.json (git-ignored: it is the company's own data; only aggregates are written to ml/out/r5).

Mapping to Reckon's task input (assumptions, stated because Notion does not record an actual start):
  status   Done -> done (only with Actual Completion), In Progress / In Review / Blocked -> same, Not Started or
           empty -> todo, Cancelled -> cancelled.
  start    Planned Start if set and not after completion; otherwise the earlier of creation and completion. Many rows
           were entered after the fact (created after their completion date), so for them start = completion day.
  due      Planned End.   assignee = Owner.   title = word count only (the model uses only the number of words).
  project  each database is a project; all 9 together are the workspace.

Replays (each forecast uses only what was known on its date):
  Results: r5_notion_v161.json with the 1.6.1 model file, r5_notion.json with the current one (1.7.0).

  A. Task duration: for each finished task, P50/P85 on its start day from (1) the size-class sample (Reckon's
     method before 1.6), (2) the learned model (1.6.1), (3) the learned model with residual adaptation (30_adapt.py,
     not shipped), (4) the engine's default since 1.7.0: learned model plus the track-record switch (27.2.4).
  B. Finish date: for each project with at least 15 completions, every 3rd day with completions: the tasks finished
     later are the remaining work (scope assumed known); forecast days to finish them with Monte Carlo x 9/8 and
     with the learned correction; compare with the day the last one was actually finished.
"""
from __future__ import annotations

import json
import math
import os
import sys
from datetime import date, timedelta

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "math-ref"))
import learned  # noqa: E402
import taskfc  # noqa: E402
from forecast import analyze_project  # noqa: E402
from metrics import Calendar  # noqa: E402

OUT = os.path.join(ROOT, "ml", "out", "r5")
os.makedirs(OUT, exist_ok=True)
SRC = os.path.join(ROOT, "data", "notion", "tasks.json")
CAL = {"working_weekdays": [1, 2, 3, 4, 5, 6], "holidays": []}  # Polarein logs work Monday to Saturday
STATUS = {"Done": "done", "In Progress": "in_progress", "In Review": "in_review", "Blocked": "blocked",
          "Not Started": "todo", None: "todo", "Cancelled": "cancelled"}
ADAPT = None  # set from ml/out/r5/r5_adapt.json


def d(s):
    return date.fromisoformat(s[:10]) if s else None


def tasks_of(rows):
    out = []
    for r in rows:
        st = STATUS.get(r["st"], "todo")
        ac, ps, cr, pe = d(r["ac"]), d(r["ps"]), d(r["cr"]), d(r["pe"])
        if st == "done" and ac is None:
            continue  # done without a completion date: no label, and Reckon could not place it in time
        if st != "done":
            ac = None
        start = ps if (ps and (ac is None or ps <= ac)) else (min(cr, ac) if ac else (cr if st in ("in_progress", "in_review", "blocked") else None))
        created = min(x for x in (cr, ps, ac) if x)
        out.append(dict(id=r["id"], status=st, created=created, start=start, done=ac, due=pe,
                        owner=r["ow"], words=r["tw"] or 1))
    return out


def project_input(pid, ts, as_of, mc_correction="learned", runs=2000):
    """Reckon project input as known on `as_of` (tasks created later are left out)."""
    tasks = []
    for t in ts:
        if t["created"] > as_of:
            continue
        st = t["status"]
        done = t["done"] if (t["done"] and t["done"] < as_of) else None
        started = t["start"] if (t["start"] and t["start"] <= as_of) else None
        if st == "done" and done is None:
            st = "in_progress" if started else "todo"
        if st == "cancelled":
            continue
        if st in ("in_progress", "in_review", "blocked") and started is None:
            st = "todo"
        iso = lambda x: x.isoformat() if x else None
        tasks.append({"id": t["id"], "parent_id": None, "milestone_id": None, "status": st, "points_c": None,
                      "estimate_hours_c": None, "size": None, "title": " ".join(["w"] * int(t["words"])),
                      "assignees": [t["owner"]] if t["owner"] else [], "created_date": iso(t["created"]),
                      "created_at": iso(t["created"]) + "T09:00:00Z", "started_date": iso(started) if st != "todo" else None,
                      "started_at": (iso(started) + "T10:00:00Z") if (started and st != "todo") else None,
                      "completed_date": iso(done) if st == "done" else None,
                      "completed_at": (iso(done) + "T17:00:00Z") if st == "done" else None,
                      "due_date": iso(t["due"]) if t["due"] and t["due"] >= t["created"] else None})
    return {"schema": "reckon.project.v1", "as_of": as_of.isoformat(), "baseline": None, "calendar": CAL,
            "events": [], "milestones": [], "status_updates": [],
            "project": {"id": pid, "progress_method": "count", "start_date": min(t["created"] for t in ts).isoformat(), "target_date": None},
            "settings": {"mc": {"runs": runs, "correction": mc_correction}}, "tasks": tasks}


def centre(x):
    c = learned.DUR["intercept"]
    for coef, v, m, sd, lo, hi in zip(learned.DUR["coef"], x, learned.DUR["mean"], learned.DUR["sd"], learned.DUR["lo"], learned.DUR["hi"]):
        if v == v:
            c += coef * ((min(max(v, lo), hi) - m) / sd)
    return 0.5 * (c + learned.gbm_centre(x))


def replay_duration(D):
    cal = Calendar(CAL)
    proj = {k: tasks_of(v) for k, v in D.items()}
    labelled = [(k, t) for k, ts in proj.items() for t in ts if t["status"] == "done" and t["start"] and t["done"]]
    rows = []
    for day in sorted({t["start"] for _, t in labelled}):
        inputs = [project_input(k, ts, day) for k, ts in proj.items() if any(u["created"] <= day for u in ts)]
        starting = [(k, t) for k, t in labelled if t["start"] == day]
        for pid in sorted({k for k, _ in starting}):
            for corr in ("learned", "factor", "switch"):
                # "learned" = the 1.6.1 model alone (track-record switch disabled); "switch" = the engine's default
                # since 1.7.0 (27.2.4); "factor" = the size-class sample of 19.2.
                inp = {"schema": "reckon.task_risk.v1", "project_id": pid,
                       "projects": [dict(p, settings={"mc": {"correction": "factor" if corr == "factor" else "learned"}}) for p in inputs]}
                taskfc.TRACK_MIN = 10 ** 9 if corr == "learned" else 10
                res = {r["task_id"]: r for r in taskfc.ageing_wip(inp)["tasks"]}
                for k, t in starting:
                    if k != pid or t["id"] not in res:
                        continue
                    r = res[t["id"]]
                    y = max(1, cal.index(t["start"], t["done"]))  # working days in [start, finish], as 19.2 counts them
                    rows.append(dict(project=k, id=t["id"], start=day.isoformat(), done=t["done"].isoformat(), y=y,
                                     method=corr, p50=r["p50_days"], p85=r["p85_days"], source=r["source"]))
            # centre for the adaptation, from the same features the engine used
            import metrics
            prs = [metrics.Project(p) for p in inputs]
            pr = [p for p in prs if p.id == pid][0]
            ws = learned.Workspace(prs)
            for k, t in starting:
                if k != pid:
                    continue
                tt = pr.by_id.get(t["id"])
                if tt is None:
                    continue
                x = learned.duration_features(pr, ws, tt)
                y = max(1, cal.index(t["start"], t["done"]))
                rows.append(dict(project=k, id=t["id"], start=day.isoformat(), done=t["done"].isoformat(), y=y,
                                 method="centre", c=centre(x)))
    return rows


def adapted(rows, k50, w50, k85, w85):
    """Residual adaptation (round 5) over the workspace's tasks finished before each start day."""
    cs = sorted([r for r in rows if r["method"] == "centre"], key=lambda r: r["start"])
    s50 = learned.DUR["shifts"]["0.5"]
    s85 = learned.DUR["shifts"]["0.85"]
    out = []
    for r in cs:
        hist = sorted([(q["done"], math.log(q["y"] - 1 if q["y"] > 1 else 1) - q["c"]) for q in cs if q["done"] < r["start"]])
        res50 = [v for _, v in hist[-w50:]]
        res85 = [v for _, v in hist[-w85:]]
        a50 = len(res50) / (len(res50) + k50)
        a85 = len(res85) / (len(res85) + k85)
        q50 = r["c"] + (a50 * float(np.median(res50)) if res50 else 0) + (1 - a50) * s50
        q85 = r["c"] + (a85 * float(np.quantile(res85, 0.85)) if res85 else 0) + (1 - a85) * s85
        q50, q85 = sorted([q50, q85])
        out.append(dict(r, method="adapted", p50=max(1, math.ceil(math.exp(q50))) + 1, p85=max(1, math.ceil(math.exp(q85))) + 1,
                        n_hist=len(hist)))
    return out


def summarise_duration(rows):
    res = {}
    for m in ("factor", "learned", "adapted", "switch"):
        rs = [r for r in rows if r["method"] == m and r.get("p50") is not None]
        if not rs:
            continue
        y = np.array([r["y"] for r in rs], float)
        p50 = np.array([r["p50"] for r in rs], float)
        p85 = np.array([r["p85"] for r in rs], float)
        res[m] = dict(n=len(rs), MAE_wd=float(np.mean(np.abs(p50 - y))), MedAE_wd=float(np.median(np.abs(p50 - y))),
                      cov85=float(np.mean(y <= p85)), cov50=float(np.mean(y <= p50)), mean_p50=float(p50.mean()),
                      mean_p85=float(p85.mean()), mean_y=float(y.mean()), share_y_1=float(np.mean(y == 1)))
    return res


def replay_finish(D):
    cal = Calendar(CAL)
    proj = {k: tasks_of(v) for k, v in D.items()}
    rows = []
    for k, ts in proj.items():
        done = sorted({t["done"] for t in ts if t["done"]})
        if sum(1 for t in ts if t["done"]) < 15:
            continue
        for i, day in enumerate(done[4:-1:3]):
            origin = day + timedelta(days=1)
            rem = [t for t in ts if t["done"] and t["done"] >= origin]
            if len(rem) < 3:
                continue
            actual = cal.index(origin, max(t["done"] for t in rem))  # working days from as_of to the last finish
            # scope known: the tasks finished later exist at the origin (as todo if not started)
            known = [dict(t, created=min(t["created"], origin)) for t in ts if not (t["status"] != "done")]
            for corr in ("learned", "factor"):
                inp = project_input(k, known, origin, corr)
                fc = analyze_project(inp)["forecast"]
                mc = fc["monte_carlo"]
                if not mc.get("available"):
                    rows.append(dict(project=k, origin=origin.isoformat(), method=corr, available=False, reason=mc.get("reason"),
                                     remaining=len(rem), actual=actual))
                    continue
                rows.append(dict(project=k, origin=origin.isoformat(), method=corr, available=True, remaining=len(rem),
                                 actual=actual, p50=mc["p50_days"], p85=mc["p85_days"], p95=mc["p95_days"],
                                 correction=mc["correction"], note=mc["correction_note"]))
    return rows


def summarise_finish(rows):
    res = {}
    for m in ("factor", "learned"):
        rs = [r for r in rows if r["method"] == m and r.get("available")]
        res[m] = dict(n=len(rs), n_unavailable=sum(1 for r in rows if r["method"] == m and not r.get("available")),
                      reasons=sorted({r.get("reason") for r in rows if r["method"] == m and not r.get("available")} - {None}))
        if rs:
            a = np.array([r["actual"] for r in rs], float)
            p50 = np.array([r["p50"] if r["p50"] is not None else 2001 for r in rs], float)
            p85 = np.array([r["p85"] if r["p85"] is not None else 2001 for r in rs], float)
            dd = a - p85
            res[m].update(MAE50=float(np.mean(np.abs(p50 - a))), MedAE50=float(np.median(np.abs(p50 - a))),
                          cov85=float(np.mean(a <= p85)), pinball85=float(np.mean(np.maximum(0.85 * dd, -0.15 * dd))),
                          learned_used=float(np.mean([r.get("correction") == "learned" for r in rs])))
    return res


def main():
    D = json.load(open(SRC))
    a = json.load(open(os.path.join(OUT, "r5_adapt.json")))["chosen"]
    dur = replay_duration(D)
    if "day_count" not in learned.DUR:  # residual adaptation was tried on the 1.6.1 model only (r5_notion_v161.json)
        dur += adapted(dur, a["k50"], a["window50"], a["k85"], a["window85"])
    fin = replay_finish(D)
    sizes = sorted((len(v) for v in D.values()), reverse=True)  # database names are client names: not written out
    res = dict(data=dict(n_tasks=sum(sizes), databases=len(D), tasks_per_database=sizes,
                         finished_with_completion_date=sum(1 for v in D.values() for r in v if r["ac"])),
               duration=summarise_duration(dur), finish=summarise_finish(fin), adapt_settings=a)
    print(json.dumps(res, indent=1))
    json.dump(res, open(os.path.join(OUT, "r5_notion.json"), "w"), indent=1)
    json.dump(dict(duration=dur, finish=fin), open(os.path.join(ROOT, "data", "notion", "replay_rows.json"), "w"))


if __name__ == "__main__":
    main()
