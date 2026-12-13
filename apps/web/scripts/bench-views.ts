import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "../src/db/client";
import { withWorkspace } from "../src/db/rls";
import { getDashboard, getProjectView } from "../src/server/services/project-view";
import { getMyScore } from "../src/server/services/score";
import type { Ctx } from "../src/server/services/types";

/**
 * Latency of the heaviest page reads (project page, dashboard, /score) on the seeded demo project (dev tool, not a test):
 *
 *   BENCH_NOW=2026-12-11T23:00:00Z BENCH_RUNS=40 pnpm bench:views
 *
 * Runs each read in a read-only transaction as the demo founder, exactly as the pages do (persist: false), after
 * one warm-up call (its time printed as "first call": a cold process, so in-process caches are empty), and prints
 * p50 / p90 / max in milliseconds. Pin BENCH_NOW to the seed's SEED_TODAY so the cached
 * forecast is used, as it is on a real page load the same day.
 */
config({ path: ".env.local", quiet: true });

const RUNS = Number(process.env.BENCH_RUNS ?? 40);
const NOW = process.env.BENCH_NOW ? new Date(process.env.BENCH_NOW) : new Date();

function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] as number;
}

async function time(label: string, fn: () => Promise<unknown>) {
  const c0 = performance.now();
  await fn();
  const first = performance.now() - c0;
  const ms: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    await fn();
    ms.push(performance.now() - t0);
  }
  const f = (x: number) => String(Math.round(x * 10) / 10);
  console.info(`${label.padEnd(16)} p50 ${f(pct(ms, 0.5))} ms  p90 ${f(pct(ms, 0.9))} ms  max ${f(Math.max(...ms))} ms  (${RUNS} runs; first call ${f(first)} ms)`);
}

/**
 * Two variants alternated in one loop, so machine load hits both alike: p50 of each and the p50 of the paired
 * differences (BENCH_PAIRED=1).
 */
async function paired(label: string, a: () => Promise<unknown>, b: () => Promise<unknown>) {
  await a();
  await b();
  const da: number[] = [];
  const db: number[] = [];
  const diff: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    await a();
    const t1 = performance.now();
    await b();
    const t2 = performance.now();
    da.push(t1 - t0);
    db.push(t2 - t1);
    diff.push(t1 - t0 - (t2 - t1));
  }
  const f = (x: number) => String(Math.round(x * 10) / 10);
  console.info(`${label.padEnd(16)} with p50 ${f(pct(da, 0.5))} ms  without p50 ${f(pct(db, 0.5))} ms  paired difference p50 ${f(pct(diff, 0.5))} ms  (${RUNS} pairs)`);
}

async function main() {
  // RLS hides every row without a workspace context, so find the demo project through the definer function first.
  const ids = Array.from(await getDb().execute<{ id: string }>(sql`select t.id from app_list_workspace_ids() as t(id)`)).map((r) => r.id);
  for (const workspaceId of ids) {
    const found = await withWorkspace({ workspaceId, userId: null }, async (tx) =>
      Array.from(
        await tx.execute<{ project_id: string; user_id: string }>(sql`
          select p.id as project_id, m.user_id
          from projects p join memberships m on m.workspace_id = p.workspace_id and m.role = 'founder'
          where p.workspace_id = ${workspaceId} and (p.settings ->> 'demo') = 'true'
          limit 1`),
      ),
    );
    const hit = found[0];
    if (!hit) continue;
    const ctx: Ctx = { workspaceId, userId: hit.user_id, role: "founder" };
    const ro = { readOnly: true } as const;
    await time("getProjectView", () => withWorkspace(ctx, (tx) => getProjectView(tx, ctx, hit.project_id, { now: NOW, persist: false }), ro));
    await time("getDashboard", () => withWorkspace(ctx, (tx) => getDashboard(tx, ctx, { now: NOW, persist: false }), ro));
    await time("getMyScore", () => withWorkspace(ctx, (tx) => getMyScore(tx, ctx, {}, { now: NOW }), ro));
    if (process.env.BENCH_PAIRED === "1") {
      // The cost of the MATH_SPEC 19-20 measures on the project page (cached measures + per-task signals).
      await paired(
        "measures",
        () => withWorkspace(ctx, (tx) => getProjectView(tx, ctx, hit.project_id, { now: NOW, persist: false }), ro),
        () => withWorkspace(ctx, (tx) => getProjectView(tx, ctx, hit.project_id, { now: NOW, persist: false, measures: false }), ro),
      );
    }
    return;
  }
  console.error("No demo project found. Run pnpm db:seed first.");
  process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
