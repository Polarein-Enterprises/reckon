import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import { people, projectLeads, projects, user } from "../../db/schema";
import { invalid, notFound } from "../result";
import { assertCanWorkspace } from "./authz";
import { getPersonScore, loadScoreSource, periodInput, scoredPeriod, scoreTrend, type PeriodInput, type PersonScoreDTO } from "./score";
import { addMonths, loadScoreData, localDate, monthOf, monthPeriod, type Period } from "./score-input";
import type { MyScoreDTO, TrendPoint } from "./score-types";
import type { Ctx } from "./types";
import { assertPhase2 } from "./assignments";

/**
 * Phase 2 founders' view: everyone's score for a month and each person's history, plus one person's
 * full breakdown. The numbers come from score.ts (`scoredPeriod`, `getPersonScore`), the same code as /score:
 * frozen months from their frozen entry, others computed live, manual adjustments on top. This module only adds
 * "for another person" and the permission check. Requires score.viewOthers (founders).
 */

export const monthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-11.");

/* ------------------------------------------------------------------ everyone, one month */

export interface TeamScoreRowDTO {
  personId: string;
  displayName: string;
  isUser: boolean;
  score: number | null;
  tasksCounted: number;
  confidence: "low" | "normal";
  frozen: boolean;
  adjusted: boolean;
  trend: TrendPoint[];
  projectIds: string[];
}

export interface TeamScoresDTO {
  month: string;
  currentMonth: string;
  period: Period;
  rows: TeamScoreRowDTO[];
  projects: { id: string; name: string }[];
  /** "Team" filter: a team is the set of projects one lead leads. */
  teams: { leadUserId: string; name: string; projectIds: string[] }[];
}

export async function getTeamScores(tx: Tx, ctx: Ctx, input: { month?: string } = {}, opts: { now?: Date } = {}): Promise<TeamScoresDTO> {
  assertCanWorkspace(ctx, "score.viewOthers");
  await assertPhase2(tx, ctx);
  const now = opts.now ?? new Date();
  const src = await loadScoreSource(tx, ctx.workspaceId, { now });
  const tz = src.data.settings.timezone;
  const currentMonth = monthOf(localDate(now, tz));
  // Default: the latest closed month, which is the frozen one.
  const month = input.month ?? addMonths(currentMonth, -1);
  const period = monthPeriod(month);
  const rows: TeamScoreRowDTO[] = src.data.people.map((p) => {
    const cur = scoredPeriod(src, p.id, period);
    return {
      personId: p.id,
      displayName: p.displayName,
      isUser: p.userId !== null,
      score: cur.core.score,
      tasksCounted: cur.core.tasksCounted,
      confidence: cur.core.confidence,
      frozen: cur.frozen,
      adjusted: cur.core.adjustments.length > 0,
      trend: scoreTrend(src, p.id, month),
      projectIds: cur.core.byProject.map((b) => b.projectId),
    };
  });
  rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.displayName.localeCompare(b.displayName));
  const projectRows = await tx.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.workspaceId, ctx.workspaceId)).orderBy(asc(projects.name));
  const leads = await tx
    .select({ projectId: projectLeads.projectId, userId: projectLeads.userId, name: user.name })
    .from(projectLeads)
    .innerJoin(user, eq(user.id, projectLeads.userId))
    .where(eq(projectLeads.workspaceId, ctx.workspaceId));
  const teams = new Map<string, { leadUserId: string; name: string; projectIds: string[] }>();
  for (const l of leads) {
    const t = teams.get(l.userId) ?? { leadUserId: l.userId, name: l.name, projectIds: [] };
    t.projectIds.push(l.projectId);
    teams.set(l.userId, t);
  }
  return { month, currentMonth, period, rows, projects: projectRows, teams: [...teams.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

/* ------------------------------------------------------------------ one person */

export type TeamPersonScoreDTO = MyScoreDTO & Pick<PersonScoreDTO, "periodState">;

/**
 * One person's score for a founder: exactly `getPersonScore`, the function behind /score, for a month or a custom
 * range. Default period: the latest closed month (the one the monthly job froze), as on the team scores page.
 */
export async function getTeamPersonScore(
  tx: Tx,
  ctx: Ctx,
  personId: string,
  input: { period?: PeriodInput } = {},
  opts: { now?: Date } = {},
): Promise<TeamPersonScoreDTO> {
  assertCanWorkspace(ctx, "score.viewOthers");
  await assertPhase2(tx, ctx);
  const now = opts.now ?? new Date();
  const parsed = periodInput.safeParse(input.period ?? {});
  if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "That period is not valid.");
  const [p] = await tx
    .select({ id: people.id, displayName: people.displayName })
    .from(people)
    .where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.id, personId)));
  if (!p) throw notFound("Person");
  const data = await loadScoreData(tx, ctx.workspaceId);
  const tz = data.settings.timezone;
  const currentMonth = monthOf(localDate(now, tz));
  const v = parsed.data;
  const period: Period = v.start && v.end ? { start: v.start, end: v.end } : monthPeriod(v.month ?? addMonths(currentMonth, -1));
  const ps = await getPersonScore(tx, ctx.workspaceId, personId, period, { now, data });
  return {
    ...ps,
    person: p,
    currentMonth,
    timezone: tz,
    retentionMonths: data.settings.retentionMonths,
    breakdownHidden: false,
  };
}
