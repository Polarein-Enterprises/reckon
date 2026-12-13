"use client";

import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { Kbd } from "@/components/ui/Kbd";
import { useModKeyLabel } from "@/hooks/useModKey";
import { useShortcut } from "@/hooks/useShortcut";
import { openNotifications, setShortcutHelpOpen, shortcutHelpStore } from "@/lib/commands";
import {
  SHORTCUTS,
  createMatcher,
  hasShortcutHandler,
  isTypingTarget,
  runShortcut,
  shortcutKeys,
  type ShortcutDef,
  type ShortcutGroup,
} from "@/lib/shortcuts";

/**
 * One global key listener plus the base shortcut handlers (navigation, new project, help).
 * Pages add their own with `useShortcut("new-task", …)`. Mounted once in the app frame.
 */
export function ShortcutListener() {
  const router = useRouter();
  useShortcut("new-project", () => router.push("/projects/new"));
  useShortcut("go-projects", () => router.push("/projects"));
  useShortcut("go-score", () => router.push("/score"));
  useShortcut("go-portfolio", () => router.push("/portfolio"));
  useShortcut("go-workload", () => router.push("/workload"));
  useShortcut("go-activity", () => router.push("/activity"));
  useShortcut("go-settings", () => router.push("/settings"));
  useShortcut("show-help", () => setShortcutHelpOpen(true));
  useShortcut("open-notifications", openNotifications);

  useEffect(() => {
    const matcher = createMatcher();
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || isTypingTarget(e.target)) return;
      // A dialog, the palette, a menu or a listbox is open: keys belong to it (menus use letters for typeahead).
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) {
        matcher.reset();
        return;
      }
      const id = matcher.press(e, Date.now());
      if (id && runShortcut(id)) e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return <ShortcutHelp />;
}

const GROUPS: ShortcutGroup[] = ["Create", "Go to", "General"];

function Keys({ id }: { id: ShortcutDef["id"] }) {
  const keys = shortcutKeys(id);
  return (
    <span className="flex items-center gap-1">
      {keys.map((k, i) => (
        <span key={i} className="flex items-center gap-1">
          {i > 0 ? <span className="text-sm text-ink-3">then</span> : null}
          <Kbd>{k}</Kbd>
        </span>
      ))}
    </span>
  );
}

/** The "?" dialog. Lists everything in the registry plus ⌘K. */
function ShortcutHelp() {
  const open = useSyncExternalStore(shortcutHelpStore.subscribe, shortcutHelpStore.getSnapshot, shortcutHelpStore.getServerSnapshot);
  const mod = useModKeyLabel();
  return (
    <Dialog
      open={open}
      onOpenChange={setShortcutHelpOpen}
      title="Keyboard shortcuts"
    >
      <div className="flex flex-col gap-5">
        <section aria-label="Search" className="flex items-center justify-between gap-4 text-base">
          <span>Search and run any command</span>
          <span className="flex items-center gap-1">
            {mod.split(" ").map((k, i) => (
              <Kbd key={i}>{k}</Kbd>
            ))}
          </span>
        </section>
        {GROUPS.map((g) => (
          <section key={g} aria-labelledby={`sc-${g}`} className="flex flex-col gap-2">
            <h3 id={`sc-${g}`} className="text-sm font-semibold text-ink-2">
              {g}
            </h3>
            <ul className="flex flex-col gap-1.5">
              {(SHORTCUTS as readonly ShortcutDef[])
                .filter((s) => s.group === g && (!s.conditional || hasShortcutHandler(s.id)))
                .map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-4 text-base">
                    <span>
                      {s.label}
                      {s.scope ? <span className="text-ink-3"> ({s.scope.toLowerCase()})</span> : null}
                    </span>
                    <Keys id={s.id} />
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
