import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { LogoMark } from "@/components/app/Logo";
import { Empty } from "@/components/app/Empty";
import { SharePasswordForm } from "@/components/share/SharePasswordForm";
import { SharedProjectPage } from "@/components/share/SharedProjectPage";
import { Skeleton } from "@/components/ui/Skeleton";
import { getSharedProjectMetrics } from "@/server/services/public-share";
import { clientIp, SHARE_PROOF_COOKIE } from "./share-support";

export const metadata: Metadata = {
  title: "Shared project",
  robots: { index: false, follow: false },
};

/**
 * Public share page (no session, no app chrome). Numbers come from the metrics engine for
 * exactly the shared project and are redacted per the link's options before they get here.
 */
export default function SharePage({ params, searchParams }: PageProps<"/s/[token]">) {
  return (
    <main className="mx-auto w-full max-w-[720px] px-5 pt-8 pb-16 sm:pt-12">
      <Suspense fallback={<ShareSkeleton />}>
        <ShareContent params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

function ShareSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading project" className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 border-b border-line pb-6 sm:pb-8">
        <Skeleton className="h-9 w-[min(28rem,100%)] sm:h-12" />
        <Skeleton className="h-4 w-[min(18rem,80%)]" />
      </div>
      <div className="mt-6 flex justify-center sm:justify-start">
        <Skeleton className="size-60 rounded-full" />
      </div>
    </div>
  );
}

async function ShareContent({
  params,
  searchParams,
}: {
  params: PageProps<"/s/[token]">["params"];
  searchParams: PageProps<"/s/[token]">["searchParams"];
}) {
  const { token } = await params;
  const { e } = await searchParams;
  if (token.length < 20 || token.length > 200) notFound();

  const result = await getSharedProjectMetrics(token, {
    ip: await clientIp(),
    accessProof: (await cookies()).get(SHARE_PROOF_COOKIE)?.value,
  });

  if (result.status === "not_found") notFound();
  if (result.status === "rate_limited") {
    return (
      <div className="flex flex-col gap-8">
        <LogoMark size={28} />
        <Empty tone="error" titleAs="h1" title="Too many requests">Wait a minute, then reload this page.</Empty>
      </div>
    );
  }
  if (result.status === "password_required") {
    return (
      <div className="flex flex-col gap-8 sm:pt-12">
        <LogoMark size={28} />
        <SharePasswordForm token={token} error={e === "wrong" ? "wrong" : e === "rate" ? "rate" : undefined} />
      </div>
    );
  }
  return <SharedProjectPage view={result.data} />;
}
