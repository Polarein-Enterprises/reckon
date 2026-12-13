import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ForbiddenScreen } from "@/components/app/ForbiddenScreen";
import { PageSkeleton } from "@/components/app/PageSkeleton";
import { PageHeader } from "@/components/app/PageHeader";
import { BoardTable } from "@/components/contribution/BoardTable";
import { addMonths, periodMonth } from "@/components/contribution/format";
import { PeriodPicker } from "@/components/score/PeriodPicker";
import { withWorkspace } from "@/db/rls";
import { getOrgBoard } from "@/server/actions/contribution";
import { periodInput } from "@/server/services/score";
import { isPhase2Active } from "@/server/services/workspace";
import { requireWorkspace } from "@/server/session";
import { monthLabel, rangeLabel } from "@/components/score/format";

export const metadata: Metadata = { title: "Leaderboard" };

type Params = Promise<{ month?: string | string[]; start?: string | string[]; end?: string | string[] }>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Founders: the organisation board (MATH_SPEC 26.4), difficulty-weighted and normalised within role families, for
 * any month or range, behind Phase 2 (with Phase 2 off the route answers "not found"). Everyone else is sent to
 * /score (UI1).
 */
async function OrgBoard({ sp, workspaceId, userId }: { sp: Awaited<Params>; workspaceId: string; userId: string }) {
  const on = await withWorkspace({ workspaceId, userId }, (tx) => isPhase2Active(tx, workspaceId), { readOnly: true });
  if (!on) notFound();
  const parsed = periodInput.safeParse({ month: one(sp.month), start: one(sp.start), end: one(sp.end) });
  const r = await getOrgBoard(parsed.success ? { period: parsed.data } : {});
  if (!r.ok) return <ForbiddenScreen />;
  const b = r.data;
  const month = periodMonth(b.period);
  const now = new Date().toISOString().slice(0, 7);
  const options = Array.from({ length: 12 }, (_, i) => ({ value: addMonths(now, -i), label: monthLabel(addMonths(now, -i)) }));
  if (month && !options.some((o) => o.value === month)) options.push({ value: month, label: monthLabel(month) });
  return (
    <>
      <PageHeader
        title="Leaderboard"
        description={`${rangeLabel(b.period.start, b.period.end)}${month === now ? " so far" : ""}`}
        actions={<PeriodPicker basePath="/leaderboard" options={options} month={month} start={b.period.start} end={b.period.end} />}
      />
      <BoardTable board={b} caption={`Organisation board, ${rangeLabel(b.period.start, b.period.end)}`} />
    </>
  );
}

async function LeaderboardPageContent({ searchParams }: { searchParams: Params }) {
  const sp = await searchParams;
  const access = await requireWorkspace();
  // UI1: the organisation board is a founder view; everyone else reads their own standing on /score.
  if (access.role !== "founder") redirect("/score");
  return <OrgBoard sp={sp} workspaceId={access.workspaceId} userId={access.userId} />;
}

export default function LeaderboardPage({ searchParams }: { searchParams: Params }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <LeaderboardPageContent searchParams={searchParams} />
    </Suspense>
  );
}
