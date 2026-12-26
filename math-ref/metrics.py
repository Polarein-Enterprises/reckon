"""Deterministic project metrics (MATH_SPEC.md sections 3-8).

Everything here is exact: integers (points in hundredths, "centipoints") and
fractions.Fraction. No floats. Rounding happens only in the *_display helpers.
"""
from __future__ import annotations

from datetime import date, timedelta
from fractions import Fraction as F
from typing import Any, Iterable

ONE_DAY = timedelta(days=1)
SIZE_POINTS_C = {"XS": 100, "S": 200, "M": 300, "L": 500, "XL": 800}


# ---------------------------------------------------------------- helpers

def d(s: str | None) -> date | None:
    return None if s is None else date.fromisoformat(s)


def iso(x: date | None) -> str | None:
    return None if x is None else x.isoformat()


def frac(x: F | int | None) -> str | None:
    """Canonical exact output: 'num/den' in lowest terms, den > 0."""
    if x is None:
        return None
    x = F(x)
    return f"{x.numerator}/{x.denominator}"


def floor_frac(x: F) -> int:
    return x.numerator // x.denominator


def ceil_frac(x: F) -> int:
    return -((-x.numerator) // x.denominator)


def round_half_even(x: F) -> int:
    return round(F(x))  # Python rounds Fraction half to even


def median_half_even(values: list[int]) -> int:
    """Median of integers; even count -> mean of the two middle values rounded half to even."""
    v = sorted(values)
    n = len(v)
    if n == 0:
        raise ValueError("empty")
    if n % 2 == 1:
        return v[n // 2]
    return round_half_even(F(v[n // 2 - 1] + v[n // 2], 2))


def quantile_type1(sorted_vals: list, p: F):
    """Inverse empirical CDF (Hyndman-Fan type 1): x_(ceil(p*n)), 1-based, p in (0,1]."""
    n = len(sorted_vals)
    k = ceil_frac(F(p) * n)
    k = min(max(k, 1), n)
    return sorted_vals[k - 1]


def percent_display(x: F | None, work_remaining: bool = False) -> dict:
    """Progress-style display: floor to whole percent; '<1%' when 0 < x < 1%. 100% only when x == 1.

    work_remaining (section 1.1, spec 1.1): some in-scope work item is not done. Then x == 1 shows 99% (bp 9999),
    so the dial never reads 100 with work left (an open 0-point item, an open parent whose subtasks are all done,
    a manual 100% check-in). With no work items nothing is open: a manual 100% shows 100% (spec 1.1, PROP1).
    """
    if x is None:
        return {"bp": None, "display": None, "text": "—"}
    if work_remaining and x == 1:
        return {"bp": 9999, "display": 99, "text": "99%"}
    bp = floor_frac(x * 10000)
    pct = floor_frac(x * 100)
    text = "<1%" if (x > 0 and pct == 0) else f"{pct}%"
    return {"bp": bp, "display": pct, "text": text}


def probability_display(count: int, n: int, down: bool = False) -> dict:
    """Chance display: half-even whole percent (`down`: rounded down), clamped to 1..99 unless 0 or all runs."""
    x = F(count, n)
    pct = count * 100 // n if down else round_half_even(x * 100)
    if 0 < count < n:
        pct = min(max(pct, 1), 99)
    text = f"{pct}%"
    if 0 < count < n and x < F(1, 100):
        text = "<1%"
    if 0 < count < n and x > F(99, 100):
        text = ">99%"
    return {"exact": frac(x), "display": pct, "text": text}


def chance_display(x: F) -> dict:
    """Probability display (1.1) for an exact probability x in [0, 1]: whole percent half to even, clamped to
    1..99 unless x is 0 or 1, with '<1%' / '>99%' in those bands. Same rule as probability_display."""
    x = F(x)
    if not 0 <= x <= 1:
        raise ValueError("probability out of range")
    pct = round_half_even(x * 100)
    partial = 0 < x < 1
    if partial:
        pct = min(max(pct, 1), 99)
    text = f"{pct}%"
    if partial and x < F(1, 100):
        text = "<1%"
    if partial and x > F(99, 100):
        text = ">99%"
    return {"exact": frac(x), "display": pct, "text": text}


SQRT_DIGITS = 12


def sqrt_floor(x: F, digits: int = SQRT_DIGITS) -> F:
    """Normative square root (1.2): isqrt(floor(x * 10^(2 digits))) / 10^digits, i.e. sqrt(x) truncated to 12
    decimals. Exact whenever sqrt(x) has at most 12 decimals; otherwise low by less than 10^-12. Integer-only, so
    both engines produce the same value."""
    import math
    x = F(x)
    if x < 0:
        raise ValueError("sqrt of a negative number")
    scale = 10 ** (2 * digits)
    return F(math.isqrt(floor_frac(x * scale)), 10 ** digits)


# ---------------------------------------------------------------- calendar

class Calendar:
    """Working-day calendar. Dates are local calendar dates in the workspace time zone."""

    def __init__(self, cal: dict):
        self.weekdays = frozenset(cal.get("working_weekdays", [1, 2, 3, 4, 5]))  # ISO 1=Mon..7=Sun
        if not self.weekdays:
            raise ValueError("calendar has no working weekdays")
        self.holidays = frozenset(date.fromisoformat(h) for h in cal.get("holidays", []))

    def is_wd(self, x: date) -> bool:
        return x.isoweekday() in self.weekdays and x not in self.holidays

    def between(self, a: date, b: date) -> int:
        """Working days in the half-open interval (a, b]. 0 if b <= a."""
        n, x = 0, a + ONE_DAY
        while x <= b:
            if self.is_wd(x):
                n += 1
            x += ONE_DAY
        return n

    def index(self, start: date, x: date) -> int:
        """Working days in [start, x] (the day index of x when start is day 1)."""
        return self.between(start - ONE_DAY, x)

    def add(self, x: date, k: int) -> date:
        """The k-th working day after x (k >= 1); k == 0 returns x."""
        while k > 0:
            x += ONE_DAY
            if self.is_wd(x):
                k -= 1
        return x

    def date_of_index(self, start: date, k: int) -> date:
        """Inverse of index for k >= 1: the k-th working day counting from start inclusive."""
        return self.add(start - ONE_DAY, k)

    def prev(self, x: date) -> date:
        """Latest working day <= x."""
        while not self.is_wd(x):
            x -= ONE_DAY
        return x

    def last_n(self, end: date, n: int) -> list[date]:
        """The n working days ending at prev(end), oldest first."""
        out, x = [], self.prev(end)
        while len(out) < n:
            if self.is_wd(x):
                out.append(x)
            x -= ONE_DAY
        return out[::-1]


# ---------------------------------------------------------------- task model

class Project:
    """Parsed canonical input (schema reckon.project.v1)."""

    def __init__(self, inp: dict):
        self.raw = inp
        self.as_of = d(inp["as_of"])
        self.cal = Calendar(inp.get("calendar", {}))
        p = inp["project"]
        self.id = p["id"]
        self.start = d(p.get("start_date"))
        self.target = d(p.get("target_date"))
        self.method = p.get("progress_method", "effort")
        self.settings = default_settings(inp.get("settings", {}))
        self.tasks = inp.get("tasks", [])
        self.milestones = inp.get("milestones", [])
        self.events = inp.get("events", [])
        self.status_updates = inp.get("status_updates", [])
        self.baseline = inp.get("baseline")
        for t in self.tasks:
            for k in ("completed_date", "created_date", "started_date"):
                v = t.get(k)
                if v is not None and d(v) > self.as_of:
                    raise ValueError(f"task {t['id']} has {k} after as_of; pass state as of as_of")
        self.by_id = {t["id"]: t for t in self.tasks}
        # Work items: top-level, not cancelled.
        self.items = [t for t in self.tasks if t.get("parent_id") is None and t["status"] != "cancelled"]
        self.children: dict[str, list[dict]] = {}
        for t in self.tasks:
            if t.get("parent_id") is not None and t["status"] != "cancelled":
                self.children.setdefault(t["parent_id"], []).append(t)
        est = [t["points_c"] for t in self.items if t.get("points_c") is not None]
        if est:
            self.imputation = "median"
            self.median_c = median_half_even(est)
        else:
            self.imputation = "unit"  # nothing estimated: every item counts as 1 point
            self.median_c = 100
        self.unestimated = sum(1 for t in self.items if t.get("points_c") is None)

    def pts(self, t: dict) -> int:
        """Effective points (centipoints) of a work item."""
        if self.imputation == "unit":
            return 100
        p = t.get("points_c")
        return self.median_c if p is None else p

    def credit(self, t: dict) -> F:
        """Completion credit in [0, 1]: 1 if done; else direct-subtask completion ratio; else 0."""
        if t["status"] == "done":
            return F(1)
        kids = self.children.get(t["id"], [])
        if kids:
            return F(sum(1 for k in kids if k["status"] == "done"), len(kids))
        return F(0)

    def all_done(self) -> bool:
        return bool(self.items) and all(t["status"] == "done" for t in self.items)

    def last_completion(self) -> date | None:
        ds = [d(t["completed_date"]) for t in self.items if t["status"] == "done" and t.get("completed_date")]
        return max(ds) if ds else None

    def history_start(self) -> date:
        if self.start is not None:
            return self.start
        cs = [d(t["created_date"]) for t in self.tasks if t.get("created_date")]
        return min(cs) if cs else self.as_of

    def scope_start(self) -> date | None:
        if self.baseline and self.baseline.get("created_date"):
            return d(self.baseline["created_date"])
        return self.start


def default_settings(s: dict) -> dict:
    mc = {"runs": 10000, "window_max": 60, "horizon": 2000, "min_done_items": 10,
          "min_history_days": 15, "min_history_floor": 5, "calibration_factor": "9/8",
          "scope_mode": "none", "scope_recent_days": 10, "correction": "learned", "prediction": "ml"}
    mc.update(s.get("mc", {}))
    mc["prediction"] = "classic" if mc["correction"] == "factor" or mc["prediction"] == "classic" else "ml"
    if mc.get("duration_model") not in ("standard", "masked", "blend"):
        mc["duration_model"] = "blend" if mc["prediction"] == "ml" else "standard"
    health = {"spi_on_track": "19/20", "spi_at_risk": "17/20", "p85_overrun_at_risk": "1/10"}
    health.update(s.get("health", {}))
    return {
        "mc": mc,
        "health": health,
        "ewma_alpha": s.get("ewma_alpha", "1/10"),
        "stale_days": s.get("stale_days", 5),
    }


# ---------------------------------------------------------------- progress (section 3)

def progress_effort(pr: Project, items: list[dict] | None = None) -> F | None:
    items = pr.items if items is None else items
    if not items:
        return None
    total = sum(pr.pts(t) for t in items)
    if total == 0:  # every item explicitly 0 points: fall back to credit per item
        return sum((pr.credit(t) for t in items), F(0)) / len(items)
    return sum((pr.pts(t) * pr.credit(t) for t in items), F(0)) / total


def progress_count(pr: Project) -> F | None:
    if not pr.items:
        return None
    return F(sum(1 for t in pr.items if t["status"] == "done"), len(pr.items))


def progress_milestone(pr: Project) -> tuple[F | None, int, bool]:
    """Returns (value, items excluded because not in a weighted milestone, fell_back_to_effort)."""
    ms = [m for m in pr.milestones if int(m.get("weight", 1)) > 0]
    if not ms:
        return progress_effort(pr), 0, True
    ids = {m["id"] for m in ms}
    excluded = sum(1 for t in pr.items if t.get("milestone_id") not in ids)
    num, den = F(0), 0
    for m in ms:
        w = int(m.get("weight", 1))
        its = [t for t in pr.items if t.get("milestone_id") == m["id"]]
        if its:
            pm = progress_effort(pr, its)
        else:
            pm = F(1) if m.get("status") == "done" else F(0)
        num += w * pm
        den += w
    return num / den, excluded, False


def progress_manual(pr: Project) -> tuple[F | None, str | None]:
    ups = [u for u in pr.status_updates if u.get("progress_pct") is not None]
    if not ups:
        return None, None
    u = max(ups, key=lambda u: (u["date"], u.get("at", "")))
    pct = int(u["progress_pct"])
    if not 0 <= pct <= 100:
        raise ValueError("progress_pct out of range")
    return F(pct, 100), u["date"]


def compute_progress(pr: Project) -> dict:
    eff = progress_effort(pr)
    cnt = progress_count(pr)
    ms, excluded, fell_back = progress_milestone(pr)
    man, man_date = progress_manual(pr)
    by = {"effort": eff, "milestone": ms, "count": cnt, "manual": man}
    v = by[pr.method]
    done_c = sum(pr.pts(t) for t in pr.items if t["status"] == "done")
    total_c = sum(pr.pts(t) for t in pr.items)
    out = {
        "method": pr.method,
        "value": frac(v),
        **percent_display(v, work_remaining=any(t["status"] != "done" for t in pr.items)),
        "by_method": {k: frac(x) for k, x in by.items()},
        "done_c": done_c,
        "total_c": total_c,
        "remaining_c": total_c - done_c,
        "items": len(pr.items),
        "done_items": sum(1 for t in pr.items if t["status"] == "done"),
        "cancelled_items": sum(1 for t in pr.tasks if t.get("parent_id") is None and t["status"] == "cancelled"),
        "unestimated_items": pr.unestimated,
        "imputation": pr.imputation,
        "imputed_points_c": pr.median_c if pr.unestimated and pr.imputation == "median" else None,
        "milestone_unassigned_items": excluded,
        "milestone_fallback_to_effort": fell_back,
        "manual_set_date": man_date,
    }
    return out


# ---------------------------------------------------------------- planned value, EV, ES (section 4)

class PlanCurve:
    """PV(k) for k working days since baseline start (k = 0 is before the first day)."""

    def __init__(self, pr: Project):
        b = pr.baseline
        self.ok = False
        self.reason = None
        if not b:
            self.reason = "no_baseline"
            return
        self.start = d(b.get("start_date")) or pr.start
        if self.start is None:
            self.reason = "no_start_date"
            return
        cal, start = pr.cal, self.start
        target = d(b.get("target_date"))
        mdue = {m["id"]: d(m["due_date"]) for m in b.get("milestones", []) if m.get("due_date")}
        dues_sorted = sorted(set(mdue.values()))
        self.parts: list[tuple[int, int, int, str]] = []  # (points_c, ka, kb, task_id)
        self.unplannable = 0
        self.descoped = 0
        for bt in b.get("tasks", []):
            cur = pr.by_id.get(bt["task_id"])
            if cur is None or cur["status"] == "cancelled" or cur.get("parent_id") is not None:
                self.descoped += 1
                continue
            p = int(bt["points_c"])
            if bt.get("due_date"):
                kb = cal.index(start, d(bt["due_date"]))
                self.parts.append((p, kb, kb, bt["task_id"]))
            elif bt.get("milestone_id") in mdue:
                md = mdue[bt["milestone_id"]]
                prev = [x for x in dues_sorted if x < md]
                ka = cal.index(start, prev[-1]) if prev else 0
                kb = cal.index(start, md)
                self.parts.append((p, min(ka, kb), kb, bt["task_id"]))
            elif target is not None:
                self.parts.append((p, 0, cal.index(start, target), bt["task_id"]))
            else:
                self.unplannable += 1
        self.bac = sum(p for p, *_ in self.parts)
        if self.bac == 0:
            self.reason = "zero_planned_value"
            return
        self.pd = max(kb for _, _, kb, _ in self.parts)
        self.ok = True

    def pv(self, k: int) -> F:
        tot = F(0)
        for p, ka, kb, _ in self.parts:
            if k >= kb:
                tot += p
            elif kb > ka and k > ka:
                tot += F(p * (k - ka), kb - ka)
        return tot


def compute_schedule(pr: Project, prog: dict) -> dict:
    pc = PlanCurve(pr)
    if not pc.ok:
        return {"available": False, "reason": pc.reason}
    cal = pr.cal
    done = pr.all_done()
    at_date = pr.last_completion() if done and pr.last_completion() else pr.as_of
    at = max(cal.index(pc.start, at_date), 0)
    ev = F(0)
    for p, _, _, tid in pc.parts:
        ev += p * pr.credit(pr.by_id[tid])
    pv_at = pc.pv(at)
    planned = pv_at / pc.bac
    # Earned schedule (Lipke), with PV linearly interpolated between whole days.
    # The set {t : PV(t) = EV} is an interval [lo, hi] (a point on a rising stretch, wider on a
    # plateau). ES = AT clamped into [lo, hi], so a flat stretch of the plan reads "on plan".
    # Lipke's formula C + (EV - PV(C)) / (PV(C+1) - PV(C)) is hi. When EV >= BAC, ES = PD.
    if ev >= pc.bac:
        es = F(pc.pd)
    elif pc.pv(0) > ev:
        es = F(0)
    else:
        c = max(k for k in range(0, pc.pd + 1) if pc.pv(k) <= ev)
        hi = c + (ev - pc.pv(c)) / (pc.pv(c + 1) - pc.pv(c))
        k = min(k for k in range(0, pc.pd + 1) if pc.pv(k) >= ev)
        lo = F(k) if k == 0 or pc.pv(k) == ev else (k - 1) + (ev - pc.pv(k - 1)) / (pc.pv(k) - pc.pv(k - 1))
        es = min(max(F(at), lo), hi)
    spi = (ev / pv_at) if pv_at > 0 else None
    spi_t = (es / at) if at > 0 else None
    ahead = (es - at) if at > 0 else None
    out = {
        "available": True,
        "baseline_start": iso(pc.start),
        "bac_c": pc.bac,
        "planned_duration_days": pc.pd,
        "planned_finish": iso(cal.date_of_index(pc.start, pc.pd)) if pc.pd > 0 else iso(pc.start),
        "actual_days": at,
        "pv_c": frac(pv_at),
        "ev_c": frac(ev),
        "planned_progress": frac(planned),
        "planned_progress_display": percent_display(planned),
        "spi": frac(spi),
        "spi_display": None if spi is None else fmt2(spi),
        "es_days": frac(es),
        "spi_t": frac(spi_t),
        "spi_t_display": None if spi_t is None else fmt2(spi_t),
        "days_ahead": frac(ahead),
        "days_ahead_display": None if ahead is None else round_half_even(ahead),
        "days_ahead_text": None if ahead is None else days_text(round_half_even(ahead)),
        "descoped_baseline_items": pc.descoped,
        "unplannable_baseline_items": pc.unplannable,
    }
    return out


def fmt2(x: F) -> str:
    """Two decimals, half to even (SPI display)."""
    h = round_half_even(x * 100)
    sign = "-" if h < 0 else ""
    h = abs(h)
    return f"{sign}{h // 100}.{h % 100:02d}"


def fmt1(x: F) -> str:
    h = round_half_even(x * 10)
    sign = "-" if h < 0 else ""
    h = abs(h)
    return f"{sign}{h // 10}.{h % 10}"


def days_text(n: int) -> str:
    if n == 0:
        return "on plan"
    unit = "working day" if abs(n) == 1 else "working days"
    return f"{abs(n)} {unit} {'ahead' if n > 0 else 'behind'}"


# ---------------------------------------------------------------- throughput, cycle time, scope (section 5-6)

def history(pr: Project) -> dict:
    cal = pr.cal
    hs = pr.history_start()
    hist_days = cal.index(hs, pr.as_of) if hs <= pr.as_of else 0
    w = min(hist_days, int(pr.settings["mc"]["window_max"]))
    days = cal.last_n(pr.as_of, w) if w > 0 else []
    pos = {x: i for i, x in enumerate(days)}
    done_c, done_n, added_c = [0] * w, [0] * w, [0] * w
    for t in pr.items:
        if t["status"] == "done" and t.get("completed_date"):
            j = pos.get(cal.prev(d(t["completed_date"])))
            if j is not None:
                done_c[j] += pr.pts(t)
                done_n[j] += 1
    ss = pr.scope_start()
    if ss is not None:
        for t in pr.items:
            cd = d(t.get("created_date"))
            if cd is not None and cd > ss:
                j = pos.get(cal.prev(cd))
                if j is not None:
                    added_c[j] += pr.pts(t)
    return {"history_days": hist_days, "days": days, "done_c": done_c, "done_n": done_n, "added_c": added_c}


def compute_throughput(pr: Project, h: dict) -> dict:
    w = len(h["days"])
    per_week = len(pr.cal.weekdays)
    mean = F(sum(h["done_c"]), w) if w else None
    return {
        "history_days": h["history_days"],
        "window_days": w,
        "window_start": iso(h["days"][0]) if w else None,
        "window_end": iso(h["days"][-1]) if w else None,
        "done_c": h["done_c"],
        "done_items": h["done_n"],
        "added_c": h["added_c"],
        "window_done_c": sum(h["done_c"]),
        "window_done_items": sum(h["done_n"]),
        "window_added_c": sum(h["added_c"]),
        "mean_daily_c": frac(mean),
        "points_per_week_display": None if mean is None else fmt1(mean * per_week / 100),
        "items_per_week_display": None if not w else fmt1(F(sum(h["done_n"]), w) * per_week),
    }


def cycle_time_days(cal: Calendar, started: date, completed: date) -> int:
    """Working days in [started, completed], at least 1."""
    return max(1, cal.index(started, completed))


def compute_cycle_time(pr: Project, h: dict) -> dict:
    window = set(h["days"])
    cts, unstarted = [], 0
    for t in pr.items:
        if t["status"] != "done" or not t.get("completed_date"):
            continue
        if pr.cal.prev(d(t["completed_date"])) not in window:
            continue
        if not t.get("started_date"):
            unstarted += 1
            continue
        cts.append(cycle_time_days(pr.cal, d(t["started_date"]), d(t["completed_date"])))
    cts.sort()
    return {
        "items": len(cts),
        "excluded_never_started": unstarted,
        "p50_days": quantile_type1(cts, F(1, 2)) if cts else None,
        "p85_days": quantile_type1(cts, F(17, 20)) if cts else None,
        "values": cts,
    }


def compute_scope(pr: Project, h: dict) -> dict:
    total = sum(pr.pts(t) for t in pr.items)
    b = pr.baseline
    base_total = sum(int(bt["points_c"]) for bt in b.get("tasks", [])) if b else None
    growth = None
    if base_total:
        growth = F(total - base_total, base_total)
    last5 = sum(h["added_c"][-5:]) if h["added_c"] else 0
    return {
        "current_total_c": total,
        "baseline_total_c": base_total,
        "growth": frac(growth),
        "growth_display": None if growth is None else round_half_even(growth * 100),
        "added_last_5_days_c": last5,
    }


def compute_stale(pr: Project) -> dict:
    ds: list[date] = []
    for e in pr.events:
        ds.append(d(e["date"]))
    for u in pr.status_updates:
        ds.append(d(u["date"]))
    for t in pr.tasks:
        for k in ("created_date", "started_date", "completed_date"):
            if t.get(k):
                ds.append(d(t[k]))
    ds = [x for x in ds if x <= pr.as_of]
    last = max(ds) if ds else pr.history_start()
    idle = pr.cal.between(last, pr.as_of)
    n = int(pr.settings["stale_days"])
    return {"last_activity": iso(last), "idle_working_days": idle, "stale_after_days": n, "stale": idle >= n}
