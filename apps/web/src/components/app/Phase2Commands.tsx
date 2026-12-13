"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { useRegisterCommands } from "@/hooks/useRegisterCommands";
import { useShortcut } from "@/hooks/useShortcut";
import type { PaletteCommand } from "@/lib/commands";
import { shortcutLabel } from "@/lib/shortcuts";
import { useAccount } from "./account";
import { phase2Nav } from "./nav";

/**
 * Leaderboard and Team in the command palette and as shortcuts (g l, g t), only when the workspace
 * has Phase 2 on and the role may open them (the same rule as the sidebar, `phase2Nav`). Reads the
 * account, so it must sit under <Suspense>. Renders nothing.
 */
export function Phase2Commands() {
  const account = useAccount();
  const router = useRouter();
  const items = useMemo(() => (account?.workspace?.phase2 ? phase2Nav(account.workspace.role) : []), [account]);
  const has = (href: string) => items.some((i) => i.href === href);

  useShortcut("go-leaderboard", () => router.push("/leaderboard"), has("/leaderboard"));
  useShortcut("go-team", () => router.push("/team"), has("/team"));

  const commands = useMemo<PaletteCommand[]>(
    () =>
      items.map((item) => {
        const Icon = item.icon;
        return {
          id: `go:${item.href.slice(1)}`,
          label: `Go to ${item.label.toLowerCase()}`,
          group: "Go to",
          icon: <Icon size={16} />,
          keywords: ["open", "navigate", ...(item.href === "/team" ? ["people", "scores", "members"] : ["ranking", "scores"])],
          shortcut: item.shortcut ? shortcutLabel(item.shortcut) : undefined,
          perform: () => router.push(item.href),
        };
      }),
    [items, router],
  );
  useRegisterCommands(commands);
  return null;
}
