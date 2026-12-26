"""Effort units, personal score, Phase 2 percentile ranks, calibration display (MATH_SPEC.md 10-13)."""
from __future__ import annotations

from datetime import datetime, timedelta
from fractions import Fraction as F

from metrics import (
    SIZE_POINTS_C, Calendar, cycle_time_days, d, frac, iso, median_half_even, round_half_even,
)

COMPONENTS = ["delivery", "reliability", "estimate_accuracy", "quality", "collaboration"]
DEFAULT_WEIGHTS = {"delivery": 40, "reliability": 25, "estimate_accuracy": 10, "quality": 15, "collaboration": 10}
LEAD_ROLES = ["founder", "admin", "team_lead"]
UNIT_CAP_CU = 1300
SIZE_CLASSES = [(150, "XS"), (250, "S"), (400, "M"), (650, "L")]
THIN_DATA_TASKS = 5
CATEGORY_MIN_SIZED = 5   # 21.1: a category gets its own scale from 5 sized items


def ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def frac_median(values: list[int]) -> F:
    v = sorted(values)
    n = len(v)
    return F(v[n // 2]) if n % 2 else F(v[n // 2 - 1] + v[n // 2], 2)


# ---------------------------------------------------------------- effort units (9.1)

def _scale(known: list[int]) -> F | None:
    """Section 10.2: median (half to even); if <= 0, the mean of the positive values; none -> None."""
    if not known:
        return None
    m = median_half_even(known)
    if m > 0:
        return F(m)
    pos = [v for v in known if v > 0]
    return F(sum(pos), len(pos)) if pos else None


def category_of(t: dict) -> str | None:
    """Task category (21.1): a non-empty workspace-defined string, else None (no category)."""
    c = t.get("category")
    return c if isinstance(c, str) and c != "" else None


def effort_units(project: dict) -> dict:
    """Centiunits per top-level, non-cancelled task; the median task = 300 (3 units).

    Basis per project (10.1, 21.2): points > size > hours (`estimate_hours_c`) > none. Scale (10.2) per project, and,
    when any work item has a category (21.1), per (project, category) for categories with at least 5 sized items;
    other categories and uncategorised items use the project scale. With no category the result is exactly 10.
    """
    items = [t for t in project["tasks"] if t.get("parent_id") is None and t["status"] != "cancelled"]
    if any(t.get("points_c") is not None for t in items):
        basis = "points"
        raw = {t["id"]: t.get("points_c") for t in items}
    elif any(t.get("size") for t in items):
        basis = "size"
        raw = {t["id"]: (SIZE_POINTS_C[t["size"]] if t.get("size") else None) for t in items}
    elif any(t.get("estimate_hours_c") is not None for t in items):
        basis = "hours"
        raw = {t["id"]: t.get("estimate_hours_c") for t in items}
    else:
        basis = "none"
        raw = {t["id"]: None for t in items}
    scale = _scale([v for v in raw.values() if v is not None])
    cat_of = {t["id"]: category_of(t) for t in items}
    cats = sorted({c for c in cat_of.values() if c is not None})
    cat_scale: dict[str, F | None] = {}
    cat_info = {}
    for c in cats:
        vals = [raw[t] for t in raw if cat_of[t] == c and raw[t] is not None]
        own = _scale(vals) if len(vals) >= CATEGORY_MIN_SIZED else None
        cat_scale[c] = own if own is not None else scale
        cat_info[c] = {"items": sum(1 for t in raw if cat_of[t] == c), "sized_items": len(vals),
                       "scale_c": frac(cat_scale[c]), "source": "category" if own is not None else "project"}
    units, capped = {}, []
    for tid, v in raw.items():
        sc = cat_scale[cat_of[tid]] if cat_of[tid] is not None else scale
        if v is None or sc is None:
            units[tid] = 300
        else:
            x = F(v) * 300 / sc
            units[tid] = min(UNIT_CAP_CU, round_half_even(x))
            if x > UNIT_CAP_CU:
                capped.append(tid)
    out = {"basis": basis, "scale_c": frac(scale), "units_cu": units, "capped": sorted(capped)}
    if cats:
        out["categories"] = cat_info
    return out


def size_class(cu: int) -> str:
    for lim, name in SIZE_CLASSES:
        if cu <= lim:
            return name
    return "XL"


# ---------------------------------------------------------------- task history helpers

def status_events(project: dict, tid: str) -> list[dict]:
    return sorted((e for e in project.get("events", []) if e["task_id"] == tid and e["type"] == "status"),
                  key=lambda e: e["at"])


def reopened(project: dict, tid: str) -> bool:
    return any(e["from"] == "done" and e["to"] not in ("done", "cancelled") for e in status_events(project, tid))


def first_done_at(project: dict, t: dict) -> str | None:
    for e in status_events(project, t["id"]):
        if e["to"] == "done":
            return e["at"]
    return t.get("completed_at")


def earns_now(project: dict, t: dict, as_of_at: str) -> tuple[bool, str | None]:
    """24 h stay-done rule (9.1). Returns (eligible, reason if not)."""
    if t["status"] != "done" or not t.get("completed_at"):
        return False, "not_done"
    fd = first_done_at(project, t)
    quick = fd is not None and t.get("created_at") and (ts(fd) - ts(t["created_at"])) < timedelta(minutes=1)
    if reopened(project, t["id"]) or quick:
        if ts(as_of_at) - ts(t["completed_at"]) < timedelta(hours=24):
            return False, "waiting_24h"
    return True, None


def effective_due(project: dict, t: dict, lead_roles: list[str]) -> str | None:
    """Due date for reliability: moves count only if made by a lead before the current due date passed."""
    evs = sorted((e for e in project.get("events", []) if e["task_id"] == t["id"] and e["type"] == "due_date"),
                 key=lambda e: e["at"])
    if not evs:
        return t.get("due_date")
    eff = evs[0]["from"]
    owner = project.get("owner_id")
    for e in evs:
        by_lead = e.get("actor_role") in lead_roles or (owner is not None and e.get("actor_id") == owner)
        if by_lead and (eff is None or e["date"] <= eff):
            eff = e["to"]
    return eff


def share(units: int, assignees: list[str], person: str) -> int:
    """Person's integer share of a task's centiunits; remainder goes to the first assignees by id."""
    a = sorted(set(assignees))
    k = len(a)
    i = a.index(person)
    return units // k + (1 if i < units % k else 0)


# ---------------------------------------------------------------- score (9.2-9.4)

def score_detail(inp: dict) -> dict:
    """Section 11 with the per-task flags kept, so the bootstrap of 18.1 can re-weight tasks.

    Returns the plain score result under "result" and, under "rows", one entry per counted task (sorted by project
    and task id) with its units `u` and flags: in_A, in_D, in_T, on_time, q_ok (D and never re-opened) and `ea`
    (the min/max cycle-time ratio for a D item with a typical value, else None).
    """
    person = inp["person_id"]
    p0, p1 = d(inp["period"]["start"]), d(inp["period"]["end"])
    cal = Calendar(inp.get("calendar", {}))
    weights = inp.get("weights", DEFAULT_WEIGHTS)
    lead_roles = inp.get("lead_roles", LEAD_ROLES)
    as_of_at = inp["as_of_at"]
    as_of = d(inp["as_of"])
    # 11.1: a period is closed from its last day on; while in progress only due dates before today count.
    closed = as_of >= p1
    cutoff = p1 if closed else as_of - timedelta(days=1)
    period_days = (p1 - p0).days + 1
    elapsed = F(min(max((min(as_of, p1) - p0).days + 1, 1), period_days), period_days)

    typical = typical_cycle_days(inp["projects"], cal, p1)
    unit_maps = {pj["id"]: effort_units(pj) for pj in inp["projects"]}

    A, D, T, ON, EA_num, EA_den, Q_ok, FL = 0, 0, 0, 0, F(0), 0, 0, 0
    counted, late, waiting, in_flight, rows = [], [], [], [], []
    for pj in inp["projects"]:
        units = unit_maps[pj["id"]]["units_cu"]
        for t in pj["tasks"]:
            if t.get("parent_id") is not None or t["status"] == "cancelled":
                continue
            if person not in t.get("assignees", []):
                continue
            u = share(units[t["id"]], t["assignees"], person)
            done = t["status"] == "done" and t.get("completed_date")
            cd = d(t["completed_date"]) if done else None
            elig, why = earns_now(pj, t, as_of_at)
            due = effective_due(pj, t, lead_roles)
            dd = d(due)
            due_counts = dd is not None and dd <= cutoff
            in_A = bool((done and p0 <= cd <= p1) or
                        (dd is not None and p0 <= dd <= p1 and not (done and cd < p0) and (done or due_counts)))
            in_T = bool(dd is not None and p0 <= dd <= p1 and (done or due_counts))
            in_D = bool(in_A and done and p0 <= cd <= p1 and elig)
            if not (in_A or in_T):
                if not done and dd is not None and cutoff < dd <= p1 and p0 <= dd:
                    FL += u
                    in_flight.append({"project_id": pj["id"], "task_id": t["id"], "units_cu": u, "due": due})
                continue
            row = {"project_id": pj["id"], "task_id": t["id"], "units_cu": u, "delivered": in_D,
                   "due": due, "completed": t.get("completed_date") if done else None}
            flags = {"project_id": pj["id"], "task_id": t["id"], "u": u, "in_A": in_A, "in_D": in_D, "in_T": in_T,
                     "on_time": False, "q_ok": False, "ea": None}
            if in_A:
                A += u
            if in_D:
                D += u
                if not reopened(pj, t["id"]):
                    Q_ok += u
                    flags["q_ok"] = True
                if t.get("started_date"):
                    cls = size_class(units[t["id"]])
                    if cls in typical:
                        ct = cycle_time_days(cal, d(t["started_date"]), cd)
                        typ = typical[cls]
                        ratio = min(F(ct), typ) / max(F(ct), typ)
                        EA_num += u * ratio
                        EA_den += u
                        flags["ea"] = ratio
            if why == "waiting_24h" and done and p0 <= cd <= p1:
                waiting.append(t["id"])
            if in_T:
                T += u
                on_time = bool(done and elig and cd <= dd)
                if on_time:
                    ON += u
                    flags["on_time"] = True
                else:
                    reason = ("waiting_24h" if why == "waiting_24h" else
                              "finished_after_due" if done else "not_finished_by_due")
                    late.append({"task_id": t["id"], "due": due, "reason": reason})
            counted.append(row)
            rows.append(flags)

    collab = collaboration(inp.get("collaboration"), elapsed)
    comp: dict[str, F | None] = {
        "delivery": F(100 * D, A) if A > 0 else None,
        "reliability": F(100 * ON, T) if T > 0 else None,
        "estimate_accuracy": (100 * EA_num / EA_den) if EA_den > 0 else None,
        "quality": F(100 * Q_ok, D) if D > 0 else None,
        "collaboration": collab,
    }
    score = weighted_score(comp, weights)
    cov_share = coverage_share(comp, weights)
    n_tasks = len(counted)
    headline = ("no_tasks" if n_tasks == 0 else
                "too_early" if not closed and n_tasks < THIN_DATA_TASKS else "shown")
    result = {
        "schema": "reckon.score_result.v1",
        "person_id": person,
        "components": {c: frac(comp[c]) for c in COMPONENTS},
        "components_display": {c: (None if comp[c] is None else round_half_even(comp[c])) for c in COMPONENTS},
        "weights": weights,
        "score": frac(score),
        "score_display": None if score is None else round_half_even(score),
        "tasks_counted": n_tasks,
        "confidence": "low" if n_tasks < THIN_DATA_TASKS or cov_share < F(1, 2) else "normal",
        "coverage": {"weight_share": frac(cov_share),
                     "missing": [{"component": c, "reason": MISSING_REASON[c]} for c in COMPONENTS if comp[c] is None]},
        "period_state": "closed" if closed else "in_progress",
        "counts_through": iso(cutoff),
        "period_elapsed": frac(elapsed),
        "headline": headline,
        "units": {"assigned_cu": A, "delivered_cu": D, "due_cu": T, "on_time_cu": ON, "in_flight_cu": FL,
                  "never_reopened_cu": Q_ok},
        "typical_cycle_days": {k: frac(v) for k, v in sorted(typical.items())},
        "tasks": sorted(counted, key=lambda r: (r["project_id"], r["task_id"])),
        "late": sorted(late, key=lambda r: r["task_id"]),
        "waiting_24h": sorted(waiting),
        "in_flight": sorted(in_flight, key=lambda r: (r["project_id"], r["task_id"])),
    }
    return {"result": result, "rows": sorted(rows, key=lambda r: (r["project_id"], r["task_id"])),
            "collaboration": collab, "weights": weights, "score": score}


def typical_cycle_days(projects: list[dict], cal: Calendar, end) -> dict[str, F]:
    """Typical cycle time per size class (11): exact median over started, done work items completed in the 180
    days up to `end`, across every project given; only classes with at least 5 such items."""
    ref: dict[str, list[int]] = {}
    for pj in projects:
        eu = effort_units(pj)
        for t in pj["tasks"]:
            if t.get("parent_id") is not None or t["status"] != "done":
                continue
            if not (t.get("started_date") and t.get("completed_date")):
                continue
            cd = d(t["completed_date"])
            if end - timedelta(days=180) <= cd <= end:
                cls = size_class(eu["units_cu"][t["id"]])
                ref.setdefault(cls, []).append(cycle_time_days(cal, d(t["started_date"]), cd))
    return {c: frac_median(v) for c, v in ref.items() if len(v) >= 5}


def weighted_score(comp: dict, weights: dict) -> F | None:
    """Weighted mean over non-null components, weights renormalised (11)."""
    wsum = sum(weights[c] for c in COMPONENTS if comp[c] is not None)
    return (sum(weights[c] * comp[c] for c in COMPONENTS if comp[c] is not None) / wsum) if wsum else None


def score_person(inp: dict) -> dict:
    return score_detail(inp)["result"]


MISSING_REASON = {"delivery": "no_assigned_work", "reliability": "no_due_work",
                  "estimate_accuracy": "no_typical_cycle", "quality": "nothing_delivered",
                  "collaboration": "no_collaboration_source"}


def coverage_share(comp: dict, weights: dict) -> F:
    """Share of the configured weight whose component has data (11.2, 1.8.0); 0 when no weight is set."""
    tot = sum(weights[c] for c in COMPONENTS)
    return F(sum(weights[c] for c in COMPONENTS if comp[c] is not None), tot) if tot else F(0)


def collaboration(c: dict | None, elapsed: F = F(1)) -> F | None:
    """Help target is 4 per period, scaled to the elapsed share while the period is in progress (11.1).
    None (no data, not zero) when no collaboration source is given or it is marked unavailable (11.2, 1.8.0)."""
    if c is None or c.get("available") is False:
        return None
    help_n = int(c.get("reviews_for_others", 0)) + int(c.get("blockers_cleared_for_others", 0))
    target = 4 * elapsed
    help_score = min(F(help_n), target) / target
    exp = int(c.get("checkins_expected", 0))
    if exp > 0:
        chk = F(min(int(c.get("checkins_on_time", 0)), exp), exp)
        return 100 * (help_score + chk) / 2
    return 100 * help_score


# ---------------------------------------------------------------- Phase 2 percentile ranks (9.3, 9.6)

def mid_rank_percentile(values: list[F], x: F) -> F:
    below = sum(1 for v in values if v < x)
    equal = sum(1 for v in values if v == x)
    return 100 * (below + F(equal, 2)) / len(values)


RATE_COMPONENTS = ["delivery", "reliability", "quality"]
SHRINK_MIN_PEOPLE = 5
PRIOR_FLOOR_UNITS = F(3)   # one median task (10.2): every rate is shrunk by at least this much


def beta_binomial_prior(trials: list[F], successes: list[F]) -> tuple[F, F, str]:
    """Method-of-moments beta-binomial prior (12.1). Returns (team rate mu, prior strength M in units, rule).

    mu = sum x / sum n. rho = (S / (mu (1 - mu)) - (k - 1)) / (N - sum n^2 / N), S = sum n_i (p_i - mu)^2, the
    intra-class correlation 1 / (alpha + beta + 1). M = 1/rho - 1, capped at N (rho <= 0 gives the cap), then
    floored at 3 units. Fewer than 5 people or mu in {0, 1}: M = 3 (the floor).
    """
    k = len(trials)
    N = sum(trials, F(0))
    mu = sum(successes, F(0)) / N
    if k < SHRINK_MIN_PEOPLE:
        return mu, PRIOR_FLOOR_UNITS, "floor_fewer_than_5_people"
    if mu == 0 or mu == 1:
        return mu, PRIOR_FLOOR_UNITS, "floor_no_variation"
    S = sum((n * (x / n - mu) ** 2 for n, x in zip(trials, successes)), F(0))
    denom = N - sum((n * n for n in trials), F(0)) / N
    rho = (S / (mu * (1 - mu)) - (k - 1)) / denom
    if rho <= 0:
        m, rule = N, "cap_no_excess_variance"
    else:
        m, rule = 1 / rho - 1, "moments"
        if m > N:
            m, rule = N, "cap_team_units"
    if m < PRIOR_FLOOR_UNITS:
        m, rule = PRIOR_FLOOR_UNITS, "floor"
    return mu, m, rule


def leaderboard(inp: dict) -> dict:
    weights = inp.get("weights", DEFAULT_WEIGHTS)
    min_tasks = int(inp.get("min_tasks", 5))
    min_people = int(inp.get("min_people", 5))
    shrink = inp.get("shrinkage", True)
    people = inp["people"]
    elig = [p for p in people if int(p["tasks_counted"]) >= min_tasks]
    used: dict[str, dict[str, F | None]] = {p["id"]: {} for p in elig}
    shrink_out = {}
    for c in COMPONENTS:
        group = [p for p in elig if p["components"].get(c) is not None]
        for p in elig:
            v = p["components"].get(c)
            used[p["id"]][c] = None if v is None else F(v)
        if c not in RATE_COMPONENTS:
            continue
        info = {"applied": False, "reason": None, "team_rate": None, "prior_units": None, "rule": None,
                "people": len(group)}
        rates = [(p.get("rates") or {}).get(c) for p in group]
        if not shrink:
            info["reason"] = "disabled"
        elif not group:
            info["reason"] = "no_values"
        elif any(r is None or int(r["den_cu"]) <= 0 for r in rates):
            info["reason"] = "rates_missing"
        else:
            trials, succ = [], []
            for p, r in zip(group, rates):
                num, den = int(r["num_cu"]), int(r["den_cu"])
                if not 0 <= num <= den or F(100 * num, den) != F(p["components"][c]):
                    raise ValueError(f"rates for {p['id']}.{c} do not match the component")
                trials.append(F(den, 100))
                succ.append(F(num, 100))
            mu, m, rule = beta_binomial_prior(trials, succ)
            for p, n, x in zip(group, trials, succ):
                used[p["id"]][c] = 100 * (x + m * mu) / (n + m)
            info.update(applied=True, team_rate=frac(mu), prior_units=frac(m), rule=rule)
        shrink_out[c] = info
    pr: dict[str, dict[str, F | None]] = {p["id"]: {} for p in elig}
    for c in COMPONENTS:
        vals = [used[p["id"]][c] for p in elig if used[p["id"]][c] is not None]
        for p in elig:
            v = used[p["id"]][c]
            pr[p["id"]][c] = None if v is None else mid_rank_percentile(vals, v)
    scores = {p["id"]: weighted_score(pr[p["id"]], weights) for p in elig}
    ranked = [pid for pid in scores if scores[pid] is not None]
    svals = [scores[x] for x in ranked]
    rows = []
    for pid in sorted(ranked, key=lambda x: (-scores[x], x)):
        s = scores[pid]
        rank = 1 + sum(1 for v in svals if v > s)  # standard competition ranking (1224)
        spr = mid_rank_percentile(svals, s)
        band = "top_10" if spr >= 90 else "top_25" if spr >= 75 else "top_50" if spr >= 50 else "bottom_50"
        rows.append({"person_id": pid, "score": frac(s), "score_display": round_half_even(s), "rank": rank,
                     "score_percentile": frac(spr), "band": band,
                     "component_values": {c: frac(used[pid][c]) for c in COMPONENTS},
                     "component_percentiles": {c: frac(pr[pid][c]) for c in COMPONENTS}})
    return {
        "schema": "reckon.leaderboard_result.v1",
        "eligible": len(ranked),
        "not_ranked": sorted(p["id"] for p in people if p["id"] not in ranked),
        "visible": len(ranked) >= min_people,
        "shrinkage": shrink_out,
        "rows": rows,
    }


# ---------------------------------------------------------------- calibration display (13)

def calibration(inp: dict) -> dict:
    """'Our 85% forecasts were right x% of the time across N past forecasts.'"""
    min_n, min_projects = int(inp.get("min_forecasts", 20)), int(inp.get("min_projects", 3))
    seen, kept = set(), []
    for f in sorted(inp["forecasts"], key=lambda f: (f["project_id"], f["made_on"])):
        if f.get("actual_finish") is None or f.get("p85_date") is None:
            continue
        iy, iw, _ = d(f["made_on"]).isocalendar()
        key = (f["project_id"], iy, iw)
        if key in seen:
            continue
        seen.add(key)
        kept.append(f)
    n = len(kept)
    hits = sum(1 for f in kept if f["actual_finish"] <= f["p85_date"])
    projects = len({f["project_id"] for f in kept})
    rate = F(hits, n) if n else None
    shown = n >= min_n and projects >= min_projects
    pct = None if rate is None else round_half_even(rate * 100)
    text = (f"Our 85% forecasts were right {pct}% of the time across {n} past forecasts."
            if shown else None)
    return {"schema": "reckon.calibration_result.v1", "forecasts": n, "hits": hits, "projects": projects,
            "rate": frac(rate), "display": pct, "shown": shown, "text": text,
            "workspace_factor": workspace_factor(kept, inp)}


def workspace_factor(kept: list[dict], inp: dict) -> str | None:
    """Split-conformal factor from the workspace's own resolved Monte Carlo forecasts (section 7.6).

    s_i = actual_days_i / p85_days_raw_i; factor = s_(ceil((n+1) * 17/20)), clamped to [1/2, 3].
    Needs >= 30 forecasts from >= 5 projects; otherwise None (keep the default 9/8).
    """
    sel = [f for f in kept if f.get("p85_days_raw") and f.get("actual_days") is not None]
    if len(sel) < int(inp.get("factor_min_forecasts", 30)) or \
            len({f["project_id"] for f in sel}) < int(inp.get("factor_min_projects", 5)):
        return None
    s = sorted(F(int(f["actual_days"]), int(f["p85_days_raw"])) for f in sel)
    n = len(s)
    k = -((-(n + 1) * 17) // 20)  # ceil((n+1) * 0.85)
    if k > n:
        return None
    return frac(min(max(s[k - 1], F(1, 2)), F(3)))
