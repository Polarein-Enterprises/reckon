import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  METRICS_VERSION,
  Rational,
  SPEC_VERSION,
  medianHalfEven,
  projectAsOf,
  type BaselineInput,
  type MilestoneInput,
  type ProgressMethod,
  type ProjectInput,
  type ProjectSettings,
  type StatusUpdateInput,
  type TaskEvent,
  type TaskInput,
} from "@reckon/metrics";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import {
  milestones,
  projectBaselines,
  projects,
  statusUpdates,
  taskDependencies,
  workspaceCalibration,
  workspaceHolidays,
  workspaces,
} from "../../db/schema";
import { resolveWorkspaceSettings, type WorkspaceSettings } from "../../db/workspace-settings";
import { notFound } from "../result";

/**
 * Builds the canonical engine input (`reckon.project.v1`, MATH_SPEC 2.2) for one project from
 * the database, in eight queries whatever the project size (project + workspace, tasks with
 * assignees, task events, milestones, baselines, holidays, status updates, task dependencies).
 *
 * Conversion rules (each one is a decision the engine cannot make):
 * - Points: `numeric(10,2)` arrives as a decimal string and becomes integer hundredths by string
 *   arithmetic (`decimalToHundredths`), never through a float. Estimate events carry JSON numbers;
 *   they are read as text (`#>> '{}'`) and converted the same way.
 * - Dates: every instant becomes a local date in the workspace time zone (settings.timezone,
 *   default UTC). The engine never converts time zones.
 * - Status: the app's `backlog` is the engine's `todo` (both are "open"); "blocked" is a reason
 *   on the task, not a status. Its history reaches the engine as `blocked` / `unblocked` events
 *   (`{type, from, to}` with the previous and new reason, MATH_SPEC 21.0), which only the flow
 *   measures of 22-23 read; older engine sections ignore event types they do not know.
 * - People: every person id is the `people.id` (MATH_SPEC 21.0, one id space): assignees, the event
 *   `actor_id` (the acting user's person in this workspace; null when the user has none) and
 *   `project.owner_id` (the owner's person, omitted when there is none).
 * - Any kind of work (MATH_SPEC 21): `category` is the task's category id (renaming a category
 *   changes no number), `estimate_hours_c` the hours estimate in hundredths, `recurrence_id` the
 *   recurrence. Each is set only when the task has it, so a project without them hashes as before.
 * - Soft-deleted tasks are not in the current input. For history (`inputAsOf`) a task is present
 *   on the days before its `deleted` event and again after a `restored` event.
 * - Subtasks are passed with `parent_id`; the engine credits parents from them (MATH_SPEC 3.1).
 * - Baselines: every version is loaded; the one in force on `as_of` is used. Unestimated baseline
 *   tasks are imputed with the median of the baseline's estimated top-level tasks (half to even),
 *   or 1 point each when none is estimated, so baseline `points_c` is never null (MATH_SPEC 2.2).
 * - Milestone weights (`numeric(8,2)`) are passed in hundredths: the milestone method is a ratio
 *   of weighted sums, so scaling every weight by 100 is exact and keeps fractional weights.
 *   Cancelled milestones get weight 0 (left out of the weighting).
 * - Manual percent: the engine takes a whole percent; the integer part of the stored decimal is
 *   passed (the engine truncates too).
 * - Settings: workspace working weekdays, holidays and health thresholds; project overrides in
 *   `projects.settings` (`healthThresholds`, `staleDays`, `scopeMode`); the workspace conformal
 *   factor from `workspace_calibration` once it exists (else the engine default 9/8), and the
 *   workspace milestone factor the same way (else the engine default of MATH_SPEC 19.3).
 * - Dependencies (MATH_SPEC 20.3): every `task_dependencies` row whose task is in the project, as
 *   `dependencies` (omitted when there are none, so the hash of a project without any is
 *   unchanged). The engine ignores edges that do not join two open work items.
 * - Seed: the engine seeds Monte Carlo with `"{project.id}|{as_of}|mc"`; `project.id` is the
 *   database UUID, so a forecast is reproducible from the database.
 */

/* ------------------------------------------------------------------ pure helpers */

/**
 * Exact decimal string -> integer hundredths. "3.00" -> 300, "2.5" -> 250, "-1.25" -> -125.
 * More than two decimals are rounded half to even (MATH_SPEC 1). Throws on anything else.
 */
export function decimalToHundredths(s: string): number {
  const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?\s*$/.exec(s);
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) throw new RangeError(`not a decimal: ${JSON.stringify(s)}`);
  const neg = m[1] === "-";
  const intPart = m[2] === "" ? "0" : m[2];
  const frac = m[3] ?? "";
  let c = BigInt(intPart) * 100n + BigInt((frac + "00").slice(0, 2));
  const rest = frac.slice(2);
  if (/[1-9]/.test(rest)) {
    const first = rest.charCodeAt(0) - 48;
    const tail = /[1-9]/.test(rest.slice(1));
    if (first > 5 || (first === 5 && tail) || (first === 5 && !tail && c % 2n === 1n)) c += 1n;
  }
  const n = Number(neg ? -c : c);
  if (!Number.isSafeInteger(n)) throw new RangeError(`decimal out of range: ${s}`);
  return n === 0 ? 0 : n;
}

/** Nullable variant for numeric columns and JSON text. Non-numeric text -> null. */
export function optHundredths(s: string | number | null | undefined): number | null {
  if (s === null || s === undefined) return null;
  const text = typeof s === "number" ? String(s) : s;
  if (text.trim() === "") return null;
  try {
    return decimalToHundredths(text);
  } catch {
    return null;
  }
}

/** Integer hundredths -> shortest exact decimal text: 250 -> "2.5", 300 -> "3", 1 -> "0.01". */
export function formatHundredths(c: number): string {
  const sign = c < 0 ? "-" : "";
  const a = Math.abs(c);
  const whole = Math.floor(a / 100);
  const part = a % 100;
  if (part === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(part).padStart(2, "0").replace(/0$/, "")}`;
}

/** Integer hundredths -> fixed two-decimal text for numeric(…,2) columns: 250 -> "2.50". */
export function hundredthsToNumeric(c: number): string {
  const sign = c < 0 ? "-" : "";
  const a = Math.abs(c);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** A valid IANA zone name, else "UTC". */
export function safeTimeZone(tz: string | null | undefined): string {
  const name = tz && tz.trim() ? tz.trim() : "UTC";
  if (formatters.has(name)) return name;
  try {
    formatters.set(name, new Intl.DateTimeFormat("en-CA", { timeZone: name, year: "numeric", month: "2-digit", day: "2-digit" }));
    return name;
  } catch {
    return "UTC";
  }
}

/** Local calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function localDate(at: Date, tz: string): string {
  const zone = safeTimeZone(tz);
  const f = formatters.get(zone) as Intl.DateTimeFormat;
  const parts = f.formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Local wall-clock hour (0-23) of an instant in a time zone. */
export function localHour(at: Date, tz: string): number {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: safeTimeZone(tz), hour: "2-digit", hourCycle: "h23" }).format(at);
  return Number(h);
}

/** JSON with object keys sorted, so equal inputs hash equally whatever the key order. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonicalJson(x))).join(",")}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Hash of the canonical input plus the engine version: equal hash, equal output. */
export function inputHash(input: ProjectInput): string {
  return sha256(canonicalJson({ engine: METRICS_VERSION, spec: SPEC_VERSION, input }));
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A decimal JS number (from jsonb settings) as an exact rational string, or the fallback. */
function decimalSetting(x: number | undefined, fallback: string, scaleDown = 1): string {
  if (x === undefined || !Number.isFinite(x)) return fallback;
  const text = String(x);
  if (!/^-?\d+(\.\d+)?$/.test(text)) return fallback;
  return Rational.from(text).div(scaleDown).toString();
}

const METHOD: Record<string, ProgressMethod> = {
  weighted_effort: "effort",
  milestone_weighted: "milestone",
  task_count: "count",
  manual: "manual",
};

const engineStatus = (s: string | null | undefined): string | null => (s == null ? null : s === "backlog" ? "todo" : s);

/** Project-level overrides stored in `projects.settings`. Unknown keys are ignored. */
export const projectSettingsSchema = z
  .object({
    demo: z.boolean().optional(),
    staleDays: z.number().int().min(1).max(365).optional(),
    scopeMode: z.enum(["none", "recent"]).optional(),
    healthThresholds: z
      .object({ onTrackSpi: z.number().optional(), atRiskSpi: z.number().optional(), atRiskOverrunPct: z.number().optional() })
      .partial()
      .optional(),
  })
  .loose();
export type ProjectLevelSettings = z.infer<typeof projectSettingsSchema>;

/* ------------------------------------------------------------------ database rows */

export interface ProjectRow {
  id: string;
  workspaceId: string;
  name: string;
  status: "planning" | "active" | "paused" | "done" | "cancelled";
  startDate: string | null;
  targetDate: string | null;
  progressMethod: string;
  ownerUserId: string | null;
  /** The owner's person in this workspace (MATH_SPEC 21.0 `project.owner_id`); null without one. */
  ownerPersonId?: string | null;
  settings: ProjectLevelSettings;
  isDemo: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TaskRowLite {
  id: string;
  parentId: string | null;
  milestoneId: string | null;
  title: string;
  status: string;
  priority: string;
  size: "XS" | "S" | "M" | "L" | "XL" | null;
  estimatePoints: string | null;
  startDate: string | null;
  dueDate: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
  blockedReason: string | null;
  prdSectionId: string | null;
  assignees: string[];
  /** Section 21 fields; absent on rows built before them (treated as null). */
  categoryId?: string | null;
  estimateHours?: string | null;
  recurrenceId?: string | null;
}

export interface EventRowLite {
  id: string;
  taskId: string;
  kind: string;
  fromText: string | null;
  toText: string | null;
  fromPerson: string | null;
  toPerson: string | null;
  actorUserId: string | null;
  /** The acting user's person (`people.user_id`); null when the user has none. */
  actorPersonId?: string | null;
  actorRole: string | null;
  occurredAt: Date;
}

export interface MilestoneRowLite {
  id: string;
  name: string;
  dueDate: string | null;
  weight: string;
  position: number;
  status: string;
}

export interface BaselineRowLite {
  id: string;
  version: number;
  reason: string | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  scope: unknown;
  createdAt: Date;
}

export interface StatusUpdateRowLite {
  id: string;
  authorUserId: string | null;
  progressPercent: string | null;
  createdAt: Date;
}

export interface DependencyRowLite {
  taskId: string;
  dependsOnTaskId: string;
}

export interface ProjectRows {
  project: ProjectRow;
  workspace: {
    settings: WorkspaceSettings;
    timezone: string;
    calibrationFactor: string | null;
    calibrationForecasts: number;
    /** Workspace milestone factor (MATH_SPEC 19.3); null = the engine default. */
    milestoneFactor?: string | null;
    milestoneForecasts?: number;
  };
  tasks: TaskRowLite[];
  events: EventRowLite[];
  milestones: MilestoneRowLite[];
  baselines: BaselineRowLite[];
  holidays: string[];
  statusUpdates: StatusUpdateRowLite[];
  /** Edges whose task is in this project, sorted (task, depends on). Absent = none. */
  dependencies?: DependencyRowLite[];
}

/** One project's raw rows in eight queries (no per-task queries). Not found -> ServiceError. */
export async function loadProjectRows(tx: Tx, projectId: string): Promise<ProjectRows> {
  const [p] = await tx
    .select({
      project: projects,
      wsSettings: workspaces.settings,
      factor: workspaceCalibration.factor,
      calForecasts: workspaceCalibration.forecasts,
      msFactor: workspaceCalibration.milestoneFactor,
      msForecasts: workspaceCalibration.milestoneForecasts,
      ownerPersonId: sql<string | null>`(select pe.id from people pe where pe.workspace_id = ${projects.workspaceId} and pe.user_id = ${projects.ownerUserId})`,
    })
    .from(projects)
    .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
    .leftJoin(workspaceCalibration, eq(workspaceCalibration.workspaceId, projects.workspaceId))
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!p) throw notFound("Project");
  const ws = p.project.workspaceId;

  const taskRows = await tx.execute<{
    id: string;
    parent_id: string | null;
    milestone_id: string | null;
    title: string;
    status: string;
    priority: string;
    size: TaskRowLite["size"];
    estimate_points: string | null;
    start_date: string | null;
    due_date: string | null;
    started_at: Date | string | null;
    completed_at: Date | string | null;
    created_at: Date | string;
    deleted_at: Date | string | null;
    blocked_reason: string | null;
    prd_section_id: string | null;
    assignees: string[] | null;
    category_id: string | null;
    estimate_hours: string | null;
    recurrence_id: string | null;
  }>(sql`
    select t.id, t.parent_id, t.milestone_id, t.title, t.status::text as status, t.priority::text as priority,
           t.size::text as size, t.estimate_points::text as estimate_points, t.start_date::text as start_date,
           t.due_date::text as due_date, t.started_at, t.completed_at, t.created_at, t.deleted_at, t.blocked_reason,
           t.prd_section_id, t.category_id, t.estimate_hours::text as estimate_hours, t.recurrence_id,
           coalesce((select array_agg(ta.person_id::text order by ta.person_id)
                     from task_assignees ta where ta.workspace_id = t.workspace_id and ta.task_id = t.id), '{}') as assignees
    from tasks t
    where t.workspace_id = ${ws} and t.project_id = ${projectId}
    order by t.created_at, t.id`);

  const eventRows = await tx.execute<{
    id: string;
    task_id: string;
    kind: string;
    from_text: string | null;
    to_text: string | null;
    from_person: string | null;
    to_person: string | null;
    actor_user_id: string | null;
    actor_person_id: string | null;
    actor_role: string | null;
    occurred_at: Date | string;
  }>(sql`
    select te.id, te.task_id, te.kind::text as kind,
           te.from_value #>> '{}' as from_text, te.to_value #>> '{}' as to_text,
           case when jsonb_typeof(te.from_value) = 'object' then te.from_value ->> 'personId' end as from_person,
           case when jsonb_typeof(te.to_value) = 'object' then te.to_value ->> 'personId' end as to_person,
           te.actor_user_id, pe.id as actor_person_id,
           -- A Phase 2 project lead acting on their own project counts as a lead (the engine's lead rule reads
           -- actor_role and the owner only), so their baseline moves count for timeliness (MATH_SPEC 11, 25.7).
           case when m.role::text not in ('founder', 'admin', 'team_lead')
                 and exists (select 1 from project_leads pl
                             where pl.workspace_id = te.workspace_id and pl.project_id = te.project_id and pl.user_id = te.actor_user_id)
                then 'team_lead' else m.role::text end as actor_role,
           te.occurred_at
    from task_events te
    left join memberships m on m.workspace_id = te.workspace_id and m.user_id = te.actor_user_id
    left join people pe on pe.workspace_id = te.workspace_id and pe.user_id = te.actor_user_id
    where te.workspace_id = ${ws} and te.project_id = ${projectId}
    order by te.occurred_at, te.id`);

  const ms = await tx
    .select({
      id: milestones.id,
      name: milestones.name,
      dueDate: milestones.dueDate,
      weight: milestones.weight,
      position: milestones.position,
      status: milestones.status,
    })
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ws), eq(milestones.projectId, projectId)))
    .orderBy(asc(milestones.position), asc(milestones.createdAt), asc(milestones.id));

  const bl = await tx
    .select({
      id: projectBaselines.id,
      version: projectBaselines.version,
      reason: projectBaselines.reason,
      plannedStart: projectBaselines.plannedStart,
      plannedEnd: projectBaselines.plannedEnd,
      scope: projectBaselines.scope,
      createdAt: projectBaselines.createdAt,
    })
    .from(projectBaselines)
    .where(and(eq(projectBaselines.workspaceId, ws), eq(projectBaselines.projectId, projectId)))
    .orderBy(asc(projectBaselines.version));

  const hol = await tx
    .select({ date: workspaceHolidays.date })
    .from(workspaceHolidays)
    .where(eq(workspaceHolidays.workspaceId, ws))
    .orderBy(asc(workspaceHolidays.date));

  const su = await tx
    .select({
      id: statusUpdates.id,
      authorUserId: statusUpdates.authorUserId,
      progressPercent: statusUpdates.progressPercent,
      createdAt: statusUpdates.createdAt,
    })
    .from(statusUpdates)
    .where(and(eq(statusUpdates.workspaceId, ws), eq(statusUpdates.projectId, projectId)))
    .orderBy(asc(statusUpdates.createdAt), asc(statusUpdates.id));

  const deps = await tx
    .select({ taskId: taskDependencies.taskId, dependsOnTaskId: taskDependencies.dependsOnTaskId })
    .from(taskDependencies)
    .where(
      and(
        eq(taskDependencies.workspaceId, ws),
        sql`${taskDependencies.taskId} in (select id from tasks where workspace_id = ${ws} and project_id = ${projectId})`,
      ),
    )
    .orderBy(asc(taskDependencies.taskId), asc(taskDependencies.dependsOnTaskId));

  const settings = resolveWorkspaceSettings(p.wsSettings);
  const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));
  const optDate = (v: Date | string | null): Date | null => (v == null ? null : toDate(v));
  const parsedSettings = projectSettingsSchema.safeParse(p.project.settings ?? {});
  return {
    project: {
      id: p.project.id,
      workspaceId: ws,
      name: p.project.name,
      status: p.project.status,
      startDate: p.project.startDate,
      targetDate: p.project.targetDate,
      progressMethod: p.project.progressMethod,
      ownerUserId: p.project.ownerUserId,
      ownerPersonId: p.ownerPersonId ?? null,
      settings: parsedSettings.success ? parsedSettings.data : {},
      isDemo: (p.project.settings as { demo?: unknown } | null)?.demo === true,
      archivedAt: p.project.archivedAt,
      createdAt: p.project.createdAt,
      updatedAt: p.project.updatedAt,
    },
    workspace: {
      settings,
      timezone: safeTimeZone(settings.timezone),
      calibrationFactor: p.factor ?? null,
      calibrationForecasts: p.calForecasts ?? 0,
      milestoneFactor: p.msFactor ?? null,
      milestoneForecasts: p.msForecasts ?? 0,
    },
    tasks: Array.from(taskRows).map((r) => ({
      id: r.id,
      parentId: r.parent_id,
      milestoneId: r.milestone_id,
      title: r.title,
      status: r.status,
      priority: r.priority,
      size: r.size,
      estimatePoints: r.estimate_points,
      startDate: r.start_date,
      dueDate: r.due_date,
      startedAt: optDate(r.started_at),
      completedAt: optDate(r.completed_at),
      createdAt: toDate(r.created_at),
      deletedAt: optDate(r.deleted_at),
      blockedReason: r.blocked_reason,
      prdSectionId: r.prd_section_id,
      assignees: r.assignees ?? [],
      categoryId: r.category_id,
      estimateHours: r.estimate_hours,
      recurrenceId: r.recurrence_id,
    })),
    events: Array.from(eventRows).map((r) => ({
      id: r.id,
      taskId: r.task_id,
      kind: r.kind,
      fromText: r.from_text,
      toText: r.to_text,
      fromPerson: r.from_person,
      toPerson: r.to_person,
      actorUserId: r.actor_user_id,
      actorPersonId: r.actor_person_id,
      actorRole: r.actor_role,
      occurredAt: toDate(r.occurred_at),
    })),
    milestones: ms,
    baselines: bl,
    holidays: hol.map((h) => h.date),
    statusUpdates: su,
    dependencies: deps,
  };
}

/* ------------------------------------------------------------------ rows -> canonical input */

export interface BuiltInput {
  /** The canonical input as of `asOf` (state replayed to the end of that local day). */
  input: ProjectInput;
  /** sha256 of the canonical input (+ engine version). */
  hash: string;
  asOf: string;
  /** Workspace-local today when built. */
  today: string;
  timezone: string;
  /** Hash of workspace calendar, thresholds and calibration factor (dashboard freshness key). */
  settingsKey: string;
  /** projects.updated_at when built. */
  projectVersion: Date;
  /** Where the conformal factor came from. */
  calibration: { factor: string; source: "default" | "workspace"; forecasts: number };
  /** Where the milestone factor (MATH_SPEC 19.3) came from; `factor` null = the engine default. */
  milestoneCalibration: { factor: string | null; source: "default" | "workspace"; forecasts: number };
  /** Everything needed to replay any earlier day. */
  history: ProjectHistory;
  rows: ProjectRows;
}

export interface ProjectHistory {
  /** Current state of every task, soft-deleted ones included. */
  base: ProjectInput;
  baselines: BaselineInput[];
  /** Task id -> ordered [local date, present after that day's change] toggles from delete/restore. */
  presence: Map<string, { date: string; present: boolean }[]>;
  /** First day worth replaying (project start, else earliest task). */
  firstDay: string;
}

interface BaselineScopeJson {
  tasks?: { taskId: string; points: string | number | null; dueDate: string | null; milestoneId: string | null }[];
  milestones?: { id: string; dueDate: string | null; weight?: string }[];
}

/** How an engine input asks for its predictions (MATH_SPEC 28). */
export const predictionOf = (input: ProjectInput): "ml" | "classic" => (input.settings?.mc?.prediction === "classic" ? "classic" : "ml");

export const DEFAULT_CALIBRATION_FACTOR = "9/8";

/** Workspace-level settings that change every project's numbers. */
export function workspaceSettingsKey(ws: ProjectRows["workspace"], holidays: readonly string[]): string {
  return sha256(
    canonicalJson({
      weekdays: [...ws.settings.workingWeekdays].sort(),
      holidays,
      tz: ws.timezone,
      health: ws.settings.healthThresholds,
      stale: ws.settings.staleDays,
      factor: ws.calibrationFactor,
      ...(ws.settings.mlPredictions ? {} : { predictions: "classic" }),
      // Only when set, so keys stored before migration 0014 stay valid for workspaces without one.
      ...(ws.milestoneFactor ? { milestoneFactor: ws.milestoneFactor } : {}),
    }),
  ).slice(0, 32);
}

function engineSettings(rows: ProjectRows): ProjectSettings {
  const ws = rows.workspace.settings;
  const ov = rows.project.settings;
  const th = { ...ws.healthThresholds, ...(ov.healthThresholds ?? {}) };
  const out: ProjectSettings = {
    health: {
      spi_on_track: decimalSetting(th.onTrackSpi, "19/20"),
      spi_at_risk: decimalSetting(th.atRiskSpi, "17/20"),
      p85_overrun_at_risk: decimalSetting(th.atRiskOverrunPct, "1/10", 100),
    },
    stale_days: ov.staleDays ?? ws.staleDays,
    // Always spelled out: the input hash (and so every cached forecast) then differs between the two ways of predicting.
    mc: { prediction: ws.mlPredictions ? "ml" : "classic" },
  };
  if (rows.workspace.calibrationFactor) out.mc = { ...out.mc, calibration_factor: rows.workspace.calibrationFactor };
  if (rows.workspace.milestoneFactor) out.mc = { ...out.mc, milestone_factor: rows.workspace.milestoneFactor };
  if (ov.scopeMode) out.mc = { ...out.mc, scope_mode: ov.scopeMode };
  return out;
}

/** Baselines with median-imputed points (MATH_SPEC 2.2). `topLevel` = ids of current top-level tasks. */
export function toBaselineInputs(rows: ProjectRows, tz: string, topLevel: ReadonlySet<string>): BaselineInput[] {
  return rows.baselines.map((b) => {
    const scope = (b.scope ?? {}) as BaselineScopeJson;
    const tasks = scope.tasks ?? [];
    const est: number[] = [];
    for (const t of tasks) {
      const c = optHundredths(t.points);
      if (c !== null && topLevel.has(t.taskId)) est.push(c);
    }
    const imputed = est.length > 0 ? medianHalfEven(est) : 100;
    const unit = est.length === 0;
    return {
      id: b.id,
      created_date: localDate(b.createdAt, tz),
      start_date: b.plannedStart,
      target_date: b.plannedEnd,
      milestones: (scope.milestones ?? []).map((m) => ({ id: m.id, due_date: m.dueDate ?? null })),
      tasks: tasks.map((t) => {
        const c = optHundredths(t.points);
        return {
          task_id: t.taskId,
          points_c: unit ? 100 : (c ?? imputed),
          due_date: t.dueDate ?? null,
          milestone_id: t.milestoneId ?? null,
        };
      }),
    };
  });
}

function toEvents(rows: ProjectRows, tz: string): TaskEvent[] {
  const out: TaskEvent[] = [];
  for (const e of rows.events) {
    const base = {
      task_id: e.taskId,
      at: e.occurredAt.toISOString(),
      date: localDate(e.occurredAt, tz),
      // Person id space (MATH_SPEC 21.0), like assignees: reviews and cleared blockers match people (23.2).
      actor_id: e.actorPersonId ?? null,
      actor_role: e.actorRole,
    };
    switch (e.kind) {
      case "status_changed":
        out.push({ ...base, type: "status", from: engineStatus(e.fromText), to: engineStatus(e.toText) });
        break;
      case "due_changed":
        out.push({
          ...base,
          type: "due_date",
          from: e.fromText && ISO_DATE.test(e.fromText) ? e.fromText : null,
          to: e.toText && ISO_DATE.test(e.toText) ? e.toText : null,
        });
        break;
      case "estimate_changed":
        out.push({ ...base, type: "estimate", from: optHundredths(e.fromText), to: optHundredths(e.toText) });
        break;
      case "assignee_added":
        if (e.toPerson) out.push({ ...base, type: "assignee", from: null, to: e.toPerson });
        break;
      case "assignee_removed":
        if (e.fromPerson) out.push({ ...base, type: "assignee", from: e.fromPerson, to: null });
        break;
      case "blocked":
      case "unblocked":
        // Start / end of a blocked interval (MATH_SPEC 21.0): from = the previous reason, to = the new one (null when unblocked).
        out.push({ ...base, type: e.kind, from: e.fromText, to: e.toText });
        break;
      default:
        break; // created, title, size, milestone, deleted, restored: not engine events
    }
  }
  return out;
}

function toTasks(rows: ProjectRows, tz: string): TaskInput[] {
  return rows.tasks.map((t) => {
    const status = engineStatus(t.status) as string;
    const done = status === "done";
    return {
      id: t.id,
      parent_id: t.parentId,
      milestone_id: t.milestoneId,
      status,
      points_c: optHundredths(t.estimatePoints),
      size: t.size,
      created_at: t.createdAt.toISOString(),
      created_date: localDate(t.createdAt, tz),
      started_at: t.startedAt ? t.startedAt.toISOString() : null,
      started_date: t.startedAt ? localDate(t.startedAt, tz) : null,
      completed_at: done && t.completedAt ? t.completedAt.toISOString() : null,
      completed_date: done && t.completedAt ? localDate(t.completedAt, tz) : null,
      due_date: t.dueDate,
      assignees: [...t.assignees],
      title: t.title,
      ...sectionTwentyOne(t),
    };
  });
}

/** MATH_SPEC 21.0 task fields, each only when set (so a task without them hashes exactly as before). */
export function sectionTwentyOne(t: Pick<TaskRowLite, "categoryId" | "estimateHours" | "recurrenceId">): Pick<TaskInput, "category" | "estimate_hours_c" | "recurrence_id"> {
  const out: Pick<TaskInput, "category" | "estimate_hours_c" | "recurrence_id"> = {};
  if (t.categoryId) out.category = t.categoryId;
  const h = optHundredths(t.estimateHours ?? null);
  if (h !== null) out.estimate_hours_c = h;
  if (t.recurrenceId) out.recurrence_id = t.recurrenceId;
  return out;
}

function toMilestones(rows: ProjectRows): MilestoneInput[] {
  return rows.milestones.map((m) => ({
    id: m.id,
    name: m.name,
    due_date: m.dueDate,
    // Hundredths: exact for numeric(8,2), and the milestone method is invariant to a common scale.
    weight: m.status === "cancelled" ? 0 : (optHundredths(m.weight) ?? 100),
    status: m.status,
    order: m.position,
  }));
}

function toStatusUpdates(rows: ProjectRows, tz: string): StatusUpdateInput[] {
  return rows.statusUpdates.map((u) => {
    const pct = u.progressPercent == null ? null : Math.trunc(decimalToHundredths(u.progressPercent) / 100);
    return {
      date: localDate(u.createdAt, tz),
      at: u.createdAt.toISOString(),
      progress_pct: pct,
      ...(u.authorUserId ? { author_id: u.authorUserId } : {}),
    };
  });
}

function presenceOf(rows: ProjectRows, tz: string): Map<string, { date: string; present: boolean }[]> {
  const m = new Map<string, { date: string; present: boolean }[]>();
  for (const e of rows.events) {
    if (e.kind !== "deleted" && e.kind !== "restored") continue;
    const list = m.get(e.taskId) ?? [];
    list.push({ date: localDate(e.occurredAt, tz), present: e.kind === "restored" });
    m.set(e.taskId, list);
  }
  for (const t of rows.tasks) {
    if (t.deletedAt && !m.has(t.id)) m.set(t.id, [{ date: localDate(t.deletedAt, tz), present: false }]);
  }
  return m;
}

/** True when the task existed (not soft-deleted) at the end of `date`. */
function presentOn(h: ProjectHistory, taskId: string, date: string): boolean {
  const toggles = h.presence.get(taskId);
  if (!toggles) return true;
  let present = true;
  for (const t of toggles) if (t.date <= date) present = t.present;
  return present;
}

/** The canonical input as of the end of local day `date` (replayed from the event log). */
export function inputAsOf(h: ProjectHistory, date: string): ProjectInput {
  const tasks = (h.base.tasks ?? []).filter((t) => presentOn(h, t.id, date));
  const ids = new Set(tasks.map((t) => t.id));
  const input: ProjectInput = {
    ...h.base,
    tasks,
    events: (h.base.events ?? []).filter((e) => ids.has(e.task_id)),
  };
  return projectAsOf(input, date, { baselines: h.baselines });
}

export interface BuildOptions {
  /** Workspace-local date to compute as of; default today in the workspace time zone. */
  asOf?: string;
  /** Clock for "today" (tests). */
  now?: Date;
}

/** Pure: rows -> canonical input, history and hashes. */
export function buildFromRows(rows: ProjectRows, opts: BuildOptions = {}): BuiltInput {
  const tz = rows.workspace.timezone;
  const today = localDate(opts.now ?? new Date(), tz);
  const asOf = opts.asOf ?? today;
  const tasks = toTasks(rows, tz);
  const topLevel = new Set(rows.tasks.filter((t) => t.parentId === null).map((t) => t.id));
  const baselines = toBaselineInputs(rows, tz, topLevel);
  let firstDay = rows.project.startDate ?? asOf;
  for (const t of tasks) if (t.created_date && t.created_date < firstDay) firstDay = t.created_date;
  const base: ProjectInput = {
    schema: "reckon.project.v1",
    as_of: asOf,
    project: {
      id: rows.project.id,
      ...(rows.project.ownerPersonId ? { owner_id: rows.project.ownerPersonId } : {}),
      start_date: rows.project.startDate,
      target_date: rows.project.targetDate,
      progress_method: METHOD[rows.project.progressMethod] ?? "effort",
    },
    calendar: { working_weekdays: [...rows.workspace.settings.workingWeekdays].sort((a, b) => a - b), holidays: [...rows.holidays] },
    settings: engineSettings(rows),
    milestones: toMilestones(rows),
    tasks,
    events: toEvents(rows, tz),
    status_updates: toStatusUpdates(rows, tz),
    baseline: baselines.length ? (baselines[baselines.length - 1] as BaselineInput) : null,
    ...(rows.dependencies?.length
      ? { dependencies: rows.dependencies.map((d) => ({ task_id: d.taskId, depends_on_task_id: d.dependsOnTaskId })) }
      : {}),
  };
  const history: ProjectHistory = { base, baselines, presence: presenceOf(rows, tz), firstDay };
  const input = inputAsOf(history, asOf);
  return {
    input,
    hash: inputHash(input),
    asOf,
    today,
    timezone: tz,
    settingsKey: workspaceSettingsKey(rows.workspace, rows.holidays),
    projectVersion: rows.project.updatedAt,
    calibration: rows.workspace.calibrationFactor
      ? { factor: rows.workspace.calibrationFactor, source: "workspace", forecasts: rows.workspace.calibrationForecasts }
      : { factor: DEFAULT_CALIBRATION_FACTOR, source: "default", forecasts: 0 },
    milestoneCalibration: rows.workspace.milestoneFactor
      ? { factor: rows.workspace.milestoneFactor, source: "workspace", forecasts: rows.workspace.milestoneForecasts ?? 0 }
      : { factor: null, source: "default", forecasts: 0 },
    history,
    rows,
  };
}

/** `reckon.project.v1` input for a project from the database, as of `asOf` (default: today, workspace-local). */
export async function buildProjectInput(tx: Tx, projectId: string, asOf?: string, opts: Omit<BuildOptions, "asOf"> = {}): Promise<BuiltInput> {
  const rows = await loadProjectRows(tx, projectId);
  return buildFromRows(rows, { ...opts, asOf });
}
