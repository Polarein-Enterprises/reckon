import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { activityLog, integrations, notionWebhookSlots } from "../../db/schema";
import { decrypt } from "../crypto";

/**
 * The admin's side of webhook verification (RF1).
 *
 *   start    -> a pending slot for ONE integration, valid for SLOT_TTL_MS
 *   Notion's handshake POST arrives on this integration's URL (webhook-url.ts) while the slot is
 *               pending -> stored encrypted on that one slot
 *               (app_notion_store_handshake, the unauthenticated side, in webhook.ts) -> `received`
 *   reveal   -> the admin copies the token into Notion's "Verify" dialog (each reveal is audited)
 *   confirm  -> the admin types/clicks the last four characters they saw -> `confirmed`
 *
 * Only confirmed tokens verify signatures, and only for events that resolve to their own
 * integration. A handshake that arrives when no slot is pending is dropped.
 */
export const SLOT_TTL_MS = 10 * 60_000;
/** A received token can be confirmed for this long; after that the admin starts again. */
export const CONFIRM_WINDOW_MS = 60 * 60_000;

export type WebhookSetupState =
  | { status: "none" }
  | { status: "pending"; expiresAt: string }
  | { status: "expired" }
  | { status: "received"; last4: string; receivedAt: string }
  | { status: "confirmed"; last4: string; confirmedAt: string };

export class WebhookSetupError extends Error {
  constructor(
    message: string,
    readonly code: "not_found" | "bad_state" | "mismatch",
  ) {
    super(message);
  }
}

async function requireIntegration(tx: Tx, integrationId: string) {
  const [i] = await tx.select({ id: integrations.id, provider: integrations.provider, status: integrations.status }).from(integrations).where(eq(integrations.id, integrationId));
  if (!i || i.provider !== "notion" || i.status !== "active") throw new WebhookSetupError("That Notion connection is gone or disconnected.", "not_found");
}

/** Opens a slot for this integration (replacing an unfinished one). Does not touch a confirmed token. */
export async function startWebhookSetup(
  tx: Tx,
  input: { workspaceId: string; integrationId: string; userId: string },
  now: Date = new Date(),
): Promise<{ slotId: string; expiresAt: string }> {
  await requireIntegration(tx, input.integrationId);
  await tx
    .update(notionWebhookSlots)
    .set({ status: "cancelled" })
    .where(and(eq(notionWebhookSlots.integrationId, input.integrationId), inArray(notionWebhookSlots.status, ["pending", "received"])));
  const expiresAt = new Date(now.getTime() + SLOT_TTL_MS);
  const [row] = await tx
    .insert(notionWebhookSlots)
    .values({ workspaceId: input.workspaceId, integrationId: input.integrationId, status: "pending", expiresAt, createdByUserId: input.userId })
    .returning({ id: notionWebhookSlots.id });
  return { slotId: row.id, expiresAt: expiresAt.toISOString() };
}

/** What the setup panel shows. Never the token itself, only its last four characters. */
export async function getWebhookSetup(tx: Tx, integrationId: string, now: Date = new Date()): Promise<WebhookSetupState> {
  const rows = await tx
    .select()
    .from(notionWebhookSlots)
    .where(and(eq(notionWebhookSlots.integrationId, integrationId), inArray(notionWebhookSlots.status, ["pending", "received", "confirmed"])))
    .orderBy(desc(notionWebhookSlots.createdAt));
  const open = rows.find((r) => r.status !== "confirmed");
  const confirmed = rows.find((r) => r.status === "confirmed");
  if (open?.status === "pending") {
    return open.expiresAt > now ? { status: "pending", expiresAt: open.expiresAt.toISOString() } : confirmed ? confirmedState(confirmed) : { status: "expired" };
  }
  if (open?.status === "received" && open.tokenLast4 && open.receivedAt) {
    return { status: "received", last4: open.tokenLast4, receivedAt: open.receivedAt.toISOString() };
  }
  return confirmed ? confirmedState(confirmed) : { status: "none" };
}

function confirmedState(r: typeof notionWebhookSlots.$inferSelect): WebhookSetupState {
  return { status: "confirmed", last4: r.tokenLast4 ?? "", confirmedAt: (r.confirmedAt ?? r.createdAt).toISOString() };
}

async function receivedSlot(tx: Tx, integrationId: string, now: Date) {
  const [slot] = await tx
    .select()
    .from(notionWebhookSlots)
    .where(and(eq(notionWebhookSlots.integrationId, integrationId), eq(notionWebhookSlots.status, "received")))
    .orderBy(desc(notionWebhookSlots.createdAt))
    .limit(1);
  if (!slot?.encryptedToken || !slot.receivedAt) throw new WebhookSetupError("No verification token has arrived. Start the setup again.", "bad_state");
  if (now.getTime() - slot.receivedAt.getTime() > CONFIRM_WINDOW_MS) throw new WebhookSetupError("The token arrived more than an hour ago. Start the setup again.", "bad_state");
  return slot;
}

/** The received token in clear text, to paste into Notion's Verify dialog. Only while the slot is `received`. */
export async function revealWebhookToken(
  tx: Tx,
  integrationId: string,
  actor: { workspaceId: string; userId: string },
  now: Date = new Date(),
): Promise<string> {
  const slot = await receivedSlot(tx, integrationId, now);
  const token = decrypt(slot.encryptedToken as string);
  // Every reveal is audited in the same transaction (RV6): who, when (created_at), which integration and
  // slot. Never the token or any part of it. If the row cannot be written, nothing is revealed.
  await tx.insert(activityLog).values({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    action: "notion.webhook_token_revealed",
    entityType: "integration",
    entityId: integrationId,
    details: { slotId: slot.id },
    createdAt: now,
  });
  return token;
}

/** The admin saw the last four characters and says they match: the token now verifies events for this integration. */
export async function confirmWebhookToken(tx: Tx, input: { integrationId: string; last4: string }, now: Date = new Date()): Promise<void> {
  const slot = await receivedSlot(tx, input.integrationId, now);
  if (slot.tokenLast4 !== input.last4) throw new WebhookSetupError("Those characters do not match the token that arrived.", "mismatch");
  await tx
    .update(notionWebhookSlots)
    .set({ status: "cancelled" })
    .where(and(eq(notionWebhookSlots.integrationId, input.integrationId), eq(notionWebhookSlots.status, "confirmed")));
  await tx.update(notionWebhookSlots).set({ status: "confirmed", confirmedAt: now }).where(eq(notionWebhookSlots.id, slot.id));
}

/** Drops an unfinished slot, or removes the confirmed token (events then stop verifying). */
export async function cancelWebhookSetup(tx: Tx, integrationId: string): Promise<void> {
  await tx
    .update(notionWebhookSlots)
    .set({ status: "cancelled" })
    .where(and(eq(notionWebhookSlots.integrationId, integrationId), inArray(notionWebhookSlots.status, ["pending", "received", "confirmed"])));
}
