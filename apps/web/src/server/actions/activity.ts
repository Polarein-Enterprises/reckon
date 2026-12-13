"use server";

import { z } from "zod";
import type { Result } from "../result";
import { assertCanRead } from "../services/authz";
import { ACTIVITY_KINDS, getActivity, type ActivityKind, type ActivityPageDTO } from "../services/project-view";
import { runAction } from "./run";

const input = z.object({
  projectId: z.uuid(),
  kinds: z.array(z.enum(ACTIVITY_KINDS as [ActivityKind, ...ActivityKind[]])).max(ACTIVITY_KINDS.length).optional(),
  before: z.string().max(200).nullable().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

/** One page of a project's history (read only): filtered by kind, keyset-paginated with `before`. */
export async function loadProjectActivity(raw: unknown): Promise<Result<ActivityPageDTO>> {
  return runAction(raw, {
    schema: input,
    handler: async ({ tx, ctx, input: q }) => {
      await assertCanRead(tx, ctx, q.projectId);
      return getActivity(tx, ctx, q.projectId, { kinds: q.kinds, before: q.before ?? null, limit: q.limit ?? 30 });
    },
  });
}
