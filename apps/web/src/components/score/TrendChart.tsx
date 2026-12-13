"use client";

import { line } from "d3-shape";
import { scaleLinear, scalePoint } from "d3-scale";
import { useEffect, useRef, useState } from "react";
import type { TrendPoint } from "@/server/services/score-types";
import { dayLabel, monthLabel, monthShort } from "./format";

const HEIGHT = 220;
const M = { top: 22, right: 20, bottom: 30, left: 34 };
const TICKS = [0, 25, 50, 75, 100];

/**
 * Six-month score line. Hand-built SVG on d3-scale/d3-shape, directly on the canvas: y runs 0-100 from zero,
 * one series, a 2 px line, 7 px points with a canvas halo, hollow where fewer than 5 tasks counted.
 * No area fill. Hover shows a crosshair and tooltip; "Show as table" lists the same numbers.
 */
export function TrendChart({ points, asOf }: { points: TrendPoint[]; asOf: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(260, Math.floor(e.contentRect.width))));
    ro.observe(el);
    setWidth(Math.max(260, Math.floor(el.clientWidth)));
    return () => ro.disconnect();
  }, []);

  const x = scalePoint<string>()
    .domain(points.map((p) => p.month))
    .range([M.left + 12, width - M.right - 12]);
  const y = scaleLinear().domain([0, 100]).range([HEIGHT - M.bottom, M.top]);
  const path = line<TrendPoint>()
    .defined((p) => p.score !== null)
    .x((p) => x(p.month) ?? 0)
    .y((p) => y(p.score as number))(points);
  const withScore = points.filter((p) => p.score !== null);
  const last = withScore[withScore.length - 1];
  const hp = hover === null ? null : points[hover];
  const summary = `Score by month, ${points.map((p) => `${monthLabel(p.month)} ${p.score ?? "no score"}`).join(", ")}.`;

  const nearest = (clientX: number, rect: DOMRect) => {
    const px = clientX - rect.left;
    let best = 0;
    let bd = Infinity;
    points.forEach((p, i) => {
      const d = Math.abs((x(p.month) ?? 0) - px);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    setHover(best);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 text-xs text-ink-3">
        <span>Score, 0 to 100</span>
        <span>As of {dayLabel(asOf, true)}</span>
      </div>
      <div ref={wrap} className="relative w-full min-w-0 overflow-hidden" style={{ height: table ? undefined : HEIGHT }}>
        {table ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-3">
                <th className="py-1.5 pr-3 font-normal">Month</th>
                <th className="py-1.5 pr-3 text-right font-normal">Score</th>
                <th className="py-1.5 text-right font-normal">Tasks</th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.month} className="border-b border-line">
                  <td className="py-1.5 pr-3">{monthLabel(p.month)}</td>
                  <td className="num py-1.5 pr-3 text-right">{p.score ?? "No score"}</td>
                  <td className="num py-1.5 text-right">{p.tasksCounted}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <>
            <svg
              role="img"
              aria-label={summary}
              width={width}
              height={HEIGHT}
              viewBox={`0 0 ${width} ${HEIGHT}`}
              className="block overflow-visible"
              onPointerMove={(e) => nearest(e.clientX, e.currentTarget.getBoundingClientRect())}
              onPointerLeave={() => setHover(null)}
            >
              {TICKS.map((t) => (
                <g key={t}>
                  <line x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} />
                  <text x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="num" fontSize={12} fill="var(--ink-2)">
                    {t}
                  </text>
                </g>
              ))}
              {points.map((p, i) => (
                <text key={p.month} x={x(p.month)} y={HEIGHT - 8} textAnchor="middle" fontSize={12} fill="var(--ink-2)">
                  {monthShort(p.month, i === 0 || p.month.endsWith("-01"))}
                </text>
              ))}
              {hp ? <line x1={x(hp.month)} x2={x(hp.month)} y1={M.top} y2={HEIGHT - M.bottom} stroke="var(--ink-3)" strokeWidth={1} /> : null}
              {path ? <path d={path} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" /> : null}
              {points.map((p) =>
                p.score === null ? null : (
                  <circle
                    key={p.month}
                    cx={x(p.month)}
                    cy={y(p.score)}
                    r={3.5}
                    fill={p.confidence === "low" ? "var(--canvas)" : "var(--series-1)"}
                    stroke={p.confidence === "low" ? "var(--series-1)" : "var(--canvas)"}
                    strokeWidth={1.5}
                  />
                ),
              )}
              {last && hover === null ? (
                <text x={x(last.month)} y={y(last.score as number) - 12} textAnchor="middle" fontSize={13} fontWeight={600} className="num" fill="var(--ink)">
                  {last.score}
                </text>
              ) : null}
            </svg>
            {hp ? (
              <div
                className="pointer-events-none absolute z-10 w-44 rounded-sm border border-line-strong bg-canvas px-2.5 py-1.5 text-xs shadow-2"
                style={{ left: Math.min(Math.max((x(hp.month) ?? 0) - 88, 0), Math.max(0, width - 176)), top: 0 }}
              >
                <p className="font-medium text-ink">{monthLabel(hp.month)}</p>
                <p className="num text-ink-2">{hp.score === null ? "No score: no tasks counted" : `Score ${hp.score} from ${hp.tasksCounted} ${hp.tasksCounted === 1 ? "task" : "tasks"}`}</p>
                {hp.score !== null ? <p className="num text-ink-3">{hp.unitsDelivered} of {hp.unitsAssigned} units finished</p> : null}
              </div>
            ) : null}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-ink-3">
        <span>{table ? "" : "Hollow points: fewer than 5 tasks, a rough signal."}</span>
        <button type="button" onClick={() => setTable((t) => !t)} className="underline decoration-line-strong underline-offset-4 hover:text-ink">
          {table ? "Show chart" : "Show as table"}
        </button>
      </div>
    </div>
  );
}
