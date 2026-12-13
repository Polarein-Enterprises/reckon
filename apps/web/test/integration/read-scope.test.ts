import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withWorkspace, type Tx } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import { createCheckin, listCheckins } from "../../src/server/services/checkins";
import { exportMilestonesIcs, exportProjectCsv, exportProjectJson } from "../../src/server/services/export";
import { getProjectDetail, listProjectsForDashboard } from "../../src/server/services/projects";
import { taskDraft } from "../../src/server/services/schemas";
import * as T from "../../src/server/services/tasks";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

// RF6: `guest` reads only the projects listed in project_members for them; `viewer` reads every
// project of the workspace, read-only.
let f: Fixture;
let shared: { id: string };
let hidden: { id: string };
let guest: Ctx;
let viewer: Ctx;
let hiddenTask: string;
let sharedTask: string;

const list = (c: Ctx) => f.run((tx, ctx) => listProjectsForDashboard(tx, ctx, { includeArchived: false, sort: "name" }), c);
async function code(p: Promise<unknown>) {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ServiceError ? e.code : String(e);
  }
}

beforeAll(async () => {
  f = await newFixture("scope");
  shared = await newProject(f, { name: "Shared with guest" });
  hidden = await newProject(f, { name: "Hidden from guest" });
  [guest, viewer] = await Promise.all([f.addMember("guest"), f.addMember("viewer")]);
  hiddenTask = (await f.run((tx, ctx) => T.createTask(tx, ctx, hidden.id, taskDraft.parse({ title: "secret plan" })))).id;
  sharedTask = (await f.run((tx, ctx) => T.createTask(tx, ctx, shared.id, taskDraft.parse({ title: "visible work" })))).id;
  await f.run((tx, ctx) => tx.insert(s.projectMembers).values({ workspaceId: ctx.workspaceId, projectId: shared.id, userId: guest.userId, role: "viewer" }));
  await f.run((tx, ctx) => createCheckin(tx, ctx, { projectId: hidden.id, note: "confidential status" }));
  await f.run((tx, ctx) => tx.insert(s.milestones).values({ workspaceId: ctx.workspaceId, projectId: hidden.id, name: "secret milestone" }));
});
afterAll(closeDb);

describe("service layer", () => {
  it("the guest's dashboard lists only the projects they are a member of", async () => {
    expect((await list(guest)).map((p) => p.name)).toEqual(["Shared with guest"]);
  });

  it("the viewer's dashboard lists every project", async () => {
    expect((await list(viewer)).map((p) => p.name).sort()).toEqual(["Hidden from guest", "Shared with guest"]);
  });

  it("project detail: a guest gets not_found for a project they are not in, and the data for one they are", async () => {
    expect(await code(f.run((tx, ctx) => getProjectDetail(tx, ctx, hidden.id), guest))).toBe("not_found");
    const ok = await f.run((tx, ctx) => getProjectDetail(tx, ctx, shared.id), guest);
    expect(ok.tasks.map((t) => t.title)).toEqual(["visible work"]);
    // The viewer reads both.
    expect((await f.run((tx, ctx) => getProjectDetail(tx, ctx, hidden.id), viewer)).tasks).toHaveLength(1);
  });

  it("exports and check-in history follow the same rule", async () => {
    const reads: ((tx: Tx, ctx: Ctx) => Promise<unknown>)[] = [
      (tx, ctx) => exportProjectCsv(tx, ctx, hidden.id),
      (tx, ctx) => exportProjectJson(tx, ctx, hidden.id),
      (tx, ctx) => exportMilestonesIcs(tx, ctx, hidden.id),
      (tx, ctx) => listCheckins(tx, ctx, hidden.id),
    ];
    for (const run of reads) {
      expect(await code(f.run(run, guest))).toBe("not_found");
      expect(await code(f.run(run, viewer))).toBe("ok");
    }
    expect(await code(f.run((tx, ctx) => exportProjectCsv(tx, ctx, shared.id), guest))).toBe("ok");
  });

  it("a guest with a project-level viewer grant still cannot edit; with an editor grant they can edit that project only", async () => {
    expect(await code(f.run((tx, ctx) => T.setTaskStatus(tx, ctx, sharedTask, "done"), guest))).toBe("forbidden");
    await f.run((tx) => tx.update(s.projectMembers).set({ role: "editor" }).where(eq(s.projectMembers.userId, guest.userId)));
    // OWN1: an editor grant edits the tasks the guest created or is assigned to.
    expect(await code(f.run((tx, ctx) => T.setTaskStatus(tx, ctx, sharedTask, "in_progress"), guest))).toBe("forbidden");
    const [me] = await f.run((tx) => tx.select({ id: s.people.id }).from(s.people).where(eq(s.people.userId, guest.userId)));
    await f.run((tx, ctx) => T.addAssignee(tx, ctx, { taskId: sharedTask, personId: me.id }));
    expect(await code(f.run((tx, ctx) => T.setTaskStatus(tx, ctx, sharedTask, "in_progress"), guest))).toBe("ok");
    expect(await code(f.run((tx, ctx) => T.setTaskStatus(tx, ctx, hiddenTask, "done"), guest))).toBe("not_found");
    await f.run((tx) => tx.update(s.projectMembers).set({ role: "viewer" }).where(eq(s.projectMembers.userId, guest.userId)));
  });
});

describe("Postgres enforces it too (guest_project_scope policies)", () => {
  const asRole = <T>(who: Ctx, fn: Parameters<typeof withWorkspace<T>>[1]) => withWorkspace({ workspaceId: f.workspaceId, userId: who.userId }, fn);

  it("raw queries as a guest only see rows of their projects, in every project-scoped table", async () => {
    const guestSees = await asRole(guest, async (tx) => ({
      projects: (await tx.select({ id: s.projects.id }).from(s.projects)).map((r) => r.id),
      tasks: (await tx.select({ id: s.tasks.id }).from(s.tasks)).map((r) => r.id),
      milestones: (await tx.select({ n: sql<number>`count(*)::int` }).from(s.milestones))[0].n,
      checkins: (await tx.select({ n: sql<number>`count(*)::int` }).from(s.statusUpdates))[0].n,
      events: (await tx.select({ id: s.taskEvents.taskId }).from(s.taskEvents)).map((r) => r.id),
      members: (await tx.select({ u: s.projectMembers.userId }).from(s.projectMembers)).map((r) => r.u),
    }));
    expect(guestSees.projects).toEqual([shared.id]);
    expect(guestSees.tasks).toEqual([sharedTask]);
    expect(guestSees.milestones).toBe(0); // the milestone is in the hidden project
    expect(guestSees.checkins).toBe(0);
    expect(new Set(guestSees.events)).toEqual(new Set([sharedTask]));
    expect(guestSees.members).toEqual([guest.userId]); // only their own membership row

    const viewerSees = await asRole(viewer, (tx) => tx.select({ id: s.tasks.id }).from(s.tasks));
    expect(viewerSees.map((r) => r.id).sort()).toEqual([hiddenTask, sharedTask].sort());
  });

  it("looking a hidden row up by its id returns nothing", async () => {
    expect(await asRole(guest, (tx) => tx.select().from(s.tasks).where(eq(s.tasks.id, hiddenTask)))).toHaveLength(0);
    expect(await asRole(guest, (tx) => tx.select().from(s.projects).where(eq(s.projects.id, hidden.id)))).toHaveLength(0);
  });

  it("founders, jobs and public share pages (no user) are not affected", async () => {
    expect(await f.run((tx) => tx.select().from(s.projects))).toHaveLength(2);
    // No user at all (a job, the public share page): not a guest, sees the workspace's rows.
    expect(await withWorkspace({ workspaceId: f.workspaceId, userId: null }, (tx) => tx.select().from(s.projects))).toHaveLength(2);
  });
});
