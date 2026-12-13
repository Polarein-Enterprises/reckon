"use client";

import { Suspense, type ReactNode } from "react";
import { useAccount } from "@/components/app/account";
import { Button } from "@/components/ui/Button";
import { Kbd } from "@/components/ui/Kbd";
import { Skeleton } from "@/components/ui/Skeleton";
import { useModKeyLabel } from "@/hooks/useModKey";
import { useSignOut } from "@/hooks/useSignOut";
import { setShortcutHelpOpen } from "@/lib/commands";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section id={title.toLowerCase()} data-settings={title} className="flex scroll-mt-20 flex-col gap-3">
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

function AccountRows() {
  const account = useAccount();
  const signOut = useSignOut();
  if (!account) return null;
  return (
    <dl className="grid grid-cols-[8rem_1fr] gap-x-6 gap-y-2 text-sm">
      <dt className="text-ink-2">Name</dt>
      <dd className="min-w-0 truncate">{account.user.name || "Not set"}</dd>
      <dt className="text-ink-2">Email</dt>
      <dd className="min-w-0 truncate">{account.user.email}</dd>
      <dt className="text-ink-2">Workspace</dt>
      <dd className="min-w-0 truncate">{account.workspace?.name ?? "None"}</dd>
      <dd className="col-span-2 pt-2">
        <Button size="sm" variant="secondary" onClick={() => void signOut()}>
          Sign out
        </Button>
      </dd>
    </dl>
  );
}

/** Settings that exist today. Workspace settings (holidays, health thresholds, score weights) arrive with their features. */
export function SettingsPanels() {
  const mod = useModKeyLabel();
  return (
    <div className="flex flex-col gap-6">
      <Section title="Account">
        <Suspense fallback={<Skeleton className="h-24 w-full" />}>
          <AccountRows />
        </Suspense>
      </Section>
      <Section title="Keyboard">
        <dl className="grid grid-cols-[8rem_1fr] items-center gap-x-6 gap-y-2 text-sm">
          <dt className="text-ink-2">Shortcuts</dt>
          <dd className="flex items-center gap-3">
            <Kbd>?</Kbd>
            <Button size="sm" variant="secondary" onClick={() => setShortcutHelpOpen(true)}>
              Show shortcuts
            </Button>
          </dd>
          <dt className="text-ink-2">Commands</dt>
          <dd>
            <Kbd>{mod}</Kbd>
          </dd>
        </dl>
      </Section>
    </div>
  );
}
