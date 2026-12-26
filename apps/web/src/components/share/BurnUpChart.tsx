import { scaleLinear, scaleUtc } from "d3-scale";
import { line, curveStepAfter } from "d3-shape";
import type { SharedProjectView } from "@/server/services/shared-view";
import { dayMs, shortDate } from "./format";

/**
 * Burn-up (DESIGN.md section 12): done points against total scope over time, the baseline plan,
 * today, the target date, and the forecast cone from today's done value to the P50, P85 and P95
 * finish dates. Trained dates (MATH_SPEC 28.2) have no P95, because nothing beyond P85 is tested: the band and the axis
 * then end at P85. No fills: the band is bounded by hairlines and hatched. Without a Monte
 * Carlo forecast, the fallback method's single date is drawn as one dashed line, "Rough estimate".
 * A screen-reader table of the series is always in the page; "Show as table" shows the same table.
 *
 * Server-rendered SVG, no client JavaScript. Two viewBoxes (phone and desktop) are rendered and
 * switched with CSS, so text stays near its real size instead of scaling with the width.
 */
type Burn = NonNullable<SharedProjectView["burnUp"]>;
interface Props {
  burn: Burn;
  asOfDate: string;
  targetDate: string | null;
  /** Fallback methods draw no cone. */
  showCone: boolean;
  /** The fallback forecast (SPI(t) or EWMA) when there is no cone: one likely finish date. */
  fallback?: { date: string } | null;
  /** Accessible summary, plain words. */
  summary: string;
}

const SIZES = {
  phone: { w: 360, h: 290, l: 34, r: 14, t: 30, b: 28 },
  wide: { w: 720, h: 340, l: 40, r: 26, t: 30, b: 30 },
} as const;

function Chart({ burn, asOfDate, targetDate, showCone, fallback, size, id, summary }: Props & { size: keyof typeof SIZES; id: string }) {
  const { w, h, l, r, t, b } = SIZES[size];
  const pts = burn.points;
  const cone = showCone ? burn.cone : null;
  const coneEnds = cone ? [cone.p50, cone.p85, cone.p95].filter((x): x is { date: string; totalC: number } => !!x) : [];
  const rough = !cone && fallback?.date && fallback.date > asOfDate ? fallback.date : null;

  const xs: number[] = [dayMs(pts[0]?.date ?? asOfDate), dayMs(asOfDate)];
  for (const p of burn.baseline) xs.push(dayMs(p.date));
  for (const c of coneEnds) xs.push(dayMs(c.date));
  if (targetDate) xs.push(dayMs(targetDate));
  if (rough) xs.push(dayMs(rough));
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const total = Math.max(...pts.map((p) => p.total), 1, ...burn.baseline.map((p) => p.planned), ...coneEnds.map((c) => c.totalC / 100));
  const x = scaleUtc().domain([new Date(x0), new Date(x1)]).range([l, w - r]);
  const y = scaleLinear().domain([0, total]).nice(4).range([h - b, t]);
  const yTicks = y.ticks(4);
  const xTicks = x.ticks(size === "phone" ? 3 : 5);
  const mon = (d: Date) => shortDate(d.toISOString());

  const px = (iso: string) => x(dayMs(iso));
  const stepScope = line<Burn["points"][number]>().x((p) => px(p.date)).y((p) => y(p.total)).curve(curveStepAfter);
  const doneLine = line<Burn["points"][number]>().x((p) => px(p.date)).y((p) => y(p.done));
  const plan = line<Burn["baseline"][number]>().x((p) => px(p.date)).y((p) => y(p.planned));

  const last = pts[pts.length - 1];
  const todayX = px(asOfDate);
  const doneNow = cone ? cone.from.doneC / 100 : last?.done ?? 0;
  const scopeNow = last?.total ?? 0;
  const coneFrom: [number, number] = [todayX, y(doneNow)];
  const topY = y(coneEnds[0] ? coneEnds[0].totalC / 100 : scopeNow);
  const p50 = cone?.p50 ? ([px(cone.p50.date), topY] as [number, number]) : null;
  const p85 = cone?.p85 ? ([px(cone.p85.date), topY] as [number, number]) : null;
  const p95 = cone?.p95 ? ([px(cone.p95.date), topY] as [number, number]) : null;
  const end = p95 ?? p85;
  const targetX = targetDate ? px(targetDate) : null;
  // Two dates close together: their labels go on separate lines.
  const close = targetX !== null && Math.abs(targetX - todayX) < 130;
  const roughEnd: [number, number] | null = rough ? [px(rough), y(scopeNow)] : null;
  const font = size === "phone" ? 11 : 12;
  const lastPlan = burn.baseline[burn.baseline.length - 1];

  return (
    <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-labelledby={`${id}-t`} className="block h-auto w-full" data-testid="burnup-svg">
      <title id={`${id}-t`}>{summary}</title>
      <defs>
        <pattern id={`${id}-hatch`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="5" stroke="var(--series-1)" strokeWidth="1" strokeOpacity="0.55" />
        </pattern>
      </defs>
      <g fontSize={font} fill="var(--ink-2)" style={{ fontVariantNumeric: "tabular-nums" }}>
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={l} x2={w - r} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth="1" />
            <text x={l - 6} y={y(v)} textAnchor="end" dominantBaseline="central">{v}</text>
          </g>
        ))}
        {xTicks.map((d) => (
          <text key={d.getTime()} x={x(d)} y={h - 8} textAnchor="middle">{mon(d)}</text>
        ))}
      </g>

      {targetX !== null ? (
        <g>
          <line x1={targetX} x2={targetX} y1={t} y2={h - b} stroke="var(--ink-2)" strokeWidth="1" strokeDasharray="4 4" />
          <text x={targetX} y={close ? t - 21 : t - 18} textAnchor={targetX > w - 80 ? "end" : "middle"} fontSize={font} fill="var(--ink-2)">
            Target {shortDate(targetDate, asOfDate)}
          </text>
        </g>
      ) : null}
      <line x1={todayX} x2={todayX} y1={close ? t - 5 : t - 8} y2={h - b} stroke="var(--line-strong)" strokeWidth="1" />
      <text x={todayX} y={close ? t - 8 : t - 12} textAnchor={todayX > w - 40 ? "end" : "middle"} fontSize={font} fill="var(--ink-2)">Today</text>

      {burn.baseline.length > 1 ? (
        <g>
          <path d={plan(burn.baseline) ?? ""} fill="none" stroke="var(--ink-2)" strokeWidth="1" strokeDasharray="4 4" />
          {lastPlan ? (
            <text x={px(lastPlan.date) - 4} y={y(lastPlan.planned) + 14} textAnchor="end" fontSize={font} fill="var(--ink-2)">Plan</text>
          ) : null}
        </g>
      ) : null}

      {p50 && end ? (
        <g>
          <polygon points={`${coneFrom.join(",")} ${p50.join(",")} ${end.join(",")}`} fill={`url(#${id}-hatch)`} stroke="var(--series-1)" strokeOpacity="0.5" strokeWidth="1" strokeLinejoin="round" />
        </g>
      ) : null}
      {p85 ? <line x1={coneFrom[0]} y1={coneFrom[1]} x2={p85[0]} y2={p85[1]} stroke="var(--series-1)" strokeWidth="1" strokeDasharray="4 3" /> : null}
      {p50 ? <line x1={coneFrom[0]} y1={coneFrom[1]} x2={p50[0]} y2={p50[1]} stroke="var(--series-1)" strokeWidth="1.5" /> : null}
      {p50 ? <text x={p50[0] - 4} y={p50[1] - 7} textAnchor="end" fontSize={font} fontStyle="italic" fill="var(--ink-2)">50%</text> : null}
      {p85 ? <text x={p85[0]} y={p85[1] - 7} textAnchor="middle" fontSize={font} fontStyle="italic" fill="var(--ink-2)">85%</text> : null}
      {p95 && p85 && Math.abs(p95[0] - p85[0]) > 26 ? <text x={p95[0]} y={p95[1] - 7} textAnchor="end" fontSize={font} fontStyle="italic" fill="var(--ink-2)">95%</text> : null}

      {roughEnd ? (
        <g>
          <line x1={coneFrom[0]} y1={coneFrom[1]} x2={roughEnd[0]} y2={roughEnd[1]} stroke="var(--series-1)" strokeWidth="1.5" strokeDasharray="4 4" />
          <text x={roughEnd[0] - 4} y={roughEnd[1] + 16} textAnchor="end" fontSize={font} fontStyle="italic" fill="var(--ink-2)">
            Rough estimate
          </text>
        </g>
      ) : null}
      <path d={stepScope(pts) ?? ""} fill="none" stroke="var(--ink-2)" strokeWidth="1.5" strokeLinejoin="round" />
      <path d={doneLine(pts) ?? ""} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      {last ? <circle cx={todayX} cy={y(last.done)} r="4" fill="var(--series-1)" stroke="var(--canvas)" strokeWidth="1.5" /> : null}
      <text x={l} y={t - 18} fontSize={font} fill="var(--ink-2)">Points</text>
    </svg>
  );
}

export function BurnUpChart(props: Props & { asOfLabel: string }) {
  const { burn } = props;
  const enough = burn.points.length >= 3;
  return (
    <figure className="m-0" aria-label="Burn-up chart">
      <div className="flex items-baseline justify-between gap-4">
        <figcaption className="text-sm text-ink-2">Done points against total scope</figcaption>
        <p className="text-xs text-ink-3">Points · As of {props.asOfLabel}</p>
      </div>
      {enough ? (
        <>
          <div className="mt-3 sm:hidden"><Chart {...props} size="phone" id="bu-s" /></div>
          <div className="mt-3 hidden sm:block"><Chart {...props} size="wide" id="bu-w" /></div>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-ink-2" aria-label="Chart key">
            <Key><svg width="22" height="8" aria-hidden><line x1="0" x2="22" y1="4" y2="4" stroke="var(--series-1)" strokeWidth="2" /></svg>Done</Key>
            <Key><svg width="22" height="8" aria-hidden><line x1="0" x2="22" y1="4" y2="4" stroke="var(--ink-2)" strokeWidth="1.5" /></svg>Total scope</Key>
            {burn.baseline.length > 1 ? <Key><svg width="22" height="8" aria-hidden><line x1="0" x2="22" y1="4" y2="4" stroke="var(--ink-2)" strokeWidth="1" strokeDasharray="4 3" /></svg>Plan</Key> : null}
            {!props.showCone && props.fallback?.date && props.fallback.date > props.asOfDate ? <Key><svg width="22" height="8" aria-hidden><line x1="0" x2="22" y1="4" y2="4" stroke="var(--series-1)" strokeWidth="1.5" strokeDasharray="4 4" /></svg><i>Rough estimate, not enough history yet</i></Key> : null}
            {props.showCone && burn.cone ? <Key><svg width="22" height="10" aria-hidden><defs><pattern id="key-h" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="4" stroke="var(--series-1)" strokeOpacity=".55" /></pattern></defs><rect x=".5" y=".5" width="21" height="9" fill="url(#key-h)" stroke="var(--series-1)" strokeOpacity=".5" /></svg><i>Forecast range, 50% to {burn.cone.p95 ? "95%" : "85%"}</i></Key> : null}
          </ul>
        </>
      ) : (
        <p className="mt-3 max-w-prose text-base text-ink-2">
          Not enough history to draw a trend. The chart appears after 3 days of progress records
          {burn.points[0] ? `; the first is from ${shortDate(burn.points[0].date)}` : ""}.
        </p>
      )}
      {enough ? (
        <>
          {/* Always in the page for screen readers; the details below show the same table on request. */}
          {/* sr-only on a wrapper: a table ignores height and overflow, so sr-only on the table itself
              still adds its full height to the page. */}
          <div className="sr-only">
            <SeriesTable {...props} />
          </div>
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-ink-2 hover:text-ink">Show as table</summary>
            <div className="mt-2 max-h-72 overflow-auto" aria-hidden>
              <SeriesTable {...props} />
            </div>
          </details>
        </>
      ) : null}
    </figure>
  );
}

function Key({ children }: { children: React.ReactNode }) {
  return <li className="inline-flex items-center gap-2">{children}</li>;
}

/** The chart's numbers: one row per day of history, plus the forecast in the caption. */
function SeriesTable({ burn, asOfDate, summary, className }: Props & { className?: string }) {
  return (
    <table className={className ?? "w-full border-collapse text-left tabular-nums"}>
      <caption className="sr-only">{summary}</caption>
      <thead>
        <tr className="text-ink-3">
          <th scope="col" className="py-1.5 pr-4 font-medium">Date</th>
          <th scope="col" className="py-1.5 pr-4 text-right font-medium">Done (points)</th>
          <th scope="col" className="py-1.5 text-right font-medium">Total scope (points)</th>
        </tr>
      </thead>
      <tbody>
        {burn.points.map((p) => (
          <tr key={p.date} className="border-t border-line">
            <td className="py-1.5 pr-4">{shortDate(p.date, asOfDate)}</td>
            <td className="py-1.5 pr-4 text-right">{p.done}</td>
            <td className="py-1.5 text-right">{p.total}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
