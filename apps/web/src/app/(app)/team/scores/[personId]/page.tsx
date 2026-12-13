import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ForbiddenScreen } from "@/components/app/ForbiddenScreen";
import { PageSkeleton } from "@/components/app/PageSkeleton";
import { dayLabel, monthLabel, rangeLabel, signed } from "@/components/score/format";
import { ScoreView } from "@/components/score/ScoreView";
import { AdjustScoreForm } from "@/components/team/AdjustScoreForm";
import { withWorkspace } from "@/db/rls";
import { can } from "@/server/auth/permissions";
import { guardPage } from "@/server/page-guard";
import { periodInput } from "@/server/services/score";
import { getTeamPersonScore } from "@/server/services/team-scores";
import { requireWorkspace } from "@/server/session";

export const metadata: Metadata = { title: "Score breakdown" };

type Params = Promise<{ personId: string }>;
type Search = Promise<{ month?: string | string[]; start?: string | string[]; end?: string | string[] }>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** A calendar month key when the period is exactly one month, else null (custom range). */
function monthOfPeriod(p: { start: string; end: string }): string | null {
  const m = p.start.slice(0, 7);
  const [y, mo] = m.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return p.start === `${m}-01` && p.end === `${m}-${String(last).padStart(2, "0")}` ? m : null;
}

/** One person's score for founders: the same view and numbers as their own My score page, plus adjustments. */
async function PersonScorePageContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { personId } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(personId)) notFound();
  const access = await requireWorkspace();
  // An unusable period in the URL falls back to the latest closed month instead of an error page.
  const parsed = periodInput.safeParse({ month: one(sp.month), start: one(sp.start), end: one(sp.end) });
  const r = await guardPage(() =>
    withWorkspace(
      { workspaceId: access.workspaceId, userId: access.userId },
      (tx) => getTeamPersonScore(tx, access, personId, { period: parsed.success ? parsed.data : {} }),
      { readOnly: true },
    ),
  );
  if (!r.ok) return <ForbiddenScreen />;
  const d = r.data;
  const name = d.person?.displayName ?? "Person";
  const month = monthOfPeriod(d.period);
  const label = month ? monthLabel(month) : rangeLabel(d.period.start, d.period.end);
  const canAdjust = can(access.role, "score.viewOthers");

  return (
    <ScoreView
      d={d}
      basePath={`/team/scores/${personId}`}
      title={name}
      description={label}
      subject="other"
      actions={
        <Link href={month ? `/team/scores?month=${month}` : "/team/scores"} className="text-base text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink">
          Back to everyone
        </Link>
      }
    >
      <section aria-labelledby="adj-h" className="mt-10 flex flex-col gap-3">
        <h2 id="adj-h" className="text-md font-semibold text-ink">Manual adjustments</h2>
        {d.adjustments.length === 0 ? (
          <p className="text-base text-ink-2">None for {label}.</p>
        ) : (
          <ul>
            {d.adjustments.map((a) => (
              <li key={a.id} className="border-t border-line py-3 last:border-b">
                <p className="text-base text-ink">
                  <span className="num font-semibold">{signed(a.delta)}</span> <span className="ml-2 text-sm text-ink-3">{dayLabel(a.createdAt.slice(0, 10), true)}</span>
                </p>
                <p className="max-w-prose text-sm text-ink-2">{a.reason}</p>
              </li>
            ))}
          </ul>
        )}
        {!canAdjust ? null : month ? (
          <AdjustScoreForm personId={personId} personName={name} month={month} />
        ) : (
          <p className="text-sm text-ink-3">Adjustments are made per month. Pick a month to adjust.</p>
        )}
      </section>
    </ScoreView>
  );
}

export default function PersonScorePage({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PersonScorePageContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}
