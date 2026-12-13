/**
 * Progress, the dial (MATH_SPEC.md section 3).
 */
import { Project } from "./project";
import { Rational, frac, percentDisplay } from "./rational";
import type { ProgressMethod, ProgressReport, TaskInput } from "./types";

/** Effort method: sum(p_i c_i) / sum(p_i); all-zero points -> mean credit; no items -> null. */
export function progressEffort(pr: Project, items: readonly TaskInput[] = pr.items): Rational | null {
  if (items.length === 0) return null;
  let total = 0;
  for (const t of items) total += pr.pts(t);
  if (total === 0) {
    let s = Rational.ZERO;
    for (const t of items) s = s.add(pr.credit(t));
    return s.div(items.length);
  }
  let s = Rational.ZERO;
  for (const t of items) {
    const c = pr.credit(t);
    if (!c.isZero()) s = s.add(c.mul(pr.pts(t)));
  }
  return s.div(total);
}

/** Task count: done items / items. */
export function progressCount(pr: Project): Rational | null {
  if (pr.items.length === 0) return null;
  let done = 0;
  for (const t of pr.items) if (t.status === "done") done++;
  return Rational.of(done, pr.items.length);
}

export interface MilestoneProgress {
  value: Rational | null;
  /** Work items not in a weighted milestone (excluded). */
  excluded: number;
  fellBackToEffort: boolean;
}

/** Milestone-weighted progress; falls back to effort when no milestone has a positive weight. */
export function progressMilestone(pr: Project): MilestoneProgress {
  const ms = pr.milestones.filter((m) => Math.trunc(m.weight ?? 1) > 0);
  if (ms.length === 0) return { value: progressEffort(pr), excluded: 0, fellBackToEffort: true };
  const ids = new Set(ms.map((m) => m.id));
  let excluded = 0;
  for (const t of pr.items) {
    const mid = t.milestone_id;
    if (mid === null || mid === undefined || !ids.has(mid)) excluded++;
  }
  let num = Rational.ZERO;
  let den = 0;
  for (const m of ms) {
    const w = Math.trunc(m.weight ?? 1);
    const its = pr.items.filter((t) => t.milestone_id === m.id);
    const pm = its.length > 0 ? (progressEffort(pr, its) as Rational) : m.status === "done" ? Rational.ONE : Rational.ZERO;
    num = num.add(pm.mul(w));
    den += w;
  }
  return { value: num.div(den), excluded, fellBackToEffort: false };
}

/** Manual: latest status update with a percentage (latest by date, then `at`). */
export function progressManual(pr: Project): { value: Rational | null; setDate: string | null } {
  let best: { date: string; at: string; pct: number } | null = null;
  for (const u of pr.statusUpdates) {
    if (u.progress_pct === null || u.progress_pct === undefined) continue;
    const key = { date: u.date, at: u.at ?? "", pct: u.progress_pct };
    if (best === null || key.date > best.date || (key.date === best.date && key.at > best.at)) best = key;
  }
  if (best === null) return { value: null, setDate: null };
  const pct = Math.trunc(best.pct);
  if (pct < 0 || pct > 100) throw new RangeError("progress_pct out of range");
  return { value: Rational.of(pct, 100), setDate: best.date };
}

export function progressByMethod(pr: Project): Record<ProgressMethod, Rational | null> & {
  milestoneInfo: MilestoneProgress;
  manualDate: string | null;
} {
  const ms = progressMilestone(pr);
  const man = progressManual(pr);
  return {
    effort: progressEffort(pr),
    milestone: ms.value,
    count: progressCount(pr),
    manual: man.value,
    milestoneInfo: ms,
    manualDate: man.setDate,
  };
}

export function computeProgress(pr: Project): ProgressReport {
  const by = progressByMethod(pr);
  const v = by[pr.method];
  let doneC = 0;
  let totalC = 0;
  let doneItems = 0;
  for (const t of pr.items) {
    const p = pr.pts(t);
    totalC += p;
    if (t.status === "done") {
      doneC += p;
      doneItems++;
    }
  }
  let cancelled = 0;
  for (const t of pr.tasks) if ((t.parent_id ?? null) === null && t.status === "cancelled") cancelled++;
  return {
    method: pr.method,
    value: frac(v),
    ...percentDisplay(v, doneItems < pr.items.length),
    by_method: {
      effort: frac(by.effort),
      milestone: frac(by.milestone),
      count: frac(by.count),
      manual: frac(by.manual),
    },
    done_c: doneC,
    total_c: totalC,
    remaining_c: totalC - doneC,
    items: pr.items.length,
    done_items: doneItems,
    cancelled_items: cancelled,
    unestimated_items: pr.unestimated,
    imputation: pr.imputation,
    imputed_points_c: pr.unestimated > 0 && pr.imputation === "median" ? pr.medianC : null,
    milestone_unassigned_items: by.milestoneInfo.excluded,
    milestone_fallback_to_effort: by.milestoneInfo.fellBackToEffort,
    manual_set_date: by.manualDate,
  };
}
