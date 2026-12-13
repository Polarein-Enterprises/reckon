"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { startTransition, useCallback, useEffect, useOptimistic } from "react";

/** The URL most recently asked for by any useUrlState on this page and not yet committed (see `set`). */
let lastHref: string | null = null;

/**
 * A small piece of UI state kept in the query string (section, view, grouping), so a link or a
 * reload opens the same place. The default value is left out of the URL.
 *
 * The URL is written with `router.replace(…, { scroll: false })`, not `history.replaceState`.
 * After a replaceState the router keeps the old search in its tree, so the next Server Action
 * that revalidates (any task change) reads as a search-param navigation and scrolls the page to
 * the top. That moved the board under a drag in progress (DRAG1). The replace costs one page
 * request; the new value shows on this frame through useOptimistic, without waiting for it or for
 * an action still in flight.
 */
export function useUrlState<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (v: T) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const raw = params.get(key);
  const fromUrl = raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
  const [value, show] = useOptimistic(fromUrl);
  // A committed URL (ours landing, or a link or notification navigating here) ends the pending one.
  useEffect(() => {
    lastHref = null;
  }, [params]);
  const set = useCallback(
    (v: T) => {
      // Build on the last URL asked for, not only the committed one: two quick changes (open a task, then Escape
      // before the first replace lands) must not lose the second, nor drop another key set a moment ago.
      const { pathname, search, hash } = window.location;
      const base = lastHref && (lastHref === pathname || lastHref.startsWith(`${pathname}?`)) ? lastHref.slice(pathname.length) : search;
      const next = new URLSearchParams(base.split("#")[0]);
      if (v === fallback) next.delete(key);
      else next.set(key, v);
      const qs = next.toString();
      const href = `${pathname}${qs ? `?${qs}` : ""}${hash}`;
      if (href === (lastHref ?? `${pathname}${search}${hash}`)) return;
      lastHref = href;
      startTransition(() => {
        show(v);
        router.replace(href, { scroll: false });
      });
    },
    [key, fallback, router, show],
  );
  return [value, set];
}
