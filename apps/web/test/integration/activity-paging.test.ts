import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import * as s from "../../src/db/schema";
import { getActivity } from "../../src/server/services/project-view";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

/**
 * ACTR: review of F4's activity paging (server/actions/activity.ts, services/project-view.ts getActivity).
 */

let access: Ctx | null = null;
vi.mock("../../src/server/session", () => ({
  requireWorkspace: async () => {
    if (!access) throw new Error("signed out");
    return access;
  },
}));
const { loadProjectActivity } = await import("../../src/server/actions/activity");

let f: Fixture;
let projectId: string;
let otherProjectId: string;
let taskId: string;
/** All event ids in the project, newest first by (time, id). */
let expected: string[];

beforeAll(async () => {
  f = await newFixture("actr");
  projectId = (await newProject(f, { name: "Paged project" })).id;
  otherProjectId = (await newProject(f, { name: "Other project" })).id;
  await f.run(async (tx, ctx) => {
    const [t] = await tx.insert(s.tasks).values({ workspaceId: ctx.workspaceId, projectId, title: "Busy task" }).returning();
    taskId = t.id;
    // 12 events inside one millisecond (microseconds apart), 6 that share one exact instant, and a check-in
    // and a baseline in the same millisecond: everything the cursor has to tell apart.
    const base = "2026-12-01 10:00:00.123";
    for (let us = 0; us < 12; us++) {
      await tx.execute(sql`insert into task_events (workspace_id, project_id, task_id, kind, source, occurred_at)
        values (${ctx.workspaceId}, ${projectId}, ${taskId}, 'status_changed', 'manual', ${`${base}${String(100 + us * 50).padStart(3, "0")}+00`}::timestamptz)`);
    }
    for (let i = 0; i < 6; i++) {
      await tx.execute(sql`insert into task_events (workspace_id, project_id, task_id, kind, source, occurred_at)
        values (${ctx.workspaceId}, ${projectId}, ${taskId}, 'due_changed', 'manual', '2026-12-01 09:00:00.000001+00'::timestamptz)`);
    }
    await tx.execute(sql`insert into status_updates (workspace_id, project_id, author_user_id, note, created_at)
      values (${ctx.workspaceId}, ${projectId}, ${ctx.userId}, 'check-in', '2026-12-01 10:00:00.123321+00'::timestamptz)`);
    // Noise in another project that must never show up.
    await tx.insert(s.taskEvents).values({ workspaceId: ctx.workspaceId, projectId: otherProjectId, taskId: (await tx.insert(s.tasks).values({ workspaceId: ctx.workspaceId, projectId: otherProjectId, title: "elsewhere" }).returning())[0]!.id, kind: "created", source: "manual" });
  });
  const rows = await f.run((tx) =>
    tx.execute<{ id: string }>(sql`
      select id from (
        select id, occurred_at as at from task_events where project_id = ${projectId}
        union all select id, created_at from status_updates where project_id = ${projectId}
        union all select id, created_at from project_baselines where project_id = ${projectId}
      ) x order by at desc, id desc`),
  );
  expected = Array.from(rows).map((r) => r.id);
});
afterAll(closeDb);

async function pageThrough(limit: number) {
  const seen: string[] = [];
  let before: string | null = null;
  for (let guard = 0; guard < 100; guard++) {
    const page = await f.run((tx, ctx) => getActivity(tx, ctx, projectId, { limit, before }));
    seen.push(...page.items.map((i) => i.id));
    if (!page.nextCursor) return seen;
    before = page.nextCursor;
  }
  throw new Error("paging did not end");
}

describe("ACTR: activity paging", () => {
  it("visits every row exactly once, in order, at any page size (microsecond ties included)", async () => {
    expect(expected.length).toBeGreaterThanOrEqual(19);
    for (const limit of [1, 2, 3, 5, 7, 100]) {
      // Before the fix the cursor kept milliseconds only: rows inside the last row's millisecond were skipped.
      expect(await pageThrough(limit)).toEqual(expected);
    }
  });

  it("the kind filter pages the same way", async () => {
    const all: string[] = [];
    let before: string | null = null;
    do {
      const page = await f.run((tx, ctx) => getActivity(tx, ctx, projectId, { kinds: ["checkin"], limit: 1, before }));
      all.push(...page.items.map((i) => i.id));
      expect(page.items.every((i) => i.kind === "checkin")).toBe(true);
      before = page.nextCursor;
    } while (before);
    expect(all).toHaveLength(1);
  });

  it("a malformed cursor is a validation error, not a database error", async () => {
    access = f.ctx;
    for (const before of ["2026", Buffer.from("2026|x").toString("base64url"), Buffer.from(`tomorrow|${randomUUID()}`).toString("base64url"), Buffer.from(`2026-12-01T10:00:00Z|${randomUUID()}|x`).toString("base64url")]) {
      const r = await loadProjectActivity({ projectId, before });
      expect(r.ok ? "ok" : r.error.code).toBe("validation");
    }
  });

  it("limits and inputs are bounded by the action", async () => {
    access = f.ctx;
    for (const bad of [{ projectId, limit: 0 }, { projectId, limit: 101 }, { projectId, limit: 2.5 }, { projectId, kinds: ["nope"] }, { projectId: "not-a-uuid" }, { projectId, before: "x".repeat(201) }]) {
      const r = await loadProjectActivity(bad);
      expect(r.ok ? "ok" : r.error.code).toBe("validation");
    }
    const ok = await loadProjectActivity({ projectId, limit: 100 });
    expect(ok.ok && ok.data.items.length).toBe(expected.length);
  });

  it("a guest reads only projects they belong to; another workspace's project is not found", async () => {
    const guest = await f.addMember("guest");
    access = guest;
    const r = await loadProjectActivity({ projectId });
    expect(r.ok ? "ok" : r.error.code).toBe("not_found");
    await f.run((tx, ctx) => tx.insert(s.projectMembers).values({ workspaceId: ctx.workspaceId, projectId, userId: guest.userId, role: "viewer" }));
    const r2 = await loadProjectActivity({ projectId, limit: 100 });
    expect(r2.ok && r2.data.items.map((i) => i.id)).toEqual(expected);

    const g = await newFixture("actr-other");
    access = g.ctx;
    const r3 = await loadProjectActivity({ projectId });
    expect(r3.ok ? "ok" : r3.error.code).toBe("not_found");
    access = null;
  });
});
