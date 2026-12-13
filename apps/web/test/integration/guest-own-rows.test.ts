import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import * as SC from "../../src/server/services/score";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

vi.hoisted(() => {
  process.env.FEATURE_PHASE2 = "true";
});

/**
 * RV3 (R2-9): guest_project_scope required project_id IS NOT NULL, so a guest could not read their own
 * frozen monthly score (score_entries.project_id is null) and their frozen months were recomputed live.
 * Migration 0012 lets a guest read project-less rows that are their own, and nobody else's.
 */

const NOW = new Date("2026-12-15T12:00:00Z");
const at = (d: string, hm = "10:00:00") => new Date(`2026-11-${d}T${hm}Z`);

let f: Fixture;
let guest: Ctx;
let other: Ctx;
let taskId: string;

beforeAll(async () => {
  f = await newFixture("rv3");
  const project = await newProject(f, { name: "Client project" });
  guest = await f.addMember("guest");
  other = await f.addMember("member");
  await f.run(async (tx, ctx) => {
    await tx.insert(s.projectMembers).values({ workspaceId: ctx.workspaceId, projectId: project.id, userId: guest.userId, role: "editor" });
    const people = await tx.select().from(s.people).where(eq(s.people.workspaceId, ctx.workspaceId));
    const personOf = (u: string) => people.find((p) => p.userId === u)!.id;
    // Two November tasks each for the guest and the other member, both on time.
    for (const [who, key] of [
      [guest.userId, "g"],
      [other.userId, "o"],
    ] as const) {
      for (const d of ["04", "11"]) {
        const id = randomUUID();
        if (who === guest.userId && d === "04") taskId = id;
        await tx.insert(s.tasks).values({
          workspaceId: ctx.workspaceId,
          id,
          projectId: project.id,
          title: `${key}-${d}`,
          status: "done",
          size: "M",
          startedAt: at("02"),
          completedAt: at(d, "15:00:00"),
          dueDate: "2026-11-20",
          createdAt: at("02", "09:00:00"),
        });
        await tx.insert(s.taskAssignees).values({ workspaceId: ctx.workspaceId, taskId: id, personId: personOf(who) });
        await tx.insert(s.taskEvents).values([
          { workspaceId: ctx.workspaceId, projectId: project.id, taskId: id, kind: "created", source: "system", occurredAt: at("02", "09:00:00") },
          { workspaceId: ctx.workspaceId, projectId: project.id, taskId: id, kind: "status_changed", fromValue: "todo", toValue: "in_progress", actorUserId: who, occurredAt: at("02") },
          { workspaceId: ctx.workspaceId, projectId: project.id, taskId: id, kind: "status_changed", fromValue: "in_progress", toValue: "done", actorUserId: who, occurredAt: at(d, "15:00:00") },
        ]);
      }
    }
  });
  // Score notifications come from the monthly job (no user): since 0018 a signed-in user inserts only as the actor.
  await withWorkspace({ workspaceId: f.workspaceId, userId: null }, (tx) =>
    tx.insert(s.notifications).values([
      { workspaceId: f.workspaceId, userId: guest.userId, projectId: null, kind: "score.frozen", title: "Your November score is final" },
      { workspaceId: f.workspaceId, userId: other.userId, projectId: null, kind: "score.frozen", title: "Someone else's note" },
    ]),
  );
  const rec = await f.run((tx) => SC.recordScorePeriod(tx, f.workspaceId, "2026-11", { now: NOW }));
  expect(rec).toMatchObject({ status: "recorded", entries: 2 });
});
afterAll(closeDb);

describe("RV3: a guest reads project-less rows that are their own", () => {
  it("a guest's frozen month reads the frozen entry, not a live recompute", async () => {
    const frozenScore = (await f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), guest)).score;
    // Reopen one of the guest's November tasks: a live recompute would now differ.
    await f.run((tx) => tx.update(s.tasks).set({ status: "todo", completedAt: null }).where(eq(s.tasks.id, taskId)));
    const my = await f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), guest);
    // Before 0012: frozen false, score recomputed from the reopened task.
    expect(my.frozen).toBe(true);
    expect(my.score).toBe(frozenScore);
    expect(my.score).not.toBeNull();
  });

  it("sees only their own frozen entry and their own workspace-level notifications", async () => {
    const entries = await f.run((tx) => tx.select({ personId: s.scoreEntries.personId }).from(s.scoreEntries), guest);
    expect(entries).toHaveLength(1);
    const notes = await f.run((tx) => tx.select({ title: s.notifications.title }).from(s.notifications), guest);
    expect(notes.map((n) => n.title)).toEqual(["Your November score is final"]);
    // A full member still reads every entry (the guest rule does not apply to them).
    const all = await f.run((tx) => tx.select({ personId: s.scoreEntries.personId }).from(s.scoreEntries), other);
    expect(all).toHaveLength(2);
  });
});
