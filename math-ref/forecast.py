"""Forecasts, method selection and health (MATH_SPEC.md sections 7-9).

Monte Carlo is pure integer arithmetic driven by rng.Sfc32, so TypeScript reproduces
every duration exactly. EWMA and the earned-value pace forecast are exact rationals.
"""
from __future__ import annotations

from fractions import Fraction as F

from metrics import (
    Project, ceil_frac, compute_cycle_time, compute_progress, compute_schedule, compute_scope,
    compute_stale, compute_throughput, d, frac, history, iso, probability_display, quantile_type1,
)
from rng import Sfc32
import learned

QUANTILES = {"p50": F(1, 2), "p85": F(17, 20), "p95": F(19, 20)}


def mc_seed(pr: Project) -> str:
    return f"{pr.id}|{pr.as_of.isoformat()}|mc"


def simulate(remaining_c: int, done_c: list[int], added_recent_c: list[int] | None,
             runs: int, horizon: int, seed: str) -> list[int | None]:
    """Raw durations in working days after as_of; None = not finished within horizon.

    Per simulated day: j = index(W); r -= done_c[j]; if added_recent_c: r += added_recent_c[index(len)].
    """
    rng = Sfc32(seed)
    w = len(done_c)
    out: list[int | None] = []
    for _ in range(runs):
        r, day, res = remaining_c, 0, None
        while True:
            day += 1
            r -= done_c[rng.index(w)]
            if added_recent_c:
                r += added_recent_c[rng.index(len(added_recent_c))]
            if r <= 0:
                res = day
                break
            if day >= horizon:
                break
        out.append(res)
    return out


def mc_eligibility(pr: Project, h: dict, done_items_total: int) -> tuple[bool, str]:
    s = pr.settings["mc"]
    if h["history_days"] < int(s["min_history_floor"]):
        return False, "history_too_short"
    if not (done_items_total >= int(s["min_done_items"]) or h["history_days"] >= int(s["min_history_days"])):
        return False, "not_enough_history"
    if sum(h["done_c"]) <= 0:
        return False, "no_completions_in_window"
    return True, "ok"


def forecast_monte_carlo(pr: Project, h: dict, remaining_c: int, done_items_total: int) -> dict:
    ok, why = mc_eligibility(pr, h, done_items_total)
    s = pr.settings["mc"]
    ml = s["prediction"] == "ml"
    runs, horizon = int(s["runs"]), int(s["horizon"])
    factor = F(s["calibration_factor"])
    recent = h["added_c"][-int(s["scope_recent_days"]):] if s["scope_mode"] == "recent" else []
    scope = sum(recent) > 0
    use_scope = False
    seed = mc_seed(pr)
    INF = 10 ** 9
    raw = srt_raw = durs = None
    correction, model, reason, learned_days = "factor", None, "setting", None

    def simulated():
        return simulate(remaining_c, h["done_c"], recent if scope else None, runs, horizon, seed)

    # 28.2: the trained finish model answers alone, its runs read off its own quantiles
    beyond, p70, undated = False, None, None
    if ml:
        curve = learned.finish_curve(pr)
        if isinstance(curve, str):
            return {"available": False, "reason": curve}
        durs = learned.curve_runs(curve, runs, horizon)
        learned_days = [learned.curve_days(learned.curve_at(curve, p)) for p in (0.5, 0.85, 0.95)]
        correction, model, reason, beyond = "learned", curve[0], None, curve[3]
        undated = curve[4]
        p70 = learned.curve_days(learned.curve_at(curve, 0.7))
        p70 = None if p70 > horizon else p70
    # Classic, correction (27.1): the learned finish-date model maps raw days onto its quantiles
    if not ml and ok and s["correction"] == "learned":
        x, reason = learned.finish_features(pr)
        if x is not None:
            raw, use_scope = simulated(), scope
            srt_raw = sorted(v if v is not None else INF for v in raw)
            anchors = [quantile_type1(srt_raw, p) for p in QUANTILES.values()]
            if INF in anchors:
                reason = "learned_runs_unfinished"
            else:
                learned_days = learned.finish_quantiles(x)
                g = learned.learned_map(anchors, learned_days)
                # 27.1.3: a corrected run past the horizon is beyond the horizon, as a raw one is.
                durs = [None if v is None or g(v) > horizon else g(v) for v in raw]
                correction, model, reason = "learned", "release", None
    if durs is None:
        if not ok:
            return {"available": False, "reason": why}
        if raw is None:
            raw, use_scope = simulated(), scope
            srt_raw = sorted(v if v is not None else INF for v in raw)
        durs = [None if v is None else ceil_frac(factor * v) for v in raw]  # the conformal factor of 7.6
    srt = sorted(x if x is not None else INF for x in durs)
    out = {"available": True, "runs": runs, "seed": seed, "window_days": len(h["done_c"]),
           "scope_mode": s["scope_mode"], "scope_sampling": use_scope, "horizon_days": horizon,
           "calibration_factor": frac(factor), "correction": correction, "model": model, "correction_note": reason,
           "learned_days": learned_days, "beyond_training": beyond, "p70_days": p70, "undated": undated, "unfinished_runs": sum(1 for x in (durs if raw is None else raw) if x is None)}
    for name, p in QUANTILES.items():
        k = quantile_type1(srt, p)
        kr = INF if raw is None else quantile_type1(srt_raw, p)
        out[f"{name}_days_raw"] = None if kr == INF else kr
        out[f"{name}_days"] = None if k == INF else k
        out[f"{name}_date"] = None if k == INF else iso(pr.cal.add(pr.as_of, k))
    if pr.target is not None:
        kt = pr.cal.between(pr.as_of, pr.target)
        hits = sum(1 for x in srt if x <= kt) if kt > 0 else 0
        out["target_days"] = kt
        ml = s["prediction"] == "ml"
        out["prob_by_target"] = None if ml and pr.target < pr.as_of else probability_display(hits, runs, ml)
    else:
        out["target_days"] = None
        out["prob_by_target"] = None
    # Histogram of finite corrected durations, for charts: sorted [days, runs] pairs.
    hist: dict[int, int] = {}
    for x in durs:
        if x is not None:
            hist[x] = hist.get(x, 0) + 1
    out["histogram"] = [[k, hist[k]] for k in sorted(hist)]
    return out


def forecast_ewma(pr: Project, h: dict, remaining_c: int) -> dict:
    xs = h["done_c"]
    if not xs or sum(xs) == 0:
        return {"available": False, "reason": "no_completions_in_window"}
    a = F(pr.settings["ewma_alpha"])
    s = F(sum(xs), len(xs))
    for x in xs:
        s = s + a * (x - s)
    if s <= 0:
        return {"available": False, "reason": "zero_rate"}
    days = ceil_frac(F(remaining_c) / s)
    if days > int(pr.settings["mc"]["horizon"]):
        days = None  # beyond the forecast horizon (section 7.8): no date, like a Monte Carlo quantile
    return {"available": True, "alpha": frac(a), "rate_c_per_day": frac(s), "days": days,
            "date": None if days is None else iso(pr.cal.add(pr.as_of, days)),
            "label": "rough estimate, not enough history yet"}


def forecast_ev_pace(pr: Project, sched: dict) -> dict:
    if not sched.get("available"):
        return {"available": False, "reason": sched.get("reason")}
    es, at, pd = F(sched["es_days"]), sched["actual_days"], sched["planned_duration_days"]
    if at <= 0 or es <= 0:
        return {"available": False, "reason": "no_earned_schedule_yet"}
    dur = F(pd) * at / es
    k = ceil_frac(dur)
    start = d(sched["baseline_start"])
    if k - at > int(pr.settings["mc"]["horizon"]):  # beyond the forecast horizon (section 7.7)
        return {"available": True, "forecast_duration_days": frac(dur), "finish_index": None,
                "days": None, "date": None, "pace_display": sched["spi_t_display"]}
    return {"available": True, "forecast_duration_days": frac(dur), "finish_index": k,
            "days": max(k - at, 0), "date": iso(pr.cal.date_of_index(start, k)),
            "pace_display": sched["spi_t_display"]}


def classify_overrun(overrun: int, planned_days: int, at_risk_frac: F) -> str:
    if overrun <= 0:
        return "on_track"
    if F(overrun) <= at_risk_frac * max(planned_days, 1):
        return "at_risk"
    return "off_track"


def classify_chance(over50: int, over70: int) -> str:
    """9.2: 7 chances in 10 by the target is on track, less than an even chance is off track."""
    return "on_track" if over70 <= 0 else "off_track" if over50 > 0 else "at_risk"


def compute_health(pr: Project, prog: dict, sched: dict, fc: dict, stale: dict) -> dict:
    hs = pr.settings["health"]
    on, risk, over = F(hs["spi_on_track"]), F(hs["spi_at_risk"]), F(hs["p85_overrun_at_risk"])
    base = {"stale": stale["stale"]}
    if prog["items"] == 0:
        return {**base, "level": "unknown", "signal": "no_tasks"}
    if pr.all_done():
        return {**base, "level": "done", "signal": "all_done", "stale": False}
    target = pr.target
    if target is None and sched.get("available"):
        target = d(sched["planned_finish"])
    start = pr.start or (d(sched["baseline_start"]) if sched.get("available") else None)
    planned_days = pr.cal.index(start, target) if (start and target) else 0
    primary = fc["primary"]
    if primary == "monte_carlo" and target is not None:
        mc = fc["monte_carlo"]
        kt = pr.cal.between(pr.as_of, target)
        if pr.settings["mc"]["prediction"] == "ml":
            a, b = ((int(pr.settings["mc"]["horizon"]) + 1 if mc[k] is None else mc[k]) - kt for k in ("p50_days", "p70_days"))
            return {**base, "level": classify_chance(a, b), "signal": "chance_vs_target", "overrun_days": a, "overrun_days_70": b,
                    "planned_days": planned_days, "target": iso(target)}
        p85 = mc["p85_days"] if mc["p85_days"] is not None else pr.settings["mc"]["horizon"] + 1
        lvl = classify_overrun(p85 - kt, planned_days, over)
        return {**base, "level": lvl, "signal": "p85_vs_target", "overrun_days": p85 - kt,
                "planned_days": planned_days, "target": iso(target)}
    if sched.get("available") and sched.get("spi_t") is not None:
        st = F(sched["spi_t"])
        lvl = "on_track" if st >= on else ("at_risk" if st >= risk else "off_track")
        return {**base, "level": lvl, "signal": "spi_t", "spi_t": sched["spi_t"]}
    if primary == "ewma" and target is not None:
        kt = pr.cal.between(pr.as_of, target)
        days = fc["ewma"]["days"]
        if days is None:  # beyond the horizon: off track, as for a Monte Carlo P85 beyond the horizon
            days = pr.settings["mc"]["horizon"] + 1
        lvl = classify_overrun(days - kt, planned_days, over)
        return {**base, "level": lvl, "signal": "ewma_vs_target", "overrun_days": days - kt,
                "planned_days": planned_days, "target": iso(target)}
    return {**base, "level": "unknown", "signal": "not_enough_data"}


def analyze_project(inp: dict) -> dict:
    """The full deterministic report for one project as of inp['as_of'] (schema reckon.report.v1)."""
    pr = Project(inp)
    prog = compute_progress(pr)
    sched = compute_schedule(pr, prog)
    h = history(pr)
    thr = compute_throughput(pr, h)
    ct = compute_cycle_time(pr, h)
    scope = compute_scope(pr, h)
    stale = compute_stale(pr)
    remaining = prog["remaining_c"]
    if pr.all_done():
        fc = {"primary": "done", "finished": iso(pr.last_completion()),
              "monte_carlo": {"available": False, "reason": "done"},
              "ev_pace": {"available": False, "reason": "done"},
              "ewma": {"available": False, "reason": "done"}}
    elif not pr.items:
        fc = {"primary": "none", "monte_carlo": {"available": False, "reason": "no_tasks"},
              "ev_pace": {"available": False, "reason": "no_tasks"},
              "ewma": {"available": False, "reason": "no_tasks"}}
    else:
        mc = forecast_monte_carlo(pr, h, remaining, prog["done_items"])
        ev = forecast_ev_pace(pr, sched)
        ew = forecast_ewma(pr, h, remaining)
        primary = "monte_carlo" if mc["available"] else "none" if pr.settings["mc"]["prediction"] == "ml" else \
            "ev_pace" if ev["available"] else "ewma" if ew["available"] else "none"
        fc = {"primary": primary, "monte_carlo": mc, "ev_pace": ev, "ewma": ew}
    health = compute_health(pr, prog, sched, fc, stale)
    return {
        "schema": "reckon.report.v1",
        "as_of": iso(pr.as_of),
        "progress": prog,
        "schedule": sched,
        "throughput": thr,
        "cycle_time": ct,
        "scope": scope,
        "forecast": fc,
        "health": health,
        "stale": stale,
    }
