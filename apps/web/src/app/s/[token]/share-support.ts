import "server-only";
import { headers } from "next/headers";
import { clientIp as trustedClientIp } from "@/server/client-ip";

export const SHARE_PROOF_COOKIE = "share_proof";

/**
 * Client IP for rate limiting: only from X-Forwarded-For when TRUST_PROXY says a proxy sets it.
 * null when it cannot be known; the share service then limits per link, never one shared bucket (RV2).
 */
export async function clientIp(): Promise<string | null> {
  const h = await headers();
  return trustedClientIp(h);
}
