"use client";

import { useRouter } from "next/navigation";
import { startTransition, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { useToast } from "@/components/ui/Toast";
import { DifficultyExplain } from "@/components/contribution/explain";
import { AI_LEVERAGE, FACTORS, SOURCE_LABEL } from "@/components/contribution/rubric";
import { confirmTaskDifficulty, suggestTaskDifficulty } from "@/server/actions/difficulty";
import type { DifficultyFactorKey } from "@/server/services/contribution-types";
import type { TaskDTO } from "./model";

type Levels = Record<DifficultyFactorKey, number>;
type Leverage = "none" | "partial" | "heavy";

interface Shown {
  difficulty: Levels | null;
  aiLeverage: Leverage | null;
  source: "ai" | "rule" | "lead" | null;
  reasons: Partial<Record<DifficultyFactorKey, string>>;
  confidence: "low" | "medium" | "high" | null;
  /** A suggestion was returned but not saved (the task has a lead rating). */
  unsaved: boolean;
}

function fromTask(t: TaskDTO): Shown {
  return {
    difficulty: t.difficulty ?? null,
    aiLeverage: t.aiLeverage ?? null,
    source: t.difficultySource ?? null,
    reasons: t.difficultyReasons ?? {},
    confidence: null,
    unsaved: false,
  };
}

/**
 * Difficulty (MATH_SPEC 25.2-25.3) on the task sheet: six factors rated 1-5 against their anchors, AI leverage, where
 * the rating came from, the suggester's reason per factor, "Suggest" (anyone who can edit the task) and "Confirm" for
 * the project's leads (the server refuses anyone else and says so).
 */
export function DifficultySection({
  task,
  canEdit,
  canConfirm,
  onConfirmed,
}: {
  task: TaskDTO;
  canEdit: boolean;
  canConfirm: boolean;
  onConfirmed?: () => void;
}) {
  const toast = useToast();
  const router = useRouter();
  const [shown, setShown] = useState<Shown>(() => fromTask(task));
  const [draft, setDraft] = useState<Levels | null>(shown.difficulty);
  const [lev, setLev] = useState<Leverage>(shown.aiLeverage ?? "none");
  const [busy, setBusy] = useState<"suggest" | "confirm" | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const rated = shown.difficulty !== null || !task.missing.includes("difficulty");
  const editable = canConfirm && !refused;
  const changed = !!draft && (shown.source !== "lead" || JSON.stringify(draft) !== JSON.stringify(shown.difficulty) || lev !== (shown.aiLeverage ?? "none"));

  /** Shows what the action returned; a refresh brings the stored values into the task for the next open. */
  const remember = (s: Shown) => {
    setShown(s);
    setDraft(s.difficulty);
    setLev(s.aiLeverage ?? "none");
  };

  const suggest = () => {
    setBusy("suggest");
    startTransition(async () => {
      const r = await suggestTaskDifficulty({ taskId: task.id }).catch(() => null);
      setBusy(null);
      if (!r?.ok) {
        toast.show({
          tone: "error",
          message: r?.error.message ?? "Couldn’t get a suggestion. Nothing was saved. Try again.",
        });
        return;
      }
      const s = r.data;
      if (!s.stored && shown.source === "lead") {
        // The lead's rating stays; show the suggestion's reasons beside it without replacing the values.
        setShown({
          ...shown,
          reasons: s.reasons,
          confidence: s.confidence,
          unsaved: true,
        });
        toast.show({ message: "Suggestion shown. The lead’s rating is kept." });
        return;
      }
      remember({
        difficulty: s.difficulty,
        aiLeverage: s.aiLeverage,
        source: s.source,
        reasons: s.reasons,
        confidence: s.confidence,
        unsaved: !s.stored,
      });
      toast.show({
        message: s.stored ? `Suggested rating saved on ${task.key}` : "Suggestion shown, not saved",
      });
      if (s.stored) router.refresh();
    });
  };

  const confirm = () => {
    if (!draft) return;
    setBusy("confirm");
    startTransition(async () => {
      const r = await confirmTaskDifficulty({
        taskId: task.id,
        difficulty: draft,
        aiLeverage: lev,
      }).catch(() => null);
      setBusy(null);
      if (!r?.ok) {
        if (r?.error.code === "forbidden") setRefused(r.error.message);
        toast.show({
          tone: "error",
          message: r?.error.message ?? "Couldn’t confirm the rating. Nothing was saved. Try again.",
        });
        return;
      }
      remember({
        difficulty: r.data.difficulty,
        aiLeverage: r.data.aiLeverage,
        source: r.data.source,
        reasons: shown.reasons,
        confidence: null,
        unsaved: false,
      });
      toast.show({ message: `Rating confirmed on ${task.key}` });
      onConfirmed?.();
      router.refresh();
    });
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby={`diff-${task.id}`} data-testid="difficulty-section">
      <h3 id={`diff-${task.id}`} className="flex items-center gap-1 border-b border-line pb-2 text-md font-medium text-ink">
        Difficulty
        <DifficultyExplain />
      </h3>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span
          className={cx(
            "inline-flex h-6 items-center rounded-xs border px-2",
            shown.source === "lead" ? "border-ink text-ink" : "border-line-strong text-ink-2",
          )}
          data-testid="difficulty-source"
        >
          {shown.source ? SOURCE_LABEL[shown.source] : rated ? "Rated" : "Not rated"}
        </span>
        {shown.confidence ? <span className="text-ink-3">Suggestion confidence: {shown.confidence}</span> : null}
        {shown.unsaved ? <span className="text-ink-3">Not saved: a lead’s rating is kept</span> : null}
      </p>
      {!draft ? (
        <p className="text-sm text-ink-2">{rated ? "Rating not loaded. Reload the page." : "No rating yet."}</p>
      ) : (
        <ul className="flex flex-col">
          {FACTORS.map((f) => {
            const v = draft[f.key];
            const reason = shown.reasons[f.key];
            return (
              <li
                key={f.key}
                className="grid grid-cols-1 gap-1.5 border-b border-line py-2.5 last:border-b-0 min-[560px]:grid-cols-[150px_minmax(0,1fr)] min-[560px]:gap-x-4"
              >
                <span className="flex flex-col">
                  <span className="text-sm text-ink">{f.label}</span>
                </span>
                <div className="flex min-w-0 flex-col gap-1">
                  <Levels name={`${task.id}-${f.key}`} label={f.label} value={v} disabled={!editable} onChange={(n) => setDraft({ ...draft, [f.key]: n })} />
                  <span className="text-sm text-ink-2">{f.anchors[v - 1]}</span>
                  {reason ? <span className="text-xs text-ink-3">Why: {reason}</span> : null}
                </div>
              </li>
            );
          })}
          <li className="grid grid-cols-1 gap-1.5 py-2.5 min-[560px]:grid-cols-[150px_minmax(0,1fr)] min-[560px]:gap-x-4">
            <span className="flex flex-col">
              <span className="text-sm text-ink">AI leverage</span>
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <div role="radiogroup" aria-label="AI leverage" className="flex flex-wrap gap-1.5">
                {AI_LEVERAGE.map((o) => (
                  <Choice key={o.value} name={`${task.id}-ai`} checked={lev === o.value} disabled={!editable} onChange={() => setLev(o.value)}>
                    {o.label}
                  </Choice>
                ))}
              </div>
              <span className="text-sm text-ink-2">{AI_LEVERAGE.find((o) => o.value === lev)?.hint}</span>
            </div>
          </li>
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {canEdit ? (
          <Button size="sm" variant="secondary" disabled={busy !== null} onClick={suggest}>
            {busy === "suggest" ? "Suggesting…" : draft ? "Suggest again" : "Suggest"}
          </Button>
        ) : null}
        {canConfirm && draft && !refused ? (
          <Button size="sm" variant="primary" disabled={busy !== null || !changed} onClick={confirm}>
            {busy === "confirm" ? "Confirming…" : shown.source === "lead" ? "Save rating" : "Confirm rating"}
          </Button>
        ) : null}
        {refused ? <span className="text-sm text-ink-2">{refused}</span> : null}
      </div>
    </section>
  );
}

/** Levels 1-5 as a native radio group drawn as five outlined squares; the chosen level is ink. */
function Levels({ name, label, value, disabled, onChange }: { name: string; label: string; value: number; disabled: boolean; onChange: (n: number) => void }) {
  return (
    <div role="radiogroup" aria-label={`${label}, level 1 to 5`} className="flex gap-1.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <Choice key={n} name={name} checked={value === n} disabled={disabled} onChange={() => onChange(n)} square>
          {n}
        </Choice>
      ))}
    </div>
  );
}

function Choice({
  name,
  checked,
  disabled,
  onChange,
  square,
  children,
}: {
  name: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
  square?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label
      className={cx(
        "num inline-flex h-8 items-center justify-center rounded-xs border text-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink",
        square ? "w-8" : "px-3",
        checked ? "border-ink font-medium text-ink" : "border-line-strong text-ink-3",
        disabled ? (checked ? "" : "opacity-60") : "press cursor-pointer hover:border-ink-3 hover:text-ink",
      )}
    >
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} className="sr-only" />
      {children}
    </label>
  );
}
