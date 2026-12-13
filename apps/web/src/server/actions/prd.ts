"use server";

import type { Result } from "../result";
import * as prd from "../services/prd-import";
import { runAction } from "./run";

/**
 * Creates the project from the reviewed draft (source `prd`): accepted tasks with their PRD section
 * and verified quote, milestones, questions for the PRD owner; freezes baseline v1.
 */
export async function commitPrdImport(input: unknown): Promise<Result<prd.CommitPrdResult>> {
  return runAction(input, {
    schema: prd.commitPrdInput,
    handler: ({ tx, ctx, input }) => prd.commitPrdImport(tx, ctx, input),
    after: (d) => ({ projectId: d.projectId, recompute: d.taskCount > 0 }),
  });
}
