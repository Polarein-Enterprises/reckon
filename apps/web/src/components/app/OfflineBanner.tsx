"use client";

import { useSyncExternalStore } from "react";
import { IconOffline } from "@/components/ui/icons";

function subscribe(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** Live `navigator.onLine`. Reports online on the server and while hydrating. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
}

/**
 * Slim bar under the top bar. Edits are not queued offline yet (DESIGN.md §14 shows the queued
 * version), so it says only what is true: pages that are not loaded yet will not open.
 */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2.5 border-b border-line px-4 py-2 text-sm text-ink min-[1180px]:px-8"
    >
      <IconOffline size={16} className="mt-0.5 shrink-0 text-ink-2" />
      <p>
        <span className="font-semibold">You&rsquo;re offline.</span>{" "}
        <span className="text-ink-2">Pages you have already opened still work. Changes won&rsquo;t save until you reconnect.</span>
      </p>
    </div>
  );
}
