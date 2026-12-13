import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as health } from "../../src/app/api/health/route";
import { POST as cron } from "../../src/app/api/cron/[job]/route";
import { stopBoss, getBoss, enqueueRecompute } from "../../src/server/jobs/boss";
import { DEAD_LETTER_QUEUE, isQueueName, QUEUE, QUEUE_NAMES } from "../../src/server/jobs/queues";
import { closeDb } from "./helpers";

const SECRET = process.env.CRON_SECRET!;
const call = (job: string, headers: Record<string, string> = {}, body?: string) =>
  cron(new Request(`http://localhost/api/cron/${job}`, { method: "POST", headers, body }), { params: Promise.resolve({ job }) });

afterAll(async () => {
  await stopBoss();
  await closeDb();
});
beforeAll(async () => {
  const boss = await getBoss();
  await boss.deleteAllJobs(QUEUE.projectRecompute);
});

describe("POST /api/cron/[job]", () => {
  it("rejects a missing, malformed or wrong secret", async () => {
    expect((await call("snapshots.daily")).status).toBe(401);
    expect((await call("snapshots.daily", { authorization: SECRET })).status).toBe(401);
    expect((await call("snapshots.daily", { authorization: "Bearer wrong-secret-wrong-secret" })).status).toBe(401);
    expect((await call("snapshots.daily", { authorization: `Bearer ${SECRET}x` })).status).toBe(401);
    expect((await call("snapshots.daily", { authorization: "Bearer " })).status).toBe(401);
  });

  it("runs a known job with the right secret and never caches", async () => {
    const res = await call("snapshots.daily", { authorization: `Bearer ${SECRET}` });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
    expect(await res.json()).toMatchObject({ ok: true, job: "snapshots.daily" });
  });

  it("404s an unknown job and validates job data", async () => {
    expect((await call("rm-rf", { authorization: `Bearer ${SECRET}` })).status).toBe(404);
    const bad = await call("project.recompute", { authorization: `Bearer ${SECRET}` }, "{not json");
    expect(bad.status).toBe(400);
    const invalid = await call("project.recompute", { authorization: `Bearer ${SECRET}` }, JSON.stringify({ projectId: "nope" }));
    expect(invalid.status).toBe(500);
  });
});

describe("queue", () => {
  it("collapses a burst of recompute requests for one project into one queued job", async () => {
    const payload = { workspaceId: "00000000-0000-4000-8000-0000000000a1", projectId: "00000000-0000-4000-8000-0000000000b1" };
    for (let i = 0; i < 5; i++) expect(await enqueueRecompute(payload)).toBe(true);
    const boss = await getBoss();
    // The worker is not running, so nothing has been picked up: the burst must be one job.
    const jobs = await boss.findJobs(QUEUE.projectRecompute, { key: payload.projectId });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toEqual(payload);
    await boss.deleteAllJobs(QUEUE.projectRecompute);
  });
});

describe("GET /api/health", () => {
  it("is public and says only whether the app and the database are up", async () => {
    const res = await health(new Request("http://localhost/api/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, db: true });
  });

  it("ignores a wrong secret, and shows queue depths, the dead-letter queue and timings only with the right one", async () => {
    const wrong = await health(new Request("http://localhost/api/health", { headers: { authorization: "Bearer not-the-secret-not-the-secret" } }));
    expect(await wrong.json()).toEqual({ ok: true, db: true });
    const res = await health(new Request("http://localhost/api/health", { headers: { authorization: `Bearer ${SECRET}` } }));
    const body = (await res.json()) as { ok: boolean; status: string; queues: Record<string, unknown>; deadLetter: { queued: number } };
    expect(body.status).toBe("ok");
    expect(Object.keys(body.queues).sort()).toEqual(["digest.weekly", "github.poll", "notion.poll", "notion.webhook", "notion.writeback", "project.recompute", "scores.monthly", "snapshots.daily"]);
    expect(body.deadLetter).toEqual({ queued: 0 });
  });
});

describe("notion queues", () => {
  it("a burst of webhook events for one connection collapses into one queued job", async () => {
    const { enqueueWebhookProcessing } = await import("../../src/server/notion/enqueue");
    const boss = await getBoss();
    await boss.deleteAllJobs(QUEUE.notionWebhook);
    const job = { workspaceId: "00000000-0000-4000-8000-0000000000a1", connectionId: "00000000-0000-4000-8000-0000000000c1" };
    for (let i = 0; i < 5; i++) await enqueueWebhookProcessing(job);
    expect(await boss.findJobs(QUEUE.notionWebhook, { key: job.connectionId })).toHaveLength(1);
    await boss.deleteAllJobs(QUEUE.notionWebhook);
  });
});

describe("dead-letter queue", () => {
  it("every work queue points at it, so a job that exhausts its retries is kept instead of lost", async () => {
    const boss = await getBoss();
    for (const name of QUEUE_NAMES) expect((await boss.getQueue(name))?.deadLetter).toBe(DEAD_LETTER_QUEUE);
    expect(await boss.getQueue(DEAD_LETTER_QUEUE)).toBeTruthy();
    // It is not a work queue: the cron route will not run it and the worker does not consume it.
    expect(isQueueName(DEAD_LETTER_QUEUE)).toBe(false);
  });

  it("a job that fails with no retries left lands in the dead-letter queue", async () => {
    const boss = await getBoss();
    const q = QUEUE.notionWriteback;
    await boss.deleteAllJobs(q);
    await boss.deleteAllJobs(DEAD_LETTER_QUEUE);
    const id = await boss.send(q, { poison: true }, { retryLimit: 0 });
    const [job] = await boss.fetch(q);
    expect(job.id).toBe(id);
    await boss.fail(q, job.id, { message: "boom" });
    const dead = await boss.fetch(DEAD_LETTER_QUEUE);
    expect(dead.length).toBe(1);
    expect(dead[0].data).toMatchObject({ poison: true });
    await boss.deleteAllJobs(DEAD_LETTER_QUEUE);
  });
});
