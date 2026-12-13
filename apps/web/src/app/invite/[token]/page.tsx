import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getSession } from "@/server/session";
import { LogoMark } from "@/components/app/Logo";
import { AcceptInviteForm } from "./AcceptInviteForm";

export const metadata: Metadata = {
  title: "Accept invitation",
  robots: { index: false, follow: false },
};

const PROBLEMS: Record<string, string> = {
  not_found: "The link is invalid, already used or expired. Ask for a new invitation.",
  forbidden: "This invitation was sent to a different email address. Sign in with that address to accept it.",
  conflict: "This invitation was already used.",
  validation: "That invitation link is not valid.",
  unauthenticated: "Sign in to accept the invitation.",
};

export default function InvitePage({ params, searchParams }: PageProps<"/invite/[token]">) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-8 px-5 py-12">
      <LogoMark size={28} />
      <Suspense fallback={<p className="text-base text-ink-2" aria-busy="true">Loading</p>}>
        <InviteContent params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function InviteContent({
  params,
  searchParams,
}: {
  params: PageProps<"/invite/[token]">["params"];
  searchParams: PageProps<"/invite/[token]">["searchParams"];
}) {
  const { token } = await params;
  const { e } = await searchParams;
  const session = await getSession();
  if (!session) redirect(`/sign-in?next=${encodeURIComponent(`/invite/${token}`)}`);
  const problem = typeof e === "string" ? (PROBLEMS[e] ?? "Something went wrong. Try again.") : null;
  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold text-ink">Accept your invitation</h1>
        <p className="text-base text-ink-2">
          You are signed in as <span className="font-medium text-ink">{session.user.email}</span>. The invitation must have been sent to this address.
        </p>
      </div>
      {problem ? <p role="alert" className="border-l border-off-track pl-3 text-base text-off-track-ink">{problem}</p> : null}
      <AcceptInviteForm token={token} />
    </section>
  );
}
