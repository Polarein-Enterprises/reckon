"use client";

import { Popover as RP } from "radix-ui";
import { useRouter } from "next/navigation";
import { startTransition, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from "react";
import { motion } from "motion/react";
import { useMotionTokens } from "@/lib/motion";
import { notificationsRequestStore } from "@/lib/commands";
import { cx } from "@/components/ui/cx";
import { IconCheck } from "@/components/ui/icons";
import { formatStamp } from "@/components/projects/format";
import { listNotifications, markAllNotificationsRead, markNotificationsRead, markNotificationsUnread, unreadNotificationCount } from "@/server/actions/notifications";
import type { NotificationDTO } from "@/server/services/dto";
import { badgeText, dayGroup, describeNotification, shortAgo, type DayGroup } from "./notification-text";

const POLL_MS = 60_000;
const PAGE = 30;

/** Where a notification leads: the task (with its thread open), the request thread, or the project. */
export function notificationHref(n: Pick<NotificationDTO, "projectId" | "taskId" | "requestId">): string | null {
  if (!n.projectId) return null;
  const q = new URLSearchParams();
  if (n.taskId) {
    q.set("section", "tasks");
    q.set("task", n.taskId);
  } else if (n.requestId) q.set("section", "requests");
  if (n.requestId) q.set("request", n.requestId);
  const qs = q.toString();
  return `/projects/${n.projectId}${qs ? `?${qs}` : ""}`;
}

/**
 * The unread count, polled every minute while the tab is visible (and at once when it becomes visible again). No
 * sockets. `announce` holds the live-region text when the count goes up.
 */
export function useUnreadCount() {
  const [count, setCount] = useState(0);
  const [announce, setAnnounce] = useState("");
  const last = useRef<number | null>(null);
  const refresh = useCallback(() => {
    startTransition(async () => {
      const r = await unreadNotificationCount().catch(() => null);
      if (!r?.ok) return;
      if (last.current !== null && r.data > last.current) {
        const n = r.data - last.current;
        setAnnounce(n === 1 ? "1 new notification" : `${n} new notifications`);
      }
      last.current = r.data;
      setCount(r.data);
    });
  }, []);
  useEffect(() => {
    let timer = 0;
    const start = () => {
      window.clearInterval(timer);
      if (document.visibilityState !== "visible") return;
      refresh();
      timer = window.setInterval(refresh, POLL_MS);
    };
    start();
    document.addEventListener("visibilitychange", start);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", start);
    };
  }, [refresh]);
  const set = useCallback((n: number) => {
    last.current = n;
    setCount(n);
  }, []);
  return { count, setCount: set, refresh, announce };
}

const PHONE = "(max-width: 767.98px)";
function usePhone() {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(PHONE);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}

export function IconBell({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      <path d="M5 8.5a5 5 0 0 1 10 0c0 3.5 1.2 5 1.8 5.6H3.2C3.8 13.5 5 12 5 8.5Z" />
      <path d="M8.2 16.6a2 2 0 0 0 3.6 0" />
    </svg>
  );
}

type Filter = "all" | "unread" | "mentions";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "unread", label: "Unread" },
  { value: "mentions", label: "Mentions" },
];
const EMPTY: Record<Filter, string> = { all: "No notifications", unread: "You’re all caught up", mentions: "No mentions" };

/**
 * The bell and its inbox (DESIGN.md §18). Desktop: a 420 px popover anchored to the bell. Phone: a sheet that
 * fills the screen under the top bar. One row per notification; arrows move, Enter opens, `e` marks read.
 */
export function NotificationBell({ unread, setUnread, size = "md" }: { unread: number; setUnread: (n: number) => void; size?: "md" | "lg" }) {
  const t = useMotionTokens();
  const router = useRouter();
  const phone = usePhone();
  const underline = useId();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [items, setItems] = useState<NotificationDTO[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /** Ids seen in an earlier load; rows not in it slide in. Null until the first load, so the first list doesn't. */
  const known = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  /** When the list was loaded; times and day groups are relative to it (the panel is short-lived). */
  const [now, setNow] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // "Open notifications" (palette, g i): only the bell that is on screen answers (desktop pill or phone bar).
  const request = useSyncExternalStore(notificationsRequestStore.subscribe, notificationsRequestStore.getSnapshot, notificationsRequestStore.getServerSnapshot);
  const seenRequest = useRef(request);
  /** Only the latest load may write: a quick filter switch, or "Show older" then a switch, must not mix lists. */
  const loadSeq = useRef(0);

  // Filtering is server-side (`filter`), so each filter loads its own pages.
  const load = useCallback(
    (after: string | null, f: Filter) => {
      const seq = ++loadSeq.current;
      if (after) setLoadingMore(true);
      else setItems(null);
      startTransition(async () => {
        const r = await listNotifications({ limit: PAGE, filter: f, ...(after ? { cursor: after } : {}) }).catch(() => null);
        if (seq !== loadSeq.current) return;
        setLoadingMore(false);
        if (!r?.ok) {
          setError(r ? r.error.message : "The server didn’t answer.");
          return;
        }
        setError(null);
        setNow(Date.now());
        if (!after) {
          const seen = known.current;
          setFresh(new Set(seen ? r.data.items.filter((i) => !seen.has(i.id)).map((i) => i.id) : []));
        }
        known.current = new Set([...(known.current ?? []), ...r.data.items.map((i) => i.id)]);
        setItems((prev) => (after && prev ? [...prev, ...r.data.items] : r.data.items));
        setCursor(r.data.nextCursor);
        setUnread(r.data.unread);
      });
    },
    [setUnread],
  );

  const markRead = useCallback(
    (ids: string[]) => {
      const now = new Date().toISOString();
      setItems((x) => x?.map((i) => (ids.includes(i.id) && !i.readAt ? { ...i, readAt: now } : i)) ?? null);
      startTransition(async () => {
        const r = await markNotificationsRead({ ids }).catch(() => null);
        if (r?.ok) setUnread(r.data);
        // Not saved: the rows this call marked read are unread again.
        else setItems((x) => x?.map((i) => (ids.includes(i.id) && i.readAt === now ? { ...i, readAt: null } : i)) ?? null);
      });
    },
    [setUnread],
  );

  useEffect(() => {
    if (request === seenRequest.current) return;
    seenRequest.current = request;
    if (!trigger.current?.offsetParent) return;
    setOpen(true);
    load(null, filter);
  }, [request, load, filter]);

  const markUnread = useCallback(
    (ids: string[]) => {
      const was = new Map((items ?? []).filter((i) => ids.includes(i.id)).map((i) => [i.id, i.readAt]));
      setItems((x) => x?.map((i) => (ids.includes(i.id) ? { ...i, readAt: null } : i)) ?? null);
      startTransition(async () => {
        const r = await markNotificationsUnread({ ids }).catch(() => null);
        if (r?.ok) setUnread(r.data);
        else setItems((x) => x?.map((i) => (was.has(i.id) && i.readAt === null ? { ...i, readAt: was.get(i.id) ?? null } : i)) ?? null);
      });
    },
    [items, setUnread],
  );

  function pick(n: NotificationDTO) {
    setOpen(false);
    if (!n.readAt) markRead([n.id]);
    const href = notificationHref(n);
    if (href) router.push(href);
  }

  function markAll() {
    setItems((x) => x?.map((i) => ({ ...i, readAt: i.readAt ?? new Date().toISOString() })) ?? null);
    setUnread(0);
    startTransition(async () => {
      const r = await markAllNotificationsRead().catch(() => null);
      if (r?.ok) setUnread(r.data);
      // Not saved: reload the list and the count as the server has them.
      else load(null, filter);
    });
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-row]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (e.key === "ArrowDown") next = at < 0 ? 0 : Math.min(at + 1, rows.length - 1);
    else if (e.key === "ArrowUp") next = at <= 0 ? 0 : at - 1;
    else if (e.key === "Home" && at >= 0) next = 0;
    else if (e.key === "End" && at >= 0) next = rows.length - 1;
    else if ((e.key === "e" || e.key === "u") && at >= 0 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const id = rows[at].dataset.row;
      if (id) (e.key === "e" ? markRead : markUnread)([id]);
      e.preventDefault();
      return;
    }
    if (next >= 0 && rows[next]) {
      e.preventDefault();
      rows[next].focus();
    }
  }

  const shown = items;
  const groups: { label: DayGroup; rows: NotificationDTO[] }[] = [];
  for (const n of shown ?? []) {
    const g = dayGroup(n.createdAt, new Date(now));
    const last = groups.at(-1);
    if (last?.label === g) last.rows.push(n);
    else groups.push({ label: g, rows: [n] });
  }
  let index = 0;

  return (
    <RP.Root
      open={open}
      modal={phone}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) load(null, filter);
      }}
    >
      {/* Phone: anchor to the bottom edge of the top bar (the nearest positioned ancestor) so the sheet starts under it. */}
      {phone ? <RP.Anchor className="pointer-events-none absolute inset-x-0 bottom-0 h-0" /> : null}
      <RP.Trigger
        ref={trigger}
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        className={cx(
          "press inline-flex shrink-0 items-center justify-center gap-1 rounded-full transition-colors hover:text-ink data-[state=open]:text-ink",
          unread ? "px-2.5 text-ink" : "text-ink-2",
          size === "lg" ? "h-11 min-w-11" : "h-9 min-w-9",
        )}
      >
        <IconBell size={size === "lg" ? 19 : 17} />
        {unread ? (
          <span aria-hidden className="num text-sm leading-none font-medium">
            {badgeText(unread)}
          </span>
        ) : null}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content
          align={phone ? "start" : "end"}
          side="bottom"
          sideOffset={phone ? 0 : 10}
          collisionPadding={phone ? 0 : 12}
          avoidCollisions={!phone}
          asChild
          aria-label="Notifications"
          onKeyDown={onKeyDown}
        >
          <motion.div
            initial={t.presets.popover.initial}
            animate={t.presets.popover.animate}
            transition={t.transition.popover}
            className={cx(
              "z-50 flex flex-col bg-canvas",
              phone
                ? "h-[calc(100dvh-3.5rem)] w-screen origin-top border-t border-line"
                : "max-h-[min(600px,calc(100dvh-96px))] w-[420px] max-w-[calc(100vw-24px)] origin-(--radix-popover-content-transform-origin) rounded-md border border-line",
            )}
          >
            <h2 className="sr-only">Notifications</h2>
            <div className="flex h-11 shrink-0 items-stretch justify-between gap-3 border-b border-line px-4">
              <div role="group" aria-label="Show" className="flex items-stretch gap-4">
                {FILTERS.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    aria-pressed={filter === f.value}
                    onClick={() => {
                      if (f.value === filter) return;
                      setFilter(f.value);
                      load(null, f.value);
                    }}
                    className={cx(
                      "relative -mb-px inline-flex items-center gap-1.5 text-sm font-medium transition-colors hover:text-ink",
                      filter === f.value ? "text-ink" : "text-ink-3",
                    )}
                  >
                    {f.label}
                    {f.value === "unread" && unread ? <span className="num font-normal text-ink-3">{unread}</span> : null}
                    {filter === f.value ? (
                      <motion.span aria-hidden layoutId={underline} transition={t.move.list} className="absolute inset-x-0 bottom-0 border-b-2 border-ink" />
                    ) : null}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={markAll}
                disabled={!unread}
                className="self-center text-sm text-ink-2 transition-colors hover:text-ink disabled:text-ink-3 disabled:opacity-60"
              >
                Mark all read
              </button>
            </div>

            <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(6px+env(safe-area-inset-bottom))]">
              {error ? (
                <p className="flex items-center gap-3 px-4 py-5 text-sm text-ink-2">
                  Couldn’t load notifications.
                  <button type="button" onClick={() => load(null, filter)} className="text-ink underline decoration-line-input underline-offset-4 hover:decoration-ink">
                    Retry
                  </button>
                </p>
              ) : null}
              {shown === null && !error ? <SkeletonRows /> : null}
              {shown?.length === 0 ? <p className="px-4 py-8 text-sm text-ink-3">{EMPTY[filter]}</p> : null}
              {groups.map((g) => (
                <section key={g.label} aria-label={g.label}>
                  <h3 className="px-4 pt-3 pb-1 text-xs text-ink-3">{g.label}</h3>
                  <ul>
                    {g.rows.map((n) => (
                      <Row
                        key={n.id}
                        n={n}
                        now={now}
                        index={fresh.has(n.id) ? index++ : -1}
                        onOpen={() => pick(n)}
                        onMarkRead={() => markRead([n.id])}
                        onMarkUnread={() => markUnread([n.id])}
                      />
                    ))}
                  </ul>
                </section>
              ))}
              {cursor && shown ? (
                <div className="px-4 py-3">
                  <button type="button" disabled={loadingMore} onClick={() => load(cursor, filter)} className="text-sm text-ink-2 transition-colors hover:text-ink">
                    {loadingMore ? "Loading…" : "Show older"}
                  </button>
                </div>
              ) : null}
            </div>
          </motion.div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

/** One notification: avatar, sentence, snippet, and a fixed right column that holds the time or the mark-read action. */
function Row({
  n,
  now,
  index,
  onOpen,
  onMarkRead,
  onMarkUnread,
}: {
  n: NotificationDTO;
  now: number;
  index: number;
  onOpen: () => void;
  onMarkRead: () => void;
  onMarkUnread: () => void;
}) {
  // The actor comes from the DTO; the title is parsed only to set the actor and object in weight 500.
  const { runs } = describeNotification(n.title);
  const mark = n.actorInitials ?? null;
  const unread = !n.readAt;
  return (
    <li className={cx("group/row relative", index >= 0 && "enter")} style={index >= 0 ? ({ "--i": index } as CSSProperties) : undefined}>
      <button
        type="button"
        data-row={n.id}
        onClick={onOpen}
        className="flex w-[calc(100%-12px)] mx-1.5 items-start gap-3 rounded-sm py-2.5 pr-14 pl-2.5 text-left outline-1 -outline-offset-1 outline-transparent transition-[outline-color] hover:outline-line focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ink-3"
      >
        <span
          aria-hidden
          className={cx(
            "mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium",
            unread ? "border-ink-3 text-ink" : "border-line-strong text-ink-3",
          )}
        >
          {mark ?? <IconBell size={13} />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className={cx("line-clamp-2 text-sm", unread ? "text-ink-2" : "text-ink-3")}>
            {unread ? <span className="sr-only">Unread. </span> : null}
            {runs.map((r, i) =>
              r.strong ? (
                <span key={i} className={cx("transition-colors group-hover/row:text-ink", unread ? "font-medium text-ink" : "text-ink-2")}>
                  {r.text}
                </span>
              ) : (
                r.text
              ),
            )}
          </span>
          {n.body ? <span className="truncate text-sm text-ink-3">{n.body}</span> : null}
        </span>
      </button>
      {/* Fixed 48 px column: the time and unread dot, swapped for the action on hover or keyboard focus, so nothing shifts. */}
      <span
        className={cx(
          "pointer-events-none absolute top-2.5 right-4 flex h-5 w-10 items-center justify-end gap-1.5 transition-opacity",
          "group-focus-within/row:opacity-0 group-hover/row:opacity-0",
        )}
      >
        <time dateTime={n.createdAt} title={formatStamp(n.createdAt)} className="num text-xs text-ink-3">
          {shortAgo(n.createdAt, now)}
        </time>
        <svg aria-hidden width="6" height="6" viewBox="0 0 6 6" className={cx("shrink-0", unread ? "text-ink" : "invisible")}>
          <circle cx="3" cy="3" r="3" fill="currentColor" />
        </svg>
      </span>
      <button
        type="button"
        onClick={unread ? onMarkRead : onMarkUnread}
        aria-label={unread ? "Mark read" : "Mark unread"}
        title={unread ? "Mark read (E)" : "Mark unread (U)"}
        tabIndex={-1}
        className="absolute top-1.5 right-3 inline-flex size-7 items-center justify-center rounded-sm text-ink-2 opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:text-ink"
      >
        {unread ? <IconCheck size={15} /> : <IconDot />}
      </button>
    </li>
  );
}

/** A hollow 8 px dot: "mark unread" (the filled 6 px dot is the unread mark). */
function IconDot() {
  return (
    <svg aria-hidden width="10" height="10" viewBox="0 0 10 10">
      <circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function SkeletonRows() {
  return (
    <div aria-busy className="flex flex-col">
      <span className="sr-only">Loading notifications</span>
      {[0.9, 0.7, 0.8, 0.6].map((w, i) => (
        <div key={i} aria-hidden className="flex items-start gap-3 px-4 py-3">
          <span className="size-7 shrink-0 animate-breathe rounded-full border border-line-strong" />
          <span className="flex flex-1 flex-col gap-2 pt-1">
            <span className="h-2.5 animate-breathe rounded-xs border border-line-strong" style={{ width: `${w * 100}%` }} />
            <span className="h-2.5 w-2/5 animate-breathe rounded-xs border border-line-strong" />
          </span>
        </div>
      ))}
    </div>
  );
}
