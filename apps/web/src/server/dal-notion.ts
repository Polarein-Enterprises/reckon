import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { withWorkspace } from "../db/rls";
import { activityLog, integrations, notionConnections, projects, syncRuns } from "../db/schema";
import { getEnv } from "./env";
import { oauthConfigured } from "./notion/connect";
import { getWebhookSetup, type WebhookSetupState } from "./notion/webhook-setup";
import { notionWebhookEndpoint } from "./notion/webhook-url";
import { assertCanRead } from "./services/authz";
import { ServiceError } from "./result";
import { requireWorkspace, type WorkspaceAccess } from "./session";

/**
 * Page reads for the Notion screens (uncached, like dal.ts). Each derives the workspace and role
 * from the session. Tokens are never selected: the encrypted columns stay in the database.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Same rule as src/server/actions/notion.ts. */
const MANAGE_ROLES = new Set<WorkspaceAccess["role"]>(["founder", "admin"]);

export interface WizardDataSource {
  id: string;
  name: string;
  databaseTitle: string | null;
}

export interface WizardIntegration {
  id: string;
  /** The Notion workspace name, or the database title when Notion sent none. */
  displayName: string;
  title: string;
  kind: "database" | "data_source" | "page";
  dataSources: WizardDataSource[];
}

export interface NotionWizardContext {
  canManage: boolean;
  /** "Connect with Notion" is offered only when the OAuth client id and secret are set. */
  oauthEnabled: boolean;
  /** NOTION_TOKEN is set on the server, so the token field may be left empty. */
  serverToken: boolean;
  /** The integration named in the URL (after OAuth, or a refresh mid-wizard). Null when absent or not ours. */
  integration: WizardIntegration | null;
}

interface StoredConfig {
  kind?: WizardIntegration["kind"];
  dataSources?: { id: string; name?: string; databaseTitle?: string | null }[];
}

export async function getNotionWizardContext(integrationId: string | null): Promise<NotionWizardContext> {
  const access = await requireWorkspace();
  const canManage = MANAGE_ROLES.has(access.role);
  const env = getEnv();
  let integration: WizardIntegration | null = null;
  if (canManage && integrationId && UUID_RE.test(integrationId)) {
    const [row] = await withWorkspace(
      access,
      (tx) =>
        tx
          .select({ id: integrations.id, displayName: integrations.displayName, config: integrations.config, status: integrations.status, provider: integrations.provider })
          .from(integrations)
          .where(eq(integrations.id, integrationId)),
      { readOnly: true },
    );
    if (row && row.provider === "notion" && row.status === "active") {
      const cfg = (row.config ?? {}) as StoredConfig;
      const dataSources = (cfg.dataSources ?? []).map((d) => ({ id: d.id, name: d.name || "Untitled", databaseTitle: d.databaseTitle ?? null }));
      integration = {
        id: row.id,
        displayName: row.displayName ?? "Notion",
        title: dataSources[0]?.databaseTitle ?? dataSources[0]?.name ?? row.displayName ?? "Notion",
        kind: cfg.kind ?? "database",
        dataSources,
      };
    }
  }
  return { canManage, oauthEnabled: oauthConfigured(), serverToken: Boolean(env.NOTION_TOKEN), integration };
}

export interface SyncRunDTO {
  id: string;
  trigger: "webhook" | "poll" | "manual" | "initial";
  status: "running" | "succeeded" | "failed" | "partial";
  startedAt: string;
  finishedAt: string | null;
  created: number;
  updated: number;
  deleted: number;
  error: string | null;
}

/** A status Reckon wrote to Notion (write-back), from the activity log. */
export interface WriteBackDTO {
  id: string;
  at: string;
  overwrote: boolean;
}

export interface NotionPanelData {
  project: { id: string; name: string };
  canManage: boolean;
  connection: {
    id: string;
    integrationId: string;
    integrationName: string;
    integrationActive: boolean;
    sourceUrl: string;
    writeBack: boolean;
    lastSyncedAt: string | null;
    lastError: string | null;
  } | null;
  runs: SyncRunDTO[];
  writes: WriteBackDTO[];
  webhook: { endpoint: string; state: WebhookSetupState } | null;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export const toRunDTO = (r: {
  id: string;
  trigger: SyncRunDTO["trigger"];
  status: SyncRunDTO["status"];
  startedAt: Date | string;
  finishedAt: Date | string | null;
  created: number;
  updated: number;
  deleted: number;
  error: string | null;
}): SyncRunDTO => ({
  id: r.id,
  trigger: r.trigger,
  status: r.status,
  startedAt: new Date(r.startedAt).toISOString(),
  finishedAt: r.finishedAt ? new Date(r.finishedAt).toISOString() : null,
  created: r.created,
  updated: r.updated,
  deleted: r.deleted,
  error: r.error,
});

/** The project's Notion connection, its sync log and the webhook setup. Null when the project is not visible. */
export async function getNotionPanel(projectId: string): Promise<NotionPanelData | null> {
  if (!UUID_RE.test(projectId)) return null;
  const access = await requireWorkspace();
  const canManage = MANAGE_ROLES.has(access.role);
  try {
    return await withWorkspace(
      access,
      async (tx) => {
        await assertCanRead(tx, access, projectId);
        const [p] = await tx.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.id, projectId));
        if (!p) return null;
        const [c] = await tx
          .select({
            id: notionConnections.id,
            integrationId: notionConnections.integrationId,
            sourceUrl: notionConnections.sourceUrl,
            writeBack: notionConnections.writeBack,
            lastSyncedAt: notionConnections.lastSyncedAt,
            lastError: notionConnections.lastError,
            integrationName: integrations.displayName,
            integrationStatus: integrations.status,
          })
          .from(notionConnections)
          .innerJoin(integrations, eq(integrations.id, notionConnections.integrationId))
          .where(eq(notionConnections.projectId, projectId))
          .orderBy(desc(notionConnections.createdAt))
          .limit(1);
        if (!c) return { project: p, canManage, connection: null, runs: [], writes: [], webhook: null };
        const runs = await tx
          .select({ id: syncRuns.id, trigger: syncRuns.trigger, status: syncRuns.status, startedAt: syncRuns.startedAt, finishedAt: syncRuns.finishedAt, created: syncRuns.created, updated: syncRuns.updated, deleted: syncRuns.deleted, error: syncRuns.error })
          .from(syncRuns)
          .where(eq(syncRuns.connectionId, c.id))
          .orderBy(desc(syncRuns.startedAt))
          .limit(20);
        const writes = await tx
          .select({ id: activityLog.id, at: activityLog.createdAt, action: activityLog.action })
          .from(activityLog)
          .where(and(eq(activityLog.projectId, projectId), inArray(activityLog.action, ["notion.write_back", "notion.write_back_overwrote"])))
          .orderBy(desc(activityLog.createdAt))
          .limit(20);
        const active = c.integrationStatus === "active";
        const webhook = canManage && active ? { endpoint: notionWebhookEndpoint(c.integrationId), state: await getWebhookSetup(tx, c.integrationId) } : null;
        return {
          project: p,
          canManage,
          connection: {
            id: c.id,
            integrationId: c.integrationId,
            integrationName: c.integrationName ?? "Notion",
            integrationActive: active,
            sourceUrl: c.sourceUrl,
            writeBack: c.writeBack,
            lastSyncedAt: iso(c.lastSyncedAt),
            lastError: c.lastError,
          },
          runs: runs.map(toRunDTO),
          writes: writes.map((w) => ({ id: w.id, at: w.at.toISOString(), overwrote: w.action === "notion.write_back_overwrote" })),
          webhook,
        };
      },
      { readOnly: true },
    );
  } catch (err) {
    if (err instanceof ServiceError && err.code === "not_found") return null;
    throw err;
  }
}

export interface NotionBadgeData {
  connected: true;
  lastSyncedAt: string | null;
  lastError: string | null;
  running: boolean;
}

/** What the project header badge needs: null when the project has no Notion connection. */
export async function getNotionBadge(projectId: string): Promise<NotionBadgeData | null> {
  if (!UUID_RE.test(projectId)) return null;
  const access = await requireWorkspace();
  try {
    return await withWorkspace(
      access,
      async (tx) => {
        await assertCanRead(tx, access, projectId);
        const [c] = await tx
          .select({ id: notionConnections.id, lastSyncedAt: notionConnections.lastSyncedAt, lastError: notionConnections.lastError })
          .from(notionConnections)
          .where(eq(notionConnections.projectId, projectId))
          .orderBy(desc(notionConnections.createdAt))
          .limit(1);
        if (!c) return null;
        const [last] = await tx.select({ status: syncRuns.status }).from(syncRuns).where(eq(syncRuns.connectionId, c.id)).orderBy(desc(syncRuns.startedAt)).limit(1);
        return { connected: true as const, lastSyncedAt: iso(c.lastSyncedAt), lastError: c.lastError, running: last?.status === "running" };
      },
      { readOnly: true },
    );
  } catch (err) {
    if (err instanceof ServiceError && err.code === "not_found") return null;
    throw err;
  }
}
