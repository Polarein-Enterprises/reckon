"use client";

import { animate } from "motion/react";
import { useLayoutEffect, useRef, type ElementType, type ReactNode } from "react";
import { springs } from "@/lib/motion";

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Fade and an 8 px rise the first time a block scrolls into view (DESIGN.md §17). Once only.
 * Transform and opacity only, with the `stagger` spring (ζ 1, settles in about 280 ms).
 *
 * Content is never hidden on the server or for blocks already on screen when the page loads:
 * only blocks below the fold at hydration are set to their start state, then revealed by an
 * IntersectionObserver. Reduced motion: a 150 ms fade, no movement.
 */
export function Reveal({
  children,
  as: Tag = "div",
  delay = 0,
  className,
}: {
  children: ReactNode;
  as?: ElementType;
  /** Seconds; keep under 0.18 (MOTION_SPEC stagger cap). */
  delay?: number;
  className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.92) return; // already in view: leave it alone
    const reduced = window.matchMedia(REDUCED_QUERY).matches;
    el.style.opacity = "0";
    if (!reduced) el.style.transform = "translateY(8px)";
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        if (reduced) {
          animate(el, { opacity: 1 }, { duration: 0.15, ease: "easeOut", delay });
        } else {
          animate(el, { opacity: 1 }, { duration: 0.2, ease: "easeOut", delay });
          animate(el, { y: [8, 0] }, { ...springs.stagger, delay });
        }
      },
      { threshold: 0.12, rootMargin: "0px 0px -6% 0px" },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      el.style.opacity = "";
      el.style.transform = "";
    };
  }, [delay]);
  return (
    <Tag ref={ref} className={className}>
      {children}
    </Tag>
  );
}
