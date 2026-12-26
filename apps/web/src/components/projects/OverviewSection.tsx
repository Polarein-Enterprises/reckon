import { PredictedActualChart } from "@/components/charts/PredictedActualChart";
import { BurnUpChart } from "@/components/share/BurnUpChart";
import type { ProjectViewDTO } from "@/server/services/project-view";
import { SectionHead } from "@/components/ui/Stat";
import { DataGaps } from "./DataGaps";
import { formatDay } from "./format";
import { forecastWords } from "./forecast-words";
import { Stagger } from "./Stagger";

/**
 * Overview: the burn-up (SH2's chart, the one burn-up in the app: done against total scope, the
 * baseline, and the forecast cone drawn as boundary lines with hatching, never a solid fill) and,
 * beside it, predicted and actual work as two lines.
 */
export function OverviewSection({ view }: { view: ProjectViewDTO }) {
  const h = view.header;
  const b = view.burnUp;
  const mc = h.forecasts.monteCarlo;
  const f = forecastWords(h.forecast);
  const burn = {
    points: b.points.map((p) => ({ date: p.date, done: p.plotDone, total: p.plotTotal, planned: p.plotPlanned })),
    baseline: b.baseline.map((p) => ({ date: p.date, planned: p.plotPlanned })),
    cone: b.cone,
    unit: "points" as const,
  };
  const last = b.points[b.points.length - 1];
  const rangeEnd = b.cone?.p95 ? { date: b.cone.p95.date, text: "95%" } : { date: mc?.p85Date ?? null, text: "17 chances in 20" };
  const summary = last
    ? `Burn-up in points from ${formatDay(b.points[0]?.date)} to ${formatDay(last.date)}: ${last.done} of ${last.total} points done.${
        mc?.p50Date && rangeEnd.date ? ` Forecast range from ${formatDay(mc.p50Date)} (even chance) to ${formatDay(rangeEnd.date)} (${rangeEnd.text}).` : ""
      }`
    : "Burn-up: no progress records yet.";
  const target = h.project.targetDate ?? h.plannedFinish;
  const actual = b.points.map((p) => ({ date: p.date, value: p.plotDone }));
  // Up to today what the trained task lengths predicted, then straight on to the forecast finish.
  const finish = h.done ? null : (mc?.p50Date ?? h.forecast.date);
  const predicted = (b.predicted ?? []).map((p) => ({ date: p.date, value: p.plotDone }));
  if (last && finish && finish > h.asOf) {
    if (predicted.length === 0) predicted.push({ date: last.date, value: last.plotDone });
    predicted.push({ date: finish, value: last.plotTotal });
  }
  const sentence = h.done
    ? `Finished ${formatDay(h.forecast.date)}.`
    : h.project.targetDate && h.project.targetDate < h.asOf
      ? `The target date, ${formatDay(h.project.targetDate)}, has passed and work is still open.`
      : mc?.chance && h.project.targetDate
        ? mc.model === "pace" || mc.model === "counts"
          ? `At this pace, a ${mc.chance.text} chance that the open work is finished by ${formatDay(h.project.targetDate)}.`
          : `${mc.chance.text} chance of finishing by ${formatDay(h.project.targetDate)}.`
        : null;

  return (
    <div className="flex flex-col gap-8">
      <DataGaps gaps={view.gaps} projectId={h.project.id} />
      <div className="grid grid-cols-1 gap-x-10 gap-y-8 min-[1024px]:grid-cols-2">
        <Stagger as="section" index={0} className="flex min-w-0 flex-col gap-2">
          <SectionHead
            title="Burn-up"
            meta={
              f.value && !h.done ? (
                <>
                  {f.lead} <span className="forecast text-ink-2">{f.value}</span>
                </>
              ) : undefined
            }
          />
          <BurnUpChart
            burn={burn}
            asOfDate={h.asOf}
            targetDate={target}
            showCone={h.forecasts.primary === "monte_carlo"}
            fallback={h.forecasts.primary !== "monte_carlo" && !h.done && h.forecast.date ? { date: h.forecast.date } : null}
            summary={summary}
            asOfLabel={formatDay(h.asOf)}
          />
        </Stagger>
        <Stagger as="section" index={1} className="flex min-w-0 flex-col gap-2">
          <SectionHead title="Predicted and actual work" as="h3" />
          {actual.length >= 2 ? (
            <PredictedActualChart actual={actual} predicted={predicted} unit="points" asOf={h.asOf} targetDate={target} sentence={sentence} />
          ) : (
            <p className="text-sm text-ink-3">The chart appears after 2 days of progress records.</p>
          )}
        </Stagger>
      </div>
    </div>
  );
}
