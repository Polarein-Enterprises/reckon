import Link from "next/link";
import { SectionHead } from "@/components/ui/Stat";
import { IconAtRisk } from "@/components/ui/icons";
import type { DataGapDTO } from "@/server/services/data-gaps";

/**
 * What is missing in the project's tasks, what it may do to the numbers, and how to fix it. Problems that can make a
 * number wrong show at once; what is only left out waits behind the summary line. Nothing missing, nothing shown.
 */
export function DataGaps({ gaps, projectId }: { gaps: DataGapDTO[]; projectId: string }) {
  if (gaps.length === 0) return null;
  const serious = gaps.filter((g) => g.tone === "warning");
  const rest = gaps.filter((g) => g.tone !== "warning");
  return (
    <section className="flex flex-col gap-2" data-testid="data-gaps">
      <SectionHead title="Missing or unclear" as="h3" />
      {serious.length ? <List gaps={serious} projectId={projectId} /> : null}
      {rest.length ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-ink-2 hover:text-ink">
            {rest.length} {serious.length ? "more " : ""}
            {rest.length === 1 ? "thing" : "things"} left out of the numbers
          </summary>
          <div className="mt-2">
            <List gaps={rest} projectId={projectId} />
          </div>
        </details>
      ) : null}
    </section>
  );
}

function List({ gaps, projectId }: { gaps: DataGapDTO[]; projectId: string }) {
  return (
    <ul className="divide-y divide-line text-sm">
      {gaps.map((g) => (
        <li key={g.id} className="flex flex-col gap-0.5 py-2.5">
          <p className="inline-flex items-center gap-2 font-medium text-ink">
            {g.tone === "warning" ? <IconAtRisk size={16} className="text-at-risk-ink" aria-hidden /> : null}
            {g.text}
          </p>
          <p className="text-ink-2"><span className="text-ink-3">Possible issue:</span> {g.effect}</p>
          <p className="text-ink-2"><span className="text-ink-3">Fix:</span> {g.fix}</p>
          <p className="flex flex-wrap gap-x-4 gap-y-1">
            {g.tasks.map((t) => (
              <Link key={t.id} scroll={false} href={`/projects/${projectId}?task=${t.id}`} className="text-ink-2 underline underline-offset-4 hover:text-ink">
                {t.title}
              </Link>
            ))}
            {g.count > g.tasks.length ? <span className="text-ink-3">and {g.count - g.tasks.length} more</span> : null}
          </p>
        </li>
      ))}
    </ul>
  );
}
