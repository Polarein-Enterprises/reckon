import { z } from "zod";
import { builtForE2E } from "./e2e-build";

/** Treat empty strings (common in .env files) as unset. */
const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blank, schema.optional());

const bool = z.preprocess(
  (v) => (typeof v === "string" ? ["1", "true", "yes", "on"].includes(v.trim().toLowerCase()) : v),
  z.boolean(),
);

const encryptionKey = z
  .string({ error: "ENCRYPTION_KEY is required: 32 random bytes, base64 (openssl rand -base64 32)" })
  .refine((v) => Buffer.from(v, "base64").length === 32, {
    message: "ENCRYPTION_KEY must be 32 bytes encoded as base64 (openssl rand -base64 32)",
  });

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string({ error: "DATABASE_URL is required (connects as the reckon_app role)" }).min(1),
  DATABASE_OWNER_URL: optional(z.string()),
  APP_URL: z.preprocess(blank, z.url().default("http://localhost:3000")),
  BETTER_AUTH_URL: optional(z.url()),
  BETTER_AUTH_SECRET: z
    .string({ error: "BETTER_AUTH_SECRET is required (openssl rand -base64 32)" })
    .min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  GOOGLE_CLIENT_ID: optional(z.string()),
  GOOGLE_CLIENT_SECRET: optional(z.string()),
  RESEND_API_KEY: optional(z.string()),
  EMAIL_FROM: z.preprocess(blank, z.string().default("Reckon <onboarding@resend.dev>")),
  ALLOWED_EMAILS: z.preprocess(
    blank,
    z
      .string()
      .default("")
      .transform((v) =>
        v
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      ),
  ),
  ENCRYPTION_KEY: encryptionKey,
  ANTHROPIC_API_KEY: optional(z.string()),
  NOTION_TOKEN: optional(z.string()),
  NOTION_OAUTH_CLIENT_ID: optional(z.string()),
  NOTION_OAUTH_CLIENT_SECRET: optional(z.string()),
  NOTION_WEBHOOK_VERIFICATION_TOKEN: optional(z.string()),
  /**
   * Development and e2e only: send every Notion API call to this base URL (a local fake) instead
   * of https://api.notion.com. Refused when NODE_ENV is production (unless the build was made for
   * the e2e suite, see e2e-build.ts), so a stray value can never send tokens to another host.
   */
  NOTION_API_BASE: optional(z.url()),
  CRON_SECRET: optional(z.string().min(16, "CRON_SECRET must be at least 16 characters")),
  /** Number of reverse proxies in front of the app that set X-Forwarded-For ("1" or "true" = one). Unset: the header is ignored. */
  TRUST_PROXY: optional(z.string()),
  FEATURE_PHASE2: z.preprocess(blank, bool.default(false)),
  /**
   * How a forecast recompute runs after a change: "queue" sends project.recompute to pg-boss (the
   * worker runs it); "inline" runs it in the request right after the commit (about 20-50 ms), for
   * development without a worker. Default: queue in production, inline otherwise. A failed enqueue
   * always falls back to inline.
   */
  JOBS_MODE: optional(z.enum(["queue", "inline"])),
}).superRefine((e, ctx) => {
  if (e.NODE_ENV === "production" && e.NOTION_API_BASE && !builtForE2E()) {
    ctx.addIssue({
      code: "custom",
      path: ["NOTION_API_BASE"],
      message: "NOTION_API_BASE points Notion calls at a local fake and is refused in production. Unset it.",
    });
  }
});

export type Env = z.infer<typeof schema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join(".") || "(env)"}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join("\n")}\nSee apps/web/.env.example.`);
  }
  return result.data;
}

let cached: Env | undefined;

/** Validated on first use, so importing this module never fails a build that has no env. */
export function getEnv(): Env {
  return (cached ??= parseEnv(process.env));
}

export const env: Env = new Proxy({} as Env, {
  get: (_t, key: string) => getEnv()[key as keyof Env],
  has: (_t, key: string) => key in getEnv(),
  ownKeys: () => Reflect.ownKeys(getEnv()),
  getOwnPropertyDescriptor: (_t, key: string) => ({
    enumerable: true,
    configurable: true,
    value: getEnv()[key as keyof Env],
  }),
});

export function jobsMode(e: Env = getEnv()): "queue" | "inline" {
  return e.JOBS_MODE ?? (e.NODE_ENV === "production" ? "queue" : "inline");
}

/** Base URL for Better Auth and links in emails. */
export const appUrl = () => getEnv().BETTER_AUTH_URL ?? getEnv().APP_URL;
