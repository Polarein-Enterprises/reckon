import "server-only";
import { z } from "zod";
import { log } from "../log";
import { runGithubPoll } from "../github/poll";
import { runNotionPoll } from "../notion/poll-job";
import { runWebhookJob, runWriteBackJob } from "../notion/jobs";
import { recomputeProject } from "../services/forecast";
import { runDailySnapshots } from "../services/snapshots";
import { runMonthlyScores } from "./score-jobs";
import { QUEUE, type QueueName } from "./queues";

const recomputePayload = z.object({ workspaceId: z.uuid(), projectId: z.uuid() });
const monthlyPayload = z
  .object({ workspaceId: z.uuid().optional(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() })
  .catch({});
const snapshotsPayload = z
  .object({ force: z.boolean().optional(), workspaceId: z.uuid().optional() })
  .catch({});

/**
 * Job handlers. Each takes the job's data (IDs only, never tokens) and is idempotent.
 * The same functions run in the worker (pg-boss `work`) and behind POST /api/cron/[job].
 */
export const handlers: Record<QueueName, (data: unknown) => Promise<unknown>> = {
  [QUEUE.projectRecompute]: async (data) => {
    const { workspaceId, projectId } = recomputePayload.parse(data);
    const r = await recomputeProject(projectId, workspaceId);
    return { projectId, computed: r.computed, health: r.health, healthChange: r.healthChange };
  },
  // Hourly at :30 UTC; each workspace is processed in its local midnight hour (see runDailySnapshots).
  // { force: true } (cron route, manual runs) processes every workspace now.
  [QUEUE.snapshotsDaily]: async (data) => {
    const opts = snapshotsPayload.parse(data ?? {});
    return runDailySnapshots(opts);
  },
  [QUEUE.notionPoll]: () => runNotionPoll(),
  [QUEUE.githubPoll]: () => runGithubPoll(),
  [QUEUE.notionWebhook]: runWebhookJob,
  [QUEUE.notionWriteback]: runWriteBackJob,
  // 02:00 UTC on the 1st (and 2nd): freeze last month's scores, then the leaderboard when Phase 2 is on. Idempotent.
  [QUEUE.scoresMonthly]: async (data) => {
    const opts = monthlyPayload.parse(data ?? {});
    return runMonthlyScores(opts);
  },
  // STUB: the digest ticket sends one email per user.
  [QUEUE.digestWeekly]: async () => {
    log.info("job digest.weekly: stub, nothing sent");
    return { stub: true };
  },
};

export async function runJob(name: QueueName, data: unknown = {}): Promise<unknown> {
  const started = Date.now();
  try {
    const out = await handlers[name](data);
    log.info("job done", { job: name, durationMs: Date.now() - started });
    return out;
  } catch (err) {
    log.error("job failed", { job: name, durationMs: Date.now() - started, err });
    throw err;
  }
}
