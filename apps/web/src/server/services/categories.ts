import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import { taskCategories } from "../../db/schema";
import { conflict, invalid, notFound } from "../result";
import { logActivity } from "./activity";
import { assertCanWorkspace } from "./authz";
import { CATEGORY_NAME_MAX, categoryKey } from "./category-defaults";
import type { Ctx, ServiceOpts } from "./types";

export * from "./category-defaults";

/**
 * Workspace-defined kinds of work (MATH_SPEC 21). Everyone in the workspace reads the list (a guest only the categories
 * of tasks it can see, by RLS); founders and admins manage it (`workspace.settings`). A category is never deleted:
 * archiving keeps it on the tasks that have it and stops offering it. The engine gets the category id, so a rename
 * changes no number; a category used on fewer than 5 sized items uses the project's scale (21.1).
 */

export interface TaskCategoryDTO {
  id: string;
  name: string;
  position: number;
  archived: boolean;
  /** Tasks (not deleted) with this category, across the projects the caller can read. */
  taskCount: number;
}

const name = z
  .string()
  .trim()
  .min(1, "A category needs a name")
  .max(CATEGORY_NAME_MAX, `At most ${CATEGORY_NAME_MAX} characters`)
  .transform((v) => v.replace(/\s+/g, " "));

export const createCategoryInput = z.object({ name });
export const updateCategoryInput = z
  .object({ categoryId: z.uuid(), name: name.optional(), archived: z.boolean().optional() })
  .refine((v) => v.name !== undefined || v.archived !== undefined, "Give a new name or an archived flag");
export const reorderCategoriesInput = z.object({ orderedIds: z.array(z.uuid()).min(1).max(200) });

export async function listTaskCategories(tx: Tx, ctx: Ctx, opts: { includeArchived?: boolean } = {}): Promise<TaskCategoryDTO[]> {
  const rows = await tx
    .select({
      id: taskCategories.id,
      name: taskCategories.name,
      position: taskCategories.position,
      archivedAt: taskCategories.archivedAt,
      // Qualified by hand: drizzle renders a column of the selected table unqualified, which the subquery would read as t's.
      taskCount: sql<number>`(select count(*)::int from tasks t where t.workspace_id = task_categories.workspace_id and t.category_id = task_categories.id and t.deleted_at is null)`,
    })
    .from(taskCategories)
    .where(and(eq(taskCategories.workspaceId, ctx.workspaceId), ...(opts.includeArchived ? [] : [isNull(taskCategories.archivedAt)])))
    .orderBy(asc(taskCategories.position), asc(taskCategories.name), asc(taskCategories.id));
  return rows.map((r) => ({ id: r.id, name: r.name, position: r.position, archived: r.archivedAt !== null, taskCount: Number(r.taskCount) }));
}

async function assertNameFree(tx: Tx, ctx: Ctx, n: string, exceptId?: string) {
  const [hit] = await tx
    .select({ id: taskCategories.id })
    .from(taskCategories)
    .where(and(eq(taskCategories.workspaceId, ctx.workspaceId), sql`lower(${taskCategories.name}) = ${categoryKey(n)}`));
  if (hit && hit.id !== exceptId) throw conflict(`There is already a category called "${n}".`);
}

export async function createTaskCategory(tx: Tx, ctx: Ctx, input: z.input<typeof createCategoryInput>, opts: ServiceOpts = {}): Promise<TaskCategoryDTO> {
  assertCanWorkspace(ctx, "workspace.settings");
  const { name: n } = createCategoryInput.parse(input);
  await assertNameFree(tx, ctx, n);
  const [{ next }] = await tx
    .select({ next: sql<number>`coalesce(max(${taskCategories.position}), -1) + 1` })
    .from(taskCategories)
    .where(eq(taskCategories.workspaceId, ctx.workspaceId));
  const [row] = await tx
    .insert(taskCategories)
    .values({ workspaceId: ctx.workspaceId, name: n, position: Number(next), ...(opts.at ? { createdAt: opts.at, updatedAt: opts.at } : {}) })
    .returning();
  await logActivity(tx, ctx, { projectId: null, action: "category.created", entityType: "task_category", entityId: row.id, details: { name: n }, at: opts.at });
  return { id: row.id, name: row.name, position: row.position, archived: false, taskCount: 0 };
}

export async function updateTaskCategory(tx: Tx, ctx: Ctx, input: z.input<typeof updateCategoryInput>, opts: ServiceOpts = {}): Promise<TaskCategoryDTO> {
  assertCanWorkspace(ctx, "workspace.settings");
  const v = updateCategoryInput.parse(input);
  const [cur] = await tx
    .select()
    .from(taskCategories)
    .where(and(eq(taskCategories.workspaceId, ctx.workspaceId), eq(taskCategories.id, v.categoryId)))
    .for("update");
  if (!cur) throw notFound("Category");
  const set: Partial<typeof taskCategories.$inferInsert> = {};
  if (v.name !== undefined && v.name !== cur.name) {
    await assertNameFree(tx, ctx, v.name, cur.id);
    set.name = v.name;
  }
  if (v.archived !== undefined && v.archived !== (cur.archivedAt !== null)) set.archivedAt = v.archived ? (opts.at ?? new Date()) : null;
  if (Object.keys(set).length > 0) {
    await tx
      .update(taskCategories)
      .set({ ...set, updatedAt: opts.at ?? new Date() })
      .where(and(eq(taskCategories.workspaceId, ctx.workspaceId), eq(taskCategories.id, cur.id)));
    await logActivity(tx, ctx, {
      projectId: null,
      action: "category.updated",
      entityType: "task_category",
      entityId: cur.id,
      details: { from: cur.name, ...(set.name ? { name: set.name } : {}), ...(set.archivedAt !== undefined ? { archived: set.archivedAt !== null } : {}) },
      at: opts.at,
    });
  }
  const [dto] = (await listTaskCategories(tx, ctx, { includeArchived: true })).filter((c) => c.id === cur.id);
  if (!dto) throw notFound("Category");
  return dto;
}

/** New order for the listed categories (positions 0..n-1); unlisted ones keep theirs, after them. */
export async function reorderTaskCategories(tx: Tx, ctx: Ctx, input: z.input<typeof reorderCategoriesInput>): Promise<TaskCategoryDTO[]> {
  assertCanWorkspace(ctx, "workspace.settings");
  const { orderedIds } = reorderCategoriesInput.parse(input);
  if (new Set(orderedIds).size !== orderedIds.length) throw invalid("Each category may appear once.");
  const all = await listTaskCategories(tx, ctx, { includeArchived: true });
  const known = new Set(all.map((c) => c.id));
  for (const id of orderedIds) if (!known.has(id)) throw notFound("Category");
  const rest = all.filter((c) => !orderedIds.includes(c.id)).map((c) => c.id);
  const order = [...orderedIds, ...rest];
  for (let i = 0; i < order.length; i++) {
    await tx
      .update(taskCategories)
      .set({ position: i, updatedAt: new Date() })
      .where(and(eq(taskCategories.workspaceId, ctx.workspaceId), eq(taskCategories.id, order[i] as string)));
  }
  return listTaskCategories(tx, ctx, { includeArchived: true });
}

/** A category id the caller can see and may put on a task (not archived). Unknown or archived -> a field error. */
export async function assertUsableCategory(tx: Tx, ctx: Ctx, categoryId: string): Promise<void> {
  const [c] = await tx
    .select({ id: taskCategories.id, archivedAt: taskCategories.archivedAt })
    .from(taskCategories)
    .where(and(eq(taskCategories.workspaceId, ctx.workspaceId), eq(taskCategories.id, categoryId)));
  if (!c) throw invalid("That category does not exist in this workspace.", { categoryId: "Unknown category" });
  if (c.archivedAt) throw invalid("That category is archived. Pick another one or restore it in settings.", { categoryId: "Archived category" });
}

/**
 * Category ids for names (CSV `category`, a Notion select, a PRD planner key), matched case-insensitively with inner
 * whitespace folded. Archived categories match too (an import names what the work was). With `create`, a name that
 * matches nothing becomes a new category at the end of the list, as an unknown milestone name becomes a milestone; the
 * result says which were created. Without it, unknown names are left out of the map.
 */
export async function resolveCategoryNames(
  tx: Tx,
  ctx: Pick<Ctx, "workspaceId">,
  names: Iterable<string | null | undefined>,
  opts: { create?: boolean } = {},
): Promise<{ ids: Map<string, string>; created: string[] }> {
  const wanted = new Map<string, string>();
  for (const raw of names) {
    if (!raw) continue;
    const display = raw.trim().replace(/\s+/g, " ").slice(0, CATEGORY_NAME_MAX);
    if (display) wanted.set(categoryKey(display), display);
  }
  const ids = new Map<string, string>();
  const created: string[] = [];
  if (wanted.size === 0) return { ids, created };
  const rows = await tx
    .select({ id: taskCategories.id, name: taskCategories.name, position: taskCategories.position })
    .from(taskCategories)
    .where(eq(taskCategories.workspaceId, ctx.workspaceId));
  let next = rows.reduce((m, r) => Math.max(m, r.position + 1), 0);
  for (const r of rows) ids.set(categoryKey(r.name), r.id);
  for (const [k, display] of wanted) {
    if (ids.has(k) || !opts.create) continue;
    const [row] = await tx
      .insert(taskCategories)
      .values({ workspaceId: ctx.workspaceId, name: display, position: next++ })
      .onConflictDoNothing()
      .returning({ id: taskCategories.id });
    if (row) {
      ids.set(k, row.id);
      created.push(display);
    } else {
      // Created by a concurrent import, or not visible to a guest: read it back if we can.
      const [again] = await tx
        .select({ id: taskCategories.id })
        .from(taskCategories)
        .where(and(eq(taskCategories.workspaceId, ctx.workspaceId), sql`lower(${taskCategories.name}) = ${k}`));
      if (again) ids.set(k, again.id);
    }
  }
  return { ids, created };
}
