"use client";

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { animate } from "motion/react";
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AvatarStack } from "@/components/ui/Avatar";
import { IconBlocked } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { useMotionTokens } from "@/lib/motion";
import { formatDay, formatPoints } from "@/components/projects/format";
import { STATUSES, STATUS_LABEL, isOverdue, isTemp, sortTasks, subtaskRatio, type TaskDTO, type TaskStatus } from "./model";
import { StatusGlyph } from "./StatusGlyph";
import { TaskKey } from "./TaskList";
import { springAsCss } from "./springCss";
import type { TaskStore } from "./useTaskStore";

type Columns = Record<TaskStatus, string[]>;
const COL = "col:";
const LIST_TRANSITION = springAsCss("list");

/** Where the card was released, so it can settle from there into its slot with springs.drop. */
interface DropFrom {
  id: string;
  left: number;
  top: number;
}
/** Returns the release point for this card once, then forgets it. */
const DropContext = createContext<(id: string) => DropFrom | null>(() => null);

function columnsOf(tasks: readonly TaskDTO[]): Columns {
  const cols = Object.fromEntries(STATUSES.map((s) => [s, [] as string[]])) as Columns;
  for (const t of sortTasks(tasks)) cols[t.status].push(t.id);
  return cols;
}

export function TaskBoard({ store, visible, onFocusTask, onOpenTask }: { store: TaskStore; visible: TaskDTO[]; onFocusTask: (t: TaskDTO) => void; onOpenTask?: (t: TaskDTO) => void }) {
  const byId = useMemo(() => new Map(store.tasks.map((t) => [t.id, t])), [store.tasks]);
  const base = useMemo(() => columnsOf(visible), [visible]);
  const [drag, setDrag] = useState<{ activeId: string; items: Columns; from: TaskStatus } | null>(null);
  const items = drag?.items ?? base;
  const dropFrom = useRef<DropFrom | null>(null);
  const takeDrop = useCallback((id: string) => {
    const from = dropFrom.current;
    if (from?.id !== id) return null;
    dropFrom.current = null;
    return from;
  }, []);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const containerOf = (id: UniqueIdentifier, cols: Columns): TaskStatus | undefined => {
    const s = String(id);
    if (s.startsWith(COL)) return s.slice(COL.length) as TaskStatus;
    return STATUSES.find((st) => cols[st].includes(s));
  };

  const title = (id: UniqueIdentifier) => byId.get(String(id))?.title ?? "Task";
  const colName = (id: UniqueIdentifier | undefined, cols: Columns) => {
    const c = id === undefined ? undefined : containerOf(id, cols);
    return c ? STATUS_LABEL[c] : "nowhere";
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${title(active.id)}. Use the arrow keys to move it, Space to drop, Escape to cancel.`,
    onDragOver: ({ active, over }) => `${title(active.id)} is over ${colName(over?.id, items)}.`,
    onDragEnd: ({ active, over }) => `${title(active.id)} dropped in ${colName(over?.id, items)}.`,
    onDragCancel: ({ active }) => `Moving ${title(active.id)} was cancelled.`,
  };

  function onDragStart(e: DragStartEvent) {
    const id = String(e.active.id);
    const from = containerOf(id, base);
    if (!from || isTemp(id)) return;
    setDrag({ activeId: id, items: structuredClone(base), from });
  }

  function onDragOver({ active, over }: DragOverEvent) {
    if (!drag || !over) return;
    const from = containerOf(active.id, drag.items);
    const to = containerOf(over.id, drag.items);
    if (!from || !to || from === to) return;
    setDrag((d) => {
      if (!d) return d;
      const fromList = d.items[from].filter((x) => x !== String(active.id));
      const toList = [...d.items[to]];
      const overIndex = String(over.id).startsWith(COL) ? toList.length : toList.indexOf(String(over.id));
      toList.splice(overIndex < 0 ? toList.length : overIndex, 0, String(active.id));
      return { ...d, items: { ...d.items, [from]: fromList, [to]: toList } };
    });
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!drag) return;
    const id = String(active.id);
    const task = byId.get(id);
    const to = over ? containerOf(over.id, drag.items) : undefined;
    if (!task || !to || !over) {
      setDrag(null);
      return;
    }
    let list = drag.items[to];
    const oldIndex = list.indexOf(id);
    const newIndex = String(over.id).startsWith(COL) ? list.length - 1 : list.indexOf(String(over.id));
    if (oldIndex >= 0 && newIndex >= 0 && oldIndex !== newIndex) list = arrayMove(list, oldIndex, newIndex);
    const r = active.rect.current.translated;
    if (r) dropFrom.current = { id, left: r.left, top: r.top };
    const sameOrder = to === drag.from && base[to].join() === list.join();
    if (!sameOrder) store.moveOnBoard(task, to, list.filter((x) => !isTemp(x)));
    setDrag(null);
  }

  const active = drag ? byId.get(drag.activeId) : undefined;

  return (
    <DropContext.Provider value={takeDrop}>
      <DndContext
        // A fixed id keeps dnd-kit's aria-describedby the same on the server and the client.
        id="task-board"
        sensors={sensors}
        collisionDetection={closestCorners}
        accessibility={{ announcements, screenReaderInstructions: { draggable: "To move a task, press Space, use the arrow keys to choose a column and a place, then press Space again." } }}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDrag(null)}
      >
        <div
          data-testid="task-board"
          className="-mx-4 flex snap-x snap-mandatory gap-5 overflow-x-auto px-4 pb-4 min-[768px]:mx-0 min-[768px]:snap-none min-[768px]:px-0"
        >
          {STATUSES.map((s) => (
            <Column key={s} status={s} ids={items[s]} byId={byId} store={store} activeId={drag?.activeId} onFocusTask={onFocusTask} onOpenTask={onOpenTask} />
          ))}
        </div>
        <DragOverlay dropAnimation={null}>
          {active ? (
            <div className="rounded-xs border border-line bg-canvas px-3 shadow-2">
              <CardBody task={active} all={store.tasks} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </DropContext.Provider>
  );
}

function Column({
  status,
  ids,
  byId,
  store,
  activeId,
  onFocusTask,
  onOpenTask,
}: {
  status: TaskStatus;
  ids: string[];
  byId: Map<string, TaskDTO>;
  store: TaskStore;
  activeId?: string;
  onFocusTask: (t: TaskDTO) => void;
  onOpenTask?: (t: TaskDTO) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${COL}${status}` });
  return (
    <section
      aria-label={`${STATUS_LABEL[status]}, ${ids.length} tasks`}
      data-column={status}
      className="flex w-[78vw] max-w-80 shrink-0 snap-start flex-col min-[768px]:w-auto min-[768px]:max-w-none min-[768px]:min-w-36 min-[768px]:flex-1 min-[768px]:basis-0"
    >
      <h3 className={cx("flex items-center gap-2 border-b pb-2 text-sm font-medium text-ink", isOver ? "border-ink" : "border-line")}>
        <StatusGlyph status={status} className="text-ink-2" />
        {STATUS_LABEL[status]}
        <span className="num font-normal text-ink-3">{ids.length}</span>
      </h3>
      <SortableContext id={status} items={ids} strategy={verticalListSortingStrategy}>
        <ul ref={setNodeRef} className="flex min-h-24 flex-col">
          {ids.map((id) => {
            const t = byId.get(id);
            return t ? <Card key={id} task={t} all={store.tasks} dimmed={id === activeId} onFocusTask={onFocusTask} onOpenTask={onOpenTask} /> : null;
          })}
          {ids.length === 0 ? <li className="py-3 text-sm text-ink-3">Drop a task here</li> : null}
        </ul>
      </SortableContext>
    </section>
  );
}

function Card({ task, all, dimmed, onFocusTask, onOpenTask }: { task: TaskDTO; all: readonly TaskDTO[]; dimmed: boolean; onFocusTask: (t: TaskDTO) => void; onOpenTask?: (t: TaskDTO) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
    id: task.id,
    disabled: isTemp(task.id),
    transition: { duration: LIST_TRANSITION.duration, easing: LIST_TRANSITION.easing },
  });
  const inner = useRef<HTMLDivElement>(null);
  const takeDrop = useContext(DropContext);
  const t = useMotionTokens();

  // The released card settles from where the pointer let go into its new slot (springs.drop).
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const from = takeDrop(task.id);
    if (!from) return;
    const r = el.getBoundingClientRect();
    const dx = from.left - r.left;
    const dy = from.top - r.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    if (t.reduced) {
      void animate(el, { opacity: [0.4, 1] }, t.fade.drop);
      return;
    }
    void animate(el, { x: [dx, 0], y: [dy, 0] }, t.move.drop);
  });

  return (
    // The list item stays a listitem; the draggable button (role, tabindex and the keyboard
    // sensor's listeners from dnd-kit) is the element inside it.
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cx("border-b border-line", dimmed && "opacity-30", isTemp(task.id) && "opacity-60")}
    >
      <div
        {...attributes}
        {...listeners}
        data-task-card
        data-task-id={task.id}
        aria-keyshortcuts={onOpenTask ? "O" : undefined}
        onFocus={(e) => {
          if (e.target === e.currentTarget) onFocusTask(task);
        }}
        // A click that is not a drag (the mouse sensor needs 4 px of travel) opens the detail.
        onClick={() => onOpenTask && !isTemp(task.id) && onOpenTask(task)}
        onKeyDown={(e) => {
          if ((e.key === "o" || e.key === "O") && onOpenTask && !isTemp(task.id)) {
            e.preventDefault();
            onOpenTask(task);
            return;
          }
          (listeners?.onKeyDown as ((ev: typeof e) => void) | undefined)?.(e);
        }}
        className="press touch-manipulation cursor-grab outline-offset-[-2px] select-none [--press-scale:0.99] active:cursor-grabbing"
      >
        <div ref={inner}>
          <CardBody task={task} all={all} />
        </div>
      </div>
    </li>
  );
}

function CardBody({ task, all }: { task: TaskDTO; all: readonly TaskDTO[] }) {
  const ratio = subtaskRatio(all, task.id);
  const parent = task.parentId ? all.find((x) => x.id === task.parentId) : undefined;
  const overdue = isOverdue(task);
  const pts = formatPoints(task.estimatePoints);
  const closed = task.status === "done" || task.status === "cancelled";
  return (
    <div className="flex flex-col gap-1.5 py-3">
      {task.key || parent ? (
        <span className="flex min-w-0 items-baseline gap-2 text-xs text-ink-3">
          <TaskKey task={task} />
          {parent ? <span className="truncate">In {parent.title}</span> : null}
        </span>
      ) : null}
      <span className={cx("text-base leading-snug", closed ? "text-ink-3" : "text-ink", task.status === "cancelled" && "line-through")}>
        {task.title}
        <span className="sr-only">, {STATUS_LABEL[task.status]}.</span>
      </span>
      {task.blockedReason && !closed ? (
        <span className="flex items-start gap-1 text-sm text-off-track-ink">
          <IconBlocked size={14} className="mt-0.5 shrink-0" />
          <span className="line-clamp-2">Blocked: {task.blockedReason}</span>
        </span>
      ) : null}
      {task.assignees.length || pts || task.size || task.dueDate || ratio ? (
        <span className="num flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
          {task.assignees.length ? <AvatarStack names={task.assignees.map((a) => a.displayName)} size="sm" max={3} /> : null}
          {pts ? <span>{pts} pts</span> : null}
          {task.size ? <span>{task.size}</span> : null}
          {ratio ? (
            <span aria-label={`${ratio.done} of ${ratio.total} subtasks done`}>
              {ratio.done}/{ratio.total}
            </span>
          ) : null}
          {task.dueDate ? <span className={overdue ? "text-off-track-ink" : undefined}>{overdue ? "Overdue, " : "Due "}{formatDay(task.dueDate)}</span> : null}
        </span>
      ) : null}
    </div>
  );
}
