import type { CSSProperties, HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { cx } from "./cx";

/*
 * One table system (DESIGN.md §13, UI1). 13 px cells, tabular numerals, numbers right-aligned,
 * hairline rows, a sticky header under the top bar, hover and selection as a 2 px side mark
 * (never a fill). Long text truncates; pass `title` (or use <Truncate>) so the full value shows
 * on hover. Below 1024 px a table wider than its column scrolls sideways inside its wrapper.
 * `stack`: below 768 px rows become tiles (`table-tiles`, labels from `data-label`) and nothing scrolls.
 */
export function Table({ className, stack, minWidth, children, style, ...rest }: HTMLAttributes<HTMLTableElement> & { stack?: boolean; minWidth?: number }) {
  return (
    // The wrapper is a scroll container, so the header stops sticking there. `relative` makes it the containing
    // block of absolutely placed cell content (sr-only labels), which would otherwise escape it and widen the page.
    <div className={cx("table-scroll relative w-full", stack ? "min-[768px]:max-[1023px]:overflow-x-auto" : "max-[1023px]:overflow-x-auto")}>
      <table
        className={cx("w-full border-collapse text-sm num", stack && "table-tiles", minWidth && (stack ? "min-[768px]:min-w-(--table-min)" : "min-w-(--table-min)"), className)}
        style={minWidth ? ({ "--table-min": `${minWidth}px`, ...style } as CSSProperties) : style}
        {...rest}
      >
        {children}
      </table>
    </div>
  );
}

export function THead({ className, ...rest }: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cx("sticky top-(--sticky-top) z-10 bg-canvas max-[1023px]:in-[.table-scroll]:static", className)} {...rest} />;
}

export function Th({ numeric, className, ...rest }: ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return (
    <th
      scope="col"
      className={cx(
        "h-8 border-b border-line px-2 text-xs font-normal whitespace-nowrap text-ink-3 first:pl-0 last:pr-0",
        numeric ? "text-right" : "text-left",
        className,
      )}
      {...rest}
    />
  );
}

export function Tr({ selected, interactive, className, ...rest }: HTMLAttributes<HTMLTableRowElement> & { selected?: boolean; interactive?: boolean }) {
  return (
    <tr
      aria-selected={selected || undefined}
      className={cx(
        "border-b border-line transition-shadow",
        interactive && "cursor-pointer hover:shadow-[inset_2px_0_0_var(--line-strong)]",
        selected && "shadow-[inset_2px_0_0_var(--ink)]",
        className,
      )}
      {...rest}
    />
  );
}

export function Td({ numeric, className, ...rest }: TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return <td className={cx("h-10 px-2 align-middle first:pl-0 last:pr-0", numeric ? "text-right text-ink" : "text-ink-2", className)} {...rest} />;
}

/** Row header cell (the row's name). */
export function TRowHead({ className, ...rest }: ThHTMLAttributes<HTMLTableCellElement>) {
  return <th scope="row" className={cx("h-10 px-2 text-left align-middle font-medium text-ink first:pl-0", className)} {...rest} />;
}

/** One-line text that truncates, with the full text as a native tooltip. */
export function Truncate({ text, className, children }: { text: string; className?: string; children?: ReactNode }) {
  return (
    <span title={text} className={cx("block max-w-full truncate", className)}>
      {children ?? text}
    </span>
  );
}
