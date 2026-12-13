import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "../src/db/client";
import { listUserWorkspaces, withWorkspace } from "../src/db/rls";
import * as s from "../src/db/schema";
import { createShareLink } from "../src/server/services/sharing";

/**
 * Dev helper: prints share links for the demo project, one per option set.
 *   node --conditions=react-server --import tsx scripts/share-link-dev.ts [revoke:<name>]
 */
config({ path: ".env.local", quiet: true });

async function main() {
  const [u] = await getDb().select().from(s.user).where(eq(s.user.email, process.env.SEED_EMAIL ?? "demo@reckon.local"));
  if (!u) throw new Error("demo user not found; run pnpm db:seed");
  const [ws] = await listUserWorkspaces(u.id);
  if (!ws) throw new Error("no workspace");
  const ctx = { userId: u.id, workspaceId: ws.workspaceId, role: ws.role } as const;
  const out: Record<string, string> = {};
  await withWorkspace({ workspaceId: ws.workspaceId, userId: u.id }, async (tx) => {
    const [p] = await tx.select({ id: s.projects.id }).from(s.projects).where(eq(s.projects.name, "Demo: Website relaunch")).limit(1);
    if (!p) throw new Error("demo project not found");
    const sets: Record<string, Parameters<typeof createShareLink>[3]> = {
      full: {},
      hidden: { hideNames: true },
      details: { hideTaskDetails: true, hideNames: true },
      dial: { dialAndMilestonesOnly: true },
      password: { password: "correct horse" },
    };
    for (const [k, o] of Object.entries(sets)) out[k] = (await createShareLink(tx, ctx, p.id, { label: `dev ${k}`, ...o })).url;
  });
  console.log(JSON.stringify(out, null, 2));
  await closeDb();
}
void main();
