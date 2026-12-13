/** Queue names and per-queue options. Pure; lives in src/db so migrations can create the queues. */
export const QUEUE = {
  projectRecompute: "project.recompute",
  snapshotsDaily: "snapshots.daily",
  notionPoll: "notion.poll",
  digestWeekly: "digest.weekly",
  /** Webhook events of one Notion connection (fetch outside a transaction, apply in short ones). */
  notionWebhook: "notion.webhook",
  /** Push one task's status to Notion after the change committed. */
  notionWriteback: "notion.writeback",
  scoresMonthly: "scores.monthly",
  /** Merged PRs and commits of the selected GitHub repos, per workspace (Slice 13 evidence). */
  githubPoll: "github.poll",
} as const;

/** Where jobs go once their retries are exhausted. Not a work queue: nothing consumes it, an admin looks at it. */
export const DEAD_LETTER_QUEUE = "dead-letter";

export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];
export const QUEUE_NAMES: QueueName[] = Object.values(QUEUE);

/** Per-queue pg-boss options, applied when the queue is created (migration time). */
export const QUEUE_OPTIONS: Record<QueueName, { policy: "stately" | "singleton" | "standard"; retryLimit: number; retryBackoff: boolean; expireInSeconds: number; deleteAfterSeconds: number }> = {
  // At most one running and one queued per singletonKey (the project id).
  [QUEUE.projectRecompute]: { policy: "stately", retryLimit: 3, retryBackoff: true, expireInSeconds: 120, deleteAfterSeconds: 3600 },
  [QUEUE.snapshotsDaily]: { policy: "singleton", retryLimit: 3, retryBackoff: true, expireInSeconds: 900, deleteAfterSeconds: 86400 },
  [QUEUE.githubPoll]: { policy: "singleton", retryLimit: 2, retryBackoff: true, expireInSeconds: 900, deleteAfterSeconds: 3600 },
  [QUEUE.notionPoll]: { policy: "singleton", retryLimit: 2, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: 3600 },
  [QUEUE.scoresMonthly]: { policy: "singleton", retryLimit: 3, retryBackoff: true, expireInSeconds: 1800, deleteAfterSeconds: 86400 },
  [QUEUE.digestWeekly]: { policy: "singleton", retryLimit: 3, retryBackoff: true, expireInSeconds: 900, deleteAfterSeconds: 86400 },
  // One running and one queued per connection: a burst of events becomes one refetch.
  [QUEUE.notionWebhook]: { policy: "stately", retryLimit: 3, retryBackoff: true, expireInSeconds: 600, deleteAfterSeconds: 3600 },
  [QUEUE.notionWriteback]: { policy: "standard", retryLimit: 3, retryBackoff: true, expireInSeconds: 120, deleteAfterSeconds: 3600 },
};

/** How long failed jobs stay in the dead-letter queue (seconds). */
export const DEAD_LETTER_RETENTION_SECONDS = 30 * 86400;
