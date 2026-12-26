"use client";

import { scaleLinear, scaleUtc } from "d3-scale";
import { line } from "d3-shape";
import { useLayoutEffect, useRef, useState } from "react";
import { formatDay } from "@/components/projects/format";
import { fittingTicks } from "./date-ticks";

/*
 * Predicted and actual work (DESIGN.md §12): two lines on one scale, from the first record to the
 * predicted finish. Actual = the data colour, solid, ending in a dot today. Predicted = ink, dashed:
 * up to today, what the trained task lengths said would be done; after today, straight on to the
 * even-chance finish date. Hover, or the arrow keys, read both lines on a day; the table says the same.
 */
export interface WorkPoint {
  date: string;
  value: number;
}
interface Props {
  actual: WorkPoint[];
  predicted: WorkPoint[];
  unit: string;
  asOf: string;
  targetDate: string | null;
  /** One sentence under the chart: the finish date, or the chance by the target. */
  sentence: string | null;
}

const H = 260;
const T = 34;
const B = 26;
const L = 34;
const R = 14;
const ms = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const isoOf = (d: Date) => d.toISOString().slice(0, 10);
const num = (v: number) => (Math.round(v * 10) / 10).toLocaleString("en-GB");

/** Straight between the known points; null outside them. */
export function valueOn(points: readonly WorkPoint[], date: string): number | null {
  const i = points.findIndex((p) => p.date >= date);
  const b = points[i];
  if (!b) return null;
  if (b.date === date) return b.value;
  const a = points[i - 1];
  if (!a) return null;
  return a.value + ((b.value - a.value) * (ms(date) - ms(a.date))) / (ms(b.date) - ms(a.date));
}

export function PredictedActualChart({ actual, predicted, unit, asOf, targetDate, sentence }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [at, setAt] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setWidth(Math.max(260, Math.round(e.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dates = [...new Set([...actual, ...predicted].map((p) => p.date))].sort();
  const span = [...dates, asOf, ...(targetDate ? [targetDate] : [])].map(ms);
  const x = scaleUtc([Math.min(...span), Math.max(...span)], [L, width - R]);
  const y = scaleLinear([0, Math.max(1, ...actual.map((p) => p.value), ...predicted.map((p) => p.value))], [H - B, T]).nice(4);
  const px = (iso: string) => x(ms(iso));
  const path = line<WorkPoint>((p) => px(p.date), (p) => y(p.value));
  const label = (d: Date) => formatDay(isoOf(d));
  const ticks = fittingTicks((n) => x.ticks(n), width < 420 ? 3 : 5, (d) => x(d), label);
  const now = actual[actual.length - 1];
  const end = predicted[predicted.length - 1];
  const todayX = px(asOf);
  const targetX = targetDate ? px(targetDate) : null;
  const day = at === null ? null : (dates[Math.min(at, dates.length - 1)] ?? null);
  const read = day ? { a: valueOn(actual, day), p: valueOn(predicted, day) } : null;
  const move = (to: number) => setAt(Math.max(0, Math.min(dates.length - 1, to)));
  const words = day && read ? [`${formatDay(day)}`, read.a === null ? null : `actual ${num(read.a)}`, read.p === null ? null : `predicted ${num(read.p)}`].filter(Boolean).join(", ") : "";

  return (
    <figure className="m-0 flex flex-col gap-3" data-testid="predicted-actual">
      <div
        ref={ref}
        className="relative w-full rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ink"
        tabIndex={0}
        role="group"
        aria-label={`Predicted and actual work in ${unit}. Use the left and right arrow keys to read a day.`}
        onPointerMove={(e) => {
          const at = e.clientX - e.currentTarget.getBoundingClientRect().left;
          move(dates.reduce((best, d, i) => (Math.abs(px(d) - at) < Math.abs(px(dates[best] ?? d) - at) ? i : best), 0));
        }}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          const from = at ?? dates.indexOf(asOf);
          const to = e.key === "ArrowRight" ? from + 1 : e.key === "ArrowLeft" ? from - 1 : e.key === "Home" ? 0 : e.key === "End" ? dates.length - 1 : null;
          if (to === null) return;
          e.preventDefault();
          move(to);
        }}
      >
        <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`} aria-hidden className="block overflow-visible" fontSize={12} style={{ fontVariantNumeric: "tabular-nums" }}>
          {y.ticks(4).map((v) => (
            <g key={v}>
              <line x1={L} x2={width - R} y1={y(v)} y2={y(v)} stroke="var(--line)" />
              <text x={L - 8} y={y(v)} textAnchor="end" dominantBaseline="central" fill="var(--ink-2)">{v}</text>
            </g>
          ))}
          {ticks.map((d) => (
            <text key={d.getTime()} x={x(d)} y={H - 6} textAnchor={x(d) > width - 36 ? "end" : "middle"} fill="var(--ink-2)">{label(d)}</text>
          ))}
          <line x1={todayX} x2={todayX} y1={T - 6} y2={H - B} stroke="var(--line-strong)" />
          <text x={todayX} y={T - 11} textAnchor={todayX > width - 40 ? "end" : "middle"} fill="var(--ink-2)">Today</text>
          {targetX !== null && targetDate ? (
            <g>
              <line x1={targetX} x2={targetX} y1={T - 6} y2={H - B} stroke="var(--ink-2)" strokeDasharray="4 4" />
              <text x={targetX} y={Math.abs(targetX - todayX) < 90 ? 10 : T - 11} textAnchor={targetX > width - 60 ? "end" : "middle"} fill="var(--ink-2)">Target {formatDay(targetDate)}</text>
            </g>
          ) : null}
          <path d={path(predicted) ?? ""} fill="none" stroke="var(--ink-2)" strokeWidth={1.5} strokeDasharray="6 4" strokeLinejoin="round" />
          <path d={path(actual) ?? ""} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {end && end.date > asOf ? <circle cx={px(end.date)} cy={y(end.value)} r={4} fill="var(--canvas)" stroke="var(--ink-2)" strokeWidth={1.5} /> : null}
          {now ? <circle cx={px(now.date)} cy={y(now.value)} r={4} fill="var(--series-1)" stroke="var(--canvas)" strokeWidth={1.5} /> : null}
          {day && read ? (
            <g>
              <line x1={px(day)} x2={px(day)} y1={T} y2={H - B} stroke="var(--ink-3)" />
              {read.p !== null ? <circle cx={px(day)} cy={y(read.p)} r={3.5} fill="var(--ink-2)" /> : null}
              {read.a !== null ? <circle cx={px(day)} cy={y(read.a)} r={3.5} fill="var(--series-1)" /> : null}
            </g>
          ) : null}
        </svg>
        {day && read ? (
          <div aria-hidden className="pointer-events-none absolute top-9 rounded-sm border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink-2" style={px(day) > width / 2 ? { right: width - px(day) + 10 } : { left: px(day) + 10 }}>
            <div className="text-ink">{formatDay(day)}</div>
            {read.a !== null ? <div>Actual {num(read.a)}</div> : null}
            {read.p !== null ? <div className="forecast">Predicted {num(read.p)}</div> : null}
          </div>
        ) : null}
        <span className="sr-only" aria-live="polite">{words}</span>
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-ink-2" aria-label="Chart key">
        <li className="inline-flex items-center gap-2"><svg width="22" height="8" aria-hidden><line x2="22" y1="4" y2="4" stroke="var(--series-1)" strokeWidth="2" /></svg>Actual</li>
        <li className="inline-flex items-center gap-2"><svg width="22" height="8" aria-hidden><line x2="22" y1="4" y2="4" stroke="var(--ink-2)" strokeWidth="1.5" strokeDasharray="6 4" /></svg><i>Predicted</i></li>
      </ul>
      {sentence ? <figcaption className="num text-sm text-ink-2">{sentence}</figcaption> : null}
      <details className="text-sm">
        <summary className="cursor-pointer text-ink-2 hover:text-ink">Show as table</summary>
        <div className="mt-2 max-h-72 overflow-auto">
          <table className="w-full border-collapse text-left tabular-nums">
            <caption className="sr-only">Actual and predicted work done, in {unit}</caption>
            <thead>
              <tr className="text-ink-3">
                <th scope="col" className="py-1.5 pr-4 font-medium">Date</th>
                <th scope="col" className="py-1.5 pr-4 text-right font-medium">Actual</th>
                <th scope="col" className="py-1.5 text-right font-medium">Predicted</th>
              </tr>
            </thead>
            <tbody>
              {dates.map((d) => {
                const [a, p] = [valueOn(actual, d), valueOn(predicted, d)];
                return (
                  <tr key={d} className="border-t border-line">
                    <td className="py-1.5 pr-4">{formatDay(d)}</td>
                    <td className="py-1.5 pr-4 text-right">{a === null ? "" : num(a)}</td>
                    <td className="py-1.5 text-right">{p === null ? "" : num(p)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
