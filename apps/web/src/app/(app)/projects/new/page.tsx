import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/app/PageHeader";
import { ConnectNotionLink } from "@/components/notion/ConnectNotionLink";
import { NewProjectForm } from "@/components/projects/NewProjectForm";
import { Button } from "@/components/ui/Button";
import { IconDocument } from "@/components/ui/icons";

export const metadata: Metadata = { title: "New project" };

/** Older links used `?from=prd`; the PRD start has its own page now. */
async function FromPrd({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if ((await searchParams).from === "prd") redirect("/projects/new/prd");
  return null;
}

/** `?from=blank` (and anything else but `prd`) opens the blank form. */
export default function NewProjectPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <>
      <Suspense fallback={null}>
        <FromPrd searchParams={searchParams} />
      </Suspense>
      <PageHeader
        title="New project"
        actions={
          <>
            <Button asChild variant="secondary">
              <Link href="/projects/new/prd">
                <IconDocument size={16} />
                Start from a PRD
              </Link>
            </Button>
            <ConnectNotionLink />
          </>
        }
      />
      <NewProjectForm />
    </>
  );
}
