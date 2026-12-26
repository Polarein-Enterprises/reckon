import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "../../src/db/client";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { generateToken, hashToken } from "../../src/server/crypto";
import { ServiceError } from "../../src/server/result";
import { acceptInvitation } from "../../src/server/services/invitations";
import { getProjectDetail, listProjectsForDashboard } from "../../src/server/services/projects";
import { taskDraft } from "../../src/server/services/schemas";
import { inviteToProject } from "../../src/server/services/sharing";
import * as T from "../../src/server/services/tasks";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

/**
 * Review R2 (senior-engineer): each test here failed on main before its fix (see REVIEW.md, R2).
 */

let access: Ctx | null = null;
vi.mock("../../src/server/session", () => ({ getWorkspaceAccess: async () => access }));
const { POST: upload } = await import("../../src/app/api/prd/upload/route");
const { POST: plan } = await import("../../src/app/api/prd/[docId]/plan/route");
const { PUT: putDraft } = await import("../../src/app/api/prd/[docId]/draft/route");

let f: Fixture;
let invited: { id: string };
let other: { id: string };
let otherTask: string;

async function code(p: Promise<unknown>) {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ServiceError ? e.code : String(e);
  }
}

async function newUser(email: string) {
  const id = randomUUID();
  await getDb().insert(s.user).values({ id, name: "Client", email });
  return { id, email, name: "Client" };
}

async function inviteToken(projectId: string, email: string, role: "viewer" | "editor") {
  await f.run((tx, ctx) => inviteToProject(tx, ctx, projectId, email, role));
  const token = generateToken();
  await f.run((tx) =>
    tx.update(s.invitations).set({ tokenHash: hashToken(token) }).where(and(eq(s.invitations.projectId, projectId), eq(s.invitations.email, email))),
  );
  return token;
}

beforeAll(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  f = await newFixture("r2");
  invited = await newProject(f, { name: "Client project" });
  other = await newProject(f, { name: "Board-only project" });
  otherTask = (await f.run((tx, ctx) => T.createTask(tx, ctx, other.id, taskDraft.parse({ title: "acquisition plan" })))).id;
});
afterAll(closeDb);

describe("R2-1: a project invitation grants access to that project only", () => {
  it("a viewer invite does not let the invitee read the workspace's other projects", async () => {
    const email = `client-${randomUUID()}@example.test`;
    const token = await inviteToken(invited.id, email, "viewer");
    const u = await newUser(email);
    const res = await acceptInvitation(token, u);
    const [m] = await f.run((tx) => tx.select().from(s.memberships).where(eq(s.memberships.userId, u.id)));
    const ctx: Ctx = { userId: u.id, workspaceId: res.workspaceId, role: m.role };
    const names = (await f.run((tx, c) => listProjectsForDashboard(tx, c, { includeArchived: false, sort: "name" }), ctx)).map((p) => p.name);
    expect(names).toEqual(["Client project"]);
    expect(await code(f.run((tx, c) => getProjectDetail(tx, c, other.id), ctx))).toBe("not_found");
  });

  it("an editor invite edits the invited project only", async () => {
    const email = `contractor-${randomUUID()}@example.test`;
    const token = await inviteToken(invited.id, email, "editor");
    const u = await newUser(email);
    await acceptInvitation(token, u);
    const [m] = await f.run((tx) => tx.select().from(s.memberships).where(eq(s.memberships.userId, u.id)));
    const ctx: Ctx = { userId: u.id, workspaceId: f.workspaceId, role: m.role };
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, otherTask, "done"), ctx))).not.toBe("ok");
    const mine = (await f.run((tx, c) => T.createTask(tx, c, invited.id, taskDraft.parse({ title: "scoped work" })), ctx)).id;
    expect(await code(f.run((tx, c) => T.setTaskStatus(tx, c, mine, "done"), ctx))).toBe("ok");
  });

  it("an existing workspace member keeps their role when they accept", async () => {
    const member = await f.addMember("member");
    const [u] = await getDb().select().from(s.user).where(eq(s.user.id, member.userId));
    const token = await inviteToken(invited.id, u.email, "viewer");
    await acceptInvitation(token, { id: u.id, email: u.email, name: u.name });
    const [m] = await f.run((tx) => tx.select().from(s.memberships).where(eq(s.memberships.userId, u.id)));
    expect(m.role).toBe("member");
  });
});

describe("R2-2: PRD routes", () => {
  let docId = "";
  const planRequest = (id: string, body: string, headers: Record<string, string> = {}) =>
    plan(new Request(`http://localhost/api/prd/${id}/plan`, { method: "POST", body, headers }), { params: Promise.resolve({ docId: id }) } as never);

  beforeAll(async () => {
    access = f.ctx;
    const form = new FormData();
    form.set("text", "# Plan\n\n## Build\n\n- Ship the login page\n- Ship the billing page\n");
    const res = await upload(new Request("http://localhost/api/prd/upload", { method: "POST", body: form }));
    expect(res.status).toBe(201);
    docId = ((await res.json()) as { documentId: string }).documentId;
  });

  it("a viewer cannot start planning (no AI spend before the permission check)", async () => {
    access = await f.addMember("viewer");
    const res = await planRequest(docId, JSON.stringify({ mode: "rules" }));
    expect(res.status).toBe(403);
    access = f.ctx;
  });

  it("planning is rate limited per person", async () => {
    access = f.ctx;
    const { setRateLimitClock } = await import("../../src/db/rls");
    // One frozen instant, so the 21 hits share a window. It must be within a day of the database's now(): the limiter
    // refuses any other instant, and the route then allows the request (it fails open by design).
    const at = new Date();
    setRateLimitClock(() => at);
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 21; i++) {
        const res = await planRequest(docId, JSON.stringify({ mode: "rules" }));
        await res.text();
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 20).every((x) => x === 200)).toBe(true);
      expect(statuses[20]).toBe(429);
    } finally {
      setRateLimitClock(null);
    }
  });

  it("the plan and draft bodies are capped while reading, Content-Length or not", async () => {
    access = f.ctx;
    const padded = `${" ".repeat(2 * 1024 * 1024)}{"mode":"rules"}`;
    expect((await planRequest(docId, padded)).status).toBe(413);
    const big = new ReadableStream<Uint8Array>({
      start(c) {
        const chunk = new Uint8Array(1024 * 1024).fill(32);
        for (let i = 0; i < 6; i++) c.enqueue(chunk);
        c.close();
      },
    });
    const res = await putDraft(new Request(`http://localhost/api/prd/${docId}/draft`, { method: "PUT", body: big, duplex: "half" } as RequestInit), {
      params: Promise.resolve({ docId }),
    } as never);
    expect(res.status).toBe(413);
  });

  it("mutating PRD routes refuse a cross-site Origin", async () => {
    access = f.ctx;
    const form = new FormData();
    form.set("text", "# Evil\n\n- task\n");
    const res = await upload(new Request("http://localhost/api/prd/upload", { method: "POST", body: form, headers: { origin: "https://evil.example" } }));
    expect(res.status).toBe(403);
    expect((await planRequest(docId, "{}", { origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("R2-3: guest scope covers tables keyed by task or PRD document", () => {
  it("a guest cannot read assignees, dependencies or PRD sections of a project they are not in", async () => {
    const guest = await f.addMember("guest");
    await f.run((tx, ctx) => tx.insert(s.projectMembers).values({ workspaceId: ctx.workspaceId, projectId: invited.id, userId: guest.userId, role: "viewer" }));
    const docId = randomUUID();
    await f.run(async (tx, ctx) => {
      const [p] = await tx.insert(s.people).values({ workspaceId: ctx.workspaceId, displayName: "Hidden person" }).returning();
      await tx.insert(s.taskAssignees).values({ workspaceId: ctx.workspaceId, taskId: otherTask, personId: p.id });
      const t2 = (await T.createTask(tx, ctx, other.id, taskDraft.parse({ title: "second" }))).id;
      await tx.insert(s.taskDependencies).values({ workspaceId: ctx.workspaceId, taskId: t2, dependsOnTaskId: otherTask });
      await tx.insert(s.prdDocuments).values({ workspaceId: ctx.workspaceId, id: docId, projectId: other.id, title: "Board PRD", sourceType: "markdown", contentText: "x", contentHash: "h" });
      await tx.insert(s.prdSections).values({ workspaceId: ctx.workspaceId, prdDocumentId: docId, heading: "Secret", level: 1, body: "confidential body", position: 0, stableId: "sec_1" });
      await tx.insert(s.prdQuestions).values({ workspaceId: ctx.workspaceId, prdDocumentId: docId, question: "confidential question" });
    });
    const counts = await withWorkspace({ workspaceId: f.workspaceId, userId: guest.userId }, async (tx) => {
      const n = async (table: string) => Number((Array.from(await tx.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${table}`)))[0] as { n: number }).n);
      return {
        assignees: await n("task_assignees"),
        deps: await n("task_dependencies"),
        sections: await n("prd_sections"),
        questions: await n("prd_questions"),
      };
    });
    expect(counts).toEqual({ assignees: 0, deps: 0, sections: 0, questions: 0 });
    // The founder still reads them.
    const founder = await f.run(async (tx) => (await tx.select().from(s.prdSections).where(eq(s.prdSections.prdDocumentId, docId))).length);
    expect(founder).toBe(1);
  });
});

describe("R2-4: a Notion sync moves the dashboard card, not only the project page", () => {
  it("the dashboard dial agrees with the project page after a sync changes a task", async () => {
    const { seedWorkspace } = await import("./helpers");
    const { connectAndImport, clientFor } = await import("../support/notion-harness");
    const { createMockNotion } = await import("../support/notion-mock");
    const { runSync } = await import("../../src/server/notion/sync");
    const { getDashboard, getProjectView } = await import("../../src/server/services/project-view");
    const A = await seedWorkspace("r2-notion-dash");
    const ctx: Ctx = { userId: A.userId, workspaceId: A.workspaceId, role: "founder" };
    const mock = createMockNotion();
    const r = await connectAndImport(A, mock, () => new Date());
    const projectId = r.import.projectId;
    const run = <X>(fn: Parameters<typeof withWorkspace<X>>[1]) => withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, fn);
    const card = async () => (await run((tx) => getDashboard(tx, ctx))).cards.find((c) => c.id === projectId)!;
    const before = await card();
    // Every open page is finished in Notion; the next sync pulls that in.
    for (const p of mock.state.pages.values()) {
      const st = (p.properties as Record<string, unknown>).Status as { status?: { name: string } } | undefined;
      if (st?.status && !["Done", "Cancelled", "Won't do"].includes(st.status.name)) {
        st.status = { ...st.status, name: "Done" } as never;
        p.last_edited_time = new Date().toISOString();
      }
    }
    await run((tx) => runSync(tx, r.import.connectionId, { client: clientFor(mock), trigger: "manual" } as never));
    // Dashboard first: opening the project page would refresh the cached row the dashboard reads.
    const after = await card();
    const view = await run((tx) => getProjectView(tx, ctx, projectId));
    expect(view.header.progressText).not.toBe(before.progressText);
    expect(after.progressText).toBe(view.header.progressText);
  });
});
