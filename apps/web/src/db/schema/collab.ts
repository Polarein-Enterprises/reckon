import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, pk, tstz, updatedAt, user, workspaceId, wsKey } from "./base";
import { projects } from "./projects";
import { tasks } from "./tasks";
import { people } from "./workspace";

export const TASK_REQUEST_KINDS = ["blocker", "request", "note"] as const;
export type TaskRequestKind = (typeof TASK_REQUEST_KINDS)[number];
export const TASK_REQUEST_STATUSES = ["open", "resolved", "withdrawn"] as const;
export type TaskRequestStatus = (typeof TASK_REQUEST_STATUSES)[number];

/**
 * E9 (migration 0017): a blocker, request or note raised on a project or one of its tasks. `body` says what is blocked
 * and what the tagged people must do. An open blocker on a task keeps the task blocked (tasks.blocked_reason, with the
 * blocked / unblocked task events); resolving the last one unblocks it. Replies are `comments` with request_id.
 */
export const taskRequests = pgTable(
  "task_requests",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id"),
    kind: text("kind").$type<TaskRequestKind>().notNull().default("request"),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    status: text("status").$type<TaskRequestStatus>().notNull().default("open"),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => user.id, { onDelete: "set null" }),
    resolvedAt: tstz("resolved_at"),
    resolutionNote: text("resolution_note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("task_requests", t),
    foreignKey({
      name: "task_requests_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_requests_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    check("task_requests_kind_check", sql`${t.kind} in ('blocker', 'request', 'note')`),
    check("task_requests_status_check", sql`${t.status} in ('open', 'resolved', 'withdrawn')`),
    check("task_requests_title_check", sql`char_length(btrim(${t.title})) between 1 and 200`),
    check("task_requests_body_check", sql`char_length(${t.body}) <= 5000`),
    check("task_requests_closed_check", sql`(${t.status} = 'open') = (${t.resolvedAt} is null)`),
    index("task_requests_project_time_idx").on(t.workspaceId, t.projectId, t.createdAt),
    index("task_requests_task_idx").on(t.workspaceId, t.taskId, t.status),
  ],
);

/** People tagged (@) on a request or in one of its replies. project_id is the request's, for guest scoping. */
export const taskRequestMentions = pgTable(
  "task_request_mentions",
  {
    workspaceId: workspaceId(),
    projectId: uuid("project_id").notNull(),
    requestId: uuid("request_id").notNull(),
    personId: uuid("person_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "task_request_mentions_pk", columns: [t.workspaceId, t.requestId, t.personId] }),
    foreignKey({
      name: "task_request_mentions_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_request_mentions_request_fk",
      columns: [t.workspaceId, t.requestId],
      foreignColumns: [taskRequests.workspaceId, taskRequests.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_request_mentions_person_fk",
      columns: [t.workspaceId, t.personId],
      foreignColumns: [people.workspaceId, people.id],
    }).onDelete("cascade"),
    index("task_request_mentions_person_idx").on(t.workspaceId, t.personId),
  ],
);

/** Unguessable token is shown once; only its SHA-256 hash is stored. */
export const shareLinks = pgTable(
  "share_links",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    label: text("label"),
    tokenHash: text("token_hash").notNull().unique(),
    hideNames: boolean("hide_names").notNull().default(false),
    hideTaskDetails: boolean("hide_task_details").notNull().default(false),
    /** Dial + milestones only. */
    dialOnly: boolean("dial_only").notNull().default(false),
    passwordHash: text("password_hash"),
    expiresAt: tstz("expires_at"),
    viewCount: integer("view_count").notNull().default(0),
    lastViewedAt: tstz("last_viewed_at"),
    revokedAt: tstz("revoked_at"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("share_links", t),
    foreignKey({
      name: "share_links_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    index("share_links_project_idx").on(t.workspaceId, t.projectId),
  ],
);

export const comments = pgTable(
  "comments",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id"),
    /** A reply in a blocker/request thread (migration 0017). */
    requestId: uuid("request_id"),
    authorUserId: uuid("author_user_id").references(() => user.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    /** Person ids mentioned with @ (validated as members of the project). */
    mentions: jsonb("mentions").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
    editedAt: tstz("edited_at"),
    deletedAt: tstz("deleted_at"),
  },
  (t) => [
    wsKey("comments", t),
    foreignKey({
      name: "comments_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "comments_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    index("comments_project_time_idx").on(t.workspaceId, t.projectId, t.createdAt),
    index("comments_task_idx").on(t.workspaceId, t.taskId),
    foreignKey({
      name: "comments_request_fk",
      columns: [t.workspaceId, t.requestId],
      foreignColumns: [taskRequests.workspaceId, taskRequests.id],
    }).onDelete("cascade"),
    index("comments_request_idx").on(t.workspaceId, t.requestId, t.createdAt),
  ],
);

/** Append-only audit trail (the app role has no UPDATE/DELETE). */
export const activityLog = pgTable(
  "activity_log",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id"),
    actorUserId: uuid("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id"),
    details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("activity_log", t),
    foreignKey({
      name: "activity_log_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    index("activity_log_project_time_idx").on(t.workspaceId, t.projectId, t.createdAt),
    index("activity_log_workspace_time_idx").on(t.workspaceId, t.createdAt),
  ],
);

export const alertRules = pgTable(
  "alert_rules",
  {
    workspaceId: workspaceId(),
    id: pk(),
    /** Null = all projects. */
    projectId: uuid("project_id"),
    /** health_change | stale | due_soon */
    kind: text("kind").notNull().default("health_change"),
    /** in_app | email | slack */
    channel: text("channel").notNull().default("in_app"),
    config: jsonb("config").notNull().default(sql`'{}'::jsonb`),
    enabled: boolean("enabled").notNull().default(true),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("alert_rules", t),
    foreignKey({
      name: "alert_rules_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    workspaceId: workspaceId(),
    id: pk(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: uuid("project_id"),
    /** Who caused it; null for system notifications (health change). Migration 0017. */
    actorUserId: uuid("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    taskId: uuid("task_id"),
    requestId: uuid("request_id"),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    data: jsonb("data").notNull().default(sql`'{}'::jsonb`),
    readAt: tstz("read_at"),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("notifications", t),
    foreignKey({
      name: "notifications_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "notifications_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "notifications_request_fk",
      columns: [t.workspaceId, t.requestId],
      foreignColumns: [taskRequests.workspaceId, taskRequests.id],
    }).onDelete("cascade"),
    index("notifications_user_unread_idx").on(t.workspaceId, t.userId, t.readAt),
    index("notifications_user_time_idx").on(t.workspaceId, t.userId, t.createdAt),
    /** One notification per dedupe key (e.g. health change per project, level and day). Migration 0005. */
    uniqueIndex("notifications_dedupe_key")
      .on(t.workspaceId, t.userId, sql`(${t.data} ->> 'dedupeKey')`)
      .where(sql`${t.data} ? 'dedupeKey'`),
  ],
);
