"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PageHeader } from "@/components/app/PageHeader";
import { Button, IconButton } from "@/components/ui/Button";
import { IconAtRisk, IconInfo, IconPlus, IconTrash } from "@/components/ui/icons";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { commitPrdImport } from "@/server/actions/prd";
import type { DraftMilestone, DraftQuestion, DraftTask, ReviewDraft } from "@/server/prd/draft";
import { computeFit, type Pace } from "@/server/prd/fit";
import { points } from "@/server/prd/format";
import type { PrdReviewDTO, PrdSectionDTO } from "@/server/services/prd-import";
import { Excerpt, sectionLabel } from "./Excerpt";
import { isFlagged, PlanTree } from "./PlanTree";
import type { ClientCalendar } from "./PrdImport";

interface Props {
  doc: { id: string; title: string; text: string; sections: PrdSectionDTO[]; context: PrdReviewDTO["document"]["context"] };
  initialDraft: ReviewDraft;
  ai: { enabled: boolean; model: string };
  pace: Pace;
  calendar: ClientCalendar;
  onReplan: (mode: "auto" | "rules") => void;
}

type SaveState = "idle" | "saving" | "saved" | "error";

/** Saves the draft on the server; answers null when saved, else a message to show. */
async function saveDraft(docId: string, draft: ReviewDraft): Promise<string | null> {
  try {
    const res = await fetch(`/api/prd/${docId}/draft`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ draft }) });
    if (res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return body.error ?? `The server answered ${res.status}.`;
  } catch {
    return "No connection. Your edits are kept in this tab; they will be saved with the next change.";
  }
}

const noSubscribe = () => () => {};
/** False in the server HTML, true once React runs in the browser: buttons wait for it so no click is lost. */
const useHydrated = () => useSyncExternalStore(noSubscribe, () => true, () => false);

const fmtPts = points;

/** Step 3: review the draft and create the project. Edits are saved on the server as you go. */
export function Review({ doc, initialDraft, ai, pace, calendar, onReplan }: Props) {
  const router = useRouter();
  const hydrated = useHydrated();
  const fallbackProject = { name: doc.context.projectName ?? doc.title, startDate: doc.context.startDate, targetDate: doc.context.targetDate };
  const [draft, setDraft] = useState<ReviewDraft>(() => ({ ...initialDraft, project: initialDraft.project ?? fallbackProject }));
  const [selected, setSelected] = useState<{ kind: "task" | "question"; key: string } | null>(null);
  const [save, setSave] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const first = useRef(true);
  const committed = useRef(false);
  const saveSeq = useRef(0);

  // Autosave, debounced.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (committed.current) return;
    if (timer.current) clearTimeout(timer.current);
    setSave("saving");
    const seq = ++saveSeq.current;
    timer.current = setTimeout(() => {
      void saveDraft(doc.id, draft).then((error) => {
        // A later edit has its own save under way; let that one report.
        if (committed.current || seq !== saveSeq.current) return;
        setSave(error === null ? "saved" : "error");
        setSaveError(error);
      });
    }, 700);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [draft, doc.id]);

  const project = draft.project ?? fallbackProject;
  const accepted = draft.tasks.filter((t) => t.accepted);
  const totalPoints = accepted.reduce((s, t) => s + (t.points ?? 0), 0);
  const unpointed = accepted.filter((t) => t.points === null).length;
  const flagged = draft.tasks.filter(isFlagged);
  const start = project.startDate && project.startDate > calendar.today ? project.startDate : calendar.today;
  const fit = useMemo(
    () => computeFit({ totalPoints, acceptedTasks: accepted.length, unpointedTasks: unpointed, pace, startDate: start, targetDate: project.targetDate, calendar }),
    [totalPoints, accepted.length, unpointed, pace, start, project.targetDate, calendar],
  );

  const update = (fn: (d: ReviewDraft) => ReviewDraft) => setDraft((d) => fn(d));
  const onTask = (key: string, patch: Partial<DraftTask>) => update((d) => ({ ...d, tasks: d.tasks.map((t) => (t.key === key ? { ...t, ...patch } : t)) }));
  const onAccept = (keys: string[], value: boolean) => {
    const set = new Set(keys);
    update((d) => ({ ...d, tasks: d.tasks.map((t) => (set.has(t.key) ? { ...t, accepted: value } : t)) }));
  };
  const onMilestone = (key: string, patch: Partial<DraftMilestone>) => update((d) => ({ ...d, milestones: d.milestones.map((m) => (m.key === key ? { ...m, ...patch } : m)) }));
  const onQuestion = (key: string, patch: Partial<DraftQuestion>) => update((d) => ({ ...d, questions: d.questions.map((q) => (q.key === key ? { ...q, ...patch } : q)) }));
  const setProject = (patch: Partial<NonNullable<ReviewDraft["project"]>>) => update((d) => ({ ...d, project: { ...(d.project ?? fallbackProject), ...patch } }));

  const selectedItem = useMemo(() => {
    if (!selected) return null;
    if (selected.kind === "task") {
      const task = draft.tasks.find((t) => t.key === selected.key);
      return task ? ({ kind: "task", task } as const) : null;
    }
    const question = draft.questions.find((q) => q.key === selected.key);
    return question ? ({ kind: "question", question } as const) : null;
  }, [selected, draft.tasks, draft.questions]);

  const gaps = draft.coverage.filter((c) => !draft.tasks.some((t) => t.accepted && t.sectionId === c.sectionId));
  const problems: string[] = [];
  if (!project.name.trim()) problems.push("Give the project a name.");
  if (accepted.length === 0) problems.push("Accept at least one task.");
  if (accepted.some((t) => !t.title.trim())) problems.push("Every accepted task needs a title.");
  if (project.startDate && project.targetDate && project.startDate > project.targetDate) problems.push("The target date is before the start date.");

  async function commit() {
    if (problems.length) return;
    setCommitting(true);
    setCommitError(null);
    committed.current = true;
    if (timer.current) clearTimeout(timer.current);
    const cleanDraft: ReviewDraft = { ...draft, questions: draft.questions.filter((q) => q.question.trim()) };
    const res = await commitPrdImport({ documentId: doc.id, name: project.name, startDate: project.startDate, targetDate: project.targetDate, draft: cleanDraft });
    if (res.ok) {
      router.push(`/projects/${res.data.projectId}`);
      return;
    }
    committed.current = false;
    setCommitting(false);
    setCommitError(res.error.message);
  }

  return (
    <div className="flex flex-col">
      <PageHeader
        title={`Review plan: ${doc.title}`}
        description={
          draft.generator === "ai"
            ? `Drafted by Claude (${draft.model ?? ai.model}). Every task quotes the PRD; nothing is created until you choose Create project.`
            : "Drafted by the rule-based parser. Every task quotes the PRD; nothing is created until you choose Create project."
        }
        actions={<span className="text-sm text-ink-2 tabular-nums" data-testid="proposed-count">{draft.tasks.length} tasks proposed</span>}
      />

      {draft.notice ? (
        <p className="mb-4 flex items-start gap-2 border-l border-line-strong pl-3 text-sm text-ink" data-testid="plan-notice">
          <IconInfo size={16} className="mt-px shrink-0 text-ink-3" />
          {draft.notice}
        </p>
      ) : null}
      {[...doc.context.warnings, ...draft.warnings].length ? (
        <ul className="mb-4 flex flex-col gap-1 border-l border-line-strong pl-3 text-sm text-ink-2">
          {[...doc.context.warnings, ...draft.warnings].map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      ) : null}

      <div className="grid gap-4 pb-5 min-[640px]:grid-cols-[2fr_1fr_1fr]">
        <Field label="Project name">{(p) => <Input {...p} value={project.name} maxLength={200} onChange={(e) => setProject({ name: e.target.value })} />}</Field>
        <Field label="Start date">{(p) => <Input {...p} type="date" value={project.startDate ?? ""} onChange={(e) => setProject({ startDate: e.target.value || null })} />}</Field>
        <Field label="Target date">{(p) => <Input {...p} type="date" value={project.targetDate ?? ""} onChange={(e) => setProject({ targetDate: e.target.value || null })} />}</Field>
      </div>

      {/* Summary bar: sticky line on the canvas, hairline under it, held below the top bar (56 px phone, 64 px desktop). */}
      <div className="sticky top-14 z-20 -mx-1 flex flex-col gap-2 border-b border-line bg-canvas px-1 py-3 min-[768px]:top-16" data-testid="summary-bar">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <p className="text-base">
            <strong className="font-semibold tabular-nums" data-testid="accepted-count">{accepted.length}</strong> tasks accepted
            <span className="px-2 text-ink-3">·</span>
            <strong className="font-semibold tabular-nums">{fmtPts(totalPoints)}</strong> points
            {flagged.length ? (
              <>
                <span className="px-2 text-ink-3">·</span>
                <span className="text-at-risk-ink">{flagged.length} to check</span>
              </>
            ) : null}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-sm text-ink-3" aria-live="polite" data-testid="save-state">
              {save === "saving" ? "Saving…" : save === "saved" ? "Draft saved" : save === "error" ? <span className="text-off-track-ink">Not saved: {saveError}</span> : "Draft saved on the server"}
            </span>
            <Button size="sm" variant="ghost" onClick={() => onAccept(draft.tasks.map((t) => t.key), true)}>
              Accept all
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onAccept(draft.tasks.map((t) => t.key), false)}>
              Reject all
            </Button>
            {flagged.length ? (
              <Button size="sm" variant="ghost" onClick={() => onAccept(flagged.map((t) => t.key), false)}>
                Reject flagged
              </Button>
            ) : null}
            <Button variant="primary" onClick={commit} disabled={!hydrated || committing || problems.length > 0} aria-describedby="commit-help">
              {committing ? "Creating…" : "Create project"}
            </Button>
          </div>
        </div>
        <p className={`text-sm ${fit.verdict === "late" ? "text-at-risk-ink" : "text-ink-2"}`} data-testid="fit">
          {fit.text}
        </p>
        {problems.length || commitError ? (
          <p id="commit-help" role={commitError ? "alert" : undefined} className="flex items-start gap-1.5 text-sm text-off-track-ink">
            <IconAtRisk size={15} className="mt-px shrink-0" />
            {commitError ?? problems.join(" ")}
          </p>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-8 pt-6 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-7">
          <h2 className="sr-only">Plan</h2>
          <PlanTree
            draft={draft}
            sections={doc.sections}
            selectedKey={selected?.kind === "task" ? selected.key : null}
            onSelect={(key) => setSelected(key ? { kind: "task", key } : null)}
            onTask={onTask}
            onAccept={onAccept}
            onMilestone={onMilestone}
            onTasks={(tasks) => update((d) => ({ ...d, tasks }))}
            renderInlineExcerpt={(task) => <Excerpt text={doc.text} sections={doc.sections} item={{ kind: "task", task }} className="pt-2" />}
          />

          <Questions
            questions={draft.questions}
            sections={doc.sections}
            selectedKey={selected?.kind === "question" ? selected.key : null}
            onSelect={(key) => setSelected(key ? { kind: "question", key } : null)}
            onChange={onQuestion}
            onAdd={() => {
              const key = `qu${Date.now().toString(36)}`;
              update((d) => ({ ...d, questions: [...d.questions, { key, question: "", reason: "Added in review", sectionId: null, quote: null, quoteStart: null, quoteEnd: null, origin: "user" }] }));
              setSelected({ kind: "question", key });
            }}
            onRemove={(key) => update((d) => ({ ...d, questions: d.questions.filter((q) => q.key !== key) }))}
          />

          {gaps.length ? (
            <section aria-labelledby="gaps-h" className="pt-10">
              <h2 id="gaps-h" className="border-b border-line-strong pb-2 text-md font-medium">
                PRD sections with no accepted task ({gaps.length})
              </h2>
              <ul>
                {gaps.map((g) => (
                  <li key={g.sectionId} className="border-b border-line py-2 text-sm text-ink-2">
                    {sectionLabel(doc.sections.find((s) => s.stableId === g.sectionId)) || g.path.join(" › ")}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="flex flex-wrap gap-2 pt-10 text-sm text-ink-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (window.confirm("Draft the plan again? Your edits on this screen will be lost.")) onReplan("auto");
              }}
            >
              Draft again{ai.enabled ? " with Claude" : ""}
            </Button>
            {ai.enabled ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (window.confirm("Use the rule-based parser instead? Your edits on this screen will be lost.")) onReplan("rules");
                }}
              >
                Use the rule-based parser
              </Button>
            ) : null}
          </div>
        </div>

        <aside className="hidden min-w-0 lg:col-span-5 lg:block" aria-label="PRD excerpt">
          <div className="sticky top-52">
            <Excerpt text={doc.text} sections={doc.sections} item={selectedItem} />
          </div>
        </aside>
      </div>
    </div>
  );
}

function Questions({
  questions,
  sections,
  selectedKey,
  onSelect,
  onChange,
  onAdd,
  onRemove,
}: {
  questions: DraftQuestion[];
  sections: PrdSectionDTO[];
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  onChange: (key: string, patch: Partial<DraftQuestion>) => void;
  onAdd: () => void;
  onRemove: (key: string) => void;
}) {
  return (
    <section aria-labelledby="questions-h" className="pt-10" data-testid="questions">
      <div className="flex items-center justify-between gap-3 border-b border-line-strong pb-2">
        <h2 id="questions-h" className="text-md font-medium">
          Questions for the PRD owner ({questions.length})
        </h2>
        <Button size="sm" variant="secondary" onClick={onAdd} icon={<IconPlus size={14} />}>
          Add a question
        </Button>
      </div>
      <p className="py-2 text-sm text-ink-3">Saved with the project, under PRD coverage, as open questions.</p>
      <ul>
        {questions.map((q) => {
          const s = sections.find((x) => x.stableId === q.sectionId);
          return (
            <li key={q.key} className={`flex items-start gap-2 border-b border-l-2 border-b-line py-2 pl-2 ${selectedKey === q.key ? "border-l-ink" : "border-l-transparent"}`}>
              <div className="min-w-0 flex-1">
                <Textarea
                  rows={1}
                  value={q.question}
                  onFocus={() => onSelect(q.key)}
                  onChange={(e) => onChange(q.key, { question: e.target.value })}
                  aria-label="Question"
                  autoFocus={q.question === "" && selectedKey === q.key}
                  className="min-h-0 resize-y border-transparent px-0 py-0.5 hover:border-transparent focus-visible:outline-none focus:border-b-ink"
                />
                <p className="text-xs text-ink-3">
                  {s ? `${sectionLabel(s)} · ` : ""}
                  {q.reason}
                </p>
              </div>
              <IconButton label="Remove question" icon={<IconTrash size={15} />} size="sm" onClick={() => onRemove(q.key)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
