"""Difficulty-weighted effort value and task assessment (MATH_SPEC.md 25), project contribution, output per available
day and the organisation and project leaderboards (26).

Everything is computed from what Reckon records (tasks, status events, GitHub stats); optional inputs never lower a
number when missing. Exact: Fractions and integers only. The leaderboard interval uses the shared sfc32 stream (2.3),
so TypeScript reproduces it bit for bit.
"""
from __future__ import annotations

from fractions import Fraction as F

from metrics import Calendar, cycle_time_days, d, fmt1, frac, quantile_type1, round_half_even
from rng import Sfc32
from score import (
    LEAD_ROLES, beta_binomial_prior, category_of, earns_now, effective_due, effort_units, mid_rank_percentile,
    score_detail, share,
)
from work import largest_remainder, norm_status

# ---------------------------------------------------------------- 25 constants
FACTORS = ["scope", "novelty", "skill", "iteration", "coordination", "risk"]
DIFFICULTY_FACTORS = FACTORS[1:]
SCOPE_MULT = {1: F(4, 25), 2: F(2, 5), 3: F(1), 4: F(5, 2), 5: F(25, 4)}       # x 5/2 per level
STEP = {"novelty": F(6, 5), "skill": F(6, 5), "iteration": F(5, 4), "coordination": F(11, 10), "risk": F(11, 10)}
AI_MULT = {"none": F(1), "partial": F(3, 4), "heavy": F(1, 2)}
EXPECTED_ROUNDS = {1: 0, 2: 1, 3: 2, 4: 4, 5: 7}     # 1 + rounds = 1, 2, 3, 5, 8
SUGGESTED_INDEX = (F(1, 2), F(2))                     # a suggested rating's difficulty index is clamped to this
SUGGESTED_PRIOR = (F(1, 4), F(4))                     # and its whole prior (scope x index x AI) to this
TIME_WEIGHT = {"lead": F(1, 4), "suggested": F(1, 2)}  # how far observed time may move the prior: (1 + w)^(+-1)
PACE_MIN_TASKS = 5
CODE_STEP = F(1, 8)                                   # task code evidence: at most x 9/8
UNLINKED_STEP = F(1, 16)                              # project-level code: at most half of that
CODE_MIN_TASKS = 5
TYPICAL_CU = 300
BANDS = ["very_light", "light", "standard", "hard", "very_hard", "unrated"]
BAND_LIMITS = [("very_light", F(1, 2)), ("light", F(3, 4)), ("standard", F(4, 3)), ("hard", F(2))]
LATE_PENALTY = 15          # points per working day late (the owner's tracker: 15 per day)
REWORK_PENALTY = 25        # points per rework round beyond the expected rounds (the owner's tracker: 25 per cycle)
ASSESS_WEIGHTS = {"timeline": 40, "rework": 30}
ASSESS_BANDS = [(90, 5), (75, 4), (60, 3), (40, 2)]

# ---------------------------------------------------------------- 26 constants
BOARD_COMPONENTS = ["output", "difficulty", "reliability", "quality", "collaboration"]
BOARD_WEIGHTS = {"output": 40, "difficulty": 10, "reliability": 25, "quality": 15, "collaboration": 10}
MIN_TASKS = 5
MIN_DAYS = 10
MIN_PEOPLE = 5
MIN_FAMILY = 5
SHRINK_MIN_PEOPLE = 5
PRIOR_FLOOR_DAYS = F(5)
BOARD_DRAWS = 400
HELP_TARGET = 4
TWO32 = 1 << 32
CODE_KEYS = ["additions", "deletions", "generated_lines", "files", "commits", "prs_merged"]


# ---------------------------------------------------------------- 25.5 piecewise-linear log2

def lg(x: F) -> F:
    """log2 interpolated linearly between powers of two (Mitchell 1962): exact for rationals, equal to log2 at 2^k."""
    if x < 1:
        raise ValueError("lg needs x >= 1")
    k, p = 0, 1
    while 2 * p <= x:
        p *= 2
        k += 1
    return k + x / p - 1


def slg(q: F) -> F:
    """Signed lg: lg(q) for q >= 1, -lg(1/q) below; antisymmetric, so q and 1/q move by the same amount."""
    return lg(q) if q >= 1 else -lg(1 / q)


def clamp(x: F, lo: F, hi: F) -> F:
    return lo if x < lo else hi if x > hi else x


def sym_factor(w: F, s: F) -> F:
    """1 + w s for s >= 0, 1 / (1 - w s) below: symmetric on a log scale, (1 + w)^(+-1) at s = +-1."""
    return 1 + w * s if s >= 0 else 1 / (1 - w * s)


def _int(x, name: str, lo: int = 0, hi: int | None = None) -> int:
    if isinstance(x, bool) or not isinstance(x, int) or x < lo or (hi is not None and x > hi):
        raise ValueError(f"{name} must be an integer in [{lo}, {hi}]")
    return x


def rubric(task: dict) -> tuple[dict | None, str]:
    """(difficulty, source): source 'lead' (confirmed), 'suggested' (ai, rule or unknown) or 'absent'."""
    dif = task.get("difficulty")
    if dif is None:
        return None, "absent"
    if not isinstance(dif, dict) or set(dif) != set(FACTORS):
        raise ValueError(f"task {task['id']}: difficulty needs exactly {FACTORS}")
    for k in FACTORS:
        _int(dif[k], f"difficulty.{k}", 1, 5)
    return dif, "lead" if task.get("difficulty_source") == "lead" else "suggested"


def ai_of(task: dict) -> str:
    a = task.get("ai_leverage")
    if a is None:
        return "none"
    if a not in AI_MULT:
        raise ValueError(f"task {task['id']}: unknown ai_leverage {a!r}")
    return a


def stat_lines(c: dict) -> int:
    a = _int(c.get("additions", 0), "additions")
    dl = _int(c.get("deletions", 0), "deletions")
    g = _int(c.get("generated_lines", 0), "generated_lines")
    return max(0, a + dl - g)


def hand_lines(task: dict) -> int:
    """Hand-written changed lines: per person max(0, additions + deletions - generated_lines), summed."""
    code = task.get("code") or {}
    return sum(stat_lines(code[pid]) for pid in sorted(code))


def band_of(index: F | None) -> str:
    if index is None:
        return "unrated"
    for name, lim in BAND_LIMITS:
        if index < lim:
            return name
    return "very_hard"


def prior_of(task: dict) -> dict | None:
    """25.3: the rubric prior (scope x difficulty index x AI), with the bounds on suggested ratings."""
    dif, src = rubric(task)
    if dif is None:
        return None
    parts = {"scope": SCOPE_MULT[dif["scope"]]}
    index = F(1)
    for k in DIFFICULTY_FACTORS:
        parts[k] = STEP[k] ** (dif[k] - 3)
        index *= parts[k]
    parts["ai"] = AI_MULT[ai_of(task)]
    clamped = False
    if src == "suggested":
        ci = clamp(index, *SUGGESTED_INDEX)
        clamped = ci != index
        index = ci
    prior = parts["scope"] * index * parts["ai"]
    if src == "suggested":
        cp = clamp(prior, *SUGGESTED_PRIOR)
        clamped = clamped or cp != prior
        prior = cp
    # 25.5: the scope multiplier the (bounded) prior implies; equals parts["scope"] unless the prior bound acted
    scope = prior / (index * parts["ai"])
    return {"dif": dif, "source": src, "parts": parts, "index": index, "prior": prior, "clamped": clamped,
            "scope": scope}


def cycle_of(task: dict, cal: Calendar) -> int | None:
    if task["status"] != "done" or not task.get("completed_date") or not task.get("started_date"):
        return None
    return cycle_time_days(cal, d(task["started_date"]), d(task["completed_date"]))


def solo(task: dict) -> str | None:
    a = sorted(set(task.get("assignees") or []))
    return a[0] if len(a) == 1 else None


def effort_value(task: dict, fallback_cu: int = TYPICAL_CU, cal: Calendar | None = None,
                 person_pace: F | None = None, code_baseline: F | None = None) -> dict:
    """25.6: effort of one task in hundredths of an effort unit. Tasks without a rubric keep their section 10/21
    units (`fallback_cu`)."""
    pr = prior_of(task)
    if pr is None:
        return {"basis": "units", "difficulty_source": "absent", "effort_cu": fallback_cu,
                "effort": frac(F(fallback_cu)), "prior": None, "prior_clamped": False, "difficulty_index": None,
                "difficulty_posterior": None, "band": "unrated", "multiplier_parts": None, "evidence_factor": None,
                "evidence": None}
    cal = cal or Calendar({})
    # 25.4 time: observed cycle time against the person's own pace (days per typical task), within-person centred
    cyc = cycle_of(task, cal)
    q = s = None
    if cyc is None:
        t_reason = "no_cycle_time"
    elif solo(task) is None:
        t_reason = "shared_task"
    elif person_pace is None:
        t_reason = "no_pace"
    else:
        t_reason = None
        q = F(cyc) / (person_pace * pr["prior"])
        s = clamp(slg(q), F(-1), F(1))
    w = TIME_WEIGHT[pr["source"]]
    m_time = F(1) if s is None else sym_factor(w, s)
    # 25.5 code: hand-written lines per (bounded) scope unit against the project's median, upward only
    lines = hand_lines(task)
    c_sig, c_reason = None, None
    if not task.get("code"):
        c_reason = "no_code"
    elif lines == 0:
        c_reason = "no_hand_written_lines"
    elif ai_of(task) == "heavy":
        c_reason = "ai_heavy"
    elif code_baseline is None:
        c_reason = "no_baseline"
    else:
        x = F(lines) / pr["scope"]
        c_sig = clamp(lg(1 + x / code_baseline) - 1, F(0), F(1))
    e_code = 1 + CODE_STEP * (c_sig or 0)
    ev = m_time * e_code
    exact = TYPICAL_CU * pr["prior"] * ev
    post = pr["index"] * m_time
    return {"basis": "difficulty", "difficulty_source": pr["source"], "effort_cu": round_half_even(exact),
            "effort": frac(exact), "prior": frac(pr["prior"]), "prior_clamped": pr["clamped"],
            "difficulty_index": frac(pr["index"]), "difficulty_posterior": frac(post), "band": band_of(post),
            "multiplier_parts": {k: frac(v) for k, v in pr["parts"].items()}, "evidence_factor": frac(ev),
            "evidence": {"cycle_days": cyc, "person_pace": frac(person_pace), "time_surprise": frac(q),
                         "time_signal": frac(s), "time_weight": frac(w), "time_factor": frac(m_time),
                         "time_reason": t_reason, "code_lines": lines, "code_signal": frac(c_sig),
                         "code_factor": frac(e_code), "code_reason": c_reason}}


def effort_value_case(inp: dict) -> dict:
    """Golden wrapper: {task, fallback_cu?, calendar?, person_pace?, code_baseline?}."""
    pp, cb = inp.get("person_pace"), inp.get("code_baseline")
    return effort_value(inp["task"], inp.get("fallback_cu", TYPICAL_CU), Calendar(inp.get("calendar", {})),
                        None if pp is None else F(pp), None if cb is None else F(cb))


# ---------------------------------------------------------------- 25.4 pace (per person, across the given projects)

def exact_median(vals: list[F]) -> F:
    v = sorted(vals)
    n = len(v)
    return v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2


def work_items(project: dict) -> list[dict]:
    return [t for t in project["tasks"] if t.get("parent_id") is None and t["status"] != "cancelled"]


def paces(projects: list[dict], cal: Calendar) -> dict:
    """Per person: days per typical task = exact median of cycle days / prior over their solo, rated, finished tasks
    (at least 5); plus the workspace median over every such task."""
    per: dict[str, list[F]] = {}
    for pj in projects:
        for t in work_items(pj):
            pr, cyc, who = prior_of(t), cycle_of(t, cal), solo(t)
            if pr is None or cyc is None or who is None:
                continue
            per.setdefault(who, []).append(F(cyc) / pr["prior"])
    allv = [x for v in per.values() for x in v]
    return {"people": {p: {"tasks": len(v), "pace": exact_median(v) if len(v) >= PACE_MIN_TASKS else None}
                       for p, v in per.items()},
            "workspace": exact_median(allv) if allv else None, "tasks": len(allv)}


def project_effort(project: dict, pc: dict, cal: Calendar) -> dict:
    """Effort value of every work item of a project, with the project's code baseline (25.5)."""
    items = work_items(project)
    units = effort_units(project)["units_cu"]
    dens = []
    for t in items:
        pr = prior_of(t)
        if t["status"] == "done" and pr is not None and ai_of(t) != "heavy" and hand_lines(t) > 0:
            dens.append(F(hand_lines(t)) / pr["scope"])
    base = exact_median(dens) if len(dens) >= CODE_MIN_TASKS else None
    values = {}
    for t in items:
        who = solo(t)
        pace = pc["people"].get(who, {}).get("pace") if who else None
        values[t["id"]] = effort_value(t, units[t["id"]], cal, pace, base)
    return {"code_baseline": base, "code_baseline_tasks": len(dens), "values": values}


# ---------------------------------------------------------------- 25.7 task assessment

def rework_rounds(pj: dict, t: dict) -> dict:
    """Observed from the event log: review bounces (in_review -> anything but done/cancelled) and re-opens
    (done -> anything but cancelled). `revisions`, when entered, can only raise the count."""
    bounces = reopens = 0
    for e in pj.get("events") or []:
        if e["task_id"] != t["id"] or e["type"] != "status":
            continue
        f, to = norm_status(e.get("from")), norm_status(e.get("to"))
        if f == "in_review" and to not in ("in_review", "done", "cancelled"):
            bounces += 1
        elif f == "done" and to not in ("done", "cancelled"):
            reopens += 1
    rev = t.get("revisions")
    if rev is not None:
        _int(rev, "revisions")
    return {"bounces": bounces, "reopens": reopens, "revisions": rev, "rounds": max(bounces + reopens, rev or 0)}


def task_assessment(pj: dict, t: dict, as_of: str, cal: Calendar, lead_roles: list[str]) -> dict:
    pr = prior_of(t)
    done = t["status"] == "done" and bool(t.get("completed_date"))
    due = effective_due(pj, t, lead_roles)
    if due is None:
        late, tl = None, None
    else:
        late = cal.between(d(due), d(t["completed_date"] if done else as_of))
        tl = max(0, 100 - LATE_PENALTY * late)
    rr = rework_rounds(pj, t)
    expected = EXPECTED_ROUNDS[pr["dif"]["iteration"]] if pr else 0
    excess = max(0, rr["rounds"] - expected)
    rw = max(0, 100 - REWORK_PENALTY * excess)
    comps = {"timeline": tl, "rework": rw}
    ws = sum(ASSESS_WEIGHTS[k] for k, v in comps.items() if v is not None)
    score = F(sum(ASSESS_WEIGHTS[k] * v for k, v in comps.items() if v is not None), ws)
    band = next((b for lim, b in ASSESS_BANDS if score >= lim), 1)
    return {"done": done, "provisional": not done, "due": due, "days_late": late, "timeline": tl, **rr,
            "expected_rounds": expected, "excess_rounds": excess, "rework": rw, "score": frac(score),
            "score_display": round_half_even(score), "band_1_5": band,
            "not_scored": [] if tl is not None else ["timeline_no_due_date"]}


def task_assessment_case(inp: dict) -> dict:
    pj = inp["project"]
    t = next(x for x in pj["tasks"] if x["id"] == inp["task_id"])
    return task_assessment(pj, t, inp["as_of"], Calendar(inp.get("calendar", {})), inp.get("lead_roles", LEAD_ROLES))


# ---------------------------------------------------------------- 26.1 project contribution

def project_contribution(inp: dict) -> dict:
    pj = inp["project"]
    as_of_at, as_of = inp["as_of_at"], inp["as_of"]
    cal = Calendar(inp.get("calendar", {}))
    lead_roles = inp.get("lead_roles", LEAD_ROLES)
    per = inp.get("period")
    p0, p1 = (d(per["start"]), d(per["end"])) if per else (None, None)
    pc = paces([pj] + [x for x in inp.get("context_projects", []) if x["id"] != pj["id"]], cal)
    pe = project_effort(pj, pc, cal)
    base_m = pe["code_baseline"]
    rows: dict[str, dict] = {}

    def row(pid: str) -> dict:
        if pid not in rows:
            rows[pid] = {"person_id": pid, "earned_cu": 0, "planned_cu": 0, "rated_cu": 0, "tasks_done": 0,
                         "unlinked_code_bonus_cu": 0, "by_difficulty_band": {b: 0 for b in BANDS},
                         "evidence": {"code": {k: 0 for k in CODE_KEYS} | {"hand_lines": 0},
                                      "code_unlinked": {k: 0 for k in CODE_KEYS} | {"hand_lines": 0},
                                      "rework_rounds": 0}}
        return rows[pid]

    for pid in inp.get("people", []):
        row(pid)
    tot_band = {b: 0 for b in BANDS}
    unassigned, n_done, rated_tasks, rated_cu, waiting, task_rows = 0, 0, 0, 0, [], []
    for t in sorted(work_items(pj), key=lambda t: t["id"]):
        ev = pe["values"][t["id"]]
        cu = ev["effort_cu"]
        assignees = sorted(set(t.get("assignees", [])))
        for pid in assignees:                                   # planned: every live work item, open or done
            row(pid)["planned_cu"] += share(cu, assignees, pid)
        if t["status"] != "done" or not t.get("completed_date"):
            continue
        cd = d(t["completed_date"])
        if per and not p0 <= cd <= p1:
            continue
        ok, why = earns_now(pj, t, as_of_at)
        if not ok:
            if why == "waiting_24h":
                waiting.append(t["id"])
            continue
        a = task_assessment(pj, t, as_of, cal, lead_roles)
        task_rows.append({"task_id": t["id"], "assignees": assignees, "effort": ev, "assessment": a})
        n_done += 1
        if ev["basis"] == "difficulty":
            rated_tasks += 1
        if not assignees:
            unassigned += cu
            continue
        tot_band[ev["band"]] += cu
        if ev["basis"] == "difficulty":
            rated_cu += cu
        for pid in assignees:
            s = share(cu, assignees, pid)
            r = row(pid)
            r["earned_cu"] += s
            r["tasks_done"] += 1
            r["by_difficulty_band"][ev["band"]] += s
            if ev["basis"] == "difficulty":
                r["rated_cu"] += s
            r["evidence"]["rework_rounds"] += a["rounds"]
            c = (t.get("code") or {}).get(pid)
            if c:
                for k in CODE_KEYS:
                    r["evidence"]["code"][k] += _int(c.get(k, 0), k)
                r["evidence"]["code"]["hand_lines"] += stat_lines(c)
    # 26.1 project-level code with no task key: a bounded bonus on what the person already earned, never a task
    unlinked = pj.get("code_unlinked") or {}
    for pid in sorted(unlinked):
        c = unlinked[pid]
        r = row(pid)
        for k in CODE_KEYS:
            r["evidence"]["code_unlinked"][k] += _int(c.get(k, 0), k)
        lines = stat_lines(c)
        r["evidence"]["code_unlinked"]["hand_lines"] += lines
        if lines > 0 and r["earned_cu"] > 0 and base_m is not None:
            x = F(lines * TYPICAL_CU, r["earned_cu"])
            sig = clamp(lg(1 + x / base_m) - 1, F(0), F(1))
            r["unlinked_code_bonus_cu"] = round_half_even(r["earned_cu"] * UNLINKED_STEP * sig)
            r["earned_cu"] += r["unlinked_code_bonus_cu"]
    total = sum(r["earned_cu"] for r in rows.values())
    planned = sum(r["planned_cu"] for r in rows.values())
    pct = largest_remainder([(pid, F(r["earned_cu"], total)) for pid, r in sorted(rows.items())]) if total else {}
    epct = largest_remainder([(pid, F(r["planned_cu"], planned)) for pid, r in sorted(rows.items())]) if planned else {}
    ws = pc["workspace"]
    people = []
    for pid, r in rows.items():
        conf = ("low" if r["tasks_done"] < MIN_TASKS else "medium" if 2 * r["rated_cu"] < r["earned_cu"] else "high")
        pp = pc["people"].get(pid, {"tasks": 0, "pace": None})
        ratio = pp["pace"] / ws if pp["pace"] is not None and ws else None
        people.append({**r, "share": frac(F(r["earned_cu"], total)) if total else None,
                       "percent": pct.get(pid) if total else None,
                       "expected_share": frac(F(r["planned_cu"], planned)) if planned else None,
                       "expected_percent": epct.get(pid) if planned else None, "confidence": conf,
                       "pace": {"tasks": pp["tasks"], "days_per_typical_task": frac(pp["pace"]),
                                "vs_workspace": frac(ratio),
                                "check": None if ratio is None else "review" if not F(1, 2) <= ratio <= 2 else "ok"}})
    people.sort(key=lambda r: (-r["earned_cu"], r["person_id"]))
    return {"schema": "reckon.contribution_result.v1", "project_id": pj["id"],
            "available": total > 0, "reason": None if total else "no_delivered_work",
            "totals": {"total_cu": total, "planned_cu": planned, "unassigned_cu": unassigned, "tasks_done": n_done,
                       "rated_tasks": rated_tasks, "rated_cu": rated_cu, "by_difficulty_band": tot_band,
                       "code_baseline": frac(base_m), "code_baseline_tasks": pe["code_baseline_tasks"],
                       "workspace_pace": frac(ws), "pace_tasks": pc["tasks"]},
            "people": people, "tasks": task_rows, "waiting_24h": waiting}


# ---------------------------------------------------------------- 26.3 gamma-Poisson shrinkage of output

def gamma_poisson_prior(days: list[int], y: list[F], phi_fn) -> tuple[F, F, str]:
    """Method-of-moments gamma prior for rates (Marshall 1991) with a compound-Poisson sampling term.

    m = sum y / sum t; s2 = sum t (y/t - m)^2 / T; v = s2 - m phi k / T; prior strength b = m / v days, capped at T
    (v <= 0 gives the cap), floored at 5 days. Fewer than 5 people or m = 0: the floor.
    """
    k, T = len(days), sum(days)
    m = sum(y, F(0)) / T
    if k < SHRINK_MIN_PEOPLE:
        return m, PRIOR_FLOOR_DAYS, "floor_fewer_than_5_people"
    if m == 0:
        return m, PRIOR_FLOOR_DAYS, "floor_no_variation"
    s2 = sum((t * (yi / t - m) ** 2 for t, yi in zip(days, y)), F(0)) / T
    v = s2 - m * phi_fn() * k / T
    if v <= 0:
        b, rule = F(T), "cap_no_excess_variance"
    else:
        b, rule = m / v, "moments"
        if b > T:
            b, rule = F(T), "cap_team_days"
    if b < PRIOR_FLOOR_DAYS:
        b, rule = PRIOR_FLOOR_DAYS, "floor"
    return m, b, rule


# ---------------------------------------------------------------- 26.2-26.5 leaderboards

def _wscore(comp: dict, weights: dict) -> F | None:
    ws = sum(weights[c] for c in BOARD_COMPONENTS if comp[c] is not None)
    return sum(weights[c] * comp[c] for c in BOARD_COMPONENTS if comp[c] is not None) / ws if ws else None


def help_given(inp: dict, pid: str) -> int:
    """23.2 counts from the event log, in [p0, min(p1, as_of)]: distinct tasks of others reviewed (in_review ->
    done) or unblocked by the person."""
    p0, p1, as_of = d(inp["period"]["start"]), d(inp["period"]["end"]), d(inp["as_of"])
    hi = min(p1, as_of)
    seen = set()
    for pj in inp["projects"]:
        byid = {t["id"]: t for t in pj["tasks"]}
        for e in pj.get("events") or []:
            t = byid.get(e["task_id"])
            if e.get("actor_id") != pid or t is None or not p0 <= d(e["date"]) <= hi:
                continue
            who = set(t.get("assignees") or [])
            if not who or pid in who:
                continue
            review = (e["type"] == "status" and norm_status(e.get("from")) == "in_review"
                      and norm_status(e.get("to")) == "done")
            if review or e["type"] == "unblocked":
                seen.add(("r" if review else "b", pj["id"], t["id"]))
    return len(seen)


def _person_data(inp: dict, person: dict, efforts: dict, projects: dict, cal: Calendar, elapsed: F) -> dict:
    pid = person["id"]
    lead_roles = inp.get("lead_roles", LEAD_ROLES)
    det = score_detail({"person_id": pid, "period": inp["period"], "as_of": inp["as_of"],
                        "as_of_at": inp["as_of_at"], "calendar": inp.get("calendar", {}),
                        "lead_roles": lead_roles, "projects": inp["projects"]})
    p0, p1, as_of = d(inp["period"]["start"]), d(inp["period"]["end"]), d(inp["as_of"])
    days = person.get("available_days")
    days = _int(days, "available_days") if days is not None else cal.index(p0, min(p1, as_of))
    fam_map = inp.get("category_families") or {}
    rows = []
    fam_cu: dict[str, int] = {}
    for r in det["rows"]:
        pj = projects[r["project_id"]]
        t = next(x for x in pj["tasks"] if x["id"] == r["task_id"])
        ev = efforts[r["project_id"]]["values"][r["task_id"]]
        e = share(ev["effort_cu"], t["assignees"], pid)
        a = task_assessment(pj, t, inp["as_of"], cal, lead_roles)
        rows.append({"e": e, "project_id": r["project_id"],
                     "idx": None if ev["difficulty_posterior"] is None else F(ev["difficulty_posterior"]),
                     "in_D": r["in_D"], "in_T": r["in_T"], "kept": r["in_D"] and a["excess_rounds"] == 0,
                     "tl": a["timeline"] if r["in_T"] else None, "rw": a["rework"]})
        cat = category_of(t)
        fam = fam_map.get(cat) if cat is not None else None
        if r["in_D"] and fam:
            fam_cu[fam] = fam_cu.get(fam, 0) + e
    set_fam = person.get("role_family")
    if set_fam:
        fam, fam_src = set_fam, "set"
    elif fam_cu:
        fam, fam_src = sorted(fam_cu.items(), key=lambda kv: (-kv[1], kv[0]))[0][0], "categories"
    else:
        fam, fam_src = None, None
    helped = help_given(inp, pid)
    target = HELP_TARGET * elapsed
    collab = 100 * min(F(helped), target) / target
    return {"id": pid, "rows": rows, "days": days, "family": fam, "family_source": fam_src, "help": helped,
            "tasks": len(rows), "collab": collab, **_sums(rows, [1] * len(rows), 1)}


def _sums(rows: list[dict], w: list[int], scale: int) -> dict:
    """Weighted sums in effort units (integer weights / scale)."""
    D = K = T = R = 0
    TL = QS = RI = F(0)
    for wi, r in zip(w, rows):
        x = wi * r["e"]
        if r["in_D"]:
            D += x
            QS += x * r["rw"]
            if r["kept"]:
                K += x
            if r["idx"] is not None:
                R += x
                RI += x * r["idx"]
        if r["in_T"]:
            T += x
            TL += x * r["tl"]
    s = 100 * scale
    return {"D": F(D, s), "K": F(K, s), "T": F(T, s), "TL": TL / (100 * s), "QS": QS / (100 * s), "R": F(R, s),
            "RI": RI / s}


def _values(p: dict, g: dict) -> dict:
    """Component values for sums `p` under the group's priors `g` (shrunk when applied)."""
    out = {}
    o = g["output"]
    out["output"] = (p["D"] + o["b"] * o["m"]) / (p["days"] + o["b"]) if o["applied"] else p["D"] / p["days"]
    out["difficulty"] = p["RI"] / p["R"] if p["R"] else None
    for c, num, den in (("reliability", "TL", "T"), ("quality", "QS", "D")):
        if not p[den]:
            out[c] = None
        elif g[c]["applied"]:
            out[c] = 100 * (p[num] + g[c]["M"] * g[c]["mu"]) / (p[den] + g[c]["M"])
        else:
            out[c] = 100 * p[num] / p[den]
    out["collaboration"] = p["collab"]
    return out


def _group(members: list[dict], shrink: bool) -> dict:
    if not shrink:
        return {c: {"applied": False, "reason": "disabled", "people": len(members)}
                for c in ("output", "reliability", "quality")}
    g = {}

    def phi():
        es = [F(r["e"], 100) for p in members for r in p["rows"] if r["in_D"]]
        return sum(x * x for x in es) / sum(es)

    m, b, rule = gamma_poisson_prior([p["days"] for p in members], [p["D"] for p in members], phi)
    g["output"] = {"applied": True, "m": m, "b": b, "rule": rule, "people": len(members)}
    for c, num, den in (("reliability", "TL", "T"), ("quality", "QS", "D")):
        grp = [p for p in members if p[den]]
        if not grp:
            g[c] = {"applied": False, "reason": "no_values", "people": 0}
            continue
        mu, M, rule = beta_binomial_prior([p[den] for p in grp], [p[num] for p in grp])
        g[c] = {"applied": True, "mu": mu, "M": M, "rule": rule, "people": len(grp)}
    return g


def _group_out(key: str, members: list[dict], g: dict) -> dict:
    sh = {}
    for c in ("output", "reliability", "quality"):
        i = g[c]
        if not i["applied"]:
            sh[c] = {"applied": False, "reason": i["reason"], "rate": None, "prior": None, "rule": None,
                     "people": i["people"]}
        else:
            rate, prior = (i["m"], i["b"]) if c == "output" else (i["mu"], i["M"])
            sh[c] = {"applied": True, "reason": None, "rate": frac(rate), "prior": frac(prior), "rule": i["rule"],
                     "people": i["people"]}
    return {"key": key, "normalised_by": "org" if key == "org" else "role_family",
            "role_family": None if key == "org" else key[len("family:"):],
            "people": sorted(p["id"] for p in members), "shrinkage": sh}


def _interval(p: dict, inp: dict, g: dict, others: dict, weights: dict, draws: int, score_display: int) -> dict:
    """18.1 adapted: Bayesian bootstrap over the person's counted tasks; everyone else stays at their value."""
    seed = f"{p['id']}|{inp['period']['start']}|{inp['as_of']}|board-ci"
    rows, n = p["rows"], len(p["rows"])
    rng = Sfc32(seed)
    scores = []
    for _ in range(draws):
        us = sorted(rng.next_u32() for _ in range(n - 1))
        gaps, prev = [], 0
        for x in us:
            gaps.append(x - prev)
            prev = x
        gaps.append(TWO32 - prev)
        s = _sums(rows, [n * x for x in gaps], TWO32)
        v = _values({**s, "days": p["days"], "collab": p["collab"]}, g)
        comp = {c: (None if v[c] is None else mid_rank_percentile(others[c] + [v[c]], v[c])) for c in BOARD_COMPONENTS}
        scores.append(_wscore(comp, weights))
    scores.sort()
    lo, hi = quantile_type1(scores, F(1, 10)), quantile_type1(scores, F(9, 10))
    lo_d, hi_d = min(round_half_even(lo), score_display), max(round_half_even(hi), score_display)
    return {"available": True, "reason": None, "level": "4/5", "draws": draws, "seed": seed, "lo": frac(lo),
            "hi": frac(hi), "lo_display": lo_d, "hi_display": hi_d, "text": f"{score_display} (likely {lo_d}–{hi_d})"}


NO_INTERVAL = {"available": False, "reason": "not_eligible", "level": "4/5", "draws": 0, "seed": None, "lo": None,
               "hi": None, "lo_display": None, "hi_display": None, "text": None}


def _board(inp: dict, project_id: str | None) -> dict:
    cal = Calendar(inp.get("calendar", {}))
    weights = inp.get("weights", BOARD_WEIGHTS)
    min_tasks = int(inp.get("min_tasks", MIN_TASKS))
    min_days = int(inp.get("min_days", MIN_DAYS))
    min_people = int(inp.get("min_people", MIN_PEOPLE))
    min_family = int(inp.get("min_family", MIN_FAMILY))
    shrink = inp.get("shrinkage", True)
    draws = int(inp.get("draws", BOARD_DRAWS))
    if draws < 1:
        raise ValueError("draws must be >= 1")
    p0, p1, as_of = d(inp["period"]["start"]), d(inp["period"]["end"]), d(inp["as_of"])
    plen = (p1 - p0).days + 1
    elapsed = F(min(max((min(as_of, p1) - p0).days + 1, 1), plen), plen)
    projects = {pj["id"]: pj for pj in inp["projects"]}
    pc = paces(inp["projects"], cal)
    efforts = {pid: project_effort(pj, pc, cal) for pid, pj in projects.items()}
    ppl = [_person_data(inp, p, efforts, projects, cal, elapsed) for p in inp["people"]]
    for p in ppl:
        p["reason"] = ("too_few_tasks" if p["tasks"] < min_tasks else
                       "too_few_available_days" if p["days"] < min_days else None)
    elig = [p for p in ppl if p["reason"] is None]
    fam_n: dict[str, int] = {}
    for p in elig:
        if p["family"]:
            fam_n[p["family"]] = fam_n.get(p["family"], 0) + 1
    for p in elig:
        f = p["family"]
        p["group"] = f"family:{f}" if f and fam_n[f] >= min_family else "org"
    groups = {}
    for key in sorted({p["group"] for p in elig}):
        members = elig if key == "org" else [p for p in elig if p["group"] == key]
        g = _group(members, shrink)
        groups[key] = (members, g, {p["id"]: _values(p, g) for p in members})
    if project_id is None:
        on_board = {p["id"] for p in ppl}
    else:
        on_board = {p["id"] for p in ppl if any(r["project_id"] == project_id for r in p["rows"])}
    scores = {}
    for p in elig:
        members, _, v = groups[p["group"]]
        comp = {}
        for c in BOARD_COMPONENTS:
            pool = [v[q["id"]][c] for q in members if v[q["id"]][c] is not None]
            x = v[p["id"]][c]
            comp[c] = None if x is None else mid_rank_percentile(pool, x)
        scores[p["id"]] = (_wscore(comp, weights), comp)
    ranked = [p["id"] for p in elig if p["id"] in on_board]
    out_rows = []
    for p in ppl:
        if p["id"] not in on_board:
            continue
        dd = p["days"]
        base = {"person_id": p["id"], "eligible": p["reason"] is None, "reason": p["reason"],
                "tasks_counted": p["tasks"], "available_days": dd, "delivered_cu": int(p["D"] * 100),
                "help_given": p["help"], "role_family": p["family"], "role_family_source": p["family_source"],
                "output_per_day": frac(p["D"] / dd) if dd else None,
                "output_display": fmt1(p["D"] / dd) if dd else None,
                "efficiency_per_day": frac(p["K"] / dd) if dd else None,
                "efficiency_display": fmt1(p["K"] / dd) if dd else None}
        if p["reason"] is not None:
            out_rows.append({**base, "rank": None, "score_0_100": None, "score_display": None,
                             "interval_80": NO_INTERVAL, "normalised_by": None, "group": None,
                             "components": {c: None for c in BOARD_COMPONENTS},
                             "component_values": {c: None for c in BOARD_COMPONENTS}})
            continue
        s, comp = scores[p["id"]]
        members, g, v = groups[p["group"]]
        others = {c: [v[q["id"]][c] for q in members if q["id"] != p["id"] and v[q["id"]][c] is not None]
                  for c in BOARD_COMPONENTS}
        sd = round_half_even(s)
        out_rows.append({**base, "rank": 1 + sum(1 for q in ranked if scores[q][0] > s), "score_0_100": frac(s),
                         "score_display": sd, "interval_80": _interval(p, inp, g, others, weights, draws, sd),
                         "normalised_by": "org" if p["group"] == "org" else "role_family", "group": p["group"],
                         "components": {c: frac(comp[c]) for c in BOARD_COMPONENTS},
                         "component_values": {c: frac(v[p["id"]][c]) for c in BOARD_COMPONENTS}})
    out_rows.sort(key=lambda r: (not r["eligible"], -(F(r["score_0_100"]) if r["eligible"] else 0), r["person_id"]))
    used = sorted({r["group"] for r in out_rows if r["group"]})
    res = {"schema": "reckon.org_leaderboard_result.v1" if project_id is None else
           "reckon.project_leaderboard_result.v1",
           "period": inp["period"], "as_of": inp["as_of"], "weights": weights, "eligible": len(ranked),
           "visible": len(ranked) >= min_people, "period_elapsed": frac(elapsed),
           "groups": [_group_out(k, groups[k][0], groups[k][1]) for k in used], "rows": out_rows}
    if project_id is not None:
        res["project_id"] = project_id
    return res


def org_leaderboard(inp: dict) -> dict:
    return _board(inp, None)


def project_leaderboard(inp: dict) -> dict:
    return _board(inp, inp["project_id"])
