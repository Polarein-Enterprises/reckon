"use server";

import { z } from "zod";
import type { Result } from "../result";
import type { TaskDTO } from "../services/dto";
import {
  assigneeInput,
  createTasksFromTextInput,
  dependencyInput,
  removeAssigneeInput,
  reorderTasksInput,
  taskIdInput,
  taskStatus,
} from "../services/schemas";
import * as recurrences from "../services/recurrences";
import * as tasks from "../services/tasks";
import { runAction } from "./run";

export async function createTask(input: unknown): Promise<Result<TaskDTO>> {
  return runAction(input, {
    schema: tasks.createTaskFullInput,
    handler: ({ tx, ctx, input }) => {
      const { projectId, ...draft } = input;
      return tasks.createTask(tx, ctx, projectId, draft);
    },
    after: (d) => ({ projectId: d.projectId, recompute: true }),
  });
}

/**
 * One task per line. Shorthand: `title [3]` for points, `title (M)` for size (XS/S/M/L/XL),
 * `- [x] title` for done, indentation for subtasks. See services/paste-list.ts.
 */
export async function createTasksFromText(input: unknown): Promise<Result<tasks.CreateFromTextResult>> {
  return runAction(input, {
    schema: createTasksFromTextInput,
    handler: ({ tx, ctx, input }) => tasks.createTasksFromText(tx, ctx, input),
    after: (_d, input) => ({ projectId: input.projectId, recompute: true }),
  });
}

/**
 * Any task field, including the tracker fields (tasks.taskTrackerPatch). Moving a planned start / end that is already
 * set needs a project lead and `baselineReason`.
 */
export async function updateTask(input: unknown): Promise<Result<tasks.UpdateTaskResult>> {
  return runAction(input, {
    schema: tasks.updateTaskFullInput,
    handler: ({ tx, ctx, input }) => tasks.updateTask(tx, ctx, input),
    after: (d) => ({ projectId: d.task.projectId, recompute: d.affectsForecast }),
  });
}

export async function setTaskStatus(input: unknown): Promise<Result<tasks.UpdateTaskResult>> {
  return runAction(input, {
    schema: z.object({ taskId: z.uuid(), status: taskStatus }),
    handler: ({ tx, ctx, input }) => tasks.setTaskStatus(tx, ctx, input.taskId, input.status),
    after: (d) => ({ projectId: d.task.projectId, recompute: d.affectsForecast }),
  });
}

export async function reorderTasks(input: unknown): Promise<Result<TaskDTO[]>> {
  return runAction(input, {
    schema: reorderTasksInput,
    handler: ({ tx, ctx, input }) => tasks.reorderTasks(tx, ctx, input),
    after: (_d, input) => ({ projectId: input.projectId, recompute: input.status !== undefined || input.milestoneId !== undefined }),
  });
}

export async function addAssignee(input: unknown): Promise<Result<TaskDTO>> {
  return runAction(input, {
    schema: assigneeInput,
    handler: ({ tx, ctx, input }) => tasks.addAssignee(tx, ctx, input),
    after: (d) => ({ projectId: d.projectId }),
  });
}

export async function removeAssignee(input: unknown): Promise<Result<TaskDTO>> {
  return runAction(input, {
    schema: removeAssigneeInput,
    handler: ({ tx, ctx, input }) => tasks.removeAssignee(tx, ctx, input),
    after: (d) => ({ projectId: d.projectId }),
  });
}

export async function addDependency(input: unknown): Promise<Result<TaskDTO>> {
  return runAction(input, {
    schema: dependencyInput,
    handler: ({ tx, ctx, input }) => tasks.addDependency(tx, ctx, input),
    after: (d) => ({ projectId: d.projectId, recompute: true }),
  });
}

export async function removeDependency(input: unknown): Promise<Result<TaskDTO>> {
  return runAction(input, {
    schema: dependencyInput,
    handler: ({ tx, ctx, input }) => tasks.removeDependency(tx, ctx, input),
    after: (d) => ({ projectId: d.projectId, recompute: true }),
  });
}

/** Soft delete; restoreTask undoes it. */
export async function deleteTask(input: unknown): Promise<Result<TaskDTO>> {
  return runAction(input, {
    schema: taskIdInput,
    handler: ({ tx, ctx, input }) => tasks.deleteTask(tx, ctx, input.taskId),
    after: (d) => ({ projectId: d.projectId, recompute: true }),
  });
}

export async function restoreTask(input: unknown): Promise<Result<TaskDTO>> {
  return runAction(input, {
    schema: taskIdInput,
    handler: ({ tx, ctx, input }) => tasks.restoreTask(tx, ctx, input.taskId),
    after: (d) => ({ projectId: d.projectId, recompute: true }),
  });
}

/**
 * Makes a task recur (`rule`: weekly, monthly or working_days, every `everyN`), changes the rule
 * of its series, or stops the series (`rule: null`). Editors (`task.edit`). Returns the series,
 * or null when there was none to stop.
 */
export async function setTaskRecurrence(input: unknown): Promise<Result<recurrences.RecurrenceDTO | null>> {
  return runAction(input, {
    schema: recurrences.setTaskRecurrenceInput,
    handler: ({ tx, ctx, input }) => recurrences.setTaskRecurrence(tx, ctx, input),
    after: (d) => (d ? { projectId: d.projectId } : {}),
  });
}
