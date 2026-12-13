"""Golden cases for MATH_SPEC.md sections 21-23 (spec 1.4.0). Registered by make_golden.py; kept in their own module
so the M5 cases do not touch the earlier ones. Every input is hand-built (or drawn from a fixed sfc32 seed for the
two profile cases); none is real project data."""
from __future__ import annotations

from datetime import date, timedelta

from workprofile import analyse_person, analyse_team
from rng import Sfc32
from work import (
    collaboration_network, commitment, cumulative_flow, effort_mix, focus, littles_law, time_in_status, wait_times,
)

FNS = {"timeInStatus": time_in_status, "cumulativeFlow": cumulative_flow, "littlesLaw": littles_law,
       "waitTimes": wait_times, "focus": focus, "commitment": commitment, "effortMix": effort_mix,
       "collaborationNetwork": collaboration_network, "analysePerson": analyse_person, "analyseTeam": analyse_team}


def register(g: dict) -> None:
    case, T, P, CAL, ev_status, ct_task, _cal = (g["case"], g["T"], g["P"], g["CAL"], g["ev_status"], g["ct_task"],
                                                 g["_cal"])

    def ev(tid, typ, at, frm=None, to=None, actor="u1", role="member"):
        return {"task_id": tid, "type": typ, "from": frm, "to": to, "at": at, "date": at[:10], "actor_id": actor,
                "actor_role": role}

    def X(t, **kw):
        return {**t, **kw}

    # ------------------------------------------------------------ 21 effort units: categories, hours
    cat_tasks = ([X(T(f"f{i}", "todo", p), category="fix") for i, p in enumerate([100, 100, 100, 200, 200, 300])] +
                 [X(T(f"b{i}", "todo", p), category="build") for i, p in enumerate([500, 800, 800, 1300, 2000])] +
                 [X(T("d0", "todo", 300), category="design"), X(T("d1", "todo", 500), category="design"),
                  X(T("d2", "todo", None), category="design"), T("n0", "todo", 800)])
    case("units_category_scales", "effort_units",
         "Per-category scales (21.1): fix has 6 sized items, median 1.5 points, so a 1-point fix is 2 units; build "
         "has 5, median 8 points, so 5 points is 1.875 -> 1.88 units; design has 2 sized items (< 5) and uses the "
         "project median of all 14 estimates, 4 points (3 and 5 averaged), so a 3-point design task is 2.25 units; "
         "the uncategorised 8-point item uses the project scale too (6 units).",
         "effortUnits", {"id": "p1", "tasks": cat_tasks})
    case("units_category_absent_is_section_10", "effort_units",
         "The same tasks without categories: exactly the section 10 result (project median 4 points).",
         "effortUnits", {"id": "p1", "tasks": [{k: v for k, v in t.items() if k != "category"} for t in cat_tasks]})
    hrs = [X(T(f"h{i}", "todo", None), estimate_hours_c=h) for i, h in enumerate([50, 100, 200, 200, 400, 1600, None])]
    case("units_hours_basis", "effort_units",
         "Hours basis (21.2): no points or sizes, estimates 0.5, 1, 2, 2, 4 and 16 hours; median 2 hours = 3 units, "
         "so 0.5 h = 0.75 units, 16 h = 24 -> capped at 13; the unestimated task gets 3 units.",
         "effortUnits", {"id": "p1", "tasks": hrs})
    case("units_points_beat_hours", "effort_units",
         "Basis order points > size > hours: one task has points, so the hours of the others are not used and they "
         "count 3 units each.", "effortUnits",
         {"id": "p1", "tasks": hrs + [T("pp", "todo", 500)]})

    # ------------------------------------------------------------ 22.1 time in status (and 22.4 on the same data)
    tis_tasks = [
        T("a", "done", 300, created="2026-03-02", started="2026-03-05", completed="2026-03-13", assignees=["u1"]),
        T("b", "done", 300, created="2026-03-02", started="2026-03-09", completed="2026-03-10", assignees=["u1"]),
        T("c", "done", 300, created="2026-03-09", started="2026-03-09", completed="2026-03-16", assignees=["u1"]),
        T("d", "done", 300, created="2026-03-03", started="2026-03-10", completed="2026-03-18", assignees=["u1"]),
        T("e", "done", 300, created="2026-03-09", started="2026-03-09", completed="2026-03-13", assignees=["u1"]),
        T("f", "done", 300, created="2026-03-02", started="2026-03-02", completed="2026-03-06", assignees=["u1"]),
        T("g", "done", 300, created="2026-03-02", completed="2026-03-06", assignees=["u1"]),
        T("h", "done", 300, created="2026-03-09", started="2026-03-09", completed="2026-03-12", assignees=["u2"]),
        X(T("r", "in_progress", 300, created="2026-03-16", started="2026-03-17", assignees=["u1"]),
          recurrence_id="weekly-report"),
    ]
    tis_events = sorted([
        ev_status("a", "todo", "in_progress", "2026-03-05T09:00:00Z"),
        ev("a", "blocked", "2026-03-09T10:00:00Z", None, "Waiting for the supplier"),
        ev("a", "unblocked", "2026-03-11T10:00:00Z", "Waiting for the supplier", None, actor="u3"),
        ev_status("a", "in_progress", "in_review", "2026-03-12T09:00:00Z"),
        ev_status("a", "in_review", "done", "2026-03-13T15:00:00Z", "u2"),
        ev("b", "assignee", "2026-03-06T09:00:00Z", None, "u1", actor="u3", role="team_lead"),
        ev_status("b", "todo", "in_progress", "2026-03-09T09:00:00Z"),
        ev_status("b", "in_progress", "done", "2026-03-10T15:00:00Z"),
        ev_status("c", "todo", "in_progress", "2026-03-09T09:00:00Z"),
        ev_status("c", "in_progress", "in_review", "2026-03-10T11:00:00Z"),
        ev_status("c", "in_review", "in_progress", "2026-03-12T11:00:00Z", "u2"),
        ev_status("c", "in_progress", "in_review", "2026-03-13T11:00:00Z"),
        ev_status("c", "in_review", "done", "2026-03-16T11:00:00Z", "u2"),
        ev_status("d", "todo", "in_progress", "2026-03-10T09:00:00Z"),
        ev("d", "blocked", "2026-03-11T09:00:00Z", None, "Needs access"),
        ev("d", "unblocked", "2026-03-17T09:00:00Z", "Needs access", None),
        ev_status("d", "in_progress", "done", "2026-03-18T15:00:00Z"),
        ev_status("e", "todo", "in_progress", "2026-03-09T09:00:00Z"),
        ev_status("e", "in_progress", "done", "2026-03-11T15:00:00Z"),
        ev_status("e", "done", "in_progress", "2026-03-12T09:00:00Z", "u3", "team_lead"),
        ev_status("e", "in_progress", "done", "2026-03-13T15:00:00Z"),
        ev_status("h", "todo", "in_progress", "2026-03-09T09:00:00Z", "u2"),
        ev_status("h", "in_progress", "in_review", "2026-03-10T09:00:00Z", "u2"),
        ev_status("h", "in_review", "done", "2026-03-12T09:00:00Z", "u1"),
        ev_status("r", "todo", "in_progress", "2026-03-17T09:00:00Z"),
    ], key=lambda e: e["at"])
    tis_in = {"schema": "reckon.person_tasks.v1", "as_of": "2026-03-20", "calendar": CAL,
              "subject": {"person_id": "u1"}, "projects": [{"id": "p1", "tasks": tis_tasks, "events": tis_events}]}
    case("time_in_status_person", "time_in_status",
         "Five finished tasks with history (f has none, g was never started): 34 working days from ready to done: "
         "7 waiting to start, 14 in progress, 6 blocked (blocked/unblocked events overlap in progress), 6 in "
         "review, 1 sitting in done before a re-open. b was created unassigned, so its clock starts when it was "
         "assigned (6 Mar). Bottleneck: waiting to start, 7 of 20 waiting days (35%). Percents by largest "
         "remainder: 20, 41, 18, 18, 3.", "timeInStatus", tis_in)
    case("time_in_status_team", "time_in_status",
         "Team u1 + u2: h adds 1 day in progress and 3 in review, so review (9 of 23 waiting days) is the "
         "bottleneck.", "timeInStatus", {**tis_in, "subject": {"person_ids": ["u1", "u2"]}})
    case("time_in_status_not_enough", "time_in_status", "A 5-day window keeps 2 tasks: not enough.",
         "timeInStatus", {**tis_in, "window_days": 5})
    case("wait_times_thin", "wait_times",
         "Same data: pickup 2, 1, 0, 4, 0, 0 working days (the recurring task is left out): P50 0 (the same day), "
         "P85 4. Two blocked spells and three review spells: fewer than 5, not shown.", "waitTimes", tis_in)

    wt_tasks, wt_events = [], []
    d0 = date(2026, 3, 2)
    spec = [(0, 1, 0), (1, 1, 1), (1, 2, 1), (2, 3, 1), (3, 6, 2), (5, None, 4)]
    for i, (p, b, r) in enumerate(spec):
        tid = f"w{i}"
        s = _cal.add(d0, p)
        x = s
        evs = [ev_status(tid, "todo", "in_progress", f"{s}T09:00:00Z")]
        if b is not None:
            bs = _cal.add(s, 1)
            be = _cal.add(bs, b)
            evs += [ev(tid, "blocked", f"{bs}T10:00:00Z", None, "Waiting"),
                    ev(tid, "unblocked", f"{be}T10:00:00Z", "Waiting", None, actor="u2")]
            x = be
        rs = _cal.add(x, 1)
        re_ = _cal.add(rs, r)
        evs += [ev_status(tid, "in_progress", "in_review", f"{rs}T11:00:00Z"),
                ev_status(tid, "in_review", "done", f"{re_}T15:00:00Z", "u2")]
        wt_events += evs
        wt_tasks.append(T(tid, "done", 300, created=str(d0), started=str(s), completed=str(re_), assignees=["u1"]))
    wt_tasks += [T("ob", "in_progress", 300, created="2026-03-02", started="2026-03-30", assignees=["u1"]),
                 T("orv", "in_review", 300, created="2026-03-02", started="2026-03-30", assignees=["u1"])]
    wt_events += [ev_status("ob", "todo", "in_progress", "2026-03-30T09:00:00Z"),
                  ev("ob", "blocked", "2026-03-31T09:00:00Z", None, "Vendor"),
                  ev_status("orv", "todo", "in_progress", "2026-03-30T09:00:00Z"),
                  ev_status("orv", "in_progress", "in_review", "2026-03-31T09:00:00Z")]
    case("wait_times_all", "wait_times",
         "Pickup 0, 1, 1, 2, 3, 5 and 19 for the two open tasks started on 30 Mar: P50 2, P85 19. Blocked "
         "1, 1, 2, 3, 6: P50 2, P85 6; one block still open. Review 0, 1, 1, 1, 2, 4: P50 1, P85 4; one review "
         "still open.", "waitTimes",
         {"schema": "reckon.person_tasks.v1", "as_of": "2026-04-01", "calendar": CAL, "subject": {"project_id": "p1"},
          "projects": [{"id": "p1", "tasks": wt_tasks, "events": sorted(wt_events, key=lambda e: e["at"])}]})

    # ------------------------------------------------------------ 22.2 cumulative flow
    cfd_tasks = [T("k1", "done", 300, created="2026-03-09", started="2026-03-10", completed="2026-03-12"),
                 T("k2", "done", 300, created="2026-03-09", started="2026-03-09", completed="2026-03-17"),
                 T("k3", "todo", 300, created="2026-03-11"),
                 T("k4", "in_progress", 300, created="2026-03-16", started="2026-03-18"),
                 T("k5", "cancelled", 300, created="2026-03-09")]
    cfd_events = sorted([ev_status("k1", "todo", "in_progress", "2026-03-10T09:00:00Z"),
                         ev_status("k1", "in_progress", "done", "2026-03-12T15:00:00Z"),
                         ev_status("k2", "todo", "in_progress", "2026-03-09T09:00:00Z"),
                         ev("k2", "blocked", "2026-03-11T09:00:00Z", None, "Waiting"),
                         ev("k2", "unblocked", "2026-03-13T09:00:00Z", "Waiting", None),
                         ev_status("k2", "in_progress", "in_review", "2026-03-16T09:00:00Z"),
                         ev_status("k2", "in_review", "done", "2026-03-17T09:00:00Z"),
                         ev_status("k4", "todo", "in_progress", "2026-03-18T09:00:00Z"),
                         ev_status("k5", "todo", "cancelled", "2026-03-10T09:00:00Z")], key=lambda e: e["at"])
    case("cfd_basic", "cumulative_flow",
         "Ten working days 9-20 Mar. k2 is blocked 11-12 Mar (in progress again on the 13th), in review on the 16th, "
         "done on the 17th; k5 was cancelled and is not drawn. 4 items arrived and 2 finished: 2.0 and 1.0 a week.",
         "cumulativeFlow", P(cfd_tasks, "2026-03-20", start="2026-03-09", events=cfd_events))
    case("cfd_short", "cumulative_flow", "Three working days of history: series only, no rates.", "cumulativeFlow",
         P([T("kz", "in_progress", 300, created="2026-03-09", started="2026-03-09"), cfd_tasks[2]], "2026-03-11",
           start="2026-03-09", events=[ev_status("kz", "todo", "in_progress", "2026-03-09T09:00:00Z")]))

    # ------------------------------------------------------------ 22.3 Little's law
    ll_days = _cal.last_n(date(2026, 3, 13), 29)
    ll_done = [ct_task(f"l{k:02d}", "M", str(ll_days[2 * k]), 3) for k in range(12)]
    ll_done = [{**t, "points_c": 300, "size": None} for t in ll_done]
    ll_open = [T(f"o{k}", "in_progress", 300, started=str(ll_days[27])) for k in range(2)]
    ll_stale = [T(f"s{k}", "in_progress", 300, started=str(ll_days[0])) for k in range(4)]
    case("littles_law_consistent", "littles_law",
         "29-day window, 12 tasks of 3 working days each inside it and 2 started on day 28: WIP 40 item-days, "
         "cycle times 36 days: ratio 10/9 = 1.11, within [2/3, 3/2].", "littlesLaw",
         P(ll_done + ll_open, "2026-03-13", start="2026-02-02"))
    case("littles_law_stale_cards", "littles_law",
         "Same plus 4 tasks marked in progress since day 1 and never finished: WIP 156 item-days against 36 "
         "cycle days, ratio 13/3 = 4.33: flagged, tasks may be left open after work stops.", "littlesLaw",
         P(ll_done + ll_open + ll_stale, "2026-03-13", start="2026-02-02"))
    case("littles_law_not_enough", "littles_law", "Nine completions: not enough (10 needed).", "littlesLaw",
         P(ll_done[:9], "2026-03-13", start="2026-02-02"))

    # ------------------------------------------------------------ 22.5 focus and 23.1 effort mix
    fo_p1 = [X(T("x1", "done", 200, created="2026-03-02", started="2026-03-09", completed="2026-03-11",
                 assignees=["u1"]), category="fix"),
             X(T("x2", "done", 400, created="2026-03-02", started="2026-03-09", completed="2026-03-13",
                 assignees=["u1"]), category="build"),
             T("x3", "in_progress", 300, created="2026-03-02", started="2026-03-16", assignees=["u1"])]
    fo_p2 = [X(T("y1", "done", 300, created="2026-03-02", started="2026-03-12", completed="2026-03-17",
                 assignees=["u1"]), category="design"),
             X(T("y2", "done", 300, created="2026-03-02", started="2026-03-16", completed="2026-03-18",
                 assignees=["u1"]), category="design"),
             X(T("y3", "done", 600, created="2026-03-02", started="2026-03-19", completed="2026-03-20",
                 assignees=["u1"]), category="build")]
    fo_e1 = [ev_status("x1", "todo", "in_progress", "2026-03-09T09:00:00Z"),
             ev_status("x1", "in_progress", "done", "2026-03-11T15:00:00Z"),
             ev_status("x2", "todo", "in_progress", "2026-03-09T09:30:00Z"),
             ev_status("x2", "in_progress", "done", "2026-03-13T15:00:00Z")]
    fo_e2 = [ev_status("y1", "todo", "in_progress", "2026-03-12T09:00:00Z"),
             ev_status("y1", "in_progress", "done", "2026-03-17T15:00:00Z"),
             ev_status("y2", "todo", "in_progress", "2026-03-16T09:00:00Z"),
             ev_status("y2", "in_progress", "done", "2026-03-18T15:00:00Z"),
             ev_status("y3", "todo", "in_progress", "2026-03-19T09:00:00Z"),
             ev_status("y3", "in_progress", "done", "2026-03-20T15:00:00Z"),
             ev_status("y3", "done", "done", "2026-03-20T16:00:00Z")]
    fo_in = {"schema": "reckon.person_tasks.v1", "as_of": "2026-03-20", "calendar": CAL,
             "subject": {"person_id": "u1"}, "window_days": 14,
             "projects": [{"id": "p1", "tasks": fo_p1, "events": fo_e1}, {"id": "p2", "tasks": fo_p2, "events": fo_e2}]}
    case("focus_two_projects", "focus",
         "Ten working days: 22 task-days in progress -> 2.2 at once (at most 3); two active weeks with 2 and 1 "
         "projects -> 1.5 (x3 has no events; a no-op status change does not count); delivered units fix 2, build "
         "10, design 6: HHI 35/81, spread across about 2.3 of 3 categories; projects 6 and 12 units: 1.8 of 2.",
         "focus", fo_in)
    case("focus_no_categories", "focus",
         "Same without categories: the category mix is not available (no_categories); the project mix is.",
         "focus", {**fo_in, "projects": [{**p, "tasks": [{k: v for k, v in t.items() if k != "category"}
                                                         for t in p["tasks"]]} for p in fo_in["projects"]]})
    case("effort_mix_person", "effort_mix",
         "Delivered units: p2 12, p1 6 -> 67% and 33%; build 10, design 6, fix 2 -> 55.6, 33.3, 11.1 -> largest "
         "remainder gives 56, 33, 11 (adds to 100).", "effortMix", fo_in)
    em_tasks = [X(T(f"e{i}", "done", 300, created="2026-03-02", started="2026-03-09", completed="2026-03-10",
                    assignees=[u]), category=c)
                for i, (u, c) in enumerate([("u1", "write"), ("u2", "research"), ("u3", "support")])]
    case("effort_mix_three_way_tie", "effort_mix",
         "Team of three, one 3-unit task each in write, research and support: 1/3 each; 33 + 33 + 33 = 99, the "
         "extra point goes to the first key in code-point order (research): 34, 33, 33. Fewer than 5 items: low "
         "confidence.", "effortMix",
         {"schema": "reckon.person_tasks.v1", "as_of": "2026-03-20", "calendar": CAL,
          "subject": {"person_ids": ["u1", "u2", "u3"]}, "projects": [{"id": "p1", "tasks": em_tasks, "events": []}]})

    # ------------------------------------------------------------ 22.6 commitment
    cm_tasks = [T("c1", "done", 300, created="2026-03-02", completed="2026-03-10", due="2026-03-11", assignees=["u1"]),
                T("c2", "done", 300, created="2026-03-02", completed="2026-03-16", due="2026-03-13", assignees=["u1"]),
                T("c3", "done", 300, created="2026-03-02", completed="2026-03-19", due="2026-03-20", assignees=["u1"]),
                T("c4", "done", 300, created="2026-03-10", completed="2026-03-12", due="2026-03-13", assignees=["u1"]),
                T("c5", "done", 600, created="2026-03-02", completed="2026-03-13", due="2026-03-14",
                  assignees=["u1", "u2"]),
                T("c6", "done", 300, created="2026-03-02", completed="2026-03-06", due="2026-03-11", assignees=["u1"]),
                T("c7", "done", 300, created="2026-03-02", completed="2026-03-18", due="2026-03-18", assignees=["u1"]),
                T("c8", "cancelled", 300, created="2026-03-02", due="2026-03-20", assignees=["u1"]),
                T("c9", "todo", 300, created="2026-03-02", due="2026-03-22", assignees=["u1"])]
    cm_events = [{"task_id": "c3", "type": "due_date", "from": "2026-03-12", "to": "2026-03-20",
                  "at": "2026-03-10T09:00:00Z", "date": "2026-03-10", "actor_id": "u3", "actor_role": "team_lead"},
                 ev_status("c8", "todo", "cancelled", "2026-03-17T09:00:00Z", "u3", "team_lead")]
    cm_in = {"schema": "reckon.person_tasks.v1", "as_of": "2026-03-25", "calendar": CAL,
             "subject": {"person_id": "u1"}, "weeks": 2,
             "projects": [{"id": "p1", "tasks": cm_tasks, "events": cm_events}]}
    case("commitment_two_weeks", "commitment",
         "Week of 9 Mar (as known on Sunday 8 Mar): c1, c2, c3 (then due 12 Mar), c5 (u1's half) due, 12 units; c1 "
         "and c5 done by Sunday: 50%. c4 was created mid-week, c6 was already done. Week of 16 Mar: c3 (moved to "
         "20 Mar), c7, c9 due, 9 units, c3 and c7 done: 67%; c8 was cancelled during the week (descoped). Overall "
         "12 of 21 units = 57%. Too few items per half for a trend.", "commitment", cm_in)
    case("commitment_not_enough", "commitment", "One week: 4 items, not enough.", "commitment",
         {**cm_in, "as_of": "2026-03-16", "weeks": 1})

    # ------------------------------------------------------------ 23.2 collaboration network
    nw_tasks = [T("t1", "done", 300, completed="2026-03-10", started="2026-03-09", assignees=["u1"]),
                T("t2", "done", 300, completed="2026-03-11", started="2026-03-09", assignees=["u2"]),
                T("t3", "in_progress", 300, started="2026-03-09", assignees=["u1"]),
                T("t4", "done", 600, completed="2026-03-12", started="2026-03-09", assignees=["u3", "u4"]),
                T("t5", "done", 300, completed="2026-03-13", started="2026-03-09", assignees=["u5"]),
                T("t6", "done", 300, completed="2026-03-13", started="2026-03-09", assignees=["u1"])]
    nw_events = sorted([
        ev_status("t1", "in_review", "done", "2026-03-10T10:00:00Z", "u2"),
        ev_status("t2", "in_review", "done", "2026-03-11T10:00:00Z", "u1"),
        ev("t3", "unblocked", "2026-03-11T12:00:00Z", "Access", None, actor="u3"),
        ev_status("t5", "in_review", "done", "2026-03-13T10:00:00Z", "u4"),
        ev_status("t6", "in_review", "done", "2026-03-13T11:00:00Z", "u1"),
        ev_status("t6", "in_review", "done", "2026-03-13T12:00:00Z", "u9"),
        ev_status("t2", "in_review", "done", "2025-11-03T10:00:00Z", "u5"),
    ], key=lambda e: e["at"])
    nw_in = {"schema": "reckon.team.v1", "as_of": "2026-03-20", "calendar": CAL,
             "people": ["u1", "u2", "u3", "u4", "u5"],
             "projects": [{"id": "p1", "tasks": nw_tasks, "events": nw_events}]}
    case("collaboration_path", "collaboration",
         "u2 and u1 review each other's tasks; u3 clears a blocker on u1's task; u3 and u4 share a 6-unit task "
         "(3 units each way); u4 reviews u5's task. A review of one's own task, someone outside the team (u9) and "
         "an event before the window are ignored. The graph is the path u2-u1-u3-u4-u5: density 6/20 = 0.30, "
         "reciprocity 8/10; u1, u3, u4 connect otherwise separate groups; betweenness 1/2, 2/3, 1/2.",
         "collaborationNetwork", nw_in)
    case("collaboration_two_people", "collaboration", "Two people: not enough for a team measure.",
         "collaborationNetwork", {**nw_in, "people": ["u1", "u2"]})

    # ------------------------------------------------------------ 23.3 / 23.4 profiles (seeded synthetic workspace)
    prof = _profile_projects(T, CAL, _cal)
    case("analyse_person_profile", "profile",
         "Every person-level measure for u1 over three synthetic projects (one sized in points with categories, "
         "one in hours, one with recurring tasks): the composition of the functions of 11, 17, 18 and 21-23, each "
         "with its minimum-data status and text.", "analysePerson",
         {"schema": "reckon.person_analysis.v1", "person_id": "u1", "as_of": PROF_ASOF,
          "as_of_at": f"{PROF_ASOF}T18:00:00Z", "calendar": CAL, "period": {"start": "2026-03-01", "end": "2026-03-31"},
          "draws": 200, "collaboration": {"reviews_for_others": 2, "checkins_expected": 4, "checkins_on_time": 3},
          "score_history": [{"period": f"2025-{m:02d}", "value": f"{v}/1"}
                            for m, v in zip(range(9, 13), (61, 66, 58, 70))] +
                           [{"period": "2026-01", "value": "64/1"}, {"period": "2026-02", "value": "67/1"}],
          "projects": prof})
    case("analyse_person_new", "profile",
         "A person with nothing assigned: every measure says why it is not available.", "analysePerson",
         {"schema": "reckon.person_analysis.v1", "person_id": "u9", "as_of": PROF_ASOF,
          "as_of_at": f"{PROF_ASOF}T18:00:00Z", "calendar": CAL, "period": {"start": "2026-03-01", "end": "2026-03-31"},
          "draws": 50, "projects": prof})
    case("analyse_team_profile", "profile",
         "Team-level measures for u1-u4 over the same projects, plus workload balance (Gini of section 17 loads), "
         "bus factor per project and the Little's law data check.", "analyseTeam",
         {"schema": "reckon.team_analysis.v1", "people": ["u1", "u2", "u3", "u4"], "as_of": PROF_ASOF,
          "calendar": CAL, "projects": prof})


PROF_ASOF = "2026-03-27"
CATS = ["build", "fix", "design", "write", "review"]


def _profile_projects(T, CAL, cal) -> list[dict]:
    """Three projects drawn from a fixed sfc32 stream: points with categories, hours, and recurring weekly tasks."""
    r = Sfc32("golden-m5-profile")
    as_of = date.fromisoformat(PROF_ASOF)
    start = date(2026, 1, 5)
    span = cal.index(start, as_of)
    people = ["u1", "u2", "u3", "u4"]
    out = []
    for pi, kind in enumerate(["points", "hours", "recurring"]):
        pid = f"w{pi + 1}"
        tasks, events = [], []
        n = 40 if kind != "recurring" else 12
        for k in range(n):
            tid = f"{pid}-{k:02d}"
            c_off = 1 + r.index(span - 5)
            created = cal.date_of_index(start, c_off)
            who = [people[r.index(4)]]
            if r.index(6) == 0:
                who = sorted(set(who + [people[r.index(4)]]))
            if kind == "recurring":
                created = cal.date_of_index(start, 1 + 5 * k)
                who = ["u1"]
            roll = r.index(10)
            status = "done" if roll < 6 else "in_progress" if roll < 8 else "todo"
            started = completed = None
            if status != "todo":
                s_off = min(span, cal.index(start, created) + r.index(4))
                started = cal.date_of_index(start, s_off)
            if status == "done":
                e_off = min(span, cal.index(start, started) + 1 + r.index(7))
                completed = cal.date_of_index(start, e_off)
            due = cal.date_of_index(start, min(span + 10, cal.index(start, created) + 3 + r.index(10)))
            t = T(tid, status, None, created=str(created), started=None if started is None else str(started),
                  completed=None if completed is None else str(completed), due=str(due), assignees=who)
            if kind == "points":
                t["points_c"] = [100, 200, 300, 500, 800][r.index(5)]
                t["category"] = CATS[r.index(len(CATS))]
            elif kind == "hours":
                t["estimate_hours_c"] = [50, 100, 200, 400, 800, None][r.index(6)]
                t["category"] = ["support", "operate"][r.index(2)]
            else:
                t["size"] = "S"
                t["recurrence_id"] = "weekly-report"
                t["category"] = "write"
            tasks.append(t)
            actor = who[0]
            if started is not None:
                events.append({"task_id": tid, "type": "status", "from": "todo", "to": "in_progress",
                               "at": f"{started}T09:00:00Z", "date": str(started), "actor_id": actor,
                               "actor_role": "member"})
                if r.index(4) == 0 and (completed is None or cal.between(started, completed) >= 2):
                    b = cal.add(started, 1)
                    events.append({"task_id": tid, "type": "blocked", "from": None, "to": "Waiting",
                                   "at": f"{b}T10:00:00Z", "date": str(b), "actor_id": actor, "actor_role": "member"})
                    ub = cal.add(b, r.index(2)) if completed is None else completed
                    if ub <= as_of:
                        events.append({"task_id": tid, "type": "unblocked", "from": "Waiting", "to": None,
                                       "at": f"{ub}T08:00:00Z", "date": str(ub),
                                       "actor_id": people[r.index(4)], "actor_role": "member"})
            if completed is not None:
                rev = r.index(3) > 0
                if rev:
                    events.append({"task_id": tid, "type": "status", "from": "in_progress", "to": "in_review",
                                   "at": f"{completed}T11:00:00Z", "date": str(completed), "actor_id": actor,
                                   "actor_role": "member"})
                events.append({"task_id": tid, "type": "status", "from": "in_review" if rev else "in_progress",
                               "to": "done", "at": f"{completed}T16:00:00Z", "date": str(completed),
                               "actor_id": people[r.index(4)] if rev else actor, "actor_role": "member"})
        events.sort(key=lambda e: (e["at"], e["task_id"]))
        out.append({"schema": "reckon.project.v1", "as_of": PROF_ASOF,
                    "project": {"id": pid, "start_date": str(start), "target_date": None, "progress_method": "effort",
                                "owner_id": "u3"},
                    "calendar": CAL, "settings": {"mc": {"runs": 200}}, "milestones": [], "tasks": tasks,
                    "events": events, "status_updates": [], "baseline": None})
    return out
