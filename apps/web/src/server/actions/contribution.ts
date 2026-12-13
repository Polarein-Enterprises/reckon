"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { withWorkspace, type Tx } from "../../db/rls";
import { log } from "../log";
import { ServiceError, type Result } from "../result";
import * as boards from "../services/boards";
import * as contribution from "../services/contribution";
import type { BoardDTO, MyContributionDTO, ProjectContributionDTO, StandingDTO } from "../services/contribution-types";
import { periodInput } from "../services/score";
import type { Ctx } from "../services/types";
import { requireWorkspace } from "../session";

/**
 * Slice 13 reads (MATH_SPEC 26): project contribution, a member's own view, the organisation and project boards and
 * one's own standing. Read-only transactions; who sees which rows is decided in the services (contribution.ts,
 * boards.ts), never here. `period`: `{ month: "2026-12" }` or `{ start, end }`; default the current month.
 */

const projectId = z.object({ projectId: z.uuid() });
const withPeriod = z.object({ period: periodInput.optional() });
const projectWithPeriod = projectId.extend({ period: periodInput.optional() });

async function read<S extends z.ZodType, T>(raw: unknown, schema: S, fn: (tx: Tx, ctx: Ctx, input: z.output<S>) => Promise<T>): Promise<Result<T>> {
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) return { ok: false, error: { code: "validation", message: parsed.error.issues[0]?.message ?? "The input is not valid." } };
  const ctx = await requireWorkspace();
  try {
    return { ok: true, data: await withWorkspace(ctx, (tx) => fn(tx, ctx, parsed.data as z.output<S>), { readOnly: true }) };
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof ServiceError) return { ok: false, error: { code: err.code, message: err.message } };
    log.error("contribution read failed", { workspaceId: ctx.workspaceId, userId: ctx.userId, err });
    return { ok: false, error: { code: "internal", message: "Something went wrong on our side. Try again." } };
  }
}

/** `{ projectId }`. Founders and the project's leads get every row; others their own row only. */
export async function getProjectContribution(input: unknown): Promise<Result<ProjectContributionDTO>> {
  return read(input, projectId, (tx, ctx, v) => contribution.getProjectContribution(tx, ctx, v.projectId));
}

/** `{ projectId }`. Expected vs earned share, own delivered tasks, own score and efficiency this month. */
export async function getMyContribution(input: unknown): Promise<Result<MyContributionDTO>> {
  return read(input, projectId, (tx, ctx, v) => contribution.getMyContribution(tx, ctx, v.projectId));
}

/** `{ period? }`. Founders only. */
export async function getOrgBoard(input?: unknown): Promise<Result<BoardDTO>> {
  return read(input, withPeriod, (tx, ctx, v) => boards.getOrgBoard(tx, ctx, { period: v.period }));
}

/** `{ projectId, period? }`. Founders and the project's leads. */
export async function getProjectBoard(input: unknown): Promise<Result<BoardDTO>> {
  return read(input, projectWithPeriod, (tx, ctx, v) => boards.getProjectBoard(tx, ctx, v.projectId, { period: v.period }));
}

/** `{ period? }`. The caller's own row of the organisation board (not for guests). */
export async function getMyOrgStanding(input?: unknown): Promise<Result<StandingDTO>> {
  return read(input, withPeriod, (tx, ctx, v) => boards.getMyOrgStanding(tx, ctx, { period: v.period }));
}
