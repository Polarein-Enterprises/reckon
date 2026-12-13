"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { cx } from "@/components/ui/cx";
import { IconPause, IconPlay } from "@/components/ui/icons";
import { usePrefersReducedMotion } from "@/lib/motion";

export interface ChangeItem {
  id: string;
  /** What changed, one short line: "Checkout rebuild moved to at risk". */
  text: ReactNode;
  /** When, already formatted ("2 h ago", "Tue"). */
  when?: ReactNode;
  /** Optional leading mark, e.g. a health icon in its ink colour. */
  icon?: ReactNode;
  href?: string;
}

function Item({ item }: { item: ChangeItem }) {
  const inner = (
    <>
      {item.icon ? (
        <span aria-hidden className="inline-flex shrink-0">
          {item.icon}
        </span>
      ) : null}
      <span className={cx("text-ink", item.href && "link-slide")}>{item.text}</span>
      {item.when ? <span className="num text-ink-3">{item.when}</span> : null}
    </>
  );
  return item.href ? (
    <Link href={item.href} className="group inline-flex items-center gap-2 whitespace-nowrap">
      {inner}
    </Link>
  ) : (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">{inner}</span>
  );
}

/**
 * "What changed since your last visit" as a slow ticker (DESIGN.md §17).
 * - Scrolls left continuously (transform only); pauses on hover, on keyboard focus inside, and
 *   with the pause button (WCAG 2.2.2: anything that moves for more than 5 s can be paused).
 * - Reduced motion, or 2 items or fewer: a static wrapped list.
 * - Screen readers get the list once; the duplicate that makes the loop seamless is hidden.
 */
export function ChangeTicker({
  items,
  label = "Since your last visit",
  secondsPerItem = 7,
  className,
}: {
  items: ChangeItem[];
  label?: ReactNode;
  /** Speed: how long each item takes to cross (default 7 s). */
  secondsPerItem?: number;
  className?: string;
}) {
  const reduced = usePrefersReducedMotion();
  const [paused, setPaused] = useState(false);
  if (items.length === 0) return null;
  const moving = !reduced && items.length > 2;

  return (
    <section
      aria-label={typeof label === "string" ? label : "Recent changes"}
      data-slot="change-ticker"
      className={cx("flex items-center gap-4 border-y border-line py-3 text-sm", className)}
    >
      <p className="shrink-0 text-ink-2">{label}</p>
      {moving ? (
        <>
          <div
            className="group/ticker relative min-w-0 flex-1 overflow-hidden"
            style={{ maskImage: "linear-gradient(to right, transparent, black 6%, black 94%, transparent)" }}
          >
            <div
              className={cx(
                "flex w-max animate-marquee group-hover/ticker:[animation-play-state:paused] group-focus-within/ticker:[animation-play-state:paused] motion-reduce:animate-none",
                paused && "[animation-play-state:paused]",
              )}
              style={{ ["--marquee-duration" as string]: `${items.length * secondsPerItem}s` }}
            >
              <ul className="flex shrink-0 items-center gap-10 pr-10">
                {items.map((it) => (
                  <li key={it.id}>
                    <Item item={it} />
                  </li>
                ))}
              </ul>
              <ul aria-hidden className="flex shrink-0 items-center gap-10 pr-10" inert>
                {items.map((it) => (
                  <li key={it.id}>
                    <Item item={it} />
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-pressed={paused}
            aria-label={paused ? "Play recent changes" : "Pause recent changes"}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:text-ink"
          >
            {paused ? <IconPlay size={14} /> : <IconPause size={14} />}
          </button>
        </>
      ) : (
        <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-x-8 gap-y-2">
          {items.map((it) => (
            <li key={it.id}>
              <Item item={it} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
