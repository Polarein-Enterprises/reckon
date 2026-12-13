import type { ReactNode } from "react";
import { cx } from "@/components/ui/cx";

/**
 * Split section intro (DESIGN.md §17): a large light heading on the left and one or two lines of
 * supporting copy on the right from 1024 px; stacked on smaller screens.
 */
export function SectionIntro({
  title,
  description,
  id,
  as: Heading = "h2",
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  id?: string;
  as?: "h1" | "h2" | "h3";
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cx(
        "grid gap-3 min-[1024px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] min-[1024px]:gap-x-16",
        className,
      )}
    >
      <Heading id={id} className="text-headline text-xl text-ink min-[640px]:text-[2rem] min-[640px]:leading-[2.375rem] min-[640px]:tracking-[-0.028em]">
        {title}
      </Heading>
      {description || actions ? (
        <div className="flex max-w-[34rem] flex-col items-start gap-4 min-[1024px]:pt-1.5">
          {description ? <p className="text-base text-ink-2 min-[640px]:text-md">{description}</p> : null}
          {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
