import { config } from "dotenv";
import { getEnv } from "../src/server/env";
import { getBoss, stopBoss } from "../src/server/jobs/boss";
import { runJob } from "../src/server/jobs/handlers";
import { QUEUE_NAMES, SCHEDULES } from "../src/server/jobs/queues";
import { log } from "../src/server/log";

/**
 * Long-lived job worker (pg-boss). Run with:
 *   node --conditions=react-server --import tsx scripts/worker.ts
 * (`pnpm worker`). The same handlers are reachable from POST /api/cron/[job] on hosts
 * without a worker.
 */
config({ path: ".env.local", quiet: true });

async function main() {
  getEnv(); // fail fast with a readable list if the environment is wrong
  const boss = await getBoss({ worker: true });

  for (const name of QUEUE_NAMES) {
    await boss.work<Record<string, unknown>>(name, { batchSize: 1, pollingIntervalSeconds: 2 }, async ([job]) => {
      // A thrown error fails the job; pg-boss retries per the queue's policy.
      await runJob(name, job.data);
    });
  }
  for (const s of SCHEDULES) await boss.schedule(s.name, s.cron);

  log.info("worker started", { queues: QUEUE_NAMES });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info("worker stopping", { signal });
    await stopBoss();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  log.error("worker crashed", { err });
  process.exit(1);
});
