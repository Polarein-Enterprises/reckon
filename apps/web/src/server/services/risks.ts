import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { Calendar, MIN_SEGMENT, Rational, changePoints, dayNum, fmt1, isoDate, type ChangePointResult, type ProjectMetrics } from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { taskDependencies } from "../../db/schema";
import { forecastHeadline } from "./forecast";
import { formatHundredths, loadProjectRows, type ProjectRows } from "./metrics-input";

/**
 * Risks and signals for a project (brief section 7, detail 6). Each is one plain sentence with
 * the task ids behind it. Every number shown is exact (counts, working days, points from the
 * engine); the engine's change points (MATH_SPEC 19.5) only decide whether a throughput drop happened and where.
 */

export type RiskKind =
  | "overdue"
  | "blocked_chain"
  | "scope_growth"
  | "throughput_drop"
  | "stale"
  | "unestimated"
  | "forecast_past_target";

export type RiskSeverity = "high" | "medium" | "low";

export interface Risk {
  kind: RiskKind;
  severity: RiskSeverity;
  title: string;
  /** One line, plain. */
  explanation: string;
  taskIds: string[];
}

const SEVERITY_ORDER: Record<RiskSeverity, number> = { high: 0, medium: 1, low: 2 };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const OPEN = (status: string) => status !== "done" && status !== "cancelled";

/**
 * Risks for one project. `metrics` is the engine output for today; `rows` may be passed to avoid
 * reloading (the project view has them, dependencies included), and `cp` the engine's change points on
 * `metrics.throughput.done_items` (the project measures carry them). Without dependencies in `rows`, one query.
 */
export async function getRisks(tx: Tx, projectId: string, metrics: ProjectMetrics, rows?: ProjectRows, cp?: ChangePointResult): Promise<Risk[]> {
  const r = rows ?? (await loadProjectRows(tx, projectId));
  const ws = r.project.workspaceId;
  const asOf = metrics.as_of;
  const cal = new Calendar({ working_weekdays: r.workspace.settings.workingWeekdays, holidays: r.holidays });
  const live = r.tasks.filter((t) => t.deletedAt === null);
  const byId = new Map(live.map((t) => [t.id, t]));
  const out: Risk[] = [];

  // Overdue: open tasks (subtasks included) whose due date has passed.
  const overdue = live
    .filter((t) => OPEN(t.status) && t.dueDate !== null && t.dueDate < asOf)
    .map((t) => ({ t, late: cal.between(dayNum(t.dueDate as string), dayNum(asOf)) }))
    .sort((a, b) => b.late - a.late || a.t.title.localeCompare(b.t.title));
  if (overdue.length) {
    const worst = overdue[0] as { t: (typeof live)[number]; late: number };
    out.push({
      kind: "overdue",
      severity: worst.late >= 5 ? "high" : "medium",
      title: plural(overdue.length, "overdue task", "overdue tasks"),
      explanation:
        worst.late === 0
          ? `${plural(overdue.length, "open task is", "open tasks are")} past the due date, all within the last day.`
          : `${plural(overdue.length, "open task is", "open tasks are")} past the due date; the oldest, "${worst.t.title}", is ${plural(worst.late, "working day", "working days")} late.`,
      taskIds: overdue.map((o) => o.t.id),
    });
  }

  // Blocked chains: each blocked open task plus every open task that depends on it, transitively.
  const deps =
    r.dependencies?.map((d) => ({ taskId: d.taskId, dependsOn: d.dependsOnTaskId })) ??
    (await tx
      .select({ taskId: taskDependencies.taskId, dependsOn: taskDependencies.dependsOnTaskId })
      .from(taskDependencies)
      .where(
        and(
          eq(taskDependencies.workspaceId, ws),
          sql`${taskDependencies.taskId} in (select id from tasks where workspace_id = ${ws} and project_id = ${projectId})`,
        ),
      ));
  const dependents = new Map<string, string[]>();
  for (const d of deps) dependents.set(d.dependsOn, [...(dependents.get(d.dependsOn) ?? []), d.taskId]);
  const blocked = live.filter((t) => OPEN(t.status) && t.blockedReason !== null);
  const chains = blocked.map((b) => {
    const seen = new Set<string>([b.id]);
    const queue = [b.id];
    const held: string[] = [];
    while (queue.length) {
      const cur = queue.shift() as string;
      for (const next of dependents.get(cur) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        const nt = byId.get(next);
        if (!nt || !OPEN(nt.status)) continue;
        held.push(next);
        queue.push(next);
      }
    }
    return { b, held };
  });
  chains.sort((x, y) => y.held.length - x.held.length || x.b.title.localeCompare(y.b.title));
  for (const { b, held } of chains) {
    out.push({
      kind: "blocked_chain",
      severity: held.length > 0 ? "high" : "medium",
      title: held.length > 0 ? `"${b.title}" is blocked and holds up ${plural(held.length, "task", "tasks")}` : `"${b.title}" is blocked`,
      explanation: `Blocked: ${b.blockedReason}.`.replace(/\.\.$/, "."),
      taskIds: [b.id, ...held],
    });
  }

  // Scope growth this week (MATH_SPEC 8: last 5 window days).
  const added = metrics.scope.added_last_5_days_c;
  if (added > 0) {
    const days = metrics.throughput.window_end ? lastWindowDays(metrics, 5) : new Set<string>();
    const ids = metrics.explain.throughput.additions.filter((a) => days.has(a.counted_on)).map((a) => a.task_id);
    const growth = metrics.scope.growth_display;
    out.push({
      kind: "scope_growth",
      severity: growth !== null && growth >= 10 ? "medium" : "low",
      title: `Scope grew ${formatHundredths(added)} points this week`,
      explanation: `${plural(ids.length, "task was", "tasks were")} added in the last 5 working days${growth !== null ? `; scope is ${growth >= 0 ? "+" : ""}${growth}% against the baseline` : ""}.`,
      taskIds: ids,
    });
  }

  // Throughput drop: the engine's latest change point on daily completed items over the throughput window (19.5).
  const items = metrics.throughput.done_items;
  if (items.length >= 2 * MIN_SEGMENT) {
    const res = cp ?? changePoints({ counts: [...items] });
    const shift = res.last_shift;
    if (shift && shift.direction === "drop" && res.segments.length >= 2) {
      const before = res.segments[res.segments.length - 2] as ChangePointResult["segments"][number];
      const after = res.segments[res.segments.length - 1] as ChangePointResult["segments"][number];
      const weekdays = r.workspace.settings.workingWeekdays.length;
      const perWeek = (mean: string) => fmt1(Rational.from(mean).mul(weekdays));
      const startDate = windowDate(metrics, shift.index);
      out.push({
        kind: "throughput_drop",
        severity: "medium",
        title: `Throughput dropped around ${startDate}`,
        explanation: `Finishing ${perWeek(after.mean)} tasks a week since then, down from ${perWeek(before.mean)}.`,
        taskIds: [],
      });
    }
  }

  // Stale (MATH_SPEC 9).
  if (metrics.stale.stale) {
    out.push({
      kind: "stale",
      severity: "medium",
      title: "No recent activity",
      explanation: `Nothing has changed for ${plural(metrics.stale.idle_working_days, "working day", "working days")} (last activity ${metrics.stale.last_activity}).`,
      taskIds: [],
    });
  }

  // Unestimated (MATH_SPEC 3.2).
  const unest = metrics.progress.unestimated_items;
  if (unest > 0) {
    const each =
      metrics.progress.imputation === "unit"
        ? "No task has an estimate, so every task counts as 1 point."
        : `Each counts as the median, ${formatHundredths(metrics.progress.imputed_points_c ?? 0)} points, until it is estimated.`;
    out.push({
      kind: "unestimated",
      severity: "low",
      title: `${plural(unest, "task has", "tasks have")} no estimate`,
      explanation: each,
      taskIds: metrics.explain.progress.unestimated_ids,
    });
  }

  // Forecast past the target date.
  const target = r.project.targetDate;
  const head = forecastHeadline(metrics);
  if (target && metrics.forecast.primary !== "done" && metrics.forecast.primary !== "none") {
    const beyond = head.date === null;
    if (metrics.health.signal === "chance_vs_target") {
      // The same rule as the health level (MATH_SPEC 9.2), so the two never disagree.
      if (metrics.health.level !== "on_track")
        out.push({ kind: "forecast_past_target", severity: metrics.health.level === "off_track" ? "high" : "medium", title: metrics.health.level === "off_track" ? "Likely to finish after the target date" : "Could finish after the target date", explanation: metrics.explain.health.sentence, taskIds: [] });
    } else    if (beyond || (head.date !== null && head.date > target)) {
      const late = head.date ? cal.between(dayNum(target), dayNum(head.date)) : null;
      const which = head.primary === "monte_carlo" ? "The 85% forecast" : head.primary === "ev_pace" ? "The earned-value forecast" : "The rough estimate";
      out.push({
        kind: "forecast_past_target",
        severity: head.primary === "monte_carlo" ? "high" : "medium",
        title: "Forecast is past the target date",
        explanation: beyond
          ? `At the current pace the remaining work does not finish within 8 years (target ${target}).`
          : `${which} (${head.date}) is ${plural(late ?? 0, "working day", "working days")} after the target (${target}).`,
        taskIds: [],
      });
    }
  }

  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

/** ISO date of throughput-window day `i` (oldest first). */
function windowDate(m: ProjectMetrics, i: number): string {
  return windowDays(m)[i] ?? m.as_of;
}

const windowCache = new WeakMap<ProjectMetrics, string[]>();

/** Window days as ISO dates, rebuilt from the calendar the engine used (explain.inputs). */
function windowDays(m: ProjectMetrics): string[] {
  const hit = windowCache.get(m);
  if (hit) return hit;
  const cal = new Calendar({ working_weekdays: m.explain.inputs.working_weekdays, holidays: m.explain.inputs.holidays });
  const days = m.throughput.window_end ? cal.lastN(dayNum(m.throughput.window_end), m.throughput.window_days) : [];
  const iso = days.map((d) => isoDate(d));
  windowCache.set(m, iso);
  return iso;
}

function lastWindowDays(m: ProjectMetrics, n: number): Set<string> {
  return new Set(windowDays(m).slice(-n));
}
