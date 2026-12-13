"use client";

import { useSyncExternalStore } from "react";

const noop = () => () => {};
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** "⌘K" on Apple devices, "Ctrl K" elsewhere. Renders the Ctrl form on the server and while hydrating. */
export function useModKeyLabel(key = "K"): string {
  const mac = useSyncExternalStore(noop, isMac, () => false);
  return mac ? `⌘${key}` : `Ctrl ${key}`;
}
