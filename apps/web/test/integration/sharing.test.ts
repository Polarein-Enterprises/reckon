import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "../../src/db/client";
import { rateLimitHit, setRateLimitClock } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { generateToken, hashToken, verifyPassword, hashPassword } from "../../src/server/crypto";
import { acceptInvitation } from "../../src/server/services/invitations";
import { loadSharedProject, verifySharePassword } from "../../src/server/services/public-share";
import {
  createShareLink,
  inviteToProject,
  listProjectMembers,
  listShareLinks,
  removeProjectMember,
  revokeShareLink,
  updateShareLink,
} from "../../src/server/services/sharing";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

let f: Fixture;
let projectA: string;
let projectB: string;

async function seedProject(projectId: string, tag: string, names: string[]) {
  await f.run(async (tx, ctx) => {
    const [m] = await tx
      .insert(s.milestones)
      .values({ workspaceId: ctx.workspaceId, projectId, name: `${tag} milestone` })
      .returning();
    let i = 0;
    for (const name of names) {
      const [person] = await tx
        .insert(s.people)
        .values({ workspaceId: ctx.workspaceId, displayName: name })
        .returning();
      const [t] = await tx
        .insert(s.tasks)
        .values({
          workspaceId: ctx.workspaceId,
          projectId,
          milestoneId: m.id,
          title: `${tag} secret task ${i++}`,
          status: i === 1 ? "done" : "todo",
          estimatePoints: "3",
          size: "M",
        })
        .returning();
      await tx.insert(s.taskAssignees).values({ workspaceId: ctx.workspaceId, taskId: t.id, personId: person.id });
    }
  });
}

async function viewCount(id: string) {
  return f.run(async (tx) => {
    const [r] = await tx.select({ n: s.shareLinks.viewCount }).from(s.shareLinks).where(eq(s.shareLinks.id, id));
    return r.n;
  });
}

beforeAll(async () => {
  f = await newFixture("share");
  projectA = (await newProject(f, { name: "Alpha project" })).id;
  projectB = (await newProject(f, { name: "Bravo project" })).id;
  await seedProject(projectA, "alpha", ["Ada Lovelace", "Grace Hopper"]);
  await seedProject(projectB, "bravo", ["Linus Torvalds"]);
});
afterAll(closeDb);

const create = (projectId: string, opts: Parameters<typeof createShareLink>[3] = {}) =>
  f.run((tx, ctx) => createShareLink(tx, ctx, projectId, opts));

describe("share link management", () => {
  it("returns the raw token once and stores only its hash; listings never include it", async () => {
    const { link, token } = await create(projectA, { password: "correct horse" });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await f.run(async (tx) => {
      const [r] = await tx.select().from(s.shareLinks).where(eq(s.shareLinks.id, link.id));
      return r;
    });
    expect(stored.tokenHash).toBe(hashToken(token));
    expect(stored.tokenHash).not.toBe(token);
    expect(stored.passwordHash).toMatch(/^scrypt\$/);
    const list = await f.run((tx, ctx) => listShareLinks(tx, ctx, projectA));
    const json = JSON.stringify(list);
    expect(json).not.toContain(token);
    expect(json).not.toContain(stored.tokenHash);
    expect(json).not.toContain(stored.passwordHash!);
    expect(list.find((l) => l.id === link.id)?.hasPassword).toBe(true);
  });

  it("hashes passwords with a salt and verifies in constant time", async () => {
    const a = await hashPassword("hunter22hunter");
    const b = await hashPassword("hunter22hunter");
    expect(a).not.toBe(b);
    expect(await verifyPassword("hunter22hunter", a)).toBe(true);
    expect(await verifyPassword("hunter22hunter!", a)).toBe(false);
    expect(await verifyPassword("x", "scrypt$x")).toBe(false);
  });

  it("requires project.share", async () => {
    const viewer = await f.addMember("viewer");
    await expect(f.run((tx, ctx) => createShareLink(tx, ctx, projectA, {}), viewer)).rejects.toMatchObject({ code: "forbidden" });
    const member = await f.addMember("member");
    await expect(f.run((tx, ctx) => createShareLink(tx, ctx, projectA, {}), member)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("updates settings, can remove the password, and cannot update a revoked link", async () => {
    const { link } = await create(projectA, { password: "correct horse" });
    const u = await f.run((tx, ctx) => updateShareLink(tx, ctx, link.id, { hideNames: true, password: null }));
    expect(u).toMatchObject({ hideNames: true, hasPassword: false });
    await f.run((tx, ctx) => revokeShareLink(tx, ctx, link.id));
    await expect(f.run((tx, ctx) => updateShareLink(tx, ctx, link.id, { hideNames: false }))).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("loadSharedProject: not found is one shape", () => {
  it("unknown, revoked and expired are identical", async () => {
    const revoked = await create(projectA);
    await f.run((tx, ctx) => revokeShareLink(tx, ctx, revoked.link.id));
    const expired = await create(projectA);
    await f.run((tx) =>
      tx.update(s.shareLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(s.shareLinks.id, expired.link.id)),
    );
    const results = await Promise.all([
      loadSharedProject(generateToken()),
      loadSharedProject(revoked.token),
      loadSharedProject(expired.token),
    ]);
    for (const r of results) expect(r).toStrictEqual({ status: "not_found" });
  });

  it("revocation is immediate", async () => {
    const l = await create(projectA);
    expect((await loadSharedProject(l.token)).status).toBe("ok");
    await f.run((tx, ctx) => revokeShareLink(tx, ctx, l.link.id));
    expect(await loadSharedProject(l.token)).toStrictEqual({ status: "not_found" });
  });
});

describe("loadSharedProject: password", () => {
  it("asks for a password, rejects a wrong one, accepts the right one, and counts views only on success", async () => {
    const l = await create(projectA, { password: "correct horse" });
    expect(await loadSharedProject(l.token)).toStrictEqual({ status: "password_required" });
    expect(await loadSharedProject(l.token, { password: "wrong" })).toStrictEqual({
      status: "password_required",
      wrongPassword: true,
    });
    expect(await viewCount(l.link.id)).toBe(0);
    const ok = await loadSharedProject(l.token, { password: "correct horse" });
    expect(ok.status).toBe("ok");
    expect(await viewCount(l.link.id)).toBe(1);
  });

  it("verifySharePassword issues a proof that unlocks the page without counting a view", async () => {
    const l = await create(projectA, { password: "correct horse" });
    expect(await verifySharePassword(l.token, "nope")).toStrictEqual({ status: "wrong_password" });
    const v = await verifySharePassword(l.token, "correct horse");
    expect(v.status).toBe("ok");
    expect(await viewCount(l.link.id)).toBe(0);
    const proof = v.status === "ok" ? v.proof : "";
    expect((await loadSharedProject(l.token, { accessProof: proof })).status).toBe("ok");
    expect(await viewCount(l.link.id)).toBe(1);
    expect((await loadSharedProject(l.token, { accessProof: "forged" })).status).toBe("password_required");
    // Changing the password invalidates old proofs.
    await f.run((tx, ctx) => updateShareLink(tx, ctx, l.link.id, { password: "another one" }));
    expect((await loadSharedProject(l.token, { accessProof: proof })).status).toBe("password_required");
  });

  it("counts a view for an open link on success only", async () => {
    const l = await create(projectA);
    await loadSharedProject(l.token);
    await loadSharedProject(l.token);
    expect(await viewCount(l.link.id)).toBe(2);
    await f.run((tx, ctx) => revokeShareLink(tx, ctx, l.link.id));
    await loadSharedProject(l.token);
    expect(await viewCount(l.link.id)).toBe(2);
  });
});

describe("redaction", () => {
  it("shows names and titles by default", async () => {
    const l = await create(projectA);
    const r = await loadSharedProject(l.token);
    if (r.status !== "ok") throw new Error("expected ok");
    expect(r.data.project.name).toBe("Alpha project");
    expect(r.data.tasks).toHaveLength(2);
    expect(r.data.tasks![0].title).toMatch(/alpha secret task/);
    const json = JSON.stringify(r.data);
    expect(json).toContain("Ada Lovelace");
  });

  it("hideNames removes every name from the DTO", async () => {
    const l = await create(projectA, { hideNames: true });
    const r = await loadSharedProject(l.token);
    if (r.status !== "ok") throw new Error("expected ok");
    const json = JSON.stringify(r.data);
    for (const n of ["Ada", "Lovelace", "Grace", "Hopper"]) expect(json).not.toContain(n);
    expect(r.data.tasks!.flatMap((t) => t.assignees).sort()).toEqual(["Contributor 1", "Contributor 2"]);
  });

  it("hideTaskDetails removes titles", async () => {
    const l = await create(projectA, { hideTaskDetails: true });
    const r = await loadSharedProject(l.token);
    if (r.status !== "ok") throw new Error("expected ok");
    expect(JSON.stringify(r.data)).not.toContain("secret task");
    expect(r.data.tasks!.every((t) => !("title" in t))).toBe(true);
    expect(r.data.tasks![0]).toMatchObject({ status: expect.any(String), estimatePoints: "3.00", size: "M" });
  });

  it("dialAndMilestonesOnly has no tasks array and no names", async () => {
    const l = await create(projectA, { dialAndMilestonesOnly: true });
    const r = await loadSharedProject(l.token);
    if (r.status !== "ok") throw new Error("expected ok");
    expect(r.data.tasks).toBeUndefined();
    expect(r.data.milestones).toHaveLength(1);
    expect(r.data.summary).toMatchObject({ taskCount: 2, doneCount: 1, totalPoints: 6, donePoints: 3 });
    const json = JSON.stringify(r.data);
    expect(json).not.toContain("secret task");
    expect(json).not.toContain("Lovelace");
  });

  it("a link for project A never returns project B's rows in the same workspace", async () => {
    const l = await create(projectA);
    const r = await loadSharedProject(l.token);
    if (r.status !== "ok") throw new Error("expected ok");
    const json = JSON.stringify(r.data);
    expect(json).not.toContain("Bravo");
    expect(json).not.toContain("bravo");
    expect(json).not.toContain("Torvalds");
  });

  it("never exposes secrets or internal columns", async () => {
    const l = await create(projectA, { password: "correct horse" });
    const r = await loadSharedProject(l.token, { password: "correct horse" });
    if (r.status !== "ok") throw new Error("expected ok");
    const json = JSON.stringify(r.data);
    for (const k of ["tokenHash", "passwordHash", "workspaceId", "ownerUserId", "email", "description"]) {
      expect(json).not.toContain(k);
    }
  });
});

describe("rate limiting", () => {
  // Fixed 60-second windows: 61 loads take a few seconds, so with the database's clock a run that
  // crosses a minute boundary starts a fresh window and the 61st load passes (FL1). Count every hit
  // at one frozen instant instead.
  beforeAll(() => {
    const frozen = new Date();
    setRateLimitClock(() => frozen);
  });
  afterAll(() => setRateLimitClock(null));

  it("allows 60 hits per window and blocks the 61st", async () => {
    const key = `test:${randomUUID()}`;
    const results: boolean[] = [];
    for (let i = 0; i < 61; i++) results.push(await rateLimitHit(key, 60, 60));
    expect(results.slice(0, 60).every(Boolean)).toBe(true);
    expect(results[60]).toBe(false);
    expect(await rateLimitHit(`test:${randomUUID()}`, 60, 60)).toBe(true);
  });

  it("loadSharedProject blocks the 61st load per IP and the 11th password attempt", async () => {
    const l = await create(projectA);
    const ip = `ip-${randomUUID()}`;
    for (let i = 0; i < 60; i++) expect((await loadSharedProject(l.token, { ip })).status).toBe("ok");
    expect(await loadSharedProject(l.token, { ip })).toStrictEqual({ status: "rate_limited" });

    const pw = await create(projectA, { password: "correct horse" });
    const ip2 = `ip-${randomUUID()}`;
    for (let i = 0; i < 10; i++) {
      expect(await loadSharedProject(pw.token, { ip: ip2, password: "wrong" })).toMatchObject({ status: "password_required" });
    }
    expect(await loadSharedProject(pw.token, { ip: ip2, password: "correct horse" })).toStrictEqual({ status: "rate_limited" });
  });

  it("rate_limits is not reachable by the app role directly", async () => {
    await expect(getDb().execute(sql`select * from rate_limits`)).rejects.toThrow();
  });
});

describe("invitations", () => {
  async function newUser(email: string, name = "Invitee") {
    const id = randomUUID();
    await getDb().insert(s.user).values({ id, name, email });
    return { id, email, name };
  }
  const tokenFor = async (projectId: string, email: string, role: "viewer" | "editor") => {
    // The raw token only exists in the email; capture it by creating the row ourselves through the service
    // and re-keying it to a token we know.
    await f.run((tx, ctx) => inviteToProject(tx, ctx, projectId, email, role));
    const token = generateToken();
    await f.run((tx) =>
      tx
        .update(s.invitations)
        .set({ tokenHash: hashToken(token) })
        .where(and(eq(s.invitations.projectId, projectId), eq(s.invitations.email, email.toLowerCase()))),
    );
    return token;
  };

  it("creates a hashed, 7-day invitation", async () => {
    const email = `inv-${randomUUID()}@example.test`;
    const r = await f.run((tx, ctx) => inviteToProject(tx, ctx, projectA, email.toUpperCase(), "viewer"));
    expect(r.email).toBe(email);
    const days = (new Date(r.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);
    const [row] = await f.run((tx) => tx.select().from(s.invitations).where(eq(s.invitations.id, r.invitationId)));
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("requires project.share", async () => {
    const member = await f.addMember("member");
    await expect(f.run((tx, ctx) => inviteToProject(tx, ctx, projectA, "x@example.test", "viewer"), member)).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("accepting adds a membership and a project_members row, once", async () => {
    const email = `ok-${randomUUID()}@example.test`;
    const token = await tokenFor(projectA, email, "editor");
    const u = await newUser(email);
    const res = await acceptInvitation(token, u);
    expect(res).toMatchObject({ workspaceId: f.workspaceId, projectId: projectA });
    const members = await f.run((tx, ctx) => listProjectMembers(tx, ctx, projectA));
    expect(members.find((m) => m.userId === u.id)).toMatchObject({ role: "editor", email });
    const [m] = await f.run((tx) => tx.select().from(s.memberships).where(eq(s.memberships.userId, u.id)));
    // R2: guest + project editor grant, not a workspace-wide member.
    expect(m.role).toBe("guest");
    await expect(acceptInvitation(token, u)).rejects.toMatchObject({ code: "not_found" });

    await f.run((tx, ctx) => removeProjectMember(tx, ctx, projectA, u.id));
    expect((await f.run((tx, ctx) => listProjectMembers(tx, ctx, projectA))).some((x) => x.userId === u.id)).toBe(false);
    await expect(f.run((tx, ctx) => removeProjectMember(tx, ctx, projectA, u.id))).rejects.toMatchObject({ code: "not_found" });
  });

  it("a viewer invite gives the guest role (scoped to the invited project, R2)", async () => {
    const email = `vw-${randomUUID()}@example.test`;
    const token = await tokenFor(projectA, email, "viewer");
    const u = await newUser(email);
    await acceptInvitation(token, u);
    const [m] = await f.run((tx) => tx.select().from(s.memberships).where(eq(s.memberships.userId, u.id)));
    expect(m.role).toBe("guest");
  });

  it("fails when the signed-in email does not match", async () => {
    const token = await tokenFor(projectA, `right-${randomUUID()}@example.test`, "viewer");
    const wrong = await newUser(`wrong-${randomUUID()}@example.test`);
    await expect(acceptInvitation(token, wrong)).rejects.toMatchObject({ code: "forbidden" });
    const members = await f.run((tx, ctx) => listProjectMembers(tx, ctx, projectA));
    expect(members.some((x) => x.userId === wrong.id)).toBe(false);
  });

  it("fails for an expired invitation and for an unknown token", async () => {
    const email = `late-${randomUUID()}@example.test`;
    const token = await tokenFor(projectA, email, "viewer");
    await f.run((tx) =>
      tx.update(s.invitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(s.invitations.tokenHash, hashToken(token))),
    );
    const u = await newUser(email);
    await expect(acceptInvitation(token, u)).rejects.toMatchObject({ code: "not_found" });
    await expect(acceptInvitation(generateToken(), u)).rejects.toMatchObject({ code: "not_found" });
  });
});
