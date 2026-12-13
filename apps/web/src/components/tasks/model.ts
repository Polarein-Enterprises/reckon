import type { MilestoneDTO, PersonDTO, TaskDTO, TaskStatus } from "@/server/services/dto";
import { todayIso } from "@/components/projects/format";

export type { MilestoneDTO, PersonDTO, TaskDTO, TaskStatus };

export const STATUSES: readonly TaskStatus[] = ["backlog", "todo", "in_progress", "in_review", "done", "cancelled"];

export const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};

/** Keys 1–6 on a focused task row set the status, in board order. */
export const STATUS_KEY: Record<TaskStatus, string> = {
  backlog: "1",
  todo: "2",
  in_progress: "3",
  in_review: "4",
  done: "5",
  cancelled: "6",
};
export const STATUS_BY_KEY: Partial<Record<string, TaskStatus>> = Object.fromEntries(
  STATUSES.map((s) => [STATUS_KEY[s], s]),
) as Record<string, TaskStatus>;

export const SIZES = ["XS", "S", "M", "L", "XL"] as const;
export type Size = (typeof SIZES)[number];

export const isOpen = (t: Pick<TaskDTO, "status">) => t.status !== "done" && t.status !== "cancelled";
export const isBlocked = (t: Pick<TaskDTO, "status" | "blockedReason">) => isOpen(t) && !!t.blockedReason;
export const isOverdue = (t: Pick<TaskDTO, "status" | "dueDate">, today = todayIso()) => isOpen(t) && !!t.dueDate && t.dueDate < today;
export const isUnestimated = (t: Pick<TaskDTO, "status" | "estimatePoints">) => t.status !== "cancelled" && t.estimatePoints == null;

export function sortTasks(tasks: readonly TaskDTO[]): TaskDTO[] {
  return [...tasks].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/* ---------------------------------------------------------------- optimistic ops */

export type TaskOp =
  | { kind: "patch"; ids: readonly string[]; patch: Partial<TaskDTO> }
  | { kind: "add"; tasks: readonly TaskDTO[] }
  | { kind: "remove"; ids: readonly string[] }
  /** New order for the listed tasks (they take the listed tasks' sorted positions), plus an optional patch. */
  | { kind: "reorder"; ids: readonly string[]; patch?: Partial<TaskDTO> };

export function applyTaskOp(tasks: TaskDTO[], op: TaskOp): TaskDTO[] {
  switch (op.kind) {
    case "patch": {
      const ids = new Set(op.ids);
      return tasks.map((t) => (ids.has(t.id) ? { ...t, ...op.patch } : t));
    }
    case "add": {
      const known = new Set(tasks.map((t) => t.id));
      return [...tasks, ...op.tasks.filter((t) => !known.has(t.id))];
    }
    case "remove": {
      const ids = new Set(op.ids);
      return tasks.filter((t) => !ids.has(t.id));
    }
    case "reorder": {
      const index = new Map(op.ids.map((id, i) => [id, i]));
      const slots = tasks
        .filter((t) => index.has(t.id))
        .map((t) => t.position)
        .sort((a, b) => a - b);
      const distinct = new Set(slots).size === slots.length;
      const positions = distinct ? slots : slots.map((_, i) => (slots[0] ?? 0) + i);
      return tasks.map((t) => {
        const i = index.get(t.id);
        if (i === undefined) return t;
        return { ...t, ...op.patch, position: positions[i] ?? t.position };
      });
    }
  }
}

/** A task that exists only on this device until the server answers. */
export function draftTask(projectId: string, fields: Partial<TaskDTO> & { title: string }, position: number): TaskDTO {
  const now = new Date().toISOString();
  return {
    id: `temp-${Math.random().toString(36).slice(2)}`,
    projectId,
    milestoneId: null,
    parentId: null,
    description: null,
    status: "todo",
    priority: "none",
    size: null,
    estimatePoints: null,
    estimateHours: null,
    categoryId: null,
    recurrenceId: null,
    position,
    startDate: null,
    dueDate: null,
    startedAt: null,
    completedAt: null,
    blockedReason: null,
    reopenCount: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    assignees: [],
    dependsOn: [],
    number: 0,
    key: "",
    reviewerPersonId: null,
    assignedByPersonId: null,
    revisions: null,
    reworkConfirmed: false,
    reworkReason: null,
    deliveryPhase: null,
    module: null,
    featureId: null,
    outputUrl: null,
    sourceUrl: null,
    origin: null,
    uatCriteria: null,
    evidenceNotes: null,
    sprint: null,
    progressPct: null,
    priorityCode: null,
    reviewBounces: 0,
    missing: [],
    code: null,
    ...fields,
  };
}

export const isTemp = (id: string) => id.startsWith("temp-");

/* ---------------------------------------------------------------- filters and groups */

export type GroupBy = "milestone" | "status" | "assignee" | "none";

export interface TaskFilters {
  status: "all" | "open" | TaskStatus;
  /** "all", "unassigned" or a person id. */
  assignee: string;
  unestimated: boolean;
  overdue: boolean;
}

export const NO_FILTERS: TaskFilters = { status: "all", assignee: "all", unestimated: false, overdue: false };

export function filtersActive(f: TaskFilters): boolean {
  return f.status !== "all" || f.assignee !== "all" || f.unestimated || f.overdue;
}

export function matchesFilters(t: TaskDTO, f: TaskFilters, today = todayIso()): boolean {
  if (f.status === "open" && !isOpen(t)) return false;
  if (f.status !== "all" && f.status !== "open" && t.status !== f.status) return false;
  if (f.assignee === "unassigned" && t.assignees.length > 0) return false;
  if (f.assignee !== "all" && f.assignee !== "unassigned" && !t.assignees.some((a) => a.id === f.assignee)) return false;
  if (f.unestimated && !isUnestimated(t)) return false;
  if (f.overdue && !isOverdue(t, today)) return false;
  return true;
}

/** Defaults a task created in this group takes. */
export interface GroupDefaults {
  milestoneId?: string | null;
  status?: TaskStatus;
  assigneeId?: string;
}

export interface TaskGroup {
  key: string;
  label: string;
  /** Extra text after the label, e.g. the milestone due date. */
  detail?: string;
  /** Top-level rows; each carries its visible subtasks. */
  rows: { task: TaskDTO; subtasks: TaskDTO[] }[];
  count: number;
  /** Null for the pinned "Blocked" group, where nothing is created. */
  defaults: GroupDefaults | null;
}

interface GroupInput {
  tasks: readonly TaskDTO[];
  milestones: readonly MilestoneDTO[];
  people: readonly PersonDTO[];
  groupBy: GroupBy;
  filters: TaskFilters;
  formatDue: (iso: string) => string;
}

/**
 * Builds the list view: open blocked tasks pinned in their own group first, then the groups.
 * Subtasks sit under their parent when the parent is shown; otherwise they stand on their own.
 */
export function groupTasks({ tasks, milestones, people, groupBy, filters, formatDue }: GroupInput): TaskGroup[] {
  const today = todayIso();
  const sorted = sortTasks(tasks);
  const visible = sorted.filter((t) => matchesFilters(t, filters, today));
  const visibleIds = new Set(visible.map((t) => t.id));
  const childrenOf = new Map<string, TaskDTO[]>();
  for (const t of visible) {
    if (t.parentId && visibleIds.has(t.parentId)) childrenOf.set(t.parentId, [...(childrenOf.get(t.parentId) ?? []), t]);
  }
  const tops = visible.filter((t) => !t.parentId || !visibleIds.has(t.parentId));
  const row = (task: TaskDTO) => ({ task, subtasks: childrenOf.get(task.id) ?? [] });
  const countOf = (rows: TaskGroup["rows"]) => rows.reduce((n, r) => n + 1 + r.subtasks.length, 0);

  const blockedTops = tops.filter((t) => isBlocked(t));
  const rest = tops.filter((t) => !isBlocked(t));
  const groups: TaskGroup[] = [];
  if (blockedTops.length) {
    const rows = blockedTops.map(row);
    groups.push({ key: "blocked", label: "Blocked", rows, count: countOf(rows), defaults: null });
  }
  const showEmpty = !filtersActive(filters);

  const push = (key: string, label: string, items: TaskDTO[], defaults: GroupDefaults, detail?: string, keepEmpty = showEmpty) => {
    if (!items.length && !keepEmpty) return;
    const rows = items.map(row);
    groups.push({ key, label, detail, rows, count: countOf(rows), defaults });
  };

  switch (groupBy) {
    case "milestone": {
      const msIds = new Set(milestones.map((m) => m.id));
      for (const m of milestones) {
        push(`ms:${m.id}`, m.name, rest.filter((t) => t.milestoneId === m.id), { milestoneId: m.id }, m.dueDate ? `Due ${formatDue(m.dueDate)}` : undefined);
      }
      push("ms:none", milestones.length ? "No milestone" : "Tasks", rest.filter((t) => !t.milestoneId || !msIds.has(t.milestoneId)), { milestoneId: null }, undefined, true);
      break;
    }
    case "status": {
      for (const s of STATUSES) {
        push(`st:${s}`, STATUS_LABEL[s], rest.filter((t) => t.status === s), { status: s }, undefined, showEmpty && s !== "cancelled");
      }
      break;
    }
    case "assignee": {
      const order = new Map(people.map((p, i) => [p.id, i]));
      const used = new Map<string, PersonDTO>();
      for (const t of rest) if (t.assignees[0]) used.set(t.assignees[0].id, t.assignees[0]);
      const ppl = [...used.values()].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0) || a.displayName.localeCompare(b.displayName));
      for (const p of ppl) push(`as:${p.id}`, p.displayName, rest.filter((t) => t.assignees[0]?.id === p.id), { assigneeId: p.id });
      push("as:none", "Unassigned", rest.filter((t) => t.assignees.length === 0), {}, undefined, true);
      break;
    }
    case "none": {
      push("all", "All tasks", rest, {}, undefined, true);
      break;
    }
  }
  return groups;
}

/** "2/5" for a parent with subtasks; counts cancelled subtasks out. */
export function subtaskRatio(all: readonly TaskDTO[], parentId: string): { done: number; total: number } | null {
  const kids = all.filter((t) => t.parentId === parentId && t.status !== "cancelled");
  if (!kids.length) return null;
  return { done: kids.filter((t) => t.status === "done").length, total: kids.length };
}

/** Who is looking at the tasks: their user id and whether they lead the project (founders, admins, owner, leads). */
export interface TaskViewer {
  userId: string | null;
  isLead: boolean;
}

/** OWN1: leads edit every task; others only tasks they created or are assigned to. The server checks again. */
export function canEditTask(t: TaskDTO, v: TaskViewer): boolean {
  if (v.isLead) return true;
  return !!v.userId && (t.createdByUserId === v.userId || t.assignees.some((a) => a.userId === v.userId));
}

/** The rework count, confirmation and reason: a lead, or the task's reviewer when not also an assignee. */
export function canSetRework(t: TaskDTO, v: TaskViewer, people: readonly PersonDTO[]): boolean {
  if (v.isLead) return true;
  if (!v.userId || t.assignees.some((a) => a.userId === v.userId)) return false;
  return !!t.reviewerPersonId && people.some((p) => p.id === t.reviewerPersonId && p.userId === v.userId);
}
