import "server-only";
import type { Client } from "@notionhq/client";
import { z } from "zod";
import { writeBackStatusDetached } from "./writeback";
import { processPendingEvents } from "./webhook";

const webhookPayload = z.object({ workspaceId: z.uuid(), connectionId: z.uuid() });
const writebackPayload = z.object({ workspaceId: z.uuid(), taskId: z.uuid(), actorUserId: z.uuid().nullish() });

/** notion.webhook: refetch the pages named by the connection's unprocessed events. */
export async function runWebhookJob(data: unknown) {
  const { workspaceId, connectionId } = webhookPayload.parse(data);
  return processPendingEvents(workspaceId, connectionId);
}

/** notion.writeback: push one task's status to its Notion page. */
export async function runWriteBackJob(data: unknown, client?: Client) {
  const { workspaceId, taskId, actorUserId } = writebackPayload.parse(data);
  return writeBackStatusDetached(workspaceId, taskId, { actorUserId: actorUserId ?? null, client });
}
