import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { WorkspaceSettings } from "../workspace-settings";

/* ---------------------------------------------------------------- helpers */

/** timestamptz, always. */
export const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
export const createdAt = () => tstz("created_at").notNull().defaultNow();
export const updatedAt = () => tstz("updated_at").notNull().defaultNow();

export const pk = () => uuid("id").primaryKey().default(sql`gen_random_uuid()`);

/** Every workspace table carries this; FK to workspaces(id). */
export const workspaceId = () =>
  uuid("workspace_id")
    .notNull()
    .references((): AnyPgColumn => workspaces.id, { onDelete: "cascade" });

/** unique(workspace_id, id): the target of composite FKs from other workspace tables. */
export const wsKey = (table: string, t: { workspaceId: AnyPgColumn; id: AnyPgColumn }) =>
  unique(`${table}_workspace_id_id_key`).on(t.workspaceId, t.id);

export { sql };
export type { SQL };

/* ------------------------------------------------------------------ enums */

export const membershipRole = pgEnum("membership_role", [
  "founder",
  "admin",
  "team_lead",
  "member",
  "viewer",
  "guest",
]);
export const projectRole = pgEnum("project_role", ["viewer", "editor"]);
export const inviteRole = pgEnum("invite_role", [
  "founder",
  "admin",
  "team_lead",
  "member",
  "viewer",
  "guest",
  "editor",
]);
export const projectStatus = pgEnum("project_status", [
  "planning",
  "active",
  "paused",
  "done",
  "cancelled",
]);
export const projectSource = pgEnum("project_source", ["manual", "prd", "notion"]);
export const progressMethod = pgEnum("progress_method", [
  "weighted_effort",
  "milestone_weighted",
  "task_count",
  "manual",
]);
export const milestoneStatus = pgEnum("milestone_status", [
  "upcoming",
  "active",
  "done",
  "cancelled",
]);
export const taskStatus = pgEnum("task_status", [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "cancelled",
]);
export const taskPriority = pgEnum("task_priority", ["none", "low", "medium", "high", "urgent"]);
export const taskSize = pgEnum("task_size", ["XS", "S", "M", "L", "XL"]);
export const taskEventKind = pgEnum("task_event_kind", [
  "created",
  "status_changed",
  "assignee_added",
  "assignee_removed",
  "estimate_changed",
  "size_changed",
  "due_changed",
  /** Planned start moved (migration 0017); not an engine event. */
  "start_changed",
  "milestone_changed",
  "title_changed",
  "blocked",
  "unblocked",
  "deleted",
  "restored",
]);
/** How a recurring task repeats (MATH_SPEC 21.3): every N weeks, every N months, or every N working days. */
export const recurrenceRule = pgEnum("recurrence_rule", ["weekly", "monthly", "working_days"]);
export const eventSource = pgEnum("event_source", ["manual", "notion", "prd", "system", "import"]);
export const healthStatus = pgEnum("health_status", [
  "on_track",
  "at_risk",
  "off_track",
  "unknown",
  "done",
]);
export const syncRunStatus = pgEnum("sync_run_status", [
  "running",
  "succeeded",
  "failed",
  "partial",
]);
export const syncTrigger = pgEnum("sync_trigger", ["webhook", "poll", "manual", "initial"]);
export const prdQuestionStatus = pgEnum("prd_question_status", ["open", "answered", "dismissed"]);
export const scorePeriodStatus = pgEnum("score_period_status", ["open", "frozen"]);

/* ----------------------------------------------------------- workspaces */

export const workspaces = pgTable(
  "workspaces",
  {
    id: pk(),
    name: text("name").notNull(),
    settings: jsonb("settings").$type<Partial<WorkspaceSettings>>().notNull().default(sql`'{}'::jsonb`),
    /** Last tasks.number handed out (trigger tasks_assign_number, migration 0016). */
    taskSeq: integer("task_seq").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("workspaces_created_at_idx").on(t.createdAt)],
);

/* --------------------------------------------- Better Auth (global tables)
 * Documented exception to workspace RLS: no workspace_id. `user` is the
 * brief's `users`. UUID ids: betterAuth({ advanced.database.generateId: "uuid" }). */

export const user = pgTable("user", {
  id: pk(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const session = pgTable(
  "session",
  {
    id: pk(),
    expiresAt: tstz("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: pk(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: tstz("access_token_expires_at"),
    refreshTokenExpiresAt: tstz("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("account_user_id_idx").on(t.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: pk(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);
