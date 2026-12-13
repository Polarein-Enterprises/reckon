"use client";

import { useEffect, useRef } from "react";
import { IconAtRisk } from "@/components/ui/icons";
import { confidenceWord, REASON_TEXT, type DraftQuestion, type DraftTask } from "@/server/prd/draft";
import { dec2 } from "@/server/prd/format";
import type { PrdSectionDTO } from "@/server/services/prd-import";

const WINDOW = 2_500;

export function sectionLabel(s: PrdSectionDTO | undefined): string {
  if (!s) return "";
  return `${s.numbering ? `§${s.numbering} ` : ""}${s.path.join(" › ")}`;
}

/** Confidence as a word and a number; rule-based tasks are not rated. */
export function ConfidenceText({ value }: { value: number | null }) {
  const w = confidenceWord(value);
  if (w === null || value === null) return <span className="text-ink-3">not rated</span>;
  return (
    <span className={w === "low" ? "text-at-risk-ink" : undefined}>
      {w} <span className="tabular-nums">({dec2(value)})</span>
    </span>
  );
}

/**
 * The PRD passage behind the selected task or question: its section's text with the quoted passage
 * underlined (no background highlight).
 */
export function Excerpt({
  text,
  sections,
  item,
  className,
}: {
  text: string;
  sections: PrdSectionDTO[];
  item: { kind: "task"; task: DraftTask } | { kind: "question"; question: DraftQuestion } | null;
  className?: string;
}) {
  const markRef = useRef<HTMLElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = boxRef.current;
    const mark = markRef.current;
    if (box && mark) box.scrollTop = Math.max(0, mark.offsetTop - box.offsetTop - 80);
    else if (box) box.scrollTop = 0;
  }, [item]);

  if (!item) {
    return (
      <div className={className}>
        <p className="text-sm text-ink-3">Select a task to see the PRD passage it comes from.</p>
      </div>
    );
  }
  const sectionId = item.kind === "task" ? item.task.sectionId : item.question.sectionId;
  const qs = item.kind === "task" ? item.task.quoteStart : item.question.quoteStart;
  const qe = item.kind === "task" ? item.task.quoteEnd : item.question.quoteEnd;
  const section = sections.find((s) => s.stableId === sectionId);
  const hasQuote = qs !== null && qe !== null && qe <= text.length && qe > qs;

  let body: React.ReactNode = null;
  if (section) {
    let from = section.start;
    let to = Math.max(section.end, section.bodyStart);
    if (hasQuote && (qs < from || qe > to)) {
      from = Math.min(from, qs);
      to = Math.max(to, qe);
    }
    let head = "";
    let tail = "";
    if (to - from > WINDOW * 2) {
      const centre = hasQuote ? qs : from;
      const a = Math.max(from, centre - WINDOW);
      const b = Math.min(to, (hasQuote ? qe : from) + WINDOW);
      if (a > from) head = "… ";
      if (b < to) tail = " …";
      from = a;
      to = b;
    }
    body = (
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-2">
        {head}
        {hasQuote ? (
          <>
            {text.slice(from, qs)}
            <mark ref={markRef} data-testid="quote" className="bg-transparent text-ink underline decoration-ink decoration-1 underline-offset-[3px]">
              {text.slice(qs, qe)}
            </mark>
            {text.slice(qe, to)}
          </>
        ) : (
          text.slice(from, to)
        )}
        {tail}
      </p>
    );
  }

  return (
    <div className={className} data-testid="excerpt">
      <p className="mb-2 text-xs font-medium tracking-wide text-ink-3 uppercase">PRD excerpt</p>
      {section ? <p className="mb-3 text-sm font-medium text-ink">{sectionLabel(section)}</p> : null}
      <div ref={boxRef} className="max-h-[55vh] overflow-y-auto border-l border-line-strong pl-3">
        {body ?? <p className="text-sm text-ink-3">{item.kind === "task" && item.task.origin === "user" ? "No PRD section matches this task. It comes from your task list." : "This item is not tied to a PRD passage."}</p>}
      </div>
      {item.kind === "task" ? <TaskEvidence task={item.task} /> : <p className="mt-3 text-sm text-ink-3">{item.question.reason}</p>}
    </div>
  );
}

function TaskEvidence({ task }: { task: DraftTask }) {
  const flagged = task.needsReview || (task.confidence !== null && task.confidence < 0.6);
  return (
    <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      <dt className="text-ink-3">Source</dt>
      <dd>{task.origin === "prd" ? "Quoted from the PRD, checked word for word" : "Your task list"}</dd>
      {task.origin === "prd" ? (
        <>
          <dt className="text-ink-3">Confidence</dt>
          <dd>
            <ConfidenceText value={task.confidence} />
          </dd>
        </>
      ) : (
        <>
          <dt className="text-ink-3">PRD match</dt>
          <dd>{task.match ? <>by shared words, score <span className="tabular-nums">{dec2(task.match.score)}</span></> : "none above the threshold"}</dd>
        </>
      )}
      {task.duplicateOf ? (
        <>
          <dt className="text-ink-3">Duplicate?</dt>
          <dd className="text-at-risk-ink">
            Looks like “{task.duplicateOf.title}” (score <span className="tabular-nums">{dec2(task.duplicateOf.score)}</span>)
          </dd>
        </>
      ) : null}
      {flagged ? (
        <>
          <dt className="text-at-risk-ink">
            <IconAtRisk size={15} className="inline" aria-hidden /> Check
          </dt>
          <dd className="text-at-risk-ink">{task.reasons.filter((r) => r !== "no_confidence" && r !== "no_size").map((r) => REASON_TEXT[r] ?? r).join("; ") || "Low confidence"}</dd>
        </>
      ) : null}
    </dl>
  );
}
