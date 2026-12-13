import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import { afterCommit } from "../../db/rls";
import { activityLog, milestones, notionConnections, people, projectLeads, projects, syncMappings, taskAssignees, taskCodeStats, taskDependencies, taskEvents, taskRequests, tasks } from "../../db/schema";
import { DELIVERY_PHASES, TASK_ORIGINS, taskKey } from "../../db/schema/tasks";
import { bulkUpdateTasks, type TaskRowValues } from "../../db/task-bulk";
import { enqueueWriteBacks } from "../notion/enqueue";
import { conflict, invalid, notFound, ServiceError } from "../result";
import { logActivity, touchProject } from "./activity";
import { assertCan } from "./authz";
import { assertUsableCategory } from "./categories";
import { toPersonDTO, toTaskDTO, type PersonDTO, type TaskCodeDTO, type TaskDTO, type TaskStatus } from "./dto";
import { MAX_PASTED_TASKS, parseTaskList, type SkippedLine } from "./paste-list";
import { findOrCreatePersonByName } from "./people";
import { onOccurrencesDone } from "./recurrences";
import { createTaskInput, taskDraft, updateTaskInput, uuid, type TaskDraft, type TaskDraftInput, type UpdateTaskInput, type createTasksFromTextInput } from "./schemas";
import type { Ctx, ServiceOpts } from "./types";

type TaskRow = typeof tasks.$inferSelect;
type EventInsert = typeof taskEvents.$inferInsert;

const STARTED: ReadonlySet<TaskStatus> = new Set(["in_progress", "in_review"]);
const REOPEN_TARGETS: ReadonlySet<TaskStatus> = new Set(["backlog", "todo", "in_progress", "in_review"]);

/** started_at / completed_at / reopen_count that follow a status change. Shared by single and bulk updates. */
function statusTransition(
  task: { status: TaskStatus; startedAt: Date | null; reopenCount: number },
  to: TaskStatus,
  at: Date,
): { status: TaskStatus; startedAt?: Date; completedAt?: Date | null; reopenCount?: number } {
  const set: { status: TaskStatus; startedAt?: Date; completedAt?: Date | null; reopenCount?: number } = { status: to };
  if (!task.startedAt && STARTED.has(to)) set.startedAt = at;
  if (to === "done") set.completedAt = at;
  if (task.status === "done" && to !== "done") {
    set.completedAt = null;
    if (REOPEN_TARGETS.has(to)) set.reopenCount = task.reopenCount + 1;
  }
  return set;
}

const num = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));

/* ------------------------------------------------------- E8 tracker fields */

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v ? v : null));
const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .nullable()
  .transform((v) => (v ? v : null))
  .refine((v) => {
    if (v === null) return true;
    try {
      const u = new URL(v);
      return (u.protocol === "http:" || u.protocol === "https:") && /^https?:\/\//i.test(v);
    } catch {
      return false;
    }
  }, "Use an http or https link");

/**
 * Tracker-parity fields (E8), all optional. Planned start / end are startDate / dueDate (see updateTask for who may
 * move them), actual completion is completedAt, the rework count is `revisions`. None of these is ever required.
 */
export const taskTrackerPatch = z.object({
  reviewerPersonId: uuid.nullable().optional(),
  revisions: z.number().int().min(0).max(1000).nullable().optional(),
  reworkConfirmed: z.boolean().optional(),
  reworkReason: text(2000).optional(),
  deliveryPhase: z.enum(DELIVERY_PHASES).nullable().optional(),
  module: text(120).optional(),
  featureId: text(120).optional(),
  outputUrl: httpUrl.optional(),
  sourceUrl: httpUrl.optional(),
  origin: z.enum(TASK_ORIGINS).nullable().optional(),
  uatCriteria: text(5000).optional(),
  evidenceNotes: text(10000).optional(),
  sprint: text(60).optional(),
  /** Informational only: never read by a score or a forecast. */
  progressPct: z.number().int().min(0).max(100).nullable().optional(),
});
export type TaskTrackerPatch = z.infer<typeof taskTrackerPatch>;
const TRACKER_KEYS = Object.keys(taskTrackerPatch.shape);

/** Fields whose change cannot move progress or the forecast. */
const NO_FORECAST_FIELDS: readonly string[] = ["title", "description", "priority", "estimateHours", "categoryId", ...TRACKER_KEYS];

/** createTask's action input: the draft plus tracker fields. */
export const createTaskFullInput = createTaskInput.extend(taskTrackerPatch.shape);
/** updateTask's action input: the base fields, the tracker fields, and why a lead moved the planned start or end. */
export const updateTaskFullInput = updateTaskInput.extend(taskTrackerPatch.shape).extend({ baselineReason: z.string().trim().max(500).optional() });
export type UpdateTaskFullInput = UpdateTaskInput & TaskTrackerPatch & { baselineReason?: string };
export type CreateTaskFullInput = TaskDraftInput & z.input<typeof taskTrackerPatch>;

/**
 * Leads (E8, MATH_SPEC 11 "lead"): founders, admins and team leads, the project's owner, and its Phase 2 lead.
 * Only they move a task's planned start or end once set.
 */
export async function isProjectLead(tx: Tx, ctx: Ctx, projectId: string): Promise<boolean> {
  if (ctx.role === "founder" || ctx.role === "admin" || ctx.role === "team_lead") return true;
  const [r] = await tx
    .select({
      owner: projects.ownerUserId,
      lead: sql<boolean>`exists (select 1 from ${projectLeads} pl where pl.workspace_id = ${projects.workspaceId} and pl.project_id = ${projects.id} and pl.user_id = ${ctx.userId})`,
    })
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));
  return !!r && (r.owner === ctx.userId || r.lead === true);
}

/** The acting user's person row in this workspace, or null (a user without one). */
export async function actorPersonId(tx: Tx, ctx: Ctx): Promise<string | null> {
  const [p] = await tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.userId, ctx.userId)))
    .limit(1);
  return p?.id ?? null;
}

/* ------------------------------------------------------- OWN1 ownership */

/**
 * OWN1: leads (isProjectLead) edit every task of the project; anyone else with task.edit edits only tasks they created
 * or are assigned to. Returns the tasks among `rows` the caller may not edit (none for a lead). One query at most.
 */
async function tasksNotEditable<T extends { id: string; createdByUserId: string | null }>(tx: Tx, ctx: Ctx, projectId: string, rows: T[]): Promise<T[]> {
  if (rows.length === 0 || (await isProjectLead(tx, ctx, projectId))) return [];
  const others = rows.filter((r) => r.createdByUserId !== ctx.userId);
  if (others.length === 0) return [];
  const mine = await tx
    .select({ taskId: taskAssignees.taskId })
    .from(taskAssignees)
    .innerJoin(people, and(eq(people.workspaceId, taskAssignees.workspaceId), eq(people.id, taskAssignees.personId)))
    .where(and(eq(taskAssignees.workspaceId, ctx.workspaceId), inArray(taskAssignees.taskId, others.map((r) => r.id)), eq(people.userId, ctx.userId)));
  const assigned = new Set(mine.map((m) => m.taskId));
  return others.filter((r) => !assigned.has(r.id));
}

const OWN_RULE = "You can change only tasks you created or are assigned to. A project lead can change the others";

/** Refuses the whole change, naming every task the caller may not edit (bulk moves, reorders, check-in moves). */
async function assertCanEditTasks(tx: Tx, ctx: Ctx, projectId: string, rows: { id: string; createdByUserId: string | null; number: number; title: string }[], source: ServiceOpts["source"]) {
  // Imports and syncs act as the system (Notion and CSV never come through here as a user).
  if ((source ?? "manual") !== "manual") return;
  const refused = await tasksNotEditable(tx, ctx, projectId, rows);
  if (refused.length === 0) return;
  const names = refused.map((r) => `${taskKey(r.number)} ${r.title}`);
  const shown = names.length > 5 ? [...names.slice(0, 5), `${names.length - 5} more`] : names;
  throw new ServiceError("forbidden", `${OWN_RULE}: ${shown.join(", ")}.`);
}

/** The project-level check plus OWN1 for one task (single-task actions: edit, delete, assignees, dependencies). */
export async function assertCanEditTask(tx: Tx, ctx: Ctx, task: TaskRow, opts: ServiceOpts = {}) {
  await assertCan(tx, ctx, "task.edit", task.projectId);
  await assertCanEditTasks(tx, ctx, task.projectId, [task], opts.source);
}

/** Rework fields (revisions, rework_confirmed, rework_reason): only the task's reviewer, when not one of its assignees, or a lead. */
const REWORK_KEYS: readonly string[] = ["revisions", "reworkConfirmed", "reworkReason"];
const REWORK_RULE = "Only the task's reviewer or a project lead can set the rework count.";

async function canSetRework(tx: Tx, ctx: Ctx, task: { id: string; projectId: string; reviewerPersonId: string | null }): Promise<boolean> {
  if (await isProjectLead(tx, ctx, task.projectId)) return true;
  if (!task.reviewerPersonId) return false;
  const me = await actorPersonId(tx, ctx);
  if (me !== task.reviewerPersonId) return false;
  // A reviewer who also does the work would be rating their own rework.
  const [own] = await tx
    .select({ id: taskAssignees.personId })
    .from(taskAssignees)
    .where(and(eq(taskAssignees.workspaceId, ctx.workspaceId), eq(taskAssignees.taskId, task.id), eq(taskAssignees.personId, me)));
  return !own;
}

async function assertPersonInWorkspace(tx: Tx, ctx: Ctx, personId: string) {
  const [p] = await tx.select({ id: people.id }).from(people).where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.id, personId)));
  if (!p) throw invalid("That person is not in this workspace.", { reviewerPersonId: "Unknown person" });
}

/** Tracker columns from a parsed patch (only the keys present). */
function trackerSet(p: TaskTrackerPatch): Partial<typeof tasks.$inferInsert> {
  const out: Record<string, unknown> = {};
  for (const k of TRACKER_KEYS) {
    const v = (p as Record<string, unknown>)[k];
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<typeof tasks.$inferInsert>;
}

/** Number of in_review -> in_progress / todo moves of the task (review bounces, E8), as a column of the task query. */
const reviewBounces = sql<number>`(
  select count(*)::int from task_events e
  where e.workspace_id = "tasks"."workspace_id" and e.task_id = "tasks"."id" and e.kind = 'status_changed'
    and e.from_value = '"in_review"'::jsonb and e.to_value in ('"in_progress"'::jsonb, '"todo"'::jsonb))`;

/* ----------------------------------------------------------------- reading */

/** Tasks with assignees, dependency ids, review bounces and code totals in four queries (never one per task). */
export async function loadTaskDtos(
  tx: Tx,
  ctx: Ctx,
  where: { projectId?: string; ids?: string[]; includeDeleted?: boolean },
): Promise<TaskDTO[]> {
  const conds = [eq(tasks.workspaceId, ctx.workspaceId)];
  if (where.projectId) conds.push(eq(tasks.projectId, where.projectId));
  if (where.ids) {
    if (where.ids.length === 0) return [];
    conds.push(inArray(tasks.id, where.ids));
  }
  if (!where.includeDeleted) conds.push(isNull(tasks.deletedAt));
  const found = await tx
    .select({ t: tasks, bounces: reviewBounces })
    .from(tasks)
    .where(and(...conds))
    .orderBy(asc(tasks.position), asc(tasks.createdAt), asc(tasks.id));
  if (found.length === 0) return [];
  const rows = found.map((r) => r.t);
  const ids = rows.map((r) => r.id);
  const bounces = new Map(found.map((r) => [r.t.id, Number(r.bounces)]));

  const assigneeRows = await tx
    .select({ taskId: taskAssignees.taskId, p: people })
    .from(taskAssignees)
    .innerJoin(people, and(eq(people.workspaceId, taskAssignees.workspaceId), eq(people.id, taskAssignees.personId)))
    .where(and(eq(taskAssignees.workspaceId, ctx.workspaceId), inArray(taskAssignees.taskId, ids)))
    .orderBy(asc(taskAssignees.assignedAt), asc(people.displayName));
  const depRows = await tx
    .select({ taskId: taskDependencies.taskId, dependsOn: taskDependencies.dependsOnTaskId })
    .from(taskDependencies)
    .where(and(eq(taskDependencies.workspaceId, ctx.workspaceId), inArray(taskDependencies.taskId, ids)));

  // Task-level totals only: a per-person split would show members each other's code (MATH_SPEC 26.7).
  const codeRows = await tx
    .select({
      taskId: taskCodeStats.taskId,
      commits: sql<number>`sum(${taskCodeStats.commits})::int`,
      prs: sql<number>`sum(${taskCodeStats.prsMerged})::int`,
      linesHand: sql<number>`sum(${taskCodeStats.additions} + ${taskCodeStats.deletions})::int`,
    })
    .from(taskCodeStats)
    .where(and(eq(taskCodeStats.workspaceId, ctx.workspaceId), inArray(taskCodeStats.taskId, ids)))
    .groupBy(taskCodeStats.taskId);

  const byTask = new Map<string, PersonDTO[]>();
  for (const a of assigneeRows) byTask.set(a.taskId, [...(byTask.get(a.taskId) ?? []), toPersonDTO(a.p)]);
  const deps = new Map<string, string[]>();
  for (const d of depRows) deps.set(d.taskId, [...(deps.get(d.taskId) ?? []), d.dependsOn]);
  const code = new Map<string, TaskCodeDTO>();
  for (const c of codeRows) if (c.taskId) code.set(c.taskId, { commits: Number(c.commits), prs: Number(c.prs), linesHand: Number(c.linesHand) });
  return rows.map((r) => toTaskDTO(r, byTask.get(r.id) ?? [], deps.get(r.id) ?? [], bounces.get(r.id) ?? 0, code.get(r.id) ?? null));
}

async function getTaskDto(tx: Tx, ctx: Ctx, taskId: string): Promise<TaskDTO> {
  const [dto] = await loadTaskDtos(tx, ctx, { ids: [taskId], includeDeleted: true });
  if (!dto) throw notFound("Task");
  return dto;
}

async function lockTask(tx: Tx, ctx: Ctx, taskId: string): Promise<TaskRow> {
  const [t] = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, taskId)))
    .for("update");
  if (!t) throw notFound("Task");
  return t;
}

async function nextPosition(tx: Tx, ctx: Ctx, projectId: string): Promise<number> {
  const [r] = await tx
    .select({ next: sql<number>`coalesce(max(${tasks.position}), -1) + 1` })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.projectId, projectId)));
  return Number(r.next);
}

async function assertMilestoneInProject(tx: Tx, ctx: Ctx, milestoneId: string, projectId: string) {
  const [m] = await tx
    .select({ id: milestones.id })
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.id, milestoneId), eq(milestones.projectId, projectId)));
  if (!m) throw invalid("That milestone does not belong to this project.", { milestoneId: "Unknown milestone" });
}

/** The new parent must be in the same project and must not be the task itself or one of its descendants. */
async function assertValidParent(tx: Tx, ctx: Ctx, taskId: string | null, parentId: string, projectId: string) {
  if (taskId && parentId === taskId) throw invalid("A task cannot be its own parent.", { parentId: "Pick a different task" });
  const [p] = await tx
    .select({ id: tasks.id, projectId: tasks.projectId })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, parentId)));
  if (!p || p.projectId !== projectId) throw invalid("The parent task must be in the same project.", { parentId: "Unknown task" });
  if (taskId) {
    const rows = await tx.execute<{ found: number }>(sql`
      with recursive up(id) as (
        select ${parentId}::uuid
        union
        select t.parent_id from tasks t join up on t.id = up.id
        where t.parent_id is not null and t.workspace_id = ${ctx.workspaceId}
      )
      select 1 as found from up where id = ${taskId}::uuid limit 1`);
    if (Array.from(rows).length) throw invalid("That would make the task a parent of itself.", { parentId: "Creates a loop" });
  }
}

/* ---------------------------------------------------------------- creating */

interface CreateRow {
  id: string;
  draft: TaskDraft;
  position: number;
  /** Set only for occurrences created by a recurring series. */
  recurrenceId?: string;
}

function buildInsert(ctx: Ctx, projectId: string, r: CreateRow, at: Date): typeof tasks.$inferInsert {
  const d = r.draft;
  return {
    workspaceId: ctx.workspaceId,
    id: r.id,
    projectId,
    milestoneId: d.milestoneId ?? null,
    parentId: d.parentId ?? null,
    title: d.title,
    description: d.description,
    status: d.status,
    priority: d.priority,
    size: d.size ?? null,
    estimatePoints: d.estimatePoints == null ? null : String(d.estimatePoints),
    estimateHours: d.estimateHours == null ? null : String(d.estimateHours),
    categoryId: d.categoryId ?? null,
    recurrenceId: r.recurrenceId ?? null,
    position: r.position,
    startDate: d.startDate ?? null,
    dueDate: d.dueDate ?? null,
    startedAt: STARTED.has(d.status) ? at : null,
    completedAt: d.status === "done" ? at : null,
    blockedReason: d.blockedReason,
    createdByUserId: ctx.userId,
    createdAt: at,
    updatedAt: at,
  };
}

function createdEvents(ctx: Ctx, projectId: string, r: CreateRow, at: Date, source: NonNullable<ServiceOpts["source"]>): EventInsert[] {
  const d = r.draft;
  const base = { workspaceId: ctx.workspaceId, projectId, taskId: r.id, actorUserId: ctx.userId, source, occurredAt: at };
  const evs: EventInsert[] = [
    {
      ...base,
      kind: "created",
      fromValue: null,
      toValue: {
        title: d.title,
        status: d.status,
        estimatePoints: d.estimatePoints ?? null,
        size: d.size ?? null,
        milestoneId: d.milestoneId ?? null,
      },
    },
  ];
  // A task born in a later state still gets the status event, so throughput counts it.
  if (d.status === "in_progress" || d.status === "in_review" || d.status === "done") {
    evs.push({ ...base, kind: "status_changed", fromValue: null, toValue: d.status });
  }
  if (d.blockedReason) evs.push({ ...base, kind: "blocked", fromValue: null, toValue: d.blockedReason });
  return evs;
}

async function validateDraftRefs(tx: Tx, ctx: Ctx, projectId: string, d: TaskDraft) {
  if (d.milestoneId) await assertMilestoneInProject(tx, ctx, d.milestoneId, projectId);
  if (d.parentId) await assertValidParent(tx, ctx, null, d.parentId, projectId);
  if (d.categoryId) await assertUsableCategory(tx, ctx, d.categoryId);
}

/**
 * Bulk insert of new tasks in one INSERT plus one events INSERT. No permission check:
 * callers (paste list, CSV import) check first. Parents may be earlier or later rows of the
 * same batch (the foreign key is checked at statement end).
 */
export async function insertTaskBatch(
  tx: Tx,
  ctx: Ctx,
  projectId: string,
  batch: { id: string; draft: TaskDraft; recurrenceId?: string }[],
  opts: ServiceOpts = {},
): Promise<string[]> {
  const at = opts.at ?? new Date();
  const base = await nextPosition(tx, ctx, projectId);
  const rows: CreateRow[] = batch.map((b, i) => ({ id: b.id, draft: b.draft, position: base + i, recurrenceId: b.recurrenceId }));
  await tx.insert(tasks).values(rows.map((r) => buildInsert(ctx, projectId, r, at)));
  await tx.insert(taskEvents).values(rows.flatMap((r) => createdEvents(ctx, projectId, r, at, opts.source ?? "manual")));
  return rows.map((r) => r.id);
}

export async function createTask(tx: Tx, ctx: Ctx, projectId: string, input: CreateTaskFullInput, opts: ServiceOpts = {}): Promise<TaskDTO> {
  const draft = taskDraft.parse(input);
  const tracker = taskTrackerPatch.parse(input);
  await assertCan(tx, ctx, "task.edit", projectId);
  await validateDraftRefs(tx, ctx, projectId, draft);
  if (tracker.reviewerPersonId) await assertPersonInWorkspace(tx, ctx, tracker.reviewerPersonId);
  // A new task has no reviewer yet who could have confirmed rework: only a lead sets it here.
  const setsRework = tracker.revisions != null || tracker.reworkConfirmed === true || tracker.reworkReason != null;
  if (setsRework && (opts.source ?? "manual") === "manual" && !(await isProjectLead(tx, ctx, projectId))) throw new ServiceError("forbidden", REWORK_RULE);
  const at = opts.at ?? new Date();
  const row: CreateRow = { id: randomUUID(), draft, position: await nextPosition(tx, ctx, projectId) };
  const origin = tracker.origin ?? ((opts.source ?? "manual") === "manual" ? "manual" : null);
  await tx.insert(tasks).values({ ...buildInsert(ctx, projectId, row, at), ...trackerSet(tracker), origin });
  await tx.insert(taskEvents).values(createdEvents(ctx, projectId, row, at, opts.source ?? "manual"));
  for (const personId of draft.assigneeIds ?? []) {
    await addAssigneeInternal(tx, ctx, { id: row.id, projectId }, { personId }, { ...opts, at });
  }
  await logActivity(tx, ctx, {
    projectId,
    action: "task.created",
    entityType: "task",
    entityId: row.id,
    details: { title: draft.title },
    at: opts.at,
  });
  await touchProject(tx, ctx, projectId, opts.at);
  return getTaskDto(tx, ctx, row.id);
}

type TextInput = z.input<typeof createTasksFromTextInput>;

export interface CreateFromTextResult {
  tasks: TaskDTO[];
  skipped: SkippedLine[];
}

/** One task per line; see paste-list.ts for the accepted shorthand. One transaction, one bulk insert. */
export async function createTasksFromText(tx: Tx, ctx: Ctx, input: TextInput, opts: ServiceOpts = {}): Promise<CreateFromTextResult> {
  const { items, skipped } = parseTaskList(input.text);
  if (items.length === 0) throw invalid("No tasks found. Put one task on each line.");
  if (items.length > MAX_PASTED_TASKS) throw invalid(`Paste at most ${MAX_PASTED_TASKS} tasks at a time.`);
  await assertCan(tx, ctx, "task.edit", input.projectId);
  if (input.milestoneId) await assertMilestoneInProject(tx, ctx, input.milestoneId, input.projectId);

  const ids = items.map(() => randomUUID());
  await insertTaskBatch(
    tx,
    ctx,
    input.projectId,
    items.map((it, i) => ({
      id: ids[i],
      draft: {
        title: it.title,
        description: null,
        status: it.status ?? input.status ?? "todo",
        priority: "none",
        size: it.size,
        estimatePoints: it.estimatePoints,
        milestoneId: input.milestoneId ?? null,
        parentId: it.parentIndex === null ? null : ids[it.parentIndex],
        startDate: null,
        dueDate: null,
        blockedReason: null,
      },
    })),
    opts,
  );
  await logActivity(tx, ctx, {
    projectId: input.projectId,
    action: "task.bulk_created",
    entityType: "project",
    entityId: input.projectId,
    details: { count: items.length, skipped: skipped.length },
    at: opts.at,
  });
  await touchProject(tx, ctx, input.projectId, opts.at);
  return { tasks: await loadTaskDtos(tx, ctx, { ids }), skipped };
}

/* ---------------------------------------------------------------- updating */

export interface UpdateTaskResult {
  task: TaskDTO;
  /** Field names that actually changed (empty when the patch was a no-op). */
  changed: string[];
  /** True when the change can move progress or the forecast (the caller enqueues a recompute). */
  affectsForecast: boolean;
}

/**
 * The one place a task row changes. Writes task_events (from/to), started_at / completed_at /
 * reopen_count, activity_log and bumps the project version.
 */
export async function updateTask(tx: Tx, ctx: Ctx, input: UpdateTaskFullInput, opts: ServiceOpts = {}): Promise<UpdateTaskResult> {
  const task = await lockTask(tx, ctx, input.taskId);
  await assertCan(tx, ctx, "task.edit", task.projectId);
  const at = opts.at ?? new Date();
  const source = opts.source ?? "manual";
  // OWN1 and the rework rule are checked once the real changes are known (below): a reviewer who is not the task's
  // creator or assignee may still set its rework fields and nothing else.
  const tracker = taskTrackerPatch.parse(Object.fromEntries(TRACKER_KEYS.filter((k) => k in input).map((k) => [k, (input as Record<string, unknown>)[k]])));

  // Planned start / end are a baseline (E8): once set, only a lead moves or clears them, with a reason that the task
  // event keeps. Setting a missing one is open to every editor. Imports and syncs (non-manual sources) are exempt.
  const moves = (field: "startDate" | "dueDate") => input[field] !== undefined && input[field] !== task[field] && task[field] !== null;
  let reason: string | null = null;
  if (source === "manual" && (moves("startDate") || moves("dueDate"))) {
    if (!(await isProjectLead(tx, ctx, task.projectId))) {
      throw new ServiceError("forbidden", "Only a project lead can move a planned date once it is set.");
    }
    reason = input.baselineReason?.trim() || null;
    if (!reason) throw invalid("Say why the planned date moves.", { baselineReason: "Give a reason" });
  }

  const set: Partial<typeof tasks.$inferInsert> = {};
  const events: EventInsert[] = [];
  const changed: string[] = [];
  const ev = (kind: EventInsert["kind"], from: unknown, to: unknown, why: string | null = null) =>
    events.push({
      workspaceId: ctx.workspaceId,
      projectId: task.projectId,
      taskId: task.id,
      kind,
      fromValue: from ?? null,
      toValue: to ?? null,
      actorUserId: ctx.userId,
      source,
      occurredAt: at,
      reason: why,
    });

  if (input.title !== undefined && input.title !== task.title) {
    set.title = input.title;
    changed.push("title");
    ev("title_changed", task.title, input.title);
  }
  if (input.description !== undefined && input.description !== task.description) {
    set.description = input.description;
    changed.push("description");
  }
  if (input.priority !== undefined && input.priority !== task.priority) {
    set.priority = input.priority;
    changed.push("priority");
  }
  if (input.startDate !== undefined && input.startDate !== task.startDate) {
    set.startDate = input.startDate;
    changed.push("startDate");
    if (task.startDate !== null) ev("start_changed", task.startDate, input.startDate, reason);
  }
  if (input.dueDate !== undefined && input.dueDate !== task.dueDate) {
    set.dueDate = input.dueDate;
    changed.push("dueDate");
    ev("due_changed", task.dueDate, input.dueDate, task.dueDate !== null ? reason : null);
  }
  if (tracker.reviewerPersonId && tracker.reviewerPersonId !== task.reviewerPersonId) await assertPersonInWorkspace(tx, ctx, tracker.reviewerPersonId);
  for (const [k, v] of Object.entries(trackerSet(tracker))) {
    // Tracker fields describe the work, not its progress: no task event (activity_log lists them).
    if (v !== (task as Record<string, unknown>)[k]) {
      (set as Record<string, unknown>)[k] = v;
      changed.push(k);
    }
  }
  if (input.size !== undefined && input.size !== task.size) {
    set.size = input.size;
    changed.push("size");
    ev("size_changed", task.size, input.size);
  }
  if (input.estimatePoints !== undefined && num(input.estimatePoints) !== num(task.estimatePoints)) {
    set.estimatePoints = input.estimatePoints === null ? null : String(input.estimatePoints);
    changed.push("estimatePoints");
    ev("estimate_changed", num(task.estimatePoints), input.estimatePoints);
  }
  if (input.estimateHours !== undefined && num(input.estimateHours) !== num(task.estimateHours)) {
    // §21 fields write no task_event: they describe the work, not its progress.
    set.estimateHours = input.estimateHours === null ? null : String(input.estimateHours);
    changed.push("estimateHours");
  }
  if (input.categoryId !== undefined && input.categoryId !== task.categoryId) {
    if (input.categoryId) await assertUsableCategory(tx, ctx, input.categoryId);
    set.categoryId = input.categoryId;
    changed.push("categoryId");
  }
  if (input.milestoneId !== undefined && input.milestoneId !== task.milestoneId) {
    if (input.milestoneId) await assertMilestoneInProject(tx, ctx, input.milestoneId, task.projectId);
    set.milestoneId = input.milestoneId;
    changed.push("milestoneId");
    ev("milestone_changed", task.milestoneId, input.milestoneId);
  }
  if (input.parentId !== undefined && input.parentId !== task.parentId) {
    if (input.parentId) await assertValidParent(tx, ctx, task.id, input.parentId, task.projectId);
    set.parentId = input.parentId;
    changed.push("parentId");
  }
  if (input.blockedReason !== undefined && input.blockedReason !== task.blockedReason) {
    set.blockedReason = input.blockedReason;
    changed.push("blockedReason");
    if (input.blockedReason === null) ev("unblocked", task.blockedReason, null);
    else ev("blocked", task.blockedReason, input.blockedReason);
  }
  if (input.status !== undefined && input.status !== task.status) {
    const from = task.status;
    const to = input.status;
    Object.assign(set, statusTransition(task, to, at));
    changed.push("status");
    ev("status_changed", from, to);
  }

  if (changed.length === 0) {
    return { task: await getTaskDto(tx, ctx, task.id), changed, affectsForecast: false };
  }
  if (source === "manual") {
    const rework = changed.some((c) => REWORK_KEYS.includes(c));
    if (rework && !(await canSetRework(tx, ctx, task))) throw new ServiceError("forbidden", REWORK_RULE);
    if (changed.some((c) => !REWORK_KEYS.includes(c))) await assertCanEditTasks(tx, ctx, task.projectId, [task], source);
  }

  await tx
    .update(tasks)
    .set({ ...set, updatedAt: at })
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, task.id)));
  if (events.length) await tx.insert(taskEvents).values(events);

  const affectsForecast = changed.some((c) => !NO_FORECAST_FIELDS.includes(c));
  await logActivity(tx, ctx, {
    projectId: task.projectId,
    action: changed.length === 1 && changed[0] === "status" ? "task.status_changed" : "task.updated",
    entityType: "task",
    entityId: task.id,
    details: {
      title: task.title,
      changed,
      ...(set.status ? { from: task.status, to: set.status } : {}),
    },
    at: opts.at,
  });
  if (affectsForecast) await touchProject(tx, ctx, task.projectId, opts.at);
  if (set.status) await scheduleWriteBack(tx, ctx, [task.id], opts);
  if (set.status === "done" && task.recurrenceId) await onOccurrencesDone(tx, ctx, [task.recurrenceId], at);
  if (set.status === "done") await resolveBlockersOfDoneTasks(tx, ctx, [task.id], at, source);
  return { task: await getTaskDto(tx, ctx, task.id), changed, affectsForecast };
}

export function setTaskStatus(tx: Tx, ctx: Ctx, taskId: string, status: TaskStatus, opts: ServiceOpts = {}) {
  return updateTask(tx, ctx, { taskId, status }, opts);
}

/** The note on blockers closed because their task was marked done. */
export const DONE_BLOCKER_NOTE = "Resolved because the task was completed.";

/**
 * A task marked done has nothing left to block it: its open blockers are resolved (by whoever completed it, with
 * DONE_BLOCKER_NOTE) and, when one was open, the task's blocked interval ends (an unblocked event, MATH_SPEC 22.4).
 * Four statements whatever the count. Requests and notes stay open.
 */
export async function resolveBlockersOfDoneTasks(
  tx: Tx,
  ctx: { workspaceId: string; userId: string | null },
  taskIds: string[],
  at: Date,
  source: EventInsert["source"] = "manual",
): Promise<void> {
  if (taskIds.length === 0) return;
  const closed = await tx
    .update(taskRequests)
    .set({ status: "resolved", resolvedByUserId: ctx.userId, resolvedAt: at, resolutionNote: DONE_BLOCKER_NOTE, updatedAt: at })
    .where(and(eq(taskRequests.workspaceId, ctx.workspaceId), inArray(taskRequests.taskId, taskIds), eq(taskRequests.kind, "blocker"), eq(taskRequests.status, "open")))
    .returning({ taskId: taskRequests.taskId });
  const ids = [...new Set(closed.map((c) => c.taskId).filter((id): id is string => id !== null))];
  if (ids.length === 0) return;
  const unblocked = await tx
    .select({ id: tasks.id, projectId: tasks.projectId, was: tasks.blockedReason })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), inArray(tasks.id, ids), sql`${tasks.blockedReason} is not null`))
    .for("update");
  if (unblocked.length === 0) return;
  await tx
    .update(tasks)
    .set({ blockedReason: null })
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), inArray(tasks.id, unblocked.map((t) => t.id))));
  await tx.insert(taskEvents).values(
    unblocked.map((t) => ({ workspaceId: ctx.workspaceId, projectId: t.projectId, taskId: t.id, kind: "unblocked" as const, fromValue: t.was, toValue: null, actorUserId: ctx.userId, source, occurredAt: at })),
  );
}

/* ------------------------------------------------------------- bulk moves */

export interface TaskMove {
  taskId: string;
  status?: TaskStatus;
  /** null clears the milestone. */
  milestoneId?: string | null;
}

/**
 * After COMMIT, queue a write-back job for tasks that came from Notion and whose connection has
 * write-back on. Never inside the transaction (it would hold it open across Notion's API) and
 * never for a change that itself came from Notion.
 */
async function scheduleWriteBack(tx: Tx, ctx: Ctx, taskIds: string[], opts: ServiceOpts) {
  if (taskIds.length === 0 || opts.source === "notion") return;
  const rows = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .innerJoin(syncMappings, and(eq(syncMappings.workspaceId, tasks.workspaceId), eq(syncMappings.taskId, tasks.id)))
    .innerJoin(notionConnections, and(eq(notionConnections.workspaceId, syncMappings.workspaceId), eq(notionConnections.id, syncMappings.connectionId)))
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), inArray(tasks.id, taskIds), eq(tasks.externalSource, "notion"), eq(notionConnections.writeBack, true)));
  if (rows.length === 0) return;
  const jobs = rows.map((r) => ({ workspaceId: ctx.workspaceId, taskId: r.id, actorUserId: ctx.userId }));
  afterCommit(() => enqueueWriteBacks(jobs));
}

/**
 * Moves many tasks (status and/or milestone) with a fixed number of statements, whatever the
 * count: one UPDATE for the rows, one INSERT for their task_events, one INSERT for their
 * activity rows. `rows` are the current tasks, already loaded (and locked) by the caller.
 * A task listed twice ends in the last state asked for, with an event per step.
 */
async function applyMoves(
  tx: Tx,
  ctx: Ctx,
  projectId: string,
  rows: TaskRow[],
  moves: TaskMove[],
  opts: ServiceOpts,
  /** When given, the same UPDATE also writes these positions (a reorder), for every row. */
  positions?: Map<string, number>,
) {
  const at = opts.at ?? new Date();
  const source = opts.source ?? "manual";
  const milestoneIds = [...new Set(moves.flatMap((m) => (m.milestoneId ? [m.milestoneId] : [])))];
  if (milestoneIds.length) {
    const found = await tx
      .select({ id: milestones.id })
      .from(milestones)
      .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.projectId, projectId), inArray(milestones.id, milestoneIds)));
    if (found.length !== milestoneIds.length) throw invalid("That milestone does not belong to this project.", { milestoneId: "Unknown milestone" });
  }

  const state = new Map(rows.map((r) => [r.id, { orig: r, cur: { ...r } as TaskRow }]));
  const events: EventInsert[] = [];
  const statusChanged = new Set<string>();
  const touched = new Set<string>();
  for (const m of moves) {
    const st = state.get(m.taskId);
    if (!st) continue;
    const ev = (kind: EventInsert["kind"], from: unknown, to: unknown) =>
      events.push({ workspaceId: ctx.workspaceId, projectId, taskId: st.cur.id, kind, fromValue: from ?? null, toValue: to ?? null, actorUserId: ctx.userId, source, occurredAt: at });
    if (m.status !== undefined && m.status !== st.cur.status) {
      ev("status_changed", st.cur.status, m.status);
      Object.assign(st.cur, statusTransition(st.cur, m.status, at));
      statusChanged.add(st.cur.id);
      touched.add(st.cur.id);
    }
    if (m.milestoneId !== undefined && m.milestoneId !== st.cur.milestoneId) {
      ev("milestone_changed", st.cur.milestoneId, m.milestoneId);
      st.cur.milestoneId = m.milestoneId;
      touched.add(st.cur.id);
    }
  }
  if (touched.size === 0) return { changedIds: [] as string[], statusChangedIds: [] as string[], positionsWritten: false };

  const changed = [...state.values()].filter(({ cur }) => touched.has(cur.id));
  const writeRows = positions ? [...state.values()] : changed;
  const values: TaskRowValues[] = writeRows.map(({ cur }) => ({
    id: cur.id,
    title: cur.title,
    status: cur.status,
    priority: cur.priority,
    size: cur.size,
    estimatePoints: cur.estimatePoints,
    dueDate: cur.dueDate,
    milestoneId: cur.milestoneId,
    startedAt: cur.startedAt,
    completedAt: cur.completedAt,
    reopenCount: cur.reopenCount,
    deletedAt: cur.deletedAt,
    // Rows that only change position keep their updated_at.
    updatedAt: touched.has(cur.id) ? at : cur.updatedAt,
    position: positions?.get(cur.id),
  }));
  await bulkUpdateTasks(tx, ctx.workspaceId, values);
  await tx.insert(taskEvents).values(events);
  await tx.insert(activityLog).values(
    changed.map(({ orig, cur }) => {
      const fields = [...(orig.status !== cur.status ? ["status"] : []), ...(orig.milestoneId !== cur.milestoneId ? ["milestoneId"] : [])];
      return {
        workspaceId: ctx.workspaceId,
        projectId,
        actorUserId: ctx.userId,
        action: fields.length === 1 && fields[0] === "status" ? "task.status_changed" : "task.updated",
        entityType: "task",
        entityId: cur.id,
        details: { title: orig.title, changed: fields, ...(orig.status !== cur.status ? { from: orig.status, to: cur.status } : {}) },
        ...(opts.at ? { createdAt: opts.at } : {}),
      };
    }),
  );
  await touchProject(tx, ctx, projectId, opts.at);
  const doneSeries = changed.flatMap(({ orig, cur }) => (cur.status === "done" && orig.status !== "done" && cur.recurrenceId ? [cur.recurrenceId] : []));
  if (doneSeries.length) await onOccurrencesDone(tx, ctx, doneSeries, at);
  await resolveBlockersOfDoneTasks(
    tx,
    ctx,
    changed.flatMap(({ orig, cur }) => (cur.status === "done" && orig.status !== "done" ? [cur.id] : [])),
    at,
    source,
  );
  return { changedIds: [...touched], statusChangedIds: [...statusChanged], positionsWritten: positions !== undefined };
}

/**
 * Status/milestone moves for tasks of one project (check-in `taskMoves`), set-based. Throws when a
 * task is not in the project.
 */
export async function moveTasks(
  tx: Tx,
  ctx: Ctx,
  projectId: string,
  moves: TaskMove[],
  opts: ServiceOpts = {},
): Promise<{ changedIds: string[]; tasks: TaskDTO[] }> {
  await assertCan(tx, ctx, "task.edit", projectId);
  const ids = [...new Set(moves.map((m) => m.taskId))];
  const rows = ids.length
    ? await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.projectId, projectId), inArray(tasks.id, ids)))
        .for("update")
    : [];
  if (rows.length !== ids.length) throw invalid("A task in the check-in belongs to another project or does not exist.");
  await assertCanEditTasks(tx, ctx, projectId, rows, opts.source);
  const { changedIds, statusChangedIds } = await applyMoves(tx, ctx, projectId, rows, moves, opts);
  await scheduleWriteBack(tx, ctx, statusChangedIds, opts);
  return { changedIds, tasks: await loadTaskDtos(tx, ctx, { ids, includeDeleted: true }) };
}

/**
 * Persists a manual order. `orderedIds` are the tasks in their new order; positions are
 * assigned as the existing positions sorted ascending, so tasks not listed keep their place.
 * With `status` or `milestoneId` the listed tasks also move (board drag and drop): task_events
 * are written like for any single change, but in one UPDATE and one INSERT for the whole move.
 */
export async function reorderTasks(
  tx: Tx,
  ctx: Ctx,
  input: { projectId: string; orderedIds: string[]; status?: TaskStatus; milestoneId?: string | null },
  opts: ServiceOpts = {},
): Promise<TaskDTO[]> {
  await assertCan(tx, ctx, "task.edit", input.projectId);
  if (new Set(input.orderedIds).size !== input.orderedIds.length) throw invalid("A task appears twice in the order.");
  const rows = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.projectId, input.projectId), inArray(tasks.id, input.orderedIds)))
    .for("update");
  if (rows.length !== input.orderedIds.length) throw notFound("One of the tasks");

  const slots = rows.map((r) => r.position).sort((a, b) => a - b);
  // Equal positions (fresh imports) would make the order ambiguous: fall back to 0..n-1 then.
  const distinct = new Set(slots).size === slots.length;
  const positions = distinct ? slots : slots.map((_, i) => (slots[0] ?? 0) + i);
  const newPosition = new Map(input.orderedIds.map((id, i) => [id, positions[i]]));

  // OWN1 covers the tasks whose status or milestone this changes. Positions alone are the board's shared order (no
  // task event, no score), so dropping your card among other people's cards is allowed.
  await assertCanEditTasks(
    tx,
    ctx,
    input.projectId,
    rows.filter((r) => (input.status !== undefined && r.status !== input.status) || (input.milestoneId !== undefined && r.milestoneId !== input.milestoneId)),
    opts.source,
  );
  let positionsWritten = false;
  if (input.status !== undefined || input.milestoneId !== undefined) {
    const moves = rows.map((r): TaskMove => ({ taskId: r.id, status: input.status, milestoneId: input.milestoneId }));
    const r = await applyMoves(tx, ctx, input.projectId, rows, moves, opts, newPosition);
    positionsWritten = r.positionsWritten;
    await scheduleWriteBack(tx, ctx, r.statusChangedIds, opts);
  }
  if (!positionsWritten) {
    const values = sql.join(input.orderedIds.map((id, i) => sql`(${id}::uuid, ${positions[i]}::int)`), sql`, `);
    await tx.execute(sql`
      update tasks t set position = v.pos
      from (values ${values}) as v(id, pos)
      where t.workspace_id = ${ctx.workspaceId} and t.id = v.id`);
  }
  return loadTaskDtos(tx, ctx, { ids: input.orderedIds });
}

/* ------------------------------------------------------------- soft delete */

export async function deleteTask(tx: Tx, ctx: Ctx, taskId: string, opts: ServiceOpts = {}): Promise<TaskDTO> {
  const task = await lockTask(tx, ctx, taskId);
  await assertCanEditTask(tx, ctx, task, opts);
  if (task.deletedAt) return getTaskDto(tx, ctx, taskId);
  const at = opts.at ?? new Date();
  await tx.update(tasks).set({ deletedAt: at, updatedAt: at }).where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, taskId)));
  await tx.insert(taskEvents).values({
    workspaceId: ctx.workspaceId,
    projectId: task.projectId,
    taskId,
    kind: "deleted",
    fromValue: task.status,
    toValue: null,
    actorUserId: ctx.userId,
    source: opts.source ?? "manual",
    occurredAt: at,
  });
  await logActivity(tx, ctx, { projectId: task.projectId, action: "task.deleted", entityType: "task", entityId: taskId, details: { title: task.title }, at: opts.at });
  await touchProject(tx, ctx, task.projectId, opts.at);
  return getTaskDto(tx, ctx, taskId);
}

export async function restoreTask(tx: Tx, ctx: Ctx, taskId: string, opts: ServiceOpts = {}): Promise<TaskDTO> {
  const task = await lockTask(tx, ctx, taskId);
  await assertCanEditTask(tx, ctx, task, opts);
  if (!task.deletedAt) return getTaskDto(tx, ctx, taskId);
  const at = opts.at ?? new Date();
  await tx.update(tasks).set({ deletedAt: null, updatedAt: at }).where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, taskId)));
  await tx.insert(taskEvents).values({
    workspaceId: ctx.workspaceId,
    projectId: task.projectId,
    taskId,
    kind: "restored",
    fromValue: null,
    toValue: task.status,
    actorUserId: ctx.userId,
    source: opts.source ?? "manual",
    occurredAt: at,
  });
  await logActivity(tx, ctx, { projectId: task.projectId, action: "task.restored", entityType: "task", entityId: taskId, details: { title: task.title }, at: opts.at });
  await touchProject(tx, ctx, task.projectId, opts.at);
  return getTaskDto(tx, ctx, taskId);
}

/* ---------------------------------------------------------------- assignees */

async function addAssigneeInternal(
  tx: Tx,
  ctx: Ctx,
  task: { id: string; projectId: string },
  who: { personId?: string; name?: string },
  opts: ServiceOpts,
): Promise<PersonDTO> {
  let person: PersonDTO;
  if (who.personId) {
    const [p] = await tx.select().from(people).where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.id, who.personId)));
    if (!p) throw notFound("Person");
    person = toPersonDTO(p);
  } else {
    person = await findOrCreatePersonByName(tx, ctx, who.name ?? "");
  }
  const at = opts.at ?? new Date();
  const inserted = await tx
    .insert(taskAssignees)
    .values({ workspaceId: ctx.workspaceId, taskId: task.id, personId: person.id, assignedAt: at })
    .onConflictDoNothing()
    .returning({ personId: taskAssignees.personId });
  if (inserted.length) {
    // Assigned-by (E8) follows the person who assigns, for changes made in Reckon only (imports keep it empty).
    if ((opts.source ?? "manual") === "manual") {
      const by = await actorPersonId(tx, ctx);
      if (by) await tx.update(tasks).set({ assignedByPersonId: by }).where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, task.id)));
    }
    await tx.insert(taskEvents).values({
      workspaceId: ctx.workspaceId,
      projectId: task.projectId,
      taskId: task.id,
      kind: "assignee_added",
      fromValue: null,
      toValue: { personId: person.id, displayName: person.displayName },
      actorUserId: ctx.userId,
      source: opts.source ?? "manual",
      occurredAt: at,
    });
    await logActivity(tx, ctx, {
      projectId: task.projectId,
      action: "task.assignee_added",
      entityType: "task",
      entityId: task.id,
      details: { personId: person.id, displayName: person.displayName },
      at: opts.at,
    });
  }
  return person;
}

/** Add by person id, or by name (an existing person with that name, else a new person). */
export async function addAssignee(
  tx: Tx,
  ctx: Ctx,
  input: { taskId: string; personId?: string; name?: string },
  opts: ServiceOpts = {},
): Promise<TaskDTO> {
  const task = await lockTask(tx, ctx, input.taskId);
  await assertCanEditTask(tx, ctx, task, opts);
  await addAssigneeInternal(tx, ctx, task, input, opts);
  await tx.update(tasks).set({ updatedAt: opts.at ?? new Date() }).where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, task.id)));
  return getTaskDto(tx, ctx, task.id);
}

export async function removeAssignee(tx: Tx, ctx: Ctx, input: { taskId: string; personId: string }, opts: ServiceOpts = {}): Promise<TaskDTO> {
  const task = await lockTask(tx, ctx, input.taskId);
  await assertCanEditTask(tx, ctx, task, opts);
  const [p] = await tx.select().from(people).where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.id, input.personId)));
  const removed = await tx
    .delete(taskAssignees)
    .where(and(eq(taskAssignees.workspaceId, ctx.workspaceId), eq(taskAssignees.taskId, task.id), eq(taskAssignees.personId, input.personId)))
    .returning({ personId: taskAssignees.personId });
  if (removed.length) {
    const at = opts.at ?? new Date();
    await tx.insert(taskEvents).values({
      workspaceId: ctx.workspaceId,
      projectId: task.projectId,
      taskId: task.id,
      kind: "assignee_removed",
      fromValue: { personId: input.personId, displayName: p?.displayName ?? null },
      toValue: null,
      actorUserId: ctx.userId,
      source: opts.source ?? "manual",
      occurredAt: at,
    });
    await logActivity(tx, ctx, {
      projectId: task.projectId,
      action: "task.assignee_removed",
      entityType: "task",
      entityId: task.id,
      details: { personId: input.personId, displayName: p?.displayName ?? null },
      at: opts.at,
    });
    await tx.update(tasks).set({ updatedAt: at }).where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, task.id)));
  }
  return getTaskDto(tx, ctx, task.id);
}

/* ------------------------------------------------------------- dependencies */

/** True if `from` already depends on `to`, directly or through a chain. */
async function dependsTransitively(tx: Tx, ctx: Ctx, from: string, to: string): Promise<boolean> {
  const rows = await tx.execute<{ found: number }>(sql`
    with recursive chain(id) as (
      select depends_on_task_id from task_dependencies
        where workspace_id = ${ctx.workspaceId} and task_id = ${from}::uuid
      union
      select d.depends_on_task_id from task_dependencies d join chain c on d.task_id = c.id
        where d.workspace_id = ${ctx.workspaceId}
    )
    select 1 as found from chain where id = ${to}::uuid limit 1`);
  return Array.from(rows).length > 0;
}

/** `taskId` depends on `dependsOnTaskId` (it cannot finish before). Cycles are rejected. */
export async function addDependency(tx: Tx, ctx: Ctx, input: { taskId: string; dependsOnTaskId: string }, opts: ServiceOpts = {}): Promise<TaskDTO> {
  if (input.taskId === input.dependsOnTaskId) throw invalid("A task cannot depend on itself.");
  const task = await lockTask(tx, ctx, input.taskId);
  await assertCanEditTask(tx, ctx, task, opts);
  const [other] = await tx
    .select({ id: tasks.id, projectId: tasks.projectId, deletedAt: tasks.deletedAt })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, input.dependsOnTaskId)));
  if (!other || other.deletedAt) throw notFound("The task it depends on");
  if (other.projectId !== task.projectId) throw invalid("Dependencies must stay inside one project.");
  // Adding task -> other closes a loop iff other already (transitively) depends on task.
  if (await dependsTransitively(tx, ctx, other.id, task.id)) {
    throw conflict("That dependency would create a loop: the other task already depends on this one.");
  }
  const inserted = await tx
    .insert(taskDependencies)
    .values({ workspaceId: ctx.workspaceId, taskId: task.id, dependsOnTaskId: other.id, createdAt: opts.at ?? new Date() })
    .onConflictDoNothing()
    .returning({ id: taskDependencies.taskId });
  if (inserted.length) {
    await logActivity(tx, ctx, {
      projectId: task.projectId,
      action: "task.dependency_added",
      entityType: "task",
      entityId: task.id,
      details: { dependsOnTaskId: other.id },
      at: opts.at,
    });
    await touchProject(tx, ctx, task.projectId, opts.at);
  }
  return getTaskDto(tx, ctx, task.id);
}

export async function removeDependency(tx: Tx, ctx: Ctx, input: { taskId: string; dependsOnTaskId: string }, opts: ServiceOpts = {}): Promise<TaskDTO> {
  const task = await lockTask(tx, ctx, input.taskId);
  await assertCanEditTask(tx, ctx, task, opts);
  const removed = await tx
    .delete(taskDependencies)
    .where(
      and(
        eq(taskDependencies.workspaceId, ctx.workspaceId),
        eq(taskDependencies.taskId, task.id),
        eq(taskDependencies.dependsOnTaskId, input.dependsOnTaskId),
      ),
    )
    .returning({ id: taskDependencies.taskId });
  if (removed.length) {
    await logActivity(tx, ctx, {
      projectId: task.projectId,
      action: "task.dependency_removed",
      entityType: "task",
      entityId: task.id,
      details: { dependsOnTaskId: input.dependsOnTaskId },
      at: opts.at,
    });
    await touchProject(tx, ctx, task.projectId, opts.at);
  }
  return getTaskDto(tx, ctx, task.id);
}
