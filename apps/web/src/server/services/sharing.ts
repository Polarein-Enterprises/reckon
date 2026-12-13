import "server-only";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import { invitations, projectMembers, projects, shareLinks, user } from "../../db/schema";
import { generateToken, hashPassword, hashToken } from "../crypto";
import { appUrl } from "../env";
import { sendEmail } from "../email";
import { log } from "../log";
import { conflict, notFound } from "../result";
import { logActivity } from "./activity";
import { assertCan } from "./authz";
import type { Ctx } from "./types";
import { uuid } from "./schemas";

/* ------------------------------------------------------------- inputs */

const password = z.string().min(8, "Use at least 8 characters").max(200);
const expiresAt = z.coerce.date().refine((d) => d.getTime() > Date.now(), "The expiry must be in the future");

export const createShareLinkInput = z.object({
  projectId: uuid,
  label: z.string().trim().max(80).nullish(),
  hideNames: z.boolean().default(false),
  hideTaskDetails: z.boolean().default(false),
  dialAndMilestonesOnly: z.boolean().default(false),
  password: password.nullish(),
  expiresAt: expiresAt.nullish(),
});
export type CreateShareLinkInput = z.input<typeof createShareLinkInput>;

export const updateShareLinkInput = z.object({
  shareLinkId: uuid,
  label: z.string().trim().max(80).nullish(),
  hideNames: z.boolean().optional(),
  hideTaskDetails: z.boolean().optional(),
  dialAndMilestonesOnly: z.boolean().optional(),
  /** A new password, or null to remove it. Omit to keep the current one. */
  password: password.nullish(),
  /** A new expiry, or null for none. Omit to keep the current one. */
  expiresAt: expiresAt.nullish(),
});

export const shareLinkIdInput = z.object({ shareLinkId: uuid });
export const projectIdOnly = z.object({ projectId: uuid });

export const inviteInput = z.object({
  projectId: uuid,
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address")),
  role: z.enum(["viewer", "editor"]),
});
export const removeMemberInput = z.object({ projectId: uuid, userId: uuid });
export const acceptInvitationInput = z.object({ token: z.string().min(20).max(200) });

/* ---------------------------------------------------------------- DTOs */

/** Never carries the token or the password hash. */
export interface ShareLinkDTO {
  id: string;
  projectId: string;
  label: string | null;
  hideNames: boolean;
  hideTaskDetails: boolean;
  dialAndMilestonesOnly: boolean;
  hasPassword: boolean;
  expiresAt: string | null;
  viewCount: number;
  lastViewedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

type LinkRow = typeof shareLinks.$inferSelect;

const toDTO = (l: LinkRow): ShareLinkDTO => ({
  id: l.id,
  projectId: l.projectId,
  label: l.label,
  hideNames: l.hideNames,
  hideTaskDetails: l.hideTaskDetails,
  dialAndMilestonesOnly: l.dialOnly,
  hasPassword: l.passwordHash !== null,
  expiresAt: l.expiresAt ? l.expiresAt.toISOString() : null,
  viewCount: l.viewCount,
  lastViewedAt: l.lastViewedAt ? l.lastViewedAt.toISOString() : null,
  revokedAt: l.revokedAt ? l.revokedAt.toISOString() : null,
  createdAt: l.createdAt.toISOString(),
});

export interface CreatedShareLink {
  link: ShareLinkDTO;
  /** The raw token. Returned once; only its SHA-256 is stored. */
  token: string;
  url: string;
}

export const shareUrl = (token: string) => `${appUrl().replace(/\/$/, "")}/s/${token}`;

/* ------------------------------------------------------------ services */

export async function createShareLink(
  tx: Tx,
  ctx: Ctx,
  projectId: string,
  opts: {
    label?: string | null;
    hideNames?: boolean;
    hideTaskDetails?: boolean;
    dialAndMilestonesOnly?: boolean;
    password?: string | null;
    expiresAt?: Date | null;
  } = {},
): Promise<CreatedShareLink> {
  await assertCan(tx, ctx, "project.share", projectId);
  const token = generateToken(32);
  const [row] = await tx
    .insert(shareLinks)
    .values({
      workspaceId: ctx.workspaceId,
      projectId,
      label: opts.label ? opts.label : null,
      tokenHash: hashToken(token),
      hideNames: opts.hideNames ?? false,
      hideTaskDetails: opts.hideTaskDetails ?? false,
      dialOnly: opts.dialAndMilestonesOnly ?? false,
      passwordHash: opts.password ? await hashPassword(opts.password) : null,
      expiresAt: opts.expiresAt ?? null,
      createdByUserId: ctx.userId,
    })
    .returning();
  await logActivity(tx, ctx, { projectId, action: "share_link.created", entityType: "share_link", entityId: row.id });
  return { link: toDTO(row), token, url: shareUrl(token) };
}

export async function listShareLinks(tx: Tx, ctx: Ctx, projectId: string): Promise<ShareLinkDTO[]> {
  await assertCan(tx, ctx, "project.share", projectId);
  const rows = await tx
    .select()
    .from(shareLinks)
    .where(and(eq(shareLinks.workspaceId, ctx.workspaceId), eq(shareLinks.projectId, projectId)))
    .orderBy(desc(shareLinks.createdAt));
  return rows.map(toDTO);
}

async function loadLink(tx: Tx, ctx: Ctx, shareLinkId: string): Promise<LinkRow> {
  const [row] = await tx
    .select()
    .from(shareLinks)
    .where(and(eq(shareLinks.workspaceId, ctx.workspaceId), eq(shareLinks.id, shareLinkId)))
    .limit(1);
  if (!row) throw notFound("Share link");
  await assertCan(tx, ctx, "project.share", row.projectId);
  return row;
}

export async function updateShareLink(
  tx: Tx,
  ctx: Ctx,
  shareLinkId: string,
  patch: {
    label?: string | null;
    hideNames?: boolean;
    hideTaskDetails?: boolean;
    dialAndMilestonesOnly?: boolean;
    password?: string | null;
    expiresAt?: Date | null;
  },
): Promise<ShareLinkDTO> {
  const link = await loadLink(tx, ctx, shareLinkId);
  if (link.revokedAt) throw conflict("This link is revoked. Create a new one instead.");
  const set: Partial<typeof shareLinks.$inferInsert> = {};
  if (patch.label !== undefined) set.label = patch.label ? patch.label : null;
  if (patch.hideNames !== undefined) set.hideNames = patch.hideNames;
  if (patch.hideTaskDetails !== undefined) set.hideTaskDetails = patch.hideTaskDetails;
  if (patch.dialAndMilestonesOnly !== undefined) set.dialOnly = patch.dialAndMilestonesOnly;
  if (patch.password !== undefined) set.passwordHash = patch.password ? await hashPassword(patch.password) : null;
  if (patch.expiresAt !== undefined) set.expiresAt = patch.expiresAt;
  if (Object.keys(set).length === 0) return toDTO(link);
  const [row] = await tx
    .update(shareLinks)
    .set(set)
    .where(and(eq(shareLinks.workspaceId, ctx.workspaceId), eq(shareLinks.id, shareLinkId)))
    .returning();
  await logActivity(tx, ctx, {
    projectId: link.projectId,
    action: "share_link.updated",
    entityType: "share_link",
    entityId: link.id,
    details: { fields: Object.keys(set) },
  });
  return toDTO(row);
}

/** Immediate: the public path checks revoked_at on every request. Idempotent. */
export async function revokeShareLink(tx: Tx, ctx: Ctx, shareLinkId: string): Promise<ShareLinkDTO> {
  const link = await loadLink(tx, ctx, shareLinkId);
  if (link.revokedAt) return toDTO(link);
  const [row] = await tx
    .update(shareLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(shareLinks.workspaceId, ctx.workspaceId), eq(shareLinks.id, shareLinkId)))
    .returning();
  await logActivity(tx, ctx, {
    projectId: link.projectId,
    action: "share_link.revoked",
    entityType: "share_link",
    entityId: link.id,
  });
  return toDTO(row);
}

/* ------------------------------------------------------------- invites */

const INVITE_TTL_MS = 7 * 86_400_000;

export interface InviteResult {
  invitationId: string;
  email: string;
  role: "viewer" | "editor";
  expiresAt: string;
}

/**
 * Creates an invitation (hashed token, 7-day expiry) and emails the accept link. Only the
 * hash is stored. Inviting the same address again replaces the earlier pending invite.
 */
export async function inviteToProject(
  tx: Tx,
  ctx: Ctx,
  projectId: string,
  email: string,
  role: "viewer" | "editor",
): Promise<InviteResult> {
  await assertCan(tx, ctx, "project.share", projectId);
  const clean = email.trim().toLowerCase();
  const [project] = await tx
    .select({ name: projects.name })
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)))
    .limit(1);
  if (!project) throw notFound("Project");

  await tx
    .delete(invitations)
    .where(
      and(
        eq(invitations.workspaceId, ctx.workspaceId),
        eq(invitations.projectId, projectId),
        eq(invitations.email, clean),
        isNull(invitations.acceptedAt),
      ),
    );
  const token = generateToken(32);
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  const [row] = await tx
    .insert(invitations)
    .values({
      workspaceId: ctx.workspaceId,
      email: clean,
      projectId,
      role,
      tokenHash: hashToken(token),
      invitedByUserId: ctx.userId,
      expiresAt,
    })
    .returning();
  await logActivity(tx, ctx, {
    projectId,
    action: "project.invited",
    entityType: "invitation",
    entityId: row.id,
    details: { role },
  });

  const url = `${appUrl().replace(/\/$/, "")}/invite/${token}`;
  await sendEmail(
    clean,
    `You were invited to ${project.name} on Reckon`,
    `You can ${role === "editor" ? "edit" : "view"} the project "${project.name}" on Reckon.\n\nAccept the invitation: ${url}\n\nThe link works for 7 days and only for this email address.`,
  );
  log.debug("invite created", { invitationId: row.id, projectId });
  return { invitationId: row.id, email: clean, role, expiresAt: expiresAt.toISOString() };
}

export interface ProjectMemberDTO {
  userId: string;
  name: string;
  email: string;
  role: "viewer" | "editor";
  addedAt: string;
}

export interface PendingInviteDTO {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
}

export async function listProjectMembers(tx: Tx, ctx: Ctx, projectId: string): Promise<ProjectMemberDTO[]> {
  await assertCan(tx, ctx, "project.share", projectId);
  const rows = await tx
    .select({
      userId: projectMembers.userId,
      name: user.name,
      email: user.email,
      role: projectMembers.role,
      createdAt: projectMembers.createdAt,
    })
    .from(projectMembers)
    .innerJoin(user, eq(user.id, projectMembers.userId))
    .where(and(eq(projectMembers.workspaceId, ctx.workspaceId), eq(projectMembers.projectId, projectId)))
    .orderBy(asc(projectMembers.createdAt));
  return rows.map((r) => ({ userId: r.userId, name: r.name, email: r.email, role: r.role, addedAt: r.createdAt.toISOString() }));
}

export async function listPendingInvites(tx: Tx, ctx: Ctx, projectId: string): Promise<PendingInviteDTO[]> {
  await assertCan(tx, ctx, "project.share", projectId);
  const rows = await tx
    .select()
    .from(invitations)
    .where(
      and(eq(invitations.workspaceId, ctx.workspaceId), eq(invitations.projectId, projectId), isNull(invitations.acceptedAt)),
    )
    .orderBy(asc(invitations.createdAt));
  return rows
    .filter((r) => r.expiresAt.getTime() > Date.now())
    .map((r) => ({ id: r.id, email: r.email, role: r.role, expiresAt: r.expiresAt.toISOString() }));
}

/** Removes the project-level grant. The person stays a workspace member. */
export async function removeProjectMember(tx: Tx, ctx: Ctx, projectId: string, userId: string): Promise<{ removed: boolean }> {
  await assertCan(tx, ctx, "project.share", projectId);
  const gone = await tx
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.workspaceId, ctx.workspaceId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    )
    .returning({ id: projectMembers.id });
  if (gone.length === 0) throw notFound("Project member");
  await logActivity(tx, ctx, {
    projectId,
    action: "project.member_removed",
    entityType: "user",
    entityId: userId,
  });
  return { removed: true };
}
