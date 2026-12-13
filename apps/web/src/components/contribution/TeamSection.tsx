"use client";

import { startTransition, useState, type CSSProperties, type ReactNode } from "react";
import { Dial } from "@/components/dial/Dial";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionHead, Stat, StatRow } from "@/components/ui/Stat";
import { Table, Td, Th, THead, Tr, TRowHead, Truncate } from "@/components/ui/Table";
import { Skeleton } from "@/components/ui/Skeleton";
import { IconChevronDown } from "@/components/ui/icons";
import { useToast } from "@/components/ui/Toast";
import { cx } from "@/components/ui/cx";
import { uiHealth } from "@/components/projects/forecast-words";
import { formatDay, plural } from "@/components/projects/format";
import { suggestProjectDifficulty } from "@/server/actions/difficulty";
import type { ContributionRowDTO, MyContributionDTO, ProjectContributionDTO } from "@/server/services/contribution-types";
import type { ProjectHeaderDTO } from "@/server/services/project-view";
import { AssessmentExplain, BandExplain, ConfidenceExplain, EarnedExplain, ExpectedExplain, OutputExplain, ScoreExplain, TotalsExplain } from "./explain";
import { BAND_LABEL, CONFIDENCE_LABEL, NOT_RANKED, bandEntries, units, unitsText } from "./format";
import type { Loaded } from "./useContribution";
import { useMyContribution } from "./useContribution";
import { BandBar, BandLegend, ShareRing } from "./viz";

/**
 * The project's Team tab (Slice 13, MATH_SPEC 26.1 and 26.7). Founders and the project's leads (`access: "all"`) see
 * one ring per member: the earned share of difficulty-weighted effort, the expected share as the tick, the difficulty
 * mix, evidence and confidence. Everyone else sees the member names, the project's progress ring and their own
 * contribution only; the server sends no other rows, and nothing here renders a row the DTO does not contain.
 */
export function TeamSection({
  projectId,
  contribution,
  header,
  canEdit,
  load,
}: {
  projectId: string;
  contribution: Loaded<ProjectContributionDTO>;
  header: ProjectHeaderDTO;
  canEdit: boolean;
  /** The open-work and load table, shown to founders and leads under the rings. */
  load?: ReactNode;
}) {
  const d = contribution.data;
  if (!d) {
    if (contribution.error) {
      return (
        <EmptyState
          tone="error"
          title="Couldn’t load the team"
          action={
            <Button variant="secondary" onClick={contribution.reload}>
              Try again
            </Button>
          }
        >
          {contribution.error}
        </EmptyState>
      );
    }
    return <TeamSkeleton />;
  }
  return d.access === "all" ? (
    <LeadView d={d} projectId={projectId} canEdit={canEdit} reload={contribution.reload} load={load} />
  ) : (
    <MemberView d={d} header={header} projectId={projectId} />
  );
}

function TeamSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the team" role="status" className="flex flex-col border-t border-line">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-4 border-b border-line py-4">
          <Skeleton className="size-[72px] shrink-0 rounded-full" />
          <div className="flex max-w-md flex-1 flex-col gap-2.5">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ founders and leads */

function LeadView({
  d,
  projectId,
  canEdit,
  reload,
  load,
}: {
  d: ProjectContributionDTO;
  projectId: string;
  canEdit: boolean;
  reload: () => void;
  load?: ReactNode;
}) {
  const t = d.totals;
  const asOf = formatDay(d.asOf);
  const [open, setOpen] = useState<string | null>(null);
  const bands = bandEntries(t.by_difficulty_band).map(([b]) => b);
  return (
    <div className="flex flex-col gap-8" data-testid="team-lead-view">
      <section aria-label="Delivered" className="flex flex-col gap-2">
        <SectionHead title="Delivered" meta={`As of ${asOf}`} actions={canEdit ? <RateUnrated projectId={projectId} onDone={reload} /> : null} />
        <StatRow>
          <Stat label="Units delivered" explain={<TotalsExplain totals={t} asOf={asOf} />} value={d.available ? units(t.total_cu) : "–"} />
          <Stat label="Tasks done" value={t.tasks_done} />
          {t.tasks_done > t.rated_tasks ? <Stat label="Unrated" value={t.tasks_done - t.rated_tasks} unit="tasks" /> : null}
          {t.unassigned_cu ? <Stat label="No assignee" value={units(t.unassigned_cu)} unit="units" /> : null}
          {d.waitingCount ? <Stat label="Counting in 24 h" value={d.waitingCount} unit="tasks" /> : null}
        </StatRow>
      </section>

      {d.rows.length === 0 ? (
        <EmptyState compact title="No one has work on this project yet" />
      ) : (
        <>
          <section aria-labelledby="rings-h" className="flex flex-col gap-2">
            <SectionHead
              id="rings-h"
              title="Share of delivered effort"
              count={d.rows.length}
              actions={
                <span className="inline-flex items-center gap-1 text-xs text-ink-3">
                  Earned and expected
                  <BandExplain />
                </span>
              }
            />
            <ul className="grid grid-cols-2 gap-x-4 gap-y-5 border-t border-line pt-4 min-[640px]:grid-cols-4 min-[1024px]:grid-cols-6" aria-label="Members’ contribution">
              {d.rows.map((r, i) => (
                <li key={r.personId} className="enter flex min-w-0 flex-col items-start gap-2" style={{ "--i": i } as CSSProperties} data-testid="member-row">
                  <ShareRing share={r.share} percent={r.percent} expectedShare={r.expectedShare} label={ringLabel(r)} px={64} />
                  <span className="flex w-full min-w-0 flex-col">
                    <span className="truncate text-sm font-medium text-ink" title={r.displayName}>
                      {r.displayName}
                      {r.isYou ? <span className="ml-1.5 font-normal text-ink-3">You</span> : null}
                    </span>
                    <span className="num text-xs text-ink-3">Expected {r.expectedPercent === null ? "–" : `${r.expectedPercent}%`}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="members-h" className="flex flex-col gap-2">
            <SectionHead id="members-h" title="Members" actions={<BandLegend only={bands.length ? bands : undefined} />} />
            <Table stack>
              <THead>
                <tr>
                  <Th>Person</Th>
                  <Th numeric>Earned</Th>
                  <Th numeric>Expected</Th>
                  <Th numeric>Units</Th>
                  <Th numeric>Tasks done</Th>
                  <Th className="w-[22%]">Difficulty mix</Th>
                  <Th>Confidence</Th>
                  <Th className="w-8">
                    <span className="sr-only">Details</span>
                  </Th>
                </tr>
              </THead>
              <tbody>
                {d.rows.map((r) => (
                  <MemberRow key={r.personId} r={r} totals={t} asOf={asOf} open={open === r.personId} onToggle={() => setOpen(open === r.personId ? null : r.personId)} />
                ))}
              </tbody>
            </Table>
          </section>
        </>
      )}

      {load ? (
        <section aria-labelledby="load-h" className="flex flex-col gap-2">
          <SectionHead id="load-h" title="Open work and load" />
          {load}
        </section>
      ) : null}
    </div>
  );
}

/** Under the "Confidence" column the word alone says it. */
const CONFIDENCE_SHORT = { low: "Low", medium: "Medium", high: "High" } as const;

function ringLabel(r: ContributionRowDTO) {
  return `${r.displayName}: ${r.percent === null ? "no delivered effort yet" : `earned ${r.percent}% of delivered effort`}${r.expectedPercent === null ? "" : `, expected ${r.expectedPercent}%`}.`;
}

function MemberRow({
  r,
  totals,
  asOf,
  open,
  onToggle,
}: {
  r: ContributionRowDTO;
  totals: ProjectContributionDTO["totals"];
  asOf: string;
  open: boolean;
  onToggle: () => void;
}) {
  const id = `member-${r.personId}`;
  return (
    <>
      <Tr
        interactive
        selected={open}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest("button, a, [role=dialog]")) onToggle();
        }}
      >
        <TRowHead>
          <Truncate text={r.displayName}>
            {r.displayName}
            {r.isYou ? <span className="ml-1.5 font-normal text-ink-3">You</span> : null}
          </Truncate>
        </TRowHead>
        <Td numeric data-label="Earned">
          <span className="inline-flex items-center gap-0.5">
            {r.percent === null ? "–" : `${r.percent}%`}
            <EarnedExplain row={r} totals={totals} asOf={asOf} />
          </span>
        </Td>
        <Td numeric data-label="Expected">
          <span className="inline-flex items-center gap-0.5 text-ink-2">
            {r.expectedPercent === null ? "–" : `${r.expectedPercent}%`}
            <ExpectedExplain row={r} totals={totals} asOf={asOf} />
          </span>
        </Td>
        <Td numeric data-label="Units">{units(r.earnedCu)}</Td>
        <Td numeric data-label="Tasks done">{r.tasksDone}</Td>
        <Td data-label="Difficulty mix" data-wide className="max-[767px]:gap-1.5!">
          <BandBar by={r.byDifficultyBand} />
        </Td>
        <Td data-label="Confidence">
          <span className="inline-flex items-center gap-0.5 whitespace-nowrap">
            {CONFIDENCE_SHORT[r.confidence]}
            {r.pace.check === "review" ? <span className="ml-1 text-at-risk-ink">Pace</span> : null}
            <ConfidenceExplain row={r} />
          </span>
        </Td>
        <Td className="text-right" data-corner>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={`${open ? "Hide" : "Show"} details for ${r.displayName}`}
            onClick={onToggle}
            className="press inline-flex size-7 items-center justify-center rounded-sm text-ink-3 hover:text-ink"
            style={{ "--press-scale": 0.9 } as CSSProperties}
          >
            <IconChevronDown size={14} className={cx("transition-transform", open && "rotate-180")} />
          </button>
        </Td>
      </Tr>
      {open ? (
        <tr className="border-b border-line">
          <td colSpan={8} className="p-0">
            <MemberDetail id={id} r={r} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function MemberDetail({ id, r }: { id: string; r: ContributionRowDTO }) {
  const bands = bandEntries(r.byDifficultyBand);
  const c = r.evidence.code;
  const u = r.evidence.code_unlinked;
  return (
    <div
      id={id}
      className="enter grid grid-cols-1 gap-x-10 gap-y-4 py-3 text-sm min-[640px]:grid-cols-3"
      style={{ "--enter-rise": "6px" } as CSSProperties}
    >
      <dl className="flex flex-col gap-1">
        <dt className="text-ink-3">By difficulty</dt>
        {bands.length ? (
          bands.map(([b, cu]) => (
            <dd key={b} className="num flex justify-between gap-4 text-ink-2">
              <span>{BAND_LABEL[b]}</span>
              <span className="text-ink">{units(cu)}</span>
            </dd>
          ))
        ) : (
          <dd className="text-ink-2">Nothing delivered yet</dd>
        )}
        {r.unlinkedCodeBonusCu ? (
          <dd className="num flex justify-between gap-4 text-ink-2">
            <span>Code without a task key</span>
            <span className="text-ink">{units(r.unlinkedCodeBonusCu)}</span>
          </dd>
        ) : null}
      </dl>
      <dl className="flex flex-col gap-1">
        <dt className="text-ink-3">Evidence</dt>
        <dd className="num text-ink-2">{plural(r.evidence.rework_rounds, "rework round")}</dd>
        <dd className="num text-ink-2">
          {c.hand_lines || c.commits
            ? `${c.hand_lines.toLocaleString("en-GB")} hand-written lines, ${plural(c.commits, "commit")}, ${plural(c.prs_merged, "PR")} merged`
            : "No linked code"}
        </dd>
        {u.hand_lines ? <dd className="num text-ink-2">{u.hand_lines.toLocaleString("en-GB")} lines in commits without a task key</dd> : null}
      </dl>
      <dl className="flex flex-col gap-1">
        <dt className="text-ink-3">Pace</dt>
        <dd className="num text-ink-2">
          {r.pace.days_per_typical_task === null
            ? `Not enough solo rated tasks (${r.pace.tasks} of 5)`
            : `${plural(r.pace.tasks, "task")} measured; ${r.pace.check === "review" ? "outside half to twice the workspace’s pace, worth a look" : "within the workspace’s usual range"}`}
        </dd>
        <dd className="num text-ink-2">{unitsText(r.ratedCu)} from rated tasks</dd>
      </dl>
    </div>
  );
}

function RateUnrated({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        startTransition(async () => {
          const r = await suggestProjectDifficulty({ projectId }).catch(() => null);
          setBusy(false);
          if (!r?.ok) {
            toast.show({
              tone: "error",
              message: r?.error.message ?? "Couldn’t rate the tasks. Nothing was saved. Try again.",
            });
            return;
          }
          const n = r.data.suggested;
          toast.show({
            message:
              n === 0
                ? "Every task already has a rating"
                : `Suggested ratings for ${plural(n, "task")}${r.data.ai ? ` (${r.data.ai} by AI, ${r.data.rule} by rules)` : ", by rules"}. A lead confirms them on each task.`,
          });
          onDone();
        });
      }}
    >
      {busy ? "Rating tasks…" : "Rate unrated tasks"}
    </Button>
  );
}

/* ------------------------------------------------------------------ members */

function MemberView({ d, header, projectId }: { d: ProjectContributionDTO; header: ProjectHeaderDTO; projectId: string }) {
  const mine = useMyContribution(projectId, true);
  const m = mine.data;
  const asOf = formatDay(d.asOf);
  const row = m?.row ?? d.rows.at(0) ?? null;
  const progress = d.progress;
  return (
    <div className="flex flex-col gap-8" data-testid="team-member-view">
      <div className="grid grid-cols-1 gap-x-12 gap-y-10 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <section aria-labelledby="progress-h" className="enter flex flex-col items-start gap-3">
          <h2 id="progress-h" className="text-md font-semibold text-ink">
            Project progress
          </h2>
          <Dial
            size="header"
            px={96}
            text={progress?.text}
            bp={progress?.bp}
            done={header.done}
            health={progress?.bp == null ? "none" : uiHealth(header.health.level)}
          />
          <p className="text-xs text-ink-3">As of {asOf}</p>
        </section>

        <section aria-labelledby="mine-h" className="enter flex flex-col gap-5" style={{ "--i": 1 } as CSSProperties} data-testid="your-contribution">
          <h2 id="mine-h" className="text-md font-semibold text-ink">
            Your contribution
          </h2>
          {row ? (
            <Mine row={row} totals={d.totals} asOf={asOf} />
          ) : (
            <p className="text-sm text-ink-3">No tasks yet</p>
          )}
          <MyStanding m={m} />
        </section>
      </div>

      {m && m.tasks.length ? <MyTasks m={m} /> : null}
      {mine.error ? <p className="text-sm text-ink-2">Couldn’t load your tasks: {mine.error}</p> : null}

      <section aria-labelledby="members-h" className="flex flex-col gap-3">
        <h2 id="members-h" className="text-md font-semibold text-ink">
          Members
        </h2>
        <ul className="flex flex-col border-t border-line" aria-label="Project members">
          {d.members.map((p, i) => (
            <li key={p.personId} className="enter flex h-10 items-center border-b border-line text-sm text-ink" style={{ "--i": i } as CSSProperties}>
              {p.displayName}
              {p.isYou ? <span className="ml-2 text-sm text-ink-3">You</span> : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Mine({ row, totals, asOf }: { row: ContributionRowDTO; totals: ProjectContributionDTO["totals"]; asOf: string }) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
        <ShareRing
          px={88}
          share={row.share}
          percent={row.percent}
          expectedShare={row.expectedShare}
          label={`You delivered ${row.percent === null ? "nothing yet" : `${row.percent}%`} of the project’s finished effort; you carry ${row.expectedPercent ?? 0}% of its planned effort.`}
        />
        <dl className="num grid grid-cols-[auto_auto_auto] items-baseline gap-x-3 gap-y-2">
          <dt className="text-sm text-ink-2">Expected share</dt>
          <dd className="text-xl font-medium text-ink">{row.expectedPercent === null ? "–" : `${row.expectedPercent}%`}</dd>
          <dd>
            <ExpectedExplain row={row} totals={totals} asOf={asOf} />
          </dd>
          <dt className="text-sm text-ink-2">Earned share</dt>
          <dd className="text-xl font-medium text-ink">{row.percent === null ? "–" : `${row.percent}%`}</dd>
          <dd>
            <EarnedExplain row={row} totals={totals} asOf={asOf} />
          </dd>
        </dl>
      </div>
      <p className="text-sm text-ink-2">
        <span className="num text-ink">{unitsText(row.earnedCu)}</span> over {plural(row.tasksDone, "task")}.{" "}
        <span className="text-ink-3">{CONFIDENCE_LABEL[row.confidence]}.</span>
      </p>
      <div className="flex max-w-md flex-col gap-2">
        <BandBar by={row.byDifficultyBand} />
        <BandLegend only={bandEntries(row.byDifficultyBand).map(([b]) => b)} />
      </div>
    </div>
  );
}

/** Own score (with its 80% range) and efficiency this month, across every project (MATH_SPEC 26.4, 26.6). */
function MyStanding({ m }: { m: MyContributionDTO | null }) {
  const st = m?.standing?.row ?? null;
  return (
    <div className="grid grid-cols-1 gap-x-10 gap-y-4 border-t border-line pt-4 min-[640px]:grid-cols-2">
      <div className="flex flex-col gap-1">
        <p className="text-sm text-ink-2">Your score this month</p>
        {m === null ? (
          <Skeleton className="h-8 w-28" />
        ) : st && st.scoreDisplay !== null ? (
          <p className="flex items-baseline gap-2">
            <span className="num text-xl font-medium text-ink">{st.scoreDisplay}</span>
            {st.interval.available ? (
              <span className="forecast num text-sm text-ink-2">
                likely {st.interval.lo_display}–{st.interval.hi_display}
              </span>
            ) : null}
            <ScoreExplain row={st} />
          </p>
        ) : (
          <p className="flex items-center gap-1 text-base text-ink-2">
            {st ? (st.reason ? `Not ranked: ${NOT_RANKED[st.reason]}` : "Not ranked until 5 people have enough data") : "No score for guests"}
            {st ? <ScoreExplain row={st} /> : null}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-sm text-ink-2">Efficiency, all projects</p>
        {m === null ? (
          <Skeleton className="h-8 w-28" />
        ) : st ? (
          <>
            <p className="flex items-baseline gap-2">
              <span className="num text-xl font-medium text-ink">{st.efficiencyDisplay ?? "–"}</span>
              <span className="text-sm text-ink-2">units a day, right first time</span>
              <OutputExplain row={st} />
            </p>
            <p className="num text-sm text-ink-3">Output {st.outputDisplay ?? "–"} units a day this month</p>
          </>
        ) : (
          <p className="text-base text-ink-2">Not available</p>
        )}
      </div>
    </div>
  );
}

function MyTasks({ m }: { m: MyContributionDTO }) {
  return (
    <section aria-labelledby="mytasks-h" className="flex flex-col gap-3">
      <h2 id="mytasks-h" className="flex items-center gap-1 text-md font-semibold text-ink">
        Your tasks on this project
        <AssessmentExplain />
      </h2>
      <div className="overflow-x-auto">
        <table className="table-stack num w-full text-sm min-[640px]:min-w-[40rem]" data-testid="my-tasks">
          <caption className="sr-only">Your tasks with their effort and assessment</caption>
          <thead>
            <tr className="border-b border-line text-left text-sm text-ink-3">
              <th scope="col" className="py-2 pr-4 font-normal">
                Task
              </th>
              <th scope="col" className="py-2 pr-4 font-normal">
                Difficulty
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-normal">
                Effort
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-normal">
                Timeline
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-normal">
                Rework
              </th>
              <th scope="col" className="py-2 text-right font-normal">
                Assessment
              </th>
            </tr>
          </thead>
          <tbody>
            {m.tasks.map((t, i) => {
              const a = t.assessment;
              return (
                <tr key={t.taskId} className="enter border-b border-line align-top" style={{ "--i": i } as CSSProperties}>
                  <th scope="row" className="py-2.5 pr-4 text-left font-normal text-ink">
                    {t.title}
                    <span className="block text-xs text-ink-3">
                      {a.done ? (a.provisional ? "Done, provisional" : "Done") : "Open, provisional"}
                      {t.shared ? ", shared" : ""}
                      {t.effort.difficulty_source === "suggested" ? ", suggested rating" : t.effort.difficulty_source === "lead" ? ", lead rating" : ""}
                    </span>
                  </th>
                  <td data-label="Difficulty" className="py-2.5 pr-4 text-ink-2">
                    {BAND_LABEL[t.band]}
                  </td>
                  <td data-label="Effort" className="py-2.5 pr-4 text-right text-ink">
                    {units(t.effortCu)}
                  </td>
                  <td data-label="Timeline" className="py-2.5 pr-4 text-right text-ink-2">
                    <span className="text-right">
                      {a.timeline ?? "No due date"}
                      {a.days_late ? <span className="block text-xs text-ink-3">{plural(a.days_late, "working day")} late</span> : null}
                    </span>
                  </td>
                  <td data-label="Rework" className="py-2.5 pr-4 text-right text-ink-2">
                    <span className="text-right">
                      {a.rework}
                      {a.rounds ? (
                        <span className="block text-xs text-ink-3">
                          {plural(a.rounds, "round")}, {a.expected_rounds} expected
                        </span>
                      ) : null}
                    </span>
                  </td>
                  <td data-label="Assessment" className="py-2.5 text-right text-ink">
                    <span className="text-right">
                      {a.score_display} <span className="text-sm text-ink-3">band {a.band_1_5}</span>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-ink-3">As of {formatDay(m.asOf)}</p>
    </section>
  );
}
