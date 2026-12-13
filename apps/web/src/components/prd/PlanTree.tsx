"use client";

import {
  closestCorners,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { IconAtRisk } from "@/components/ui/icons";
import { fieldClass, Textarea } from "@/components/ui/Input";
import { SIZE_POINTS, SIZES, type Size } from "@/server/prd/plan-schema";
import type { DraftEpic, DraftMilestone, DraftTask, ReviewDraft } from "@/server/prd/draft";
import { dec2 } from "@/server/prd/format";
import type { PrdSectionDTO } from "@/server/services/prd-import";
import { ConfidenceText, sectionLabel } from "./Excerpt";

const POINTS = [1, 2, 3, 5, 8, 13];
const NONE = "_";
const containerId = (m: string, e: string | null) => `c:${m}::${e ?? NONE}`;
const parseContainer = (id: string) => {
  const [m, e] = id.slice(2).split("::");
  return { milestoneKey: m, epicKey: e === NONE ? null : e };
};

export function isFlagged(t: DraftTask): boolean {
  return t.needsReview || (t.confidence !== null && t.confidence < 0.6);
}

interface TreeProps {
  draft: ReviewDraft;
  sections: PrdSectionDTO[];
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  onTask: (key: string, patch: Partial<DraftTask>) => void;
  onAccept: (keys: string[], accepted: boolean) => void;
  onMilestone: (key: string, patch: Partial<DraftMilestone>) => void;
  onTasks: (tasks: DraftTask[]) => void;
  /** Rendered under the selected task on small screens (the excerpt). */
  renderInlineExcerpt: (task: DraftTask) => ReactNode;
}

/** Milestones -> epics -> tasks, with checkboxes, inline editing and keyboard-accessible drag and drop. */
export function PlanTree({ draft, sections, selectedKey, onSelect, onTask, onAccept, onMilestone, onTasks, renderInlineExcerpt }: TreeProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const dndId = useId();
  const [dragging, setDragging] = useState<string | null>(null);
  const tasks = draft.tasks;
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const titleOf = (id: string | number) => byKey.get(String(id))?.title ?? "task";

  const containerOf = (id: string): string | null => {
    if (id.startsWith("c:")) return id;
    const t = byKey.get(id);
    return t ? containerId(t.milestoneKey, t.epicKey) : null;
  };

  function onDragStart(e: DragStartEvent) {
    setDragging(String(e.active.id));
  }

  function onDragOver(e: DragOverEvent) {
    const activeId = String(e.active.id);
    const overId = e.over ? String(e.over.id) : null;
    if (!overId) return;
    const from = containerOf(activeId);
    const to = containerOf(overId);
    if (!from || !to || from === to) return;
    // Move into the other container, before the item hovered (or at its end).
    const target = parseContainer(to);
    const current = byKey.get(activeId);
    if (!current) return;
    const moving = { ...current, ...target };
    const rest = tasks.filter((t) => t.key !== activeId);
    let at: number;
    if (overId.startsWith("c:")) {
      const lastIn = rest.map((t, i) => (containerId(t.milestoneKey, t.epicKey) === to ? i : -1)).filter((i) => i >= 0).pop();
      const lastInMs = rest.map((t, i) => (t.milestoneKey === target.milestoneKey ? i : -1)).filter((i) => i >= 0).pop();
      at = (lastIn ?? lastInMs ?? rest.length - 1) + 1;
    } else at = rest.findIndex((t) => t.key === overId);
    rest.splice(Math.max(0, at), 0, moving);
    onTasks(rest);
  }

  function onDragEnd(e: DragEndEvent) {
    setDragging(null);
    const activeId = String(e.active.id);
    const overId = e.over ? String(e.over.id) : null;
    if (!overId || overId === activeId || overId.startsWith("c:")) return;
    const from = tasks.findIndex((t) => t.key === activeId);
    const to = tasks.findIndex((t) => t.key === overId);
    if (from < 0 || to < 0) return;
    const next = [...tasks];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onTasks(next);
  }

  return (
    <DndContext
      id={dndId}
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDragging(null)}
      accessibility={{
        screenReaderInstructions: {
          draggable: "To move a task, press space or enter. Use the arrow keys to move it within or between milestones, then press space or enter to drop it, or escape to cancel.",
        },
        announcements: {
          onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}.`,
          onDragOver: ({ active, over }) => (over ? `${titleOf(active.id)} is over ${over.id.toString().startsWith("c:") ? "an empty group" : titleOf(over.id)}.` : `${titleOf(active.id)} is not over a list.`),
          onDragEnd: ({ active }) => `Dropped ${titleOf(active.id)}.`,
          onDragCancel: ({ active }) => `Cancelled. ${titleOf(active.id)} is back where it was.`,
        },
      }}
    >
      <div className="flex flex-col" data-testid="plan-tree">
        {draft.milestones.map((m) => {
          const mTasks = tasks.filter((t) => t.milestoneKey === m.key);
          const epics = draft.epics.filter((e) => e.milestoneKey === m.key && mTasks.some((t) => t.epicKey === e.key));
          const loose = mTasks.filter((t) => t.epicKey === null || !draft.epics.some((e) => e.key === t.epicKey));
          // An epic named like its milestone (the rule parser's usual output) adds nothing as a heading.
          const sameAsMilestone = (e: DraftEpic) => e.title.trim().toLowerCase() === m.title.trim().toLowerCase();
          if (mTasks.length === 0 && !dragging) return <EmptyMilestone key={m.key} m={m} />;
          return (
            <section key={m.key} aria-label={`Milestone ${m.title}`} className="pt-6 first:pt-0" data-testid="milestone">
              <MilestoneHeader m={m} tasks={mTasks} onAccept={onAccept} onMilestone={onMilestone} />
              {epics.map((e) => (
                <Group
                  key={e.key}
                  id={containerId(m.key, e.key)}
                  title={sameAsMilestone(e) ? null : e.title}
                  tasks={mTasks.filter((t) => t.epicKey === e.key)}
                  {...{ sections, selectedKey, onSelect, onTask, onAccept, renderInlineExcerpt }}
                  dragging={dragging !== null}
                  epic={e}
                />
              ))}
              {loose.length > 0 || dragging ? (
                <Group
                  id={containerId(m.key, null)}
                  title={epics.length > 0 && loose.length > 0 ? "Other tasks" : null}
                  tasks={loose}
                  {...{ sections, selectedKey, onSelect, onTask, onAccept, renderInlineExcerpt }}
                  dragging={dragging !== null}
                  epic={null}
                />
              ) : null}
            </section>
          );
        })}
      </div>
    </DndContext>
  );
}

function EmptyMilestone({ m }: { m: DraftMilestone }) {
  return (
    <section aria-label={`Milestone ${m.title}`} className="pt-6 first:pt-0">
      <div className="flex items-baseline justify-between gap-3 border-b border-line pb-2">
        <h3 className="text-md font-medium text-ink-3">{m.title}</h3>
        <span className="text-sm text-ink-3">No tasks. Drag one here, or it is left out.</span>
      </div>
    </section>
  );
}

function MilestoneHeader({ m, tasks, onAccept, onMilestone }: { m: DraftMilestone; tasks: DraftTask[]; onAccept: TreeProps["onAccept"]; onMilestone: TreeProps["onMilestone"] }) {
  const ref = useRef<HTMLInputElement>(null);
  const accepted = tasks.filter((t) => t.accepted).length;
  const all = accepted === tasks.length && tasks.length > 0;
  const some = accepted > 0 && !all;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = some;
  }, [some]);
  return (
    <div className="flex items-center gap-2 border-b border-line-strong pb-2">
      <span className="w-6 shrink-0" aria-hidden />
      <input
        ref={ref}
        type="checkbox"
        checked={all}
        onChange={() => onAccept(tasks.map((t) => t.key), !all)}
        aria-label={`Accept every task in ${m.title}`}
        className="size-4 shrink-0 accent-current"
      />
      <input
        value={m.title}
        onChange={(e) => onMilestone(m.key, { title: e.target.value })}
        aria-label="Milestone name"
        maxLength={200}
        className="min-w-0 flex-1 border-0 border-b border-transparent bg-transparent py-0.5 text-md font-medium hover:border-line focus:border-ink focus:outline-none focus-visible:outline-none"
      />
      {m.dueDate ? <span className="text-sm text-ink-2 tabular-nums">due {m.dueDate}</span> : null}
      <span className="shrink-0 text-sm text-ink-3 tabular-nums">
        {accepted} of {tasks.length}
      </span>
    </div>
  );
}

interface GroupProps {
  id: string;
  title: string | null;
  epic: DraftEpic | null;
  tasks: DraftTask[];
  dragging: boolean;
  sections: PrdSectionDTO[];
  selectedKey: string | null;
  onSelect: TreeProps["onSelect"];
  onTask: TreeProps["onTask"];
  onAccept: TreeProps["onAccept"];
  renderInlineExcerpt: TreeProps["renderInlineExcerpt"];
}

function Group({ id, title, tasks, dragging, ...rest }: GroupProps) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div className="flex flex-col">
      {title ? <h4 className="pt-3 pb-1 pl-8 text-sm font-medium text-ink-2">{title}</h4> : null}
      <SortableContext id={id} items={tasks.map((t) => t.key)} strategy={verticalListSortingStrategy}>
        <ul ref={setNodeRef} className={`flex flex-col ${tasks.length === 0 ? "min-h-9" : ""} ${isOver && tasks.length === 0 ? "border-b border-ink" : ""}`}>
          {tasks.length === 0 && dragging ? <li className="py-2 pl-14 text-sm text-ink-3">Move here</li> : null}
          {tasks.map((t) => (
            <TaskRow key={t.key} task={t} {...rest} />
          ))}
        </ul>
      </SortableContext>
    </div>
  );
}

function TaskRow({
  task,
  sections,
  selectedKey,
  onSelect,
  onTask,
  onAccept,
  renderInlineExcerpt,
}: { task: DraftTask } & Omit<GroupProps, "id" | "title" | "tasks" | "dragging" | "epic">) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: task.key });
  const selected = selectedKey === task.key;
  const flagged = isFlagged(task);
  const section = sections.find((s) => s.stableId === task.sectionId);
  const meta: ReactNode[] = [];
  if (section) meta.push(<span key="s" className="truncate">{sectionLabel(section)}</span>);
  else if (task.origin === "user") meta.push(<span key="s">Not in the PRD</span>);
  if (task.size) meta.push(<span key="z">{task.size}</span>);
  if (task.points !== null) meta.push(<span key="p" className="tabular-nums">{task.points} pts</span>);
  if (task.origin === "prd")
    meta.push(
      <span key="c">
        confidence <ConfidenceText value={task.confidence} />
      </span>,
    );
  else meta.push(<span key="o">your list{task.match ? <> · match <span className="tabular-nums">{dec2(task.match.score)}</span></> : null}</span>);

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`relative border-b border-line ${isDragging ? "z-10 opacity-60" : ""}`}
      data-testid="task-row"
      data-key={task.key}
      data-accepted={task.accepted}
    >
      <div className={`flex items-start gap-2 border-l-2 py-2 pr-1 ${selected ? "border-ink" : "border-transparent"}`}>
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Move ${task.title}`}
          className="mt-0.5 flex h-6 w-6 shrink-0 cursor-grab touch-none items-center justify-center text-ink-3 hover:text-ink active:cursor-grabbing"
        >
          <svg width="10" height="14" viewBox="0 0 10 14" aria-hidden fill="currentColor">
            {[2, 7, 12].flatMap((y) => [<circle key={`a${y}`} cx="2.5" cy={y} r="1.2" />, <circle key={`b${y}`} cx="7.5" cy={y} r="1.2" />])}
          </svg>
        </button>
        <input
          type="checkbox"
          checked={task.accepted}
          onChange={(e) => onAccept([task.key], e.target.checked)}
          aria-label={`Accept ${task.title}`}
          className="mt-1.5 size-4 shrink-0 accent-current"
        />
        <div className="min-w-0 flex-1">
          <input
            value={task.title}
            onChange={(e) => onTask(task.key, { title: e.target.value })}
            onFocus={() => onSelect(task.key)}
            aria-label="Task title"
            maxLength={300}
            className={`w-full border-0 border-b border-transparent bg-transparent py-0.5 text-base hover:border-line focus:border-ink focus:outline-none focus-visible:outline-none ${task.accepted ? "text-ink" : "text-ink-3 line-through decoration-1"}`}
          />
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-ink-3 [&>*+*]:before:mr-2 [&>*+*]:before:content-['·']">{meta}</div>
          {flagged || task.duplicateOf ? (
            <p className="mt-0.5 flex items-center gap-1 text-xs text-at-risk-ink">
              <IconAtRisk size={13} aria-hidden />
              {task.duplicateOf ? `Possible duplicate of “${task.duplicateOf.title}”` : "Check this"}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => onSelect(selected ? null : task.key)}
          aria-expanded={selected}
          aria-label={selected ? `Hide details of ${task.title}` : `Show details of ${task.title}`}
          className="mt-0.5 shrink-0 px-1 text-sm text-ink-2 hover:text-ink"
        >
          {selected ? "Hide" : "Details"}
        </button>
      </div>
      {selected ? <TaskDetails task={task} onTask={onTask} inlineExcerpt={renderInlineExcerpt(task)} /> : null}
    </li>
  );
}

function TaskDetails({ task, onTask, inlineExcerpt }: { task: DraftTask; onTask: TreeProps["onTask"]; inlineExcerpt: ReactNode }) {
  const [criteria, setCriteria] = useState(task.acceptanceCriteria.join("\n"));
  const field = `${fieldClass} border-line-input h-8 px-2 text-sm`;
  return (
    <div className="flex flex-col gap-3 pb-4 pl-14 pr-1" data-testid="task-details">
      {task.description && task.description !== task.title ? <p className="text-sm text-ink-2">{task.description}</p> : null}
      <div className="grid grid-cols-2 gap-3 min-[640px]:grid-cols-4">
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          Size
          <select
            value={task.size ?? ""}
            onChange={(e) => {
              const size = (e.target.value || null) as Size | null;
              onTask(task.key, { size, points: task.points ?? (size ? SIZE_POINTS[size] : null) });
            }}
            className={field}
          >
            <option value="">None</option>
            {SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          Points
          <select value={task.points ?? ""} onChange={(e) => onTask(task.key, { points: e.target.value === "" ? null : Number(e.target.value) })} className={field}>
            <option value="">None</option>
            {[...new Set([...POINTS, ...(task.points !== null ? [task.points] : [])])].sort((a, b) => a - b).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          Start
          <input type="date" value={task.startDate ?? ""} onChange={(e) => onTask(task.key, { startDate: e.target.value || null })} className={field} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          Due
          <input type="date" value={task.dueDate ?? ""} onChange={(e) => onTask(task.key, { dueDate: e.target.value || null })} className={field} />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-xs text-ink-2">
        Acceptance criteria, one per line
        <Textarea
          rows={3}
          value={criteria}
          onChange={(e) => {
            setCriteria(e.target.value);
            onTask(task.key, { acceptanceCriteria: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 50) });
          }}
          placeholder="None in the PRD"
          className="text-sm"
        />
      </label>
      <div className="lg:hidden">{inlineExcerpt}</div>
    </div>
  );
}
