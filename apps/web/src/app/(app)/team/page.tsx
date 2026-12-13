import type { Metadata } from "next";
import { Suspense } from "react";
import { ForbiddenScreen } from "@/components/app/ForbiddenScreen";
import { PageSkeleton } from "@/components/app/PageSkeleton";
import Link from "next/link";
import { PageHeader } from "@/components/app/PageHeader";
import { TeamView } from "@/components/team/TeamView";
import { Button } from "@/components/ui/Button";
import { withWorkspace } from "@/db/rls";
import { guardPage } from "@/server/page-guard";
import { getTeamView } from "@/server/services/assignments";
import { requireWorkspace } from "@/server/session";

export const metadata: Metadata = { title: "Team" };

async function TeamPageContent() {
  const access = await requireWorkspace();
  const r = await guardPage(() => withWorkspace({ workspaceId: access.workspaceId, userId: access.userId }, (tx) => getTeamView(tx, access), { readOnly: true }));
  if (!r.ok) return <ForbiddenScreen />;
  const view = r.data;
  return (
    <>
      <PageHeader
        title="Team"
        actions={
          view.canViewScores ? (
            <Button asChild variant="secondary">
              <Link href="/team/scores">Everyone&rsquo;s scores</Link>
            </Button>
          ) : null
        }
      />
      <TeamView view={view} />
    </>
  );
}

export default function TeamPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <TeamPageContent />
    </Suspense>
  );
}
