import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { getEnv } from "../server/env";
import * as schema from "./schema";

/** Connects as reckon_app (DATABASE_URL): owns nothing, subject to forced RLS. */
type Client = ReturnType<typeof postgres>;
const g = globalThis as unknown as { __reckonSql?: Client; __reckonQueryObserver?: (query: string) => void };

/** Test hook: called with the text of every statement sent to Postgres (BEGIN, set_config, COMMIT included). */
export function setQueryObserver(fn: ((query: string) => void) | undefined) {
  g.__reckonQueryObserver = fn;
}

export function getSql(): Client {
  return (g.__reckonSql ??= postgres(getEnv().DATABASE_URL, {
    max: 10,
    idle_timeout: 20,
    onnotice: () => {},
    debug: (_conn, query) => g.__reckonQueryObserver?.(query),
  }));
}

let _db: ReturnType<typeof makeDb> | undefined;
const makeDb = () => drizzle(getSql(), { schema });

/**
 * Unscoped Drizzle handle. Only for Better Auth's global tables and for `withWorkspace`
 * internals. Application queries must go through `withWorkspace` (src/db/rls.ts).
 */
export function getDb() {
  return (_db ??= makeDb());
}

export type Db = ReturnType<typeof getDb>;

export async function closeDb() {
  if (g.__reckonSql) {
    await g.__reckonSql.end({ timeout: 5 });
    g.__reckonSql = undefined;
    _db = undefined;
  }
}
