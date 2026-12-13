import "server-only";
import { rateLimitHit } from "../db/rls";
import { clientIp, trustedProxyHops } from "./client-ip";
import { log } from "./log";

export interface Limit {
  limit: number;
  windowSeconds: number;
}

export interface LimitOptions {
  /**
   * The bucket to use when the client address is unknown (no TRUST_PROXY), e.g. the integration a
   * webhook URL names, so one caller cannot fill a bucket every caller shares (RV2/RV9). Default
   * "shared": one bucket for the route.
   */
  unknownClientKey?: string;
  /** Deployment-wide ceiling for the route. Counts only requests the narrower bucket admitted. */
  global?: Limit;
  /** TRUST_PROXY hops; tests pass it instead of changing the environment. */
  hops?: number;
}

const tooMany = (windowSeconds: number) =>
  new Response(JSON.stringify({ error: "Too many requests." }), {
    status: 429,
    headers: { "content-type": "application/json", "retry-after": String(windowSeconds), "cache-control": "no-store" },
  });

/**
 * Fixed-window limiter for public routes (webhooks, share pages), backed by Postgres
 * (app_rate_limit_hit), so it holds across instances. The bucket is the client address when
 * TRUST_PROXY says it can be known, otherwise `unknownClientKey` (or one shared bucket per route):
 * a limit that cannot be dodged by sending a made-up X-Forwarded-For. With `global`, a
 * deployment-wide bucket is checked after the narrower one admits the request.
 * Returns a 429 response when the caller is over a limit, else null. A database error lets the
 * request through (a limiter outage must not take the endpoint down) and is logged.
 */
export async function limitRequest(req: Request, route: string, rule: Limit, opts: LimitOptions = {}): Promise<Response | null> {
  const ip = clientIp(req.headers, opts.hops ?? trustedProxyHops());
  const buckets: Array<[string, Limit]> = [[ip ? `${route}:ip:${ip}` : `${route}:${opts.unknownClientKey ?? "shared"}`, rule]];
  if (opts.global) buckets.push([`${route}:all`, opts.global]);
  try {
    for (const [key, limit] of buckets) {
      if (!(await rateLimitHit(key, limit.limit, limit.windowSeconds))) return tooMany(limit.windowSeconds);
    }
  } catch (err) {
    log.warn("rate limiter unavailable, request allowed", { route, err });
  }
  return null;
}
