import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  replayTasks,
  type CodeStats,
  type Difficulty,
  type ScoreInput,
  type TaskEvent,
  type TaskInput,
  type Weights,
} from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import {
  memberships,
  people,
  projectLeads,
  projects,
  statusUpdates,
  taskAssignees,
  taskEvents,
  tasks,
  workspaceHolidays,
  workspaces,
} from "../../db/schema";
import { resolveWorkspaceSettings, type WorkspaceSettings } from "../../db/workspace-settings";

/* ------------------------------------------------------------------ dates and periods */

export interface Period {
  /** Local dates, inclusive. */
  start: string;
  end: string;
}

const DAY_MS = 86_400_000;
const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function parts(d: Date, tz: string) {
  const o: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(d)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** The local calendar date of an instant in a time zone. */
export function localDate(d: Date, tz: string): string {
  const p = parts(d, tz);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The last millisecond of a local date, as an instant. */
export function endOfLocalDay(date: string, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d + 1, 0, 0, 0);
  // Offset of the zone at that instant: local wall time read as UTC minus the instant.
  const p = parts(new Date(guess), tz);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return new Date(guess - (wall - guess) - 1);
}

const MONTH_RE = /^(\d{4})-(\d{2})$/;

export function monthPeriod(month: string): Period {
  const m = MONTH_RE.exec(month);
  if (!m) throw new RangeError(`not a month: ${month}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) throw new RangeError(`not a month: ${month}`);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const p = String(mo).padStart(2, "0");
  return { start: `${m[1]}-${p}-01`, end: `${m[1]}-${p}-${String(last).padStart(2, "0")}` };
}

export const monthOf = (date: string) => date.slice(0, 7);

export function addMonths(month: string, k: number): string {
  const m = MONTH_RE.exec(month);
  if (!m) throw new RangeError(`not a month: ${month}`);
  const idx = Number(m[1]) * 12 + (Number(m[2]) - 1) + k;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

/** Is this period exactly one calendar month? Returns the month key. */
export function periodMonth(p: Period): string | null {
  const mp = monthPeriod(monthOf(p.start));
  return mp.start === p.start && mp.end === p.end ? monthOf(p.start) : null;
}

/** The period right before this one, of the same kind (previous month, or the same number of days). */
export function previousPeriod(p: Period): Period {
  const m = periodMonth(p);
  if (m) return monthPeriod(addMonths(m, -1));
  const s = Date.parse(`${p.start}T00:00:00Z`);
  const e = Date.parse(`${p.end}T00:00:00Z`);
  const days = Math.round((e - s) / DAY_MS) + 1;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { start: iso(s - days * DAY_MS), end: iso(s - DAY_MS) };
}

/** Frozen months wait this long after month end so quick-closed tasks can pass the 24 h stay-done rule. */
export const FREEZE_GRACE_MS = DAY_MS;

/** What "as of" means for a period: the local date and instant the state is read at. */
export function asOfFor(period: Period, now: Date, tz: string): { asOf: string; asOfAt: Date } {
  const today = localDate(now, tz);
  if (period.end >= today) return { asOf: today, asOfAt: now };
  const grace = new Date(endOfLocalDay(period.end, tz).getTime() + FREEZE_GRACE_MS);
  return { asOf: period.end, asOfAt: grace < now ? grace : now };
}

/* ------------------------------------------------------------------ loading */

export interface PersonRow {
  id: string;
  userId: string | null;
  displayName: string;
}

interface RawTask {
  id: string;
  projectId: string;
  parentId: string | null;
  milestoneId: string | null;
  title: string;
  status: string;
  size: "XS" | "S" | "M" | "L" | "XL" | null;
  estimatePoints: string | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  dueDate: string | null;
  /** MATH_SPEC 21.0 (category id, hours as numeric text, recurrence id); optional for callers built before them. */
  categoryId?: string | null;
  estimateHours?: string | null;
  recurrenceId?: string | null;
  /** MATH_SPEC 25.0 (Slice 13); optional for callers built before them. */
  difficulty?: Difficulty | null;
  difficultySource?: "ai" | "rule" | "lead" | null;
  aiLeverage?: "none" | "partial" | "heavy" | null;
  revisions?: number | null;
}

/** task_code_stats summed per project, task (null = no task key) and person, in engine units (MATH_SPEC 25.0). */
export interface CodeRow {
  projectId: string;
  taskId: string | null;
  personId: string;
  stats: Required<CodeStats>;
}

interface RawEvent {
  taskId: string;
  projectId: string;
  kind: string;
  from: unknown;
  to: unknown;
  actorUserId: string | null;
  at: Date;
}

export interface ScoreData {
  workspaceId: string;
  settings: WorkspaceSettings;
  holidays: string[];
  projects: { id: string; name: string; ownerUserId: string | null; status?: string; archivedAt?: Date | null }[];
  people: (PersonRow & { roleFamily?: string | null })[];
  roleByUser: Map<string, string>;
  tasks: RawTask[];
  assignees: Map<string, string[]>;
  events: RawEvent[];
  checkins: { projectId: string; authorUserId: string | null; at: Date }[];
  /** Slice 13: GitHub evidence (person-mapped rows only) and Phase 2 project leads. Absent = none. */
  code?: CodeRow[];
  projectLeads?: { projectId: string; userId: string }[];
}

const EVENT_KINDS = [
  "status_changed",
  "due_changed",
  "estimate_changed",
  "assignee_added",
  "assignee_removed",
  "blocked",
  "unblocked",
] as const;

/**
 * Everything scoring reads, in a fixed number of queries (never one per person or task).
 * Workspace-wide: the effort calibration and "typical cycle time" need every task of a project.
 */
export async function loadScoreData(tx: Tx, workspaceId: string): Promise<ScoreData> {
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const settings = resolveWorkspaceSettings(ws?.settings);
  const [holidayRows, projectRows, peopleRows, memberRows, taskRows, assigneeRows, eventRows, checkinRows, codeRows, leadRows] = await Promise.all([
    tx.select({ date: workspaceHolidays.date }).from(workspaceHolidays).where(eq(workspaceHolidays.workspaceId, workspaceId)),
    tx
      .select({ id: projects.id, name: projects.name, ownerUserId: projects.ownerUserId, status: projects.status, archivedAt: projects.archivedAt })
      .from(projects)
      .where(eq(projects.workspaceId, workspaceId)),
    tx.select({ id: people.id, userId: people.userId, displayName: people.displayName, roleFamily: people.roleFamily }).from(people).where(eq(people.workspaceId, workspaceId)).orderBy(asc(people.displayName), asc(people.id)),
    tx.select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(eq(memberships.workspaceId, workspaceId)),
    tx
      .select({
        id: tasks.id,
        projectId: tasks.projectId,
        parentId: tasks.parentId,
        milestoneId: tasks.milestoneId,
        title: tasks.title,
        status: tasks.status,
        size: tasks.size,
        estimatePoints: tasks.estimatePoints,
        createdAt: tasks.createdAt,
        startedAt: tasks.startedAt,
        completedAt: tasks.completedAt,
        dueDate: tasks.dueDate,
        categoryId: tasks.categoryId,
        estimateHours: tasks.estimateHours,
        recurrenceId: tasks.recurrenceId,
        difficulty: tasks.difficulty,
        difficultySource: tasks.difficultySource,
        aiLeverage: tasks.aiLeverage,
        revisions: tasks.revisions,
      })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), isNull(tasks.deletedAt))),
    tx.select({ taskId: taskAssignees.taskId, personId: taskAssignees.personId }).from(taskAssignees).where(eq(taskAssignees.workspaceId, workspaceId)),
    tx
      .select({
        taskId: taskEvents.taskId,
        projectId: taskEvents.projectId,
        kind: taskEvents.kind,
        from: taskEvents.fromValue,
        to: taskEvents.toValue,
        actorUserId: taskEvents.actorUserId,
        at: taskEvents.occurredAt,
      })
      .from(taskEvents)
      .where(and(eq(taskEvents.workspaceId, workspaceId), inArray(taskEvents.kind, [...EVENT_KINDS])))
      .orderBy(asc(taskEvents.occurredAt), asc(taskEvents.id)),
    tx
      .select({ projectId: statusUpdates.projectId, authorUserId: statusUpdates.authorUserId, at: statusUpdates.createdAt })
      .from(statusUpdates)
      .where(eq(statusUpdates.workspaceId, workspaceId)),
    // E3 stores hand-written additions/deletions and the generated-path lines apart; the engine wants generated_lines
    // inside additions + deletions (MATH_SPEC 25.0: hand lines = additions + deletions - generated_lines), so the
    // generated lines are added to `additions` here. Rows not mapped to a person are not anyone's evidence.
    tx.execute<{ project_id: string; task_id: string | null; person_id: string; a: number; d: number; g: number; f: number; c: number; p: number }>(sql`
      select project_id, task_id, person_id,
             sum(additions + generated_lines)::int as a, sum(deletions)::int as d, sum(generated_lines)::int as g,
             sum(files)::int as f, sum(commits)::int as c, sum(prs_merged)::int as p
      from task_code_stats
      where workspace_id = ${workspaceId} and person_id is not null
      group by project_id, task_id, person_id
      order by project_id, task_id nulls first, person_id`),
    tx.select({ projectId: projectLeads.projectId, userId: projectLeads.userId }).from(projectLeads).where(eq(projectLeads.workspaceId, workspaceId)),
  ]);
  const assignees = new Map<string, string[]>();
  for (const a of assigneeRows) {
    const l = assignees.get(a.taskId);
    if (l) l.push(a.personId);
    else assignees.set(a.taskId, [a.personId]);
  }
  return {
    workspaceId,
    settings,
    holidays: holidayRows.map((h) => h.date).sort(),
    projects: projectRows,
    people: peopleRows,
    roleByUser: new Map(memberRows.map((m) => [m.userId, m.role])),
    tasks: taskRows,
    assignees,
    events: eventRows,
    checkins: checkinRows,
    code: Array.from(codeRows).map((r) => ({
      projectId: r.project_id,
      taskId: r.task_id,
      personId: r.person_id,
      stats: { additions: r.a, deletions: r.d, generated_lines: r.g, files: r.f, commits: r.c, prs_merged: r.p },
    })),
    projectLeads: leadRows,
  };
}

/* ------------------------------------------------------------------ building the engine input */

export function engineWeights(s: WorkspaceSettings): Weights {
  const w = s.scoreWeights;
  return {
    delivery: w.delivery,
    reliability: w.reliability,
    estimate_accuracy: w.estimateAccuracy,
    quality: w.quality,
    collaboration: w.collaboration,
  };
}

export interface CollaborationCounts {
  reviews: number;
  blockersCleared: number;
  checkinsExpected: number;
  checkinsOnTime: number;
}

export interface ScoreInputMeta {
  asOf: string;
  asOfAt: string;
  taskTitle: Map<string, string>;
  projectName: Map<string, string>;
  /** Tasks that were ever moved out of done (as of the period). */
  reopened: Set<string>;
  /** Effective due date differs from the original because a lead moved it before it passed. */
  dueMovedByLead: Map<string, { from: string | null; to: string | null }>;
  /** Task id -> local date it was first started. */
  startedDate: Map<string, string | null>;
  collaboration: CollaborationCounts;
}

const hundredths = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};

function addDays(date: string, k: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + k * DAY_MS).toISOString().slice(0, 10);
}
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** One id space (MATH_SPEC 21.0): event actors and project owners are people, like assignees. */
export function personOfUser(data: ScoreData): (u: string | null) => string | null {
  const personByUser = new Map<string, string>();
  for (const p of data.people) if (p.userId) personByUser.set(p.userId, p.id);
  return (u) => (u ? (personByUser.get(u) ?? null) : null);
}

/** Workspace roles the engine treats as leads (MATH_SPEC 11: only a lead's due-date move counts). */
export const LEAD_ROLES = ["founder", "admin", "team_lead"];

/**
 * Every project's engine tasks and events, current state (pure; callers replay for past days). Tasks carry the
 * 21.0 and 25.0 fields only when set, so a task without them hashes as before. Event actors are people; a Phase 2
 * project lead acting on their own project gets actor role "team_lead" (the engine has no per-project lead list, and
 * its lead rule reads only `actor_role` and the project owner), so their baseline moves count for timeliness.
 * Code stats with a task key go on the task; those without one are the project's `code_unlinked` (26.1).
 */
export function engineProjects(data: ScoreData): {
  eventsByProject: Map<string, TaskEvent[]>;
  taskInputs: Map<string, TaskInput[]>;
  unlinkedCode: Map<string, Record<string, CodeStats>>;
} {
  const tz = data.settings.timezone;
  const personOf = personOfUser(data);
  const leads = new Set((data.projectLeads ?? []).map((l) => `${l.projectId}|${l.userId}`));
  const roleOf = (u: string | null, projectId: string) => {
    if (!u) return null;
    const role = data.roleByUser.get(u) ?? null;
    if (leads.has(`${projectId}|${u}`) && !(role && LEAD_ROLES.includes(role))) return "team_lead";
    return role;
  };
  const eventsByProject = new Map<string, TaskEvent[]>();
  for (const e of data.events) {
    const date = localDate(e.at, tz);
    let type: string | null = null;
    let from: unknown = e.from;
    let to: unknown = e.to;
    if (e.kind === "status_changed") type = "status";
    else if (e.kind === "due_changed") type = "due_date";
    else if (e.kind === "estimate_changed") {
      type = "estimate";
      from = hundredths(e.from);
      to = hundredths(e.to);
    } else if (e.kind === "assignee_added" || e.kind === "assignee_removed") {
      type = "assignee";
      from = e.kind === "assignee_removed" ? ((e.from as { personId?: string } | null)?.personId ?? null) : null;
      to = e.kind === "assignee_added" ? ((e.to as { personId?: string } | null)?.personId ?? null) : null;
    } else if (e.kind === "blocked" || e.kind === "unblocked") {
      // Start / end of a blocked interval: from = the previous reason, to = the new one (null when unblocked).
      type = e.kind;
      from = typeof e.from === "string" ? e.from : null;
      to = typeof e.to === "string" ? e.to : null;
    }
    if (!type) continue;
    const ev: TaskEvent = {
      task_id: e.taskId,
      type,
      from,
      to,
      at: e.at.toISOString(),
      date,
      actor_id: personOf(e.actorUserId),
      actor_role: roleOf(e.actorUserId, e.projectId),
    };
    const l = eventsByProject.get(e.projectId);
    if (l) l.push(ev);
    else eventsByProject.set(e.projectId, [ev]);
  }

  const taskCode = new Map<string, Record<string, CodeStats>>();
  const unlinkedCode = new Map<string, Record<string, CodeStats>>();
  for (const c of data.code ?? []) {
    const target = c.taskId ? taskCode : unlinkedCode;
    const key = c.taskId ?? c.projectId;
    const m = target.get(key) ?? {};
    m[c.personId] = { ...c.stats };
    target.set(key, m);
  }

  const taskInputs = new Map<string, TaskInput[]>();
  for (const t of data.tasks) {
    const done = t.status === "done" && t.completedAt;
    const code = taskCode.get(t.id);
    const ti: TaskInput = {
      id: t.id,
      parent_id: t.parentId,
      milestone_id: t.milestoneId,
      status: t.status,
      points_c: hundredths(t.estimatePoints),
      size: t.size,
      created_at: t.createdAt.toISOString(),
      created_date: localDate(t.createdAt, tz),
      started_at: t.startedAt ? t.startedAt.toISOString() : null,
      started_date: t.startedAt ? localDate(t.startedAt, tz) : null,
      completed_at: done ? (t.completedAt as Date).toISOString() : null,
      completed_date: done ? localDate(t.completedAt as Date, tz) : null,
      due_date: t.dueDate,
      assignees: data.assignees.get(t.id) ?? [],
      title: t.title,
      ...(t.categoryId ? { category: t.categoryId } : {}),
      ...(hundredths(t.estimateHours) !== null ? { estimate_hours_c: hundredths(t.estimateHours) } : {}),
      ...(t.recurrenceId ? { recurrence_id: t.recurrenceId } : {}),
      ...(t.difficulty ? { difficulty: t.difficulty, difficulty_source: t.difficultySource ?? null } : {}),
      ...(t.aiLeverage ? { ai_leverage: t.aiLeverage } : {}),
      ...(t.revisions !== null && t.revisions !== undefined ? { revisions: t.revisions } : {}),
      ...(code ? { code } : {}),
    };
    const l = taskInputs.get(t.projectId);
    if (l) l.push(ti);
    else taskInputs.set(t.projectId, [ti]);
  }
  return { eventsByProject, taskInputs, unlinkedCode };
}

/**
 * The `reckon.score.v1` input for one person and period, built from loaded data (pure).
 * Past periods are replayed to their last day, so a closed month always scores the same.
 */
export function buildScoreInput(
  data: ScoreData,
  personId: string,
  period: Period,
  now: Date,
): { input: ScoreInput; meta: ScoreInputMeta } {
  const tz = data.settings.timezone;
  const person = data.people.find((p) => p.id === personId);
  const { asOf, asOfAt } = asOfFor(period, now, tz);
  const replay = asOf < localDate(now, tz);
  const personOf = personOfUser(data);

  const { eventsByProject, taskInputs } = engineProjects(data);
  // Tasks ever moved out of done (to anything but cancelled) by the end of as_of.
  const reopened = new Set<string>();
  for (const evs of eventsByProject.values())
    for (const e of evs) if (e.type === "status" && e.date <= asOf && e.from === "done" && e.to !== "done" && e.to !== "cancelled") reopened.add(e.task_id);

  const taskTitle = new Map<string, string>();
  const startedDate = new Map<string, string | null>();
  const dueMovedByLead = new Map<string, { from: string | null; to: string | null }>();
  const inputProjects: ScoreInput["projects"] = [];
  const projectName = new Map<string, string>();
  for (const pj of data.projects) {
    let list = taskInputs.get(pj.id) ?? [];
    const evs = eventsByProject.get(pj.id) ?? [];
    if (!list.some((t) => (t.assignees ?? []).includes(personId))) {
      // Not assigned now; may have been assigned in the period: keep it if any assignee event names the person.
      if (!evs.some((e) => e.type === "assignee" && (e.to === personId || e.from === personId))) continue;
    }
    if (replay) list = replayTasks(list, evs, asOf);
    if (!list.some((t) => (t.assignees ?? []).includes(personId))) continue;
    inputProjects.push({ id: pj.id, owner_id: personOf(pj.ownerUserId), tasks: list, events: replay ? evs.filter((e) => e.date <= asOf) : evs });
    projectName.set(pj.id, pj.name);
    for (const t of list) {
      taskTitle.set(t.id, t.title ?? "Untitled");
      startedDate.set(t.id, t.started_date ?? null);
    }
  }

  // Lead moves of due dates, for the breakdown: first event's `from` vs. the effective date is decided by the engine;
  // here we only record the lead moves made before the date passed, to label them.
  const leadRoles = LEAD_ROLES;
  for (const pj of inputProjects) {
    const byTask = new Map<string, TaskEvent[]>();
    for (const e of pj.events ?? []) {
      if (e.type !== "due_date") continue;
      const l = byTask.get(e.task_id);
      if (l) l.push(e);
      else byTask.set(e.task_id, [e]);
    }
    for (const [tid, evs] of byTask) {
      evs.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
      let eff = (evs[0]?.from as string | null | undefined) ?? null;
      const original = eff;
      for (const e of evs) {
        const byLead = (e.actor_role && leadRoles.includes(e.actor_role)) || (pj.owner_id && e.actor_id === pj.owner_id);
        if (byLead && (eff === null || e.date <= eff)) eff = (e.to as string | null) ?? null;
      }
      if (eff !== original) dueMovedByLead.set(tid, { from: original, to: eff });
    }
  }

  const collaboration = collaborationCounts(data, person ?? null, period, asOf, inputProjects, now);

  const input: ScoreInput = {
    schema: "reckon.score.v1",
    person_id: personId,
    period: { start: period.start, end: period.end },
    as_of: asOf,
    as_of_at: asOfAt.toISOString(),
    calendar: { working_weekdays: data.settings.workingWeekdays, holidays: data.holidays },
    weights: engineWeights(data.settings),
    lead_roles: leadRoles,
    projects: inputProjects,
    collaboration: {
      reviews_for_others: collaboration.reviews,
      blockers_cleared_for_others: collaboration.blockersCleared,
      checkins_expected: collaboration.checkinsExpected,
      checkins_on_time: collaboration.checkinsOnTime,
    },
  };
  return {
    input,
    meta: { asOf, asOfAt: asOfAt.toISOString(), taskTitle, projectName, reopened, dueMovedByLead, startedDate, collaboration },
  };
}

/**
 * Collaboration counts (BRIEF 9.2):
 * - reviews: tasks this person moved from in_review to done, where they are not an assignee;
 * - blockers cleared: tasks not assigned to them where they removed the blocked reason;
 * - check-ins: for every project they have tasks in, the working span of the period is cut into windows
 *   of `staleDays` days (from their first start on that project); a window is met when they posted a
 *   check-in on the project inside it.
 */
function collaborationCounts(
  data: ScoreData,
  person: PersonRow | null,
  period: Period,
  asOf: string,
  inputProjects: ScoreInput["projects"],
  _now: Date,
): CollaborationCounts {
  const out: CollaborationCounts = { reviews: 0, blockersCleared: 0, checkinsExpected: 0, checkinsOnTime: 0 };
  if (!person?.userId) return out;
  const tz = data.settings.timezone;
  const end = period.end < asOf ? period.end : asOf;
  const inRange = (d: Date) => {
    const ld = localDate(d, tz);
    return ld >= period.start && ld <= end;
  };
  const reviewed = new Set<string>();
  const cleared = new Set<string>();
  for (const e of data.events) {
    if (e.actorUserId !== person.userId || !inRange(e.at)) continue;
    if ((data.assignees.get(e.taskId) ?? []).includes(person.id)) continue;
    if (e.kind === "status_changed" && e.from === "in_review" && e.to === "done") reviewed.add(e.taskId);
    else if (e.kind === "unblocked") cleared.add(e.taskId);
  }
  out.reviews = reviewed.size;
  out.blockersCleared = cleared.size;

  const stale = Math.max(1, data.settings.staleDays);
  for (const pj of inputProjects) {
    const mine = pj.tasks.filter((t) => (t.assignees ?? []).includes(person.id) && !t.parent_id && t.status !== "cancelled");
    const starts = mine.map((t) => t.started_date).filter((d): d is string => !!d);
    let spanStart = starts.length ? starts.reduce((a, b) => (a < b ? a : b)) : period.start;
    if (spanStart < period.start) spanStart = period.start;
    if (end < spanStart) continue;
    const windows = Math.floor((dayDiff(spanStart, end) + 1) / stale);
    if (windows <= 0) continue;
    const mineCheckins = data.checkins
      .filter((c) => c.projectId === pj.id && c.authorUserId === person.userId)
      .map((c) => localDate(c.at, tz));
    for (let k = 0; k < windows; k++) {
      const ws = addDays(spanStart, k * stale);
      const we = addDays(ws, stale - 1);
      out.checkinsExpected++;
      if (mineCheckins.some((d) => d >= ws && d <= we)) out.checkinsOnTime++;
    }
  }
  return out;
}
