import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "../../src/db/client";
import { withWorkspace, type Tx } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import type { Role } from "../../src/server/auth/permissions";
import { provisionPersonalWorkspace } from "../../src/server/auth";
import { createProject } from "../../src/server/services/projects";
import type { Ctx } from "../../src/server/services/types";

export interface Fixture {
  ctx: Ctx;
  workspaceId: string;
  /** Run a function in an RLS-scoped transaction as this ctx. */
  run: <T>(fn: (tx: Tx, ctx: Ctx) => Promise<T>, as?: Ctx) => Promise<T>;
  /** Add a user with a role in this workspace and return their ctx. */
  addMember: (role: Role) => Promise<Ctx>;
}

export async function newFixture(label: string): Promise<Fixture> {
  const userId = randomUUID();
  const email = `${label}-${userId}@example.test`;
  await getDb().insert(s.user).values({ id: userId, name: label, email });
  const workspaceId = await provisionPersonalWorkspace({ id: userId, name: label, email });
  const ctx: Ctx = { userId, workspaceId, role: "founder" };
  const run: Fixture["run"] = (fn, as = ctx) => withWorkspace({ workspaceId, userId: as.userId }, (tx) => fn(tx, as));
  const addMember: Fixture["addMember"] = async (role) => {
    const id = randomUUID();
    await getDb().insert(s.user).values({ id, name: `${label}-${role}`, email: `${label}-${role}-${id}@example.test` });
    await withWorkspace({ workspaceId, userId: id }, async (tx) => {
      await tx.insert(s.memberships).values({ workspaceId, userId: id, role });
      await tx.insert(s.people).values({ workspaceId, userId: id, displayName: `${label} ${role}` });
    });
    return { userId: id, workspaceId, role };
  };
  return { ctx, workspaceId, run, addMember };
}

export async function newProject(f: Fixture, over: Partial<Parameters<typeof createProject>[2]> = {}) {
  return f.run(async (tx, ctx) => (await createProject(tx, ctx, { name: "Test project", progressMethod: "weighted_effort", ...over } as never)).project);
}

export async function userEmail(id: string) {
  const [u] = await getDb().select().from(s.user).where(eq(s.user.id, id));
  return u?.email;
}
