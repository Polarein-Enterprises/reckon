import "server-only";
import { getEnv } from "./env";
import { log } from "./log";

/**
 * How many reverse proxies sit in front of the app and append to X-Forwarded-For (TRUST_PROXY).
 * 0 (unset) means the header is ignored: any client can send it, so trusting it would let anyone
 * pick their own rate-limit bucket.
 */
export function trustedProxyHops(raw: string | undefined = getEnv().TRUST_PROXY): number {
  if (!raw) return 0;
  const v = raw.trim().toLowerCase();
  if (v === "true" || v === "yes" || v === "on") return 1;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 10 ? n : 0;
}

export const TRUST_PROXY_WARNING =
  "TRUST_PROXY is unset, so client addresses are unknown: rate limits fall back to per-link, " +
  "per-email-address and per-integration buckets plus deployment-wide ceilings, and other auth paths (Google " +
  "sign-in, sign-out) to one bucket per path. Behind a reverse proxy, set TRUST_PROXY to the number of proxies that append X-Forwarded-For.";

/** The production warning about a missing TRUST_PROXY (RV2), or null when it does not apply. */
export function trustProxyWarning(
  nodeEnv: string = getEnv().NODE_ENV,
  hops: number = trustedProxyHops(),
): string | null {
  return nodeEnv === "production" && hops < 1 ? TRUST_PROXY_WARNING : null;
}

let warned = false;

const IP_RE = /^[0-9a-f:.]{2,45}$/i;

/**
 * The client address for rate limiting, or null when it cannot be known. With TRUST_PROXY=n the
 * n-th entry from the right of X-Forwarded-For is used (each trusted proxy appends the address it
 * saw, so everything left of that is client-controlled).
 */
export function clientIp(headers: Headers, hops: number = trustedProxyHops()): string | null {
  if (hops < 1) {
    // Once per process, on the first public request: the boot-time line operators look for.
    if (!warned && trustProxyWarning(getEnv().NODE_ENV, hops)) {
      warned = true;
      log.warn(TRUST_PROXY_WARNING);
    }
    return null;
  }
  const parts = (headers.get("x-forwarded-for") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  const ip = parts[parts.length - hops];
  return ip && IP_RE.test(ip) ? ip.toLowerCase() : null;
}
