import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuth } from "../../src/server/auth";
import { getSql } from "../../src/db/client";
import { listUserWorkspaces } from "../../src/db/rls";
import { closeDb } from "./helpers";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let codes: string[] = [];

beforeEach(() => {
  codes = [];
  process.env.LOG_IN_TESTS = "1";
  // The dev mail transport writes the message through the structured logger (stdout).
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    const m = /Your code is (\d{6})/.exec(String(chunk));
    if (m) codes.push(m[1]);
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation((() => true) as typeof process.stderr.write);
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.LOG_IN_TESTS;
});
afterAll(closeDb);

async function signIn(email: string) {
  const auth = getAuth();
  await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
  return { auth, otp: codes.at(-1) };
}

describe("email OTP sign-up", () => {
  it("creates a uuid user, a personal workspace, a founder membership and a people row", async () => {
    const { auth, otp } = await signIn("new.person@example.test");
    expect(otp).toBeDefined();
    const res = await auth.api.signInEmailOTP({ body: { email: "new.person@example.test", otp: otp! } });
    expect(res.user.id).toMatch(UUID);
    const ws = await listUserWorkspaces(res.user.id);
    expect(ws).toHaveLength(1);
    expect(ws[0].role).toBe("founder");
    const ppl = await getSql()`select count(*)::int as n from people`; // no context: RLS hides it
    expect(ppl[0].n).toBe(0);
  });

  it("does not send a code when ALLOWED_EMAILS excludes the address", async () => {
    const prev = process.env.ALLOWED_EMAILS;
    process.env.ALLOWED_EMAILS = "only@example.test";
    // env is cached per process; parse again through a fresh module graph
    vi.resetModules();
    delete (globalThis as { __reckonAuth?: unknown }).__reckonAuth;
    try {
      const { getAuth: fresh } = await import("../../src/server/auth");
      await fresh().api.sendVerificationOTP({ body: { email: "intruder@example.test", type: "sign-in" } });
      expect(codes).toHaveLength(0);
    } finally {
      process.env.ALLOWED_EMAILS = prev ?? "";
      delete (globalThis as { __reckonAuth?: unknown }).__reckonAuth;
      vi.resetModules();
    }
  });

  it("refuses a new session to an existing user whose address was taken off ALLOWED_EMAILS", async () => {
    const email = "removed.later@example.test";
    const first = await signIn(email);
    await first.auth.api.signInEmailOTP({ body: { email, otp: first.otp! } });
    const second = await signIn(email); // a valid code, issued while the address was still allowed
    const prev = process.env.ALLOWED_EMAILS;
    process.env.ALLOWED_EMAILS = "someone.else@example.test";
    vi.resetModules();
    delete (globalThis as { __reckonAuth?: unknown }).__reckonAuth;
    try {
      const { getAuth: fresh } = await import("../../src/server/auth");
      await expect(fresh().api.signInEmailOTP({ body: { email, otp: second.otp! } })).rejects.toThrow(/not allowed/);
    } finally {
      process.env.ALLOWED_EMAILS = prev ?? "";
      delete (globalThis as { __reckonAuth?: unknown }).__reckonAuth;
      vi.resetModules();
    }
  });
});
