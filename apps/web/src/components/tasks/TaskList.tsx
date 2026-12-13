"use client";

import { AnimatePresence, motion } from "motion/react";
import { memo, useContext, useRef, useState, type KeyboardEvent } from "react";
import { IconButton } from "@/components/ui/Button";
import { IconBlocked, IconFlag, IconMore, IconPlus } from "@/components/ui/icons";
import { OpenRequestsContext } from "@/components/requests/context";
import { AvatarStack } from "@/components/ui/Avatar";
import { cx } from "@/components/ui/cx";
import { formatDay, formatPoints } from "@/components/projects/format";
import { useMotionTokens } from "@/lib/motion";
import {
  STATUS_BY_KEY,
  STATUS_LABEL,
  isOverdue,
  isTemp,
  subtaskRatio,
  type GroupDefaults,
  type MilestoneDTO,
  type PersonDTO,
  type TaskDTO,
  type TaskGroup,
} from "./model";
import { AssigneePicker, BlockedEditor, DueEditor, PointsEditor, SizeMenu, StatusMenu, TaskContextMenu, TaskMenuButton } from "./TaskControls";
import { StatusGlyph } from "./StatusGlyph";
import type { TaskStore } from "./useTaskStore";

/*
 * One grid at every width, so columns line up row to row: status | title | people | points | due, plus size and the
 * menu from 768 px (on a phone they are in the context menu and the detail sheet). Blocked and request notes take a
 * second line inside the title cell; nothing wraps into the meta columns.
 */
const GRID =
  "grid grid-cols-[28px_minmax(0,1fr)_40px_28px_52px] items-center gap-x-2 min-[768px]:grid-cols-[28px_minmax(0,1fr)_72px_52px_40px_76px_28px]";

interface Shared {
  store: TaskStore;
  milestones: readonly MilestoneDTO[];
  people: readonly PersonDTO[];
  onFocusTask: (task: TaskDTO) => void;
  /** Opens the task detail sheet. */
  onOpenTask?: (task: TaskDTO) => void;
}

export function TaskList({
  groups,
  registerCreate,
  ...shared
}: Shared & {
  groups: TaskGroup[];
  /** The first group's create field registers itself so the `c` shortcut can focus it. */
  registerCreate: (el: HTMLInputElement | null) => void;
}) {
  const firstCreate = groups.findIndex((g) => g.defaults);
  return (
    <div className="flex flex-col gap-6" data-testid="task-list">
      <div aria-hidden className={cx(GRID, "sticky top-(--sticky-top) z-10 h-8 border-b border-line bg-canvas text-xs text-ink-3")}>
        <span />
        <span>Task</span>
        <span className="text-right min-[768px]:text-left">People</span>
        <span className="text-right">
          <span className="min-[768px]:hidden">Pts</span>
          <span className="max-[767px]:hidden">Points</span>
        </span>
        <span className="hidden text-center min-[768px]:block">Size</span>
        <span>Due</span>
        <span className="hidden min-[768px]:block" />
      </div>
      {groups.map((g, i) => (
        <Group key={g.key} group={g} registerCreate={i === firstCreate ? registerCreate : undefined} {...shared} />
      ))}
    </div>
  );
}

function Group({
  group,
  registerCreate,
  ...shared
}: Shared & {
  group: TaskGroup;
  registerCreate?: (el: HTMLInputElement | null) => void;
}) {
  const t = useMotionTokens();
  const blocked = group.key === "blocked";
  return (
    <section aria-label={group.label} data-group={group.key} className="flex flex-col">
      <h3 className="flex h-8 items-center gap-2 border-b border-line text-sm font-medium text-ink">
        {blocked ? <IconBlocked size={14} className="self-center text-off-track-ink" /> : null}
        {group.label}
        <span className="num font-normal text-ink-3">{group.count}</span>
        {group.detail ? <span className="num font-normal text-ink-3">{group.detail}</span> : null}
      </h3>
      <ul className="flex flex-col">
        <AnimatePresence initial={false}>
          {group.rows.map(({ task, subtasks }) => (
            <motion.li
              key={task.id}
              layout="position"
              initial={t.presets.enter.initial}
              animate={t.presets.enter.animate}
              exit={{ opacity: 0 }}
              transition={t.transition.list}
              className="flex flex-col"
            >
              <TaskRow task={task} {...shared} />
              {subtasks.length ? (
                <ul aria-label={`Subtasks of ${task.title}`} className="flex flex-col">
                  {subtasks.map((s) => (
                    <li key={s.id}>
                      <TaskRow task={s} sub {...shared} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
      {group.defaults ? <InlineCreate groupLabel={group.label} defaults={group.defaults} store={shared.store} register={registerCreate} /> : null}
      {blocked ? null : group.rows.length === 0 && !group.defaults ? <p className="py-3 text-sm text-ink-3">No tasks</p> : null}
    </section>
  );
}

function focusSibling(from: HTMLElement, dir: 1 | -1) {
  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-task-row]"));
  const i = rows.indexOf(from);
  rows[i + dir]?.focus();
}

/** Memoised: moving focus between rows (j/k, arrows) re-renders the section, not every row. */
export const TaskRow = memo(function TaskRow({ task, sub = false, store, milestones, people, onFocusTask, onOpenTask }: Shared & { task: TaskDTO; sub?: boolean }) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [blockedOpen, setBlockedOpen] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const temp = isTemp(task.id);
  const overdue = isOverdue(task);
  const ratio = subtaskRatio(store.tasks, task.id);
  const closed = task.status === "done" || task.status === "cancelled";

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
    const status = STATUS_BY_KEY[e.key];
    if (status) {
      e.preventDefault();
      store.setStatus(task, status);
    } else if ((e.key === "o" || e.key === "O") && onOpenTask && !temp) {
      e.preventDefault();
      onOpenTask(task);
    } else if (e.key === "Enter") {
      e.preventDefault();
      setEditingTitle(true);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      focusSibling(e.currentTarget, 1);
      store.remove(task);
    } else if (e.key === "ArrowDown" || e.key === "j") {
      e.preventDefault();
      focusSibling(e.currentTarget, 1);
    } else if (e.key === "ArrowUp" || e.key === "k") {
      e.preventDefault();
      focusSibling(e.currentTarget, -1);
    }
  }

  function commitTitle() {
    const v = titleRef.current?.value.trim() ?? "";
    setEditingTitle(false);
    if (!v || v === task.title) return;
    store.update(task, { title: v }, `Renamed to “${v}”`);
  }

  const menuProps = {
    task,
    store,
    milestones,
    people,
    onEditBlocked: () => setBlockedOpen(true),
    onAssign: () => setAssignOpen(true),
    onOpen: onOpenTask && !temp ? () => onOpenTask(task) : undefined,
  };
  const openRequests = useContext(OpenRequestsContext).get(task.id) ?? 0;

  if (!temp && !store.canEdit(task)) {
    return <ReadOnlyRow task={task} sub={sub} ratio={ratio} overdue={overdue} openRequests={openRequests} onFocusTask={onFocusTask} onOpenTask={onOpenTask} />;
  }

  return (
    <TaskContextMenu {...menuProps}>
      <div
        data-task-row
        // Dense row: its inline controls meet the 24 px minimum (WCAG 2.5.8), not 44 px; see REVIEW.md "Polish".
        data-tap-dense
        data-task-id={task.id}
        data-status={task.status}
        tabIndex={temp ? -1 : 0}
        aria-label={task.title}
        aria-keyshortcuts="1 2 3 4 5 6 O Enter Delete"
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          if (e.target === e.currentTarget) onFocusTask(task);
        }}
        className={cx(
          GRID,
          "press group/row relative min-h-11 border-b border-line py-1 outline-offset-[-2px] [--press-scale:0.99] hover:shadow-[inset_2px_0_0_var(--line-strong)] focus-visible:shadow-[inset_2px_0_0_var(--ink)] min-[768px]:min-h-10",
          sub && "pl-7",
          temp && "opacity-60",
        )}
      >
        <StatusMenu task={task} onChange={(s) => store.setStatus(task, s)} />
        <div className="flex min-w-0 flex-col">
          <div className="flex min-w-0 items-center gap-x-2.5">
          <TaskKey task={task} fixed onOpen={onOpenTask && !temp ? () => onOpenTask(task) : undefined} />
          {editingTitle ? (
            <input
              ref={titleRef}
              autoFocus
              defaultValue={task.title}
              aria-label="Task title"
              onBlur={commitTitle}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") commitTitle();
                if (e.key === "Escape") setEditingTitle(false);
              }}
              className="h-8 min-w-0 flex-1 rounded-sm border border-line-input bg-transparent px-2 text-base text-ink"
            />
          ) : (
            <button
              type="button"
              onClick={() => !temp && setEditingTitle(true)}
              className={cx(
                "min-h-6 min-w-0 max-w-full text-left text-base decoration-line-input underline-offset-4 hover:underline",
                closed ? "text-ink-3" : "text-ink",
                task.status === "cancelled" && "line-through",
              )}
              title="Rename"
            >
              {/* Truncate inside, so the button itself does not clip its touch area. */}
              <span className="block truncate">{task.title}</span>
            </button>
          )}
          {ratio ? (
            <span className="num text-sm text-ink-3" aria-label={`${ratio.done} of ${ratio.total} subtasks done`}>
              {ratio.done}/{ratio.total}
            </span>
          ) : null}
          </div>
          <div className="flex min-w-0 items-center gap-x-3 empty:hidden">
          {task.blockedReason && !closed ? (
            <BlockedEditor
              task={task}
              store={store}
              open={blockedOpen}
              onOpenChange={setBlockedOpen}
              trigger={
                <button type="button" className="inline-flex min-h-6 min-w-0 items-center gap-1 text-sm text-off-track-ink hover:underline">
                  <IconBlocked size={14} className="shrink-0" />
                  <span className="truncate">Blocked: {task.blockedReason}</span>
                </button>
              }
            />
          ) : (
            <BlockedEditor
              task={task}
              store={store}
              open={blockedOpen}
              onOpenChange={setBlockedOpen}
              anchorOnly
              trigger={<span aria-hidden className="block h-0 w-0" />}
            />
          )}
          {openRequests > 0 && !closed ? (
            <button
              type="button"
              onClick={() => onOpenTask?.(task)}
              className="inline-flex min-h-6 items-center gap-1 text-sm text-ink-2 hover:text-ink hover:underline hover:underline-offset-4"
            >
              <IconFlag size={14} className="shrink-0" />
              <span className="num">{openRequests}</span> open
              <span className="sr-only"> {openRequests === 1 ? "request" : "requests"}. Open details</span>
            </button>
          ) : null}
          </div>
        </div>
        <span className="flex items-center justify-end min-[768px]:justify-start">
          <AssigneePicker task={task} people={people} store={store} open={assignOpen} onOpenChange={setAssignOpen} />
        </span>
        <span className="flex justify-end">
          <PointsEditor task={task} store={store} />
        </span>
        <span className="hidden justify-center min-[768px]:flex">
          <SizeMenu task={task} store={store} />
        </span>
        <span className="flex min-w-0">
          <DueEditor task={task} store={store} overdue={overdue} />
        </span>
        <span className="hidden min-[768px]:flex">
          <TaskMenuButton {...menuProps} trigger={<IconButton size="sm" label="More actions" icon={<IconMore size={16} />} noTooltip disabled={temp} />} />
        </span>
      </div>
    </TaskContextMenu>
  );
});

/**
 * A task the viewer may not change (OWN1: not theirs and they don't lead the project): the same columns as text,
 * no menus or inline editors. The key and title open the detail sheet, which is read-only too.
 */
function ReadOnlyRow({
  task,
  sub,
  ratio,
  overdue,
  openRequests,
  onFocusTask,
  onOpenTask,
}: {
  task: TaskDTO;
  sub: boolean;
  ratio: ReturnType<typeof subtaskRatio>;
  overdue: boolean;
  openRequests: number;
  onFocusTask: (t: TaskDTO) => void;
  onOpenTask?: (t: TaskDTO) => void;
}) {
  const closed = task.status === "done" || task.status === "cancelled";
  const open = onOpenTask ? () => onOpenTask(task) : undefined;
  const names = task.assignees.map((a) => a.displayName);
  const due = task.dueDate ? <span className={cx("num", overdue ? "text-off-track-ink" : "text-ink-2")}>{formatDay(task.dueDate)}</span> : null;
  const points = formatPoints(task.estimatePoints);
  return (
    <div
      data-task-row
      data-tap-dense
      data-task-id={task.id}
      data-status={task.status}
      data-readonly
      tabIndex={0}
      aria-label={`${task.title}. You can view this task; only its creator, its assignees and project leads change it.`}
      aria-keyshortcuts="O"
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
        if ((e.key === "o" || e.key === "O" || e.key === "Enter") && open) {
          e.preventDefault();
          open();
        } else if (e.key === "ArrowDown" || e.key === "j") {
          e.preventDefault();
          focusSibling(e.currentTarget, 1);
        } else if (e.key === "ArrowUp" || e.key === "k") {
          e.preventDefault();
          focusSibling(e.currentTarget, -1);
        }
      }}
      onFocus={(e) => {
        if (e.target === e.currentTarget) onFocusTask(task);
      }}
      className={cx(GRID, "relative min-h-11 border-b border-line py-1.5 outline-offset-[-2px] focus-visible:shadow-[inset_2px_0_0_var(--ink)]", sub && "pl-7")}
    >
      <span
        className={cx("inline-flex size-7 items-center justify-center", closed ? "text-ink-3" : "text-ink-2")}
        role="img"
        aria-label={`Status: ${STATUS_LABEL[task.status]}`}
      >
        <StatusGlyph status={task.status} />
      </span>
      <div className="flex min-w-0 flex-col">
        <div className="flex min-w-0 items-center gap-x-2.5">
        <TaskKey task={task} fixed onOpen={open} />
        <button
          type="button"
          onClick={open}
          className={cx("min-h-6 min-w-0 max-w-full text-left text-base", closed ? "text-ink-3" : "text-ink", task.status === "cancelled" && "line-through")}
        >
          <span className="block truncate">{task.title}</span>
        </button>
        {ratio ? (
          <span className="num text-sm text-ink-3" aria-label={`${ratio.done} of ${ratio.total} subtasks done`}>
            {ratio.done}/{ratio.total}
          </span>
        ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-x-3 empty:hidden">
        {task.blockedReason && !closed ? (
          <span className="inline-flex min-w-0 items-center gap-1 text-sm text-off-track-ink">
            <IconBlocked size={14} className="shrink-0" />
            <span className="truncate">Blocked: {task.blockedReason}</span>
          </span>
        ) : null}
        {openRequests > 0 && !closed ? (
          <span className="inline-flex items-center gap-1 text-sm text-ink-2">
            <IconFlag size={14} className="shrink-0" />
            <span className="num">{openRequests}</span> open
          </span>
        ) : null}
        </div>
      </div>
      <span className="flex items-center justify-end px-1 min-[768px]:justify-start">
        {names.length ? (
          <>
            <span aria-hidden>
              <AvatarStack names={names} size="sm" max={2} />
            </span>
            <span className="sr-only">Assigned to {names.join(", ")}</span>
          </>
        ) : null}
      </span>
      <span className={cx("num flex justify-end text-sm", points ? "text-ink" : "text-ink-3")}>{points || "–"}</span>
      <span className={cx("hidden justify-center text-sm min-[768px]:flex", task.size ? "text-ink" : "text-ink-3")}>{task.size ?? "–"}</span>
      <span className="flex text-sm">{due}</span>
      <span aria-hidden className="hidden min-[768px]:flex" />
    </div>
  );
}

/** "RK-12 P0": the task key (opens the detail) and the tracker priority code. */
export function TaskKey({ task, onOpen, fixed }: { task: TaskDTO; onOpen?: () => void; /** List rows: a fixed-width key so titles line up. */ fixed?: boolean }) {
  if (!task.key) return null;
  const code = task.priorityCode ? (
    <span
      className={cx(
        "num text-xs",
        task.priorityCode === "P0" ? "font-semibold text-ink" : task.priorityCode === "P1" ? "font-medium text-ink-2" : "text-ink-3",
      )}
      title={`Priority ${task.priorityCode}`}
    >
      {task.priorityCode}
    </span>
  ) : null;
  return (
    <span className="inline-flex shrink-0 items-baseline gap-1.5">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className={cx("num min-h-6 text-left text-sm text-ink-3 decoration-line-input underline-offset-4 hover:text-ink hover:underline", fixed && "min-w-12")}
          aria-label={`${task.key}. Open details`}
        >
          {task.key}
        </button>
      ) : (
        <span className={cx("num text-sm text-ink-3", fixed && "inline-block min-w-12")}>{task.key}</span>
      )}
      {code}
    </span>
  );
}

/** Type and press Enter; the field keeps focus for the next task. Pasting several lines adds one task per line. */
export function InlineCreate({
  groupLabel,
  defaults,
  store,
  register,
}: {
  groupLabel: string;
  defaults: GroupDefaults;
  store: TaskStore;
  register?: (el: HTMLInputElement | null) => void;
}) {
  return (
    <div className="flex flex-col">
      <label className="group/create flex min-h-11 items-center gap-2 border-b border-transparent focus-within:border-line-input">
        <span className="inline-flex size-7 shrink-0 items-center justify-center text-ink-3 group-focus-within/create:text-ink">
          <IconPlus size={15} />
        </span>
        <span className="sr-only">Add a task to {groupLabel}</span>
        <input
          ref={register}
          type="text"
          enterKeyHint="enter"
          placeholder="Add a task"
          maxLength={300}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.blur();
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            const v = e.currentTarget.value.trim();
            if (!v) return;
            e.currentTarget.value = "";
            store.create(v, defaults);
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (!/\r|\n/.test(text.trim())) return;
            e.preventDefault();
            e.currentTarget.value = "";
            store.createMany(text, defaults);
          }}
          className="h-9 min-w-0 flex-1 rounded-xs bg-transparent text-base text-ink placeholder:text-ink-3"
        />
      </label>
    </div>
  );
}
