import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Empty } from "@/components/app/Empty";
import { PageHeader } from "@/components/app/PageHeader";
import { OAUTH_ERRORS } from "@/components/notion/copy";
import { ConnectWizard } from "@/components/notion/ConnectWizard";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { getNotionWizardContext } from "@/server/dal-notion";

export const metadata: Metadata = { title: "Import from Notion" };

/**
 * Notion connect wizard: connect → map fields → import. The OAuth callback comes back here with
 * `?step=mapping&integration=<id>` or `?error=<code>` (RF10); `source` keeps the chosen table
 * across a refresh.
 */
export default function NotionImportPage({ searchParams }: PageProps<"/projects/new/notion">) {
  return (
    <div className="flex max-w-5xl flex-col">
      <PageHeader
        title="Import from Notion"
      />
      <Suspense fallback={<WizardSkeleton />}>
        <WizardLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function WizardSkeleton() {
  return (
    <div role="status" aria-label="Loading" aria-busy="true" className="flex flex-col gap-6">
      <Skeleton className="h-7 w-72 max-w-full" />
      <Skeleton className="h-9 w-full max-w-xl" />
      <Skeleton className="h-9 w-full max-w-xl" />
    </div>
  );
}

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);

async function WizardLoader({ searchParams }: { searchParams: PageProps<"/projects/new/notion">["searchParams"] }) {
  const sp = await searchParams;
  const integrationId = one(sp.integration);
  const errorCode = one(sp.error);
  const ctx = await getNotionWizardContext(integrationId);
  if (!ctx.canManage) {
    return (
      <Empty
        title="Only admins can connect Notion"
        action={
          <Button asChild variant="secondary">
            <Link href="/projects/new">Start a blank project</Link>
          </Button>
        }
      >
        Ask a workspace founder or admin to connect the database. Connecting stores a Notion token for the whole workspace.
      </Empty>
    );
  }
  const initialError = errorCode
    ? (OAUTH_ERRORS[errorCode] ?? OAUTH_ERRORS.failed)
    : integrationId && !ctx.integration
      ? "That Notion connection was not found or has been disconnected. Connect again."
      : null;
  const source = ctx.integration
    ? { integrationId: ctx.integration.id, title: ctx.integration.title, dataSources: ctx.integration.dataSources.map((d) => ({ id: d.id, name: d.name })) }
    : null;
  return (
    <ConnectWizard
      oauthEnabled={ctx.oauthEnabled}
      serverToken={ctx.serverToken}
      initialSource={source}
      initialDataSourceId={one(sp.source)}
      initialError={initialError}
    />
  );
}
