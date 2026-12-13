import type { ReactNode } from "react";
import { Suspense } from "react";
import { AppFrame } from "@/components/app/AppFrame";
import { PageSkeleton } from "@/components/app/PageSkeleton";
import { getAccount, requireWorkspace } from "@/server/session";

/** Holds the page back until there is a session and a workspace; otherwise redirects to sign-in. */
async function AuthGate({ children }: { children: ReactNode }) {
  await requireWorkspace();
  return <>{children}</>;
}

/**
 * Signed-in frame. The frame itself is static; the account (name, workspace) is passed down as
 * an unawaited promise and read under <Suspense> in the sidebar, so nothing here blocks the shell.
 * The page area waits for the session check behind a skeleton shaped like a page.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  const account = getAccount();
  return (
    <AppFrame account={account}>
      <Suspense fallback={<PageSkeleton />}>
        <AuthGate>{children}</AuthGate>
      </Suspense>
    </AppFrame>
  );
}
