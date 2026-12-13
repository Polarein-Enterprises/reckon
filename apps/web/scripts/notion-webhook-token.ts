/**
 * Shows where a Notion webhook setup stands, for operators without the UI. Runs as the owner
 * role. Tokens are per integration now: pass the integration id. With `--confirm <last4>` it
 * confirms the received token (same rule as the app: the last four characters must match).
 *
 *   pnpm --filter @reckon/web exec tsx scripts/notion-webhook-token.ts <integration-uuid> [--confirm <last4>]
 *
 * Start the setup in the app first ("Set up webhook" opens a 10-minute slot): a handshake that
 * arrives with no pending slot is dropped. The token itself is never printed here.
 */
import { config } from "dotenv";
import postgres from "postgres";

config({ path: ".env.local", quiet: true });

const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  console.error("DATABASE_OWNER_URL is not set.");
  process.exit(1);
}
const integrationId = process.argv[2];
if (!integrationId) {
  console.error("Usage: notion-webhook-token.ts <integration-uuid> [--confirm <last4>]");
  process.exit(1);
}
const confirmIdx = process.argv.indexOf("--confirm");
const confirmLast4 = confirmIdx > 0 ? process.argv[confirmIdx + 1] : undefined;

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const rows = await sql<{ id: string; status: string; token_last4: string | null; expires_at: Date; received_at: Date | null }[]>`
    select id, status, token_last4, expires_at, received_at from notion_webhook_slots
    where integration_id = ${integrationId}::uuid and status in ('pending', 'received', 'confirmed')
    order by created_at desc`;
  if (!rows.length) {
    console.error("No setup for this integration. Click 'Set up webhook' in the app first.");
    process.exit(1);
  }
  for (const r of rows) {
    console.info(`${r.status}${r.token_last4 ? ` (token ends in ${r.token_last4})` : ""}${r.status === "pending" ? `, expires ${r.expires_at.toISOString()}` : ""}`);
  }
  const received = rows.find((r) => r.status === "received");
  if (confirmLast4 !== undefined) {
    if (!received) {
      console.error("No received token to confirm.");
      process.exit(1);
    }
    if (received.token_last4 !== confirmLast4) {
      console.error("The characters do not match the received token.");
      process.exit(1);
    }
    await sql`update notion_webhook_slots set status = 'cancelled' where integration_id = ${integrationId}::uuid and status = 'confirmed'`;
    await sql`update notion_webhook_slots set status = 'confirmed', confirmed_at = now() where id = ${received.id}`;
    console.info("Confirmed.");
  }
} finally {
  await sql.end({ timeout: 5 });
}
