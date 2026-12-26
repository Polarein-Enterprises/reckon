"use client";

import { startTransition, useOptimistic, type ReactNode } from "react";
import { Dial } from "@/components/dial/Dial";
import { HealthChip } from "@/components/ui/Chip";
import { HowCalculated, Popover } from "@/components/ui/Popover";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { IconCheck, IconChevronDown } from "@/components/ui/icons";
import { Stat, StatRow } from "@/components/ui/Stat";
import { updateProject } from "@/server/actions/projects";
import type { CalibrationDTO } from "@/server/services/calibration";
import type { BaselineDTO, ProjectDTO } from "@/server/services/dto";
import type { ProjectHeaderDTO } from "@/server/services/project-view";
import { BandDialFrame, DialMorph, HEADER_ROW, HEADER_TITLE, useDialHandoff } from "./DialTransition";
import { forecastExplain, healthExplain, paceExplain, plannedExplain, progressExplain, type TaskTitles } from "./explain";
import { formatDay, formatRange, humanizeDates, sentenceCase } from "./format";
import { forecastWords, uiHealth } from "./forecast-words";
import { Stagger } from "./Stagger";

export const PROJECT_STATUS_LABEL: Record<ProjectDTO["status"], string> = {
  planning: "Planning",
  active: "Active",
  paused: "Paused",
  done: "Done",
  cancelled: "Cancelled",
};

function StatusControl({ project, canEdit }: { project: ProjectDTO; canEdit: boolean }) {
  const [status, setStatus] = useOptimistic(project.status);
  const toast = useToast();
  if (!canEdit) return <span className="text-sm text-ink-2">{PROJECT_STATUS_LABEL[status]}</span>;
  return (
    <Select
      size="sm"
      aria-label="Project status"
      value={status}
      className="w-auto! min-w-28"
      onValueChange={(v) => {
        const next = v as ProjectDTO["status"];
        const prev = project.status;
        if (next === prev) return;
        startTransition(async () => {
          setStatus(next);
          const r = await updateProject({ projectId: project.id, status: next }).catch(() => null);
          if (!r?.ok) {
            toast.show({ tone: "error", message: `Status not changed. ${r ? r.error.message : "The server didn’t answer."}` });
            return;
          }
          toast.show({
            message: `Project marked ${PROJECT_STATUS_LABEL[next].toLowerCase()}`,
            duration: 8000,
            action: {
              label: "Undo",
              onAction: () => {
                startTransition(async () => {
                  setStatus(prev);
                  const u = await updateProject({ projectId: project.id, status: prev }).catch(() => null);
                  if (!u?.ok) toast.show({ tone: "error", message: "Couldn’t undo the status change." });
                });
              },
            },
          });
        });
      }}
      options={(Object.keys(PROJECT_STATUS_LABEL) as ProjectDTO["status"][]).map((s) => ({ value: s, label: PROJECT_STATUS_LABEL[s] }))}
    />
  );
}

/** "6 working days behind" → value "6", unit "working days behind"; texts without a leading number stay whole. */
function splitDays(value: number | null, text: string): { value: string; unit?: string } {
  const n = value == null ? null : String(Math.abs(value));
  if (n && n !== "0" && text.startsWith(`${n} `)) return { value: n, unit: text.slice(n.length + 1) };
  return { value: sentenceCase(text) };
}

/**
 * Detail header (UI1): one compact block. Row 1: the dial (64 px), the name, status, health and the
 * extra chips (check-in age, Notion). Row 2: owner, target and points as meta values. Then the key
 * numbers as stat tiles with their (?) popovers, and the as-of line with the other forecasts.
 * `data-slot="metrics-header"` marks the region.
 */
export function ProjectHeader({
  project,
  ownerName,
  header,
  calibration,
  baseline,
  titles,
  canEdit,
  extra,
}: {
  project: ProjectDTO;
  ownerName: string | null;
  header: ProjectHeaderDTO;
  calibration: CalibrationDTO;
  baseline: BaselineDTO | null;
  titles: TaskTitles;
  canEdit: boolean;
  /** Extra items for the status line, e.g. the check-in age and the Notion sync badge. */
  extra?: ReactNode;
}) {
  const handoff = useDialHandoff();
  const health = uiHealth(header.health.level);
  const f = forecastWords(header.forecast);
  const asOf = formatDay(header.asOf);
  const planned = header.planned?.bp == null ? undefined : header.planned.bp / 100;
  const mc = header.forecasts.monteCarlo;
  const target = project.targetDate;
  const days = header.daysAhead.text ? splitDays(header.daysAhead.value, header.daysAhead.text) : null;
  const behind = (header.daysAhead.value ?? 0) < 0 || /behind/.test(header.daysAhead.text ?? "");

  return (
    <section data-slot="metrics-header" data-ready="true" aria-label="Project summary" className="flex flex-col gap-4">
      <div data-slot="project-title" className={HEADER_ROW}>
        <BandDialFrame>
          <DialMorph>
            <Dial
              text={header.progressText}
              bp={header.progressBp}
              done={header.done}
              planned={header.done ? undefined : planned}
              health={health}
              stale={header.health.stale}
              manual={header.manual.isManual}
              size="card"
              px={64}
              from={handoff?.projectId === project.id ? "value" : "zero"}
            />
          </DialMorph>
        </BandDialFrame>
        <div className="enter flex min-w-0 flex-1 flex-col gap-5 min-[768px]:gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1 className={HEADER_TITLE}>{project.name}</h1>
            <span className="inline-flex items-center gap-0.5" data-testid="project-health">
              {header.done ? (
                <span className="inline-flex h-6 items-center gap-1.5 text-sm font-medium text-on-track-ink">
                  <IconCheck size={16} strokeWidth={1.8} />
                  Done
                </span>
              ) : (
                <HealthChip health={health} />
              )}
              <HowCalculated triggerLabel="How is health worked out?" {...healthExplain(header, asOf)} />
            </span>
            {header.health.stale ? <HealthChip health="stale" detail={`${header.health.idleWorkingDays}d`} /> : null}
          </div>
          {/* Phones: 20 px between wrapped lines, so the 24 px controls keep separate 44 px touch areas. */}
          <div className="num flex flex-wrap items-center gap-x-4 gap-y-5 text-sm text-ink-2 min-[768px]:gap-y-1">
            <StatusControl project={project} canEdit={canEdit} />
            {ownerName ? (
              <span>
                <span className="text-ink-3">Owner </span>
                {ownerName}
              </span>
            ) : null}
            {target ? (
              <span>
                <span className="text-ink-3">Target </span>
                {formatDay(target)}
              </span>
            ) : null}
            <span className="inline-flex items-center gap-0.5" data-testid="progress-points">
              {header.manual.isManual ? `Set by hand${header.manual.setDate ? ` on ${formatDay(header.manual.setDate)}` : ""}` : `${header.points.done} of ${header.points.total} points done`}
              <HowCalculated triggerLabel="How is progress calculated?" {...progressExplain(header, titles, asOf)} />
            </span>
            {project.isDemo ? <span className="text-ink-3">Demo data</span> : null}
            {extra}
          </div>
        </div>
      </div>

      <Stagger index={1}>
        <StatRow cols={4}>
          <Stat
            testId="planned-finish"
            label="Planned finish"
            explain={<HowCalculated triggerLabel="How is the planned finish worked out?" {...plannedExplain(header, baseline, asOf)} />}
            value={header.plannedFinish ? formatDay(header.plannedFinish) : <span className="text-ink-3">No baseline</span>}
            sub={header.planned ? `${header.planned.text} planned by today` : undefined}
          />
          <Stat
            testId="forecast-finish"
            label={header.done ? "Finished" : "Forecast finish"}
            explain={<HowCalculated triggerLabel="How is the forecast calculated?" {...forecastExplain(header, calibration, asOf)} />}
            forecast={!!f.value && f.forecast}
            value={f.value ? (mc && mc.p50Date && mc.p85Date && !header.done ? formatRange(mc.p50Date, mc.p85Date) : f.value) : <span className="text-ink-3">{f.lead}</span>}
            sub={mc && mc.p50Date && !header.done ? <>Even chance by <span className="forecast">{formatDay(mc.p50Date)}</span>{mc.p85Date ? <>, 17 in 20 by <span className="forecast">{formatDay(mc.p85Date)}</span></> : null}</> : undefined}
          />
          <Stat
            testId="days-ahead"
            label="Against plan"
            explain={<HowCalculated triggerLabel="How is ahead or behind worked out?" {...paceExplain(header, asOf)} />}
            tone={!header.done && days && behind ? "var(--health-off-track-ink)" : undefined}
            value={header.done ? "Finished" : days ? days.value : <span className="text-ink-3">No baseline</span>}
            // Leading space keeps "6 working days behind" one phrase for screen readers and text search.
            unit={header.done || !days?.unit ? undefined : ` ${days.unit}`}
            sub={header.pace.spiTDisplay && !header.done ? `Pace ${header.pace.spiTDisplay}×` : undefined}
          />
          <Stat
            testId="chance-on-time"
            label={target ? `Chance by ${formatDay(target)}` : "Chance on time"}
            forecast
            value={header.done ? "–" : (header.chanceOnTime ?? <span className="text-ink-3">–</span>)}
            sub={!header.done && target && target < header.asOf ? "This date has passed" : header.forecast.rough ? "Rough estimate" : undefined}
          />
        </StatRow>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pt-2">
          <p className="num text-xs text-ink-3">
            As of {asOf}
            {mc && !header.done && (mc.model === "pace" || mc.model === "counts") ? <span data-testid="forecast-meaning">. The forecast dates say when, at this pace, as much work as is open now is finished. The last few tasks often take longer.</span> : null}
          </p>
          <ForecastsPanel header={header} calibration={calibration} />
        </div>
      </Stagger>
    </section>
  );
}

const METHOD_LABEL = { monte_carlo: "Main forecast", ev_pace: "Earned-value pace", ewma: "Recent velocity" } as const;

/** Where the main forecast's dates come from, per trained model. */
const MAIN_BASIS: Record<"release" | "pace" | "counts" | "none", (runs: string, days: number) => string> = {
  release: (runs, days) => `A model trained on finished releases, on ${runs} runs drawn from the last ${days} working days of completed points`,
  pace: () => "How fast tasks were finished lately and how many are open. The last few tasks often take longer",
  counts: () => "A rough estimate from the number of tasks and the age of the work, because most finished tasks have no finish date or were added already finished",
  none: (runs, days) => `${runs} runs drawn from the last ${days} working days of completed points`,
};

/** "All three forecasts": Monte Carlo, earned-value pace and recent velocity, with the reasons any is missing. */
function ForecastsPanel({ header, calibration }: { header: ProjectHeaderDTO; calibration: CalibrationDTO }) {
  const fc = header.forecasts;
  const reason = (m: keyof typeof METHOD_LABEL) => fc.unavailable.find((u) => u.method === m)?.reason ?? "Not enough data yet.";
  const rows: { key: keyof typeof METHOD_LABEL; finish: ReactNode; basis: ReactNode }[] = [
    {
      key: "monte_carlo",
      finish: fc.monteCarlo ? (
        fc.monteCarlo.p85Date ? (
          <span className="forecast">
            {fc.monteCarlo.p50Date ? `Even chance by ${formatDay(fc.monteCarlo.p50Date)}, ` : ""}17 in 20 by {formatDay(fc.monteCarlo.p85Date)}
            {fc.monteCarlo.p95Date && (fc.monteCarlo.model === null || fc.monteCarlo.model === "release") ? <span className="text-ink-3">, 19 in 20 by {formatDay(fc.monteCarlo.p95Date)}</span> : null}
          </span>
        ) : (
          fc.monteCarlo.p50Date ? <span className="forecast">Even chance by {formatDay(fc.monteCarlo.p50Date)}, but it may take over 8 years</span> : "Beyond 8 years"
        )
      ) : null,
      basis: fc.monteCarlo
        ? `${MAIN_BASIS[fc.monteCarlo.model ?? "none"](fc.monteCarlo.runs.toLocaleString("en-GB"), fc.monteCarlo.windowDays)}${fc.monteCarlo.chance && header.project.targetDate ? `; ${fc.monteCarlo.chance.text} chance by ${formatDay(header.project.targetDate)}` : ""}.`
        : humanizeDates(reason("monte_carlo")),
    },
    {
      key: "ev_pace",
      finish: fc.evPace ? (fc.evPace.date ? <span className="forecast">{formatDay(fc.evPace.date)}</span> : "Beyond 8 years") : null,
      basis: fc.evPace ? `Planned duration divided by the pace, ${fc.evPace.paceDisplay ?? "—"}× the plan.` : humanizeDates(reason("ev_pace")),
    },
    {
      key: "ewma",
      finish: fc.ewma ? (fc.ewma.date ? <span className="forecast">around {formatDay(fc.ewma.date)}</span> : "Beyond 8 years") : null,
      basis: fc.ewma ? `Remaining points at the smoothed recent rate of ${fc.ewma.pointsPerWeek} points a week. A rough estimate, with no range.` : humanizeDates(reason("ewma")),
    },
  ];
  return (
    <Popover
      align="end"
      className="w-[min(36rem,calc(100vw-24px))]"
      trigger={
        <button type="button" className="inline-flex h-6 items-center gap-1 text-xs text-ink-2 hover:text-ink">
          All forecasts
          <IconChevronDown size={12} />
        </button>
      }
    >
      <table className="num w-full text-sm">
        <caption className="sr-only">All forecasts</caption>
        <thead>
          <tr className="border-b border-line text-left text-xs text-ink-3">
            <th scope="col" className="h-7 pr-3 font-normal">Method</th>
            <th scope="col" className="h-7 pr-3 font-normal">Finish</th>
            <th scope="col" className="h-7 font-normal">Basis</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-line align-top last:border-b-0">
              <th scope="row" className="py-2 pr-3 text-left font-medium whitespace-nowrap text-ink">
                {r.key === "monte_carlo" && fc.monteCarlo?.model ? (header.forecast.methodName ?? METHOD_LABEL[r.key]) : METHOD_LABEL[r.key]}
                {fc.primary === r.key ? <span className="block text-xs font-normal text-ink-3">Shown</span> : null}
              </th>
              <td className="py-2 pr-3 whitespace-nowrap text-ink">{r.finish ?? <span className="text-ink-3">–</span>}</td>
              <td className="py-2 text-xs text-ink-2">{r.basis}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-ink-3" data-testid="calibration-line">{calibration.text}</p>
    </Popover>
  );
}
