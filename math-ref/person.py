"""Person-level measures (MATH_SPEC.md section 18): score interval, estimation bias, flow efficiency, score control
chart, throughput per active day.

Exact: Fractions and integers only. The one square root (estimation bias display) uses metrics.sqrt_floor, which is
integer-only. The score interval uses the shared sfc32 stream, so TypeScript reproduces it bit for bit.
"""
from __future__ import annotations

import math
from datetime import timedelta
from fractions import Fraction as F

from metrics import Calendar, cycle_time_days, d, fmt1, frac, iso, quantile_type1, round_half_even, sqrt_floor
from rng import Sfc32
from score import (
    COMPONENTS, THIN_DATA_TASKS, effort_units, score_detail, size_class, status_events, typical_cycle_days,
    weighted_score,
)

TWO32 = 1 << 32
CI_DRAWS = 2000
CI_LEVEL = (F(1, 10), F(9, 10))     # 80% interval: type-1 quantiles at 10% and 90%
MIN_TASKS = 5                       # every measure in this section needs 5 tasks (THIN_DATA_TASKS)
WINDOW_DAYS = 90
XMR_MIN_MONTHS = 6
XMR_BASELINE_MAX = 24
XMR_E2 = F(133, 50)                 # 2.66 = 3 / d2 with d2 = 1.128 for moving ranges of two
XMR_RUN = 8                         # Western Electric rule 4: 8 in a row on one side of the centre line


# ---------------------------------------------------------------- 18.1 score interval (Bayesian bootstrap)

def score_interval(inp: dict) -> dict:
    """`reckon.score.v1` (+ optional `draws`) -> 80% interval for the score by a seeded Bayesian bootstrap."""
    det = score_detail(inp)
    res, rows = det["result"], det["rows"]
    draws = int(inp.get("draws", CI_DRAWS))
    seed = f"{inp['person_id']}|{inp['period']['start']}|{inp['as_of']}|score-ci"
    n = len(rows)
    base = {"schema": "reckon.score_interval_result.v1", "person_id": inp["person_id"], "score": res["score"],
            "score_display": res["score_display"], "tasks_counted": n, "draws": draws, "seed": seed,
            "level": "4/5"}
    if res["score"] is None:
        return {**base, "available": False, "reason": "no_score", "lo": None, "hi": None, "lo_display": None,
                "hi_display": None, "degenerate_draws": 0, "text": None}
    if n < MIN_TASKS:
        return {**base, "available": False, "reason": "too_few_tasks", "lo": None, "hi": None, "lo_display": None,
                "hi_display": None, "degenerate_draws": 0, "text": None}
    weights, collab = det["weights"], det["collaboration"]
    # Estimate-accuracy ratios on a common denominator, so each draw is integer sums.
    lden = 1
    for r in rows:
        if r["ea"] is not None:
            lden = lden * r["ea"].denominator // math.gcd(lden, r["ea"].denominator)
    ea_num = [None if r["ea"] is None else int(r["ea"] * lden) for r in rows]
    rng = Sfc32(seed)
    scores, degenerate = [], 0
    for _ in range(draws):
        us = sorted(rng.next_u32() for _ in range(n - 1))
        g, prev = [], 0
        for x in us:
            g.append(x - prev)
            prev = x
        g.append(TWO32 - prev)
        sA = sD = sT = sON = sQ = sEn = sEd = 0
        for gi, r, en in zip(g, rows, ea_num):
            w = gi * r["u"]
            if r["in_A"]:
                sA += w
            if r["in_D"]:
                sD += w
                if r["q_ok"]:
                    sQ += w
                if en is not None:
                    sEn += w * en
                    sEd += w
            if r["in_T"]:
                sT += w
                if r["on_time"]:
                    sON += w
        comp = {"delivery": F(100 * sD, sA) if sA else None,
                "reliability": F(100 * sON, sT) if sT else None,
                "estimate_accuracy": F(100 * sEn, sEd * lden) if sEd else None,
                "quality": F(100 * sQ, sD) if sD else None,
                "collaboration": collab}
        s = weighted_score(comp, weights)
        if s is None:
            degenerate += 1
        else:
            scores.append(s)
    scores.sort()
    lo, hi = quantile_type1(scores, CI_LEVEL[0]), quantile_type1(scores, CI_LEVEL[1])
    sd = res["score_display"]
    lo_d, hi_d = min(round_half_even(lo), sd), max(round_half_even(hi), sd)
    return {**base, "available": True, "reason": None, "lo": frac(lo), "hi": frac(hi), "lo_display": lo_d,
            "hi_display": hi_d, "degenerate_draws": degenerate, "text": f"{sd} (likely {lo_d}–{hi_d})"}


# ---------------------------------------------------------------- shared: subject and window (18.3, 18.4)

def _subject(inp: dict) -> tuple[str | None, str | None]:
    s = inp["subject"]
    person, project = s.get("person_id"), s.get("project_id")
    if (person is None) == (project is None):
        raise ValueError("subject needs exactly one of person_id and project_id")
    return person, project


def _window_items(inp: dict):
    """Done, started work items of the subject completed in (as_of - window_days, as_of]."""
    as_of = d(inp["as_of"])
    window = int(inp.get("window_days", WINDOW_DAYS))
    if window < 1:
        raise ValueError("window_days must be >= 1")
    lo = as_of - timedelta(days=window - 1)
    person, project = _subject(inp)
    for pj in inp["projects"]:
        if project is not None and pj["id"] != project:
            continue
        for t in pj["tasks"]:
            if t.get("parent_id") is not None or t["status"] != "done":
                continue
            if not (t.get("started_date") and t.get("completed_date")):
                continue
            cd = d(t["completed_date"])
            if not lo <= cd <= as_of:
                continue
            if person is not None and person not in (t.get("assignees") or []):
                continue
            yield pj, t


# ---------------------------------------------------------------- 18.3 estimation bias

def estimation_bias(inp: dict) -> dict:
    """`reckon.person_tasks.v1` -> median over delivered tasks of log2(cycle time / typical for its size), as a
    factor 2^median. Median of logs = log of the median ratio, so the factor is the median ratio (odd n) or the
    geometric mean of the two middle ratios (even n): factor^2 = lo x hi is exact; the display uses sqrt_floor."""
    cal = Calendar(inp.get("calendar", {}))
    as_of = d(inp["as_of"])
    person, project = _subject(inp)
    typical = typical_cycle_days(inp["projects"], cal, as_of)
    units = {pj["id"]: effort_units(pj)["units_cu"] for pj in inp["projects"]}
    rows, no_typ = [], 0
    for pj, t in _window_items(inp):
        cls = size_class(units[pj["id"]][t["id"]])
        if cls not in typical:
            no_typ += 1
            continue
        ct = cycle_time_days(cal, d(t["started_date"]), d(t["completed_date"]))
        rows.append({"project_id": pj["id"], "task_id": t["id"], "size_class": cls, "cycle_days": ct,
                     "typical_days": frac(typical[cls]), "ratio": F(ct) / typical[cls]})
    rows.sort(key=lambda r: (r["project_id"], r["task_id"]))
    n = len(rows)
    base = {"schema": "reckon.bias_result.v1", "subject": inp["subject"], "window_days": int(inp.get("window_days", WINDOW_DAYS)),
            "tasks": n, "excluded_no_typical": no_typ, "typical_cycle_days": {k: frac(v) for k, v in sorted(typical.items())},
            "rows": [{**r, "ratio": frac(r["ratio"])} for r in rows]}
    if n < MIN_TASKS:
        return {**base, "available": False, "reason": "not_enough_tasks", "ratio_low": None, "ratio_high": None,
                "factor_squared": None, "factor_display": None, "direction": None, "text": None}
    rs = sorted(r["ratio"] for r in rows)
    lo, hi = (rs[n // 2], rs[n // 2]) if n % 2 else (rs[n // 2 - 1], rs[n // 2])
    fsq = lo * hi
    f = sqrt_floor(fsq)
    disp = fmt1(f)
    tenths = round_half_even(f * 10)
    direction = "slower" if tenths > 10 else "faster" if tenths < 10 else "typical"
    who = "Your tasks" if person is not None else "Tasks in this project"
    text = (f"{who} usually take about the typical time for their size" if direction == "typical" else
            f"{who} usually take {disp}× the typical time for their size")
    return {**base, "available": True, "reason": None, "ratio_low": frac(lo), "ratio_high": frac(hi),
            "factor_squared": frac(fsq), "factor_display": disp, "direction": direction, "text": text}


# ---------------------------------------------------------------- 18.4 flow efficiency

FLOW_CLASS = {"in_progress": "active", "blocked": "blocked", "in_review": "review"}


def flow_efficiency(inp: dict) -> dict:
    """`reckon.person_tasks.v1` -> active working days / cycle-time working days over finished tasks."""
    cal = Calendar(inp.get("calendar", {}))
    rows, no_events = [], 0
    for pj, t in _window_items(inp):
        evs = status_events(pj, t["id"])
        if not evs:
            no_events += 1
            continue
        s, c = d(t["started_date"]), d(t["completed_date"])
        ct = cycle_time_days(cal, s, c)
        days = []
        x = s
        while x <= c:
            if cal.is_wd(x):
                days.append(x)
            x += timedelta(days=1)
        if not days:
            days = [c]
        done_from = "in_progress"
        for e in evs:
            if e["to"] == "done" and e["date"] == iso(c):
                done_from = e["from"]
        cnt = {"active": 0, "blocked": 0, "review": 0, "other": 0}
        for x in days:
            if x == c:
                st = done_from
            else:
                st = "in_progress"
                for e in evs:
                    if d(e["date"]) <= x:
                        st = e["to"]
            cnt[FLOW_CLASS.get(st, "other")] += 1
        assert sum(cnt.values()) == ct
        rows.append({"project_id": pj["id"], "task_id": t["id"], "cycle_days": ct, "active_days": cnt["active"],
                     "blocked_days": cnt["blocked"], "review_days": cnt["review"], "other_days": cnt["other"]})
    rows.sort(key=lambda r: (r["project_id"], r["task_id"]))
    tot = {k: sum(r[k] for r in rows) for k in ("cycle_days", "active_days", "blocked_days", "review_days", "other_days")}
    base = {"schema": "reckon.flow_result.v1", "subject": inp["subject"],
            "window_days": int(inp.get("window_days", WINDOW_DAYS)), "tasks": len(rows),
            "excluded_no_events": no_events, "totals": tot, "rows": rows}
    if len(rows) < MIN_TASKS:
        return {**base, "available": False, "reason": "not_enough_tasks", "efficiency": None,
                "efficiency_display": None, "blocked_share": None, "review_share": None, "other_share": None,
                "text": None}
    ctd = tot["cycle_days"]
    fe = F(tot["active_days"], ctd)
    pct = round_half_even(fe * 100)
    return {**base, "available": True, "reason": None, "efficiency": frac(fe), "efficiency_display": pct,
            "blocked_share": frac(F(tot["blocked_days"], ctd)), "review_share": frac(F(tot["review_days"], ctd)),
            "other_share": frac(F(tot["other_days"], ctd)),
            "text": f"Worked on {pct}% of the days tasks were open"}


# ---------------------------------------------------------------- 18.5 score control chart (XmR)

def score_control_chart(inp: dict) -> dict:
    """`reckon.xmr.v1` -> XmR natural process limits from the months before the latest, Western Electric rules 1
    and 4 on the latest month."""
    pts = inp["points"]
    periods = [p["period"] for p in pts]
    if any(a >= b for a, b in zip(periods, periods[1:])):
        raise ValueError("points must be in increasing period order")
    vals = [(p["period"], F(p["value"])) for p in pts if p.get("value") is not None]
    skipped = len(pts) - len(vals)
    base = {"schema": "reckon.xmr_result.v1", "months": len(vals), "skipped_months": skipped}
    if len(vals) < XMR_MIN_MONTHS:
        return {**base, "available": False, "verdict": "not_enough_history", "direction": None, "centre": None,
                "mean_moving_range": None, "upper_limit": None, "lower_limit": None, "limits_display": None,
                "latest_period": vals[-1][0] if vals else None, "latest": None, "rule_1": False, "rule_4": False,
                "text": f"Not enough history: {len(vals)} of {XMR_MIN_MONTHS} months"}
    latest_p, latest = vals[-1]
    basev = [v for _, v in vals[:-1]][-XMR_BASELINE_MAX:]
    xbar = sum(basev, F(0)) / len(basev)
    mrs = [abs(b - a) for a, b in zip(basev, basev[1:])]
    mrbar = sum(mrs, F(0)) / len(mrs)
    unpl, lnpl = xbar + XMR_E2 * mrbar, xbar - XMR_E2 * mrbar
    rule1 = latest > unpl or latest < lnpl
    run = [v for _, v in vals[-XMR_RUN:]]
    rule4 = len(run) == XMR_RUN and (all(v > xbar for v in run) or all(v < xbar for v in run))
    direction = "up" if latest > xbar else "down" if latest < xbar else None
    lo_d = round_half_even(min(max(lnpl, F(0)), F(100)))
    hi_d = round_half_even(min(max(unpl, F(0)), F(100)))
    if rule1:
        text = (f"A real change: {round_half_even(latest)} is {'above' if direction == 'up' else 'below'} the usual "
                f"range of {lo_d}–{hi_d}")
    elif rule4:
        text = (f"A real change: {XMR_RUN} months in a row {'above' if direction == 'up' else 'below'} the usual "
                f"level of {round_half_even(xbar)}")
    else:
        text = f"Within normal variation: the usual range is {lo_d}–{hi_d}"
    return {**base, "available": True, "verdict": "real_change" if (rule1 or rule4) else "normal_variation",
            "direction": direction if (rule1 or rule4) else None, "centre": frac(xbar), "mean_moving_range": frac(mrbar),
            "upper_limit": frac(unpl), "lower_limit": frac(lnpl), "limits_display": [lo_d, hi_d],
            "latest_period": latest_p, "latest": frac(latest), "rule_1": rule1, "rule_4": rule4, "text": text}


# ---------------------------------------------------------------- 18.6 throughput per active day

def person_throughput(inp: dict) -> dict:
    """`reckon.score.v1` -> delivered units (11, set D) per working day on which the person changed a task's
    status. For the person's own trend only: never compared across people (18.6)."""
    det = score_detail(inp)
    res = det["result"]
    person = inp["person_id"]
    cal = Calendar(inp.get("calendar", {}))
    p0, p1, as_of = d(inp["period"]["start"]), d(inp["period"]["end"]), d(inp["as_of"])
    last = min(p1, as_of)
    active = set()
    for pj in inp["projects"]:
        for e in pj.get("events", []):
            if e["type"] != "status" or e.get("actor_id") != person or e.get("from") == e.get("to"):
                continue
            x = d(e["date"])
            if x > as_of:
                continue
            x = cal.prev(x)
            if p0 <= x <= last:
                active.add(x)
    days = len(active)
    dcu = res["units"]["delivered_cu"]
    value = F(dcu, 100 * days) if days else None
    low = days < MIN_TASKS or res["tasks_counted"] < THIN_DATA_TASKS
    return {"schema": "reckon.person_throughput_result.v1", "person_id": person, "period": inp["period"],
            "delivered_cu": dcu, "active_days": days, "units_per_active_day": frac(value),
            "display": None if value is None else fmt1(value), "confidence": "low" if low else "normal",
            "comparable_across_people": False,
            "text": None if value is None else f"{fmt1(value)} units per active day"}
