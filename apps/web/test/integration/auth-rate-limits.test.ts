import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setRateLimitClock } from "../../src/db/rls";
import { handleAuthRequest, OTP_EMAIL_LIMIT, OTP_GLOBAL_LIMIT } from "../../src/server/auth";
import { closeDb } from "./helpers";

/*
 * RV9: sign-in code limits without TRUST_PROXY. Before the fix Better Auth keyed every visitor into
 * one bucket per path (3 sends and 3 sign-ins a minute for the whole deployment), so one client could
 * stop everyone signing in. Now the buckets are the normalised address plus a deployment-wide
 * ceiling that counts only what the per-address bucket admitted. All requests go through the
 * /api/auth route's handler with no trusted proxy (hops 0), as in a deployment without TRUST_PROXY.
 */

let codes: Array<{ email: string; otp: string }> = [];
beforeEach(() => {
  codes = [];
  process.env.LOG_IN_TESTS = "1";
  // The dev mail transport logs "Your code is ..." with the recipient in the same line.
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    const line = String(chunk);
    const m = /Your code is (\d{6})/.exec(line);
    const to = /"to":"([^"]+)"/.exec(line);
    if (m) codes.push({ email: to?.[1] ?? "", otp: m[1] });
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation((() => true) as typeof process.stderr.write);
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.LOG_IN_TESTS;
});
afterAll(closeDb);

// Fixed windows: count every hit at one instant, hours away from the other files' windows, so the
// deployment-wide buckets here start empty and no test straddles a window boundary.
let instant = new Date(Date.now() - 6 * 3600_000);
beforeAll(() => setRateLimitClock(() => instant));
afterAll(() => setRateLimitClock(null));

const email = (tag = "rv9") => `${tag}-${randomUUID()}@example.test`;
const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  handleAuthRequest(
    new Request(`http://localhost:3000/api/auth${p}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000", ...headers },
      body: JSON.stringify(body),
    }),
    0,
  );
const send = (address: string, headers?: Record<string, string>) => post("/email-otp/send-verification-otp", { email: address, type: "sign-in" }, headers);
const signIn = (address: string, otp: string) => post("/sign-in/email-otp", { email: address, otp });
const codeFor = (address: string) => codes.filter((c) => c.email === address.toLowerCase()).at(-1)?.otp;

describe("RV9: without TRUST_PROXY, one address cannot block another's sign-in", () => {
  it("an attacker who exhausts their own address leaves a different address able to get a code and sign in", async () => {
    const attacker = email("attacker");
    const sends: number[] = [];
    const tries: number[] = [];
    for (let i = 0; i < 10; i++) sends.push((await send(attacker)).status);
    for (let i = 0; i < 10; i++) tries.push((await signIn(attacker, "000000")).status);
    // Their own address is limited: 5 sends and 5 tries, then 429.
    expect(sends).toEqual([...Array(5).fill(200), ...Array(5).fill(429)]);
    expect(tries.slice(0, 5).every((s) => s !== 429)).toBe(true);
    expect(tries.slice(5)).toEqual(Array(5).fill(429));

    // Before RV9 the victim's send was the 11th hit on the shared send bucket (3 a minute): 429.
    const victim = email("victim");
    const sent = await send(victim);
    expect(sent.status).toBe(200);
    const otp = codeFor(victim);
    expect(otp).toMatch(/^\d{6}$/);
    const res = await signIn(victim, otp!);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie") ?? "").toContain("session_token");
  });

  it("many clients signing in at once are not limited by a shared per-path bucket", async () => {
    // Twenty people, one code each, in the same minute: every one gets through.
    const statuses = await Promise.all(Array.from({ length: 20 }, () => send(email("crowd")).then((r) => r.status)));
    expect(statuses).toEqual(Array(20).fill(200));
  });

  it("a made-up X-Forwarded-For or internal client-address header does not bring back per-IP buckets a client could pick", async () => {
    const a = email();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await send(a, { "x-forwarded-for": `10.1.1.${i}`, "x-reckon-client-ip": `10.2.2.${i}` })).status);
    expect(statuses).toEqual([...Array(5).fill(200), 429, 429]);
  });
});

describe("RV9: the per-address limit still holds", () => {
  it(`${OTP_EMAIL_LIMIT.limit} codes per ${OTP_EMAIL_LIMIT.windowSeconds / 60} minutes per address, in any letter case`, async () => {
    const base = email("Case");
    const cap = base[0].toUpperCase() + base.slice(1);
    const spellings = [base, base.toUpperCase(), cap, base.toLowerCase(), cap.toUpperCase(), base];
    const statuses: number[] = [];
    let last: Response | undefined;
    for (const s of spellings) {
      last = await send(s);
      statuses.push(last.status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(last!.headers.get("retry-after")).toBe(String(OTP_EMAIL_LIMIT.windowSeconds));
    expect(((await last!.json()) as { message?: string }).message).toMatch(/too many attempts for this address/i);
  });

  it("5 verification attempts per address: the sixth is refused even with the right code", async () => {
    const a = email();
    expect((await send(a)).status).toBe(200);
    const right = codeFor(a)!;
    const tries: number[] = [];
    for (let i = 0; i < OTP_EMAIL_LIMIT.limit; i++) tries.push((await signIn(a.toUpperCase(), "000000")).status);
    expect(tries.every((s) => s !== 429)).toBe(true);
    expect((await signIn(a, right)).status).toBe(429);
  });

  it("an address longer than any valid one is refused before it reaches a bucket", async () => {
    const res = await send(`${"x".repeat(300)}@example.test`);
    expect(res.status).toBe(400);
  });
});

describe("RV9: the deployment-wide ceiling still holds", () => {
  beforeAll(() => {
    instant = new Date(Date.now() - 3 * 3600_000); // a window of its own
  });

  it(`at most ${OTP_GLOBAL_LIMIT.send.limit} codes per ${OTP_GLOBAL_LIMIT.send.windowSeconds / 60} minutes across all addresses; refused requests do not count`, async () => {
    // One address over its own limit: 5 admitted (counted), 3 refused by the per-address bucket (not counted).
    const noisy = email("noisy");
    for (let i = 0; i < 8; i++) await send(noisy);

    // An attacker cycling made-up addresses fills the rest of the ceiling, then is refused.
    const room = OTP_GLOBAL_LIMIT.send.limit - OTP_EMAIL_LIMIT.limit;
    const filled: number[] = [];
    for (let i = 0; i < room; i += 25) {
      const batch = Array.from({ length: Math.min(25, room - i) }, () => send(email("cycle")).then((r) => r.status));
      filled.push(...(await Promise.all(batch)));
    }
    expect(filled.length).toBe(room);
    expect(filled.every((s) => s === 200)).toBe(true);

    const over = await send(email("late"));
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBe(String(OTP_GLOBAL_LIMIT.send.windowSeconds));
    expect(((await over.json()) as { message?: string }).message).toMatch(/too many sign-in requests right now/i);

    // Verification has its own ceiling: sign-in with a code is still possible for an address that already has one.
    expect((await signIn(noisy, "000000")).status).not.toBe(429);

    // The next window starts empty.
    instant = new Date(instant.getTime() + OTP_GLOBAL_LIMIT.send.windowSeconds * 1000);
    expect((await send(email("next"))).status).toBe(200);
  }, 60_000);
});
