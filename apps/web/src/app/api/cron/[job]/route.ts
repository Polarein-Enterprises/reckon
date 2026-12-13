import { createHash, timingSafeEqual } from "node:crypto";
import { getEnv } from "@/server/env";
import { runJob } from "@/server/jobs/handlers";
import { isQueueName } from "@/server/jobs/queues";
import { log } from "@/server/log";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Constant-time compare: hash both sides first so lengths match and nothing leaks the secret's length. */
function secretMatches(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * POST /api/cron/{job} with `Authorization: Bearer $CRON_SECRET`. Runs the job inline (for
 * serverless hosts that have no worker). Optional JSON body is passed to the handler as data.
 * Jobs: project.recompute, snapshots.daily, scores.monthly, notion.poll, digest.weekly.
 */
export async function POST(req: Request, { params }: { params: Promise<{ job: string }> }) {
  const secret = getEnv().CRON_SECRET;
  if (!secret) return Response.json({ error: "Cron is not configured (CRON_SECRET is unset)." }, { status: 503, headers: NO_STORE });

  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !secretMatches(token, secret)) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: { ...NO_STORE, "WWW-Authenticate": "Bearer" } });
  }

  const { job } = await params;
  if (!isQueueName(job)) return Response.json({ error: `Unknown job "${job.slice(0, 60)}".` }, { status: 404, headers: NO_STORE });

  let data: unknown = {};
  const text = await req.text();
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      return Response.json({ error: "The body must be JSON." }, { status: 400, headers: NO_STORE });
    }
  }
  try {
    const result = await runJob(job, data);
    return Response.json({ ok: true, job, result }, { headers: NO_STORE });
  } catch (err) {
    log.error("cron job failed", { job, err });
    return Response.json({ ok: false, job, error: "The job failed. See the server log." }, { status: 500, headers: NO_STORE });
  }
}
