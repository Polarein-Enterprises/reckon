import { IconCheck } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";

export type WizardStep = "connect" | "mapping" | "import";

const STEPS: { key: WizardStep; label: string }[] = [
  { key: "connect", label: "Connect" },
  { key: "mapping", label: "Map fields" },
  { key: "import", label: "Import" },
];

/**
 * Where the wizard is: three labels on one hairline. Done steps get a check, the current one ink
 * and weight plus the 2 px underline (the one heavy line DESIGN.md §0.3 allows, as on tabs).
 */
export function Steps({ current }: { current: WizardStep }) {
  const at = STEPS.findIndex((s) => s.key === current);
  return (
    <ol aria-label="Steps" className="flex gap-5 border-b border-line text-sm min-[640px]:gap-8">
      {STEPS.map((s, i) => {
        const state = i < at ? "done" : i === at ? "current" : "todo";
        return (
          <li
            key={s.key}
            aria-current={state === "current" ? "step" : undefined}
            className={cx(
              "-mb-px flex items-center gap-1.5 pb-2.5",
              state === "current" ? "border-b-2 border-ink font-medium text-ink" : "border-b-2 border-transparent",
              state === "done" ? "text-ink-2" : null,
              state === "todo" ? "text-ink-3" : null,
            )}
          >
            {state === "done" ? <IconCheck size={14} aria-hidden /> : <span className="num text-ink-3" aria-hidden>{i + 1}</span>}
            <span>
              {s.label}
              {state === "done" ? <span className="sr-only"> (done)</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
