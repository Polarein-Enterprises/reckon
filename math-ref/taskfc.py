"""Task- and project-level forecasting additions (MATH_SPEC.md section 19): per-task chance of finishing by the due
date (Kaplan-Meier), ageing work in progress, per-milestone Monte Carlo, throughput predictability.

Exact: Fractions and integers; the Greenwood half-width and the coefficient of variation use metrics.sqrt_floor.
The milestone simulation consumes the project's own sfc32 stream in the project's draw order (7.2).
"""
from __future__ import annotations

from datetime import timedelta
from fractions import Fraction as F

from forecast import QUANTILES, classify_chance, mc_eligibility, mc_seed
from metrics import (
    Project, ceil_frac, chance_display, compute_progress, d, fmt2, frac, history, iso,
    quantile_type1, round_half_even, sqrt_floor,
)
import learned
from rng import Sfc32
from score import effort_units, size_class

LOOKBACK_DAYS = 180
KM_MIN_COMPLETED = 10      # completions of the size class needed for a survival curve
KM_MIN_LONGER = 3          # completions that took longer than the task's age
AGEING_MIN_COMPLETED = 5   # completions of the size class needed for P50 / P85
TRACK_WINDOW = 20          # 27.2.4: the workspace's latest finished tasks checked
TRACK_MIN = 10             # 27.2.4: checked tasks needed before the size-class sample can take over
Z95 = F(49, 25)            # 1.96
CHANCE_BANDS = (F(3, 10), F(7, 10))  # unlikely below, likely from (19.1: the display leads with the band)
MILESTONE_FACTOR = F(19, 10)  # default conformal factor for milestone forecasts (19.3, task-level backtest)
PRED_MIN_WEEKS = 4
PRED_STABLE = F(1, 2)      # CV below: stable   (thresholds from the backtest, section 19.4)
PRED_ERRATIC = F(1)        # CV at or above: erratic


# ---------------------------------------------------------------- samples per size class

def _projects(inp: dict) -> tuple[Project, list[Project]]:
    prs = [Project(p) for p in inp["projects"]]
    ids = [p.id for p in prs]
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate project id")
    target = [p for p in prs if p.id == inp["project_id"]]
    if not target:
        raise ValueError("project_id is not among the projects")
    return target[0], prs


def class_samples(pr: Project) -> dict[str, dict[str, list[int]]]:
    """Per size class: cycle times of work items finished in the 180 calendar days up to as_of (events), and ages
    of open, started work items (censored: still running after that many working days)."""
    units = effort_units({"tasks": pr.tasks})["units_cu"]
    out: dict[str, dict[str, list[int]]] = {}
    lo = pr.as_of - timedelta(days=LOOKBACK_DAYS)
    for t in pr.items:
        if not t.get("started_date"):
            continue
        cls = size_class(units[t["id"]])
        s = d(t["started_date"])
        if t["status"] == "done":
            cd = d(t.get("completed_date"))
            if cd is None or not lo <= cd <= pr.as_of:
                continue
            out.setdefault(cls, {"done": [], "open": []})["done"].append(max(1, pr.cal.index(s, cd)))
        else:
            age = pr.cal.index(s, pr.as_of)
            if age >= 1:
                out.setdefault(cls, {"done": [], "open": []})["open"].append(age)
    return out


def _pool(target: Project, prs: list[Project], cls: str, minimum: int, cache: dict):
    """The size class's sample from the project if it has `minimum` completions, else from every project given."""
    for p in prs:
        if p.id not in cache:
            cache[p.id] = class_samples(p)
    own = cache[target.id].get(cls, {"done": [], "open": []})
    if len(own["done"]) >= minimum:
        return "project", own
    done, open_ = [], []
    for p in sorted(prs, key=lambda q: q.id):
        c = cache[p.id].get(cls)
        if c:
            done += c["done"]
            open_ += c["open"]
    if len(done) >= minimum:
        return "workspace", {"done": done, "open": open_}
    return None, None


# ---------------------------------------------------------------- 19.1 chance of finishing by the due date

def km_conditional(sample: dict, age: int, horizon: int) -> tuple[F, F, int]:
    """Kaplan-Meier: (P(T <= age + horizon | T > age), Greenwood variance of it, completions longer than age).

    Observations: completions at their cycle time (events), open items at their age (censored: T > age).
    At an event time t the risk set is every observation with time >= t (censored ones at t included)."""
    obs = [(x, 1) for x in sample["done"]] + [(x, 0) for x in sample["open"]]
    times = sorted({x for x in sample["done"] if age < x <= age + horizon})
    cond, gsum = F(1), F(0)
    for tj in times:
        nj = sum(1 for x, _ in obs if x >= tj)
        dj = sum(1 for x in sample["done"] if x == tj)
        cond *= 1 - F(dj, nj)
        if nj > dj:
            gsum += F(dj, nj * (nj - dj))
    longer = sum(1 for x in sample["done"] if x > age)
    return 1 - cond, cond * cond * gsum, longer


def _band(p: F) -> str:
    return "unlikely" if p < CHANCE_BANDS[0] else "toss_up" if p < CHANCE_BANDS[1] else "likely"


def task_chance(inp: dict) -> dict:
    """`reckon.task_risk.v1` -> for each open, started work item of the project: chance of finishing by its due date."""
    pr, prs = _projects(inp)
    cache: dict = {}
    units = effort_units({"tasks": pr.tasks})["units_cu"]
    rows = []
    # 28.1: the trained duration model answers, unless the team's own history has proved much closer (27.2.4) and can
    ws = learned.Workspace(prs) if pr.settings["mc"]["prediction"] == "ml" else None
    mode = pr.settings["mc"]["duration_model"]
    own = None
    for t in sorted(pr.items, key=lambda t: t["id"]):
        if t["status"] == "done" or not t.get("started_date"):
            continue
        cls = size_class(units[t["id"]])
        age = pr.cal.index(d(t["started_date"]), pr.as_of)
        due = d(t.get("due_date"))
        if ws is not None and own is None and due is not None and due > pr.as_of and pr.cal.between(pr.as_of, due) > 0:
            own = track_record(prs, ws, mode)["switched"]
        source, sample = (None, None) if ws is not None and not own else _pool(pr, prs, cls, KM_MIN_COMPLETED, cache)
        row = {"task_id": t["id"], "size_class": cls, "age_days": age, "due_date": iso(due), "remaining_days": None,
               "source": source, "completed_in_sample": None if sample is None else len(sample["done"]),
               "open_in_sample": None if sample is None else len(sample["open"]), "longer_than_age": None,
               "chance": None, "band": None, "interval": None}
        if due is None:
            rows.append({**row, "status": "no_due_date"})
            continue
        if due < pr.as_of:
            rows.append({**row, "status": "overdue"})
            continue
        r = pr.cal.between(pr.as_of, due)
        row["remaining_days"] = r
        if r == 0:
            rows.append({**row, "status": "due_now"})
            continue
        if ws is not None and (sample is None or km_conditional(sample, age, r)[2] < KM_MIN_LONGER):
            _, _, _, c, kind = learned.duration_answer(pr, ws, t, mode)
            p = F(learned.chance_within(kind, c, age, r), 1000000)
            rows.append({**row, "source": "learned", "completed_in_sample": None, "open_in_sample": None,
                         "status": "estimated", "chance": chance_display(p), "band": _band(p)})
            continue
        if sample is None:
            rows.append({**row, "status": "not_enough_history"})
            continue
        p, v, longer = km_conditional(sample, age, r)
        row["longer_than_age"] = longer
        if longer < KM_MIN_LONGER:
            rows.append({**row, "status": "older_than_history"})
            continue
        half = Z95 * sqrt_floor(v)
        lo, hi = max(F(0), p - half), min(F(1), p + half)
        band = _band(p)
        rows.append({**row, "status": "estimated", "chance": chance_display(p), "band": band,
                     "interval": {"lo": frac(lo), "hi": frac(hi), "lo_display": round_half_even(lo * 100),
                                  "hi_display": round_half_even(hi * 100)}})
    return {"schema": "reckon.task_chance_result.v1", "project_id": pr.id, "as_of": iso(pr.as_of), "tasks": rows}


# ---------------------------------------------------------------- 19.2 ageing work in progress

def _sample_before(p: Project, units: dict, cls: str, day) -> list[int]:
    """19.2 sample of one project as it stood on the morning of `day`: cycle times of its work items of class `cls`
    finished in the 180 calendar days before `day` (finished on `day` itself not yet counted)."""
    lo = day - timedelta(days=LOOKBACK_DAYS)
    out = []
    for t in p.items:
        if t["status"] != "done" or not t.get("started_date") or not t.get("completed_date"):
            continue
        cd = d(t["completed_date"])
        if lo <= cd < day and size_class(units[p.id][t["id"]]) == cls:
            out.append(max(1, p.cal.index(d(t["started_date"]), cd)))
    return out


def track_record(prs: list[Project], ws, mode: str = "standard") -> dict:
    """27.2.4: on the workspace's latest TRACK_WINDOW finished work items for which both methods had an answer on the
    item's start day, the absolute P50 errors of the learned model and of the size-class sample (19.2, own project
    with 5 completions of the class, else the workspace pool). The sample takes over when there are at least TRACK_MIN
    such items and its total error is at most half the learned model's. The learned P50 is the one the engine would have
    shown for the item: with its `ai_inputs` if it has usable ones and `mode` lets them in (27.2.5-6)."""
    units = {p.id: effort_units({"tasks": p.tasks})["units_cu"] for p in prs}
    done = [(d(t["completed_date"]), p.id, t["id"], p, t) for p in prs for t in p.items
            if t["status"] == "done" and t.get("started_date") and t.get("completed_date")]
    done.sort(key=lambda r: (r[0], r[1], r[2]))
    srt = sorted(prs, key=lambda q: q.id)
    n = el = ee = 0
    for cd, _, _, p, t in reversed(done):
        if n == TRACK_WINDOW:
            break
        s = d(t["started_date"])
        cls = size_class(units[p.id][t["id"]])
        sample = _sample_before(p, units, cls, s)
        if len(sample) < AGEING_MIN_COMPLETED:
            sample = [x for q in srt for x in _sample_before(q, units, cls, s)]
            if len(sample) < AGEING_MIN_COMPLETED:
                continue
        y = max(1, p.cal.index(s, cd))
        e50 = quantile_type1(sorted(sample), F(1, 2))
        l50 = learned.duration_answer(p, ws, t, mode)[0]
        n, el, ee = n + 1, el + abs(l50 - y), ee + abs(e50 - y)
    return {"tasks": n, "learned_abs_error": el, "history_abs_error": ee,
            "switched": n >= TRACK_MIN and 2 * ee <= el}


def ageing_wip(inp: dict) -> dict:
    """`reckon.task_risk.v1` -> open, started work items with their age against P50 / P85 of finished items of the
    same size class (Kanban ageing chart). Flagged when age > P85."""
    pr, prs = _projects(inp)
    cache: dict = {}
    units = effort_units({"tasks": pr.tasks})["units_cu"]
    use_model = pr.settings["mc"]["correction"] == "learned"
    ws = learned.Workspace(prs) if use_model else None
    mode = pr.settings["mc"]["duration_model"]
    record = track_record(prs, ws, mode) if use_model else None
    own = record is not None and record["switched"]
    rows = []
    for t in sorted(pr.items, key=lambda t: t["id"]):
        if t["status"] == "done" or not t.get("started_date"):
            continue
        cls = size_class(units[t["id"]])
        age = pr.cal.index(d(t["started_date"]), pr.as_of)
        source, sample = _pool(pr, prs, cls, AGEING_MIN_COMPLETED, cache) if (own or not use_model) else (None, None)
        if use_model and sample is None:  # 27.2: the learned duration model replaces the size-class sample (27.2.4)
            p50, p85, note, _, _ = learned.duration_answer(pr, ws, t, mode)
            band = "above_p85" if age > p85 else "p50_to_p85" if age > p50 else "below_p50"
            rows.append({"task_id": t["id"], "status": t["status"], "size_class": cls, "age_days": age,
                         "source": "learned", "p50_days": p50, "p85_days": p85, "band": band,
                         "ageing": band == "above_p85", **({} if note is None else {"inputs": note})})
            continue
        # 27.2.5: a task that carries ai_inputs always says what became of them
        raw = t.get("ai_inputs")
        note = {} if raw is None else {"inputs": learned.ai_note(raw, None, "own_history_used" if own else "learned_off")}
        if sample is None:
            rows.append({"task_id": t["id"], "status": t["status"], "size_class": cls, "age_days": age,
                         "source": None, "p50_days": None, "p85_days": None, "band": None, "ageing": False, **note})
            continue
        cts = sorted(sample["done"])
        p50, p85 = quantile_type1(cts, F(1, 2)), quantile_type1(cts, F(17, 20))
        band = "above_p85" if age > p85 else "p50_to_p85" if age > p50 else "below_p50"
        rows.append({"task_id": t["id"], "status": t["status"], "size_class": cls, "age_days": age, "source": source,
                     "p50_days": p50, "p85_days": p85, "band": band, "ageing": band == "above_p85", **note})
    return {"schema": "reckon.ageing_result.v1", "project_id": pr.id, "as_of": iso(pr.as_of),
            "ageing_items": sum(1 for r in rows if r["ageing"]), "track_record": record, "tasks": rows}


# ---------------------------------------------------------------- 19.3 per-milestone forecasts

def simulate_milestones(remaining_c: int, done_c: list[int], recent: list[int] | None, runs: int, horizon: int,
                        seed: str, thresholds: list[int]) -> tuple[list[list[int | None]], list[int | None]]:
    """The project simulation of 7.2 (same stream, same draws, same stopping rule) that also records, per run, the
    first day cumulative completed points reach each threshold. Added scope (if sampled) goes after every milestone."""
    rng = Sfc32(seed)
    w = len(done_c)
    k_n = len(thresholds)
    out: list[list[int | None]] = [[None] * runs for _ in range(k_n)]
    proj: list[int | None] = []
    for run in range(runs):
        r, cum, day, k, res = remaining_c, 0, 0, 0, None
        while True:
            day += 1
            x = done_c[rng.index(w)]
            r -= x
            cum += x
            if recent:
                r += recent[rng.index(len(recent))]
            while k < k_n and cum >= thresholds[k]:
                out[k][run] = day
                k += 1
            if r <= 0:
                res = day
                break
            if day >= horizon:
                break
        proj.append(res)
    return out, proj


def straggler_seed(pr: Project) -> str:
    return f"{pr.id}|{iso(pr.as_of)}|mc-stragglers"


def straggler_bound(pr: Project, milestone_ids: list[str], durs: list[list[int | None]], runs: int):
    """A milestone cannot finish before its slowest started task (19.3). Per run, each open started work item of
    the milestone (by id) draws a cycle time from the project's completions of its size class that took longer than
    its age (sorted ascending, index from the straggler stream); its remaining time is that minus its age. A task
    older than every completion of its class sets no bound (no draw): the history says nothing about its tail.
    The milestone's duration is the larger of the throughput day and the slowest remaining time. Runs beyond the
    horizon stay beyond it. Draws happen in every run, in milestone order."""
    units = effort_units({"tasks": pr.tasks})["units_cu"]
    samples = class_samples(pr)
    per_ms = []
    for mid in milestone_ids:
        items = []
        for t in sorted(pr.items, key=lambda x: x["id"]):
            if t["status"] == "done" or not t.get("started_date") or t.get("milestone_id") != mid:
                continue
            age = pr.cal.index(d(t["started_date"]), pr.as_of)
            done = samples.get(size_class(units[t["id"]]), {"done": []})["done"]
            items.append((age, sorted(x for x in done if x > age)))
        per_ms.append(items)
    if not any(per_ms):
        return durs
    rng = Sfc32(straggler_seed(pr))
    out = [list(x) for x in durs]
    for run in range(runs):
        for k, items in enumerate(per_ms):
            tail = 0
            for age, longer in items:
                rem = longer[rng.index(len(longer))] - age if longer else 0
                tail = max(tail, rem)
            if out[k][run] is not None:
                out[k][run] = max(out[k][run], tail)
    return out


def milestone_order(milestones: list[dict]) -> list[dict]:
    """Due date ascending (no due date last), then `order` (missing last), then id."""
    big = 10 ** 9
    return sorted(milestones, key=lambda m: (m.get("due_date") is None, m.get("due_date") or "",
                                             m.get("order") if m.get("order") is not None else big, m["id"]))


def milestone_forecast(inp: dict) -> dict:
    """`reckon.project.v1` -> Monte Carlo P50/P85/P95 per milestone (and whether P85 is after its date), milestones done in
    sequence by due date, sharing the project's throughput, bounded below by each milestone's slowest started task,
    corrected by the milestone factor (`settings.mc.milestone_factor`, default MILESTONE_FACTOR)."""
    pr = Project(inp)
    prog = compute_progress(pr)
    base = {"schema": "reckon.milestone_forecast_result.v1", "project_id": pr.id, "as_of": iso(pr.as_of),
            "order_rule": "due_date"}
    if not pr.milestones:
        return {**base, "available": False, "reason": "no_milestones", "milestones": []}
    if not pr.items:
        return {**base, "available": False, "reason": "no_tasks", "milestones": []}
    if pr.all_done():
        return {**base, "available": False, "reason": "done", "milestones": []}
    h = history(pr)
    ok, why = mc_eligibility(pr, h, prog["done_items"])
    # 28.3: each milestone's own items through the trained finish models, and nothing else
    curves = {}
    ml = pr.settings["mc"]["prediction"] == "ml"
    if ml:
        for m in pr.milestones:
            mine = [t for t in pr.items if t.get("milestone_id") == m["id"]]
            curves[m["id"]] = learned.finish_curve(pr, mine)
    if not ml and not ok:
        return {**base, "available": False, "reason": why, "milestones": []}
    s = pr.settings["mc"]
    runs, horizon = int(s["runs"]), int(s["horizon"])
    recent = h["added_c"][-int(s["scope_recent_days"]):] if s["scope_mode"] == "recent" else []
    use_scope = sum(recent) > 0
    ordered = milestone_order(pr.milestones)
    ids = {m["id"] for m in ordered}
    rem = {m["id"]: 0 for m in ordered}
    unassigned = 0
    for t in pr.items:
        if t["status"] == "done":
            continue
        if t.get("milestone_id") in ids:
            rem[t["milestone_id"]] += pr.pts(t)
        else:
            unassigned += pr.pts(t)
    total = prog["remaining_c"]
    assert sum(rem.values()) + unassigned == total
    cum, thresholds, which = 0, [], []
    for i, m in enumerate(ordered):
        cum += rem[m["id"]]
        if rem[m["id"]] > 0 and not ml:
            thresholds.append(cum)
            which.append(i)
    seed = mc_seed(pr)
    durs_raw = simulate_milestones(total, h["done_c"], recent if use_scope else None, runs, horizon, seed,
                                   thresholds)[0] if thresholds else []
    durs_raw = straggler_bound(pr, [ordered[i]["id"] for i in which], durs_raw, runs)
    mfac = s.get("milestone_factor")
    factor = MILESTONE_FACTOR if mfac is None else F(mfac)
    if factor < 1:
        raise ValueError("milestone_factor must be >= 1")
    INF = 10 ** 9
    rows = []
    cum = 0
    for i, m in enumerate(ordered):
        cum += rem[m["id"]]
        due = d(m.get("due_date"))
        row = {"milestone_id": m["id"], "name": m.get("name"), "due_date": iso(due), "position": i + 1,
               "remaining_c": rem[m["id"]], "cumulative_c": cum}
        if rem[m["id"]] == 0:
            rows.append({**row, "status": "no_open_work", "reason": None, "model": None, "unfinished_runs": None, "p50_days": None,
                         "p85_days": None, "p95_days": None, "p50_date": None, "p85_date": None, "p95_date": None,
                         "p85_days_raw": None, "target_days": None, "p85_after_due": None, "level": None})
            continue
        if i not in which:
            c = curves[m["id"]]
            why = c if isinstance(c, str) else None
            c = None if why else c
            kt = None if due is None else pr.cal.between(pr.as_of, due)
            out = {**row, "status": "forecast" if c else "not_started" if why == "nothing_started" else "no_forecast", "reason": why, "model": None if c is None else c[0],
                   "unfinished_runs": None, "p85_days_raw": None, "target_days": kt}
            for name, p in QUANTILES.items():
                k = None if c is None else learned.curve_days(learned.curve_at(c, float(p)))
                k = None if k is None or k > horizon else k
                out[f"{name}_days"] = k
                out[f"{name}_date"] = None if k is None else iso(pr.cal.add(pr.as_of, k))
            out["p85_after_due"] = None if c is None or kt is None else out["p85_days"] is None or out["p85_days"] > kt
            out["level"] = None
            if c is not None and kt is not None:
                a, b = (min(learned.curve_days(learned.curve_at(c, p)), horizon + 1) - kt for p in (0.5, 0.7))
                out["level"] = classify_chance(a, b)
            rows.append(out)
            continue
        raw = durs_raw[which.index(i)]
        cor = [None if x is None else ceil_frac(factor * x) for x in raw]
        srt = sorted(x if x is not None else INF for x in cor)
        srt_raw = sorted(x if x is not None else INF for x in raw)
        out = {**row, "status": "forecast", "reason": None, "model": None, "level": None, "unfinished_runs": sum(1 for x in raw if x is None)}
        for name, p in QUANTILES.items():
            k = quantile_type1(srt, p)
            out[f"{name}_days"] = None if k == INF else k
            out[f"{name}_date"] = None if k == INF else iso(pr.cal.add(pr.as_of, k))
        kr = quantile_type1(srt_raw, QUANTILES["p85"])
        out["p85_days_raw"] = None if kr == INF else kr
        # No chance by the milestone date: it was worse than a constant in the backtest (19.3). The P85 is compared
        # with the date instead; a P85 beyond the horizon counts as after it.
        if due is None:
            out["target_days"], out["p85_after_due"] = None, None
        else:
            kt = pr.cal.between(pr.as_of, due)
            out["target_days"] = kt
            out["p85_after_due"] = out["p85_days"] is None or out["p85_days"] > kt
        rows.append(out)
    return {**base, "available": True, "reason": None, "runs": runs, "seed": seed, "straggler_seed": straggler_seed(pr),
            "calibration_factor": frac(factor),
            "scope_sampling": use_scope, "remaining_c": total, "unassigned_remaining_c": unassigned,
            "milestones": rows}


# ---------------------------------------------------------------- 19.4 throughput predictability

def throughput_predictability(inp: dict) -> dict:
    """`reckon.project.v1` -> coefficient of variation of weekly completed points over the throughput window."""
    pr = Project(inp)
    h = history(pr)
    w = len(h["done_c"])
    per = len(pr.cal.weekdays)
    k = w // per
    weeks = [sum(h["done_c"][w - (j + 1) * per: w - j * per]) for j in range(k)][::-1]
    base = {"schema": "reckon.predictability_result.v1", "project_id": pr.id, "as_of": iso(pr.as_of),
            "window_days": w, "week_days": per, "weeks": weeks,
            "thresholds": {"stable_below": frac(PRED_STABLE), "erratic_from": frac(PRED_ERRATIC)}}
    none = {"mean_c": None, "cv_squared": None, "cv_display": None, "label": None}
    if k < PRED_MIN_WEEKS:
        return {**base, **none, "available": False, "reason": "not_enough_history"}
    mean = F(sum(weeks), k)
    if mean == 0:
        return {**base, **none, "available": False, "reason": "no_completions_in_window"}
    var = sum(((x - mean) ** 2 for x in weeks), F(0)) / (k - 1)
    cv2 = var / (mean * mean)
    label = "stable" if cv2 < PRED_STABLE ** 2 else "variable" if cv2 < PRED_ERRATIC ** 2 else "erratic"
    return {**base, "available": True, "reason": None, "mean_c": frac(mean), "cv_squared": frac(cv2),
            "cv_display": fmt2(sqrt_floor(cv2)), "label": label}
