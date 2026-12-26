import type { ReactNode } from "react";
import type { CalcStep } from "@/components/ui/Popover";
import type { CalibrationDTO } from "@/server/services/calibration";
import type { BaselineDTO } from "@/server/services/dto";
import type { ProjectHeaderDTO } from "@/server/services/project-view";
import { formatDay, humanizeDates, plural, sentenceCase } from "./format";

/*
 * "How is this calculated?" panels, built only from what the engine returned (`header.explain`
 * and the header numbers): inputs used, which tasks, as-of, method and thresholds, in plain words.
 * Nothing here computes a displayed number; counts are lengths of the engine's id lists.
 */

export type TaskTitles = ReadonlyMap<string, string>;

export interface ExplainProps {
  title: ReactNode;
  formula?: ReactNode;
  steps?: CalcStep[];
  method?: ReactNode;
  asOf?: ReactNode;
  footnote?: ReactNode;
}

const WEEKDAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Mon–Fri" for a contiguous run, else "Mon, Wed, Fri". */
function weekdays(days: number[]): string {
  const s = [...days].sort((a, b) => a - b);
  const contiguous = s.every((d, i) => i === 0 || d === (s[i - 1] as number) + 1);
  return contiguous && s.length > 2 ? `${WEEKDAYS[s[0] as number]}–${WEEKDAYS[s[s.length - 1] as number]}` : s.map((d) => WEEKDAYS[d]).join(", ");
}

function calendarLine(h: ProjectHeaderDTO): string {
  const i = h.explain.inputs;
  const hol = i.holidays.length ? `, ${plural(i.holidays.length, "holiday")} skipped` : ", no holidays set";
  return `Working days ${weekdays(i.working_weekdays)}${hol}.`;
}

/** Up to `max` task titles from ids, then "and N more". */
function titleList(ids: readonly string[], titles: TaskTitles, max = 4): string {
  const named = ids.map((id) => titles.get(id)).filter((t): t is string => !!t);
  if (named.length === 0) return "";
  const head = named.slice(0, max).map((t) => `“${t}”`).join(", ");
  return named.length > max ? `${head} and ${named.length - max} more` : head;
}

const fraction = (s: string) => {
  const [n, d = "1"] = s.split("/");
  return d === "1" ? n : `${n}/${d}`;
};

export function progressExplain(h: ProjectHeaderDTO, titles: TaskTitles, asOf: string): ExplainProps {
  const p = h.explain.progress;
  const steps: CalcStep[] = [
    { label: "Points done", value: `${h.points.done} of ${h.points.total}` },
    { label: "Tasks done", value: `${p.done_ids.length} of ${p.work_item_ids.length}` },
  ];
  if (p.unestimated_ids.length) steps.push({ label: "Without an estimate", value: p.unestimated_ids.length });
  if (p.partial_credit.length) steps.push({ label: "Credited through subtasks", value: p.partial_credit.length });
  if (p.cancelled_ids.length) steps.push({ label: "Cancelled, left out", value: p.cancelled_ids.length });
  if (h.planned) steps.push({ label: "Planned by today", value: h.planned.text });
  const unest = titleList(p.unestimated_ids, titles);
  return {
    title: `Progress: ${h.progressText}`,
    formula: p.formula,
    steps,
    method: "Rounded down, so it never shows 100% while work is left",
    asOf,
    footnote: (
      <>
        {p.notes.map((n) => (
          <span key={n} className="block">
            {humanizeDates(n)}
          </span>
        ))}
        {unest ? <span className="mt-1 block">Without an estimate: {unest}.</span> : null}
        <span className="mt-1 block">Subtasks count only through their parent.</span>
      </>
    ),
  };
}

export function healthExplain(h: ProjectHeaderDTO, asOf: string): ExplainProps {
  const e = h.explain.health;
  const th = e.thresholds;
  const overrun = Number(th.p85_overrun_at_risk.split("/")[0]) / Number(th.p85_overrun_at_risk.split("/")[1] ?? 1);
  const steps: CalcStep[] = [];
  const against = (k: number) => (k === 0 ? "On the target" : `${plural(Math.abs(k), "working day")} ${k > 0 ? "after" : "before"} the target`);
  const trained = h.prediction === "ml";
  const dated = e.p50_overrun_days !== null;
  if (e.p50_overrun_days !== null) steps.push({ label: "Even chance", value: against(e.p50_overrun_days) });
  if (e.p70_overrun_days !== null) steps.push({ label: "7 chances in 10", value: against(e.p70_overrun_days) });
  if (!trained && e.p85_overrun_days !== null) steps.push({ label: "85% forecast against target", value: against(e.p85_overrun_days) });
  if (e.spi_t_display) steps.push({ label: "Pace, SPI(t)", value: `${e.spi_t_display}×` });
  steps.push({ label: "Stale after", value: plural(th.stale_days, "working day") });
  return {
    title: h.done ? "Health: done" : `Health: ${humanizeDates(e.sentence)}`,
    formula: trained ? (
      dated ? "Compares the finish date at this pace with the target date. The last few tasks often take longer." : "There is no finish date to compare with a target date, so the pace against the plan decides, where there is a plan."
    ) : (
      <>
        One signal decides, in this order: the 85% forecast against the target date, then the pace against the plan (SPI(t)), then the rough estimate. The
        other signal is listed below for comparison.
      </>
    ),
    steps,
    method: trained
      ? dated
        ? "On track: at least 7 chances in 10 of finishing the open work by the target. At risk: an even chance or a little better. Off track: less than an even chance"
        : `On track: the pace is ${th.spi_on_track}× the plan or more. At risk: from ${th.spi_at_risk}×. Off track: slower`
      : `On track: the 85% forecast is on or before the target, or the pace is ${th.spi_on_track}× or more. At risk: up to ${Math.round(overrun * 100)}% of the schedule late, or a pace from ${th.spi_at_risk}×. Off track: worse`,
    asOf,
    footnote: `Nothing changed for ${plural(h.health.idleWorkingDays, "working day")}; last activity ${formatDay(h.health.lastActivity)}.`,
  };
}

export function plannedExplain(h: ProjectHeaderDTO, baseline: BaselineDTO | null, asOf: string): ExplainProps {
  const s = h.explain.schedule;
  if (!s.available) {
    return {
      title: "Planned finish",
      formula: humanizeDates(s.reason ?? "There is no baseline plan with dates yet."),
      footnote: "A baseline is frozen when the project is created with dates, and again when you re-baseline with a reason.",
      asOf,
    };
  }
  const steps: CalcStep[] = [
    { label: "Tasks in the plan", value: s.plannable.length },
    { label: "Planned finish", value: formatDay(h.plannedFinish) },
  ];
  if (h.project.targetDate) steps.push({ label: "Target date", value: formatDay(h.project.targetDate) });
  if (h.planned) steps.push({ label: "Planned by today", value: h.planned.text });
  if (s.descoped_ids.length) steps.push({ label: "Removed since the plan", value: s.descoped_ids.length });
  return {
    title: "Planned finish",
    formula: "The date the baseline plan finishes: each planned task is due by its own due date (or spread across its milestone when it has none).",
    steps,
    method: baseline ? `Baseline version ${baseline.version}, frozen ${formatDay(baseline.createdAt.slice(0, 10))}${baseline.reason ? `: ${baseline.reason}` : ""}` : "Baseline plan",
    asOf,
    footnote: (
      <>
        {s.notes
          .filter((n) => !n.startsWith("Classic SPI"))
          .map((n) => (
            <span key={n} className="block">
              {humanizeDates(n)}
            </span>
          ))}
      </>
    ),
  };
}

/** Why the learned finish-date model (MATH_SPEC 27.1) was not used; the factor applies instead. */
const LEARNED_NOT_USED: Record<string, string> = {
  learned_too_few_done: "Not used yet: needs 5 finished tasks",
  learned_too_few_remaining: "Not used: fewer than 3 tasks left",
  learned_no_recent_completions: "Not used: nothing finished in the last 60 working days",
  learned_runs_unfinished: "Not used: some runs never finish",
};

export function forecastExplain(h: ProjectHeaderDTO, cal: CalibrationDTO, asOf: string): ExplainProps {
  const fe = h.explain.forecast;
  const fc = h.forecasts;
  const remaining = h.points.totalC - h.points.doneC;
  const remainingText = `${Math.floor(remaining / 100)}${remaining % 100 ? `.${String(remaining % 100).padStart(2, "0").replace(/0$/, "")}` : ""} points`;
  const steps: CalcStep[] = [];
  let method = h.forecast.methodName ?? "No forecast";
  if (fc.primary === "monte_carlo" && fc.monteCarlo) {
    const mc = fc.monteCarlo;
    steps.push({ label: "Work left", value: remainingText });
    const simulated = mc.model === null || mc.model === "release";
    if (simulated) {
      steps.push({ label: "Simulated runs", value: mc.runs.toLocaleString("en-GB") });
      steps.push({ label: "History used", value: `${mc.windowDays} working days` });
    }
    steps.push({ label: "Even chance by", value: <span className="forecast">{formatDay(mc.p50Date)}</span> });
    steps.push({ label: "17 chances in 20 by", value: <span className="forecast">{formatDay(mc.p85Date) || "beyond 8 years"}</span> });
    if (simulated) steps.push({ label: "19 chances in 20 by", value: <span className="forecast">{formatDay(mc.p95Date)}</span> });
    if (mc.chance && h.project.targetDate) steps.push({ label: `Chance by ${formatDay(h.project.targetDate)}`, value: <span className="forecast">{mc.chance.text}</span> });
    if (mc.correction === "learned") {
      steps.push({ label: "Model", value: simulated ? "Trained on finished releases in public Jira projects" : "Trained on 17,891 releases in public Jira projects, finished or not" });
      if (mc.beyondTraining) steps.push({ label: "Note", value: "Unlike the projects the dates were tested on, so the dates are less certain" });
    } else {
      steps.push({ label: "Calibration factor", value: `${fraction(mc.calibrationFactor)}, ${mc.calibrationSource}` });
      const why = LEARNED_NOT_USED[mc.correctionNote ?? ""];
      if (why) steps.push({ label: "Learned model", value: why });
    }
    if (simulated) method = `${method}${fe.monte_carlo?.scope_sampling ? ", scope growth sampled" : ", scope growth not sampled"}`;
  } else if (fc.primary === "ev_pace" && fc.evPace) {
    steps.push({ label: "Pace, SPI(t)", value: `${fc.evPace.paceDisplay ?? "—"}×` });
    steps.push({ label: "Done by", value: <span className="forecast">{formatDay(fc.evPace.date) || "beyond 8 years"}</span> });
  } else if (fc.primary === "ewma" && fc.ewma) {
    steps.push({ label: "Work left", value: remainingText });
    steps.push({ label: "Recent rate", value: `${fc.ewma.pointsPerWeek} points a week` });
    steps.push({ label: "Around", value: <span className="forecast">{formatDay(fc.ewma.date) || "beyond 8 years"}</span> });
  }
  return {
    title: h.done ? "Finished" : "Forecast finish",
    formula: humanizeDates(fe.sentence),
    steps,
    method,
    asOf,
    footnote: (
      <>
        {calendarLine(h)} {fc.primary === "monte_carlo"
          ? fc.monteCarlo?.model === "pace"
            ? "It goes by how fast tasks were finished lately and how many are open. On releases of 2021 in public projects, the even-chance date held in 52 of 100 forecasts and the later one in 87. It did less well for work over 90% done, where the later date held in 80."
            : fc.monteCarlo?.model === "counts"
            ? "A rough estimate: most finished tasks have no finish date or were added already finished, so it goes only by the number of tasks and their age. On releases of 2021 in public projects, the even-chance date held in 48 of 100 forecasts and the later one in 82."
            : fc.monteCarlo?.correction === "learned"
            ? "Each run replays real days from the recent history until the remaining points are done. A model learned from finished releases then sets the 50%, 85% and 95% dates, keeping the runs' order; dates are working days after today."
            : "Each run replays real days from the recent history until the remaining points are done; dates are working days after today."
          : null}
        {fc.primary === "ewma" ? " A rough estimate: a range appears after 10 completed tasks or 3 weeks of history." : null}
        <span className="mt-1 block">{cal.text}</span>
      </>
    ),
  };
}

export function paceExplain(h: ProjectHeaderDTO, asOf: string): ExplainProps {
  const s = h.explain.schedule;
  if (!s.available) {
    return { title: "Against plan", formula: humanizeDates(s.reason ?? "There is no baseline plan with dates yet."), asOf };
  }
  const steps: CalcStep[] = [];
  if (h.daysAhead.text) steps.push({ label: "Result", value: sentenceCase(h.daysAhead.text) });
  if (h.pace.spiTDisplay) steps.push({ label: "Pace, SPI(t)", value: `${h.pace.spiTDisplay}×` });
  if (h.pace.classicSpiDisplay) steps.push({ label: "Classic SPI", value: h.pace.classicSpiDisplay });
  if (h.planned) steps.push({ label: "Planned by today", value: h.planned.text });
  steps.push({ label: "Done today", value: h.progressText });
  const th = h.explain.health.thresholds;
  return {
    title: "Ahead of or behind plan",
    formula:
      "Earned schedule: find the day in the baseline plan by which the work done now was due. Days ahead is that day minus the working days elapsed; pace is the ratio of the two.",
    steps,
    method: `Working days. Pace of ${th.spi_on_track}× or more counts as on track, from ${th.spi_at_risk}× at risk`,
    asOf,
    footnote: "Classic SPI drifts to 1.00 at the end of every project, even a late one, so the pace shown uses earned schedule.",
  };
}
