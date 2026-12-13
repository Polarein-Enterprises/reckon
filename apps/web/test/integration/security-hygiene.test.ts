import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSql } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrate";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { pgError, closeDb, seedWorkspace, type Seeded } from "./helpers";

// RF4: dashboard index and retention, and the definer-function hardening. Checked on the migrated
// test database, after the migration run in global setup (which re-applies reckon_apply_security()).

let owner: ReturnType<typeof postgres>;
let A: Seeded;
beforeAll(async () => {
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  A = await seedWorkspace("hygiene");
});
afterAll(async () => {
  await owner.end({ timeout: 5 });
  await closeDb();
});

describe("definer functions", () => {
  it("every SECURITY DEFINER function in public pins search_path to pg_catalog, public, pg_temp (pg_temp last)", async () => {
    const rows = await owner<{ name: string; cfg: string[] | null }[]>`
      select p.proname as name, p.proconfig as cfg from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef`;
    expect(rows.length).toBeGreaterThan(8);
    for (const r of rows) expect(r.cfg, r.name).toContain("search_path=pg_catalog, public, pg_temp");
  });

  it("each is executable by reckon_app only, never by PUBLIC", async () => {
    const rows = await owner<{ name: string; pub: boolean; app: boolean }[]>`
      select p.proname as name, has_function_privilege('public', p.oid, 'execute') as pub, has_function_privilege('reckon_app', p.oid, 'execute') as app
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef`;
    for (const r of rows) {
      expect(r.pub, `${r.name} executable by PUBLIC`).toBe(false);
      expect(r.app, `${r.name} executable by reckon_app`).toBe(true);
    }
  });

  it("reckon_apply_security() cannot be called by PUBLIC or by the app role", async () => {
    const [r] = await owner<{ pub: boolean; app: boolean }[]>`
      select has_function_privilege('public', 'public.reckon_apply_security()', 'execute') as pub, has_function_privilege('reckon_app', 'public.reckon_apply_security()', 'execute') as app`;
    expect(r).toEqual({ pub: false, app: false });
    expect(await pgError(getSql()`call public.reckon_apply_security()`)).toMatch(/permission denied/);
  });

  it("the definer_functions policies are created by reckon_apply_security(), so they survive every re-run", async () => {
    // github_user_connections: migration 0016 (outside the procedure, which never drops it).
    const want = ["workspaces", "memberships", "share_links", "notion_webhook_slots", "notion_connections", "integrations", "invitations", "github_user_connections"];
    const policies = async () =>
      (await owner<{ t: string }[]>`select c.relname as t from pg_policy p join pg_class c on c.oid = p.polrelid where p.polname = 'definer_functions'`).map((r) => r.t).sort();
    expect(await policies()).toEqual([...want].sort());
    await runMigrations(process.env.DATABASE_OWNER_URL!); // a second run changes nothing
    expect(await policies()).toEqual([...want].sort());
  });
});

describe("latest forecast per project", () => {
  it("has an index on (workspace_id, project_id, computed_at desc) that the dashboard lookup can use", async () => {
    const [idx] = await owner<{ def: string }[]>`select indexdef as def from pg_indexes where indexname = 'project_forecasts_latest_idx'`;
    expect(idx.def).toMatch(/\(workspace_id, project_id, computed_at DESC\)/);
    const plan = await owner.begin(async (tx) => {
      await tx`set local enable_seqscan = off`;
      await tx`select set_config('app.workspace_id', ${A.workspaceId}, true)`;
      return tx.unsafe<{ "QUERY PLAN": string }[]>(
        `explain select result from project_forecasts pf where pf.workspace_id = '${A.workspaceId}' and pf.project_id = '${A.projectId}' order by pf.computed_at desc limit 1`,
      );
    });
    const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
    expect(text).toMatch(/project_forecasts_latest_idx/);
    expect(text).not.toMatch(/\bSort\b/); // the index delivers the order
  });

  it("keeps a project's 20 newest forecasts", async () => {
    await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, async (tx) => {
      for (let i = 0; i < 25; i++) {
        await tx.insert(s.projectForecasts).values({ workspaceId: A.workspaceId, projectId: A.projectId, inputHash: `hash-${String(i).padStart(2, "0")}`, computedAt: new Date(Date.UTC(2026, 0, 1, 0, i)), result: { i } });
      }
    });
    const rows = await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) => tx.select().from(s.projectForecasts).where(eq(s.projectForecasts.projectId, A.projectId)));
    expect(rows).toHaveLength(20);
    expect(rows.map((r) => r.inputHash).sort()[0]).toBe("hash-05"); // the five oldest are gone
    // Another project is unaffected: the rule is per project.
    const other = await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) => tx.execute(sql`select count(*)::int as n from project_forecasts where project_id <> ${A.projectId}::uuid`));
    expect(Number(Array.from(other)[0]?.n ?? 0)).toBe(0);
  });
});
