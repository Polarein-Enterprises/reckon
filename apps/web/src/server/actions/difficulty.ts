"use server";

import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";
import { log } from "../log";
import { ServiceError, type Result } from "../result";
import type { DifficultySuggestionDTO, ProjectSuggestionsDTO, TaskDifficultyDTO } from "../services/contribution-types";
import * as difficulty from "../services/difficulty";
import type { Ctx } from "../services/types";
import { requireWorkspace } from "../session";
import { invalidate, runAction } from "./run";

/**
 * Difficulty ratings (MATH_SPEC 25.2). Suggestions are stored as "ai" or "rule" and never over a lead rating; only
 * `confirmTaskDifficulty` (project leads, founders, admins, the owner) stores "lead". The suggest actions call the
 * model outside any database transaction, so they do not use `runAction`'s single transaction.
 */

async function suggest<S extends z.ZodType, T extends { projectId: string }>(raw: unknown, schema: S, fn: (ctx: Ctx, input: z.output<S>) => Promise<T>): Promise<Result<T>> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: { code: "validation", message: parsed.error.issues[0]?.message ?? "The input is not valid." } };
  const ctx = await requireWorkspace();
  try {
    const data = await fn(ctx, parsed.data as z.output<S>);
    invalidate(ctx.workspaceId, { projectId: data.projectId });
    return { ok: true, data };
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof ServiceError) return { ok: false, error: { code: err.code, message: err.message } };
    log.error("difficulty suggestion failed", { workspaceId: ctx.workspaceId, userId: ctx.userId, err });
    return { ok: false, error: { code: "internal", message: "Something went wrong on our side. Nothing was saved. Try again." } };
  }
}

/** `{ taskId }`: suggest a rating with reasons; stored unless the task has a lead rating. */
export async function suggestTaskDifficulty(input: unknown): Promise<Result<DifficultySuggestionDTO>> {
  return suggest(input, difficulty.suggestTaskInput, (ctx, v) => difficulty.suggestDifficultyForTask(ctx, v.taskId));
}

/** `{ projectId }`: suggest ratings for every unrated work item of the project. */
export async function suggestProjectDifficulty(input: unknown): Promise<Result<ProjectSuggestionsDTO>> {
  return suggest(input, difficulty.suggestProjectInput, (ctx, v) => difficulty.suggestDifficultyForProject(ctx, v.projectId));
}

/** `{ taskId, difficulty: {scope, novelty, skill, iteration, coordination, risk}, aiLeverage? }`: a lead's rating. */
export async function confirmTaskDifficulty(input: unknown): Promise<Result<TaskDifficultyDTO>> {
  return runAction(input, {
    schema: difficulty.confirmDifficultyInput,
    handler: ({ tx, ctx, input }) => difficulty.confirmDifficulty(tx, ctx, input),
    after: (d) => ({ projectId: d.projectId }),
  });
}
