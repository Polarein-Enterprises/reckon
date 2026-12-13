import type { Metadata } from "next";
import { Suspense } from "react";
import { ForbiddenScreen } from "@/components/app/ForbiddenScreen";
import { PageSkeleton } from "@/components/app/PageSkeleton";
import Link from "next/link";
import { PageHeader } from "@/components/app/PageHeader";
import { MonthSelect } from "@/components/team/MonthSelect";
import { TeamScores } from "@/components/team/TeamScores";
import { withWorkspace } from "@/db/rls";
import { guardPage } from "@/server/page-guard";
import { addMonths } from "@/server/services/score-input";
import { getTeamScores, monthInput } from "@/server/services/team-scores";
import { requireWorkspace } from "@/server/session";
import { monthLabel } from "@/components/score/format";

export const metadata: Metadata = { title: "Everyone's scores" };

type Params = Promise<{ month?: string | string[] }>;

async function TeamScoresPageContent({ searchParams }: { searchParams: Params }) {
  const sp = await searchParams;
  const access = await requireWorkspace();
  const raw = Array.isArray(sp.month) ? sp.month[0] : sp.month;
  const parsed = monthInput.safeParse(raw);
  const r = await guardPage(() =>
    withWorkspace({ workspaceId: access.workspaceId, userId: access.userId }, (tx) => getTeamScores(tx, access, { month: parsed.success ? parsed.data : undefined }), { readOnly: true }),
  );
  if (!r.ok) return <ForbiddenScreen />;
  const data = r.data;
  const options = Array.from({ length: 13 }, (_, i) => {
    const m = addMonths(data.currentMonth, -i);
    return { value: m, label: monthLabel(m) };
  });
  return (
    <>
      <PageHeader
        title="Everyone's scores"
        description={monthLabel(data.month)}
        actions={
          <>
            <Link href="/team" className="inline-flex min-h-11 items-center text-base text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink min-[768px]:min-h-0">
              Back to team
            </Link>
            <MonthSelect basePath="/team/scores" value={data.month} options={options} />
          </>
        }
      />
      <TeamScores key={data.month} data={data} />
    </>
  );
}

export default function TeamScoresPage({ searchParams }: { searchParams: Params }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <TeamScoresPageContent searchParams={searchParams} />
    </Suspense>
  );
}
