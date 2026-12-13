import "server-only";
import { and, desc, eq } from "drizzle-orm";
import type { z } from "zod";
import type { Tx } from "../../db/rls";
import { projects, statusUpdates } from "../../db/schema";
import { invalid, notFound } from "../result";
import { logActivity, touchProject } from "./activity";
import { assertCan, assertCanRead } from "./authz";
import { toCheckinDTO, type CheckinDTO, type TaskDTO } from "./dto";
import type { checkinInput } from "./schemas";
import { moveTasks } from "./tasks";
import type { Ctx, ServiceOpts } from "./types";

type Input = z.input<typeof checkinInput>;

export interface CheckinResult {
  checkin: CheckinDTO;
  movedTasks: TaskDTO[];
  /** True when the project's manual percent was set by this check-in. */
  manualPercentSet: boolean;
}

/**
 * One check-in, in one transaction: the status update row, the manual percent (manual-method
 * projects only), and any task status moves. Moves go through moveTasks, so each one writes
 * its task_events and timestamps exactly like a move on the board (set-based).
 */
export async function createCheckin(tx: Tx, ctx: Ctx, input: Input, opts: ServiceOpts = {}): Promise<CheckinResult> {
  await assertCan(tx, ctx, "checkin.create", input.projectId);
  const [project] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, input.projectId)))
    .for("update");
  if (!project) throw notFound("Project");
  if (input.progressPercent != null && project.progressMethod !== "manual") {
    throw invalid("This project calculates progress from its tasks, so a manual percent does not apply.", {
      progressPercent: "Only for projects with manual progress",
    });
  }
  const at = opts.at ?? new Date();

  // One UPDATE and one events INSERT for all moves, however many (see moveTasks).
  const movedTasks: TaskDTO[] = input.taskMoves?.length
    ? (await moveTasks(tx, ctx, input.projectId, input.taskMoves.map((m) => ({ taskId: m.taskId, status: m.status })), opts)).tasks
    : [];

  const [row] = await tx
    .insert(statusUpdates)
    .values({
      workspaceId: ctx.workspaceId,
      projectId: input.projectId,
      authorUserId: ctx.userId,
      progressPercent: input.progressPercent == null ? null : String(input.progressPercent),
      note: input.note ?? null,
      confidence: input.confidence ?? null,
      blockers: input.blockers ?? null,
      nextSteps: input.nextSteps ?? null,
      createdAt: at,
    })
    .returning();

  const manualPercentSet = input.progressPercent != null;
  if (manualPercentSet) {
    await tx
      .update(projects)
      .set({ manualPercent: String(input.progressPercent), manualPercentSetAt: at })
      .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, input.projectId)));
  }
  await logActivity(tx, ctx, {
    projectId: input.projectId,
    action: "checkin.created",
    entityType: "status_update",
    entityId: row.id,
    details: { confidence: input.confidence ?? null, moved: movedTasks.length, progressPercent: input.progressPercent ?? null },
    at: opts.at,
  });
  await touchProject(tx, ctx, input.projectId, opts.at);
  return { checkin: toCheckinDTO(row), movedTasks, manualPercentSet };
}

export async function listCheckins(tx: Tx, ctx: Ctx, projectId: string, limit = 20): Promise<CheckinDTO[]> {
  await assertCanRead(tx, ctx, projectId);
  const rows = await tx
    .select()
    .from(statusUpdates)
    .where(and(eq(statusUpdates.workspaceId, ctx.workspaceId), eq(statusUpdates.projectId, projectId)))
    .orderBy(desc(statusUpdates.createdAt), desc(statusUpdates.id))
    .limit(limit);
  return rows.map(toCheckinDTO);
}
