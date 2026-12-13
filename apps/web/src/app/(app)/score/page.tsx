import type { Metadata } from "next";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/app/PageSkeleton";
import { withWorkspace } from "@/db/rls";
import { getMyScore, periodInput } from "@/server/services/score";
import { requireWorkspace } from "@/server/session";
import { ScoreView } from "@/components/score/ScoreView";
import { Standing } from "@/components/contribution/Standing";
import { getMyOrgStanding } from "@/server/actions/contribution";

export const metadata: Metadata = { title: "My score" };

type Params = Promise<{ month?: string | string[]; start?: string | string[]; end?: string | string[] }>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function ScoreData({ searchParams }: { searchParams: Params }) {
  const sp = await searchParams;
  const access = await requireWorkspace();
  // An unusable period in the URL falls back to this month instead of an error page.
  const parsed = periodInput.safeParse({ month: one(sp.month), start: one(sp.start), end: one(sp.end) });
  const period = parsed.success ? parsed.data : {};
  const [dto, standing] = await Promise.all([
    withWorkspace(
      { workspaceId: access.workspaceId, userId: access.userId },
      (tx) => getMyScore(tx, { userId: access.userId, workspaceId: access.workspaceId, role: access.role }, { period }),
      { readOnly: true },
    ),
    // Own row of the organisation board for the same period (MATH_SPEC 26.4); guests get none.
    access.role === "guest" ? null : getMyOrgStanding({ period }),
  ]);
  return <ScoreView d={dto} standing={standing?.ok ? <Standing s={standing.data} /> : null} />;
}

/** Static shell first; the score streams in under the skeleton (cacheComponents is on). */
export default function ScorePage({ searchParams }: { searchParams: Params }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ScoreData searchParams={searchParams} />
    </Suspense>
  );
}
