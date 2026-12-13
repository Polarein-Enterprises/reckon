import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ForbiddenScreen } from "@/components/app/ForbiddenScreen";
import { PageHeader } from "@/components/app/PageHeader";
import { PageSkeleton } from "@/components/app/PageSkeleton";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/app/Empty";
import { withWorkspace } from "@/db/rls";
import { guardPage } from "@/server/page-guard";
import { requireWorkspace } from "@/server/session";
import { getWorkload, type WorkloadPersonDTO } from "@/server/services/workload";

export const metadata: Metadata = { title: "Workload" };

async function WorkloadContent() {
  const access = await requireWorkspace();
  const r = await guardPage(() =>
    withWorkspace({ workspaceId: access.workspaceId, userId: access.userId }, (tx) => getWorkload(tx, access), { readOnly: true }),
  );
  if (!r.ok) return <ForbiddenScreen />;
  const { people, projectsOmitted } = r.data;
  return (
    <>
      <PageHeader title="Workload" />
      {people.length === 0 ? (
        <Empty
          title="No open work to compare yet"
          action={
            <Button asChild variant="secondary">
              <Link href="/projects">Go to projects</Link>
            </Button>
          }
        >
          Workload sets each person&rsquo;s open points against how much they usually finish. It needs assigned tasks and some completed work.
        </Empty>
      ) : (
        <WorkloadList people={people} projectsOmitted={projectsOmitted} />
      )}
    </>
  );
}

function WorkloadList({ people, projectsOmitted }: { people: WorkloadPersonDTO[]; projectsOmitted: number }) {
  return (
    <div className="flex flex-col">
      <div
        aria-hidden
        className="hidden h-8 grid-cols-[minmax(0,1.2fr)_5rem_minmax(0,1.4fr)_minmax(0,2.4fr)] items-center gap-x-4 border-b border-line text-xs text-ink-3 min-[900px]:grid"
      >
        <span>Person</span>
        <span className="text-right">Open</span>
        <span>Load</span>
        <span>Projects</span>
      </div>
      <ul className="flex flex-col" aria-label="People" data-testid="workload-people">
        {people.map((p) => (
          <li
            key={p.personId}
            className="grid grid-cols-1 items-start gap-x-4 gap-y-1 border-b border-line py-2.5 text-sm min-[900px]:grid-cols-[minmax(0,1.2fr)_5rem_minmax(0,1.4fr)_minmax(0,2.4fr)]"
          >
            <span className="truncate font-medium text-ink" title={p.displayName}>
              {p.displayName}
            </span>
            <span className="num text-ink min-[900px]:text-right">
              {p.openItems}
              <span className="text-ink-3 min-[900px]:hidden"> open</span>
              {p.overdue > 0 ? <span className="text-ink-3"> · {p.overdue} overdue</span> : null}
            </span>
            <span className="num text-ink-2">{p.load.text}</span>
            <ul className="flex flex-col gap-0.5 pointer-coarse:gap-0">
              {p.projects.map((x) => (
                <li key={x.projectId} className="flex min-w-0 items-baseline justify-between gap-3">
                  <Link
                    href={`/projects/${x.projectId}`}
                    className="truncate text-ink-2 hover:text-ink hover:underline hover:underline-offset-4 pointer-coarse:leading-11"
                    title={x.projectName}
                  >
                    {x.projectName}
                  </Link>
                  <span className="num shrink-0 text-xs text-ink-3" title={x.loadText}>
                    {x.openItems} open · {x.openPoints} pts
                  </span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {projectsOmitted > 0 ? <p className="num pt-2 text-xs text-ink-3">{projectsOmitted} projects not included</p> : null}
    </div>
  );
}

export default function WorkloadPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <WorkloadContent />
    </Suspense>
  );
}
