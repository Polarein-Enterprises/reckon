import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { rateLimitConsume, rateLimitHit, withWorkspace } from "../db/rls";
import { account, memberships, people, user as userTable, session, verification, workspaces } from "../db/schema";
import { isAllowedBy } from "./allowlist";
import { clientIp, trustedProxyHops } from "./client-ip";
import { sendEmail } from "./email";
import { testHooksAllowed } from "./e2e-build";
import { appUrl, getEnv } from "./env";
import { log } from "./log";

export function isEmailAllowed(email: string): boolean {
  return isAllowedBy(getEnv().ALLOWED_EMAILS, email);
}

/** Personal workspace + founder membership + people row for a new user. */
export async function provisionPersonalWorkspace(u: {
  id: string;
  name: string;
  email: string;
  image?: string | null;
}) {
  const workspaceId = randomUUID();
  const label = u.name?.trim() || u.email.split("@")[0];
  await withWorkspace({ workspaceId, userId: u.id }, async (tx) => {
    await tx.insert(workspaces).values({ id: workspaceId, name: `${label}'s workspace` });
    await tx.insert(memberships).values({ workspaceId, userId: u.id, role: "founder" });
    await tx.insert(people).values({
      workspaceId,
      userId: u.id,
      displayName: label,
      email: u.email,
      avatarUrl: u.image ?? null,
    });
  });
  return workspaceId;
}

/**
 * Sign-in code limits (RV9, the RV2 approach). Per normalised email address: 5 sends and 5
 * verification attempts per 10 minutes, whatever the client. On top of that, deployment-wide
 * ceilings that only count requests the per-address bucket admitted, so one address fills at most
 * 1/60 (sends) or 1/120 (verifications) of them. Better Auth's per-IP limits (3 a minute per path)
 * apply only when TRUST_PROXY makes the client address known; without it they would be one bucket
 * per path for every visitor, so one client could stop everyone signing in.
 */
export const OTP_EMAIL_LIMIT = { limit: 5, windowSeconds: 600 } as const;
export const OTP_GLOBAL_LIMIT = {
  send: { limit: 300, windowSeconds: 600 },
  verify: { limit: 600, windowSeconds: 600 },
} as const;
const OTP_SEND_PATHS = new Set([
  "/email-otp/send-verification-otp",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
  "/email-otp/request-email-change",
]);
const OTP_VERIFY_PATHS = new Set(["/sign-in/email-otp", "/email-otp/verify-email", "/email-otp/check-verification-otp", "/email-otp/reset-password", "/email-otp/change-email"]);

/** The bucket key for an address: trimmed and lower-cased, as Better Auth stores it. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Longest valid address (RFC 5321 path limit); anything longer is refused before it reaches a bucket. */
const MAX_EMAIL_LENGTH = 254;

/**
 * The client address Better Auth keys its limits by. Set only by `handleAuthRequest` (any copy
 * the client sent is dropped), from the same TRUST_PROXY rule the public routes use.
 */
export const CLIENT_IP_HEADER = "x-reckon-client-ip";

/**
 * Every HTTP request to Better Auth goes through here (the /api/auth route). It replaces whatever
 * the client sent in CLIENT_IP_HEADER with the trusted client address, or removes it when the
 * address is unknown; Better Auth reads only that header.
 */
export function handleAuthRequest(req: Request, hops: number = trustedProxyHops()): Promise<Response> {
  const headers = new Headers(req.headers);
  headers.delete(CLIENT_IP_HEADER);
  const ip = clientIp(req.headers, hops);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  return getAuth().handler(new Request(req, { headers }));
}

/**
 * Better Auth's per-IP rule for the sign-in code paths, only when the client address is known
 * (CLIENT_IP_HEADER set by handleAuthRequest). Otherwise the per-address and deployment-wide
 * buckets in the before hook are the limit.
 */
function otpRule(path: string) {
  return (req: Request, current: { window: number; max: number }): false | { window: number; max: number } => {
    if (!req.headers.get(CLIENT_IP_HEADER)) return false;
    // The Playwright suite signs in from one address many times a minute (never in production).
    if (process.env.E2E_OTP_FILE && testHooksAllowed() && (path === "/sign-in/email-otp" || path === "/email-otp/send-verification-otp")) {
      return { window: 60, max: 10_000 };
    }
    return current;
  };
}

function otpRateLimitRules() {
  return Object.fromEntries([...OTP_SEND_PATHS, ...OTP_VERIFY_PATHS].map((p) => [p, otpRule(p)]));
}

const tooMany = (message: string, windowSeconds: number) =>
  new APIError("TOO_MANY_REQUESTS", { message }, { "retry-after": String(windowSeconds) });

/** Per-address bucket first, then the deployment-wide one; a refused request never counts against the wider bucket. */
async function limitOtp(kind: "send" | "verify", email: string): Promise<void> {
  const address = normalizeEmail(email);
  if (address.length > MAX_EMAIL_LENGTH) throw new APIError("BAD_REQUEST", { message: "Enter a valid email address." });
  if (!(await rateLimitHit(`otp-${kind}:${address}`, OTP_EMAIL_LIMIT.limit, OTP_EMAIL_LIMIT.windowSeconds))) {
    throw tooMany("Too many attempts for this address. Wait a few minutes and try again.", OTP_EMAIL_LIMIT.windowSeconds);
  }
  const global = OTP_GLOBAL_LIMIT[kind];
  if (!(await rateLimitHit(`otp-${kind}-global`, global.limit, global.windowSeconds))) {
    log.warn("auth: deployment-wide sign-in code limit reached", { kind });
    throw tooMany("Too many sign-in requests right now. Wait a few minutes and try again.", global.windowSeconds);
  }
}

/** Better Auth's rate-limit counters live in Postgres (app_rate_limit_consume), so they hold across instances and restarts. */
const databaseRateLimitStorage = {
  consume(key: string, rule: { window: number; max: number }) {
    return rateLimitConsume(key.slice(0, 300), rule.max, rule.window);
  },
};

/**
 * Test-only hook: with E2E_OTP_FILE set (never in a production build, except one built for the e2e
 * suite, see e2e-build.ts) every issued code is appended to
 * that file, because the stored code is hashed and the dev mail transport only logs it.
 */
function recordCodeForE2E(email: string, otp: string, type: string) {
  const file = process.env.E2E_OTP_FILE;
  if (!file || !testHooksAllowed()) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ email: email.toLowerCase(), otp, type, at: Date.now() })}\n`);
}

function createAuth() {
  const env = getEnv();
  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
      : {};

  return betterAuth({
    baseURL: appUrl(),
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      schema: { user: userTable, session, account, verification },
    }),
    // Our tables use uuid primary keys.
    advanced: {
      database: { generateId: "uuid" },
      // X-Forwarded-For is client-controlled unless a proxy you run overwrites it. handleAuthRequest
      // resolves the address with TRUST_PROXY (n-th entry from the right) and passes it in this header.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    rateLimit: {
      enabled: true, // on in every environment, not just production
      window: 60,
      max: 100,
      customStorage: databaseRateLimitStorage,
      customRules: otpRateLimitRules(),
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const kind = OTP_SEND_PATHS.has(ctx.path) ? "send" : OTP_VERIFY_PATHS.has(ctx.path) ? "verify" : null;
        if (!kind) return;
        const body = ctx.body as { email?: unknown; newEmail?: unknown } | undefined;
        const email = typeof body?.email === "string" ? body.email : typeof body?.newEmail === "string" ? body.newEmail : null;
        if (email === null) return; // the endpoint refuses a body without an address
        await limitOtp(kind, email);
      }),
    },
    socialProviders: google,
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 3,
        storeOTP: "hashed",
        async sendVerificationOTP({ email, otp, type }) {
          if (!isEmailAllowed(email)) {
            // Same response as for an allowed address; nothing is sent. Outside production the log
            // says how to let the address in (the sign-in page cannot say it without leaking the list).
            log.warn("auth: code requested for an address outside ALLOWED_EMAILS", {
              email,
              ...(process.env.NODE_ENV === "production" ? {} : { hint: "add it to ALLOWED_EMAILS in apps/web/.env.local" }),
            });
            return;
          }
          recordCodeForE2E(email, otp, type);
          const subject = type === "sign-in" ? "Your Reckon sign-in code" : "Your Reckon verification code";
          await sendEmail(
            email,
            subject,
            `Your code is ${otp}. It works for 10 minutes. If you did not ask for it, you can ignore this email.`,
          );
        },
      }),
      nextCookies(),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (u) => {
            if (!isEmailAllowed(u.email)) {
              throw new APIError("FORBIDDEN", { message: "This email address is not allowed to sign up." });
            }
          },
          after: async (u) => {
            await provisionPersonalWorkspace({ id: u.id, name: u.name, email: u.email, image: u.image });
          },
        },
      },
      session: {
        create: {
          // ALLOWED_EMAILS also applies to people who signed up before the list changed: no new
          // session for an address that is no longer on it (Google and email code alike).
          before: async (s) => {
            if (getEnv().ALLOWED_EMAILS.length === 0) return;
            const [u] = await getDb().select({ email: userTable.email }).from(userTable).where(eq(userTable.id, s.userId)).limit(1);
            if (!u || !isEmailAllowed(u.email)) {
              throw new APIError("FORBIDDEN", { message: "This email address is not allowed to sign in." });
            }
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

const g = globalThis as unknown as { __reckonAuth?: Auth };

/** Built on first use so importing this module never needs the environment. */
export function getAuth(): Auth {
  return (g.__reckonAuth ??= createAuth());
}

/** Used by tests to look a user up directly. */
export async function findUserByEmail(email: string) {
  const rows = await getDb().select().from(userTable).where(eq(userTable.email, email.toLowerCase()));
  return rows[0] ?? null;
}
