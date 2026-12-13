import type { CSSProperties } from "react";
import { formatDay } from "@/components/projects/format";
import { Stat, StatRow } from "@/components/ui/Stat";
import { Table, Td, Th, THead } from "@/components/ui/Table";
import { cx } from "@/components/ui/cx";
import type { BoardDTO } from "@/server/services/contribution-types";
import { ScoreExplain, OutputExplain } from "./explain";
import { COMPONENT_LABEL, COMPONENT_ORDER, NOT_RANKED, wholeHalfEven } from "./format";
import { PercentBar } from "./viz";

const groupName = (g: BoardDTO["groups"][number]) => (g.normalisedBy === "org" ? "Organisation" : (g.roleFamily ?? g.key));

/**
 * Score with its 80% range on a shared 0–100 scale: a 1 px track, the range as a 2 px line, the score as a dot
 * with a canvas ring. One scale for every row, so ranges compare by eye. Zero-based, no clipping.
 */
function IntervalBar({ score, lo, hi, label }: { score: number; lo: number | null; hi: number | null; label: string }) {
  const x = (v: number) => Math.max(0, Math.min(100, v));
  return (
    <svg role="img" aria-label={label} viewBox="0 0 100 10" preserveAspectRatio="none" className="block h-2.5 w-full overflow-visible">
      <line x1={0} x2={100} y1={5} y2={5} stroke="var(--line-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {lo !== null && hi !== null ? <line x1={x(lo)} x2={x(hi)} y1={5} y2={5} stroke="var(--series-1)" strokeOpacity={0.55} strokeWidth={3} vectorEffect="non-scaling-stroke" /> : null}
      <line x1={x(score)} x2={x(score)} y1={0} y2={10} stroke="var(--ink)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/**
 * Organisation or project board (MATH_SPEC 26.4, 26.5) as one ranked table: rank, person, score with its 80% range
 * on a shared 0–100 bar, the five component percentiles, output and efficiency per available day, tasks and days
 * counted. People without enough data sit under the ranked rows with the reason in place of the score. Rows enter
 * staggered (`enter`).
 */
export function BoardTable({ board, caption }: { board: BoardDTO; caption: string }) {
  const ranked = board.rows.filter((r) => r.rank !== null);
  const rest = board.rows.filter((r) => r.rank === null);
  return (
    <div className="flex flex-col gap-6">
      <StatRow>
        <Stat label="Ranked" value={board.visible ? board.summary.ranked : "–"} sub={board.visible ? undefined : `${board.eligible} of 5 needed`} />
        <Stat label="Median score" value={board.summary.medianScore ?? "–"} />
        <Stat label="People" value={board.rows.length} />
        <Stat label="Groups" value={board.groups.length || "–"} sub={board.groups.map((g) => `${groupName(g)} ${g.size}`).join(", ") || undefined} />
      </StatRow>
      <Table minWidth={960} data-testid="board-table">
        <caption className="sr-only">{caption}</caption>
        <THead>
          <tr>
            <Th numeric className="w-10">#</Th>
            <Th>Person</Th>
            <Th className="w-[18%]">Score, 80% range</Th>
            {COMPONENT_ORDER.map((c) => (
              <Th key={c} className="w-[8%]">
                {COMPONENT_LABEL[c]}
              </Th>
            ))}
            <Th numeric>Units a day</Th>
            <Th numeric>Right first time</Th>
            <Th numeric>Tasks</Th>
            <Th numeric>Days</Th>
          </tr>
        </THead>
        <tbody>
          {[...ranked, ...rest].map((r, i) => (
            <tr
              key={r.personId}
              className={cx("enter border-b border-line", r.isYou && "shadow-[inset_2px_0_0_var(--ink)]")}
              style={{ "--i": i } as CSSProperties}
              aria-current={r.isYou ? "true" : undefined}
            >
              <Td numeric className="font-semibold">{r.rank ?? <span className="text-ink-3">–</span>}</Td>
              <th scope="row" className="h-11 px-2 text-left font-normal">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium text-ink" title={r.displayName}>
                    {r.displayName}
                    {r.isYou ? <span className="ml-1.5 font-normal text-ink-3">You</span> : null}
                  </span>
                  <span className="truncate text-xs text-ink-3">{r.roleFamily ?? "No role family"}</span>
                </span>
              </th>
              {r.rank !== null && r.scoreDisplay !== null ? (
                <>
                  <Td>
                    <span className="flex items-center gap-2">
                      <span className="w-7 text-right font-semibold text-ink">{r.scoreDisplay}</span>
                      <span className="min-w-16 flex-1">
                        <IntervalBar
                          score={r.scoreDisplay}
                          lo={r.interval.available ? r.interval.lo_display : null}
                          hi={r.interval.available ? r.interval.hi_display : null}
                          label={`Score ${r.scoreDisplay}${r.interval.available ? `, likely ${r.interval.lo_display} to ${r.interval.hi_display}` : ""}`}
                        />
                      </span>
                      <ScoreExplain row={r} weights={board.weights} />
                    </span>
                  </Td>
                  {COMPONENT_ORDER.map((c) => {
                    const p = r.components[c];
                    const v = p === null ? null : wholeHalfEven(p);
                    return (
                      <Td key={c}>
                        <span className="flex flex-col gap-1">
                          <span className="text-xs text-ink">{v ?? "–"}</span>
                          <PercentBar value={v} label={`${r.displayName}, ${COMPONENT_LABEL[c]} percentile`} />
                        </span>
                      </Td>
                    );
                  })}
                </>
              ) : (
                <Td colSpan={1 + COMPONENT_ORDER.length} className="text-xs text-ink-3">
                  {r.reason ? `Not ranked: ${NOT_RANKED[r.reason]}` : "Waiting for 5 people"}
                </Td>
              )}
              <Td numeric>
                <span className="inline-flex items-center gap-0.5">
                  {r.outputDisplay ?? "–"}
                  <OutputExplain row={r} />
                </span>
              </Td>
              <Td numeric>{r.efficiencyDisplay ?? "–"}</Td>
              <Td numeric>{r.tasksCounted}</Td>
              <Td numeric>{r.availableDays}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <p className="num text-xs text-ink-3">
        As of {formatDay(board.asOf)}. Method {board.specVersion}.
      </p>
    </div>
  );
}
