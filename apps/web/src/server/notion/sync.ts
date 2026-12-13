import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { APIErrorCode, isNotionClientError, iteratePaginatedAPI, iterateAllDataSourceRows } from "@notionhq/client";
import type { Client } from "@notionhq/client";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { bulkUpdateTasks, type TaskRowValues } from "../../db/task-bulk";
import type { Tx } from "../../db/rls";
import {
  integrations,
  milestones,
  notionConnections,
  people,
  projects,
  syncMappings,
  syncRuns,
  taskAssignees,
  taskEvents,
  tasks,
} from "../../db/schema";
import { createNotionClient, decryptIntegrationToken } from "./client";
import { extractTaskFields, isTrashed, numeric2, type ExtractedTask, type NotionPerson } from "./extract";
import { filterPropertyIds, missingMappedProperties } from "./mapping";
import { scheduleRecompute } from "../jobs/boss";
import { categoryKey, resolveCategoryNames } from "../services/categories";
import { resolveBlockersOfDoneTasks } from "../services/tasks";
import type { RecomputePayload } from "../jobs/queues";
import { detached, inTransaction, type TxRunner } from "./runner";
import {
  parseDataSource,
  parseNotionPage,
  parseQueryPage,
  propertyMappingSchema,
  mapsBlocked,
  statusMappingSchema,
  type NotionPageLike,
  type PropertyMapping,
  type StatusMapping,
} from "./types";

export type SyncTrigger = "initial" | "poll" | "webhook" | "manual";

export interface SyncOptions {
  trigger: SyncTrigger;
  /** Webhook / targeted refresh: only these pages are refetched. */
  pageIds?: string[];
  /** Read every row and soft-delete tasks whose page is gone. Default: initial and manual runs, or when nothing was ever synced. */
  full?: boolean;
  /** Injected in tests; otherwise built from the stored token. */
  client?: Client;
  now?: () => Date;
  /** Poll window = last successful run start minus this. Default 5 minutes. */
  safetyMarginMs?: number;
  /**
   * Runs `project.recompute` after a run that changed tasks, once its writes are committed (RV5).
   * Default: scheduleRecompute (queue in production, inline otherwise), the same path as an action's
   * `after().recompute`. Tests pass a collector.
   */
  recompute?: (payload: RecomputePayload) => Promise<unknown>;
}

export interface SyncResult {
  runId: string;
  status: "succeeded" | "partial" | "failed";
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
  errors: string[];
  /**
   * The project to recompute because the run created, updated or deleted tasks, else null. A detached
   * run has already scheduled it; runSync (the caller's transaction) leaves it to the caller, after commit.
   */
  recompute: RecomputePayload | null;
}

type Outcome = "created" | "updated" | "deleted" | "unchanged";
type ConnectionRow = typeof notionConnections.$inferSelect;
type TaskRow = typeof tasks.$inferSelect;
type EventInsert = typeof taskEvents.$inferInsert;

/** Pages applied per transaction (and per set of prefetch queries). Notion pages 100 rows at a time. */
const BATCH = 100;

interface Ctx {
  workspaceId: string;
  projectId: string;
  connection: ConnectionRow;
  mapping: PropertyMapping;
  statusMapping: StatusMapping;
  cfgHash: string;
  client: Client;
  milestoneIds: Map<string, string>;
  milestoneNames: Map<string, string>;
  relationTitles: Map<string, string>;
  people: Map<string, string>;
  nextPosition: number;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Stable JSON: object keys sorted, so the fingerprint does not depend on property order. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export function configHash(mapping: PropertyMapping, statusMapping: StatusMapping): string {
  return sha(stable({ mapping, statusMapping })).slice(0, 12);
}

const toIso = (d: Date) => d.toISOString();
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function isNotFound(e: unknown): boolean {
  return isNotionClientError(e) && (e as { code?: string }).code === APIErrorCode.ObjectNotFound;
}

/* ---------------------------------------------------------------- people */

/** People for these Notion user ids, in one query; the ones we have not seen are created one by one (rare). */
async function resolvePeople(tx: Tx, ctx: Ctx, wanted: NotionPerson[]): Promise<void> {
  const todo = [...new Map(wanted.filter((p) => !ctx.people.has(p.id)).map((p) => [p.id, p])).values()];
  if (todo.length === 0) return;
  const existing = await tx
    .select()
    .from(people)
    .where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.externalSource, "notion"), inArray(people.externalId, todo.map((p) => p.id))));
  const byExt = new Map(existing.map((e) => [e.externalId ?? "", e]));
  for (const p of todo) {
    const cur = byExt.get(p.id);
    if (cur) {
      const patch: Partial<typeof people.$inferInsert> = {};
      if (!p.nameIsFallback && cur.displayName !== p.name) patch.displayName = p.name;
      if (!cur.email && p.email) patch.email = p.email;
      if (!cur.avatarUrl && p.avatarUrl) patch.avatarUrl = p.avatarUrl;
      if (Object.keys(patch).length) await tx.update(people).set(patch).where(eq(people.id, cur.id));
      ctx.people.set(p.id, cur.id);
      continue;
    }
    // A person we already know by email (for example a workspace member) is linked, not duplicated.
    let linked: { id: string } | undefined;
    if (p.email) {
      [linked] = await tx
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.email, p.email), isNull(people.externalId)))
        .limit(1);
    }
    if (linked) {
      await tx.update(people).set({ externalSource: "notion", externalId: p.id }).where(eq(people.id, linked.id));
      ctx.people.set(p.id, linked.id);
    } else {
      const [row] = await tx
        .insert(people)
        .values({ workspaceId: ctx.workspaceId, displayName: p.name, email: p.email, avatarUrl: p.avatarUrl, externalSource: "notion", externalId: p.id })
        .returning({ id: people.id });
      ctx.people.set(p.id, row.id);
    }
  }
}

/* ------------------------------------------------------------ milestones */

/** Title of a related page. A Notion request, so it runs before the batch transaction opens. */
async function relationTitle(ctx: Ctx, pageId: string): Promise<string> {
  const hit = ctx.relationTitles.get(pageId);
  if (hit) return hit;
  let name: string;
  try {
    const page = parseNotionPage(await ctx.client.pages.retrieve({ page_id: pageId, filter_properties: ["title"] } as never), "related page");
    const title = Object.values(page.properties ?? {}).find((p) => p.type === "title");
    name =
      (Array.isArray(title?.title) ? (title.title as { plain_text?: string }[]).map((t) => t.plain_text ?? "").join("") : "").trim() ||
      `Milestone ${pageId.replace(/-/g, "").slice(0, 4)}`;
  } catch {
    name = `Milestone ${pageId.replace(/-/g, "").slice(0, 4)}`;
  }
  ctx.relationTitles.set(pageId, name);
  return name;
}

async function milestoneName(ctx: Ctx, t: ExtractedTask): Promise<string | null> {
  if (!t.milestone) return null;
  if (t.milestone.kind === "name") return t.milestone.name;
  return relationTitle(ctx, t.milestone.ids[0]);
}

/** The project's milestones are read once per run; a new name creates one row. */
async function ensureMilestone(tx: Tx, ctx: Ctx, name: string): Promise<string> {
  const key = name.trim().toLowerCase();
  const cached = ctx.milestoneIds.get(key);
  if (cached) return cached;
  const [row] = await tx
    .insert(milestones)
    .values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, name: name.trim(), position: ctx.milestoneIds.size })
    .returning({ id: milestones.id });
  ctx.milestoneIds.set(key, row.id);
  ctx.milestoneNames.set(row.id, name.trim());
  return row.id;
}

/* ------------------------------------------------------------ one batch */

interface Prepared {
  page: NotionPageLike;
  /** Null for a trashed page we could not (or need not) read fields from. */
  fields: ExtractedTask | null;
  milestoneName: string | null;
}

function fingerprint(t: ExtractedTask, milestone: string | null): string {
  return sha(
    stable({
      title: t.title,
      status: t.status,
      assignees: t.assignees.map((a) => a.id),
      due: t.dueDate,
      points: t.estimatePoints,
      size: t.size,
      milestone,
      priority: t.priority,
      // Only when set, so links synced before NPAR keep their hash.
      ...(t.blockedReason !== null && { blocked: t.blockedReason }),
      ...(t.parentPageId !== null && { parent: t.parentPageId }),
      // MATH_SPEC 21 fields, also only when set.
      ...(t.categoryName !== null && { category: t.categoryName }),
      ...(t.estimateHours !== null && { hours: t.estimateHours }),
      // Slice 13 fields, also only when set.
      ...(t.revisions !== null && { revisions: t.revisions }),
      ...(t.aiLeverage !== null && { aiLeverage: t.aiLeverage }),
    }),
  );
}

const rowValues = (t: TaskRow, over: Partial<TaskRowValues>): TaskRowValues => ({
  id: t.id,
  title: t.title,
  status: t.status,
  priority: t.priority,
  size: t.size,
  estimatePoints: t.estimatePoints,
  dueDate: t.dueDate,
  milestoneId: t.milestoneId,
  startedAt: t.startedAt,
  completedAt: t.completedAt,
  reopenCount: t.reopenCount,
  deletedAt: t.deletedAt,
  updatedAt: t.updatedAt,
  ...over,
});

/**
 * Applies a batch of pages in the caller's transaction. Reads are prefetched for the whole batch
 * (tasks, sync links, current assignees, people) and writes are set-based: one INSERT each for
 * new tasks, assignees, events and links, one UPDATE for changed tasks, one for links. About a
 * dozen statements for 100 pages, instead of five or more per page.
 */
async function applyBatch(tx: Tx, ctx: Ctx, batch: Prepared[]): Promise<Map<string, Outcome>> {
  const ws = ctx.workspaceId;
  const out = new Map<string, Outcome>();
  if (batch.length === 0) return out;

  const existing = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ws), eq(tasks.projectId, ctx.projectId), eq(tasks.externalSource, "notion"), inArray(tasks.externalId, batch.map((b) => b.page.id))));
  const taskByExt = new Map(existing.map((t) => [t.externalId ?? "", t]));
  const taskIds = existing.map((t) => t.id);
  const links = taskIds.length
    ? await tx.select().from(syncMappings).where(and(eq(syncMappings.connectionId, ctx.connection.id), inArray(syncMappings.taskId, taskIds)))
    : [];
  const linkByTask = new Map(links.map((l) => [l.taskId, l]));
  const assigneeRows = taskIds.length
    ? await tx
        .select({ taskId: taskAssignees.taskId, personId: taskAssignees.personId, name: people.displayName })
        .from(taskAssignees)
        .innerJoin(people, and(eq(people.workspaceId, taskAssignees.workspaceId), eq(people.id, taskAssignees.personId)))
        .where(and(eq(taskAssignees.workspaceId, ws), inArray(taskAssignees.taskId, taskIds)))
    : [];
  const haveByTask = new Map<string, Map<string, string>>();
  for (const a of assigneeRows) {
    const m = haveByTask.get(a.taskId) ?? new Map<string, string>();
    m.set(a.personId, a.name);
    haveByTask.set(a.taskId, m);
  }
  await resolvePeople(tx, ctx, batch.flatMap((b) => (b.fields && !isTrashed(b.page) ? b.fields.assignees : [])));
  // Mapped category options: unknown names become categories (as milestones do). Read per batch, so a rolled-back
  // batch leaves no stale cache.
  const cats = ctx.mapping.category
    ? (await resolveCategoryNames(tx, { workspaceId: ws }, batch.map((b) => b.fields?.categoryName), { create: true })).ids
    : null;
  const categoryIdOf = (f: ExtractedTask) => (f.categoryName ? (cats?.get(categoryKey(f.categoryName)) ?? null) : null);

  const newTasks: (typeof tasks.$inferInsert)[] = [];
  /** Existing tasks this batch completes: their open blockers are resolved, as for a completion in Reckon (R5-7). */
  const completed: string[] = [];
  const newAssignees: (typeof taskAssignees.$inferInsert)[] = [];
  const events: EventInsert[] = [];
  const newLinks: (typeof syncMappings.$inferInsert)[] = [];
  const linkUpdates: { id: string; hash: string; editedAt: Date; parent: string | null }[] = [];
  const taskUpdates: TaskRowValues[] = [];
  /** Notion owns blocked_reason only when a status option maps to Blocked; otherwise a reason set in Reckon stays. */
  const ownsBlocked = mapsBlocked(ctx.statusMapping);
  const blockedUpdates: { id: string; reason: string | null }[] = [];
  const assigneeRemovals: { taskId: string; personId: string }[] = [];

  for (const { page, fields, milestoneName: mName } of batch) {
    const editedAt = new Date(page.last_edited_time);
    const trashed = isTrashed(page);
    const task = taskByExt.get(page.id);
    const link = task ? linkByTask.get(task.id) : undefined;

    if (!task && trashed) {
      out.set(page.id, "unchanged");
      continue;
    }
    if (task && link?.externalEditedAt) {
      // Out-of-order webhook delivery or a stale poll: never go backwards.
      if (editedAt < link.externalEditedAt) {
        out.set(page.id, "unchanged");
        continue;
      }
      if (editedAt.getTime() === link.externalEditedAt.getTime() && link.externalHash?.startsWith(`${ctx.cfgHash}.`) && trashed === (task.deletedAt !== null)) {
        out.set(page.id, "unchanged");
        continue;
      }
    }

    // The parent page the row names (NPAR); a trashed row keeps what it had.
    const parentPage = ctx.mapping.parent ? (fields && !trashed ? fields.parentPageId : (link?.externalParentId ?? null)) : null;
    const touchLink = (taskId: string, hash: string) => {
      if (link) linkUpdates.push({ id: link.id, hash, editedAt, parent: parentPage });
      else newLinks.push({ workspaceId: ws, connectionId: ctx.connection.id, taskId, externalId: page.id, externalHash: hash, externalEditedAt: editedAt, externalParentId: parentPage });
    };

    if (task && trashed) {
      if (task.deletedAt) {
        touchLink(task.id, link?.externalHash ?? `${ctx.cfgHash}.trashed`);
        out.set(page.id, "unchanged");
        continue;
      }
      taskUpdates.push(rowValues(task, { deletedAt: editedAt, updatedAt: new Date() }));
      events.push({ workspaceId: ws, projectId: ctx.projectId, taskId: task.id, kind: "deleted", source: "notion", occurredAt: editedAt });
      touchLink(task.id, link?.externalHash ?? `${ctx.cfgHash}.trashed`);
      out.set(page.id, "deleted");
      continue;
    }

    if (!fields) throw new Error(`${page.id}: no fields were extracted for a page that is not trashed`);
    const hash = `${ctx.cfgHash}.${fingerprint(fields, mName)}`;
    const milestoneId = mName ? await ensureMilestone(tx, ctx, mName) : null;
    const personIds = fields.assignees.map((a) => ctx.people.get(a.id) as string);

    if (!task) {
      const id = randomUUID();
      newTasks.push({
        workspaceId: ws,
        id,
        projectId: ctx.projectId,
        milestoneId,
        title: fields.title,
        status: fields.status,
        priority: fields.priority,
        size: fields.size,
        estimatePoints: fields.estimatePoints,
        estimateHours: fields.estimateHours,
        revisions: fields.revisions,
        aiLeverage: fields.aiLeverage,
        categoryId: categoryIdOf(fields),
        dueDate: fields.dueDate,
        blockedReason: ownsBlocked ? fields.blockedReason : null,
        position: ctx.nextPosition++,
        completedAt: fields.status === "done" ? editedAt : null,
        externalId: page.id,
        externalSource: "notion",
        createdAt: new Date(page.created_time),
      });
      for (const personId of new Set(personIds)) newAssignees.push({ workspaceId: ws, taskId: id, personId });
      events.push({
        workspaceId: ws,
        projectId: ctx.projectId,
        taskId: id,
        kind: "created",
        toValue: {
          title: fields.title,
          status: fields.status,
          estimatePoints: fields.estimatePoints,
          size: fields.size,
          dueDate: fields.dueDate,
          milestone: mName,
          assignees: fields.assignees.map((a) => a.name),
        },
        source: "notion",
        occurredAt: new Date(page.created_time),
      });
      if (ownsBlocked && fields.blockedReason) {
        events.push({ workspaceId: ws, projectId: ctx.projectId, taskId: id, kind: "blocked", fromValue: null, toValue: fields.blockedReason, source: "notion", occurredAt: editedAt });
      }
      touchLink(id, hash);
      out.set(page.id, "created");
      continue;
    }

    /* existing task: diff */
    const ev = (kind: EventInsert["kind"], from: unknown, to: unknown) =>
      events.push({ workspaceId: ws, projectId: ctx.projectId, taskId: task.id, kind, fromValue: from ?? null, toValue: to ?? null, source: "notion", occurredAt: editedAt });
    const patch: Partial<TaskRowValues> = {};

    if (task.deletedAt !== null) {
      patch.deletedAt = null;
      ev("restored", null, null);
    }
    if (task.title !== fields.title) {
      patch.title = fields.title;
      ev("title_changed", task.title, fields.title);
    }
    if (task.status !== fields.status) {
      patch.status = fields.status;
      ev("status_changed", task.status, fields.status);
      if (fields.status === "done") {
        patch.completedAt = editedAt;
        completed.push(task.id);
      }
      else if (task.status === "done") {
        patch.completedAt = null;
        patch.reopenCount = task.reopenCount + 1;
      }
      if ((fields.status === "in_progress" || fields.status === "in_review") && !task.startedAt) patch.startedAt = editedAt;
    }
    const oldPoints = task.estimatePoints === null ? null : numeric2(Number(task.estimatePoints));
    if (oldPoints !== fields.estimatePoints) {
      patch.estimatePoints = fields.estimatePoints;
      ev("estimate_changed", oldPoints, fields.estimatePoints);
    }
    if (task.size !== fields.size) {
      patch.size = fields.size;
      ev("size_changed", task.size, fields.size);
    }
    if (task.dueDate !== fields.dueDate) {
      patch.dueDate = fields.dueDate;
      ev("due_changed", task.dueDate, fields.dueDate);
    }
    if (task.milestoneId !== milestoneId) {
      patch.milestoneId = milestoneId;
      ev("milestone_changed", task.milestoneId ? (ctx.milestoneNames.get(task.milestoneId) ?? null) : null, mName);
    }
    if (task.priority !== fields.priority) patch.priority = fields.priority; // no event kind for priority
    // Category and hours: Notion owns them only when mapped (an unmapped one keeps what Reckon has); no event kinds.
    if (ctx.mapping.category && task.categoryId !== categoryIdOf(fields)) patch.categoryId = categoryIdOf(fields);
    if (ctx.mapping.hours && (task.estimateHours === null ? null : numeric2(Number(task.estimateHours))) !== fields.estimateHours) {
      patch.estimateHours = fields.estimateHours;
    }
    // Revisions and AI leverage: likewise owned by Notion only when mapped.
    if (ctx.mapping.revisions && task.revisions !== fields.revisions) patch.revisions = fields.revisions;
    if (ctx.mapping.aiLeverage && task.aiLeverage !== fields.aiLeverage) patch.aiLeverage = fields.aiLeverage;
    const blockedChanged = ownsBlocked && task.blockedReason !== fields.blockedReason;
    if (blockedChanged) {
      blockedUpdates.push({ id: task.id, reason: fields.blockedReason });
      if (fields.blockedReason === null) ev("unblocked", task.blockedReason, null);
      else ev("blocked", task.blockedReason, fields.blockedReason);
    }

    const have = haveByTask.get(task.id) ?? new Map<string, string>();
    const want = new Set(personIds);
    const added = [...want].filter((p) => !have.has(p));
    const removed = [...have.keys()].filter((p) => !want.has(p));
    for (const personId of added) {
      newAssignees.push({ workspaceId: ws, taskId: task.id, personId });
      ev("assignee_added", null, { personId, name: fields.assignees.find((a) => ctx.people.get(a.id) === personId)?.name ?? null });
    }
    for (const personId of removed) {
      assigneeRemovals.push({ taskId: task.id, personId });
      ev("assignee_removed", { personId, name: have.get(personId) ?? null }, null);
    }

    if (Object.keys(patch).length || blockedChanged) taskUpdates.push(rowValues(task, { ...patch, updatedAt: new Date() }));
    touchLink(task.id, hash);
    out.set(page.id, Object.keys(patch).length > 0 || blockedChanged || added.length > 0 || removed.length > 0 ? "updated" : "unchanged");
  }

  // Writes, set-based. Tasks before the rows that point at them.
  if (newTasks.length) await tx.insert(tasks).values(newTasks);
  if (newAssignees.length) await tx.insert(taskAssignees).values(newAssignees);
  if (assigneeRemovals.length) {
    const pairs = sql.join(assigneeRemovals.map((r) => sql`(${r.taskId}::uuid, ${r.personId}::uuid)`), sql`, `);
    await tx.execute(sql`delete from task_assignees where workspace_id = ${ws}::uuid and (task_id, person_id) in (${pairs})`);
  }
  await bulkUpdateTasks(tx, ws, taskUpdates);
  if (blockedUpdates.length) {
    const vals = sql.join(blockedUpdates.map((b) => sql`(${b.id}::uuid, ${b.reason}::text)`), sql`, `);
    await tx.execute(sql`
      update tasks t set blocked_reason = v.reason
      from (values ${vals}) as v(id, reason)
      where t.workspace_id = ${ws}::uuid and t.id = v.id`);
  }
  if (events.length) await tx.insert(taskEvents).values(events);
  await resolveBlockersOfDoneTasks(tx, { workspaceId: ws, userId: null }, completed, new Date(), "notion");
  if (newLinks.length) await tx.insert(syncMappings).values(newLinks);
  if (linkUpdates.length) {
    const vals = sql.join(linkUpdates.map((l) => sql`(${l.id}::uuid, ${l.hash}::text, ${toIso(l.editedAt)}::timestamptz, ${l.parent}::text)`), sql`, `);
    await tx.execute(sql`
      update sync_mappings m set external_hash = v.hash, external_edited_at = v.edited, external_parent_id = v.parent, last_synced_at = now()
      from (values ${vals}) as v(id, hash, edited, parent)
      where m.workspace_id = ${ws}::uuid and m.id = v.id`);
  }
  if (ctx.mapping.parent) {
    for (const pageId of await linkParents(tx, ctx, batch.map((b) => b.page.id))) if (out.get(pageId) === "unchanged") out.set(pageId, "updated");
  }
  return out;
}

/**
 * Points tasks.parent_id at the task of the page each row names as its parent (NPAR), for the
 * rows of this batch and for rows elsewhere that name a page of this batch (a parent that arrived
 * after its children). A parent page that is not a synced row of this connection leaves the task
 * top level. A link that would make a loop is skipped, as the task form refuses it. Returns the
 * page ids whose task changed parent.
 */
async function linkParents(tx: Tx, ctx: Ctx, pageIds: string[]): Promise<string[]> {
  if (pageIds.length === 0) return [];
  const ws = ctx.workspaceId;
  const ids = sql.join(pageIds.map((id) => sql`${id}::text`), sql`, `);
  const rows = Array.from(
    await tx.execute<{ child: string; page: string; parent: string | null; current: string | null }>(sql`
      select m.task_id as child, m.external_id as page, p.task_id as parent, t.parent_id as current
      from sync_mappings m
      join tasks t on t.workspace_id = m.workspace_id and t.id = m.task_id
      left join sync_mappings p on p.workspace_id = m.workspace_id and p.connection_id = m.connection_id and p.external_id = m.external_parent_id
      where m.workspace_id = ${ws}::uuid and m.connection_id = ${ctx.connection.id}::uuid
        and (m.external_id in (${ids}) or m.external_parent_id in (${ids}))`),
  );
  const changes = rows.filter((r) => (r.parent === r.child ? null : r.parent) !== r.current);
  if (changes.length === 0) return [];

  const graph = new Map(
    (
      await tx
        .select({ id: tasks.id, parentId: tasks.parentId })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, ws), eq(tasks.projectId, ctx.projectId)))
    ).map((t) => [t.id, t.parentId]),
  );
  const loops = (child: string, parent: string) => {
    for (let cur: string | null | undefined = parent, n = 0; cur && n <= graph.size; cur = graph.get(cur), n++) if (cur === child) return true;
    return false;
  };
  const writes: { id: string; parent: string | null; page: string }[] = [];
  for (const r of changes) {
    const parent = r.parent === r.child ? null : r.parent;
    if (parent && loops(r.child, parent)) {
      if (r.current === null) continue;
      writes.push({ id: r.child, parent: null, page: r.page }); // the old parent is no longer what Notion says
      graph.set(r.child, null);
      continue;
    }
    writes.push({ id: r.child, parent, page: r.page });
    graph.set(r.child, parent);
  }
  if (writes.length === 0) return [];
  const vals = sql.join(writes.map((w) => sql`(${w.id}::uuid, ${w.parent}::uuid)`), sql`, `);
  await tx.execute(sql`
    update tasks t set parent_id = v.parent, updated_at = now()
    from (values ${vals}) as v(id, parent)
    where t.workspace_id = ${ws}::uuid and t.id = v.id`);
  return writes.map((w) => w.page);
}

/** Soft-deletes the tasks whose Notion page is gone or no longer in the data source. */
async function markGoneBatch(tx: Tx, ctx: Ctx, pageIds: string[], at: Date): Promise<number> {
  if (pageIds.length === 0) return 0;
  const rows = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.projectId, ctx.projectId), eq(tasks.externalSource, "notion"), inArray(tasks.externalId, pageIds), isNull(tasks.deletedAt)));
  if (rows.length === 0) return 0;
  await bulkUpdateTasks(tx, ctx.workspaceId, rows.map((t) => rowValues(t, { deletedAt: at, updatedAt: at })));
  await tx.insert(taskEvents).values(rows.map((t): EventInsert => ({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: t.id, kind: "deleted", source: "notion", occurredAt: at })));
  return rows.length;
}

/* ------------------------------------------------------------- the run */

/**
 * The sync, written against a TxRunner so one body serves both callers: `runSync` (inside the
 * caller's transaction, savepoint per unit) and `runSyncDetached` (its own short transactions).
 * Notion is only ever called between units, never inside one.
 */
async function syncCore(run: TxRunner, connectionId: string, opts: SyncOptions, committed: boolean): Promise<SyncResult> {
  const now = opts.now ?? (() => new Date());
  const startedAt = now();
  const begun = await run(async (tx) => {
    const [connection] = await tx.select().from(notionConnections).where(eq(notionConnections.id, connectionId));
    if (!connection) throw new Error("Notion connection not found");
    const [r] = await tx
      .insert(syncRuns)
      .values({ workspaceId: connection.workspaceId, connectionId, trigger: opts.trigger, status: "running", startedAt })
      .returning({ id: syncRuns.id });
    return { connection, runId: r.id };
  });
  const { connection, runId } = begun;
  const workspaceId = connection.workspaceId;
  const result: SyncResult = { runId, status: "succeeded", created: 0, updated: 0, deleted: 0, unchanged: 0, errors: [], recompute: null };

  try {
    const prep = await run(async (tx) => {
      const [integration] = await tx.select().from(integrations).where(eq(integrations.id, connection.integrationId));
      if (!integration || integration.status !== "active") throw new Error("The Notion integration is disconnected. Reconnect it.");
      const [{ maxPos }] = await tx
        .select({ maxPos: sql<number>`coalesce(max(${tasks.position}), -1)::int` })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.projectId, connection.projectId)));
      const ms = await tx.select({ id: milestones.id, name: milestones.name }).from(milestones).where(and(eq(milestones.workspaceId, workspaceId), eq(milestones.projectId, connection.projectId)));
      return { integration, maxPos, ms };
    });
    const mapping = propertyMappingSchema.parse(connection.propertyMapping);
    const statusMapping = statusMappingSchema.parse(connection.statusMapping);
    const client = opts.client ?? createNotionClient({ token: decryptIntegrationToken(prep.integration), connectionKey: connection.id });

    const ctx: Ctx = {
      workspaceId,
      projectId: connection.projectId,
      connection,
      mapping,
      statusMapping,
      cfgHash: configHash(mapping, statusMapping),
      client,
      milestoneIds: new Map(prep.ms.map((m) => [m.name.trim().toLowerCase(), m.id])),
      milestoneNames: new Map(prep.ms.map((m) => [m.id, m.name])),
      relationTitles: new Map(),
      people: new Map(),
      nextPosition: prep.maxPos + 1,
    };

    const targeted = opts.pageIds && opts.pageIds.length > 0;
    const since = connection.syncCursor ? new Date(connection.syncCursor) : connection.lastSyncedAt;
    const full = !targeted && (opts.full ?? (opts.trigger === "initial" || opts.trigger === "manual" || !since));
    const filterProps = filterPropertyIds(mapping);

    /** Resolve what needs Notion (related page titles), then apply the batch in one short transaction. */
    const flush = async (pages: NotionPageLike[]) => {
      if (pages.length === 0) return;
      const unique = [...new Map(pages.map((p) => [p.id, p])).values()]; // the same page twice in a stream: the later one wins
      const prepared: Prepared[] = [];
      for (const page of unique) {
        try {
          const fields = isTrashed(page) ? null : extractTaskFields(page, ctx.mapping, ctx.statusMapping);
          prepared.push({ page, fields, milestoneName: fields ? await milestoneName(ctx, fields) : null });
        } catch (e) {
          result.errors.push(`${page.id}: ${errMsg(e)}`);
        }
      }
      // A failed batch rolls back whole, so the caches it filled (new milestones, people) must go too.
      const snap = { m: new Map(ctx.milestoneIds), n: new Map(ctx.milestoneNames), p: new Map(ctx.people), pos: ctx.nextPosition };
      const restore = () => {
        ctx.milestoneIds = new Map(snap.m);
        ctx.milestoneNames = new Map(snap.n);
        ctx.people = new Map(snap.p);
        ctx.nextPosition = snap.pos;
      };
      const tally = (o: Map<string, Outcome>) => {
        for (const v of o.values()) result[v] += 1;
      };
      try {
        tally(await run((tx) => applyBatch(tx, ctx, prepared)));
      } catch {
        // One bad page must not sink the other 99: retry page by page, each in its own transaction.
        restore();
        for (const p of prepared) {
          const one = { m: new Map(ctx.milestoneIds), n: new Map(ctx.milestoneNames), p: new Map(ctx.people), pos: ctx.nextPosition };
          try {
            tally(await run((tx) => applyBatch(tx, ctx, [p])));
          } catch (e) {
            ctx.milestoneIds = one.m;
            ctx.milestoneNames = one.n;
            ctx.people = one.p;
            ctx.nextPosition = one.pos;
            result.errors.push(`${p.page.id}: ${errMsg(e)}`);
          }
        }
      }
    };
    const markGone = async (ids: string[]) => {
      for (let i = 0; i < ids.length; i += BATCH) {
        const slice = ids.slice(i, i + BATCH);
        result.deleted += await run((tx) => markGoneBatch(tx, ctx, slice, now()));
      }
    };

    if (full || opts.trigger === "initial") {
      // A removed or renamed-away mapped property would silently blank a column; stop and say so.
      const schema = parseDataSource(await client.dataSources.retrieve({ data_source_id: connection.dataSourceId }));
      const missing = missingMappedProperties(schema, mapping);
      if (missing.length) throw new Error(`Mapped Notion properties no longer exist: ${missing.join(", ")}. Open the mapping and choose them again.`);
    }

    /** Buffers a stream of rows into batches. */
    let buffer: NotionPageLike[] = [];
    const push = async (raw: unknown, seen?: Set<string>) => {
      const row = raw as { object?: string };
      if (row.object && row.object !== "page") return;
      let page: NotionPageLike;
      try {
        page = parseNotionPage(raw, "data source row");
      } catch (e) {
        result.errors.push(errMsg(e));
        return;
      }
      seen?.add(page.id);
      buffer.push(page);
      if (buffer.length >= BATCH) {
        const b = buffer;
        buffer = [];
        await flush(b);
      }
    };

    if (targeted) {
      const gone: string[] = [];
      const fetched: NotionPageLike[] = [];
      for (const pageId of new Set(opts.pageIds)) {
        let page: NotionPageLike;
        try {
          page = parseNotionPage(await client.pages.retrieve({ page_id: pageId, filter_properties: filterProps } as never), "page");
        } catch (e) {
          if (isNotFound(e)) {
            gone.push(pageId);
            continue;
          }
          result.errors.push(`${pageId}: ${errMsg(e)}`);
          continue;
        }
        // Only rows of the connected data source become tasks. A page id from a webhook may be any
        // page the integration can read (a standalone page, a row of another database): never
        // import it, and if we held it as a task it has moved away.
        if (page.parent?.data_source_id !== connection.dataSourceId) {
          gone.push(pageId);
          continue;
        }
        fetched.push(page);
        if (fetched.length >= BATCH) await flush(fetched.splice(0));
      }
      await flush(fetched);
      await markGone(gone);
    } else if (full) {
      const seen = new Set<string>();
      for await (const row of iterateAllDataSourceRows(client, {
        data_source_id: connection.dataSourceId,
        filter_properties: filterProps,
        archive_status: "all",
        page_size: 100,
      } as never)) {
        await push(row, seen);
      }
      await flush(buffer);
      buffer = [];
      const known = await run((tx) =>
        tx
          .select({ externalId: tasks.externalId })
          .from(tasks)
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.projectId, ctx.projectId), eq(tasks.externalSource, "notion"), isNull(tasks.deletedAt))),
      );
      const gone = known.flatMap((k) => (k.externalId ? [k.externalId] : [])).filter((id) => !seen.has(id));
      if (seen.size === 0 && gone.length > 0) {
        // An empty answer for a source that had rows is more likely lost access than a mass delete.
        throw new Error("Notion returned no rows for a data source that had rows. Nothing was deleted; check that the integration still has access.");
      }
      await markGone(gone);
    } else {
      const from = new Date((since as Date).getTime() - (opts.safetyMarginMs ?? 5 * 60_000));
      // iteratePaginatedAPI yields rows; the envelope is checked once per page by parseQueryPage inside the wrapper.
      const list = async (a: Record<string, unknown>) => {
        const raw = (await client.dataSources.query(a as never)) as unknown;
        const q = parseQueryPage(raw);
        return { object: "list" as const, results: q.pages, next_cursor: q.nextCursor, has_more: q.nextCursor !== null };
      };
      for await (const row of iteratePaginatedAPI(list as never, {
        data_source_id: connection.dataSourceId,
        filter_properties: filterProps,
        archive_status: "all",
        page_size: 100,
        filter: { timestamp: "last_edited_time", last_edited_time: { on_or_after: toIso(from) } },
      } as never)) {
        await push(row);
      }
      await flush(buffer);
      buffer = [];
    }

    result.status = result.errors.length ? "partial" : "succeeded";
  } catch (e) {
    result.status = "failed";
    result.errors.push(errMsg(e));
  }

  const finishedAt = now();
  const message = result.errors.length ? result.errors.slice(0, 5).join("\n").slice(0, 2000) : null;
  await run(async (tx) => {
    await tx
      .update(syncRuns)
      .set({
        status: result.status,
        finishedAt,
        created: result.created,
        updated: result.updated,
        deleted: result.deleted,
        error: message,
        details: { unchanged: result.unchanged, errorCount: result.errors.length, pageIds: opts.pageIds?.length ?? null },
      })
      .where(eq(syncRuns.id, runId));
    await tx
      .update(notionConnections)
      .set(
        result.status === "failed"
          ? { lastError: message, updatedAt: finishedAt }
          : {
              lastSyncedAt: finishedAt,
              // The poll window only moves after a complete, error-free run that covered the whole window.
              ...(result.status === "succeeded" && !(opts.pageIds && opts.pageIds.length > 0) ? { syncCursor: toIso(startedAt) } : {}),
              lastError: message,
              updatedAt: finishedAt,
            },
      )
      .where(eq(notionConnections.id, connectionId));
    // The project "version" (projects.updated_at, see touchProject) must move when its tasks do, or
    // the dashboard keeps serving the forecast cached before the sync (review R2).
    if (result.created + result.updated + result.deleted > 0) {
      await tx
        .update(projects)
        .set({ updatedAt: finishedAt })
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, connection.projectId)));
    }
  });
  if (result.created + result.updated + result.deleted > 0) {
    result.recompute = { workspaceId, projectId: connection.projectId };
    // Each unit above committed on its own (detached), so the recompute reads what the sync wrote.
    // scheduleRecompute never throws; a missed one is caught up by the daily snapshot job.
    if (committed) await (opts.recompute ?? scheduleRecompute)(result.recompute);
  }
  return result;
}

/**
 * Inside a transaction the caller owns (the first import is all-or-nothing). Notion is called while it
 * is open: only for that case. Does not schedule the recompute: the caller does, after its commit
 * (`result.recompute`).
 */
export function runSync(tx: Tx, connectionId: string, opts: SyncOptions): Promise<SyncResult> {
  return syncCore(inTransaction(tx), connectionId, opts, false);
}

/** Own short transactions per workspace; no transaction is open while Notion is called. */
export function runSyncDetached(workspaceId: string, connectionId: string, opts: SyncOptions): Promise<SyncResult> {
  return syncCore(detached(workspaceId), connectionId, opts, true);
}

/** The 10-minute safety-net poll: incremental unless the connection has never synced. */
export function runPoll(tx: Tx, connectionId: string, opts: Omit<SyncOptions, "trigger"> = {}) {
  return runSync(tx, connectionId, { ...opts, trigger: "poll" });
}

export function runPollDetached(workspaceId: string, connectionId: string, opts: Omit<SyncOptions, "trigger"> = {}) {
  return runSyncDetached(workspaceId, connectionId, { ...opts, trigger: "poll" });
}
