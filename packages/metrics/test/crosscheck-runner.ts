/**
 * Cross-check runner for math-ref/crosscheck.py (MATH_SPEC.md section 15).
 *
 * Usage: pnpm --filter @reckon/metrics exec tsx test/crosscheck-runner.ts <cases.json> [<out.json>]
 * Input: {"cases": [{"id", "fn", "input"}]}. Output (default `<cases.json>.out.json`): {id: result}, where a thrown
 * error becomes {"error": true, "message": "..."} so both engines can be compared on rejected input too.
 */
import {
  predictedDone,
  timeInStatus,
  cumulativeFlow,
  littlesLaw,
  waitTimes,
  focus,
  commitment,
  effortMix,
  collaborationNetwork,
  analysePerson,
  analyseTeam,
  ageingWip,
  changePoints,
  criticalPath,
  estimationBias,
  flowEfficiency,
  milestoneForecast,
  personThroughput,
  scoreControlChart,
  scoreInterval,
  taskChance,
  throughputPredictability,
  workConcentration,
  workloadBalance,
  analyzeProject,
  calibration,
  effortUnits,
  leaderboard,
  personLoad,
  scorePerson,
} from "../src/index";
import { partialDuration } from "../src/learned/masked";

declare const process: { argv: string[]; exitCode?: number };

interface FsLike {
  readFileSync(path: string, encoding: "utf8"): string;
  writeFileSync(path: string, data: string, encoding: "utf8"): void;
}

const FNS: Record<string, (input: never) => unknown> = {
  analyzeProject,
  predictedDone: (inp: Parameters<typeof predictedDone>[0] & { dates: string[] }) => predictedDone(inp, inp.dates),
  scorePerson,
  leaderboard,
  calibration,
  effortUnits,
  personLoad,
  scoreInterval,
  estimationBias,
  flowEfficiency,
  scoreControlChart,
  personThroughput,
  taskChance,
  ageingWip,
  milestoneForecast,
  throughputPredictability,
  changePoints,
  workloadBalance,
  workConcentration,
  criticalPath,
  timeInStatus,
  cumulativeFlow,
  littlesLaw,
  waitTimes,
  focus,
  commitment,
  effortMix,
  collaborationNetwork,
  analysePerson,
  analyseTeam,
  partialDuration,
};

const fs = (await import("node:fs" as string)) as FsLike;
const [inPath, outArg] = process.argv.slice(2);
if (!inPath) throw new Error("usage: crosscheck-runner.ts <cases.json> [<out.json>]");
const outPath = outArg ?? `${inPath}.out.json`;
const doc = JSON.parse(fs.readFileSync(inPath, "utf8")) as { cases: { id: string; fn: string; input: unknown }[] };
const out: Record<string, unknown> = {};
for (const c of doc.cases) {
  const fn = FNS[c.fn];
  if (!fn) throw new Error(`unknown fn ${c.fn}`);
  try {
    out[c.id] = JSON.parse(JSON.stringify((fn as (i: unknown) => unknown)(c.input)));
  } catch (e) {
    out[c.id] = { error: true, message: e instanceof Error ? e.message : String(e) };
  }
}
fs.writeFileSync(outPath, JSON.stringify(out), "utf8");
console.log(`crosscheck-runner: ${doc.cases.length} cases -> ${outPath}`);
