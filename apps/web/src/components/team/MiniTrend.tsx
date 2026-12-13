import { line } from "d3-shape";
import { scaleLinear, scalePoint } from "d3-scale";
import type { TrendPoint } from "@/server/services/score-types";

const monthName = (m: string) => {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, mo - 1, 1)));
};

/**
 * One person's last months as a small multiple. Every one shares the same y scale, 0 to 100 from zero, so
 * two people are comparable by eye: a 1 px hairline at 0 and one at 100, a 2 px line, 5 px points (hollow when
 * fewer than 5 tasks counted), the last value written at the end. Months without a score leave a gap.
 */
export function MiniTrend({ points, name, width = 168, height = 44 }: { points: TrendPoint[]; name: string; width?: number; height?: number }) {
  const padX = 6;
  const padTop = 4;
  const padBottom = 4;
  const x = scalePoint<string>().domain(points.map((p) => p.month)).range([padX, width - padX - 22]);
  const y = scaleLinear().domain([0, 100]).range([height - padBottom, padTop]);
  const path = line<TrendPoint>()
    .defined((p) => p.score !== null)
    .x((p) => x(p.month) ?? 0)
    .y((p) => y(p.score as number))(points);
  const last = [...points].reverse().find((p) => p.score !== null);
  const summary = `${name}, score by month on a scale of 0 to 100: ${points.map((p) => `${monthName(p.month)} ${p.score ?? "no score"}`).join(", ")}.`;
  return (
    <svg role="img" aria-label={summary} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block shrink-0 overflow-visible">
      <line x1={0} x2={width} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" strokeWidth={1} />
      <line x1={0} x2={width} y1={y(100)} y2={y(100)} stroke="var(--line)" strokeWidth={1} />
      {path ? <path d={path} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" /> : null}
      {points.map((p) =>
        p.score === null ? null : (
          <circle key={p.month} cx={x(p.month)} cy={y(p.score)} r={2.5} fill={p.confidence === "low" ? "var(--canvas)" : "var(--series-1)"} stroke="var(--series-1)" strokeWidth={1.25}>
            <title>{`${monthName(p.month)}: ${p.score} from ${p.tasksCounted} ${p.tasksCounted === 1 ? "task" : "tasks"}`}</title>
          </circle>
        ),
      )}
      {last ? (
        <text x={(x(last.month) ?? 0) + 8} y={y(last.score as number)} dy="0.34em" fontSize={12} fontWeight={600} className="num" fill="var(--ink)">
          {last.score}
        </text>
      ) : null}
    </svg>
  );
}
