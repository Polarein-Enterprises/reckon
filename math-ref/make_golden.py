"""Write golden cases to packages/metrics/test/golden/*.json (input + expected output).

Deterministic: fixed inputs, fixed seeds, sorted keys. Re-running produces identical bytes.
All inputs are hand-built or generated from a fixed sfc32 seed; none is real project data.
"""
from __future__ import annotations

import json
import os
from datetime import date, timedelta

from forecast import analyze_project
import predicted
from learned import partial_duration
from load import person_load
from metrics import Calendar
from rng import Sfc32, cyrb128
from changepoint import change_points
from person import estimation_bias, flow_efficiency, person_throughput, score_control_chart, score_interval
from score import calibration, effort_units, leaderboard, score_person
from taskfc import ageing_wip, milestone_forecast, task_chance, throughput_predictability
from team import critical_path, work_concentration, workload_balance

# MATH_SPEC.md version these goldens encode; must equal SPEC_VERSION in packages/metrics/src/index.ts.
SPEC_VERSION = "2.2.1"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "packages", "metrics", "test", "golden")

CAL = {"working_weekdays": [1, 2, 3, 4, 5], "holidays": ["2026-01-26", "2026-03-04"]}
START = "2026-01-05"   # Monday
TARGET = "2026-03-27"  # Friday


def T(id, status="todo", pts=None, created=START, started=None, completed=None, due=None, ms=None,
      parent=None, size=None, assignees=None):
    return {
        "id": id, "parent_id": parent, "milestone_id": ms, "status": status, "points_c": pts, "size": size,
        "created_at": f"{created}T09:00:00Z", "created_date": created,
        "started_at": None if started is None else f"{started}T10:00:00Z", "started_date": started,
        "completed_at": None if completed is None else f"{completed}T16:00:00Z", "completed_date": completed,
        "due_date": due, "assignees": assignees or [],
    }


def P(tasks, as_of, method="effort", target=TARGET, start=START, milestones=None, baseline=None, events=None,
      updates=None, settings=None, pid="p1"):
    return {
        "schema": "reckon.project.v1", "as_of": as_of,
        "project": {"id": pid, "start_date": start, "target_date": target, "progress_method": method},
        "calendar": CAL, "settings": settings or {}, "milestones": milestones or [],
        "tasks": tasks, "events": events or [], "status_updates": updates or [], "baseline": baseline,
    }


def baseline_from(tasks, created=START, start=START, target=TARGET, milestones=None, dues=None, mids=None):
    """Freeze a baseline: points as given (unestimated -> 300), due dates as given or overridden."""
    dues = dues or {}
    mids = mids or {}
    return {"id": "b1", "created_date": created, "start_date": start, "target_date": target,
            "milestones": milestones or [],
            "tasks": [{"task_id": t["id"], "points_c": t["points_c"] if t["points_c"] is not None else 300,
                       "due_date": dues.get(t["id"], t["due_date"]), "milestone_id": mids.get(t["id"], t["milestone_id"])}
                      for t in tasks if t["parent_id"] is None]}


def generated(n_done, n_open, as_of, seed, first_day=START, created=START, add_after=0, pts_choices=(100, 200, 300, 500, 800)):
    """Deterministic synthetic history: n_done items completed on working days in [first_day, as_of]."""
    cal = Calendar(CAL)
    r = Sfc32(seed)
    span = cal.index(date.fromisoformat(first_day), date.fromisoformat(as_of))
    tasks = []
    for i in range(n_done):
        k = 1 + r.index(span)
        cd = cal.date_of_index(date.fromisoformat(first_day), k).isoformat()
        sd = cal.date_of_index(date.fromisoformat(first_day), max(1, k - r.index(4))).isoformat()
        tasks.append(T(f"d{i:03d}", "done", pts_choices[r.index(len(pts_choices))], created, sd, cd))
    for i in range(n_open):
        tasks.append(T(f"o{i:03d}", "todo", pts_choices[r.index(len(pts_choices))], created))
    for i in range(add_after):
        k = 1 + r.index(span)
        cd = cal.date_of_index(date.fromisoformat(first_day), k).isoformat()
        tasks.append(T(f"a{i:03d}", "todo", pts_choices[r.index(len(pts_choices))], cd))
    return tasks


CASES: list[dict] = []


def case(id, category, description, fn, inp):
    CASES.append({"id": id, "category": category, "description": description, "fn": fn, "input": inp})


# ---------------------------------------------------------------- progress
basic = [T("t1", "done", 100, completed="2026-01-07", started="2026-01-06"),
         T("t2", "in_progress", 200, started="2026-01-08"),
         T("t3", "done", 300, completed="2026-01-09", started="2026-01-07"),
         T("t4", "todo", 500)]
case("progress_effort_basic", "progress", "Effort-weighted: (1+3)/(1+2+3+5) points.", "analyzeProject",
     P(basic, "2026-01-09"))
case("progress_unestimated_median", "progress",
     "Two unestimated items take the median of 1,2,3,5 = 2.5 points (even count, mean of middle two).",
     "analyzeProject",
     P(basic + [T("t5", "done", None, completed="2026-01-09"), T("t6", "todo", None)], "2026-01-09"))
case("progress_median_half_even", "progress",
     "Median of 1.01 and 1.02 points is 101.5 centipoints, rounded half to even to 102.", "analyzeProject",
     P([T("a", "done", 101, completed="2026-01-06"), T("b", "todo", 102), T("c", "todo", None)], "2026-01-06"))
case("progress_subtask_partial_credit", "progress",
     "In-progress parent with 1 of 3 live subtasks done earns 1/3 of its points; a cancelled subtask is ignored; "
     "an in-progress item without subtasks earns 0.", "analyzeProject",
     P([T("p", "in_progress", 600, started="2026-01-06"),
        T("s1", "done", 100, parent="p", completed="2026-01-07"), T("s2", "todo", 100, parent="p"),
        T("s3", "in_progress", 100, parent="p"), T("s4", "cancelled", 100, parent="p"),
        T("q", "in_progress", 300, started="2026-01-06")], "2026-01-08"))
case("progress_cancelled_excluded", "progress", "Cancelled items leave numerator, denominator and the median.",
     "analyzeProject",
     P([T("a", "done", 200, completed="2026-01-06"), T("b", "cancelled", 5000), T("c", "todo", 200),
        T("d", "todo", None)], "2026-01-07"))
case("progress_no_tasks", "progress", "No tasks: progress and forecasts are null, health unknown.",
     "analyzeProject", P([], "2026-01-07"))
case("progress_all_done", "progress", "All items done: 100%, forecast 'done', health 'done'.", "analyzeProject",
     P([T("a", "done", 300, started="2026-01-05", completed="2026-01-06"),
        T("b", "done", 500, started="2026-01-06", completed="2026-01-09")], "2026-01-12"))
case("progress_99_6_floors_to_99", "progress", "99.6% displays as 99%, never 100% while work remains.",
     "analyzeProject", P([T("a", "done", 99600, completed="2026-01-06"), T("b", "todo", 400)], "2026-01-07"))
case("progress_below_one_percent", "progress", "0.33% displays as '<1%', not 0%.", "analyzeProject",
     P([T("a", "done", 100, completed="2026-01-06"), T("b", "todo", 30000)], "2026-01-07"))
case("progress_count_method", "progress", "Task-count method: 2 of 4 items, no partial credit.", "analyzeProject",
     P(basic, "2026-01-09", method="count"))
ms_list = [{"id": "m1", "name": "Design", "due_date": "2026-01-30", "weight": 1, "status": "active", "order": 1},
           {"id": "m2", "name": "Build", "due_date": "2026-03-06", "weight": 3, "status": "active", "order": 2},
           {"id": "m3", "name": "Launch", "due_date": "2026-03-27", "weight": 1, "status": "planned", "order": 3},
           {"id": "m4", "name": "Dropped", "due_date": None, "weight": 0, "status": "planned", "order": 4}]
ms_tasks = [T("a", "done", 200, ms="m1", completed="2026-01-08"), T("b", "done", 200, ms="m1", completed="2026-01-09"),
            T("c", "done", 500, ms="m2", completed="2026-01-12"), T("d", "todo", 500, ms="m2"),
            T("e", "todo", 300, ms="m2"), T("f", "done", 100, completed="2026-01-12")]
case("progress_milestone_method", "progress",
     "Milestone-weighted: (1*1 + 3*5/13 + 1*0)/5; m3 has no tasks (0%), m4 weight 0 is ignored, "
     "item f without milestone is excluded and counted.", "analyzeProject",
     P(ms_tasks, "2026-01-12", method="milestone", milestones=ms_list))
case("progress_manual", "progress", "Manual: latest status update wins (by date, then timestamp).",
     "analyzeProject",
     P(basic, "2026-01-12", method="manual",
       updates=[{"date": "2026-01-08", "at": "2026-01-08T10:00:00Z", "progress_pct": 30, "author_id": "u1"},
                {"date": "2026-01-09", "at": "2026-01-09T09:00:00Z", "progress_pct": 45, "author_id": "u1"},
                {"date": "2026-01-09", "at": "2026-01-09T17:00:00Z", "progress_pct": 40, "author_id": "u1"},
                {"date": "2026-01-10", "at": "2026-01-10T09:00:00Z", "progress_pct": None, "author_id": "u1"}]))
case("progress_nothing_estimated", "progress", "No estimates at all: every item counts as 1 point.",
     "analyzeProject",
     P([T("a", "done", None, completed="2026-01-06"), T("b", "todo", None), T("c", "todo", None)], "2026-01-07"))
case("progress_all_zero_points", "progress", "Every item explicitly 0 points: falls back to mean credit per item.",
     "analyzeProject",
     P([T("a", "done", 0, completed="2026-01-06"), T("b", "todo", 0), T("c", "todo", 0), T("d", "todo", 0)],
       "2026-01-07"))
case("progress_scope_added_after_done", "progress",
     "Everything was done, then a task was added: progress drops below 100 and the project is no longer done.",
     "analyzeProject",
     P([T("a", "done", 300, completed="2026-01-06", started="2026-01-05"),
        T("b", "done", 300, completed="2026-01-07", started="2026-01-06"),
        T("c", "todo", 200, created="2026-01-08")], "2026-01-08"))

case("progress_open_zero_point_item", "progress",
     "An open item estimated at 0 points: progress is exactly 1, but work remains, so the display is 99% "
     "(bp 9999) and the project is not done.", "analyzeProject",
     P([T("a", "done", 300, started="2026-01-05", completed="2026-01-06"),
        T("b", "done", 200, started="2026-01-06", completed="2026-01-07"),
        T("c", "todo", 0)], "2026-01-08"))
case("progress_open_parent_subtasks_done", "progress",
     "An open parent whose live subtasks are all done earns full credit (progress 1), but the parent is still "
     "open, so the display is 99% and the project is not done.", "analyzeProject",
     P([T("a", "done", 300, started="2026-01-05", completed="2026-01-06"),
        T("p", "in_review", 500, started="2026-01-06"),
        T("s1", "done", 100, parent="p", started="2026-01-06", completed="2026-01-07"),
        T("s2", "done", 100, parent="p", started="2026-01-07", completed="2026-01-08"),
        T("s3", "cancelled", 100, parent="p")], "2026-01-08"))
case("progress_manual_100_open_item", "progress",
     "Manual check-in of 100% while a work item is still open: the value is exactly 1, the display is 99% "
     "(bp 9999) and the project is not done (spec 1.1).", "analyzeProject",
     P([T("a", "done", 300, started="2026-01-05", completed="2026-01-06"), T("b", "todo", 200)], "2026-01-08",
       method="manual",
       updates=[{"date": "2026-01-07", "at": "2026-01-07T10:00:00Z", "progress_pct": 100, "author_id": "u1"}]))
case("progress_milestone_no_tasks", "progress",
     "Milestone-weighted with no work items: every milestone is empty, so its progress is 1 if done, else 0: "
     "(1*1 + 3*0)/4 = 1/4. Health is unknown (spec 3.3, PROP1).", "analyzeProject",
     P([], "2026-01-08", method="milestone",
       milestones=[{"id": "m1", "name": "Design", "due_date": "2026-01-30", "weight": 1, "status": "done", "order": 1},
                   {"id": "m2", "name": "Build", "due_date": "2026-03-06", "weight": 3, "status": "active", "order": 2}]))
case("progress_manual_100_no_tasks", "progress",
     "Manual check-in of 100% with no work items (the only task is cancelled): no work item is open, so the "
     "display is 100% (spec 1.1, PROP1); health stays unknown, so the dial does not show the done state.",
     "analyzeProject",
     P([T("x", "cancelled", 300)], "2026-01-08", method="manual",
       updates=[{"date": "2026-01-07", "at": "2026-01-07T10:00:00Z", "progress_pct": 100, "author_id": "u1"}]))

# ---------------------------------------------------------------- planned value, EV, SPI, ES
pv_tasks = [T("a", "done", 200, started="2026-01-05", completed="2026-01-09", due="2026-01-09"),
            T("b", "done", 300, started="2026-01-08", completed="2026-01-16", due="2026-01-14"),
            T("c", "in_progress", 300, started="2026-01-19", due="2026-01-21"),
            T("d", "todo", 500, due="2026-02-06"),
            T("e", "todo", 200, due="2026-02-20")]
pv_base = baseline_from(pv_tasks)
case("pv_task_due_dates", "planned_value",
     "PV steps at baseline task due dates; EV with 0/100 rule; SPI, earned schedule, SPI(t), days behind.",
     "analyzeProject", P(pv_tasks, "2026-01-22", baseline=pv_base))
moved = [dict(t) for t in pv_tasks]
moved[2] = {**moved[2], "due_date": "2026-01-30"}
moved[3] = {**moved[3], "due_date": "2026-02-13"}
case("pv_moved_due_dates", "planned_value",
     "Current due dates moved later; planned value still uses the frozen baseline, so numbers equal pv_task_due_dates.",
     "analyzeProject", P(moved, "2026-01-22", baseline=pv_base,
                         events=[{"task_id": "c", "type": "due_date", "from": "2026-01-21", "to": "2026-01-30",
                                  "at": "2026-01-20T09:00:00Z", "date": "2026-01-20", "actor_id": "u1",
                                  "actor_role": "member"}]))
ml_tasks = [T("a", "done", 300, ms="m1", started="2026-01-06", completed="2026-01-14"),
            T("b", "done", 300, ms="m1", started="2026-01-12", completed="2026-01-23"),
            T("c", "in_progress", 300, ms="m2", started="2026-01-26"),
            T("d", "todo", 300, ms="m2"), T("e", "todo", 600, ms="m2")]
ml_ms = [{"id": "m1", "due_date": "2026-01-16"}, {"id": "m2", "due_date": "2026-02-27"}]
case("pv_milestone_linear", "planned_value",
     "No task due dates: each task's planned value accrues linearly over its milestone window "
     "(previous milestone due date, this milestone due date].", "analyzeProject",
     P(ml_tasks, "2026-01-30", baseline=baseline_from(ml_tasks, milestones=ml_ms),
       milestones=[{**m, "name": m["id"], "weight": 1, "status": "active"} for m in ml_ms]))
pl_tasks = [T("a", "done", 400, started="2026-01-05", completed="2026-01-20"), T("b", "todo", 400),
            T("c", "todo", 200)]
case("pv_project_linear", "planned_value",
     "No task or milestone dates: linear from baseline start to target date.", "analyzeProject",
     P(pl_tasks, "2026-02-02", baseline=baseline_from(pl_tasks)))
case("pv_no_dates", "planned_value", "Baseline with no dates and no target: schedule unavailable, no planned tick.",
     "analyzeProject", P(pl_tasks, "2026-02-02", target=None, baseline=baseline_from(pl_tasks, target=None)))
case("pv_zero_planned_value_today", "planned_value",
     "Nothing is due yet: PV(today) = 0, so classic SPI is undefined but SPI(t) is defined.", "analyzeProject",
     P([T("a", "in_progress", 200, started="2026-01-05", due="2026-01-09"), T("x", "todo", 300, due="2026-01-30")], "2026-01-07",
       baseline=baseline_from([T("a", "done", 200, due="2026-01-09"), T("x", "todo", 300, due="2026-01-30")])))
case("schedule_no_baseline", "planned_value", "No baseline: schedule and EV pace unavailable.", "analyzeProject",
     P(pv_tasks, "2026-01-22"))
late_tasks = [T("a", "done", 200, started="2026-01-05", completed="2026-01-16", due="2026-01-09"),
              T("b", "done", 300, started="2026-01-12", completed="2026-02-04", due="2026-01-14"),
              T("c", "done", 300, started="2026-01-19", completed="2026-02-18", due="2026-01-21"),
              T("d", "done", 500, started="2026-02-02", completed="2026-03-13", due="2026-02-06"),
              T("e", "in_progress", 200, started="2026-03-02", due="2026-02-20")]
case("spi_end_of_project_flaw", "planned_value",
     "Past the planned finish with one task left: classic SPI = 0.87 drifts toward 1, SPI(t) shows the real pace.",
     "analyzeProject", P(late_tasks, "2026-03-20", baseline=baseline_from(late_tasks)))
done_late = [dict(t) for t in late_tasks]
done_late[4] = {**done_late[4], "status": "done", "completed_at": "2026-03-24T16:00:00Z", "completed_date": "2026-03-24"}
case("schedule_done_late", "planned_value",
     "Finished late: actual duration is frozen at the last completion; SPI = 1 but SPI(t) < 1.", "analyzeProject",
     P(done_late, "2026-03-31", baseline=baseline_from(done_late)))
desc = [dict(t) for t in pv_tasks]
desc[3] = {**desc[3], "status": "cancelled"}
case("pv_descoped_baseline_task", "planned_value",
     "A baseline task was cancelled: it leaves PV, EV and BAC (descoped), and is reported.", "analyzeProject",
     P(desc, "2026-01-22", baseline=pv_base))
pre = [T("a", "todo", 300, due="2026-01-02"), T("b", "todo", 300, due="2026-01-16")]
case("pv_due_before_start", "planned_value",
     "A baseline task due before the start date is planned at day 0; with nothing earned, ES = 0.", "analyzeProject",
     P(pre, "2026-01-08", baseline=baseline_from(pre)))

# ---------------------------------------------------------------- throughput and cycle time
case("throughput_weekend_holiday", "throughput",
     "Completions on a Saturday and on a holiday count on the previous working day; holiday excluded from the window.",
     "analyzeProject",
     P([T("a", "done", 300, started="2026-01-20", completed="2026-01-24"),
        T("b", "done", 200, started="2026-01-22", completed="2026-01-26"),
        T("c", "done", 100, started="2026-01-27", completed="2026-01-27"),
        T("d", "todo", 300)], "2026-01-28", start="2026-01-19"))
case("cycle_time_reopened", "cycle_time",
     "Re-opened task: cycle time runs from the first start to the final completion. Never-started done item excluded.",
     "analyzeProject",
     P([T("a", "done", 300, started="2026-01-05", completed="2026-01-14"),
        T("b", "done", 300, started="2026-01-07", completed="2026-01-07"),
        T("c", "done", 300, completed="2026-01-12"),
        T("d", "done", 300, started="2026-01-09", completed="2026-01-13")], "2026-01-14",
       events=[{"task_id": "a", "type": "status", "from": "in_progress", "to": "done", "at": "2026-01-08T10:00:00Z",
                "date": "2026-01-08", "actor_id": "u1", "actor_role": "member"},
               {"task_id": "a", "type": "status", "from": "done", "to": "in_progress", "at": "2026-01-09T10:00:00Z",
                "date": "2026-01-09", "actor_id": "u2", "actor_role": "team_lead"},
               {"task_id": "a", "type": "status", "from": "in_progress", "to": "done", "at": "2026-01-14T16:00:00Z",
                "date": "2026-01-14", "actor_id": "u1", "actor_role": "member"}]))
case("throughput_no_history", "throughput", "as_of before the start date: no history window, no forecast.",
     "analyzeProject", P([T("a", "todo", 300, created="2026-01-02"), T("b", "todo", 300, created="2026-01-02")], "2026-01-02"))

# ---------------------------------------------------------------- forecasts
mc1 = generated(24, 18, "2026-02-13", "golden-mc1")
case("mc_basic_fixed_seed", "monte_carlo", "Monte Carlo with 2,000 runs, 30-day history, no scope growth. Correction pinned to the factor (7.6); section 27 covers the learned default.",
     "analyzeProject", P(mc1, "2026-02-13", settings={"mc": {"runs": 2000, "correction": "factor"}}))
case("mc_default_10000_runs", "monte_carlo", "Same project with the default 10,000 runs. Correction pinned to the factor (7.6); section 27 covers the learned default.", "analyzeProject",
     P(mc1, "2026-02-13", settings={"mc": {"correction": "factor"}}))
mc2 = generated(30, 25, "2026-02-27", "golden-mc2", add_after=8)
mc2_base = baseline_from([t for t in mc2 if not t["id"].startswith("a")])
case("mc_scope_growth_default", "monte_carlo",
     "Items created after the baseline date. Default scope_mode 'none': only known remaining scope is simulated. Correction pinned to the factor (7.6); section 27 covers the learned default.",
     "analyzeProject", P(mc2, "2026-02-27", baseline=mc2_base, settings={"mc": {"runs": 2000, "correction": "factor"}}))
case("mc_scope_recent", "monte_carlo",
     "scope_mode 'recent': each simulated day also adds scope drawn from the last 10 working days. Correction pinned to the factor (7.6); section 27 covers the learned default.",
     "analyzeProject", P(mc2, "2026-02-27", baseline=mc2_base,
                         settings={"mc": {"runs": 2000, "scope_mode": "recent", "correction": "factor"}}))
case("mc_uncorrected_factor_1", "monte_carlo", "calibration_factor 1: raw and corrected quantiles are equal. Correction pinned to the factor (7.6); section 27 covers the learned default.",
     "analyzeProject", P(mc1, "2026-02-13", settings={"mc": {"runs": 2000, "calibration_factor": "1/1", "correction": "factor"}}))
mc3 = generated(80, 40, "2026-03-31", "golden-mc3", first_day="2026-01-05")
case("mc_window_60_days", "monte_carlo", "Long history: only the last 60 working days are sampled. Correction pinned to the factor (7.6); section 27 covers the learned default.",
     "analyzeProject", P(mc3, "2026-03-31", target="2026-04-17", settings={"mc": {"runs": 2000, "correction": "factor"}}))
mc4 = generated(6, 30, "2026-02-27", "golden-mc4", add_after=40)
case("mc_not_converging", "monte_carlo",
     "Scope is added faster than work is done: many runs hit the horizon and P85/P95 are null ('beyond horizon').",
     "analyzeProject", P(mc4, "2026-02-27", baseline=baseline_from([t for t in mc4 if not t["id"].startswith("a")]),
       settings={"mc": {"runs": 500, "horizon": 250, "scope_mode": "recent"}}))
mc5 = generated(12, 10, "2026-01-09", "golden-mc5")
case("mc_eligible_by_count", "monte_carlo", "12 items done in 5 working days: eligible by item count. Correction pinned to the factor (7.6); section 27 covers the learned default.",
     "analyzeProject", P(mc5, "2026-01-09", settings={"mc": {"runs": 1000, "correction": "factor"}}))
ew = generated(4, 12, "2026-01-13", "golden-ew")
case("forecast_ewma_fallback", "ewma", "7 working days, 4 items done, no baseline: EWMA rough estimate.",
     "analyzeProject", P(ew, "2026-01-13"))
case("forecast_ev_pace", "ev_pace", "Thin history but a baseline: earned-value pace forecast is primary.",
     "analyzeProject", P(pv_tasks, "2026-01-22", baseline=pv_base, settings={"mc": {"min_history_days": 20}}))
case("forecast_none", "ewma", "No completions and no baseline: no forecast, health unknown.", "analyzeProject",
     P([T("a", "in_progress", 300, started="2026-01-06"), T("b", "todo", 300)], "2026-01-09"))

ewb = ([T("d0", "done", 100, started="2026-01-05", completed="2026-01-05")] +
       [T(f"o{i}", "todo", 300) for i in range(30)])
case("forecast_ewma_beyond_horizon", "ewma",
     "One completion, then 59 idle working days: the EWMA rate decays to about 0.0002 points a day, so the "
     "rough estimate is beyond the 2,000-day horizon: days and date are null and health is off track.", "analyzeProject",
     P(ewb, Calendar(CAL).date_of_index(date(2026, 1, 5), 60).isoformat(), target="2026-06-30",
       settings={"mc": {"min_history_days": 1000, "min_done_items": 100}}))
evb = ([T("a", "in_progress", 1300, started="2026-01-05", due="2026-01-05")] +
       [T(f"a{i}", "done" if i == 0 else "todo", 100, parent="a", started="2026-01-06" if i == 0 else None,
          completed="2026-01-07" if i == 0 else None) for i in range(10)] +
       [T("b", "todo", 100, due="2027-08-02")])
case("forecast_ev_pace_beyond_horizon", "ev_pace",
     "Earned schedule of 1/10 of a day after 20 working days with a 400-day plan: the earned-value pace forecast "
     "(80,000 working days) is beyond the horizon, so days, finish index and date are null.", "analyzeProject",
     P(evb, "2026-02-02", target=None, baseline=baseline_from(evb, target=None)))

# ---------------------------------------------------------------- 27.1 learned finish date (1.6.0)
case("learned_finish_basic", "learned_forecast",
     "Default correction 'learned' (27.1): 24 items done, 18 open. The item-count simulation (seed '|learned') gives "
     "the model its B quantiles; the model's P50/P85/P95 become anchors of a monotone map from raw simulated days, "
     "so each quantile's date is the model's and the histogram and chance by target keep the simulation's shape.",
     "analyzeProject", P(mc1, "2026-02-13", settings={"mc": {"runs": 2000}}))
case("learned_finish_scope_recent", "learned_forecast",
     "Learned correction with scope sampling 'recent': the raw runs include added scope; the map still sends raw "
     "P50/P85/P95 to the model's quantiles.",
     "analyzeProject", P(mc2, "2026-02-27", baseline=mc2_base, settings={"mc": {"runs": 2000, "scope_mode": "recent"}}))
lf_few = generated(4, 12, "2026-02-13", "golden-lf1")
case("learned_finish_too_few_done", "learned_forecast",
     "4 items done (the model needs 5): Monte Carlo is eligible by history days, so the factor 9/8 applies and "
     "correction_note says learned_too_few_done.",
     "analyzeProject", P(lf_few, "2026-02-13", settings={"mc": {"runs": 1000}}))
lf_rem = generated(20, 2, "2026-02-13", "golden-lf2")
case("learned_finish_too_few_remaining", "learned_forecast",
     "2 items open (the model needs 3): the factor 9/8 applies, correction_note learned_too_few_remaining.",
     "analyzeProject", P(lf_rem, "2026-02-13", settings={"mc": {"runs": 1000}}))
lf_idle = generated(12, 10, "2026-01-16", "golden-lf3", first_day="2026-01-05")
case("learned_finish_no_recent", "learned_forecast",
     "Every completion is more than 60 working days before as_of: the points simulation is not eligible either "
     "(no completions in its window), so the forecast falls to the next method.",
     "analyzeProject", P(lf_idle, Calendar(CAL).add(date(2026, 1, 16), 61).isoformat(), target="2026-09-30"))

lf_big = generated(3000, 2000, "2026-02-13", "golden-lf4")
case("learned_finish_clipped", "learned_forecast",
     "1.6.1: a large, fast project (3,000 done in 29 working days, about 100 a day; 2,000 open) is far outside the "
     "releases the model was fitted on (at most 12 a day, 169 open). Its inputs are clipped to the fitted range "
     "(27.1.2), so the dates stay finite; without the clip the linear model put P95 thousands of years out and the "
     "date overflowed.",
     "analyzeProject", P(lf_big, "2026-02-13", settings={"mc": {"runs": 1000}}))

# ---------------------------------------------------------------- health
h_on = generated(25, 10, "2026-02-13", "golden-h1")
case("health_on_track", "health", "P85 on or before target: on track. Correction pinned to the factor (7.6); section 27 covers the learned default.", "analyzeProject",
     P(h_on, "2026-02-13", settings={"mc": {"runs": 1000, "correction": "factor"}}))
h_risk = generated(25, 60, "2026-02-13", "golden-h2")
case("health_at_risk", "health",
     "P85 (22 working days) is 2 days past target; 2 <= 10% of the 49-day planned duration: at risk. Correction pinned to the factor (7.6); section 27 covers the learned default.",
     "analyzeProject", P(mc1, "2026-02-13", target=Calendar(CAL).add(date(2026, 2, 13), 20).isoformat(),
                         settings={"mc": {"runs": 2000, "correction": "factor"}}))
case("health_off_track_mc", "health", "P85 far past target (more than 10% of planned duration): off track. Correction pinned to the factor (7.6); section 27 covers the learned default.",
     "analyzeProject", P(h_risk, "2026-02-13", target="2026-03-20", settings={"mc": {"runs": 1000, "correction": "factor"}}))
case("learned_health_on_track", "learned_forecast",
     "Health from the learned P85 (8.2 reads the primary forecast's P85 as before).",
     "analyzeProject", P(h_on, "2026-02-13", settings={"mc": {"runs": 1000}}))
case("health_off_track_spi", "health", "No Monte Carlo (history too short), SPI(t) < 0.85: off track.",
     "analyzeProject", P(pv_tasks, "2026-01-28", baseline=pv_base, settings={"mc": {"min_history_days": 30}}))
case("health_stale", "health", "No change for 6 working days: stale flag set (default threshold 5).",
     "analyzeProject",
     P([T("a", "done", 300, started="2026-01-05", completed="2026-01-07"), T("b", "todo", 300)], "2026-01-15"))
case("health_thresholds_setting", "health", "Custom thresholds from settings: SPI(t) on-track at 0.70.",
     "analyzeProject", P(pv_tasks, "2026-01-22", baseline=pv_base,
                         settings={"mc": {"min_history_days": 30}, "health": {"spi_on_track": "7/10", "spi_at_risk": "1/2"}}))

# ---------------------------------------------------------------- effort units
case("units_points_basis", "effort_units",
     "Points basis: median task = 3 units; 40-point task capped at 13; unestimated = 3.", "effortUnits",
     {"id": "p1", "tasks": [T("a", pts=100), T("b", pts=200), T("c", pts=200), T("d", pts=500), T("e", pts=4000),
                            T("f", pts=None), T("g", "cancelled", pts=9900)]})
case("units_size_basis", "effort_units", "Size basis with median S: S = 3 units, XL = 12 units.", "effortUnits",
     {"id": "p1", "tasks": [T("a", size="XS"), T("b", size="S"), T("c", size="S"), T("d", size="XL"),
                            T("e", size=None)]})
case("units_none", "effort_units", "No points or sizes: every task 3 units.", "effortUnits",
     {"id": "p1", "tasks": [T("a"), T("b")]})
case("units_zero_median", "effort_units", "Median 0 points: scale by the mean of positive estimates.",
     "effortUnits", {"id": "p1", "tasks": [T("a", pts=0), T("b", pts=0), T("c", pts=0), T("d", pts=200),
                                           T("e", pts=400)]})


# ---------------------------------------------------------------- score
def ev_status(tid, frm, to, at, actor="u1", role="member"):
    return {"task_id": tid, "type": "status", "from": frm, "to": to, "at": at, "date": at[:10],
            "actor_id": actor, "actor_role": role}


def ev_due(tid, frm, to, at, actor, role):
    return {"task_id": tid, "type": "due_date", "from": frm, "to": to, "at": at, "date": at[:10],
            "actor_id": actor, "actor_role": role}


def history_tasks(prefix, n, size, ct_days, seed):
    """Finished reference tasks by other people, for typical cycle time per size class."""
    cal = Calendar(CAL)
    r = Sfc32(seed)
    out = []
    for i in range(n):
        end = cal.date_of_index(date(2026, 1, 5), 10 + r.index(40))
        k = ct_days + r.index(3) - 1
        sd = end
        while cal.index(sd, end) < k:
            sd -= timedelta(days=1)
        out.append(T(f"{prefix}{i}", "done", None, created="2026-01-05", started=sd.isoformat(),
                     completed=end.isoformat(), size=size, assignees=["u9"]))
    return out


score_tasks = (
    [T("s1", "done", None, size="M", started="2026-03-02", completed="2026-03-05", due="2026-03-06", assignees=["u1"]),
     T("s2", "done", None, size="L", started="2026-03-02", completed="2026-03-13", due="2026-03-10", assignees=["u1"]),
     T("s3", "done", None, size="S", started="2026-03-09", completed="2026-03-10", due="2026-03-12",
       assignees=["u1", "u2"]),
     T("s4", "todo", None, size="M", due="2026-03-18", assignees=["u1"]),
     T("s5", "done", None, size="M", started="2026-03-16", completed="2026-03-20", due="2026-03-20", assignees=["u1"]),
     T("s6", "done", None, size="XL", started="2026-03-02", completed="2026-03-25", due="2026-03-27", assignees=["u1"]),
     T("s7", "done", None, size="S", created="2026-03-30", completed="2026-03-30", assignees=["u1"]),
     T("s8", "done", None, size="M", started="2026-03-19", completed="2026-03-24", due="2026-03-23", assignees=["u1"]),
     T("s9", "todo", None, size="M", due="2026-04-10", assignees=["u1"]),
     T("s10", "done", None, size="S", started="2026-02-20", completed="2026-02-27", due="2026-03-03", assignees=["u1"])]
    + history_tasks("hm", 6, "M", 4, "hist-m") + history_tasks("hs", 6, "S", 2, "hist-s")
    + history_tasks("hl", 5, "L", 7, "hist-l"))
score_tasks[6]["created_at"] = "2026-03-30T15:59:30Z"  # closed within a minute of creation
score_events = [
    ev_status("s5", "in_progress", "done", "2026-03-18T12:00:00Z"),
    ev_status("s5", "done", "in_progress", "2026-03-19T09:00:00Z", "u3", "team_lead"),
    ev_status("s5", "in_progress", "done", "2026-03-20T16:00:00Z"),
    ev_status("s7", "todo", "done", "2026-03-30T16:00:00Z"),
    ev_due("s2", "2026-03-06", "2026-03-10", "2026-03-04T09:00:00Z", "u3", "team_lead"),   # lead, before due: counts
    ev_due("s8", "2026-03-23", "2026-03-27", "2026-03-20T09:00:00Z", "u1", "member"),      # member: ignored
    ev_due("s6", "2026-03-20", "2026-03-27", "2026-03-23T09:00:00Z", "u3", "team_lead"),   # lead, after due passed: ignored
]
score_tasks = [({**t, "due_date": "2026-03-27"} if t["id"] == "s8" else t) for t in score_tasks]
score_input = {
    "schema": "reckon.score.v1", "person_id": "u1",
    "period": {"start": "2026-03-01", "end": "2026-03-31"},
    "as_of": "2026-03-31", "as_of_at": "2026-03-31T09:00:00Z", "calendar": CAL,
    "projects": [{"id": "p1", "owner_id": "u3", "tasks": score_tasks, "events": score_events}],
    "collaboration": {"reviews_for_others": 2, "blockers_cleared_for_others": 1, "checkins_expected": 4,
                      "checkins_on_time": 3},
}
case("score_components", "score",
     "All five components: lead-moved due date counts, member-moved and after-due moves don't, re-opened task "
     "fails quality, a task closed within a minute waits 24 h, shared task split between two assignees.",
     "scorePerson", score_input)
case("score_after_24h", "score", "Same, a day later: the quick-closed task now earns its units.", "scorePerson",
     {**score_input, "as_of": "2026-04-01", "as_of_at": "2026-04-01T09:00:00Z"})
case("score_thin_data", "score", "Fewer than 5 tasks counted: confidence low.", "scorePerson",
     {**score_input, "projects": [{"id": "p1", "owner_id": "u3", "tasks": score_tasks[:3], "events": []}]})
case("score_no_tasks", "score", "No tasks in the period: only collaboration is scored; weights renormalise.",
     "scorePerson", {**score_input, "projects": [{"id": "p1", "owner_id": "u3", "tasks": [], "events": []}],
                     "collaboration": {"reviews_for_others": 1}})
case("score_custom_weights", "score", "Workspace weights 50/20/10/10/10.", "scorePerson",
     {**score_input, "weights": {"delivery": 50, "reliability": 20, "estimate_accuracy": 10, "quality": 10,
                                 "collaboration": 10}})

# 1.8.0 (11.2): a missing source is no data, not zero; coverage says how much of the weight had data.
case("score_no_collaboration_source", "score",
     "No collaboration source given: collaboration is null (not 0) and the other four renormalise; coverage 90/100.",
     "scorePerson", {k: v for k, v in score_input.items() if k != "collaboration"})
case("score_collaboration_unavailable", "score",
     "Collaboration marked unavailable for the workspace: null, same as no source, whatever the counts say.",
     "scorePerson", {**score_input, "collaboration": {**score_input["collaboration"], "available": False}})
case("score_low_coverage", "score",
     "No tasks and no collaboration source: every component null, score null, coverage 0, confidence low.",
     "scorePerson", {**{k: v for k, v in score_input.items() if k != "collaboration"},
                     "projects": [{"id": "p1", "owner_id": "u3", "tasks": [], "events": []}]})


# ---------------------------------------------------------------- score: a period still in progress (11.1)
def state_on(t, **kw):
    return {**t, **kw}


mid_march = "2026-03-20"
mid_tasks = []
for t in score_tasks:
    if t["id"] == "s7":
        continue  # created 30 Mar: does not exist yet
    if t["id"] == "s6":
        t = state_on(t, status="in_progress", completed_at=None, completed_date=None, due_date="2026-03-20")
    if t["id"] == "s8":
        t = state_on(t, status="in_progress", completed_at=None, completed_date=None)
    mid_tasks.append(t)
case("score_in_progress_mid_month", "score",
     "The score_components month read on Fri 20 Mar: tasks due before today count, s6 (due today) and s8 (due "
     "23 Mar) are in flight and not penalised, the help target is scaled to 20/31 of the month.",
     "scorePerson",
     {**score_input, "as_of": mid_march, "as_of_at": f"{mid_march}T18:00:00Z",
      "projects": [{"id": "p1", "owner_id": "u3", "tasks": mid_tasks,
                    "events": [e for e in score_events if e["date"] <= mid_march]}],
      "collaboration": {"reviews_for_others": 2, "blockers_cleared_for_others": 1, "checkins_expected": 2,
                        "checkins_on_time": 2}})

demo_tasks = [
    T("d1", "done", None, size="M", started="2026-10-13", completed="2026-10-19", due="2026-10-19", assignees=["u1"]),
    T("d2", "done", None, size="S", started="2026-10-16", completed="2026-10-20", due="2026-10-21", assignees=["u1"]),
    T("d3", "done", None, size="M", started="2026-10-22", completed="2026-10-28", due="2026-10-31", assignees=["u1"]),
    T("d4", "done", None, size="XS", started="2026-10-29", completed="2026-11-02", due="2026-11-07", assignees=["u1"]),
    T("d5", "done", None, size="L", started="2026-10-28", completed="2026-11-09", due="2026-11-13", assignees=["u1"]),
    T("d6", "done", None, size="L", started="2026-11-05", completed="2026-11-19", due="2026-11-16", assignees=["u1"]),
    T("a1", "in_progress", None, size="M", started="2026-12-01", due="2026-12-10", assignees=["u1"]),
    T("a2", "in_review", None, size="S", started="2026-12-03", due="2026-12-11", assignees=["u1"]),
    T("a3", "todo", None, size="L", due="2026-12-14", assignees=["u1"]),
    T("a4", "todo", None, size="XS", due="2026-12-14", assignees=["u1"]),
    T("a5", "backlog", None, due="2026-12-29", assignees=["u1"]),
    T("a6", "backlog", None, due="2026-12-31", assignees=["u1"]),
    T("b1", "done", None, size="M", started="2026-12-01", completed="2026-12-04", due="2026-12-04", assignees=["u2"]),
]
demo_input = {
    "schema": "reckon.score.v1", "person_id": "u1",
    "period": {"start": "2026-12-01", "end": "2026-12-31"},
    "as_of": "2026-12-11", "as_of_at": "2026-12-11T09:00:00Z", "calendar": CAL,
    "projects": [{"id": "p1", "owner_id": "u3", "tasks": demo_tasks, "events": []}],
    "collaboration": {"reviews_for_others": 0, "blockers_cleared_for_others": 0, "checkins_expected": 4,
                      "checkins_on_time": 3},
}
case("score_in_progress_too_early", "score",
     "Demo-like 11 Dec: one task due so far and one day overdue, five in flight, nothing finished. The arithmetic "
     "gives 5, but with fewer than 5 tasks counted in a period still in progress the headline is too_early.",
     "scorePerson", demo_input)

last_day = [
    T("y", "done", None, size="M", started="2026-02-09", completed="2026-02-10", due="2026-02-12", assignees=["u1"]),
    T("x", "in_progress", None, size="M", started="2026-02-23", due="2026-02-27", assignees=["u1"]),
]
last_day_input = {
    "schema": "reckon.score.v1", "person_id": "u1", "period": {"start": "2026-02-01", "end": "2026-02-27"},
    "as_of": "2026-02-26", "as_of_at": "2026-02-26T15:00:00Z", "calendar": CAL,
    "projects": [{"id": "p1", "owner_id": "u3", "tasks": last_day, "events": []}],
}
case("score_due_last_day_in_flight", "score",
     "Range 1-27 Feb read on the 26th: x is due on the 27th, so it is in flight.", "scorePerson", last_day_input)
case("score_due_last_day_closed", "score",
     "Same range read on its last day (the 27th): the period counts as closed, so x, due that day and open, is "
     "not_finished_by_due. Equals the result on any later day with nothing changed.", "scorePerson",
     {**last_day_input, "as_of": "2026-02-27", "as_of_at": "2026-02-27T15:00:00Z"})


def person(pid, n, deliv, rel, ea, q, col, cu=None):
    """cu = (A, D, T, ON, Q) unit sums in hundredths, consistent with the components (11)."""
    p = {"id": pid, "tasks_counted": n, "components": {"delivery": deliv, "reliability": rel,
                                                       "estimate_accuracy": ea, "quality": q, "collaboration": col}}
    if cu is not None:
        a, dl, t, on, qk = cu
        p["rates"] = {"delivery": {"num_cu": dl, "den_cu": a}, "reliability": {"num_cu": on, "den_cu": t},
                      "quality": {"num_cu": qk, "den_cu": dl}}
    return p


lb_people = [person("u1", 8, "90/1", "80/1", "70/1", "100/1", "50/1", (3000, 2700, 2500, 2000, 2700)),
             person("u2", 6, "90/1", "60/1", None, "100/1", "75/1", (2000, 1800, 1500, 900, 1800)),
             person("u3", 12, "100/1", "100/1", "60/1", "80/1", "25/1", (4000, 4000, 3500, 3500, 3200)),
             person("u4", 5, "70/1", "80/1", "70/1", "100/1", "100/1", (1000, 700, 1000, 800, 700)),
             person("u5", 9, "60/1", "40/1", "50/1", "90/1", "50/1", (3000, 1800, 2500, 1000, 1620)),
             person("u6", 7, "90/1", "80/1", "70/1", "100/1", "50/1", (1000, 900, 1000, 800, 900)),
             person("u7", 3, "100/1", "100/1", "100/1", "100/1", "100/1", (500, 500, 500, 500, 500))]
case("leaderboard_mid_rank", "percentile",
     "Mid-rank percentiles per component after beta-binomial shrinkage of delivery, reliability and quality "
     "toward the team rate (12.1); u1 and u6 have identical raw components but u6 has a third of the units, so "
     "the tie of 1.2 is broken; u7 has too few tasks.",
     "leaderboard", {"schema": "reckon.leaderboard.v1", "people": lb_people})
case("leaderboard_no_shrinkage", "percentile",
     "The 1.2 leaderboard (no shrinkage): raw components, u1 and u6 tie at rank 2.",
     "leaderboard", {"schema": "reckon.leaderboard.v1", "people": lb_people, "shrinkage": False})
case("leaderboard_rates_missing", "percentile",
     "Inputs without unit rates (as before 1.3): shrinkage is not applied and the result equals no shrinkage.",
     "leaderboard", {"schema": "reckon.leaderboard.v1",
                     "people": [{k: v for k, v in p.items() if k != "rates"} for p in lb_people]})
case("leaderboard_hidden_small", "percentile",
     "Fewer than 5 eligible people: computed but not visible; the prior strength stays at its floor of 3 units.",
     "leaderboard", {"schema": "reckon.leaderboard.v1", "people": lb_people[:3]})
case("leaderboard_single", "percentile", "One eligible person has percentile 50.", "leaderboard",
     {"schema": "reckon.leaderboard.v1", "people": lb_people[:1], "min_people": 1})


def fc(pid, made, p85, actual):
    cal = Calendar(CAL)
    m, a, q = date.fromisoformat(made), None if actual is None else date.fromisoformat(actual), date.fromisoformat(p85)
    return {"project_id": pid, "made_on": made, "p85_date": p85, "actual_finish": actual,
            "p85_days_raw": max(1, (cal.between(m, q) * 8) // 9),
            "actual_days": None if a is None else cal.between(m, a)}


cal_fc = []
r = Sfc32("golden-calibration")
for j in range(6):
    finish = date(2026, 3, 2) + timedelta(days=7 * j)
    for w in range(5):
        made = date(2026, 1, 5) + timedelta(days=7 * w + j)
        slack = r.index(30) - 6
        cal_fc.append(fc(f"p{j}", made.isoformat(), (finish + timedelta(days=slack)).isoformat(), finish.isoformat()))
        cal_fc.append(fc(f"p{j}", (made + timedelta(days=1)).isoformat(), finish.isoformat(), finish.isoformat()))
cal_fc.append(fc("p9", "2026-02-02", "2026-03-01", None))
case("calibration_display", "calibration",
     "One forecast per project per ISO week, unresolved ignored; shown when N >= 20 across >= 3 projects.",
     "calibration", {"schema": "reckon.calibration.v1", "forecasts": cal_fc, "factor_min_forecasts": 40})
case("calibration_workspace_factor", "calibration",
     "With >= 30 resolved forecasts from >= 5 projects the workspace's own conformal factor replaces 9/8.",
     "calibration", {"schema": "reckon.calibration.v1", "forecasts": cal_fc, "factor_min_forecasts": 30})
case("calibration_hidden", "calibration", "Too few resolved forecasts: not shown.", "calibration",
     {"schema": "reckon.calibration.v1", "forecasts": cal_fc[:8]})

# ---------------------------------------------------------------- load (section 17)
def L(person, *projects):
    return {"schema": "reckon.load.v1", "person_id": person, "projects": list(projects)}


LOAD_ASOF = "2026-03-13"  # Friday; 48 working days since START, so W = 30 (window 2026-01-30 .. 2026-03-13)
# The section 17 example: open 5 pt (alone) + 3 pt shared with u2 -> 650; 15 points done in the window -> 1500.
load_a = [T("o1", "todo", 500, assignees=["u1"]), T("o2", "in_progress", 300, started="2026-03-09", assignees=["u1", "u2"]),
          T("d1", "done", 300, started="2026-02-12", completed="2026-02-16", assignees=["u1"]),
          T("d2", "done", 300, started="2026-02-20", completed="2026-02-24", assignees=["u1"]),
          T("d3", "done", 300, started="2026-03-02", completed="2026-03-03", assignees=["u1"]),
          T("d4", "done", 300, started="2026-03-05", completed="2026-03-09", assignees=["u1"]),
          T("d5", "done", 300, started="2026-03-10", completed="2026-03-12", assignees=["u1"]),
          T("d_old", "done", 800, started="2026-01-12", completed="2026-01-15", assignees=["u1"]),
          T("x1", "todo", 800, assignees=["u2"])]
# u1 in p2: open 2 pt, 10 points done in the window -> 30 x 200 / 1000 = 6 working days.
load_b = [T("q1", "todo", 200, assignees=["u1"]),
          T("q2", "done", 500, started="2026-02-02", completed="2026-02-05", assignees=["u1"]),
          T("q3", "done", 500, started="2026-03-09", completed="2026-03-11", assignees=["u1"])]
# u1 in p3: open work, nothing finished in the window (the one completion is before it).
load_c = [T("r1", "todo", 300, assignees=["u1"]), T("r2", "blocked", 500, assignees=["u1"]),
          T("r3", "done", 300, started="2026-01-07", completed="2026-01-09", assignees=["u1"])]
case("load_spec_example", "load",
     "Section 17 example in one project: open 5 + 3/2 points, 15 points done in the last 30 working days -> "
     "30 x 650 / 1500 = 13 working days; the workspace load of a one-project person equals the project load.",
     "personLoad", L("u1", P(load_a, LOAD_ASOF, pid="p1")))
case("load_max_not_sum", "load",
     "Two projects, 13 and 6 working days at the person's recent pace and mix: the workspace load is the "
     "larger (13), never the sum, because the pace in each project was measured while working on both.",
     "personLoad", L("u1", P(load_b, LOAD_ASOF, pid="p2"), P(load_a, LOAD_ASOF, pid="p1")))
case("load_unpaced_project", "load",
     "A third project has open work but no completions in its window: it is counted as unpaced and named in "
     "the text; it never makes the load infinite and never lowers it.",
     "personLoad", L("u1", P(load_a, LOAD_ASOF, pid="p1"), P(load_b, LOAD_ASOF, pid="p2"), P(load_c, LOAD_ASOF, pid="p3")))
case("load_all_unpaced", "load",
     "Open work only in projects without recent completions: load null, 'No completions in the last 30 working days'.",
     "personLoad", L("u1", P(load_c, LOAD_ASOF, pid="p3")))
case("load_no_open_work", "load",
     "Nothing open anywhere (u3 has no items; u2's only own item is done): load 0, 'No open work'.",
     "personLoad", L("u3", P(load_a, LOAD_ASOF, pid="p1"), P(load_b, LOAD_ASOF, pid="p2")))
case("load_less_than_one_day", "load",
     "Open 1/3 point (shared three ways), 20 points done in the window: 30 x (100/3) / 2000 = 1/2, half to even 0, "
     "shown as less than one working day.",
     "personLoad", L("u1", P([T("s1", "todo", 100, assignees=["u1", "u2", "u3"]),
                              T("s2", "done", 2000, started="2026-03-02", completed="2026-03-10", assignees=["u1"])],
                             LOAD_ASOF, pid="p4")))
case("load_short_window_and_rules", "load",
     "Project started 9 working days ago: W = 9. A Saturday completion counts on Friday and a holiday one on the day "
     "before; open subtasks, cancelled items and unassigned items do not count; an unestimated item takes the median "
     "(4 points); the completion before the window does not count. 9 x 700 / 600 = 21/2, half to even 10.",
     "personLoad", L("u1", P([T("w1", "done", 200, started="2026-02-24", completed="2026-02-28", assignees=["u1"]),
                              T("w2", "done", 400, started="2026-03-02", completed="2026-03-04", assignees=["u1"]),
                              T("w3", "done", 600, started="2026-02-16", completed="2026-02-20", assignees=["u1"]),
                              T("w4", "todo", None, assignees=["u1"]),
                              T("w5", "in_progress", 300, started="2026-03-02", assignees=["u1"]),
                              T("w5a", "todo", 800, parent="w5", assignees=["u1"]),
                              T("w6", "cancelled", 800, assignees=["u1"]),
                              T("w7", "todo", 500)],
                             "2026-03-06", start="2026-02-23", pid="p5")))
case("load_tie_half_even", "load",
     "Two projects tie at 5/2 working days (given out of id order): the smaller project id binds; 5/2 rounds half "
     "to even to 2.",
     "personLoad", L("u1",
                     P([T("t1", "todo", 250, assignees=["u1"]),
                        T("t2", "done", 3000, started="2026-03-02", completed="2026-03-06", assignees=["u1"])],
                       LOAD_ASOF, pid="pz"),
                     P([T("t1", "todo", 500, assignees=["u1"]),
                        T("t2", "done", 6000, started="2026-03-02", completed="2026-03-06", assignees=["u1"])],
                       LOAD_ASOF, pid="pa")))
case("load_before_start", "load",
     "as_of before the project start: no history (W = 0), so open work there has no pace (null).",
     "personLoad", L("u1", P([T("b1", "todo", 300, created="2026-01-02", assignees=["u1"])], "2026-01-02", start="2026-01-05", pid="p6")))

# ================================================================ M4 (sections 18-20)
_cal = Calendar(CAL)


def ct_task(id, size, start, ct, assignees=None, status="done", due=None, pts=None):
    """A finished work item started on `start` whose cycle time (6) is `ct` working days."""
    c = _cal.date_of_index(date.fromisoformat(start), ct).isoformat()
    return T(id, status, pts, size=size, started=start, completed=c, assignees=assignees, due=due)


def wd_back(day, k):
    """The working day k working days back from `day` inclusive: index(result, day) = k."""
    x = date.fromisoformat(day)
    n = 0
    while True:
        if _cal.is_wd(x):
            n += 1
            if n == k:
                return x.isoformat()
        x -= timedelta(days=1)


# ---------------------------------------------------------------- 18.1 score interval
case("score_interval_components", "score_interval",
     "80% Bayesian-bootstrap interval for the score_components month: 2,000 Dirichlet(1,...,1) task weights drawn "
     "as uniform spacings from the seeded stream; the score itself (69) is unchanged.",
     "scoreInterval", score_input)
case("score_interval_mid_month", "score_interval",
     "In-progress month with six counted tasks: the interval is shown with the 'so far' score.",
     "scoreInterval", CASES[[c["id"] for c in CASES].index("score_in_progress_mid_month")]["input"])
case("score_interval_too_few", "score_interval",
     "Fewer than 5 counted tasks: no interval (the score is already 'rough signal' or too_early).",
     "scoreInterval", {**score_input, "projects": [{"id": "p1", "owner_id": "u3", "tasks": score_tasks[:3],
                                                    "events": []}]})
case("score_interval_200_draws", "score_interval",
     "Same month with draws = 200 (an input option, used by the cross-check): a different, shorter stream.",
     "scoreInterval", {**score_input, "draws": 200})

# ---------------------------------------------------------------- 18.3 estimation bias
BIAS_ASOF = "2026-03-31"
bias_ref = [ct_task(f"r{i}", "M", "2026-02-02", 4, ["u2"]) for i in range(9)]
bias_u1 = [ct_task(f"b{k}", "M", "2026-03-09", k, ["u1"]) for k in (4, 5, 6, 7, 8)]
bias_in = {"schema": "reckon.person_tasks.v1", "as_of": BIAS_ASOF, "calendar": CAL, "subject": {"person_id": "u1"},
           "projects": [{"id": "p1", "tasks": bias_ref + bias_u1, "events": []}]}
case("bias_odd", "estimation_bias",
     "Typical M = 4 days (median of 14 finished M tasks); u1's five tasks took 4-8 days: ratios 1, 5/4, 3/2, 7/4, 2, "
     "median 3/2 -> '1.5x the typical time'.", "estimationBias", bias_in)
case("bias_even", "estimation_bias",
     "A sixth task of 10 days: the two middle ratios are 3/2 and 7/4, factor = sqrt(21/8) = 1.620 -> '1.6x'.",
     "estimationBias", {**bias_in, "projects": [{"id": "p1", "tasks": bias_ref + bias_u1 +
                                                 [ct_task("b10", "M", "2026-03-09", 10, ["u1"])], "events": []}]})
case("bias_project_faster", "estimation_bias",
     "Project subject: all 14 finished M tasks (9 at the typical 4 days, 5 at 4-8 days); the median ratio is 1 "
     "-> 'about the typical time'.", "estimationBias",
     {**bias_in, "subject": {"project_id": "p1"}})
case("bias_not_enough", "estimation_bias", "Four tasks with a typical value: not enough (5 needed).",
     "estimationBias", {**bias_in, "projects": [{"id": "p1", "tasks": bias_ref + bias_u1[:4], "events": []}]})

# ---------------------------------------------------------------- 18.4 flow efficiency
def flow_task(id, start, completed):
    return T(id, "done", None, size="M", started=start, completed=completed, assignees=["u1"])


flow_tasks = [flow_task("f1", "2026-03-09", "2026-03-12"), flow_task("f2", "2026-03-09", "2026-03-13"),
              flow_task("f3", "2026-03-16", "2026-03-17"), flow_task("f4", "2026-03-16", "2026-03-16"),
              flow_task("f5", "2026-03-16", "2026-03-23"), flow_task("f6", "2026-03-16", "2026-03-18")]
flow_events = [
    ev_status("f1", "todo", "in_progress", "2026-03-09T09:00:00Z"),
    ev_status("f1", "in_progress", "in_review", "2026-03-11T15:00:00Z"),
    ev_status("f1", "in_review", "done", "2026-03-12T11:00:00Z"),
    ev_status("f2", "todo", "in_progress", "2026-03-09T09:00:00Z"),
    ev_status("f2", "in_progress", "blocked", "2026-03-10T10:00:00Z"),
    ev_status("f2", "blocked", "in_progress", "2026-03-12T10:00:00Z"),
    ev_status("f2", "in_progress", "done", "2026-03-13T16:00:00Z"),
    ev_status("f3", "todo", "in_progress", "2026-03-16T09:00:00Z"),
    ev_status("f3", "in_progress", "done", "2026-03-17T16:00:00Z"),
    ev_status("f4", "todo", "in_progress", "2026-03-16T09:00:00Z"),
    ev_status("f4", "in_progress", "done", "2026-03-16T16:00:00Z"),
    ev_status("f5", "todo", "in_progress", "2026-03-16T09:00:00Z"),
    ev_status("f5", "in_progress", "done", "2026-03-18T16:00:00Z"),
    ev_status("f5", "done", "in_progress", "2026-03-19T09:00:00Z", "u3", "team_lead"),
    ev_status("f5", "in_progress", "in_review", "2026-03-20T12:00:00Z"),
    ev_status("f5", "in_review", "done", "2026-03-23T10:00:00Z"),
]
flow_in = {"schema": "reckon.person_tasks.v1", "as_of": "2026-03-31", "calendar": CAL,
           "subject": {"person_id": "u1"}, "projects": [{"id": "p1", "tasks": flow_tasks, "events": flow_events}]}
case("flow_efficiency_basic", "flow_efficiency",
     "Five tasks with status history (f6 has none and is excluded): 18 working days in cycle, 11 in progress, "
     "2 blocked, 4 in review, 1 sitting done before a re-open -> 11/18 = 61%.", "flowEfficiency", flow_in)
case("flow_efficiency_project", "flow_efficiency", "Same tasks, project subject.", "flowEfficiency",
     {**flow_in, "subject": {"project_id": "p1"}})
case("flow_efficiency_not_enough", "flow_efficiency", "Window of 10 days keeps 3 tasks: not enough.",
     "flowEfficiency", {**flow_in, "window_days": 10})

# ---------------------------------------------------------------- 18.5 score control chart
def months(vals, start_year=2026, start_month=1):
    out = []
    y, m = start_year, start_month
    for v in vals:
        out.append({"period": f"{y:04d}-{m:02d}", "value": v})
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


case("xmr_real_change_up", "control_chart",
     "Baseline 60, 64, 58, 62, 61, 63: centre 184/3, mean moving range 17/5, limits 52.3-70.4; the latest month, "
     "80, is above the upper limit (rule 1).", "scoreControlChart",
     {"schema": "reckon.xmr.v1", "points": months(["60/1", "64/1", "58/1", "62/1", "61/1", "63/1", "80/1"])})
case("xmr_normal", "control_chart", "Same baseline, latest 66: within the limits.", "scoreControlChart",
     {"schema": "reckon.xmr.v1", "points": months(["60/1", "64/1", "58/1", "62/1", "61/1", "63/1", "66/1"])})
case("xmr_rule_4", "control_chart",
     "Eight months in a row below the centre line without any beyond the limits (rule 4); a month with no score "
     "is skipped.", "scoreControlChart",
     {"schema": "reckon.xmr.v1", "points": months(["80/1", "84/1", "79/1", "83/1", None, "70/1", "74/1", "71/1",
                                                  "75/1", "72/1", "76/1", "73/1", "74/1"])})
case("xmr_not_enough", "control_chart", "Five months: not enough history.", "scoreControlChart",
     {"schema": "reckon.xmr.v1", "points": months(["60/1", "64/1", "58/1", "62/1", "61/1"])})

# ---------------------------------------------------------------- 18.6 throughput per active day
case("person_throughput_low", "person_throughput",
     "score_components month: 23 delivered units; u1 changed a status on 18, 20 and 30 Mar -> 23/3 = 7.7 units "
     "per active day, low confidence (fewer than 5 active days).", "personThroughput", score_input)
tp_events = score_events + [
    ev_status("s1", "todo", "in_progress", "2026-03-02T09:00:00Z"), ev_status("s2", "todo", "in_progress", "2026-03-02T09:30:00Z"),
    ev_status("s6", "todo", "in_progress", "2026-03-02T10:00:00Z"), ev_status("s1", "in_progress", "done", "2026-03-05T16:00:00Z"),
    ev_status("s3", "todo", "in_progress", "2026-03-09T09:00:00Z"), ev_status("s3", "in_progress", "done", "2026-03-10T16:00:00Z"),
    ev_status("s4", "todo", "todo", "2026-03-11T09:00:00Z"), ev_status("s2", "in_progress", "done", "2026-03-13T16:00:00Z"),
    ev_status("s2", "in_progress", "in_review", "2026-03-14T10:00:00Z"), ev_status("s5", "todo", "in_progress", "2026-03-16T09:00:00Z"),
    ev_status("s8", "todo", "in_progress", "2026-03-19T09:00:00Z"), ev_status("s8", "in_progress", "done", "2026-03-24T16:00:00Z"),
    ev_status("s6", "in_progress", "done", "2026-03-25T16:00:00Z"), ev_status("s9", "todo", "in_progress", "2026-04-02T09:00:00Z")]
case("person_throughput_trend", "person_throughput",
     "Same month with u1's status changes on 12 working days (a no-op change on 11 Mar does not count, a Saturday "
     "change counts on Friday, April is outside the period): 23/12 = 1.9 units per active day.", "personThroughput",
     {**score_input, "projects": [{"id": "p1", "owner_id": "u3", "tasks": score_tasks,
                                   "events": sorted(tp_events, key=lambda e: e["at"])}]})

# ---------------------------------------------------------------- 19.1 / 19.2 task chance and ageing
RISK_ASOF = "2026-03-13"  # Friday
risk_done = [ct_task(f"c{i}", "M", "2026-02-02", k) for i, k in enumerate([2, 3, 3, 4, 4, 5, 5, 6, 8, 10])]
risk_open = [
    T("target", "in_progress", None, size="M", started="2026-03-10", due="2026-03-17"),     # age 4, 2 days left
    T("x7", "blocked", None, size="M", started=wd_back(RISK_ASOF, 7)),                      # age 7, no due date
    T("late", "in_progress", None, size="M", started="2026-03-11", due="2026-03-12"),       # overdue
    T("now", "in_review", None, size="M", started="2026-03-12", due="2026-03-14"),          # due Saturday: due now
    T("small", "in_progress", None, size="S", started=wd_back(RISK_ASOF, 9), due="2026-03-20"),
    T("large", "in_progress", None, size="L", started="2026-03-09", due="2026-03-27"),
    T("queued", "todo", None, size="M", due="2026-03-20"),                                  # not started: not listed
]
risk_p1 = P(risk_done + [ct_task("s_a", "S", "2026-02-02", 2), ct_task("s_b", "S", "2026-02-09", 3),
                         ct_task("l_a", "L", "2026-02-02", 6)] + risk_open, RISK_ASOF, pid="p1")
# p2: nine finished S tasks in the last 180 days; eleven older M tasks keep the project's median task at M (10.2)
risk_p2 = P([ct_task(f"w{i}", "S", "2026-02-02", 1 + i % 4) for i in range(9)] +
            [ct_task("wl", "L", "2026-02-16", 7)] + [ct_task(f"wm{i}", "M", "2025-08-03", 3) for i in range(11)],
            RISK_ASOF, pid="p2")
risk_in = {"schema": "reckon.task_risk.v1", "project_id": "p1", "projects": [risk_p1, risk_p2]}
case("task_chance_km", "task_chance",
     "Kaplan-Meier on the project's 10 finished M tasks (2,3,3,4,4,5,5,6,8,10 days) and open M tasks censored at "
     "their ages: 'target' (age 4, due in 2 working days) has P(T <= 6 | T > 4) = 1 - (4/6)(3/4) = 1/2, Greenwood "
     "variance 1/24, interval 10%-90%. Also overdue, due now, no due date, an S task older than every S task in "
     "the workspace pool, and an L task without enough history.", "taskChance", risk_in)
case("task_chance_workspace_only", "task_chance",
     "The project alone (no second project): S has 2 finished tasks, so the S task has not enough history.",
     "taskChance", {**risk_in, "projects": [risk_p1]})
ageing_p1 = P(risk_p1["tasks"] + [T("old", "in_progress", None, size="M", started=wd_back(RISK_ASOF, 9),
                                    due="2026-04-03")], RISK_ASOF, pid="p1",
              settings={"mc": {"correction": "factor"}})
case("ageing_wip", "ageing",
     "Ageing chart: M P50 = 4, P85 = 8 working days (type 1 over 10 finished tasks); 'old' (age 9) is above P85, "
     "x7 (age 7) between P50 and P85; the S task uses the workspace pool; L has fewer than 5 anywhere. Correction pinned to the size-class sample; section 27 covers the learned default.",
     "ageingWip", {**risk_in, "projects": [ageing_p1, risk_p2]})

# ---------------------------------------------------------------- 27.2 learned task duration (1.6.0)
case("learned_ageing", "learned_ageing",
     "Default correction 'learned' (27.2): each started task's P50/P85 come from the duration model, so every "
     "started task has a band (even the L task with no size-class history).",
     "ageingWip", {**risk_in, "projects": [P(ageing_p1["tasks"], RISK_ASOF, pid="p1"), risk_p2]})


def LT(id, status, started, completed=None, title=None, assignee=None, pts=300, est=None, due=None, created="2026-01-05"):
    t = T(id, status, pts, created=created, started=started, completed=completed, due=due,
          assignees=[assignee] if assignee else None)
    t.update(title=title, estimate_hours_c=est)
    return t


la_done = [LT(f"d{i}", "done", wd_back(RISK_ASOF, 40 - 3 * i), wd_back(RISK_ASOF, 38 - 3 * i - i % 3),
              title="Fix the import of large files" if i % 2 else "Add export", assignee="u1" if i % 2 else "u2")
           for i in range(12)]
la_open = [LT("a_full", "in_progress", wd_back(RISK_ASOF, 6), title="Rework the billing page layout and tests",
              assignee="u1", est=1600, due="2026-03-20", created="2026-02-02"),
           LT("b_bare", "in_progress", wd_back(RISK_ASOF, 2), pts=None),
           LT("c_old", "in_review", wd_back(RISK_ASOF, 30), title="Migrate", assignee="u2", due="2026-02-20")]
la_events = [{"task_id": "a_full", "type": "assignee", "from": None, "to": "u1", "at": "2026-02-09T09:00:00Z",
              "date": "2026-02-09"}]
case("learned_ageing_inputs", "learned_ageing",
     "27.2 inputs: a_full has an estimate, a due date, a title, an assignee with history and a first assignment "
     "event; b_bare has no points, title or assignee (missing inputs sit at the training mean); c_old has a due "
     "date already passed (slack clipped) and an age above its P85.",
     "ageingWip", {"schema": "reckon.task_risk.v1", "project_id": "p1",
                   "projects": [P(la_done + la_open, RISK_ASOF, events=la_events, pid="p1")]})

# ---------------------------------------------------------------- 27.2.4 track-record switch (1.7.0)
# A team whose tasks all close the day they start: the size-class sample has been right, the learned model (floor of
# 2 days) has not, so the sample takes over.
tr_done = [LT(f"q{i}", "done", wd_back(RISK_ASOF, 30 - i), wd_back(RISK_ASOF, 30 - i), title="Post the daily update",
              assignee="u1" if i % 2 else "u2") for i in range(24)]
tr_open = [LT("o1", "in_progress", wd_back(RISK_ASOF, 1), title="Post the daily update", assignee="u1"),
           LT("o2", "in_review", wd_back(RISK_ASOF, 4), title="Write the client brief", assignee="u2")]
case("learned_ageing_track_record", "learned_ageing",
     "27.2.4: 24 tasks, each finished the day it started (1 working day). On the 19 that had a size-class sample on "
     "their start day (the first 5 had none) the sample's P50 "
     "was exact and the learned P50 was not, so track_record.switched is true and the open tasks use the project's "
     "own sample (source 'project'): o2, open 4 working days, is ageing.",
     "ageingWip", {"schema": "reckon.task_risk.v1", "project_id": "p1",
                   "projects": [P(tr_done + tr_open, RISK_ASOF, pid="p1")]})
tr_mixed = [LT(f"r{i}", "done", wd_back(RISK_ASOF, 60 - 2 * i), wd_back(RISK_ASOF, 60 - 2 * i - (i * 7) % 11 + 0),
               title="Fix the import of large files", assignee="u1") for i in range(24)]
tr_mixed = [t for t in tr_mixed if t["completed_date"] >= t["started_date"]]
case("learned_ageing_track_record_kept", "learned_ageing",
     "27.2.4: same shape, but cycle times vary from 1 to 11 working days: the size-class sample is not clearly better "
     "(its error is more than half the learned model's), so the learned model stays (source 'learned').",
     "ageingWip", {"schema": "reckon.task_risk.v1", "project_id": "p1",
                   "projects": [P(tr_mixed + tr_open, RISK_ASOF, pid="p1")]})

# ---------------------------------------------------------------- 27.2.5 masked model and AI-filled inputs (1.9.0)
def PD(inputs):
    return {"schema": "reckon.partial_duration.v1", "inputs": inputs}


AI5 = {"type_bug": 1, "type_story": 0, "prio": 4, "title_len": 7, "has_due": 0}
AI10 = {**AI5, "log_desc_len": 5.25, "has_acceptance": 1, "log_wait": 1.5, "dow": 2, "team_pace": 1.1}
case("partial_duration_5", "partial_duration",
     "27.2.5: 5 of 46 variables known, no project. The 41 others take the trees' missing branch; the shifts are those "
     "of the smallest bucket (7 or fewer known), so confidence is very_low.", "partialDuration", PD(AI5))
case("partial_duration_10", "partial_duration",
     "27.2.5: 10 variables known (the 5 of the case before plus 5): bucket 8-14, confidence low.", "partialDuration", PD(AI10))
case("partial_duration_invalid", "partial_duration",
     "27.2.5 validation: each refused value is listed with its reason and counts as not known; null is 'not known' and "
     "is not listed. 6000 characters given raw instead of ln(1 + characters) is out of range. Two issue types set to 1 "
     "contradict each other, so every type is dropped. dow and has_due survive.",
     "partialDuration", PD({"dow": 2, "has_due": 1, "log_desc_len": 6000, "prio": 3.5, "title_len": "7", "blocked": True,
                            "n_labels": -1, "type_bug": 1, "type_story": 1, "type_epic": 0, "sprint": 4, "log_wait": None}))
case("partial_duration_nothing", "partial_duration",
     "27.2.5: nothing usable, so no forecast.", "partialDuration", PD({"prio": 9}))
ai_story = {"type_bug": 0, "type_story": 1, "type_task": 0, "type_improvement": 0, "type_feature": 0, "type_epic": 0,
            "type_other": 0, "prio": 3, "log_desc_len": 6.2, "has_acceptance": 1}
ai_done = [{**t, "ai_inputs": {**ai_story, "prio": 2 + i % 3}} if i % 2 else t for i, t in enumerate(la_done)]
ai_open = [{**la_open[0], "ai_inputs": {**ai_story, "title_len": 40, "team_pace": 3.0}},
           {**la_open[1], "ai_inputs": {"title_len": 6, "type_bug": 1, "prio": "high", "log_wip": 0.7}},
           la_open[2],
           {**la_open[2], "id": "d_unused", "ai_inputs": {"title_len": 6, "dow": 1, "sprint": 2}}]


def ai_risk(done, open_, mc):
    return {"schema": "reckon.task_risk.v1", "project_id": "p1",
            "projects": [P(done + open_, RISK_ASOF, events=la_events, pid="p1", settings={"mc": mc})]}


case("learned_ageing_ai", "learned_ageing",
     "27.2.5 with mc.duration_model 'masked'. a_full: 10 AI values fill gaps, title_len and team_pace lose to the engine's "
     "own. b_bare: the AI's title_len and log_wip fill what the task lacks, prio 'high' is refused. c_old has no "
     "ai_inputs: standard model, no inputs block. d_unused: nothing fills a gap, so the standard model answers. "
     "Finished tasks with ai_inputs are checked with the masked model in track_record.",
     "ageingWip", ai_risk(ai_done, ai_open, {"duration_model": "masked"}))
case("learned_ageing_ai_off", "learned_ageing",
     "27.2.5: the same tasks with the default setting. Every P50 / P85 is the standard model's and each valid AI value "
     "is listed as model_off.", "ageingWip", ai_risk(ai_done, ai_open, {}))
case("learned_ageing_ai_history", "learned_ageing",
     "27.2.4 with 27.2.5: the team that finishes in a day keeps its own sample even with the masked model on; the row "
     "says own_history_used and names no model.",
     "ageingWip", ai_risk(tr_done, [{**tr_open[0], "ai_inputs": ai_story}, tr_open[1]], {"duration_model": "masked"}))

# ---------------------------------------------------------------- 19.3 milestone forecasts
ms_hist = generated(25, 0, "2026-02-13", "golden-ms")
ms_open = [T(f"m1_{i}", "todo", 300, ms="m1") for i in range(4)] + \
          [T(f"m2_{i}", "todo", 500, ms="m2") for i in range(4)] + \
          [T(f"m3_{i}", "in_progress", 200, ms="m3", started="2026-02-12") for i in range(5)] + \
          [T("m4_done", "done", 300, ms="m4", started="2026-02-02", completed="2026-02-04")]
ms_list = [{"id": "m2", "name": "Build", "due_date": "2026-03-20", "weight": 1, "status": "active", "order": 2},
           {"id": "m1", "name": "Design", "due_date": "2026-02-27", "weight": 1, "status": "active", "order": 1},
           {"id": "m3", "name": "Launch", "due_date": None, "weight": 1, "status": "active", "order": 3},
           {"id": "m4", "name": "Spike", "due_date": "2026-02-06", "weight": 1, "status": "done", "order": 0}]
case("milestone_sequence", "milestone_forecast",
     "Milestones in due order (Spike, Design, Build, Launch), sharing the project's throughput: each finishes when "
     "cumulative completed points reach its cumulative remaining work. Spike has no open work. Launch is last and "
     "there is no unassigned work, and its started tasks are young, so its raw P85 (before the milestone factor "
     "19/10) equals the project's raw P85 (same stream).",
     "milestoneForecast", P(ms_hist + ms_open, "2026-02-13", milestones=ms_list, settings={"mc": {"runs": 2000}}))
case("milestone_sequence_project", "milestone_forecast",
     "The project report for the same input: its raw Monte Carlo P85 equals Launch's raw P85; the project uses "
     "the project factor 9/8, milestones 19/10. Correction pinned to the factor (7.6); section 27 covers the learned default.",
     "analyzeProject", P(ms_hist + ms_open, "2026-02-13", milestones=ms_list, settings={"mc": {"runs": 2000, "correction": "factor"}}))
case("milestone_unassigned_last", "milestone_forecast",
     "Two open items without a milestone go after every milestone; scope sampling 'recent' adds to the end too.",
     "milestoneForecast", P(ms_hist + ms_open + [T("u_1", "todo", 800, created="2026-02-10"), T("u_2", "todo", 800, ms="gone")],
                            "2026-02-13", milestones=ms_list,
                            settings={"mc": {"runs": 1000, "scope_mode": "recent"}}))
STRAG_ASOF = "2026-03-13"
strag_tasks = [ct_task(f"h{i}", "M", wd_back(STRAG_ASOF, 60 - 4 * i), c)
               for i, c in enumerate([30, 2, 2, 3, 3, 4, 4, 5, 6, 7])]
strag_tasks = [{**t, "milestone_id": "m1", "points_c": 300, "size": None} for t in strag_tasks] + [
    {**T("slow", "in_progress", 300, ms="m2", started=wd_back(STRAG_ASOF, 5)), "size": None}]
case("milestone_straggler", "milestone_forecast",
     "Straggler bound: 'slow' (M, started 5 working days ago) is the only open item of Polish. Completed M cycle "
     "times longer than 5 are 6, 7 and 30, so each run draws a remaining 1, 2 or 25 working days and the milestone "
     "takes the larger of that and the throughput day (raw P50 8). A third of runs draw 25: raw P85 = 25 and "
     "P85 = ceil(19/10 x 25) = 48.",
     "milestoneForecast", P(strag_tasks, STRAG_ASOF, milestones=[
         {"id": "m1", "name": "Core", "due_date": "2026-03-06", "weight": 1, "status": "done", "order": 1},
         {"id": "m2", "name": "Polish", "due_date": "2026-03-27", "weight": 1, "status": "active", "order": 2}],
         settings={"mc": {"runs": 1000}}))
case("milestone_factor_setting", "milestone_forecast",
     "Same input with settings.mc.milestone_factor = 1: the corrected durations equal the raw ones.",
     "milestoneForecast", P(strag_tasks, STRAG_ASOF, milestones=[
         {"id": "m1", "name": "Core", "due_date": "2026-03-06", "weight": 1, "status": "done", "order": 1},
         {"id": "m2", "name": "Polish", "due_date": "2026-03-27", "weight": 1, "status": "active", "order": 2}],
         settings={"mc": {"runs": 1000, "milestone_factor": "1"}}))
case("milestone_not_eligible", "milestone_forecast", "Three days of history: no Monte Carlo, no milestone forecast.",
     "milestoneForecast", P([T(f"m1_{i}", "todo", 300, ms="m1") for i in range(4)], "2026-01-07", milestones=ms_list))

# ---------------------------------------------------------------- 19.4 throughput predictability
def weekly(sums, first="2026-03-30"):
    """Done items completing on the Monday of each week, `sums` in hundredths of points."""
    out = []
    for w, c in enumerate(sums):
        day = (date.fromisoformat(first) + timedelta(days=7 * w)).isoformat()
        if c:
            out.append(T(f"wk{w}", "done", c, started=day, completed=day))
    return out


case("predictability_stable", "predictability",
     "Four complete weeks of 10, 8, 12 and 10 points: mean 10, sample SD 1.63, CV 0.16 -> stable.",
     "throughputPredictability", P(weekly([1000, 800, 1200, 1000]) + [T("o", "todo", 500)], "2026-04-24",
                                   start="2026-03-30"))
case("predictability_erratic", "predictability",
     "Weeks of 0, 20, 0 and 20 points: CV 1.15 -> erratic.", "throughputPredictability",
     P(weekly([0, 2000, 0, 2000]) + [T("o", "todo", 500)], "2026-04-24", start="2026-03-30"))
case("predictability_variable", "predictability", "Weeks of 3, 15, 6, 14 and 7 points: mean 9, CV 0.58 -> variable.",
     "throughputPredictability", P(weekly([300, 1500, 600, 1400, 700], "2026-03-23") + [T("o", "todo", 500)],
                                   "2026-04-24", start="2026-03-23"))
case("predictability_short", "predictability", "Three weeks of history: not enough.", "throughputPredictability",
     P(weekly([1000, 800, 1200], "2026-04-06") + [T("o", "todo", 500)], "2026-04-24", start="2026-04-06"))

# ---------------------------------------------------------------- 19.5 change points
case("changepoint_drop", "changepoint", "Twenty days at 4 then fifteen at 0: one change at day 20.",
     "changePoints", {"schema": "reckon.changepoint.v1", "counts": [4] * 20 + [0] * 15})
case("changepoint_halving", "changepoint", "Twenty days at 3 then ten at 1: a drop to a third at day 20.",
     "changePoints", {"schema": "reckon.changepoint.v1", "counts": [3] * 20 + [1] * 10})
case("changepoint_none", "changepoint", "Constant series: no change point, one segment.", "changePoints",
     {"schema": "reckon.changepoint.v1", "counts": [2] * 30})
case("changepoint_short", "changepoint", "Nine days with a minimum segment of 5: too short, no change point.",
     "changePoints", {"schema": "reckon.changepoint.v1", "counts": [5, 5, 5, 5, 0, 0, 0, 0, 0]})
cp_noisy = []
_r = Sfc32("golden-changepoint")
for i in range(60):
    lam = 6 if i < 25 else 2 if i < 45 else 5
    cp_noisy.append(sum(1 for _ in range(12) if _r.index(12) < lam))
case("changepoint_noisy_two", "changepoint",
     "Sixty days of binomial counts with means 6, 2, 5 (changes at 25 and 45), over-dispersion estimated.",
     "changePoints", {"schema": "reckon.changepoint.v1", "counts": cp_noisy})
case("changepoint_points_fixed", "changepoint",
     "Daily points (hundredths) with a fixed dispersion of 300 and the default penalty; a rise at day 12.",
     "changePoints", {"schema": "reckon.changepoint.v1", "dispersion": "300/1",
                      "counts": [300, 0, 500, 300, 200, 0, 300, 500, 0, 300, 200, 300] +
                                [800, 1300, 500, 800, 1100, 800, 500, 1300, 800, 800]})

# ---------------------------------------------------------------- 20.1 workload balance
case("workload_gini", "workload_balance",
     "Loads 13, 6, 0 and 2 working days (u5 has no pace and is left out): Gini 43/84 = 0.51, concentrated on u1.",
     "workloadBalance", {"schema": "reckon.workload_balance.v1",
                         "people": [{"person_id": "u1", "load_days": "13/1"}, {"person_id": "u2", "load_days": "6/1"},
                                    {"person_id": "u3", "load_days": "0/1"}, {"person_id": "u4", "load_days": "2/1"},
                                    {"person_id": "u5", "load_days": None}]})
case("workload_equal", "workload_balance", "Three people at 13/2 days each: Gini 0, even.", "workloadBalance",
     {"schema": "reckon.workload_balance.v1",
      "people": [{"person_id": p, "load_days": "13/2"} for p in ("u1", "u2", "u3")]})
case("workload_too_few", "workload_balance", "Two people with a pace: not enough people.", "workloadBalance",
     {"schema": "reckon.workload_balance.v1",
      "people": [{"person_id": "u1", "load_days": "3/1"}, {"person_id": "u2", "load_days": "1/1"}]})

# ---------------------------------------------------------------- 20.2 knowledge concentration
conc_tasks = ([ct_task(f"a{i}", "M", "2026-03-02", 2, ["u1"]) for i in range(3)] +
              [ct_task(f"b{i}", "M", "2026-03-02", 2, ["u2"]) for i in range(2)] +
              [ct_task("c0", "M", "2026-03-02", 2, ["u3"]), ct_task("d0", "M", "2026-03-02", 2, ["u4"]),
               ct_task("e0", "M", "2026-03-02", 2, []), ct_task("old", "M", "2025-11-03", 2, ["u4"]),
               T("open", "todo", None, size="M", assignees=["u4"])])
case("concentration_bus_factor", "concentration",
     "Finished units in 90 days: u1 9, u2 6, u3 3, u4 3 (unassigned and older work left out): HHI 15/49, effectively "
     "3.3 people; u1 and u2 cover half -> bus factor 2.", "workConcentration",
     {"schema": "reckon.concentration.v1", "project": P(conc_tasks, "2026-03-31", pid="p1")})
case("concentration_one_person", "concentration", "Everything by one person: HHI 1, bus factor 1.",
     "workConcentration", {"schema": "reckon.concentration.v1",
                           "project": P([ct_task(f"a{i}", "M", "2026-03-02", 2, ["u1"]) for i in range(5)],
                                        "2026-03-31", pid="p1")})
case("concentration_not_enough", "concentration", "Window of 7 days: no completions in it.", "workConcentration",
     {"schema": "reckon.concentration.v1", "project": P(conc_tasks, "2026-03-31", pid="p1"), "window_days": 7})

# ---------------------------------------------------------------- 20.3 critical path
cp_hist = [ct_task(f"h{i}", "M", "2026-02-02", k) for i, k in enumerate([3, 4, 4, 5, 6])]
cp_open = [T("a", "in_progress", None, size="M", started="2026-03-12"), T("b", "todo", None, size="M"),
           T("c", "todo", None, size="M"), T("d", "todo", None, size="M"), T("e", "todo", None, size="M")]
cp_deps = [{"task_id": "b", "depends_on_task_id": "a"}, {"task_id": "c", "depends_on_task_id": "b"},
           {"task_id": "d", "depends_on_task_id": "a"}, {"task_id": "a", "depends_on_task_id": "h0"},
           {"task_id": "b", "depends_on_task_id": "a"}]
cp_in = {**P(cp_hist + cp_open, "2026-03-13", pid="p1"), "dependencies": cp_deps}
case("critical_path_chain", "critical_path",
     "Typical M = 4 days. a (started, age 2) has 2 days left; b, c, d, e 4 each. a -> b -> c is 10 working days, "
     "d has 4 days of slack, e 6; the dependency on finished h0 is satisfied and a repeated edge counts once.",
     "criticalPath", cp_in)
case("critical_path_cycle", "critical_path", "c -> a closes a cycle: rejected.", "criticalPath",
     {**cp_in, "dependencies": cp_deps + [{"task_id": "a", "depends_on_task_id": "c"}]})
case("critical_path_none", "critical_path", "No dependencies: not available.", "criticalPath",
     P(cp_hist + cp_open, "2026-03-13", pid="p1"))
case("critical_path_project_median", "critical_path",
     "Only 4 finished M tasks but 5 finished tasks overall: every duration uses the project median.",
     "criticalPath", {**P(cp_hist[:4] + [ct_task("hs", "S", "2026-02-02", 1)] + cp_open, "2026-03-13", pid="p1"),
                      "dependencies": cp_deps})


# ---------------------------------------------------------------- rng
case("rng_vectors", "rng", "cyrb128 state and first sfc32 outputs after the 12-output warm-up, plus index(n) draws.",
     "rng", {"seeds": ["apples", "p1|2026-02-13|mc", "", "Zürich 東京"], "outputs": 8, "index_n": [1, 7, 60]})


def run_rng(inp):
    out = {}
    for s in inp["seeds"]:
        g = Sfc32(s)
        u = [g.next_u32() for _ in range(inp["outputs"])]
        g2 = Sfc32(s)
        idx = {str(n): [g2.index(n) for _ in range(5)] for n in inp["index_n"]}
        out[s] = {"cyrb128": list(cyrb128(s)), "u32": u, "index": idx}
    return out


FNS = {"predictedDone": predicted.predicted_done, "analyzeProject": analyze_project, "scorePerson": score_person, "leaderboard": leaderboard,
       "calibration": calibration, "effortUnits": effort_units, "personLoad": person_load, "rng": run_rng,
       "scoreInterval": score_interval, "estimationBias": estimation_bias, "flowEfficiency": flow_efficiency,
       "scoreControlChart": score_control_chart, "personThroughput": person_throughput, "taskChance": task_chance,
       "ageingWip": ageing_wip, "milestoneForecast": milestone_forecast,
       "throughputPredictability": throughput_predictability, "changePoints": change_points,
       "workloadBalance": workload_balance, "workConcentration": work_concentration, "criticalPath": critical_path, "partialDuration": partial_duration}

# ---------------------------------------------------------------- M5 (sections 21-23), in their own module
import golden_m5  # noqa: E402

golden_m5.register(globals())
FNS.update(golden_m5.FNS)

# ---------------------------------------------------------------- sections 25-26 (1.5.0), in their own module
import golden_contribution  # noqa: E402

golden_contribution.register(globals())
FNS.update(golden_contribution.FNS)

# ---------------------------------------------------------------- 28 (2.0.0): trained models behind every prediction
# These worked examples show the classic rules by hand (EV pace, EWMA, the factor, size-class samples): pinned to them.
CLASSIC = {"forecast_ev_pace", "forecast_ewma_beyond_horizon", "forecast_ewma_fallback", "health_off_track_spi",
           "health_thresholds_setting", "learned_ageing_ai_off", "learned_finish_no_recent", "learned_finish_too_few_done",
           "learned_finish_too_few_remaining", "mc_not_converging", "critical_path_chain", "critical_path_cycle",
           "critical_path_project_median", "task_chance_km", "task_chance_workspace_only", "milestone_not_eligible"}
_by = {c["id"]: c for c in CASES}


def _with(inp: dict, **mc) -> dict:
    if "projects" in inp:
        return {**inp, "projects": [_with(p, **mc) for p in inp["projects"]]}
    s = inp.get("settings") or {}
    return {**inp, "settings": {**s, "mc": {**s.get("mc", {}), **mc}}}


for _new, _old, _desc in (
        ("ml_finish_no_recent", "learned_finish_no_recent", "Nothing finished in the last 60 working days: 28.2.3 gives no date (no_recent_finish)."),
        ("ml_finish_too_few_done", "learned_finish_too_few_done", "Fewer than 5 items done: 28.2 still answers once a first task is finished; its quantiles become the runs."),
        ("ml_finish_runs_unfinished", "mc_not_converging", "A pace so slow that simulated runs never end: 28.2 answers from its own quantiles."),
        ("ml_task_chance", "task_chance_km", "28.1: the chance comes from the duration model's centre and the residual table; no sample counts, no interval."),
        ("ml_critical_path", "critical_path_chain", "28.4: each open item's length is the duration model's median time left."),
        ("ml_ageing_blend", "learned_ageing_ai_off", "27.2.6: values the engine lacks bring the 46-variable model in at half weight; a task without them keeps 27.2.2.")):
    case(_new, "trained_models", _desc, _by[_old]["fn"], json.loads(json.dumps(_by[_old]["input"])))
for _c in CASES:
    if _c["id"] in CLASSIC:
        _c["input"] = _with(_c["input"], prediction="classic")
ml_u = [{**T(f"u{i:02d}", "done" if i < 12 else "in_progress" if i < 15 else "todo", 100, created=wd_back("2026-02-13", 28 - i)), "assignees": []}
        for i in range(20)]
case("ml_finish_nothing_finished", "trained_models", "2 tasks started, 6 open, none finished: no date (nothing_finished), and no other date in its place.",
     "analyzeProject", P([T(f"n{i}", "in_progress" if i < 2 else "todo", 100, started="2026-02-02" if i < 2 else None) for i in range(8)], "2026-02-13", settings={"mc": {"runs": 1000}}))
case("ml_steady", "trained_models", "Synthetic: 60 tasks at a steady 2.5 a week, 45 done: 30 working days left at that pace. The health rule of 9.2 reads the P50 and P70 days.",
     "analyzeProject", P([ct_task(f"s{i:02d}", None, wd_back("2026-06-12", 2 * (44 - i) + 5), 5) | {"created_date": wd_back("2026-06-12", 90), "created_at": f"{wd_back('2026-06-12', 90)}T09:00:00Z"} for i in range(45)]
                         + [T(f"w{i:02d}", "in_progress" if i < 5 else "todo", 100, started=wd_back("2026-06-12", 5) if i < 5 else None, created=wd_back("2026-06-12", 90)) for i in range(15)],
                         "2026-06-12", target="2026-07-24", settings={"mc": {"runs": 1000}}))
case("ml_finish_large", "trained_models", "Synthetic: 1,000 tasks, 120 working days old, 2 finished. By the slopes alone the second finish would move the date from 567 to 660 working days; 28.2.2 takes the earliest answer over the finish days.",
     "analyzeProject", P([ct_task(f"b{i}", None, wd_back("2026-06-12", 4 - i), 2 + i) | {"created_date": wd_back("2026-06-12", 121), "created_at": f"{wd_back('2026-06-12', 121)}T09:00:00Z"} for i in range(2)]
                         + [T(f"c{i:03d}", "todo", 100, created=wd_back("2026-06-12", 121)) for i in range(998)], "2026-06-12", target="2026-06-01", settings={"mc": {"runs": 1000}}))
case("ml_finish_undated", "trained_models", "12 of 20 tasks are done but none has a finish date: 28.2.2 answers from the counts and the age alone.",
     "analyzeProject", P(ml_u, "2026-02-13", settings={"mc": {"runs": 1000}}))
case("ml_finish_nothing_started", "trained_models", "8 open tasks, none started or done: no date (nothing_started).",
     "analyzeProject", P([T(f"n{i}", "todo", 100) for i in range(8)], "2026-02-13", settings={"mc": {"runs": 1000}}))
ml_ms = [{**t, "milestone_id": "m1"} for t in ml_u[:6] + ml_u[12:14]] + \
        [ct_task(f"d{i}", "M", wd_back("2026-02-13", 24 - 3 * i), 4) | {"milestone_id": "m2", "points_c": 200, "created_date": START, "created_at": f"{START}T09:00:00Z"} for i in range(6)] + \
        [T(f"o{i}", "in_progress" if i < 2 else "todo", 200, ms="m2", started="2026-02-10" if i < 2 else None) for i in range(4)] + \
        [T(f"e{i}", "in_progress" if i == 0 else "todo", 200, ms="m3", started="2026-02-11" if i == 0 else None) for i in range(8)] + \
        [T(f"z{i}", "todo", 200, ms="m4") for i in range(3)]
case("ml_finish_pasted", "trained_models", "12 tasks added as done on the first day, with that day as finish day: no pace and no age to read, so no date (added_finished).",
     "analyzeProject", P([{**t, "created_date": wd_back("2026-02-13", 20), "created_at": f"{wd_back('2026-02-13', 20)}T09:00:00Z",
                           **({"completed_date": wd_back("2026-02-13", 20), "completed_at": f"{wd_back('2026-02-13', 20)}T09:00:00Z"} if t["status"] == "done" else {})}
                          for t in ml_u], "2026-02-13", settings={"mc": {"runs": 1000}}))
ml_half = [{**t, **({"started_date": wd_back("2026-02-13", 20 - i), "completed_date": wd_back("2026-02-13", 14 - i)} if i < 9 else {})} for i, t in enumerate(ml_u)]
case("ml_finish_part_dated", "trained_models", "9 of 12 finished tasks have a finish day: 28.2.2 blends the two models 3 to 1 in log days.",
     "analyzeProject", P(ml_half, "2026-02-13", settings={"mc": {"runs": 1000}}))
case("ml_milestones", "trained_models",
     "28.3, one milestone per case: m1 has no finish dates (counts), m2 has 6 done and 4 open (pace), m3 has only started and "
     "m4 nothing started (no dates).",
     "milestoneForecast", P(ml_ms, "2026-02-13", milestones=[
         {"id": f"m{k}", "name": f"M{k}", "due_date": f"2026-0{k + 2}-20", "weight": 1, "status": "active", "order": k} for k in range(1, 5)],
         settings={"mc": {"runs": 1000}}))


pd_done = [ct_task(f"h{i}", None, wd_back("2026-02-13", 30 - 2 * i), 3 + i % 4) for i in range(10)]
pd_moved = {**pd_done[0], "id": "moved", "due_date": "2026-02-27", "points_c": 800, "assignees": ["b"]}
case("predicted_done", "trained_models",
     "28.6: predicted work done by day. 'moved' had its due date, estimate and assignee changed after it started; its length is predicted from the values of its start day.",
     "predictedDone", {"schema": "reckon.task_risk.v1", "project_id": "p", "dates": ["2026-01-09", "2026-01-16", "2026-01-23", "2026-01-30", "2026-02-13"],
                       "projects": [P(pd_done + [pd_moved, T("now", "in_progress", 300, started="2026-02-02"), T("late", "todo", 200)], "2026-02-13", pid="p", events=[
                           {"task_id": "moved", "type": k, "from": a, "to": b, "at": "2026-02-12T09:00:00Z", "date": "2026-02-12", "actor_id": None}
                           for k, a, b in (("due_date", "2026-01-20", "2026-02-27"), ("estimate", 200, 800), ("assignee", "a", None), ("assignee", None, "b"))])]})


def main() -> list[str]:
    os.makedirs(OUT, exist_ok=True)
    for f in os.listdir(OUT):
        if f.endswith(".json"):
            os.remove(os.path.join(OUT, f))
    ids = set()
    written = []
    for c in CASES:
        assert c["id"] not in ids, c["id"]
        ids.add(c["id"])
        try:
            exp = FNS[c["fn"]](json.loads(json.dumps(c["input"])))
        except Exception as e:
            raise RuntimeError(f"case {c['id']}: {e}") from e
        doc = {"id": c["id"], "category": c["category"], "description": c["description"], "fn": c["fn"],
               "spec_version": SPEC_VERSION, "input": c["input"], "expected": exp}
        path = os.path.join(OUT, f"{c['id']}.json")
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(doc, indent=2, sort_keys=True, ensure_ascii=False) + "\n")
        written.append(path)
    return written


if __name__ == "__main__":
    print(f"wrote {len(main())} golden cases to {OUT}")
