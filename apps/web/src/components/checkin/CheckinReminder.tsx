"use client";

import { useCallback, useSyncExternalStore } from "react";
import { IconClose, IconStale } from "@/components/ui/icons";

const KEY = (projectId: string) => `reckon:checkin-reminder-dismissed:${projectId}`;
const EVENT = "reckon:checkin-reminder";
const DAY = 86_400_000;

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

/**
 * A quiet chip in the project header when nobody has checked in for `staleDays` days (workspace
 * setting, default 5): the age, and the chip opens the check-in. Dismissing (×) hides it until the
 * period has passed again.
 */
export function CheckinReminder({
  projectId,
  lastCheckinAt,
  createdAt,
  staleDays,
  onCheckIn,
}: {
  projectId: string;
  lastCheckinAt: string | null;
  createdAt: string;
  staleDays: number;
  onCheckIn: () => void;
}) {
  // Snapshot is "<today's day number>|<dismissed at>" so it stays stable within a day and reads the clock outside render.
  const snapshot = useSyncExternalStore(
    subscribe,
    () => `${Math.floor(Date.now() / DAY)}|${window.localStorage.getItem(KEY(projectId)) ?? ""}`,
    () => "server",
  );
  const dismiss = useCallback(() => {
    window.localStorage.setItem(KEY(projectId), new Date().toISOString());
    window.dispatchEvent(new Event(EVENT));
  }, [projectId]);

  if (snapshot === "server") return null;
  const [today, dismissedAt] = snapshot.split("|");
  const now = Number(today) * DAY;
  const since = lastCheckinAt ?? createdAt;
  const days = Math.floor((now - new Date(since).getTime()) / DAY);
  if (days < staleDays) return null;
  if (dismissedAt && now - new Date(dismissedAt).getTime() < staleDays * DAY) return null;

  return (
    <span role="status" className="enter inline-flex items-center gap-0.5 text-at-risk-ink" data-testid="checkin-reminder">
      <button type="button" onClick={onCheckIn} className="inline-flex h-6 items-center gap-1.5 text-sm hover:underline hover:underline-offset-4">
        <IconStale size={14} className="shrink-0" />
        {lastCheckinAt ? `No check-in for ${days} days` : `No check-in in ${days} days`}
      </button>
      <button type="button" onClick={dismiss} aria-label="Dismiss the reminder" className="inline-flex size-6 items-center justify-center rounded-sm text-ink-3 hover:text-ink">
        <IconClose size={12} />
      </button>
    </span>
  );
}
