import { writeFileSync } from "node:fs";
import { config } from "dotenv";
import { eq, sql } from "drizzle-orm";
import { closeDb, getDb } from "../src/db/client";
import { listUserWorkspaces, withWorkspace } from "../src/db/rls";
import * as s from "../src/db/schema";
import { DEMO_EMAIL } from "../src/server/allowlist";
import { getDashboard, getProjectView } from "../src/server/services/project-view";
import { getMyScore } from "../src/server/services/score";
import type { Ctx } from "../src/server/services/types";

/**
 * Writes what the demo workspace displays (dashboard, every demo project's detail view, the demo user's score) as one
 * JSON file, so two builds of the app can be compared on the same database:
 *
 *   SEED_TODAY=2026-12-11 pnpm exec tsx scripts/snapshot-demo.ts out.json
 *
 * Read-only (`persist: false`); "now" is the end of SEED_TODAY. Volatile fields (computation timestamps, cache source)
 * are dropped so equal numbers give equal files.
 */
config({ path: ".env.local", quiet: true });

const out = process.argv[2] ?? "demo-snapshot.json";
const raw = process.env.SEED_TODAY ?? new Date().toISOString().slice(0, 10);
const now = new Date(`${raw}T23:00:00Z`);
const VOLATILE = new Set(["computedAt", "source", "generatedAt", "asOfAt"]);

function strip(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(strip);
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Map) return strip(Object.fromEntries(v));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) if (!VOLATILE.has(k)) o[k] = strip((v as Record<string, unknown>)[k]);
    return o;
  }
  return v;
}

async function main() {
  const email = (process.env.SEED_EMAIL ?? DEMO_EMAIL).trim().toLowerCase();
  const [u] = await getDb().select({ id: s.user.id }).from(s.user).where(eq(s.user.email, email));
  if (!u) throw new Error(`no user ${email}; run the seed first`);
  const [ws] = await listUserWorkspaces(u.id);
  if (!ws) throw new Error("no workspace");
  const ctx: Ctx = { userId: u.id, workspaceId: ws.workspaceId, role: ws.role as Ctx["role"] };
  const result = await withWorkspace(ctx, async (tx) => {
    const projects = await tx.select({ id: s.projects.id }).from(s.projects).where(sql`${s.projects.settings} ->> 'demo' = 'true'`).orderBy(s.projects.name);
    const dashboard = await getDashboard(tx, ctx, { now, persist: false });
    const views: Record<string, unknown> = {};
    for (const p of projects) views[p.id] = await getProjectView(tx, ctx, p.id, { now, persist: false });
    const score = await getMyScore(tx, ctx, {}, { now });
    // The two closed months before, which have a score number (the current month is usually "too early").
    const month = raw.slice(0, 7);
    const prev = (k: number) => {
      const [y, m] = month.split("-").map(Number) as [number, number];
      const i = y * 12 + (m - 1) - k;
      return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
    };
    const scoreClosed: Record<string, unknown> = {};
    for (const k of [1, 2]) scoreClosed[prev(k)] = await getMyScore(tx, ctx, { period: { month: prev(k) } }, { now });
    return { dashboard, views, score, scoreClosed };
  });
  writeFileSync(out, JSON.stringify(strip(result), null, 1));
  console.info(`wrote ${out}`);
}

main()
  .then(() => closeDb())
  .catch(async (err: unknown) => {
    console.error(err);
    await closeDb();
    process.exit(1);
  });
