/**
 * Throughput window and scope growth (MATH_SPEC.md sections 5 and 8).
 */
import { dayNum, isoDate, type DayNum } from "./calendar";
import { Project } from "./project";
import { Rational, fmt1, frac, roundHalfEven } from "./rational";
import type { ScopeReport, ThroughputReport } from "./types";

export interface History {
  historyDays: number;
  /** Window days, oldest first. */
  days: DayNum[];
  doneC: number[];
  doneN: number[];
  addedC: number[];
  /** Work items whose completion falls in the window: [task id, window index]. */
  completions: { taskId: string; day: number; pointsC: number }[];
  /** Work items added after the scope start that fall in the window. */
  additions: { taskId: string; day: number; pointsC: number }[];
}

export function history(pr: Project): History {
  const cal = pr.cal;
  const hs = pr.historyStart();
  const historyDays = hs <= pr.asOf ? cal.index(hs, pr.asOf) : 0;
  const w = Math.min(historyDays, pr.settings.mc.window_max);
  const days = w > 0 ? cal.lastN(pr.asOf, w) : [];
  const pos = new Map<DayNum, number>();
  days.forEach((x, i) => pos.set(x, i));
  const doneC = new Array<number>(Math.max(w, 0)).fill(0);
  const doneN = new Array<number>(Math.max(w, 0)).fill(0);
  const addedC = new Array<number>(Math.max(w, 0)).fill(0);
  const completions: History["completions"] = [];
  const additions: History["additions"] = [];
  for (const t of pr.items) {
    if (t.status === "done" && t.completed_date) {
      const j = pos.get(cal.prev(dayNum(t.completed_date)));
      if (j !== undefined) {
        const p = pr.pts(t);
        doneC[j] = (doneC[j] as number) + p;
        doneN[j] = (doneN[j] as number) + 1;
        completions.push({ taskId: t.id, day: j, pointsC: p });
      }
    }
  }
  const ss = pr.scopeStart();
  if (ss !== null) {
    for (const t of pr.items) {
      if (!t.created_date) continue;
      const cd = dayNum(t.created_date);
      if (cd > ss) {
        const j = pos.get(cal.prev(cd));
        if (j !== undefined) {
          const p = pr.pts(t);
          addedC[j] = (addedC[j] as number) + p;
          additions.push({ taskId: t.id, day: j, pointsC: p });
        }
      }
    }
  }
  return { historyDays, days, doneC, doneN, addedC, completions, additions };
}

function sumOf(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

export function computeThroughput(pr: Project, h: History): ThroughputReport {
  const w = h.days.length;
  const perWeek = pr.cal.workingDaysPerWeek;
  const doneSum = sumOf(h.doneC);
  const doneItems = sumOf(h.doneN);
  const mean = w > 0 ? Rational.of(doneSum, w) : null;
  return {
    history_days: h.historyDays,
    window_days: w,
    window_start: w > 0 ? isoDate(h.days[0] as DayNum) : null,
    window_end: w > 0 ? isoDate(h.days[w - 1] as DayNum) : null,
    done_c: [...h.doneC],
    done_items: [...h.doneN],
    added_c: [...h.addedC],
    window_done_c: doneSum,
    window_done_items: doneItems,
    window_added_c: sumOf(h.addedC),
    mean_daily_c: frac(mean),
    points_per_week_display: mean === null ? null : fmt1(mean.mul(perWeek).div(100)),
    items_per_week_display: w === 0 ? null : fmt1(Rational.of(doneItems, w).mul(perWeek)),
  };
}

/** Scope growth against the baseline total (descoped baseline tasks included). */
export function computeScope(pr: Project, h: History): ScopeReport {
  let total = 0;
  for (const t of pr.items) total += pr.pts(t);
  const b = pr.baseline;
  let baseTotal: number | null = null;
  if (b) {
    baseTotal = 0;
    for (const bt of b.tasks ?? []) baseTotal += Math.trunc(bt.points_c);
  }
  const growth = baseTotal ? Rational.of(total - baseTotal, baseTotal) : null;
  return {
    current_total_c: total,
    baseline_total_c: baseTotal,
    growth: frac(growth),
    growth_display: growth === null ? null : roundHalfEven(growth.mul(100)),
    added_last_5_days_c: sumOf(h.addedC.slice(-5)),
  };
}
