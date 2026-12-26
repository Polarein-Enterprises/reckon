/**
 * Health level and stale flag (MATH_SPEC.md section 9).
 *
 * One signal decides, in order: the finish forecast vs target -> SPI(t) -> EWMA vs target -> unknown.
 */
import { dayNum, isoDate, type DayNum } from "./calendar";
import { Project } from "./project";
import { Rational } from "./rational";
import type { ForecastReport, HealthLevel, HealthReport, ProgressReport, ScheduleReport, StaleReport } from "./types";

export function classifyOverrun(overrun: number, plannedDays: number, atRiskFrac: Rational): HealthLevel {
  if (overrun <= 0) return "on_track";
  if (Rational.of(overrun).le(atRiskFrac.mul(Math.max(plannedDays, 1)))) return "at_risk";
  return "off_track";
}

/** The rule for the trained finish date: 7 chances in 10 by the target is on track, less than an even chance is off track. */
export function classifyChance(over50: number, over70: number): HealthLevel {
  return over70 <= 0 ? "on_track" : over50 > 0 ? "off_track" : "at_risk";
}

export function classifySpiT(spiT: Rational, onTrack: Rational, atRisk: Rational): HealthLevel {
  return spiT.ge(onTrack) ? "on_track" : spiT.ge(atRisk) ? "at_risk" : "off_track";
}

export function computeHealth(
  pr: Project,
  prog: ProgressReport,
  sched: ScheduleReport,
  fc: ForecastReport,
  stale: StaleReport,
): HealthReport {
  const hs = pr.settings.health;
  const base = { stale: stale.stale };
  if (prog.items === 0) return { ...base, level: "unknown", signal: "no_tasks" };
  if (pr.allDone()) return { ...base, level: "done", signal: "all_done", stale: false };
  let target: DayNum | null = pr.target;
  if (target === null && sched.available) target = dayNum(sched.planned_finish);
  const start: DayNum | null = pr.start ?? (sched.available ? dayNum(sched.baseline_start) : null);
  const plannedDays = start !== null && target !== null ? pr.cal.index(start, target) : 0;
  const primary = fc.primary;
  if (primary === "monte_carlo" && target !== null && fc.monte_carlo.available) {
    const mc = fc.monte_carlo;
    const kt = pr.cal.between(pr.asOf, target);
    if (pr.settings.mc.prediction === "ml") {
      const over = (k: number | null): number => (k ?? pr.settings.mc.horizon + 1) - kt;
      const [a, b] = [over(mc.p50_days), over(mc.p70_days)];
      return { ...base, level: classifyChance(a, b), signal: "chance_vs_target", overrun_days: a, overrun_days_70: b, planned_days: plannedDays, target: isoDate(target) };
    }
    const p85 = mc.p85_days !== null ? mc.p85_days : pr.settings.mc.horizon + 1;
    return {
      ...base,
      level: classifyOverrun(p85 - kt, plannedDays, hs.p85_overrun_at_risk),
      signal: "p85_vs_target",
      overrun_days: p85 - kt,
      planned_days: plannedDays,
      target: isoDate(target),
    };
  }
  if (sched.available && sched.spi_t !== null) {
    const st = Rational.from(sched.spi_t);
    return { ...base, level: classifySpiT(st, hs.spi_on_track, hs.spi_at_risk), signal: "spi_t", spi_t: sched.spi_t };
  }
  if (primary === "ewma" && target !== null && fc.ewma.available) {
    const kt = pr.cal.between(pr.asOf, target);
    // Beyond the horizon counts as horizon + 1 days, as for a Monte Carlo P85 beyond the horizon.
    const days = fc.ewma.days ?? pr.settings.mc.horizon + 1;
    return {
      ...base,
      level: classifyOverrun(days - kt, plannedDays, hs.p85_overrun_at_risk),
      signal: "ewma_vs_target",
      overrun_days: days - kt,
      planned_days: plannedDays,
      target: isoDate(target),
    };
  }
  return { ...base, level: "unknown", signal: "not_enough_data" };
}

/** Latest activity date (task events, status updates, task created/started/completed dates) <= as_of. */
export function lastActivity(pr: Project): DayNum {
  let last: DayNum | null = null;
  const see = (s: string | null | undefined): void => {
    if (!s) return;
    const x = dayNum(s);
    if (x <= pr.asOf && (last === null || x > last)) last = x;
  };
  for (const e of pr.events) see(e.date);
  for (const u of pr.statusUpdates) see(u.date);
  for (const t of pr.tasks) {
    see(t.created_date);
    see(t.started_date);
    see(t.completed_date);
  }
  return last ?? pr.historyStart();
}

/** Stale when no activity for `stale_days` working days (default 5). */
export function computeStale(pr: Project): StaleReport {
  const last = lastActivity(pr);
  const idle = pr.cal.between(last, pr.asOf);
  const n = pr.settings.stale_days;
  return { last_activity: isoDate(last), idle_working_days: idle, stale_after_days: n, stale: idle >= n };
}
