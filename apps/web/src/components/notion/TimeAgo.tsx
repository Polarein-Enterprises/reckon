"use client";

import { useEffect, useState } from "react";
import { formatStamp } from "@/components/projects/format";

/** "just now", "4 min ago", "3 h ago", then the date. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return formatStamp(iso);
}

/**
 * A timestamp as "4 min ago", with the exact time in a tooltip-free `title` and in the
 * machine-readable `dateTime`. Re-renders every 30 s. The server and the first client render can
 * differ by a few seconds, so the text node is allowed to mismatch.
 */
export function TimeAgo({ iso, className }: { iso: string; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <time dateTime={iso} title={formatStamp(iso)} className={className} suppressHydrationWarning>
      {relativeTime(iso, now)}
    </time>
  );
}
