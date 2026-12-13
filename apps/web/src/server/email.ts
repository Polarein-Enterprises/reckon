import "server-only";
import { getEnv } from "./env";
import { log } from "./log";

/**
 * Sends a plain-text email through Resend. Without RESEND_API_KEY nothing is sent: in
 * development the body (which may hold a sign-in code or an accept URL) is logged; in
 * production only the recipient and subject are, so a token never reaches the logs.
 */
export async function sendEmail(to: string, subject: string, text: string) {
  const { RESEND_API_KEY, EMAIL_FROM } = getEnv();
  if (!RESEND_API_KEY) {
    if (process.env.NODE_ENV === "production") {
      log.warn("email: no RESEND_API_KEY, not sent", { to, subject });
    } else {
      log.info("email:dev (no RESEND_API_KEY, not sent)", { to, subject, text });
    }
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: EMAIL_FROM, to, subject, text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Resend rejected the email (${res.status})`);
  }
}
