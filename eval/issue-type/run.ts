/**
 * Issue-type reading of the start-day AI step (MATH_SPEC 27.2.5). Run from the repo root:
 *   npx pnpm --filter @reckon/web exec tsx ../../eval/issue-type/run.ts                        (rules, offline)
 *   ANTHROPIC_API_KEY=... npx pnpm --filter @reckon/web exec tsx ../../eval/issue-type/run.ts  (adds Claude; sends every task's text)
 * Options: --file <set.json> (default eval/issue-type/tasks.json; a set made from real tasks belongs under data/),
 *          --json <file>. EVAL_MAX_COST_USD caps the spend (default 1).
 *
 * Metrics: answered (a type rather than "unclear"), accuracy over all tasks ("unclear" is right only when the label is
 * "unclear"), precision when answered, precision and recall per type. Baseline: always the most common label. Prints ids,
 * never titles.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ISSUE_TYPES, readIssueTypes, ruleIssueType, START_INPUTS_VERSION } from "../../apps/web/src/server/ai/start-inputs";

const LABELS = [...ISSUE_TYPES, "unclear"] as const;
type Label = (typeof LABELS)[number];
const setSchema = z.object({
  tasks: z
    .array(
      z.object({
        id: z.string().min(1),
        input: z.object({ title: z.string().min(1), description: z.string().nullish(), category: z.string().nullish() }),
        label: z.enum(LABELS),
      }),
    )
    .min(1),
});

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
// The filter runs this in apps/web; a relative --file is meant from where the user typed it.
const from = (p: string) => path.resolve(process.env.INIT_CWD ?? process.cwd(), p);
const here = path.dirname(new URL(import.meta.url).pathname);

function score(labels: Label[], preds: Label[]) {
  const n = labels.length;
  const right = labels.filter((l, i) => l === preds[i]).length;
  const said = preds.filter((p) => p !== "unclear").length;
  const saidRight = labels.filter((l, i) => preds[i] !== "unclear" && l === preds[i]).length;
  const perType = Object.fromEntries(
    LABELS.map((k) => {
      const tp = labels.filter((l, i) => l === k && preds[i] === k).length;
      const p = preds.filter((x) => x === k).length;
      const r = labels.filter((x) => x === k).length;
      return [k, { labelled: r, predicted: p, precision: p ? tp / p : null, recall: r ? tp / r : null }];
    }),
  );
  return { n, accuracy: right / n, answered: said / n, precisionWhenAnswered: said ? saidRight / said : null, perType };
}
const pct = (x: number | null) => (x === null ? "    -" : `${(100 * x).toFixed(1)}%`.padStart(6));

async function main() {
  const file = opt("--file");
  const { tasks } = setSchema.parse(JSON.parse(readFileSync(file ? from(file) : path.join(here, "tasks.json"), "utf8")));
  const labels = tasks.map((t) => t.label);
  const top = LABELS.map((l) => [l, labels.filter((x) => x === l).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const methods: Record<string, Label[]> = {
    [`always "${top}"`]: labels.map(() => top),
    rules: tasks.map((t) => ruleIssueType(t.input.title) ?? "unclear"),
  };
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  let note = "Claude: not evaluated, ANTHROPIC_API_KEY is not set.";
  if (key) {
    const r = await readIssueTypes(tasks.map((t) => t.input), { apiKey: key, maxCostUsd: Number(process.env.EVAL_MAX_COST_USD ?? 1) });
    const reasons = [...new Set(r.results.map((x) => x.fallbackReason).filter(Boolean))];
    note = `Claude: ${r.aiCount} of ${tasks.length} answered, the rest by rules${reasons.length ? ` (${reasons.join(" ")})` : ""}; cost $${r.costUsd.toFixed(4)}, $${(r.costUsd / Math.max(1, r.aiCount)).toFixed(5)} per answered task.`;
    // A fallback is not Claude's answer: score only when every task was answered by Claude.
    if (r.aiCount === tasks.length) methods.claude = r.results.map((x) => x.type ?? "unclear");
    else note += " Not scored, because some answers came from the rules.";
  }
  const out: Record<string, ReturnType<typeof score>> = {};
  for (const [name, preds] of Object.entries(methods)) {
    const s = (out[name] = score(labels, preds));
    console.log(`\n${name} (n=${s.n})  accuracy ${pct(s.accuracy)}  answered ${pct(s.answered)}  precision when answered ${pct(s.precisionWhenAnswered)}`);
    if (!name.startsWith("always")) {
      for (const [k, v] of Object.entries(s.perType)) console.log(`  ${k.padEnd(12)} labelled ${String(v.labelled).padStart(3)}  predicted ${String(v.predicted).padStart(3)}  precision ${pct(v.precision)}  recall ${pct(v.recall)}`);
      console.log(`  wrong: ${tasks.filter((t, i) => preds[i] !== t.label).map((t) => t.id).join(" ")}`);
    }
  }
  console.log(`\n${note}\nVersion ${START_INPUTS_VERSION}`);
  const json = opt("--json");
  if (json) writeFileSync(from(json), JSON.stringify({ version: START_INPUTS_VERSION, scores: out, note }, null, 2));
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "failed");
  process.exit(1);
});
