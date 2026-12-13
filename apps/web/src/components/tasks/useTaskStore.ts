"use client";

import { startTransition, useCallback, useEffect, useMemo, useOptimistic, useRef } from "react";
import { useToast } from "@/components/ui/Toast";
import { parseTaskList } from "@/server/services/paste-list";
import type { Result } from "@/server/result";
import {
  addAssignee,
  createTask,
  createTasksFromText,
  deleteTask,
  removeAssignee,
  reorderTasks,
  restoreTask,
  setTaskStatus,
  updateTask,
} from "@/server/actions/tasks";
import { applyTaskOp, canEditTask, canSetRework, draftTask, isTemp, STATUS_LABEL, type GroupDefaults, type PersonDTO, type TaskDTO, type TaskOp, type TaskStatus, type TaskViewer } from "./model";

const UNDO_MS = 8000;

/** Short quoted title for toasts. */
export function quote(title: string): string {
  const t = title.length > 48 ? `${title.slice(0, 47)}…` : title;
  return `“${t}”`;
}

/**
 * Fields the list and the task detail edit. Points are numbers here; the DTO keeps exact decimal strings.
 * `baselineReason` goes with a move of a planned start / end that was already set (leads only, server-checked).
 */
type PlainKey =
  | "title" | "description" | "priority" | "size" | "dueDate" | "startDate" | "blockedReason" | "milestoneId" | "parentId"
  | "reviewerPersonId" | "revisions" | "reworkConfirmed" | "reworkReason" | "deliveryPhase" | "module" | "featureId"
  | "outputUrl" | "sourceUrl" | "origin" | "uatCriteria" | "evidenceNotes" | "sprint" | "progressPct";
export type TaskPatch = Partial<Pick<TaskDTO, PlainKey>> & { estimatePoints?: number | null; baselineReason?: string };

function toDtoPatch(p: TaskPatch): Partial<TaskDTO> {
  const { estimatePoints, baselineReason: _reason, ...rest } = p;
  const out: Partial<TaskDTO> = { ...rest };
  if (estimatePoints !== undefined) out.estimatePoints = estimatePoints == null ? null : String(estimatePoints);
  if (p.priority !== undefined) out.priorityCode = PRIORITY_CODE[p.priority];
  return out;
}

const PRIORITY_CODE: Record<TaskDTO["priority"], TaskDTO["priorityCode"]> = { urgent: "P0", high: "P1", medium: "P2", low: "P2", none: null };

function inverse(task: TaskDTO, p: TaskPatch): TaskPatch {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(p) as (keyof TaskPatch)[]) {
    if (k === "baselineReason") continue;
    if (k === "estimatePoints") out.estimatePoints = task.estimatePoints == null ? null : Number(task.estimatePoints);
    else out[k] = task[k];
  }
  if (p.baselineReason) out.baselineReason = `Undo: ${p.baselineReason}`.slice(0, 500);
  return out as TaskPatch;
}

function statusPatch(status: TaskStatus, task: TaskDTO): Partial<TaskDTO> {
  const now = new Date().toISOString();
  return {
    status,
    completedAt: status === "done" ? now : null,
    startedAt: task.startedAt ?? (status === "in_progress" || status === "in_review" || status === "done" ? now : null),
  };
}

const OFFLINE: Result<never> = {
  ok: false,
  error: { code: "internal", message: "The server didn’t answer. Check your connection and try again." },
};

export interface TaskStore {
  tasks: TaskDTO[];
  /** Whether the viewer may edit this task (OWN1); read-only rows and sheets otherwise. Board reorder stays open. */
  canEdit: (task: TaskDTO) => boolean;
  /** Rework count, confirmation and reason: a lead, or the task's reviewer who is not an assignee. */
  canSetRework: (task: TaskDTO) => boolean;
  setStatus: (task: TaskDTO, status: TaskStatus) => void;
  update: (task: TaskDTO, patch: TaskPatch, message: string) => void;
  create: (title: string, defaults: GroupDefaults & { parentId?: string | null }) => void;
  createMany: (text: string, defaults: GroupDefaults) => void;
  remove: (task: TaskDTO) => void;
  assign: (task: TaskDTO, who: { person?: PersonDTO; name?: string }) => void;
  unassign: (task: TaskDTO, person: PersonDTO) => void;
  /** Board drop: `orderedIds` is the target column top to bottom, with the task in it. */
  moveOnBoard: (task: TaskDTO, status: TaskStatus, orderedIds: string[]) => void;
}

/**
 * Optimistic task state for one project (ARCHITECTURE §5). Each mutation applies its change on
 * the current frame, calls one Server Action, and either shows an undo toast (the undo calls the
 * inverse action) or an error toast; on error the optimistic change falls away by itself when the
 * transition ends. Fresh server data arrives with the action's response (updateTag re-renders).
 */
export function useTaskStore(projectId: string, serverTasks: TaskDTO[], people: readonly PersonDTO[], viewer: TaskViewer): TaskStore {
  const [tasks, apply] = useOptimistic(serverTasks, applyTaskOp);
  const toast = useToast();

  const run = useCallback(
    <T,>(ops: TaskOp[], call: () => Promise<Result<T>>, onOk: (data: T) => void, failure: string) => {
      startTransition(async () => {
        ops.forEach((op) => apply(op));
        let r: Result<T>;
        try {
          r = await call();
        } catch {
          r = OFFLINE;
        }
        if (r.ok) onOk(r.data);
        else toast.show({ tone: "error", message: `${failure} ${r.error.message}`, duration: UNDO_MS });
      });
    },
    [apply, toast],
  );

  const undoToast = useCallback(
    (message: string, undo: () => void) => toast.show({ message, duration: UNDO_MS, action: { label: "Undo", onAction: undo } }),
    [toast],
  );

  const setStatusInner = useCallback(
    function go(task: TaskDTO, status: TaskStatus, undoable: boolean) {
      if (task.status === status || isTemp(task.id)) return;
      const prev = task.status;
      run(
        [{ kind: "patch", ids: [task.id], patch: statusPatch(status, task) }],
        () => setTaskStatus({ taskId: task.id, status }),
        (d) => {
          if (!undoable) {
            toast.show({ message: `${quote(task.title)} moved back to ${STATUS_LABEL[status]}` });
            return;
          }
          undoToast(`${quote(task.title)} moved to ${STATUS_LABEL[status]}`, () => go(d.task, prev, false));
        },
        `Couldn’t move ${quote(task.title)} to ${STATUS_LABEL[status]}.`,
      );
    },
    [run, toast, undoToast],
  );

  const updateInner = useCallback(
    function go(task: TaskDTO, patch: TaskPatch, message: string, undoable: boolean) {
      if (isTemp(task.id)) return;
      const back = inverse(task, patch);
      run(
        [{ kind: "patch", ids: [task.id], patch: toDtoPatch(patch) }],
        () => updateTask({ taskId: task.id, ...patch }),
        (d) => {
          if (d.changed.length === 0) return;
          if (!undoable) toast.show({ message: `Change to ${quote(task.title)} undone` });
          else undoToast(message, () => go(d.task, back, message, false));
        },
        `Not saved. ${quote(task.title)} kept its old value.`,
      );
    },
    [run, toast, undoToast],
  );

  const nextPosition = useCallback(() => tasks.reduce((m, t) => Math.max(m, t.position), 0) + 1, [tasks]);

  const removeInner = useCallback(
    (ids: string[], label: string) => {
      startTransition(async () => {
        apply({ kind: "remove", ids });
        for (const id of ids) {
          let r: Result<TaskDTO>;
          try {
            r = await deleteTask({ taskId: id });
          } catch {
            r = OFFLINE;
          }
          if (!r.ok) {
            toast.show({ tone: "error", message: `Couldn’t undo ${label}. ${r.error.message}` });
            return;
          }
        }
        toast.show({ message: `Removed ${label}` });
      });
    },
    [apply, toast],
  );

  const create = useCallback(
    (title: string, defaults: GroupDefaults & { parentId?: string | null }) => {
      const assignee = defaults.assigneeId ? people.find((p) => p.id === defaults.assigneeId) : undefined;
      const temp = draftTask(
        projectId,
        {
          title,
          milestoneId: defaults.milestoneId ?? null,
          status: defaults.status ?? "todo",
          parentId: defaults.parentId ?? null,
          assignees: assignee ? [assignee] : [],
        },
        nextPosition(),
      );
      run(
        [{ kind: "add", tasks: [temp] }],
        () =>
          createTask({
            projectId,
            title,
            status: defaults.status ?? "todo",
            milestoneId: defaults.milestoneId ?? null,
            parentId: defaults.parentId ?? null,
            assigneeIds: assignee ? [assignee.id] : undefined,
          }),
        (d) => undoToast(`Added ${quote(title)}`, () => removeInner([d.id], quote(title))),
        `Not saved. ${quote(title)} wasn’t added.`,
      );
    },
    [people, projectId, nextPosition, run, undoToast, removeInner],
  );

  const createMany = useCallback(
    (text: string, defaults: GroupDefaults) => {
      const parsed = parseTaskList(text);
      if (parsed.items.length === 0) {
        toast.show({ tone: "error", message: "No tasks found in the pasted text. Put one task on each line." });
        return;
      }
      const base = nextPosition();
      const temps = parsed.items.map((it, i) =>
        draftTask(
          projectId,
          {
            title: it.title,
            status: it.status ?? defaults.status ?? "todo",
            milestoneId: defaults.milestoneId ?? null,
            estimatePoints: it.estimatePoints == null ? null : String(it.estimatePoints),
            size: it.size,
          },
          base + i,
        ),
      );
      run(
        [{ kind: "add", tasks: temps }],
        () => createTasksFromText({ projectId, text, milestoneId: defaults.milestoneId ?? null, status: defaults.status ?? "todo" }),
        (d) => {
          const n = d.tasks.length;
          const skipped = d.skipped.length ? ` ${d.skipped.length} line${d.skipped.length === 1 ? "" : "s"} skipped.` : "";
          undoToast(`Added ${n} task${n === 1 ? "" : "s"}.${skipped}`, () =>
            removeInner(
              d.tasks.map((t) => t.id),
              `${n} task${n === 1 ? "" : "s"}`,
            ),
          );
        },
        "Not saved. The pasted tasks weren’t added.",
      );
    },
    [projectId, nextPosition, run, toast, undoToast, removeInner],
  );

  const restoreInner = useCallback(
    (task: TaskDTO) => {
      run(
        [{ kind: "add", tasks: [task] }],
        () => restoreTask({ taskId: task.id }),
        () => toast.show({ message: `Restored ${quote(task.title)}` }),
        `Couldn’t restore ${quote(task.title)}.`,
      );
    },
    [run, toast],
  );

  const remove = useCallback(
    (task: TaskDTO) => {
      if (isTemp(task.id)) return;
      const kids = tasks.filter((t) => t.parentId === task.id).map((t) => t.id);
      run(
        [{ kind: "remove", ids: [task.id, ...kids] }],
        () => deleteTask({ taskId: task.id }),
        () => undoToast(`Deleted ${quote(task.title)}`, () => restoreInner(task)),
        `Couldn’t delete ${quote(task.title)}.`,
      );
    },
    [tasks, run, undoToast, restoreInner],
  );

  const assignRef = useRef<(task: TaskDTO, who: { person?: PersonDTO; name?: string }, undoable: boolean) => void>(() => {});
  const unassignInner = useCallback(
    (task: TaskDTO, person: PersonDTO, undoable: boolean) => {
      run(
        [{ kind: "patch", ids: [task.id], patch: { assignees: task.assignees.filter((a) => a.id !== person.id) } }],
        () => removeAssignee({ taskId: task.id, personId: person.id }),
        (d) => {
          if (!undoable) {
            toast.show({ message: `${person.displayName} taken off ${quote(task.title)}` });
            return;
          }
          undoToast(`${person.displayName} taken off ${quote(task.title)}`, () => assignRef.current(d, { person }, false));
        },
        `Couldn’t change who is on ${quote(task.title)}.`,
      );
    },
    [run, toast, undoToast],
  );

  const assignInner = useCallback(
    (task: TaskDTO, who: { person?: PersonDTO; name?: string }, undoable: boolean) => {
      if (isTemp(task.id)) return;
      const shown: PersonDTO = who.person ?? { id: `temp-${who.name ?? ""}`, displayName: who.name ?? "", avatarUrl: null, userId: null };
      if (task.assignees.some((a) => a.id === shown.id)) return;
      run(
        [{ kind: "patch", ids: [task.id], patch: { assignees: [...task.assignees, shown] } }],
        () => addAssignee(who.person ? { taskId: task.id, personId: who.person.id } : { taskId: task.id, name: who.name }),
        (d) => {
          const added =
            d.assignees.find((a) => (who.person ? a.id === who.person.id : a.displayName.toLowerCase() === (who.name ?? "").trim().toLowerCase())) ??
            null;
          const name = added?.displayName ?? shown.displayName;
          if (!undoable || !added) {
            toast.show({ message: `${name} is on ${quote(task.title)}` });
            return;
          }
          undoToast(`${name} assigned to ${quote(task.title)}`, () => unassignInner(d, added, false));
        },
        `Couldn’t assign ${shown.displayName} to ${quote(task.title)}.`,
      );
    },
    [run, toast, undoToast, unassignInner],
  );
  useEffect(() => {
    assignRef.current = assignInner;
  }, [assignInner]);

  const moveOnBoard = useCallback(
    (task: TaskDTO, status: TaskStatus, orderedIds: string[]) => {
      if (isTemp(task.id) || orderedIds.some(isTemp)) return;
      const prev = task.status;
      const moved = prev !== status;
      run(
        [{ kind: "reorder", ids: orderedIds, patch: undefined }, ...(moved ? [{ kind: "patch", ids: [task.id], patch: statusPatch(status, task) } as TaskOp] : [])],
        () => reorderTasks({ projectId, orderedIds, ...(moved ? { status } : {}) }),
        (d) => {
          if (!moved) return;
          const now = d.find((t) => t.id === task.id) ?? task;
          undoToast(`${quote(task.title)} moved to ${STATUS_LABEL[status]}`, () => setStatusInner(now, prev, false));
        },
        `Couldn’t move ${quote(task.title)}.`,
      );
    },
    [projectId, run, undoToast, setStatusInner],
  );

  return useMemo(
    () => ({
      tasks,
      canEdit: (task: TaskDTO) => !isTemp(task.id) && canEditTask(task, viewer),
      canSetRework: (task: TaskDTO) => !isTemp(task.id) && canSetRework(task, viewer, people),
      setStatus: (task: TaskDTO, status: TaskStatus) => setStatusInner(task, status, true),
      update: (task: TaskDTO, patch: TaskPatch, message: string) => updateInner(task, patch, message, true),
      create,
      createMany,
      remove,
      assign: (task: TaskDTO, who: { person?: PersonDTO; name?: string }) => assignInner(task, who, true),
      unassign: (task: TaskDTO, person: PersonDTO) => unassignInner(task, person, true),
      moveOnBoard,
    }),
    [tasks, viewer, people, setStatusInner, updateInner, create, createMany, remove, assignInner, unassignInner, moveOnBoard],
  );
}
