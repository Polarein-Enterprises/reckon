/**
 * Planned value curve from the frozen baseline (MATH_SPEC.md section 4.1).
 */
import { dayNum, type DayNum } from "./calendar";
import { Project, optDay } from "./project";
import { Rational } from "./rational";
import type { ScheduleUnavailableReason } from "./types";

export interface PlanPart {
  taskId: string;
  pointsC: number;
  /** Linear over (ka, kb]; a step at kb when ka >= kb. */
  ka: number;
  kb: number;
  curve: "task_due" | "milestone_window" | "project_window";
}

export interface PlanCurve {
  ok: boolean;
  reason: ScheduleUnavailableReason | null;
  start: DayNum | null;
  parts: PlanPart[];
  /** Baseline task ids whose current task is cancelled, missing or now a subtask. */
  descopedIds: string[];
  /** Baseline task ids with no due date, no dated milestone and no baseline target. */
  unplannableIds: string[];
  /** Budget at completion (hundredths). */
  bac: number;
  /** Planned duration: smallest k with PV(k) = BAC. */
  pd: number;
  /** PV(k), exact. */
  pv(k: number): Rational;
}

const EMPTY_PV = (): Rational => Rational.ZERO;

export function planCurve(pr: Project): PlanCurve {
  const b = pr.baseline;
  const base = {
    ok: false,
    start: null,
    parts: [],
    descopedIds: [],
    unplannableIds: [],
    bac: 0,
    pd: 0,
    pv: EMPTY_PV,
  };
  if (!b) return { ...base, reason: "no_baseline" };
  const start = optDay(b.start_date) ?? pr.start;
  if (start === null) return { ...base, reason: "no_start_date" };
  const cal = pr.cal;
  const target = optDay(b.target_date);
  const mdue = new Map<string, DayNum>();
  for (const m of b.milestones ?? []) if (m.due_date) mdue.set(m.id, dayNum(m.due_date));
  const duesSorted = [...new Set(mdue.values())].sort((x, y) => x - y);

  const parts: PlanPart[] = [];
  const descopedIds: string[] = [];
  const unplannableIds: string[] = [];
  for (const bt of b.tasks ?? []) {
    const cur = pr.byId.get(bt.task_id);
    if (cur === undefined || cur.status === "cancelled" || (cur.parent_id ?? null) !== null) {
      descopedIds.push(bt.task_id);
      continue;
    }
    const p = Math.trunc(bt.points_c);
    if (bt.due_date) {
      const kb = cal.index(start, dayNum(bt.due_date));
      parts.push({ taskId: bt.task_id, pointsC: p, ka: kb, kb, curve: "task_due" });
    } else if (bt.milestone_id !== null && bt.milestone_id !== undefined && mdue.has(bt.milestone_id)) {
      const md = mdue.get(bt.milestone_id) as DayNum;
      let prev: DayNum | null = null;
      for (const x of duesSorted) if (x < md) prev = x;
      const ka = prev === null ? 0 : cal.index(start, prev);
      const kb = cal.index(start, md);
      parts.push({ taskId: bt.task_id, pointsC: p, ka: Math.min(ka, kb), kb, curve: "milestone_window" });
    } else if (target !== null) {
      parts.push({ taskId: bt.task_id, pointsC: p, ka: 0, kb: cal.index(start, target), curve: "project_window" });
    } else {
      unplannableIds.push(bt.task_id);
    }
  }
  let bac = 0;
  for (const x of parts) bac += x.pointsC;
  if (bac === 0) {
    return { ...base, start, descopedIds, unplannableIds, parts, reason: "zero_planned_value" };
  }
  let pd = 0;
  for (const x of parts) if (x.kb > pd) pd = x.kb;

  // Group by window so PV(k) costs O(distinct windows): steps reduce to integers, linear windows to one rational each.
  const groups = new Map<string, { ka: number; kb: number; p: number }>();
  for (const x of parts) {
    const key = `${x.ka},${x.kb}`;
    const g = groups.get(key);
    if (g) g.p += x.pointsC;
    else groups.set(key, { ka: x.ka, kb: x.kb, p: x.pointsC });
  }
  const glist = [...groups.values()];
  const cache = new Map<number, Rational>();
  const pv = (k: number): Rational => {
    const hit = cache.get(k);
    if (hit) return hit;
    let whole = 0;
    let partial = Rational.ZERO;
    for (const g of glist) {
      if (k >= g.kb) whole += g.p;
      else if (g.kb > g.ka && k > g.ka) partial = partial.add(Rational.of(g.p * (k - g.ka), g.kb - g.ka));
    }
    const v = partial.add(whole);
    cache.set(k, v);
    return v;
  };
  return { ok: true, reason: null, start, parts, descopedIds, unplannableIds, bac, pd, pv };
}
