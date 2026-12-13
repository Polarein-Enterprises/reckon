import "server-only";
import { verifyWebhookSignature } from "@notionhq/client";
import type { Client } from "@notionhq/client";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../db/client";
import { withWorkspace } from "../../db/rls";
import { notionConnections, notionWebhookEvents } from "../../db/schema";
import { decrypt, encrypt, hashToken } from "../crypto";
import { getEnv } from "../env";
import { log as logger } from "../log";
import { limitRequest, type Limit } from "../rate-limit";
import { enqueueWebhookProcessing, type WebhookJob } from "./enqueue";
import { runSyncDetached } from "./sync";

const MAX_BODY_BYTES = 1_000_000;

/**
 * Webhook rate limits (RV9, the RV2 approach). The narrow bucket is the client address when
 * TRUST_PROXY makes it known; otherwise it is the integration the URL names (only Notion and the
 * workspace's admins hold that URL, and an unknown key is a 404 before any limit), or one bucket
 * for the bare URL. So without a proxy, flooding one URL never slows another integration's
 * deliveries. Deployment-wide ceilings count only what the narrow buckets admitted: one
 * integration fills at most 1/10 of them. Notion's deliveries are small and sparse.
 */
export const WEBHOOK_LIMIT: Limit = { limit: 300, windowSeconds: 60 };
export const WEBHOOK_GLOBAL_LIMIT: Limit = { limit: 3000, windowSeconds: 60 };
/** Handshakes happen once per subscription; anything beyond a few per 10 minutes is noise. */
export const HANDSHAKE_LIMIT: Limit = { limit: 10, windowSeconds: 600 };
export const HANDSHAKE_GLOBAL_LIMIT: Limit = { limit: 100, windowSeconds: 600 };

/** Events that mean "refetch this page". */
const PAGE_REFRESH_EVENTS = new Set([
  "page.created",
  "page.properties_updated",
  "page.content_updated",
  "page.moved",
  "page.deleted",
  "page.undeleted",
]);
const SCHEMA_EVENTS = new Set(["data_source.schema_updated"]);
const SOURCE_GONE_EVENTS = new Set(["data_source.deleted", "database.deleted"]);

const eventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  workspace_id: z.string().optional(),
  entity: z.object({ id: z.string(), type: z.string().optional() }).optional(),
  data: z
    .object({
      parent: z.object({ id: z.string().optional(), type: z.string().optional(), data_source_id: z.string().optional() }).optional(),
    })
    .passthrough()
    .optional(),
});
export type NotionWebhookEvent = z.infer<typeof eventSchema>;

export interface WebhookDeps {
  /**
   * Hands the connection to the queue (a `notion.webhook` job). The route uses pg-boss; tests
   * pass a collector. If it throws, the response is 503 so Notion redelivers, and the stored
   * events are repaired by the next poll in any case.
   */
  enqueue?: (job: WebhookJob) => Promise<void>;
  /** Test seam for the sync that follows. */
  client?: Client;
  log?: (msg: string) => void;
  /** Overrides the per-client (or per-integration) event limit; `false` turns every limit off (tests). */
  rateLimit?: Limit | false;
  /** Overrides the deployment-wide event limit (tests). */
  globalRateLimit?: Limit;
  /** TRUST_PROXY hops for the limiter (tests); default from the environment. */
  trustProxyHops?: number;
  /**
   * The integration named by the per-integration URL (/api/webhooks/notion/{key}, key checked by
   * parseWebhookPathKey). Handshakes are accepted only with it; events are then verified only with
   * that integration's token (or the env token).
   */
  integrationId?: string;
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Candidate {
  token: string;
  /** Null for the env token (single tenant): any connection may match. */
  workspaceId: string | null;
  integrationId: string | null;
}

/**
 * Tokens that may have signed this request: the operator's env token, and the confirmed tokens
 * of integrations in the Notion workspace the (not yet trusted) payload names. A token only
 * ever speaks for its own integration.
 */
async function verifyCandidates(notionWorkspaceId: string | undefined): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const envToken = getEnv().NOTION_WEBHOOK_VERIFICATION_TOKEN;
  if (envToken) out.push({ token: envToken, workspaceId: null, integrationId: null });
  const rows = await getDb().execute<{ workspace_id: string; integration_id: string; encrypted_token: string }>(
    sql`select * from app_notion_confirmed_tokens(${notionWorkspaceId ?? ""})`,
  );
  for (const r of Array.from(rows)) {
    try {
      out.push({ token: decrypt(r.encrypted_token), workspaceId: r.workspace_id, integrationId: r.integration_id });
    } catch {
      // A row we cannot decrypt (rotated key) is not a valid candidate.
    }
  }
  return out;
}

/**
 * Reads the body as UTF-8 text, giving up (null) once it passes `max` bytes. Content-Length is
 * checked first, but a chunked request has none, so the stream itself is counted too.
 */
async function readBodyCapped(req: Request, max: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * POST /api/webhooks/notion. Verifies, dedupes, queues, answers. The refetch runs in a queued
 * job (`notion.webhook`), not in this process and not before the response. Payloads carry no
 * property values, so a forged-but-signed event could only cause a refetch from Notion with our
 * own token.
 */
export async function handleNotionWebhook(req: Request, deps: WebhookDeps = {}): Promise<Response> {
  const log = deps.log ?? ((m: string) => logger.warn(m));
  // Without a known client address, the bucket is the integration the URL names (or the bare URL).
  const unknownClientKey = deps.integrationId ? `int:${deps.integrationId}` : "bare";
  if (deps.rateLimit !== false) {
    const limited = await limitRequest(req, "webhook:notion", deps.rateLimit ?? WEBHOOK_LIMIT, {
      unknownClientKey,
      global: deps.globalRateLimit ?? WEBHOOK_GLOBAL_LIMIT,
      hops: deps.trustProxyHops,
    });
    if (limited) return limited;
  }
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BODY_BYTES) return json(413, { error: "payload too large" });
  const raw = await readBodyCapped(req, MAX_BODY_BYTES); // the signature covers exactly these bytes
  if (raw === null) return json(413, { error: "payload too large" });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "invalid json" });
  }

  // Handshake: Notion POSTs { verification_token } once. Unsigned and anonymous by design, so it
  // is only accepted while an admin's setup slot is pending (see webhook-setup.ts) and is stored
  // inert on that slot until the admin confirms it. Anything else is dropped and logged.
  if (body && typeof body === "object" && "verification_token" in body && !("type" in body)) {
    const token = (body as { verification_token?: unknown }).verification_token;
    if (typeof token !== "string" || token.length < 8 || token.length > 512) return json(400, { error: "invalid verification token" });
    if (deps.rateLimit !== false) {
      const limited = await limitRequest(req, "webhook:notion:handshake", HANDSHAKE_LIMIT, {
        unknownClientKey,
        global: HANDSHAKE_GLOBAL_LIMIT,
        hops: deps.trustProxyHops,
      });
      if (limited) return limited;
    }
    if (!deps.integrationId) {
      // The bare URL names no integration, so the token could belong to any workspace (R2).
      log("[notion-webhook] dropped a verification token sent to the shared URL. Use the webhook URL shown in Settings > Integrations > Notion.");
      return json(200, { ok: true });
    }
    const rows = Array.from(
      await getDb().execute<{ n: number }>(
        sql`select app_notion_store_handshake(${deps.integrationId}::uuid, ${encrypt(token)}, ${hashToken(token)}, ${token.slice(-4)}) as n`,
      ),
    );
    if (Number(rows[0]?.n ?? 0) > 0) {
      log("[notion-webhook] verification token received for a pending setup. The admin can now copy it into Notion's Verify dialog and confirm the last four characters.");
    } else {
      log("[notion-webhook] dropped a verification token: no webhook setup is pending. Start 'Set up webhook' in Settings > Integrations > Notion first.");
    }
    return json(200, { ok: true });
  }

  const notionWorkspaceId =
    body && typeof body === "object" && typeof (body as { workspace_id?: unknown }).workspace_id === "string" ? (body as { workspace_id: string }).workspace_id : undefined;
  const signature = req.headers.get("x-notion-signature");
  const candidates = (await verifyCandidates(notionWorkspaceId)).filter(
    (c) => !deps.integrationId || c.integrationId === null || c.integrationId === deps.integrationId,
  );
  let verifiedBy: Candidate | undefined;
  for (const c of candidates) {
    if (await verifyWebhookSignature({ body: raw, signature, verificationToken: c.token }).catch(() => false)) {
      verifiedBy = c;
      break;
    }
  }
  if (!verifiedBy) return json(401, { error: "invalid signature" });

  const parsed = eventSchema.safeParse(body);
  if (!parsed.success) return json(400, { error: "unrecognised event" });
  const event = parsed.data;

  const dataSourceId =
    event.type.startsWith("data_source.") ? event.entity?.id : (event.data?.parent?.data_source_id ?? (event.data?.parent?.type === "data_source_id" ? event.data.parent.id : undefined));
  const resolved = Array.from(
    await getDb().execute<{ workspace_id: string; connection_id: string }>(
      sql`select * from app_notion_resolve_webhook(${event.workspace_id ?? ""}, ${dataSourceId ?? null}, ${verifiedBy.workspaceId}::uuid, ${verifiedBy.integrationId}::uuid)`,
    ),
  );

  const relevant = PAGE_REFRESH_EVENTS.has(event.type) || SCHEMA_EVENTS.has(event.type) || SOURCE_GONE_EVENTS.has(event.type);
  const enqueue = deps.enqueue ?? enqueueWebhookProcessing;
  let queued = 0;
  let enqueueFailed = false;
  for (const r of resolved) {
    const inserted = await withWorkspace({ workspaceId: r.workspace_id, userId: null }, (tx) =>
      tx
        .insert(notionWebhookEvents)
        .values({
          workspaceId: r.workspace_id,
          connectionId: r.connection_id,
          eventId: event.id,
          eventType: event.type,
          entityId: event.entity?.id ?? null,
          entityType: event.entity?.type ?? null,
          processedAt: relevant ? null : new Date(),
        })
        .onConflictDoNothing()
        .returning({ id: notionWebhookEvents.id }),
    );
    // A redelivery (Notion retries after a 503) of an event that is still unprocessed is queued again:
    // the first attempt may have failed to enqueue. The queue collapses duplicates per connection.
    const stillPending =
      relevant &&
      (inserted.length > 0 ||
        (await withWorkspace({ workspaceId: r.workspace_id, userId: null }, (tx) =>
          tx
            .select({ id: notionWebhookEvents.id })
            .from(notionWebhookEvents)
            .where(and(eq(notionWebhookEvents.connectionId, r.connection_id), eq(notionWebhookEvents.eventId, event.id), isNull(notionWebhookEvents.processedAt)))
            .limit(1),
        )).length > 0);
    if (inserted.length && relevant) queued += 1;
    if (stillPending) {
      try {
        await enqueue({ workspaceId: r.workspace_id, connectionId: r.connection_id });
      } catch (e) {
        // The event is stored; the next poll picks the change up. Ask Notion to redeliver anyway.
        enqueueFailed = true;
        log(`[notion-webhook] could not queue processing for connection ${r.connection_id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  if (enqueueFailed) return json(503, { error: "queue unavailable, try again" });
  return json(200, { ok: true, matched: resolved.length, queued });
}

export interface ProcessResult {
  events: number;
  pages: number;
  syncRunId: string | null;
}

/**
 * Claims the unprocessed events of a connection (one atomic UPDATE ... SKIP LOCKED, so two
 * overlapping jobs never handle the same event), refetches the affected pages once with no
 * transaction open while Notion answers, and records the outcome on the events. Events stay in
 * the table as the delivery log; a failed sync is recorded on its events and repaired by the next
 * poll (a failed targeted sync never advances the poll cursor).
 */
export async function processPendingEvents(
  workspaceId: string,
  connectionId: string,
  opts: { client?: Client } = {},
): Promise<ProcessResult> {
  const rows = await withWorkspace({ workspaceId, userId: null }, async (tx) => {
    const ids = tx
      .select({ id: notionWebhookEvents.id })
      .from(notionWebhookEvents)
      .where(and(eq(notionWebhookEvents.connectionId, connectionId), isNull(notionWebhookEvents.processedAt)))
      .limit(500)
      .for("update", { skipLocked: true });
    return tx.update(notionWebhookEvents).set({ processedAt: new Date() }).where(inArray(notionWebhookEvents.id, ids)).returning();
  });
  if (!rows.length) return { events: 0, pages: 0, syncRunId: null };

  const ids = rows.map((r) => r.id);
  const record = (error: string | null) =>
    withWorkspace({ workspaceId, userId: null }, (tx) => tx.update(notionWebhookEvents).set({ error }).where(inArray(notionWebhookEvents.id, ids)));

  if (rows.some((r) => SOURCE_GONE_EVENTS.has(r.eventType))) {
    await withWorkspace({ workspaceId, userId: null }, (tx) =>
      tx
        .update(notionConnections)
        .set({ lastError: "The Notion database was deleted or moved to trash. Syncing is paused until it is restored.", updatedAt: new Date() })
        .where(eq(notionConnections.id, connectionId)),
    );
    return { events: rows.length, pages: 0, syncRunId: null };
  }

  const schemaChanged = rows.some((r) => SCHEMA_EVENTS.has(r.eventType));
  const pageIds = [...new Set(rows.filter((r) => PAGE_REFRESH_EVENTS.has(r.eventType) && r.entityId && (r.entityType ?? "page") === "page").map((r) => r.entityId ?? ""))];

  try {
    // A schema change can rename options or remove a mapped property: re-read everything.
    const result = await runSyncDetached(workspaceId, connectionId, {
      trigger: "webhook",
      ...(schemaChanged ? { full: true } : { pageIds }),
      client: opts.client,
    });
    if (result.status !== "succeeded") await record((result.errors[0] ?? "sync failed").slice(0, 500));
    return { events: rows.length, pages: pageIds.length, syncRunId: result.runId };
  } catch (e) {
    await record(`sync crashed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500));
    throw e;
  }
}
