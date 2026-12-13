"use client";

import dynamic from "next/dynamic";
import { createElement, useCallback, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { IconPlus, IconUpload } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { useRegisterCommands } from "@/hooks/useRegisterCommands";
import { usePaletteTaskStatus } from "@/hooks/usePaletteSources";
import { useShortcut } from "@/hooks/useShortcut";
import type { PaletteCommand } from "@/lib/commands";
import { shortcutLabel } from "@/lib/shortcuts";
import { formatDay } from "@/components/projects/format";
import { useUrlState } from "@/components/projects/useUrlState";
import { CsvImportDialog } from "./CsvImportDialog";
import {
  NO_FILTERS,
  STATUSES,
  STATUS_LABEL,
  filtersActive,
  groupTasks,
  isOverdue,
  isUnestimated,
  matchesFilters,
  type GroupBy,
  type MilestoneDTO,
  type PersonDTO,
  type TaskDTO,
  type TaskFilters,
} from "./model";
import { TaskList } from "./TaskList";
import type { TaskStore } from "./useTaskStore";

export type TaskView = "list" | "board" | "timeline";

// The list is the default view; the board (with @dnd-kit) and the timeline load when chosen.
const TaskBoard = dynamic(() => import("./TaskBoard").then((m) => m.TaskBoard));
const TaskTimeline = dynamic(() => import("./TaskTimeline").then((m) => m.TaskTimeline));
const VIEWS: { value: TaskView; label: string }[] = [
  { value: "list", label: "List" },
  { value: "board", label: "Board" },
  { value: "timeline", label: "Timeline" },
];

export function TasksSection({
  projectId,
  store,
  milestones,
  people,
  projectStart,
  projectTarget,
  readOnly = false,
  onOpenTask,
}: {
  projectId: string;
  store: TaskStore;
  milestones: readonly MilestoneDTO[];
  people: readonly PersonDTO[];
  projectStart: string | null;
  projectTarget: string | null;
  readOnly?: boolean;
  /** Opens the task detail sheet (key click, row menu, `o`). */
  onOpenTask?: (task: TaskDTO) => void;
}) {
  const [view, setView] = useUrlState<TaskView>("view", "list", ["list", "board", "timeline"]);
  const [groupBy, setGroupBy] = useUrlState<GroupBy>("group", "milestone", ["milestone", "status", "assignee", "none"]);
  const [filters, setFilters] = useState<TaskFilters>(NO_FILTERS);
  const [csvOpen, setCsvOpen] = useState(false);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const createRef = useRef<HTMLInputElement | null>(null);
  const tasks = store.tasks;

  const focused = focusedId ? (tasks.find((t) => t.id === focusedId) ?? null) : null;
  const onFocusTask = useCallback((t: TaskDTO) => setFocusedId(t.id), []);
  const paletteTask = useMemo(() => (focused && store.canEdit(focused) ? { id: focused.id, title: focused.title, status: focused.status } : null), [focused, store]);
  const setStatusById = useCallback(
    (id: string, s: TaskDTO["status"]) => {
      const t = store.tasks.find((x) => x.id === id);
      if (t) store.setStatus(t, s);
    },
    [store],
  );
  usePaletteTaskStatus(paletteTask, setStatusById);

  const focusCreate = useCallback(() => {
    if (view !== "list") setView("list");
    // The list renders on the next frame when switching views.
    requestAnimationFrame(() => requestAnimationFrame(() => createRef.current?.focus()));
  }, [view, setView]);
  useShortcut("new-task", focusCreate, !readOnly);
  const commands = useMemo<PaletteCommand[]>(
    () =>
      readOnly
        ? []
        : [
            {
              id: "action:new-task",
              label: "New task",
              group: "On this page",
              icon: createElement(IconPlus, { size: 16 }),
              keywords: ["add", "create", "task"],
              shortcut: shortcutLabel("new-task"),
              perform: focusCreate,
            },
            {
              id: "action:import-csv",
              label: "Import tasks from CSV",
              group: "On this page",
              icon: createElement(IconUpload, { size: 16 }),
              keywords: ["csv", "spreadsheet", "upload"],
              perform: () => setCsvOpen(true),
            },
          ],
    [focusCreate, readOnly],
  );
  useRegisterCommands(commands);

  const groups = useMemo(
    () => groupTasks({ tasks, milestones, people, groupBy, filters, formatDue: (d) => formatDay(d) }),
    [tasks, milestones, people, groupBy, filters],
  );
  const visible = useMemo(() => tasks.filter((t) => matchesFilters(t, filters)), [tasks, filters]);
  const counts = useMemo(
    () => ({ unestimated: tasks.filter(isUnestimated).length, overdue: tasks.filter((t) => isOverdue(t)).length }),
    [tasks],
  );
  const assignees = useMemo(() => {
    const used = new Map<string, PersonDTO>();
    for (const t of tasks) for (const a of t.assignees) used.set(a.id, a);
    return [...used.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [tasks]);

  const active = filtersActive(filters);
  const hidden = tasks.length - visible.length;

  return (
    <div className="flex flex-col gap-5">
      {/* Rows of controls are 16 px apart on phones so their 44 px touch areas never overlap. */}
      <div className="flex flex-col gap-4 min-[768px]:gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-4">
          <div role="group" aria-label="View" className="flex items-center gap-4">
            {VIEWS.map((v) => (
              <button
                key={v.value}
                type="button"
                aria-pressed={view === v.value}
                onClick={() => setView(v.value)}
                className={cx(
                  "h-8 text-base transition-colors",
                  view === v.value ? "font-medium text-ink underline decoration-ink decoration-1 underline-offset-[7px]" : "text-ink-2 hover:text-ink",
                )}
              >
                {v.label}
              </button>
            ))}
          </div>
          {readOnly ? null : (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" icon={<IconUpload size={15} />} onClick={() => setCsvOpen(true)}>
                Import CSV
              </Button>
              <Button size="sm" variant="secondary" icon={<IconPlus size={15} />} shortcut={shortcutLabel("new-task")} onClick={focusCreate}>
                New task
              </Button>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-4 min-[768px]:gap-y-2">
          {view === "list" ? (
            <Select
              size="sm"
              aria-label="Group tasks by"
              value={groupBy}
              onValueChange={(v) => setGroupBy(v as GroupBy)}
              className="w-auto! min-w-40"
              options={[
                { value: "milestone", label: "Group: milestone" },
                { value: "status", label: "Group: status" },
                { value: "assignee", label: "Group: assignee" },
                { value: "none", label: "No grouping" },
              ]}
            />
          ) : null}
          <Select
            size="sm"
            aria-label="Filter by status"
            value={filters.status}
            onValueChange={(v) => setFilters((f) => ({ ...f, status: v as TaskFilters["status"] }))}
            className="w-auto! min-w-36"
            options={[
              { value: "all", label: "All statuses" },
              { value: "open", label: "Open" },
              ...STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })),
            ]}
          />
          <Select
            size="sm"
            aria-label="Filter by assignee"
            value={filters.assignee}
            onValueChange={(v) => setFilters((f) => ({ ...f, assignee: v }))}
            className="w-auto! min-w-36"
            options={[
              { value: "all", label: "Everyone" },
              { value: "unassigned", label: "Unassigned" },
              ...assignees.map((p) => ({ value: p.id, label: p.displayName })),
            ]}
          />
          <FilterToggle pressed={filters.unestimated} onClick={() => setFilters((f) => ({ ...f, unestimated: !f.unestimated }))} count={counts.unestimated}>
            Unestimated
          </FilterToggle>
          <FilterToggle pressed={filters.overdue} onClick={() => setFilters((f) => ({ ...f, overdue: !f.overdue }))} count={counts.overdue}>
            Overdue
          </FilterToggle>
          {active ? (
            <button type="button" onClick={() => setFilters(NO_FILTERS)} className="h-7 text-sm text-ink-2 underline decoration-line-input underline-offset-4 hover:text-ink">
              Clear filters
            </button>
          ) : null}
        </div>
      </div>

      {active && visible.length === 0 ? (
        <EmptyState
          title="No tasks match these filters"
          action={
            <Button size="sm" variant="secondary" onClick={() => setFilters(NO_FILTERS)}>
              Clear filters
            </Button>
          }
        />
      ) : view === "list" ? (
        <TaskList
          groups={groups}
          store={store}
          milestones={milestones}
          people={people}
          onFocusTask={onFocusTask}
          onOpenTask={onOpenTask}
          registerCreate={(el) => {
            createRef.current = el;
          }}
        />
      ) : view === "board" ? (
        <TaskBoard store={store} visible={visible} onFocusTask={onFocusTask} onOpenTask={onOpenTask} />
      ) : (
        <TaskTimeline tasks={visible} milestones={milestones} projectStart={projectStart} projectTarget={projectTarget} />
      )}

      {active && visible.length > 0 && hidden > 0 ? <p className="text-sm text-ink-3">{hidden} more hidden by the filters.</p> : null}

      <CsvImportDialog projectId={projectId} open={csvOpen} onOpenChange={setCsvOpen} />
    </div>
  );
}

function FilterToggle({ pressed, onClick, count, children }: { pressed: boolean; onClick: () => void; count: number; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cx(
        "inline-flex h-7 items-center gap-1.5 rounded-xs border px-2 text-sm font-medium transition-colors",
        pressed ? "border-ink text-ink" : "border-line-strong text-ink-2 hover:border-ink-3 hover:text-ink",
      )}
    >
      {children}
      <span className="num font-normal text-ink-3">{count}</span>
    </button>
  );
}
