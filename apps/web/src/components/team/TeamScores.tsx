"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Select } from "@/components/ui/Select";
import type { TeamScoresDTO } from "@/server/services/team-scores";
import { MiniTrend } from "./MiniTrend";

const ALL = "__all";
const short = (m: string) => {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(y, mo - 1, 1)));
};

/**
 * Everyone's score for the month, newest history beside it. Filters are client-side: by project, or by team
 * (the projects one lead leads). People with no counted tasks are listed with "No score", not hidden and not zero.
 */
export function TeamScores({ data }: { data: TeamScoresDTO }) {
  const [project, setProject] = useState(ALL);
  const [team, setTeam] = useState(ALL);
  const [table, setTable] = useState(false);

  const rows = useMemo(() => {
    const teamProjects = team === ALL ? null : new Set(data.teams.find((t) => t.leadUserId === team)?.projectIds ?? []);
    return data.rows.filter((r) => (project === ALL || r.projectIds.includes(project)) && (!teamProjects || r.projectIds.some((id) => teamProjects.has(id))));
  }, [data, project, team]);
  const months = data.rows[0]?.trend.map((t) => t.month) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-52"><Select aria-label="Project" value={project} onValueChange={setProject} options={[{ value: ALL, label: "All projects" }, ...data.projects.map((p) => ({ value: p.id, label: p.name }))]} className="min-w-44" /></div>
          {data.teams.length > 0 ? (
            <div className="w-52"><Select aria-label="Team" value={team} onValueChange={setTeam} options={[{ value: ALL, label: "Everyone" }, ...data.teams.map((t) => ({ value: t.leadUserId, label: `Team of ${t.name}` }))]} className="min-w-44" /></div>
          ) : null}
        </div>
        <button type="button" onClick={() => setTable((t) => !t)} className="text-sm text-ink-3 underline decoration-line-strong underline-offset-4 hover:text-ink">
          {table ? "Show charts" : "Show as table"}
        </button>
      </div>
      <p className="num text-xs text-ink-3">Scale 0–100 · hollow: fewer than 5 tasks</p>

      {rows.length === 0 ? (
        <p className="py-4 text-sm text-ink-3">Nobody matches these filters</p>
      ) : table ? (
        <div className="overflow-x-auto">
          <table className="table-stack w-full text-base min-[640px]:min-w-[36rem]">
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-3">
                <th className="py-2 pr-4 font-normal">Person</th>
                {months.map((m) => (
                  <th key={m} className="py-2 pr-3 text-right font-normal">
                    {short(m)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.personId} className="border-b border-line">
                  <td className="py-2.5 pr-4">
                    <Link href={`/team/scores/${r.personId}?month=${data.month}`} className="text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
                      {r.displayName}
                    </Link>
                  </td>
                  {r.trend.map((t) => (
                    <td key={t.month} data-label={short(t.month)} className="num py-2.5 pr-3 text-right">
                      {t.score ?? "–"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="flex flex-col border-t border-line" aria-label="Scores">
          {rows.map((r) => (
            <li key={r.personId} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line py-4" data-testid="score-row">
              <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
                <Link href={`/team/scores/${r.personId}?month=${data.month}`} className="min-w-0 text-md font-medium text-ink hover:underline hover:decoration-line-strong hover:underline-offset-4">
                  <span className="block truncate">{r.displayName}</span>
                </Link>
                <p className="text-sm text-ink-3">
                  {r.score === null ? "No tasks counted this month" : `${r.tasksCounted} ${r.tasksCounted === 1 ? "task" : "tasks"} counted${r.confidence === "low" ? ", a rough signal" : ""}`}
                  {r.adjusted ? ", manually adjusted" : ""}
                  {!r.isUser ? ", no account" : ""}
                </p>
              </div>
              <p className="num w-16 text-right text-xl font-semibold text-ink" aria-label={r.score === null ? "No score" : `Score ${r.score} out of 100`}>
                {r.score ?? <span className="text-base font-normal text-ink-3">No score</span>}
              </p>
              <MiniTrend points={r.trend} name={r.displayName} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
