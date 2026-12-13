import "server-only";
import { and, desc, eq, isNull, ne } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { milestones, projectBaselines, projects, tasks } from "../../db/schema";
import { invalid, notFound } from "../result";
import { logActivity, touchProject } from "./activity";
import { assertCan } from "./authz";
import type { BaselineDTO } from "./dto";
import type { Ctx, ServiceOpts } from "./types";

const toDto = (b: typeof projectBaselines.$inferSelect): BaselineDTO => ({
  id: b.id,
  projectId: b.projectId,
  version: b.version,
  reason: b.reason,
  plannedStart: b.plannedStart,
  plannedEnd: b.plannedEnd,
  totalPoints: b.totalPoints,
  taskCount: b.taskCount,
  createdAt: b.createdAt.toISOString(),
});

export interface BaselineScope {
  tasks: { taskId: string; points: string | null; dueDate: string | null; milestoneId: string | null }[];
  milestones: { id: string; dueDate: string | null; weight: string }[];
}

export async function latestBaseline(tx: Tx, ctx: Ctx, projectId: string): Promise<BaselineDTO | null> {
  const [b] = await tx
    .select()
    .from(projectBaselines)
    .where(and(eq(projectBaselines.workspaceId, ctx.workspaceId), eq(projectBaselines.projectId, projectId)))
    .orderBy(desc(projectBaselines.version))
    .limit(1);
  return b ? toDto(b) : null;
}

export async function listBaselines(tx: Tx, ctx: Ctx, projectId: string): Promise<BaselineDTO[]> {
  const rows = await tx
    .select()
    .from(projectBaselines)
    .where(and(eq(projectBaselines.workspaceId, ctx.workspaceId), eq(projectBaselines.projectId, projectId)))
    .orderBy(desc(projectBaselines.version));
  return rows.map(toDto);
}

/** Snapshots scope (non-deleted, non-cancelled tasks and all milestones) as the next version. */
async function freeze(tx: Tx, ctx: Ctx, projectId: string, reason: string | null, opts: ServiceOpts): Promise<BaselineDTO> {
  const [project] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)))
    .for("update");
  if (!project) throw notFound("Project");
  const taskRows = await tx
    .select({ id: tasks.id, points: tasks.estimatePoints, dueDate: tasks.dueDate, milestoneId: tasks.milestoneId })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.projectId, projectId), isNull(tasks.deletedAt), ne(tasks.status, "cancelled")));
  const msRows = await tx
    .select({ id: milestones.id, dueDate: milestones.dueDate, weight: milestones.weight })
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.projectId, projectId)));
  const [last] = await tx
    .select({ version: projectBaselines.version })
    .from(projectBaselines)
    .where(and(eq(projectBaselines.workspaceId, ctx.workspaceId), eq(projectBaselines.projectId, projectId)))
    .orderBy(desc(projectBaselines.version))
    .limit(1);
  const version = (last?.version ?? 0) + 1;
  // Exact decimal sum in integer hundredths.
  const hundredths = taskRows.reduce((s, t) => s + (t.points == null ? 0 : Math.round(Number(t.points) * 100)), 0);
  const scope: BaselineScope = {
    tasks: taskRows.map((t) => ({ taskId: t.id, points: t.points, dueDate: t.dueDate, milestoneId: t.milestoneId })),
    milestones: msRows.map((m) => ({ id: m.id, dueDate: m.dueDate, weight: m.weight })),
  };
  const [row] = await tx
    .insert(projectBaselines)
    .values({
      workspaceId: ctx.workspaceId,
      projectId,
      version,
      reason,
      plannedStart: project.startDate,
      plannedEnd: project.targetDate,
      totalPoints: `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`,
      taskCount: taskRows.length,
      scope,
      createdByUserId: ctx.userId,
      ...(opts.at ? { createdAt: opts.at } : {}),
    })
    .returning();
  await logActivity(tx, ctx, {
    projectId,
    action: version === 1 ? "project.baseline_frozen" : "project.rebaselined",
    entityType: "project",
    entityId: projectId,
    details: { version, reason, taskCount: taskRows.length },
    at: opts.at,
  });
  await touchProject(tx, ctx, projectId, opts.at);
  return toDto(row);
}

/**
 * Commits the plan: freezes baseline version 1. Idempotent; returns the existing latest
 * baseline if the project already has one. Callers: project create with a plan, PRD commit.
 */
export async function commitPlan(tx: Tx, ctx: Ctx, projectId: string, opts: ServiceOpts = {}): Promise<BaselineDTO> {
  await assertCan(tx, ctx, "project.edit", projectId);
  const existing = await latestBaseline(tx, ctx, projectId);
  if (existing) return existing;
  return freeze(tx, ctx, projectId, null, opts);
}

/** A new baseline version. A reason is required; earlier versions are kept. */
export async function rebaseline(tx: Tx, ctx: Ctx, projectId: string, reason: string, opts: ServiceOpts = {}): Promise<BaselineDTO> {
  const clean = reason.trim();
  if (clean.length < 3) throw invalid("Say why the plan is changing.", { reason: "A reason is required" });
  await assertCan(tx, ctx, "project.edit", projectId);
  return freeze(tx, ctx, projectId, clean, opts);
}
