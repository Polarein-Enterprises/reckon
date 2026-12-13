import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getSql } from "../../src/db/client";
import { rateLimitConsume, rateLimitHit, setRateLimitClock } from "../../src/db/rls";
import { getAuth, handleAuthRequest, OTP_EMAIL_LIMIT } from "../../src/server/auth";
import { clientIp, trustedProxyHops } from "../../src/server/client-ip";
import { limitRequest } from "../../src/server/rate-limit";
import { closeDb } from "./helpers";

// RF3. Better Auth's own limiter (per IP, stored in Postgres), the per-email OTP limits, hashed
// codes, the e2e code file, and the limiter shared by public routes.

let codes: string[] = [];
beforeEach(() => {
  codes = [];
  process.env.LOG_IN_TESTS = "1";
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

// Every limit below is a fixed window. Count all hits at one frozen instant so no test can straddle
// a window boundary (FL1); the "fixed windows" block moves the clock on purpose.
const frozen = new Date();
beforeAll(() => setRateLimitClock(() => frozen));
afterAll(() => setRateLimitClock(null));

const email = () => `rl-${randomUUID()}@example.test`;
/** An HTTP request through the /api/auth route, behind one trusted proxy (TRUST_PROXY=1) unless `hops` says otherwise. */
const post = (p: string, body: unknown, headers: Record<string, string> = {}, hops = 1) =>
  handleAuthRequest(
    new Request(`http://localhost:3000/api/auth${p}`, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", ...headers }, body: JSON.stringify(body) }),
    hops,
  );

async function failure(p: Promise<unknown>): Promise<{ status?: string; message?: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { status?: string; body?: { message?: string }; message?: string };
    return { status: err.status, message: err.body?.message ?? err.message };
  }
  throw new Error("expected a failure");
}

describe("Better Auth limiter", () => {
  it("is on in every environment (NODE_ENV=test here) and answers 429 with Retry-After once a known client is over its limit", async () => {
    const statuses: number[] = [];
    let last: Response | undefined;
    for (let i = 0; i < 5; i++) {
      // A new address each time, from one trusted client address: this is the per-IP rule (3 per minute).
      last = await post("/email-otp/send-verification-otp", { email: email(), type: "sign-in" }, { "x-forwarded-for": "203.0.113.7" });
      statuses.push(last.status);
    }
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses.slice(3)).toEqual([429, 429]);
    expect(Number(last!.headers.get("x-retry-after") ?? last!.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another client address has its own bucket.
    expect((await post("/email-otp/send-verification-otp", { email: email(), type: "sign-in" }, { "x-forwarded-for": "203.0.113.8" })).status).toBe(200);
  });

  it("keys by the address TRUST_PROXY resolves: a client cannot pick its bucket with the internal header or a longer X-Forwarded-For", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await post(
        "/email-otp/send-verification-otp",
        { email: email(), type: "sign-in" },
        { "x-forwarded-for": `10.9.9.${i}, 203.0.113.20`, "x-reckon-client-ip": `10.8.8.${i}` },
      );
      statuses.push(res.status);
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
    // TRUST_PROXY=2: the second entry from the right is the client, the same rule the public routes use.
    const two = [];
    for (let i = 0; i < 4; i++) two.push((await post("/email-otp/send-verification-otp", { email: email(), type: "sign-in" }, { "x-forwarded-for": `198.51.100.4, 10.0.0.${i}` }, 2)).status);
    expect(two).toEqual([200, 200, 200, 429]);
    expect((await post("/email-otp/send-verification-otp", { email: email(), type: "sign-in" }, { "x-forwarded-for": "198.51.100.5, 10.0.0.1" }, 2)).status).toBe(200);
  });

  it("keeps its counters in Postgres (rate_limits, reachable only through definer functions), not in this process", async () => {
    const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    try {
      const rows = await owner`select key, count from rate_limits where key = '203.0.113.7|/email-otp/send-verification-otp'`;
      expect(rows.length).toBeGreaterThan(0);
      expect(Number(rows[0].count)).toBeGreaterThanOrEqual(5);
    } finally {
      await owner.end({ timeout: 5 });
    }
    // The app role itself cannot read or write the table.
    await expect(getSql()`select count(*) from rate_limits`).rejects.toThrow(/permission denied/);
  });
});

describe("OTP per email", () => {
  it(`allows ${OTP_EMAIL_LIMIT.limit} sends per ${OTP_EMAIL_LIMIT.windowSeconds / 60} minutes per address, then refuses with 429`, async () => {
    const e = email();
    const auth = getAuth();
    for (let i = 0; i < OTP_EMAIL_LIMIT.limit; i++) await auth.api.sendVerificationOTP({ body: { email: e, type: "sign-in" } });
    const err = await failure(auth.api.sendVerificationOTP({ body: { email: e, type: "sign-in" } }));
    expect(err.status).toBe("TOO_MANY_REQUESTS");
    expect(err.message).toMatch(/too many attempts/i);
    // Another address is not affected.
    await auth.api.sendVerificationOTP({ body: { email: email(), type: "sign-in" } });
  });

  it("allows 5 verification attempts per address in the window, however many codes were issued", async () => {
    const e = email();
    const auth = getAuth();
    await auth.api.sendVerificationOTP({ body: { email: e, type: "sign-in" } });
    const attempts: (string | undefined)[] = [];
    for (let i = 0; i < OTP_EMAIL_LIMIT.limit; i++) attempts.push((await failure(auth.api.signInEmailOTP({ body: { email: e, otp: "000000" } }))).status);
    expect(attempts.every((s) => s !== "TOO_MANY_REQUESTS")).toBe(true); // wrong codes, but not rate limited yet
    // The sixth is refused by the limiter even with the right code: guessing is capped per address, not per code.
    const right = codes.at(-1)!;
    const sixth = await failure(auth.api.signInEmailOTP({ body: { email: e, otp: right } }));
    expect(sixth.status).toBe("TOO_MANY_REQUESTS");
  });
});

describe("stored codes are hashed", () => {
  it("the verification row does not hold the code, and the code still signs in", async () => {
    const e = email();
    const auth = getAuth();
    await auth.api.sendVerificationOTP({ body: { email: e, type: "sign-in" } });
    const code = codes.at(-1)!;
    expect(code).toMatch(/^\d{6}$/);
    const rows = await getSql()`select value from verification where identifier = ${`sign-in-otp-${e}`}`;
    expect(rows).toHaveLength(1);
    expect(String(rows[0].value)).not.toContain(code);
    expect(String(rows[0].value).length).toBeGreaterThan(20);
    const res = await auth.api.signInEmailOTP({ body: { email: e, otp: code } });
    expect(res.user.email).toBe(e);
  });
});

describe("E2E_OTP_FILE hook", () => {
  const dirs: string[] = [];
  afterEach(() => {
    delete process.env.E2E_OTP_FILE;
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const newFile = () => {
    const d = mkdtempSync(path.join(tmpdir(), "reckon-otp-"));
    dirs.push(d);
    return path.join(d, "sub", "otp.jsonl");
  };

  it("writes each issued code to the file when set outside production", async () => {
    const file = newFile();
    process.env.E2E_OTP_FILE = file;
    const e = email();
    await getAuth().api.sendVerificationOTP({ body: { email: e, type: "sign-in" } });
    const line = JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1)!) as { email: string; otp: string };
    expect(line.email).toBe(e);
    expect(line.otp).toBe(codes.at(-1));
  });

  it("never writes in production", async () => {
    const file = newFile();
    process.env.E2E_OTP_FILE = file;
    const prev = process.env.NODE_ENV;
    vi.stubEnv("NODE_ENV", "production");
    try {
      await getAuth().api.sendVerificationOTP({ body: { email: email(), type: "sign-in" } });
    } finally {
      vi.stubEnv("NODE_ENV", prev ?? "test");
    }
    expect(existsSync(file)).toBe(false);
  });
});

describe("client address and the public-route limiter", () => {
  it("X-Forwarded-For is ignored unless TRUST_PROXY says how many proxies set it", () => {
    const h = new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" });
    expect(trustedProxyHops(undefined)).toBe(0);
    expect(trustedProxyHops("")).toBe(0);
    expect(trustedProxyHops("1")).toBe(1);
    expect(trustedProxyHops("true")).toBe(1);
    expect(trustedProxyHops("2")).toBe(2);
    expect(trustedProxyHops("banana")).toBe(0);
    expect(clientIp(h, 0)).toBeNull();
    // One trusted proxy appended the address it saw; what the client wrote to the left of it is ignored.
    expect(clientIp(h, 1)).toBe("203.0.113.9");
    expect(clientIp(h, 2)).toBe("6.6.6.6");
    expect(clientIp(new Headers({ "x-forwarded-for": "not an ip" }), 1)).toBeNull();
    expect(clientIp(new Headers(), 1)).toBeNull();
  });

  it("a made-up X-Forwarded-For does not buy a fresh bucket", async () => {
    const route = `test-route-${randomUUID()}`;
    const limit = { limit: 3, windowSeconds: 60 };
    const results: (Response | null)[] = [];
    for (let i = 0; i < 5; i++) results.push(await limitRequest(new Request("http://localhost/x", { headers: { "x-forwarded-for": `10.0.0.${i}` } }), route, limit));
    expect(results.map((r) => r?.status ?? 200)).toEqual([200, 200, 200, 429, 429]);
    expect(results[3]!.headers.get("retry-after")).toBe("60");
  });
});

describe("fixed windows", () => {
  const W = 60;
  // Start of the current 60-second window, by the same arithmetic the database uses.
  const windowStart = () => Math.floor(Date.now() / 1000 / W) * W * 1000;

  it("counts a hit in the window of the instant it is made at: the last second of one window, then the first of the next", async () => {
    const key = `test-window:${randomUUID()}`;
    const start = windowStart();
    setRateLimitClock(() => new Date(start + (W - 1) * 1000));
    for (let i = 0; i < 3; i++) expect(await rateLimitHit(key, 3, W)).toBe(true);
    expect(await rateLimitHit(key, 3, W)).toBe(false);
    const refused = await rateLimitConsume(`${key}:c`, 1, W).then(() => rateLimitConsume(`${key}:c`, 1, W));
    expect(refused).toEqual({ allowed: false, retryAfter: 1 });
    setRateLimitClock(() => new Date(start + W * 1000));
    expect(await rateLimitHit(key, 3, W)).toBe(true);
    expect(await rateLimitConsume(`${key}:c`, 1, W)).toEqual({ allowed: true, retryAfter: null });
    setRateLimitClock(() => frozen);
  });

  it("refuses an instant more than a day from the database's now()", async () => {
    setRateLimitClock(() => new Date(Date.now() + 2 * 86_400_000));
    try {
      await expect(rateLimitHit(`test-window:${randomUUID()}`, 3, W)).rejects.toThrow();
      await expect(rateLimitConsume(`test-window:${randomUUID()}`, 3, W)).rejects.toThrow();
    } finally {
      setRateLimitClock(() => frozen);
    }
  });

  it("without a clock (production) the window is the database's now()", async () => {
    setRateLimitClock(null);
    try {
      const key = `test-window:${randomUUID()}`;
      expect(await rateLimitHit(key, 1, 86_400)).toBe(true);
      expect(await rateLimitHit(key, 1, 86_400)).toBe(false);
    } finally {
      setRateLimitClock(() => frozen);
    }
  });

  it("the clock cannot be set in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(() => setRateLimitClock(() => new Date())).toThrow(/tests only/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
