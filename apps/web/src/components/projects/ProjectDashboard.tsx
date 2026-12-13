"use client";

import Link from "next/link";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { Dial } from "@/components/dial/Dial";
import { AvatarStack } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { HealthChip } from "@/components/ui/Chip";
import { EmptyState } from "@/components/ui/EmptyState";
import { HowCalculated } from "@/components/ui/Popover";
import { Select } from "@/components/ui/Select";
import { Tooltip } from "@/components/ui/Tooltip";
import { SectionHead, Stat, StatRow } from "@/components/ui/Stat";
import { useMotionTokens } from "@/lib/motion";
import { IconCheck, IconDocument, IconPlus } from "@/components/ui/icons";
import { HEALTH } from "@/components/ui/health";
import { Empty } from "@/components/app/Empty";
import { pageTitleClass } from "@/components/app/PageHeader";
import { usePaletteProjects } from "@/hooks/usePaletteSources";
import type { DashboardData } from "@/server/dal-projects";
import type { DashboardCardDTO } from "@/server/services/project-view";
import { WaitingOnYou } from "@/components/requests/WaitingOnYou";
import { DialMorph, DialTransitionStyle, setDialHandoff, useDialHandoff } from "./DialTransition";
import { formatDay, sentenceCase } from "./format";
import { forecastWords, HEALTH_ORDER, uiHealth } from "./forecast-words";

type HealthFilter = "all" | "on_track" | "at_risk" | "off_track" | "unknown" | "done" | "stale";

const HEALTH_FILTERS: { value: HealthFilter; label: string }[] = [
  { value: "all", label: "Health: all" },
  { value: "off_track", label: "Off track" },
  { value: "at_risk", label: "At risk" },
  { value: "on_track", label: "On track" },
  { value: "unknown", label: "No data yet" },
  { value: "done", label: "Done" },
  { value: "stale", label: "No recent change" },
];

const target = (c: DashboardCardDTO) => c.targetDate ?? c.schedule.plannedFinish;

/**
 * Dashboard (DESIGN.md §10): an unboxed list with a hairline between rows and the dial at the left
 * of each row. Every number comes from the engine through `getDashboard` (B4); the summary line
 * uses the MATH_SPEC §17 definitions.
 */
export function ProjectDashboard({ data, org }: { data: DashboardData; /** Slice 13 line: founders the organisation summary, members their standing. */ org?: ReactNode }) {
  const { dashboard, people } = data;
  const cards = dashboard.cards;
  const summary = dashboard.summary;
  const [owner, setOwner] = useState("all");
  const [health, setHealth] = useState<HealthFilter>("all");

  const ownerName = useMemo(() => {
    const byUser = new Map(people.filter((p) => p.userId).map((p) => [p.userId as string, p.displayName]));
    return (userId: string | null) => (userId ? (byUser.get(userId) ?? null) : null);
  }, [people]);
  const owners = useMemo(() => {
    const ids = [...new Set(cards.map((p) => p.ownerUserId).filter((x): x is string => !!x))];
    return ids.map((id) => ({ id, name: ownerName(id) ?? "Unknown" })).sort((a, b) => a.name.localeCompare(b.name));
  }, [cards, ownerName]);

  const palette = useMemo(() => cards.map((p) => ({ id: p.id, name: p.name, healthLabel: p.done ? "Done" : HEALTH[uiHealth(p.health)].label })), [cards]);
  usePaletteProjects(palette);

  const shown = useMemo(() => {
    const list = cards.filter(
      (p) => (owner === "all" || p.ownerUserId === owner) && (health === "all" || (health === "stale" ? p.stale : p.health === health)),
    );
    // One order, decided by Reckon: worst health first, then the nearest due date (UI1 removed the sort control).
    const due = (a: DashboardCardDTO, b: DashboardCardDTO) => (target(a) ?? "9999").localeCompare(target(b) ?? "9999");
    return [...list].sort((a, b) => HEALTH_ORDER[a.health] - HEALTH_ORDER[b.health] || due(a, b) || a.name.localeCompare(b.name));
  }, [cards, owner, health]);

  if (cards.length === 0) {
    return (
      <>
        <Header />
        <div className="h-6" />
        <Empty
          title="No projects yet"
          action={
            <>
              <Button asChild variant="primary">
                <Link href="/projects/new?from=blank">
                  <IconPlus size={16} />
                  New project
                </Link>
              </Button>
              <Button asChild variant="secondary">
                <Link href="/projects/new/prd">
                  <IconDocument size={16} />
                  Start from a PRD
                </Link>
              </Button>
            </>
          }
        />
      </>
    );
  }

  const filtered = owner !== "all" || health !== "all";

  return (
    <>
      <DialTransitionStyle />
      <Header asOf={formatDay(summary.asOf)} />
      <StatRow className="mb-6 border-t-0">
        <Stat
          testId="dashboard-summary"
          label="Active projects"
          value={summary.activeProjects}
          explain={
            <HowCalculated
              title="What these numbers count"
              steps={[
                { label: "Active projects", value: summary.activeProjects },
                { label: "Off track", value: summary.offTrack },
                { label: "At risk", value: summary.atRisk - summary.offTrack },
                { label: "Due this week", value: summary.dueThisWeek },
                { label: "Tasks done this week", value: summary.tasksDoneThisWeek },
              ]}
              footnote={
                <>
                  Active means not archived and not finished. This week is Monday {formatDay(summary.week.start)} to Sunday {formatDay(summary.week.end)}. A project is due
                  this week when its target date (or, without one, the baseline’s planned finish) falls in it. Tasks done counts top-level tasks finished this week.
                </>
              }
              asOf={formatDay(summary.asOf)}
            />
          }
        />
        <Stat
          label="At risk or off track"
          value={summary.atRisk}
          tone={summary.offTrack > 0 ? HEALTH["off-track"].ink : summary.atRisk > 0 ? HEALTH["at-risk"].ink : undefined}
          sub={summary.offTrack ? `${summary.offTrack} off track` : undefined}
        />
        <Stat label="Due this week" value={summary.dueThisWeek} />
        <Stat label="Tasks done this week" value={summary.tasksDoneThisWeek} />
        {org}
      </StatRow>
      <WaitingOnYou projectName={(id) => cards.find((c) => c.id === id)?.name ?? null} />

      <section aria-labelledby="portfolio-h" className="flex flex-col">
        <SectionHead
          id="portfolio-h"
          title="Portfolio"
          count={filtered ? undefined : cards.length}
          meta={filtered ? `${shown.length} of ${cards.length}` : undefined}
          actions={
            <div role="group" aria-label="Filter projects" className="flex items-center gap-2">
              <Select
                size="sm"
                aria-label="Filter by health"
                value={health}
                onValueChange={(v) => setHealth(v as HealthFilter)}
                className="w-auto! min-w-32"
                options={HEALTH_FILTERS}
              />
              <Select
                size="sm"
                aria-label="Filter by owner"
                value={owner}
                onValueChange={setOwner}
                className="w-auto! min-w-32"
                options={[{ value: "all", label: "Owner: all" }, ...owners.map((o) => ({ value: o.id, label: o.name }))]}
              />
            </div>
          }
        />
        {shown.length === 0 ? (
          <EmptyState
            compact
            title="No projects match these filters"
            action={
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setOwner("all");
                  setHealth("all");
                }}
              >
                Clear filters
              </Button>
            }
          />
        ) : (
          <div className="flex flex-col" data-testid="project-list">
            <div aria-hidden className={`sticky top-(--sticky-top) z-10 hidden h-8 items-center border-b border-line bg-canvas text-xs text-ink-3 min-[1024px]:grid ${ROW_GRID}`}>
              <span>Progress</span>
              <span>Project</span>
              <span>Health</span>
              <span>Due</span>
              <span>Forecast</span>
              <span>Against plan</span>
              <span>Owner</span>
              <span>People</span>
            </div>
            <LayoutGroup>
              <ul className="flex flex-col">
                <AnimatePresence initial={false}>
                  {shown.map((p, i) => (
                    <Row key={p.id} p={p} index={i} owner={ownerName(p.ownerUserId)} />
                  ))}
                </AnimatePresence>
              </ul>
            </LayoutGroup>
          </div>
        )}
      </section>
    </>
  );
}

/* Progress | project | health | due | forecast | against plan | owner | people (≥ 1024 px). Narrower: ring, then the rest stacked. */
const ROW_GRID =
  "min-[1024px]:grid-cols-[72px_minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,1.2fr)_minmax(0,1.3fr)_minmax(0,0.9fr)_72px] min-[1024px]:gap-x-4";

function Header({ asOf }: { asOf?: string }) {
  return (
    <header className="flex min-h-10 flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line pb-3">
      <div className="flex items-baseline gap-3">
        <h1 className={pageTitleClass}>Projects</h1>
        {asOf ? <span className="num text-sm text-ink-3">As of {asOf}</span> : null}
      </div>
      <div className="flex items-center gap-2">
        {/* Phones start from "New project", which offers a PRD too. */}
        <span className="hidden min-[640px]:contents">
          <Button asChild variant="secondary">
            <Link href="/projects/new/prd">
              <IconDocument size={15} />
              From a PRD
            </Link>
          </Button>
        </span>
        <Button asChild variant="primary">
          <Link href="/projects/new?from=blank">
            <IconPlus size={15} />
            New project
          </Link>
        </Button>
      </div>
    </header>
  );
}

function DoneMark() {
  return (
    <span className="inline-flex h-5 items-center gap-1.5 text-sm font-medium whitespace-nowrap text-on-track-ink">
      <IconCheck size={14} strokeWidth={1.8} />
      Done
    </span>
  );
}

function Row({ p, index, owner }: { p: DashboardCardDTO; index: number; owner: string | null }) {
  const handoff = useDialHandoff();
  const t = useMotionTokens();
  const health = uiHealth(p.health);
  const f = forecastWords(p.forecast);
  const due = target(p);
  const overdue = !p.done && !!p.targetDate && p.targetDate < p.asOf;
  const people = p.activeContributors.map((c) => c.displayName);
  const planned = p.planned?.bp == null ? undefined : p.planned.bp / 100;
  const against = p.done ? "Finished" : p.schedule.daysAheadText ? sentenceCase(p.schedule.daysAheadText) : "No baseline";
  const behind = !p.done && /behind/.test(p.schedule.daysAheadText ?? "");
  const handed = handoff?.projectId === p.id;

  const tip = (
    <span className="flex flex-col gap-0.5">
      <span className="num">
        {p.points.done} of {p.points.total} points done
      </span>
      {f.value ? (
        <span>
          {f.lead} <span className="forecast">{f.value}</span>
          {p.forecast.confidence ? ` (${p.forecast.confidence} by ${formatDay(p.forecast.p85Date)})` : ""}
        </span>
      ) : (
        <span className="text-ink-2">{f.lead}</span>
      )}
    </span>
  );

  const forecastText = f.value ? (
    <span className={f.forecast ? "forecast text-ink" : "text-ink"}>{f.value}</span>
  ) : (
    <span className="text-ink-3">{f.lead}</span>
  );

  return (
    // Rows rise in 30 ms apart on first paint (`enter`); filters add, remove and reorder them on the `list`
    // spring (layout animation); a press scales the row to 0.99 (`press`: MOTION_SPEC §3).
    <motion.li
      layout="position"
      initial={false}
      exit={{ opacity: 0, transition: t.fade.list }}
      transition={t.move.list}
      className="enter border-b border-line"
      style={{ "--i": index } as CSSProperties}
      data-testid="project-row"
      data-project-id={p.id}
    >
      <Link
        href={`/projects/${p.id}`}
        prefetch
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          const desktop = window.matchMedia("(min-width: 1024px)").matches;
          setDialHandoff({
            projectId: p.id,
            text: p.progressText,
            bp: p.progressBp,
            done: p.done,
            planned,
            health,
            stale: p.stale,
            manual: p.manual.isManual,
            variant: desktop ? "desktop" : "phone",
          });
        }}
        className={`press group grid grid-cols-[72px_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 py-2.5 transition-shadow [--press-scale:0.995] hover:shadow-[inset_2px_0_0_var(--line-strong)] min-[1024px]:h-12 min-[1024px]:py-0 ${ROW_GRID}`}
      >
        <Tooltip content={tip} side="right">
          <span className="num row-span-3 flex items-center gap-2 text-sm text-ink min-[1024px]:row-span-1">
            <DialMorph active={handed}>
              <Dial
                text={p.progressText}
                bp={p.progressBp}
                done={p.done}
                planned={planned}
                health={health}
                stale={p.stale}
                manual={p.manual.isManual}
                size="card"
                px={28}
                bare
                from={handed ? "value" : "zero"}
              />
            </DialMorph>
            {p.progressText}
          </span>
        </Tooltip>

        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-base font-medium text-ink" title={p.name}>
            <span className="link-slide">{p.name}</span>
          </span>
          {p.isDemo ? <span className="shrink-0 text-xs text-ink-3">Demo</span> : null}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
          {p.done ? <DoneMark /> : <HealthChip health={health} size="sm" />}
          {p.stale ? <HealthChip health="stale" size="sm" /> : null}
        </span>
        {/* Phone: due, forecast and distance from plan on one line. */}
        <span className="num col-start-2 truncate text-sm text-ink-2 min-[1024px]:hidden">
          {due ? <span className={overdue ? "text-off-track-ink" : undefined}>Due {formatDay(due)}</span> : "No target"}
          <span aria-hidden> · </span>
          {forecastText}
          <span aria-hidden> · </span>
          <span className={behind ? "text-off-track-ink" : undefined}>{against}</span>
        </span>

        <span className={`num hidden truncate text-sm min-[1024px]:block ${overdue ? "text-off-track-ink" : "text-ink"}`} title={!p.targetDate && due ? "Planned finish" : undefined}>
          {due ? formatDay(due) : <span className="text-ink-3">–</span>}
        </span>
        <span className="num hidden truncate text-sm min-[1024px]:block">{forecastText}</span>
        <span className={`num hidden truncate text-sm min-[1024px]:block ${behind ? "text-off-track-ink" : "text-ink-2"}`}>{against}</span>
        <span className="hidden truncate text-sm text-ink-2 min-[1024px]:block">{owner ?? <span className="text-ink-3">–</span>}</span>
        <span className="hidden min-[1024px]:block">
          {people.length ? <AvatarStack names={people} size="sm" max={3} /> : <span className="text-sm text-ink-3">–</span>}
        </span>
      </Link>
    </motion.li>
  );
}
