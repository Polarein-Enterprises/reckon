import "server-only";
import { autoSuggestDifficulty } from "./difficulty";
import { fillStartInputs } from "./start-inputs";
import { and, desc, eq, getTableColumns, inArray, lte, sql } from "drizzle-orm";
import {
  NO_DATE,
  Rational,
  SPEC_VERSION,
  computeProjectMetrics,
  type ForecastPrimary,
  type HealthLevel,
  type ProjectMetrics,
} from "@reckon/metrics";
import { withWorkspace, type Tx } from "../../db/rls";
import { activityLog, memberships, notifications, progressSnapshots, projectForecasts } from "../../db/schema";
import { log } from "../log";
import { recordMilestoneForecasts, resolveMilestoneOutcomes } from "./milestone-outcomes";
import { projectMeasuresFor } from "./project-measures";
import { buildFromRows, formatHundredths, hundredthsToNumeric, inputHash, loadProjectRows, predictionOf, type BuiltInput } from "./metrics-input";

/**
 * Forecast service: runs the engine on a project's canonical input, caches the result in
 * `project_forecasts` keyed by the input hash, writes today's `progress_snapshots` row and
 * turns health changes into a notification plus an activity entry.
 *
 * Cache: the hash covers everything the engine reads (tasks, events, milestones, baselines,
 * calendar, settings, calibration factor, as-of date) and the engine version, so an unchanged
 * project is never recomputed and a changed one always is. The dashboard uses a cheaper key
 * (as_of, projects.updated_at, workspace settings key) to avoid loading every project.
 */

/* ------------------------------------------------------------------ card summary */

/** Compact numbers for dashboard cards (stored as `project_forecasts.summary`). */
export interface ForecastSummary {
  asOf: string;
  method: ProjectMetrics["progress"]["method"];
  /** Exact progress "n/d" (null with no tasks) and its display (floor rule, MATH_SPEC 1.1). */
  progress: { value: string | null; bp: number | null; display: number | null; text: string };
  /** Planned progress today (dial tick); null when the schedule is unavailable. */
  planned: { bp: number | null; display: number | null; text: string } | null;
  points: { doneC: number; totalC: number; done: string; total: string };
  items: number;
  doneItems: number;
  unestimatedItems: number;
  manualSetDate: string | null;
  health: HealthLevel;
  healthSentence: string;
  stale: boolean;
  idleWorkingDays: number;
  forecast: ForecastHeadline;
  schedule: {
    available: boolean;
    plannedFinish: string | null;
    spiT: string | null;
    spiTDisplay: string | null;
    daysAhead: number | null;
    daysAheadText: string | null;
  };
}

/** The primary forecast as the UI states it. Dates are ISO; the UI formats them. */
export interface ForecastHeadline {
  primary: ForecastPrimary;
  /** "Trained model on simulated throughput", "Monte Carlo on throughput", "Earned-value pace", "Recent velocity", or null. */
  methodName: string | null;
  /** Lead-in before the date, e.g. "17 chances in 20 by", "At this pace, done by", "Finished". */
  label: string;
  /** The headline date: P85 for Monte Carlo, the method's date otherwise, the finish date when done. */
  date: string | null;
  /** "85%" for Monte Carlo, else null (only Monte Carlo is a calibrated range). */
  confidence: string | null;
  p50Date: string | null;
  p85Date: string | null;
  p95Date: string | null;
  /** Chance of finishing by the target, e.g. "72%", ">99%"; null without Monte Carlo or a target. */
  chanceText: string | null;
  /** True when the date is only a rough estimate and must be called one. */
  rough: boolean;
}

export const METHOD_NAMES: Record<ForecastPrimary, string | null> = {
  monte_carlo: "Monte Carlo on throughput",
  ev_pace: "Earned-value pace",
  ewma: "Recent velocity",
  none: null,
  done: null,
};

/** What set the dates of the main forecast: a trained model (MATH_SPEC 27.1, 28.2) or the simulation alone. */
export type FinishModel = Extract<ProjectMetrics["forecast"]["monte_carlo"], { available: true }>["model"];
export const FINISH_MODEL_NAMES: Record<NonNullable<FinishModel>, string> = {
  release: "Trained model on simulated throughput",
  pace: "Finish date at this pace",
  counts: "Rough estimate from the number of tasks",
};

/** Why there is no finish date, for people (MATH_SPEC 7.1, 28.2.3). */
export const noDateText = (reason: string | null): string => NO_DATE[reason ?? ""] ?? "Not enough history to forecast yet";

export function forecastHeadline(m: ProjectMetrics): ForecastHeadline {
  const fc = m.forecast;
  const mc = fc.monte_carlo.available ? fc.monte_carlo : null;
  const base = {
    primary: fc.primary,
    methodName: fc.primary === "monte_carlo" && mc?.model ? FINISH_MODEL_NAMES[mc.model] : METHOD_NAMES[fc.primary],
    p50Date: mc?.p50_date ?? null,
    p85Date: mc?.p85_date ?? null,
    p95Date: mc?.p95_date ?? null,
    chanceText: mc?.prob_by_target?.text ?? null,
  };
  switch (fc.primary) {
    case "monte_carlo":
      return {
        ...base,
        label: mc?.p85_date ? "17 chances in 20 by" : mc?.p50_date ? "May take more than 8 years" : "Not finishing within 8 years",
        date: mc?.p85_date ?? null,
        confidence: "85%",
        rough: mc?.model === "counts",
      };
    case "ev_pace": {
      const date = fc.ev_pace.available ? fc.ev_pace.date : null;
      return { ...base, label: date ? "At this pace, done by" : "Not finishing within 8 years at this pace", date, confidence: null, rough: false };
    }
    case "ewma": {
      const date = fc.ewma.available ? fc.ewma.date : null;
      return {
        ...base,
        label: date ? "Rough estimate, not enough history yet: around" : "Rough estimate: not finishing within 8 years at the recent rate",
        date,
        confidence: null,
        rough: true,
      };
    }
    case "done":
      return { ...base, label: "Finished", date: fc.finished ?? null, confidence: null, rough: false };
    case "none":
      return {
        ...base,
        label: m.progress.items === 0 ? "No tasks yet" : noDateText(fc.monte_carlo.available ? null : fc.monte_carlo.reason),
        date: null,
        confidence: null,
        rough: false,
      };
  }
}

export function summarize(m: ProjectMetrics): ForecastSummary {
  const p = m.progress;
  const s = m.schedule;
  return {
    asOf: m.as_of,
    method: p.method,
    progress: { value: p.value, bp: p.bp, display: p.display, text: p.text },
    planned: s.available ? s.planned_progress_display : null,
    points: { doneC: p.done_c, totalC: p.total_c, done: formatHundredths(p.done_c), total: formatHundredths(p.total_c) },
    items: p.items,
    doneItems: p.done_items,
    unestimatedItems: p.unestimated_items,
    manualSetDate: p.manual_set_date,
    health: m.health.level,
    healthSentence: m.explain.health.sentence,
    stale: m.stale.stale,
    idleWorkingDays: m.stale.idle_working_days,
    forecast: forecastHeadline(m),
    schedule: {
      available: s.available,
      plannedFinish: s.available ? s.planned_finish : null,
      spiT: s.available ? s.spi_t : null,
      spiTDisplay: s.available ? s.spi_t_display : null,
      daysAhead: s.available ? s.days_ahead_display : null,
      daysAheadText: s.available ? s.days_ahead_text : null,
    },
  };
}

/* ------------------------------------------------------------------ snapshot rows */

type SnapshotInsert = typeof progressSnapshots.$inferInsert;

/** Basis points -> numeric(7,4) percent text, exactly: 3636 -> "36.36". */
function bpToPercent(bp: number): string {
  return `${Math.floor(bp / 100)}.${String(bp % 100).padStart(2, "0")}`;
}

/** Exact rational -> 4-decimal text, half to even (for the legacy `spi` numeric column). */
function frac4(x: string | null): string | null {
  if (x === null) return null;
  const h = Rational.from(x).mul(10000).roundHalfEven();
  const neg = h < 0n;
  const a = neg ? -h : h;
  return `${neg ? "-" : ""}${a / 10000n}.${(a % 10000n).toString().padStart(4, "0")}`;
}

/** The `progress_snapshots` row for an engine result (MATH_SPEC 14). */
export function snapshotRow(workspaceId: string, projectId: string, m: ProjectMetrics, hash: string, prediction: "ml" | "classic"): SnapshotInsert {
  const sn = m.snapshot;
  const mc = m.forecast.monte_carlo.available ? m.forecast.monte_carlo : null;
  const s = m.schedule;
  const head = forecastHeadline(m);
  return {
    workspaceId,
    projectId,
    date: sn.as_of,
    percentDone: bpToPercent(sn.progress_bp ?? 0),
    pointsDone: hundredthsToNumeric(sn.done_c),
    pointsTotal: hundredthsToNumeric(sn.total_c),
    tasksDone: m.progress.done_items,
    tasksTotal: m.progress.items,
    plannedPercent: sn.planned_bp === null ? null : bpToPercent(sn.planned_bp),
    spi: s.available ? frac4(s.spi_t) : null,
    forecastP50: sn.p50_date,
    forecastP85: sn.p85_date,
    forecastP95: mc?.p95_date ?? null,
    health: sn.health_level,
    details: {
      finished: m.forecast.primary === "done" ? (m.forecast.finished ?? null) : null,
      headlineDate: head.date,
      evPaceDate: m.forecast.ev_pace.available ? m.forecast.ev_pace.date : null,
      ewmaDate: m.forecast.ewma.available ? m.forecast.ewma.date : null,
      pvC: s.available ? s.pv_c : null,
      evC: s.available ? s.ev_c : null,
      bacC: s.available ? s.bac_c : null,
      plannedFinish: s.available ? s.planned_finish : null,
      daysAhead: s.available ? s.days_ahead : null,
      chance: mc?.prob_by_target?.exact ?? null,
      progress: m.progress.value,
      // Which way of predicting made this row, and the trained model behind its dates. Calibration never mixes the two ways;
      // rows from before 2.0.0 have neither and count as "classic", which is what they were.
      prediction,
      finishModel: mc?.model ?? null,
      p95DaysRaw: mc?.p95_days_raw ?? null,
      p50DaysRaw: mc?.p50_days_raw ?? null,
      throughputDoneItems: m.throughput.window_done_items,
    },
    progressBp: sn.progress_bp,
    plannedBp: sn.planned_bp,
    doneC: sn.done_c,
    totalC: sn.total_c,
    p50Days: sn.p50_days,
    p85Days: sn.p85_days,
    p95Days: mc?.p95_days ?? null,
    p85DaysRaw: sn.p85_days_raw,
    forecastPrimary: sn.forecast_primary,
    calibrationFactor: sn.calibration_factor,
    spiT: s.available ? s.spi_t : null,
    stale: m.stale.stale,
    inputHash: hash,
    specVersion: SPEC_VERSION,
    computedAt: new Date(),
  };
}

const SNAPSHOT_UPDATE_COLUMNS = [
  "percent_done",
  "points_done",
  "points_total",
  "tasks_done",
  "tasks_total",
  "planned_percent",
  "spi",
  "forecast_p50",
  "forecast_p85",
  "forecast_p95",
  "health",
  "details",
  "progress_bp",
  "planned_bp",
  "done_c",
  "total_c",
  "p50_days",
  "p85_days",
  "p95_days",
  "p85_days_raw",
  "forecast_primary",
  "calibration_factor",
  "spi_t",
  "stale",
  "input_hash",
  "spec_version",
  "computed_at",
] as const;

const SNAPSHOT_SET = (() => {
  const keep = new Set<string>(SNAPSHOT_UPDATE_COLUMNS);
  return Object.fromEntries(
    Object.entries(getTableColumns(progressSnapshots))
      .filter(([, col]) => keep.has(col.name))
      .map(([key, col]) => [key, sql`excluded.${sql.identifier(col.name)}`]),
  );
})();

/** Upserts snapshot rows on (project_id, date), 200 per statement. Idempotent. */
export async function upsertSnapshots(tx: Tx, rows: SnapshotInsert[]): Promise<number> {
  for (let i = 0; i < rows.length; i += 200) {
    await tx
      .insert(progressSnapshots)
      .values(rows.slice(i, i + 200))
      .onConflictDoUpdate({ target: [progressSnapshots.projectId, progressSnapshots.date], set: SNAPSHOT_SET });
  }
  return rows.length;
}

/* ------------------------------------------------------------------ cache */

export interface MetricsResult {
  metrics: ProjectMetrics;
  summary: ForecastSummary;
  built: BuiltInput;
  hash: string;
  /** True when the engine ran in this call; false when the cached result was used. */
  computed: boolean;
  computedAt: string;
  /** `project_forecasts.measures` of the cached row (project-measures.ts checks it); null when computed now or absent. */
  storedMeasures: unknown;
}

export interface MetricsOptions {
  /** Store a freshly computed result (default true). Pass false inside read-only transactions. */
  persist?: boolean;
  /** Clock for "today" (tests, seed). */
  now?: Date;
  /** Compute as of an earlier workspace-local date (history is replayed). Never cached. */
  asOf?: string;
}

const KEEP_FORECASTS = 5;

async function storeForecast(tx: Tx, built: BuiltInput, metrics: ProjectMetrics, summary: ForecastSummary, computedAt: Date) {
  const ws = built.rows.project.workspaceId;
  const projectId = built.rows.project.id;
  await tx
    .insert(projectForecasts)
    .values({
      workspaceId: ws,
      projectId,
      inputHash: built.hash,
      computedAt,
      result: metrics,
      asOf: built.asOf,
      projectVersion: built.projectVersion,
      settingsKey: built.settingsKey,
      specVersion: SPEC_VERSION,
      summary,
    })
    .onConflictDoUpdate({
      target: [projectForecasts.workspaceId, projectForecasts.projectId, projectForecasts.inputHash],
      set: { computedAt, result: metrics, asOf: built.asOf, projectVersion: built.projectVersion, settingsKey: built.settingsKey, specVersion: SPEC_VERSION, summary },
    });
  // Keep the cache small: the newest few results per project.
  await tx.execute(sql`
    delete from project_forecasts pf
    where pf.workspace_id = ${ws} and pf.project_id = ${projectId}
      and pf.input_hash not in (
        select input_hash from project_forecasts
        where workspace_id = ${ws} and project_id = ${projectId}
        order by computed_at desc limit ${KEEP_FORECASTS})`);
}

/** Runs the engine for an already-built input. Cached by hash (today only). */
export async function metricsFor(tx: Tx, built: BuiltInput, opts: MetricsOptions = {}): Promise<MetricsResult> {
  const ws = built.rows.project.workspaceId;
  const projectId = built.rows.project.id;
  const cacheable = built.asOf === built.today;
  if (cacheable) {
    const [hit] = await tx
      .select({
        result: projectForecasts.result,
        computedAt: projectForecasts.computedAt,
        projectVersion: projectForecasts.projectVersion,
        settingsKey: projectForecasts.settingsKey,
        measures: projectForecasts.measures,
      })
      .from(projectForecasts)
      .where(and(eq(projectForecasts.workspaceId, ws), eq(projectForecasts.projectId, projectId), eq(projectForecasts.inputHash, built.hash)))
      .limit(1);
    if (hit) {
      const metrics = hit.result as ProjectMetrics;
      const summary = summarize(metrics);
      // Same numbers; refresh the dashboard's freshness key so the next dashboard load skips this project.
      if (opts.persist !== false && (hit.projectVersion?.getTime() !== built.projectVersion.getTime() || hit.settingsKey !== built.settingsKey)) {
        await tx
          .update(projectForecasts)
          .set({ projectVersion: built.projectVersion, settingsKey: built.settingsKey, asOf: built.asOf, summary })
          .where(and(eq(projectForecasts.workspaceId, ws), eq(projectForecasts.projectId, projectId), eq(projectForecasts.inputHash, built.hash)));
      }
      return { metrics, summary, built, hash: built.hash, computed: false, computedAt: hit.computedAt.toISOString(), storedMeasures: hit.measures };
    }
  }
  const metrics = computeProjectMetrics(built.input);
  const summary = summarize(metrics);
  const computedAt = new Date();
  if (cacheable && opts.persist !== false) await storeForecast(tx, built, metrics, summary, computedAt);
  return { metrics, summary, built, hash: built.hash, computed: true, computedAt: computedAt.toISOString(), storedMeasures: null };
}

/**
 * Metrics for one project: the cached result when the input hash matches, else computed inline
 * (about 15 ms for 10,000 Monte Carlo runs) and stored. Seven queries to build the input plus one
 * cache lookup.
 */
export async function getProjectMetrics(tx: Tx, projectId: string, opts: MetricsOptions = {}): Promise<MetricsResult> {
  const rows = await loadProjectRows(tx, projectId);
  const built = buildFromRows(rows, { asOf: opts.asOf, now: opts.now });
  return metricsFor(tx, built, opts);
}

/* ------------------------------------------------------------------ recompute + health alerts */

export interface RecomputeResult {
  projectId: string;
  asOf: string;
  hash: string;
  /** The engine ran (false: the input hash was already cached). */
  computed: boolean;
  /** Today's snapshot row was written or updated. */
  snapshotWritten: boolean;
  healthChange: { from: HealthLevel; to: HealthLevel } | null;
  health: HealthLevel;
  /** Milestone forecast rows stored today (MATH_SPEC 19.3 outcomes for the workspace milestone factor). */
  milestoneForecasts: number;
}

const HEALTH_WORDS: Record<HealthLevel, string> = {
  on_track: "on track",
  at_risk: "at risk",
  off_track: "off track",
  done: "done",
  unknown: "not rated yet",
};

/** Notify on a move between real levels; moves from or to "unknown" are noise. */
function isAlertable(from: HealthLevel, to: HealthLevel): boolean {
  return from !== to && from !== "unknown" && to !== "unknown";
}

async function recordHealthChange(tx: Tx, built: BuiltInput, from: HealthLevel, to: HealthLevel, sentence: string) {
  const p = built.rows.project;
  const ws = p.workspaceId;
  const date = built.asOf;
  const title = `${p.name} is now ${HEALTH_WORDS[to]}`;
  const body = `Was ${HEALTH_WORDS[from]}. ${sentence}`;
  await tx.insert(activityLog).values({
    workspaceId: ws,
    projectId: p.id,
    actorUserId: null,
    action: "project.health_changed",
    entityType: "project",
    entityId: p.id,
    details: { from, to, date, sentence },
  });
  let recipients: string[] = p.ownerUserId ? [p.ownerUserId] : [];
  if (recipients.length === 0) {
    const leads = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, ws), inArray(memberships.role, ["founder", "admin"])));
    recipients = leads.map((l) => l.userId);
  }
  if (recipients.length === 0) return;
  await tx
    .insert(notifications)
    .values(
      recipients.map((userId) => ({
        workspaceId: ws,
        userId,
        projectId: p.id,
        kind: "health_change",
        title,
        body,
        data: { projectId: p.id, from, to, date, dedupeKey: `health:${p.id}:${to}:${date}` },
      })),
    )
    .onConflictDoNothing();
}

export interface RecomputeOptions {
  now?: Date;
  /** Reuse an input built by the caller in this transaction. */
  built?: BuiltInput;
}

/** Recompute inside an existing (workspace-scoped) transaction. */
export async function recomputeProjectInTx(tx: Tx, projectId: string, opts: RecomputeOptions = {}): Promise<RecomputeResult> {
  const built = opts.built ?? buildFromRows(await loadProjectRows(tx, projectId), { now: opts.now });
  const ws = built.rows.project.workspaceId;
  const res = await metricsFor(tx, built, { now: opts.now });
  const m = res.metrics;

  const [prev] = await tx
    .select({ date: progressSnapshots.date, health: progressSnapshots.health, inputHash: progressSnapshots.inputHash, specVersion: progressSnapshots.specVersion })
    .from(progressSnapshots)
    .where(and(eq(progressSnapshots.workspaceId, ws), eq(progressSnapshots.projectId, projectId), lte(progressSnapshots.date, built.asOf)))
    .orderBy(desc(progressSnapshots.date))
    .limit(1);

  let snapshotWritten = false;
  if (!(prev && prev.date === built.asOf && prev.inputHash === built.hash)) {
    await upsertSnapshots(tx, [snapshotRow(ws, projectId, m, built.hash, predictionOf(built.input))]);
    snapshotWritten = true;
  }

  // Warm the project measures cache (19-20) and record milestone forecasts and outcomes for the milestone factor.
  let milestoneRows = 0;
  if (built.asOf === built.today) {
    const { measures } = await projectMeasuresFor(tx, built, m, res.storedMeasures, { persist: true });
    milestoneRows = await recordMilestoneForecasts(tx, built, measures.milestones);
    await resolveMilestoneOutcomes(tx, built);
  }

  let healthChange: RecomputeResult["healthChange"] = null;
  const to = m.health.level;
  // A level read by another version of the rules is not news about the project.
  if (prev && prev.specVersion === SPEC_VERSION && isAlertable(prev.health, to)) {
    healthChange = { from: prev.health, to };
    await recordHealthChange(tx, built, prev.health, to, m.explain.health.sentence);
  }
  return { projectId, asOf: built.asOf, hash: built.hash, computed: res.computed, snapshotWritten, healthChange, health: to, milestoneForecasts: milestoneRows };
}

/**
 * The `project.recompute` job: build the input, run (or reuse) the engine, cache the result,
 * upsert today's snapshot, alert on a health change. Runs as the system (no user) in the
 * project's workspace. Idempotent.
 */
export async function recomputeProject(projectId: string, workspaceId: string, opts: { now?: Date } = {}): Promise<RecomputeResult> {
  const started = Date.now();
  const r = await withWorkspace({ workspaceId, userId: null }, (tx) => recomputeProjectInTx(tx, projectId, opts));
  log.debug("project recomputed", { projectId, workspaceId, computed: r.computed, health: r.health, durationMs: Date.now() - started });
  // The AI step (MATH_SPEC 27.2.5): read the tasks captured at their start. Same rule: it never fails the recompute.
  try {
    await fillStartInputs(workspaceId, projectId);
  } catch (err) {
    log.warn("start inputs failed", { projectId, workspaceId, err });
  }
  // Owner: "it does everything by itself". Rate any unrated work after each change (idempotent, never
  // overwrites a lead's rating, writes no task event so it cannot re-trigger a recompute). A failure here
  // must not fail the recompute.
  try {
    await autoSuggestDifficulty(workspaceId, projectId);
  } catch (err) {
    log.warn("auto difficulty suggestion failed", { projectId, workspaceId, err });
  }
  return r;
}

/** Hash of a replayed input (re-exported for backfill). */
export { inputHash };
