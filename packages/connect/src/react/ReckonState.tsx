"use client";

import { sayWith, type LabelKey, type Labels } from "./labels";

export type ReckonStateKind = "loading" | "error" | "no_access" | "not_task_sheet" | "empty";
const TEXT: Record<ReckonStateKind, LabelKey> = { loading: "loading", error: "error", no_access: "noAccess", not_task_sheet: "notTaskSheet", empty: "empty" };

/** What stands in the report's place when there is no report. `reason` replaces the standard sentence. */
export function ReckonState({ kind, reason, onRetry, onCorrect, labels }: { kind: ReckonStateKind; reason?: string | null; onRetry?: () => void; onCorrect?: () => void; labels?: Labels }) {
  const say = sayWith(labels);
  if (kind === "loading")
    return (
      <div className="rk" role="status">
        <span className="rk-sr">{say("loading")}</span>
        <div className="rk-skeleton" aria-hidden>
          <span style={{ width: "62%" }} />
          <span className="rk-skeleton-row" />
          <span className="rk-skeleton-chart" />
        </div>
      </div>
    );
  return (
    <div className="rk" role={kind === "error" ? "alert" : undefined}>
      <div className="rk-state">
        <p>{reason || say(TEXT[kind])}</p>
        {kind === "error" && onRetry ? (
          <button type="button" className="rk-button" onClick={onRetry}>
            {say("retry")}
          </button>
        ) : null}
        {kind === "not_task_sheet" && onCorrect ? (
          <button type="button" className="rk-button" onClick={onCorrect}>
            {say("chooseColumns")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
