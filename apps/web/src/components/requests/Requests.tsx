"use client";

import { startTransition, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Input";
import { IconBlocked, IconDocument, IconFlag } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { SectionHead } from "@/components/ui/Stat";
import { useToast } from "@/components/ui/Toast";
import { TimeAgo } from "@/components/notion/TimeAgo";
import { formatStamp } from "@/components/projects/format";
import { createRequest, getRequestThread, listRequests, replyToRequest, resolveRequest, withdrawRequest } from "@/server/actions/requests";
import type { Result } from "@/server/result";
import type { PersonDTO, RequestReplyDTO, TaskRequestDTO } from "@/server/services/dto";
import { encodeMentions, insertMention, mentionQuery, splitMentions, type MentionPerson } from "./mentions";

type Kind = TaskRequestDTO["kind"];

export const KIND: Record<Kind, { label: string; icon: (p: { size?: number; className?: string }) => ReactNode; titleHint: string; bodyHint: string }> = {
  blocker: {
    label: "Blocker",
    icon: IconBlocked,
    titleHint: "What is blocked, e.g. Payments sandbox key missing",
    bodyHint: "What is blocked and since when, and what you need from the people you tag. Type @ to tag someone.",
  },
  request: {
    label: "Request",
    icon: IconFlag,
    titleHint: "What you need, e.g. Review the export spec",
    bodyHint: "What you need from them and by when. Type @ to tag someone.",
  },
  note: {
    label: "Note",
    icon: IconDocument,
    titleHint: "What the team should know",
    bodyHint: "Context, a decision or a link. Type @ to tag someone.",
  },
};

const OFFLINE = { ok: false as const, error: { code: "internal" as const, message: "The server didn’t answer. Check your connection and try again." } };
async function call<T>(p: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await p();
  } catch {
    return OFFLINE;
  }
}

/* ---------------------------------------------------------------- data */

/** Requests of a project (or of one task), newest first. `reload` after any change. */
export function useRequests(projectId: string, taskId?: string) {
  const [items, setItems] = useState<TaskRequestDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    startTransition(async () => {
      const r = await call(() => listRequests({ projectId, ...(taskId ? { taskId } : {}), limit: 200 }));
      if (r.ok) {
        setItems(r.data);
        setError(null);
      } else setError(r.error.message);
    });
  }, [projectId, taskId]);
  useEffect(reload, [reload]);
  return { items, error, reload };
}

/** People who can be tagged: they need an account (the server also checks project access). */
export const mentionable = (people: readonly PersonDTO[]): MentionPerson[] => people.filter((p) => p.userId).map((p) => ({ id: p.id, displayName: p.displayName }));

/* ---------------------------------------------------------------- mention field */

/**
 * A textarea with an @mention picker. Typing "@" lists people; arrows move, Enter or Tab picks, Escape closes the list.
 * The text keeps "@Name"; `onPick` collects who was picked so the composer can encode tokens on send.
 */
export function MentionField({
  value,
  onChange,
  onPick,
  people,
  placeholder,
  rows = 3,
  label,
  onSubmitShortcut,
}: {
  value: string;
  onChange: (v: string) => void;
  onPick: (p: MentionPerson) => void;
  people: readonly MentionPerson[];
  placeholder: string;
  rows?: number;
  label: string;
  /** Ctrl/Cmd + Enter. */
  onSubmitShortcut?: () => void;
}) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const q = mentionQuery(value, caret);
  const matches = q && dismissed !== q.start ? people.filter((p) => p.displayName.toLowerCase().includes(q.query.toLowerCase())).slice(0, 6) : [];
  const open = matches.length > 0;
  const current = Math.min(active, Math.max(matches.length - 1, 0));

  function pick(p: MentionPerson) {
    const r = insertMention(value, caret, p.displayName);
    onChange(r.text);
    onPick(p);
    setCaret(r.caret);
    pendingCaret.current = r.caret;
  }
  // Put the caret after the inserted name in the same commit as the new text, before the next keystroke lands.
  useLayoutEffect(() => {
    const at = pendingCaret.current;
    if (at === null || !ref.current) return;
    pendingCaret.current = null;
    ref.current.focus();
    ref.current.setSelectionRange(at, at);
  }, [value]);

  return (
    <div className="relative flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <Textarea
        id={id}
        ref={ref}
        rows={rows}
        value={value}
        placeholder={placeholder}
        maxLength={5000}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open ? `${id}-opt-${current}` : undefined}
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart);
          setActive(0);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (open) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive((current + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              pick(matches[current]);
              return;
            }
            if (e.key === "Escape") {
              // Close the list only, not the sheet around it.
              e.preventDefault();
              e.stopPropagation();
              setDismissed(q?.start ?? null);
              return;
            }
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && onSubmitShortcut) {
            e.preventDefault();
            onSubmitShortcut();
          }
        }}
        className="text-sm"
      />
      <ul
        id={`${id}-list`}
        role="listbox"
        aria-label="People to tag"
        hidden={!open}
        className="absolute top-full left-0 z-50 mt-1 w-64 rounded-md border border-line bg-canvas py-1"
      >
        {matches.map((p, i) => (
          <li
            key={p.id}
            id={`${id}-opt-${i}`}
            role="option"
            aria-selected={i === current}
            onMouseDown={(e) => {
              e.preventDefault();
              pick(p);
            }}
            className={cx("flex h-8 cursor-default items-center px-3 text-sm", i === current ? "text-ink shadow-[inset_2px_0_0_var(--ink)]" : "text-ink-2")}
          >
            {p.displayName}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------------------------------------------------------- composer */

export function RequestComposer({
  projectId,
  taskId,
  people,
  onPosted,
  onCancel,
  initialKind,
}: {
  projectId: string;
  taskId?: string;
  people: readonly MentionPerson[];
  onPosted: (r: TaskRequestDTO) => void;
  onCancel?: () => void;
  initialKind?: Kind;
}) {
  const toast = useToast();
  const [kind, setKind] = useState<Kind>(initialKind ?? (taskId ? "blocker" : "request"));
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [picked, setPicked] = useState<MentionPerson[]>([]);
  const [email, setEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tagged = encodeMentions(body, picked).mentionIds;

  function send() {
    if (!title.trim()) {
      setError("Give it a title.");
      return;
    }
    const enc = encodeMentions(body, picked);
    setBusy(true);
    startTransition(async () => {
      const r = await call(() => createRequest({ projectId, taskId: taskId ?? null, kind, title: title.trim(), body: enc.body, mentionIds: enc.mentionIds, email }));
      setBusy(false);
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      setError(null);
      setTitle("");
      setBody("");
      setPicked([]);
      toast.show({ message: `${KIND[kind].label} posted${enc.mentionIds.length ? `, ${enc.mentionIds.length} tagged` : ""}` });
      onPosted(r.data.request);
    });
  }

  return (
    <form
      aria-label="Raise a blocker or request"
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {/* Toggle buttons, not role="radio": a radio group needs roving focus and arrow keys, which these don't have. */}
      <div role="group" aria-label="Kind" className="flex items-center gap-4">
        {(Object.keys(KIND) as Kind[]).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
            className={cx(
              "h-8 text-sm transition-colors",
              kind === k ? "font-medium text-ink underline decoration-ink underline-offset-[7px]" : "text-ink-2 hover:text-ink",
            )}
          >
            {KIND[k].label}
          </button>
        ))}
      </div>
      <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
        Title
        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={KIND[kind].titleHint} className="font-normal" />
      </label>
      <MentionField
        label="Details"
        value={body}
        onChange={setBody}
        onPick={(p) => setPicked((x) => [...x, p])}
        people={people}
        placeholder={KIND[kind].bodyHint}
        onSubmitShortcut={send}
      />
      {tagged.length ? (
        <p className="text-xs text-ink-3">
          Notifies {people.filter((p) => tagged.includes(p.id)).map((p) => p.displayName).join(", ")} and the project leads
        </p>
      ) : (
        <p className="text-xs text-ink-3">Notifies the project leads. @ to tag</p>
      )}
      <label className="flex items-center gap-2 text-sm text-ink-2">
        <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} className="size-4 accent-[var(--ink)]" />
        Also email the people I tag
      </label>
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
        <Button size="sm" variant="primary" type="submit" disabled={busy}>
          {busy ? "Sending…" : "Send"}
        </Button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- list and thread */

export function MentionText({ body }: { body: string }) {
  return (
    <>
      {splitMentions(body).map((part, i) =>
        "mention" in part ? (
          <span key={i} className="font-medium text-ink">
            @{part.mention}
          </span>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

function statusLine(r: TaskRequestDTO, nameOf: (userId: string | null) => string | null): string | null {
  if (r.status === "open") return null;
  const who = nameOf(r.resolvedByUserId);
  const when = r.resolvedAt ? formatStamp(r.resolvedAt) : null;
  const verb = r.status === "resolved" ? "Resolved" : "Withdrawn";
  return [verb, who ? `by ${who}` : null, when].filter(Boolean).join(" ");
}

/** Rows that open in place to show the thread. Open blockers carry the off-track colour with icon and word. */
export function RequestList({
  requests,
  people,
  openId,
  onOpenChange,
  onChanged,
  showTask = true,
}: {
  requests: readonly TaskRequestDTO[];
  people: readonly PersonDTO[];
  openId: string | null;
  onOpenChange: (id: string | null) => void;
  onChanged: () => void;
  showTask?: boolean;
}) {
  const nameOf = useCallback((userId: string | null) => (userId ? (people.find((p) => p.userId === userId)?.displayName ?? null) : null), [people]);
  return (
    <ul className="flex flex-col border-t border-line">
      {requests.map((r) => {
        const K = KIND[r.kind];
        const open = openId === r.id;
        const live = r.status === "open";
        const flagged = live && r.kind === "blocker";
        return (
          <li key={r.id} className="border-b border-line">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`thread-${r.id}`}
              onClick={() => onOpenChange(open ? null : r.id)}
              className="press flex w-full items-start gap-3 py-3 text-left [--press-scale:0.99]"
            >
              <span className={cx("mt-0.5 shrink-0", flagged ? "text-off-track-ink" : live ? "text-ink-2" : "text-ink-3")}>
                <K.icon size={16} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className={cx("text-base", live ? "text-ink" : "text-ink-3")}>
                  <span className={cx("mr-2 text-sm", flagged ? "font-medium text-off-track-ink" : "text-ink-2")}>
                    {flagged ? "Open blocker" : K.label}
                  </span>
                  {r.title}
                </span>
                <span className="flex flex-wrap gap-x-2 text-sm text-ink-3">
                  {showTask && r.taskKey ? (
                    <span className="num">
                      {r.taskKey} {r.taskTitle}
                    </span>
                  ) : null}
                  <span>
                    {r.createdByName || "Someone"}, <TimeAgo iso={r.createdAt} />
                  </span>
                  {r.mentions.length ? <span>Tagged {r.mentions.map((m) => m.displayName).join(", ")}</span> : null}
                  {r.replyCount ? <span className="num">{r.replyCount === 1 ? "1 reply" : `${r.replyCount} replies`}</span> : null}
                  {statusLine(r, nameOf) ? <span>{statusLine(r, nameOf)}</span> : null}
                </span>
              </span>
            </button>
            {open ? <Thread id={`thread-${r.id}`} requestId={r.id} people={mentionable(people)} onChanged={onChanged} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

interface ThreadData {
  request: TaskRequestDTO;
  replies: RequestReplyDTO[];
  can: { canReply: boolean; canResolve: boolean; canWithdraw: boolean };
}

function Thread({ id, requestId, people, onChanged }: { id: string; requestId: string; people: readonly MentionPerson[]; onChanged: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<ThreadData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [picked, setPicked] = useState<MentionPerson[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    startTransition(async () => {
      const r = await call(() => getRequestThread({ requestId }));
      if (r.ok) setData(r.data);
      else setError(r.error.message);
    });
  }, [requestId]);
  useEffect(load, [load]);

  function send() {
    if (!reply.trim()) return;
    const enc = encodeMentions(reply, picked);
    setBusy(true);
    startTransition(async () => {
      const r = await call(() => replyToRequest({ requestId, body: enc.body, mentionIds: enc.mentionIds }));
      setBusy(false);
      if (!r.ok) {
        toast.show({ tone: "error", message: `Reply not sent. ${r.error.message}` });
        return;
      }
      setReply("");
      setPicked([]);
      load();
      onChanged();
    });
  }

  function close(how: "resolve" | "withdraw") {
    setBusy(true);
    startTransition(async () => {
      const r = await call(() => (how === "resolve" ? resolveRequest({ requestId }) : withdrawRequest({ requestId })));
      setBusy(false);
      if (!r.ok) {
        toast.show({ tone: "error", message: r.error.message });
        return;
      }
      toast.show({ message: how === "resolve" ? "Marked resolved" : "Withdrawn" });
      load();
      onChanged();
    });
  }

  if (error) return <p id={id} className="pb-4 pl-7 text-sm text-off-track-ink">{error}</p>;
  if (!data) return <p id={id} className="pb-4 pl-7 text-sm text-ink-3">Loading the thread…</p>;
  const { request: r, replies, can } = data;
  return (
    <div id={id} className="flex flex-col gap-4 pb-5 pl-7">
      {r.body ? (
        <p className="whitespace-pre-wrap text-base text-ink-2">
          <MentionText body={r.body} />
        </p>
      ) : null}
      {r.resolutionNote ? <p className="text-sm text-ink-2">Resolution: {r.resolutionNote}</p> : null}
      {replies.length ? (
        <ol aria-label="Replies" className="flex flex-col gap-3 border-l border-line pl-4">
          {replies.map((c) => (
            <li key={c.id} className="flex flex-col gap-0.5">
              <span className="text-sm text-ink-3">
                <span className="font-medium text-ink-2">{c.authorName || "Someone"}</span>, <TimeAgo iso={c.createdAt} />
              </span>
              <p className="whitespace-pre-wrap text-base text-ink">
                <MentionText body={c.body} />
              </p>
            </li>
          ))}
        </ol>
      ) : null}
      {can.canReply && r.status === "open" ? (
        <div className="flex flex-col gap-2">
          <MentionField label="Reply" rows={2} value={reply} onChange={setReply} onPick={(p) => setPicked((x) => [...x, p])} people={people} placeholder="Reply, or type @ to tag someone" onSubmitShortcut={send} />
          <div className="flex flex-wrap justify-end gap-2">
            {can.canWithdraw ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => close("withdraw")}>
                Withdraw
              </Button>
            ) : null}
            {can.canResolve ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => close("resolve")}>
                Mark resolved
              </Button>
            ) : null}
            <Button size="sm" variant="primary" disabled={busy || !reply.trim()} onClick={send}>
              Reply
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------- project tab */

/** The project's "Requests" tab: composer behind a button, open first, with a switch to show closed ones. */
export function RequestsSection({
  projectId,
  people,
  data,
  openId,
  onOpenChange,
  composeSignal = 0,
}: {
  projectId: string;
  people: readonly PersonDTO[];
  data: ReturnType<typeof useRequests>;
  openId: string | null;
  onOpenChange: (id: string | null) => void;
  /** Bumped by "Raise a blocker" (palette, B): opens the composer with Blocker chosen. */
  composeSignal?: number;
}) {
  const [composing, setComposing] = useState(composeSignal > 0);
  const [seenSignal, setSeenSignal] = useState(composeSignal);
  if (composeSignal !== seenSignal) {
    setSeenSignal(composeSignal);
    if (composeSignal > 0) setComposing(true);
  }
  const [showClosed, setShowClosed] = useState(false);
  const all = data.items ?? [];
  const shown = all.filter((r) => showClosed || r.status === "open" || r.id === openId);
  const closed = all.filter((r) => r.status !== "open").length;
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionHead title="Requests" count={all.filter((r) => r.status === "open").length} />
        {composing ? null : (
          <Button size="sm" variant="secondary" onClick={() => setComposing(true)}>
            Raise a blocker or request
          </Button>
        )}
      </div>
      {composing ? (
        <RequestComposer
          projectId={projectId}
          initialKind={composeSignal > 0 ? "blocker" : undefined}
          people={mentionable(people)}
          onCancel={() => setComposing(false)}
          onPosted={(r) => {
            setComposing(false);
            data.reload();
            onOpenChange(r.id);
          }}
        />
      ) : null}
      {data.error ? <p className="text-sm text-off-track-ink">Couldn’t load requests. {data.error}</p> : null}
      {data.items === null && !data.error ? <p className="text-sm text-ink-3">Loading requests…</p> : null}
      {data.items && shown.length === 0 ? (
        <div className="flex flex-col gap-1 py-2">
          <p className="text-sm text-ink-3">No open blockers or requests</p>
        </div>
      ) : null}
      {shown.length ? <RequestList requests={shown} people={people} openId={openId} onOpenChange={onOpenChange} onChanged={data.reload} /> : null}
      {closed > 0 ? (
        <button type="button" onClick={() => setShowClosed((v) => !v)} className="self-start text-sm text-ink-2 underline decoration-line-input underline-offset-4 hover:text-ink">
          {showClosed ? "Hide resolved and withdrawn" : `Show ${closed} resolved or withdrawn`}
        </button>
      ) : null}
    </div>
  );
}
