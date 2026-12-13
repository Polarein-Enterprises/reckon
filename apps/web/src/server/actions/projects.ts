"use server";

import type { Result } from "../result";
import * as baselines from "../services/baselines";
import type { BaselineDTO, ProjectDTO } from "../services/dto";
import * as projects from "../services/projects";
import { createProjectInput, projectIdInput, rebaselineInput, updateProjectInput } from "../services/schemas";
import { runAction } from "./run";

/** Create a project, optionally with a reviewed plan (milestones + tasks) that freezes baseline v1. */
export async function createProject(input: unknown): Promise<Result<projects.CreateProjectResult>> {
  return runAction(input, {
    schema: createProjectInput,
    handler: ({ tx, ctx, input }) => projects.createProject(tx, ctx, input),
    after: (d) => ({ projectId: d.project.id, recompute: d.taskCount > 0 }),
  });
}

export async function updateProject(input: unknown): Promise<Result<ProjectDTO>> {
  return runAction(input, {
    schema: updateProjectInput,
    handler: ({ tx, ctx, input }) => projects.updateProject(tx, ctx, input),
    // Dates and progress method feed the forecast.
    after: (d) => ({ projectId: d.id, recompute: true }),
  });
}

export async function archiveProject(input: unknown): Promise<Result<ProjectDTO>> {
  return runAction(input, {
    schema: projectIdInput,
    handler: ({ tx, ctx, input }) => projects.archiveProject(tx, ctx, input.projectId),
    after: (d) => ({ projectId: d.id }),
  });
}

export async function unarchiveProject(input: unknown): Promise<Result<ProjectDTO>> {
  return runAction(input, {
    schema: projectIdInput,
    handler: ({ tx, ctx, input }) => projects.unarchiveProject(tx, ctx, input.projectId),
    after: (d) => ({ projectId: d.id }),
  });
}

/** Hard delete. Founder and admin only. */
export async function deleteProject(input: unknown): Promise<Result<{ deleted: true }>> {
  return runAction(input, {
    schema: projectIdInput,
    handler: ({ tx, ctx, input }) => projects.deleteProject(tx, ctx, input.projectId),
    after: (_d, input) => ({ projectId: input.projectId }),
  });
}

/** Freeze baseline v1 for a project that has none (idempotent). */
export async function commitPlan(input: unknown): Promise<Result<BaselineDTO>> {
  return runAction(input, {
    schema: projectIdInput,
    handler: ({ tx, ctx, input }) => baselines.commitPlan(tx, ctx, input.projectId),
    after: (d) => ({ projectId: d.projectId, recompute: true }),
  });
}

/** A new baseline version; the reason is required and history is kept. */
export async function rebaseline(input: unknown): Promise<Result<BaselineDTO>> {
  return runAction(input, {
    schema: rebaselineInput,
    handler: ({ tx, ctx, input }) => baselines.rebaseline(tx, ctx, input.projectId, input.reason),
    after: (d) => ({ projectId: d.projectId, recompute: true }),
  });
}
