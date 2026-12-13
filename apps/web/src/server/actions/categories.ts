"use server";

import type { Result } from "../result";
import * as categories from "../services/categories";
import { runAction } from "./run";

/**
 * Task categories (MATH_SPEC §21), managed by founders and admins (`workspace.settings`).
 * Setting a task's category is `updateTask({ taskId, categoryId })` (editors).
 */

export async function createTaskCategory(input: unknown): Promise<Result<categories.TaskCategoryDTO>> {
  return runAction(input, {
    schema: categories.createCategoryInput,
    handler: ({ tx, ctx, input }) => categories.createTaskCategory(tx, ctx, input),
  });
}

/** Rename and/or archive (`archived: true`) or restore (`archived: false`). */
export async function updateTaskCategory(input: unknown): Promise<Result<categories.TaskCategoryDTO>> {
  return runAction(input, {
    schema: categories.updateCategoryInput,
    handler: ({ tx, ctx, input }) => categories.updateTaskCategory(tx, ctx, input),
  });
}

export async function reorderTaskCategories(input: unknown): Promise<Result<categories.TaskCategoryDTO[]>> {
  return runAction(input, {
    schema: categories.reorderCategoriesInput,
    handler: ({ tx, ctx, input }) => categories.reorderTaskCategories(tx, ctx, input),
  });
}
