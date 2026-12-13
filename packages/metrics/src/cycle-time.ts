/**
 * Cycle time (MATH_SPEC.md section 6).
 */
import { Calendar, dayNum, type DayNum } from "./calendar";
import { Project } from "./project";
import { Rational, quantileType1 } from "./rational";
import type { History } from "./throughput";
import type { CycleTimeReport } from "./types";

/** Working days in [started, completed], at least 1. */
export function cycleTimeDays(cal: Calendar, started: DayNum, completed: DayNum): number {
  return Math.max(1, cal.index(started, completed));
}

export const P50 = Rational.of(1, 2);
export const P85 = Rational.of(17, 20);
export const P95 = Rational.of(19, 20);

/** Cycle-time report plus the ids of the measured items (sorted like `values`), for the explain panel. */
export function cycleTimeDetail(pr: Project, h: History): { report: CycleTimeReport; taskIds: string[] } {
  const inWindow = new Set(h.days);
  const cts: { v: number; id: string }[] = [];
  let unstarted = 0;
  for (const t of pr.items) {
    if (t.status !== "done" || !t.completed_date) continue;
    if (!inWindow.has(pr.cal.prev(dayNum(t.completed_date)))) continue;
    if (!t.started_date) {
      unstarted++;
      continue;
    }
    cts.push({ v: cycleTimeDays(pr.cal, dayNum(t.started_date), dayNum(t.completed_date)), id: t.id });
  }
  cts.sort((a, b) => a.v - b.v);
  const values = cts.map((x) => x.v);
  const report: CycleTimeReport = {
    items: values.length,
    excluded_never_started: unstarted,
    p50_days: values.length ? quantileType1(values, P50) : null,
    p85_days: values.length ? quantileType1(values, P85) : null,
    values,
  };
  return { report, taskIds: cts.map((x) => x.id) };
}

export function computeCycleTime(pr: Project, h: History): CycleTimeReport {
  return cycleTimeDetail(pr, h).report;
}
