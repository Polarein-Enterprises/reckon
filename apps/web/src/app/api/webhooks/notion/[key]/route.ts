import { handleNotionWebhook } from "@/server/notion/webhook";
import { parseWebhookPathKey } from "@/server/notion/webhook-url";

/**
 * Per-integration webhook URL (the one Settings shows). The key binds Notion's handshake to this
 * integration's pending setup slot; an unknown key is a 404 and touches nothing.
 */
export async function POST(req: Request, ctx: { params: Promise<{ key: string }> }) {
  const integrationId = parseWebhookPathKey((await ctx.params).key);
  if (!integrationId) return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } });
  return handleNotionWebhook(req, { integrationId });
}
