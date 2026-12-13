import Link from "next/link";
import type { ReactNode } from "react";
import { Empty } from "@/components/app/Empty";
import { PageHeader } from "@/components/app/PageHeader";
import { Stat, StatRow } from "@/components/ui/Stat";
import { IconChevronDown } from "@/components/ui/icons";
import type { PeriodStateDTO } from "@/server/services/score";
import type { ComponentDTO, MyScoreDTO, ScoreTaskDTO } from "@/server/services/score-types";
import { dayLabel, fmtUnits, monthLabel, rangeLabel, signed } from "./format";
import { HowScoreWorks } from "./HowScoreWorks";
import { PeriodPicker, type PeriodOption } from "./PeriodPicker";
import { TrendChart } from "./TrendChart";

function addMonths(month: string, k: number) {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + k;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

const OUTCOME: Record<ScoreTaskDTO["outcome"], string> = {
  on_time: "On time",
  delivered: "Finished",
  finished_after_due: "Finished late",
  not_finished_by_due: "Not finished by due date",
  waiting_24h: "Waiting 24 hours",
  open: "Open",
};

/** One line saying what feeds the component this period. `self`: the signed-in person reads their own score. */
function detail(c: ComponentDTO, d: MyScoreDTO, self: boolean): string {
  if (c.value === null) {
    switch (c.key) {
      case "delivery": return self ? "Nothing was assigned to you in this period." : "Nothing was assigned in this period.";
      case "reliability": return self ? "None of your tasks were due in this period." : "No assigned tasks were due in this period.";
      case "estimate_accuracy": return "Not enough finished tasks of the same size to compare against.";
      default: return "No delivered tasks to judge.";
    }
  }
  switch (c.key) {
    case "delivery": return `${fmtUnits(d.units.delivered)} of ${fmtUnits(d.units.assigned)} effort units finished`;
    case "reliability": return `${fmtUnits(d.units.onTime)} of ${fmtUnits(d.units.due)} effort units finished by the due date`;
    case "estimate_accuracy": return "Time taken compared with the typical time for a task of the same size";
    case "quality": return `${d.deliveredTasks - d.reopenedDelivered} of ${d.deliveredTasks} delivered tasks were never reopened`;
    case "collaboration": {
      const k = d.collaboration;
      const help = `${k.reviews} ${k.reviews === 1 ? "review" : "reviews"}, ${k.blockersCleared} ${k.blockersCleared === 1 ? "blocker" : "blockers"} cleared for others`;
      return k.checkinsExpected > 0 ? `${help}, ${k.checkinsOnTime} of ${k.checkinsExpected} check-in windows met` : help;
    }
  }
}

/** 1 px track, value as a 3 px line from zero on the shared 0-100 scale. Strokes do not scale with width. */
function Bar({ value, label }: { value: number | null; label: string }) {
  return (
    <svg role="img" aria-label={value === null ? `${label}: no value` : `${label}: ${Math.round(value)} out of 100`} viewBox="0 0 100 3" preserveAspectRatio="none" className="mt-2 block h-[3px] w-full overflow-visible">
      <line x1={0} x2={100} y1={1.5} y2={1.5} stroke="var(--line-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {value !== null && value > 0 ? <line x1={0} x2={Math.min(100, value)} y1={1.5} y2={1.5} stroke="var(--series-1)" strokeWidth={3} vectorEffect="non-scaling-stroke" /> : null}
    </svg>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="text-md font-semibold text-ink">{children}</h2>;
}

/**
 * The score page. On /score the signed-in person reads their own score; founders reuse it read-only on
 * /team/scores/<personId> with `basePath`, `title`, `subject="other"`, extra header actions and their own
 * sections (adjustments) as children.
 */
export function ScoreView({
  d,
  basePath = "/score",
  title = "My score",
  description,
  subject = "self",
  actions,
  standing,
  children,
}: {
  /** `periodState` (live periods, MATH_SPEC 11.1) adds "so far", the too-early state and tasks in flight. */
  d: MyScoreDTO & { periodState?: PeriodStateDTO };
  /** Where period links go; search params `month` or `start`/`end` are appended. */
  basePath?: string;
  title?: string;
  description?: string;
  /** `self`: copy speaks to "you" and the what-is-measured notice is shown. `other`: a founder reads someone's score. */
  subject?: "self" | "other";
  actions?: ReactNode;
  /** "Your standing" on the organisation board (Slice 13), shown after the score's own parts. */
  standing?: ReactNode;
  children?: ReactNode;
}) {
  const self = subject === "self";
  const month = periodMonthKey(d.period);
  const options: PeriodOption[] = Array.from({ length: 12 }, (_, i) => {
    const m = addMonths(d.currentMonth, -i);
    return { value: m, label: monthLabel(m) };
  });
  if (month && !options.some((o) => o.value === month)) options.push({ value: month, label: monthLabel(month) });
  const ps = d.periodState;
  // "December 2026 so far" while the period is still running.
  const label = `${rangeLabel(d.period.start, d.period.end)}${ps?.label ? ` ${ps.label}` : ""}`;
  const tooEarly = ps?.headline === "too_early";
  const picker = (
    <>
      {actions}
      <PeriodPicker basePath={basePath} options={options} month={month} start={d.period.start} end={d.period.end} />
    </>
  );
  const header = <PageHeader title={title} description={description} actions={picker} />;

  if (!d.person || (d.score === null && !tooEarly)) {
    const prev = month ? addMonths(month, -1) : null;
    return (
      <>
        {header}
        <Empty
          title={`No score for ${label}`}
          action={
            prev ? (
              <Link href={`${basePath}?month=${prev}`} className="text-base text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
                See {monthLabel(prev)}
              </Link>
            ) : null
          }
        >
          {d.person ? "No tasks due or finished in this period" : "Your account is not linked to a person in this workspace"}
        </Empty>
        {standing ? <div className="mt-10 border-t border-line pt-8">{standing}</div> : null}
        <InFlight state={ps} />
        {children}
        {self ? <Notice d={d} /> : null}
      </>
    );
  }

  const prevScore = d.previousPeriod.score;
  const change = prevScore === null || d.score === null ? null : d.score - prevScore;
  const prevLabel = month ? monthLabel(addMonths(month, -1)).split(" ")[0] : "the previous period";
  const projects = d.byProject.length;
  const hasDemo = d.byProject.some((p) => p.projectName.startsWith("Demo"));

  return (
    <>
      {header}

      {tooEarly && ps ? (
        <section aria-label="Score" className="flex flex-col gap-3 pb-8" data-testid="score-too-early">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className="text-xl font-semibold text-ink">No score yet</p>
            <span className="num text-xs text-ink-3">As of {dayLabel(d.asOf, true)}</span>
            <HowScoreWorks components={d.components} />
            {hasDemo ? <span className="text-xs text-ink-3">Demo data</span> : null}
          </div>
          <StatRow>
            <Stat label="Tasks counted" value={d.tasksCounted} sub={`Due through ${dayLabel(ps.countsThrough)}`} />
            <Stat label="On time" value={fmtUnits(d.units.onTime)} unit={`of ${fmtUnits(d.units.due)} units`} />
            <Stat label="Finished" value={fmtUnits(d.units.delivered)} unit={`of ${fmtUnits(d.units.assigned)} units`} />
            <Stat label="In flight" value={ps.inFlight.length} unit={`tasks, ${fmtUnits(ps.inFlightUnits)} units`} />
          </StatRow>
        </section>
      ) : (
        <section aria-label="Score" className="flex flex-col gap-2 pb-8">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
            <p className="flex items-baseline gap-1.5">
              <span className="num text-[3rem] leading-none font-semibold tracking-[-0.03em] text-ink" aria-label={`Score ${d.score} out of 100`}>{d.score}</span>
              <span className="num text-md text-ink-3">/ 100</span>
            </p>
            <div className="num flex flex-col gap-0.5 pb-1 text-sm">
              {change !== null ? (
                <p className={change < 0 ? "text-off-track-ink" : "text-ink"}>{change === 0 ? `No change from ${prevLabel}` : `${change > 0 ? "Up" : "Down"} ${Math.abs(change)} from ${prevLabel}`}</p>
              ) : null}
              <p className="text-ink-3">
                {d.tasksCounted} {d.tasksCounted === 1 ? "task" : "tasks"}, {projects} {projects === 1 ? "project" : "projects"}
              </p>
            </div>
          </div>
          {d.confidenceNote ? <p className="text-xs text-at-risk-ink">{d.confidenceNote}</p> : null}
          {d.adjustments.length > 0 ? (
            <p className="num text-sm text-ink-2">
              Adjusted <span className="text-ink">{signed(d.adjustments.reduce((a, b) => a + b.delta, 0))}</span> (calculated {d.scoreBeforeAdjustments}). {d.adjustments.map((a) => a.reason).join(" ")}
            </p>
          ) : null}
          <p className="flex flex-wrap items-center gap-x-3 text-xs text-ink-3">
            <span>As of {dayLabel(d.asOf, true)}{d.frozen ? ", frozen" : ""}</span>
            <HowScoreWorks components={d.components} />
            {hasDemo ? <span>Demo data</span> : null}
          </p>
        </section>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-10 min-[1024px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section aria-labelledby="components-h">
          <SectionTitle><span id="components-h">Components</span></SectionTitle>
          <ul className="mt-3">
            {d.components.map((c) => (
              <li key={c.key} className="border-t border-line py-2 last:border-b">
                <div className="flex items-baseline justify-between gap-4">
                  <p className="text-sm text-ink">
                    {c.label} <span className="num ml-1 text-sm text-ink-3">{c.weight}%</span>
                  </p>
                  <p className="num flex items-baseline gap-3 text-sm text-ink">
                    <span className="font-semibold">{c.value === null ? "No data" : Math.round(c.value)}</span>
                    <span className="w-16 text-right text-sm text-ink-3">{c.contribution === null ? "" : `adds ${c.contribution}`}</span>
                  </p>
                </div>
                <Bar value={c.value} label={c.label} />
                <p className="num mt-1.5 text-xs text-ink-3">{detail(c, d, self)}</p>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="trend-h">
          <SectionTitle><span id="trend-h">Last 6 months</span></SectionTitle>
          <div className="mt-3">
            <TrendChart points={d.trend} asOf={d.asOf} />
          </div>
        </section>
      </div>

      {standing ? <div className="mt-10 border-t border-line pt-8">{standing}</div> : null}

      <InFlight state={ps} />

      {tooEarly ? null : (
        <section aria-labelledby="movers-h" className="mt-8">
          <SectionTitle><span id="movers-h">Biggest changes since {month ? monthLabel(addMonths(month, -1)) : "the previous period"}</span></SectionTitle>
          {d.movers.length === 0 ? (
            <p className="mt-3 max-w-prose text-base text-ink-2">
              {prevScore === null ? "There is no earlier period to compare with." : "No component moved by a whole point."}
            </p>
          ) : (
            <ol className="mt-3">
              {d.movers.map((m) => (
                <li key={m.component} className="flex items-baseline gap-4 border-t border-line py-3 last:border-b">
                  <span className="num w-10 shrink-0 text-right text-base font-semibold text-ink">{signed(m.delta)}</span>
                  <span className="text-base text-ink">{m.text}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {d.breakdownHidden ? (
        <p className="mt-10 max-w-prose text-base text-ink-2">Your workspace has turned off the task-level breakdown. Your score and components are still shown.</p>
      ) : (
        <>
          <section aria-labelledby="late-h" className="mt-8">
            <SectionTitle><span id="late-h">Late tasks and why</span></SectionTitle>
            {d.lateTasks.length === 0 ? (
              <p className="mt-3 text-base text-ink-2">No late tasks in this period.</p>
            ) : (
              <ul className="mt-3">
                {d.lateTasks.map((t) => (
                  <li key={t.taskId} className="border-t border-line py-3 last:border-b">
                    <p className="text-base text-ink">{t.title} <span className="text-sm text-ink-3">{t.projectName}</span></p>
                    <p className="mt-0.5 max-w-prose text-sm text-ink-2">{t.lateReason}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="proj-h" className="mt-8">
            <SectionTitle><span id="proj-h">By project</span></SectionTitle>
            <div className="mt-3 overflow-x-auto">
              <table className="table-stack num w-full text-sm min-[640px]:min-w-[28rem]">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-ink-3">
                    <th className="py-2 pr-4 font-normal">Project</th>
                    <th className="py-2 pr-4 text-right font-normal">Tasks</th>
                    <th className="py-2 pr-4 text-right font-normal">Units counted</th>
                    <th className="py-2 pr-4 text-right font-normal">Units finished</th>
                    <th className="py-2 text-right font-normal">Late</th>
                  </tr>
                </thead>
                <tbody>
                  {d.byProject.map((p) => (
                    <tr key={p.projectId} className="border-b border-line">
                      <td className="py-2 pr-4 text-ink">{p.projectName}</td>
                      <td data-label="Tasks" className="num py-2 pr-4 text-right">{p.tasks}</td>
                      <td data-label="Units counted" className="num py-2 pr-4 text-right">{fmtUnits(p.units)}</td>
                      <td data-label="Units finished" className="num py-2 pr-4 text-right">{fmtUnits(p.deliveredUnits)}</td>
                      <td data-label="Late" className="num py-2 text-right">{p.lateTasks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-labelledby="month-h" className="mt-8">
            <SectionTitle><span id="month-h">By month</span></SectionTitle>
            <div className="mt-3 overflow-x-auto">
              <table className="table-stack num w-full text-sm min-[640px]:min-w-[24rem]">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-ink-3">
                    <th className="py-2 pr-4 font-normal">Month</th>
                    <th className="py-2 pr-4 text-right font-normal">Score</th>
                    <th className="py-2 pr-4 text-right font-normal">Tasks</th>
                    <th className="py-2 text-right font-normal">Units finished of assigned</th>
                  </tr>
                </thead>
                <tbody>
                  {[...d.trend].reverse().map((t) => (
                    <tr key={t.month} className="border-b border-line">
                      <td className="py-2 pr-4 text-ink"><Link href={`${basePath}?month=${t.month}`} className="underline decoration-line-strong underline-offset-4 hover:decoration-ink">{monthLabel(t.month)}</Link></td>
                      <td data-label="Score" className="num py-2 pr-4 text-right">{t.score ?? "No score"}</td>
                      <td data-label="Tasks" className="num py-2 pr-4 text-right">{t.tasksCounted}</td>
                      <td data-label="Units finished of assigned" className="num py-2 text-right">{t.score === null ? "–" : `${fmtUnits(t.unitsDelivered)} of ${fmtUnits(t.unitsAssigned)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-labelledby="tasks-h" className="mt-8">
            <SectionTitle><span id="tasks-h">Tasks counted</span></SectionTitle>
            <div className="mt-3 overflow-x-auto">
              <table className="table-stack num w-full text-sm min-[640px]:min-w-[40rem]">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-ink-3">
                    <th className="py-2 pr-4 font-normal">Task</th>
                    <th className="py-2 pr-4 text-right font-normal">Units</th>
                    <th className="py-2 pr-4 font-normal">Due</th>
                    <th className="py-2 pr-4 font-normal">Finished</th>
                    <th className="py-2 font-normal">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {d.tasks.map((t) => (
                    <tr key={t.taskId} className="border-b border-line align-top">
                      <td className="py-2 pr-4 text-ink">
                        {t.title}
                        <span className="block text-xs text-ink-3">{t.projectName}{t.reopened ? ", reopened once" : ""}{t.dueMovedByLead ? ", due date moved by a lead" : ""}</span>
                      </td>
                      <td data-label="Units" className="num py-2 pr-4 text-right">{fmtUnits(t.units)}</td>
                      <td data-label="Due" className="num py-2 pr-4 whitespace-nowrap">{t.due ? dayLabel(t.due) : "None"}</td>
                      <td data-label="Finished" className="num py-2 pr-4 whitespace-nowrap">{t.completed ? dayLabel(t.completed) : "Not yet"}</td>
                      <td data-label="Result" className="py-2 text-ink-2">{OUTCOME[t.outcome]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {children}
      {self ? <Notice d={d} /> : null}
    </>
  );
}

/** Open tasks due later this period: not counted yet, listed so the person sees what is coming. */
function InFlight({ state }: { state: PeriodStateDTO | undefined }) {
  if (!state || state.state !== "in_progress" || state.inFlight.length === 0) return null;
  return (
    <section aria-labelledby="inflight-h" className="mt-8" data-testid="score-in-flight">
      <SectionTitle><span id="inflight-h">In flight</span> <span className="num text-sm font-normal text-ink-3">{state.inFlight.length}, {fmtUnits(state.inFlightUnits)} units</span></SectionTitle>
      <div className="mt-3 overflow-x-auto">
        <table className="table-stack num w-full text-sm min-[640px]:min-w-[24rem]">
          <thead>
            <tr className="border-b border-line text-left text-xs text-ink-3">
              <th className="py-2 pr-4 font-normal">Task</th>
              <th className="py-2 pr-4 text-right font-normal">Units</th>
              <th className="py-2 font-normal">Due</th>
            </tr>
          </thead>
          <tbody>
            {state.inFlight.map((t) => (
              <tr key={t.taskId} className="border-b border-line align-top">
                <td className="py-2 pr-4 text-ink">
                  {t.title}
                  <span className="block text-xs text-ink-3">{t.projectName}</span>
                </td>
                <td data-label="Units" className="num py-2 pr-4 text-right">{fmtUnits(t.units)}</td>
                <td data-label="Due" className="num py-2 whitespace-nowrap">{t.due ? dayLabel(t.due) : "None"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}


/** The privacy notice (what the score reads), folded: one heading, the detail on demand. */
function Notice({ d }: { d: MyScoreDTO }) {
  return (
    <details className="group mt-10 max-w-prose border-t border-line pt-3">
      <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <h2 id="measured-h" className="font-medium">What is measured, and why</h2>
        <IconChevronDown size={14} className="transition-transform group-open:rotate-180" />
      </summary>
      <p className="mt-2 text-sm text-ink-2">
        Reckon reads the work records for tasks assigned to you: status changes, due dates, size or points, reviews you finished, blockers you cleared and the check-ins you posted. It does not read messages, track time online or count activity. Effort is rescaled inside each project, so sizes from different teams are never compared.
      </p>
      <p className="mt-2 text-sm text-ink-2">
        You can see everything behind your number on this page. Scores and their history are kept for {d.retentionMonths} months.
      </p>
    </details>
  );
}

function periodMonthKey(p: { start: string; end: string }): string | null {
  const m = p.start.slice(0, 7);
  const [y, mo] = m.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return p.start === `${m}-01` && p.end === `${m}-${String(last).padStart(2, "0")}` ? m : null;
}
