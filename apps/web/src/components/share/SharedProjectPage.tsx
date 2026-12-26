import type { ReactNode } from "react";
import { Dial } from "@/components/dial/Dial";
import { HealthChip } from "@/components/ui/Chip";
import { IconCheck } from "@/components/ui/icons";
import type { Health } from "@/components/ui/health";
import type { SharedProjectView } from "@/server/services/shared-view";
import { BurnUpChart } from "./BurnUpChart";
import { asOfStamp, dateRange, humanizeDates, shortDate } from "./format";
import { ShareExplain } from "./ShareExplain";

const HEALTH_OF: Record<SharedProjectView["dial"]["health"], Health> = {
  on_track: "on-track",
  at_risk: "at-risk",
  off_track: "off-track",
  done: "on-track",
  unknown: "none",
};

const STATUS_WORDS: Record<string, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};

const MAX_TASK_ROWS = 200;

function Section({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) {
  return (
    <section className="mt-12 sm:mt-14" aria-labelledby={`h-${title.replace(/\W+/g, "-").toLowerCase()}`}>
      <div className="flex items-baseline justify-between gap-4">
        <h2 id={`h-${title.replace(/\W+/g, "-").toLowerCase()}`} className="text-md font-medium text-ink">{title}</h2>
        {note ? <p className="text-xs text-ink-3">{note}</p> : null}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Fact({ label, children, detail }: { label: string; children: ReactNode; detail?: ReactNode }) {
  return (
    <div className="border-t border-line py-3 first:border-t-0 first:pt-0 sm:py-3.5">
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className="mt-0.5 text-md text-ink">{children}</dd>
      {detail ? <dd className="mt-0.5 text-sm text-ink-2">{detail}</dd> : null}
    </div>
  );
}

function forecastValue(v: SharedProjectView) {
  const f = v.forecast;
  const ref = v.asOfDate;
  if (f.primary === "done") return { value: <span className="num">{shortDate(f.date, ref)}</span>, label: "Finished", detail: null };
  const trained = f.trained;
  if (f.primary === "monte_carlo" && f.p50Date && f.p85Date) {
    return {
      label: "Forecast finish",
      value: <i className="num">{dateRange(f.p50Date, f.p85Date, ref)}</i>,
      detail: <>An even chance by <i className="num">{shortDate(f.p50Date, ref)}</i>, 17 chances in 20 by <i className="num">{shortDate(f.p85Date, ref)}</i>. {trained ? "At this pace, as much work as is open now is finished by these dates. The last few tasks often take longer." : `${f.methodName}.`}</>,
    };
  }
  if (f.date) return { label: f.label, value: <i className="num">{shortDate(f.date, ref)}</i>, detail: f.methodName };
  return { label: "Forecast finish", value: <span className="text-ink-2">{f.label}</span>, detail: null };
}

export function SharedProjectPage({ view: v }: { view: SharedProjectView }) {
  const health = HEALTH_OF[v.dial.health];
  const fv = forecastValue(v);
  const dialProps = {
    text: v.dial.text,
    bp: v.dial.bp,
    done: v.dial.done,
    planned: v.dial.planned ?? undefined,
    health,
    manual: v.dial.manual,
    stale: v.dial.stale,
  };
  const asOf = asOfStamp(v.asOf);
  const hasTasks = !!v.tasks;
  const shown = v.tasks?.slice(0, MAX_TASK_ROWS) ?? [];

  return (
    <article>
      {/* Title on the canvas, a hairline under it (no picture, E4). */}
      <header className="enter flex flex-col gap-2 border-b border-line pb-6 sm:pb-8">
        <h1 className="text-headline font-light text-ink break-words text-[2rem] leading-[2.25rem] tracking-[-0.035em] sm:text-hero">{v.project.name}</h1>
        <p className="text-sm text-ink-2 sm:text-base">
          Read-only view. As of <time dateTime={v.asOf}>{asOf}</time>
        </p>
      </header>

      <div className="mt-8 grid grid-cols-1 gap-8 sm:mt-10 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:gap-12">
        <div className="flex justify-center sm:justify-start">
          <div className="sm:hidden"><Dial {...dialProps} size="share" px={240} /></div>
          <div className="hidden sm:block"><Dial {...dialProps} size="share" /></div>
        </div>
        <dl className="m-0 min-w-0">
          <Fact label="Health" detail={humanizeDates(v.healthSentence, v.asOfDate)}>
            <HealthChip health={health} className="text-md" />
            {v.dial.done ? <span className="sr-only">Done</span> : null}
          </Fact>
          <Fact label="Planned finish">
            {v.plannedFinish ? <span className="num">{shortDate(v.plannedFinish, v.asOfDate)}</span> : <span className="text-ink-2">No plan saved</span>}
            {v.daysAheadText ? <span className="ml-2 text-sm text-ink-2">{v.daysAheadText}</span> : null}
          </Fact>
          <Fact label={fv.label} detail={fv.detail}>
            {fv.value}
          </Fact>
          {v.forecast.chanceText && v.project.targetDate ? (
            <Fact label={v.forecast.trained ? "Chance that the open work is finished by the target date" : "Chance of finishing by the target date"}>
              <i className="num">{v.forecast.chanceText}</i>
              <span className="ml-2 text-sm text-ink-2">target {shortDate(v.project.targetDate, v.asOfDate)}</span>
            </Fact>
          ) : null}
        </dl>
      </div>
      <p className="mt-6">
        <ShareExplain view={v} />
      </p>

      {v.burnUp ? (
        <Section title="Progress over time">
          <BurnUpChart
            burn={v.burnUp}
            asOfDate={v.asOfDate}
            asOfLabel={shortDate(v.asOfDate, v.asOfDate)}
            targetDate={v.project.targetDate}
            showCone={v.forecast.primary === "monte_carlo"}
            fallback={v.forecast.primary !== "monte_carlo" && v.forecast.date ? { date: v.forecast.date } : null}
            summary={`Burn-up chart in points. ${v.dial.text} done as of ${shortDate(v.asOfDate, v.asOfDate)}.${v.forecast.p50Date && v.forecast.p85Date ? ` Forecast finish ${dateRange(v.forecast.p50Date, v.forecast.p85Date, v.asOfDate)}.` : ""}`}
          />
        </Section>
      ) : null}

      <Section title="Milestones">
        {v.milestones.length === 0 ? (
          <p className="text-base text-ink-2">No milestones yet.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {v.milestones.map((m) => {
              const done = m.status === "done" || (m.items > 0 && m.doneItems === m.items);
              return (
                <li key={m.id} className="flex items-center gap-3 border-t border-line py-3 first:border-t-0 sm:gap-4">
                  <span className="inline-flex size-5 shrink-0 items-center justify-center text-ink-2" aria-hidden>
                    {done ? <IconCheck size={16} /> : <span className="block size-3.5 rounded-full border border-ink-3" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-base text-ink">{m.name}</p>
                    <p className="text-sm text-ink-2">
                      {m.plannedDue ? `Planned ${shortDate(m.plannedDue, v.asOfDate)}` : m.dueDate ? `Due ${shortDate(m.dueDate, v.asOfDate)}` : "No date"}
                      {m.overdue ? <span className="text-ink"> · Past due</span> : null}
                    </p>
                  </div>
                  <p className="num shrink-0 text-right text-base text-ink">
                    {done ? "Done" : `${m.doneText} done`}
                    <span className="block text-sm text-ink-3">{m.doneItems} of {m.items} tasks</span>
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        <p className="mt-3 text-xs text-ink-3">Milestones are not forecast one by one. The forecast above covers all remaining work.</p>
      </Section>

      {hasTasks ? (
        <Section title="Tasks" note={`${v.taskCounts.done} of ${v.taskCounts.total} done`}>
          {v.options.hideTaskDetails ? <TaskCounts view={v} /> : (
            <ul className="m-0 list-none p-0">
              {shown.map((t) => (
                <li key={t.id} className="flex items-start gap-3 border-t border-line py-2.5 first:border-t-0">
                  <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center text-ink-2" aria-hidden>
                    {t.status === "done" ? <IconCheck size={16} /> : <span className="block size-3.5 rounded-full border border-ink-3" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className={t.status === "done" ? "text-base text-ink-2" : "text-base text-ink"}>{t.title}</p>
                    {t.assignees.length || t.dueDate ? (
                      <p className="text-sm text-ink-3">
                        {t.assignees.join(", ")}
                        {t.assignees.length && t.dueDate ? " · " : ""}
                        {t.dueDate ? `Due ${shortDate(t.dueDate, v.asOfDate)}` : ""}
                      </p>
                    ) : null}
                  </div>
                  <p className="shrink-0 text-sm text-ink-2">{STATUS_WORDS[t.status] ?? t.status}</p>
                </li>
              ))}
            </ul>
          )}
          {v.tasks && v.tasks.length > MAX_TASK_ROWS && !v.options.hideTaskDetails ? (
            <p className="mt-3 text-sm text-ink-3">And {v.tasks.length - MAX_TASK_ROWS} more tasks.</p>
          ) : null}
        </Section>
      ) : null}

      <footer className="mt-16 border-t border-line pt-5 text-sm text-ink-3">
        Made with Reckon. Numbers are computed from the project’s tasks, as of the time above.
      </footer>
    </article>
  );
}

function TaskCounts({ view: v }: { view: SharedProjectView }) {
  const by = new Map<string, number>();
  for (const t of v.tasks ?? []) by.set(t.status, (by.get(t.status) ?? 0) + 1);
  const order = ["done", "in_review", "in_progress", "todo", "backlog"];
  return (
    <>
      <p className="mb-2 text-sm text-ink-3">Task details are hidden on this link.</p>
      <ul className="m-0 list-none p-0">
        {order.filter((s) => by.get(s)).map((s) => (
          <li key={s} className="flex items-baseline justify-between border-t border-line py-2.5 first:border-t-0">
            <span className="text-base text-ink">{STATUS_WORDS[s]}</span>
            <span className="num text-base text-ink">{by.get(s)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
