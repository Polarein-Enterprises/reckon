import type { StandingDTO } from "@/server/services/contribution-types";
import { formatDay } from "@/components/projects/format";
import { OutputExplain, ScoreExplain } from "./explain";
import { COMPONENT_LABEL, COMPONENT_ORDER, NOT_RANKED, unitsText, wholeHalfEven } from "./format";
import { PercentBar } from "./viz";

/**
 * "Your standing" (MATH_SPEC 26.4, own row only): rank and score with the 80% range when ranked, else the reason;
 * output and efficiency per available day; the five components as percentiles. Never anyone else's row.
 */
export function Standing({ s, compact = false }: { s: StandingDTO; compact?: boolean }) {
  const r = s.row;
  const title = (
    <h2 id="standing-h" className="text-md font-semibold text-ink">
      Your standing
    </h2>
  );
  if (!r) {
    return (
      <section aria-labelledby="standing-h" className="flex flex-col gap-2" data-testid="standing">
        {title}
        <p className="text-base text-ink-2">Not linked to a person in this workspace.</p>
      </section>
    );
  }
  const ranked = r.rank !== null && r.scoreDisplay !== null;
  const status = ranked
    ? null
    : !r.eligible && r.reason
      ? `Not ranked this period: ${NOT_RANKED[r.reason]}.`
      : `Not ranked yet: the board ranks once 5 people have enough data (${s.eligible} ${s.eligible === 1 ? "has" : "have"} now).`;
  return (
    <section aria-labelledby="standing-h" className="flex flex-col gap-4" data-testid="standing">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        {title}
        <p className="num text-xs text-ink-3">
          {formatDay(s.period.start)} to {formatDay(s.period.end)}, as of {formatDay(s.asOf)}
        </p>
      </div>
      <div className="enter flex flex-wrap items-end gap-x-10 gap-y-4">
        {ranked ? (
          <div className="flex flex-col gap-1">
            <p className="text-sm text-ink-2">Score across all your projects</p>
            <p className="flex items-baseline gap-2">
              <span className="num text-stat text-ink" aria-label={`Score ${r.scoreDisplay} out of 100`}>
                {r.scoreDisplay}
              </span>
              {r.interval.available ? (
                <span className="forecast num text-base text-ink-2">
                  likely {r.interval.lo_display}–{r.interval.hi_display}
                </span>
              ) : null}
              <ScoreExplain row={r} />
            </p>
            <p className="num text-sm text-ink-2">
              Rank {r.rank} of {s.eligible}
              {r.roleFamily ? `, compared ${r.normalisedBy === "role_family" ? `within ${r.roleFamily}` : "with the organisation"}` : null}
            </p>
          </div>
        ) : (
          <p className="max-w-prose text-base text-ink-2">
            {status} <span className="num">{r.tasksCounted}</span> {r.tasksCounted === 1 ? "task" : "tasks"} counted, <span className="num">{r.availableDays}</span> available{" "}
            {r.availableDays === 1 ? "day" : "days"}.
          </p>
        )}
        <div className="flex flex-col gap-1">
          <p className="text-sm text-ink-2">Output per available day</p>
          <p className="flex items-baseline gap-2">
            <span className="num text-2xl text-ink">{r.outputDisplay ?? "–"}</span>
            <span className="text-sm text-ink-3">units</span>
            <OutputExplain row={r} />
          </p>
          <p className="num text-sm text-ink-2">
            {r.efficiencyDisplay ?? "–"} right first time. {unitsText(r.deliveredCu)} delivered.
          </p>
        </div>
      </div>
      {ranked && !compact ? (
        <ul className="grid grid-cols-1 gap-x-8 gap-y-3 min-[640px]:grid-cols-5" aria-label="Score parts, percentiles">
          {COMPONENT_ORDER.map((c, i) => {
            const v = r.components[c] === null ? null : wholeHalfEven(r.components[c] as string);
            return (
              <li key={c} className="enter flex flex-col gap-1.5" style={{ "--i": i } as React.CSSProperties}>
                <span className="flex items-baseline justify-between text-sm">
                  <span className="text-ink-2">{COMPONENT_LABEL[c]}</span>
                  <span className="num text-ink">{v ?? "No data"}</span>
                </span>
                <PercentBar value={v} label={`${COMPONENT_LABEL[c]} percentile`} />
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
