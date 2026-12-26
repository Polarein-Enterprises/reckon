import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { getWorkload } from "../../src/server/services/workload";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

/**
 * /workload was a static "No open work" page that never read tasks. getWorkload must list everyone's open work to a
 * founder and only the caller's own row to a member (MATH_SPEC 26.7), counting in_review tasks as open.
 */

const NOW = new Date("2026-12-15T12:00:00Z");
let f: Fixture;
let member: Ctx;

beforeAll(async () => {
  f = await newFixture("wl");
  const project = await newProject(f, { name: "Workload project" });
  member = await f.addMember("member");
  await f.run(async (tx, ctx) => {
    const ppl = await tx.select().from(s.people).where(eq(s.people.workspaceId, ctx.workspaceId));
    const personOf = (u: string) => ppl.find((p) => p.userId === u)!.id;
    const rows: [string, "todo" | "in_progress" | "in_review"][] = [
      [ctx.userId, "todo"],
      [ctx.userId, "in_review"],
      [member.userId, "in_progress"],
    ];
    for (const [who, status] of rows) {
      const [t] = await tx
        .insert(s.tasks)
        // Created before NOW: the default is the database's now(), and a task created after NOW is not open as of NOW.
        .values({ workspaceId: ctx.workspaceId, projectId: project.id, title: `${status}`, status, size: "M", createdAt: new Date("2026-12-01T09:00:00Z") })
        .returning({ id: s.tasks.id });
      await tx.insert(s.taskAssignees).values({ workspaceId: ctx.workspaceId, taskId: t!.id, personId: personOf(who) });
    }
  });
});
afterAll(closeDb);

describe("workload", () => {
  it("a founder sees every person's open work, in_review included", async () => {
    const w = await f.run((tx, ctx) => getWorkload(tx, ctx, { now: NOW }));
    expect(w.people.map((p) => p.openItems)).toEqual([2, 1]);
    expect(w.people[0]!.projects[0]!.projectName).toBe("Workload project");
    expect(w.asOf).not.toBeNull();
  });

  it("a member sees only their own row", async () => {
    const w = await f.run((tx, ctx) => getWorkload(tx, ctx, { now: NOW }), member);
    expect(w.people).toHaveLength(1);
    expect(w.people[0]!.displayName).toBe("wl member");
    expect(w.people[0]!.openItems).toBe(1);
  });
});
