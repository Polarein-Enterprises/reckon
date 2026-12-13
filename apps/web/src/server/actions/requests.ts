"use server";

import { z } from "zod";
import type { Result } from "../result";
import * as blockers from "../services/blockers";
import type { TaskRequestDTO } from "../services/dto";
import { runAction } from "./run";

/** Raise a blocker, request or note on a project or one of its tasks, tagging people. A task blocker blocks the task. */
export async function createRequest(input: unknown): Promise<Result<blockers.CreateRequestResult>> {
  return runAction(input, {
    schema: blockers.createRequestInput,
    handler: ({ tx, ctx, input }) => blockers.createRequest(tx, ctx, input),
    after: (d) => ({ projectId: d.request.projectId, recompute: d.blockedTask }),
  });
}

export async function replyToRequest(input: unknown): Promise<Result<blockers.ReplyResult>> {
  return runAction(input, {
    schema: blockers.replyInput,
    handler: ({ tx, ctx, input }) => blockers.replyToRequest(tx, ctx, input),
    after: (d) => ({ projectId: d.request.projectId }),
  });
}

/** Resolve (who and when are recorded). Resolving a task's last open blocker unblocks the task. */
export async function resolveRequest(input: unknown): Promise<Result<blockers.CloseRequestResult>> {
  return runAction(input, {
    schema: blockers.resolveRequestInput,
    handler: ({ tx, ctx, input }) => blockers.resolveRequest(tx, ctx, input),
    after: (d) => ({ projectId: d.request.projectId, recompute: d.unblockedTask }),
  });
}

export async function withdrawRequest(input: unknown): Promise<Result<blockers.CloseRequestResult>> {
  return runAction(input, {
    schema: blockers.resolveRequestInput,
    handler: ({ tx, ctx, input }) => blockers.withdrawRequest(tx, ctx, input),
    after: (d) => ({ projectId: d.request.projectId, recompute: d.unblockedTask }),
  });
}

export async function listRequests(input: unknown): Promise<Result<TaskRequestDTO[]>> {
  return runAction(input, {
    schema: blockers.listRequestsInput,
    handler: ({ tx, ctx, input }) => blockers.listRequests(tx, ctx, input),
  });
}

export async function getRequestThread(input: unknown) {
  return runAction(input, {
    schema: z.object({ requestId: z.uuid() }),
    handler: ({ tx, ctx, input }) => blockers.getRequestThread(tx, ctx, input.requestId),
  });
}

export async function listMyOpenRequests(): Promise<Result<TaskRequestDTO[]>> {
  return runAction({}, {
    schema: z.object({}),
    handler: ({ tx, ctx }) => blockers.listMyOpenRequests(tx, ctx),
  });
}
