"use client";

import { useEffect, useRef } from "react";
import { registerShortcutHandler, type ShortcutId } from "@/lib/shortcuts";

/**
 * Handle a registered shortcut while this component is mounted.
 * `handler` may change every render; the latest one is always called.
 * Pass `enabled: false` to pause it (e.g. while a form is open).
 */
export function useShortcut(id: ShortcutId, handler: () => void, enabled = true): void {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    return registerShortcutHandler(id, () => ref.current());
  }, [id, enabled]);
}
