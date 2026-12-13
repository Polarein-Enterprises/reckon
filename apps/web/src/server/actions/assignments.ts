"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Result } from "../result";
import type { AdjustmentDTO } from "../services/score-types";
import * as a from "../services/assignments";
import { adjustScore } from "../services/score";
import { monthPeriod } from "../services/score-input";
import { monthInput } from "../services/team-scores";
import { assertCanWorkspace } from "../services/authz";
import { runAction } from "./run";

export async function setProjectOwner(input: unknown) {
  const r = await runAction(input, { schema: a.setOwnerInput, handler: ({ tx, ctx, input }) => a.setProjectOwner(tx, ctx, input), after: (_d, i) => ({ projectId: i.projectId }) });
  if (r.ok) revalidatePath("/team");
  return r;
}

export async function setProjectLead(input: unknown) {
  const r = await runAction(input, { schema: a.setLeadInput, handler: ({ tx, ctx, input }) => a.setProjectLead(tx, ctx, input), after: (_d, i) => ({ projectId: i.projectId }) });
  if (r.ok) revalidatePath("/team");
  return r;
}

export async function setProjectMember(input: unknown) {
  const r = await runAction(input, { schema: a.setMemberInput, handler: ({ tx, ctx, input }) => a.setProjectMember(tx, ctx, input), after: (_d, i) => ({ projectId: i.projectId }) });
  if (r.ok) revalidatePath("/team");
  return r;
}

export async function removeProjectMember(input: unknown) {
  const r = await runAction(input, { schema: a.removeMemberFromProjectInput, handler: ({ tx, ctx, input }) => a.removeProjectMember(tx, ctx, input), after: (_d, i) => ({ projectId: i.projectId }) });
  if (r.ok) revalidatePath("/team");
  return r;
}

const adjustInput = z.object({
  personId: z.uuid(),
  month: monthInput,
  delta: z.number().min(-100).max(100),
  reason: z.string(),
});

/** Manual score adjustment from the founders' view: reason required, append-only, audited (see adjustScore). */
export async function adjustPersonScore(input: unknown): Promise<Result<AdjustmentDTO>> {
  const r = await runAction(input, {
    schema: adjustInput,
    handler: async ({ tx, ctx, input }) => {
      assertCanWorkspace(ctx, "score.viewOthers");
      await a.assertPhase2(tx, ctx);
      return adjustScore(tx, ctx, input.personId, monthPeriod(input.month), input.delta, input.reason);
    },
  });
  if (r.ok) revalidatePath("/team/scores", "layout");
  return r;
}
