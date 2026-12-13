"use server";

import "server-only";
import { cookies } from "next/headers";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { withWorkspace } from "../../db/rls";
import { activityLog, integrations, notionConnections, syncRuns } from "../../db/schema";
import { requireWorkspace, type WorkspaceAccess } from "../session";
import {
  connectWithToken,
  NotionConnectError,
  OAUTH_COOKIE,
  oauthStart,
  parseNotionUrl,
  type ConnectResult,
} from "../notion/connect";
import { getEnv } from "../env";
import { scheduleRecompute } from "../jobs/boss";
import { log } from "../log";
import { importFromNotion, previewMappingFor, type ImportResult, type MappingPreview } from "../notion/import";
import { runSyncDetached } from "../notion/sync";
import {
  cancelWebhookSetup as cancelSetup,
  confirmWebhookToken as confirmToken,
  getWebhookSetup as getSetup,
  revealWebhookToken as revealToken,
  startWebhookSetup as startSetup,
  WebhookSetupError,
  type WebhookSetupState,
} from "../notion/webhook-setup";
import { propertyMappingSchema, statusMappingSchema } from "../notion/types";
import type { ActionError, Result } from "../result";

const fail = (code: ActionError["code"], message: string, fields?: Record<string, string>): Result<never> => ({ ok: false, error: { code, message, ...(fields ? { fields } : {}) } });

/** Connecting and importing change what the workspace syncs: founders and admins only. */
const MANAGE_ROLES = new Set<WorkspaceAccess["role"]>(["founder", "admin"]);

const NOT_FOUND_CODES = new Set(["not_found"]);

async function guard<T>(fn: (access: WorkspaceAccess) => Promise<T>): Promise<Result<T>> {
  try {
    const access = await requireWorkspace();
    if (!MANAGE_ROLES.has(access.role)) return fail("forbidden", "Only workspace admins can manage the Notion connection.");
    return { ok: true, data: await fn(access) };
  } catch (e) {
    if (e instanceof z.ZodError) return fail("validation", e.issues.map((i) => i.message).join("; "));
    if (e instanceof NotionConnectError) return fail(NOT_FOUND_CODES.has(e.code) ? "not_found" : "validation", e.message);
    if (e instanceof WebhookSetupError) return fail(e.code === "not_found" ? "not_found" : e.code === "mismatch" ? "validation" : "conflict", e.message);
    // NEXT_REDIRECT from requireWorkspace must pass through.
    if (e && typeof e === "object" && "digest" in e && String((e as { digest: unknown }).digest).startsWith("NEXT_")) throw e;
    log.error("notion action failed", { err: e });
    return fail("internal", "Something went wrong talking to Notion. Try again in a minute.");
  }
}

const connectSchema = z.object({
  /** Omit to use NOTION_TOKEN from the server environment (single-owner setup). */
  token: z.string().trim().min(10).optional(),
  url: z.string().trim().min(1).max(2000),
});

/** Validates the pasted link and token and stores the token encrypted. The token is not returned. */
export async function connectNotion(input: z.input<typeof connectSchema>): Promise<Result<ConnectResult>> {
  return guard(async (a) => {
    const v = connectSchema.parse(input);
    const token = v.token ?? getEnv().NOTION_TOKEN;
    if (!token) throw new NotionConnectError("Paste your Notion integration token.", "bad_token");
    return withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, async (tx) => {
      const r = await connectWithToken(tx, { workspaceId: a.workspaceId, userId: a.userId, token, url: v.url });
      await tx.insert(activityLog).values({
        workspaceId: a.workspaceId,
        actorUserId: a.userId,
        action: "notion.connected",
        entityType: "integration",
        entityId: r.integrationId,
        details: { kind: r.kind, dataSources: r.dataSources.length },
      });
      return r;
    });
  });
}

/** Public OAuth: returns the Notion consent URL and sets the single-use state cookie. */
export async function startNotionOAuth(input: { url: string }): Promise<Result<{ authorizeUrl: string }>> {
  return guard(async (a) => {
    const v = z.object({ url: z.string().trim().min(1).max(2000) }).parse(input);
    parseNotionUrl(v.url);
    const { authorizeUrl, nonce } = oauthStart({ workspaceId: a.workspaceId, userId: a.userId, url: v.url });
    (await cookies()).set(OAUTH_COOKIE, nonce, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/notion/oauth", maxAge: 600 });
    return { authorizeUrl };
  });
}

const previewSchema = z.object({
  integrationId: z.uuid(),
  dataSourceId: z.string().min(1),
  mapping: propertyMappingSchema.optional(),
  statusMapping: statusMappingSchema.optional(),
});

/** Auto-detected mapping with confidence and the first 10 rows. Pass `mapping` to preview the user's own choice. */
export async function previewMapping(input: z.input<typeof previewSchema>): Promise<Result<MappingPreview>> {
  return guard(async (a) => {
    const v = previewSchema.parse(input);
    return withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, (tx) => previewMappingFor(tx, v));
  });
}

const importSchema = z.object({
  integrationId: z.uuid(),
  dataSourceId: z.string().min(1),
  projectName: z.string().trim().min(1).max(120),
  mapping: propertyMappingSchema,
  statusMapping: statusMappingSchema,
  writeBack: z.boolean().optional(),
});

/** Creates the project (source notion), runs the initial sync, freezes baseline v1. All or nothing. */
export async function saveMappingAndImport(input: z.input<typeof importSchema>): Promise<Result<ImportResult>> {
  return guard(async (a) => {
    const v = importSchema.parse(input);
    const res = await withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, (tx) => importFromNotion(tx, { workspaceId: a.workspaceId, userId: a.userId }, v));
    // The import ran inside that transaction, so the recompute waits for its commit (RV5).
    if (res.sync.recompute) await scheduleRecompute(res.sync.recompute);
    return res;
  });
}

export async function syncNow(input: { connectionId: string }) {
  return guard(async (a) => {
    const v = z.object({ connectionId: z.uuid() }).parse(input);
    // No transaction around the sync: it reads, calls Notion, then writes in short transactions of its own.
    const r = await runSyncDetached(a.workspaceId, v.connectionId, { trigger: "manual", full: true });
    return { runId: r.runId, status: r.status, created: r.created, updated: r.updated, deleted: r.deleted, unchanged: r.unchanged, error: r.errors[0] ?? null };
  });
}

/** Write-back is off by default. When on, a status change in Reckon is written to Notion (last write wins, logged). */
export async function setWriteBack(input: { connectionId: string; enabled: boolean }) {
  return guard(async (a) => {
    const v = z.object({ connectionId: z.uuid(), enabled: z.boolean() }).parse(input);
    return withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, async (tx) => {
      const [c] = await tx.update(notionConnections).set({ writeBack: v.enabled, updatedAt: new Date() }).where(eq(notionConnections.id, v.connectionId)).returning({ projectId: notionConnections.projectId });
      if (!c) throw new NotionConnectError("Connection not found.", "not_found");
      await tx.insert(activityLog).values({
        workspaceId: a.workspaceId,
        projectId: c.projectId,
        actorUserId: a.userId,
        action: v.enabled ? "notion.write_back_enabled" : "notion.write_back_disabled",
        entityType: "notion_connection",
        entityId: v.connectionId,
      });
      return { writeBack: v.enabled };
    });
  });
}

/** Stops syncing: removes the connection and its sync log and wipes the stored tokens. Imported tasks and history stay. */
export async function disconnect(input: { connectionId: string }) {
  return guard(async (a) => {
    const v = z.object({ connectionId: z.uuid() }).parse(input);
    return withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, async (tx) => {
      const [c] = await tx.select().from(notionConnections).where(eq(notionConnections.id, v.connectionId));
      if (!c) throw new NotionConnectError("Connection not found.", "not_found");
      await tx.delete(notionConnections).where(eq(notionConnections.id, v.connectionId));
      const others = await tx.select({ id: notionConnections.id }).from(notionConnections).where(eq(notionConnections.integrationId, c.integrationId)).limit(1);
      if (!others.length) {
        await tx
          .update(integrations)
          .set({ status: "disconnected", encryptedAccessToken: null, encryptedRefreshToken: null, updatedAt: new Date() })
          .where(eq(integrations.id, c.integrationId));
      }
      await tx.insert(activityLog).values({
        workspaceId: a.workspaceId,
        projectId: c.projectId,
        actorUserId: a.userId,
        action: "notion.disconnected",
        entityType: "notion_connection",
        entityId: v.connectionId,
      });
      return { disconnected: true };
    });
  });
}

const integrationInput = z.object({ integrationId: z.uuid() });

/** "Set up webhook": opens a pending slot (10 minutes) for this integration. Create the subscription in Notion now. */
export async function startWebhookSetup(input: { integrationId: string }): Promise<Result<{ expiresAt: string }>> {
  return guard(async (a) => {
    const v = integrationInput.parse(input);
    return withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, async (tx) => {
      const r = await startSetup(tx, { workspaceId: a.workspaceId, integrationId: v.integrationId, userId: a.userId });
      await tx.insert(activityLog).values({ workspaceId: a.workspaceId, actorUserId: a.userId, action: "notion.webhook_setup_started", entityType: "integration", entityId: v.integrationId });
      return { expiresAt: r.expiresAt };
    });
  });
}

/** Where the setup stands: none, pending, received (with the token's last four characters), confirmed. */
export async function getWebhookSetup(input: { integrationId: string }): Promise<Result<WebhookSetupState>> {
  return guard(async (a) => {
    const v = integrationInput.parse(input);
    return withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, (tx) => getSetup(tx, v.integrationId));
  });
}

/** The received token in clear text, to paste into Notion's Verify dialog. Not stored in the client; each reveal is audited (without the token). */
export async function revealWebhookToken(input: { integrationId: string }): Promise<Result<{ token: string }>> {
  return guard(async (a) => {
    const v = integrationInput.parse(input);
    const token = await withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, (tx) =>
      revealToken(tx, v.integrationId, { workspaceId: a.workspaceId, userId: a.userId }),
    );
    return { token };
  });
}

/** The admin saw the last four characters and they match: from now on events signed with this token are trusted for this integration. */
export async function confirmWebhookToken(input: { integrationId: string; last4: string }): Promise<Result<{ confirmed: true }>> {
  return guard(async (a) => {
    const v = integrationInput.extend({ last4: z.string().length(4) }).parse(input);
    return withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, async (tx) => {
      await confirmToken(tx, v);
      await tx.insert(activityLog).values({ workspaceId: a.workspaceId, actorUserId: a.userId, action: "notion.webhook_confirmed", entityType: "integration", entityId: v.integrationId });
      return { confirmed: true as const };
    });
  });
}

/** Cancels an unfinished setup, or removes the confirmed token. */
export async function cancelWebhookSetup(input: { integrationId: string }): Promise<Result<{ cancelled: true }>> {
  return guard(async (a) => {
    const v = integrationInput.parse(input);
    await withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, (tx) => cancelSetup(tx, v.integrationId));
    return { cancelled: true as const };
  });
}

/** Last sync runs and the connection's state, for the sync log panel. */
export async function getSyncLog(input: { connectionId: string; limit?: number }) {
  return guard(async (a) => {
    const v = z.object({ connectionId: z.uuid(), limit: z.number().int().min(1).max(100).default(20) }).parse(input);
    return withWorkspace({ workspaceId: a.workspaceId, userId: a.userId }, async (tx) => {
      const [c] = await tx
        .select({ lastSyncedAt: notionConnections.lastSyncedAt, lastError: notionConnections.lastError, writeBack: notionConnections.writeBack })
        .from(notionConnections)
        .where(eq(notionConnections.id, v.connectionId));
      const runs = await tx
        .select({ id: syncRuns.id, trigger: syncRuns.trigger, status: syncRuns.status, startedAt: syncRuns.startedAt, finishedAt: syncRuns.finishedAt, created: syncRuns.created, updated: syncRuns.updated, deleted: syncRuns.deleted, error: syncRuns.error, details: syncRuns.details })
        .from(syncRuns)
        .where(and(eq(syncRuns.connectionId, v.connectionId)))
        .orderBy(desc(syncRuns.startedAt))
        .limit(v.limit);
      return { connection: c ?? null, runs };
    });
  });
}
