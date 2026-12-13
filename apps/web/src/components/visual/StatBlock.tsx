import type { ReactNode } from "react";
import { cx } from "@/components/ui/cx";

/**
 * A large light figure with its label (DESIGN.md §17). A measured value is upright; a forecast value
 * (`estimate`) and the optional `forecast` line are set in italic. Pass display strings from the engine; this
 * component never formats numbers.
 */
export function StatBlock({
  value,
  unit,
  label,
  forecast,
  estimate = false,
  size = "lg",
  muted = false,
  className,
}: {
  value: ReactNode;
  /** Small unit after the value, in ink-3 ("%", "days"). */
  unit?: ReactNode;
  label: ReactNode;
  forecast?: ReactNode;
  /** The value itself is a forecast (a likely date or range): set it in italic. */
  estimate?: boolean;
  size?: "md" | "lg";
  /** The value is a sentence, not a figure ("No baseline", "Not enough history yet"): set it small, muted and wrapping. */
  muted?: boolean;
  className?: string;
}) {
  return (
    <div data-slot="stat" className={cx("flex min-w-0 flex-col gap-1.5", className)}>
      <p className="text-sm text-ink-2">{label}</p>
      <p
        className={cx(
          muted
            ? "text-md leading-snug text-ink-3"
            : cx(
                "num text-headline flex items-baseline gap-[0.12em] font-light whitespace-nowrap text-ink",
                estimate && "forecast",
                size === "lg" ? "text-[2.5rem] leading-none tracking-[-0.04em] min-[640px]:text-stat" : "text-title leading-none",
              ),
        )}
      >
        <span>{value}</span>
        {unit ? <span className="text-[0.42em] font-normal not-italic tracking-normal text-ink-3">{unit}</span> : null}
      </p>
      {forecast ? <p className="forecast text-sm text-ink-2">{forecast}</p> : null}
    </div>
  );
}
