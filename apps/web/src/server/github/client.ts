import "server-only";
import { z } from "zod";

/**
 * Minimal GitHub REST client over fetch. The token goes only to https://api.github.com (pagination
 * links are checked), never into errors or logs. It stops before the hourly budget runs out: once
 * GitHub reports fewer than RESERVE requests left, the next call throws `rate_limited` instead of
 * spending them, so the caller can stop and resume on the next poll.
 */
export const GITHUB_API = "https://api.github.com";
const RESERVE = 50;
const TIMEOUT_MS = 20_000;

export type GithubErrorCode = "bad_token" | "forbidden" | "not_found" | "rate_limited" | "http";

export class GithubError extends Error {
  constructor(
    message: string,
    readonly code: GithubErrorCode,
    readonly status = 0,
  ) {
    super(message);
    this.name = "GithubError";
  }
}

export interface GithubResponse<T> {
  status: number;
  /** Null on 304 Not Modified. */
  data: T | null;
  etag: string | null;
  next: string | null;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const NEXT_RE = /<([^>]+)>;\s*rel="next"/;

export function createGithubClient(token: string, opts: { fetch?: FetchLike } = {}) {
  const doFetch = opts.fetch ?? fetch;
  let remaining = Infinity;

  async function get<T>(pathOrUrl: string, schema: z.ZodType<T>, extra: { etag?: string | null } = {}): Promise<GithubResponse<T>> {
    const url = new URL(pathOrUrl, GITHUB_API);
    if (url.origin !== GITHUB_API) throw new GithubError("Refused a GitHub link to another host.", "http");
    if (remaining < RESERVE) throw new GithubError("GitHub's hourly request limit is almost used up; the next poll continues.", "rate_limited", 429);
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "reckon",
    };
    if (extra.etag) headers["If-None-Match"] = extra.etag;
    const res = await doFetch(url.toString(), { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const left = res.headers.get("x-ratelimit-remaining");
    if (left !== null && Number.isFinite(Number(left))) remaining = Number(left);
    const etag = res.headers.get("etag");
    const next = res.headers.get("link")?.match(NEXT_RE)?.[1] ?? null;
    if (res.status === 304) return { status: 304, data: null, etag, next: null };
    if (res.status === 401) throw new GithubError("GitHub rejected the token. It may be expired or revoked.", "bad_token", 401);
    if (res.status === 429 || (res.status === 403 && (left === "0" || res.headers.has("retry-after")))) {
      remaining = 0;
      throw new GithubError("GitHub's request limit was reached; the next poll continues.", "rate_limited", res.status);
    }
    if (res.status === 403) throw new GithubError("The token is not allowed to read this. Give it read access to the repository's contents, metadata and pull requests.", "forbidden", 403);
    if (res.status === 404) throw new GithubError("GitHub cannot find that, or the token cannot see it.", "not_found", 404);
    if (!res.ok) throw new GithubError(`GitHub answered ${res.status}.`, "http", res.status);
    const parsed = schema.safeParse(await res.json());
    if (!parsed.success) throw new GithubError(`Unexpected response from GitHub (${url.pathname}).`, "http", res.status);
    return { status: res.status, data: parsed.data, etag, next };
  }

  /** Follows rel="next" up to `maxPages`. `truncated` says whether more pages were left. */
  async function all<T>(path: string, item: z.ZodType<T>, maxPages: number): Promise<{ items: T[]; truncated: boolean }> {
    const items: T[] = [];
    let url: string | null = path;
    for (let page = 0; url && page < maxPages; page++) {
      const r: GithubResponse<T[]> = await get(url, z.array(item));
      items.push(...(r.data ?? []));
      url = r.next;
    }
    return { items, truncated: url !== null };
  }

  return { get, all };
}

export type GithubClient = ReturnType<typeof createGithubClient>;

/* ---------------------------------------------- response shapes (only what we read) */

export const ghUser = z.object({ login: z.string() }).passthrough();
export const ghRepo = z.object({ full_name: z.string(), private: z.boolean() }).passthrough();
export const ghPull = z
  .object({
    number: z.number().int(),
    title: z.string(),
    updated_at: z.string(),
    merged_at: z.string().nullable(),
    user: z.object({ login: z.string() }).nullable(),
    head: z.object({ ref: z.string() }),
    merge_commit_sha: z.string().nullable().optional(),
  })
  .passthrough();
export const ghCommit = z
  .object({
    sha: z.string(),
    commit: z.object({
      message: z.string(),
      author: z.object({ name: z.string().nullish(), email: z.string().nullish(), date: z.string().nullish() }).nullable(),
    }),
    author: z.object({ login: z.string() }).nullable(),
  })
  .passthrough();
export const ghFile = z
  .object({ filename: z.string(), additions: z.number().int(), deletions: z.number().int() })
  .passthrough();

export type GhPull = z.infer<typeof ghPull>;
export type GhCommit = z.infer<typeof ghCommit>;
export type GhFile = z.infer<typeof ghFile>;
