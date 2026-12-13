/**
 * The sign-up/sign-in allowlist (ALLOWED_EMAILS), as pure functions so scripts and tests can use
 * them without the auth stack. An empty list lets anyone in. There is no exception for the demo
 * address in any environment: to sign in as the seeded demo owner, list it like any other address.
 */

/** The address the demo seed creates when SEED_EMAIL is not set. */
export const DEMO_EMAIL = "demo@reckon.local";

export function isAllowedBy(allowed: readonly string[], email: string): boolean {
  return allowed.length === 0 || allowed.includes(email.trim().toLowerCase());
}

/**
 * What the seed prints after it runs: the address to sign in with, and, when ALLOWED_EMAILS would
 * refuse it, the line to add to .env.local.
 */
export function seedSignInLines(email: string, allowed: readonly string[], appUrl: string): string[] {
  const lines = [
    `sign in at ${appUrl}/sign-in as ${email} (with RESEND_API_KEY empty, the code is printed in the dev server log)`,
  ];
  if (!isAllowedBy(allowed, email)) {
    lines.push(
      `ALLOWED_EMAILS does not include ${email}, so that sign-in will be refused. For local development, add it in apps/web/.env.local:`,
      `  ALLOWED_EMAILS=${[...allowed, email].join(",")}`,
    );
  }
  return lines;
}
