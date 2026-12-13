import postgres from "postgres";
import { runMigrations } from "../../src/db/migrate";

const OWNER_URL =
  process.env.TEST_DATABASE_OWNER_URL ?? "postgres://reckon_owner:owner_dev_pw@localhost:5432/reckon_test";

async function truncateAll() {
  const sql = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  try {
    // TRUNCATE is not subject to row security; cascade clears every workspace table.
    await sql.unsafe(`truncate table workspaces, "user" restart identity cascade`);
    // Not a workspace table (no workspace_id), so the cascade above misses it: stale windows would
    // carry over between runs (per-email OTP limits, per-route counters).
    await sql.unsafe(`truncate table rate_limits`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function setup() {
  await runMigrations(OWNER_URL);
  await truncateAll();
}

export async function teardown() {
  await truncateAll();
}
