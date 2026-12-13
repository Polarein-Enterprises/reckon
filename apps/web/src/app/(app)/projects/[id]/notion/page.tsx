import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/app/PageHeader";
import { NotionPanel } from "@/components/notion/NotionPanel";
import { IconChevronLeft } from "@/components/ui/icons";
import { Skeleton } from "@/components/ui/Skeleton";
import { getNotionPanel } from "@/server/dal-notion";

export const metadata: Metadata = { title: "Notion sync" };

function PanelSkeleton() {
  return (
    <div role="status" aria-label="Loading" aria-busy="true" className="flex max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2 pb-4">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-8 w-56" />
      </div>
      <Skeleton className="h-5 w-80 max-w-full" />
      <Skeleton className="h-9 w-32" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

async function PanelData({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getNotionPanel(id);
  if (!data) notFound();
  return (
    <div className="flex max-w-4xl flex-col">
      <Link
        href={`/projects/${data.project.id}`}
        className="-ml-1 mb-2 inline-flex w-fit items-center gap-1 text-sm text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <IconChevronLeft size={14} aria-hidden />
        {data.project.name}
      </Link>
      <PageHeader title="Notion sync" />
      <NotionPanel data={data} />
    </div>
  );
}

/** Project → Notion settings. Its own segment, so the project page itself is untouched. */
export default function ProjectNotionRoute({ params }: PageProps<"/projects/[id]/notion">) {
  return (
    <Suspense fallback={<PanelSkeleton />}>
      <PanelData params={params} />
    </Suspense>
  );
}
