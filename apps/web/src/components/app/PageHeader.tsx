import type { ReactNode } from "react";

/** Page title type (DESIGN.md §6, UI1): 20 px, weight 600. Use on any page h1 that doesn't go through PageHeader. */
export const pageTitleClass = "text-title font-semibold text-ink";

/**
 * Page title (h1), an optional meta line (values only: a period, a count, an as-of time; never an
 * explanation, DESIGN.md §0 copy rule) and actions on the right, with a hairline under the row.
 */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  /** Meta values only, e.g. "December 2026 so far". */
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-6 flex min-h-10 flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line pb-3">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className={pageTitleClass}>{title}</h1>
        {description ? <p className="num text-sm text-ink-3">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
