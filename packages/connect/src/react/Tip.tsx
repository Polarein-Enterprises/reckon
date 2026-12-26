"use client";

import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from "react";

/** The pointer may cross the small gap to the text and rest on it, to read or select it (WCAG 1.4.13). */
export function useHover(setOpen: (open: boolean) => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    onPointerEnter: (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      clearTimeout(timer.current);
      setOpen(true);
    },
    onPointerLeave: (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setOpen(false), 200);
    },
  };
}

/**
 * A word with a hover text: mouse, keyboard focus and tap. The text sits in the browser's top layer (popover), so no
 * host frame can clip it, and it keeps the host's colours because it stays where it is in the page.
 */
export function Tip({ text, children, className = "rk-tip", label }: { text: string; children: ReactNode; className?: string; label?: string }) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const hover = useHover(setOpen);
  useEffect(() => {
    if (open) return placeTip(btn.current, pop.current, () => setOpen(false));
  }, [open]);
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={className}
        aria-label={label}
        aria-describedby={id}
        {...hover}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
      >
        {children}
      </button>
      <span ref={pop} id={id} role="tooltip" popover="manual" className="rk-pop" {...hover}>
        {text}
      </span>
    </>
  );
}

/** Shows `pop` next to `anchor` inside the window; Escape, scrolling and a press elsewhere close it. Returns the clean-up. */
export function placeTip(anchor: HTMLElement | null, pop: HTMLElement | null, close: () => void): (() => void) | undefined {
  if (!anchor || !pop) return;
  pop.showPopover?.();
  const a = anchor.getBoundingClientRect();
  const p = pop.getBoundingClientRect();
  const left = Math.max(8, Math.min(a.left + a.width / 2 - p.width / 2, document.documentElement.clientWidth - p.width - 8));
  const below = a.bottom + 6;
  pop.style.left = `${left}px`;
  pop.style.top = `${below + p.height > window.innerHeight - 8 ? Math.max(8, a.top - p.height - 6) : below}px`;
  const key = (e: KeyboardEvent) => e.key === "Escape" && close();
  const press = (e: globalThis.PointerEvent) => !anchor.contains(e.target as Node) && !pop.contains(e.target as Node) && close();
  document.addEventListener("keydown", key);
  document.addEventListener("pointerdown", press, true);
  window.addEventListener("scroll", close, true);
  return () => {
    document.removeEventListener("keydown", key);
    document.removeEventListener("pointerdown", press, true);
    window.removeEventListener("scroll", close, true);
    if (pop.isConnected && pop.matches(":popover-open")) pop.hidePopover();
  };
}
