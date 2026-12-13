"use server";

import { z } from "zod";
import type { Result } from "../result";
import * as n from "../services/notifications";
import { runAction } from "./run";

/** The caller's notifications, newest first, keyset-paged (pass nextCursor back as cursor). */
export async function listNotifications(input: unknown): Promise<Result<n.NotificationPage>> {
  return runAction(input ?? {}, {
    schema: n.listNotificationsInput,
    handler: ({ tx, ctx, input }) => n.listNotifications(tx, ctx, input),
  });
}

export async function unreadNotificationCount(): Promise<Result<number>> {
  return runAction({}, { schema: z.object({}), handler: ({ tx, ctx }) => n.unreadCount(tx, ctx) });
}

/** Returns the new unread count. */
export async function markNotificationsRead(input: unknown): Promise<Result<number>> {
  return runAction(input, { schema: n.markReadInput, handler: ({ tx, ctx, input }) => n.markRead(tx, ctx, input) });
}

/** Recipient only; returns the new unread count. */
export async function markNotificationsUnread(input: unknown): Promise<Result<number>> {
  return runAction(input, { schema: n.markReadInput, handler: ({ tx, ctx, input }) => n.markUnread(tx, ctx, input) });
}

export async function markAllNotificationsRead(): Promise<Result<number>> {
  return runAction({}, { schema: z.object({}), handler: ({ tx, ctx }) => n.markAllRead(tx, ctx) });
}
