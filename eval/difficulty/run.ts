/**
 * Difficulty rubric evaluation. Run from the repo root:
 *   npx pnpm --filter @reckon/web exec tsx ../../eval/difficulty/run.ts                 (rule path, offline)
 *   ANTHROPIC_API_KEY=... npx pnpm --filter @reckon/web exec tsx ../../eval/difficulty/run.ts   (adds the Claude path)
 * Options: --split dev|holdout|all (default all, reported per split), --json <file>.
 *
 * Metrics per factor: exact agreement, within-1 agreement (|pred - label| <= 1), mean absolute
 * error; ai_leverage exact agreement. Baseline: every factor set to the dev-split median label
 * (ai_leverage to the dev-split mode). Data is synthetic (see tasks.json "note").
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  DIFFICULTY_FACTORS,
  DIFFICULTY_MODEL,
  ruleDifficulty,
  suggestDifficultyBatch,
  type AiLeverage,
  type Difficulty,
  type DifficultyInput,
} from "../../apps/web/src/server/ai/difficulty";

interface LabelledTask {
  id: string;
  domain: string;
  split: "dev" | "holdout";
  input: DifficultyInput;
  label: Difficulty & { ai_leverage: AiLeverage };
}
interface Prediction {
  difficulty: Difficulty;
  ai_leverage: AiLeverage;
}

const file = path.resolve(path.dirname(new URL(import.meta.url).pathname), "tasks.json");
const tasks: LabelledTask[] = JSON.parse(readFileSync(file, "utf8")).tasks;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}
function mode<T>(xs: T[]): T {
  const c = new Map<T, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

const dev = tasks.filter((t) => t.split === "dev");
const baseline: Prediction = {
  difficulty: Object.fromEntries(DIFFICULTY_FACTORS.map((f) => [f, median(dev.map((t) => t.label[f]))])) as Difficulty,
  ai_leverage: mode(dev.map((t) => t.label.ai_leverage)),
};

interface Scores {
  n: number;
  perFactor: Record<string, { exact: number; within1: number; mae: number }>;
  meanExact: number;
  meanWithin1: number;
  meanMae: number;
  aiLeverageExact: number;
}

function score(subset: LabelledTask[], preds: Map<string, Prediction>): Scores {
  const perFactor: Scores["perFactor"] = {};
  for (const f of DIFFICULTY_FACTORS) {
    let exact = 0, within1 = 0, abs = 0;
    for (const t of subset) {
      const d = Math.abs(preds.get(t.id)!.difficulty[f] - t.label[f]);
      if (d === 0) exact++;
      if (d <= 1) within1++;
      abs += d;
    }
    perFactor[f] = { exact: exact / subset.length, within1: within1 / subset.length, mae: abs / subset.length };
  }
  const avg = (k: "exact" | "within1" | "mae") => DIFFICULTY_FACTORS.reduce((s, f) => s + perFactor[f][k], 0) / DIFFICULTY_FACTORS.length;
  const lev = subset.filter((t) => preds.get(t.id)!.ai_leverage === t.label.ai_leverage).length / subset.length;
  return { n: subset.length, perFactor, meanExact: avg("exact"), meanWithin1: avg("within1"), meanMae: avg("mae"), aiLeverageExact: lev };
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
function print(name: string, s: Scores) {
  console.log(`\n${name} (n=${s.n})`);
  console.log("factor        exact   within-1  MAE");
  for (const f of DIFFICULTY_FACTORS) {
    const p = s.perFactor[f];
    console.log(`${f.padEnd(13)} ${pct(p.exact).padStart(6)}  ${pct(p.within1).padStart(7)}  ${p.mae.toFixed(2)}`);
  }
  console.log(`${"mean".padEnd(13)} ${pct(s.meanExact).padStart(6)}  ${pct(s.meanWithin1).padStart(7)}  ${s.meanMae.toFixed(2)}`);
  console.log(`ai_leverage exact: ${pct(s.aiLeverageExact)}`);
}

async function main() {
  const args = process.argv.slice(2);
  const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : undefined;
  const splitArg = args.includes("--split") ? args[args.indexOf("--split") + 1] : "all";
  const splits: [string, LabelledTask[]][] = [
    ["dev", dev],
    ["holdout", tasks.filter((t) => t.split === "holdout")],
    ["all", tasks],
  ].filter(([n]) => splitArg === "all" || n === splitArg) as [string, LabelledTask[]][];

  const methods: Record<string, Map<string, Prediction>> = {
    baseline: new Map(tasks.map((t) => [t.id, baseline])),
    rule: new Map(tasks.map((t) => [t.id, ruleDifficulty(t.input)])),
  };

  const key = process.env.ANTHROPIC_API_KEY?.trim();
  let claudeNote = `Claude path (${DIFFICULTY_MODEL}): not evaluated, ANTHROPIC_API_KEY is not set.`;
  if (key) {
    const batch = await suggestDifficultyBatch(tasks.map((t) => t.input), { apiKey: key, maxCostUsd: Number(process.env.EVAL_MAX_COST_USD ?? 2) });
    methods.claude = new Map(tasks.map((t, i) => [t.id, batch.results[i]]));
    claudeNote = `Claude path (${DIFFICULTY_MODEL}): ${batch.aiCount} answered by Claude, ${batch.ruleCount} fell back to rules (${batch.skippedForCost} for the cost cap), cost $${batch.costUsd.toFixed(4)}.`;
  }

  console.log(`Baseline: ${JSON.stringify(baseline)}`);
  const out: Record<string, Record<string, Scores>> = {};
  for (const [split, subset] of splits) {
    for (const [m, preds] of Object.entries(methods)) {
      const s = score(subset, preds);
      (out[split] ??= {})[m] = s;
      print(`${m} / ${split}`, s);
    }
  }
  console.log(`\n${claudeNote}`);
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ baseline, scores: out, claudeNote }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
