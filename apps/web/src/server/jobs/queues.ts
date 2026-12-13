/** Queue names, payloads and schedules. Importable anywhere (no I/O). */
import { DEAD_LETTER_QUEUE, QUEUE, QUEUE_NAMES, QUEUE_OPTIONS, type QueueName } from "../../db/queues";

export { DEAD_LETTER_QUEUE, QUEUE, QUEUE_NAMES, QUEUE_OPTIONS };
export type { QueueName };

export function isQueueName(v: string): v is QueueName {
  return (QUEUE_NAMES as string[]).includes(v);
}

export interface RecomputePayload {
  workspaceId: string;
  projectId: string;
}

/**
 * Cron expressions (UTC). The worker registers them with pg-boss.
 * snapshots.daily runs hourly at :30; the handler processes a workspace only in its local
 * midnight hour, so each workspace gets its snapshots at 00:30 local time (UTC by default).
 */
export const SCHEDULES: { name: QueueName; cron: string }[] = [
  { name: QUEUE.snapshotsDaily, cron: "30 * * * *" },
  { name: QUEUE.notionPoll, cron: "*/10 * * * *" },
  { name: QUEUE.githubPoll, cron: "5,20,35,50 * * * *" },
  { name: QUEUE.digestWeekly, cron: "0 8 * * 1" },
  // 02:00 UTC on the 1st; the 2nd is a no-op retry that catches workspaces west of UTC (month ends later there).
  { name: QUEUE.scoresMonthly, cron: "0 2 1,2 * *" },
];
