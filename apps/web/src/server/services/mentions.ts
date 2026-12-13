import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { invalid } from "../result";
import type { Ctx } from "./types";

/** Most people one request or reply may tag. */
export const MAX_MENTIONS = 20;

/**
 * A mention as the picker writes it into a body: `@[Display name](person:<uuid>)`. The name is only for reading; the
 * id is what counts.
 */
const TOKEN_RE = /@\[[^\]\n]{0,200}\]\(person:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

/** Person ids named in `body` by mention tokens plus the picker's explicit ids, deduplicated, in first-seen order. */
export function parseMentionIds(body: string, explicit: readonly string[] = []): string[] {
  const ids = [...body.matchAll(TOKEN_RE)].map((m) => m[1].toLowerCase());
  return [...new Set([...ids, ...explicit.map((id) => id.toLowerCase())])];
}

export interface Mentionable {
  personId: string;
  userId: string;
  displayName: string;
  email: string | null;
}

/**
 * Every id must be a person of this workspace with an account who can read the project: any non-guest member, or a
 * guest listed on the project. Otherwise the whole post is refused, naming no one (ids from another workspace are
 * simply unknown here).
 */
export async function resolveMentions(tx: Tx, ctx: Ctx, projectId: string, ids0: readonly string[]): Promise<Mentionable[]> {
  const personIds = [...new Set(ids0.map((id) => id.toLowerCase()))];
  if (personIds.length === 0) return [];
  if (personIds.length > MAX_MENTIONS) throw invalid(`Tag at most ${MAX_MENTIONS} people.`, { mentionIds: "Too many people" });
  const ids = sql.join(personIds.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = Array.from(
    await tx.execute<{ person_id: string; user_id: string; display_name: string; email: string | null }>(sql`
      select p.id as person_id, p.user_id, p.display_name, u.email
      from people p
      join memberships m on m.workspace_id = p.workspace_id and m.user_id = p.user_id
      join "user" u on u.id = p.user_id
      where p.workspace_id = ${ctx.workspaceId} and p.id in (${ids})
        and (m.role <> 'guest' or exists (
          select 1 from project_members pm
          where pm.workspace_id = p.workspace_id and pm.project_id = ${projectId}::uuid and pm.user_id = p.user_id))`),
  );
  if (rows.length !== personIds.length) {
    throw invalid("Only people who are members of this project can be tagged.", { mentionIds: "Not a member of this project" });
  }
  return rows.map((r) => ({ personId: r.person_id, userId: r.user_id, displayName: r.display_name, email: r.email }));
}
