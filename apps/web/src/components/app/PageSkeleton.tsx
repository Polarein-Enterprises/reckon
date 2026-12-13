import { Skeleton } from "@/components/ui/Skeleton";

/**
 * Fallback for the area under the top bar. Shaped like a page: title, one quiet line, then
 * unboxed project rows (dial circle + lines, hairline between rows) to match the dashboard list.
 */
export function PageSkeleton({ cards = 3 }: { cards?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading" role="status">
      <div className="flex flex-col gap-2 pb-6">
        <Skeleton className="h-8 w-44" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="flex flex-col border-t border-line">
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className="flex items-center gap-4 border-b border-line py-4 min-[768px]:gap-6">
            <Skeleton className="size-16 shrink-0 rounded-full min-[768px]:size-[88px]" />
            <div className="flex max-w-md flex-1 flex-col gap-2.5">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
