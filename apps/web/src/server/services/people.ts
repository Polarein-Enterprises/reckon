import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { people } from "../../db/schema";
import { toPersonDTO, type PersonDTO } from "./dto";
import type { Ctx } from "./types";

/** Case-insensitive match on display name; creates a person (no user) when none exists. */
export async function findOrCreatePersonByName(tx: Tx, ctx: Ctx, name: string): Promise<PersonDTO> {
  const clean = name.trim().replace(/\s+/g, " ");
  const [found] = await tx
    .select()
    .from(people)
    .where(and(eq(people.workspaceId, ctx.workspaceId), sql`lower(${people.displayName}) = lower(${clean})`))
    .orderBy(asc(people.createdAt))
    .limit(1);
  if (found) return toPersonDTO(found);
  const [created] = await tx
    .insert(people)
    .values({ workspaceId: ctx.workspaceId, displayName: clean })
    .returning();
  return toPersonDTO(created);
}

export async function listPeople(tx: Tx, ctx: Ctx): Promise<PersonDTO[]> {
  const rows = await tx
    .select()
    .from(people)
    .where(eq(people.workspaceId, ctx.workspaceId))
    .orderBy(asc(people.displayName));
  return rows.map(toPersonDTO);
}
