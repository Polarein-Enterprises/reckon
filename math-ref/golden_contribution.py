"""Golden cases for MATH_SPEC.md sections 25-26 (spec 1.5.0): effort value, task assessment, project contribution,
organisation and project leaderboards. Registered by make_golden.py. Every input is hand-built or drawn from a fixed
sfc32 seed; none is real project data."""
from __future__ import annotations

from datetime import date, timedelta

from contribution import (
    effort_value_case, org_leaderboard, project_contribution, project_leaderboard, task_assessment_case,
)
from metrics import Calendar
from rng import Sfc32

FNS = {"effortValue": effort_value_case, "taskAssessment": task_assessment_case,
       "projectContribution": project_contribution, "orgLeaderboard": org_leaderboard,
       "projectLeaderboard": project_leaderboard}

AS_OF = "2026-04-02"
AS_OF_AT = "2026-04-02T12:00:00Z"
MARCH = {"start": "2026-03-01", "end": "2026-03-31"}
FAMILIES = {"build": "engineering", "fix": "engineering", "design": "design", "write": "writing"}


def DIF(scope=3, novelty=3, skill=3, iteration=3, coordination=3, risk=3):
    return {"scope": scope, "novelty": novelty, "skill": skill, "iteration": iteration,
            "coordination": coordination, "risk": risk}


def CODE(add, dele=0, gen=0, files=1, commits=1, prs=1):
    return {"additions": add, "deletions": dele, "generated_lines": gen, "files": files, "commits": commits,
            "prs_merged": prs}


def register(g: dict) -> None:
    case, T, CAL, ev_status, ev_due = g["case"], g["T"], g["CAL"], g["ev_status"], g["ev_due"]

    def X(t, **kw):
        return {**t, **kw}

    def R(t, dif, src="lead", **kw):
        return {**t, "difficulty": dif, "difficulty_source": src, **kw}

    def ev_at(tid, frm, to, day, hh="10", actor="u1"):
        return ev_status(tid, frm, to, f"{day}T{hh}:00:00Z", actor)

    # Started Mon 2 Mar, finished Fri 13 Mar: 9 working days (4 Mar is a holiday).
    base = T("t", "done", None, "2026-03-02", "2026-03-02", "2026-03-13", "2026-03-13", assignees=["u1"])

    # ------------------------------------------------------------ 25 effort value
    def ev(id, desc, task, **kw):
        case(id, "effort_value", desc, "effortValue", {"task": task, "calendar": CAL, **kw})

    ev("ev_typical_all_threes", "Every factor at 3, no AI, no pace: 300 cu (3 units), the median task of 10.2.",
       R(base, DIF()))
    ev("ev_html_page_heavy_ai",
       "A simple HTML page with heavy AI help: scope 2 (2/5), the other factors 1 (index 250000/1185921), heavy AI "
       "1/2: 300 x 2/5 x 0.2108 x 1/2 = 12.65 -> 13 cu.",
       R(base, DIF(2, 1, 1, 1, 1, 1), ai_leverage="heavy"))
    ev("ev_video_manual_iterations",
       "Video edit with heavy manual iteration, lead-rated: scope 4, novelty 2, skill 3, iteration 5, "
       "coordination 2, risk 2 (prior 5/2 x 3125/2904); 9 working days at the editor's usual 2 days per "
       "typical task: surprise 9 / (2 x 2.69) = 1.67, signal 0.67, time factor 1 + 0.67/4.",
       R(base, DIF(4, 2, 3, 5, 2, 2), ai_leverage="none"), person_pace="2")
    ev("ev_backend_hard_partial_ai",
       "Hard backend piece: scope 4, novelty 4, skill 5, iteration 3, coordination 4, risk 5, partial AI (3/4); "
       "1,000 hand-written lines (1,200 changed, 200 generated) = 400 per scope unit, twice the project baseline "
       "of 200: code signal lg(3) - 1 = 1/2, code factor 17/16.",
       R(base, DIF(4, 4, 5, 3, 4, 5), ai_leverage="partial", code={"u1": CODE(900, 300, 200, 12, 9, 2)}),
       code_baseline="200")
    ev("ev_suggested_bounded",
       "An AI suggestion of 5 on every factor: the index is clamped to 2 and the prior to 4 typical tasks "
       "(1200 cu), against 8894 cu had a lead confirmed it.", R(base, DIF(5, 5, 5, 5, 5, 5), "ai"))
    ev("ev_suggested_inflated_pulled_back",
       "The same inflated suggestion on a task that took 2 working days for someone at 3 days per typical task: "
       "surprise 2 / (3 x 4) = 1/6, signal clamped at -1, suggestion weight 1/2: x 2/3 -> 800 cu.",
       R(X(base, completed_date="2026-03-03"), DIF(5, 5, 5, 5, 5, 5), "ai"), person_pace="3")
    ev("ev_lead_rating_slow_task",
       "Lead-rated typical task that took 9 days at a usual 1 day per typical task: signal caps at 1, lead weight "
       "1/4: x 5/4 -> 375 cu.", R(base, DIF()), person_pace="1")
    ev("ev_lead_rating_usual_pace", "The same task at a usual 9 days per typical task: surprise 1, no change.",
       R(base, DIF()), person_pace="9")
    ev("ev_shared_task_no_time", "Two assignees: no single pace applies, time is not used.",
       R(X(base, assignees=["u1", "u2"]), DIF()), person_pace="1")
    ev("ev_no_difficulty", "No difficulty: the section 10 units (here a capped 1300) unchanged.", base,
       fallback_cu=1300)
    ev("ev_difficulty_without_source", "A difficulty with no source counts as a suggestion (bounded).",
       X(base, difficulty=DIF(4, 4, 4, 4, 4, 4)))
    ev("ev_huge_loc_trivial_task",
       "Trivial task (every factor 1) with 60,000 hand-written lines: the code signal caps at 1, so lines move "
       "effort by at most 9/8.",
       R(base, DIF(1, 1, 1, 1, 1, 1), code={"u1": CODE(50000, 10000)}), code_baseline="100")
    ev("ev_generated_only_commits", "Only generated lines (lockfile): no hand-written lines, no code signal.",
       R(base, DIF(), code={"u1": CODE(4000, 1000, 5000)}), code_baseline="100")
    ev("ev_everything_at_maximum",
       "Lead-rated 5 on every factor, slow against the person's pace and far above the code baseline: "
       "x 5/4 (time) x 9/8 (code), the largest effort the model allows.",
       R(X(base, completed_date="2026-03-31"), DIF(5, 5, 5, 5, 5, 5), code={"u1": CODE(100000)}),
       code_baseline="10", person_pace="1/10")
    ev("ev_code_heavy_ai_ignored", "Heavy AI: lines are cheap, so code is shown but not counted.",
       R(base, DIF(), ai_leverage="heavy", code={"u1": CODE(5000)}), code_baseline="100")
    ev("ev_code_bounded_scope",
       "Rule suggestion scope 5, novelty 2, skill 5, iteration 4, coordination 3, risk 4: prior capped at 4, so "
       "lines are per bounded scope S' = 4 / 1.65 = 80/33, not per 25/4: 3 lines vs baseline 1 give code factor "
       "1 + (lg(1 + 99/80) - 1)/8, the same as at scope 4 (regression, seed -951496473; 1.5.1).",
       R(base, DIF(5, 2, 5, 4, 3, 4), "rule", code={"u1": CODE(0, 3)}), code_baseline="1")
    ev("ev_code_no_baseline", "Code without a project baseline (fewer than 5 code tasks): not counted.",
       R(base, DIF(), code={"u1": CODE(5000)}))

    # ------------------------------------------------------------ 25.7 task assessment
    def assess(id, desc, tasks, tid, events=None):
        case(id, "task_assessment", desc, "taskAssessment",
             {"project": {"id": "p1", "owner_id": "lead", "tasks": tasks, "events": events or []},
              "task_id": tid, "as_of": AS_OF, "calendar": CAL})

    t_a = T("a", "done", None, "2026-03-02", "2026-03-03", "2026-03-09", "2026-03-06", assignees=["u1"])
    assess("assess_owner_formula",
           "Due Fri 6 Mar, finished Mon 9 Mar: 1 working day late -> 85; one review bounce, nothing expected "
           "-> 75. Score (40 x 85 + 30 x 75) / 70 = 565/7 = 80.7 -> 81, band 4.", [t_a], "a",
           [ev_at("a", "in_progress", "in_review", "2026-03-05"),
            ev_at("a", "in_review", "in_progress", "2026-03-05", "11", "lead"),
            ev_at("a", "in_progress", "in_review", "2026-03-06"), ev_at("a", "in_review", "done", "2026-03-09")])
    assess("assess_no_due_date",
           "No due date: timeline is not scored (and not counted against anyone); rework alone gives 100.",
           [T("b", "done", None, "2026-03-02", "2026-03-03", "2026-03-09", assignees=["u1"])], "b")
    assess("assess_expected_rounds_not_rework",
           "A video edit rated iteration 5 (7 rounds expected) bounced back from review 6 times: no rework beyond "
           "what was expected -> 100; on time.",
           [R(T("c", "done", None, "2026-03-02", "2026-03-03", "2026-03-20", "2026-03-20", assignees=["u1"]),
              DIF(4, 2, 3, 5, 2, 2), "ai")], "c",
           [e for k in range(6) for e in (ev_at("c", "in_progress", "in_review", f"2026-03-{9 + k:02d}"),
                                          ev_at("c", "in_review", "in_progress", f"2026-03-{9 + k:02d}", "15"))])
    t_e = T("e", "done", None, "2026-03-02", "2026-03-03", "2026-03-13", "2026-03-13", assignees=["u1"])
    assess("assess_baseline_only_lead_moves",
           "Due 6 Mar; a lead moved it to 10 Mar on 5 Mar (counts); the assignee moved it to 13 Mar on 9 Mar "
           "(ignored). Finished 13 Mar: 3 working days late -> 55; re-opened once -> 75.", [t_e], "e",
           [ev_due("e", "2026-03-06", "2026-03-10", "2026-03-05T10:00:00Z", "lead", "team_lead"),
            ev_due("e", "2026-03-10", "2026-03-13", "2026-03-09T10:00:00Z", "u1", "member"),
            ev_at("e", "in_progress", "done", "2026-03-11"), ev_at("e", "done", "in_progress", "2026-03-12"),
            ev_at("e", "in_progress", "done", "2026-03-13")])
    assess("assess_open_late_provisional",
           "Open and due 20 Mar, as of 2 Apr: 9 working days late so far -> 0, provisional.",
           [T("f", "in_progress", None, "2026-03-02", "2026-03-03", due="2026-03-20", assignees=["u1"])], "f")
    assess("assess_revisions_only_raise",
           "An entered revisions count of 3 above the 1 observed bounce: 3 rounds; a missing count would have "
           "left 1.", [X(t_a, revisions=3)], "a",
           [ev_at("a", "in_review", "in_progress", "2026-03-05")])

    # ------------------------------------------------------------ 26.1 project contribution
    def contrib(id, desc, tasks, events=None, **kw):
        pj = {"id": "p1", "owner_id": "lead", "tasks": tasks, "events": events or []}
        if "code_unlinked" in kw:
            pj["code_unlinked"] = kw.pop("code_unlinked")
        case(id, "contribution", desc, "projectContribution",
             {"project": pj, "as_of": AS_OF, "as_of_at": AS_OF_AT, "calendar": CAL, **kw})

    def D(id, who, pts=None, done="2026-03-10", due="2026-03-12", status="done", start="2026-03-03"):
        return T(id, status, pts, "2026-03-02", start if status != "todo" else None,
                 done if status == "done" else None, due, assignees=who)

    plain = [D("a", ["u1"], 100), D("b", ["u1"], 200), D("c", ["u2"], 300), D("d", ["u2"], 500),
             D("e", ["u3"], 800), D("f", ["u3"], None, status="todo")]
    contrib("contrib_no_difficulty_anywhere",
            "No task has a difficulty: effort is the section 10 units (median 3 points = 3 units), shares are "
            "units / total.", plain)
    contrib("contrib_one_person", "One person did everything: share 1, 100%; 2 tasks, low confidence.",
            [R(D("a", ["u1"]), DIF(4, 3, 3, 3, 3, 3)), R(D("b", ["u1"]), DIF(2, 3, 3, 3, 3, 3))])
    contrib("contrib_three_way_tie", "Three people with equal effort: thirds, shown 34, 33, 33 (largest "
            "remainder, ties by id).", [R(D(x, [x]), DIF()) for x in ("u1", "u2", "u3")])
    contrib("contrib_shared_tasks",
            "A rated task of 750 cu shared by three people (250 each, 10.4) plus solo work.",
            [R(D("a", ["u3", "u1", "u2"]), DIF(4, 3, 3, 3, 3, 3)), R(D("b", ["u1"]), DIF(2, 3, 3, 3, 3, 3)),
             R(D("c", ["u2"]), DIF(3, 4, 4, 3, 3, 3))])
    mixed = ([R(D(f"k{i}", ["u1"]), DIF(3, 3, 3, 3, 3, 3), code={"u1": CODE(100 + 50 * i, 20)}) for i in range(5)]
             + [R(D("hard", ["u2"]), DIF(4, 5, 5, 3, 4, 4), code={"u2": CODE(700, 100)}),
                R(D("trivial", ["u3"]), DIF(1, 1, 1, 1, 1, 1), code={"u3": CODE(30000, 5000)}),
                R(D("design", ["u4"]), DIF(3, 3, 4, 5, 3, 2)), D("old", ["u4"], 500)])
    contrib("contrib_bands_and_code_baseline",
            "Seven code tasks give the project baseline (median 270 lines per scope unit: five typical tasks, a "
            "hard one and a trivial one with 35,000 lines, whose code signal caps so its effort moves by 9/8 at "
            "most); a design task and an unrated points task. u1's five tasks all took the same time, so no task "
            "is a surprise against u1's own pace. Bands per person.", mixed)
    contrib("contrib_expected_vs_earned",
            "Open work counts in the expected share: u1 carries 3 of 5 rated tasks (planned) but has delivered 1 "
            "of 3 done.",
            [R(D("a", ["u1"]), DIF(3, 3, 3, 3, 3, 3)), R(D("b", ["u1"], status="in_progress"), DIF(4, 3, 3, 3, 3, 3)),
             R(D("c", ["u1"], status="todo"), DIF(3, 3, 3, 3, 3, 3)), R(D("d", ["u2"]), DIF(3, 3, 3, 3, 3, 3)),
             R(D("e", ["u2"]), DIF(3, 4, 3, 3, 3, 3))], people=["u1", "u2", "u3"])
    held = X(D("h", ["u2"], done="2026-03-31"), created_at="2026-03-31T07:59:30Z", created_date="2026-03-31")
    held["completed_at"] = "2026-03-31T08:00:00Z"
    contrib("contrib_period_waiting_unassigned",
            "March only, as of 31 Mar: a task finished in February is out; one closed 30 s after creation waits "
            "24 h; an unassigned done task is reported apart and is in nobody's share.",
            [R(D("a", ["u1"]), DIF()), R(D("b", ["u1"], done="2026-02-20", start="2026-02-16"),
                                         DIF(5, 3, 3, 3, 3, 3)), held,
             R(D("u", []), DIF(4, 3, 3, 3, 3, 3)), R(D("c", ["u2"]), DIF(2, 3, 3, 3, 3, 3))],
            [ev_status("h", "todo", "done", "2026-03-31T08:00:00Z")], period=MARCH, as_of="2026-03-31",
            as_of_at="2026-03-31T12:00:00Z")
    contrib("contrib_nothing_done", "Nothing done: no shares (no_delivered_work); expected shares still shown.",
            [R(D("a", ["u1"], status="todo"), DIF()), R(D("b", ["u2"], status="in_progress"), DIF(4, 3, 3, 3, 3, 3))])
    contrib("contrib_suggested_and_lead",
            "AI and rule suggestions count, bounded: u1's AI rating of scope 5 and hard factors is capped at 4 "
            "typical tasks; u2's rule rating counts as given (inside the bounds); u2's lead-rated task is unbounded.",
            [R(D("a", ["u1"]), DIF(5, 4, 4, 3, 3, 3), "ai"), R(D("b", ["u2"]), DIF(2, 2, 2, 2, 2, 2), "rule"),
             R(D("c", ["u2"]), DIF(5, 4, 3, 3, 3, 3), "lead")])
    # Same ratings for u1 and u2; every one of u2's cycle times is twice u1's (all-days calendar keeps it exact).
    every_day = {"working_weekdays": [1, 2, 3, 4, 5, 6, 7], "holidays": []}
    s0 = date(2026, 3, 2)
    pace_tasks = []
    for i, (dif, days) in enumerate([(DIF(3, 3, 3, 3, 3, 3), 2), (DIF(4, 3, 3, 3, 3, 3), 3),
                                     (DIF(3, 4, 4, 3, 3, 3), 2), (DIF(2, 3, 3, 3, 3, 3), 4),
                                     (DIF(4, 4, 3, 3, 3, 3), 6), (DIF(3, 3, 3, 3, 3, 3), 1)]):
        for who, k in (("u1", 1), ("u2", 2)):
            st = s0 + timedelta(days=3 * i)
            pace_tasks.append(R(T(f"{who}{i}", "done", None, "2026-03-01", st.isoformat(),
                                  (st + timedelta(days=k * days - 1)).isoformat(), assignees=[who]), dif))
    case("contrib_slow_pace_same_credit", "contribution",
         "u1 and u2 do tasks with identical ratings; every one of u2's took twice as long. Each person's pace is "
         "their own median, so u2's slowness is attributed to u2, not to the tasks: equal effort, equal shares. "
         "Within each person, the scope-2 task that took longest relative to its rating earns more and the quick "
         "ones less. Calendar: every day a working day.", "projectContribution",
         {"project": {"id": "p1", "tasks": pace_tasks, "events": []}, "as_of": AS_OF, "as_of_at": AS_OF_AT,
          "calendar": every_day})
    contrib("contrib_unlinked_code",
            "Commits with no task key: u1 has 3,000 unlinked hand-written lines on top of the 1,500 cu earned, "
            "600 lines per typical task against a baseline of 220: signal lg(3.73) - 1 = 0.86, bonus 1500 x 0.86 "
            "/ 16 -> 81 cu (at most 1/16, half the per-task code cap); u2's unlinked lines are all generated; u3 "
            "earned nothing, so unlinked code earns nothing.",
            mixed[:5] + [R(D("z", ["u2"]), DIF())],
            code_unlinked={"u1": CODE(2500, 500), "u2": CODE(800, 0, 800, 3, 2, 0), "u3": CODE(5000)},
            people=["u3"])

    # ------------------------------------------------------------ 26.2-26.5 leaderboards
    cal = Calendar(CAL)
    m2 = date(2026, 3, 2)

    def gen_board(seed, spec, n_projects=3):
        """spec: [(person, categories, n_tasks, projects)]. Returns projects with tasks and events."""
        r = Sfc32(seed)
        pids = [f"p{i + 1}" for i in range(n_projects)]
        tasks = {p: [] for p in pids}
        events = {p: [] for p in pids}
        everyone = [s[0] for s in spec]
        k = 0
        for who, cats, n, projs in spec:
            for _ in range(n):
                k += 1
                tid = f"t{k:03d}"
                pj = projs[r.index(len(projs))]
                di = 1 + r.index(20)
                due = cal.date_of_index(m2, di)
                open_ = r.index(8) == 0
                ci = min(23, max(1, di + r.index(9) - 3))
                comp = cal.date_of_index(m2, ci)
                start = cal.date_of_index(m2, max(1, ci - 1 - r.index(4)))
                who_all = [who]
                if r.index(6) == 0:
                    other = everyone[r.index(len(everyone))]
                    if other != who:
                        who_all.append(other)
                t = T(tid, "in_progress" if open_ else "done", None, "2026-02-20", start.isoformat(),
                      None if open_ else comp.isoformat(), due.isoformat(), assignees=who_all)
                t["category"] = cats[r.index(len(cats))]
                t["difficulty"] = DIF(*[1 + r.index(5) for _ in range(6)])
                t["difficulty_source"] = ["lead", "lead", "ai", "rule"][r.index(4)]
                t["ai_leverage"] = ["none", "partial", "heavy"][r.index(3)]
                if t["category"] in ("build", "fix"):
                    t["code"] = {who: CODE(20 + r.index(800), r.index(200), r.index(50), 1 + r.index(9),
                                           1 + r.index(6), r.index(2))}
                c = comp.isoformat()
                for b in range(r.index(4) - 1):          # review bounces (0-2)
                    events[pj] += [ev_status(tid, "in_progress", "in_review", f"{c}T0{b + 1}:00:00Z", who),
                                   ev_status(tid, "in_review", "in_progress", f"{c}T0{b + 1}:30:00Z", "lead")]
                if not open_:
                    reviewer = everyone[r.index(len(everyone))]
                    events[pj].append(ev_status(tid, "in_review", "done", f"{c}T10:00:00Z", reviewer))
                    if r.index(10) == 0:
                        events[pj].append(ev_status(tid, "done", "in_progress", f"{c}T11:00:00Z", who))
                tasks[pj].append(t)
        return [{"id": p, "owner_id": "lead", "tasks": tasks[p], "events": events[p]} for p in pids]

    eng = ["build", "fix"]
    spec = ([("e1", eng, 9, ["p1", "p2", "p3"])] + [(f"e{i}", eng, 6 + i, ["p1"]) for i in (2, 3, 4)] +
            [("e5", eng, 3, ["p1"]), ("e6", eng, 7, ["p2"])] +
            [(f"d{i}", ["design"], 6 + (i % 3), ["p1", "p2", "p3"]) for i in range(1, 6)] +
            [("w1", ["write"], 7, ["p2"]), ("w2", ["write"], 6, ["p3"]), ("x1", ["build", "design"], 8, ["p2"])])
    projects = gen_board("board|families", spec)
    people = ([{"id": s[0]} for s in spec if s[0] not in ("d3", "w2", "x1")] +
              [{"id": "d3", "available_days": 12}, {"id": "w2", "available_days": 8},
               {"id": "x1", "role_family": "operations"}])
    board = {"period": MARCH, "as_of": AS_OF, "as_of_at": AS_OF_AT, "calendar": CAL, "projects": projects,
             "people": people, "category_families": FAMILIES, "draws": 200}
    case("org_board_role_families", "org_board",
         "15 people: engineering and design (5 eligible each) are normalised within their family; writing (w1 "
         "eligible, w2 with 8 available days not) and x1 (set role operations) are too small and are normalised "
         "against the whole organisation; e5 has too few tasks; e1 works on three projects; d3 is part-time (12 "
         "available days). Synthetic, seed board|families.", "orgLeaderboard", board)
    case("org_board_no_shrinkage", "org_board", "The same board with shrinkage off.", "orgLeaderboard",
         {**board, "shrinkage": False})
    case("org_board_no_families", "org_board",
         "No category families and no set roles: everyone is normalised against the organisation.",
         "orgLeaderboard", {**board, "category_families": {},
                            "people": [{k: v for k, v in p.items() if k != "role_family"} for p in people]})
    small = gen_board("board|small", [("a1", eng, 6, ["p1"]), ("a2", eng, 7, ["p1"]), ("a3", ["design"], 6, ["p1"]),
                                      ("a4", ["write"], 8, ["p1"])], 1)
    small_in = {"period": MARCH, "as_of": AS_OF, "as_of_at": AS_OF_AT, "calendar": CAL, "projects": small,
                "people": [{"id": f"a{i}"} for i in range(1, 5)], "category_families": FAMILIES, "draws": 200}
    case("org_board_hidden_small", "org_board",
         "Four eligible people: computed but not visible (min 5); shrinkage uses the floors.", "orgLeaderboard",
         small_in)
    case("org_board_in_progress", "org_board",
         "The families board read on 20 Mar: due dates after 19 Mar are not yet counted, the help target is "
         "scaled to 20/31 of the month and available days run to 20 Mar.", "orgLeaderboard",
         {**board, "as_of": "2026-03-20", "as_of_at": "2026-03-20T18:00:00Z"})
    case("project_board_members", "project_board",
         "The organisation board filtered to the people with counted work in p2 and ranked among them; scores, "
         "components and intervals equal the organisation board's.", "projectLeaderboard",
         {**board, "project_id": "p2"})
    case("project_board_hidden", "project_board",
         "A project with 4 eligible members: computed, not visible.", "projectLeaderboard",
         {**small_in, "project_id": "p1"})
