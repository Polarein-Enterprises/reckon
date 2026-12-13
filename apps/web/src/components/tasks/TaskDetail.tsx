"use client";

import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Dialog";
import { fieldClass } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { cx } from "@/components/ui/cx";
import { IconBlocked, IconLink } from "@/components/ui/icons";
import { formatDay } from "@/components/projects/format";
import { RequestComposer, RequestList, mentionable } from "@/components/requests/Requests";
import type { TaskRequestDTO } from "@/server/services/dto";
import { STATUSES, STATUS_LABEL, type PersonDTO, type TaskDTO } from "./model";
import { DifficultySection } from "./DifficultySection";
import { PlannedDatesForm } from "./PlannedDates";
import { AssigneePicker } from "./TaskControls";
import { MISSING_LABEL, ORIGIN_LABEL, PHASE_LABEL, PRIORITY_OPTIONS, listWords, normaliseUrl } from "./tracker";
import type { TaskPatch, TaskStore } from "./useTaskStore";

const NONE = "none";

/**
 * Task detail (E8): every tracker field, grouped as Overview, Scope, Delivery and Rework, then the task's blockers and
 * requests. Fields save on change or on blur, with the usual undo toast. Missing inputs are a quiet hint, never a gate.
 */
export function TaskDetail({
  task,
  store,
  people,
  requests,
  onRequestsChanged,
  openRequestId,
  onOpenRequest,
  open,
  onOpenChange,
  canConfirmDifficulty = false,
  onDifficultyConfirmed,
  isLead = false,
}: {
  task: TaskDTO | null;
  store: TaskStore;
  people: readonly PersonDTO[];
  /** This task's requests (all statuses). */
  requests: readonly TaskRequestDTO[];
  onRequestsChanged: () => void;
  openRequestId: string | null;
  onOpenRequest: (id: string | null) => void;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** The viewer may confirm difficulty ratings on this project (a lead); the server checks again. */
  canConfirmDifficulty?: boolean;
  onDifficultyConfirmed?: () => void;
  /** Leads may move planned dates once set (the server logs the reason); others may only set them the first time. */
  isLead?: boolean;
}) {
  return (
    <Sheet
      open={open && !!task}
      onOpenChange={onOpenChange}
      className="sm:w-[620px]"
      title={
        task ? (
          <span className="flex flex-col gap-1">
            <span className="num text-sm font-normal text-ink-3">
              {task.key}
              {task.priorityCode ? ` · ${task.priorityCode}` : null}
            </span>
            <span className="text-xl leading-tight">{task.title}</span>
          </span>
        ) : (
          "Task"
        )
      }
    >
      {task ? (
        <Body
          key={task.id}
          task={task}
          store={store}
          people={people}
          requests={requests}
          onRequestsChanged={onRequestsChanged}
          openRequestId={openRequestId}
          onOpenRequest={onOpenRequest}
          canConfirmDifficulty={canConfirmDifficulty}
          onDifficultyConfirmed={onDifficultyConfirmed}
          isLead={isLead}
        />
      ) : null}
    </Sheet>
  );
}

function Body({
  task,
  store,
  people,
  requests,
  onRequestsChanged,
  openRequestId,
  onOpenRequest,
  canConfirmDifficulty,
  onDifficultyConfirmed,
  isLead,
}: {
  task: TaskDTO;
  store: TaskStore;
  people: readonly PersonDTO[];
  requests: readonly TaskRequestDTO[];
  onRequestsChanged: () => void;
  openRequestId: string | null;
  onOpenRequest: (id: string | null) => void;
  canConfirmDifficulty: boolean;
  onDifficultyConfirmed?: () => void;
  isLead: boolean;
}) {
  const [assignOpen, setAssignOpen] = useState(false);
  const [datesOpen, setDatesOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const save = (patch: TaskPatch, what: string) => store.update(task, patch, `${what} saved on ${task.key}`);
  const nameOf = (id: string | null) => (id ? (people.find((p) => p.id === id)?.displayName ?? "Someone not in this workspace") : null);
  const openBlockers = requests.filter((r) => r.kind === "blocker" && r.status === "open").length;
  // OWN1: per task (creator, assignees, leads); the server checks again and the store reports a refusal.
  const off = !store.canEdit(task);
  const reworkShown = store.canSetRework(task);

  return (
    <div className="flex flex-col gap-8 pb-4">
      {task.missing.length ? (
        <p className="text-sm text-ink-3">Still to add: {listWords(task.missing.map((m) => MISSING_LABEL[m]))}. Nothing here blocks the task.</p>
      ) : null}
      {/* A finished task is not blocked any more, whatever reason was left on it. */}
      {task.blockedReason && task.status !== "done" && task.status !== "cancelled" ? (
        <p className="flex items-start gap-2 text-base text-off-track-ink">
          <IconBlocked size={16} className="mt-1 shrink-0" />
          <span>
            Blocked: {task.blockedReason}
            {openBlockers ? <span className="text-ink-2"> ({openBlockers === 1 ? "1 open blocker" : `${openBlockers} open blockers`} below)</span> : null}
          </span>
        </p>
      ) : null}

      <Group title="Overview">
        <Row label="Status">
          <Select
            aria-label="Status"
            disabled={off}
            value={task.status}
            onValueChange={(v) => store.setStatus(task, v as TaskDTO["status"])}
            options={STATUSES.map((s) => ({
              value: s,
              label: STATUS_LABEL[s],
            }))}
          />
        </Row>
        <Row label="Priority">
          <Select
            aria-label="Priority"
            disabled={off}
            value={task.priority}
            onValueChange={(v) => save({ priority: v as TaskDTO["priority"] }, "Priority")}
            options={PRIORITY_OPTIONS.filter((o) => o.value !== "low" || task.priority === "low")}
          />
        </Row>
        <Row label="Assignees">
          {off ? (
            <span className="text-base text-ink">{task.assignees.map((a) => a.displayName).join(", ") || "No one yet"}</span>
          ) : (
            <span className="flex items-center gap-2">
              <AssigneePicker task={task} people={people} store={store} open={assignOpen} onOpenChange={setAssignOpen} />
              <span className="truncate text-sm text-ink-2">{task.assignees.map((a) => a.displayName).join(", ") || "No one yet"}</span>
            </span>
          )}
        </Row>
        <Row label="Reviewer">
          <Select
            aria-label="Reviewer"
            disabled={off}
            value={task.reviewerPersonId ?? NONE}
            onValueChange={(v) => save({ reviewerPersonId: v === NONE ? null : v }, "Reviewer")}
            options={[{ value: NONE, label: "No reviewer" }, ...people.map((p) => ({ value: p.id, label: p.displayName }))]}
          />
        </Row>
        <Row label="Assigned by">
          <span className={cx("text-base", task.assignedByPersonId ? "text-ink" : "text-ink-3")}>
            {nameOf(task.assignedByPersonId) ?? "Set when someone assigns the task"}
          </span>
        </Row>
        <Row label="Planned dates">
          {datesOpen ? (
            <PlannedDatesForm
              task={task}
              onCancel={() => setDatesOpen(false)}
              onSave={(patch) => {
                setDatesOpen(false);
                save(patch, "Planned dates");
              }}
            />
          ) : (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="num text-base text-ink">
                {task.startDate ? formatDay(task.startDate) : "No start"} – {task.dueDate ? formatDay(task.dueDate) : "no end"}
              </span>
              {task.completedAt ? <span className="num text-sm text-ink-2">Completed {formatDay(task.completedAt.slice(0, 10))}</span> : null}
              {off || (!isLead && (task.startDate || task.dueDate)) ? null : (
                <button
                  type="button"
                  onClick={() => setDatesOpen(true)}
                  className="text-sm text-ink-2 underline decoration-line-input underline-offset-4 hover:text-ink"
                >
                  {task.startDate || task.dueDate ? "Change" : "Set dates"}
                </button>
              )}
            </span>
          )}
        </Row>
        <Row label="Delivery phase">
          <Select
            aria-label="Delivery phase"
            disabled={off}
            value={task.deliveryPhase ?? NONE}
            onValueChange={(v) =>
              save(
                {
                  deliveryPhase: v === NONE ? null : (v as TaskDTO["deliveryPhase"]),
                },
                "Delivery phase",
              )
            }
            options={[
              { value: NONE, label: "Not set" },
              ...Object.entries(PHASE_LABEL).map(([value, label]) => ({
                value,
                label,
              })),
            ]}
          />
        </Row>
        <TextRow label="Module" value={task.module} disabled={off} max={120} placeholder="Authentication" onSave={(v) => save({ module: v }, "Module")} />
        <TextRow
          label="Feature ID"
          value={task.featureId}
          disabled={off}
          max={120}
          placeholder="AUTH-03"
          onSave={(v) => save({ featureId: v }, "Feature ID")}
        />
        <TextRow label="Sprint" value={task.sprint} disabled={off} max={60} placeholder="Sprint 14" onSave={(v) => save({ sprint: v }, "Sprint")} />
      </Group>

      <Group title="Scope">
        <TextRow
          label="Description"
          multiline
          value={task.description}
          disabled={off}
          max={20000}
          placeholder="What is included and what is not. Link the requirement."
          onSave={(v) => save({ description: v }, "Description")}
        />
        <TextRow
          label="UAT criteria"
          multiline
          value={task.uatCriteria}
          disabled={off}
          max={5000}
          placeholder="Pass/fail checks agreed with the reviewer, one per line"
          onSave={(v) => save({ uatCriteria: v }, "UAT criteria")}
        />
      </Group>

      <DifficultySection task={task} canEdit={!off} canConfirm={canConfirmDifficulty} onConfirmed={onDifficultyConfirmed} />

      <Group title="Delivery">
        <TextRow
          label="Output"
          type="url"
          value={task.outputUrl}
          disabled={off}
          max={2000}
          placeholder="Link to the design, deployment or document"
          onSave={(v) => save({ outputUrl: v && normaliseUrl(v) }, "Output link")}
        />
        <TextRow
          label="Source"
          type="url"
          value={task.sourceUrl}
          disabled={off}
          max={2000}
          placeholder="Where the task came from"
          onSave={(v) => save({ sourceUrl: v && normaliseUrl(v) }, "Source link")}
        />
        <Row label="Code">
          <span className={cx("num text-base", task.code ? "text-ink" : "text-ink-3")}>
            {task.code
              ? `${task.code.commits === 1 ? "1 commit" : `${task.code.commits} commits`}, ${task.code.prs === 1 ? "1 merged PR" : `${task.code.prs} merged PRs`}, ${task.code.linesHand.toLocaleString("en-GB")} lines (generated files excluded)`
              : `No code linked. Put ${task.key || "the task key"} in a branch, PR title or commit message.`}
          </span>
        </Row>
        <Row label="Origin">
          <Select
            aria-label="Origin"
            disabled={off}
            value={task.origin ?? NONE}
            onValueChange={(v) => save({ origin: v === NONE ? null : (v as TaskDTO["origin"]) }, "Origin")}
            options={[
              { value: NONE, label: "Not set" },
              ...Object.entries(ORIGIN_LABEL).map(([value, label]) => ({
                value,
                label,
              })),
            ]}
          />
        </Row>
        <TextRow
          label="Progress"
          type="number"
          suffix="%"
          value={task.progressPct == null ? null : String(task.progressPct)}
          disabled={off}
          hint="Reported by the owner. Not used in any score."
          onSave={(v) => {
            const n = v == null ? null : Math.round(Number(v));
            if (n !== null && (!Number.isFinite(n) || n < 0 || n > 100)) return;
            save({ progressPct: n }, "Progress");
          }}
        />
        <TextRow
          label="Evidence notes"
          multiline
          value={task.evidenceNotes}
          disabled={off}
          max={10000}
          placeholder="Dated proof of delivery, acceptance and any baseline change"
          onSave={(v) => save({ evidenceNotes: v }, "Evidence notes")}
        />
      </Group>

      <Group title="Rework">
        {reworkShown ? (
          <>
            <TextRow
              label="Rework cycles"
              type="number"
              value={task.revisions == null ? null : String(task.revisions)}
              placeholder="Unknown"
              onSave={(v) => {
                const n = v == null ? null : Math.round(Number(v));
                if (n !== null && (!Number.isFinite(n) || n < 0)) return;
                save({ revisions: n }, "Rework count");
              }}
            />
            <Row label="Confirmed">
              <label className="flex items-center gap-2 text-base text-ink-2">
                <input
                  type="checkbox"
                  checked={task.reworkConfirmed}
                  onChange={(e) => save({ reworkConfirmed: e.target.checked }, "Rework confirmation")}
                  className="size-4 accent-[var(--ink)]"
                />
                The count is checked (a confirmed 0 differs from unknown)
              </label>
            </Row>
            <TextRow
              label="Reason"
              multiline
              value={task.reworkReason}
              max={2000}
              placeholder="What was corrected in each cycle"
              onSave={(v) => save({ reworkReason: v }, "Rework reason")}
            />
          </>
        ) : null}
        <Row label="Sent back from review">
          <span className="num text-base text-ink">
            {task.reviewBounces === 1 ? "1 time" : `${task.reviewBounces} times`}
            <span className="ml-2 text-sm text-ink-3">Counted from status changes</span>
          </span>
        </Row>
      </Group>

      <Group title="Blockers and requests">
        {requests.length ? (
          <RequestList requests={requests} people={people} openId={openRequestId} onOpenChange={onOpenRequest} onChanged={onRequestsChanged} showTask={false} />
        ) : (
          <p className="text-sm text-ink-3">Nothing raised on this task.</p>
        )}
        {composing ? (
          <RequestComposer
            projectId={task.projectId}
            taskId={task.id}
            people={mentionable(people)}
            onCancel={() => setComposing(false)}
            onPosted={(r) => {
              setComposing(false);
              onRequestsChanged();
              onOpenRequest(r.id);
            }}
          />
        ) : (
          <div>
            <Button size="sm" variant="secondary" onClick={() => setComposing(true)}>
              Raise a blocker or request
            </Button>
          </div>
        )}
      </Group>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="border-b border-line pb-2 text-md font-medium text-ink">{title}</h3>
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

const ROW = "grid grid-cols-1 gap-1.5 min-[560px]:grid-cols-[150px_minmax(0,1fr)] min-[560px]:items-start min-[560px]:gap-x-4";

function Row({ label, children }: { label: string; children: ReactNode }) {
  // Controls name themselves (aria-label); the visible label sits beside them.
  return (
    <div className={ROW}>
      <span className="pt-1.5 text-sm text-ink-2">{label}</span>
      <div className="min-w-0 [&_button[role=combobox]]:max-w-72">{children}</div>
    </div>
  );
}

/** Text, URL or number field that saves on blur or Enter (Ctrl/Cmd+Enter for multi-line); Escape puts the old value back. */
function TextRow({
  label,
  value,
  onSave,
  multiline,
  type = "text",
  placeholder,
  disabled,
  max,
  hint,
  suffix,
}: {
  label: string;
  value: string | null;
  onSave: (v: string | null) => void;
  multiline?: boolean;
  type?: "text" | "url" | "number";
  placeholder?: string;
  disabled?: boolean;
  max?: number;
  hint?: string;
  suffix?: string;
}) {
  const id = useId();
  const commit = (el: HTMLInputElement | HTMLTextAreaElement) => {
    const v = el.value.trim() || null;
    if (v !== (value ?? null)) onSave(v);
  };
  const common = {
    id,
    defaultValue: value ?? "",
    placeholder,
    disabled,
    maxLength: max,
    "aria-describedby": hint ? `${id}-hint` : undefined,
    onBlur: (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => commit(e.currentTarget),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === "Escape" && e.currentTarget.value !== (value ?? "")) {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.value = value ?? "";
      } else if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        commit(e.currentTarget);
      }
    },
  };
  return (
    <div className={ROW}>
      <label htmlFor={id} className="pt-1.5 text-sm text-ink-2">
        {label}
      </label>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center gap-2">
          {multiline ? (
            <textarea key={value ?? ""} {...common} rows={3} className={cx(fieldClass, "min-h-20 border-line-input px-2.5 py-1.5 text-base leading-relaxed")} />
          ) : (
            // Remounts when the saved value changes, so an undo or a server answer shows.
            <input
              key={value ?? ""}
              {...common}
              type={type}
              inputMode={type === "number" ? "numeric" : undefined}
              min={type === "number" ? 0 : undefined}
              max={suffix === "%" ? 100 : undefined}
              className={cx(fieldClass, "h-9 border-line-input px-2.5 text-base", type === "number" && "num w-28!")}
            />
          )}
          {suffix ? <span className="text-sm text-ink-3">{suffix}</span> : null}
          {type === "url" && value ? (
            <a
              href={value}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex size-9 shrink-0 items-center justify-center text-ink-2 hover:text-ink"
              aria-label={`Open ${label.toLowerCase()} link`}
            >
              <IconLink size={16} />
            </a>
          ) : null}
        </div>
        {hint ? (
          <p id={`${id}-hint`} className="text-xs text-ink-3">
            {hint}
          </p>
        ) : null}
      </div>
    </div>
  );
}
