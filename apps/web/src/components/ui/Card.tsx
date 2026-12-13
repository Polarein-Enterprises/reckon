import type { HTMLAttributes } from "react";
import { cx } from "./cx";

type SurfaceTone = "surface" | "sunken" | "raised";

/*
 * There are no boxes (DESIGN.md §0). Surface and Card keep their names and props so existing
 * code works, but they draw nothing: no fill, no border, no radius, no shadow. Separate groups
 * with whitespace, or with one hairline (`divider`) where the eye needs it.
 * The only drawn tone is "raised", reserved for floating layers: canvas, hairline, soft shadow.
 */
const toneClass: Record<SurfaceTone, string> = {
  surface: "",
  sunken: "",
  raised: "bg-canvas border border-line shadow-2",
};

/** A plain group. `raised` is for floating layers only. */
export function Surface({
  tone = "surface",
  className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { tone?: SurfaceTone }) {
  return <div className={cx(toneClass[tone], className)} {...rest} />;
}

/**
 * Card: an unboxed group with vertical rhythm only, so its content aligns with the column edge.
 * `divider` draws one hairline above or below. `interactive` makes it a hover group: put
 * `group-hover:underline` on the title inside so the row answers without a background.
 */
export function Card({
  interactive = false,
  padding = "md",
  divider = "none",
  className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & {
  interactive?: boolean;
  padding?: "none" | "sm" | "md" | "lg";
  divider?: "none" | "top" | "bottom";
}) {
  const pad = { none: "", sm: "py-3", md: "py-4 sm:py-5", lg: "py-6 sm:py-8" }[padding];
  return (
    <div
      className={cx(
        interactive && "group",
        divider === "top" && "border-t border-line",
        divider === "bottom" && "border-b border-line",
        pad,
        className,
      )}
      {...rest}
    />
  );
}

/** Section heading: sentence case, no eyebrow labels. */
export function CardTitle({ className, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cx("text-md font-medium text-ink", className)} {...rest} />;
}
