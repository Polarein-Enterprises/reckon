"use client";

import { scaleUtc } from "d3-scale";
import { useLayoutEffect, useRef, useState } from "react";
import { formatDay } from "@/components/projects/format";

/*
 * Quantile dot plot (Kay, Kola, Hullman & Munson 2016, "When (ish) is my bus?"): 20 dots, each 5%
 * of the simulated finish dates, stacked in date bins (Wilkinson). Reading "how many dots are left
 * of the line" gives the chance by that date without reading a density. DESIGN.md §12.
 *
 * Marks: every dot is a 1 px outlined circle in the data colour; dots on or before the target are
 * also filled (a small data mark). Target = dashed ink-2 reference line with name and date. Text
 * never wears the series colour. Hover or focus a stack to read the chance by that date; the same
 * numbers are in the visually hidden table.
 */

export interface QuantileDot {
  days: number | null;
  date: string | null;
}

const R = 4.5; // 9 px dot
const STEP = 11; // 9 px dot + 2 px gap
const T = 30; // room for the target label
const B = 24; // x-axis labels
const PAD_X = 10;

const dayMs = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
};

interface Stack {
  x: number;
  dates: string[];
  /** Dots at or left of this stack (cumulative count). */
  upTo: number;
  lastDate: string;
}

export function QuantileDots({ dots, targetDate, chanceText, runs }: { dots: QuantileDot[]; targetDate: string | null; chanceText: string | null; runs: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [active, setActive] = useState<number | null>(null);
  // One tab stop for the whole chart (roving tabindex); the arrow keys move between date stacks.
  const [cursor, setCursor] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setWidth(Math.max(240, Math.round(e.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const finite = dots.filter((d): d is { days: number; date: string } => d.date !== null);
  const beyond = dots.length - finite.length;
  const dates = finite.map((d) => d.date);
  const span = [...dates, ...(targetDate ? [targetDate] : [])].map(dayMs);
  const lo = Math.min(...span) - 2 * 86_400_000;
  const hi = Math.max(...span) + 2 * 86_400_000;
  const x = scaleUtc().domain([new Date(lo), new Date(hi)]).range([PAD_X + R, width - PAD_X - R]);

  // Wilkinson-style binning: walk the sorted dots; a dot joins the current stack when it is
  // within one dot step of the stack's position, else it starts a new stack.
  const stacks: Stack[] = [];
  let count = 0;
  for (const d of [...finite].sort((a, b) => a.days - b.days)) {
    const px = x(new Date(dayMs(d.date)));
    count++;
    const top = stacks[stacks.length - 1];
    if (top && px - top.x < STEP) {
      top.dates.push(d.date);
      top.upTo = count;
      top.lastDate = d.date;
    } else stacks.push({ x: px, dates: [d.date], upTo: count, lastDate: d.date });
  }
  const tallest = Math.max(1, ...stacks.map((s) => s.dates.length));
  const plotH = tallest * STEP;
  const H = T + plotH + B;
  const base = T + plotH - R - 1;
  const byTarget = targetDate ? finite.filter((d) => d.date <= targetDate).length : null;
  const tx = targetDate ? x(new Date(dayMs(targetDate))) : null;
  const ticks = x.ticks(width < 360 ? 3 : 4);
  const sel = active === null ? null : stacks[active];

  const sentence = sel
    ? `By ${formatDay(sel.lastDate)}: ${sel.upTo} of 20 likely outcomes, about ${sel.upTo * 5}%.`
    : targetDate && byTarget !== null
      ? `${byTarget} of 20 likely outcomes finish by ${formatDay(targetDate)}${chanceText ? `: a ${chanceText} chance across ${runs.toLocaleString("en-GB")} runs` : ""}.`
      : `Each dot is 5% of ${runs.toLocaleString("en-GB")} simulated finishes.`;

  return (
    <figure className="m-0 flex flex-col gap-3" data-testid="quantile-dots">
      <div ref={ref} className="w-full">
        <svg
          ref={svgRef}
          width={width}
          height={H}
          viewBox={`0 0 ${width} ${H}`}
          role="img"
          aria-label={`Chance of finishing by date: 20 dots, each 5% of simulated finish dates. ${sentence}`}
          className="block overflow-visible"
          onPointerLeave={() => setActive(null)}
        >
          <line x1={PAD_X} x2={width - PAD_X} y1={T + plotH} y2={T + plotH} stroke="var(--line)" strokeWidth={1} />
          {ticks.map((d) => (
            <text key={d.getTime()} x={x(d)} y={T + plotH + 16} textAnchor="middle" fontSize={12} fill="var(--ink-2)" style={{ fontVariantNumeric: "tabular-nums" }}>
              {formatDay(d.toISOString().slice(0, 10))}
            </text>
          ))}
          {tx !== null && targetDate ? (
            <g>
              <line x1={tx} x2={tx} y1={T - 6} y2={T + plotH} stroke="var(--ink-2)" strokeWidth={1} strokeDasharray="4 4" />
              <text x={tx} y={T - 12} textAnchor={tx > width - 70 ? "end" : tx < 70 ? "start" : "middle"} fontSize={12} fill="var(--ink-2)">
                Target {formatDay(targetDate)}
              </text>
            </g>
          ) : null}
          {stacks.map((s, i) => (
            <g
              key={s.x}
              data-stack={i}
              tabIndex={i === Math.min(cursor, stacks.length - 1) ? 0 : -1}
              role="img"
              aria-label={`By ${formatDay(s.lastDate)}: ${s.upTo} of 20 likely outcomes`}
              aria-keyshortcuts="ArrowLeft ArrowRight Home End"
              onPointerEnter={() => setActive(i)}
              onFocus={() => {
                setActive(i);
                setCursor(i);
              }}
              onBlur={() => setActive(null)}
              onKeyDown={(e) => {
                const last = stacks.length - 1;
                const next =
                  e.key === "ArrowRight" || e.key === "ArrowDown" ? Math.min(i + 1, last)
                  : e.key === "ArrowLeft" || e.key === "ArrowUp" ? Math.max(i - 1, 0)
                  : e.key === "Home" ? 0
                  : e.key === "End" ? last
                  : null;
                if (next === null) return;
                e.preventDefault();
                svgRef.current?.querySelector<SVGGElement>(`[data-stack="${next}"]`)?.focus();
              }}
              className="outline-none [&:focus-visible>rect]:stroke-ink [&:focus-visible>rect]:[stroke-width:2]"
            >
              <rect x={s.x - STEP / 2} y={T} width={STEP} height={plotH} rx={3} fill="transparent" stroke="transparent" strokeWidth={1} />
              {s.dates.map((d, k) => {
                const filled = targetDate !== null && d <= targetDate;
                return (
                  <circle
                    key={k}
                    cx={s.x}
                    cy={base - k * STEP}
                    r={R}
                    fill={filled ? "var(--series-1)" : "none"}
                    stroke="var(--series-1)"
                    strokeWidth={1}
                    opacity={active !== null && active !== i ? 0.45 : 1}
                  />
                );
              })}
            </g>
          ))}
        </svg>
      </div>
      <figcaption className="num text-sm text-ink-2" aria-live="polite">
        {sentence}
      </figcaption>
      {beyond > 0 ? <p className="text-sm text-ink-3">{beyond} of 20 dots finish beyond 8 years and are not drawn.</p> : null}
      <div className="sr-only">
        <table>
          <caption>Likely finish dates, each 5% of simulated runs</caption>
          <thead>
            <tr>
              <th scope="col">Dot</th>
              <th scope="col">Finish date</th>
            </tr>
          </thead>
          <tbody>
            {dots.map((d, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>{d.date ? formatDay(d.date) : "Beyond 8 years"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
