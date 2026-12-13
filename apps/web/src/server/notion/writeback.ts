import "server-only";
import type { Client } from "@notionhq/client";
import { and, eq } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { activityLog, integrations, notionConnections, syncMappings, tasks } from "../../db/schema";
import { createNotionClient, decryptIntegrationToken } from "./client";
import { detached, inTransaction, type TxRunner } from "./runner";
import { mapStatusOption } from "./mapping-values";
import { parseNotionPage, propertyMappingSchema, statusMappingSchema, taskStatusOf, type StatusMapping, type TaskStatus } from "./types";

/**
 * The Notion option to write for a Reckon status: the first option the saved mapping sends to it.
 * A Blocked option is never written: Reckon's status says nothing about blockers.
 */
export function optionForStatus(statusMapping: StatusMapping, status: TaskStatus): string | null {
  const entries = Object.entries(statusMapping);
  return entries.find(([, s]) => s === status)?.[0] ?? null;
}

export type WriteBackResult =
  | { written: true; option: string; overwroteRemote: boolean }
  | { written: false; reason: "disabled" | "not_synced" | "no_status_property" | "no_matching_option" | "already_equal" };

type Opts = { client?: Client; actorUserId?: string | null };

/**
 * Pushes a task's status to its Notion page when the connection has write-back on.
 * Last write wins: if the page's status changed in Notion since our last sync, we overwrite it
 * and record that in activity_log with the value that was replaced. Not retried on 5xx (the
 * SDK only retries idempotent methods); the next sync re-reads the truth.
 *
 * Three steps, so no transaction is open while Notion is called: read what we need, talk to
 * Notion, record the result.
 */
async function writeBackWith(run: TxRunner, taskId: string, opts: Opts): Promise<WriteBackResult> {
  const prep = await run(async (tx) => {
    const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task || task.externalSource !== "notion" || !task.externalId) return { ok: false as const, skip: "not_synced" as const };
    const [link] = await tx.select().from(syncMappings).where(eq(syncMappings.taskId, taskId));
    if (!link) return { ok: false as const, skip: "not_synced" as const };
    const [conn] = await tx.select().from(notionConnections).where(eq(notionConnections.id, link.connectionId));
    if (!conn?.writeBack) return { ok: false as const, skip: "disabled" as const };
    const [integration] = await tx.select().from(integrations).where(eq(integrations.id, conn.integrationId));
    return { ok: true as const, task, link, conn, integration };
  });
  if (!prep.ok) return { written: false, reason: prep.skip };
  const { task, link, conn, integration } = prep;
  const externalId = task.externalId as string;

  const mapping = propertyMappingSchema.parse(conn.propertyMapping);
  const statusMapping = statusMappingSchema.parse(conn.statusMapping);
  const statusProp = mapping.status;
  if (!statusProp) return { written: false, reason: "no_status_property" };
  const option = optionForStatus(statusMapping, task.status);
  if (!option) return { written: false, reason: "no_matching_option" };
  if (!integration || integration.status !== "active") return { written: false, reason: "disabled" };
  const client = opts.client ?? createNotionClient({ token: decryptIntegrationToken(integration), connectionKey: conn.id });

  // Read first: we need the current remote value to know whether we overwrite someone's edit.
  const page = parseNotionPage(await client.pages.retrieve({ page_id: externalId, filter_properties: [statusProp.id] } as never), "page");
  const prop = Object.values(page.properties ?? {}).find((p) => p.id === statusProp.id);
  const current = ((statusProp.type === "status" ? prop?.status : prop?.select) as { name?: string } | null | undefined)?.name ?? null;
  if (current === option) return { written: false, reason: "already_equal" };
  // A row on a Blocked option is stored in progress; moving the task to in progress in Reckon must not unblock it in Notion.
  if (current !== null && statusMapping[current] === "blocked" && task.status === "in_progress") return { written: false, reason: "already_equal" };

  const remoteEditedSinceSync = !link.externalEditedAt || new Date(page.last_edited_time) > link.externalEditedAt;
  const remoteStatusDiffers = current !== null && taskStatusOf(statusMapping[current] ?? mapStatusOption(current)) !== task.status;
  const overwroteRemote = remoteEditedSinceSync && remoteStatusDiffers;

  const updated = parseNotionPage(
    await client.pages.update({
      page_id: externalId,
      properties: { [statusProp.id]: statusProp.type === "status" ? { status: { name: option } } : { select: { name: option } } },
    } as never),
    "page update",
  );

  await run(async (tx) => {
    await tx
      .update(syncMappings)
      .set({ externalEditedAt: new Date(updated.last_edited_time ?? Date.now()), lastSyncedAt: new Date() })
      .where(and(eq(syncMappings.id, link.id)));
    await tx.insert(activityLog).values({
      workspaceId: task.workspaceId,
      projectId: task.projectId,
      actorUserId: opts.actorUserId ?? null,
      action: overwroteRemote ? "notion.write_back_overwrote" : "notion.write_back",
      entityType: "task",
      entityId: task.id,
      details: {
        notionPageId: externalId,
        property: statusProp.name,
        from: current,
        to: option,
        overwroteRemote,
        note: overwroteRemote ? "Notion had a newer status; Reckon's value replaced it (last write wins)." : undefined,
      },
    });
  });
  return { written: true, option, overwroteRemote };
}

/** Inside a transaction the caller owns (tests). Prefer the detached form in app code. */
export function writeBackStatus(tx: Tx, taskId: string, opts: Opts = {}): Promise<WriteBackResult> {
  return writeBackWith(inTransaction(tx), taskId, opts);
}

/** Own short transactions; nothing is held open while Notion answers. The job and `afterCommit` use this. */
export function writeBackStatusDetached(workspaceId: string, taskId: string, opts: Opts = {}): Promise<WriteBackResult> {
  return writeBackWith(detached(workspaceId), taskId, opts);
}
