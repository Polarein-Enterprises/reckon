import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withWorkspace, type Tx } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { suggestDifficulty } from "../../src/server/ai/difficulty";
import { ServiceError } from "../../src/server/result";
import * as D from "../../src/server/services/difficulty";
import { createCheckin } from "../../src/server/services/checkins";
import { createProject } from "../../src/server/services/projects";
import * as T from "../../src/server/services/tasks";
import type { Ctx } from "../../src/server/services/types";
import { closeDb, pgError } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

// Manager decisions on the R5 open items: OWN1 task ownership, rework is the reviewer's or a lead's, database-level
// hardening (workspace GitHub token, notification inserts, the public share context) and DR1 stored reasons.

let f: Fixture;
let projectId: string;
let member: Ctx, member2: Ctx, lead: Ctx, phase2Lead: Ctx, admin: Ctx;
const personOf = new Map<string, string>();
afterAll(closeDb);

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ServiceError ? e.code : String(e);
  }
}
async function rejects(p: Promise<unknown>): Promise<ServiceError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ServiceError) return e;
    throw e;
  }
  throw new Error("expected a ServiceError");
}
const task = (id: string) => f.run(async (tx) => (await tx.select().from(s.tasks).where(eq(s.tasks.id, id)))[0]!);
const newTask = (title: string, as: Ctx = f.ctx, assignee?: Ctx) =>
  f.run((tx, ctx) => T.createTask(tx, ctx, projectId, { title, assigneeIds: assignee ? [personOf.get(assignee.userId)!] : undefined }), as);

beforeAll(async () => {
  f = await newFixture("r5h");
  [member, member2, lead, phase2Lead, admin] = await Promise.all([f.addMember("member"), f.addMember("member"), f.addMember("team_lead"), f.addMember("member"), f.addMember("admin")]);
  projectId = (await newProject(f)).id;
  await f.run((tx, ctx) => tx.insert(s.projectLeads).values({ workspaceId: ctx.workspaceId, projectId, userId: phase2Lead.userId }));
  for (const p of await f.run((tx) => tx.select({ id: s.people.id, userId: s.people.userId }).from(s.people))) if (p.userId) personOf.set(p.userId, p.id);
});

describe("OWN1: who edits which task", () => {
  it("a member creates tasks and edits the ones they created or are assigned to, and no others", async () => {
    const mine = await newTask("Mine", member);
    const assigned = await newTask("Assigned to me", f.ctx, member);
    const theirs = await newTask("Someone else's", f.ctx, member2);
    expect(await code(f.run((tx, c) => T.updateTask(tx, c, { taskId: mine.id, title: "Mine, renamed", status: "in_progress" }), member))).toBe("ok");
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, assigned.id, "in_progress"), member))).toBe("ok");
    const e = await rejects(f.run((tx, c) => T.setTaskStatus(tx, c, theirs.id, "done"), member));
    expect(e.code).toBe("forbidden");
    expect(e.message).toContain(`${theirs.key} Someone else's`);
    // Deleting, assigning yourself, dependencies and recurrence are edits too.
    expect(await code(f.run((tx, c) => T.deleteTask(tx, c, theirs.id), member))).toBe("forbidden");
    expect(await code(f.run((tx, c) => T.addAssignee(tx, c, { taskId: theirs.id, personId: personOf.get(member.userId)! }), member))).toBe("forbidden");
    expect(await code(f.run((tx, c) => T.addDependency(tx, c, { taskId: theirs.id, dependsOnTaskId: mine.id }), member))).toBe("forbidden");
    expect((await task(theirs.id)).status).toBe("todo");
  });

  it("founders, admins, team leads, the project owner and the Phase 2 lead edit every task", async () => {
    const t = await newTask("Anyone's", member2);
    for (const who of [f.ctx, admin, lead, phase2Lead]) {
      expect(await code(f.run((tx, c) => T.updateTask(tx, c, { taskId: t.id, description: `by ${who.role}` }), who))).toBe("ok");
    }
    const owned = await f.run(async (tx, c) => (await createProject(tx, c, { name: "Member's own", progressMethod: "manual" })).project, member);
    const inOwned = await f.run((tx, c) => T.createTask(tx, c, owned.id, { title: "Founder's task in it" }));
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, inOwned.id, "in_progress"), member))).toBe("ok");
  });

  it("a bulk move or check-in move with any task the member may not edit is refused whole, naming those tasks", async () => {
    const a = await newTask("Bulk mine", member);
    const b = await newTask("Bulk theirs", f.ctx, member2);
    const e = await rejects(f.run((tx, c) => T.moveTasks(tx, c, projectId, [{ taskId: a.id, status: "in_progress" }, { taskId: b.id, status: "in_progress" }]), member));
    expect(e.code).toBe("forbidden");
    expect(e.message).toContain(`${b.key} Bulk theirs`);
    expect(e.message).not.toContain("Bulk mine");
    expect((await task(a.id)).status).toBe("todo");
    const ci = await rejects(f.run((tx, c) => createCheckin(tx, c, { projectId, note: "moving", taskMoves: [{ taskId: b.id, status: "done" }] }), member));
    expect(ci.code).toBe("forbidden");
    expect((await task(b.id)).status).toBe("todo");
    expect(await code(f.run((tx, c) => T.moveTasks(tx, c, projectId, [{ taskId: a.id, status: "in_progress" }]), member))).toBe("ok");
  });

  it("board drag: moving your card among others' is fine; a move that changes another's status is refused", async () => {
    const mine = await newTask("Drag mine", member);
    const other = await newTask("Drag theirs", f.ctx, member2);
    // Both into in_review: the other task's status would change.
    expect(await code(f.run((tx, c) => T.reorderTasks(tx, c, { projectId, orderedIds: [mine.id, other.id], status: "in_review" }), member))).toBe("forbidden");
    expect((await task(other.id)).status).toBe("todo");
    await f.run((tx, c) => T.setTaskStatus(tx, c, other.id, "in_review"));
    // Now only mine moves; the other card only changes position.
    expect(await code(f.run((tx, c) => T.reorderTasks(tx, c, { projectId, orderedIds: [mine.id, other.id], status: "in_review" }), member))).toBe("ok");
    expect((await task(mine.id)).status).toBe("in_review");
  });
});

describe("rework is set by the task's reviewer or a lead", () => {
  it("the assignee cannot; a reviewer who is not an assignee can (rework only); a lead can", async () => {
    const t = await newTask("Rework me", member, member);
    await f.run((tx, c) => T.updateTask(tx, c, { taskId: t.id, reviewerPersonId: personOf.get(member2.userId)! }), member);
    for (const patch of [{ revisions: 0 }, { reworkConfirmed: true }, { reworkReason: "none" }]) {
      expect(await code(f.run((tx, c) => T.updateTask(tx, c, { taskId: t.id, ...patch }), member))).toBe("forbidden");
    }
    // member2 reviews: rework yes, other fields of a task they neither created nor are assigned to, no.
    expect(await code(f.run((tx, c) => T.updateTask(tx, c, { taskId: t.id, revisions: 2, reworkConfirmed: true, reworkReason: "Two rounds" }), member2))).toBe("ok");
    expect(await code(f.run((tx, c) => T.updateTask(tx, c, { taskId: t.id, title: "Hijacked" }), member2))).toBe("forbidden");
    expect(await task(t.id)).toMatchObject({ revisions: 2, reworkConfirmed: true, reworkReason: "Two rounds", title: "Rework me" });
    expect(await code(f.run((tx, c) => T.updateTask(tx, c, { taskId: t.id, revisions: 3 }), lead))).toBe("ok");
  });

  it("a reviewer who is also an assignee cannot rate their own rework, and a member cannot set it when logging a task", async () => {
    const t = await newTask("Self review", member, member);
    await f.run((tx, c) => T.updateTask(tx, c, { taskId: t.id, reviewerPersonId: personOf.get(member.userId)! }), member);
    expect(await code(f.run((tx, c) => T.updateTask(tx, c, { taskId: t.id, revisions: 0 }), member))).toBe("forbidden");
    expect(await code(f.run((tx, c) => T.createTask(tx, c, projectId, { title: "Pre-rated", revisions: 0, reworkConfirmed: true }), member))).toBe("forbidden");
    expect(await code(f.run((tx, c) => T.createTask(tx, c, projectId, { title: "Lead pre-rated", revisions: 1 }), lead))).toBe("ok");
  });
});

describe("database-level hardening (0018)", () => {
  const as = <R>(who: Ctx | null, fn: (tx: Tx) => Promise<R>, publicShare = false) =>
    withWorkspace({ workspaceId: f.workspaceId, userId: who?.userId ?? null }, fn, publicShare ? { readOnly: true, publicShare } : {});

  beforeAll(async () => {
    await as(f.ctx, (tx) => tx.insert(s.githubIntegrations).values({ workspaceId: f.workspaceId, encryptedToken: "v1.not-a-real-token", accountLogin: "acme" }));
    await as(member, async (tx) => {
      await tx.insert(s.githubUserConnections).values({ workspaceId: f.workspaceId, userId: member.userId, personId: personOf.get(member.userId)!, encryptedToken: "v1.x", githubLogin: "mem" });
      await tx.insert(s.personIdentities).values({ workspaceId: f.workspaceId, value: "mem@example.test", personId: personOf.get(member.userId)! });
    });
    await as(null, (tx) => tx.insert(s.notifications).values({ workspaceId: f.workspaceId, userId: member.userId, kind: "test", title: "For the member" }));
  });

  it("members cannot read or write the workspace GitHub token row; founders, admins and jobs can", async () => {
    const count = (who: Ctx | null) => as(who, async (tx) => (await tx.select({ id: s.githubIntegrations.id }).from(s.githubIntegrations)).length);
    expect(await count(member)).toBe(0);
    expect(await count(lead)).toBe(0);
    expect(await count(f.ctx)).toBe(1);
    expect(await count(admin)).toBe(1);
    expect(await count(null)).toBe(1); // the poller
    expect(await pgError(as(member, (tx) => tx.insert(s.githubIntegrations).values({ workspaceId: f.workspaceId, encryptedToken: "x", accountLogin: "x" })))).toMatch(/row-level security/);
  });

  it("a user inserts a notification only as its actor, to a member of the workspace; jobs insert freely", async () => {
    const outsider = randomUUID();
    const insert = (actor: string | null, recipient: string) =>
      as(member, (tx) => tx.insert(s.notifications).values({ workspaceId: f.workspaceId, userId: recipient, actorUserId: actor, kind: "x", title: "Forged" }));
    expect(await pgError(insert(null, member2.userId))).toMatch(/actor_is_caller_insert/);
    expect(await pgError(insert(member2.userId, lead.userId))).toMatch(/actor_is_caller_insert/);
    expect(await pgError(insert(member.userId, outsider))).toMatch(/actor_is_caller_insert|foreign key/);
    await insert(member.userId, member2.userId); // what the notifications service writes
    await as(null, (tx) => tx.insert(s.notifications).values({ workspaceId: f.workspaceId, userId: lead.userId, kind: "health_change", title: "From a job" }));
  });

  it("the public share context reads none of the own-row tables (token, connections, identities, notifications)", async () => {
    const counts = (publicShare: boolean) =>
      as(
        null,
        async (tx) => ({
          integrations: (await tx.select({ id: s.githubIntegrations.id }).from(s.githubIntegrations)).length,
          connections: (await tx.select({ id: s.githubUserConnections.id }).from(s.githubUserConnections)).length,
          identities: (await tx.select({ id: s.personIdentities.id }).from(s.personIdentities)).length,
          notifications: (await tx.select({ id: s.notifications.id }).from(s.notifications)).length,
          tasks: (await tx.select({ id: s.tasks.id }).from(s.tasks)).length,
        }),
        publicShare,
      );
    const job = await counts(false);
    expect(Math.min(job.integrations, job.connections, job.identities, job.notifications)).toBeGreaterThan(0);
    const share = await counts(true);
    expect(share).toMatchObject({ integrations: 0, connections: 0, identities: 0, notifications: 0 });
    expect(share.tasks).toBe(job.tasks); // project data the share page needs is unchanged
  });
});

describe("DR1: suggestion reasons are stored", () => {
  const noAi = { suggest: (i: Parameters<typeof suggestDifficulty>[0]) => suggestDifficulty(i, { apiKey: null }) };

  it("keeps the reasons with the suggestion and in the task DTO; a lead change drops only the changed factor's reason", async () => {
    const t = await newTask("Migrate the billing database with zero downtime", member, member);
    const sug = await D.suggestDifficultyForTask(member, t.id, noAi);
    expect(sug.stored).toBe(true);
    const [dto] = await f.run((tx, c) => T.loadTaskDtos(tx, c, { ids: [t.id] }), member);
    expect(dto.difficultyReasons).toEqual(sug.reasons);
    expect(dto).toMatchObject({ difficulty: sug.difficulty, difficultySource: sug.source, createdByUserId: member.userId });

    const changed = { ...sug.difficulty, scope: sug.difficulty.scope === 5 ? 4 : sug.difficulty.scope + 1 };
    const confirmed = await f.run((tx, c) => D.confirmDifficulty(tx, c, { taskId: t.id, difficulty: changed }), phase2Lead);
    const rest: Partial<typeof sug.reasons> = { ...sug.reasons };
    delete rest.scope;
    expect(confirmed.reasons).toEqual(rest);
    expect((await task(t.id)).difficultyReasons).toEqual(rest);
  });

  it("the column refuses unknown factors, non-strings and over-long reasons", async () => {
    const t = await newTask("Raw", f.ctx);
    const put = (r: unknown) => f.run((tx) => tx.execute(sql`update tasks set difficulty_reasons = ${JSON.stringify(r)}::jsonb where id = ${t.id}`));
    expect(await pgError(put({ mood: "x" }))).toMatch(/tasks_difficulty_reasons_check/);
    expect(await pgError(put({ scope: 3 }))).toMatch(/tasks_difficulty_reasons_check/);
    expect(await pgError(put({ scope: "x".repeat(241) }))).toMatch(/tasks_difficulty_reasons_check/);
    await put({ scope: "Fine." });
    expect(D.cleanReasons({ scope: `  ${"y".repeat(300)} `, mood: "no" })?.scope).toHaveLength(240);
  });
});
