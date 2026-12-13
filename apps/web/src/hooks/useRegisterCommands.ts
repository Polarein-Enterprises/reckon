"use client";

import { useEffect } from "react";
import { setCommands, type PaletteCommand } from "@/lib/commands";

/**
 * Adds commands to the ⌘K palette while the calling component is mounted.
 * Memoise `commands` (useMemo) so the list is only re-registered when it changes.
 */
export function useRegisterCommands(commands: readonly PaletteCommand[]): void {
  useEffect(() => {
    if (commands.length === 0) return;
    return setCommands(Symbol("commands"), commands);
  }, [commands]);
}
