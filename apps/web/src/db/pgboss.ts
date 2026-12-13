import { PgBoss } from "pg-boss";
import postgres from "postgres";
import { DEAD_LETTER_QUEUE, DEAD_LETTER_RETENTION_SECONDS, QUEUE_NAMES, QUEUE_OPTIONS } from "./queues";

const SCHEMA = "pgboss";

/**
 * Installs (or upgrades) the pg-boss schema and creates the queues, as the OWNER role, then
 * grants the app role what it needs. Queue creation is DDL (a table or partition per queue),
 * which reckon_app must never run. Safe to run repeatedly.
 */
export async function ensurePgBoss(ownerUrl: string) {
  const boss = new PgBoss({
    connectionString: ownerUrl,
    schema: SCHEMA,
    application_name: "reckon-migrate",
    max: 2,
    migrate: true,
    createSchema: true,
    supervise: false,
    schedule: false,
  });
  boss.on("error", () => {});
  await boss.start();
  try {
    // The dead-letter queue first: the others point at it.
    if (!(await boss.getQueue(DEAD_LETTER_QUEUE))) {
      await boss.createQueue(DEAD_LETTER_QUEUE, { policy: "standard", retryLimit: 0, retentionSeconds: DEAD_LETTER_RETENTION_SECONDS, deleteAfterSeconds: DEAD_LETTER_RETENTION_SECONDS });
    }
    for (const name of QUEUE_NAMES) {
      const opts = { ...QUEUE_OPTIONS[name], deadLetter: DEAD_LETTER_QUEUE };
      const existing = await boss.getQueue(name);
      if (!existing) await boss.createQueue(name, opts);
      else await boss.updateQueue(name, { retryLimit: opts.retryLimit, retryBackoff: opts.retryBackoff, expireInSeconds: opts.expireInSeconds, deleteAfterSeconds: opts.deleteAfterSeconds, deadLetter: DEAD_LETTER_QUEUE });
    }
  } finally {
    await boss.stop({ graceful: true, timeout: 10_000 });
  }
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await sql`call public.reckon_apply_security()`;
  } finally {
    await sql.end({ timeout: 5 });
  }
}
