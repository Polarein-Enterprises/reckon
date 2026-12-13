import "server-only";
import { updateTag } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";
import { withWorkspace, type Tx } from "../../db/rls";
import { scheduleRecompute } from "../jobs/boss";
import { log } from "../log";
import type { ActionError, Result } from "../result";
import { ServiceError } from "../result";
import { requireWorkspace } from "../session";
import type { Ctx } from "../services/types";

/**
 * Shared plumbing for Server Actions (this file is not itself a "use server" module).
 *
 * Every action: parse the input with Zod -> requireWorkspace() (redirects when signed out) ->
 * open an RLS-scoped transaction -> run the service -> after COMMIT invalidate cache tags
 * (read-your-own-writes) and enqueue a forecast recompute if the change can move it.
 * Expected failures come back as `{ ok: false, error }`; nothing expected is thrown.
 * Actions are meant to be called one at a time per client (Server Actions run serially).
 */
export interface After {
  /** Project whose tag `project:{id}` is invalidated. */
  projectId?: string;
  /** Enqueue project.recompute (status, scope, estimate, date or check-in changes). */
  recompute?: boolean;
}

export interface ActionSpec<S extends z.ZodType, T> {
  schema: S;
  handler: (a: { tx: Tx; ctx: Ctx; input: z.output<S> }) => Promise<T>;
  after?: (data: T, input: z.output<S>) => After;
}

function failure(code: ActionError["code"], message: string, fields?: Record<string, string>): Result<never> {
  return { ok: false, error: { code, message, ...(fields ? { fields } : {}) } };
}

export async function runAction<S extends z.ZodType, T>(raw: unknown, spec: ActionSpec<S, T>): Promise<Result<T>> {
  const parsed = spec.schema.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".") || "_";
      fields[key] ??= issue.message;
    }
    const first = parsed.error.issues[0];
    return failure("validation", first ? `${first.path.length ? `${first.path.join(".")}: ` : ""}${first.message}` : "The input is not valid.", fields);
  }

  let ctx: Ctx;
  try {
    ctx = await requireWorkspace();
  } catch (err) {
    unstable_rethrow(err); // redirect() to sign-in must keep working
    log.error("requireWorkspace failed", { err });
    return failure("unauthenticated", "Sign in to continue.");
  }

  let data: T;
  try {
    data = await withWorkspace({ workspaceId: ctx.workspaceId, userId: ctx.userId }, (tx) =>
      spec.handler({ tx, ctx, input: parsed.data as z.output<S> }),
    );
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof ServiceError) return failure(err.code, err.message, err.fields);
    log.error("action failed", { workspaceId: ctx.workspaceId, userId: ctx.userId, err });
    return failure("internal", "Something went wrong on our side. Nothing was saved. Try again.");
  }

  const after = spec.after?.(data, parsed.data as z.output<S>);
  invalidate(ctx.workspaceId, after);
  if (after?.recompute && after.projectId) {
    // The commit already happened and this never throws; awaiting keeps it alive on serverless hosts.
    // Queue in production (worker), inline in development (JOBS_MODE, see env.ts).
    await scheduleRecompute({ workspaceId: ctx.workspaceId, projectId: after.projectId });
  }
  return { ok: true, data };
}

export function invalidate(workspaceId: string, after: After | undefined) {
  try {
    if (after?.projectId) updateTag(`project:${after.projectId}`);
    updateTag(`projects:${workspaceId}`);
  } catch (err) {
    // updateTag only works inside a Server Action request; a stale cache is bounded by cacheLife.
    log.debug("updateTag skipped", { err });
  }
}
