import "server-only";
import { createHmac } from "node:crypto";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { peekShareToken, rateLimitHit, withPublicShare, type ResolvedShare, type Tx } from "../../db/rls";
import { milestones, people, projects, taskAssignees, tasks } from "../../db/schema";
import { hashToken, safeEqual, verifyPassword } from "../crypto";
import { getEnv } from "../env";
import { getProjectMetrics } from "./forecast";
import { buildSharedView, type SharedProjectView } from "./shared-view";

/**
 * Public share data. The share page has no session, so RLS only scopes to the workspace;
 * every query here filters by the link's project id and selects explicit columns, never
 * `select *`. Unknown, revoked and expired tokens all give the same `not_found`.
 */

/**
 * Rate limits for the public share page (RV2, DECISIONS "Share-page rate limits never share one
 * bucket across links"). The per-client bucket is the visitor's address when TRUST_PROXY says it can
 * be known, otherwise the link itself, so without a trusted proxy one client can at most slow down
 * the one link it already holds. A deployment-wide bucket bounds the total; it only counts requests
 * the narrower buckets let through, so a single client (one address, or one link) can fill at most
 * 1/50 of it (loads) or 1/30 (passwords).
 */
export const SHARE_LOAD_LIMIT = { limit: 60, windowSeconds: 60 } as const;
export const SHARE_LOAD_GLOBAL_LIMIT = { limit: 3000, windowSeconds: 60 } as const;
/** Password tries per link per client (per link when the client address is unknown). */
export const SHARE_PASSWORD_LIMIT = { limit: 10, windowSeconds: 60 } as const;
/** Password tries per link from every client together: bounds a distributed guess at one password. */
export const SHARE_PASSWORD_LINK_LIMIT = { limit: 30, windowSeconds: 60 } as const;
export const SHARE_PASSWORD_GLOBAL_LIMIT = { limit: 300, windowSeconds: 60 } as const;

type Rule = { readonly limit: number; readonly windowSeconds: number };

/** undefined: no limits (tests, jobs). null or "": the client address is unknown. */
function clientOf(opts: LoadSharedOpts): string | null | undefined {
  return opts.ip === undefined ? undefined : opts.ip || null;
}

/** Hits each bucket in order and stops at the first that refuses, so a refused call never counts against the wider buckets. */
async function withinLimits(buckets: ReadonlyArray<readonly [string, Rule]>): Promise<boolean> {
  for (const [key, rule] of buckets) {
    if (!(await rateLimitHit(key, rule.limit, rule.windowSeconds))) return false;
  }
  return true;
}

export interface SharedTaskDTO {
  id: string;
  /** Absent when the link hides task details. */
  title?: string;
  status: "backlog" | "todo" | "in_progress" | "in_review" | "done" | "cancelled";
  size: "XS" | "S" | "M" | "L" | "XL" | null;
  /** Decimal string, e.g. "3.00", or null. */
  estimatePoints: string | null;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  milestoneId: string | null;
  /** Display names, or "Contributor 1", "Contributor 2", ... when the link hides names. */
  assignees: string[];
}

export interface SharedMilestoneDTO {
  id: string;
  name: string;
  dueDate: string | null;
  weight: string;
  position: number;
  status: "upcoming" | "active" | "done" | "cancelled";
  completedAt: string | null;
}

export interface SharedProjectDTO {
  /** ISO time the data was read. */
  asOf: string;
  options: { hideNames: boolean; hideTaskDetails: boolean; dialAndMilestonesOnly: boolean };
  project: {
    name: string;
    status: "planning" | "active" | "paused" | "done" | "cancelled";
    startDate: string | null;
    targetDate: string | null;
    progressMethod: "weighted_effort" | "milestone_weighted" | "task_count" | "manual";
    manualPercent: string | null;
  };
  /** Headline numbers over tasks that are in scope (not cancelled, not deleted). */
  summary: {
    taskCount: number;
    doneCount: number;
    totalPoints: number;
    donePoints: number;
  };
  milestones: SharedMilestoneDTO[];
  /** Absent when the link is dial and milestones only. */
  tasks?: SharedTaskDTO[];
}

export type LoadSharedResult =
  | { status: "ok"; data: SharedProjectDTO }
  | { status: "password_required"; wrongPassword?: boolean }
  | { status: "not_found" }
  | { status: "rate_limited" };

export interface LoadSharedOpts {
  /** A password typed by the visitor (counts against the password rate limit). */
  password?: string;
  /** A proof issued by verifySharePassword (kept in a cookie), valid until the password changes. */
  accessProof?: string;
  /**
   * Client address for rate limiting: a string when TRUST_PROXY lets us know it, null when it cannot
   * be known (the link then is the bucket). Omit (undefined) only in tests and jobs: no limits apply.
   */
  ip?: string | null;
}

function proofFor(shareLinkId: string, passwordHash: string): string {
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET)
    .update(`share-access:${shareLinkId}:${passwordHash}`)
    .digest("base64url");
}

type Peek = NonNullable<Awaited<ReturnType<typeof peekShareToken>>>;

/** Checks the password gate. Returns null when the visitor may proceed. */
async function gate(share: Peek, opts: LoadSharedOpts): Promise<LoadSharedResult | null> {
  if (!share.settings.hasPassword || !share.passwordHash) return null;
  if (opts.accessProof && safeEqual(opts.accessProof, proofFor(share.shareLinkId, share.passwordHash))) return null;
  if (opts.password === undefined) return { status: "password_required" };
  const client = clientOf(opts);
  if (client !== undefined) {
    const link = share.shareLinkId;
    const ok = await withinLimits([
      [`sharepw:${link}:${client ?? "unknown"}`, SHARE_PASSWORD_LIMIT],
      [`sharepw:${link}`, SHARE_PASSWORD_LINK_LIMIT],
      ["sharepw:all", SHARE_PASSWORD_GLOBAL_LIMIT],
    ]);
    if (!ok) return { status: "rate_limited" };
  }
  if (!(await verifyPassword(opts.password, share.passwordHash))) return { status: "password_required", wrongPassword: true };
  return null;
}

/**
 * Verifies a password without counting a view and returns a proof for a cookie. The
 * result for an unknown, revoked or expired link is `not_found`, as everywhere else.
 */
export async function verifySharePassword(
  rawToken: string,
  password: string,
  ip?: string | null,
): Promise<{ status: "ok"; proof: string } | { status: "wrong_password" | "not_found" | "rate_limited" }> {
  const share = await peekShareToken(hashToken(rawToken));
  if (!share) return { status: "not_found" };
  if (!share.passwordHash) return { status: "ok", proof: "" };
  const blocked = await gate(share, { password, ip });
  if (!blocked) return { status: "ok", proof: proofFor(share.shareLinkId, share.passwordHash) };
  return { status: blocked.status === "rate_limited" ? "rate_limited" : "wrong_password" };
}

/**
 * Load limits, then the link. A known client address is limited before the token is looked up (a
 * flood of made-up tokens from one address stops at its own bucket). Without an address the bucket
 * is the link, so unknown tokens are not limited at all: each costs one indexed lookup, the same as
 * a limiter hit, and none of them can touch a real link's bucket.
 */
async function admit(
  tokenHash: string,
  opts: LoadSharedOpts,
): Promise<{ share: Peek } | { status: "not_found" } | { status: "rate_limited" }> {
  const client = clientOf(opts);
  if (client && !(await rateLimitHit(`share:ip:${client}`, SHARE_LOAD_LIMIT.limit, SHARE_LOAD_LIMIT.windowSeconds))) {
    return { status: "rate_limited" };
  }
  const share = await peekShareToken(tokenHash);
  if (!share) return { status: "not_found" };
  if (client !== undefined) {
    const buckets: Array<readonly [string, Rule]> = [];
    if (client === null) buckets.push([`share:link:${share.shareLinkId}`, SHARE_LOAD_LIMIT]);
    buckets.push(["share:all", SHARE_LOAD_GLOBAL_LIMIT]);
    if (!(await withinLimits(buckets))) return { status: "rate_limited" };
  }
  return { share };
}

export type LoadSharedViewResult =
  | { status: "ok"; data: SharedProjectView }
  | Exclude<LoadSharedResult, { status: "ok" }>;

/**
 * The share page's data: same access rules as `loadSharedProject`, plus the engine's numbers for
 * exactly the shared project (`getProjectMetrics`, never persisted: this transaction is read-only),
 * redacted per the link's options into an allow-listed `SharedProjectView`.
 */
export async function getSharedProjectMetrics(rawToken: string, opts: LoadSharedOpts = {}): Promise<LoadSharedViewResult> {
  const tokenHash = hashToken(rawToken);
  const access = await admit(tokenHash, opts);
  if ("status" in access) return access;
  const blocked = await gate(access.share, opts);
  if (blocked) return blocked as Exclude<LoadSharedResult, { status: "ok" }>;
  const data = await withPublicShare(tokenHash, async (tx, s) => {
    const dto = await buildSharedDto(tx, s);
    if (!dto) return null;
    const res = await getProjectMetrics(tx, s.projectId, { persist: false });
    return buildSharedView(tx, dto, res);
  });
  if (!data) return { status: "not_found" };
  return { status: "ok", data };
}

export async function loadSharedProject(rawToken: string, opts: LoadSharedOpts = {}): Promise<LoadSharedResult> {
  const tokenHash = hashToken(rawToken);
  const access = await admit(tokenHash, opts);
  if ("status" in access) return access;
  const blocked = await gate(access.share, opts);
  if (blocked) return blocked;

  // withPublicShare resolves again (and counts the view); a link revoked in between gives null.
  const data = await withPublicShare(tokenHash, (tx, s) => buildSharedDto(tx, s));
  if (!data) return { status: "not_found" };
  return { status: "ok", data };
}


async function buildSharedDto(tx: Tx, s: ResolvedShare): Promise<SharedProjectDTO | null> {
    const { hideNames, hideTaskDetails, dialOnly } = s.settings;
    const ws = s.workspaceId;
    const [p] = await tx
      .select({
        name: projects.name,
        status: projects.status,
        startDate: projects.startDate,
        targetDate: projects.targetDate,
        progressMethod: projects.progressMethod,
        manualPercent: projects.manualPercent,
      })
      .from(projects)
      .where(and(eq(projects.workspaceId, ws), eq(projects.id, s.projectId)))
      .limit(1);
    if (!p) return null;

    const ms = await tx
      .select({
        id: milestones.id,
        name: milestones.name,
        dueDate: milestones.dueDate,
        weight: milestones.weight,
        position: milestones.position,
        status: milestones.status,
        completedAt: milestones.completedAt,
      })
      .from(milestones)
      .where(and(eq(milestones.workspaceId, ws), eq(milestones.projectId, s.projectId)))
      .orderBy(asc(milestones.position), asc(milestones.createdAt));

    const rows = await tx
      .select({
        id: tasks.id,
        title: tasks.title,
        status: tasks.status,
        size: tasks.size,
        estimatePoints: tasks.estimatePoints,
        startDate: tasks.startDate,
        dueDate: tasks.dueDate,
        completedAt: tasks.completedAt,
        milestoneId: tasks.milestoneId,
      })
      .from(tasks)
      .where(
        and(eq(tasks.workspaceId, ws), eq(tasks.projectId, s.projectId), isNull(tasks.deletedAt), ne(tasks.status, "cancelled")),
      )
      .orderBy(asc(tasks.position), asc(tasks.createdAt));

    const pts = (v: string | null) => (v === null ? 0 : Number(v));
    const summary = {
      taskCount: rows.length,
      doneCount: rows.filter((r) => r.status === "done").length,
      totalPoints: rows.reduce((a, r) => a + pts(r.estimatePoints), 0),
      donePoints: rows.filter((r) => r.status === "done").reduce((a, r) => a + pts(r.estimatePoints), 0),
    };

    const dto: SharedProjectDTO = {
      asOf: new Date().toISOString(),
      options: { hideNames, hideTaskDetails, dialAndMilestonesOnly: dialOnly },
      project: {
        name: p.name,
        status: p.status,
        startDate: p.startDate,
        targetDate: p.targetDate,
        progressMethod: p.progressMethod,
        manualPercent: p.manualPercent,
      },
      summary,
      milestones: ms.map((m) => ({ ...m, completedAt: m.completedAt ? m.completedAt.toISOString() : null })),
    };
    if (dialOnly) return dto;

    // Assignee names, only when the link shows them. Contributor numbers are stable per link view.
    const namesByTask = new Map<string, string[]>();
    const ids = rows.map((r) => r.id);
    if (ids.length > 0) {
      const links = await tx
        .select({ taskId: taskAssignees.taskId, personId: taskAssignees.personId, name: people.displayName })
        .from(taskAssignees)
        .innerJoin(people, and(eq(people.workspaceId, taskAssignees.workspaceId), eq(people.id, taskAssignees.personId)))
        .where(and(eq(taskAssignees.workspaceId, ws), inArray(taskAssignees.taskId, ids)))
        .orderBy(asc(people.displayName), asc(taskAssignees.personId));
      const numbering = new Map<string, number>();
      for (const l of links) if (!numbering.has(l.personId)) numbering.set(l.personId, numbering.size + 1);
      for (const l of links) {
        const label = hideNames ? `Contributor ${numbering.get(l.personId)}` : l.name;
        const list = namesByTask.get(l.taskId) ?? [];
        list.push(label);
        namesByTask.set(l.taskId, list);
      }
    }

    dto.tasks = rows.map((r) => ({
      id: r.id,
      ...(hideTaskDetails ? {} : { title: r.title }),
      status: r.status,
      size: r.size,
      estimatePoints: r.estimatePoints,
      startDate: r.startDate,
      dueDate: r.dueDate,
      completedAt: r.completedAt ? r.completedAt.toISOString() : null,
      milestoneId: r.milestoneId,
      assignees: namesByTask.get(r.id) ?? [],
    }));
    return dto;
  }
