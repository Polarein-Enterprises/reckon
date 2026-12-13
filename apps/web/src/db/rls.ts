import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { log } from "../server/log";
import { getDb } from "./client";

type Db = ReturnType<typeof getDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface WorkspaceContext {
  workspaceId: string;
  /** Null for the public share page (no signed-in user). */
  userId: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, what: string) {
  if (!UUID_RE.test(value)) throw new Error(`${what} must be a UUID`);
}

type AfterCommit = () => void | Promise<void>;
const commitHooks = new AsyncLocalStorage<AfterCommit[]>();

/**
 * Runs `fn` once the surrounding `withWorkspace` transaction has COMMITTED (never on rollback).
 * Failures are logged, not thrown: the data is already saved. Used for side effects that must
 * not run inside the transaction, such as enqueueing a job or calling an external API.
 * Outside `withWorkspace` it runs immediately.
 */
export function afterCommit(fn: AfterCommit): void {
  const hooks = commitHooks.getStore();
  if (hooks) hooks.push(fn);
  else void Promise.resolve().then(fn).catch((err: unknown) => log.warn("afterCommit hook failed", { err }));
}

/**
 * Opens a transaction, sets `app.workspace_id` and `app.user_id` transaction-locally and
 * runs `fn`. Every application query goes through here; RLS policies compare
 * workspace_id with this setting, so a query can never see another workspace's rows.
 */
export async function withWorkspace<T>(
  ctx: WorkspaceContext,
  fn: (tx: Tx) => Promise<T>,
  /** publicShare: the share page (no user); sets app.public_share, which the own-row tables refuse (migration 0018). */
  opts: { readOnly?: boolean; publicShare?: boolean } = {},
): Promise<T> {
  assertUuid(ctx.workspaceId, "workspaceId");
  if (ctx.userId) assertUuid(ctx.userId, "userId");
  const hooks: AfterCommit[] = [];
  const result = await commitHooks.run(hooks, () =>
    getDb().transaction(async (tx) => {
      if (opts.readOnly) await tx.execute(sql`set transaction read only`);
      await tx.execute(
        sql`select set_config('app.workspace_id', ${ctx.workspaceId}, true), set_config('app.user_id', ${ctx.userId ?? ""}, true), set_config('app.public_share', ${opts.publicShare ? "on" : ""}, true)`,
      );
      return fn(tx);
    }),
  );
  for (const hook of hooks) {
    try {
      await hook();
    } catch (err) {
      log.warn("afterCommit hook failed", { err });
    }
  }
  return result;
}

export interface UserWorkspace {
  workspaceId: string;
  workspaceName: string;
  role: "founder" | "admin" | "team_lead" | "member" | "viewer" | "guest";
}

/** Workspaces (with role) for a user, before any workspace context exists. */
export async function listUserWorkspaces(userId: string): Promise<UserWorkspace[]> {
  assertUuid(userId, "userId");
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    const rows = await tx.execute<{ workspace_id: string; workspace_name: string; role: UserWorkspace["role"] }>(
      sql`select * from app_user_workspaces(${userId}::uuid)`,
    );
    return Array.from(rows).map((r) => ({
      workspaceId: r.workspace_id,
      workspaceName: r.workspace_name,
      role: r.role,
    }));
  });
}

/** Every workspace id (app_list_workspace_ids), for jobs that fan out per workspace. Ids only. */
export async function listWorkspaceIds(): Promise<string[]> {
  const rows = await getDb().execute<{ app_list_workspace_ids: string }>(sql`select app_list_workspace_ids()`);
  return Array.from(rows).map((r) => r.app_list_workspace_ids);
}

export interface ResolvedShare {
  shareLinkId: string;
  workspaceId: string;
  projectId: string;
  settings: {
    hideNames: boolean;
    hideTaskDetails: boolean;
    dialOnly: boolean;
    hasPassword: boolean;
    expiresAt: string | null;
  };
  passwordHash: string | null;
}

/** Calls app_resolve_share_token: null if the link is unknown, revoked or expired. Counts a view. */
export async function resolveShareToken(tokenHash: string): Promise<ResolvedShare | null> {
  const rows = await getDb().execute<{
    share_link_id: string;
    workspace_id: string;
    project_id: string;
    settings: ResolvedShare["settings"];
    password_hash: string | null;
  }>(sql`select * from app_resolve_share_token(${tokenHash})`);
  const r = Array.from(rows)[0];
  if (!r) return null;
  return {
    shareLinkId: r.share_link_id,
    workspaceId: r.workspace_id,
    projectId: r.project_id,
    settings: r.settings,
    passwordHash: r.password_hash,
  };
}

/** Like resolveShareToken, but does not count a view (used before a password is verified). */
export async function peekShareToken(tokenHash: string): Promise<ResolvedShare | null> {
  const rows = await getDb().execute<{
    share_link_id: string;
    workspace_id: string;
    project_id: string;
    settings: ResolvedShare["settings"];
    password_hash: string | null;
  }>(sql`select * from app_peek_share_token(${tokenHash})`);
  const r = Array.from(rows)[0];
  if (!r) return null;
  return {
    shareLinkId: r.share_link_id,
    workspaceId: r.workspace_id,
    projectId: r.project_id,
    settings: r.settings,
    passwordHash: r.password_hash,
  };
}

let rateLimitClock: (() => Date) | null = null;

/**
 * Test hook: count rate-limit hits at this clock's instant instead of the database's now(), so a
 * test that makes N hits in a row cannot straddle a fixed-window boundary. The database refuses an
 * instant more than a day from now(). Not allowed in production. Pass null to go back to now().
 */
export function setRateLimitClock(clock: (() => Date) | null): void {
  if (clock && process.env.NODE_ENV === "production") throw new Error("setRateLimitClock is for tests only");
  rateLimitClock = clock;
}

/** The instant a hit is counted at; null (always, outside tests) means the database's now(). */
function rateLimitAt(): string | null {
  return rateLimitClock ? rateLimitClock().toISOString() : null;
}

/** Fixed-window counter. Returns true while the caller is within `limit` per `windowSeconds`. */
export async function rateLimitHit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const rows = await getDb().execute<{ ok: boolean }>(
    sql`select app_rate_limit_hit(${key}, ${limit}::int, ${windowSeconds}::int, ${rateLimitAt()}::timestamptz) as ok`,
  );
  return Array.from(rows)[0]?.ok === true;
}

/** Same fixed window as rateLimitHit, plus the seconds until the window frees up when refused (Better Auth's storage). */
export async function rateLimitConsume(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; retryAfter: number | null }> {
  const rows = await getDb().execute<{ allowed: boolean; retry_after: number | null }>(
    sql`select * from app_rate_limit_consume(${key}, ${limit}::int, ${windowSeconds}::int, ${rateLimitAt()}::timestamptz)`,
  );
  const r = Array.from(rows)[0];
  return { allowed: r?.allowed === true, retryAfter: r?.retry_after ?? null };
}

export interface ResolvedInvitation {
  invitationId: string;
  workspaceId: string;
  projectId: string | null;
  role: string;
  email: string;
}

/** Calls app_resolve_invitation: null if the token is unknown, already accepted or expired. */
export async function resolveInvitation(tokenHash: string): Promise<ResolvedInvitation | null> {
  const rows = await getDb().execute<{
    invitation_id: string;
    workspace_id: string;
    project_id: string | null;
    role: string;
    email: string;
  }>(sql`select * from app_resolve_invitation(${tokenHash})`);
  const r = Array.from(rows)[0];
  if (!r) return null;
  return { invitationId: r.invitation_id, workspaceId: r.workspace_id, projectId: r.project_id, role: r.role, email: r.email };
}

/**
 * Public share page access: resolves the token through the definer function, then runs
 * `fn` in a read-only workspace transaction. Returns null when the link is not valid.
 * `fn` receives the share so it can restrict itself to `share.projectId` (RLS scopes to
 * the workspace only) and honour the hide options.
 */
export async function withPublicShare<T>(
  tokenHash: string,
  fn: (tx: Tx, share: ResolvedShare) => Promise<T>,
): Promise<T | null> {
  const share = await resolveShareToken(tokenHash);
  if (!share) return null;
  return withWorkspace({ workspaceId: share.workspaceId, userId: null }, (tx) => fn(tx, share), {
    readOnly: true,
    publicShare: true,
  });
}
