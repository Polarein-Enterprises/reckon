"""Random cross-check: Python reference vs the TypeScript engine (MATH_SPEC.md section 15).

Generates N random inputs from a fixed seed, runs them through the reference here and through
packages/metrics (via `pnpm --filter @reckon/metrics exec tsx test/crosscheck-runner.ts <file>`), and requires
every output to be deep-equal. Each project yields four cases: analyzeProject, effortUnits, scorePerson and either
leaderboard or calibration (alternating); every project from the second on adds a personLoad case over it and up
to two earlier projects (a separate RNG stream, so the other cases are unchanged). A third stream adds the
sections 18-20 functions over the same projects (`m4_cases`); a fourth adds sections 21-23 over separate generated
workspaces with categories, hours, recurring tasks and blocked events (`m5_cases`); a fifth
adds the finish date of 28.2 on undated, odd and large lists (`finish_cases`). Inputs are synthetic; none is real project data.

Usage: python3 -I math-ref/crosscheck.py [N=300] [--seed SEED] [--keep]
Exit code 0 when every case matches, 1 otherwise (the first mismatches are printed with their JSON path).
"""
from __future__ import annotations

import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)  # -I does not add the script directory to sys.path

from forecast import analyze_project  # noqa: E402
from load import person_load  # noqa: E402
from score import calibration, effort_units, leaderboard, score_person  # noqa: E402
from changepoint import change_points  # noqa: E402
from person import estimation_bias, flow_efficiency, person_throughput, score_control_chart, score_interval  # noqa: E402
import predicted
import learned  # noqa: E402
from taskfc import ageing_wip, milestone_forecast, task_chance, throughput_predictability  # noqa: E402
from team import critical_path, work_concentration, workload_balance  # noqa: E402
from work import (  # noqa: E402
    collaboration_network, commitment, cumulative_flow, effort_mix, focus, littles_law, time_in_status, wait_times,
)
from workprofile import analyse_person, analyse_team  # noqa: E402

STATUSES = ["todo", "in_progress", "blocked", "in_review", "done", "cancelled"]
STATUS_W = [20, 15, 5, 10, 40, 10]
PEOPLE = ["u1", "u2", "u3", "u4"]
ROLES = ["member", "member", "team_lead", "admin", "founder"]


def iso(x: date) -> str:
    return x.isoformat()


def rand_calendar(r: random.Random, lo: date, span: int) -> dict:
    wd = r.choice([[1, 2, 3, 4, 5]] * 6 + [[1, 2, 3, 4, 5, 6], [7, 1, 2, 3, 4], [1, 2, 3, 4]])
    hol = sorted({iso(lo + timedelta(days=r.randint(0, span))) for _ in range(r.randint(0, 6))})
    return {"working_weekdays": wd, "holidays": hol}


def rand_settings(r: random.Random) -> dict:
    s: dict = {"mc": {"runs": r.randint(50, 600)}}
    mc = s["mc"]
    k = mc["runs"] % 5  # 28: mostly the default, some classic, some spelled out; no extra draw, older seeds stay the same
    if k < 2:
        mc["prediction"] = ("classic", "ml")[k]
    if r.random() < 0.3:
        mc["horizon"] = r.choice([60, 300, 2000])
    if r.random() < 0.3:
        mc["window_max"] = r.choice([10, 20, 60])
    if r.random() < 0.3:
        mc["calibration_factor"] = r.choice(["1/1", "5/4", "1.2", "3/2", "1/2", "9/8"])
    if r.random() < 0.3:
        mc["scope_mode"] = "recent"
        mc["scope_recent_days"] = r.choice([3, 5, 10])
    if r.random() < 0.2:
        mc["min_done_items"] = r.randint(1, 15)
        mc["min_history_days"] = r.randint(3, 25)
        mc["min_history_floor"] = r.randint(1, 6)
    if r.random() < 0.2:
        s["health"] = {"spi_on_track": r.choice(["19/20", "0.9", "1/1"]), "spi_at_risk": r.choice(["17/20", "1/2"]),
                       "p85_overrun_at_risk": r.choice(["1/10", "1/5", "0"])}
    if r.random() < 0.2:
        s["ewma_alpha"] = r.choice(["1/10", "1/5", "0.3"])
    if r.random() < 0.2:
        s["stale_days"] = r.choice([3, 5, 10])
    return s


def rand_project(r: random.Random, i: int) -> dict:
    """One random reckon.project.v1 input, state consistent as of as_of (no dates after it)."""
    base = date(2025, 1, 1) + timedelta(days=r.randint(0, 600))
    start = base
    as_of = start + timedelta(days=r.choice([r.randint(-5, 20), r.randint(0, 150)]))
    project_start = None if r.random() < 0.1 else iso(start)
    target = None if r.random() < 0.25 else iso(start + timedelta(days=r.randint(10, 200)))
    cal = rand_calendar(r, start - timedelta(days=15), 220)
    hist_lo = min(start, as_of) - timedelta(days=10)

    def day_between(a: date, b: date) -> date:
        return a if b <= a else a + timedelta(days=r.randint(0, (b - a).days))

    n_ms = r.choice([0, 0, 1, 2, 3, 4])
    milestones = [{"id": f"m{k}", "name": f"M{k}", "weight": r.randint(0, 3),
                   "status": r.choice(["active", "done", "planned"]), "order": k,
                   "due_date": None if r.random() < 0.2 else iso(start + timedelta(days=r.randint(5, 150)))}
                  for k in range(n_ms)]
    n = r.choice([0, r.randint(1, 8), r.randint(1, 35), r.randint(1, 35)])
    tasks, events = [], []
    top: list[str] = []
    for k in range(n):
        tid = f"t{k:02d}"
        parent = None
        if top and r.random() < 0.2:
            parent = r.choice(top)
        elif tasks and r.random() < 0.03:
            parent = r.choice(tasks)["id"]  # sometimes a grandchild: ignored by the spec
        status = r.choices(STATUSES, STATUS_W)[0]
        created = day_between(hist_lo, as_of)
        started = None
        if status in ("done", "in_progress", "in_review", "blocked") and r.random() < 0.8:
            started = min(created + timedelta(days=r.randint(0, 10)), as_of)
        completed = None
        if status == "done":
            completed = min((started or created) + timedelta(days=r.randint(0, 15)), as_of)
        created_at = f"{iso(created)}T09:00:00Z"
        completed_at = None if completed is None else f"{iso(completed)}T16:00:00Z"
        if status == "done" and r.random() < 0.05:  # closed within a minute of creation
            completed = created
            started = None
            completed_at = f"{iso(created)}T09:00:30Z"
        due0 = None if r.random() < 0.4 else start + timedelta(days=r.randint(-5, 120))
        due = due0
        if due0 is not None and r.random() < 0.25:  # due date moved, maybe twice
            for _ in range(r.randint(1, 2)):
                when = day_between(created, as_of)
                new = due + timedelta(days=r.randint(-3, 10))
                role = r.choice(ROLES)
                events.append({"task_id": tid, "type": "due_date", "from": iso(due), "to": iso(new),
                               "at": f"{iso(when)}T11:00:00Z", "date": iso(when), "actor_id": r.choice(PEOPLE),
                               "actor_role": role})
                due = new
        if status == "done" and completed is not None:
            if r.random() < 0.15 and started is not None and started < completed:  # re-opened once
                first = day_between(started, completed - timedelta(days=1))
                events.append({"task_id": tid, "type": "status", "from": "in_progress", "to": "done",
                               "at": f"{iso(first)}T12:00:00Z", "date": iso(first), "actor_id": "u1",
                               "actor_role": "member"})
                events.append({"task_id": tid, "type": "status", "from": "done", "to": "in_progress",
                               "at": f"{iso(first)}T13:00:00Z", "date": iso(first), "actor_id": "u2",
                               "actor_role": r.choice(ROLES)})
            events.append({"task_id": tid, "type": "status", "from": "in_progress", "to": "done",
                           "at": completed_at, "date": iso(completed), "actor_id": r.choice(PEOPLE),
                           "actor_role": "member"})
        pts = None if r.random() < 0.25 else r.choice([0, 50, 100, 101, 200, 250, 300, 500, 800, 1300, 2000])
        tasks.append({
            "id": tid, "parent_id": parent,
            "milestone_id": None if (not milestones or r.random() < 0.3) else r.choice([m["id"] for m in milestones] + ["mX"]),
            "status": status, "points_c": pts,
            "size": None if r.random() < 0.5 else r.choice(["XS", "S", "M", "L", "XL"]),
            "created_at": created_at, "created_date": iso(created),
            "started_at": None if started is None else f"{iso(started)}T10:00:00Z",
            "started_date": None if started is None else iso(started),
            "completed_at": completed_at, "completed_date": None if completed is None else iso(completed),
            "due_date": None if due is None else iso(due),
            "assignees": sorted(r.sample(PEOPLE, r.choice([0, 1, 1, 1, 2]))),
        })
        if parent is None:
            top.append(tid)
    events.sort(key=lambda e: e["at"])
    updates = []
    for _ in range(r.choice([0, 0, 1, 3])):
        ud = day_between(hist_lo, as_of)
        updates.append({"date": iso(ud), "at": f"{iso(ud)}T{r.randint(8, 18):02d}:00:00Z",
                        "progress_pct": None if r.random() < 0.2 else r.randint(0, 100), "author_id": "u1"})
    baseline = None
    if r.random() < 0.6:
        bcreated = day_between(start, max(start, as_of))
        btasks = []
        for t in tasks:
            if t["created_date"] <= iso(bcreated) and (t["parent_id"] is None or r.random() < 0.1):
                btasks.append({"task_id": t["id"], "points_c": t["points_c"] if t["points_c"] is not None else 300,
                               "due_date": t["due_date"] if r.random() < 0.8 else None,
                               "milestone_id": t["milestone_id"]})
        if r.random() < 0.2:
            btasks.append({"task_id": "ghost", "points_c": 300, "due_date": None, "milestone_id": None})
        baseline = {"id": "b1", "created_date": iso(bcreated),
                    "start_date": None if (project_start is None and r.random() < 0.5) else iso(start),
                    "target_date": target if r.random() < 0.8 else None,
                    "milestones": [{"id": m["id"], "due_date": m["due_date"]} for m in milestones],
                    "tasks": btasks}
    return {
        "schema": "reckon.project.v1", "as_of": iso(as_of),
        "project": {"id": f"p{i}", "start_date": project_start, "target_date": target,
                    "progress_method": r.choice(["effort", "effort", "milestone", "count", "manual"])},
        "calendar": cal, "settings": rand_settings(r), "milestones": milestones, "tasks": tasks,
        "events": events, "status_updates": updates, "baseline": baseline,
    }


def score_input(r: random.Random, pj: dict) -> dict:
    as_of = date.fromisoformat(pj["as_of"])
    p0 = as_of.replace(day=1)
    if r.random() < 0.3:  # a closed period (previous month), read after it ended (11.1)
        p0 = (p0 - timedelta(days=1)).replace(day=1)
    p1 = (p0 + timedelta(days=32)).replace(day=1) - timedelta(days=1)
    inp = {"schema": "reckon.score.v1", "person_id": r.choice(PEOPLE),
           "period": {"start": iso(p0), "end": iso(p1)}, "as_of": iso(as_of),
           "as_of_at": f"{iso(as_of)}T{r.choice(['08:00:00', '18:00:00'])}Z", "calendar": pj["calendar"],
           "projects": [{"id": pj["project"]["id"], "owner_id": r.choice(PEOPLE + [None]), "tasks": pj["tasks"],
                         "events": pj["events"]}],
           "collaboration": {"reviews_for_others": r.randint(0, 5), "blockers_cleared_for_others": r.randint(0, 2),
                             "checkins_expected": r.randint(0, 4), "checkins_on_time": r.randint(0, 4)}}
    if r.random() < 0.2:
        inp["weights"] = {"delivery": 50, "reliability": 20, "estimate_accuracy": 10, "quality": 10,
                          "collaboration": 10}
    return inp


def leaderboard_input(r: random.Random) -> dict:
    def comp():
        return None if r.random() < 0.15 else f"{r.randint(0, 100)}/{r.choice([1, 1, 3, 7])}"
    people = [{"id": f"u{k}", "tasks_counted": r.randint(0, 12),
               "components": {c: comp() for c in ["delivery", "reliability", "estimate_accuracy", "quality",
                                                  "collaboration"]}} for k in range(r.randint(1, 9))]
    inp = {"schema": "reckon.leaderboard.v1", "people": people}
    if r.random() < 0.3:
        inp["min_people"] = r.randint(1, 5)
    return inp


def calibration_input(r: random.Random) -> dict:
    fcs = []
    for _ in range(r.randint(0, 70)):
        made = date(2026, 1, 1) + timedelta(days=r.randint(0, 120))
        p85 = made + timedelta(days=r.randint(1, 60))
        actual = None if r.random() < 0.15 else made + timedelta(days=r.randint(1, 80))
        fcs.append({"project_id": f"p{r.randint(0, 7)}", "made_on": iso(made), "p85_date": iso(p85),
                    "actual_finish": None if actual is None else iso(actual),
                    "p85_days_raw": r.randint(1, 40), "actual_days": None if actual is None else r.randint(0, 60)})
    return {"schema": "reckon.calibration.v1", "forecasts": fcs, "factor_min_forecasts": r.choice([10, 30])}


def leaderboard_rates_input(r: random.Random) -> dict:
    """Leaderboard with per-person unit rates behind delivery, reliability and quality (12.1)."""
    people = []
    for k in range(r.randint(1, 12)):
        comps = {c: (None if r.random() < 0.1 else f"{r.randint(0, 100)}/1")
                 for c in ["estimate_accuracy", "collaboration"]}
        rates = {}
        for c in ["delivery", "reliability", "quality"]:
            den = r.choice([0, r.randint(1, 400), r.randint(100, 6000)])
            num = r.randint(0, den) if r.random() < 0.7 else den - r.randint(0, min(den, 50))
            if den == 0:
                comps[c] = None
            else:
                comps[c] = f"{100 * num}/{den}"
            if r.random() < 0.97:
                rates[c] = {"num_cu": num, "den_cu": den}
        p = {"id": f"u{k}", "tasks_counted": r.randint(0, 15), "components": comps, "rates": rates}
        people.append(p)
    inp = {"schema": "reckon.leaderboard.v1", "people": people}
    if r.random() < 0.2:
        inp["shrinkage"] = False
    if r.random() < 0.2:
        inp["min_people"] = r.randint(1, 5)
    return inp


def xmr_input(r: random.Random) -> dict:
    n = r.choice([r.randint(0, 7), r.randint(5, 30)])
    mu, sd = r.randint(30, 80), r.randint(0, 12)
    pts = []
    y, m = 2024, 1
    for k in range(n):
        v = None if r.random() < 0.08 else max(0, min(100, mu + r.randint(-sd, sd) + (r.choice([0, 15, -15])
                                                                                       if k == n - 1 else 0)))
        pts.append({"period": f"{y}-{m:02d}", "value": None if v is None else f"{v * 7 + r.randint(0, 6)}/7"})
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return {"schema": "reckon.xmr.v1", "points": pts}


def counts_input(r: random.Random) -> dict:
    n = r.choice([r.randint(0, 12), r.randint(10, 60), r.randint(40, 120)])
    lam = [r.choice([0, 1, 2, 3, 5, 8])]
    for _ in range(r.randint(0, 3)):
        lam.append(r.choice([0, 1, 2, 3, 5, 8]))
    cuts = sorted(r.sample(range(1, n), min(len(lam) - 1, max(n - 1, 0)))) if n > 1 else []
    counts, seg = [], 0
    for k in range(n):
        while seg < len(cuts) and k >= cuts[seg]:
            seg += 1
        base = lam[min(seg, len(lam) - 1)]
        counts.append(max(0, base + r.randint(-2, 2) * (r.random() < 0.6)))
    inp: dict = {"schema": "reckon.changepoint.v1", "counts": counts}
    if r.random() < 0.15:
        inp["min_segment"] = r.randint(1, 8)
    if r.random() < 0.15:
        inp["dispersion"] = r.choice(["1/1", "3/2", "300/1", "5/7"])
    if r.random() < 0.1:
        inp["penalty"] = r.choice([3.0, 7.5, 12.25])
    if r.random() < 0.03 and counts:
        counts[r.randrange(len(counts))] = r.choice([-1, 2.5])  # rejected by both engines
    return inp


def with_dependencies(r: random.Random, pj: dict) -> dict:
    ids = [t["id"] for t in pj["tasks"]] + ["missing"]
    deps = []
    for _ in range(r.choice([0, r.randint(1, 4), r.randint(2, 20)])):
        a, b = r.choice(ids), r.choice(ids)
        deps.append({"task_id": a, "depends_on_task_id": b})
    if r.random() < 0.6:  # mostly acyclic: edges from a lower to a higher id
        deps = [e if e["task_id"] >= e["depends_on_task_id"] else
                {"task_id": e["depends_on_task_id"], "depends_on_task_id": e["task_id"]} for e in deps]
    return {**pj, "dependencies": deps}


def dense_project(r: random.Random, i: int) -> dict:
    """A busier project than rand_project: 25-90 tasks over about 150 days, status events through blocked and
    review, so the person-level and task-level functions have enough history to compute."""
    as_of = date(2025, 3, 1) + timedelta(days=r.randint(0, 500))
    start = as_of - timedelta(days=r.randint(60, 200))
    cal = rand_calendar(r, start - timedelta(days=10), 260)
    n_ms = r.choice([0, 1, 2, 3, 4])
    milestones = [{"id": f"m{k}", "name": f"M{k}", "weight": 1, "status": "active", "order": r.randint(0, 3),
                   "due_date": None if r.random() < 0.2 else iso(as_of + timedelta(days=r.randint(-10, 90)))}
                  for k in range(n_ms)]
    people = PEOPLE[: r.randint(1, 4)]
    tasks, events = [], []
    span = (as_of - start).days

    def ev(tid, frm, to, day, hour):
        events.append({"task_id": tid, "type": "status", "from": frm, "to": to, "at": f"{iso(day)}T{hour:02d}:00:00Z",
                       "date": iso(day), "actor_id": r.choice(people), "actor_role": "member"})

    for k in range(r.randint(25, 90)):
        tid = f"d{k:02d}"
        created = start + timedelta(days=r.randint(0, span))
        status = r.choices(["done", "in_progress", "in_review", "blocked", "todo"], [60, 15, 6, 4, 15])[0]
        started = completed = None
        if status != "todo":
            started = min(as_of, created + timedelta(days=r.randint(0, 6)))
            ev(tid, "todo", "in_progress", started, 9)
            day, cur, hour = started, "in_progress", 10
            if status == "done":
                completed = min(as_of, started + timedelta(days=int(r.lognormvariate(1.3, 0.8))))
            stop = completed or as_of
            for nxt in r.sample(["blocked", "in_review", "in_progress"], r.randint(0, 3)):
                day = min(stop, day + timedelta(days=r.randint(0, 4)))
                if nxt != cur:
                    ev(tid, cur, nxt, day, hour)
                    cur, hour = nxt, min(hour + 1, 15)
            if status == "done":
                ev(tid, cur, "done", completed, 16)
            elif status != cur:
                ev(tid, cur, status, max(day, started), 16)
        pts = None if r.random() < 0.15 else r.choice([100, 200, 300, 300, 500, 800])
        due = None if r.random() < 0.3 else created + timedelta(days=r.randint(1, 30))
        if due is not None and status != "done" and r.random() < 0.7:
            due = as_of + timedelta(days=r.randint(0, 25))
        tasks.append({
            "id": tid, "parent_id": None,
            "milestone_id": None if (not milestones or r.random() < 0.15) else r.choice(milestones)["id"],
            "status": status, "points_c": pts, "size": None,
            "created_at": f"{iso(created)}T08:00:00Z", "created_date": iso(created),
            "started_at": None if started is None else f"{iso(started)}T09:00:00Z",
            "started_date": None if started is None else iso(started),
            "completed_at": None if completed is None else f"{iso(completed)}T16:00:00Z",
            "completed_date": None if completed is None else iso(completed),
            "due_date": None if due is None else iso(due),
            "assignees": sorted(r.sample(people, r.choice([0, 1, 1, 1, 2]) if len(people) > 1 else 1)),
        })
    events.sort(key=lambda e: (e["at"], e["task_id"]))
    return {"schema": "reckon.project.v1", "as_of": iso(as_of),
            "project": {"id": f"q{i}", "start_date": iso(start), "target_date": None, "progress_method": "effort"},
            "calendar": cal, "settings": {"mc": {"runs": r.randint(50, 400)}}, "milestones": milestones,
            "tasks": tasks, "events": events, "status_updates": [], "baseline": None}


def m4_cases(r: random.Random, i: int, pj: dict, recent: list[dict]) -> list[dict]:
    """Sections 18-20 over project `pj` (and earlier projects for workspace pooling); every other project is
    replaced by a denser one from `dense_project`, which shares the target's calendar with its pool."""
    out = []
    if i % 2 == 1:
        pj = dense_project(r, i)
        recent = [{**dense_project(r, 1000 * i + k), "as_of": pj["as_of"], "calendar": pj["calendar"]}
                  for k in range(r.randint(0, 2))]
        recent = [g for g in recent if all(t[k] is None or t[k] <= pj["as_of"] for t in g["tasks"]
                                           for k in ("created_date", "started_date", "completed_date"))]
    sc = score_input(r, pj)
    out.append({"id": f"{i:04d}-scoreInterval", "fn": "scoreInterval",
                "input": {**sc, "schema": "reckon.score.v1", "draws": r.choice([1, 20, 100, 300])}})
    out.append({"id": f"{i:04d}-personThroughput", "fn": "personThroughput", "input": sc})
    group = [pj] + r.sample(recent, min(len(recent), r.randint(0, 2)))
    subj = {"person_id": r.choice(PEOPLE)} if r.random() < 0.7 else {"project_id": pj["project"]["id"]}
    pt = {"schema": "reckon.person_tasks.v1", "as_of": pj["as_of"], "calendar": pj["calendar"], "subject": subj,
          "projects": [{"id": g["project"]["id"], "tasks": g["tasks"], "events": g["events"]} for g in group]}
    if r.random() < 0.3:
        pt["window_days"] = r.choice([30, 200, 400])
    out.append({"id": f"{i:04d}-estimationBias", "fn": "estimationBias", "input": pt})
    out.append({"id": f"{i:04d}-flowEfficiency", "fn": "flowEfficiency", "input": pt})
    out.append({"id": f"{i:04d}-scoreControlChart", "fn": "scoreControlChart", "input": xmr_input(r)})
    # task-level risk pools the target with earlier projects that share its as_of and calendar
    risk_group = [pj] + [{**g, "as_of": pj["as_of"], "calendar": pj["calendar"]} for g in group[1:]
                         if all(t[k] is None or t[k] <= pj["as_of"] for t in g["tasks"]
                                for k in ("created_date", "started_date", "completed_date"))]
    risk = {"schema": "reckon.task_risk.v1", "project_id": pj["project"]["id"], "projects": risk_group}
    out.append({"id": f"{i:04d}-taskChance", "fn": "taskChance", "input": risk})
    out.append({"id": f"{i:04d}-ageingWip", "fn": "ageingWip", "input": risk})
    end = date.fromisoformat(pj["as_of"])
    out.append({"id": f"{i:04d}-predictedDone", "fn": "predictedDone",
                "input": {**risk, "dates": [(end - timedelta(days=k)).isoformat() for k in (60, 30, 14, 5, 0)]}})
    mpj = pj
    if r.random() < 0.3:
        mpj = {**pj, "settings": {**pj["settings"], "mc": {**pj["settings"]["mc"],
                                                           "milestone_factor": r.choice(["1", "9/8", "3/2", "1/2"])}}}
    out.append({"id": f"{i:04d}-milestoneForecast", "fn": "milestoneForecast", "input": mpj})
    out.append({"id": f"{i:04d}-throughputPredictability", "fn": "throughputPredictability", "input": pj})
    out.append({"id": f"{i:04d}-changePoints", "fn": "changePoints", "input": counts_input(r)})
    loads = [{"person_id": f"u{k}", "load_days": None if r.random() < 0.15 else
              r.choice(["0", f"{r.randint(0, 400)}/{r.randint(1, 9)}"])} for k in range(r.randint(0, 9))]
    out.append({"id": f"{i:04d}-workloadBalance", "fn": "workloadBalance",
                "input": {"schema": "reckon.workload_balance.v1", "people": loads}})
    conc = {"schema": "reckon.concentration.v1", "project": pj}
    if r.random() < 0.4:
        conc["window_days"] = r.choice([14, 30, 365])
    out.append({"id": f"{i:04d}-workConcentration", "fn": "workConcentration", "input": conc})
    out.append({"id": f"{i:04d}-criticalPath", "fn": "criticalPath", "input": with_dependencies(r, pj)})
    out.append({"id": f"{i:04d}-leaderboardRates", "fn": "leaderboard", "input": leaderboard_rates_input(r)})
    return out


M5_CATS = ["build", "fix", "design", "write", "research", "review", "operate", "support", "other"]


def rand_ai_inputs(r: random.Random):
    """27.2.5: a random subset of the 46 variables, mostly valid, some refused for each reason."""
    if r.random() < 0.03:
        return r.choice([[], "prio 4", 7, {}])
    M = learned.MASK
    k = r.choice([1, 3, 5, 5, 10, 10, 20, 33, 46])
    out = {}
    kind = r.choice(M["types"])
    for f in r.sample(M["features"], k):
        i = learned.M_INDEX[f]
        lo, hi = M["lo"][i], M["hi"][i]
        if f in M["types"]:
            out[f] = int(f == kind)
        else:
            out[f] = r.randint(int(lo), int(hi)) if f in M["integer"] else r.choice([lo, hi, 0.0, r.uniform(lo, hi), r.uniform(lo, hi)])
        if r.random() < 0.08:
            out[f] = r.choice([None, "3", True, 0.5, 1e9, -1e9, 1e300, 1, [1]])
    if r.random() < 0.1:
        out[r.choice(["sprint", "__proto__", "toString", "Prio"])] = 1
    return out


def ai_cases(r: random.Random, i: int, risk: dict) -> list[dict]:
    """The ageing input of this round again with titles and AI-filled inputs, and a forecast from a partial set alone."""
    share = r.choice([0.3, 0.8, 1.0])
    mc = {} if r.random() < 0.2 else {"duration_model": "masked"}
    if share == 0.8:
        mc = {"duration_model": "blend"} if mc else {}
    if r.random() < 0.07:
        mc["correction"] = "factor"
    projects = []
    for p in risk["projects"]:
        tasks = [{**t, **({"title": " ".join(["w"] * r.randint(1, 12))} if r.random() < 0.6 else {}),
                  **({"ai_inputs": rand_ai_inputs(r)} if r.random() < share else {})} for t in p["tasks"]]
        projects.append({**p, "tasks": tasks, "settings": {**p["settings"], "mc": {**p["settings"].get("mc", {}), **mc}}})
    return [{"id": f"{i:04d}-ageingWipAi", "fn": "ageingWip", "input": {**risk, "projects": projects}},
            {"id": f"{i:04d}-partialDuration", "fn": "partialDuration",
             "input": {"schema": "reckon.partial_duration.v1", "inputs": rand_ai_inputs(r)}}]


def m5_project(r: random.Random, i: int, as_of: date, cal: dict) -> dict:
    """A project for sections 21-23: categories, points / sizes / hours, recurring tasks, blocked and unblocked
    events, reviews by other people, assignee and due-date events, re-opens and cancellations."""
    start = as_of - timedelta(days=r.randint(20, 160))
    people = PEOPLE[: r.randint(1, 4)] + (["u5"] if r.random() < 0.3 else [])
    basis = r.choice(["points", "points", "size", "hours", "hours", "none"])
    cats = r.sample(M5_CATS, r.randint(1, 4)) if r.random() < 0.7 else []
    tasks, events = [], []

    def ev(tid, typ, day, hour, frm=None, to=None, actor=None):
        events.append({"task_id": tid, "type": typ, "from": frm, "to": to, "at": f"{iso(day)}T{hour:02d}:00:00Z",
                       "date": iso(day), "actor_id": actor or r.choice(people + ["u9"]), "actor_role": "member"})

    span = (as_of - start).days
    for k in range(r.randint(0, 60)):
        tid = f"z{k:02d}"
        created = start + timedelta(days=r.randint(0, span))
        status = r.choices(["done", "in_progress", "in_review", "todo", "cancelled", "blocked"], [50, 15, 8, 17, 7, 3])[0]
        who = sorted(r.sample(people, min(len(people), r.choice([0, 1, 1, 1, 2]))))
        hour = 8
        if who and r.random() < 0.25:  # created unassigned, assigned later
            when = min(as_of, created + timedelta(days=r.randint(0, 5)))
            for u in who:
                ev(tid, "assignee", when, hour, None, u)
                hour += 1
        started = completed = None
        if status in ("done", "in_progress", "in_review", "blocked") and r.random() < 0.9:
            started = min(as_of, created + timedelta(days=r.randint(0, 8)))
            ev(tid, "status", started, max(hour, 9), r.choice(["todo", "backlog", None]), "in_progress")
            day, cur, hour = started, "in_progress", max(hour, 9) + 1
            if status == "done":
                completed = min(as_of, started + timedelta(days=int(r.lognormvariate(1.2, 0.8))))
            stop = completed or as_of
            if r.random() < 0.35:
                b = min(stop, day + timedelta(days=r.randint(0, 3)))
                ev(tid, "blocked", b, min(hour, 22), None, "Waiting")
                if r.random() < 0.75:
                    ub = min(stop, b + timedelta(days=r.randint(0, 6)))
                    ev(tid, "unblocked", ub, min(hour + 1, 22), "Waiting", None)
                    day = ub
                hour = min(hour + 2, 22)
            for nxt in r.sample(["in_review", "in_progress", "done", "in_review"], r.randint(0, 3)):
                day = min(stop, day + timedelta(days=r.randint(0, 3)))
                if nxt == "done" and status == "done" and day >= stop:
                    continue
                if nxt != cur:
                    ev(tid, "status", day, min(hour, 22), cur, nxt)
                    cur, hour = nxt, min(hour + 1, 22)
            if status == "done":
                ev(tid, "status", completed, 23, cur, "done")
            elif status != cur:
                ev(tid, "status", max(day, started), 23, cur, status)
        elif status == "cancelled" and r.random() < 0.6:
            ev(tid, "status", min(as_of, created + timedelta(days=r.randint(0, 10))), 12, "todo", "cancelled")
        due = None if r.random() < 0.3 else created + timedelta(days=r.randint(1, 25))
        if due is not None and r.random() < 0.25:
            when = min(as_of, created + timedelta(days=r.randint(0, 5)))
            new = due + timedelta(days=r.randint(-3, 10))
            events.append({"task_id": tid, "type": "due_date", "from": iso(due), "to": iso(new),
                           "at": f"{iso(when)}T07:00:00Z", "date": iso(when), "actor_id": "u3",
                           "actor_role": "team_lead"})
            due = new
        t = {"id": tid, "parent_id": None, "milestone_id": None, "status": status,
             "points_c": None, "size": None,
             "created_at": f"{iso(created)}T07:00:00Z", "created_date": iso(created),
             "started_at": None if started is None else f"{iso(started)}T09:00:00Z",
             "started_date": None if started is None else iso(started),
             "completed_at": None if completed is None else f"{iso(completed)}T23:00:00Z",
             "completed_date": None if completed is None else iso(completed),
             "due_date": None if due is None else iso(due), "assignees": who}
        if basis == "points" and r.random() < 0.85:
            t["points_c"] = r.choice([0, 100, 200, 300, 500, 800, 1300, 2000])
        elif basis == "size" and r.random() < 0.85:
            t["size"] = r.choice(["XS", "S", "M", "L", "XL"])
        elif basis == "hours" and r.random() < 0.85:
            t["estimate_hours_c"] = r.choice([0, 25, 50, 100, 150, 200, 400, 800, 1600, 4000])
        if cats and r.random() < 0.85:
            t["category"] = r.choice(cats)
        if r.random() < 0.1:
            t["recurrence_id"] = "series-1"
        if r.random() < 0.05 and tasks:
            t["parent_id"] = r.choice(tasks)["id"]
        tasks.append(t)
    events.sort(key=lambda e: (e["at"], e["task_id"]))
    return {"schema": "reckon.project.v1", "as_of": iso(as_of),
            "project": {"id": f"m{i}", "start_date": iso(start) if r.random() < 0.9 else None, "target_date": None,
                        "progress_method": "effort", "owner_id": r.choice(PEOPLE + [None])},
            "calendar": cal, "settings": {"mc": {"runs": r.randint(20, 120)}}, "milestones": [], "tasks": tasks,
            "events": events, "status_updates": [], "baseline": None}


def m5_cases(r: random.Random, i: int) -> list[dict]:
    """Sections 21-23 over a small workspace of 1-3 m5 projects sharing as_of and calendar."""
    as_of = date(2025, 3, 1) + timedelta(days=r.randint(0, 500))
    cal = rand_calendar(r, as_of - timedelta(days=200), 240)
    group = [m5_project(r, 10 * i + k, as_of, cal) for k in range(r.randint(1, 3))]
    pj = group[0]
    out = [{"id": f"{i:04d}-m5-effortUnits", "fn": "effortUnits", "input": {"id": pj["project"]["id"], "tasks": pj["tasks"]}},
           {"id": f"{i:04d}-cumulativeFlow", "fn": "cumulativeFlow", "input": pj},
           {"id": f"{i:04d}-littlesLaw", "fn": "littlesLaw",
            "input": {**pj, "settings": {"mc": {"window_max": r.choice([20, 40, 60])}}}}]
    subj = r.choice([{"person_id": r.choice(PEOPLE)}, {"project_id": pj["project"]["id"]},
                     {"person_ids": sorted(r.sample(PEOPLE, r.randint(1, 3)))}])
    pt = {"schema": "reckon.person_tasks.v1", "as_of": iso(as_of), "calendar": cal, "subject": subj,
          "projects": [{"id": g["project"]["id"], "tasks": g["tasks"], "events": g["events"]} for g in group]}
    if r.random() < 0.4:
        pt["window_days"] = r.choice([7, 30, 200])
    for fn in ("timeInStatus", "waitTimes", "effortMix"):
        out.append({"id": f"{i:04d}-{fn}", "fn": fn, "input": pt})
    out.append({"id": f"{i:04d}-commitment", "fn": "commitment", "input": {**pt, "weeks": r.choice([1, 4, 8, 13])}})
    out.append({"id": f"{i:04d}-focus", "fn": "focus", "input": {**pt, "subject": {"person_id": r.choice(PEOPLE)}}})
    team = sorted(r.sample(PEOPLE + ["u5"], r.randint(1, 5)))
    out.append({"id": f"{i:04d}-collaborationNetwork", "fn": "collaborationNetwork",
                "input": {"schema": "reckon.team.v1", "as_of": iso(as_of), "calendar": cal, "people": team,
                          "projects": pt["projects"], "window_days": pt.get("window_days", 90)}})
    if i % 3 == 0:
        p0 = as_of.replace(day=1)
        p1 = (p0 + timedelta(days=32)).replace(day=1) - timedelta(days=1)
        out.append({"id": f"{i:04d}-analysePerson", "fn": "analysePerson",
                    "input": {"schema": "reckon.person_analysis.v1", "person_id": r.choice(PEOPLE), "as_of": iso(as_of),
                              "as_of_at": f"{iso(as_of)}T18:00:00Z", "calendar": cal,
                              "period": {"start": iso(p0), "end": iso(p1)}, "draws": r.choice([10, 50]),
                              "weeks": r.choice([2, 8]), "score_history": xmr_input(r)["points"],
                              "projects": group}})
    elif i % 3 == 1:
        out.append({"id": f"{i:04d}-analyseTeam", "fn": "analyseTeam",
                    "input": {"schema": "reckon.team_analysis.v1", "people": team, "as_of": iso(as_of),
                              "calendar": cal, "projects": group}})
    return out


FNS = {"predictedDone": predicted.predicted_done, "analyzeProject": analyze_project, "effortUnits": effort_units, "scorePerson": score_person,
       "leaderboard": leaderboard, "calibration": calibration, "personLoad": person_load,
       "scoreInterval": score_interval, "estimationBias": estimation_bias, "flowEfficiency": flow_efficiency,
       "scoreControlChart": score_control_chart, "personThroughput": person_throughput, "taskChance": task_chance,
       "partialDuration": learned.partial_duration, "ageingWip": ageing_wip, "milestoneForecast": milestone_forecast,
       "throughputPredictability": throughput_predictability, "changePoints": change_points,
       "workloadBalance": workload_balance, "workConcentration": work_concentration, "criticalPath": critical_path,
       "timeInStatus": time_in_status, "cumulativeFlow": cumulative_flow, "littlesLaw": littles_law,
       "waitTimes": wait_times, "focus": focus, "commitment": commitment, "effortMix": effort_mix,
       "collaborationNetwork": collaboration_network, "analysePerson": analyse_person, "analyseTeam": analyse_team}


def finish_cases(r: random.Random, i: int) -> list[dict]:
    """28.2 where the ordinary projects do not go: finishes undated, in the future, before the start or on the day the row was
    added, unknown creation days, and lists of up to 700 tasks."""
    pj = json.loads(json.dumps(dense_project(r, i) if i % 3 else rand_project(r, i)))
    as_of = date.fromisoformat(pj["as_of"])
    mode = i % 5
    for t in pj["tasks"]:
        if t["status"] != "done":
            continue
        x = r.random()
        if mode < 2 or (mode == 2 and x < 0.75):
            t["completed_date"] = t["completed_at"] = None
        elif mode == 3 and x < 0.35:
            t["completed_date"] = iso(as_of + timedelta(days=r.randint(1, 90)))
        elif mode == 3 and x < 0.6 and t.get("started_date"):
            t["completed_date"] = iso(date.fromisoformat(t["started_date"]) - timedelta(days=r.randint(1, 30)))
        elif mode == 3 and t.get("created_date"):
            t["completed_date"], t["started_date"] = t["created_date"], None
    if mode == 4:
        t0 = next((t for t in pj["tasks"] if t["status"] == "todo"), None)
        pj["tasks"] += [{**t0, "id": f"more{k:03d}"} for k in range(r.randint(100, 700))] if t0 else []
    if r.random() < 0.15:
        for t in pj["tasks"]:
            t["created_date"] = None if r.random() < 0.7 else t.get("created_date")
    pj["settings"].setdefault("mc", {})["prediction"] = "ml"
    pj["project"]["target_date"] = iso(as_of + timedelta(days=r.randint(-30, 400)))
    return [{"id": f"{i:04d}-finish-{fn}", "fn": fn, "input": pj} for fn in ("analyzeProject", "milestoneForecast")]


def run_py(fn: str, inp: dict):
    try:
        return json.loads(json.dumps(FNS[fn](json.loads(json.dumps(inp)))))
    except Exception as e:  # noqa: BLE001 - both engines must reject the same inputs
        return {"error": True, "message": str(e)}


def first_diff(a, b, path="$"):
    num = (int, float)
    if isinstance(a, num) and isinstance(b, num) and not isinstance(a, bool) and not isinstance(b, bool):
        return None if a == b else f"{path}: {a!r} != {b!r}"  # one JSON number type: 3.0 and 3 are the same
    if type(a) is not type(b):
        return f"{path}: {json.dumps(a)[:120]} != {json.dumps(b)[:120]}"
    if isinstance(a, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                return f"{path}.{k}: missing on one side"
            dd = first_diff(a[k], b[k], f"{path}.{k}")
            if dd:
                return dd
        return None
    if isinstance(a, list):
        if len(a) != len(b):
            return f"{path}: length {len(a)} != {len(b)}"
        for j, (x, y) in enumerate(zip(a, b)):
            dd = first_diff(x, y, f"{path}[{j}]")
            if dd:
                return dd
        return None
    return None if a == b else f"{path}: {json.dumps(a)[:120]} != {json.dumps(b)[:120]}"


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    n = int(args[0]) if args else 300
    seed = "crosscheck-v1"
    if "--seed" in sys.argv:
        seed = sys.argv[sys.argv.index("--seed") + 1]
        args = [a for a in args if a != seed]
        n = int(args[0]) if args else 300
    r = random.Random(seed)  # str seeds are hashed with SHA-512: identical on every run and platform
    cases = []
    rl = random.Random(seed + "|load")
    rm = random.Random(seed + "|m4")
    r5 = random.Random(seed + "|m5")
    ra = random.Random(seed + "|ai")
    rf = random.Random(seed + "|finish")
    recent: list[dict] = []
    for i in range(n):
        pj = rand_project(r, i)
        m4 = m4_cases(rm, i, pj, recent)
        cases.extend(m4)
        cases.extend(ai_cases(ra, i, next(c["input"] for c in m4 if c["fn"] == "ageingWip")))
        cases.extend(m5_cases(r5, i))
        cases.extend(finish_cases(rf, i))
        if recent:
            group = [pj] + rl.sample(recent, min(len(recent), rl.randint(1, 2)))
            cases.append({"id": f"{i:04d}-personLoad", "fn": "personLoad",
                          "input": {"schema": "reckon.load.v1", "person_id": rl.choice(PEOPLE), "projects": group}})
        recent = (recent + [pj])[-6:]
        cases.append({"id": f"{i:04d}-analyzeProject", "fn": "analyzeProject", "input": pj})
        cases.append({"id": f"{i:04d}-effortUnits", "fn": "effortUnits",
                      "input": {"id": pj["project"]["id"], "tasks": pj["tasks"]}})
        cases.append({"id": f"{i:04d}-scorePerson", "fn": "scorePerson", "input": score_input(r, pj)})
        if i % 2 == 0:
            cases.append({"id": f"{i:04d}-leaderboard", "fn": "leaderboard", "input": leaderboard_input(r)})
        else:
            cases.append({"id": f"{i:04d}-calibration", "fn": "calibration", "input": calibration_input(r)})

    t0 = time.time()
    expected = {c["id"]: run_py(c["fn"], c["input"]) for c in cases}
    t_py = time.time() - t0

    tmp = tempfile.mkdtemp(prefix="reckon-crosscheck-")
    path = os.path.join(tmp, "cases.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"seed": seed, "cases": cases}, fh)
    t0 = time.time()
    proc = subprocess.run(["pnpm", "--filter", "@reckon/metrics", "exec", "tsx", "test/crosscheck-runner.ts", path],
                          cwd=ROOT, capture_output=True, text=True)
    t_ts = time.time() - t0
    if proc.returncode != 0:
        print(proc.stdout, proc.stderr, sep="\n")
        print("crosscheck: TypeScript runner failed")
        return 1
    with open(path + ".out.json", encoding="utf-8") as fh:
        got = json.load(fh)

    bad = []
    stats = {"errors_both": 0, "mc_primary": 0, "beyond_horizon": 0, "learned": 0, "tr": 0, "tr_switched": 0}
    avail: dict[str, list[int]] = {}
    ai: dict[str, int] = {}
    finish: dict[str, int] = {}
    for c in cases:
        e, g = expected[c["id"]], got.get(c["id"])
        if isinstance(e, dict) and e.get("error"):
            ok = isinstance(g, dict) and g.get("error") is True
            stats["errors_both"] += ok
            if not ok:
                bad.append(f"{c['id']}: Python rejected ({e['message']}), TypeScript did not")
            continue
        if c["fn"] == "ageingWip" and e.get("track_record"):
            stats["tr"] += 1
            stats["tr_switched"] += e["track_record"]["switched"]
        if c["fn"] == "ageingWip":
            for row in e["tasks"]:
                if "inputs" in row:
                    m = row["inputs"]["model"] or "none"
                    ai[m] = ai.get(m, 0) + 1
        if c["fn"] in ("taskChance", "ageingWip"):
            a = avail.setdefault(c["fn"] + " rows estimated", [0, 0])
            for row in e["tasks"]:
                a[0] += row.get("status") == "estimated" or row.get("band") is not None
                a[1] += 1
        if isinstance(e, dict) and "available" in e:
            a = avail.setdefault(c["fn"], [0, 0])
            a[0] += bool(e["available"])
            a[1] += 1
        dd = first_diff(e, g)
        if dd:
            bad.append(f"{c['id']}: {dd}")
        if c["fn"] == "analyzeProject" and e["forecast"]["primary"] == "monte_carlo":
            stats["mc_primary"] += 1
            stats["beyond_horizon"] += e["forecast"]["monte_carlo"]["unfinished_runs"] > 0
            stats["learned"] += e["forecast"]["monte_carlo"]["correction"] == "learned"
            m = e["forecast"]["monte_carlo"]["model"] or "none"
            finish[m] = finish.get(m, 0) + 1
        if c["fn"] == "milestoneForecast":
            for row in e["milestones"]:
                m = "milestone " + (row["model"] or row["status"])
                finish[m] = finish.get(m, 0) + 1
    if "--keep" in sys.argv:
        print(f"inputs kept in {tmp}")
    else:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"crosscheck: seed {seed!r}, {n} projects, {len(cases)} cases "
          f"({stats['mc_primary']} with Monte Carlo primary ({stats['learned']} with the learned correction of 27.1), {stats['beyond_horizon']} with beyond-horizon runs, "
          f"{stats['errors_both']} rejected by both; track record 27.2.4 switched in {stats['tr_switched']} of {stats['tr']} ageing cases); python {t_py:.1f}s, typescript {t_ts:.1f}s")
    print("available (computed) / total: " + ", ".join(f"{k} {v[0]}/{v[1]}" for k, v in sorted(avail.items())))
    print("ageing rows with ai_inputs, by answering model (27.2.5): " + ", ".join(f"{k} {v}" for k, v in sorted(ai.items())))
    print("finish dates by trained model (28): " + ", ".join(f"{k} {v}" for k, v in sorted(finish.items())))
    if bad:
        for b in bad[:20]:
            print("MISMATCH", b)
        print(f"crosscheck: FAILED, {len(bad)} of {len(cases)} cases differ")
        return 1
    print("crosscheck: ok, every case deep-equal")
    return 0


if __name__ == "__main__":
    sys.exit(main())
