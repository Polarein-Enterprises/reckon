/*
 * Command palette registry. Framework-free store; React wiring in `hooks/useRegisterCommands.ts`
 * and the UI in `components/app/CommandPalette.tsx`.
 *
 * Any page or component can add commands while it is mounted. Commands with the same `id`
 * replace each other (last registered wins), so a page can override a base command.
 */
import type { ReactNode } from "react";

export interface PaletteCommand {
  /** Stable and unique, e.g. "go:projects" or "project:3f2…". */
  id: string;
  /** What the person reads and searches: a verb phrase, sentence case ("Log check-in"). */
  label: string;
  /** Group heading. Known groups sort first (see GROUP_ORDER); others follow alphabetically. */
  group: string;
  icon?: ReactNode;
  /** Extra search terms that are not shown. */
  keywords?: readonly string[];
  /** Shortcut hint shown at the end of the row, e.g. "G P". Display only. */
  shortcut?: string;
  /** Short grey text after the label (a project's health, a task's current status). */
  hint?: string;
  perform: () => void;
}

export const GROUP_ORDER = ["On this page", "Projects", "Tasks", "Create", "Go to", "Preferences", "Account"] as const;

type Listener = () => void;

function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<Listener>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      listeners.forEach((l) => l());
    },
    subscribe(l: Listener) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
}

/* Registered commands -------------------------------------------------- */

const owners = new Map<symbol, readonly PaletteCommand[]>();
const EMPTY: readonly PaletteCommand[] = [];
const commandStore = createStore<readonly PaletteCommand[]>(EMPTY);

function rebuild() {
  const byId = new Map<string, PaletteCommand>();
  for (const list of owners.values()) for (const c of list) byId.set(c.id, c);
  commandStore.set(byId.size ? [...byId.values()] : EMPTY);
}

/** Sets (or replaces) the commands owned by `owner`. Returns a function that removes them. */
export function setCommands(owner: symbol, commands: readonly PaletteCommand[]): () => void {
  owners.set(owner, commands);
  rebuild();
  return () => {
    owners.delete(owner);
    rebuild();
  };
}

export const commandsStore = {
  subscribe: commandStore.subscribe,
  getSnapshot: commandStore.get,
  getServerSnapshot: () => EMPTY,
};

/* Open state ------------------------------------------------------------ */

const paletteOpen = createStore(false);
export const paletteOpenStore = {
  subscribe: paletteOpen.subscribe,
  getSnapshot: paletteOpen.get,
  getServerSnapshot: () => false,
};
export const openCommandPalette = () => paletteOpen.set(true);
export const closeCommandPalette = () => paletteOpen.set(false);
export const toggleCommandPalette = () => paletteOpen.set(!paletteOpen.get());

/* Notifications: a request counter, so every "open" is a new value the visible bell reacts to. */
const notificationsRequest = createStore(0);
export const notificationsRequestStore = {
  subscribe: notificationsRequest.subscribe,
  getSnapshot: notificationsRequest.get,
  getServerSnapshot: () => 0,
};
export const openNotifications = () => notificationsRequest.set(notificationsRequest.get() + 1);

const helpOpen = createStore(false);
export const shortcutHelpStore = {
  subscribe: helpOpen.subscribe,
  getSnapshot: helpOpen.get,
  getServerSnapshot: () => false,
};
export const setShortcutHelpOpen = (open: boolean) => helpOpen.set(open);

/* Ordering ---------------------------------------------------------------- */

export function groupCommands(commands: readonly PaletteCommand[]): { group: string; items: PaletteCommand[] }[] {
  const map = new Map<string, PaletteCommand[]>();
  for (const c of commands) {
    const list = map.get(c.group) ?? [];
    list.push(c);
    map.set(c.group, list);
  }
  const rank = (g: string) => {
    const i = (GROUP_ORDER as readonly string[]).indexOf(g);
    return i === -1 ? GROUP_ORDER.length : i;
  };
  return [...map.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([group, items]) => ({ group, items }));
}
