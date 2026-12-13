import { QuantileDots } from "@/components/charts/QuantileDots";
import { BurnUpChart } from "@/components/share/BurnUpChart";
import type { ProjectViewDTO } from "@/server/services/project-view";
import { SectionHead } from "@/components/ui/Stat";
import { formatDay, formatRange } from "./format";
import { forecastWords } from "./forecast-words";
import { Stagger } from "./Stagger";

/**
 * Overview: the burn-up (SH2's chart, the one burn-up in the app: done against total scope, the
 * baseline, and the forecast cone drawn as boundary lines with hatching, never a solid fill) and,
 * beside it, the quantile dot plot for "chance of finishing by date X".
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
  const summary = last
    ? `Burn-up in points from ${formatDay(b.points[0]?.date)} to ${formatDay(last.date)}: ${last.done} of ${last.total} points done.${
        mc?.p50Date && mc.p95Date ? ` Forecast range from ${formatDay(mc.p50Date)} (half of runs) to ${formatDay(mc.p95Date)} (95%).` : ""
      }`
    : "Burn-up: no progress records yet.";
  const target = h.project.targetDate ?? h.plannedFinish;

  return (
    <div className="grid grid-cols-1 gap-x-10 gap-y-8 min-[1024px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Stagger as="section" index={0} className="flex min-w-0 flex-col gap-2">
        <SectionHead
          title="Burn-up"
          meta={
            f.value && !h.done ? (
              <>
                Likely <span className="forecast text-ink-2">{mc?.p50Date && mc.p85Date ? formatRange(mc.p50Date, mc.p85Date) : f.value}</span>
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
        <SectionHead title="Chance of finishing by date" as="h3" />
        {mc && mc.dots.length === 20 ? (
          <QuantileDots dots={mc.dots} targetDate={target} chanceText={mc.chance?.text ?? null} runs={mc.runs} />
        ) : (
          <p className="text-sm text-ink-3">{h.done ? `Finished ${formatDay(h.forecast.date)}` : "No range yet"}</p>
        )}
      </Stagger>
    </div>
  );
}
