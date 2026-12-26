import type { HealthLevel } from "@reckon/metrics";
import type { MetricsResult } from "./forecast";
import { buildBurnUp, buildHeader, buildMilestones, type BurnUpDTO } from "./project-view";
import type { SharedProjectDTO, SharedTaskDTO } from "./public-share";
import { Project } from "@reckon/metrics";
import type { Tx } from "../../db/rls";

/**
 * What the public share page may show. Every field is copied by hand from the engine output
 * and the already-redacted `SharedProjectDTO`: nothing is spread, so a field added to an
 * internal DTO later cannot reach a visitor by accident. Names and task titles are never read
 * from the engine result (the engine only carries ids).
 */
export interface SharedProjectView {
  /** ISO instant the page data was read. */
  asOf: string;
  /** Workspace-local date the engine computed as of (YYYY-MM-DD). */
  asOfDate: string;
  options: SharedProjectDTO["options"];
  project: { name: string; status: SharedProjectDTO["project"]["status"]; startDate: string | null; targetDate: string | null };
  dial: {
    /** Engine `progress.text`, shown verbatim. */
    text: string;
    bp: number | null;
    done: boolean;
    /** Planned progress today, 0-100, for the dial's tick. */
    planned: number | null;
    health: HealthLevel;
    manual: boolean;
    stale: boolean;
  };
  healthSentence: string;
  plannedFinish: string | null;
  forecast: {
    primary: string;
    methodName: string | null;
    label: string;
    date: string | null;
    confidence: string | null;
    p50Date: string | null;
    p85Date: string | null;
    p95Date: string | null;
    chanceText: string | null;
    rough: boolean;
    /** The dates come from the trained model: they say when the work open now is finished (MATH_SPEC 28.2). */
    trained: boolean;
  };
  daysAheadText: string | null;
  paceText: string | null;
  explain: {
    asOfNote: string;
    progressMethod: string;
    progressFormula: string;
    progressNotes: string[];
    forecastSentence: string;
    healthSentence: string;
    thresholds: { onTrack: string; atRisk: string; p85OverrunAtRisk: string; staleDays: number };
  };
  /** Absent for dial-and-milestones-only links. */
  burnUp?: {
    points: { date: string; done: number; total: number; planned: number | null }[];
    baseline: { date: string; planned: number }[];
    cone: BurnUpDTO["cone"];
    unit: "points";
  };
  milestones: {
    id: string;
    name: string;
    status: string;
    plannedDue: string | null;
    dueDate: string | null;
    doneText: string;
    items: number;
    doneItems: number;
    overdue: boolean;
  }[];
  taskCounts: { total: number; done: number };
  /** Absent for dial-and-milestones-only links. Titles absent when task details are hidden. */
  tasks?: { id: string; title?: string; status: SharedTaskDTO["status"]; dueDate: string | null; assignees: string[] }[];
}

/** Builds the allow-listed view in the share's own transaction. */
export async function buildSharedView(tx: Tx, dto: SharedProjectDTO, res: MetricsResult): Promise<SharedProjectView> {
  const m = res.metrics;
  const rows = res.built.rows;
  const header = buildHeader(rows, m, res.summary, res.computedAt);
  const ms = buildMilestones(rows, m, new Project(res.built.input), res.built.input.baseline?.milestones ?? []);
  const view: SharedProjectView = {
    asOf: dto.asOf,
    asOfDate: m.as_of,
    options: dto.options,
    project: {
      name: dto.project.name,
      status: dto.project.status,
      startDate: dto.project.startDate,
      targetDate: dto.project.targetDate,
    },
    dial: {
      text: header.progressText,
      bp: header.progressBp,
      done: header.done,
      planned: header.planned?.bp != null ? header.planned.bp / 100 : null,
      health: header.health.level,
      manual: header.manual.isManual,
      stale: header.health.stale,
    },
    healthSentence: header.health.sentence,
    plannedFinish: header.plannedFinish,
    forecast: {
      primary: header.forecast.primary,
      methodName: header.forecast.methodName,
      label: header.forecast.label,
      date: header.forecast.date,
      confidence: header.forecast.confidence,
      p50Date: header.forecast.p50Date,
      p85Date: header.forecast.p85Date,
      p95Date: header.forecast.p95Date,
      chanceText: header.forecast.chanceText,
      rough: header.forecast.rough,
      trained: header.forecasts.monteCarlo?.model === "pace" || header.forecasts.monteCarlo?.model === "counts",
    },
    daysAheadText: header.daysAhead.text,
    paceText: header.pace.text,
    explain: {
      asOfNote: m.explain.as_of_note,
      progressMethod: m.explain.progress.method,
      progressFormula: m.explain.progress.formula,
      progressNotes: [...m.explain.progress.notes],
      forecastSentence: m.explain.forecast.sentence,
      healthSentence: m.explain.health.sentence,
      thresholds: {
        onTrack: m.explain.health.thresholds.spi_on_track,
        atRisk: m.explain.health.thresholds.spi_at_risk,
        p85OverrunAtRisk: m.explain.health.thresholds.p85_overrun_at_risk,
        staleDays: m.explain.health.thresholds.stale_days,
      },
    },
    milestones: ms.map((x) => ({
      id: x.id,
      name: x.name,
      status: x.status,
      plannedDue: x.baselineDueDate,
      dueDate: x.dueDate,
      doneText: x.progress.text,
      items: x.items,
      doneItems: x.doneItems,
      overdue: x.overdue,
    })),
    taskCounts: { total: dto.summary.taskCount, done: dto.summary.doneCount },
  };
  if (dto.options.dialAndMilestonesOnly) return view;

  const bu = await buildBurnUp(tx, rows, m, new Project(res.built.input));
  const points = bu.points.map((p) => ({ date: p.date, done: p.plotDone, total: p.plotTotal, planned: p.plotPlanned }));
  // The engine's own numbers for the as-of day, when the daily snapshot has not been written yet.
  if (points.length === 0 || (points[points.length - 1] as { date: string }).date < m.as_of) {
    points.push({ date: m.as_of, done: m.progress.done_c / 100, total: m.progress.total_c / 100, planned: null });
  }
  view.burnUp = {
    points,
    baseline: bu.baseline.map((b) => ({ date: b.date, planned: b.plotPlanned })),
    cone: bu.cone
      ? {
          from: { date: bu.cone.from.date, doneC: bu.cone.from.doneC },
          p50: bu.cone.p50 && { date: bu.cone.p50.date, totalC: bu.cone.p50.totalC },
          p85: bu.cone.p85 && { date: bu.cone.p85.date, totalC: bu.cone.p85.totalC },
          p95: bu.cone.p95 && { date: bu.cone.p95.date, totalC: bu.cone.p95.totalC },
        }
      : null,
    unit: "points",
  };
  if (dto.tasks) {
    view.tasks = dto.tasks.map((t) => ({
      id: t.id,
      ...(t.title === undefined ? {} : { title: t.title }),
      status: t.status,
      dueDate: t.dueDate,
      assignees: t.assignees,
    }));
  }
  return view;
}
