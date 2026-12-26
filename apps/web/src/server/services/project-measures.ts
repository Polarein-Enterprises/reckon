import "server-only";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  Calendar,
  CONC_MIN_ITEMS,
  KM_MIN_COMPLETED,
  PRED_MIN_WEEKS,
  Project,
  SPEC_VERSION,
  ageingWip,
  changePoints,
  classSamples,
  criticalPath,
  dayNum,
  effortUnits,
  isoDate,
  milestoneForecast,
  predictedDone,
  sizeClass,
  taskChance,
  throughputPredictability,
  workConcentration,
  type AgeingResult,
  type ChangePointResult,
  type ConcentrationResult,
  type CriticalPathResult,
  type MilestoneForecastResult,
  type MilestoneForecastRow,
  type PredictabilityResult,
  type PredictedDone,
  type ProjectInput,
  type ProjectMetrics,
  type TaskChanceResult,
  type TaskChanceRow,
  type TaskInput,
} from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { projectForecasts, taskStartInputs } from "../../db/schema";
import { memoryCache } from "./measure-cache";
import { measureStatus, minimum } from "./measure-types";
import { localDate, optHundredths, type BuiltInput } from "./metrics-input";
import type {
  ChangePointsDTO,
  ConcentrationDTO,
  CriticalPathDTO,
  MilestoneForecastDTO,
  MilestoneForecastSummaryDTO,
  PredictabilityDTO,
  ProjectMeasuresDTO,
  TaskAgeingDTO,
  TaskDueChanceDTO,
  TaskSignalsDTO,
} from "./project-measure-types";

export type * from "./project-measure-types";

/**
 * Project measures of MATH_SPEC 19-20 for the project page: per-milestone Monte Carlo, throughput predictability,
 * change points, critical path, knowledge concentration (cached), and per-task due-date chance and ageing (computed on
 * read, because they also use the workspace's other projects as a fallback history).
 *
 * Cache: the measures that depend on the project's input alone are stored in `project_forecasts.measures`, on the
 * row of the same input hash as the metrics (spec version included), and in the in-process layer of measure-cache.ts
 * for read-only requests. The recompute job fills the row, so a page load normally reads it.
 */

export const MEASURES_SCHEMA = "reckon.project_measures.v1" as const;

/** What `project_forecasts.measures` holds: engine outputs, unchanged. */
export interface ProjectMeasuresCache {
  schema: typeof MEASURES_SCHEMA;
  /** The input hash the measures were computed from (equal to the row's key). */
  inputHash: string;
  milestones: MilestoneForecastResult;
  criticalPath: CriticalPathResult;
  predictability: PredictabilityResult;
  changePoints: ChangePointResult;
  concentration: ConcentrationResult;
}

/** Pure: the cached measures for one project input. `m` is the engine report of the same input. */
export function computeProjectMeasures(input: ProjectInput, m: ProjectMetrics, inputHash: string): ProjectMeasuresCache {
  return {
    schema: MEASURES_SCHEMA,
    inputHash,
    milestones: milestoneForecast(input),
    criticalPath: criticalPath(input),
    predictability: throughputPredictability(input),
    // Daily completed work items over the throughput window, as risk detection has always used (19.5).
    changePoints: changePoints({ counts: [...m.throughput.done_items] }),
    concentration: workConcentration({ project: input }),
  };
}

function isMeasures(x: unknown, hash: string): x is ProjectMeasuresCache {
  return !!x && typeof x === "object" && (x as ProjectMeasuresCache).schema === MEASURES_SCHEMA && (x as ProjectMeasuresCache).inputHash === hash;
}

const memKey = (hash: string) => `project_measures:${hash}`;

/**
 * The cached measures for a metrics result: the stored row when its input hash matches, else the in-process layer,
 * else computed now (and stored when the request may write and the input is today's).
 */
export async function projectMeasuresFor(
  tx: Tx,
  built: BuiltInput,
  metrics: ProjectMetrics,
  stored: unknown,
  opts: { persist?: boolean } = {},
): Promise<{ measures: ProjectMeasuresCache; source: "cache" | "computed" }> {
  if (isMeasures(stored, built.hash)) return { measures: stored, source: "cache" };
  const mem = memoryCache.get<ProjectMeasuresCache>(memKey(built.hash));
  const measures = mem && isMeasures(mem, built.hash) ? mem : computeProjectMeasures(built.input, metrics, built.hash);
  if (!mem) memoryCache.set(memKey(built.hash), measures);
  if (built.asOf === built.today && opts.persist !== false) {
    const p = built.rows.project;
    await tx
      .update(projectForecasts)
      .set({ measures })
      .where(and(eq(projectForecasts.workspaceId, p.workspaceId), eq(projectForecasts.projectId, p.id), eq(projectForecasts.inputHash, built.hash)));
  }
  return { measures, source: mem ? "cache" : "computed" };
}

/* ------------------------------------------------------------------ fallback pool (19.1, 19.2) */

const engineStatus = (s: string) => (s === "backlog" ? "todo" : s);

/**
 * The workspace's other projects as `reckon.project.v1` inputs carrying only what the size-class samples and the
 * learned duration model's workspace inputs read (27.2: tasks with size, points, dates and assignees; same as-of and calendar), in one query. Read under the caller's RLS context,
 * so a guest's pool holds only the projects they can see. Dates after as-of are dropped (the pool is not replayed).
 */
export async function loadPoolInputs(tx: Tx, built: BuiltInput): Promise<ProjectInput[]> {
  const p = built.rows.project;
  const tz = built.timezone;
  const rows = await tx.execute<{
    project_id: string;
    id: string;
    parent_id: string | null;
    status: string;
    size: TaskInput["size"];
    estimate_points: string | null;
    created_at: Date | string;
    started_at: Date | string | null;
    completed_at: Date | string | null;
    assignees: string[] | null;
  }>(sql`
    select t.project_id, t.id, t.parent_id, t.status::text as status, t.size::text as size,
           t.estimate_points::text as estimate_points, t.created_at, t.started_at, t.completed_at,
           -- 27.2 reads each person's pace and work in progress across the projects it is given
           coalesce((select array_agg(ta.person_id::text order by ta.person_id)
                     from task_assignees ta where ta.workspace_id = t.workspace_id and ta.task_id = t.id), '{}') as assignees
    from tasks t
    where t.workspace_id = ${p.workspaceId} and t.project_id <> ${p.id} and t.deleted_at is null and t.status <> 'cancelled'
    order by t.project_id, t.id`);
  const asOf = built.asOf;
  const day = (v: Date | string | null) => (v === null ? null : localDate(v instanceof Date ? v : new Date(v), tz));
  const byProject = new Map<string, TaskInput[]>();
  for (const r of rows) {
    const created = day(r.created_at) as string;
    if (created > asOf) continue;
    const started = day(r.started_at);
    const completed = day(r.completed_at);
    const doneNow = r.status === "done" && completed !== null && completed <= asOf;
    const list = byProject.get(r.project_id) ?? [];
    list.push({
      id: r.id,
      parent_id: r.parent_id,
      status: doneNow ? "done" : r.status === "done" ? "in_progress" : engineStatus(r.status),
      points_c: optHundredths(r.estimate_points),
      size: r.size,
      created_date: created,
      started_date: started !== null && started <= asOf ? started : null,
      completed_date: doneNow ? completed : null,
      assignees: r.assignees ?? [],
    });
    byProject.set(r.project_id, list);
  }
  return [...byProject].map(([id, tasks]) => ({
    schema: "reckon.project.v1",
    as_of: asOf,
    project: { id },
    calendar: built.input.calendar,
    tasks,
  }));
}

/** True when some open started work item's size class has fewer than 10 completions in the project itself. */
export function needsPool(input: ProjectInput): boolean {
  const pr = new Project(input);
  const samples = classSamples(pr);
  const units = effortUnits({ tasks: [...pr.tasks] }).units_cu;
  return pr.items.some((t) => t.status !== "done" && !!t.started_date && (samples.get(sizeClass(units[t.id] as number))?.done.length ?? 0) < KM_MIN_COMPLETED);
}

/**
 * The projects with each task's stored start-day `ai_inputs` (27.2.5) on it. Returns copies: the canonical input keeps its
 * hash, so stored forecasts stay valid. They take part in the task predictions (27.2.6)
 * unless the workspace has switched the trained predictions off; the row's `inputs` note is passed on by no DTO.
 */
export async function withStartInputs(tx: Tx, workspaceId: string, inputs: ProjectInput[]): Promise<ProjectInput[]> {
  const rows = await tx
    .select({ taskId: taskStartInputs.taskId, inputs: taskStartInputs.inputs })
    .from(taskStartInputs)
    .where(and(eq(taskStartInputs.workspaceId, workspaceId), inArray(taskStartInputs.projectId, inputs.map((p) => p.project.id)), isNotNull(taskStartInputs.inputs)));
  if (!rows.length) return inputs;
  const byTask = new Map(rows.map((r) => [r.taskId, r.inputs]));
  return inputs.map((p) => ({ ...p, tasks: (p.tasks ?? []).map((t) => (byTask.has(t.id) ? { ...t, ai_inputs: byTask.get(t.id) } : t)) }));
}

/** 19.1 and 19.2 on the project plus (only when its own history is short) the workspace's other projects. */
/** `dates` also asks for the predicted line of the chart: points predicted done by each of those days. */
export async function taskMeasures(tx: Tx, built: BuiltInput, dates: readonly string[] = []): Promise<{ chance: TaskChanceResult; ageing: AgeingResult; predicted: PredictedDone | null }> {
  const pool = needsPool(built.input) ? await loadPoolInputs(tx, built) : [];
  const base = { schema: "reckon.task_risk.v1" as const, project_id: built.input.project.id };
  const [target] = await withStartInputs(tx, built.rows.project.workspaceId, [built.input]);
  const projects = [target as ProjectInput, ...pool];
  return { chance: taskChance({ ...base, projects }), ageing: ageingWip({ ...base, projects }), predicted: dates.length ? predictedDone({ ...base, projects }, dates) : null };
}

/* ------------------------------------------------------------------ DTO builders */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const BAND_LABEL = { unlikely: "Unlikely", toss_up: "Possible", likely: "Likely" } as const;
const BAND_TEXT = {
  unlikely: "Unlikely to finish by its due date",
  toss_up: "Possible to finish by its due date",
  likely: "Likely to finish by its due date",
} as const;
const STATUS_TEXT: Record<Exclude<TaskChanceRow["status"], "estimated">, string> = {
  no_due_date: "No due date",
  overdue: "Past its due date",
  due_now: "Due today",
  not_enough_history: "Not enough finished tasks of this size to estimate yet",
  older_than_history: "Open longer than almost every finished task of this size, so no estimate",
};

export function dueChanceDTO(r: TaskChanceRow): TaskDueChanceDTO {
  const where = r.source === "workspace" ? "across the workspace" : "in this project";
  let explanation: string | null = null;
  if (r.status === "estimated" && r.chance && r.interval) {
    explanation =
      `Based on ${plural(r.completed_in_sample ?? 0, `finished ${r.size_class} task`, `finished ${r.size_class} tasks`)} ${where} ` +
      `(and ${plural(r.open_in_sample ?? 0, "open one", "open ones")}): tasks already open ${plural(r.age_days, "working day", "working days")} ` +
      `finished within ${plural(r.remaining_days ?? 0, "more working day", "more working days")} about ${r.chance.text} of the time ` +
      `(estimate between ${r.interval.lo_display}% and ${r.interval.hi_display}%). Shown as a band because above 60% this estimate has run high in testing.`;
  } else if (r.status === "estimated" && r.chance && r.source === "learned") {
    explanation =
      `From a model trained on finished tasks in public Jira projects, using this task's own details and your team's recent pace: about ${r.chance.text} ` +
      `of tasks like this, already open ${plural(r.age_days, "working day", "working days")}, finish within ${plural(r.remaining_days ?? 0, "more working day", "more working days")}. ` +
      "Shown as a band: it was tested for 5 and 20 working days ahead, where it ran a little high above 40%; too few tasks in the test data had real due dates to test those.";
  } else if (r.status === "older_than_history") {
    explanation = `Fewer than 3 finished ${r.size_class} tasks ${where} took longer than this one has been open (${plural(r.age_days, "working day", "working days")}), so the history says nothing about it.`;
  } else if (r.status === "not_enough_history") {
    explanation = `An estimate needs ${KM_MIN_COMPLETED} ${r.size_class} tasks finished in the last 180 days, in this project or across the workspace.`;
  }
  return {
    specSection: "19.1",
    status: r.status,
    band: r.band,
    bandLabel: r.band ? BAND_LABEL[r.band] : null,
    text: r.status === "estimated" && r.band ? BAND_TEXT[r.band] : STATUS_TEXT[r.status as Exclude<TaskChanceRow["status"], "estimated">],
    chanceText: r.chance ? `about ${r.chance.text}` : null,
    chanceExact: r.chance?.exact ?? null,
    interval: r.interval ? { lo: r.interval.lo, hi: r.interval.hi, loDisplay: r.interval.lo_display, hiDisplay: r.interval.hi_display } : null,
    dueDate: r.due_date,
    remainingDays: r.remaining_days,
    ageDays: r.age_days,
    sizeClass: r.size_class,
    source: r.source,
    completedInSample: r.completed_in_sample,
    openInSample: r.open_in_sample,
    longerThanAge: r.longer_than_age,
    explanation,
  };
}

export function ageingDTO(r: AgeingResult["tasks"][number]): TaskAgeingDTO {
  const open = `Open ${plural(r.age_days, "working day", "working days")}`;
  let text: string | null = null;
  // 27.2: the learned model predicts this task's time from its own inputs, not from tasks of its size.
  if (r.source === "learned") {
    if (r.band === "above_p85") text = `${open}; tasks like this finish within ${plural(r.p85_days ?? 0, "working day", "working days")} 85% of the time.`;
    else if (r.band === "p50_to_p85") text = `${open}; half of tasks like this finish within ${plural(r.p50_days ?? 0, "working day", "working days")}.`;
    else if (r.band === "below_p50") text = `${open}, within the usual time for a task like this.`;
  } else if (r.band === "above_p85") text = `${open}; 85% of finished ${r.size_class} tasks took ${r.p85_days} or fewer.`;
  else if (r.band === "p50_to_p85") text = `${open}; half of finished ${r.size_class} tasks took ${r.p50_days} or fewer.`;
  else if (r.band === "below_p50") text = `${open}, within the usual time for ${r.size_class} tasks.`;
  return {
    specSection: "19.2",
    band: r.band,
    ageing: r.ageing,
    ageDays: r.age_days,
    p50Days: r.p50_days,
    p85Days: r.p85_days,
    sizeClass: r.size_class,
    source: r.source,
    text,
  };
}

/** Per open started task: due-date chance (only with a due date) and ageing, keyed by task id. */
export function taskSignalsDTO(chance: TaskChanceResult, ageing: AgeingResult): Record<string, TaskSignalsDTO> {
  const out: Record<string, TaskSignalsDTO> = {};
  const byId = new Map(chance.tasks.map((t) => [t.task_id, t]));
  for (const a of ageing.tasks) {
    const c = byId.get(a.task_id);
    out[a.task_id] = { taskId: a.task_id, dueChance: c && c.status !== "no_due_date" ? dueChanceDTO(c) : null, ageing: ageingDTO(a) };
  }
  return out;
}

const ML_MILESTONE_NOTE =
  "Each milestone is forecast on its own tasks by a model trained on releases in public Jira projects, finished or not. There is no date with fewer than 3 tasks, before anything has started, or when nothing was finished in the last 60 working days. Milestones can overlap, so a later one can read earlier than the one before it.";
const MILESTONE_NOTE =
  "Milestones are forecast in due-date order on the team's throughput, and none can finish before its slowest started task. Their dates are deliberately more cautious than the project forecast, so the last milestone can read later than the project.";

export function milestoneRowDTO(r: MilestoneForecastRow): MilestoneForecastDTO {
  return {
    specSection: "19.3",
    status: r.status,
    reason: r.reason ?? null,
    model: r.model ?? null,
    position: r.position,
    p50: { days: r.p50_days, date: r.p50_date },
    p85: { days: r.p85_days, date: r.p85_date },
    p95: { days: r.p95_days, date: r.p95_date },
    p85DaysRaw: r.p85_days_raw,
    unfinishedRuns: r.unfinished_runs,
    targetDays: r.target_days,
    p85AfterDue: r.p85_after_due,
    dueText: r.p85_after_due ? "The P85 date is after the milestone date" : null,
    remainingC: r.remaining_c,
    cumulativeC: r.cumulative_c,
  };
}

const MC_REASONS: Record<string, string> = {
  no_milestones: "This project has no milestones.",
  no_tasks: "No tasks yet.",
  done: "Every task is done.",
};

export function milestoneSummaryDTO(r: MilestoneForecastResult, cal: BuiltInput["milestoneCalibration"]): MilestoneForecastSummaryDTO {
  const trained = r.milestones.some((m) => m.model || m.reason);
  const value = r.calibration_factor ?? null;
  return {
    specSection: "19.3",
    status: measureStatus(r.available, r.reason, MC_REASONS[r.reason ?? ""] ?? "Not enough completed work in the recent window for a Monte Carlo forecast yet.", null),
    runs: r.runs ?? null,
    orderRule: r.order_rule,
    factor: {
      value,
      source: cal.source,
      label: cal.source === "workspace" ? `from ${cal.forecasts} of your milestone forecasts` : "default from testing on synthetic data",
    },
    scopeSampling: r.scope_sampling ?? null,
    unassignedRemainingC: r.unassigned_remaining_c ?? null,
    seed: r.seed ?? null,
    stragglerSeed: r.straggler_seed ?? null,
    note: trained ? ML_MILESTONE_NOTE : MILESTONE_NOTE,
    how: trained
      ? "The model reads how fast the milestone's tasks were finished lately, how many there are and how old the work is, and gives the 50% and 85% dates. A Jira release is such a milestone: in testing on 2,151 releases of 2021, finished or not, 85% were done by the 85% date."
      : `10,000 simulated futures of the project's daily throughput, working through milestones by due date; each milestone's dates are its simulated finish days times ${value ?? "the milestone factor"}, so that 85% of milestones finish by their P85 date.`,
  };
}

const PRED_WORD = { stable: "stable", variable: "variable", erratic: "erratic" } as const;

export function predictabilityDTO(r: PredictabilityResult): PredictabilityDTO {
  return {
    specSection: "19.4",
    status: measureStatus(
      r.available,
      r.reason,
      r.reason === "no_completions_in_window" ? "Nothing was finished in the throughput window." : `Needs ${PRED_MIN_WEEKS} full weeks of throughput history; this project has ${r.weeks.length}.`,
      minimum(PRED_MIN_WEEKS, r.weeks.length, "weeks"),
    ),
    label: r.label,
    cvDisplay: r.cv_display,
    cvSquared: r.cv_squared,
    meanC: r.mean_c,
    weeks: r.weeks,
    windowDays: r.window_days,
    weekDays: r.week_days,
    thresholds: { stableBelow: r.thresholds.stable_below, erraticFrom: r.thresholds.erratic_from },
    text: r.label ? `Weekly throughput is ${PRED_WORD[r.label]} (variation ${r.cv_display})` : null,
    note: "Describes how much finished work varies week to week. It does not change the forecast.",
    how: "The coefficient of variation (standard deviation divided by the mean) of points finished per week over the throughput window: below 0.5 stable, below 1 variable, otherwise erratic.",
  };
}

/** Throughput window days as ISO dates (oldest first), rebuilt from the calendar the engine used. */
export function windowDates(m: ProjectMetrics, calendar: ProjectInput["calendar"]): string[] {
  const cal = new Calendar(calendar ?? {});
  return m.throughput.window_end ? cal.lastN(dayNum(m.throughput.window_end), m.throughput.window_days).map((d) => isoDate(d)) : [];
}

export function changePointsDTO(r: ChangePointResult, dates: readonly string[]): ChangePointsDTO {
  const at = (i: number) => dates[i] ?? null;
  const shift = r.last_shift;
  const need = 2 * r.min_segment;
  return {
    specSection: "19.5",
    status: measureStatus(r.days >= need, "not_enough_history", `Needs ${need} working days of throughput history; this project has ${r.days}.`, minimum(need, r.days, "days")),
    days: r.days,
    minSegment: r.min_segment,
    dispersion: r.dispersion,
    penalty: r.penalty,
    changePoints: r.change_points.map((i) => ({ index: i, date: at(i) })),
    segments: r.segments.map((s) => ({ start: s.start, end: s.end, startDate: at(s.start), endDate: at(s.end - 1), meanItemsPerDay: s.mean })),
    lastShift: shift
      ? { index: shift.index, date: at(shift.index), direction: shift.direction, beforeMean: shift.before_mean, afterMean: shift.after_mean, ratio: shift.ratio }
      : null,
    text:
      r.days < need
        ? null
        : shift
          ? `Throughput ${shift.direction === "drop" ? "dropped" : "rose"} around ${at(shift.index) ?? "the start of the window"}`
          : "No change in pace detected",
    how: "Looks for the days where the number of tasks finished per day shifted to a new level (PELT change-point detection), with a penalty so that ordinary day-to-day noise is not called a change.",
  };
}

const CP_REASONS: Record<string, string> = {
  no_dependencies: "No task dependencies have been entered for this project.",
  no_open_dependencies: "No dependency joins two open tasks.",
  not_enough_history: "Needs 5 finished tasks in the last 180 days to estimate task durations.",
  cycle: "The dependencies form a loop, so there is no order to finish the tasks in.",
};

export function criticalPathDTO(r: CriticalPathResult, titles: ReadonlyMap<string, string>): CriticalPathDTO {
  return {
    specSection: "20.3",
    status: measureStatus(r.available, r.reason, CP_REASONS[r.reason ?? ""] ?? null, null),
    durationSource: r.duration_source,
    lengthDays: r.length_days,
    lengthDisplay: r.length_display,
    finishDate: r.finish_date,
    chain: r.chain.map((id) => ({ taskId: id, title: titles.get(id) ?? "Untitled" })),
    criticalTaskIds: r.critical_task_ids,
    tasks: r.tasks.map((t) => ({
      taskId: t.task_id,
      durationDays: t.duration_days,
      durationSource: t.duration_source,
      earliestStart: t.earliest_start,
      earliestFinish: t.earliest_finish,
      slackDays: t.slack_days,
    })),
    edgesUsed: r.edges_used,
    edgesIgnored: r.edges_ignored,
    text: r.available && r.length_display !== null
      ? `A chain of ${plural(r.chain.length, "task", "tasks")} sets the earliest finish: about ${plural(r.length_display, "working day", "working days")} (${r.finish_date})`
      : null,
    how: r.duration_source === "learned"
      ? "The longest chain of open tasks through their dependencies, with each task taking the time a model trained on finished tasks expects (half take longer). It ignores who does the work, so it is the earliest the dependencies allow, not a forecast."
      : "The longest chain of open tasks through their dependencies, with each task taking the typical time for its size. It ignores who does the work, so it is the earliest the dependencies allow, not a forecast.",
  };
}

export function concentrationDTO(r: ConcentrationResult, names: ReadonlyMap<string, string>): ConcentrationDTO {
  return {
    specSection: "20.2",
    status: measureStatus(
      r.available,
      r.reason,
      `Needs ${CONC_MIN_ITEMS} assigned tasks finished in the last ${r.window_days} days; this project has ${r.completed_items}.`,
      minimum(CONC_MIN_ITEMS, r.completed_items, "tasks"),
    ),
    windowDays: r.window_days,
    completedItems: r.completed_items,
    assignedCu: r.assigned_cu,
    unassignedCu: r.unassigned_cu,
    people: r.people.map((p) => ({ personId: p.person_id, displayName: names.get(p.person_id) ?? "Unknown", unitsCu: p.units_cu, share: p.share })),
    hhi: r.hhi,
    hhiDisplay: r.hhi_display,
    effectivePeople: r.effective_people,
    effectiveDisplay: r.effective_display,
    busFactor: r.bus_factor,
    text: r.text,
    how: "Each person's share of the effort finished in the window; the concentration index adds up the squared shares (1 means one person did everything), and the bus factor is the fewest people who did half of it.",
  };
}

export function projectMeasuresDTO(
  cached: ProjectMeasuresCache,
  source: "cache" | "computed",
  tasks: { chance: TaskChanceResult; ageing: AgeingResult },
  ctx: { metrics: ProjectMetrics; calendar: ProjectInput["calendar"]; milestoneCalibration: BuiltInput["milestoneCalibration"]; titles: ReadonlyMap<string, string>; names: ReadonlyMap<string, string> },
): ProjectMeasuresDTO {
  const dueRisk = { unlikely: 0, tossUp: 0, likely: 0, overdue: 0 };
  for (const t of tasks.chance.tasks) {
    if (t.status === "overdue") dueRisk.overdue++;
    else if (t.band === "unlikely") dueRisk.unlikely++;
    else if (t.band === "toss_up") dueRisk.tossUp++;
    else if (t.band === "likely") dueRisk.likely++;
  }
  const ageingIds = tasks.ageing.tasks.filter((t) => t.ageing).map((t) => t.task_id);
  return {
    specVersion: SPEC_VERSION,
    source,
    milestoneForecast: milestoneSummaryDTO(cached.milestones, ctx.milestoneCalibration),
    ageing: { items: tasks.ageing.ageing_items, taskIds: ageingIds },
    dueRisk,
    predictability: predictabilityDTO(cached.predictability),
    changePoints: changePointsDTO(cached.changePoints, windowDates(ctx.metrics, ctx.calendar)),
    criticalPath: criticalPathDTO(cached.criticalPath, ctx.titles),
    concentration: concentrationDTO(cached.concentration, ctx.names),
  };
}
