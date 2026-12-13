"use client";

import { Popover } from "@/components/ui/Popover";
import type { ComponentDTO } from "@/server/services/score-types";

const WORDS: Record<string, string> = {
  delivery: "Effort units you finished in the period, divided by the effort units assigned to you in it.",
  reliability: "Effort-weighted share of your tasks that were finished by their due date. A due date moved by a lead before it passed counts as the new date.",
  estimate_accuracy: "How close each delivered task’s cycle time was to the typical time for a task of that size (twice as long and half as long both score 50).",
  quality: "Share of delivered effort that was never reopened after it was marked done.",
  collaboration: "Reviews you finished and blockers you cleared on other people’s tasks, plus check-ins posted on time (an even split when check-ins are expected).",
};

/** "How is this calculated?": the formulas in plain words, with this workspace's weights. */
export function HowScoreWorks({ components, minTasks = 5 }: { components: ComponentDTO[]; minTasks?: number }) {
  return (
    <Popover
      trigger={
        <button type="button" className="text-sm text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink">
          How is this calculated?
        </button>
      }
      className="max-h-[75vh] w-[min(28rem,calc(100vw-24px))] overflow-auto"
    >
      <p className="text-base font-medium">How your score is calculated</p>
      <p className="mt-2 text-ink-2">
        Five parts, each from 0 to 100. The score is their weighted average, rounded to a whole number. A part with nothing to measure this period is left out and the other weights are scaled up to fill its place.
      </p>
      <ul className="mt-3 divide-y divide-line border-y border-line">
        {components.map((c) => (
          <li key={c.key} className="py-2.5">
            <p className="flex items-baseline justify-between gap-3">
              <span className="font-medium text-ink">{c.label}</span>
              <span className="num text-ink-2">{c.weight}% of the score</span>
            </p>
            <p className="mt-1 text-ink-2">{WORDS[c.key]}</p>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-ink-2">
        Effort units: a task’s size (or points) is rescaled inside its own project so the project’s middle task is 3 units, and no task is worth more than 13. A task closed within a minute of creation, or reopened, earns nothing until it has stayed done for 24 hours. When a task has several assignees they split its units.
      </p>
      <p className="mt-2 text-ink-2">With fewer than {minTasks} tasks in the period the score is shown with a note, because a few tasks can swing it a lot.</p>
      <p className="mt-2 text-xs text-ink-3">Weights are a workspace setting. Any manual adjustment is listed as its own line with its reason.</p>
    </Popover>
  );
}
