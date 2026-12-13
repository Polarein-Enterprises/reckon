import { createHash, timingSafeEqual } from "node:crypto";
import { getSql } from "@/db/client";
import { trustProxyWarning } from "@/server/client-ip";
import { getEnv } from "@/server/env";
import { getBoss } from "@/server/jobs/boss";
import { DEAD_LETTER_QUEUE, QUEUE_NAMES } from "@/server/jobs/queues";
import { log } from "@/server/log";

const NO_STORE = { "Cache-Control": "no-store" };

function hasCronSecret(req: Request): boolean {
  const secret = getEnv().CRON_SECRET;
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!secret || !token) return false;
  // Hash both sides first so lengths match and nothing leaks the secret's length.
  return timingSafeEqual(createHash("sha256").update(token).digest(), createHash("sha256").update(secret).digest());
}

/**
 * Liveness and readiness for Docker healthchecks and uptime monitors.
 *
 * Public: `{ ok, db }` and nothing else (no queue names, no counts, no timings). 503 when the
 * database cannot be reached.
 * With `Authorization: Bearer $CRON_SECRET`: also the depth of every queue and of the dead-letter
 * queue, for an operator or a monitor. A queue problem is reported there but never fails the check
 * (the web app still serves). `?queues=0` skips the queue check.
 */
export async function GET(req: Request) {
  // Reading the request makes this handler dynamic (never prerendered).
  const url = new URL(req.url);
  const detailed = hasCronSecret(req);
  const started = Date.now();
  let dbOk = false;
  try {
    await getSql()`select 1`;
    dbOk = true;
  } catch (err) {
    log.error("health: database ping failed", { err });
  }
  const status = dbOk ? 200 : 503;
  if (!detailed) {
    // The public answer stays { ok, db }; the operator view below carries the configuration warning.
    return Response.json({ ok: dbOk, db: dbOk }, { status, headers: NO_STORE });
  }
  const warnings = [trustProxyWarning()].filter((w): w is string => w !== null);

  let queues: Record<string, { queued: number; active: number; failed: number }> | undefined;
  let deadLetter: { queued: number } | undefined;
  let queueError: string | undefined;
  if (dbOk && url.searchParams.get("queues") !== "0") {
    try {
      const boss = await getBoss();
      const rows = await boss.getQueues([...QUEUE_NAMES, DEAD_LETTER_QUEUE]);
      queues = {};
      for (const q of rows) {
        if (q.name === DEAD_LETTER_QUEUE) deadLetter = { queued: q.queuedCount };
        else queues[q.name] = { queued: q.queuedCount, active: q.activeCount, failed: q.failedCount };
      }
    } catch (err) {
      log.warn("health: queue check failed", { err });
      queueError = "queue unavailable";
    }
  }
  return Response.json(
    {
      ok: dbOk,
      db: dbOk,
      status: dbOk ? (queueError ? "degraded" : "ok") : "down",
      time: new Date().toISOString(),
      latencyMs: Date.now() - started,
      queues,
      deadLetter,
      ...(queueError ? { queueError } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    { status, headers: NO_STORE },
  );
}
