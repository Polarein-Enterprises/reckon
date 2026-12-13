"use client";

/**
 * True until the app has hydrated once. Entrance animations (MOTION_SPEC §3 `stagger`) are for
 * sections arriving after a navigation; on a full page load the server HTML must already be visible,
 * or the largest text waits for JavaScript before it paints (Lighthouse LCP render delay).
 * Server and hydration renders both see `true`, so their markup matches.
 */
let hydrated = false;

/** Called once from the root providers after the first commit. */
export function markHydrated(): void {
  hydrated = true;
}

export function isFirstLoad(): boolean {
  return !hydrated;
}
