import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSql } from "../../src/db/client";
import { resolveShareToken, withPublicShare, withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { generateToken, hashToken } from "../../src/server/crypto";
import { closeDb, pgError, rows, seedWorkspace, type Seeded } from "./helpers";

let A: Seeded;
let B: Seeded;
const tokens = { valid: generateToken(), revoked: generateToken(), expired: generateToken(), future: generateToken() };

beforeAll(async () => {
  A = await seedWorkspace("sharer");
  B = await seedWorkspace("other");
  const day = 86_400_000;
  await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, async (tx) => {
    const base = { workspaceId: A.workspaceId, projectId: A.projectId, createdByUserId: A.userId };
    await tx.insert(s.shareLinks).values([
      { ...base, tokenHash: hashToken(tokens.valid), hideNames: true, passwordHash: "scrypt$x" },
      { ...base, tokenHash: hashToken(tokens.revoked), revokedAt: new Date() },
      { ...base, tokenHash: hashToken(tokens.expired), expiresAt: new Date(Date.now() - day) },
      { ...base, tokenHash: hashToken(tokens.future), expiresAt: new Date(Date.now() + day) },
    ]);
  });
});
afterAll(closeDb);

describe("app_resolve_share_token", () => {
  it("returns workspace, project and settings for a valid link and counts the view", async () => {
    const r = await resolveShareToken(hashToken(tokens.valid));
    expect(r).toMatchObject({
      workspaceId: A.workspaceId,
      projectId: A.projectId,
      settings: { hideNames: true, hideTaskDetails: false, dialOnly: false, hasPassword: true },
      passwordHash: "scrypt$x",
    });
    await resolveShareToken(hashToken(tokens.valid));
    const views = await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) =>
      rows<{ view_count: number }>(tx, sql`select view_count from share_links where token_hash = ${hashToken(tokens.valid)}`),
    );
    expect(views[0].view_count).toBe(2);
  });

  it("accepts a link that expires in the future", async () => {
    expect(await resolveShareToken(hashToken(tokens.future))).not.toBeNull();
  });

  it("returns nothing for a revoked link, and does not count a view", async () => {
    expect(await resolveShareToken(hashToken(tokens.revoked))).toBeNull();
    const v = await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) =>
      rows<{ view_count: number }>(tx, sql`select view_count from share_links where token_hash = ${hashToken(tokens.revoked)}`),
    );
    expect(v[0].view_count).toBe(0);
  });

  it("returns nothing for an expired link", async () => {
    expect(await resolveShareToken(hashToken(tokens.expired))).toBeNull();
  });

  it("returns nothing for an unknown token or the raw (unhashed) token", async () => {
    expect(await resolveShareToken(hashToken(generateToken()))).toBeNull();
    expect(await resolveShareToken(tokens.valid)).toBeNull();
  });

  it("revocation takes effect immediately", async () => {
    const t = generateToken();
    await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) =>
      tx.insert(s.shareLinks).values({ workspaceId: A.workspaceId, projectId: A.projectId, tokenHash: hashToken(t) }),
    );
    expect(await resolveShareToken(hashToken(t))).not.toBeNull();
    await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) =>
      tx.execute(sql`update share_links set revoked_at = now() where token_hash = ${hashToken(t)}`),
    );
    expect(await resolveShareToken(hashToken(t))).toBeNull();
  });

  it("share_links cannot be read directly without a workspace context", async () => {
    const r = await getSql()`select count(*)::int as n from share_links`;
    expect(r[0].n).toBe(0);
  });

  it("another workspace cannot see or revoke the link", async () => {
    await withWorkspace({ workspaceId: B.workspaceId, userId: B.userId }, async (tx) => {
      expect(await rows(tx, sql`select * from share_links`)).toHaveLength(0);
      const u = await tx.execute(sql`update share_links set revoked_at = now() returning id`);
      expect(Array.from(u)).toHaveLength(0);
    });
    expect(await resolveShareToken(hashToken(tokens.valid))).not.toBeNull();
  });
});

describe("withPublicShare", () => {
  it("runs read-only in the share's workspace", async () => {
    const out = await withPublicShare(hashToken(tokens.future), async (tx, share) => {
      const p = await rows<{ name: string }>(tx, sql`select name from projects where id = ${share.projectId}`);
      const all = await rows(tx, sql`select id from projects`);
      return { name: p[0].name, visible: all.length };
    });
    expect(out).toEqual({ name: "project sharer", visible: 1 });
  });

  it("returns null for revoked and expired links without running the callback", async () => {
    let ran = false;
    const cb = async () => {
      ran = true;
    };
    expect(await withPublicShare(hashToken(tokens.revoked), cb)).toBeNull();
    expect(await withPublicShare(hashToken(tokens.expired), cb)).toBeNull();
    expect(ran).toBe(false);
  });

  it("cannot write", async () => {
    expect(await pgError(
      withPublicShare(hashToken(tokens.future), (tx, share) =>
        tx.insert(s.statusUpdates).values({ workspaceId: share.workspaceId, projectId: share.projectId, note: "nope" }),
      ),
    )).toMatch(/read-only/i);
    expect(await pgError(
      withPublicShare(hashToken(tokens.future), (tx) => tx.execute(sql`delete from tasks`)),
    )).toMatch(/read-only/i);
  });
});
