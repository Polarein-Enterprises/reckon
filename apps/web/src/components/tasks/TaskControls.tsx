"use client";

import { Command } from "cmdk";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { useRef, useState, type ComponentType, type ReactNode } from "react";
import { Avatar, AvatarStack } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { Kbd } from "@/components/ui/Kbd";
import { Tooltip } from "@/components/ui/Tooltip";
import { Textarea, fieldClass } from "@/components/ui/Input";
import { IconBlocked, IconCalendar, IconCheck, IconDocument, IconChevronRight, IconPlus, IconTrash, IconUser } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { formatDay, formatPoints } from "@/components/projects/format";
import { PlannedDatesForm } from "./PlannedDates";
import { StatusGlyph } from "./StatusGlyph";
import { SIZES, STATUSES, STATUS_KEY, STATUS_LABEL, type MilestoneDTO, type PersonDTO, type Size, type TaskDTO, type TaskStatus } from "./model";
import type { TaskPatch, TaskStore } from "./useTaskStore";

/* Overlay menus: canvas + 1 px hairline + soft shadow; highlighted item = ink text and a 2 px ink side mark. */
export const menuContent = "z-50 min-w-52 rounded-sm border border-line bg-canvas py-1 shadow-2";
export const menuItem =
  "relative flex h-8 cursor-default select-none items-center gap-2.5 pr-3 pl-3 text-base text-ink-2 outline-none data-disabled:opacity-45 data-highlighted:text-ink data-highlighted:shadow-[inset_2px_0_0_var(--ink)] data-[state=open]:text-ink";
export const menuSeparator = "my-1 h-px bg-line";
export const menuLabel = "px-3 pt-1.5 pb-1 text-xs text-ink-3";

/** A quiet inline control: text only, hairline underline on hover, no box. */
export const inlineButton =
  "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-xs px-1 text-sm text-ink-2 hover:text-ink hover:underline hover:decoration-line-input hover:underline-offset-4";

/* ---------------------------------------------------------------- status */

export function StatusMenu({ task, onChange }: { task: TaskDTO; onChange: (s: TaskStatus) => void }) {
  return (
    <DropdownMenu.Root>
      <Tooltip content={`${STATUS_LABEL[task.status]}. Change status`} shortcut="1–6">
        <DropdownMenu.Trigger
          aria-label={`Status: ${STATUS_LABEL[task.status]}. Change status`}
          className={cx(
            "inline-flex size-7 shrink-0 items-center justify-center rounded-xs",
            task.status === "done" || task.status === "cancelled" ? "text-ink-3" : "text-ink-2",
            "hover:text-ink",
          )}
        >
          <StatusGlyph status={task.status} />
        </DropdownMenu.Trigger>
      </Tooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} collisionPadding={8} className={menuContent}>
          <StatusItems Item={DropdownMenu.Item as unknown as MenuItemType} current={task.status} onChange={onChange} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

type MenuItemType = ComponentType<{ className?: string; onSelect?: (e: Event) => void; disabled?: boolean; children?: ReactNode }>;

function StatusItems({ Item, current, onChange }: { Item: MenuItemType; current: TaskStatus; onChange: (s: TaskStatus) => void }) {
  return (
    <>
      {STATUSES.map((s) => (
        <Item key={s} className={menuItem} onSelect={() => onChange(s)}>
          <StatusGlyph status={s} />
          <span className="flex-1">{STATUS_LABEL[s]}</span>
          {s === current ? <IconCheck size={14} className="text-ink" /> : null}
          <Kbd>{STATUS_KEY[s]}</Kbd>
        </Item>
      ))}
    </>
  );
}

/* ---------------------------------------------------------------- the task menu (right-click and ⋯) */

export interface TaskMenuProps {
  task: TaskDTO;
  store: TaskStore;
  milestones: readonly MilestoneDTO[];
  people: readonly PersonDTO[];
  /** Opens the inline editors that need typing (blocked reason, assignee by name). */
  onEditBlocked: () => void;
  onAssign: () => void;
  /** Opens the task detail sheet. */
  onOpen?: () => void;
}

type Parts = {
  Item: MenuItemType;
  Sub: ComponentType<{ children?: ReactNode }>;
  SubTrigger: ComponentType<{ className?: string; children?: ReactNode }>;
  SubContent: ComponentType<{ className?: string; sideOffset?: number; children?: ReactNode }>;
  Separator: ComponentType<{ className?: string }>;
  Portal: ComponentType<{ children?: ReactNode }>;
};

const contextParts = ContextMenu as unknown as Parts;
const dropdownParts = DropdownMenu as unknown as Parts;

function TaskMenuItems({ parts: M, task, store, milestones, people, onEditBlocked, onAssign, onOpen }: TaskMenuProps & { parts: Parts }) {
  const blocked = !!task.blockedReason;
  return (
    <>
      {onOpen ? (
        <>
          <M.Item className={menuItem} onSelect={onOpen}>
            <IconDocument size={15} />
            <span className="flex-1">Open details</span>
            <Kbd>O</Kbd>
          </M.Item>
          <M.Separator className={menuSeparator} />
        </>
      ) : null}
      <M.Sub>
        <M.SubTrigger className={menuItem}>
          <StatusGlyph status={task.status} />
          <span className="flex-1">Status</span>
          <IconChevronRight size={14} />
        </M.SubTrigger>
        <M.Portal>
          <M.SubContent sideOffset={2} className={menuContent}>
            <StatusItems Item={M.Item} current={task.status} onChange={(s) => store.setStatus(task, s)} />
          </M.SubContent>
        </M.Portal>
      </M.Sub>
      <M.Sub>
        <M.SubTrigger className={menuItem}>
          <IconUser size={15} />
          <span className="flex-1">Assign</span>
          <IconChevronRight size={14} />
        </M.SubTrigger>
        <M.Portal>
          <M.SubContent sideOffset={2} className={cx(menuContent, "max-h-72 overflow-auto")}>
            {people.slice(0, 12).map((p) => {
              const on = task.assignees.some((a) => a.id === p.id);
              return (
                <M.Item key={p.id} className={menuItem} onSelect={() => (on ? store.unassign(task, p) : store.assign(task, { person: p }))}>
                  <Avatar name={p.displayName} size="sm" />
                  <span className="flex-1 truncate">{p.displayName}</span>
                  {on ? <IconCheck size={14} className="text-ink" /> : null}
                </M.Item>
              );
            })}
            <M.Separator className={menuSeparator} />
            <M.Item className={menuItem} onSelect={onAssign}>
              <IconPlus size={14} />
              Someone else…
            </M.Item>
          </M.SubContent>
        </M.Portal>
      </M.Sub>
      {blocked ? (
        <M.Item className={menuItem} onSelect={() => store.update(task, { blockedReason: null }, `${short(task.title)} unblocked`)}>
          <IconBlocked size={15} />
          Unblock
        </M.Item>
      ) : (
        <M.Item className={menuItem} onSelect={onEditBlocked}>
          <IconBlocked size={15} />
          Mark blocked…
        </M.Item>
      )}
      <M.Sub>
        <M.SubTrigger className={menuItem}>
          <span className="w-[15px]" aria-hidden />
          <span className="flex-1">Move to milestone</span>
          <IconChevronRight size={14} />
        </M.SubTrigger>
        <M.Portal>
          <M.SubContent sideOffset={2} className={cx(menuContent, "max-h-72 overflow-auto")}>
            {milestones.map((m) => (
              <M.Item
                key={m.id}
                className={menuItem}
                disabled={task.milestoneId === m.id}
                onSelect={() => store.update(task, { milestoneId: m.id }, `${short(task.title)} moved to ${m.name}`)}
              >
                <span className="flex-1 truncate">{m.name}</span>
                {task.milestoneId === m.id ? <IconCheck size={14} className="text-ink" /> : null}
              </M.Item>
            ))}
            <M.Item
              className={menuItem}
              disabled={!task.milestoneId}
              onSelect={() => store.update(task, { milestoneId: null }, `${short(task.title)} taken out of its milestone`)}
            >
              <span className="flex-1">No milestone</span>
              {!task.milestoneId ? <IconCheck size={14} className="text-ink" /> : null}
            </M.Item>
          </M.SubContent>
        </M.Portal>
      </M.Sub>
      <M.Separator className={menuSeparator} />
      <M.Item className={cx(menuItem, "data-highlighted:text-danger")} onSelect={() => store.remove(task)}>
        <IconTrash size={15} />
        <span className="flex-1">Delete</span>
        <Kbd>Del</Kbd>
      </M.Item>
    </>
  );
}

const short = (t: string) => `“${t.length > 40 ? `${t.slice(0, 39)}…` : t}”`;

/** Right-click anywhere on the row. */
export function TaskContextMenu({ children, ...props }: TaskMenuProps & { children: ReactNode }) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content collisionPadding={8} className={menuContent}>
          <TaskMenuItems parts={contextParts} {...props} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** The same menu from a button, for keyboard and touch. */
export function TaskMenuButton({ trigger, ...props }: TaskMenuProps & { trigger: ReactNode }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className={menuContent}>
          <TaskMenuItems parts={dropdownParts} {...props} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/* ---------------------------------------------------------------- assignee */

export function AssigneePicker({
  task,
  people,
  store,
  open,
  onOpenChange,
}: {
  task: TaskDTO;
  people: readonly PersonDTO[];
  store: TaskStore;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().replace(/\s+/g, " ");
  const exact = people.some((p) => p.displayName.toLowerCase() === q.toLowerCase());
  const names = task.assignees.map((a) => a.displayName);
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setQuery("");
      }}
      align="end"
      className="w-64 p-0"
      trigger={
        <button
          type="button"
          aria-label={names.length ? undefined : "Assign someone"}
          className="inline-flex h-7 min-w-0 items-center rounded-xs px-1 text-sm text-ink-3 hover:text-ink"
        >
          {/* Named by text, not aria-label, so the initials shown are not read as a mismatched label (WCAG 2.5.3). */}
          {names.length ? (
            <>
              <span aria-hidden>
                <AvatarStack names={names} size="sm" max={2} />
              </span>
              <span className="sr-only">Assigned to {names.join(", ")}. Change</span>
            </>
          ) : (
            <IconUser size={15} />
          )}
        </button>
      }
    >
      <Command label="Assign people" className="flex flex-col">
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder="Assign to…"
          className="h-10 border-b border-line bg-transparent px-3 text-base text-ink outline-none placeholder:text-ink-3"
        />
        <Command.List className="max-h-64 overflow-auto py-1">
          <Command.Empty className="px-3 py-2 text-sm text-ink-3">No one by that name yet.</Command.Empty>
          {people.map((p) => {
            const on = task.assignees.some((a) => a.id === p.id);
            return (
              <Command.Item
                key={p.id}
                value={`${p.displayName} ${p.id}`}
                onSelect={() => (on ? store.unassign(task, p) : store.assign(task, { person: p }))}
                className={cx(menuItem, "data-[selected=true]:text-ink data-[selected=true]:shadow-[inset_2px_0_0_var(--ink)]")}
              >
                <Avatar name={p.displayName} size="sm" />
                <span className="flex-1 truncate">{p.displayName}</span>
                {on ? <IconCheck size={14} className="text-ink" /> : null}
              </Command.Item>
            );
          })}
          {q && !exact ? (
            <Command.Item
              value={`create ${q}`}
              forceMount
              onSelect={() => {
                store.assign(task, { name: q });
                setQuery("");
                onOpenChange(false);
              }}
              className={cx(menuItem, "data-[selected=true]:text-ink data-[selected=true]:shadow-[inset_2px_0_0_var(--ink)]")}
            >
              <IconPlus size={14} />
              <span className="truncate">Assign “{q}”</span>
            </Command.Item>
          ) : null}
        </Command.List>
      </Command>
    </Popover>
  );
}

/* ---------------------------------------------------------------- points, size, due, blocked */

export function PointsEditor({ task, store }: { task: TaskDTO; store: TaskStore }) {
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const shown = formatPoints(task.estimatePoints);
  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        aria-label={shown ? `${shown} points. Change estimate` : "Add an estimate in points"}
        className={cx(inlineButton, "num min-w-6 justify-end", shown ? "text-ink" : "text-ink-3")}
      >
        {shown || "–"}
      </button>
    );
  }
  const commit = () => {
    const raw = ref.current?.value.trim() ?? "";
    setEditing(false);
    const next = raw === "" ? null : Number(raw);
    if (next !== null && (!Number.isFinite(next) || next < 0)) return;
    const rounded = next === null ? null : Math.round(next * 100) / 100;
    const prev = task.estimatePoints == null ? null : Number(task.estimatePoints);
    if (rounded === prev) return;
    store.update(task, { estimatePoints: rounded }, rounded === null ? `Estimate cleared on ${short(task.title)}` : `${short(task.title)} estimated at ${rounded} points`);
  };
  return (
    <input
      ref={ref}
      autoFocus
      type="number"
      inputMode="decimal"
      min={0}
      step={0.5}
      defaultValue={shown}
      aria-label={`Points for ${task.title}`}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setEditing(false);
        e.stopPropagation();
      }}
      className={cx(fieldClass, "num h-7 w-14 border-line-input px-1.5 text-right text-sm")}
    />
  );
}

export function SizeMenu({ task, store }: { task: TaskDTO; store: TaskStore }) {
  const pick = (s: Size | null) => {
    if (s === task.size) return;
    store.update(task, { size: s }, s ? `${short(task.title)} sized ${s}` : `Size cleared on ${short(task.title)}`);
  };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={task.size ? `Size ${task.size}. Change size` : "Set a size"}
        className={cx(inlineButton, "justify-center", task.size ? "text-ink" : "text-ink-3")}
      >
        {task.size ?? "–"}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className={cx(menuContent, "min-w-32")}>
          {SIZES.map((s) => (
            <DropdownMenu.Item key={s} className={menuItem} onSelect={() => pick(s)}>
              <span className="flex-1">{s}</span>
              {task.size === s ? <IconCheck size={14} className="text-ink" /> : null}
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Separator className={menuSeparator} />
          <DropdownMenu.Item className={menuItem} disabled={!task.size} onSelect={() => pick(null)}>
            No size
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function DueEditor({ task, store, overdue }: { task: TaskDTO; store: TaskStore; overdue: boolean }) {
  const [open, setOpen] = useState(false);
  const save = (patch: TaskPatch) => {
    setOpen(false);
    const message =
      patch.dueDate !== undefined
        ? patch.dueDate
          ? `${short(task.title)} planned to end ${formatDay(patch.dueDate)}`
          : `Planned end cleared on ${short(task.title)}`
        : patch.startDate
          ? `${short(task.title)} planned to start ${formatDay(patch.startDate)}`
          : `Planned start cleared on ${short(task.title)}`;
    store.update(task, patch, message);
  };
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-80"
      trigger={
        <button
          type="button"
          aria-label={task.dueDate ? `Planned end ${formatDay(task.dueDate)}${overdue ? ", overdue" : ""}. Change dates` : "Set planned dates"}
          className={cx(inlineButton, "num", task.dueDate ? (overdue ? "text-off-track-ink" : "text-ink") : "text-ink-3")}
        >
          {task.dueDate ? formatDay(task.dueDate) : <IconCalendar size={15} />}
        </button>
      }
    >
      {open ? <PlannedDatesForm task={task} onSave={save} onCancel={() => setOpen(false)} /> : null}
    </Popover>
  );
}

export function BlockedEditor({
  task,
  store,
  open,
  onOpenChange,
  trigger,
  anchorOnly,
}: {
  task: TaskDTO;
  store: TaskStore;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  trigger: ReactNode;
  /** `trigger` only positions the popover (it is opened from the row menu). */
  anchorOnly?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <Popover open={open} onOpenChange={onOpenChange} align="start" className="w-80" trigger={trigger} anchorOnly={anchorOnly}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const v = ref.current?.value.trim() ?? "";
          onOpenChange(false);
          if (!v || v === task.blockedReason) return;
          store.update(task, { blockedReason: v }, `${short(task.title)} marked blocked`);
        }}
      >
        <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
          What is it waiting on?
          <Textarea ref={ref} rows={2} defaultValue={task.blockedReason ?? ""} placeholder="Waiting for the payments sandbox key" className="min-h-16! text-sm" />
        </label>
        <div className="flex justify-end gap-2">
          {task.blockedReason ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                onOpenChange(false);
                store.update(task, { blockedReason: null }, `${short(task.title)} unblocked`);
              }}
            >
              Unblock
            </Button>
          ) : null}
          <Button size="sm" variant="primary" type="submit">
            {task.blockedReason ? "Save" : "Mark blocked"}
          </Button>
        </div>
      </form>
    </Popover>
  );
}
