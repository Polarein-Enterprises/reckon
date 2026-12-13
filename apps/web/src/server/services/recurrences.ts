import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { Calendar, dayNum, isoDate } from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { milestones, taskAssignees, taskRecurrences, tasks, workspaceHolidays, workspaces } from "../../db/schema";
import { resolveWorkspaceSettings } from "../../db/workspace-settings";
import { notFound } from "../result";
import { logActivity, touchProject } from "./activity";
import { localDate, safeTimeZone } from "./metrics-input";
import { assertCanEditTask, insertTaskBatch } from "./tasks";
import type { Ctx, ServiceOpts } from "./types";

/**
 * Recurring tasks (MATH_SPEC §21: occurrences of one series share a `recurrence_id`).
 *
 * A series holds a rule (every N weeks, every N months on the anchor's day, or every N working
 * days on the workspace calendar), an anchor date and `next_due`, the due date of the next
 * occurrence to create. An occurrence is created:
 * - when the open occurrence is completed and no other occurrence of the series is open, or
 * - by the daily job, once the latest occurrence's due date has arrived (work for the next period
 *   appears even if the last one is still open).
 * A due date already in the past is skipped forward to the first one on or after today, so a
 * series that was idle for a while does not produce a backlog of overdue copies. Stopping a
 * series sets `active = false`; series are never deleted, so analysis keeps the grouping.
 * The new occurrence copies the latest occurrence: title, description, priority, size, points,
 * hours, category, assignees, and the milestone unless that is done or cancelled.
 */

export const RECURRENCE_RULES = ["weekly", "monthly", "working_days"] as const;
export type RecurrenceRule = (typeof RECURRENCE_RULES)[number];

export const setTaskRecurrenceInput = z.object({
  taskId: z.string().uuid(),
  /** null stops the series this task belongs to. */
  rule: z.enum(RECURRENCE_RULES).nullable(),
  everyN: z.number().int().min(1).max(365).default(1),
});
export type SetTaskRecurrenceInput = z.input<typeof setTaskRecurrenceInput>;

export interface RecurrenceDTO {
  id: string;
  projectId: string;
  rule: RecurrenceRule;
  everyN: number;
  anchorDate: string;
  /** Due date of the next occurrence to be created. */
  nextDue: string;
  active: boolean;
  /** Plain description, e.g. "Every 2 weeks". */
  label: string;
}

type SeriesRow = typeof taskRecurrences.$inferSelect;

export function recurrenceLabel(rule: RecurrenceRule, n: number): string {
  if (rule === "weekly") return n === 1 ? "Every week" : `Every ${n} weeks`;
  if (rule === "monthly") return n === 1 ? "Every month" : `Every ${n} months`;
  return n === 1 ? "Every working day" : `Every ${n} working days`;
}

const toDTO = (r: SeriesRow): RecurrenceDTO => ({
  id: r.id,
  projectId: r.projectId,
  rule: r.rule,
  everyN: r.everyN,
  anchorDate: r.anchorDate,
  nextDue: r.nextDue,
  active: r.active,
  label: recurrenceLabel(r.rule, r.everyN),
});

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based

/**
 * The due date one period after `date`. Monthly keeps the anchor's day of month, clamped to the
 * month's length (31 Jan -> 28 Feb -> 31 Mar).
 */
export function nextDueDate(date: string, rule: RecurrenceRule, everyN: number, anchorDate: string, cal: Calendar): string {
  if (rule === "weekly") return isoDate(dayNum(date) + 7 * everyN);
  if (rule === "working_days") return isoDate(cal.add(dayNum(date), everyN));
  const [y, m] = date.split("-").map(Number) as [number, number];
  const anchorDay = Number(anchorDate.slice(8, 10));
  const idx = y * 12 + (m - 1) + everyN;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  const d = Math.min(anchorDay, daysInMonth(ny, nm));
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** First due date on or after `today`, starting from `due` (which is returned when not past). */
export function skipMissed(due: string, today: string, s: Pick<SeriesRow, "rule" | "everyN" | "anchorDate">, cal: Calendar): string {
  let d = due;
  for (let guard = 0; d < today && guard < 10000; guard++) d = nextDueDate(d, s.rule, s.everyN, s.anchorDate, cal);
  return d;
}

async function workspaceClock(tx: Tx, workspaceId: string, at: Date): Promise<{ today: string; cal: Calendar }> {
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const settings = resolveWorkspaceSettings(ws?.settings ?? {});
  const hol = await tx.select({ date: workspaceHolidays.date }).from(workspaceHolidays).where(eq(workspaceHolidays.workspaceId, workspaceId));
  return {
    today: localDate(at, safeTimeZone(settings.timezone)),
    cal: new Calendar({ working_weekdays: settings.workingWeekdays, holidays: hol.map((h) => h.date) }),
  };
}

export async function getTaskRecurrence(tx: Tx, ctx: Ctx, recurrenceId: string): Promise<RecurrenceDTO> {
  const [r] = await tx
    .select()
    .from(taskRecurrences)
    .where(and(eq(taskRecurrences.workspaceId, ctx.workspaceId), eq(taskRecurrences.id, recurrenceId)));
  if (!r) throw notFound("Recurrence");
  return toDTO(r);
}

/**
 * Makes a task recur (editors: `task.edit`). The task becomes the first occurrence of a new
 * series, or, when it already belongs to one, that series takes the new rule. The anchor is the
 * task's due date, else today. `rule: null` stops the series (its tasks keep their id).
 */
export async function setTaskRecurrence(tx: Tx, ctx: Ctx, raw: SetTaskRecurrenceInput, opts: ServiceOpts = {}): Promise<RecurrenceDTO | null> {
  const input = setTaskRecurrenceInput.parse(raw);
  const [task] = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, input.taskId), isNull(tasks.deletedAt)))
    .for("update");
  if (!task) throw notFound("Task");
  await assertCanEditTask(tx, ctx, task, opts);
  const at = opts.at ?? new Date();

  if (input.rule === null) {
    if (!task.recurrenceId) return null;
    const [r] = await tx
      .update(taskRecurrences)
      .set({ active: false, updatedAt: at })
      .where(and(eq(taskRecurrences.workspaceId, ctx.workspaceId), eq(taskRecurrences.id, task.recurrenceId)))
      .returning();
    await logActivity(tx, ctx, {
      projectId: task.projectId,
      action: "task.recurrence_stopped",
      entityType: "task",
      entityId: task.id,
      details: { title: task.title },
      at: opts.at,
    });
    return r ? toDTO(r) : null;
  }

  const { today, cal } = await workspaceClock(tx, ctx.workspaceId, at);
  const anchorDate = task.dueDate ?? today;
  const shape = { rule: input.rule, everyN: input.everyN, anchorDate };
  const nextDue = skipMissed(nextDueDate(anchorDate, input.rule, input.everyN, anchorDate, cal), today, shape, cal);
  let row: SeriesRow | undefined;
  if (task.recurrenceId) {
    [row] = await tx
      .update(taskRecurrences)
      .set({ ...shape, nextDue, active: true, updatedAt: at })
      .where(and(eq(taskRecurrences.workspaceId, ctx.workspaceId), eq(taskRecurrences.id, task.recurrenceId)))
      .returning();
  }
  if (!row) {
    const [created] = await tx
      .insert(taskRecurrences)
      .values({ workspaceId: ctx.workspaceId, projectId: task.projectId, ...shape, nextDue, createdByUserId: ctx.userId, createdAt: at, updatedAt: at })
      .returning();
    if (!created) throw new Error("task_recurrences insert returned no row");
    row = created;
    await tx
      .update(tasks)
      .set({ recurrenceId: row.id, updatedAt: at })
      .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, task.id)));
  }
  await logActivity(tx, ctx, {
    projectId: task.projectId,
    action: "task.recurrence_set",
    entityType: "task",
    entityId: task.id,
    details: { title: task.title, rule: input.rule, everyN: input.everyN },
    at: opts.at,
  });
  return toDTO(row);
}

const OPEN = sql`${tasks.status} not in ('done', 'cancelled') and ${tasks.deletedAt} is null`;

/**
 * Creates the occurrence due at the series' `next_due` (skipped forward past missed periods) and
 * advances `next_due`. Locks the series row, so two callers cannot create the same occurrence.
 * Returns the new task id, or null when the series is stopped or has nothing to copy.
 */
async function createOccurrence(tx: Tx, ctx: Ctx, seriesId: string, clock: { today: string; cal: Calendar }, at: Date): Promise<string | null> {
  const [s] = await tx
    .select()
    .from(taskRecurrences)
    .where(and(eq(taskRecurrences.workspaceId, ctx.workspaceId), eq(taskRecurrences.id, seriesId)))
    .for("update");
  if (!s || !s.active) return null;
  const [tpl] = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.recurrenceId, s.id)))
    .orderBy(sql`${tasks.deletedAt} is not null`, desc(tasks.createdAt), desc(tasks.id))
    .limit(1);
  if (!tpl) return null;

  let milestoneId = tpl.milestoneId;
  if (milestoneId) {
    const [m] = await tx
      .select({ status: milestones.status })
      .from(milestones)
      .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.id, milestoneId)));
    if (!m || m.status === "done" || m.status === "cancelled") milestoneId = null;
  }
  const due = skipMissed(s.nextDue, clock.today, s, clock.cal);
  const id = randomUUID();
  await insertTaskBatch(
    tx,
    ctx,
    tpl.projectId,
    [
      {
        id,
        recurrenceId: s.id,
        draft: {
          title: tpl.title,
          description: tpl.description,
          status: "todo",
          priority: tpl.priority,
          size: tpl.size,
          estimatePoints: tpl.estimatePoints == null ? null : Number(tpl.estimatePoints),
          estimateHours: tpl.estimateHours == null ? null : Number(tpl.estimateHours),
          categoryId: tpl.categoryId,
          milestoneId,
          parentId: tpl.parentId,
          startDate: null,
          dueDate: due,
          blockedReason: null,
        },
      },
    ],
    { at, source: "system" },
  );
  const who = await tx
    .select({ personId: taskAssignees.personId })
    .from(taskAssignees)
    .where(and(eq(taskAssignees.workspaceId, ctx.workspaceId), eq(taskAssignees.taskId, tpl.id)));
  if (who.length) {
    await tx.insert(taskAssignees).values(who.map((w) => ({ workspaceId: ctx.workspaceId, taskId: id, personId: w.personId, assignedAt: at })));
  }
  await tx
    .update(taskRecurrences)
    .set({ nextDue: nextDueDate(due, s.rule, s.everyN, s.anchorDate, clock.cal), updatedAt: at })
    .where(and(eq(taskRecurrences.workspaceId, ctx.workspaceId), eq(taskRecurrences.id, s.id)));
  await logActivity(tx, ctx, {
    projectId: tpl.projectId,
    action: "task.recurred",
    entityType: "task",
    entityId: id,
    details: { title: tpl.title, dueDate: due, recurrenceId: s.id },
    at,
  });
  await touchProject(tx, ctx, tpl.projectId, at);
  return id;
}

/**
 * Completion hook (task service): for each series whose occurrence was just completed, create
 * the next occurrence unless another one is still open.
 */
export async function onOccurrencesDone(tx: Tx, ctx: Ctx, seriesIds: readonly string[], at: Date): Promise<string[]> {
  const ids = [...new Set(seriesIds)];
  if (ids.length === 0) return [];
  const open = await tx
    .selectDistinct({ id: tasks.recurrenceId })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), inArray(tasks.recurrenceId, ids), OPEN));
  const busy = new Set(open.map((o) => o.id));
  const clock = await workspaceClock(tx, ctx.workspaceId, at);
  const out: string[] = [];
  for (const id of ids) {
    if (busy.has(id)) continue;
    const made = await createOccurrence(tx, ctx, id, clock, at);
    if (made) out.push(made);
  }
  return out;
}

/**
 * Daily job (called from `snapshots.daily` at local midnight): for each active series whose
 * latest occurrence is due today or earlier, create the next occurrence. Runs with no acting
 * user: the new task and its events have no actor and source "system".
 */
export async function runRecurrences(tx: Tx, workspaceId: string, now: Date = new Date()): Promise<number> {
  // The service functions take a Ctx for its workspace id; nothing on this path checks the role
  // and a null user is written as "no actor" (all actor columns are nullable).
  const ctx = { workspaceId, userId: null as unknown as string, role: "member" } satisfies Ctx;
  const clock = await workspaceClock(tx, workspaceId, now);
  const due = await tx
    .select({ id: taskRecurrences.id })
    .from(taskRecurrences)
    .where(
      and(
        eq(taskRecurrences.workspaceId, workspaceId),
        eq(taskRecurrences.active, true),
        // An occurrence with no due date counts as due on the series anchor.
        sql`coalesce((select max(t.due_date) from tasks t where t.workspace_id = task_recurrences.workspace_id and t.recurrence_id = task_recurrences.id and t.deleted_at is null), task_recurrences.anchor_date) <= ${clock.today}::date`,
      ),
    );
  let made = 0;
  for (const s of due) if (await createOccurrence(tx, ctx, s.id, clock, now)) made++;
  return made;
}
