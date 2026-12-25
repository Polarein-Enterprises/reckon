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


def finish_features(pr) -> tuple[list[float] | None, str]:
    """The 14 features of 27.1 as of `as_of`, or (None, reason) when the model does not apply."""
    cal, a = pr.cal, pr.as_of
    o = cal.add(a, 1)  # the forecast origin: the first working day after as_of
    items = sorted(pr.items, key=lambda t: t["id"])
    done = [t for t in items if t["status"] == "done" and t.get("completed_date") and _d(t["completed_date"]) <= a]
    done_ids = {t["id"] for t in done}
    open_ = [t for t in items if t["id"] not in done_ids and t["status"] != "done"
             and t.get("created_date") and _d(t["created_date"]) <= a]
    started = [t for t in open_ if t.get("started_date") and _d(t["started_date"]) <= a]
    if len(done) < FIN["min_done"]:
        return None, "learned_too_few_done"
    if len(open_) < FIN["min_remaining"]:
        return None, "learned_too_few_remaining"
    W = FIN["window_days"]
    days = cal.last_n(a, W)
    pos = {x: i for i, x in enumerate(days)}
    hist = [0] * W
    for t in done:
        i = pos.get(cal.prev(_d(t["completed_date"])))
        if i is not None:
            hist[i] += 1
    if sum(hist) == 0:
        return None, "learned_no_recent_completions"
    starts = [_d(t["started_date"]) for t in items if t.get("started_date") and _d(t["started_date"]) <= a]
    first = min(starts) if starts else a
    lo = o - timedelta(days=FIN["scope_lookback_calendar_days"])
    scope = sum(1 for t in items if t.get("created_date") and lo <= _d(t["created_date"]) < o)
    ages = [math.log1p(bd(cal, _d(t["started_date"]), o)) for t in started]
    ly = [math.log(max(1, bd(cal, _d(t["started_date"]), _d(t["completed_date"])))) for t in done if t.get("started_date")]
    ssum = 0.0
    for v in ly:
        ssum += v
    vpace = (ssum + FIN["pace_shrink"] * FIN["pace_prior_log"]) / (len(ly) + FIN["pace_shrink"])
    sim = sorted(item_simulation(len(open_), hist, FIN["runs"], FIN["max_days"], learned_seed(pr)))
    B = [linear_quantile(sim, q) for q in FIN["quantiles"]]
    asum = 0.0
    for v in ages:
        asum += v
    x = {
        "log_n_done": math.log1p(len(done)), "log_n_rem": math.log1p(len(open_)),
        "log_n_started": math.log1p(len(started)), "log_n_unstarted": math.log1p(len(open_) - len(started)),
        "thr60": sum(hist) / W, "thr20": sum(hist[-20:]) / 20,
        "log_age_wd": math.log1p(max(0, bd(cal, first, o))), "log_scope60": math.log1p(scope),
        "mean_log_age_open": asum / len(ages) if ages else 0.0, "vpace": vpace,
        "log_B50": math.log1p(B[0]), "log_B85": math.log1p(B[1]), "log_B95": math.log1p(B[2]),
        "share_started": len(started) / max(1, len(open_)),
    }
    return [float(x[f]) for f in FIN["features"]], "ok"


def finish_quantiles(x: list[float]) -> list[int]:
    """Model P50 / P85 / P95 as working days after as_of (k such that the date is cal.add(as_of, k))."""
    # 27.1.2: inputs are clipped to the range of the fitted releases (the model is linear and would otherwise
    # extrapolate without limit: a team finishing 40 tasks a day got P95s of thousands of years).
    x = [min(max(v, lo), hi) for v, lo, hi in zip(x, FIN["lo"], FIN["hi"])]
    vals = []
    for q in FIN["quantiles"]:
        m = FIN["q"][str(q)]
        vals.append(math.expm1(dot(FIN, m["coef"], m["intercept"], x) + m["shift"]))
    vals = sorted(max(0.0, v) for v in vals)
    return [ceil_f(v) + 1 for v in vals]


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
        "log_assign_lag": math.log1p(max(0, bd(cal, created, fa if fa is not None else t0))) if created else nan,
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


def gbm_centre(x: list[float]) -> float:
    """27.2.2: sum of the LightGBM trees' leaf values, trees in order. Inputs rounded to single precision; a missing
    input follows the split's missing rule (LightGBM NumericalDecision): for missing type None it is 0; for Zero, a
    value within 1e-35 of 0 takes the default branch; for NaN, a NaN takes the default branch. Inputs are first snapped
    to the 2^-20 grid (grid())."""
    xs = [f32(grid(v)) for v in x]
    s = 0.0
    for tr in DUR["gbm"]["trees"]:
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


def duration_quantiles(x: list[float]) -> tuple[int, int]:
    """P50 / P85 cycle time in the engine's convention (working days in [start, finish], 19.2).
    Centre = mean of the ridge centre (inputs clipped, missing at the mean) and the LightGBM centre (27.2.2)."""
    c = DUR["intercept"]
    for coef, v, m, sd, lo, hi in zip(DUR["coef"], x, DUR["mean"], DUR["sd"], DUR["lo"], DUR["hi"]):
        if v == v:  # a missing input (NaN) sits at the training mean: z = 0
            v = min(max(v, lo), hi)  # 27.2.2: inputs are clipped to the range of the fitted tasks
            c += coef * ((v - m) / sd)
    c = 0.5 * (c + gbm_centre(x))
    q50, q85 = sorted([c + DUR["shifts"]["0.5"], c + DUR["shifts"]["0.85"]])
    return max(1, ceil_f(math.exp(q50))) + 1, max(1, ceil_f(math.exp(q85))) + 1
