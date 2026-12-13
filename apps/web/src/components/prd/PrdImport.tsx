"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/Button";
import type { ReviewDraft } from "@/server/prd/draft";
import type { Pace } from "@/server/prd/fit";
import type { PrdReviewDTO, PrdSectionDTO, PrdUploadResult } from "@/server/services/prd-import";
import { PlanProgress, type ProgressLine } from "./PlanProgress";
import { Review } from "./Review";
import { UploadForm } from "./UploadForm";

export interface ClientCalendar {
  working_weekdays: number[];
  holidays: string[];
  today: string;
}

interface Props {
  review: PrdReviewDTO | null;
  missingDoc: boolean;
  ai: { enabled: boolean; model: string };
  pace: Pace;
  calendar: ClientCalendar;
}

type Stage = "upload" | "planning" | "review";

/** Reads the NDJSON plan stream line by line. */
async function* ndjson(res: Response): AsyncGenerator<Record<string, unknown>> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield JSON.parse(line) as Record<string, unknown>;
      nl = buf.indexOf("\n");
    }
  }
  if (buf.trim()) yield JSON.parse(buf) as Record<string, unknown>;
}

export function PrdImport({ review, missingDoc, ai, pace, calendar }: Props) {
  const router = useRouter();
  const [doc, setDoc] = useState<{ id: string; title: string; text: string; sections: PrdSectionDTO[]; context: PrdReviewDTO["document"]["context"] } | null>(
    review ? { id: review.document.id, title: review.document.title, text: review.document.text, sections: review.sections, context: review.document.context } : null,
  );
  const [draft, setDraft] = useState<ReviewDraft | null>(review?.draft ?? null);
  const [stage, setStage] = useState<Stage>(review?.draft ? "review" : review ? "planning" : "upload");
  const [lines, setLines] = useState<ProgressLine[]>([]);
  const [planError, setPlanError] = useState<string | null>(null);
  const started = useRef(false);

  const runPlan = useCallback(
    async (docId: string, mode: "auto" | "rules" = "auto") => {
      setStage("planning");
      setLines([]);
      setPlanError(null);
      try {
        const res = await fetch(`/api/prd/${docId}/plan`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          if (res.status === 409) {
            router.refresh();
            return;
          }
          setPlanError(body.error ?? `The plan could not be made (${res.status}).`);
          return;
        }
        let gotDraft: ReviewDraft | null = null;
        for await (const ev of ndjson(res)) {
          if (ev.type === "stage" || ev.type === "progress" || ev.type === "notice") {
            setLines((ls) => [...ls, { kind: ev.type as ProgressLine["kind"], message: String(ev.message) }]);
          } else if (ev.type === "draft") {
            gotDraft = ev.draft as ReviewDraft;
          } else if (ev.type === "error") {
            setPlanError(String(ev.message));
          }
        }
        if (gotDraft) {
          setDraft(gotDraft);
          setStage("review");
        } else setPlanError((e) => e ?? "The plan stream ended early. Try again.");
      } catch {
        setPlanError("The connection dropped while planning. Try again.");
      }
    },
    [router],
  );

  // A document without a draft (fresh upload, or a refresh mid-plan): plan it.
  useEffect(() => {
    if (doc && !draft && stage === "planning" && !started.current) {
      started.current = true;
      void runPlan(doc.id);
    }
  }, [doc, draft, stage, runPlan]);

  const onUploaded = (res: PrdUploadResult) => {
    started.current = true;
    setDoc({ id: res.documentId, title: res.title, text: res.text, sections: res.sections, context: res.context });
    // Keep the document in the URL so a refresh comes back to it (no server round trip).
    window.history.replaceState(null, "", `/projects/new/prd?doc=${res.documentId}`);
    void runPlan(res.documentId);
  };

  if (stage === "review" && doc && draft) {
    return <Review doc={doc} initialDraft={draft} ai={ai} pace={pace} calendar={calendar} onReplan={(mode) => { setDraft(null); void runPlan(doc.id, mode); }} />;
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader
        title="Start from a PRD"
      />
      {missingDoc ? <p className="text-sm text-ink-2">That PRD was not found. It may belong to another workspace. Upload it again below.</p> : null}
      <p className="flex flex-col gap-1 border-l border-line-strong pl-3 text-sm text-ink-2" data-testid="ai-status">
        {ai.enabled ? (
          <span>
            AI is on: Claude ({ai.model}) drafts the plan. Every task must quote the PRD word for word; anything it cannot place becomes a question for the PRD owner.
          </span>
        ) : (
          <span>
            <strong className="font-medium text-ink">AI is off: headings become milestones, list items become tasks.</strong> No sizes, points or dates are guessed. Set ANTHROPIC_API_KEY to use Claude.
          </span>
        )}
      </p>
      {stage === "upload" || !doc ? (
        <UploadForm onUploaded={onUploaded} />
      ) : (
        <PlanProgress title={doc.title} lines={lines} error={planError} onRetry={() => void runPlan(doc.id)} onRules={ai.enabled ? () => void runPlan(doc.id, "rules") : undefined} />
      )}
      {stage === "planning" && planError ? (
        <div>
          <Button variant="ghost" onClick={() => { setStage("upload"); setDoc(null); window.history.replaceState(null, "", "/projects/new/prd"); }}>
            Upload a different PRD
          </Button>
        </div>
      ) : null}
    </div>
  );
}
