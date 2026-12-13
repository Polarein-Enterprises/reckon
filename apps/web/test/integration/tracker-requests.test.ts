import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { getDb } from "../../src/db/client";
import { ServiceError } from "../../src/server/result";
import * as B from "../../src/server/services/blockers";
import { parseMentionIds } from "../../src/server/services/mentions";
import { initialsOf } from "../../src/server/services/dto";
import * as N from "../../src/server/services/notifications";
import * as T from "../../src/server/services/tasks";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

// E8 (tracker fields, baseline moves, review bounces, missing inputs) and E9 (blockers, mentions, notifications).

let f: Fixture;
let other: Fixture;
let projectId: string;
let member: Ctx;
let member2: Ctx;
let lead: Ctx;
let guestOff: Ctx;
const personOf = new Map<string, string>();

async function rejects(p: Promise<unknown>): Promise<ServiceError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ServiceError) return e;
    throw e;
  }
  throw new Error("expected a ServiceError");
}
const events = (taskId: string) =>
  f.run((tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.taskId, taskId)).orderBy(asc(s.taskEvents.occurredAt), asc(s.taskEvents.id)));
const token = (id: string, name = "x") => `@[${name}](person:${id})`;

beforeAll(async () => {
  f = await newFixture("e8");
  other = await newFixture("e8-other");
  projectId = (await newProject(f)).id;
  member = await f.addMember("member");
  member2 = await f.addMember("member");
  lead = await f.addMember("team_lead");
  guestOff = await f.addMember("guest"); // not on the project
  const ppl = await f.run((tx) => tx.select({ id: s.people.id, userId: s.people.userId }).from(s.people));
  for (const p of ppl) if (p.userId) personOf.set(p.userId, p.id);
});
afterAll(closeDb);

describe("E8 tracker fields and permissions", () => {
  let taskId: string;

  it("a member logs a task with tracker fields; origin defaults to manual; assigned-by follows the actor", async () => {
    const t = await f.run(
      (tx, ctx) =>
        T.createTask(tx, ctx, projectId, {
          title: "Checkout page",
          dueDate: "2026-12-20",
          assigneeIds: [personOf.get(member.userId)!],
          module: "Payments",
          featureId: "PAY-3",
          deliveryPhase: "during",
          sourceUrl: "https://example.com/spec",
          progressPct: 40,
        }),
      member,
    );
    taskId = t.id;
    expect(t).toMatchObject({ module: "Payments", featureId: "PAY-3", deliveryPhase: "during", origin: "manual", progressPct: 40, assignedByPersonId: personOf.get(member.userId) });
    expect(t.key).toBe(`RK-${t.number}`);
    expect(t.missing).toEqual(["reviewer", "uatCriteria", "difficulty"]);
  });

  it("rejects non-http URLs and out-of-range progress", async () => {
    await expect(f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, outputUrl: "javascript:alert(1)" }), member)).rejects.toThrow();
    await expect(f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, progressPct: 101 }), member)).rejects.toThrow();
  });

  it("the assignee updates status and tracker fields of their own task", async () => {
    const r = await f.run(
      (tx, ctx) => T.updateTask(tx, ctx, { taskId, status: "in_progress", uatCriteria: "Pays with a test card", reviewerPersonId: personOf.get(lead.userId)! }),
      member,
    );
    expect(r.changed).toEqual(expect.arrayContaining(["status", "uatCriteria", "reviewerPersonId"]));
    expect(r.affectsForecast).toBe(true); // the status; tracker fields alone never move a forecast
    // The rework count is the reviewer's (or a lead's), never the assignee's own input.
    expect((await rejects(f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, revisions: 0, reworkConfirmed: true }), member))).code).toBe("forbidden");
    const rw = await f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, revisions: 0, reworkConfirmed: true }), lead);
    expect(rw.changed).toEqual(expect.arrayContaining(["revisions", "reworkConfirmed"]));
    const r2 = await f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, sprint: "S12" }), member);
    expect(r2.affectsForecast).toBe(false);
  });

  it("a member cannot move the planned end once set; a lead can, with a reason kept on the event", async () => {
    const e = await rejects(f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, dueDate: "2026-12-31" }), member));
    expect(e.code).toBe("forbidden");
    const noReason = await rejects(f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, dueDate: "2026-12-31" }), lead));
    expect(noReason.code).toBe("validation");
    await f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, dueDate: "2026-12-31", baselineReason: "Customer moved the launch" }), lead);
    const ev = (await events(taskId)).filter((x) => x.kind === "due_changed").at(-1)!;
    expect(ev).toMatchObject({ fromValue: "2026-12-20", toValue: "2026-12-31", reason: "Customer moved the launch", actorUserId: lead.userId });
  });

  it("anyone who edits the task may set a missing planned start; moving it then needs a lead", async () => {
    await f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, startDate: "2026-12-10" }), member);
    expect((await rejects(f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, startDate: "2026-12-11" }), member))).code).toBe("forbidden");
    await f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, startDate: "2026-12-11", baselineReason: "Kick-off slipped" }), f.ctx);
    expect((await events(taskId)).find((x) => x.kind === "start_changed")).toMatchObject({ fromValue: "2026-12-10", toValue: "2026-12-11", reason: "Kick-off slipped" });
  });

  it("guests cannot create or edit tasks", async () => {
    await expect(f.run((tx, ctx) => T.createTask(tx, ctx, projectId, { title: "nope" }), guestOff)).rejects.toBeInstanceOf(ServiceError);
    await expect(f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, sprint: "x" }), guestOff)).rejects.toBeInstanceOf(ServiceError);
  });

  it("counts review bounces from the events and lists missing inputs when done", async () => {
    for (const st of ["in_review", "in_progress", "in_review", "todo", "in_review", "done"] as const) {
      await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, taskId, st), member);
    }
    const [t] = await f.run((tx, ctx) => T.loadTaskDtos(tx, ctx, { ids: [taskId] }));
    expect(t.reviewBounces).toBe(2);
    expect(t.missing).toEqual(["difficulty", "output"]);
    expect(t.completedAt).not.toBeNull();
  });
});

describe("E9 blockers, mentions and notifications", () => {
  let taskId: string;
  let firstBlocker: string;
  let secondBlocker: string;

  beforeAll(async () => {
    taskId = (await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, { title: "Ship API" }), member)).id;
  });

  it("parses mention tokens and explicit ids, deduplicated", () => {
    const a = "0b0e7c3e-1111-4a4a-8a8a-000000000001";
    const b = "0b0e7c3e-1111-4a4a-8a8a-000000000002";
    expect(parseMentionIds(`hi ${token(a, "Ann")} and ${token(a)}`, [b, a])).toEqual([a, b]);
  });

  it("rejects tagging someone who is not a member of the project, or from another workspace", async () => {
    const guestPerson = personOf.get(guestOff.userId)!;
    const e = await rejects(f.run((tx, ctx) => B.createRequest(tx, ctx, { projectId, taskId, kind: "blocker", title: "Need keys", mentionIds: [guestPerson] }), member));
    expect(e.code).toBe("validation");
    const foreign = (await other.run((tx) => tx.select({ id: s.people.id }).from(s.people)))[0].id;
    expect((await rejects(f.run((tx, ctx) => B.createRequest(tx, ctx, { projectId, title: "x", body: token(foreign) }), member))).code).toBe("validation");
    expect(await f.run((tx) => tx.select().from(s.taskRequests))).toHaveLength(0); // nothing half-written
  });

  it("a blocker on a task blocks it with the blocked event; tagged people and leads are notified", async () => {
    const r = await f.run(
      (tx, ctx) => B.createRequest(tx, ctx, { projectId, taskId, kind: "blocker", title: "Need API keys", body: `Waiting on ${token(personOf.get(member2.userId)!, "M2")}: create the keys` }),
      member,
    );
    firstBlocker = r.request.id;
    expect(r.blockedTask).toBe(true);
    expect(r.request.mentions.map((m) => m.id)).toEqual([personOf.get(member2.userId)]);
    expect(r.request.taskKey).toMatch(/^RK-\d+$/);
    const ev = (await events(taskId)).filter((e) => e.kind === "blocked");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ fromValue: null, toValue: "Need API keys" });

    const n2 = await f.run((tx, ctx) => N.listNotifications(tx, ctx), member2);
    expect(n2.items.map((n) => n.kind)).toEqual(["blocker.mentioned"]);
    expect(n2.items[0]).toMatchObject({ taskId, requestId: firstBlocker, actorUserId: member.userId });
    expect(n2.items[0].body).toContain("@M2");
    const founder = await f.run((tx, ctx) => N.listNotifications(tx, ctx));
    expect(founder.items.map((n) => n.kind)).toEqual(["blocker.created"]); // founder and project owner, once
    // Not tagged, not a lead or founder: nothing. The author is never notified of their own post.
    expect((await f.run((tx, ctx) => N.listNotifications(tx, ctx), lead)).items).toHaveLength(0);
    expect((await f.run((tx, ctx) => N.listNotifications(tx, ctx), member)).items).toHaveLength(0);
  });

  it("a second blocker keeps the task blocked; only the last one to close unblocks it", async () => {
    const r = await f.run((tx, ctx) => B.createRequest(tx, ctx, { projectId, taskId, kind: "blocker", title: "Legal review" }), member2);
    secondBlocker = r.request.id;
    expect(r.blockedTask).toBe(false);
    const c1 = await f.run((tx, ctx) => B.resolveRequest(tx, ctx, { requestId: firstBlocker, note: "Keys created" }), member2); // tagged person
    expect(c1.unblockedTask).toBe(false);
    expect(c1.request).toMatchObject({ status: "resolved", resolvedByUserId: member2.userId, resolutionNote: "Keys created" });
    expect(c1.request.resolvedAt).not.toBeNull();
    // Someone neither author, tagged, nor lead cannot close it.
    expect((await rejects(f.run((tx, ctx) => B.resolveRequest(tx, ctx, { requestId: secondBlocker }), member))).code).toBe("forbidden");
    const c2 = await f.run((tx, ctx) => B.resolveRequest(tx, ctx, { requestId: secondBlocker }), lead);
    expect(c2.unblockedTask).toBe(true);
    const kinds = (await events(taskId)).filter((e) => e.kind === "blocked" || e.kind === "unblocked");
    expect(kinds.map((e) => e.kind)).toEqual(["blocked", "unblocked"]);
    expect(kinds[1]).toMatchObject({ fromValue: "Need API keys", toValue: null, actorUserId: lead.userId });
    const [t] = await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.id, taskId)));
    expect(t.blockedReason).toBeNull();
    expect((await rejects(f.run((tx, ctx) => B.resolveRequest(tx, ctx, { requestId: secondBlocker }), lead))).code).toBe("conflict");
  });

  it("replies thread under the request; people tagged in a reply join it and are notified", async () => {
    const r = await f.run((tx, ctx) => B.replyToRequest(tx, ctx, { requestId: firstBlocker, body: `Thanks ${token(personOf.get(lead.userId)!, "Lee")}` }), member);
    expect(r.request.replyCount).toBe(1);
    expect(r.request.mentions.map((m) => m.id).sort()).toEqual([personOf.get(member2.userId), personOf.get(lead.userId)].sort());
    const thread = await f.run((tx, ctx) => B.getRequestThread(tx, ctx, firstBlocker), member);
    expect(thread.replies).toHaveLength(1);
    expect(thread.replies[0].mentions).toEqual([personOf.get(lead.userId)]);
    expect((await f.run((tx, ctx) => N.listNotifications(tx, ctx), lead)).items.map((n) => n.kind)).toEqual(["blocker.mentioned"]);
    const list = await f.run((tx, ctx) => B.listRequests(tx, ctx, { projectId }), member);
    expect(list.map((x) => x.status)).toEqual(["resolved", "resolved"]);
  });

  it("a notification is readable and markable only by its recipient", async () => {
    const mine = await f.run((tx, ctx) => N.listNotifications(tx, ctx), member2);
    const id = mine.items[0].id;
    // Another user: the service filters, and Postgres hides the row even for a raw query.
    expect((await f.run((tx, ctx) => N.listNotifications(tx, ctx), member)).items.some((n) => n.id === id)).toBe(false);
    expect(await f.run((tx) => tx.select().from(s.notifications).where(eq(s.notifications.id, id)), member)).toHaveLength(0);
    await f.run((tx) => tx.update(s.notifications).set({ readAt: new Date() }).where(eq(s.notifications.id, id)), member);
    await f.run((tx, ctx) => N.markRead(tx, ctx, { ids: [id] }), member);
    expect((await f.run((tx) => tx.select().from(s.notifications).where(eq(s.notifications.id, id)), member2))[0].readAt).toBeNull();

    expect(await f.run((tx, ctx) => N.unreadCount(tx, ctx), member2)).toBe(mine.unread);
    expect(await f.run((tx, ctx) => N.markRead(tx, ctx, { ids: [id] }), member2)).toBe(mine.unread - 1);
    expect(await f.run((tx, ctx) => N.markAllRead(tx, ctx), member2)).toBe(0);
    expect(await f.run((tx, ctx) => N.unreadCount(tx, ctx), member2)).toBe(0);
  });

  it("pages notifications newest first", async () => {
    for (let i = 0; i < 3; i++) await f.run((tx, ctx) => B.createRequest(tx, ctx, { projectId, kind: "request", title: `Q${i}`, mentionIds: [personOf.get(member2.userId)!] }), member);
    const p1 = await f.run((tx, ctx) => N.listNotifications(tx, ctx, { limit: 2 }), member2);
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await f.run((tx, ctx) => N.listNotifications(tx, ctx, { limit: 2, cursor: p1.nextCursor! }), member2);
    const all = [...p1.items, ...p2.items];
    expect(new Set(all.map((n) => n.id)).size).toBe(all.length);
    expect(all[0].title).toContain("Q2");
  });

  it("names the actor, filters in SQL with paging, and lets only the recipient mark unread", async () => {
    const base = Date.parse("2030-01-01T00:00:00Z");
    for (let i = 0; i < 6; i++) {
      const kind = i % 2 ? "request.mentioned" : "request.created";
      await f.run((tx, ctx) => N.notify(tx, ctx, [{ userId: member2.userId, kind, title: `F${i}` }], new Date(base + i * 1000)), member);
    }
    const all = (await f.run((tx, ctx) => N.listNotifications(tx, ctx, { limit: 50 }), member2)).items;
    const [me] = await f.run((tx) => tx.select({ name: s.people.displayName }).from(s.people).where(eq(s.people.userId, member.userId)));
    const newest = all[0];
    expect(newest).toMatchObject({ title: "F5", actorUserId: member.userId, actorName: me.name, actorInitials: initialsOf(me.name) });

    // Read the newest, then page each filter one row at a time: same rows as filtering the full list.
    await f.run((tx, ctx) => N.markRead(tx, ctx, { ids: [newest.id] }), member2);
    const pageAll = async (filter: "unread" | "mentions") => {
      const out: string[] = [];
      let cursor: string | undefined;
      do {
        const p = await f.run((tx, ctx) => N.listNotifications(tx, ctx, { limit: 1, filter, cursor }), member2);
        out.push(...p.items.map((n) => n.id));
        cursor = p.nextCursor ?? undefined;
      } while (cursor);
      return out;
    };
    expect(await pageAll("mentions")).toEqual(all.filter((n) => n.kind.endsWith(".mentioned")).map((n) => n.id));
    expect(await pageAll("unread")).toEqual(all.filter((n) => n.id !== newest.id && n.readAt === null).map((n) => n.id));

    // Someone else's ids are ignored; the recipient gets it back as unread.
    const before = await f.run((tx, ctx) => N.unreadCount(tx, ctx), member2);
    await f.run((tx, ctx) => N.markUnread(tx, ctx, { ids: [newest.id] }), member);
    expect(await f.run((tx, ctx) => N.unreadCount(tx, ctx), member2)).toBe(before);
    expect(await f.run((tx, ctx) => N.markUnread(tx, ctx, { ids: [newest.id] }), member2)).toBe(before + 1);
    expect((await f.run((tx, ctx) => N.listNotifications(tx, ctx, { filter: "unread", limit: 1 }), member2)).items[0].id).toBe(newest.id);
  });

  it("guests cannot raise requests on projects they are not on, and see none of them", async () => {
    await expect(f.run((tx, ctx) => B.createRequest(tx, ctx, { projectId, title: "x" }), guestOff)).rejects.toBeInstanceOf(ServiceError);
    expect(await f.run((tx) => tx.select().from(s.taskRequests), guestOff)).toHaveLength(0);
    expect(await f.run((tx) => tx.select().from(s.taskRequestMentions), guestOff)).toHaveLength(0);
  });

  it("another workspace sees none of these rows", async () => {
    for (const t of [s.taskRequests, s.taskRequestMentions, s.notifications]) {
      expect(await other.run((tx) => tx.select({ n: sql<number>`count(*)::int` }).from(t))).toEqual([{ n: 0 }]);
    }
    const [req] = await f.run((tx) => tx.select().from(s.taskRequests).where(and(eq(s.taskRequests.id, firstBlocker))));
    expect((await rejects(other.run((tx, ctx) => B.getRequestThread(tx, ctx, req.id)))).code).toBe("not_found");
  });
});

describe("R5 follow-ups", () => {
  it("a request and reply by a user with no account name show their workspace name", async () => {
    await getDb().update(s.user).set({ name: "" }).where(eq(s.user.id, member2.userId));
    const r = await f.run((tx, ctx) => B.createRequest(tx, ctx, { projectId, title: "Need a review" }), member2);
    expect(r.request.createdByName).toBe("e8 member");
    const reply = await f.run((tx, ctx) => B.replyToRequest(tx, ctx, { requestId: r.request.id, body: "Any news?" }), member2);
    expect(reply.reply.authorName).toBe("e8 member");
  });

  it("completing a task resolves its open blockers and ends the blocked interval (single and bulk moves)", async () => {
    const a = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, { title: "Blocked then done" }), member);
    const b = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, { title: "Blocked then moved to done" }), member);
    const blockerA = (await f.run((tx, ctx) => B.createRequest(tx, ctx, { projectId, taskId: a.id, kind: "blocker", title: "Waiting on copy" }), member)).request.id;
    const blockerB = (await f.run((tx, ctx) => B.createRequest(tx, ctx, { projectId, taskId: b.id, kind: "blocker", title: "Waiting on keys" }), member)).request.id;
    const ask = (await f.run((tx, ctx) => B.createRequest(tx, ctx, { projectId, taskId: a.id, kind: "request", title: "Check the tone" }), member)).request.id;
    await f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId: a.id, status: "done" }), member);
    await f.run((tx, ctx) => T.moveTasks(tx, ctx, projectId, [{ taskId: b.id, status: "done" }]), member);
    const reqs = await f.run((tx) => tx.select().from(s.taskRequests));
    for (const id of [blockerA, blockerB]) {
      expect(reqs.find((x) => x.id === id)).toMatchObject({ status: "resolved", resolvedByUserId: member.userId, resolutionNote: T.DONE_BLOCKER_NOTE });
    }
    expect(reqs.find((x) => x.id === ask)?.status).toBe("open"); // only blockers
    for (const id of [a.id, b.id]) {
      const [t] = await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.id, id)));
      expect(t.blockedReason).toBeNull();
      expect((await events(id)).filter((e) => e.kind === "blocked" || e.kind === "unblocked").map((e) => e.kind)).toEqual(["blocked", "unblocked"]);
    }
  });

  it("a task carries task-level code totals only, never a per-person split", async () => {
    const t = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, { title: "Has code" }), member);
    const bare = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, { title: "No code" }), member);
    await f.run(async (tx, ctx) => {
      const idents = await tx
        .insert(s.personIdentities)
        .values([
          { workspaceId: ctx.workspaceId, kind: "login", value: "r5-one", personId: personOf.get(member.userId)! },
          { workspaceId: ctx.workspaceId, kind: "login", value: "r5-two", personId: personOf.get(member2.userId)! },
        ])
        .returning();
      await tx.insert(s.taskCodeStats).values(
        idents.map((i, k) => ({ workspaceId: ctx.workspaceId, projectId, taskId: t.id, identityId: i.id, personId: i.personId, repo: "acme/app", additions: 10 * (k + 1), deletions: 1, generatedLines: 500, commits: k + 1, prsMerged: 1 })),
      );
    });
    const [withCode, without] = await f.run((tx, ctx) => T.loadTaskDtos(tx, ctx, { ids: [t.id, bare.id] }), member);
    const byId = new Map([withCode, without].map((d) => [d.id, d]));
    expect(byId.get(t.id)?.code).toEqual({ commits: 3, prs: 2, linesHand: 32 });
    expect(byId.get(bare.id)?.code).toBeNull();
  });
});
