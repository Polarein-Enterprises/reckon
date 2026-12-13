import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  pk,
  syncRunStatus,
  syncTrigger,
  tstz,
  updatedAt,
  user,
  workspaceId,
  wsKey,
} from "./base";
import { projects } from "./projects";
import { tasks } from "./tasks";

/** Provider credentials. Tokens are AES-256-GCM ciphertext (see server/crypto.ts) and never selected into API responses. */
export const integrations = pgTable(
  "integrations",
  {
    workspaceId: workspaceId(),
    id: pk(),
    /** notion | slack | ... */
    provider: text("provider").notNull(),
    /** internal_token | oauth */
    authType: text("auth_type").notNull().default("internal_token"),
    displayName: text("display_name"),
    externalWorkspaceId: text("external_workspace_id"),
    encryptedAccessToken: text("encrypted_access_token"),
    encryptedRefreshToken: text("encrypted_refresh_token"),
    config: jsonb("config").notNull().default(sql`'{}'::jsonb`),
    status: text("status").notNull().default("active"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [wsKey("integrations", t), index("integrations_provider_idx").on(t.workspaceId, t.provider)],
);

export const notionConnections = pgTable(
  "notion_connections",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    integrationId: uuid("integration_id").notNull(),
    sourceUrl: text("source_url").notNull(),
    databaseId: text("database_id"),
    /** API 2025-09-03+: rows live in data sources. */
    dataSourceId: text("data_source_id").notNull(),
    /** Property mapping (status, assignee, due, points, milestone, priority). */
    propertyMapping: jsonb("property_mapping").notNull().default(sql`'{}'::jsonb`),
    /** Notion status option → Reckon task status. */
    statusMapping: jsonb("status_mapping").notNull().default(sql`'{}'::jsonb`),
    writeBack: boolean("write_back").notNull().default(false),
    lastSyncedAt: tstz("last_synced_at"),
    lastError: text("last_error"),
    syncCursor: text("sync_cursor"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("notion_connections", t),
    foreignKey({
      name: "notion_connections_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "notion_connections_integration_fk",
      columns: [t.workspaceId, t.integrationId],
      foreignColumns: [integrations.workspaceId, integrations.id],
    }),
    unique("notion_connections_project_source_key").on(t.projectId, t.dataSourceId),
    index("notion_connections_data_source_idx").on(t.dataSourceId),
  ],
);

/** Links an external page/row to a local task (idempotent upserts). */
export const syncMappings = pgTable(
  "sync_mappings",
  {
    workspaceId: workspaceId(),
    id: pk(),
    connectionId: uuid("connection_id").notNull(),
    taskId: uuid("task_id").notNull(),
    externalId: text("external_id").notNull(),
    /** Hash of the last synced payload to skip no-op writes. */
    externalHash: text("external_hash"),
    externalEditedAt: tstz("external_edited_at"),
    /**
     * The Notion page the row's mapped parent relation points at (NPAR). Kept so a parent that is
     * imported after its child (a later batch or a later webhook) is still linked when it arrives.
     */
    externalParentId: text("external_parent_id"),
    lastSyncedAt: tstz("last_synced_at").notNull().defaultNow(),
  },
  (t) => [
    wsKey("sync_mappings", t),
    foreignKey({
      name: "sync_mappings_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [notionConnections.workspaceId, notionConnections.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "sync_mappings_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    unique("sync_mappings_connection_external_key").on(t.connectionId, t.externalId),
    unique("sync_mappings_connection_task_key").on(t.connectionId, t.taskId),
  ],
);

export const syncRuns = pgTable(
  "sync_runs",
  {
    workspaceId: workspaceId(),
    id: pk(),
    connectionId: uuid("connection_id").notNull(),
    trigger: syncTrigger("trigger").notNull(),
    status: syncRunStatus("status").notNull().default("running"),
    startedAt: tstz("started_at").notNull().defaultNow(),
    finishedAt: tstz("finished_at"),
    created: integer("created").notNull().default(0),
    updated: integer("updated").notNull().default(0),
    deleted: integer("deleted").notNull().default(0),
    error: text("error"),
    details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
  },
  (t) => [
    wsKey("sync_runs", t),
    foreignKey({
      name: "sync_runs_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [notionConnections.workspaceId, notionConnections.id],
    }).onDelete("cascade"),
    index("sync_runs_connection_time_idx").on(t.connectionId, t.startedAt),
  ],
);

/**
 * Webhook deliveries received for a connection. Deduped by Notion's event id; rows with
 * processed_at null are the queue of pages still to refetch.
 */
export const notionWebhookEvents = pgTable(
  "notion_webhook_events",
  {
    workspaceId: workspaceId(),
    id: pk(),
    connectionId: uuid("connection_id").notNull(),
    /** Notion's event id (the payload `id`). */
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    entityId: text("entity_id"),
    entityType: text("entity_type"),
    receivedAt: tstz("received_at").notNull().defaultNow(),
    processedAt: tstz("processed_at"),
    error: text("error"),
  },
  (t) => [
    wsKey("notion_webhook_events", t),
    foreignKey({
      name: "notion_webhook_events_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [notionConnections.workspaceId, notionConnections.id],
    }).onDelete("cascade"),
    unique("notion_webhook_events_connection_event_key").on(t.connectionId, t.eventId),
    index("notion_webhook_events_pending_idx").on(t.connectionId, t.processedAt),
  ],
);

/**
 * Webhook setup slots. An admin starts "Set up webhook" for ONE integration: that creates a
 * `pending` slot that expires after a few minutes. Notion's unauthenticated handshake POST
 * carries no identity, so it is only accepted on the integration's own URL (/api/webhooks/notion/{key},
 * HMAC-keyed, migration 0011) while that integration's slot is pending (app_notion_store_handshake,
 * a SECURITY DEFINER function); the token is stored encrypted on that slot (`received`). The admin
 * sees the last four characters, compares them with what Notion shows, and confirms
 * (`confirmed`). Only confirmed tokens verify signatures, and only for their own integration.
 */
export const notionWebhookSlots = pgTable(
  "notion_webhook_slots",
  {
    workspaceId: workspaceId(),
    id: pk(),
    integrationId: uuid("integration_id").notNull(),
    /** pending | received | confirmed | cancelled */
    status: text("status").notNull().default("pending"),
    expiresAt: tstz("expires_at").notNull(),
    encryptedToken: text("encrypted_token"),
    tokenHash: text("token_hash"),
    tokenLast4: text("token_last4"),
    receivedAt: tstz("received_at"),
    confirmedAt: tstz("confirmed_at"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("notion_webhook_slots", t),
    foreignKey({
      name: "notion_webhook_slots_integration_fk",
      columns: [t.workspaceId, t.integrationId],
      foreignColumns: [integrations.workspaceId, integrations.id],
    }).onDelete("cascade"),
    index("notion_webhook_slots_integration_idx").on(t.integrationId, t.status),
  ],
);
