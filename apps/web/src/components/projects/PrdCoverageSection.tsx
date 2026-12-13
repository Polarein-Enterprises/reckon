import { EmptyState } from "@/components/ui/EmptyState";
import { IconAtRisk, IconCheck } from "@/components/ui/icons";
import type { PrdCoverageDTO } from "@/server/services/prd-import";
import { formatDay, plural } from "./format";

/** Share as whole percent, rounded down (the dial's rule: never claims done early). */
const pct = (done: number, total: number) => (total > 0 ? `${Math.floor((done * 100) / total)}%` : "—");

/**
 * PRD coverage (brief §7 item 7, A2's `getPrdCoverage`): each section of the imported PRD with the
 * tasks that trace to it and how many are done, the sections that expect work and have no tasks,
 * and the open questions for the PRD owner.
 */
export function PrdCoverageSection({ coverage }: { coverage: PrdCoverageDTO }) {
  const doc = coverage.document;
  if (!doc) {
    return <EmptyState compact title="No PRD linked" />;
  }
  const t = coverage.totals;
  return (
    <div className="flex flex-col gap-8" data-testid="prd-coverage">
      <div className="flex flex-col gap-1">
        <p className="text-base text-ink">
          {doc.title}
          <span className="text-sm text-ink-3"> · imported {formatDay(doc.createdAt.slice(0, 10))}</span>
        </p>
        <p className="num text-sm text-ink-2">
          {t.workSectionsCovered} of {t.workSections} sections that ask for work have tasks. {t.tasksLinked} of {t.tasks} tasks trace to a section
          {t.tasksUnlinked ? `; ${plural(t.tasksUnlinked, "task is", "tasks are")} not in the PRD` : ""}.
        </p>
      </div>

      {coverage.uncoveredSections.length ? (
        <section aria-labelledby="prd-gaps" className="flex flex-col gap-2">
          <h3 id="prd-gaps" className="flex items-center gap-2 text-md font-medium text-ink">
            <IconAtRisk size={16} className="text-at-risk-ink" aria-hidden />
            Sections with no tasks
          </h3>
          <ul className="flex flex-col border-t border-line">
            {coverage.uncoveredSections.map((s) => (
              <li key={s.id} className="border-b border-line py-2.5 text-base text-ink">
                {s.numbering ? <span className="num mr-2 text-ink-3">{s.numbering}</span> : null}
                {s.heading}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="prd-sections" className="flex flex-col gap-2">
        <h3 id="prd-sections" className="text-md font-medium text-ink">
          Sections
        </h3>
        <table className="num w-full text-base">
          <caption className="sr-only">PRD sections and their tasks</caption>
          <thead>
            <tr className="border-b border-line text-sm text-ink-3">
              <th scope="col" className="py-2 pr-4 text-left font-normal">Section</th>
              <th scope="col" className="py-2 pr-4 text-right font-normal">Tasks</th>
              <th scope="col" className="py-2 text-right font-normal">Done</th>
            </tr>
          </thead>
          <tbody>
            {coverage.sections.map((s) => (
              <tr key={s.id} className="border-b border-line">
                <th scope="row" className="py-2.5 pr-4 text-left font-normal" style={{ paddingLeft: s.depth * 16 }}>
                  <span className="flex items-center gap-2">
                    {s.numbering ? <span className="text-ink-3">{s.numbering}</span> : null}
                    <span className={s.depth === 0 ? "text-ink" : "text-ink-2"}>{s.heading}</span>
                    {s.uncovered ? <span className="text-xs text-at-risk-ink">No tasks</span> : null}
                  </span>
                </th>
                <td className="py-2.5 pr-4 text-right text-ink">{s.rollupTaskCount || <span className="text-ink-3">0</span>}</td>
                <td className="py-2.5 text-right text-ink-2">
                  {s.rollupTaskCount ? (
                    s.rollupDoneCount === s.rollupTaskCount ? (
                      <span className="inline-flex items-center gap-1 text-on-track-ink">
                        <IconCheck size={14} aria-hidden />
                        All
                      </span>
                    ) : (
                      pct(s.rollupDoneCount, s.rollupTaskCount)
                    )
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-labelledby="prd-questions" className="flex flex-col gap-2">
        <h3 id="prd-questions" className="text-md font-medium text-ink">
          Questions for the PRD owner
        </h3>
        {coverage.openQuestions.length ? (
          <ul className="flex flex-col border-t border-line">
            {coverage.openQuestions.map((q) => (
              <li key={q.id} className="border-b border-line py-2.5">
                <p className="text-base text-ink">{q.question}</p>
                {q.sectionHeading ? <p className="text-sm text-ink-3">From “{q.sectionHeading}”</p> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-3">No open questions</p>
        )}
      </section>
    </div>
  );
}
