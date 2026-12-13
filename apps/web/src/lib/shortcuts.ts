/*
 * Keyboard shortcut registry. Framework-free: definitions, display labels and the matcher.
 * React wiring lives in `hooks/useShortcut.ts`; the listener is `components/app/ShortcutListener.tsx`.
 *
 * Rules: single keys or two-key sequences ("g" then "p", within 1 s). Never fires while the user
 * is typing in a field, with Ctrl/Cmd/Alt held, or while a dialog is open. ⌘K / Ctrl+K belongs to
 * the command palette and is not part of this registry.
 */

export type ShortcutGroup = "Create" | "Go to" | "General";

export interface ShortcutDef {
  id: ShortcutId;
  /** One key, or two for a sequence. Lower case; "?" and "," are literal characters. */
  keys: readonly [string] | readonly [string, string];
  label: string;
  group: ShortcutGroup;
  /** Where it works, shown in the help dialog when it is not global. */
  scope?: string;
  /** Listed in the help dialog only while a handler is registered (Phase 2 pages, by role). */
  conditional?: boolean;
}

export const SHORTCUTS = [
  { id: "new-project", keys: ["n"], label: "New project", group: "Create" },
  { id: "new-task", keys: ["c"], label: "New task", group: "Create", scope: "On a project" },
  { id: "go-projects", keys: ["g", "p"], label: "Go to projects", group: "Go to" },
  { id: "go-score", keys: ["g", "s"], label: "Go to my score", group: "Go to" },
  { id: "go-portfolio", keys: ["g", "f"], label: "Go to portfolio", group: "Go to" },
  { id: "go-workload", keys: ["g", "w"], label: "Go to workload", group: "Go to" },
  { id: "go-activity", keys: ["g", "a"], label: "Go to activity", group: "Go to" },
  { id: "go-leaderboard", keys: ["g", "l"], label: "Go to leaderboard", group: "Go to", conditional: true },
  { id: "go-team", keys: ["g", "t"], label: "Go to team", group: "Go to", conditional: true },
  { id: "go-settings", keys: ["g", ","], label: "Go to settings", group: "Go to" },
  { id: "raise-blocker", keys: ["b"], label: "Raise a blocker", group: "Create", scope: "On a project" },
  { id: "open-notifications", keys: ["g", "i"], label: "Open notifications", group: "Go to" },
  { id: "show-help", keys: ["?"], label: "Show keyboard shortcuts", group: "General" },
] as const;

export type ShortcutId = (typeof SHORTCUTS)[number]["id"];

const byId = new Map<string, ShortcutDef>((SHORTCUTS as readonly ShortcutDef[]).map((s) => [s.id, s]));

export function getShortcut(id: ShortcutId): ShortcutDef {
  const s = byId.get(id);
  if (!s) throw new Error(`Unknown shortcut ${id}`);
  return s;
}

const KEY_NAMES: Record<string, string> = { ",": ",", "?": "?" };

/** The keys as separate caps, e.g. ["G", "P"] or ["C"]. */
export function shortcutKeys(id: ShortcutId): string[] {
  return getShortcut(id).keys.map((k) => KEY_NAMES[k] ?? k.toUpperCase());
}

/** One string for tooltips and `Kbd`: "C" or "G P". */
export function shortcutLabel(id: ShortcutId): string {
  return shortcutKeys(id).join(" ");
}

/* ------------------------------------------------------------------ */
/* Handlers                                                             */
/* ------------------------------------------------------------------ */

type Handler = () => void;
const handlers = new Map<ShortcutId, Handler[]>();

/** Registers a handler; the most recently registered one for an id wins. Returns the unregister function. */
export function registerShortcutHandler(id: ShortcutId, fn: Handler): () => void {
  const list = handlers.get(id) ?? [];
  list.push(fn);
  handlers.set(id, list);
  return () => {
    const cur = handlers.get(id);
    if (!cur) return;
    const i = cur.lastIndexOf(fn);
    if (i >= 0) cur.splice(i, 1);
    if (cur.length === 0) handlers.delete(id);
  };
}

/** True when some page or component currently handles this shortcut. */
export function hasShortcutHandler(id: ShortcutId): boolean {
  return (handlers.get(id)?.length ?? 0) > 0;
}

/* ------------------------------------------------------------------ */
/* Matching                                                             */
/* ------------------------------------------------------------------ */

export const SEQUENCE_TIMEOUT_MS = 1000;

export interface KeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat?: boolean;
}

export interface Matcher {
  /** Feed a key press; returns the matched shortcut id, or null. `now` is a ms timestamp. */
  press(input: KeyInput, now: number): ShortcutId | null;
  reset(): void;
}

/** Stateful matcher for single keys and two-key sequences. Pure: no DOM, no timers. */
export function createMatcher(defs: readonly ShortcutDef[] = SHORTCUTS as readonly ShortcutDef[]): Matcher {
  let pending: { key: string; at: number } | null = null;
  const prefixes = new Set(defs.filter((d) => d.keys.length === 2).map((d) => d.keys[0]));
  return {
    reset() {
      pending = null;
    },
    press(input, now) {
      if (input.ctrlKey || input.metaKey || input.altKey || input.repeat) {
        pending = null;
        return null;
      }
      const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
      if (key.length !== 1) return null; // Shift, Escape, arrows… leave a pending prefix alone
      if (pending && now - pending.at <= SEQUENCE_TIMEOUT_MS) {
        const first = pending.key;
        pending = null;
        const hit = defs.find((d) => d.keys.length === 2 && d.keys[0] === first && d.keys[1] === key);
        if (hit) return hit.id;
      } else {
        pending = null;
      }
      const single = defs.find((d) => d.keys.length === 1 && d.keys[0] === key);
      if (single) return single.id;
      if (prefixes.has(key)) pending = { key, at: now };
      return null;
    },
  };
}

/** Keys typed into a field must never trigger shortcuts. */
export function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** Runs the handler for `id`, if one is registered. Returns whether one ran. */
export function runShortcut(id: ShortcutId): boolean {
  const list = handlers.get(id);
  const fn = list?.[list.length - 1];
  if (!fn) return false;
  fn();
  return true;
}
