import "server-only";
import { and, asc, count, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { afterCommit, rateLimitHit, type Tx } from "../../db/rls";
import { comments, memberships, people, projectLeads, projects, taskEvents, taskRequestMentions, taskRequests, tasks, user } from "../../db/schema";
import { TASK_REQUEST_KINDS, TASK_REQUEST_STATUSES } from "../../db/schema/collab";
import { taskKey } from "../../db/schema/tasks";
import { sendEmail } from "../email";
import { appUrl } from "../env";
import { invalid, notFound, ServiceError } from "../result";
import { logActivity, touchProject } from "./activity";
import { assertCan, assertCanRead } from "./authz";
import { toPersonDTO, toRequestReplyDTO, type PersonDTO, type RequestReplyDTO, type TaskRequestDTO } from "./dto";
import { parseMentionIds, resolveMentions, type Mentionable } from "./mentions";
import { notify, shownName, type NewNotification } from "./notifications";
import { uuid } from "./schemas";
import { isProjectLead } from "./tasks";
import type { Ctx } from "./types";

/*
 * E9: blockers, requests and notes on a project or one of its tasks, with @mentions, a reply thread (comments with
 * request_id) and notifications for the tagged people plus the project's leads and the founders. An open blocker on a
 * task keeps the task blocked (tasks.blocked_reason + the blocked / unblocked task events that MATH_SPEC 22.4 reads).
 */

/** Requests and replies one person may post per hour (all projects). */
export const REQUEST_POST_LIMIT = { limit: 60, windowSeconds: 3600 };

export const createRequestInput = z.object({
  projectId: uuid,
  taskId: uuid.nullish(),
  kind: z.enum(TASK_REQUEST_KINDS).default("request"),
  title: z.string().trim().min(1).max(200),
  /** What is blocked and what the tagged people must do. May hold mention tokens `@[Name](person:<id>)`. */
  body: z.string().trim().max(5000).default(""),
  /** People picked in the mention picker (also read from tokens in the body). */
  mentionIds: z.array(uuid).max(20).default([]),
  /** Also email the tagged people. */
  email: z.boolean().default(false),
});
export const replyInput = z.object({
  requestId: uuid,
  body: z.string().trim().min(1).max(5000),
  mentionIds: z.array(uuid).max(20).default([]),
  email: z.boolean().default(false),
});
export const resolveRequestInput = z.object({ requestId: uuid, note: z.string().trim().max(2000).nullish() });
export const listRequestsInput = z.object({
  projectId: uuid,
  taskId: uuid.optional(),
  status: z.enum(TASK_REQUEST_STATUSES).optional(),
  limit: z.number().int().min(1).max(200).default(100),
});

export interface RequestThread {
  request: TaskRequestDTO;
  replies: RequestReplyDTO[];
}

/** Who may close a request: whoever raised it, anyone tagged on it, or a lead. Withdrawing: the author or a lead. */
export interface RequestCapabilities {
  canReply: boolean;
  canResolve: boolean;
  canWithdraw: boolean;
}

type RequestRow = typeof taskRequests.$inferSelect;

async function rateLimit(ctx: Ctx) {
  if (!(await rateLimitHit(`requests:${ctx.userId}`, REQUEST_POST_LIMIT.limit, REQUEST_POST_LIMIT.windowSeconds))) {
    throw new ServiceError("forbidden", "You have posted a lot in the last hour. Wait a few minutes and try again.");
  }
}

async function actorName(tx: Tx, ctx: Ctx): Promise<string> {
  const [r] = await tx
    .select({ name: shownName })
    .from(user)
    .leftJoin(people, and(eq(people.workspaceId, ctx.workspaceId), eq(people.userId, user.id)))
    .where(eq(user.id, ctx.userId));
  return r?.name || "Someone";
}

/** The project's owner, its Phase 2 lead and the workspace's founders: told about every new blocker and request. */
async function leadUserIds(tx: Tx, ctx: Ctx, projectId: string): Promise<string[]> {
  const [p] = await tx.select({ owner: projects.ownerUserId }).from(projects).where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));
  const leads = await tx.select({ id: projectLeads.userId }).from(projectLeads).where(and(eq(projectLeads.workspaceId, ctx.workspaceId), eq(projectLeads.projectId, projectId)));
  const founders = await tx.select({ id: memberships.userId }).from(memberships).where(and(eq(memberships.workspaceId, ctx.workspaceId), eq(memberships.role, "founder")));
  return [...new Set([...(p?.owner ? [p.owner] : []), ...leads.map((l) => l.id), ...founders.map((f) => f.id)])];
}

async function loadRequest(tx: Tx, ctx: Ctx, requestId: string, lock = false): Promise<RequestRow> {
  const q = tx.select().from(taskRequests).where(and(eq(taskRequests.workspaceId, ctx.workspaceId), eq(taskRequests.id, requestId)));
  const [r] = lock ? await q.for("update") : await q;
  if (!r) throw notFound("Request");
  // RLS hides other workspaces and, for guests, projects they are not on; this also covers a project-level check.
  await assertCanRead(tx, ctx, r.projectId);
  return r;
}

/**
 * Opens or closes the blocked interval of a task as its blockers come and go. Only the first open blocker blocks the
 * task (a task already blocked, by hand or by another blocker, stays as it is); the last one to close unblocks it.
 */
async function syncTaskBlocked(tx: Tx, ctx: Ctx, taskId: string, reason: string | null, at: Date): Promise<boolean> {
  const [t] = await tx.select().from(tasks).where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, taskId))).for("update");
  if (!t) return false;
  if (reason !== null) {
    if (t.blockedReason !== null) return false;
  } else {
    if (t.blockedReason === null) return false;
    const [open] = await tx
      .select({ n: count() })
      .from(taskRequests)
      .where(and(eq(taskRequests.workspaceId, ctx.workspaceId), eq(taskRequests.taskId, taskId), eq(taskRequests.kind, "blocker"), eq(taskRequests.status, "open")));
    if (Number(open?.n ?? 0) > 0) return false;
  }
  await tx.update(tasks).set({ blockedReason: reason, updatedAt: at }).where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, taskId)));
  await tx.insert(taskEvents).values({
    workspaceId: ctx.workspaceId,
    projectId: t.projectId,
    taskId,
    kind: reason !== null ? "blocked" : "unblocked",
    fromValue: t.blockedReason,
    toValue: reason,
    actorUserId: ctx.userId,
    source: "manual",
    occurredAt: at,
  });
  await touchProject(tx, ctx, t.projectId, at);
  return true;
}

function emailAfterCommit(to: Mentionable[], subject: string, text: string) {
  const list = to.filter((m) => m.email);
  if (list.length === 0) return;
  afterCommit(async () => {
    for (const m of list) if (m.email) await sendEmail(m.email, subject, text);
  });
}

const PREVIEW = 280;
const preview = (s: string) => (s.length > PREVIEW ? `${s.slice(0, PREVIEW - 1)}…` : s);
/** Mention tokens shown as plain "@Name" in notifications and emails. */
const plain = (s: string) => s.replace(/@\[([^\]\n]{0,200})\]\(person:[0-9a-f-]{36}\)/gi, "@$1");

export interface CreateRequestResult {
  request: TaskRequestDTO;
  /** The task went from not blocked to blocked (the caller recomputes the project). */
  blockedTask: boolean;
}

export async function createRequest(tx: Tx, ctx: Ctx, raw: z.input<typeof createRequestInput>, at = new Date()): Promise<CreateRequestResult> {
  const input = createRequestInput.parse(raw);
  await assertCan(tx, ctx, "checkin.create", input.projectId);
  let task: { id: string; title: string; number: number } | null = null;
  if (input.taskId) {
    const [t] = await tx
      .select({ id: tasks.id, title: tasks.title, number: tasks.number, projectId: tasks.projectId })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, input.taskId), isNull(tasks.deletedAt)));
    if (!t || t.projectId !== input.projectId) throw invalid("That task is not in this project.", { taskId: "Unknown task" });
    task = t;
  }
  const mentioned = await resolveMentions(tx, ctx, input.projectId, parseMentionIds(input.body, input.mentionIds));
  await rateLimit(ctx);

  const [row] = await tx
    .insert(taskRequests)
    .values({
      workspaceId: ctx.workspaceId,
      projectId: input.projectId,
      taskId: task?.id ?? null,
      kind: input.kind,
      title: input.title,
      body: input.body,
      createdByUserId: ctx.userId,
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  if (mentioned.length) {
    await tx.insert(taskRequestMentions).values(mentioned.map((m) => ({ workspaceId: ctx.workspaceId, projectId: input.projectId, requestId: row.id, personId: m.personId, createdAt: at })));
  }
  const blockedTask = input.kind === "blocker" && task ? await syncTaskBlocked(tx, ctx, task.id, input.title, at) : false;

  const who = await actorName(tx, ctx);
  const [proj] = await tx.select({ name: projects.name }).from(projects).where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, input.projectId)));
  const what = input.kind === "blocker" ? "blocker" : input.kind;
  const where = task ? `${taskKey(task.number)} ${task.title}` : (proj?.name ?? "the project");
  const body = input.body ? preview(plain(input.body)) : null;
  const base = { projectId: input.projectId, taskId: task?.id ?? null, requestId: row.id, body };
  const rows: NewNotification[] = [
    ...mentioned.map((m) => ({ ...base, userId: m.userId, kind: `${input.kind}.mentioned`, title: `${who} tagged you on a ${what}: ${input.title}` })),
    ...(await leadUserIds(tx, ctx, input.projectId)).map((userId) => ({ ...base, userId, kind: `${input.kind}.created`, title: `New ${what} on ${where}: ${input.title}` })),
  ];
  await notify(tx, ctx, rows, at); // a person both tagged and a lead gets the "tagged" one (first wins)

  if (input.email) {
    const link = `${appUrl()}/projects/${input.projectId}`;
    emailAfterCommit(mentioned.filter((m) => m.userId !== ctx.userId), `${who} tagged you: ${input.title}`, `${who} tagged you on a ${what} in ${where}.\n\n${input.title}\n${body ?? ""}\n\nOpen it in Reckon: ${link}\n`);
  }
  await logActivity(tx, ctx, { projectId: input.projectId, action: `request.created`, entityType: "task_request", entityId: row.id, details: { kind: input.kind, title: input.title, taskId: task?.id ?? null, mentions: mentioned.length }, at });
  return { request: await requestDto(tx, ctx, row.id), blockedTask };
}

export interface ReplyResult {
  reply: RequestReplyDTO;
  request: TaskRequestDTO;
}

/** A reply in the request's thread. People tagged in it join the request's tagged people and are notified. */
export async function replyToRequest(tx: Tx, ctx: Ctx, raw: z.input<typeof replyInput>, at = new Date()): Promise<ReplyResult> {
  const input = replyInput.parse(raw);
  const req = await loadRequest(tx, ctx, input.requestId);
  await assertCan(tx, ctx, "checkin.create", req.projectId);
  const mentioned = await resolveMentions(tx, ctx, req.projectId, parseMentionIds(input.body, input.mentionIds));
  await rateLimit(ctx);
  const [c] = await tx
    .insert(comments)
    .values({ workspaceId: ctx.workspaceId, projectId: req.projectId, taskId: req.taskId, requestId: req.id, authorUserId: ctx.userId, body: input.body, mentions: mentioned.map((m) => m.personId), createdAt: at })
    .returning();
  if (mentioned.length) {
    await tx
      .insert(taskRequestMentions)
      .values(mentioned.map((m) => ({ workspaceId: ctx.workspaceId, projectId: req.projectId, requestId: req.id, personId: m.personId, createdAt: at })))
      .onConflictDoNothing();
  }
  await tx.update(taskRequests).set({ updatedAt: at }).where(and(eq(taskRequests.workspaceId, ctx.workspaceId), eq(taskRequests.id, req.id)));
  const who = await actorName(tx, ctx);
  const body = preview(plain(input.body));
  await notify(
    tx,
    ctx,
    mentioned.map((m) => ({ userId: m.userId, kind: `${req.kind}.mentioned`, title: `${who} tagged you in a reply: ${req.title}`, body, projectId: req.projectId, taskId: req.taskId, requestId: req.id })),
    at,
  );
  if (input.email) {
    const link = `${appUrl()}/projects/${req.projectId}`;
    emailAfterCommit(mentioned.filter((m) => m.userId !== ctx.userId), `${who} tagged you: ${req.title}`, `${who} replied on "${req.title}" and tagged you.\n\n${body}\n\nOpen it in Reckon: ${link}\n`);
  }
  return { reply: toRequestReplyDTO(c, who), request: await requestDto(tx, ctx, req.id) };
}

export interface CloseRequestResult {
  request: TaskRequestDTO;
  /** The task's last open blocker closed and the task is no longer blocked (the caller recomputes the project). */
  unblockedTask: boolean;
}

async function isTagged(tx: Tx, ctx: Ctx, requestId: string): Promise<boolean> {
  const [r] = await tx
    .select({ id: taskRequestMentions.personId })
    .from(taskRequestMentions)
    .innerJoin(people, and(eq(people.workspaceId, taskRequestMentions.workspaceId), eq(people.id, taskRequestMentions.personId)))
    .where(and(eq(taskRequestMentions.workspaceId, ctx.workspaceId), eq(taskRequestMentions.requestId, requestId), eq(people.userId, ctx.userId)))
    .limit(1);
  return !!r;
}

async function close(tx: Tx, ctx: Ctx, requestId: string, to: "resolved" | "withdrawn", note: string | null, at: Date): Promise<CloseRequestResult> {
  const req = await loadRequest(tx, ctx, requestId, true);
  if (req.status !== "open") throw new ServiceError("conflict", "This request is already closed.");
  const mine = req.createdByUserId === ctx.userId;
  const lead = ctx.role !== "guest" && (await isProjectLead(tx, ctx, req.projectId));
  const allowed = to === "withdrawn" ? mine || lead : mine || lead || (await isTagged(tx, ctx, req.id));
  if (!allowed) {
    throw new ServiceError("forbidden", to === "withdrawn" ? "Only the person who raised it or a project lead can withdraw this." : "Only the person who raised it, someone tagged on it, or a project lead can resolve this.");
  }
  await tx
    .update(taskRequests)
    .set({ status: to, resolvedByUserId: ctx.userId, resolvedAt: at, resolutionNote: note, updatedAt: at })
    .where(and(eq(taskRequests.workspaceId, ctx.workspaceId), eq(taskRequests.id, req.id)));
  const unblockedTask = req.kind === "blocker" && req.taskId ? await syncTaskBlocked(tx, ctx, req.taskId, null, at) : false;
  if (to === "resolved" && req.createdByUserId) {
    const who = await actorName(tx, ctx);
    await notify(tx, ctx, [{ userId: req.createdByUserId, kind: `${req.kind}.resolved`, title: `${who} resolved: ${req.title}`, body: note, projectId: req.projectId, taskId: req.taskId, requestId: req.id }], at);
  }
  await logActivity(tx, ctx, { projectId: req.projectId, action: `request.${to}`, entityType: "task_request", entityId: req.id, details: { kind: req.kind, title: req.title, taskId: req.taskId }, at });
  return { request: await requestDto(tx, ctx, req.id), unblockedTask };
}

/** Resolve: records who and when; resolving a task's last open blocker unblocks the task. */
export function resolveRequest(tx: Tx, ctx: Ctx, raw: z.input<typeof resolveRequestInput>, at = new Date()) {
  const input = resolveRequestInput.parse(raw);
  return close(tx, ctx, input.requestId, "resolved", input.note ?? null, at);
}

export function withdrawRequest(tx: Tx, ctx: Ctx, raw: z.input<typeof resolveRequestInput>, at = new Date()) {
  const input = resolveRequestInput.parse(raw);
  return close(tx, ctx, input.requestId, "withdrawn", input.note ?? null, at);
}

/* ----------------------------------------------------------------- reading */

async function loadRequestDtos(tx: Tx, ctx: Ctx, where: { ids?: string[]; projectId?: string; taskId?: string; status?: RequestRow["status"]; limit?: number }): Promise<TaskRequestDTO[]> {
  if (where.ids?.length === 0) return [];
  const conds = [eq(taskRequests.workspaceId, ctx.workspaceId)];
  if (where.ids) conds.push(inArray(taskRequests.id, where.ids));
  if (where.projectId) conds.push(eq(taskRequests.projectId, where.projectId));
  if (where.taskId) conds.push(eq(taskRequests.taskId, where.taskId));
  if (where.status) conds.push(eq(taskRequests.status, where.status));
  const rows = await tx
    .select({ r: taskRequests, taskNumber: tasks.number, taskTitle: tasks.title, creator: shownName })
    .from(taskRequests)
    .leftJoin(tasks, and(eq(tasks.workspaceId, taskRequests.workspaceId), eq(tasks.id, taskRequests.taskId)))
    .leftJoin(user, eq(user.id, taskRequests.createdByUserId))
    .leftJoin(people, and(eq(people.workspaceId, taskRequests.workspaceId), eq(people.userId, taskRequests.createdByUserId)))
    .where(and(...conds))
    // Open first, then newest.
    .orderBy(sql`(${taskRequests.status} = 'open') desc`, desc(taskRequests.createdAt), desc(taskRequests.id))
    .limit(where.limit ?? 200);
  if (rows.length === 0) return [];
  const ids = rows.map((x) => x.r.id);
  const mentionRows = await tx
    .select({ requestId: taskRequestMentions.requestId, p: people })
    .from(taskRequestMentions)
    .innerJoin(people, and(eq(people.workspaceId, taskRequestMentions.workspaceId), eq(people.id, taskRequestMentions.personId)))
    .where(and(eq(taskRequestMentions.workspaceId, ctx.workspaceId), inArray(taskRequestMentions.requestId, ids)))
    .orderBy(asc(taskRequestMentions.createdAt), asc(people.displayName));
  const replyRows = await tx
    .select({ requestId: comments.requestId, n: count() })
    .from(comments)
    .where(and(eq(comments.workspaceId, ctx.workspaceId), inArray(comments.requestId, ids), isNull(comments.deletedAt)))
    .groupBy(comments.requestId);
  const mentions = new Map<string, PersonDTO[]>();
  for (const m of mentionRows) mentions.set(m.requestId, [...(mentions.get(m.requestId) ?? []), toPersonDTO(m.p)]);
  const replies = new Map(replyRows.map((x) => [x.requestId, Number(x.n)]));
  return rows.map(({ r, taskNumber, taskTitle, creator }) => ({
    id: r.id,
    projectId: r.projectId,
    taskId: r.taskId,
    taskKey: taskNumber != null && r.taskId ? taskKey(taskNumber) : null,
    taskTitle: r.taskId ? taskTitle : null,
    kind: r.kind,
    title: r.title,
    body: r.body,
    status: r.status,
    createdByUserId: r.createdByUserId,
    createdByName: creator,
    resolvedByUserId: r.resolvedByUserId,
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
    resolutionNote: r.resolutionNote,
    mentions: mentions.get(r.id) ?? [],
    replyCount: replies.get(r.id) ?? 0,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

async function requestDto(tx: Tx, ctx: Ctx, id: string): Promise<TaskRequestDTO> {
  const [dto] = await loadRequestDtos(tx, ctx, { ids: [id] });
  if (!dto) throw notFound("Request");
  return dto;
}

/** A project's requests (or one task's), open first then newest. */
export async function listRequests(tx: Tx, ctx: Ctx, raw: z.input<typeof listRequestsInput>): Promise<TaskRequestDTO[]> {
  const input = listRequestsInput.parse(raw);
  await assertCanRead(tx, ctx, input.projectId);
  return loadRequestDtos(tx, ctx, input);
}

/** One request with its replies (oldest first) and what the caller may do with it. */
export async function getRequestThread(tx: Tx, ctx: Ctx, requestId: string): Promise<RequestThread & { can: RequestCapabilities }> {
  const req = await loadRequest(tx, ctx, z.uuid().parse(requestId));
  const dto = await requestDto(tx, ctx, req.id);
  const rows = await tx
    .select({ c: comments, author: shownName })
    .from(comments)
    .leftJoin(user, eq(user.id, comments.authorUserId))
    .leftJoin(people, and(eq(people.workspaceId, comments.workspaceId), eq(people.userId, comments.authorUserId)))
    .where(and(eq(comments.workspaceId, ctx.workspaceId), eq(comments.requestId, req.id), isNull(comments.deletedAt)))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  let canReply = true;
  try {
    await assertCan(tx, ctx, "checkin.create", req.projectId);
  } catch {
    canReply = false;
  }
  const open = req.status === "open";
  const mine = req.createdByUserId === ctx.userId;
  const lead = open && ctx.role !== "guest" && (await isProjectLead(tx, ctx, req.projectId));
  return {
    request: dto,
    replies: rows.map((r) => toRequestReplyDTO(r.c, r.author)),
    can: { canReply, canResolve: open && (mine || lead || (await isTagged(tx, ctx, req.id))), canWithdraw: open && (mine || lead) },
  };
}

/** Open blockers and requests that tag the caller, across the projects they can read (newest first). */
export async function listMyOpenRequests(tx: Tx, ctx: Ctx, limit = 50): Promise<TaskRequestDTO[]> {
  const rows = await tx
    .select({ id: taskRequests.id })
    .from(taskRequests)
    .innerJoin(taskRequestMentions, and(eq(taskRequestMentions.workspaceId, taskRequests.workspaceId), eq(taskRequestMentions.requestId, taskRequests.id)))
    .innerJoin(people, and(eq(people.workspaceId, taskRequestMentions.workspaceId), eq(people.id, taskRequestMentions.personId)))
    .where(and(eq(taskRequests.workspaceId, ctx.workspaceId), eq(taskRequests.status, "open"), eq(people.userId, ctx.userId), ne(taskRequests.kind, "note")))
    .orderBy(desc(taskRequests.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));
  return loadRequestDtos(tx, ctx, { ids: rows.map((r) => r.id) });
}
