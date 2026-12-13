import { Skeleton } from "@/components/ui/Skeleton";
import { SkeletonBand } from "./DialTransition";

/** The project page while it loads: same header, stat row, tab line and rows as the real page, outlined only. */
export function ProjectPageSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading project" className="flex flex-col gap-4">
      {/* Same height as the breadcrumb row with its buttons, so the band does not move when data lands. */}
      <div className="flex h-8 items-center">
        <Skeleton className="h-4 w-48" />
      </div>
      <SkeletonBand />
      <div className="grid grid-cols-2 border-y border-line min-[768px]:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-2 py-3">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-6 w-32" />
          </div>
        ))}
      </div>
      <div className="mt-6 flex gap-4 border-b border-line pb-3">
        {[64, 52, 80, 92].map((w) => (
          <Skeleton key={w} className="h-4" style={{ width: w }} />
        ))}
      </div>
      <div className="flex flex-col">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex h-10 items-center gap-3 border-b border-line">
            <Skeleton className="size-4 rounded-full!" />
            <Skeleton className="h-3.5 flex-1" style={{ maxWidth: `${60 - i * 5}%` }} />
          </div>
        ))}
      </div>
    </div>
  );
}
