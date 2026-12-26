import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  healthStatus,
  inviteRole,
  milestoneStatus,
  pk,
  progressMethod,
  projectRole,
  projectSource,
  projectStatus,
  tstz,
  updatedAt,
  user,
  workspaceId,
  wsKey,
} from "./base";

export const projects = pgTable(
  "projects",
  {
    workspaceId: workspaceId(),
    id: pk(),
    name: text("name").notNull(),
    description: text("description"),
    ownerUserId: uuid("owner_user_id").references(() => user.id, { onDelete: "set null" }),
    status: projectStatus("status").notNull().default("active"),
    startDate: date("start_date", { mode: "string" }),
    targetDate: date("target_date", { mode: "string" }),
    source: projectSource("source").notNull().default("manual"),
    progressMethod: progressMethod("progress_method").notNull().default("weighted_effort"),
    /** Percent set by the latest manual status update when progress_method = manual. */
    manualPercent: numeric("manual_percent", { precision: 5, scale: 2 }),
    manualPercentSetAt: tstz("manual_percent_set_at"),
    colour: text("colour"),
    icon: text("icon"),
    /** Project-level overrides of workspace settings (thresholds, working days...). */
    settings: jsonb("settings").notNull().default(sql`'{}'::jsonb`),
    archivedAt: tstz("archived_at"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("projects", t),
    index("projects_workspace_status_idx").on(t.workspaceId, t.status),
    index("projects_workspace_archived_idx").on(t.workspaceId, t.archivedAt),
  ],
);

export const projectMembers = pgTable(
  "project_members",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: projectRole("role").notNull().default("viewer"),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("project_members", t),
    foreignKey({
      name: "project_members_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    unique("project_members_project_user_key").on(t.projectId, t.userId),
    index("project_members_user_idx").on(t.userId),
  ],
);

/** Frozen plan snapshots. Re-baselining needs a reason; history is kept (version increments). */
export const projectBaselines = pgTable(
  "project_baselines",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    version: integer("version").notNull(),
    reason: text("reason"),
    plannedStart: date("planned_start", { mode: "string" }),
    plannedEnd: date("planned_end", { mode: "string" }),
    totalPoints: numeric("total_points", { precision: 12, scale: 2 }).notNull().default("0"),
    taskCount: integer("task_count").notNull().default(0),
    /** { tasks: [{ taskId, points, dueDate, milestoneId }], milestones: [{ id, dueDate, weight }] } */
    scope: jsonb("scope").notNull().default(sql`'{}'::jsonb`),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("project_baselines", t),
    foreignKey({
      name: "project_baselines_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    unique("project_baselines_project_version_key").on(t.projectId, t.version),
    check("project_baselines_reason_check", sql`${t.version} = 1 or ${t.reason} is not null`),
  ],
);

export const milestones = pgTable(
  "milestones",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    dueDate: date("due_date", { mode: "string" }),
    weight: numeric("weight", { precision: 8, scale: 2 }).notNull().default("1"),
    position: integer("position").notNull().default(0),
    status: milestoneStatus("status").notNull().default("upcoming"),
    completedAt: tstz("completed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("milestones", t),
    foreignKey({
      name: "milestones_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    index("milestones_project_position_idx").on(t.projectId, t.position),
  ],
);

/** One row per project per day. */
export const progressSnapshots = pgTable(
  "progress_snapshots",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    percentDone: numeric("percent_done", { precision: 7, scale: 4 }).notNull(),
    pointsDone: numeric("points_done", { precision: 12, scale: 2 }).notNull(),
    pointsTotal: numeric("points_total", { precision: 12, scale: 2 }).notNull(),
    tasksDone: integer("tasks_done").notNull().default(0),
    tasksTotal: integer("tasks_total").notNull().default(0),
    plannedPercent: numeric("planned_percent", { precision: 7, scale: 4 }),
    spi: numeric("spi", { precision: 8, scale: 4 }),
    forecastP50: date("forecast_p50", { mode: "string" }),
    forecastP85: date("forecast_p85", { mode: "string" }),
    forecastP95: date("forecast_p95", { mode: "string" }),
    health: healthStatus("health").notNull().default("unknown"),
    details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    /* MATH_SPEC section 14 fields (migration 0005). percent_done stays 0 when progress is null; progress_bp is null then. */
    progressBp: integer("progress_bp"),
    plannedBp: integer("planned_bp"),
    doneC: bigint("done_c", { mode: "number" }).notNull().default(0),
    totalC: bigint("total_c", { mode: "number" }).notNull().default(0),
    p50Days: integer("p50_days"),
    p85Days: integer("p85_days"),
    p95Days: integer("p95_days"),
    p85DaysRaw: integer("p85_days_raw"),
    /** monte_carlo | ev_pace | ewma | none | done */
    forecastPrimary: text("forecast_primary").notNull().default("none"),
    /** Exact rational "n/d" applied to Monte Carlo durations (null when Monte Carlo did not run). */
    calibrationFactor: text("calibration_factor"),
    /** Exact SPI(t) "n/d"; `spi` holds it rounded to 4 decimals for SQL convenience. */
    spiT: text("spi_t"),
    stale: boolean("stale").notNull().default(false),
    inputHash: text("input_hash"),
    /** MATH_SPEC version the row was computed under (SPEC_VERSION of @reckon/metrics). */
    specVersion: text("spec_version"),
    computedAt: tstz("computed_at").notNull().defaultNow(),
  },
  (t) => [
    wsKey("progress_snapshots", t),
    foreignKey({
      name: "progress_snapshots_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    unique("progress_snapshots_project_date_key").on(t.projectId, t.date),
  ],
);

export const statusUpdates = pgTable(
  "status_updates",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    authorUserId: uuid("author_user_id").references(() => user.id, { onDelete: "set null" }),
    /** Set only for manual-method projects. */
    progressPercent: numeric("progress_percent", { precision: 5, scale: 2 }),
    note: text("note"),
    confidence: smallint("confidence"),
    blockers: text("blockers"),
    nextSteps: text("next_steps"),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("status_updates", t),
    foreignKey({
      name: "status_updates_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    check("status_updates_confidence_check", sql`${t.confidence} is null or ${t.confidence} between 1 and 5`),
    index("status_updates_project_time_idx").on(t.projectId, t.createdAt),
  ],
);

/** Forecast cache, keyed per project version (hash of the inputs that drive the forecast). */
export const projectForecasts = pgTable(
  "project_forecasts",
  {
    workspaceId: workspaceId(),
    projectId: uuid("project_id").notNull(),
    inputHash: text("input_hash").notNull(),
    computedAt: tstz("computed_at").notNull().defaultNow(),
    result: jsonb("result").notNull(),
    /** as_of of the computation (workspace-local date). */
    asOf: date("as_of", { mode: "string" }),
    /** projects.updated_at when computed: the dashboard's cheap freshness check. */
    projectVersion: tstz("project_version"),
    /** Hash of workspace calendar, settings and calibration factor when computed. */
    settingsKey: text("settings_key"),
    /** MATH_SPEC version of the engine that produced `result`. */
    specVersion: text("spec_version"),
    /** Compact card numbers for the dashboard (the full report is in `result`). */
    summary: jsonb("summary").notNull().default(sql`'{}'::jsonb`),
    /**
     * Heavy project measures of MATH_SPEC 19-20 that depend on this input only (per-milestone Monte Carlo, critical
     * path, predictability, change points, concentration), same key as `result`. Null until first computed
     * (migration 0014); filled by the recompute job and by any request that may write.
     */
    measures: jsonb("measures"),
  },
  (t) => [
    primaryKey({ name: "project_forecasts_pk", columns: [t.workspaceId, t.projectId, t.inputHash] }),
    index("project_forecasts_project_time_idx").on(t.workspaceId, t.projectId, t.computedAt),
    foreignKey({
      name: "project_forecasts_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Milestone forecast outcomes (MATH_SPEC 19.3 and 7.6): one row per milestone per day with its P85 forecast (raw and
 * corrected), and the actual completion once the milestone's work items are all done. The nightly calibration fits the
 * workspace's own milestone factor from these rows, as 7.6 does for projects (migration 0014).
 */
export const milestoneForecasts = pgTable(
  "milestone_forecasts",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    milestoneId: uuid("milestone_id").notNull(),
    /** Workspace-local date the forecast was made (the project's as_of). */
    madeOn: date("made_on", { mode: "string" }).notNull(),
    /** Milestone due date when the forecast was made. */
    dueDate: date("due_date", { mode: "string" }),
    /** Working days from made_on, before the milestone factor (null: beyond the horizon, or a trained model gave the dates, 28.3). */
    p85DaysRaw: integer("p85_days_raw"),
    p85Days: integer("p85_days"),
    p85Date: date("p85_date", { mode: "string" }),
    /** Milestone factor "n/d" the corrected P85 used. */
    factor: text("factor").notNull(),
    inputHash: text("input_hash").notNull(),
    specVersion: text("spec_version").notNull(),
    /** Last completion among the milestone's work items, once none is open; null while open. */
    actualFinish: date("actual_finish", { mode: "string" }),
    /** Working days from made_on to actual_finish. */
    actualDays: integer("actual_days"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("milestone_forecasts", t),
    foreignKey({
      name: "milestone_forecasts_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "milestone_forecasts_milestone_fk",
      columns: [t.workspaceId, t.milestoneId],
      foreignColumns: [milestones.workspaceId, milestones.id],
    }).onDelete("cascade"),
    unique("milestone_forecasts_milestone_day_key").on(t.milestoneId, t.madeOn),
    index("milestone_forecasts_project_day_idx").on(t.workspaceId, t.projectId, t.madeOn),
  ],
);

/** Powers the "what changed since your last visit" banner. */
export const projectVisits = pgTable(
  "project_visits",
  {
    workspaceId: workspaceId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "project_visits_pk", columns: [t.workspaceId, t.userId, t.projectId] }),
    foreignKey({
      name: "project_visits_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    workspaceId: workspaceId(),
    id: pk(),
    email: text("email").notNull(),
    /** Null = workspace-level invite. */
    projectId: uuid("project_id"),
    role: inviteRole("role").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    invitedByUserId: uuid("invited_by_user_id").references(() => user.id, { onDelete: "set null" }),
    expiresAt: tstz("expires_at").notNull(),
    acceptedAt: tstz("accepted_at"),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("invitations", t),
    foreignKey({
      name: "invitations_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    index("invitations_email_idx").on(t.workspaceId, t.email),
  ],
);
