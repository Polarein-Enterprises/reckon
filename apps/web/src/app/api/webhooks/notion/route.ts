import { handleNotionWebhook } from "@/server/notion/webhook";

// Under cacheComponents a POST handler is always dynamic. Node runtime: uses node:crypto and postgres.
// Processing is queued (pg-boss `notion.webhook`), not run in this process.
export async function POST(req: Request) {
  return handleNotionWebhook(req);
}
