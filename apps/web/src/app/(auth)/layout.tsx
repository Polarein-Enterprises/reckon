import type { CSSProperties, ReactNode } from "react";

const LINES = ["Know where every", "project really stands."];

/**
 * Split layout, type only (DESIGN.md §0, E4): a large light statement on the left, ruled off from the
 * form by a full-height hairline. Below 1024 px the statement sits above the form with a hairline
 * under it. The statement is a <p>: the form owns the page's one h1. The lines rise in once on load
 * (`enter`, MOTION_SPEC §3); that is the page's only motion.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh min-[1024px]:grid min-[1024px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      <div className="flex flex-col justify-end gap-4 border-b border-line px-5 pt-14 pb-8 min-[640px]:px-10 min-[1024px]:sticky min-[1024px]:top-0 min-[1024px]:h-dvh min-[1024px]:gap-8 min-[1024px]:border-r min-[1024px]:border-b-0 min-[1024px]:px-14 min-[1024px]:pb-14">
        <p className="text-headline font-light text-ink text-[2.25rem] leading-[2.375rem] tracking-[-0.04em] min-[640px]:text-[3.5rem] min-[640px]:leading-[3.5rem] min-[1024px]:text-[clamp(3.5rem,5.6vw,5.75rem)] min-[1024px]:leading-[0.98]">
          {LINES.map((l, i) => (
            <span key={l} className="enter block" style={{ "--i": i } as CSSProperties}>
              {l}
            </span>
          ))}
        </p>
        <p className="enter max-w-[30rem] text-base text-ink-2 min-[1024px]:text-md" style={{ "--i": 3 } as CSSProperties}>
          Progress, pace and a likely finish date for each project, worked out from its tasks and check-ins.
        </p>
      </div>
      <main className="mx-auto flex w-full max-w-[400px] flex-col gap-10 px-5 pt-10 pb-12 min-[1024px]:justify-center min-[1024px]:py-16">
        {children}
      </main>
    </div>
  );
}
