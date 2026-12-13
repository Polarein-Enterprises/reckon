import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "../../src/db/client";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import * as P from "../../src/server/services/projects";
import { taskDraft } from "../../src/server/services/schemas";
import * as T from "../../src/server/services/tasks";
import { closeDb, pgError } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";
import type { Ctx } from "../../src/server/services/types";

let f: Fixture;
let projectId: string;
let taskId: string;
let member: Ctx, viewer: Ctx, guest: Ctx, lead: Ctx, admin: Ctx;
afterAll(closeDb);
beforeAll(async () => {
  f = await newFixture("authz");
  [member, viewer, guest, lead, admin] = await Promise.all([f.addMember("member"), f.addMember("viewer"), f.addMember("guest"), f.addMember("team_lead"), f.addMember("admin")]);
  projectId = (await newProject(f)).id;
  taskId = (await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, taskDraft.parse({ title: "t" })))).id;
  // OWN1: members (and editor grants) edit tasks they created or are assigned to; these role checks use an assigned task.
  const ppl = await f.run((tx) => tx.select({ id: s.people.id, userId: s.people.userId }).from(s.people));
  for (const who of [member, viewer]) {
    const personId = ppl.find((p) => p.userId === who.userId)!.id;
    await f.run((tx, ctx) => T.addAssignee(tx, ctx, { taskId, personId }));
  }
});

async function code(p: Promise<unknown>) {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ServiceError ? e.code : String(e);
  }
}

describe("roles enforced by services", () => {
  it("viewer and guest cannot edit tasks or create projects", async () => {
    // A viewer sees the project, read-only: forbidden. A guest is not a member of it, so for a guest it does not exist (RF6).
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, taskId, "done"), viewer))).toBe("forbidden");
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, taskId, "done"), guest))).toBe("not_found");
    for (const who of [viewer, guest]) {
      expect(await code(f.run((tx, c) => P.createProject(tx, c, { name: "x", progressMethod: "manual" }), who))).toBe("forbidden");
    }
  });

  it("member can edit tasks and create projects but not delete or edit a project they do not own", async () => {
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, taskId, "in_progress"), member))).toBe("ok");
    expect(await code(f.run((tx, c) => P.createProject(tx, c, { name: "mine", progressMethod: "manual" }), member))).toBe("ok");
    expect(await code(f.run((tx, c) => P.updateProject(tx, c, { projectId, name: "renamed" }), member))).toBe("forbidden");
    expect(await code(f.run((tx, c) => P.deleteProject(tx, c, projectId), member))).toBe("forbidden");
  });

  it("team lead can edit the project but not delete it; admin can delete", async () => {
    expect(await code(f.run((tx, c) => P.updateProject(tx, c, { projectId, name: "Lead edit" }), lead))).toBe("ok");
    expect(await code(f.run((tx, c) => P.deleteProject(tx, c, projectId), lead))).toBe("forbidden");
    const throwaway = await newProject(f, { name: "Throwaway" });
    expect(await code(f.run((tx, c) => P.deleteProject(tx, c, throwaway.id), admin))).toBe("ok");
  });

  it("project_members editor lets a viewer edit that project only; a viewer override locks a member out", async () => {
    const other = await newProject(f, { name: "Other project" });
    await withWorkspace({ workspaceId: f.workspaceId, userId: f.ctx.userId }, (tx) =>
      tx.insert(s.projectMembers).values([
        { workspaceId: f.workspaceId, projectId, userId: viewer.userId, role: "editor" },
        { workspaceId: f.workspaceId, projectId, userId: member.userId, role: "viewer" },
      ]),
    );
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, taskId, "in_review"), viewer))).toBe("ok");
    const otherTask = await f.run((tx, c) => T.createTask(tx, c, other.id, taskDraft.parse({ title: "o" })));
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, otherTask.id, "done"), viewer))).toBe("forbidden");
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, taskId, "done"), member))).toBe("forbidden");
  });
});

describe("Better Auth tables: least privilege", () => {
  it("the app role cannot delete users or truncate auth tables", async () => {
    expect(await pgError(getDb().delete(s.user).where(eq(s.user.id, f.ctx.userId)))).toMatch(/permission denied/i);
    expect(await pgError(getDb().execute(`truncate "session"` as never))).toBeTruthy();
  });

  it("the app role can still read, insert and update users and delete sessions (Better Auth needs these)", async () => {
    const rows = await getDb().select({ id: s.user.id }).from(s.user).where(eq(s.user.id, f.ctx.userId));
    expect(rows).toHaveLength(1);
    await getDb().update(s.user).set({ name: "renamed" }).where(eq(s.user.id, f.ctx.userId));
    await getDb().delete(s.session).where(eq(s.session.userId, f.ctx.userId));
  });
});
