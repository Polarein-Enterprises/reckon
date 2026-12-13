import { randomUUID } from "node:crypto";
import type { sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/db/client";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";

export interface Seeded {
  userId: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  milestoneId: string;
  personId: string;
}

/** A user, a workspace with a founder membership, and rows in several tables. Inserted as reckon_app. */
export async function seedWorkspace(label: string): Promise<Seeded> {
  const userId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const taskId = randomUUID();
  const milestoneId = randomUUID();
  const personId = randomUUID();

  await getDb().insert(s.user).values({ id: userId, name: label, email: `${label}-${userId}@example.test` });

  await withWorkspace({ workspaceId, userId }, async (tx) => {
    await tx.insert(s.workspaces).values({ id: workspaceId, name: `ws ${label}` });
    await tx.insert(s.memberships).values({ workspaceId, userId, role: "founder" });
    await tx.insert(s.people).values({ workspaceId, id: personId, userId, displayName: label });
    await tx.insert(s.projects).values({ workspaceId, id: projectId, name: `project ${label}` });
    await tx.insert(s.milestones).values({ workspaceId, id: milestoneId, projectId, name: "m1" });
    await tx.insert(s.tasks).values({ workspaceId, id: taskId, projectId, milestoneId, title: `task ${label}` });
    await tx.insert(s.taskAssignees).values({ workspaceId, taskId, personId });
    await tx.insert(s.taskEvents).values({ workspaceId, projectId, taskId, kind: "created", source: "system" });
    await tx.insert(s.activityLog).values({
      workspaceId,
      projectId,
      actorUserId: userId,
      action: "project.created",
      entityType: "project",
      entityId: projectId,
    });
    await tx.insert(s.statusUpdates).values({ workspaceId, projectId, note: `note ${label}`, confidence: 3 });
  });
  return { userId, workspaceId, projectId, taskId, milestoneId, personId };
}

export async function rows<T = Record<string, unknown>>(
  tx: { execute: (q: ReturnType<typeof sql>) => PromiseLike<unknown> },
  query: ReturnType<typeof sql>,
): Promise<T[]> {
  return Array.from((await tx.execute(query)) as Iterable<T>);
}

export { closeDb };

/** Drizzle wraps driver errors ("Failed query"); the Postgres message is on `cause`. */
export async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    return `${err.cause?.message ?? ""} ${err.message ?? ""}`.trim();
  }
  throw new Error("expected the query to fail, but it succeeded");
}
