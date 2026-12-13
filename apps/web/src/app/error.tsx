"use client";

import { ErrorPanel } from "@/components/app/ErrorPanel";

/** Outside the signed-in frame (sign-in, public pages). */
export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center px-5">
      <ErrorPanel error={error} retry={retry} />
    </main>
  );
}
