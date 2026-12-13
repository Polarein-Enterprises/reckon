import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { closeDb, pgError, rows, seedWorkspace, type Seeded } from "./helpers";

let A: Seeded;
beforeAll(async () => {
  A = await seedWorkspace("append");
});
afterAll(closeDb);
const ctx = () => ({ workspaceId: A.workspaceId, userId: A.userId });

describe("append-only tables", () => {
  it("task_events: insert and select work", async () => {
    await withWorkspace(ctx(), async (tx) => {
      await tx.insert(s.taskEvents).values({
        workspaceId: A.workspaceId,
        projectId: A.projectId,
        taskId: A.taskId,
        kind: "status_changed",
        fromValue: "todo",
        toValue: "done",
        source: "manual",
      });
      const r = await rows(tx, sql`select * from task_events where task_id = ${A.taskId}`);
      expect(r.length).toBe(2);
    });
  });

  it("task_events: UPDATE and DELETE are denied for the app role", async () => {
    expect(await pgError(
      withWorkspace(ctx(), (tx) => tx.execute(sql`update task_events set kind = 'deleted' where task_id = ${A.taskId}`)),
    )).toMatch(/permission denied/i);
    expect(await pgError(
      withWorkspace(ctx(), (tx) => tx.execute(sql`delete from task_events where task_id = ${A.taskId}`)),
    )).toMatch(/permission denied/i);
    expect(await pgError(
      withWorkspace(ctx(), (tx) => tx.execute(sql`truncate task_events`)),
    )).toMatch(/permission denied/i);
  });

  it("activity_log: UPDATE and DELETE are denied", async () => {
    expect(await pgError(
      withWorkspace(ctx(), (tx) => tx.execute(sql`update activity_log set action = 'x'`)),
    )).toMatch(/permission denied/i);
    expect(await pgError(
      withWorkspace(ctx(), (tx) => tx.execute(sql`delete from activity_log`)),
    )).toMatch(/permission denied/i);
  });

  it("score_adjustments: UPDATE and DELETE are denied", async () => {
    expect(await pgError(
      withWorkspace(ctx(), (tx) => tx.execute(sql`update score_adjustments set delta = 0`)),
    )).toMatch(/permission denied/i);
    expect(await pgError(
      withWorkspace(ctx(), (tx) => tx.execute(sql`delete from score_adjustments`)),
    )).toMatch(/permission denied/i);
  });

  it("the app role has no DELETE on workspaces", async () => {
    expect(await pgError(
      withWorkspace(ctx(), (tx) => tx.execute(sql`delete from workspaces where id = ${A.workspaceId}`)),
    )).toMatch(/permission denied/i);
  });
});
