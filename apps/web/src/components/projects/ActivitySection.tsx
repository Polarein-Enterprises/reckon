"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Chip";
import { EmptyState } from "@/components/ui/EmptyState";
import { STATUS_LABEL } from "@/components/tasks/model";
import { loadProjectActivity } from "@/server/actions/activity";
import type { ActivityItemDTO, ActivityKind, ActivityPageDTO } from "@/server/services/project-view";
import type { TaskStatus } from "@/server/services/dto";
import { formatDay, formatStamp, humanizeDates } from "./format";

const KINDS: { kind: ActivityKind; label: string }[] = [
  { kind: "task", label: "Tasks" },
  { kind: "checkin", label: "Check-ins" },
  { kind: "sync", label: "Notion syncs" },
  { kind: "baseline", label: "Baselines" },
  { kind: "health", label: "Health" },
];

const HEALTH_WORD: Partial<Record<string, string>> = { on_track: "on track", at_risk: "at risk", off_track: "off track", done: "done", unknown: "no data yet" };

const str = (v: unknown): string | null => (typeof v === "string" ? v : typeof v === "number" ? String(v) : null);
const status = (v: unknown) => {
  const s = str(v);
  // Lower case mid-sentence: "moved ‘X’ to in review".
  return s && s in STATUS_LABEL ? STATUS_LABEL[s as TaskStatus].toLowerCase() : (s ?? "no status");
};

/** One plain sentence per event: "Asha moved ‘Pricing page’ to Done". */
export function describeActivity(e: ActivityItemDTO, names: ReadonlyMap<string, string>): { text: string; detail?: string } {
  const who = e.actor?.name ?? (e.details?.source === "notion" ? "Notion" : "Someone");
  const task = e.task ? `‘${e.task.title}’` : "a task";
  const person = (v: unknown) => names.get(str(v) ?? "") ?? "someone";
  const d = e.details ?? {};
  switch (e.kind) {
    case "task":
      switch (e.action) {
        case "created":
          return { text: `${who} added ${task}` };
        case "status_changed":
          return { text: `${who} moved ${task} to ${status(e.to)}`, detail: e.from ? `From ${status(e.from)}` : undefined };
        case "assignee_added":
          return { text: `${who} assigned ${task} to ${person(e.to)}` };
        case "assignee_removed":
          return { text: `${who} took ${person(e.from)} off ${task}` };
        case "estimate_changed":
          return { text: `${who} changed the estimate of ${task} to ${str(e.to) ?? "none"} points`, detail: str(e.from) ? `Was ${str(e.from)}` : undefined };
        case "size_changed":
          return { text: `${who} sized ${task} as ${str(e.to) ?? "unsized"}` };
        case "due_changed":
          return { text: `${who} moved the due date of ${task} to ${str(e.to) ? formatDay(str(e.to)) : "none"}`, detail: str(e.from) ? `Was ${formatDay(str(e.from))}` : undefined };
        case "milestone_changed":
          return { text: `${who} moved ${task} to another milestone` };
        case "title_changed":
          return { text: `${who} renamed ${str(e.from) ? `‘${str(e.from)}’` : "a task"} to ${task}` };
        case "blocked":
          return { text: `${who} marked ${task} blocked`, detail: str(e.to) ?? undefined };
        case "unblocked":
          return { text: `${who} unblocked ${task}` };
        case "deleted":
          return { text: `${who} deleted ${task}` };
        case "restored":
          return { text: `${who} restored ${task}` };
        default:
          return { text: `${who} changed ${task}` };
      }
    case "checkin": {
      const conf = typeof d.confidence === "number" ? `, confidence ${d.confidence} of 5` : "";
      return { text: `${who} posted a check-in${conf}`, detail: [str(d.note), str(d.blockers) ? `Blockers: ${str(d.blockers)}` : null].filter(Boolean).join(" ") || undefined };
    }
    case "sync": {
      const ok = e.action === "sync.succeeded";
      const n = (v: unknown) => (typeof v === "number" ? v : 0);
      const counts = `${n(d.created)} added, ${n(d.updated)} updated, ${n(d.deleted)} removed`;
      if (e.action === "sync.failed") return { text: "Notion sync failed", detail: str(d.error) ?? undefined };
      return { text: ok ? `Synced from Notion: ${counts}` : `Notion sync ${e.action.replace("sync.", "")}` };
    }
    case "baseline":
      return e.action === "baseline.frozen"
        ? { text: `${who} froze the first baseline`, detail: str(d.taskCount) ? `${str(d.taskCount)} tasks` : undefined }
        : { text: `${who} re-baselined the plan (version ${str(d.version) ?? "?"})`, detail: str(d.reason) ?? undefined };
    case "health": {
      const to = HEALTH_WORD[str(e.to) ?? ""] ?? str(e.to) ?? "changed";
      const from = HEALTH_WORD[str(e.from) ?? ""];
      return { text: `Health changed to ${to}`, detail: from ? `Was ${from}` : undefined };
    }
  }
}

/**
 * Project history (task events, check-ins, Notion syncs, re-baselines, health changes): filterable
 * by kind, newest first, paginated with the server's keyset cursor. The first page comes with the
 * page; filters and "Show older" call the read-only action.
 */
export function ActivitySection({ projectId, initial, names }: { projectId: string; initial: ActivityPageDTO; names: ReadonlyMap<string, string> }) {
  const [kinds, setKinds] = useState<ActivityKind[]>([]);
  const [page, setPage] = useState<ActivityPageDTO>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = (next: ActivityKind[], before: string | null) =>
    start(async () => {
      const r = await loadProjectActivity({ projectId, kinds: next.length ? next : undefined, before }).catch(() => null);
      if (!r?.ok) {
        setError(r ? r.error.message : "The server didn’t answer. Try again.");
        return;
      }
      setError(null);
      setPage((p) => (before ? { items: [...p.items, ...r.data.items], nextCursor: r.data.nextCursor } : r.data));
    });

  const toggle = (k: ActivityKind) => {
    const next = kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k];
    setKinds(next);
    load(next, null);
  };

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="Show activity of these kinds" className="flex flex-wrap items-center gap-x-2 gap-y-5 min-[768px]:gap-y-2">
        <span className="text-sm text-ink-3">Show</span>
        {KINDS.map((k) => {
          const on = kinds.includes(k.kind);
          return (
            <button key={k.kind} type="button" aria-pressed={on} onClick={() => toggle(k.kind)} className="rounded-xs">
              <Chip tone={on ? "accent" : "neutral"} className="cursor-pointer hover:text-ink">
                {k.label}
              </Chip>
            </button>
          );
        })}
        {kinds.length ? (
          <button
            type="button"
            className="h-7 text-sm text-ink-2 underline decoration-line-input underline-offset-4 hover:text-ink"
            onClick={() => {
              setKinds([]);
              load([], null);
            }}
          >
            All kinds
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-off-track-ink">
          {error}
        </p>
      ) : null}
      {page.items.length === 0 ? (
        <EmptyState compact title={kinds.length ? "Nothing of these kinds yet" : "No activity yet"} />
      ) : (
        <ol className={`flex flex-col border-t border-line transition-opacity ${pending ? "opacity-60" : ""}`} aria-busy={pending} data-testid="activity-feed">
          {page.items.map((e) => {
            const s = describeActivity(e, names);
            return (
              <li key={`${e.kind}-${e.id}`} className="grid grid-cols-1 gap-x-6 gap-y-0.5 border-b border-line py-3 min-[640px]:grid-cols-[minmax(0,1fr)_auto]">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-base text-ink">{s.text}</p>
                  {s.detail ? <p className="max-w-prose text-sm text-ink-2">{humanizeDates(s.detail)}</p> : null}
                </div>
                <time dateTime={e.at} className="num text-sm whitespace-nowrap text-ink-3 min-[640px]:text-right">
                  {formatStamp(e.at)}
                </time>
              </li>
            );
          })}
        </ol>
      )}
      {page.nextCursor ? (
        <div>
          <Button variant="secondary" disabled={pending} onClick={() => load(kinds, page.nextCursor)}>
            {pending ? "Loading" : "Show older"}
          </Button>
        </div>
      ) : page.items.length ? (
        <p className="text-sm text-ink-3">End of activity</p>
      ) : null}
    </div>
  );
}
