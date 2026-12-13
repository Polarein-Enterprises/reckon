import "server-only";
import { getBoss } from "../jobs/boss";
import { QUEUE } from "../jobs/queues";
import { log } from "../log";

export interface WebhookJob {
  workspaceId: string;
  connectionId: string;
}

export interface WriteBackJob {
  workspaceId: string;
  taskId: string;
  actorUserId?: string | null;
}

/**
 * One running and one queued `notion.webhook` job per connection (stately policy + singletonKey):
 * a burst of events becomes one refetch. Throws when the queue is down, so the webhook route can
 * tell Notion to redeliver; the events are already stored and the next poll repairs them anyway.
 */
export async function enqueueWebhookProcessing(job: WebhookJob): Promise<void> {
  const boss = await getBoss();
  await boss.send(QUEUE.notionWebhook, job, { singletonKey: job.connectionId });
}

/** Never throws: the status change is committed already; a missed write-back shows up in the next sync. */
export async function enqueueWriteBacks(jobs: WriteBackJob[]): Promise<void> {
  if (jobs.length === 0) return;
  try {
    const boss = await getBoss();
    for (const j of jobs) await boss.send(QUEUE.notionWriteback, j);
  } catch (err) {
    log.warn("could not enqueue notion.writeback", { count: jobs.length, err });
  }
}
