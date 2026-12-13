import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { NotionSyncBadge } from "@/components/notion/NotionSyncBadge";
import { ProjectPage } from "@/components/projects/ProjectPage";
import { ProjectPageSkeleton } from "@/components/projects/ProjectPageSkeleton";
import { getProjectPage } from "@/server/dal-projects";

export const metadata: Metadata = { title: "Project" };

async function ProjectData({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getProjectPage(id);
  if (!data) notFound();
  return (
    <ProjectPage
      data={data}
      notionBadge={
        <Suspense fallback={null}>
          <NotionSyncBadge projectId={data.project.id} />
        </Suspense>
      }
    />
  );
}

/** Static shell first; the project streams in under the skeleton (cacheComponents is on). */
export default function ProjectRoute({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<ProjectPageSkeleton />}>
      <ProjectData params={params} />
    </Suspense>
  );
}
