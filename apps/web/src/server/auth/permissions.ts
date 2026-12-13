/**
 * The single permission matrix. Pure: no I/O, so it is unit-tested per role.
 * Services call `can()` (via `assertCan` in services/authz.ts) after loading the user's
 * project-level override from project_members.
 */
export const ROLES = ["founder", "admin", "team_lead", "member", "viewer", "guest"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "project.create",
  "project.edit",
  "project.delete",
  "project.share",
  "task.edit",
  "checkin.create",
  "score.viewOthers",
  "leaderboard.view",
  "workspace.settings",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** project_members.role: a per-project override of the workspace role. */
export type ProjectRole = "viewer" | "editor";

/**
 * `score.viewOthers` is founder only (DECISIONS.md, "founders' score view"): admins and team leads run the
 * workspace and its projects but see only their own score.
 */
const MATRIX: Record<Role, ReadonlySet<Permission>> = {
  founder: new Set(PERMISSIONS),
  admin: new Set(PERMISSIONS.filter((p) => p !== "score.viewOthers")),
  team_lead: new Set<Permission>([
    "project.create",
    "project.edit",
    "project.share",
    "task.edit",
    "checkin.create",
    "leaderboard.view",
  ]),
  member: new Set<Permission>(["project.create", "task.edit", "checkin.create", "leaderboard.view"]),
  viewer: new Set<Permission>(["leaderboard.view"]),
  guest: new Set<Permission>(),
};

/** What a project-level `editor` grant adds on that one project. Never delete, share or settings. */
const EDITOR_GRANT: ReadonlySet<Permission> = new Set<Permission>(["project.edit", "task.edit", "checkin.create"]);
/** What a project owner may do on their own project even as a plain member. */
const OWNER_GRANT = EDITOR_GRANT;
/** What a project-level `viewer` override removes for members and team leads on that project. */
const VIEWER_REVOKES: ReadonlySet<Permission> = new Set<Permission>([
  "project.edit",
  "task.edit",
  "checkin.create",
  "project.share",
]);

export interface PermissionContext {
  /** project_members override for this user on the project in question. */
  projectRole?: ProjectRole | null;
  /** The user owns the project (projects.owner_user_id). */
  isOwner?: boolean;
}

/**
 * Workspace role decides the base set. On one project:
 * - founder and admin always keep their full set (a viewer override cannot lock them out);
 * - `editor` adds project.edit, task.edit and checkin.create;
 * - `viewer` removes project.edit, task.edit, checkin.create and project.share;
 * - the project owner gets the editor set unless a viewer override says otherwise.
 */
export function can(role: Role, permission: Permission, ctx: PermissionContext = {}): boolean {
  const base = MATRIX[role].has(permission);
  if (role === "founder" || role === "admin") return base;
  if (ctx.projectRole === "viewer") return base && !VIEWER_REVOKES.has(permission);
  if (base) return true;
  if (ctx.projectRole === "editor" && EDITOR_GRANT.has(permission)) return true;
  if (ctx.isOwner && OWNER_GRANT.has(permission)) return true;
  return false;
}

export function permissionsFor(role: Role, ctx: PermissionContext = {}): Permission[] {
  return PERMISSIONS.filter((p) => can(role, p, ctx));
}
