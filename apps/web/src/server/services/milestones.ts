import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { milestones, taskEvents, tasks } from "../../db/schema";
import { notFound, invalid } from "../result";
import { logActivity, touchProject } from "./activity";
import { assertCan } from "./authz";
import { toMilestoneDTO, type MilestoneDTO } from "./dto";
import type { createMilestoneInput, updateMilestoneInput } from "./schemas";
import type { Ctx, ServiceOpts } from "./types";
import type { z } from "zod";

type CreateInput = z.input<typeof createMilestoneInput>;
type UpdateInput = z.output<typeof updateMilestoneInput>;

export async function listMilestones(tx: Tx, ctx: Ctx, projectId: string): Promise<MilestoneDTO[]> {
  const rows = await tx
    .select()
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.projectId, projectId)))
    .orderBy(asc(milestones.position), asc(milestones.createdAt));
  return rows.map(toMilestoneDTO);
}

export async function createMilestone(tx: Tx, ctx: Ctx, input: CreateInput, opts: ServiceOpts = {}): Promise<MilestoneDTO> {
  await assertCan(tx, ctx, "project.edit", input.projectId);
  const [{ next }] = await tx
    .select({ next: sql<number>`coalesce(max(${milestones.position}), -1) + 1` })
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.projectId, input.projectId)));
  const [row] = await tx
    .insert(milestones)
    .values({
      workspaceId: ctx.workspaceId,
      projectId: input.projectId,
      name: input.name,
      description: input.description ?? null,
      dueDate: input.dueDate ?? null,
      weight: String(input.weight ?? 1),
      position: Number(next),
    })
    .returning();
  await logActivity(tx, ctx, {
    projectId: input.projectId,
    action: "milestone.created",
    entityType: "milestone",
    entityId: row.id,
    details: { name: row.name },
    at: opts.at,
  });
  await touchProject(tx, ctx, input.projectId, opts.at);
  return toMilestoneDTO(row);
}

export async function updateMilestone(tx: Tx, ctx: Ctx, input: UpdateInput, opts: ServiceOpts = {}): Promise<MilestoneDTO> {
  const [current] = await tx
    .select()
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.id, input.milestoneId)))
    .for("update");
  if (!current) throw notFound("Milestone");
  await assertCan(tx, ctx, "project.edit", current.projectId);

  const at = opts.at ?? new Date();
  const set: Partial<typeof milestones.$inferInsert> = {};
  const changed: string[] = [];
  if (input.name !== undefined && input.name !== current.name) {
    set.name = input.name;
    changed.push("name");
  }
  if (input.description !== undefined && input.description !== current.description) {
    set.description = input.description;
    changed.push("description");
  }
  if (input.dueDate !== undefined && input.dueDate !== current.dueDate) {
    set.dueDate = input.dueDate;
    changed.push("dueDate");
  }
  if (input.weight !== undefined && Number(input.weight) !== Number(current.weight)) {
    set.weight = String(input.weight);
    changed.push("weight");
  }
  if (input.status !== undefined && input.status !== current.status) {
    set.status = input.status;
    set.completedAt = input.status === "done" ? at : null;
    changed.push("status");
  }
  if (changed.length === 0) return toMilestoneDTO(current);

  const [row] = await tx
    .update(milestones)
    .set({ ...set, updatedAt: at })
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.id, current.id)))
    .returning();
  await logActivity(tx, ctx, {
    projectId: current.projectId,
    action: "milestone.updated",
    entityType: "milestone",
    entityId: current.id,
    details: { changed },
    at: opts.at,
  });
  await touchProject(tx, ctx, current.projectId, opts.at);
  return toMilestoneDTO(row);
}

/** Tasks in the milestone are detached (with a milestone_changed event each), then the milestone goes. */
export async function deleteMilestone(tx: Tx, ctx: Ctx, milestoneId: string, opts: ServiceOpts = {}): Promise<{ detachedTasks: number }> {
  const [m] = await tx
    .select()
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.id, milestoneId)))
    .for("update");
  if (!m) throw notFound("Milestone");
  await assertCan(tx, ctx, "project.edit", m.projectId);
  const at = opts.at ?? new Date();

  const attached = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.milestoneId, milestoneId)));
  if (attached.length) {
    await tx
      .update(tasks)
      .set({ milestoneId: null, updatedAt: at })
      .where(and(eq(tasks.workspaceId, ctx.workspaceId), inArray(tasks.id, attached.map((t) => t.id))));
    await tx.insert(taskEvents).values(
      attached.map((t) => ({
        workspaceId: ctx.workspaceId,
        projectId: m.projectId,
        taskId: t.id,
        kind: "milestone_changed" as const,
        fromValue: milestoneId,
        toValue: null,
        actorUserId: ctx.userId,
        source: opts.source ?? ("manual" as const),
        occurredAt: at,
      })),
    );
  }
  await tx.delete(milestones).where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.id, milestoneId)));
  await logActivity(tx, ctx, {
    projectId: m.projectId,
    action: "milestone.deleted",
    entityType: "milestone",
    entityId: milestoneId,
    details: { name: m.name, detachedTasks: attached.length },
    at: opts.at,
  });
  await touchProject(tx, ctx, m.projectId, opts.at);
  return { detachedTasks: attached.length };
}

/** `orderedIds` must be exactly the project's milestones. Positions become 0..n-1. */
export async function reorderMilestones(tx: Tx, ctx: Ctx, projectId: string, orderedIds: string[]): Promise<MilestoneDTO[]> {
  await assertCan(tx, ctx, "project.edit", projectId);
  const existing = await listMilestones(tx, ctx, projectId);
  const have = new Set(existing.map((m) => m.id));
  if (orderedIds.length !== have.size || new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !have.has(id))) {
    throw invalid("The list must contain every milestone of the project exactly once.");
  }
  // One statement: VALUES list joined to the table.
  const values = sql.join(orderedIds.map((id, i) => sql`(${id}::uuid, ${i}::int)`), sql`, `);
  await tx.execute(sql`
    update milestones m set position = v.pos, updated_at = now()
    from (values ${values}) as v(id, pos)
    where m.workspace_id = ${ctx.workspaceId} and m.id = v.id`);
  return listMilestones(tx, ctx, projectId);
}
