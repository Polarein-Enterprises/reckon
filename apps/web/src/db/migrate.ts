import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { ensurePgBoss } from "./pgboss";

/**
 * Runs drizzle migrations as the owner role, re-applies RLS and grants so tables added by
 * later drizzle-kit migrations are covered, then installs pg-boss and its queues. Safe to
 * run repeatedly.
 */
export async function runMigrations(ownerUrl: string, migrationsFolder?: string) {
  const client = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(client), {
      migrationsFolder: migrationsFolder ?? path.resolve(process.cwd(), "drizzle"),
    });
    await client`call public.reckon_apply_security()`;
  } finally {
    await client.end({ timeout: 5 });
  }
  // pg-boss schema and queues (DDL as owner), then grants to the app role.
  await ensurePgBoss(ownerUrl);
}
