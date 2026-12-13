import "server-only";
import { and, eq } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { projectMembers, projects } from "../../db/schema";
import { can, type Permission } from "../auth/permissions";
import { notFound, ServiceError } from "../result";
import type { Ctx } from "./types";

const LABELS: Record<Permission, string> = {
  "project.create": "create projects",
  "project.edit": "edit this project",
  "project.delete": "delete projects",
  "project.share": "share this project",
  "task.edit": "edit tasks in this project",
  "checkin.create": "post check-ins on this project",
  "score.viewOthers": "see other people's scores",
  "leaderboard.view": "see the leaderboard",
  "workspace.settings": "change workspace settings",
};

export function forbidden(permission: Permission) {
  return new ServiceError("forbidden", `Your role does not allow you to ${LABELS[permission]}.`);
}

/** Workspace-level check (no project involved). */
export function assertCanWorkspace(ctx: Ctx, permission: Permission) {
  if (!can(ctx.role, permission)) throw forbidden(permission);
}

/** The project's owner and the caller's project_members override, in one query. Null: no such project (or hidden by RLS). */
async function loadProjectAccess(tx: Tx, ctx: Ctx, projectId: string) {
  const [row] = await tx
    .select({ ownerUserId: projects.ownerUserId, projectRole: projectMembers.role })
    .from(projects)
    .leftJoin(projectMembers, and(eq(projectMembers.workspaceId, projects.workspaceId), eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, ctx.userId)))
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)))
    .limit(1);
  return row ?? null;
}

/**
 * Who may READ a project (RF6): everyone in the workspace except `guest`, who sees only the
 * projects listed in project_members for them. `viewer` reads all projects, read-only. A project
 * the caller may not read is "not found", exactly like another workspace's id. The same rule is
 * enforced in Postgres by the guest_project_scope policies, so a service that forgets this call
 * still cannot leak (migration 0008).
 */
export async function assertCanRead(tx: Tx, ctx: Ctx, projectId: string) {
  const a = await loadProjectAccess(tx, ctx, projectId);
  if (!a || (ctx.role === "guest" && !a.projectRole)) throw notFound("Project");
}

/**
 * Project-level check: loads the project (RLS scopes it to the workspace, so another
 * workspace's id is "not found") and the caller's project_members override.
 */
export async function assertCan(tx: Tx, ctx: Ctx, permission: Permission, projectId: string) {
  const a = await loadProjectAccess(tx, ctx, projectId);
  if (!a || (ctx.role === "guest" && !a.projectRole)) throw notFound("Project");
  const allowed = can(ctx.role, permission, {
    projectRole: a.projectRole ?? null,
    isOwner: a.ownerUserId === ctx.userId,
  });
  if (!allowed) throw forbidden(permission);
}
