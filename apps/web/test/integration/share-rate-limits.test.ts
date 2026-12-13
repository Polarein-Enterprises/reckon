import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setRateLimitClock } from "../../src/db/rls";
import { trustProxyWarning } from "../../src/server/client-ip";
import {
  SHARE_LOAD_LIMIT,
  SHARE_PASSWORD_LIMIT,
  SHARE_PASSWORD_LINK_LIMIT,
  getSharedProjectMetrics,
  loadSharedProject,
  verifySharePassword,
} from "../../src/server/services/public-share";
import { createShareLink } from "../../src/server/services/sharing";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

/**
 * RV2: without TRUST_PROXY the client address is unknown (`ip: null`). Before the fix every visitor
 * shared `share:unknown` and `sharepw:unknown`, so one client could lock every share page and every
 * password form. Now the link is the bucket and a deployment-wide bucket only counts what the
 * narrower buckets let through.
 */

const OWNER_URL = process.env.DATABASE_OWNER_URL!;
let owner: postgres.Sql;
let f: Fixture;
let projectId: string;

const create = (opts: Parameters<typeof createShareLink>[3] = {}) => f.run((tx, ctx) => createShareLink(tx, ctx, projectId, opts));

async function bucket(key: string): Promise<number> {
  const rows = await owner<{ n: number }[]>`select coalesce(sum(count), 0)::int as n from rate_limits where key = ${key}`;
  return rows[0]?.n ?? 0;
}

beforeAll(async () => {
  // One frozen instant an hour back: every hit lands in the same window, and no other file's
  // windows (counted at their own instants) mix with this one.
  const frozen = new Date(Date.now() - 3_600_000);
  setRateLimitClock(() => frozen);
  owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  f = await newFixture("rv2");
  projectId = (await newProject(f, { name: "Shared project" })).id;
});
afterAll(async () => {
  setRateLimitClock(null);
  await owner.end({ timeout: 5 });
  await closeDb();
});

describe("RV2: share pages without a known client address", () => {
  it("one client exhausting one link's load bucket does not lock out another link", async () => {
    const a = await create();
    const b = await create();
    for (let i = 0; i < SHARE_LOAD_LIMIT.limit; i++) expect((await loadSharedProject(a.token, { ip: null })).status).toBe("ok");
    expect(await loadSharedProject(a.token, { ip: null })).toStrictEqual({ status: "rate_limited" });
    // Before RV2 both links used `share:unknown`: this load was refused.
    expect((await loadSharedProject(b.token, { ip: null })).status).toBe("ok");
    expect((await getSharedProjectMetrics(b.token, { ip: null })).status).toBe("ok");
  });

  it("refused loads do not count against the deployment-wide bucket", async () => {
    const a = await create();
    const before = await bucket("share:all");
    for (let i = 0; i < SHARE_LOAD_LIMIT.limit + 25; i++) await loadSharedProject(a.token, { ip: null });
    // Only the 60 admitted loads reach the global bucket: one client holding one link fills at most 60 of 3,000.
    expect((await bucket("share:all")) - before).toBe(SHARE_LOAD_LIMIT.limit);
  });

  it("made-up tokens touch no bucket that a real link uses", async () => {
    const a = await create();
    const before = await bucket("share:all");
    for (let i = 0; i < 80; i++) {
      expect(await loadSharedProject(`x${randomUUID()}${randomUUID()}`, { ip: null })).toStrictEqual({ status: "not_found" });
    }
    expect(await bucket("share:all")).toBe(before);
    expect((await loadSharedProject(a.token, { ip: null })).status).toBe("ok");
  });

  it("two links do not share a password bucket", async () => {
    const a = await create({ password: "correct horse" });
    const b = await create({ password: "battery staple" });
    for (let i = 0; i < SHARE_PASSWORD_LIMIT.limit; i++) {
      expect(await verifySharePassword(a.token, "wrong", null)).toStrictEqual({ status: "wrong_password" });
    }
    expect(await verifySharePassword(a.token, "correct horse", null)).toStrictEqual({ status: "rate_limited" });
    // Before RV2: `sharepw:unknown` was spent, so b's right password was refused too.
    expect((await verifySharePassword(b.token, "battery staple", null)).status).toBe("ok");
    expect(await loadSharedProject(b.token, { ip: null, password: "battery staple" })).toMatchObject({ status: "ok" });
  });
});

describe("RV2: share pages with a known client address (TRUST_PROXY)", () => {
  it("password tries are per link and address, with a per-link cap across addresses", async () => {
    const a = await create({ password: "correct horse" });
    const b = await create({ password: "battery staple" });
    const ip = `203.0.113.${Math.floor(Math.random() * 200)}`;
    for (let i = 0; i < SHARE_PASSWORD_LIMIT.limit; i++) await verifySharePassword(a.token, "wrong", ip);
    expect(await verifySharePassword(a.token, "correct horse", ip)).toStrictEqual({ status: "rate_limited" });
    // Same address, other link: its own bucket.
    expect((await verifySharePassword(b.token, "battery staple", ip)).status).toBe("ok");

    // Many addresses guessing at one link: the per-link cap holds (30 per minute in total).
    const c = await create({ password: "tr0ub4dor" });
    let refused = 0;
    for (let i = 0; i < SHARE_PASSWORD_LINK_LIMIT.limit + 5; i++) {
      const r = await verifySharePassword(c.token, "wrong", `198.51.100.${i}`);
      if (r.status === "rate_limited") refused++;
    }
    expect(refused).toBe(5);
    expect(await verifySharePassword(c.token, "tr0ub4dor", "198.51.100.250")).toStrictEqual({ status: "rate_limited" });
  });

  it("loads are limited per address", async () => {
    const a = await create();
    const ip = `192.0.2.${Math.floor(Math.random() * 200)}`;
    for (let i = 0; i < SHARE_LOAD_LIMIT.limit; i++) await loadSharedProject(a.token, { ip });
    expect(await loadSharedProject(a.token, { ip })).toStrictEqual({ status: "rate_limited" });
    expect((await loadSharedProject(a.token, { ip: "192.0.2.254" })).status).toBe("ok");
  });
});

describe("RV2: production warns when TRUST_PROXY is unset", () => {
  it("warns in production with no trusted proxy only", () => {
    expect(trustProxyWarning("production", 0)).toMatch(/TRUST_PROXY is unset/);
    expect(trustProxyWarning("production", 1)).toBeNull();
    expect(trustProxyWarning("development", 0)).toBeNull();
  });
});
