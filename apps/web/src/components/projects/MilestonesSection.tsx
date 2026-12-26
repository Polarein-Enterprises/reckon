"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { IconAtRisk, IconBlocked, IconCheck } from "@/components/ui/icons";
import { Progress } from "@/components/ui/Progress";
import { HowCalculated } from "@/components/ui/Popover";
import { useToast } from "@/components/ui/Toast";
import { createMilestone } from "@/server/actions/milestones";
import type { MilestoneViewDTO, ProjectViewDTO } from "@/server/services/project-view";
import { daysBetween, formatDay } from "./format";
import { forecastWords } from "./forecast-words";

/**
 * Milestones as timeline rows (DESIGN.md §12): progress (same points and credit as the dial),
 * planned (baseline) against current due date on one shared time axis, and blockers. Milestones
 * are not forecast individually, and the section says so instead of inventing a date.
 */
export function MilestonesSection({
  projectId,
  milestones,
  view,
  canEdit,
}: {
  projectId: string;
  milestones: readonly MilestoneViewDTO[];
  view: ProjectViewDTO;
  canEdit: boolean;
}) {
  const h = view.header;
  const f = forecastWords(h.forecast);
  const start = h.project.startDate ?? (view.burnUp.points.length ? view.burnUp.points[0].date : h.asOf);
  const ends = [h.asOf, h.project.targetDate, h.plannedFinish, ...milestones.flatMap((m) => [m.dueDate, m.baselineDueDate])].filter((d): d is string => !!d);
  const end = ends.reduce((a, b) => (b > a ? b : a), start);
  const span = Math.max(1, daysBetween(start, end));
  const pos = (d: string) => `${Math.round(Math.min(100, Math.max(0, (daysBetween(start, d) / span) * 100)) * 100) / 100}%`;
  return (
    <div className="flex flex-col gap-6">
      {milestones.length === 0 ? (
        <EmptyState compact title="No milestones yet" />
      ) : (
        <>
          <p className="num flex flex-wrap items-center gap-x-1 text-xs text-ink-3">
            Milestone dates: 17 chances in 20
            {milestones[0]?.forecastNote ? <HowCalculated triggerLabel="How are milestone forecasts worked out?" title="Milestone forecasts" formula={milestones[0].forecastNote} /> : null}
            {f.value ? (
              <span className="ml-3">
                Project {f.lead.toLowerCase()} <span className="forecast text-ink-2">{f.value}</span>
              </span>
            ) : null}
          </p>
          <div>
            <div aria-hidden className="hidden grid-cols-[minmax(0,1.3fr)_minmax(0,0.7fr)_minmax(0,2fr)] gap-x-6 border-b border-line pb-2 text-sm text-ink-3 min-[768px]:grid">
              <span>Milestone</span>
              <span>Due</span>
              <span className="flex justify-between">
                <span className="num">{formatDay(start)}</span>
                <span className="num">{formatDay(end)}</span>
              </span>
            </div>
            <ol className="flex flex-col" aria-label="Milestones">
              {milestones.map((m, i) => {
                const from = i === 0 ? start : (milestones[i - 1]?.baselineDueDate ?? milestones[i - 1]?.dueDate ?? start);
                const planned = m.baselineDueDate ?? m.dueDate;
                const moved = m.baselineDueDate && m.dueDate && m.baselineDueDate !== m.dueDate;
                const done = m.items > 0 && m.doneItems === m.items;
                return (
                  <li key={m.id} className="grid grid-cols-1 gap-x-6 gap-y-2 border-b border-line py-4 min-[768px]:grid-cols-[minmax(0,1.3fr)_minmax(0,0.7fr)_minmax(0,2fr)] min-[768px]:items-center" data-testid="milestone-row">
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <p className="flex items-center gap-2 text-base font-medium text-ink">
                        {done ? <IconCheck size={15} className="shrink-0 text-on-track-ink" aria-label="Done" /> : null}
                        <span className="min-w-0 break-words">{m.name}</span>
                      </p>
                      <Progress value={m.progress.bp ?? 0} max={10000} size="sm" health={done ? "on-track" : m.overdue ? "off-track" : undefined} label={`${m.doneItems} of ${m.items} tasks`} valueText={m.progress.text} />
                    </div>
                    <div className="num flex flex-col text-sm">
                      <span className={m.overdue ? "text-off-track-ink" : "text-ink"}>
                        {m.dueDate ? `Due ${formatDay(m.dueDate)}` : "No due date"}
                        {m.overdue ? " (passed)" : ""}
                      </span>
                      {moved ? <span className="text-ink-3">Planned {formatDay(m.baselineDueDate)}</span> : planned ? <span className="text-ink-3">As planned</span> : null}
                    </div>
                    <svg aria-hidden className="hidden h-6 w-full overflow-visible min-[768px]:block">
                      {planned ? (
                        <g stroke="var(--ink-3)" strokeWidth={1}>
                          <line x1={pos(from)} x2={pos(planned)} y1={12} y2={12} />
                          <line x1={pos(from)} x2={pos(from)} y1={8} y2={16} />
                          <line x1={pos(planned)} x2={pos(planned)} y1={8} y2={16} />
                        </g>
                      ) : null}
                      {moved && m.dueDate ? (
                        <svg x={pos(m.dueDate)} y={12} overflow="visible">
                          <rect x={-3.5} y={-3.5} width={7} height={7} transform="rotate(45)" fill="var(--canvas)" stroke="var(--ink)" strokeWidth={1} />
                        </svg>
                      ) : null}
                      <line x1={pos(h.asOf)} x2={pos(h.asOf)} y1={0} y2={24} stroke="var(--line-strong)" strokeWidth={1} />
                    </svg>
                    {m.blockers.length ? (
                      <ul className="flex flex-col gap-1 min-[768px]:col-span-3">
                        {m.blockers.map((b) => (
                          <li key={b.taskId} className="flex items-start gap-2 text-sm text-ink-2">
                            <IconBlocked size={14} className="mt-0.5 shrink-0 text-off-track-ink" aria-label="Blocked" />
                            <span>
                              <span className="text-ink">{b.title}</span>: {b.reason}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            <p className="flex flex-wrap gap-x-5 gap-y-1 pt-3 text-xs text-ink-3">
              <span className="inline-flex items-center gap-1.5">
                <svg aria-hidden width="20" height="8"><g stroke="var(--ink-3)"><line x1="0.5" x2="19.5" y1="4" y2="4" /><line x1="0.5" x2="0.5" y1="0" y2="8" /><line x1="19.5" x2="19.5" y1="0" y2="8" /></g></svg>
                Planned span
              </span>
              <span className="inline-flex items-center gap-1.5">
                <svg aria-hidden width="10" height="10"><rect x="1.5" y="1.5" width="7" height="7" transform="rotate(45 5 5)" fill="none" stroke="var(--ink)" /></svg>
                Moved due date
              </span>
              <span className="inline-flex items-center gap-1.5">
                <svg aria-hidden width="2" height="12"><line x1="1" x2="1" y1="0" y2="12" stroke="var(--line-strong)" /></svg>
                Today, {formatDay(h.asOf)}
              </span>
            </p>
          </div>
        </>
      )}
      {canEdit ? <AddMilestone projectId={projectId} /> : null}
    </div>
  );
}

function AddMilestone({ projectId }: { projectId: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  const toast = useToast();
  return (
    <form
      ref={form}
      aria-label="Add a milestone"
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const name = String(f.get("name") ?? "").trim();
        const due = String(f.get("dueDate") ?? "").trim();
        if (!name) return setError("Give the milestone a name.");
        start(async () => {
          const r = await createMilestone({ projectId, name, dueDate: due || null }).catch(() => null);
          if (!r?.ok) return setError(r ? r.error.message : "The server didn’t answer. Nothing was saved.");
          setError(null);
          form.current?.reset();
          toast.show({ message: `Milestone ${name} added` });
        });
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-48 flex-1 flex-col gap-1.5 text-sm font-medium text-ink">
          New milestone
          <Input name="name" maxLength={200} placeholder="Payments live" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
          Due date
          <Input name="dueDate" type="date" className="num w-44!" />
        </label>
        <Button type="submit" variant="secondary" disabled={pending}>
          Add milestone
        </Button>
      </div>
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-sm text-off-track-ink">
          <IconAtRisk size={15} className="mt-px shrink-0" />
          {error}
        </p>
      ) : null}
    </form>
  );
}
