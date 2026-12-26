import "server-only";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  Project,
  Rational,
  addCalendarDays,
  dayNum,
  fmt1,
  isoDate,
  isoWeekday,
  LOAD_WINDOW_MAX as ENGINE_LOAD_WINDOW_MAX,
  loadFromParts,
  percentDisplay,
  planCurve,
  projectLoad,
  SPEC_VERSION,
  type HealthLevel,
  type MilestoneForecastResult,
  type ProjectExplain,
  type ProjectMetrics,
  type TaskInput,
} from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { people } from "../../db/schema";
import { resolveWorkspaceSettings } from "../../db/workspace-settings";
import { invalid } from "../result";
import { getCalibration, type CalibrationDTO } from "./calibration";
import { getProjectMetrics, noDateText, type ForecastHeadline, type ForecastSummary } from "./forecast";
import { dataGaps, type DataGapDTO } from "./data-gaps";
import { formatHundredths, localDate, safeTimeZone, workspaceSettingsKey, type ProjectRows } from "./metrics-input";
import { listProjectsForDashboard, type ProjectCardDTO } from "./projects";
import {
  milestoneRowDTO,
  projectMeasuresDTO,
  projectMeasuresFor,
  taskMeasures,
  taskSignalsDTO,
  type MilestoneForecastDTO,
  type ProjectMeasuresDTO,
  type TaskSignalsDTO,
} from "./project-measures";
import { getRisks, type Risk } from "./risks";
import { actorPersonId, isProjectLead } from "./tasks";
import type { Ctx } from "./types";

/**
 * View models for the dashboard and the project detail page. Every number comes from the engine
 * (`@reckon/metrics`) or is an exact count; display strings follow MATH_SPEC 1.1. Floats appear
 * only in `plot*` fields, which are chart geometry.
 */

/* ================================================================== dashboard */

export interface DashboardCardDTO {
  id: string;
  name: string;
  status: ProjectCardDTO["status"];
  colour: string | null;
  icon: string | null;
  ownerUserId: string | null;
  isDemo: boolean;
  archived: boolean;
  health: HealthLevel;
  healthSentence: string;
  stale: boolean;
  /** Exact progress "n/d" and its display (floor rule): e.g. { value: "4/11", bp: 3636, display: 36, text: "36%" }. */
  progress: ForecastSummary["progress"];
  /** The dial's number: `progress.text` (never "100%" with work left, MATH_SPEC 1.1). */
  progressText: string;
  /** The dial's arc in basis points (null with no tasks). */
  progressBp: number | null;
  /** Dial done state: `health.level === "done"` (every work item done). */
  done: boolean;
  /** Planned progress today (dial tick), null when there is no baseline schedule. */
  planned: ForecastSummary["planned"];
  /** Points in hundredths plus exact display strings ("12.5"). */
  points: ForecastSummary["points"];
  tasks: { done: number; total: number; unestimated: number; blocked: number };
  targetDate: string | null;
  forecast: ForecastHeadline;
  /** Days ahead (+) or behind (-) in working days and its text ("3 working days behind"). */
  schedule: ForecastSummary["schedule"];
  /** MATH_SPEC 17: actors of a status change on the project's tasks in the last 14 calendar days
   * (today included), newest first. */
  activeContributors: { userId: string; personId: string | null; displayName: string; avatarUrl: string | null }[];
  manual: { isManual: boolean; setDate: string | null };
  asOf: string;
  computedAt: string;
}

export interface DashboardSummaryDTO {
  asOf: string;
  /** Monday to Sunday of the current week in the workspace calendar (time zone). */
  week: { start: string; end: string };
  /** MATH_SPEC 17: non-archived projects whose health is not "done". */
  activeProjects: number;
  /** Active projects at risk or off track (atRisk includes offTrack; the popover splits them). */
  atRisk: number;
  offTrack: number;
  /** Active projects whose target (target date, else baseline planned finish) is in this week. */
  dueThisWeek: number;
  /** Work items of non-archived projects, done, with week start <= completed date <= today. */
  tasksDoneThisWeek: number;
}

export interface DashboardDTO {
  cards: DashboardCardDTO[];
  summary: DashboardSummaryDTO;
  /** Cards whose cached numbers were stale and were computed in this call. */
  recomputed: number;
}

export interface ViewOptions {
  now?: Date;
  /** Store results computed inline (default true). Pass false inside a read-only transaction. */
  persist?: boolean;
}

/** Monday..Sunday (ISO) containing `date`. */
export function weekOf(date: string): { start: string; end: string } {
  const wd = isoWeekday(dayNum(date));
  const start = addCalendarDays(date, 1 - wd);
  return { start, end: addCalendarDays(start, 6) };
}

/**
 * Dashboard: every project card plus the summary strip. Queries: workspace calendar (1), project
 * list with cached summaries (1), active contributors (1), tasks done this week (1); plus the
 * input build for each project whose cached numbers are stale (as_of not today, project changed,
 * workspace settings changed, or computed under another MATH_SPEC version).
 */
export async function getDashboard(
  tx: Tx,
  ctx: Ctx,
  opts: ViewOptions & { sort?: "name" | "target_date" | "last_activity" | "created"; includeArchived?: boolean } = {},
): Promise<DashboardDTO> {
  const now = opts.now ?? new Date();
  const [wsRow] = Array.from(
    await tx.execute<{ settings: unknown; factor: string | null; forecasts: number | null; milestone_factor: string | null; holidays: string[] }>(sql`
      select w.settings, wc.factor, wc.forecasts, wc.milestone_factor,
             coalesce((select array_agg(h.date::text order by h.date) from workspace_holidays h where h.workspace_id = w.id), '{}') as holidays
      from workspaces w left join workspace_calibration wc on wc.workspace_id = w.id
      where w.id = ${ctx.workspaceId}`),
  );
  const settings = resolveWorkspaceSettings(wsRow?.settings ?? {});
  const tz = safeTimeZone(settings.timezone);
  const today = localDate(now, tz);
  const settingsKey = workspaceSettingsKey(
    { settings, timezone: tz, calibrationFactor: wsRow?.factor ?? null, calibrationForecasts: wsRow?.forecasts ?? 0, milestoneFactor: wsRow?.milestone_factor ?? null },
    wsRow?.holidays ?? [],
  );
  const week = weekOf(today);

  const list = await listProjectsForDashboard(tx, ctx, { includeArchived: opts.includeArchived ?? false, sort: opts.sort ?? "last_activity" });

  // MATH_SPEC 17: actor of a status event with from != to on a task of the project (subtasks
  // included), local date in [today - 13, today]; newest first, ties by id. Actors are user
  // accounts; their workspace person (if any) supplies the name and avatar.
  const since = addCalendarDays(today, -13);
  const contribRows = await tx.execute<{
    project_id: string;
    user_id: string;
    person_id: string | null;
    display_name: string;
    avatar_url: string | null;
  }>(sql`
    select c.project_id, c.user_id, pe.id as person_id,
           coalesce(pe.display_name, u.name) as display_name, coalesce(pe.avatar_url, u.image) as avatar_url
    from (
      select te.project_id, te.actor_user_id as user_id, max(te.occurred_at) as last_at
      from task_events te
      join tasks t on t.workspace_id = te.workspace_id and t.id = te.task_id and t.deleted_at is null
      where te.workspace_id = ${ctx.workspaceId} and te.kind = 'status_changed' and te.actor_user_id is not null
        and te.from_value is distinct from te.to_value
        and (te.occurred_at at time zone ${tz})::date between ${since}::date and ${today}::date
      group by te.project_id, te.actor_user_id
    ) c
    join "user" u on u.id = c.user_id
    left join people pe on pe.workspace_id = ${ctx.workspaceId} and pe.user_id = c.user_id
    order by c.project_id, c.last_at desc, c.user_id`);
  const contributors = new Map<string, DashboardCardDTO["activeContributors"]>();
  for (const r of contribRows) {
    const l = contributors.get(r.project_id) ?? [];
    l.push({ userId: r.user_id, personId: r.person_id, displayName: r.display_name, avatarUrl: r.avatar_url });
    contributors.set(r.project_id, l);
  }

  const doneRows = await tx.execute<{ project_id: string; n: number }>(sql`
    select t.project_id, count(*)::int as n
    from tasks t
    where t.workspace_id = ${ctx.workspaceId} and t.deleted_at is null and t.parent_id is null and t.status = 'done'
      and t.completed_at is not null
      and (t.completed_at at time zone ${tz})::date between ${week.start}::date and ${today}::date
    group by t.project_id`);
  const doneThisWeek = new Map(Array.from(doneRows).map((r) => [r.project_id, Number(r.n)]));

  let recomputed = 0;
  const cards: DashboardCardDTO[] = [];
  for (const c of list) {
    const lf = c.latestForecast;
    const fresh =
      lf !== null &&
      lf.asOf === today &&
      lf.projectVersion !== null &&
      lf.projectVersion === c.updatedAt &&
      lf.settingsKey === settingsKey &&
      // A spec bump changes the numbers (and maybe the summary's shape): never serve an older spec's summary.
      lf.specVersion === SPEC_VERSION &&
      lf.summary !== null &&
      typeof lf.summary === "object" &&
      "forecast" in (lf.summary as object);
    let summary: ForecastSummary;
    let computedAt: string;
    if (fresh) {
      summary = lf.summary as ForecastSummary;
      computedAt = lf.computedAt;
    } else {
      const r = await getProjectMetrics(tx, c.id, { now, persist: opts.persist });
      summary = r.summary;
      computedAt = r.computedAt;
      recomputed++;
    }
    cards.push({
      id: c.id,
      name: c.name,
      status: c.status,
      colour: c.colour,
      icon: c.icon,
      ownerUserId: c.ownerUserId,
      isDemo: c.isDemo,
      archived: c.archivedAt !== null,
      health: summary.health,
      healthSentence: summary.healthSentence,
      stale: summary.stale,
      progress: summary.progress,
      progressText: summary.progress.text,
      progressBp: summary.progress.bp,
      done: summary.health === "done",
      planned: summary.planned,
      points: summary.points,
      tasks: { done: summary.doneItems, total: summary.items, unestimated: summary.unestimatedItems, blocked: c.taskCounts.blocked },
      targetDate: c.targetDate,
      forecast: summary.forecast,
      schedule: summary.schedule,
      activeContributors: contributors.get(c.id) ?? [],
      manual: { isManual: c.progressMethod === "manual", setDate: summary.manualSetDate },
      asOf: summary.asOf,
      computedAt,
    });
  }

  // MATH_SPEC 17. Non-archived projects include finished ones; active = not done.
  const live = cards.filter((c) => !c.archived);
  const active = live.filter((c) => !c.done);
  const target = (c: DashboardCardDTO) => c.targetDate ?? c.schedule.plannedFinish;
  const summary: DashboardSummaryDTO = {
    asOf: today,
    week,
    activeProjects: active.length,
    atRisk: active.filter((c) => c.health === "at_risk" || c.health === "off_track").length,
    offTrack: active.filter((c) => c.health === "off_track").length,
    dueThisWeek: active.filter((c) => {
      const d = target(c);
      return d !== null && d >= week.start && d <= week.end;
    }).length,
    tasksDoneThisWeek: live.reduce((s, c) => s + (doneThisWeek.get(c.id) ?? 0), 0),
  };
  return { cards, summary, recomputed };
}

/* ================================================================== project view */

export interface ProjectHeaderDTO {
  project: {
    id: string;
    name: string;
    status: ProjectRows["project"]["status"];
    startDate: string | null;
    targetDate: string | null;
    progressMethod: string;
    ownerUserId: string | null;
    isDemo: boolean;
  };
  asOf: string;
  computedAt: string;
  progress: ForecastSummary["progress"];
  /** The dial's number and arc, and its done state (`health.level === "done"`). */
  progressText: string;
  progressBp: number | null;
  done: boolean;
  planned: ForecastSummary["planned"];
  points: ForecastSummary["points"];
  items: { total: number; done: number; unestimated: number; cancelled: number };
  manual: { isManual: boolean; setDate: string | null };
  health: { level: HealthLevel; sentence: string; stale: boolean; idleWorkingDays: number; lastActivity: string };
  /** Baseline planned finish (null without a baseline schedule). */
  plannedFinish: string | null;
  forecast: ForecastHeadline;
  /** Chance of finishing by the target ("72%", ">99%"), Monte Carlo only. */
  chanceOnTime: string | null;
  daysAhead: { value: number | null; text: string | null };
  /** SPI(t): "Moving at 0.82x the planned pace". Classic SPI is secondary. */
  pace: { spiT: string | null; spiTDisplay: string | null; text: string | null; classicSpiDisplay: string | null };
  /** How this workspace predicts (28): decides which rules the explanations describe. */
  prediction: "ml" | "classic";
  /** All three forecasts for the expandable panel. */
  forecasts: {
    primary: ProjectMetrics["forecast"]["primary"];
    monteCarlo: null | {
      p50Date: string | null;
      p85Date: string | null;
      p95Date: string | null;
      p50Days: number | null;
      p85Days: number | null;
      p95Days: number | null;
      p85DaysRaw: number | null;
      chance: { exact: string; display: number; text: string } | null;
      runs: number;
      windowDays: number;
      unfinishedRuns: number;
      calibrationFactor: string;
      calibrationSource: string;
      /** The trained model that set the dates (27.1, 28.2); null: none did. */
      model: "release" | "pace" | "counts" | null;
      /** Larger or faster than any project the model was trained on. */
      beyondTraining: boolean;
      /** 27.1: "learned" when the learned finish-date model set the quantiles, else "factor". */
      correction: "learned" | "factor";
      /** Why the learned model did not apply (null when it did). */
      correctionNote: string | null;
      /** Quantile dot plot (Kay et al. 2016): 20 type-1 quantiles of the corrected durations at
       * p = 1/40, 3/40, ..., 39/40, so each dot is 5% of the simulated runs. `days`/`date` null
       * for a quantile beyond the 8-year horizon. */
      dots: { days: number | null; date: string | null }[];
    };
    /** `date`/`days` are null when the pace forecast is beyond the 8-year horizon. */
    evPace: null | { date: string | null; days: number | null; paceDisplay: string | null };
    /** `pointsPerWeek`: the smoothed rate shown with the rough estimate (one decimal). */
    ewma: null | { date: string | null; days: number | null; label: string; pointsPerWeek: string };
    unavailable: { method: "monte_carlo" | "ev_pace" | "ewma"; reason: string | null }[];
  };
  explain: ProjectExplain;
}

export interface BurnUpPointDTO {
  date: string;
  doneC: number;
  totalC: number;
  done: string;
  total: string;
  /** Planned (baseline) points earned by that day, exact "n/d" in hundredths; null without a schedule. */
  plannedC: string | null;
  /** Chart geometry only (points as floats). */
  plotDone: number;
  plotTotal: number;
  plotPlanned: number | null;
}

export interface BurnUpDTO {
  points: BurnUpPointDTO[];
  /** The baseline curve over the whole plan (working days from start to planned finish). */
  baseline: { date: string; plannedC: string; plotPlanned: number }[];
  /** MATH_SPEC 7.5: lines from (as_of, done) to (P50/P85/P95 date, current total). Null without Monte Carlo. */
  cone: null | {
    from: { date: string; doneC: number };
    p50: { date: string; totalC: number } | null;
    p85: { date: string; totalC: number } | null;
    p95: { date: string; totalC: number } | null;
  };
  /** Points the trained task lengths predicted done by each day of `points`; null when that cannot be said. */
  predicted: { date: string; plotDone: number }[] | null;
  /** Days where the total changed between consecutive snapshots (drawn as steps). */
  scopeChanges: { date: string; fromC: number; toC: number; deltaC: number; delta: string }[];
}

export interface MilestoneViewDTO {
  id: string;
  name: string;
  status: string;
  position: number;
  weight: string;
  /** Current due date. */
  dueDate: string | null;
  /** Due date in the baseline in force (planned). */
  baselineDueDate: string | null;
  /** Effort-weighted progress of its work items (same points and credit as the dial). */
  progress: { value: string | null; bp: number | null; display: number | null; text: string };
  items: number;
  doneItems: number;
  overdue: boolean;
  /**
   * P85 date of the per-milestone forecast (MATH_SPEC 19.3); null when there is none (no open work, not enough
   * history, or measures not loaded). No chance by the milestone date is given (DECISIONS).
   */
  forecastDate: string | null;
  /** The engine's per-milestone row (P50 / P85 / P95, p85AfterDue; status no_open_work when finished); null as above. */
  forecast: MilestoneForecastDTO | null;
  /** One note for the milestone list, the same on every milestone (the page shows the first). */
  forecastNote: string;
  blockers: { taskId: string; title: string; reason: string }[];
}

export interface ContributorDTO {
  personId: string;
  displayName: string;
  avatarUrl: string | null;
  isUser: boolean;
  /** Open work items assigned. */
  assigned: number;
  done: number;
  overdue: number;
  /** Points delivered (done work items, split equally between assignees), exact "n/d" hundredths + display. */
  pointsDeliveredC: string;
  pointsDelivered: string;
  openPointsC: string;
  openPoints: string;
  /** Load (MATH_SPEC 17): working days of open work at the person's own recent pace in this project. */
  load: ContributorLoadDTO;
  /** Latest event on their tasks or by them (ISO instant). */
  lastActivity: string | null;
}

export interface ContributorLoadDTO {
  /** W = min(30, history days). */
  windowDays: number;
  /** open_c and done_c, exact hundredths of a point ("n/d"), split equally between assignees. */
  openC: string;
  doneC: string;
  /** W x open_c / done_c as an exact rational "n/d"; "0/1" with no open work; null without completions. */
  days: string | null;
  /** Whole working days, half to even; null when days is null. */
  display: number | null;
  /** "About 13 working days of work", "Less than 1 working day of work", "No open work",
   * "No completions in the last 30 working days". */
  text: string;
}

export const LOAD_WINDOW_MAX = ENGINE_LOAD_WINDOW_MAX;

/** MATH_SPEC 17 load from its parts; the rule itself lives in @reckon/metrics (`loadFromParts`, golden `load_*`). */
export function contributorLoad(openC: Rational, doneC: Rational, windowDays: number): ContributorLoadDTO {
  return { windowDays, openC: openC.toString(), doneC: doneC.toString(), ...loadFromParts(openC, doneC, windowDays) };
}

export type ActivityKind = "task" | "checkin" | "sync" | "baseline" | "health";
export const ACTIVITY_KINDS: ActivityKind[] = ["task", "checkin", "sync", "baseline", "health"];

export interface ActivityItemDTO {
  id: string;
  kind: ActivityKind;
  action: string;
  at: string;
  actor: { userId: string; name: string | null } | null;
  task: { id: string; title: string } | null;
  from: unknown;
  to: unknown;
  details: Record<string, unknown> | null;
}

export interface ActivityPageDTO {
  items: ActivityItemDTO[];
  /** Pass back as `before` for the next page; null at the end. */
  nextCursor: string | null;
}

export interface PrdCoverageDTO {
  documents: { id: string; title: string }[];
  sections: {
    id: string;
    documentId: string;
    numbering: string | null;
    heading: string;
    level: number;
    tasks: number;
    doneTasks: number;
    /** Done tasks / tasks, task-count based (display floor rule); null when the section has no tasks. */
    doneness: { value: string | null; text: string };
  }[];
  uncoveredSectionIds: string[];
  openQuestions: { id: string; question: string; sectionId: string | null }[];
}

export interface ProjectViewDTO {
  header: ProjectHeaderDTO;
  burnUp: BurnUpDTO;
  /** What is missing or contradictory in the tasks, worst first. */
  gaps: DataGapDTO[];
  milestones: MilestoneViewDTO[];
  contributors: ContributorDTO[];
  activity: ActivityPageDTO;
  prd: PrdCoverageDTO;
  risks: Risk[];
  calibration: CalibrationDTO;
  /** Project measures of MATH_SPEC 19-20; null when the caller skipped them (`measures: false`). */
  measures: ProjectMeasuresDTO | null;
  /** Per open, started task: due-date band (19.1) and ageing (19.2), by task id. Empty when measures are skipped. */
  taskSignals: Record<string, TaskSignalsDTO>;
}

/**
 * Everything the project detail page shows. Queries: the metrics input (8, dependencies included) + cache lookup (1,
 * which also carries the cached project measures), snapshots (1), people (1), activity page (1), PRD coverage (2),
 * calibration (4), and the workspace's other projects (1) only when the project has too few finished tasks of a size
 * for the due-date bands. `measures: false` skips the measures (the team view loads many projects).
 */
export async function getProjectView(
  tx: Tx,
  ctx: Ctx,
  projectId: string,
  opts: ViewOptions & { activity?: ActivityQuery; measures?: boolean } = {},
): Promise<ProjectViewDTO> {
  const res = await getProjectMetrics(tx, projectId, { now: opts.now, persist: opts.persist });
  const m = res.metrics;
  const rows = res.built.rows;
  const pr = new Project(res.built.input);
  const header = buildHeader(rows, m, res.summary, res.computedAt, pr);
  const burnUp = await buildBurnUp(tx, rows, m, pr);
  const withMeasures = opts.measures !== false;
  const cached = withMeasures ? await projectMeasuresFor(tx, res.built, m, res.storedMeasures, { persist: opts.persist }) : null;
  const tz = safeTimeZone(rows.workspace.timezone);
  const gaps = dataGaps(
    rows.tasks
      .filter((t) => !t.deletedAt)
      .map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        startDate: t.startDate,
        dueDate: t.dueDate,
        startedOn: t.startedAt ? localDate(t.startedAt, tz) : null,
        completedOn: t.completedAt ? localDate(t.completedAt, tz) : null,
        addedOn: localDate(t.createdAt, tz),
        isSubtask: t.parentId !== null,
        sized: t.size !== null || t.estimatePoints !== null || !!t.estimateHours,
        assigned: t.assignees.length > 0,
      })),
  );
  const milestones = buildMilestones(rows, m, pr, res.built.input.baseline?.milestones ?? [], cached ? cached.measures.milestones : undefined);
  const contributors = await buildContributors(tx, rows, m, pr);
  const activity = await getActivity(tx, ctx, projectId, opts.activity ?? {});
  const prd = await getPrdCoverage(tx, ctx, projectId);
  const risks = await getRisks(tx, projectId, m, rows, cached?.measures.changePoints);
  const calibration = await getCalibration(tx, rows.project.workspaceId);
  let measures: ProjectMeasuresDTO | null = null;
  let taskSignals: Record<string, TaskSignalsDTO> = {};
  if (cached) {
    const tm = await taskMeasures(tx, res.built, burnUp.points.map((p) => p.date));
    if (tm.predicted) burnUp.predicted = tm.predicted.points.map((p, i) => ({ date: p.date, plotDone: toPoints(Math.min(p.done_c, burnUp.points[i]?.totalC ?? p.done_c)) }));
    const titles = new Map(rows.tasks.map((t) => [t.id, t.title]));
    const names = new Map(contributors.map((c) => [c.personId, c.displayName]));
    const missing = cached.measures.concentration.people.map((p) => p.person_id).filter((id) => !names.has(id));
    if (missing.length) {
      const extra = await tx
        .select({ id: people.id, displayName: people.displayName })
        .from(people)
        .where(and(eq(people.workspaceId, rows.project.workspaceId), inArray(people.id, missing)));
      for (const p of extra) names.set(p.id, p.displayName);
    }
    measures = projectMeasuresDTO(cached.measures, cached.source, tm, {
      metrics: m,
      calendar: res.built.input.calendar,
      milestoneCalibration: res.built.milestoneCalibration,
      titles,
      names,
    });
    taskSignals = taskSignalsDTO(tm.chance, tm.ageing);
  }
  // Access (MATH_SPEC 26.7): someone who does not lead the project gets project totals and only their own per-person
  // row; other people's figures never leave the server.
  if (ctx.role === "guest" || !(await isProjectLead(tx, ctx, projectId))) {
    const me = await actorPersonId(tx, ctx);
    const own = <T extends { personId: string }>(xs: T[]) => xs.filter((x) => x.personId === me);
    if (measures) measures = { ...measures, concentration: { ...measures.concentration, people: own(measures.concentration.people) } };
    return { header, burnUp, gaps, milestones, contributors: own(contributors), activity, prd, risks, calibration, measures, taskSignals };
  }
  return { header, burnUp, gaps, milestones, contributors, activity, prd, risks, calibration, measures, taskSignals };
}

/** 20 quantile dots from the Monte Carlo histogram (finite corrected durations; unfinished runs sort last). */
export function quantileDots(
  histogram: readonly (readonly [number, number])[],
  runs: number,
  dateOf: (days: number) => string,
): { days: number | null; date: string | null }[] {
  const out: { days: number | null; date: string | null }[] = [];
  // No runs: nothing to show (a rank of 0 would otherwise pick the first bucket for every dot).
  if (!(runs >= 1)) return Array.from({ length: 20 }, () => ({ days: null, date: null }));
  for (let i = 1; i <= 20; i++) {
    // Type-1 quantile: x_(ceil(p N)) with p = (2i - 1) / 40, in integers.
    const rank = Math.floor(((2 * i - 1) * runs + 39) / 40);
    let seen = 0;
    let days: number | null = null;
    for (const [d, n] of histogram) {
      seen += n;
      if (seen >= rank) {
        days = d;
        break;
      }
    }
    out.push({ days, date: days === null ? null : dateOf(days) });
  }
  return out;
}

/** `pr` (the engine's project) adds the quantile dots; callers without it get none. */
export function buildHeader(rows: ProjectRows, m: ProjectMetrics, s: ForecastSummary, computedAt: string, pr?: Project): ProjectHeaderDTO {
  const p = rows.project;
  const fc = m.forecast;
  const mc = fc.monte_carlo.available ? fc.monte_carlo : null;
  const sched = m.schedule.available ? m.schedule : null;
  const unavailable: ProjectHeaderDTO["forecasts"]["unavailable"] = [];
  if (!fc.monte_carlo.available) unavailable.push({ method: "monte_carlo", reason: noDateText(fc.monte_carlo.reason) });
  if (!fc.ev_pace.available) unavailable.push({ method: "ev_pace", reason: fc.ev_pace.reason });
  if (!fc.ewma.available) unavailable.push({ method: "ewma", reason: fc.ewma.reason });
  return {
    project: {
      id: p.id,
      name: p.name,
      status: p.status,
      startDate: p.startDate,
      targetDate: p.targetDate,
      progressMethod: p.progressMethod,
      ownerUserId: p.ownerUserId,
      isDemo: p.isDemo,
    },
    asOf: m.as_of,
    computedAt,
    progress: s.progress,
    progressText: s.progress.text,
    progressBp: s.progress.bp,
    done: m.health.level === "done",
    planned: s.planned,
    points: s.points,
    items: { total: m.progress.items, done: m.progress.done_items, unestimated: m.progress.unestimated_items, cancelled: m.progress.cancelled_items },
    manual: { isManual: m.progress.method === "manual", setDate: m.progress.manual_set_date },
    health: {
      level: m.health.level,
      sentence: m.explain.health.sentence,
      stale: m.stale.stale,
      idleWorkingDays: m.stale.idle_working_days,
      lastActivity: m.stale.last_activity,
    },
    plannedFinish: sched?.planned_finish ?? null,
    forecast: s.forecast,
    chanceOnTime: mc?.prob_by_target?.text ?? null,
    daysAhead: { value: sched?.days_ahead_display ?? null, text: sched?.days_ahead_text ?? null },
    pace: {
      spiT: sched?.spi_t ?? null,
      spiTDisplay: sched?.spi_t_display ?? null,
      text: sched?.spi_t_display ? `Moving at ${sched.spi_t_display}x the planned pace` : null,
      classicSpiDisplay: sched?.spi_display ?? null,
    },
    prediction: rows.workspace.settings.mlPredictions ? "ml" : "classic",
    forecasts: {
      primary: fc.primary,
      monteCarlo: mc
        ? {
            p50Date: mc.p50_date,
            p85Date: mc.p85_date,
            p95Date: mc.p95_date,
            p50Days: mc.p50_days,
            p85Days: mc.p85_days,
            p95Days: mc.p95_days,
            p85DaysRaw: mc.p85_days_raw,
            chance: mc.prob_by_target,
            runs: mc.runs,
            windowDays: mc.window_days,
            unfinishedRuns: mc.unfinished_runs,
            calibrationFactor: mc.calibration_factor,
            calibrationSource: rows.workspace.calibrationFactor ? `from ${rows.workspace.calibrationForecasts} of your forecasts` : "default from backtest",
            model: mc.model,
            beyondTraining: mc.beyond_training,
            correction: mc.correction,
            correctionNote: mc.correction_note,
            dots: pr ? quantileDots(mc.histogram ?? [], mc.runs, (k) => isoDate(pr.cal.add(pr.asOf, k))) : [],
          }
        : null,
      evPace: fc.ev_pace.available ? { date: fc.ev_pace.date, days: fc.ev_pace.days, paceDisplay: fc.ev_pace.pace_display } : null,
      ewma: fc.ewma.available
        ? {
            date: fc.ewma.date,
            days: fc.ewma.days,
            label: fc.ewma.label,
            pointsPerWeek: fmt1(Rational.from(fc.ewma.rate_c_per_day).mul(rows.workspace.settings.workingWeekdays.length).div(100)),
          }
        : null,
      unavailable,
    },
    explain: m.explain,
  };
}

const toPoints = (c: number) => c / 100;
const fracToFloat = (f: string) => {
  const [n, d] = f.split("/");
  return Number(n) / Number(d ?? 1);
};

export async function buildBurnUp(tx: Tx, rows: ProjectRows, m: ProjectMetrics, pr: Project): Promise<BurnUpDTO> {
  const snaps = await tx.execute<{ date: string; done_c: string | number; total_c: string | number; pv_c: string | null }>(sql`
    select ps.date::text as date, ps.done_c, ps.total_c, ps.details ->> 'pvC' as pv_c
    from progress_snapshots ps
    where ps.workspace_id = ${rows.project.workspaceId} and ps.project_id = ${rows.project.id} and ps.date <= ${m.as_of}::date
    order by ps.date`);
  const points: BurnUpPointDTO[] = Array.from(snaps).map((r) => {
    const doneC = Number(r.done_c);
    const totalC = Number(r.total_c);
    return {
      date: r.date,
      doneC,
      totalC,
      done: formatHundredths(doneC),
      total: formatHundredths(totalC),
      plannedC: r.pv_c,
      plotDone: toPoints(doneC),
      plotTotal: toPoints(totalC),
      plotPlanned: r.pv_c ? fracToFloat(r.pv_c) / 100 : null,
    };
  });

  const scopeChanges: BurnUpDTO["scopeChanges"] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as BurnUpPointDTO;
    const b = points[i] as BurnUpPointDTO;
    if (a.totalC !== b.totalC) {
      const deltaC = b.totalC - a.totalC;
      scopeChanges.push({ date: b.date, fromC: a.totalC, toC: b.totalC, deltaC, delta: `${deltaC > 0 ? "+" : ""}${formatHundredths(deltaC)}` });
    }
  }

  const baseline: BurnUpDTO["baseline"] = [];
  const pc = planCurve(pr);
  if (pc.ok && pc.start !== null) {
    for (let k = 0; k <= pc.pd; k++) {
      const day = k === 0 ? pc.start - 1 : pr.cal.dateOfIndex(pc.start, k);
      const v = pc.pv(k);
      baseline.push({ date: isoDate(day), plannedC: v.toString(), plotPlanned: v.toNumber() / 100 });
    }
  }

  const mc = m.forecast.monte_carlo.available ? m.forecast.monte_carlo : null;
  const total = m.progress.total_c;
  const at = (d: string | null) => (d ? { date: d, totalC: total } : null);
  const cone = mc ? { from: { date: m.as_of, doneC: m.progress.done_c }, p50: at(mc.p50_date), p85: at(mc.p85_date), p95: trained(mc.model) ? null : at(mc.p95_date) } : null; // 28.2.5: nothing beyond P85 is tested
  return { points, baseline, cone, predicted: null, scopeChanges };
}

const trained = (m: string | null): boolean => m === "pace" || m === "counts";

const NOT_FORECAST = "Milestones are not forecast individually here. The project forecast above covers all remaining work.";
const NOT_ENOUGH = "Not enough finished work in the recent window to forecast milestones yet. The project forecast above covers all remaining work.";
const ALL_DONE = "Every task is done.";
const P85_NOTE =
  "Each milestone's forecast is its P85 date: 85% of simulated futures finish it by then. These dates are deliberately cautious, so the last milestone can read later than the project forecast.";

const ML_NOTE =
  "Each date goes by the milestone's own tasks: at this pace there are 17 chances in 20 that as much work as is open in it now is finished by then. The last few tasks often take longer. A milestone gets no date with fewer than 3 tasks, before a first task is finished, or when nothing was finished in the last 60 working days.";

/** One note for the whole milestone list (the page shows it once, above the rows). */
function milestonesNote(mf: MilestoneForecastResult | undefined): string {
  if (!mf) return NOT_FORECAST;
  if (mf.available) return mf.milestones.some((m) => m.model || m.reason) ? ML_NOTE : P85_NOTE;
  if (mf.reason === "done") return ALL_DONE;
  if (mf.reason === "no_milestones" || mf.reason === "no_tasks") return NOT_FORECAST;
  return NOT_ENOUGH;
}

/** `mf`: the engine's per-milestone forecast (MATH_SPEC 19.3); undefined when measures were not loaded. */
export function buildMilestones(
  rows: ProjectRows,
  m: ProjectMetrics,
  pr: Project,
  baselineMs: { id: string; due_date?: string | null }[],
  mf?: MilestoneForecastResult,
): MilestoneViewDTO[] {
  const bdue = new Map(baselineMs.map((b) => [b.id, b.due_date ?? null]));
  const fc = new Map((mf?.milestones ?? []).map((r) => [r.milestone_id, r]));
  const note = milestonesNote(mf);
  const titles = new Map(rows.tasks.map((t) => [t.id, t]));
  return rows.milestones.map((ms) => {
    const items = pr.items.filter((t) => t.milestone_id === ms.id);
    let num = Rational.ZERO;
    let den = 0;
    let doneItems = 0;
    for (const t of items) {
      const p = pr.pts(t);
      den += p;
      num = num.add(pr.credit(t).mul(p));
      if (t.status === "done") doneItems++;
    }
    let value: Rational | null = null;
    if (items.length > 0) {
      if (den > 0) value = num.div(den);
      else {
        let c = Rational.ZERO;
        for (const t of items) c = c.add(pr.credit(t));
        value = c.div(items.length);
      }
    }
    const pd = percentDisplay(value, doneItems < items.length);
    const blockers = rows.tasks
      .filter((t) => t.milestoneId === ms.id && t.deletedAt === null && t.blockedReason !== null && t.status !== "done" && t.status !== "cancelled")
      .map((t) => ({ taskId: t.id, title: titles.get(t.id)?.title ?? t.title, reason: t.blockedReason as string }));
    return {
      id: ms.id,
      name: ms.name,
      status: ms.status,
      position: ms.position,
      weight: ms.weight,
      dueDate: ms.dueDate,
      baselineDueDate: bdue.get(ms.id) ?? null,
      progress: { value: value === null ? null : value.toString(), ...pd },
      items: items.length,
      doneItems,
      overdue: ms.dueDate !== null && ms.dueDate < m.as_of && ms.status !== "done" && ms.status !== "cancelled" && !(items.length > 0 && doneItems === items.length),
      forecastDate: fc.get(ms.id)?.p85_date ?? null,
      forecast: fc.has(ms.id) ? milestoneRowDTO(fc.get(ms.id) as NonNullable<ReturnType<typeof fc.get>>) : null,
      forecastNote: note,
      blockers,
    };
  });
}

async function buildContributors(tx: Tx, rows: ProjectRows, m: ProjectMetrics, pr: Project): Promise<ContributorDTO[]> {
  const ids = new Set<string>();
  for (const t of rows.tasks) if (t.deletedAt === null) for (const a of t.assignees) ids.add(a);
  if (ids.size === 0) return [];
  const ppl = await tx
    .select({ id: people.id, displayName: people.displayName, avatarUrl: people.avatarUrl, userId: people.userId })
    .from(people)
    .where(and(eq(people.workspaceId, rows.project.workspaceId), inArray(people.id, [...ids])));

  const lastByTask = new Map<string, Date>();
  const lastByUser = new Map<string, Date>();
  for (const e of rows.events) {
    if ((lastByTask.get(e.taskId)?.getTime() ?? 0) < e.occurredAt.getTime()) lastByTask.set(e.taskId, e.occurredAt);
    if (e.actorUserId && (lastByUser.get(e.actorUserId)?.getTime() ?? 0) < e.occurredAt.getTime()) lastByUser.set(e.actorUserId, e.occurredAt);
  }

  interface Acc {
    assigned: number;
    done: number;
    overdue: number;
    delivered: Rational;
    open: Rational;
    last: Date | null;
  }
  const acc = new Map<string, Acc>();
  const get = (id: string) => {
    let a = acc.get(id);
    if (!a) {
      a = { assigned: 0, done: 0, overdue: 0, delivered: Rational.ZERO, open: Rational.ZERO, last: null };
      acc.set(id, a);
    }
    return a;
  };
  const touch = (a: Acc, d: Date | undefined) => {
    if (d && (!a.last || a.last < d)) a.last = d;
  };
  for (const t of pr.items as readonly TaskInput[]) {
    const who = t.assignees ?? [];
    if (who.length === 0) continue;
    const share = Rational.of(pr.pts(t), who.length);
    for (const personId of who) {
      const a = get(personId);
      touch(a, lastByTask.get(t.id));
      if (t.status === "done") {
        a.done++;
        a.delivered = a.delivered.add(share);
      } else {
        a.assigned++;
        a.open = a.open.add(share);
        if (t.due_date && t.due_date < m.as_of) a.overdue++;
      }
    }
  }
  const out: ContributorDTO[] = ppl.map((p) => {
    const a = get(p.id);
    if (p.userId) touch(a, lastByUser.get(p.userId));
    // MATH_SPEC 17, computed by the engine from the same project input (W, window, prev(completed_date), shares).
    const l = projectLoad(pr, p.id);
    return {
      personId: p.id,
      displayName: p.displayName,
      avatarUrl: p.avatarUrl,
      isUser: p.userId !== null,
      assigned: a.assigned,
      done: a.done,
      overdue: a.overdue,
      pointsDeliveredC: a.delivered.toString(),
      pointsDelivered: fmt1(a.delivered.div(100)),
      openPointsC: a.open.toString(),
      openPoints: fmt1(a.open.div(100)),
      load: { windowDays: l.window_days, openC: l.open_c, doneC: l.done_c, days: l.days, display: l.display, text: l.text },
      lastActivity: a.last ? a.last.toISOString() : null,
    };
  });
  return out.sort((x, y) => y.assigned - x.assigned || y.done - x.done || x.displayName.localeCompare(y.displayName));
}

/* ------------------------------------------------------------------ activity feed */

export interface ActivityQuery {
  kinds?: ActivityKind[];
  /** Cursor from a previous page. */
  before?: string | null;
  limit?: number;
}

/**
 * Cursor = the last row's exact time (microseconds, UTC, as Postgres stores it) and id. A JS Date keeps
 * milliseconds only, so a cursor built from one skipped every row that shared the last row's
 * millisecond (ACTR). Only the format we issue is accepted; anything else is a validation error, never
 * a database error.
 */
const CURSOR_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const CURSOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function encodeCursor(atExact: string, id: string): string {
  return Buffer.from(`${atExact}|${id}`, "utf8").toString("base64url");
}

function decodeCursor(c: string): { at: string; id: string } {
  const parts = /^[A-Za-z0-9_-]{1,200}$/.test(c) ? Buffer.from(c, "base64url").toString("utf8").split("|") : [];
  const [at, id] = parts;
  if (parts.length !== 2 || !at || !id || !CURSOR_AT.test(at) || Number.isNaN(Date.parse(at)) || !CURSOR_ID.test(id)) {
    throw invalid("That activity page link is not valid.");
  }
  return { at, id };
}

/**
 * Project history: task events, check-ins, Notion sync runs, baselines and health changes, newest
 * first, one query per page, keyset-paginated on (time, id). Each source is filtered by the cursor,
 * sorted and cut to the page size on its own (on its (project, time) index), so a page costs
 * O(page) per source instead of sorting the project's whole history; sources the filter leaves out
 * are not queried. Authorization is the caller's (assertCanRead / the page guard); RLS also applies
 * the guest scope to every source.
 */
export async function getActivity(tx: Tx, ctx: Ctx, projectId: string, q: ActivityQuery = {}): Promise<ActivityPageDTO> {
  const kinds = new Set((q.kinds?.length ? q.kinds : ACTIVITY_KINDS).filter((k) => ACTIVITY_KINDS.includes(k)));
  const rawLimit = Number.isFinite(q.limit) ? Math.trunc(q.limit as number) : 30;
  const limit = Math.min(Math.max(rawLimit, 1), 100);
  const cur = q.before ? decodeCursor(q.before) : null;
  const ws = ctx.workspaceId;
  const n = limit + 1;
  const after = (at: SQL, id: SQL) =>
    cur ? sql`and (${at}, ${id}) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : sql``;
  const branches: SQL[] = [];
  if (kinds.has("task")) {
    branches.push(sql`(select 'task' as kind, te.id, te.occurred_at as at, te.kind::text as action, te.task_id, t.title as task_title,
             te.from_value as from_v, te.to_value as to_v, te.actor_user_id as actor_id, u.name as actor_name,
             jsonb_build_object('source', te.source) as details
      from task_events te
      join tasks t on t.workspace_id = te.workspace_id and t.id = te.task_id
      left join "user" u on u.id = te.actor_user_id
      where te.workspace_id = ${ws} and te.project_id = ${projectId} ${after(sql`te.occurred_at`, sql`te.id`)}
      order by te.occurred_at desc, te.id desc limit ${n})`);
  }
  if (kinds.has("checkin")) {
    branches.push(sql`(select 'checkin', su.id, su.created_at, 'checkin.created', null::uuid, null::text, null::jsonb, null::jsonb, su.author_user_id, u.name,
             jsonb_build_object('note', su.note, 'confidence', su.confidence, 'blockers', su.blockers,
                                'nextSteps', su.next_steps, 'progressPercent', su.progress_percent::text)
      from status_updates su left join "user" u on u.id = su.author_user_id
      where su.workspace_id = ${ws} and su.project_id = ${projectId} ${after(sql`su.created_at`, sql`su.id`)}
      order by su.created_at desc, su.id desc limit ${n})`);
  }
  if (kinds.has("sync")) {
    branches.push(sql`(select 'sync', sr.id, sr.started_at, 'sync.' || sr.status::text, null::uuid, null::text, null::jsonb, null::jsonb, null::uuid, null::text,
             jsonb_build_object('trigger', sr.trigger, 'created', sr.created, 'updated', sr.updated, 'deleted', sr.deleted,
                                'error', sr.error, 'finishedAt', sr.finished_at)
      from sync_runs sr
      join notion_connections nc on nc.workspace_id = sr.workspace_id and nc.id = sr.connection_id
      where sr.workspace_id = ${ws} and nc.project_id = ${projectId} ${after(sql`sr.started_at`, sql`sr.id`)}
      order by sr.started_at desc, sr.id desc limit ${n})`);
  }
  if (kinds.has("baseline")) {
    branches.push(sql`(select 'baseline', pb.id, pb.created_at, case when pb.version = 1 then 'baseline.frozen' else 'baseline.rebaselined' end,
             null::uuid, null::text, null::jsonb, null::jsonb, pb.created_by_user_id, u.name,
             jsonb_build_object('version', pb.version, 'reason', pb.reason, 'taskCount', pb.task_count, 'totalPoints', pb.total_points::text)
      from project_baselines pb left join "user" u on u.id = pb.created_by_user_id
      where pb.workspace_id = ${ws} and pb.project_id = ${projectId} ${after(sql`pb.created_at`, sql`pb.id`)}
      order by pb.created_at desc, pb.id desc limit ${n})`);
  }
  if (kinds.has("health")) {
    branches.push(sql`(select 'health', al.id, al.created_at, al.action, null::uuid, null::text, al.details -> 'from', al.details -> 'to', null::uuid, null::text, al.details
      from activity_log al
      where al.workspace_id = ${ws} and al.project_id = ${projectId} and al.action = 'project.health_changed' ${after(sql`al.created_at`, sql`al.id`)}
      order by al.created_at desc, al.id desc limit ${n})`);
  }
  if (branches.length === 0) return { items: [], nextCursor: null };
  const rowsRes = await tx.execute<{
    kind: ActivityKind;
    id: string;
    at: Date | string;
    at_exact: string;
    action: string;
    task_id: string | null;
    task_title: string | null;
    from_v: unknown;
    to_v: unknown;
    actor_id: string | null;
    actor_name: string | null;
    details: Record<string, unknown> | null;
  }>(sql`
    select x.*, to_char(x.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at_exact
    from (${sql.join(branches, sql` union all `)}) as x(kind, id, at, action, task_id, task_title, from_v, to_v, actor_id, actor_name, details)
    order by x.at desc, x.id desc
    limit ${n}`);
  const all = Array.from(rowsRes);
  const page = all.slice(0, limit);
  const items: ActivityItemDTO[] = page.map((r) => ({
    id: r.id,
    kind: r.kind,
    action: r.action,
    at: (r.at instanceof Date ? r.at : new Date(r.at)).toISOString(),
    actor: r.actor_id ? { userId: r.actor_id, name: r.actor_name } : null,
    task: r.task_id ? { id: r.task_id, title: r.task_title ?? "" } : null,
    from: r.from_v ?? null,
    to: r.to_v ?? null,
    details: r.details ?? null,
  }));
  const last = page[page.length - 1];
  return { items, nextCursor: all.length > limit && last ? encodeCursor(last.at_exact, last.id) : null };
}

/* ------------------------------------------------------------------ PRD coverage */

export async function getPrdCoverage(tx: Tx, ctx: Ctx, projectId: string): Promise<PrdCoverageDTO> {
  const ws = ctx.workspaceId;
  const secRows = await tx.execute<{
    id: string;
    document_id: string;
    document_title: string;
    numbering: string | null;
    heading: string;
    level: number;
    tasks: number;
    done_tasks: number;
  }>(sql`
    select s.id, s.prd_document_id as document_id, d.title as document_title, s.numbering, s.heading, s.level,
           count(t.id)::int as tasks, count(t.id) filter (where t.status = 'done')::int as done_tasks
    from prd_sections s
    join prd_documents d on d.workspace_id = s.workspace_id and d.id = s.prd_document_id
    left join tasks t on t.workspace_id = s.workspace_id and t.prd_section_id = s.id
                     and t.deleted_at is null and t.status <> 'cancelled'
    where s.workspace_id = ${ws} and d.project_id = ${projectId}
    group by s.id, d.id
    order by d.created_at, d.id, s.position, s.id`);
  const qRows = await tx.execute<{ id: string; question: string; section_id: string | null }>(sql`
    select q.id, q.question, q.prd_section_id as section_id
    from prd_questions q
    join prd_documents d on d.workspace_id = q.workspace_id and d.id = q.prd_document_id
    where q.workspace_id = ${ws} and d.project_id = ${projectId} and q.status = 'open'
    order by q.created_at, q.id`);
  const docs = new Map<string, string>();
  const sections = Array.from(secRows).map((r) => {
    docs.set(r.document_id, r.document_title);
    const tasks = Number(r.tasks);
    const done = Number(r.done_tasks);
    const v = tasks > 0 ? Rational.of(done, tasks) : null;
    return {
      id: r.id,
      documentId: r.document_id,
      numbering: r.numbering,
      heading: r.heading,
      level: r.level,
      tasks,
      doneTasks: done,
      doneness: { value: v ? v.toString() : null, text: v ? percentDisplay(v, done < tasks).text : "No tasks" },
    };
  });
  return {
    documents: [...docs].map(([id, title]) => ({ id, title })),
    sections,
    uncoveredSectionIds: sections.filter((s) => s.tasks === 0).map((s) => s.id),
    openQuestions: Array.from(qRows).map((q) => ({ id: q.id, question: q.question, sectionId: q.section_id })),
  };
}
