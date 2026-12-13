"use client";

import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { baselineMove } from "./tracker";
import type { TaskDTO } from "./model";
import type { TaskPatch } from "./useTaskStore";

/**
 * Planned start and end (the baseline). Setting a missing date is open to every editor; moving or clearing one that is
 * set asks for a reason, and the server lets only a project lead do it.
 */
export function PlannedDatesForm({ task, onSave, onCancel }: { task: TaskDTO; onSave: (patch: TaskPatch) => void; onCancel?: () => void }) {
  const id = useId();
  const reasonRef = useRef<HTMLInputElement>(null);
  const [start, setStart] = useState(task.startDate ?? "");
  const [end, setEnd] = useState(task.dueDate ?? "");
  const [error, setError] = useState<string | null>(null);
  const next = { startDate: start || null, dueDate: end || null };
  const moves = baselineMove(task, next);
  const dateField = cx(fieldClass, "num h-9 border-line-input px-2 text-base");

  function submit() {
    if (next.startDate && next.dueDate && next.startDate > next.dueDate) {
      setError("The planned start is after the planned end.");
      return;
    }
    const patch: TaskPatch = {};
    if (next.startDate !== task.startDate) patch.startDate = next.startDate;
    if (next.dueDate !== task.dueDate) patch.dueDate = next.dueDate;
    if (Object.keys(patch).length === 0) return onCancel?.();
    if (moves) {
      const reason = reasonRef.current?.value.trim() ?? "";
      if (!reason) {
        setError("Say why the planned date moves.");
        reasonRef.current?.focus();
        return;
      }
      patch.baselineReason = reason;
    }
    setError(null);
    onSave(patch);
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
          Planned start
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={dateField} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
          Planned end
          <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className={dateField} />
        </label>
      </div>
      {moves ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-reason`} className="text-sm font-medium text-ink">
            Why does the plan move?
          </label>
          <input
            id={`${id}-reason`}
            ref={reasonRef}
            maxLength={500}
            placeholder="Customer added the export screen on 12 Dec"
            aria-describedby={`${id}-hint`}
            className={cx(fieldClass, "h-9 border-line-input px-2 text-base")}
          />
          <p id={`${id}-hint`} className="text-xs text-ink-3">
            Only a project lead can move a planned date once it is set. The reason is kept with the task.
          </p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-off-track-ink">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {onCancel ? (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button size="sm" variant="primary" type="submit">
          {moves ? "Move plan" : "Save"}
        </Button>
      </div>
    </form>
  );
}
