import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/app/PageSkeleton";
import { OrgSummary } from "@/components/contribution/OrgSummary";
import { ProjectDashboard } from "@/components/projects/ProjectDashboard";
import { getDashboard } from "@/server/dal-projects";

export const metadata: Metadata = { title: "Projects" };

type Search = Promise<Record<string, string | string[] | undefined>>;

async function DashboardData({ searchParams }: { searchParams: Search }) {
  // `/projects?from=prd` (older links) opens the PRD import.
  if ((await searchParams).from === "prd") redirect("/projects/new/prd");
  const data = await getDashboard();
  return (
    <ProjectDashboard
      data={data}
      org={
        <Suspense fallback={null}>
          <OrgSummary offTrack={data.dashboard.summary.offTrack} />
        </Suspense>
      }
    />
  );
}

export default function ProjectsPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DashboardData searchParams={searchParams} />
    </Suspense>
  );
}
