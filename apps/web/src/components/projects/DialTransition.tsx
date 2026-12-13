"use client";

/*
 * Dashboard row → project header: the dial grows from the row into the header.
 *
 * Approach: React's <ViewTransition> (stable in React 19.3; Next 16.5 App Router navigations are
 * transitions, no config flag) over the browser View Transitions API. Motion `layoutId` across
 * routes is unreliable in the App Router: the row unmounts in one commit and the header mounts in
 * a later one (after the project streams in), so Motion has no element to measure from.
 *
 * The pair needs both dials in the DOM around one commit. The project page streams in under a
 * skeleton, so the navigation commit shows the skeleton, not the header. To keep the move
 * continuous, the clicked row hands its dial values to a tiny client store; the skeleton draws the
 * same dial at header size from them, under the same view-transition name. The browser then moves
 * row → skeleton dial on navigation, and skeleton → header dial (same place, same values) when the
 * data arrives. Only the clicked row carries the name, so names stay unique.
 *
 * Timing: the group animation runs on a `linear()` easing sampled from springs.layout (ζ ≈ 1.10,
 * overdamped, no overshoot), for its `finished` time. Reduced motion: instant swap, 200 ms fade.
 */
import { useParams } from "next/navigation";
import { useSyncExternalStore, ViewTransition, type ReactNode } from "react";
import { Dial } from "@/components/dial/Dial";
import { motionClasses, springResponse, finishTime } from "@/lib/motion";
import type { Health } from "@/components/ui/health";
import { Skeleton } from "@/components/ui/Skeleton";

export const DIAL_VT_NAME = "project-dial";

export interface DialHandoff {
  projectId: string;
  text: string;
  bp: number | null;
  done: boolean;
  planned?: number;
  health: Health;
  stale?: boolean;
  manual?: boolean;
  /** Which row dial was clicked (the phone row and the desktop row draw different sizes). */
  variant: "phone" | "desktop";
}

let current: DialHandoff | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Called from the row's click handler, before the Link starts the navigation transition. */
export function setDialHandoff(h: DialHandoff | null) {
  current = h;
  emit();
}

export function useDialHandoff(): DialHandoff | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

/**
 * Wraps a dial in the shared view-transition name. `active` false leaves the dial unnamed (rows
 * that were not clicked). `default="none"` keeps the dial out of unrelated transitions; the
 * explicit `share` keeps the pair morphing (React requires it with default none).
 */
export function DialMorph({ active = true, children }: { active?: boolean; children: ReactNode }) {
  if (!active) return <>{children}</>;
  return (
    <ViewTransition name={DIAL_VT_NAME} share="dial-morph" default="none">
      {children}
    </ViewTransition>
  );
}

/** CSS `linear()` easing traced from a spring, from rest, over its finish time. */
export function springLinearEasing(cls: keyof typeof motionClasses, samples = 40): { easing: string; ms: number } {
  const spec = motionClasses[cls];
  const travel = spec.travel;
  const T = finishTime(spec.params, travel, spec.restDelta, spec.restSpeed);
  const pts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = (T * i) / samples;
    const x = springResponse(spec.params, -travel, 0, t).x; // displacement from target, starts at -travel
    const progress = i === samples ? 1 : 1 + x / travel;
    pts.push(String(Math.round(progress * 10000) / 10000));
  }
  return { easing: `linear(${pts.join(", ")})`, ms: Math.round(T * 1000) };
}

const layout = springLinearEasing("layout");

const CSS = `
::view-transition-group(.dial-morph) {
  animation-duration: ${layout.ms}ms;
  animation-timing-function: ${layout.easing};
}
::view-transition-old(.dial-morph),
::view-transition-new(.dial-morph) {
  animation-duration: ${Math.round(layout.ms * 0.6)}ms;
  animation-timing-function: ease-out;
  height: 100%;
}
::view-transition-old(root),
::view-transition-new(root) {
  animation-duration: 180ms;
  animation-timing-function: ease-out;
}
@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*) { animation-duration: 0s !important; }
  ::view-transition-old(*),
  ::view-transition-new(*) { animation-duration: 200ms !important; }
}
`;

/** The transition's stylesheet; React hoists and dedupes it by href. */
export function DialTransitionStyle() {
  return (
    <style href="reckon-dial-transition" precedence="default">
      {CSS}
    </style>
  );
}

/**
 * The project page's title row: name and meta left, dial right, a hairline under both. The skeleton
 * uses the same classes so nothing shifts when the data lands.
 */
export const HEADER_ROW = "flex items-center gap-4";
export const HEADER_TITLE = "min-w-0 break-words text-xl font-semibold text-ink min-[640px]:text-2xl";

/** The header dial: 64 px at every width (UI1), so exactly one dial carries the transition name. */
export function BandDialFrame({ children }: { children: ReactNode }) {
  return <div className="relative size-16 shrink-0">{children}</div>;
}

/**
 * The skeleton's dial slot. After a row click it draws the handed-over dial at header size under
 * the shared name, so the row dial moves straight into place; otherwise an outlined circle.
 */
export function HandoffDial({ projectId }: { projectId: string | undefined }) {
  const h = useDialHandoff();
  if (!h || !projectId || h.projectId !== projectId) return <span aria-hidden className="block size-16 animate-breathe rounded-full border border-line-strong" />;
  return (
    <DialMorph>
      <Dial text={h.text} bp={h.bp} done={h.done} planned={h.planned} health={h.health} stale={h.stale} manual={h.manual} size="card" px={64} from="value" />
    </DialMorph>
  );
}

/** The skeleton's title row: outlined bars where the name and meta go, the (handed-over) dial on the right. */
export function SkeletonBand() {
  const params = useParams<{ id: string }>();
  return (
    <div className={HEADER_ROW}>
      <BandDialFrame>
        <HandoffDial projectId={params?.id} />
      </BandDialFrame>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton className="h-7 w-[min(22rem,100%)]" />
        <Skeleton className="h-4 w-[min(18rem,80%)]" />
      </div>
    </div>
  );
}
