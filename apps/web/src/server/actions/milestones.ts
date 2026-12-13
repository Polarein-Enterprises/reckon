"use server";

import type { Result } from "../result";
import type { MilestoneDTO } from "../services/dto";
import * as milestones from "../services/milestones";
import { createMilestoneInput, reorderMilestonesInput, updateMilestoneInput } from "../services/schemas";
import { z } from "zod";
import { runAction } from "./run";

export async function createMilestone(input: unknown): Promise<Result<MilestoneDTO>> {
  return runAction(input, {
    schema: createMilestoneInput,
    handler: ({ tx, ctx, input }) => milestones.createMilestone(tx, ctx, input),
    after: (d) => ({ projectId: d.projectId, recompute: true }),
  });
}

export async function updateMilestone(input: unknown): Promise<Result<MilestoneDTO>> {
  return runAction(input, {
    schema: updateMilestoneInput,
    handler: ({ tx, ctx, input }) => milestones.updateMilestone(tx, ctx, input),
    after: (d) => ({ projectId: d.projectId, recompute: true }),
  });
}

export async function deleteMilestone(input: unknown): Promise<Result<{ detachedTasks: number }>> {
  return runAction(input, {
    schema: z.object({ milestoneId: z.uuid() }),
    handler: ({ tx, ctx, input }) => milestones.deleteMilestone(tx, ctx, input.milestoneId),
    // The project id is not in the input; the next render re-reads, and the list tag covers cards.
    after: () => ({ recompute: false }),
  });
}

export async function reorderMilestones(input: unknown): Promise<Result<MilestoneDTO[]>> {
  return runAction(input, {
    schema: reorderMilestonesInput,
    handler: ({ tx, ctx, input }) => milestones.reorderMilestones(tx, ctx, input.projectId, input.orderedIds),
    after: (_d, input) => ({ projectId: input.projectId }),
  });
}
