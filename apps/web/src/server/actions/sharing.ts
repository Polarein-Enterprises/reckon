"use server";

import { unstable_rethrow } from "next/navigation";
import { log } from "../log";
import type { Result } from "../result";
import { ServiceError } from "../result";
import { acceptInvitation as acceptInvitationService, type AcceptedInvitation } from "../services/invitations";
import * as sharing from "../services/sharing";
import { getSession } from "../session";
import { runAction } from "./run";

/** The raw token is in the result once and cannot be fetched again; listings never carry it. */
export async function createShareLink(input: unknown): Promise<Result<sharing.CreatedShareLink>> {
  return runAction(input, {
    schema: sharing.createShareLinkInput,
    handler: ({ tx, ctx, input }) =>
      sharing.createShareLink(tx, ctx, input.projectId, {
        label: input.label,
        hideNames: input.hideNames,
        hideTaskDetails: input.hideTaskDetails,
        dialAndMilestonesOnly: input.dialAndMilestonesOnly,
        password: input.password,
        expiresAt: input.expiresAt,
      }),
    after: (d) => ({ projectId: d.link.projectId }),
  });
}

export async function updateShareLink(input: unknown): Promise<Result<sharing.ShareLinkDTO>> {
  return runAction(input, {
    schema: sharing.updateShareLinkInput,
    handler: ({ tx, ctx, input }) => {
      const { shareLinkId, ...patch } = input;
      return sharing.updateShareLink(tx, ctx, shareLinkId, patch);
    },
    after: (d) => ({ projectId: d.projectId }),
  });
}

export async function revokeShareLink(input: unknown): Promise<Result<sharing.ShareLinkDTO>> {
  return runAction(input, {
    schema: sharing.shareLinkIdInput,
    handler: ({ tx, ctx, input }) => sharing.revokeShareLink(tx, ctx, input.shareLinkId),
    after: (d) => ({ projectId: d.projectId }),
  });
}

export async function inviteToProject(input: unknown): Promise<Result<sharing.InviteResult>> {
  return runAction(input, {
    schema: sharing.inviteInput,
    handler: ({ tx, ctx, input }) => sharing.inviteToProject(tx, ctx, input.projectId, input.email, input.role),
    after: (_d, input) => ({ projectId: input.projectId }),
  });
}

export async function removeProjectMember(input: unknown): Promise<Result<{ removed: boolean }>> {
  return runAction(input, {
    schema: sharing.removeMemberInput,
    handler: ({ tx, ctx, input }) => sharing.removeProjectMember(tx, ctx, input.projectId, input.userId),
    after: (_d, input) => ({ projectId: input.projectId }),
  });
}

/** For a signed-in user. The invited email must match the signed-in email. */
export async function acceptInvitation(input: unknown): Promise<Result<AcceptedInvitation>> {
  const parsed = sharing.acceptInvitationInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: { code: "validation", message: "That invitation link is not valid." } };
  }
  const session = await getSession();
  if (!session) return { ok: false, error: { code: "unauthenticated", message: "Sign in to accept the invitation." } };
  try {
    const data = await acceptInvitationService(parsed.data.token, {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
    });
    return { ok: true, data };
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof ServiceError) return { ok: false, error: { code: err.code, message: err.message } };
    log.error("acceptInvitation failed", { userId: session.user.id, err });
    return { ok: false, error: { code: "internal", message: "Something went wrong on our side. Try again." } };
  }
}
