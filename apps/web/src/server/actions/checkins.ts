"use server";

import type { Result } from "../result";
import * as checkins from "../services/checkins";
import { checkinInput } from "../services/schemas";
import { runAction } from "./run";

/** Check-in: note, confidence 1-5, blockers, next steps, optional manual percent and task moves, in one action. */
export async function createCheckin(input: unknown): Promise<Result<checkins.CheckinResult>> {
  return runAction(input, {
    schema: checkinInput,
    handler: ({ tx, ctx, input }) => checkins.createCheckin(tx, ctx, input),
    after: (d) => ({ projectId: d.checkin.projectId, recompute: true }),
  });
}
