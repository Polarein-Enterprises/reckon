"use client";

import { Button } from "@/components/ui/Button";
import { IconAtRisk, IconCheck, IconInfo } from "@/components/ui/icons";

export interface ProgressLine {
  kind: "stage" | "progress" | "notice";
  message: string;
}

/** Step 2: the plan stream, one line per event. The newest line is the one in progress. */
export function PlanProgress({
  title,
  lines,
  error,
  onRetry,
  onRules,
}: {
  title: string;
  lines: ProgressLine[];
  error: string | null;
  onRetry: () => void;
  onRules?: () => void;
}) {
  const running = !error;
  return (
    <section aria-labelledby="plan-progress-h" className="flex flex-col gap-4">
      <h2 id="plan-progress-h" className="text-md font-medium">
        Drafting a plan from {title}
      </h2>
      <ol className="flex flex-col" aria-live="polite" data-testid="plan-progress">
        {lines.length === 0 && running ? <li className="animate-breathe py-2 text-sm text-ink-2">Starting…</li> : null}
        {lines.map((l, i) => {
          const last = i === lines.length - 1;
          return (
            <li key={i} className={`flex items-start gap-2.5 border-b border-line py-2 text-sm ${l.kind === "stage" ? "text-ink" : "text-ink-2"} ${last && running ? "animate-breathe" : ""}`}>
              <span className="mt-px shrink-0 text-ink-3" aria-hidden>
                {l.kind === "notice" ? <IconInfo size={16} /> : last && running ? <span className="inline-block size-4 text-center">·</span> : <IconCheck size={16} />}
              </span>
              <span className={l.kind === "notice" ? "font-medium text-ink" : undefined}>{l.message}</span>
            </li>
          );
        })}
      </ol>
      {error ? (
        <div className="flex flex-col gap-3">
          <p role="alert" className="flex items-start gap-2 text-sm text-off-track-ink">
            <IconAtRisk size={16} className="mt-px shrink-0" />
            {error}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={onRetry}>
              Try again
            </Button>
            {onRules ? (
              <Button variant="secondary" onClick={onRules}>
                Use the rule-based parser
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
