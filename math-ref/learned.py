"""Learned forecasts (MATH_SPEC.md section 27): coefficients in packages/metrics/src/learned/models.json.

Both models were fitted on the Public Jira Dataset v7 (CC BY 4.0) by ml/r2/17_production.py, using only inputs
Reckon stores. Feature arithmetic is IEEE double (math.log1p / math.expm1 / math.log / math.exp), evaluated in a
fixed order so the TypeScript engine produces the same integers. Every output is an integer number of working days.

  27.1  finish date: linear quantile regression on project features; it replaces the Monte Carlo 9/8 factor
        with a monotone map from raw simulated days to calibrated days.
  27.2  task duration: mean of ridge and LightGBM centres on log cycle time per started task (1.6.1); it replaces the size-class P50 / P85 in the
        ageing chart (19.2).
"""
from __future__ import annotations

import json
import math
import re
import os
import struct
from datetime import date, timedelta
from fractions import Fraction as F

from rng import Sfc32

ONE = timedelta(days=1)
_HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = json.load(open(os.path.join(_HERE, "..", "packages", "metrics", "src", "learned", "models.json")))
FIN = MODELS["finish_date"]
DUR = MODELS["task_duration"]


def _d(s):
    return None if s is None else date.fromisoformat(s)


def ceil_f(x: float) -> int:
    return int(math.ceil(x))


def bd(cal, a: date, b: date) -> int:
    """numpy.busday_count(a, b) on the project calendar: working days in [a, b); negative when b < a."""
    if b >= a:
        return cal.between(a - ONE, b - ONE)
    return -cal.between(b - ONE, a - ONE)


def back(cal, x: date, k: int) -> date:
    """x minus k working days (pandas BDay(k) subtraction): the k-th working day strictly before x."""
    while k > 0:
        x -= ONE
        if cal.is_wd(x):
            k -= 1
    return x


def linear_quantile(sorted_vals: list[int], q: float) -> float:
    """numpy.quantile default (linear): h = (n-1) q."""
    n = len(sorted_vals)
    h = (n - 1) * q
    lo = int(math.floor(h))
    hi = min(lo + 1, n - 1)
    return sorted_vals[lo] + (h - lo) * (sorted_vals[hi] - sorted_vals[lo])


def dot(model: dict, coef: list[float], intercept: float, x: list[float]) -> float:
    s = intercept
    for c, v, m, sd in zip(coef, x, model["mean"], model["sd"]):
        s += c * ((v - m) / sd)
    return s


# ---------------------------------------------------------------- 27.1 finish date

def learned_seed(pr) -> str:
    return f"{pr.id}|{pr.as_of.isoformat()}|learned"


def item_simulation(n_rem: int, hist: list[int], runs: int, max_days: int, seed: str) -> list[int]:
    """Working days to finish n_rem items: each day subtracts a uniformly drawn day of the window's completions."""
    rng = Sfc32(seed)
    w = len(hist)
    out = []
    for _ in range(runs):
        left, res = n_rem, max_days
        for day in range(1, max_days + 1):
            left -= hist[rng.index(w)]
            if left <= 0:
                res = day
                break
        out.append(res)
    return out


def finish_basis(pr, items=None) -> dict:
    """What 27.1 and 28.2 read about a set of items as of `as_of`; `v` holds every input except the simulated days."""
    cal, a = pr.cal, pr.as_of
    o = cal.add(a, 1)  # the forecast origin: the first working day after as_of
    items = sorted(pr.items if items is None else items, key=lambda t: t["id"])
    done = [t for t in items if t["status"] == "done" and t.get("completed_date") and _d(t["completed_date"]) <= a]
    open_ = [t for t in items if t["status"] != "done" and t.get("created_date") and _d(t["created_date"]) <= a]
    started = [t for t in open_ if t.get("started_date") and _d(t["started_date"]) <= a]
    W = FIN["window_days"]
    pos = {x: i for i, x in enumerate(cal.last_n(a, W))}
    hist = [0] * W
    for t in done:
        i = pos.get(cal.prev(_d(t["completed_date"])))
        if i is not None:
            hist[i] += 1
    starts = [_d(t["started_date"]) for t in items if t.get("started_date") and _d(t["started_date"]) <= a]
    first = min(starts) if starts else a
    lo = o - timedelta(days=FIN["scope_lookback_calendar_days"])
    scope = sum(1 for t in items if t.get("created_date") and lo <= _d(t["created_date"]) < o)
    asum = 0.0
    for t in started:
        asum += math.log1p(bd(cal, _d(t["started_date"]), o))
    ly = [math.log(max(1, bd(cal, _d(t["started_date"]), _d(t["completed_date"])))) for t in done if t.get("started_date")]
    ssum = 0.0
    for v in ly:
        ssum += v
    v = {
        "log_n_done": math.log1p(len(done)), "log_n_rem": math.log1p(len(open_)),
        "log_n_started": math.log1p(len(started)), "log_n_unstarted": math.log1p(len(open_) - len(started)),
        "thr60": sum(hist) / W, "thr20": sum(hist[-20:]) / 20,
        "log_age_wd": math.log1p(max(0, bd(cal, first, o))), "log_scope60": math.log1p(scope),
        "mean_log_age_open": asum / len(started) if started else 0.0,
        "vpace": (ssum + FIN["pace_shrink"] * FIN["pace_prior_log"]) / (len(ly) + FIN["pace_shrink"]),
        "share_started": len(started) / max(1, len(open_)),
    }
    return {"done": len(done), "open": len(open_), "started": len(started), "hist": hist, "v": v}


def finish_features(pr, items=None, seed_id: str | None = None) -> tuple[list[float] | None, str]:
    """The 14 features of 27.1 as of `as_of`, or (None, reason) when the model does not apply. `items` / `seed_id`: the
    project's own by default, or one milestone's (28.3)."""
    b = finish_basis(pr, items)
    if b["done"] < FIN["min_done"]:
        return None, "learned_too_few_done"
    if b["open"] < FIN["min_remaining"]:
        return None, "learned_too_few_remaining"
    if sum(b["hist"]) == 0:
        return None, "learned_no_recent_completions"
    seed = learned_seed(pr) if seed_id is None else f"{seed_id}|{pr.as_of.isoformat()}|learned"
    sim = sorted(item_simulation(b["open"], b["hist"], FIN["runs"], FIN["max_days"], seed))
    B = [math.log1p(linear_quantile(sim, q)) for q in FIN["quantiles"]]
    x = {**b["v"], "log_B50": B[0], "log_B85": B[1], "log_B95": B[2]}
    return [float(x[f]) for f in FIN["features"]], "ok"


def finish_logs(x: list[float]) -> list[float]:
    """Model P50 / P85 / P95 as ln(1 + working days counted from the day after as_of), ascending."""
    # 27.1.2: inputs are clipped to the range of the fitted releases (the model is linear and would otherwise
    # extrapolate without limit: a team finishing 40 tasks a day got P95s of thousands of years).
    x = [min(max(v, lo), hi) for v, lo, hi in zip(x, FIN["lo"], FIN["hi"])]
    m = [FIN["q"][str(q)] for q in FIN["quantiles"]]
    return sorted(max(0.0, dot(FIN, k["coef"], k["intercept"], x) + k["shift"]) for k in m)


def finish_quantiles(x: list[float]) -> list[int]:
    """Model P50 / P85 / P95 as working days after as_of (k such that the date is cal.add(as_of, k))."""
    return [ceil_f(math.expm1(v)) + 1 for v in finish_logs(x)]


def learned_map(raw_anchor: list[int], model: list[int]):
    """Monotone map g of 27.1: through (R_q, L_q), multiplicative beyond the end anchors. Exact rationals."""
    pts: list[list[int]] = []
    for r, l in zip(raw_anchor, model):
        if pts and pts[-1][0] == r:
            pts[-1][1] = max(pts[-1][1], l)
        else:
            pts.append([r, l])

    def g(x: int) -> int:
        r0, l0 = pts[0]
        if x <= r0:
            v = F(l0, r0) * x
        elif x > pts[-1][0]:
            v = F(pts[-1][1], pts[-1][0]) * x
        else:
            v = None
            for (ra, la), (rb, lb) in zip(pts, pts[1:]):
                if ra < x <= rb:
                    v = la + F(lb - la, rb - ra) * (x - ra)
                    break
        c = -((-v.numerator) // v.denominator)
        return max(1, c)
    return g


# ---------------------------------------------------------------- 27.2 task duration

def _first_assign(events: list[dict], t: dict) -> date | None:
    """Date of the first assignment (an `assignee` event with a non-empty `to`); with no assignee events at all and
    a current assignee, the creation date (assigned on creation); otherwise None (= the start date)."""
    mine = [e for e in events if e.get("task_id") == t["id"] and e.get("type") == "assignee"]
    ev = sorted((e for e in mine if e.get("to")), key=lambda e: e["at"])
    if ev:
        return _d(ev[0]["date"])
    if t.get("assignees") and not mine:
        return _d(t.get("created_date"))
    return None


class Workspace:
    """Workspace-level counts for 27.2 from every project given (all tasks for created / resolved counts)."""

    def __init__(self, prs):
        self.prs = sorted(prs, key=lambda p: p.id)
        self.items = [t for p in self.prs for t in sorted(p.items, key=lambda t: t["id"])]
        self.created = sorted(_d(t["created_date"]) for p in self.prs for t in p.tasks if t.get("created_date"))
        self.resolved = sorted(_d(t["completed_date"]) for p in self.prs for t in p.tasks
                               if t["status"] == "done" and t.get("completed_date"))
        self.done_dates = sorted(_d(t["completed_date"]) for t in self.items
                                 if t["status"] == "done" and t.get("completed_date"))

    def completions(self, cal):
        out = []
        for t in self.items:
            if t["status"] == "done" and t.get("started_date") and t.get("completed_date"):
                s, c = _d(t["started_date"]), _d(t["completed_date"])
                out.append((c, math.log(max(1, bd(cal, s, c))), (t.get("assignees") or [None])[0]))
        return out


def duration_features(pr, ws: Workspace, t: dict) -> list[float]:
    cal = pr.cal
    t0 = _d(t["started_date"])
    nan = float("nan")
    comp = ws.completions(cal)
    person = (t.get("assignees") or [None])[0]
    before = [(c, ly, p) for c, ly, p in comp if c < t0]
    n, s = 0, 0.0
    for _, ly, _ in before:
        n += 1
        s += ly
    team = (s + DUR["pace_shrink_team"] * DUR["pace_prior_log"]) / (n + DUR["pace_shrink_team"])
    if person is not None:
        qn, qs = 0, 0.0
        for _, ly, p in before:
            if p == person:
                qn += 1
                qs += ly
        pmean = (qs + DUR["pace_shrink_person"] * team) / (qn + DUR["pace_shrink_person"])
        person_pace, person_n = pmean - team, math.log1p(qn)
        ns = sum(1 for u in ws.items if (u.get("assignees") or [None])[0] == person and u.get("started_date")
                 and _d(u["started_date"]) < t0)
        nd = sum(1 for u in ws.items if (u.get("assignees") or [None])[0] == person and u["status"] == "done"
                 and u.get("completed_date") and _d(u["completed_date"]) < t0)
        log_wip = math.log1p(max(0, ns - nd))
    else:
        person_pace = person_n = log_wip = nan
    created = _d(t.get("created_date"))
    fa = _first_assign(pr.events, t)
    due = _d(t.get("due_date"))
    has_due = 1 if (due is not None and created is not None and due >= created) else 0
    a_n = sum(1 for c in ws.done_dates if c < t0)
    b_n = sum(1 for c in ws.done_dates if c < back(cal, t0, 10))
    c_n = sum(1 for c in ws.done_dates if c < back(cal, t0, 40))
    cr_n = sum(1 for c in ws.created if c < t0)
    cr20 = sum(1 for c in ws.created if c < back(cal, t0, 20))
    rs_n = sum(1 for c in ws.resolved if c < t0)
    pts, est, title = t.get("points_c"), t.get("estimate_hours_c"), t.get("title")
    x = {
        "log_points": math.log1p(max(0, pts) / 100) if pts is not None else 0.0, "has_points": 1 if pts is not None else 0,
        "log_est_h": math.log1p(max(0, est) / 100) if est is not None else 0.0, "has_est": 1 if est is not None else 0,
        "title_len": len([w for w in re.split(r"[ \t\n\r\f\v]+", title) if w]) if title else nan, "log_wip": log_wip, "person_pace": person_pace,
        "person_n": person_n, "team_pace": team,
        "log_wait": math.log1p(max(0, bd(cal, created, t0))) if created else nan,
        "log_assign_lag": math.log1p(max(0, bd(cal, created, min(fa, t0) if fa is not None else t0))) if created else nan,
        "has_due": has_due, "due_slack": min(250, max(-60, bd(cal, t0, due))) if has_due else 0,
        "thr_regime": math.log((a_n - b_n + 1) / ((b_n - c_n) / 3 + 1)),
        "scope_week": math.log1p((cr_n - cr20) / 4), "log_open": math.log1p(max(0, cr_n - rs_n)),
        "log_age": math.log1p(max(0, bd(cal, ws.created[0], t0))) if ws.created else nan,
        "dow": t0.weekday(),
    }
    return [float(x[f]) for f in DUR["features"]]


def f32(v: float) -> float:
    """Round to the nearest IEEE single (ties to even), as LightGBM saw its inputs in training (Math.fround in TS)."""
    if v != v:
        return v
    try:
        return struct.unpack("f", struct.pack("f", v))[0]
    except OverflowError:
        return math.copysign(math.inf, v)


ZERO32 = f32(1e-35)  # LightGBM kZeroThreshold
GRID = 1048576.0  # 2^20


def grid(v: float) -> float:
    """27.2.2: snap to multiples of 2^-20 (exact in binary). Python's and JavaScript's log differ in the last bit now
    and then, and a tree split is a step: without the snap such a bit could move a task to the other side of a split."""
    return v if v != v else math.floor(v * GRID + 0.5) / GRID


def gbm_centre(x: list[float], trees: list[dict] | None = None) -> float:
    """27.2.2 (and 27.2.5 with its own trees): sum of the LightGBM trees' leaf values, trees in order. Inputs rounded to single precision; a missing
    input follows the split's missing rule (LightGBM NumericalDecision): for missing type None it is 0; for Zero, a
    value within 1e-35 of 0 takes the default branch; for NaN, a NaN takes the default branch. Inputs are first snapped
    to the 2^-20 grid (grid())."""
    xs = [f32(grid(v)) for v in x]
    s = 0.0
    for tr in DUR["gbm"]["trees"] if trees is None else trees:
        fs, th, lc, rc, mm, vs = tr["f"], tr["t"], tr["l"], tr["r"], tr["m"], tr["v"]
        if not fs:
            s += vs[0]
            continue
        i = 0
        while i >= 0:
            fv = xs[fs[i]]
            mt, dl = divmod(mm[i], 2)
            if fv != fv and mt != 2:
                fv = 0.0
            if (mt == 1 and -ZERO32 <= fv <= ZERO32) or (mt == 2 and fv != fv):
                i = lc[i] if dl else rc[i]
            else:
                i = lc[i] if fv <= th[i] else rc[i]
        s += vs[~i]
    return s


def duration_logs(x: list[float]) -> tuple[float, float]:
    """ln P50 / ln P85 of 27.2.2: mean of the ridge centre (inputs clipped, missing at the mean) and the LightGBM centre."""
    c = DUR["intercept"]
    for coef, v, m, sd, lo, hi in zip(DUR["coef"], x, DUR["mean"], DUR["sd"], DUR["lo"], DUR["hi"]):
        if v == v:  # a missing input (NaN) sits at the training mean: z = 0
            v = min(max(v, lo), hi)  # 27.2.2: inputs are clipped to the range of the fitted tasks
            c += coef * ((v - m) / sd)
    c = 0.5 * (c + gbm_centre(x))
    q50, q85 = sorted([c + DUR["shifts"]["0.5"], c + DUR["shifts"]["0.85"]])
    return q50, q85


def duration_quantiles(x: list[float]) -> tuple[int, int]:
    """P50 / P85 cycle time in the engine's convention (working days in [start, finish], 19.2)."""
    q50, q85 = duration_logs(x)
    # 1.7.0: the model is fitted on working days in [start, finish] (same day = 1), so no conversion is added.
    return max(1, ceil_f(math.exp(q50))), max(1, ceil_f(math.exp(q85)))


# ---------------------------------------------------------------- 27.2.5 masked 46-variable model (1.9.0; blended in since 2.0.0)

MASK = json.load(open(os.path.join(_HERE, "..", "packages", "metrics", "src", "learned", "masked.json")))
M_FEATURES = MASK["features"]
M_INDEX = {f: i for i, f in enumerate(M_FEATURES)}


def read_ai_inputs(raw) -> tuple[dict[str, float], list[dict]]:
    """Usable values of a supplied `ai_inputs` object and the refused ones with a reason. Null = not known: skipped."""
    if not isinstance(raw, dict):
        return {}, [{"name": "ai_inputs", "reason": "not_an_object"}]
    vals: dict[str, float] = {}
    bad = []
    for name in sorted(raw):
        v = raw[name]
        i = M_INDEX.get(name)
        if i is None:
            bad.append({"name": name, "reason": "unknown_name"})
            continue
        if v is None:
            continue
        try:
            x = float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else math.nan
        except OverflowError:
            x = math.inf
        if not math.isfinite(x):
            bad.append({"name": name, "reason": "not_a_number"})
        elif name in MASK["integer"] and x != math.floor(x):
            bad.append({"name": name, "reason": "not_an_integer"})
        elif not MASK["lo"][i] <= x <= MASK["hi"][i]:
            bad.append({"name": name, "reason": "out_of_range"})
        else:
            vals[name] = x
    types = [f for f in MASK["types"] if f in vals]
    ones = sum(1 for f in types if vals[f] == 1)
    if ones > 1 or (ones == 0 and len(types) == len(MASK["types"])):
        for f in types:
            del vals[f]
            bad.append({"name": f, "reason": "type_conflict"})
    return vals, sorted(bad, key=lambda b: b["name"])


def engine_inputs(pr, ws: Workspace, t: dict) -> dict[str, float]:
    """The variables of 27.2.5 the engine computes itself: the 18 of 27.2.1 and 7 more. Missing ones are left out."""
    cal, t0 = pr.cal, _d(t["started_date"])
    x = dict(zip(DUR["features"], duration_features(pr, ws, t)))
    items = [(_d(u["started_date"]), (u.get("assignees") or [None])[0]) for u in ws.items if u.get("started_date")]
    comp = [c for c in ws.completions(cal) if c[0] < t0]
    first: dict = {}
    for s, who in items:
        if who is not None and (who not in first or s < first[who]):
            first[who] = s
    x["ws_wip"] = math.log1p(max(0, sum(1 for s, _ in items if s < t0) - len(comp)))
    x["team_people"] = math.log1p(sum(1 for s in first.values() if s < t0))
    x["month_sin"] = math.sin(2 * math.pi * t0.month / 12)
    x["month_cos"] = math.cos(2 * math.pi * t0.month / 12)
    person = (t.get("assignees") or [None])[0]
    if person is not None:
        if person in first:
            x["person_tenure"] = math.log1p(max(0, bd(cal, first[person], t0)))
        mine = [c for c in comp if c[2] == person]
        if mine:
            x["person_idle"] = math.log1p(max(0, bd(cal, max(c[0] for c in mine), t0)))
        n, s = 0, 0.0
        for c, ly, _ in mine:
            if c >= t0 - timedelta(days=60):
                n += 1
                s += ly
        x["person_recent_pace"] = (s + 3 * x["team_pace"]) / (n + 3) - x["team_pace"]
    return {k: v for k, v in x.items() if v == v}


def masked_quantiles(vals: dict[str, float]) -> dict:
    """P50 / P85 from whichever variables are known, with the calibration shifts for that many (27.2.5)."""
    n = len(vals)
    c = gbm_centre([vals.get(f, math.nan) for f in M_FEATURES], MASK["trees"])
    b = next(b for b in MASK["buckets"] if n >= b["min_known"])
    p50, p85 = (max(1, ceil_f(math.exp(c + b[k]) - 1e-9)) for k in ("shift_50", "shift_85"))
    of = len(M_FEATURES)
    return {"c50": c + b["shift_50"], "p50": p50, "p85": p85, "known": n, "of": of, "coverage": _frac(n, of), "confidence": b["confidence"]}


def _frac(n: int, d: int) -> str:
    q = F(n, d)
    return f"{q.numerator}/{q.denominator}"


def ai_note(raw, model: str | None, why: str, known: int | None = None) -> dict:
    """The row's `inputs` block when the masked model did not answer: every supplied value with why it went unused."""
    vals, bad = read_ai_inputs(raw)
    bad = sorted(bad + [{"name": f, "reason": why} for f in vals], key=lambda b: b["name"])
    of = None if known is None else len(DUR["features"])
    return {"model": model, "known": known, "of": of, "coverage": None if known is None else _frac(known, of),
            "confidence": None, "ai_used": [], "ai_ignored": bad}


def duration_answer(pr, ws: Workspace, t: dict, mode: str) -> tuple[int, int, dict | None, float, str]:
    """P50, P85, the `inputs` block (None when the task carries no `ai_inputs`: then this is exactly 27.2.2), ln P50 before
    rounding, and the residual table of 28.1. The 46-variable model takes part only when `mode` is not "standard" and a
    supplied value fills a variable the engine lacks: alone with "masked", at half weight with "blend" (27.2.6)."""
    raw = t.get("ai_inputs")
    x = duration_features(pr, ws, t)
    q50 = duration_logs(x)[0]
    if raw is not None and mode != "standard":
        own = engine_inputs(pr, ws, t)
        vals, bad = read_ai_inputs(raw)
        used = [f for f in sorted(vals) if f not in own]
        if used:
            r = masked_quantiles({**vals, **own})
            w = STAGES["blend_weight"]
            c = r["c50"] if mode == "masked" else w * r["c50"] + (1 - w) * q50
            p50, p85 = r["p50"], r["p85"]
            if mode != "masked":
                p50, p85 = (max(1, ceil_f(math.exp(v) - 1e-9)) for v in (c, c + residual_quantile("blend", 0.15)))
            bad = sorted(bad + [{"name": f, "reason": "engine_value_used"} for f in vals if f in own], key=lambda b: b["name"])
            return p50, p85, {"model": "masked_46" if mode == "masked" else "blend", "known": r["known"], "of": r["of"],
                              "coverage": r["coverage"], "confidence": r["confidence"], "ai_used": used, "ai_ignored": bad}, c, "blend"
    p50, p85 = duration_quantiles(x)
    note = None if raw is None else ai_note(raw, "standard_18", "model_off" if mode == "standard" else "engine_value_used",
                                            sum(1 for v in x if v == v))
    return p50, p85, note, q50, "standard"


def partial_duration(inp: dict) -> dict:
    """`reckon.partial_duration.v1` {inputs} -> P50 / P85 from any subset of the 46 variables, with no project."""
    vals, bad = read_ai_inputs(inp.get("inputs"))
    out = {"schema": "reckon.partial_duration_result.v1", "available": bool(vals), "reason": None if vals else "no_usable_inputs",
           "model": "masked_46", "p50_days": None, "p85_days": None, "known": len(vals), "of": len(M_FEATURES),
           "coverage": _frac(len(vals), len(M_FEATURES)), "confidence": None, "used": sorted(vals), "ignored": bad,
           "missing": [f for f in M_FEATURES if f not in vals]}
    if vals:
        r = masked_quantiles(vals)
        out.update(p50_days=r["p50"], p85_days=r["p85"], confidence=r["confidence"])
    return out


# ---------------------------------------------------------------- 28 (2.0.0): trained models for what 27 leaves open

STAGES = json.load(open(os.path.join(_HERE, "..", "packages", "metrics", "src", "learned", "stages.json")))


def residual_survival(kind: str, z: float) -> float:
    """28.1: P(ln T - c > z), c = ln of the model's P50. Linear between the table's points, a Pareto tail beyond."""
    m = STAGES["residual"][kind]
    u, r = m["u"], m["r"]
    if z < r[0]:
        return 1.0
    if z >= r[-1]:
        return (1 - u[-1]) * math.exp(-m["alpha"] * (z - r[-1]))
    i = next(j for j in range(len(r) - 1, -1, -1) if r[j] <= z)
    return 1 - (u[i] + ((z - r[i]) / (r[i + 1] - r[i])) * (u[i + 1] - u[i]))


def residual_quantile(kind: str, s: float) -> float:
    m = STAGES["residual"][kind]
    u, r = m["u"], m["r"]
    p = 1 - s
    if p <= u[0]:
        return r[0]
    if p >= u[-1]:
        return r[-1] + math.log((1 - u[-1]) / s) / m["alpha"]
    j = next(j for j in range(1, len(u)) if u[j] >= p)
    return r[j - 1] + ((p - u[j - 1]) / (u[j] - u[j - 1])) * (r[j] - r[j - 1])


def chance_within(kind: str, c: float, age: int, horizon: int) -> int:
    """P(T <= age + horizon | T > age) in millionths."""
    base = residual_survival(kind, math.log(age) - c) if age >= 1 else 1.0
    p = 1 - residual_survival(kind, math.log(max(0, age) + horizon) - c) / base
    return min(1000000, max(0, math.floor(p * 1000000 + 0.5)))


def median_left(kind: str, c: float, age: int) -> int:
    """Median working days still needed by a task open for `age` days (0 = not started), at least 1."""
    if age < 1:
        return max(1, ceil_f(math.exp(c) - 1e-9))
    s = residual_survival(kind, math.log(age) - c)
    return max(1, ceil_f(math.exp(c + residual_quantile(kind, s / 2)) - age - 1e-9))


def _stage(key: str, v: dict) -> tuple[list[float], bool]:
    m, cap = STAGES[key], STAGES["finish_rules"]["max_log"]
    x = [min(max(v[f], lo), hi) for f, lo, hi in zip(m["features"], m["lo"], m["hi"])]
    ks = [m["q"][str(q)] for q in m["quantiles"]]
    return sorted(min(cap, max(0.0, dot(m, k["coef"], k["intercept"], x))) for k in ks), \
        any(v[f] > hi + 1e-6 for f, hi in zip(m["features"], m["hi"]))


def finish_curve(pr, items=None):
    """28.2: (model, levels, logs, beyond training) for the day as much work as is open now is finished, or the reason (a string) for no date."""
    a, cal, R = pr.as_of, pr.cal, STAGES["finish_rules"]
    items = sorted(pr.items if items is None else items, key=lambda t: t["id"])

    def up_to(s):
        k = _d(s) if s else None
        return k if k is not None and k <= a else None

    items = [t for t in items if t["status"] == "done" or not t.get("created_date") or _d(t["created_date"]) <= a]
    # finished the day it was added, never started, several at once: a pasted or imported list, not a pace
    pasted = [t for t in items if t["status"] == "done" and not t.get("started_date") and t.get("completed_date")
              and t["completed_date"] == t.get("created_date")]
    bulk = [t for t in pasted if sum(1 for u in pasted if _d(u["completed_date"]) == _d(t["completed_date"])) >= R["import_same_day"]]
    done = [t for t in items if t["status"] == "done"]
    fin = [(up_to(t.get("completed_date")), up_to(t.get("started_date"))) for t in done if t not in bulk and up_to(t.get("completed_date"))]
    opn = [t for t in items if t["status"] != "done"]
    st = [t for t in opn if t["status"] in ("in_progress", "in_review", "blocked") or up_to(t.get("started_date"))]
    if not opn or len(items) < R["min_tasks"]:
        return "too_few_tasks"
    if not done:
        return "nothing_finished" if st else "nothing_started"
    added = [up_to(t["created_date"]) for t in items if up_to(t.get("created_date"))]
    age = cal.between(min(added + [up_to(t["started_date"]) for t in items if up_to(t.get("started_date"))] + [f for f, _ in fin] + [a]), a)
    ages = sorted(cal.between(f, a) for f, _ in fin)
    w = len(fin) / len(done)
    undated = "added_finished" if bulk else "no_finish_dates"
    if 2 * w < 1:
        if not added or 2 * added.count(min(added)) > len(items) or age > R["counts_max_age"]:
            return undated
    elif ages[0] >= R["quiet_days"]:
        return "no_recent_finish"
    levels = STAGES["finish_work"]["quantiles"]
    counts = None if w == 1 else _stage("finish_counts", {"load_all": math.log1p(len(opn) * (age + 1) / (len(done) + 0.5))})
    if w == 0:
        return "counts", levels, counts[0], counts[1], undated
    cy = [math.log(max(1, cal.between(s, f))) for f, s in fin if s and s <= f]
    ssum = 0.0
    for v in cy:
        ssum += v

    def faded(k):
        return math.exp(-k / R["pace_days"])

    span = (1 - faded(age + 1)) / (1 - faded(1)) + R["pace_prior_days"]
    vpace = (ssum + FIN["pace_shrink"] * FIN["pace_prior_log"]) / (len(cy) + FIN["pace_shrink"])
    # the earliest answer over the list as it stood after each finish day, later finishes counted as still open
    own, left = ([math.inf] * len(levels), False), len(opn) + len(fin)
    finishes = finish_days = 0.0
    for k in sorted(set(ages), reverse=True):
        left -= ages.count(k)
        finishes += ages.count(k) * faded(k)
        finish_days += faded(k)
        load = math.log1p((left * span) / (finishes + 0.5))
        regular = max(0.0, R["regular_shift"] + math.log((finish_days + 0.5) / span))
        then = _stage("finish_work", {"load": load, "regular": regular, "load_regular": load * regular, "quiet": math.log1p(k / R["quiet_days"]), "vpace": vpace})
        own = [min(x, y) for x, y in zip(own[0], then[0])], then[1]
    logs = own[0] if counts is None else [w * x + (1 - w) * y for x, y in zip(own[0], counts[0])]
    return "counts" if 2 * w < 1 else "pace", levels, logs, own[1] or bool(counts and counts[1]), undated if 2 * w < 1 else None


def curve_days(log: float) -> int:
    return max(1, ceil_f(math.expm1(log) - 1e-9) + 1)


def curve_at(curve, p: float) -> float:
    _, L, V = curve[:3]
    if p <= L[0]:
        return V[0] * p / L[0]
    for j in range(1, len(L)):
        if p > L[j]:
            continue
        return V[j] if p == L[j] else V[j - 1] + ((p - L[j - 1]) / (L[j] - L[j - 1])) * (V[j] - V[j - 1])
    return V[-1] + STAGES["finish_rules"]["tail_slope"] * math.log((1 - L[-1]) / (1 - p))


def curve_runs(curve, runs: int, horizon: int) -> list[int | None]:
    """The curve as `runs` equally likely durations, ascending; None beyond the horizon."""
    ks = [curve_days(curve_at(curve, 1 - 0.5 / runs if i + 1 == runs else (i + 1) / runs)) for i in range(runs)]
    return [None if k > horizon else k for k in ks]
