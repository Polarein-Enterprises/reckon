import { sql } from "drizzle-orm";
import {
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
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  eventSource,
  pk,
  recurrenceRule,
  taskEventKind,
  taskPriority,
  taskSize,
  taskStatus,
  tstz,
  updatedAt,
  user,
  workspaceId,
  wsKey,
} from "./base";
import { milestones, projects } from "./projects";
import { people } from "./workspace";
import { prdSections } from "./prd";

/** Six-factor difficulty rubric (MATH_SPEC 25), each an integer 1-5. Validated by reckon_difficulty_valid() (migration 0016). */
export interface TaskDifficulty {
  scope: number;
  novelty: number;
  skill: number;
  iteration: number;
  coordination: number;
  risk: number;
}
export const DIFFICULTY_FACTORS = ["scope", "novelty", "skill", "iteration", "coordination", "risk"] as const;
export const AI_LEVERAGE = ["none", "partial", "heavy"] as const;
export type AiLeverage = (typeof AI_LEVERAGE)[number];
export const DIFFICULTY_SOURCES = ["ai", "rule", "lead"] as const;
export type DifficultySource = (typeof DIFFICULTY_SOURCES)[number];
/** E8 tracker fields (migration 0017). */
export const DELIVERY_PHASES = ["pre", "during", "post"] as const;
export type DeliveryPhase = (typeof DELIVERY_PHASES)[number];
export const TASK_ORIGINS = ["manual", "meeting", "promote", "git"] as const;
export type TaskOrigin = (typeof TASK_ORIGINS)[number];

/** The short task key shown to people and matched in branch names, PR titles and commits: `RK-<tasks.number>`. */
export const TASK_KEY_PREFIX = "RK";
export const taskKey = (number: number) => `${TASK_KEY_PREFIX}-${number}`;

/**
 * Workspace-defined kinds of work (MATH_SPEC 21.1). Every workspace starts with the defaults of DEFAULT_TASK_CATEGORIES
 * (a trigger on workspaces, migration 0015); founders and admins rename, reorder, add and archive them. Rows are never
 * deleted while a task points at one: archive instead. The engine gets the category id, so renaming changes no number.
 */
export const taskCategories = pgTable(
  "task_categories",
  {
    workspaceId: workspaceId(),
    id: pk(),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    /** Archived categories stay on the tasks that have them but are not offered for new ones. */
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("task_categories", t),
    uniqueIndex("task_categories_name_key").on(t.workspaceId, sql`lower(${t.name})`),
    check("task_categories_name_check", sql`char_length(btrim(${t.name})) between 1 and 60`),
    index("task_categories_position_idx").on(t.workspaceId, t.position),
  ],
);

/**
 * A recurring task (MATH_SPEC 21.3): each occurrence is its own task row with `tasks.recurrence_id` set. The next
 * occurrence (due `next_due`) is created when the open one is finished, or by the daily job one period ahead of its
 * due date, copying the latest occurrence. `anchor_date` is the first due date; monthly rules keep its day of month.
 */
export const taskRecurrences = pgTable(
  "task_recurrences",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    rule: recurrenceRule("rule").notNull(),
    /** Every N weeks, months or working days. */
    everyN: integer("every_n").notNull().default(1),
    anchorDate: date("anchor_date", { mode: "string" }).notNull(),
    /** Due date of the next occurrence not created yet. */
    nextDue: date("next_due", { mode: "string" }).notNull(),
    active: boolean("active").notNull().default(true),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("task_recurrences", t),
    foreignKey({
      name: "task_recurrences_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    check("task_recurrences_every_check", sql`${t.everyN} between 1 and 365`),
    index("task_recurrences_project_idx").on(t.workspaceId, t.projectId),
    index("task_recurrences_due_idx").on(t.workspaceId, t.active, t.nextDue),
  ],
);

/**
 * A task is blocked when blocked_reason is not null (not a status).
 * Cancelled tasks are out of scope for progress. Soft delete via deleted_at (a
 * `deleted` task_event is written); history is never hard-deleted by the app.
 */
export const tasks = pgTable(
  "tasks",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    milestoneId: uuid("milestone_id"),
    parentId: uuid("parent_id"),
    title: text("title").notNull(),
    description: text("description"),
    status: taskStatus("status").notNull().default("todo"),
    priority: taskPriority("priority").notNull().default("none"),
    size: taskSize("size"),
    estimatePoints: numeric("estimate_points", { precision: 10, scale: 2 }),
    /** Estimate in hours (MATH_SPEC 21.2): the effort basis only when no task of the project has points or a size. */
    estimateHours: numeric("estimate_hours", { precision: 8, scale: 2 }),
    /** Kind of work (task_categories); null = no category. */
    categoryId: uuid("category_id"),
    /** Occurrence of a recurring task (task_recurrences). */
    recurrenceId: uuid("recurrence_id"),
    position: integer("position").notNull().default(0),
    startDate: date("start_date", { mode: "string" }),
    dueDate: date("due_date", { mode: "string" }),
    startedAt: tstz("started_at"),
    completedAt: tstz("completed_at"),
    blockedReason: text("blocked_reason"),
    /** How many times the task left `done` after being completed (scoring: quality). */
    reopenCount: integer("reopen_count").notNull().default(0),
    externalId: text("external_id"),
    externalSource: text("external_source"),
    prdSectionId: uuid("prd_section_id"),
    /** Verbatim PRD passage this task cites; checked by string match against the section. */
    prdQuote: text("prd_quote"),
    /**
     * Per-workspace sequence number, assigned by the tasks_assign_number trigger on insert (the 0 default is always
     * replaced). The key is taskKey(number), e.g. RK-123.
     */
    number: integer("number").notNull().default(0),
    /** Slice 13 contract: six-factor rubric; null = not rated. */
    difficulty: jsonb("difficulty").$type<TaskDifficulty>(),
    aiLeverage: text("ai_leverage").$type<AiLeverage>(),
    /** Who set `difficulty`. Only "lead" counts in scores unless the workspace trusts suggestions. */
    difficultySource: text("difficulty_source").$type<DifficultySource>(),
    difficultySetBy: uuid("difficulty_set_by").references(() => user.id, { onDelete: "set null" }),
    difficultySetAt: tstz("difficulty_set_at"),
    /** DR1: why the suggester rated each factor (factor -> one sentence, at most 240 characters); null = none kept. */
    difficultyReasons: jsonb("difficulty_reasons").$type<Partial<Record<keyof TaskDifficulty, string>>>(),
    /** Observed revision rounds (manual, Notion number property, or derived); null = unknown. */
    revisions: integer("revisions"),
    /*
     * E8 tracker parity (migration 0017), all optional. Planned start / end are start_date / due_date; actual
     * completion is completed_at; the rework count is `revisions`.
     */
    reviewerPersonId: uuid("reviewer_person_id"),
    /** Who last added an assignee (set from the actor's person, manual changes only). */
    assignedByPersonId: uuid("assigned_by_person_id"),
    /** The reviewer confirmed `revisions` (a confirmed 0 differs from unknown). */
    reworkConfirmed: boolean("rework_confirmed").notNull().default(false),
    reworkReason: text("rework_reason"),
    deliveryPhase: text("delivery_phase").$type<DeliveryPhase>(),
    module: text("module"),
    featureId: text("feature_id"),
    outputUrl: text("output_url"),
    sourceUrl: text("source_url"),
    origin: text("origin").$type<TaskOrigin>(),
    uatCriteria: text("uat_criteria"),
    evidenceNotes: text("evidence_notes"),
    sprint: text("sprint"),
    /** Reported progress 0-100. Informational: never read by any score or forecast. */
    progressPct: integer("progress_pct"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: tstz("deleted_at"),
  },
  (t) => [
    wsKey("tasks", t),
    foreignKey({
      name: "tasks_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "tasks_milestone_fk",
      columns: [t.workspaceId, t.milestoneId],
      foreignColumns: [milestones.workspaceId, milestones.id],
    }),
    foreignKey({
      name: "tasks_parent_fk",
      columns: [t.workspaceId, t.parentId],
      foreignColumns: [t.workspaceId, t.id],
    }),
    foreignKey({
      name: "tasks_prd_section_fk",
      columns: [t.workspaceId, t.prdSectionId],
      foreignColumns: [prdSections.workspaceId, prdSections.id],
    }),
    foreignKey({
      name: "tasks_category_fk",
      columns: [t.workspaceId, t.categoryId],
      foreignColumns: [taskCategories.workspaceId, taskCategories.id],
    }),
    foreignKey({
      name: "tasks_recurrence_fk",
      columns: [t.workspaceId, t.recurrenceId],
      foreignColumns: [taskRecurrences.workspaceId, taskRecurrences.id],
    }),
    check("tasks_estimate_check", sql`${t.estimatePoints} is null or ${t.estimatePoints} >= 0`),
    check("tasks_estimate_hours_check", sql`${t.estimateHours} is null or (${t.estimateHours} >= 0 and ${t.estimateHours} <= 10000)`),
    check("tasks_difficulty_check", sql`${t.difficulty} is null or public.reckon_difficulty_valid(${t.difficulty})`),
    check("tasks_difficulty_reasons_check", sql`${t.difficultyReasons} is null or public.reckon_difficulty_reasons_valid(${t.difficultyReasons})`),
    check("tasks_difficulty_source_check", sql`${t.difficultySource} is null or ${t.difficultySource} in ('ai', 'rule', 'lead')`),
    check("tasks_difficulty_has_source_check", sql`${t.difficulty} is null or ${t.difficultySource} is not null`),
    check("tasks_ai_leverage_check", sql`${t.aiLeverage} is null or ${t.aiLeverage} in ('none', 'partial', 'heavy')`),
    check("tasks_revisions_check", sql`${t.revisions} is null or ${t.revisions} >= 0`),
    foreignKey({
      name: "tasks_reviewer_fk",
      columns: [t.workspaceId, t.reviewerPersonId],
      foreignColumns: [people.workspaceId, people.id],
    }),
    foreignKey({
      name: "tasks_assigned_by_fk",
      columns: [t.workspaceId, t.assignedByPersonId],
      foreignColumns: [people.workspaceId, people.id],
    }),
    check("tasks_delivery_phase_check", sql`${t.deliveryPhase} is null or ${t.deliveryPhase} in ('pre', 'during', 'post')`),
    check("tasks_origin_check", sql`${t.origin} is null or ${t.origin} in ('manual', 'meeting', 'promote', 'git')`),
    check("tasks_output_url_check", sql`${t.outputUrl} is null or (${t.outputUrl} ~* '^https?://' and char_length(${t.outputUrl}) <= 2000)`),
    check("tasks_source_url_check", sql`${t.sourceUrl} is null or (${t.sourceUrl} ~* '^https?://' and char_length(${t.sourceUrl}) <= 2000)`),
    check("tasks_progress_pct_check", sql`${t.progressPct} is null or ${t.progressPct} between 0 and 100`),
    uniqueIndex("tasks_number_key").on(t.workspaceId, t.number),
    index("tasks_category_idx").on(t.workspaceId, t.categoryId),
    index("tasks_recurrence_idx").on(t.workspaceId, t.recurrenceId),
    index("tasks_project_status_idx").on(t.workspaceId, t.projectId, t.status),
    index("tasks_milestone_idx").on(t.workspaceId, t.milestoneId),
    index("tasks_parent_idx").on(t.workspaceId, t.parentId),
    index("tasks_project_due_idx").on(t.workspaceId, t.projectId, t.dueDate),
    uniqueIndex("tasks_external_key")
      .on(t.workspaceId, t.projectId, t.externalSource, t.externalId)
      .where(sql`${t.externalId} is not null`),
  ],
);

export const taskAssignees = pgTable(
  "task_assignees",
  {
    workspaceId: workspaceId(),
    taskId: uuid("task_id").notNull(),
    personId: uuid("person_id").notNull(),
    assignedAt: tstz("assigned_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "task_assignees_pk", columns: [t.workspaceId, t.taskId, t.personId] }),
    foreignKey({
      name: "task_assignees_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_assignees_person_fk",
      columns: [t.workspaceId, t.personId],
      foreignColumns: [people.workspaceId, people.id],
    }).onDelete("cascade"),
    index("task_assignees_person_idx").on(t.workspaceId, t.personId),
  ],
);

export const taskDependencies = pgTable(
  "task_dependencies",
  {
    workspaceId: workspaceId(),
    taskId: uuid("task_id").notNull(),
    dependsOnTaskId: uuid("depends_on_task_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: "task_dependencies_pk",
      columns: [t.workspaceId, t.taskId, t.dependsOnTaskId],
    }),
    foreignKey({
      name: "task_dependencies_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_dependencies_depends_on_fk",
      columns: [t.workspaceId, t.dependsOnTaskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    check("task_dependencies_no_self_check", sql`${t.taskId} <> ${t.dependsOnTaskId}`),
    index("task_dependencies_depends_on_idx").on(t.workspaceId, t.dependsOnTaskId),
  ],
);

/** Append-only (the app role has no UPDATE/DELETE). Drives throughput, cycle time, burn-up, scoring. */
export const taskEvents = pgTable(
  "task_events",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id").notNull(),
    kind: taskEventKind("kind").notNull(),
    fromValue: jsonb("from_value"),
    toValue: jsonb("to_value"),
    actorUserId: uuid("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    source: eventSource("source").notNull().default("manual"),
    occurredAt: tstz("occurred_at").notNull().defaultNow(),
    /** Why a lead moved the planned start / end (due_changed, start_changed). Migration 0017. */
    reason: text("reason"),
  },
  (t) => [
    wsKey("task_events", t),
    foreignKey({
      name: "task_events_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_events_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    index("task_events_project_time_idx").on(t.workspaceId, t.projectId, t.occurredAt),
    index("task_events_task_time_idx").on(t.workspaceId, t.taskId, t.occurredAt),
  ],
);
