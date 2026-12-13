"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "../result";
import * as ws from "../services/workspace";
import { runAction } from "./run";

/** Saves one or more workspace settings (the rest stay). Founders and admins; the Phase 2 toggle is founder only. */
export async function updateWorkspaceSettings(input: unknown): Promise<Result<ws.WorkspaceSettingsViewDTO>> {
  const r = await runAction(input, {
    schema: ws.settingsPatchInput,
    handler: ({ tx, ctx, input }) => ws.updateWorkspaceSettings(tx, ctx, input),
  });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

export async function addHoliday(input: unknown): Promise<Result<ws.HolidayDTO>> {
  return runAction(input, { schema: ws.addHolidayInput, handler: ({ tx, ctx, input }) => ws.addHoliday(tx, ctx, input) });
}

export async function removeHoliday(input: unknown): Promise<Result<{ date: string }>> {
  return runAction(input, { schema: ws.removeHolidayInput, handler: ({ tx, ctx, input }) => ws.removeHoliday(tx, ctx, input.date) });
}

export async function changeMemberRole(input: unknown): Promise<Result<ws.MemberDTO>> {
  return runAction(input, { schema: ws.changeRoleInput, handler: ({ tx, ctx, input }) => ws.changeMemberRole(tx, ctx, input) });
}

export async function removeMember(input: unknown): Promise<Result<{ userId: string }>> {
  return runAction(input, { schema: ws.removeMemberInput, handler: ({ tx, ctx, input }) => ws.removeMember(tx, ctx, input) });
}
