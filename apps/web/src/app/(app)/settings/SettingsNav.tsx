"use client";

import { useEffect, useState } from "react";
import { cx } from "@/components/ui/cx";

/**
 * The settings page's left pane: one link per `section[data-settings]` on the page (sections stream in, and
 * some are for admins only, so the list is read from the DOM), with the section in view marked by ink and a
 * 2 px side mark. Hidden on phones, where the sections simply stack.
 */
export function SettingsNav() {
  const [items, setItems] = useState<{ id: string; label: string }[]>([]);
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    const root = document.getElementById("settings-content");
    if (!root) return;
    let io: IntersectionObserver | null = null;
    const scan = () => {
      const els = [...root.querySelectorAll<HTMLElement>("section[data-settings]")];
      setItems(els.map((e) => ({ id: e.id, label: e.dataset.settings ?? e.id })));
      io?.disconnect();
      io = new IntersectionObserver(
        (entries) => {
          const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
          if (top) setActive((top.target as HTMLElement).id);
        },
        { rootMargin: "-80px 0px -60% 0px" },
      );
      els.forEach((e) => io?.observe(e));
    };
    scan();
    const mo = new MutationObserver(scan);
    mo.observe(root, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      io?.disconnect();
    };
  }, []);
  return (
    <nav aria-label="Settings sections" className="sticky top-20 hidden self-start min-[900px]:block">
      <ul className="flex flex-col">
        {items.map((it) => (
          <li key={it.id}>
            <a
              href={`#${it.id}`}
              aria-current={active === it.id ? "location" : undefined}
              className={cx(
                "flex h-8 items-center pl-3 text-sm transition-[color,box-shadow]",
                active === it.id ? "text-ink shadow-[inset_2px_0_0_var(--ink)]" : "text-ink-3 shadow-[inset_1px_0_0_var(--line)] hover:text-ink",
              )}
            >
              {it.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
