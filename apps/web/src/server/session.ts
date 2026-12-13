import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { listUserWorkspaces, withWorkspace, type UserWorkspace } from "../db/rls";
import { getAuth } from "./auth";
import { getEnv } from "./env";
import { isPhase2Active } from "./services/workspace";

export const SIGN_IN_PATH = "/sign-in";

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
}

export interface WorkspaceAccess {
  userId: string;
  workspaceId: string;
  role: UserWorkspace["role"];
}

/** The signed-in session, or null. Cached per request. */
export const getSession = cache(async () => {
  // headers() first: it marks the render dynamic, so `next build` (which has no runtime env, as in
  // the Dockerfile) never reaches getAuth() and its env validation while prerendering.
  const requestHeaders = await headers();
  return getAuth().api.getSession({ headers: requestHeaders });
});

/** Redirects to sign-in when there is no session. */
export async function requireUser(): Promise<SessionUser> {
  const s = await getSession();
  if (!s) redirect(SIGN_IN_PATH);
  return s.user;
}

const workspacesFor = cache((userId: string) => listUserWorkspaces(userId));

/**
 * The user's workspace and role. Phase 1 has one workspace per user, so this takes the
 * oldest membership. (A workspace switcher would pass a chosen id and check it is in the list.)
 */
export async function requireWorkspace(): Promise<WorkspaceAccess> {
  const user = await requireUser();
  const list = await workspacesFor(user.id);
  const first = list[0];
  if (!first) {
    // A user without a membership cannot use the app; the after-create hook normally prevents this.
    redirect(SIGN_IN_PATH);
  }
  return { userId: user.id, workspaceId: first.workspaceId, role: first.role };
}

export interface Account {
  user: SessionUser;
  /** `phase2`: FEATURE_PHASE2 is set and the workspace setting is on (nav items for Phase 2 pages). */
  workspace: { id: string; name: string; role: UserWorkspace["role"]; phase2: boolean } | null;
}

/**
 * What the app frame shows: the signed-in user and their workspace name. Null when signed out
 * (it never redirects, so a Client Component can read it through a promise). Cached per request.
 */
export const getAccount = cache(async (): Promise<Account | null> => {
  const s = await getSession();
  if (!s) return null;
  const first = (await workspacesFor(s.user.id))[0];
  // One small read, and only when the env flag is on, so Phase 1 servers pay nothing.
  const phase2 =
    first && getEnv().FEATURE_PHASE2
      ? await withWorkspace({ workspaceId: first.workspaceId, userId: s.user.id }, (tx) => isPhase2Active(tx, first.workspaceId), { readOnly: true }).catch(() => false)
      : false;
  return {
    user: { id: s.user.id, name: s.user.name, email: s.user.email, image: s.user.image },
    workspace: first ? { id: first.workspaceId, name: first.workspaceName, role: first.role, phase2 } : null,
  };
});

/**
 * Like requireWorkspace, but for route handlers: returns null instead of redirecting, so the
 * handler can answer 401 as JSON.
 */
export async function getWorkspaceAccess(): Promise<WorkspaceAccess | null> {
  const s = await getSession();
  if (!s) return null;
  const first = (await workspacesFor(s.user.id))[0];
  return first ? { userId: s.user.id, workspaceId: first.workspaceId, role: first.role } : null;
}
