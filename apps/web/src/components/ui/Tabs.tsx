"use client";

import { motion } from "motion/react";
import { Tabs as RTabs } from "radix-ui";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useMotionTokens } from "@/lib/motion";
import { cx } from "./cx";

export interface TabItem {
  value: string;
  label: ReactNode;
  /** Optional count shown after the label. */
  count?: number;
  content: ReactNode;
}

/**
 * Underline tabs: one hairline under the list, the active tab in ink with a 2 px ink underline.
 * No fills, no pills. Scrolls horizontally on phones instead of wrapping, keeping the active tab
 * in view (a deep link to the last tab would otherwise open with it off screen).
 *
 * Motion (MOTION_SPEC §3): the underline slides to the new tab on the `list` spring (ζ 1, no
 * overshoot) through a shared layoutId; the new panel rises 6 px and fades in (`enter`). Reduced
 * motion: the underline jumps and the panel only fades.
 */
export function Tabs({
  items,
  defaultValue,
  value,
  onValueChange,
  "aria-label": ariaLabel,
  className,
}: {
  items: TabItem[];
  defaultValue?: string;
  value?: string;
  onValueChange?: (v: string) => void;
  "aria-label"?: string;
  className?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const underline = useId();
  const t = useMotionTokens();
  const [own, setOwn] = useState(defaultValue ?? items[0]?.value);
  const active = value ?? own;
  useEffect(() => {
    const l = list.current;
    const t = l?.querySelector<HTMLElement>('[data-state="active"]');
    if (!l || !t) return;
    const left = t.offsetLeft - l.offsetLeft;
    const right = left + t.offsetWidth;
    if (left < l.scrollLeft) l.scrollLeft = Math.max(0, left - 16);
    else if (right > l.scrollLeft + l.clientWidth) l.scrollLeft = right - l.clientWidth + 16;
  }, [active]);
  return (
    <RTabs.Root
      defaultValue={defaultValue ?? items[0]?.value}
      value={value}
      onValueChange={(v) => {
        setOwn(v);
        onValueChange?.(v);
      }}
      className={cx("flex flex-col gap-5", className)}
    >
      <RTabs.List ref={list} aria-label={ariaLabel} className="flex gap-4 overflow-x-auto border-b border-line [scrollbar-width:none]">
        {items.map((it) => (
          <RTabs.Trigger
            key={it.value}
            value={it.value}
            className={cx(
              "relative -mb-px inline-flex h-11 shrink-0 items-center gap-1.5 text-base font-medium text-ink-3 min-[768px]:h-9",
              "transition-colors hover:text-ink data-[state=active]:text-ink",
            )}
          >
            {it.label}
            {typeof it.count === "number" ? (
              <span className="num text-xs font-normal text-ink-3">{it.count}</span>
            ) : null}
            {it.value === active ? (
              <motion.span aria-hidden layoutId={underline} transition={t.move.list} className="absolute inset-x-0 bottom-0 border-b-2 border-ink" />
            ) : null}
          </RTabs.Trigger>
        ))}
      </RTabs.List>
      {items.map((it) => (
        <RTabs.Content key={it.value} value={it.value} className="enter focus-visible:outline-offset-4" style={{ "--enter-rise": "6px" } as CSSProperties}>
          {it.content}
        </RTabs.Content>
      ))}
    </RTabs.Root>
  );
}
