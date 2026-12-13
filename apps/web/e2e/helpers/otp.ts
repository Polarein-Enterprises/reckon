import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Same default as playwright.config.ts, which also hands it to the dev server. */
const otpFile = () => process.env.E2E_OTP_FILE ?? path.join(__dirname, "../../test-results/e2e-otp.jsonl");

/** A fresh address per test, so parallel tests never read each other's codes. */
export function uniqueEmail(tag: string): string {
  return `e2e+${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/**
 * The newest code issued for this address. Codes are stored hashed in `verification`, so the
 * server (started by Playwright with E2E_OTP_FILE) appends each code it sends to a file; a server
 * you started yourself needs that variable too. Polls until a line for the address exists.
 */
export async function readSignInCode(email: string, timeoutMs = 10_000): Promise<string> {
  const wanted = email.toLowerCase();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(otpFile())) {
      const lines = readFileSync(otpFile(), "utf8").split("\n").filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const row = JSON.parse(lines[i]) as { email: string; otp: string };
          if (row.email === wanted) return row.otp;
        } catch {
          // A half-written line: skip it, the next poll sees the whole thing.
        }
      }
    }
    if (Date.now() > deadline) throw new Error(`No sign-in code appeared for ${email}. Is the dev server running with E2E_OTP_FILE=${otpFile()}?`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Kept so specs that import it keep working; there is no connection to close any more. */
export async function closeDb() {}
