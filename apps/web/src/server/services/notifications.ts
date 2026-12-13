import "server-only";
import { and, count, desc, eq, inArray, isNotNull, isNull, like, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import { notifications, people, user } from "../../db/schema";
import { invalid } from "../result";
import { toNotificationDTO, type NotificationDTO } from "./dto";
import { uuid } from "./schemas";
import type { Ctx } from "./types";

/*
 * The in-app notification centre. Every read and write is the caller's own rows: filtered by user_id here, and the
 * recipient_only policies (migration 0017) refuse any other row in Postgres.
 */

/**
 * A user's name as people see it: their person's display name in this workspace (what mentions show), else their
 * account name, else the local part of their email (accounts made by sign-in code may have no name). Needs `user` and
 * `people` joined.
 */
export const shownName = sql<string | null>`coalesce(nullif(btrim(${people.displayName}), ''), nullif(btrim(${user.name}), ''), split_part(${user.email}, '@', 1))`;

export interface NewNotification {
  userId: string;
  kind: string;
  title: string;
  body?: string | null;
  projectId?: string | null;
  taskId?: string | null;
  requestId?: string | null;
}

/** Insert notifications from the acting user (never to themselves). */
export async function notify(tx: Tx, ctx: Ctx, rows: NewNotification[], at = new Date()): Promise<number> {
  const seen = new Set<string>();
  const values = rows.filter((r) => r.userId !== ctx.userId && !seen.has(r.userId) && seen.add(r.userId));
  if (values.length === 0) return 0;
  await tx.insert(notifications).values(
    values.map((r) => ({
      workspaceId: ctx.workspaceId,
      userId: r.userId,
      actorUserId: ctx.userId,
      projectId: r.projectId ?? null,
      taskId: r.taskId ?? null,
      requestId: r.requestId ?? null,
      kind: r.kind,
      title: r.title,
      body: r.body ?? null,
      createdAt: at,
    })),
  );
  return values.length;
}

export const listNotificationsInput = z.object({
  /** From the previous page's nextCursor. */
  cursor: z.string().max(100).optional(),
  limit: z.number().int().min(1).max(50).default(20),
  /** "mentions" = kinds ending in ".mentioned". */
  filter: z.enum(["all", "unread", "mentions"]).default("all"),
});

export interface NotificationPage {
  items: NotificationDTO[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
  unread: number;
}

const encodeCursor = (n: { createdAt: Date; id: string }) => `${n.createdAt.toISOString()}_${n.id}`;
function decodeCursor(c: string): { at: Date; id: string } {
  const [at = "", id = ""] = c.split("_");
  const d = new Date(at);
  if (Number.isNaN(d.getTime()) || !uuid.safeParse(id).success) throw invalid("That page link is not valid.");
  return { at: d, id };
}

/** Newest first, keyset-paged on (created_at, id). */
export async function listNotifications(tx: Tx, ctx: Ctx, input: z.input<typeof listNotificationsInput> = {}): Promise<NotificationPage> {
  const { cursor, limit, filter } = listNotificationsInput.parse(input);
  const conds = [eq(notifications.workspaceId, ctx.workspaceId), eq(notifications.userId, ctx.userId)];
  if (filter === "unread") conds.push(isNull(notifications.readAt));
  if (filter === "mentions") conds.push(like(notifications.kind, "%.mentioned"));
  if (cursor) {
    const c = decodeCursor(cursor);
    conds.push(sql`(${notifications.createdAt}, ${notifications.id}) < (${c.at.toISOString()}::timestamptz, ${c.id}::uuid)`);
  }
  const rows = await tx
    .select({ n: notifications, actor: shownName })
    .from(notifications)
    .leftJoin(user, eq(user.id, notifications.actorUserId))
    .leftJoin(people, and(eq(people.workspaceId, notifications.workspaceId), eq(people.userId, notifications.actorUserId)))
    .where(and(...conds))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1)?.n;
  return {
    items: page.map((r) => toNotificationDTO(r.n, r.actor)),
    nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    unread: await unreadCount(tx, ctx),
  };
}

export async function unreadCount(tx: Tx, ctx: Ctx): Promise<number> {
  const [r] = await tx
    .select({ n: count() })
    .from(notifications)
    .where(and(eq(notifications.workspaceId, ctx.workspaceId), eq(notifications.userId, ctx.userId), isNull(notifications.readAt)));
  return Number(r?.n ?? 0);
}

export const markReadInput = z.object({ ids: z.array(uuid).min(1).max(100) });

/** Marks the caller's own notifications read; ids of anyone else's are ignored. Returns the new unread count. */
export async function markRead(tx: Tx, ctx: Ctx, input: z.input<typeof markReadInput>, at = new Date()): Promise<number> {
  const { ids } = markReadInput.parse(input);
  await tx
    .update(notifications)
    .set({ readAt: at })
    .where(and(eq(notifications.workspaceId, ctx.workspaceId), eq(notifications.userId, ctx.userId), inArray(notifications.id, ids), isNull(notifications.readAt)));
  return unreadCount(tx, ctx);
}

/** Marks the caller's own notifications unread again; ids of anyone else's are ignored. Returns the new unread count. */
export async function markUnread(tx: Tx, ctx: Ctx, input: z.input<typeof markReadInput>): Promise<number> {
  const { ids } = markReadInput.parse(input);
  await tx
    .update(notifications)
    .set({ readAt: null })
    .where(and(eq(notifications.workspaceId, ctx.workspaceId), eq(notifications.userId, ctx.userId), inArray(notifications.id, ids), isNotNull(notifications.readAt)));
  return unreadCount(tx, ctx);
}

export async function markAllRead(tx: Tx, ctx: Ctx, at = new Date()): Promise<number> {
  await tx
    .update(notifications)
    .set({ readAt: at })
    .where(and(eq(notifications.workspaceId, ctx.workspaceId), eq(notifications.userId, ctx.userId), isNull(notifications.readAt)));
  return 0;
}
