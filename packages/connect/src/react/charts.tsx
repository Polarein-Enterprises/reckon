"use client";

/** The report's charts, drawn by hand as SVG. Every chart has hover values, arrow keys and a table that says the same. */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { Block, Tone } from "../types";
import type { Say } from "./labels";
import { dateText, dateTicks, dayOf, linear, linePath, niceTicks } from "./scale";

export type Ctx = { /** The title over this block: a figure with the same one does not repeat it. */ under?: string; say: Say; locale: string; openRow?: (rowId: string) => void };
type Of<T extends Block["type"]> = Extract<Block, { type: T }>;

/** The drawn width follows the space there is, so text keeps its size at 360 px and at 1,600 px. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const see = () => el.clientWidth && setW(el.clientWidth); // 0 while its section is folded
    see();
    const ro = new ResizeObserver(see);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Title, the chart, its legend, and the switch to its table. */
function Figure({ title, under, unit, legend, table, say, children }: { title: string; under?: string; unit?: string; legend?: ReactNode; table: ReactNode; say: Say; children: ReactNode }) {
  const [asTable, setAsTable] = useState(false);
  const same = title === under;
  return (
    <figure className="rk-figure">
      <figcaption className="rk-cap">
        <span className={same ? "rk-cap-title rk-sr" : "rk-cap-title"}>{title}</span>
        {same && unit ? <span className="rk-unit">{unit}</span> : null}
        <button type="button" className="rk-quiet" aria-label={say(asTable ? "showAsChart" : "showAsTable", { title })} onClick={() => setAsTable(!asTable)}>
          {say(asTable ? "chart" : "table")}
        </button>
      </figcaption>
      {/* Kept while the table shows, so its width is still followed. */}
      <div hidden={asTable}>
        {!same && unit ? <div className="rk-unit">{unit}</div> : null}
        {children}
        {legend}
      </div>
      {asTable ? table : null}
    </figure>
  );
}

function More({ all, count, onToggle, say }: { all: boolean; count: number; onToggle: () => void; say: Say }) {
  return (
    <button type="button" className="rk-quiet rk-more" aria-expanded={all} onClick={onToggle}>
      {all ? say("showFewer") : say("showAll", { count })}
    </button>
  );
}

/** `stack`: on a narrow screen a row becomes its first cell with the others named under it. The roles keep it a table to a screen reader then. */
export function SimpleTable({ caption, head, rows, say, first = 10, stack = false }: { stack?: boolean; caption: string; head: { label: string; right?: boolean }[]; rows: { key: string; cells: ReactNode[] }[]; say: Say; first?: number }) {
  const [all, setAll] = useState(false);
  const long = rows.length > first + 2; // hiding one or two rows costs more than it saves
  const side = (i: number) => (head[i]?.right ? "rk-right" : undefined);
  return (
    <>
      <div className="rk-scroll" tabIndex={0} role="region" aria-label={caption || say("table")}>
        <table role="table" className={stack ? "rk-table rk-stack" : "rk-table"}>
          <thead role="rowgroup">
            <tr role="row">
              {head.map((h, i) => (
                <th key={i} role="columnheader" scope="col" className={side(i)}>
                  {h.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {(long && !all ? rows.slice(0, first) : rows).map((r) => (
              <tr key={r.key} role="row">
                {r.cells.map((c, i) => (
                  <td key={i} role="cell" data-label={head[i]?.label} className={side(i)}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {long ? <More all={all} count={rows.length} onToggle={() => setAll(!all)} say={say} /> : null}
    </>
  );
}

/** A name that opens its row, where the host can open rows. */
export function RowName({ name, rowId, ctx }: { name: string; rowId?: string | null; ctx: Ctx }) {
  if (!rowId || !ctx.openRow) return <span className="rk-name">{name}</span>;
  return (
    <button type="button" className="rk-link rk-name" aria-label={ctx.say("open", { name })} onClick={() => ctx.openRow!(rowId)}>
      {name}
    </button>
  );
}

/** Moves a reading position with the pointer and the arrow keys. `xs` are the places it can stop at, left to right. */
function useReader(xs: number[]) {
  const [pos, setPos] = useState<{ i: number; keys: boolean } | null>(null);
  const at = pos && xs.length ? Math.min(pos.i, xs.length - 1) : null;
  const point = (e: PointerEvent<HTMLElement>) => {
    if (!xs.length) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setPos({ i: xs.reduce((best, v, k) => (Math.abs(v - x) < Math.abs(xs[best] - x) ? k : best), 0), keys: false });
  };
  return {
    at,
    keys: Boolean(pos?.keys),
    handlers: {
      onPointerMove: point,
      onPointerDown: point,
      onPointerLeave: (e: PointerEvent<HTMLElement>) => e.pointerType === "mouse" && setPos(null),
      onBlur: () => setPos(null),
      onKeyDown: (e: KeyboardEvent) => {
        const to = { ArrowLeft: (at ?? xs.length) - 1, ArrowRight: (at ?? -1) + 1, Home: 0, End: xs.length - 1 }[e.key];
        if (e.key === "Escape") setPos(null);
        if (to === undefined || !xs.length) return;
        e.preventDefault();
        e.stopPropagation(); // the host's own arrow keys must not move too
        setPos({ i: Math.max(0, Math.min(xs.length - 1, to)), keys: true });
      },
    },
  };
}

type ReadRow = { key: string; swatch?: string; label: string; value: string };

/** The frame of a drawn chart: the pointer and the arrow keys move a box with the values; a screen reader hears it from the keys. */
function Plot({ title, say, box, reader, read, width, children }: { title: string; say: Say; box: React.RefObject<HTMLDivElement | null>; reader: ReturnType<typeof useReader>; read: { x: number; head: string; rows: ReadRow[] } | null; width: number; children: ReactNode }) {
  return (
    <div ref={box} className="rk-plot" tabIndex={0} role="group" aria-label={`${title}. ${say("moveHint")}`} {...reader.handlers}>
      {children}
      {read ? (
        <div className="rk-readout" aria-hidden style={read.x > width / 2 ? { right: width - read.x + 10 } : { left: read.x + 10 }}>
          <div className="rk-soft">{read.head}</div>
          {read.rows.map((r) => (
            <div key={r.key} className="rk-readout-row">
              {r.swatch ? <span className={`rk-key ${r.swatch}`} /> : null}
              <strong>{r.value}</strong> <span className="rk-soft">{r.label}</span>
            </div>
          ))}
        </div>
      ) : null}
      <span className="rk-sr" aria-live="polite">
        {read && reader.keys ? `${read.head}: ${read.rows.map((r) => [r.label, r.value].filter(Boolean).join(" ")).join(", ")}` : ""}
      </span>
    </div>
  );
}

const num = (n: number, locale: string) => new Intl.NumberFormat(locale, { maximumFractionDigits: Math.abs(n) < 10 ? 1 : 0 }).format(n);
const ROW = 15;

type Placed = { px: number; label: string; tone?: Tone; flip: boolean; row: number };
/** Marker names on up to three lines above the plot, so close dates do not overprint. One that fits nowhere keeps its line and its hover value. */
function place(markers: { px: number; label: string; tone?: Tone }[], width: number): Placed[] {
  const taken: [number, number][][] = [[], [], []];
  return markers.map((m) => {
    const w = m.label.length * 6.4 + 10;
    const flip = m.px + w > width;
    const from = flip ? m.px - w : m.px;
    const row = from < 0 ? -1 : taken.findIndex((t) => t.every(([a, b]) => from >= b || from + w <= a));
    if (row >= 0) taken[row].push([from, from + w]);
    return { ...m, flip, row };
  });
}
const rowsUsed = (p: Placed[]) => Math.max(-1, ...p.map((m) => m.row)) + 1;

const Markers = ({ placed, top, base }: { placed: Placed[]; top: number; base: number }) => (
  <>
    {placed.map((m, i) => (
      <line key={i} className={`rk-marker rk-tone-${m.tone ?? "neutral"}`} x1={m.px} x2={m.px} y1={m.row < 0 ? top : 3 + m.row * ROW} y2={base} />
    ))}
    {/* After every line, so no line runs through a name. */}
    {placed.map((m, i) =>
      m.row < 0 ? null : (
        <text key={i} className="rk-tick rk-halo" x={m.px + (m.flip ? -5 : 5)} y={12 + m.row * ROW} textAnchor={m.flip ? "end" : "start"}>
          {m.label}
        </text>
      ),
    )}
  </>
);

/** Date names under an axis. The first and last lean inwards so none is cut. */
const DateAxis = ({ days, x, y, width, locale, year }: { days: number[]; x: (d: number) => number; y: number; width: number; locale: string; year: boolean }) =>
  days.map((d) => (
    <text key={d} className="rk-tick" x={x(d)} y={y} textAnchor={x(d) > width - (year ? 38 : 20) ? "end" : x(d) < (year ? 38 : 20) ? "start" : "middle"}>
      {dateText(d, locale, year)}
    </text>
  ));

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function LinesChart({ b, ctx }: { b: Of<"lines">; ctx: Ctx }) {
  const { say, locale } = ctx;
  const [box, width] = useWidth();
  const clip = useId();
  const d = useMemo(() => {
    const series = b.series.map((s) => ({ ...s, pts: s.points.flatMap((p) => (dayOf(p.x) === null ? [] : [{ day: dayOf(p.x)!, y: isNumber(p.y) ? p.y : null }])).sort((p, q) => p.day - q.day) }));
    const markers = (b.markers ?? []).flatMap((m) => (dayOf(m.x) === null ? [] : [{ ...m, day: dayOf(m.x)! }])).sort((p, q) => p.day - q.day);
    const bands = (b.bands ?? []).flatMap((q) => (dayOf(q.fromX) === null || dayOf(q.toX) === null ? [] : [{ label: q.label, from: dayOf(q.fromX)!, to: dayOf(q.toX)! }]));
    const days = [...new Set(series.flatMap((s) => s.pts.flatMap((p) => (p.y === null ? [] : [p.day]))))].sort((p, q) => p - q);
    let [lo, hi, top, bottom] = [Infinity, -Infinity, 0, 0];
    for (const e of [...days, ...markers.map((m) => m.day), ...bands.flatMap((q) => [q.from, q.to])]) [lo, hi] = [Math.min(lo, e), Math.max(hi, e)];
    for (const s of series) for (const p of s.pts) [top, bottom] = [Math.max(top, p.y ?? 0), Math.min(bottom, p.y ?? 0)];
    // A second line of the same role is drawn fainter and dotted, or two forecasts would look like one.
    const look = series.map((s, i) => `${s.role}${series.slice(0, i).some((q) => q.role === s.role) ? " rk-second" : ""}`);
    return { series, look, markers, bands, days, lo, hi, ticks: niceTicks(bottom, top, 4, series.every((s) => s.role === "plan" || s.role === "forecast" || s.pts.every((p) => Number.isInteger(p.y ?? 0)))), byDay: series.map((s) => new Map(s.pts.map((p) => [p.day, p.y]))) };
  }, [b]);

  const left = 12 + Math.max(...d.ticks.map((t) => num(t, locale).length)) * 7;
  const right = width - 8;
  const x = linear(d.lo, d.hi, left, right);
  const reader = useReader(d.days.map(x));
  if (!d.days.length) return null;

  const placed = place(d.markers.map((m) => ({ px: x(m.day), label: m.label, tone: m.tone })), width);
  const top = 8 + rowsUsed(placed) * ROW;
  const base = top + 170;
  const height = base + 24;
  const y = linear(d.ticks[0], d.ticks[d.ticks.length - 1], base, top);
  const day = reader.at === null ? null : d.days[reader.at];
  const long = d.hi - d.lo > 300;
  const valueAt = (i: number, on: number) => {
    const v = d.byDay[i].get(on);
    return isNumber(v) ? v : null;
  };

  return (
    <Figure
      title={b.title}
      under={ctx.under}
      unit={b.yLabel}
      say={say}
      legend={
        <ul className="rk-legend">
          {b.series.map((s, i) => (
            <li key={s.id}>
              <span className={`rk-key rk-key-${d.look[i]}`} aria-hidden />
              {s.label}
            </li>
          ))}
          {[...new Set(d.bands.map((q) => q.label))].map((l) => (
            <li key={l}>
              <span className="rk-key rk-key-band" aria-hidden />
              {l}
            </li>
          ))}
        </ul>
      }
      table={
        <SimpleTable
          caption={b.title}
          say={say}
          head={[{ label: say("date") }, ...b.series.map((s) => ({ label: s.label, right: true }))]}
          rows={d.days.map((on) => ({ key: String(on), cells: [dateText(on, locale, true), ...d.series.map((_, i) => (valueAt(i, on) === null ? "" : num(valueAt(i, on)!, locale)))] }))}
        />
      }
    >
      <Plot
        title={b.title}
        say={say}
        box={box}
        reader={reader}
        width={width}
        read={
          day === null
            ? null
            : {
                x: x(day),
                head: dateText(day, locale, true),
                rows: [
                  ...d.series.flatMap((s, i) => (valueAt(i, day) === null ? [] : [{ key: s.id, swatch: `rk-key-${d.look[i]}`, label: s.label, value: num(valueAt(i, day)!, locale) }])),
                  ...d.markers.filter((m) => m.day === day).map((m, i) => ({ key: `m${i}`, label: "", value: m.label })),
                ],
              }
        }
      >
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
          <clipPath id={clip}>
            <rect x={left - 4} y={top - 4} width={right - left + 8} height={base - top + 8} />
          </clipPath>
          {d.bands.map((q, i) => (
            <rect key={i} className="rk-band" x={x(q.from)} width={Math.max(2, x(q.to) - x(q.from))} y={top} height={base - top} />
          ))}
          {d.ticks.map((t) => (
            <g key={t}>
              <line className={t === 0 ? "rk-axis" : "rk-grid"} x1={left} x2={right} y1={y(t)} y2={y(t)} />
              <text className="rk-tick" x={left - 6} y={y(t) + 4} textAnchor="end">
                {num(t, locale)}
              </text>
            </g>
          ))}
          <DateAxis days={dateTicks(d.lo, d.hi, Math.max(2, Math.floor((right - left) / (long ? 108 : 76))))} x={x} y={height - 6} width={width} locale={locale} year={long} />
          <Markers placed={placed} top={top} base={base} />
          <g clipPath={`url(#${clip})`}>
            {d.series.map((s, i) => (
              <path key={s.id} className={`rk-line rk-line-${d.look[i]}`} d={linePath(s.pts.map((p) => ({ x: x(p.day), y: p.y === null ? null : y(p.y) })))} />
            ))}
          </g>
          {day !== null ? <line className="rk-cross" x1={x(day)} x2={x(day)} y1={top} y2={base} /> : null}
          {d.series.map((s, i) => {
            const known = s.pts.filter((p) => p.y !== null);
            const last = known.at(-1);
            // The end of what really happened is always marked; a line of one point would not show at all without its dot.
            const on = day !== null ? { day, y: valueAt(i, day) } : last && (s.role === "actual" || s.role === "forecast" || known.length === 1) ? last : null;
            return on && on.y !== null ? <circle key={s.id} className={`rk-end rk-end-${s.role}`} cx={x(on.day)} cy={y(on.y)} r="4.5" /> : null;
          })}
        </svg>
      </Plot>
    </Figure>
  );
}

export function DotsChart({ b, ctx }: { b: Of<"dots">; ctx: Ctx }) {
  const { say, locale } = ctx;
  const [box, width] = useWidth();
  const pts = useMemo(() => b.points.flatMap((p) => (dayOf(p.x) === null || !(p.count > 0) ? [] : [{ day: dayOf(p.x)!, count: Math.min(100, Math.round(p.count)) }])).sort((p, q) => p.day - q.day), [b]);
  const markers = (b.markers ?? []).flatMap((m) => (dayOf(m.x) === null ? [] : [{ day: dayOf(m.x)!, label: m.label }])).sort((p, q) => p.day - q.day);
  const days = [...pts, ...markers].map((p) => p.day);
  const [lo, hi] = [Math.min(...days), Math.max(...days)];
  // Smaller where many dots share a date, so the chart never grows taller than the others.
  const tallest = Math.max(1, ...pts.map((p) => p.count));
  const r = Math.max(3.5, Math.min(8, width / 70, 95 / tallest));
  const step = 2 * r + 2;
  const x = linear(lo, hi, 20, width - 20);
  // Dates closer than one dot share a column, so dots stack instead of overlapping.
  const stacks: { px: number; to: number; count: number }[] = [];
  for (const p of pts) {
    const last = stacks.at(-1);
    if (last && x(p.day) - last.px < step) {
      last.count += p.count;
      last.to = p.day;
    } else stacks.push({ px: x(p.day), to: p.day, count: p.count });
  }
  const reader = useReader(stacks.map((s) => s.px));
  if (!pts.length) return null;

  const placed = place(markers.map((m) => ({ px: x(m.day), label: m.label })), width);
  const top = 10 + rowsUsed(placed) * ROW;
  const base = top + Math.max(3, ...stacks.map((s) => s.count)) * step + 4;
  const s = reader.at === null ? null : stacks[reader.at];
  const total = pts.reduce((n, p) => n + p.count, 0);
  const upTo = (day: number) => pts.reduce((n, p) => n + (p.day <= day ? p.count : 0), 0);
  const long = hi - lo > 300;
  return (
    <Figure
      title={b.title}
      under={ctx.under}
      say={say}
      table={
        <SimpleTable
          caption={b.title}
          say={say}
          first={20}
          head={[{ label: say("date") }, { label: say("chances"), right: true }, { label: say("byThen"), right: true }]}
          rows={pts.map((p, i) => ({ key: String(i), cells: [dateText(p.day, locale, true), p.count, upTo(p.day)] }))}
        />
      }
    >
      <Plot title={b.title} say={say} box={box} reader={reader} width={width} read={s ? { x: s.px, head: dateText(s.to, locale, true), rows: [{ key: "n", label: say("byThen"), value: `${upTo(s.to)}${total === 20 ? "" : `/${total}`}` }] } : null}>
        <svg width={width} height={base + 24} viewBox={`0 0 ${width} ${base + 24}`} aria-hidden>
          <line className="rk-axis" x1={0} x2={width} y1={base} y2={base} />
          <DateAxis days={dateTicks(lo, hi, Math.max(2, Math.floor(width / (long ? 108 : 84))))} x={x} y={base + 18} width={width} locale={locale} year={long} />
          <Markers placed={placed} top={top} base={base} />
          {stacks.map((k, i) => Array.from({ length: k.count }, (_, n) => <circle key={`${i}-${n}`} className={s && k.px > s.px ? "rk-dot rk-dot-later" : "rk-dot"} cx={k.px} cy={base - 3 - r - n * step} r={r} />))}
        </svg>
      </Plot>
    </Figure>
  );
}

export function BarsChart({ b, ctx }: { b: Of<"bars">; ctx: Ctx }) {
  const { say } = ctx;
  const [all, setAll] = useState(false);
  if (!b.items.length) return null;
  const long = b.items.length > 14;
  let hi = Math.max(0, b.mark?.value ?? 0);
  let lo = Math.min(0, b.mark?.value ?? 0);
  for (const i of b.items) [hi, lo] = [Math.max(hi, i.value), Math.min(lo, i.value)];
  const pct = (v: number) => ((v - lo) / (hi - lo || 1)) * 100;
  return (
    <Figure
      title={b.title}
      under={ctx.under}
      unit={b.unit}
      say={say}
      legend={
        b.mark ? (
          <div className="rk-legend">
            <span>
              <span className="rk-key rk-key-mark" aria-hidden />
              {b.mark.label}
            </span>
          </div>
        ) : null
      }
      table={
        <SimpleTable
          caption={b.title}
          say={say}
          first={20}
          head={[{ label: say("item") }, { label: b.unit, right: true }, { label: say("note") }]}
          rows={b.items.map((i) => ({ key: i.id, cells: [<RowName key="n" name={i.label} rowId={i.rowId} ctx={ctx} />, i.display, i.note ?? ""] }))}
        />
      }
    >
      <ul className="rk-bars">
        {(long && !all ? b.items.slice(0, 12) : b.items).map((i) => {
          const [from, to] = [pct(Math.min(0, i.value)), pct(Math.max(0, i.value))];
          return (
            <li key={i.id} className="rk-bar" title={[i.label, i.display, i.note].filter(Boolean).join(" · ")}>
              <span className="rk-bar-name">
                {i.tone && i.tone !== "neutral" ? <span className="rk-sr">{say(i.tone)}: </span> : null}
                <RowName name={i.label} rowId={i.rowId} ctx={ctx} />
              </span>
              <span className="rk-bar-track" aria-hidden>
                {i.value === 0 ? null : <span className={`rk-bar-fill rk-fill-${i.tone ?? "neutral"}${i.value < 0 ? " rk-bar-back" : ""}`} style={{ left: `${from}%`, width: `${to - from}%` }} />}
                {b.mark ? <span className="rk-bar-mark" style={{ left: `${pct(b.mark.value)}%` }} /> : null}
              </span>
              <span className="rk-bar-value">{i.display}</span>
              {i.note ? <span className="rk-bar-note">{i.note}</span> : null}
            </li>
          );
        })}
      </ul>
      {long ? <More all={all} count={b.items.length} onToggle={() => setAll(!all)} say={say} /> : null}
    </Figure>
  );
}

/** Parts that share a tone step down in strength, so two neighbours never look like one. */
const shade = (parts: { tone: Tone }[], i: number) => Math.max(0.3, 1 - 0.35 * parts.slice(0, i).filter((p) => p.tone === parts[i].tone).length);

export function ProgressBar({ b, ctx }: { b: Of<"progress">; ctx: Ctx }) {
  const pct = Math.max(0, Math.min(100, b.pct));
  const parts = (b.parts ?? []).filter((p) => p.count > 0);
  const text = `${Math.floor(pct)}%`; // 99.6% is not finished
  const fill = (p: { tone: Tone }) => `rk-fill-${p.tone === "neutral" ? "part" : p.tone}`;
  return (
    <div>
      <div className="rk-cap">
        <span className="rk-cap-title">{b.label}</span>
        <strong>{text}</strong>
      </div>
      <div className="rk-progress" role="img" aria-label={`${b.label}: ${text}`}>
        {parts.length ? parts.map((p, i) => <span key={i} title={`${p.label}: ${p.count}`} className={fill(p)} style={{ flex: `${p.count} 0 0`, opacity: shade(parts, i) }} />) : <span className="rk-fill-neutral" style={{ width: `${pct}%` }} />}
      </div>
      {parts.length ? (
        <ul className="rk-legend">
          {parts.map((p, i) => (
            <li key={i}>
              <span className={`rk-key rk-key-square ${fill(p)}`} style={{ opacity: shade(parts, i) }} aria-hidden />
              {p.label} <strong>{num(p.count, ctx.locale)}</strong>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
