import "server-only";
import { asc, eq } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { people } from "../../db/schema";
import { can } from "../auth/permissions";
import { assertCanWorkspace } from "./authz";
import { getLeaderboard, LEADERBOARD_MIN_PEOPLE, LEADERBOARD_MIN_TASKS, type LeaderboardDTO } from "./score";
import { addMonths, localDate, monthOf } from "./score-input";
import { loadSettings } from "./workspace";
import type { Ctx } from "./types";

/**
 * The leaderboard page's data: getLeaderboard (SC1) plus the people who are not ranked this month,
 * listed by name without a rank, and the notice facts (retention, whether scores are shown). Non-founders get only
 * their own row (and the board-level counts).
 */
export interface LeaderboardViewDTO extends LeaderboardDTO {
  currentMonth: string;
  /** Months the picker offers (latest closed month first). */
  months: string[];
  /** Listed without a rank: not enough data this month. Empty while the board is hidden. */
  notRanked: { personId: string; displayName: string; isYou: boolean }[];
  minTasks: number;
  minPeople: number;
  retentionMonths: number;
  /** Whether the score number is shown beside rank and band. */
  showScores: boolean;
}

export async function getLeaderboardView(tx: Tx, ctx: Ctx, input: { month?: string } = {}, opts: { now?: Date } = {}): Promise<LeaderboardViewDTO> {
  assertCanWorkspace(ctx, "leaderboard.view");
  const now = opts.now ?? new Date();
  const { settings } = await loadSettings(tx, ctx.workspaceId);
  const currentMonth = monthOf(localDate(now, settings.timezone));
  const month = input.month ?? addMonths(currentMonth, -1);
  const lb = await getLeaderboard(tx, ctx, month);
  const ranked = new Set(lb.rows.map((r) => r.personId));
  let notRanked: LeaderboardViewDTO["notRanked"] = [];
  if (lb.available && lb.visible) {
    const all = await tx
      .select({ id: people.id, name: people.displayName, userId: people.userId })
      .from(people)
      .where(eq(people.workspaceId, ctx.workspaceId))
      .orderBy(asc(people.displayName));
    notRanked = all.filter((p) => !ranked.has(p.id)).map((p) => ({ personId: p.id, displayName: p.name, isYou: p.userId === ctx.userId }));
  }
  const months = Array.from({ length: 12 }, (_, i) => addMonths(currentMonth, -(i + 1)));
  // Founders see the whole board; everyone else only their own standing (MATH_SPEC 26.7): no other person's rank or band.
  const founder = can(ctx.role, "score.viewOthers");
  return {
    ...lb,
    rows: founder ? lb.rows : lb.rows.filter((r) => r.isYou),
    notRanked: founder ? notRanked : notRanked.filter((p) => p.isYou),
    currentMonth,
    months,
    minTasks: LEADERBOARD_MIN_TASKS,
    minPeople: LEADERBOARD_MIN_PEOPLE,
    retentionMonths: settings.retentionMonths,
    showScores: settings.showOwnBreakdown || can(ctx.role, "score.viewOthers"),
  };
}
