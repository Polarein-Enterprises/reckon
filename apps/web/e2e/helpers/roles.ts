import path from "node:path";
import postgres from "postgres";

/**
 * Signed-in browser states, written once per run by e2e/auth.setup.ts (the "setup" project) and
 * reused with `test.use({ storageState: STATE.founder })`. Outside test-results/, which Playwright
 * empties at the start of every run.
 */
const AUTH_DIR = path.join(__dirname, "../.auth");
export const STATE = {
  founder: path.join(AUTH_DIR, "founder.json"),
  member: path.join(AUTH_DIR, "member.json"),
  guest: path.join(AUTH_DIR, "guest.json"),
} as const;
export type RoleName = keyof typeof STATE;

/** The founder is the seeded demo owner (SEED_TODAY=2026-12-11 pnpm db:seed); the others join that workspace. */
export const ROLE_EMAIL: Record<RoleName, string> = {
  founder: "demo@reckon.local",
  member: "e2e-member@example.com",
  guest: "e2e-guest@example.com",
};

export const DEMO_PROJECT = "Demo: Website relaunch";

/**
 * A superuser connection for setup steps (forced RLS applies to the owner role too). E2E_ADMIN_URL,
 * or the owner URL's database as user postgres (trust auth on localhost).
 */
export function adminSql() {
  const base = process.env.E2E_ADMIN_URL ?? (process.env.DATABASE_OWNER_URL ?? process.env.DATABASE_URL ?? "").replace(/\/\/[^@]*@/, "//postgres@");
  if (!base) throw new Error("Set DATABASE_OWNER_URL (apps/web/.env.local) or E2E_ADMIN_URL for the e2e setup.");
  return postgres(base, { max: 1, onnotice: () => {} });
}
