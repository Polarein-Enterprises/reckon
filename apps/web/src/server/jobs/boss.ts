import "server-only";
import { PgBoss } from "pg-boss";
import { getEnv, jobsMode } from "../env";
import { recomputeProject } from "../services/forecast";
import { log } from "../log";
import { QUEUE, type RecomputePayload } from "./queues";

/**
 * pg-boss singleton, connected as the app role (reckon_app). The schema and the queues are
 * created by `pnpm db:migrate` as the owner (ensurePgBoss in src/db/pgboss.ts), so this never
 * runs DDL: `migrate` and `createSchema` are off.
 */
export const PGBOSS_SCHEMA = "pgboss";

interface BossOptions {
  /** The worker also supervises (maintenance) and schedules; web processes only send. */
  worker?: boolean;
}

const g = globalThis as unknown as { __reckonBoss?: Promise<PgBoss> };

export function getBoss(opts: BossOptions = {}): Promise<PgBoss> {
  if (!g.__reckonBoss) {
    const boss = new PgBoss({
      connectionString: getEnv().DATABASE_URL,
      schema: PGBOSS_SCHEMA,
      application_name: opts.worker ? "reckon-worker" : "reckon-web",
      max: opts.worker ? 5 : 2,
      migrate: false,
      createSchema: false,
      supervise: opts.worker === true,
      schedule: opts.worker === true,
    });
    boss.on("error", (err) => log.error("pg-boss error", { err }));
    g.__reckonBoss = boss.start().catch((err: unknown) => {
      g.__reckonBoss = undefined;
      throw err;
    });
  }
  return g.__reckonBoss;
}

export async function stopBoss(): Promise<void> {
  const p = g.__reckonBoss;
  g.__reckonBoss = undefined;
  if (p) await (await p).stop({ graceful: true, timeout: 10_000 });
}

/**
 * Collapses a burst of changes into at most one running and one queued recompute per
 * project (stately policy + singletonKey). Never throws: a failed enqueue is logged and the
 * daily snapshot job catches the project up.
 */
export async function enqueueRecompute(payload: RecomputePayload): Promise<boolean> {
  try {
    const boss = await getBoss();
    await boss.send(QUEUE.projectRecompute, payload, { singletonKey: payload.projectId });
    return true;
  } catch (err) {
    log.warn("could not enqueue project.recompute", { projectId: payload.projectId, err });
    return false;
  }
}

/**
 * After a change that can move the forecast: run `project.recompute` through the queue, or inline
 * when JOBS_MODE is "inline" (the default outside production, where no worker usually runs) or
 * when the enqueue fails. Never throws; the daily snapshot job catches up anything missed.
 */
export async function scheduleRecompute(payload: RecomputePayload): Promise<"queued" | "inline" | "failed"> {
  if (jobsMode() === "queue" && (await enqueueRecompute(payload))) return "queued";
  try {
    await recomputeProject(payload.projectId, payload.workspaceId);
    return "inline";
  } catch (err) {
    log.error("inline project.recompute failed", { projectId: payload.projectId, err });
    return "failed";
  }
}
