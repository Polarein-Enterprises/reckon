import Link from "next/link";
import { Empty } from "@/components/app/Empty";
import { formatDay } from "@/components/projects/format";
import type { LeaderboardViewDTO } from "@/server/services/leaderboard-view";

const BAND_LABEL = { top_10: "Top 10%", top_25: "Top 25%", top_50: "Top half", bottom_50: "Lower half" } as const;

/**
 * Where a percentile sits on 0 to 100: a 1 px rule with one 1 px by 12 px marker. A position, not a podium:
 * no colour, no medal, no fill. The text beside it says the same in words.
 */
export function PercentileRule({ percentile, label }: { percentile: number; label: string }) {
  const p = Math.min(100, Math.max(0, percentile));
  return (
    <svg role="img" aria-label={label} width="100%" height={14} className="block min-w-24 overflow-visible" preserveAspectRatio="none">
      <line x1="0" x2="100%" y1={7} y2={7} stroke="var(--line-strong)" strokeWidth={1} />
      <line x1={`${p}%`} x2={`${p}%`} y1={1} y2={13} stroke="var(--ink)" strokeWidth={2} />
    </svg>
  );
}

function Notice({ d }: { d: LeaderboardViewDTO }) {
  return (
    <section aria-labelledby="lb-notice" className="mt-12 flex max-w-prose flex-col gap-2 border-t border-line pt-8">
      <h2 id="lb-notice" className="text-md font-semibold text-ink">
        What is measured, and why
      </h2>
      <p className="text-base text-ink-2">
        The leaderboard compares each person with the others on five things taken from their assigned tasks: how much of the work assigned was finished, how much was finished by its due date, how close time taken was to the usual for that size of task, how little had to be reopened, and how much they helped others (reviews, cleared blockers, on-time check-ins). Each is ranked against colleagues, then combined with your workspace&rsquo;s weights.
      </p>
      <p className="text-base text-ink-2">
        It exists so reliable, steady work is visible. It does not count activity, hours or messages, and it is not a measure of a person&rsquo;s worth. Only people with at least {d.minTasks} counted tasks in the month are ranked, and the board is shown only when at least {d.minPeople} people are ranked, so it can&rsquo;t point at one person. The score here is relative: it ranks each part against colleagues, so it is not the same number as the absolute score on My score. Placement is by percentile band; a rank says where in the band someone sits.
      </p>
      <p className="text-base text-ink-2">
        Months are frozen when they end and kept for {d.retentionMonths} {d.retentionMonths === 1 ? "month" : "months"}, then deleted. {d.showScores ? "You can see your own score breakdown on My score." : "Your workspace hides score numbers from members; rank and band are still shown."}{" "}
        <Link href="/score" className="text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
          Open My score
        </Link>
      </p>
    </section>
  );
}

export function LeaderboardList({ d, monthName }: { d: LeaderboardViewDTO; monthName: string }) {
  if (!d.available) {
    return (
      <>
        <Empty title={`${monthName} is not frozen yet`}>
          The leaderboard is frozen when a month ends, on the 1st at 02:00 UTC. Pick an earlier month, or check back after it closes.
        </Empty>
        <Notice d={d} />
      </>
    );
  }
  if (!d.visible) {
    return (
      <>
        <Empty title={`No leaderboard for ${monthName}`}>
          Only {d.eligible} {d.eligible === 1 ? "person has" : "people have"} enough data, and the board needs at least {d.minPeople}. With fewer, a ranking would point at individuals.
          {d.you.message ? <span className="mt-2 block">{d.you.message}</span> : null}
        </Empty>
        <Notice d={d} />
      </>
    );
  }
  return (
    <>
      {d.you.message ? <p className="max-w-prose pb-4 text-base text-ink-2">{d.you.message}</p> : null}
      <p className="pb-3 text-sm text-ink-3">
        <span className="num">{d.eligible}</span> {d.eligible === 1 ? "person" : "people"} ranked. Frozen {formatDay(d.frozenAt?.slice(0, 10))}. The marker shows the percentile on a scale from 0 to 100.
      </p>
      <ol className="flex flex-col border-t border-line" aria-label={`Leaderboard for ${monthName}`}>
        {d.rows.map((r) => (
          <li
            key={r.personId}
            data-testid="lb-row"
            aria-current={r.isYou ? "true" : undefined}
            className={`grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 border-b border-line py-3.5 min-[640px]:grid-cols-[2.5rem_minmax(0,1fr)_9rem_minmax(8rem,14rem)] min-[640px]:gap-x-5 ${r.isYou ? "shadow-[inset_2px_0_0_var(--ink)] pl-3" : ""}`}
          >
            <span className="num text-lg font-semibold text-ink" aria-label={`Rank ${r.rank}`}>
              {r.rank}
            </span>
            <p className="min-w-0 truncate text-base text-ink">
              {r.displayName}
              {r.isYou ? <span className="ml-2 text-sm text-ink-3">You</span> : null}
            </p>
            <p className="col-start-2 text-sm text-ink-2 min-[640px]:col-start-auto">
              {BAND_LABEL[r.band]}
              {d.showScores && Number.isFinite(r.score) ? <span className="num text-ink-3">, score {r.score}</span> : null}
            </p>
            <div className="col-start-2 min-[640px]:col-start-auto">
              <PercentileRule percentile={r.percentile} label={`${r.displayName}: percentile ${Math.round(r.percentile)} of 100, ${BAND_LABEL[r.band]}`} />
            </div>
          </li>
        ))}
      </ol>
      {d.notRanked.length > 0 ? (
        <section aria-labelledby="lb-not" className="mt-10 flex flex-col gap-2">
          <h2 id="lb-not" className="text-md font-semibold text-ink">
            Not enough data this month
          </h2>
          <p className="max-w-prose text-sm text-ink-3">Fewer than {d.minTasks} tasks counted, so these people have no rank.</p>
          <ul className="flex flex-col border-t border-line">
            {d.notRanked.map((p) => (
              <li key={p.personId} className="border-b border-line py-2.5 text-base text-ink-2">
                {p.displayName}
                {p.isYou ? <span className="ml-2 text-sm text-ink-3">You</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Notice d={d} />
    </>
  );
}
