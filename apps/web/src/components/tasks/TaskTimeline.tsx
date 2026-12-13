"use client";

import { scaleTime } from "d3-scale";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/ui/EmptyState";
import { cx } from "@/components/ui/cx";
import { formatDay, monthLabel, parseDay, plural, toIso, todayIso } from "@/components/projects/format";
import { isOverdue, sortTasks, STATUS_LABEL, type MilestoneDTO, type TaskDTO } from "./model";

const ROW = 32;
const AXIS = 56;
const LABEL_W = 240;
const LABEL_W_NARROW = 128;
/** Date labels are about 50px wide; closer ticks are dropped so labels never touch. */
const MIN_TICK_GAP = 72;
const DAY = 86_400_000;

interface Span {
  task: TaskDTO;
  start: string | null;
  end: string;
}

/**
 * Gantt-like rows on a true time scale: a 4 px line from start to due date per task, a hollow
 * diamond for tasks with only a due date, milestones as ticks on the axis, and a today marker.
 * No fills apart from the strokes; colour only says open (series 1) or finished (ink 3).
 */
export function TaskTimeline({
  tasks,
  milestones,
  projectStart,
  projectTarget,
}: {
  tasks: TaskDTO[];
  milestones: readonly MilestoneDTO[];
  projectStart: string | null;
  projectTarget: string | null;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const today = todayIso();
  const { spans, undated } = useMemo(() => {
    const spans: Span[] = [];
    const undated: TaskDTO[] = [];
    for (const t of sortTasks(tasks)) {
      const end = t.dueDate ?? null;
      const start = t.startDate ?? null;
      if (end) spans.push({ task: t, start: start && start <= end ? start : null, end });
      else if (start) spans.push({ task: t, start, end: start });
      else undated.push(t);
    }
    spans.sort((a, b) => (a.start ?? a.end).localeCompare(b.start ?? b.end) || a.end.localeCompare(b.end));
    return { spans, undated };
  }, [tasks]);

  const domain = useMemo(() => {
    const dates = [today, ...spans.flatMap((s) => [s.start ?? s.end, s.end]), ...milestones.flatMap((m) => (m.dueDate ? [m.dueDate] : []))];
    if (projectStart) dates.push(projectStart);
    if (projectTarget) dates.push(projectTarget);
    const sorted = dates.sort();
    const lo = parseDay(sorted[0]);
    const hi = parseDay(sorted[sorted.length - 1]);
    // Pad by two days each side so end markers never sit on the edge.
    return [new Date(lo.getTime() - 2 * DAY), new Date(hi.getTime() + 2 * DAY)] as const;
  }, [spans, milestones, projectStart, projectTarget, today]);

  if (spans.length === 0) {
    return (
      <EmptyState compact title={`No dated tasks${undated.length ? ` (${plural(undated.length, "task")} undated)` : ""}`} />
    );
  }

  const days = Math.max(1, Math.round((domain[1].getTime() - domain[0].getTime()) / DAY));
  // Phones keep a narrower label column so the plot gets the room; the plot scrolls sideways when long.
  const labelW = width < 600 ? LABEL_W_NARROW : LABEL_W;
  const plotW = Math.max(width - labelW, days * 8, 320);
  const x = scaleTime().domain(domain).range([0, plotW]);
  const ticks: Date[] = [];
  for (const d of x.ticks(Math.max(2, Math.floor(plotW / 100)))) {
    const prev = ticks[ticks.length - 1];
    if (!prev || x(d) - x(prev) >= MIN_TICK_GAP) ticks.push(d);
  }
  const height = AXIS + spans.length * ROW;
  const todayX = x(parseDay(today));
  const yearOf = yearSuffix(ticks);

  return (
    <div className="flex flex-col gap-3" data-testid="task-timeline">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink-2">
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="flex items-center gap-1.5">
            <svg width="18" height="6" aria-hidden>
              <line x1="0" x2="18" y1="3" y2="3" stroke="var(--series-1)" strokeWidth="4" />
            </svg>
            Open, start to due date
          </span>
          <span className="flex items-center gap-1.5">
            <svg width="18" height="6" aria-hidden>
              <line x1="0" x2="18" y1="3" y2="3" stroke="var(--ink-3)" strokeWidth="4" />
            </svg>
            Done
          </span>
          <span className="flex items-center gap-1.5">
            <svg width="12" height="12" aria-hidden>
              <path d="M6 1.5L10.5 6 6 10.5 1.5 6Z" fill="none" stroke="var(--ink-2)" strokeWidth="1.25" />
            </svg>
            Due date only
          </span>
        </span>
        <span className="text-xs text-ink-3">Days are calendar days. As of {formatDay(today)}</span>
      </div>
      {/* Focusable so keyboard users can scroll it sideways (WCAG 2.1.1). */}
      <div ref={wrap} className="flex w-full overflow-x-auto" tabIndex={0} role="region" aria-label="Timeline (scrolls sideways)">
        <ul className="sticky left-0 z-10 shrink-0 bg-canvas" style={{ width: labelW, paddingTop: AXIS }} aria-label="Tasks on the timeline">
          {spans.map((s) => (
            <li key={s.task.id} className="flex items-center border-b border-line pr-3 text-sm" style={{ height: ROW }}>
              <span className={cx("truncate", s.task.status === "done" || s.task.status === "cancelled" ? "text-ink-3" : "text-ink")} title={s.task.title}>
                {s.task.title}
              </span>
            </li>
          ))}
        </ul>
        <svg width={plotW} height={height} className="shrink-0" role="img" aria-label={`Timeline of ${plural(spans.length, "dated task")} from ${formatDay(toIso(domain[0]))} to ${formatDay(toIso(domain[1]))}`}>
          {/* axis */}
          <line x1={0} x2={plotW} y1={AXIS - 0.5} y2={AXIS - 0.5} stroke="var(--line)" />
          {ticks.map((d, i) => {
            const px = x(d);
            // Edge labels hang inwards so they are never clipped.
            const anchor = px < 44 ? "start" : px > plotW - 44 ? "end" : "middle";
            return (
              <g key={d.getTime()} transform={`translate(${Math.round(px) + 0.5},0)`}>
                <line y1={AXIS - 5} y2={AXIS} stroke="var(--line-strong)" />
                <text y={AXIS - 9} textAnchor={anchor} className="num fill-ink-2 text-xs">
                  {d.getDate()} {monthLabel(d)}
                  {yearOf(i)}
                </text>
              </g>
            );
          })}
          {milestones.map((m) =>
            m.dueDate ? (
              <g key={m.id} transform={`translate(${Math.round(x(parseDay(m.dueDate))) + 0.5},0)`}>
                <line y1={12} y2={height} stroke="var(--ink-3)" strokeDasharray="2 3" />
                <path d={`M0 4 L4 8 L0 12 L-4 8 Z`} fill="none" stroke="var(--ink-2)" strokeWidth={1.25} />
                <text x={7} y={12} className="fill-ink-2 text-xs">
                  {m.name}
                </text>
              </g>
            ) : null,
          )}
          {spans.map((s, i) => {
            const y = AXIS + i * ROW + ROW / 2;
            const done = s.task.status === "done" || s.task.status === "cancelled";
            const colour = done ? "var(--ink-3)" : "var(--series-1)";
            const x2 = x(new Date(parseDay(s.end).getTime() + DAY));
            const label = `${s.task.title}: ${STATUS_LABEL[s.task.status]}${s.start ? `, ${formatDay(s.start)} to ${formatDay(s.end)}` : `, due ${formatDay(s.end)}`}${isOverdue(s.task) ? ", overdue" : ""}`;
            return (
              <g key={s.task.id}>
                <line x1={0} x2={plotW} y1={AXIS + (i + 1) * ROW - 0.5} y2={AXIS + (i + 1) * ROW - 0.5} stroke="var(--line)" />
                {s.start ? (
                  <line x1={x(parseDay(s.start))} x2={x2} y1={y} y2={y} stroke={colour} strokeWidth={4}>
                    <title>{label}</title>
                  </line>
                ) : (
                  <path d={`M${x2} ${y - 5} L${x2 + 5} ${y} L${x2} ${y + 5} L${x2 - 5} ${y} Z`} fill="none" stroke={done ? "var(--ink-3)" : "var(--ink-2)"} strokeWidth={1.25}>
                    <title>{label}</title>
                  </path>
                )}
              </g>
            );
          })}
          {/* today */}
          <line x1={Math.round(todayX) + 0.5} x2={Math.round(todayX) + 0.5} y1={AXIS - 24} y2={height} stroke="var(--ink)" />
          <text x={Math.round(todayX) + 4} y={AXIS - 26} className="fill-ink text-xs font-medium">
            Today
          </text>
        </svg>
      </div>
      {undated.length ? <p className="text-sm text-ink-3">{plural(undated.length, "task")} without dates not shown.</p> : null}
    </div>
  );
}

/** When the scale crosses a year, the first tick of each new year carries the year. */
function yearSuffix(ticks: readonly Date[]) {
  const first = ticks[0];
  const multi = !!first && ticks.some((d) => d.getFullYear() !== first.getFullYear());
  return (i: number) => {
    const d = ticks[i];
    const prev = ticks[i - 1];
    if (!multi || !d || !prev || d.getFullYear() === prev.getFullYear()) return "";
    return ` ${d.getFullYear()}`;
  };
}
