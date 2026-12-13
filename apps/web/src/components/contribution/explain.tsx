import type { ReactNode } from "react";
import { HowCalculated, type CalcStep } from "@/components/ui/Popover";
import type { BoardWeights, ContributionRowDTO, ProjectContributionDTO, StandingRowDTO } from "@/server/services/contribution-types";
import { COMPONENT_LABEL, COMPONENT_ORDER, unitsText } from "./format";

/*
 * "How is this calculated?" for Slice 13, in plain words, each naming its MATH_SPEC section. Built only from what the
 * DTO carries; nothing here computes a displayed number.
 */

type Totals = ProjectContributionDTO["totals"];

function Explain({ label, title, formula, steps, section, asOf, footnote }: { label: string; title: ReactNode; formula: ReactNode; steps?: CalcStep[]; section: string; asOf?: string; footnote?: ReactNode }) {
  return <HowCalculated triggerLabel={`How is ${label} calculated?`} title={title} formula={formula} steps={steps} method={`Reckon method, MATH_SPEC ${section}`} asOf={asOf} footnote={footnote} />;
}

const EFFORT_WORDS =
  "Each finished task is worth 3.00 units when it is a typical task. Its rating (scope, novelty, skill, iteration, coordination, risk) and how much AI or tooling helped move that up or down; how long it took against the person's own usual pace, and hand-written code linked to it, can move it a little more.";

export function EarnedExplain({ row, totals, asOf }: { row: ContributionRowDTO; totals: Totals; asOf: string }) {
  return (
    <Explain
      label="earned share"
      title={`Earned share: ${row.percent === null ? "none yet" : `${row.percent}%`}`}
      formula="Difficulty-weighted effort this person delivered, divided by all effort delivered on the project. Shared tasks are split equally between their assignees."
      steps={[
        { label: "Delivered by this person", value: unitsText(row.earnedCu) },
        { label: "Delivered on the project", value: unitsText(totals.total_cu) },
        { label: "Tasks done", value: row.tasksDone },
        ...(row.unlinkedCodeBonusCu ? [{ label: "Bonus for code without a task key", value: unitsText(row.unlinkedCodeBonusCu) }] : []),
      ]}
      section="§26.1"
      asOf={asOf}
      footnote={`${EFFORT_WORDS} Percentages are rounded so that all members add up to exactly 100.`}
    />
  );
}

export function ExpectedExplain({ row, totals, asOf }: { row: ContributionRowDTO; totals: Totals; asOf: string }) {
  return (
    <Explain
      label="expected share"
      title={`Expected share: ${row.expectedPercent === null ? "none" : `${row.expectedPercent}%`}`}
      formula="Effort of every open or finished task assigned to this person, divided by the effort of every task on the project. It is what they carry; the earned share is what they have delivered so far."
      steps={[
        { label: "Assigned to this person", value: unitsText(row.plannedCu) },
        { label: "Planned on the project", value: unitsText(totals.planned_cu) },
      ]}
      section="§26.1"
      asOf={asOf}
    />
  );
}

export function ConfidenceExplain({ row }: { row: ContributionRowDTO }) {
  return (
    <Explain
      label="confidence"
      title="Confidence"
      formula="Low with fewer than 5 finished tasks. Medium when less than half of the delivered effort comes from rated tasks. High otherwise."
      steps={[
        { label: "Tasks done", value: row.tasksDone },
        { label: "From rated tasks", value: unitsText(row.ratedCu) },
        { label: "Delivered", value: unitsText(row.earnedCu) },
      ]}
      section="§26.1"
      footnote={
        row.pace.check === "review"
          ? "This person's pace is outside half to twice the workspace's usual pace. Their ratings may be set too high or too low, or they work unusually fast or slowly. A lead should look; nothing is corrected automatically."
          : undefined
      }
    />
  );
}

export function TotalsExplain({ totals, asOf }: { totals: Totals; asOf: string }) {
  return (
    <Explain
      label="delivered effort"
      title="Delivered effort"
      formula={EFFORT_WORDS}
      steps={[
        { label: "Delivered", value: unitsText(totals.total_cu) },
        { label: "Planned (open and done)", value: unitsText(totals.planned_cu) },
        { label: "Tasks done", value: totals.tasks_done },
        { label: "Rated tasks", value: totals.rated_tasks },
        { label: "Delivered with no assignee", value: unitsText(totals.unassigned_cu) },
      ]}
      section="§25.6 and §26.1"
      asOf={asOf}
      footnote="A task without a rating keeps its plain effort units. A suggested rating counts within limits (at most 4 typical tasks); a lead-confirmed rating has no limit. A task closed in under a minute, or reopened, earns after 24 hours."
    />
  );
}

export function BandExplain() {
  return (
    <Explain
      label="difficulty mix"
      title="Difficulty mix"
      formula="Delivered effort grouped by how hard each task turned out: its rating, corrected by how long it took against the person's own pace. Very light is under half a typical task's difficulty, very hard is twice or more."
      section="§25.6"
    />
  );
}

export function AssessmentExplain() {
  return (
    <Explain
      label="the task assessment"
      title="Task assessment"
      formula="Timeline: 100, minus 15 for every working day finished after the due date. Rework: 100, minus 25 for every round beyond those expected for the task's iteration rating. Score: timeline counts 40, rework 30. With no due date only rework counts."
      section="§25.7"
      footnote="Rounds are counted from status changes: sent back from review, or reopened after done. An entered rework count only replaces it when larger. Customer acceptance is not used."
    />
  );
}

export function ScoreExplain({ row, weights }: { row: StandingRowDTO; weights?: BoardWeights }) {
  const w = weights ?? { output: 40, difficulty: 10, reliability: 25, quality: 15, collaboration: 10 };
  return (
    <Explain
      label="the score"
      title={row.scoreDisplay === null ? "Score" : `Score: ${row.interval.text ?? row.scoreDisplay}`}
      formula="Five parts, each a percentile from 0 to 100 against the other people in the same role family (or the whole organisation when the family has fewer than 5 people). The score is their weighted average. Thin records are pulled toward the group average first, so a few lucky tasks cannot put anyone at either end."
      steps={[
        ...COMPONENT_ORDER.map((c) => ({ label: `${COMPONENT_LABEL[c]} weight`, value: `${w[c]}%` })),
        { label: "Tasks counted", value: row.tasksCounted },
        { label: "Available days", value: row.availableDays },
      ]}
      section="§26.4"
      footnote="Output is difficulty-weighted effort per available day across all projects. Difficulty is the average difficulty of delivered rated work. Reliability is finishing by the due date, quality is little rework, collaboration is reviews and unblocking for others. The range is where the score lands in 8 of 10 resamples of the person's tasks. Ranked from 5 counted tasks and 10 available days; the board shows once 5 people are ranked."
    />
  );
}

export function OutputExplain({ row }: { row: StandingRowDTO }) {
  return (
    <Explain
      label="output and efficiency"
      title="Output and efficiency"
      formula="Output: difficulty-weighted effort delivered across every project, divided by the working days available in the period. Efficiency: the same, counting only tasks with no rework beyond what their rating expected."
      steps={[
        { label: "Delivered", value: unitsText(row.deliveredCu) },
        { label: "Available days", value: row.availableDays },
        ...(row.outputDisplay ? [{ label: "Output per day", value: `${row.outputDisplay} units` }] : []),
        ...(row.efficiencyDisplay ? [{ label: "Right first time per day", value: `${row.efficiencyDisplay} units` }] : []),
      ]}
      section="§26.2 and §26.6"
      footnote="Closing tasks sooner does not raise either number by itself, and efficiency is never above output."
    />
  );
}

export function DifficultyExplain() {
  return (
    <Explain
      label="difficulty"
      title="Difficulty rating"
      formula="Effort = 3.00 units x scope x difficulty x AI. Scope multiplies by 2.5 per level (level 3 is 1). Each other factor raises or lowers effort per level from 3: novelty and skill by 6/5, iteration by 5/4, coordination and risk by 11/10. Partial AI help multiplies by 3/4, heavy by 1/2."
      section="§25.2 and §25.3"
      footnote="A suggestion (from AI or from rules) counts, but its difficulty is held between half and twice typical and the task between a quarter and 4 typical tasks. A lead's confirmed rating has no such limit. Time taken and linked code can then move a task by a bounded amount."
    />
  );
}
