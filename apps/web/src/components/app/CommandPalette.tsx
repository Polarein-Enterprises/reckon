"use client";

import { Command } from "cmdk";
import { motion } from "motion/react";
import { Dialog as RD } from "radix-ui";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { IconActivity, IconPlus, IconProjects, IconQuestion, IconScore, IconSearch, IconSliders, IconUser } from "@/components/ui/icons";
import { Kbd } from "@/components/ui/Kbd";
import { cx } from "@/components/ui/cx";
import { useRegisterCommands } from "@/hooks/useRegisterCommands";
import { useSignOut } from "@/hooks/useSignOut";
import {
  closeCommandPalette,
  commandsStore,
  groupCommands,
  openNotifications,
  paletteOpenStore,
  setShortcutHelpOpen,
  toggleCommandPalette,
  type PaletteCommand,
} from "@/lib/commands";
import { useMotionTokens } from "@/lib/motion";
import { shortcutLabel } from "@/lib/shortcuts";
import { IconPortfolio, IconWorkload } from "./nav";
import { IconBell } from "./NotificationBell";

/** Commands that exist on every page. Pages add theirs with `useRegisterCommands`. */
function useBaseCommands(): PaletteCommand[] {
  const router = useRouter();
  const signOut = useSignOut();
  return useMemo<PaletteCommand[]>(() => {
    const go = (id: string, label: string, href: string, icon: React.ReactNode, shortcut: Parameters<typeof shortcutLabel>[0], keywords: string[] = []): PaletteCommand => ({
      id,
      label,
      group: "Go to",
      icon,
      keywords: ["open", "navigate", ...keywords],
      shortcut: shortcutLabel(shortcut),
      perform: () => router.push(href),
    });
    return [
      {
        id: "action:new-project",
        label: "New project",
        group: "Create",
        icon: <IconPlus size={16} />,
        keywords: ["create", "add", "start", "prd", "notion", "blank"],
        shortcut: shortcutLabel("new-project"),
        perform: () => router.push("/projects/new"),
      },
      go("go:projects", "Go to projects", "/projects", <IconProjects size={16} />, "go-projects", ["dashboard"]),
      go("go:score", "Go to my score", "/score", <IconScore size={16} />, "go-score"),
      go("go:portfolio", "Go to portfolio", "/portfolio", <IconPortfolio size={16} />, "go-portfolio", ["forecast", "timeline"]),
      go("go:workload", "Go to workload", "/workload", <IconWorkload size={16} />, "go-workload", ["people", "capacity"]),
      go("go:activity", "Go to activity", "/activity", <IconActivity size={16} />, "go-activity", ["history", "log"]),
      go("go:settings", "Go to settings", "/settings", <IconSliders size={16} />, "go-settings", ["preferences", "workspace"]),
      {
        id: "go:notifications",
        label: "Open notifications",
        group: "Go to",
        icon: <IconBell size={16} />,
        keywords: ["inbox", "mentions", "unread", "alerts"],
        shortcut: shortcutLabel("open-notifications"),
        perform: () => openNotifications(),
      },
      {
        id: "action:connect-github",
        label: "Connect GitHub",
        group: "Preferences",
        icon: <IconSliders size={16} />,
        keywords: ["git", "token", "commits", "pull requests", "repository", "integration"],
        perform: () => router.push("/settings#github"),
      },
      {
        id: "pref:shortcuts",
        label: "Show keyboard shortcuts",
        group: "Preferences",
        icon: <IconQuestion size={16} />,
        keywords: ["keys", "help"],
        shortcut: shortcutLabel("show-help"),
        perform: () => setShortcutHelpOpen(true),
      },
      {
        id: "account:sign-out",
        label: "Sign out",
        group: "Account",
        icon: <IconUser size={16} />,
        keywords: ["log out", "logout"],
        perform: () => void signOut(),
      },
    ];
  }, [router, signOut]);
}

/**
 * ⌘K / Ctrl+K command palette (cmdk, restyled). Mount once in the app frame.
 * Open it from elsewhere with `openCommandPalette()` from `lib/commands`.
 */
export function CommandPalette() {
  const t = useMotionTokens();
  const open = useSyncExternalStore(paletteOpenStore.subscribe, paletteOpenStore.getSnapshot, paletteOpenStore.getServerSnapshot);
  const commands = useSyncExternalStore(commandsStore.subscribe, commandsStore.getSnapshot, commandsStore.getServerSnapshot);
  useRegisterCommands(useBaseCommands());

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        toggleCommandPalette();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const groups = useMemo(() => groupCommands(commands), [commands]);

  function run(c: PaletteCommand) {
    closeCommandPalette();
    // Let the dialog start closing so focus returns before the action opens something else.
    window.setTimeout(c.perform, 0);
  }

  return (
    <RD.Root open={open} onOpenChange={(o) => (o ? toggleCommandPalette() : closeCommandPalette())}>
      <RD.Portal>
        <RD.Overlay asChild>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={t.fade.popover}
            className="fixed inset-0 z-40 bg-canvas/85"
          />
        </RD.Overlay>
        <div className="pointer-events-none fixed inset-0 z-50 flex items-start justify-center p-3 pt-[10dvh] min-[640px]:pt-[14dvh]">
          <RD.Content asChild aria-describedby={undefined}>
            <motion.div
              initial={t.presets.popover.initial}
              animate={t.presets.popover.animate}
              transition={t.transition.popover}
              className="pointer-events-auto w-full max-w-[600px] overflow-hidden rounded-lg border border-line bg-canvas shadow-3"
            >
              <RD.Title className="sr-only">Command palette</RD.Title>
              <Command label="Command palette" loop>
                <div className="flex items-center gap-3 border-b border-line px-4">
                  <IconSearch size={17} className="shrink-0 text-ink-3" />
                  <Command.Input
                    placeholder="Search projects, tasks and actions"
                    className="h-13 w-full bg-transparent text-md text-ink outline-none placeholder:text-ink-3"
                  />
                  <Kbd className="shrink-0">Esc</Kbd>
                </div>
                <Command.List className="max-h-[min(420px,55dvh)] overflow-y-auto overscroll-contain p-2">
                  <Command.Empty className="px-3 py-8 text-base text-ink-2">
                    Nothing matches
                  </Command.Empty>
                  {groups.map(({ group, items }) => (
                    <Command.Group
                      key={group}
                      heading={group}
                      className="[&_[cmdk-group-heading]]:px-6 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-sm [&_[cmdk-group-heading]]:font-normal [&_[cmdk-group-heading]]:text-ink-3"
                    >
                      {items.map((c) => (
                        <Command.Item
                          key={c.id}
                          value={c.id}
                          keywords={[c.label, c.group, ...(c.keywords ?? [])]}
                          onSelect={() => run(c)}
                          className={cx(
                            "relative flex min-h-10 cursor-pointer items-center gap-3 pr-3 pl-6 text-base text-ink-2 before:absolute before:left-2 before:text-ink before:opacity-0 before:content-['›']",
                            "data-[selected=true]:text-ink data-[selected=true]:before:opacity-100",
                          )}
                        >
                          {c.icon ? <span className="shrink-0 text-ink-2">{c.icon}</span> : null}
                          <span className="min-w-0 flex-1 truncate">{c.label}</span>
                          {c.hint ? <span className="shrink-0 text-sm text-ink-3">{c.hint}</span> : null}
                          {c.shortcut ? (
                            <span className="flex shrink-0 gap-1">
                              {c.shortcut.split(" ").map((k, i) => (
                                <Kbd key={i}>{k}</Kbd>
                              ))}
                            </span>
                          ) : null}
                        </Command.Item>
                      ))}
                    </Command.Group>
                  ))}
                </Command.List>
                <div className="hidden items-center gap-4 border-t border-line px-4 py-2.5 text-sm text-ink-3 min-[640px]:flex">
                  <span className="flex items-center gap-1.5">
                    <Kbd>↑</Kbd>
                    <Kbd>↓</Kbd> move
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Kbd>↵</Kbd> run
                  </span>
                </div>
              </Command>
            </motion.div>
          </RD.Content>
        </div>
      </RD.Portal>
    </RD.Root>
  );
}
