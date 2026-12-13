import "server-only";
import { and, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { listWorkspaceIds, withWorkspace } from "../../db/rls";
import { integrations, notionConnections, notionWebhookEvents } from "../../db/schema";
import { log } from "../log";
import { runPollDetached } from "./sync";
import type { Client } from "@notionhq/client";

export interface PollSummary {
  workspaces: number;
  connections: number;
  succeeded: number;
  failed: number;
}

/** Active Notion connections of one workspace (RLS-scoped: the context is the workspace). */
export async function listActiveConnections(workspaceId: string): Promise<{ id: string }[]> {
  return withWorkspace({ workspaceId, userId: null }, (tx) =>
    tx
      .select({ id: notionConnections.id })
      .from(notionConnections)
      .innerJoin(integrations, and(eq(integrations.workspaceId, notionConnections.workspaceId), eq(integrations.id, notionConnections.integrationId)))
      .where(and(eq(integrations.provider, "notion"), eq(integrations.status, "active"))),
  );
}

/**
 * notion.poll, every 10 minutes: the safety net behind webhooks. For every workspace (found with
 * app_list_workspace_ids, since a job has no request context) and every active connection, run an
 * incremental sync of what changed since the last complete run. It repairs lost, late and failed
 * webhook events: the poll window starts before them because a failed targeted sync never moves
 * the cursor. Connections are polled one after another; one failing does not stop the rest.
 * No database transaction is open while Notion is called (see runSyncDetached).
 */
export async function runNotionPoll(
  opts: {
    /** Test seam: the client to use for a connection (otherwise built from the stored token). */
    clientFor?: (workspaceId: string, connectionId: string) => Client | undefined;
    now?: () => Date;
  } = {},
): Promise<PollSummary> {
  const summary: PollSummary = { workspaces: 0, connections: 0, succeeded: 0, failed: 0 };
  const workspaceIds = await listWorkspaceIds();
  summary.workspaces = workspaceIds.length;
  for (const workspaceId of workspaceIds) {
    let conns: { id: string }[];
    try {
      conns = await listActiveConnections(workspaceId);
    } catch (err) {
      log.error("notion.poll: could not list connections", { workspaceId, err });
      continue;
    }
    for (const c of conns) {
      summary.connections += 1;
      const started = new Date();
      try {
        const r = await runPollDetached(workspaceId, c.id, { client: opts.clientFor?.(workspaceId, c.id), now: opts.now });
        if (r.status === "failed") {
          summary.failed += 1;
          log.warn("notion.poll: sync failed", { workspaceId, connectionId: c.id, error: r.errors[0] });
          continue;
        }
        summary.succeeded += 1;
        if (r.status === "succeeded") {
          // The poll just covered everything these events could have announced: the unprocessed ones, and
          // the ones whose own processing failed (they carry an error). Mark them settled.
          await withWorkspace({ workspaceId, userId: null }, (tx) =>
            tx
              .update(notionWebhookEvents)
              .set({ processedAt: sql`coalesce(${notionWebhookEvents.processedAt}, now())`, error: null })
              .where(and(eq(notionWebhookEvents.connectionId, c.id), or(isNull(notionWebhookEvents.processedAt), isNotNull(notionWebhookEvents.error)), lte(notionWebhookEvents.receivedAt, started))),
          );
        }
      } catch (err) {
        summary.failed += 1;
        log.error("notion.poll: connection failed", { workspaceId, connectionId: c.id, err });
      }
    }
  }
  return summary;
}
