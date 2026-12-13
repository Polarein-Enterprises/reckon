import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { resolveInvitation, withWorkspace } from "../../db/rls";
import { invitations, memberships, people, projectMembers } from "../../db/schema";
import { hashToken } from "../crypto";
import { conflict, notFound, ServiceError } from "../result";

export interface AcceptedInvitation {
  workspaceId: string;
  projectId: string | null;
  role: string;
}

/**
 * Accepts an invitation for a signed-in user. The invitee has no workspace context yet, so
 * the token is resolved through the app_resolve_invitation definer function (null for an
 * unknown, already accepted or expired token). The signed-in email must match the invited
 * one. Adds a `guest` workspace membership (an existing membership is never changed) and a
 * project_members row with the invited role, then marks the invitation accepted, all in one
 * transaction. Guest, not viewer or member: an invitation is to ONE project, and viewers read
 * every project while members edit every project (DECISIONS.md, review R2).
 */
export async function acceptInvitation(
  rawToken: string,
  who: { id: string; email: string; name: string },
): Promise<AcceptedInvitation> {
  const inv = await resolveInvitation(hashToken(rawToken));
  if (!inv) throw notFound("Invitation");
  if (inv.email.trim().toLowerCase() !== who.email.trim().toLowerCase()) {
    throw new ServiceError("forbidden", "This invitation was sent to a different email address. Sign in with that address to accept it.");
  }

  return withWorkspace({ workspaceId: inv.workspaceId, userId: who.id }, async (tx) => {
    const claimed = await tx
      .update(invitations)
      .set({ acceptedAt: new Date() })
      .where(and(eq(invitations.workspaceId, inv.workspaceId), eq(invitations.id, inv.invitationId), isNull(invitations.acceptedAt)))
      .returning({ id: invitations.id });
    if (claimed.length === 0) throw conflict("This invitation was already used.");

    const projectRole = inv.role === "editor" ? "editor" : "viewer";
    // Project invitations only (inviteInput requires a project). Without one there is nothing to scope to.
    const workspaceRole: typeof memberships.$inferInsert.role = inv.projectId ? "guest" : "viewer";

    await tx
      .insert(memberships)
      .values({ workspaceId: inv.workspaceId, userId: who.id, role: workspaceRole })
      .onConflictDoNothing();
    await tx
      .insert(people)
      .values({ workspaceId: inv.workspaceId, userId: who.id, displayName: who.name || who.email.split("@")[0], email: who.email })
      .onConflictDoNothing();
    if (inv.projectId) {
      await tx
        .insert(projectMembers)
        .values({ workspaceId: inv.workspaceId, projectId: inv.projectId, userId: who.id, role: projectRole })
        .onConflictDoUpdate({
          target: [projectMembers.projectId, projectMembers.userId],
          set: { role: projectRole },
        });
    }
    return { workspaceId: inv.workspaceId, projectId: inv.projectId, role: inv.role };
  });
}
