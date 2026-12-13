"use client";

import Link from "next/link";
import { useEffect } from "react";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/app/Empty";

/**
 * What every error boundary shows (DESIGN.md §14): what happened, whether data is safe, one action.
 * The technical text sits behind a "Details" disclosure, never in the title.
 */
export function ErrorPanel({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const err = error instanceof Error ? error : null;
  const digest = (err as (Error & { digest?: string }) | null)?.digest;
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 py-8">
      <Empty
        tone="error"
        titleAs="h1"
        title="This page didn’t load"
        action={
          <>
            <Button variant="primary" onClick={retry}>
              Try again
            </Button>
            <Button asChild variant="secondary">
              <Link href="/projects">Go to projects</Link>
            </Button>
          </>
        }
      >
        Your data is safe. Something went wrong while building this page. Trying again usually works.
      </Empty>
      {digest || err?.message ? (
        <details className="text-sm text-ink-2">
          <summary className="w-fit cursor-pointer rounded-xs py-1 font-semibold text-ink-2 hover:text-ink">Details</summary>
          <p className="mt-2 break-words text-ink-2">
            {digest ? <>Reference: {digest}. </> : null}
            {process.env.NODE_ENV === "production" ? null : err?.message}
          </p>
        </details>
      ) : null}
    </div>
  );
}
