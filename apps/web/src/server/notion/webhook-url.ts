import "server-only";
import { createHmac } from "node:crypto";
import { safeEqual } from "../crypto";
import { appUrl, getEnv } from "../env";

/**
 * Per-integration webhook endpoint: /api/webhooks/notion/{integrationId}.{mac}. The mac is an HMAC of
 * the integration id under the server secret, so the path cannot be guessed from the (non-secret)
 * id. Notion's handshake POST on this path can only reach this integration's pending setup slot
 * (migration 0011); a handshake on the bare /api/webhooks/notion path is dropped.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function mac(integrationId: string): string {
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET).update(`notion-webhook-url:${integrationId}`).digest("base64url").slice(0, 32);
}

export function webhookPathKey(integrationId: string): string {
  return `${integrationId}.${mac(integrationId)}`;
}

/** The integration id when the key is one we issued, else null. */
export function parseWebhookPathKey(key: string): string | null {
  const dot = key.indexOf(".");
  if (dot !== 36) return null;
  const id = key.slice(0, dot).toLowerCase();
  if (!UUID_RE.test(id)) return null;
  return safeEqual(key.slice(dot + 1), mac(id)) ? id : null;
}

export function notionWebhookEndpoint(integrationId: string): string {
  return `${appUrl().replace(/\/$/, "")}/api/webhooks/notion/${webhookPathKey(integrationId)}`;
}
