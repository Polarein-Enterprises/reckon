"use client";

import { useId, useMemo, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Dialog";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { IconAtRisk } from "@/components/ui/icons";
import { useToast } from "@/components/ui/Toast";
import { cx } from "@/components/ui/cx";
import { createCheckin } from "@/server/actions/checkins";
import type { TaskDTO, TaskStatus } from "@/server/services/dto";
import { plural } from "@/components/projects/format";
import { STATUSES, STATUS_LABEL, isOpen, sortTasks } from "@/components/tasks/model";
import { StatusGlyph } from "@/components/tasks/StatusGlyph";

export const CONFIDENCE = [
  { value: 1, label: "Very low" },
  { value: 2, label: "Low" },
  { value: 3, label: "Medium" },
  { value: 4, label: "High" },
  { value: 5, label: "Very high" },
] as const;

/**
 * The check-in: what happened, how sure you are about the date, what's in the way, what's next,
 * and optionally moving tasks, all in one createCheckin action. A bottom sheet on phones.
 */
export function CheckinSheet({
  open,
  onOpenChange,
  projectId,
  projectName,
  manual,
  manualPercent,
  tasks,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  projectName: string;
  manual: boolean;
  manualPercent: string | null;
  tasks: readonly TaskDTO[];
}) {
  const [formKey, setFormKey] = useState(0);
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Log check-in"
      description={`How ${projectName} is going, in a few lines.`}
      className="sm:w-[480px]"
    >
      <CheckinForm
        key={formKey}
        projectId={projectId}
        manual={manual}
        manualPercent={manualPercent}
        tasks={tasks}
        onDone={() => {
          setFormKey((k) => k + 1);
          onOpenChange(false);
        }}
        onCancel={() => onOpenChange(false)}
      />
    </Sheet>
  );
}

function CheckinForm({
  projectId,
  manual,
  manualPercent,
  tasks,
  onDone,
  onCancel,
}: {
  projectId: string;
  manual: boolean;
  manualPercent: string | null;
  tasks: readonly TaskDTO[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const [confidence, setConfidence] = useState<number | null>(null);
  const [moveIds, setMoveIds] = useState<string[]>([]);
  const [moveTo, setMoveTo] = useState<TaskStatus>("done");
  const [error, setError] = useState<{ message: string; fields?: Record<string, string> } | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  const open = useMemo(() => sortTasks(tasks.filter((t) => isOpen(t))), [tasks]);
  const confId = useId();

  function submit(form: FormData) {
    const text = (k: string) => {
      const v = String(form.get(k) ?? "").trim();
      return v ? v : null;
    };
    const pctRaw = text("progressPercent");
    const pct = pctRaw == null ? null : Number(pctRaw);
    if (pct != null && (!Number.isFinite(pct) || pct < 0 || pct > 100)) {
      setError({ message: "Enter a percent between 0 and 100.", fields: { progressPercent: "Between 0 and 100" } });
      return;
    }
    const blockers = text("blockers");
    const input = {
      projectId,
      note: text("note"),
      confidence,
      blockers: blockers ? blockers.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join("\n") : null,
      nextSteps: text("nextSteps"),
      progressPercent: manual ? pct : null,
      taskMoves: moveIds.map((taskId) => ({ taskId, status: moveTo })),
    };
    if (!input.note && !input.blockers && !input.nextSteps && input.confidence == null && input.progressPercent == null && input.taskMoves.length === 0) {
      setError({ message: "Write a note, pick a confidence or move a task before logging." });
      return;
    }
    setError(null);
    start(async () => {
      const r = await createCheckin(input).catch(() => null);
      if (!r) {
        setError({ message: "The server didn’t answer. Your text is still here. Try again." });
        return;
      }
      if (!r.ok) {
        setError({ message: r.error.message, fields: r.error.fields });
        return;
      }
      const moved = r.data.movedTasks.length;
      toast.show({ message: moved ? `Check-in logged. ${plural(moved, "task")} moved to ${STATUS_LABEL[moveTo]}.` : "Check-in logged" });
      onDone();
    });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit(new FormData(e.currentTarget));
      }}
      className="flex flex-col gap-5"
      data-testid="checkin-form"
    >
      <Field label="What happened since the last check-in?">
        {(p) => <Textarea {...p} name="note" rows={3} maxLength={5000} placeholder="Payments API is merged; card form is in review." />}
      </Field>

      <fieldset className="flex flex-col gap-1.5">
        <legend id={confId} className="pb-1.5 text-sm font-medium text-ink">
          How confident are you in the target date?
        </legend>
        <div role="radiogroup" aria-labelledby={confId} className="grid grid-cols-5 border-y border-line">
          {CONFIDENCE.map((c) => {
            const on = confidence === c.value;
            return (
              <button
                key={c.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setConfidence(on ? null : c.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                    e.preventDefault();
                    const next = Math.min(5, Math.max(1, (confidence ?? 3) + (e.key === "ArrowRight" ? 1 : -1)));
                    setConfidence(next);
                    (e.currentTarget.parentElement?.children[next - 1] as HTMLElement | undefined)?.focus();
                  }
                }}
                tabIndex={on || (confidence == null && c.value === 1) ? 0 : -1}
                className={cx(
                  "-mb-px flex min-h-14 flex-col items-center justify-center gap-0.5 border-b-2 px-1 text-center transition-colors",
                  on ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink",
                )}
              >
                <span className={cx("num text-md", on ? "font-semibold" : "font-medium")}>{c.value}</span>
                <span className="text-xs leading-tight">{c.label}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      <Field label="Blockers" hint="One per line.">
        {(p) => <Textarea {...p} name="blockers" rows={2} maxLength={3000} placeholder="Waiting on the sandbox key from the bank" />}
      </Field>

      <Field label="Next steps">
        {(p) => <Textarea {...p} name="nextSteps" rows={2} maxLength={3000} placeholder="Ship the card form behind a flag" />}
      </Field>

      {manual ? (
        <Field
          label="Percent done"
          hint={manualPercent ? `Last set to ${Number(manualPercent)}%. This project's progress is set by hand.` : "This project's progress is set by hand."}
          error={error?.fields?.progressPercent}
        >
          {(p) => <Input {...p} name="progressPercent" type="number" inputMode="decimal" min={0} max={100} step={1} className="num w-28!" />}
        </Field>
      ) : null}

      {open.length ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-1 text-sm font-medium text-ink">Move tasks</legend>
          <div className="flex items-center gap-2 text-sm text-ink-2">
            <span>Move the ticked tasks to</span>
            <Select
              size="sm"
              aria-label="Move ticked tasks to"
              value={moveTo}
              onValueChange={(v) => setMoveTo(v as TaskStatus)}
              className="w-auto! min-w-32"
              options={STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
            />
          </div>
          <ul className="max-h-56 overflow-auto border-t border-line">
            {open.map((t) => {
              const on = moveIds.includes(t.id);
              return (
                <li key={t.id} className="border-b border-line">
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 py-1.5 text-base">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => setMoveIds((ids) => (on ? ids.filter((x) => x !== t.id) : [...ids, t.id]))}
                      className="size-4 shrink-0 accent-[var(--ink)]"
                    />
                    <span className="min-w-0 flex-1 truncate text-ink">{t.title}</span>
                    <span className="flex shrink-0 items-center gap-1 text-sm text-ink-3">
                      <StatusGlyph status={t.status} size={14} />
                      {STATUS_LABEL[t.status]}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : null}

      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-sm text-off-track-ink">
          <IconAtRisk size={15} className="mt-px shrink-0" />
          {error.message}
        </p>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <Button variant="ghost" size="lg" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" size="lg" type="submit" disabled={pending}>
          {moveIds.length ? `Log check-in and move ${plural(moveIds.length, "task")}` : "Log check-in"}
        </Button>
      </div>
    </form>
  );
}
