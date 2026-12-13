import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSql } from "../../src/db/client";
import { listUserWorkspaces, withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { closeDb, pgError, rows, seedWorkspace, type Seeded } from "./helpers";

let A: Seeded;
let B: Seeded;

beforeAll(async () => {
  A = await seedWorkspace("alice");
  B = await seedWorkspace("bob");
});
afterAll(closeDb);

const ctx = (x: Seeded) => ({ workspaceId: x.workspaceId, userId: x.userId });

// Tables that carry workspace rows we seeded.
const SEEDED_TABLES = [
  "workspaces",
  "memberships",
  "people",
  "projects",
  "milestones",
  "tasks",
  "task_assignees",
  "task_events",
  "activity_log",
  "status_updates",
] as const;

describe("row level security", () => {
  it("connects as a role that owns nothing and cannot bypass RLS", async () => {
    const role = await getSql()`select current_user, rolsuper, rolbypassrls from pg_roles where rolname = current_user`;
    expect(role[0]).toMatchObject({ current_user: "reckon_app", rolsuper: false, rolbypassrls: false });
    const owned = await getSql()`
      select count(*)::int as n from pg_class where relowner = (select oid from pg_roles where rolname = current_user)`;
    expect(owned[0].n).toBe(0);
  });

  it("every table with a workspace_id has RLS enabled and forced, and a policy", async () => {
    const t = await getSql()`
      select c.relname, c.relrowsecurity, c.relforcerowsecurity,
        exists (select 1 from pg_policies p where p.tablename = c.relname and p.policyname = 'workspace_isolation') as has_policy
      from pg_class c
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'`;
    expect(t.length).toBeGreaterThan(25);
    for (const row of t) {
      expect(row, String(row.relname)).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true, has_policy: true });
    }
    const ws = await getSql()`select relrowsecurity, relforcerowsecurity from pg_class where relname = 'workspaces'`;
    expect(ws[0]).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
  });

  it("with workspace A context, select * from tasks returns only A's rows", async () => {
    await withWorkspace(ctx(A), async (tx) => {
      const r = await rows<{ id: string; workspace_id: string }>(tx, sql`select * from tasks`);
      expect(r.map((x) => x.id)).toEqual([A.taskId]);
      expect(r.every((x) => x.workspace_id === A.workspaceId)).toBe(true);
    });
  });

  it.each(SEEDED_TABLES)("a crafted query for workspace B's rows in %s returns nothing under A", async (table) => {
    await withWorkspace(ctx(A), async (tx) => {
      const col = table === "workspaces" ? "id" : "workspace_id";
      const r = await rows(tx, sql.raw(`select * from ${table} where ${col} = '${B.workspaceId}'`));
      expect(r).toHaveLength(0);
      const all = await rows<Record<string, unknown>>(tx, sql.raw(`select * from ${table}`));
      expect(all.length).toBeGreaterThan(0);
      for (const row of all) expect(row[col]).toBe(A.workspaceId);
    });
  });

  it("cannot insert a row with another workspace's id", async () => {
    expect(await pgError(
      withWorkspace(ctx(A), (tx) =>
        tx.insert(s.tasks).values({ workspaceId: B.workspaceId, projectId: B.projectId, title: "smuggled" }),
      ),
    )).toMatch(/row-level security/i);
    expect(await pgError(
      withWorkspace(ctx(A), (tx) => tx.insert(s.workspaces).values({ id: B.workspaceId, name: "dup" })),
    )).toMatch(/./);
  });

  it("cannot update or delete another workspace's rows", async () => {
    await withWorkspace(ctx(A), async (tx) => {
      const upd = await tx.execute(sql`update tasks set title = 'hacked' where id = ${B.taskId} returning id`);
      expect(Array.from(upd)).toHaveLength(0);
      const del = await tx.execute(sql`delete from tasks where id = ${B.taskId} returning id`);
      expect(Array.from(del)).toHaveLength(0);
      const ws = await tx.execute(sql`update workspaces set name = 'hacked' where id = ${B.workspaceId} returning id`);
      expect(Array.from(ws)).toHaveLength(0);
    });
    await withWorkspace(ctx(B), async (tx) => {
      const r = await rows<{ title: string }>(tx, sql`select title from tasks where id = ${B.taskId}`);
      expect(r[0].title).toBe("task bob");
    });
  });

  it("cannot move a row into another workspace by updating workspace_id", async () => {
    expect(await pgError(
      withWorkspace(ctx(A), (tx) =>
        tx.execute(sql`update projects set workspace_id = ${B.workspaceId} where id = ${A.projectId}`),
      ),
    )).toMatch(/./);
  });

  it("composite FKs reject a row that points at another workspace's parent", async () => {
    expect(await pgError(
      withWorkspace(ctx(A), (tx) =>
        tx.insert(s.tasks).values({ workspaceId: A.workspaceId, projectId: B.projectId, title: "cross-linked" }),
      ),
    )).toMatch(/foreign key/i);
  });

  it("with no context set, nothing is visible (fresh connection)", async () => {
    for (const table of SEEDED_TABLES) {
      const r = await getSql().unsafe(`select count(*)::int as n from ${table}`);
      expect(r[0].n, table).toBe(0);
    }
  });

  it("with no context, nothing is visible even after a transaction set it locally on the same connection", async () => {
    const one = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      await one.begin(async (tx) => {
        await tx`select set_config('app.workspace_id', ${A.workspaceId}, true)`;
        expect((await tx`select count(*)::int as n from tasks`)[0].n).toBe(1);
      });
      // The GUC now reverts to '' on this connection; the policy must treat it as no workspace, not error.
      expect((await one`select count(*)::int as n from tasks`)[0].n).toBe(0);
      expect((await one`select count(*)::int as n from workspaces`)[0].n).toBe(0);
    } finally {
      await one.end({ timeout: 5 });
    }
  });

  it("a malformed workspace id is rejected before it reaches SQL", async () => {
    await expect(withWorkspace({ workspaceId: "x' or '1'='1", userId: null }, async () => 1)).rejects.toThrow(/UUID/);
  });

  it("the app role cannot create tables or switch RLS off", async () => {
    await expect(getSql().unsafe(`create table evil (id int)`)).rejects.toThrow();
    await expect(getSql().unsafe(`alter table tasks disable row level security`)).rejects.toThrow();
  });
});

describe("app_user_workspaces", () => {
  it("returns the user's own workspaces and role", async () => {
    const list = await listUserWorkspaces(A.userId);
    expect(list).toEqual([{ workspaceId: A.workspaceId, workspaceName: "ws alice", role: "founder" }]);
  });

  it("returns nothing when app.user_id does not match the requested user", async () => {
    const r = await getSql().begin(async (tx) => {
      await tx`select set_config('app.user_id', ${A.userId}, true)`;
      return tx`select * from app_user_workspaces(${B.userId}::uuid)`;
    });
    expect(r).toHaveLength(0);
    const r2 = await getSql()`select * from app_user_workspaces(${A.userId}::uuid)`;
    expect(r2).toHaveLength(0);
  });

  it("the definer bypass is not usable outside the function", async () => {
    // Direct reads of memberships without context stay empty.
    const r = await getSql()`select count(*)::int as n from memberships`;
    expect(r[0].n).toBe(0);
  });
});
