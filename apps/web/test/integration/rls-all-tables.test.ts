import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withWorkspace } from "../../src/db/rls";
import { closeDb, pgError, seedWorkspace, type Seeded } from "./helpers";

// RF7: every table with a workspace_id column isolates workspaces. Introspects the catalog (so a
// table added later is covered automatically), builds a valid row in workspace B as the owner
// (parents first, following the foreign keys), then tries to see, insert, update and delete it
// from workspace A's context.

const OWNER_URL = process.env.DATABASE_OWNER_URL!;
type Row = Record<string, unknown>;
interface Col {
  name: string;
  udt: string;
  nullable: boolean;
  hasDefault: boolean;
  isEnum: boolean;
  generated: boolean;
}
interface Fk {
  cols: string[];
  refTable: string;
  refCols: string[];
}

let owner: ReturnType<typeof postgres>;
let A: Seeded;
let B: Seeded;
let tables: string[] = [];
const meta = new Map<string, { cols: Col[]; fks: Fk[]; pk: string[] }>();
const made = new Map<string, { values: Row; row: Row }>();
let counter = 0;

async function describeTable(t: string) {
  const hit = meta.get(t);
  if (hit) return hit;
  const cols = (await owner<Col[]>`
    select a.attname as name, ty.typname as udt, not a.attnotnull as nullable,
           (a.atthasdef or a.attgenerated <> '' or a.attidentity <> '') as "hasDefault",
           (ty.typtype = 'e') as "isEnum", (a.attgenerated <> '') as generated
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    join pg_type ty on ty.oid = a.atttypid
    where n.nspname = 'public' and c.relname = ${t} and a.attnum > 0 and not a.attisdropped
    order by a.attnum`);
  const fkRows = await owner<{ cols: string[]; ref_table: string; ref_cols: string[] }[]>`
    select array(select attname from pg_attribute where attrelid = con.conrelid and attnum = any (con.conkey) order by array_position(con.conkey, attnum)) as cols,
           rc.relname as ref_table,
           array(select attname from pg_attribute where attrelid = con.confrelid and attnum = any (con.confkey) order by array_position(con.confkey, attnum)) as ref_cols
    from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
    join pg_class rc on rc.oid = con.confrelid
    where con.contype = 'f' and n.nspname = 'public' and c.relname = ${t}`;
  const pkRows = await owner<{ col: string }[]>`
    select a.attname as col from pg_index i join pg_class c on c.oid = i.indrelid join pg_attribute a on a.attrelid = c.oid and a.attnum = any (i.indkey)
    where i.indisprimary and c.relname = ${t} and c.relnamespace = 'public'::regnamespace`;
  const m = { cols, fks: fkRows.map((r) => ({ cols: r.cols, refTable: r.ref_table, refCols: r.ref_cols })), pk: pkRows.map((r) => r.col) };
  meta.set(t, m);
  return m;
}

async function enumLabel(udt: string): Promise<string> {
  const [r] = await owner<{ l: string }[]>`select e.enumlabel as l from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = ${udt} order by e.enumsortorder limit 1`;
  return r.l;
}

async function scalar(c: Col, table: string): Promise<unknown> {
  counter += 1;
  if (c.isEnum) return enumLabel(c.udt);
  switch (c.udt) {
    case "uuid": return randomUUID();
    case "text": case "varchar": return `rls-${table}-${c.name}-${counter}`;
    case "int2": case "int4": case "int8": return 1;
    case "numeric": case "float4": case "float8": return 1;
    case "bool": return false;
    case "date": return "2026-01-01";
    case "timestamptz": case "timestamp": return "2026-01-01T00:00:00Z";
    case "jsonb": case "json": return "{}";
    default: throw new Error(`rls test: no generator for ${table}.${c.name} (${c.udt})`);
  }
}

/** Inserts one valid row of `t` into workspace B (parents first) and returns what was written and what came back. */
async function make(t: string, fresh = false): Promise<{ values: Row; row: Row }> {
  const cached = made.get(t);
  if (cached && !fresh) return cached;
  const { cols, fks } = await describeTable(t);
  const values: Row = {};
  const fkCols = new Set(fks.flatMap((f) => f.cols));
  const usedParents = new Set<string>();
  for (const fk of fks) {
    const required = fk.cols.some((c) => !cols.find((x) => x.name === c)!.nullable);
    if (!required || fk.refTable === t) continue; // optional (or self) references stay null
    // A second reference to the same parent table (task_dependencies: task and depends-on) gets its own row.
    const parent: { row: Row } = fk.refTable === "workspaces" ? { row: { id: B.workspaceId } } : await make(fk.refTable, usedParents.has(fk.refTable));
    usedParents.add(fk.refTable);
    fk.cols.forEach((c, i) => (values[c] = parent.row[fk.refCols[i]]));
  }
  for (const c of cols) {
    if (c.name in values || c.generated) continue;
    if (c.name === "workspace_id") values[c.name] = B.workspaceId;
    else if (!c.nullable && !c.hasDefault && !fkCols.has(c.name)) values[c.name] = await scalar(c, t);
    else if (!c.nullable && c.hasDefault && c.udt === "uuid" && c.name === "id") continue;
  }
  const names = Object.keys(values);
  const [row] = await owner.unsafe<Row[]>(
    `insert into "${t}" (${names.map((n) => `"${n}"`).join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")}) returning *`,
    names.map((n) => values[n]) as never[],
  );
  const out = { values, row };
  if (!made.has(t)) made.set(t, out);
  return out;
}

/** SQL literal for a value read back from Postgres (dates arrive as Date objects). */
const lit = (v: unknown) => (v === null || v === undefined ? "null" : `'${(v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v)).replace(/'/g, "''")}'`);
const inA = <T>(fn: Parameters<typeof withWorkspace<T>>[1]) => withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, fn);
const run = (tx: Parameters<Parameters<typeof withWorkspace>[1]>[0], q: string, params: unknown[] = []) =>
  tx.execute(sql.raw(params.reduce<string>((acc, p, i) => acc.replace(`$${i + 1}`, `'${String(p).replace(/'/g, "''")}'`), q)));

beforeAll(async () => {
  owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  A = await seedWorkspace("rls-a");
  B = await seedWorkspace("rls-b");
  // The owner is bound by FORCE ROW LEVEL SECURITY too: write as workspace B.
  await owner`select set_config('app.workspace_id', ${B.workspaceId}, false), set_config('app.user_id', '', false)`;
  tables = (
    await owner<{ t: string }[]>`select table_name as t from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id' and table_name <> 'workspaces' order by table_name`
  ).map((r) => r.t);
  for (const t of tables) await make(t);
});
afterAll(async () => {
  await owner.end({ timeout: 5 });
  await closeDb();
});

describe("every workspace table (RF7)", () => {
  it("finds the tables (a list this short means the introspection broke)", () => {
    expect(tables.length).toBeGreaterThan(25);
    expect(tables).toContain("tasks");
    expect(tables).toContain("notion_webhook_slots");
    expect(tables).toContain("milestone_forecasts");
    expect(tables).toContain("task_categories");
    expect(tables).toContain("task_recurrences");
  });

  it("has row level security enabled and forced, and a workspace_isolation policy", async () => {
    const rows = await owner<{ t: string; rls: boolean; forced: boolean; pol: string[] }[]>`
      select c.relname as t, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
             array(select polname from pg_policy p where p.polrelid = c.oid) as pol
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any (${[...tables, "workspaces"]})`;
    for (const r of rows) {
      expect(r.rls, `${r.t} rls`).toBe(true);
      expect(r.forced, `${r.t} forced`).toBe(true);
      expect(r.pol, `${r.t} policies`).toContain("workspace_isolation");
    }
  });

  it("workspace A cannot see, insert, update or delete workspace B's row in any table", async () => {
    for (const t of tables) {
      const { values, row } = made.get(t)!;
      const { pk } = await describeTable(t);

      // 1. select: nothing of B, by workspace and by the crafted primary key
      const seen = Array.from(await inA((tx) => run(tx, `select workspace_id from "${t}"`))) as { workspace_id: string }[];
      expect(seen.every((r) => r.workspace_id === A.workspaceId), `${t}: a select returned another workspace's row`).toBe(true);
      const byWs = Array.from(await inA((tx) => run(tx, `select 1 from "${t}" where workspace_id = '${B.workspaceId}'`)));
      expect(byWs, `${t}: select by workspace_id`).toHaveLength(0);
      const byPk = pk.map((c) => `"${c}" = ${lit(row[c])}`).join(" and ");
      expect(Array.from(await inA((tx) => run(tx, `select 1 from "${t}" where ${byPk}`))), `${t}: select by primary key`).toHaveLength(0);

      // 2. insert a row for B (a copy of the valid one) from A's context
      const names = Object.keys(values);
      const insert = `insert into "${t}" (${names.map((n) => `"${n}"`).join(", ")}) values (${names
        .map((n) => lit(values[n]))
        .join(", ")})`;
      expect(await pgError(inA((tx) => run(tx, insert))), `${t}: insert for workspace B`).toMatch(/row-level security|permission denied/i);

      // 3. update and delete: no row is touched (append-only tables refuse the verb outright)
      for (const stmt of [`update "${t}" set workspace_id = workspace_id where workspace_id = '${B.workspaceId}'`, `delete from "${t}" where workspace_id = '${B.workspaceId}'`, `update "${t}" set workspace_id = '${A.workspaceId}' where ${byPk}`]) {
        try {
          const r = (await inA((tx) => run(tx, `${stmt} returning 1`))) as unknown as { length: number };
          expect(r.length, `${t}: ${stmt.split(" ")[0]} touched a row of workspace B`).toBe(0);
        } catch (e) {
          expect(String((e as { cause?: { message?: string } }).cause?.message ?? e), `${t}: ${stmt}`).toMatch(/permission denied/);
        }
      }

      // 4. B's row is still there, untouched
      const [still] = await owner.unsafe<{ n: number }[]>(`select count(*)::int as n from "${t}" where ${byPk}`);
      expect(still.n, `${t}: B's row survived`).toBe(1);
    }
  });

  it("the workspaces table itself: A cannot see or change B's workspace", async () => {
    expect(Array.from(await inA((tx) => run(tx, `select id from workspaces where id = '${B.workspaceId}'`)))).toHaveLength(0);
    const r = (await inA((tx) => run(tx, `update workspaces set name = 'pwned' where id = '${B.workspaceId}' returning 1`))) as unknown as { length: number };
    expect(r.length).toBe(0);
    // Only the context's own id may be inserted: neither B's nor a new one.
    await expect(inA((tx) => run(tx, `insert into workspaces (id, name) values ('${randomUUID()}', 'x')`))).rejects.toThrow();
    await expect(inA((tx) => run(tx, `insert into workspaces (id, name) values ('${B.workspaceId}', 'x')`))).rejects.toThrow();
  });
});
