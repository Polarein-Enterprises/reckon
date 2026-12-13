/**
 * PRD -> review draft, as a stream of progress events.
 *
 * planner (Claude when a key is set and mode is "auto", else rule-based) -> verify.ts (quotes
 * string-matched, unverifiable tasks become questions, confidence < 0.6 flagged) -> draft.ts (user
 * tasks linked to sections by TF-IDF, duplicates flagged). If Claude fails, the rule-based plan is
 * used and the draft says so. No database access here: the route stores the draft.
 */
import { aiConfigFromEnv, generateAiPlan, type AiAvailability, type PlanClient, type UserContext } from "./ai-plan";
import { buildDraft, type ReviewDraft, type UserTask } from "./draft";
import type { PlanDraft } from "./plan-schema";
import { buildRulePlan, type PrdDoc } from "./rule-plan";
import { verifyPlan } from "./verify";

export const AI_OFF_NOTICE = "AI is off: headings become milestones, list items become tasks.";

export type PipelineStage = "reading" | "planning" | "verifying" | "linking" | "saving";

export type PipelineEvent =
  | { type: "stage"; stage: PipelineStage; message: string }
  | { type: "progress"; message: string }
  | { type: "notice"; message: string }
  | { type: "draft"; draft: ReviewDraft };

export interface PipelineInput {
  title: string;
  startDate: string | null;
  targetDate: string | null;
  team: string[];
  userTasks: UserTask[];
}

export interface PipelineOptions {
  /** "rules" forces the rule-based parser even when a key is set. */
  mode?: "auto" | "rules";
  ai?: AiAvailability;
  client?: PlanClient;
  signal?: AbortSignal;
}

const usd = (n: number) => n.toLocaleString("en", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function* planPrd(doc: PrdDoc, input: PipelineInput, opts: PipelineOptions = {}): AsyncGenerator<PipelineEvent, void, undefined> {
  const ai = opts.ai ?? aiConfigFromEnv();
  const work = doc.tree.sections.filter((s) => s.kind !== "preamble").length;
  yield { type: "stage", stage: "reading", message: `Read ${plural(work, "section")} from the PRD.` };

  let draft: PlanDraft | null = null;
  let notice: string | null = null;
  let usage: ReviewDraft["usage"] = null;
  const useAi = ai.enabled && opts.mode !== "rules";

  if (useAi) {
    yield { type: "stage", stage: "planning", message: `Asking Claude (${ai.config.model}) for a draft plan.` };
    const ctx: UserContext = {
      projectName: input.title,
      startDate: input.startDate,
      targetDate: input.targetDate,
      team: input.team.length ? input.team.join(", ") : null,
      taskList: input.userTasks.length ? input.userTasks.map((t) => `- ${t.title}`).join("\n") : null,
    };
    for await (const ev of generateAiPlan(doc, ctx, { config: ai.config, client: opts.client, signal: opts.signal })) {
      if (ev.type === "estimate") {
        yield { type: "progress", message: `This import costs at most ${usd(ev.worstCaseUsd)} (limit ${usd(ev.capUsd)}).` };
      } else if (ev.type === "thinking") {
        yield { type: "progress", message: "Claude is reading the PRD." };
      } else if (ev.type === "progress") {
        yield { type: "progress", message: `Drafted ${plural(ev.milestones, "milestone")}, ${plural(ev.tasks, "task")} and ${plural(ev.questions, "question")} so far.` };
      } else if (ev.type === "done") {
        draft = ev.draft;
        usage = { inputTokens: ev.usage.inputTokens, outputTokens: ev.usage.outputTokens, costUsd: ev.usage.costUsd };
        const n = ev.plan.milestones.reduce((s, m) => s + m.epics.reduce((x, e) => x + e.tasks.length, 0), 0);
        yield { type: "progress", message: `Claude proposed ${plural(ev.plan.milestones.length, "milestone")} and ${plural(n, "task")} (cost ${usd(ev.usage.costUsd)}${ev.fallbackUsed ? `, answered by ${ev.servedBy}` : ""}).` };
      } else if (ev.type === "error") {
        if (ev.code === "aborted") return;
        notice = `Claude could not plan this PRD: ${ev.message} The plan below comes from the rule-based parser (headings become milestones, list items become tasks).`;
        yield { type: "notice", message: notice };
      }
    }
  } else {
    notice = AI_OFF_NOTICE;
    yield { type: "notice", message: ai.enabled ? "Using the rule-based parser, as asked: headings become milestones, list items become tasks." : AI_OFF_NOTICE };
  }

  if (!draft) {
    yield { type: "stage", stage: "planning", message: "Turning headings into milestones and list items into tasks." };
    draft = buildRulePlan(doc);
    if (useAi === false && ai.enabled) notice = "Rule-based plan, as asked: headings become milestones, list items become tasks.";
  }

  yield { type: "stage", stage: "verifying", message: "Checking every task's quote against the PRD." };
  const verified = verifyPlan(draft, doc, { userContext: [input.startDate, input.targetDate].filter(Boolean).join(" ") || undefined });
  const s = verified.stats;
  const notFound = s.tasksDemoted ? `; ${plural(s.tasksDemoted, "task")} cited text that is not in the PRD and became ${s.tasksDemoted === 1 ? "a question" : "questions"}` : "";
  yield { type: "progress", message: `${s.tasksVerified} of ${plural(s.tasksIn, "task")} quote the PRD word for word${notFound}. ${plural(s.tasksNeedingReview, "task")} flagged for review.` };

  if (input.userTasks.length) yield { type: "stage", stage: "linking", message: `Linking ${plural(input.userTasks.length, "task")} from your list to PRD sections.` };
  const result = buildDraft(verified, doc, { userTasks: input.userTasks, notice, usage });
  if (input.userTasks.length) {
    yield { type: "progress", message: `${result.stats.userTasksMatched} of ${input.userTasks.length} matched a PRD section; ${plural(result.stats.duplicates, "possible duplicate")}.` };
  }
  yield { type: "draft", draft: result };
}
