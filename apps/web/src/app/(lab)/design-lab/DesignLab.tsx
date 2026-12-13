"use client";

import { useState, type ReactNode } from "react";
import { Dial, type DialProps } from "@/components/dial/Dial";
import {
  AvatarStack,
  Avatar,
  Button,
  Chip,
  Dialog,
  DialogClose,
  EmptyState,
  Field,
  HealthChip,
  HowCalculated,
  IconButton,
  IconCalendar,
  IconCheckIn,
  IconFilter,
  IconMore,
  IconOffline,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconShare,
  IconTrash,
  Input,
  Kbd,
  Progress,
  Select,
  Sheet,
  Skeleton,
  SkeletonText,
  Tabs,
  Textarea,
  ToastCard,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  useToast,
  HEALTH,
  type Health,
} from "@/components/ui";
import * as Icons from "@/components/ui/icons";
import { VisualLab } from "./VisualLab";

/* All values on this page are demo values for reviewing the design. */

const MILESTONES = [
  { start: 0, end: 22, name: "Design" },
  { start: 22, end: 58, name: "Payments" },
  { start: 58, end: 86, name: "Checkout flow" },
  { start: 86, end: 100, name: "Launch" },
];

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-6 border-t border-line pt-8">
      <div className="flex max-w-prose flex-col gap-1">
        <h2 id={id} className="text-lg font-medium">
          {title}
        </h2>
        {note ? <p className="text-sm text-ink-2">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

/* Colours are shown the way they are used: inks as text, lines as lines, data colours as arcs. */
function TextSample({ name, token }: { name: string; token: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="w-10 text-xl font-medium" style={{ color: `var(${token})` }}>
        Aa
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-sm font-medium text-ink">{name}</span>
        <span className="truncate text-xs text-ink-3">{token}</span>
      </span>
    </div>
  );
}

function StrokeSample({ name, token, width = 1 }: { name: string; token: string; width?: number }) {
  return (
    <div className="flex items-center gap-3">
      <svg width="40" height="20" aria-hidden className="shrink-0">
        {width > 1 ? (
          <path d="M 4 17 A 16 16 0 0 1 36 17" fill="none" stroke={`var(${token})`} strokeWidth={width} />
        ) : (
          <line x1="0" y1="10" x2="40" y2="10" stroke={`var(${token})`} strokeWidth={1} />
        )}
      </svg>
      <span className="flex min-w-0 flex-col">
        <span className="text-sm font-medium text-ink">{name}</span>
        <span className="truncate text-xs text-ink-3">{token}</span>
      </span>
    </div>
  );
}

function DialCell({ caption, ...props }: DialProps & { caption: string }) {
  return (
    <figure className="flex flex-col items-center gap-3">
      <Dial {...props} />
      <figcaption className="max-w-36 text-center text-xs text-ink-3">{caption}</figcaption>
    </figure>
  );
}

interface DemoProject {
  name: string;
  /** Engine-shaped progress (demo values): basis points and the engine's text. */
  bp: number;
  text: string;
  planned: number;
  /** Distance from plan as the engine would word it (demo). */
  against: string;
  health: Health;
  due: string;
  likely: string;
  people: string[];
  stale?: boolean;
}

const PROJECTS: DemoProject[] = [
  {
    name: "Checkout rebuild",
    bp: 6240,
    text: "62%",
    planned: 70,
    against: "8 pts behind",
    health: "at-risk",
    due: "12 Dec",
    likely: "18–24 Dec",
    people: ["Asha Kumar", "Ravi Shah", "Mei Lin", "Tom Okafor"],
  },
  { name: "Mobile app v2", bp: 3810, text: "38%", planned: 35, against: "3 pts ahead", health: "on-track", due: "30 Jan", likely: "22–29 Jan", people: ["Mei Lin", "Jon Tate"] },
  {
    name: "Data export",
    bp: 4100,
    text: "41%",
    planned: 66,
    against: "25 pts behind",
    health: "off-track",
    due: "15 Dec",
    likely: "9–20 Jan",
    people: ["Asha Kumar"],
    stale: true,
  },
];

/** Dashboard row (DESIGN.md §10): unboxed, dial at left, hairline between rows. */
function ProjectRow({ p }: { p: DemoProject }) {
  return (
    <li className="border-b border-line">
      <a
        href="#projects"
        className="group grid grid-cols-[64px_minmax(0,1fr)] items-center gap-x-4 gap-y-1 py-4 min-[768px]:grid-cols-[88px_minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_96px] min-[768px]:gap-x-6"
      >
        <span className="min-[768px]:hidden">
          <Dial bp={p.bp} text={p.text} planned={p.planned} health={p.health} size="card" px={64} stale={p.stale} />
        </span>
        <span className="hidden min-[768px]:block">
          <Dial bp={p.bp} text={p.text} planned={p.planned} health={p.health} size="card" px={88} stale={p.stale} />
        </span>
        <span className="flex min-w-0 flex-col gap-1">
          <span className="truncate text-md font-medium text-ink decoration-1 underline-offset-4 group-hover:underline">
            {p.name}
          </span>
          <span className="flex flex-wrap gap-x-3">
            <HealthChip health={p.health} size="sm" />
            {p.stale ? <HealthChip health="stale" size="sm" detail="6 days" /> : null}
          </span>
          <span className="text-sm text-ink-2 min-[768px]:hidden">
            Likely <span className="num forecast text-ink">{p.likely}</span>
          </span>
        </span>
        <span className="num hidden text-base text-ink min-[768px]:block">{p.due}</span>
        <span className="num forecast hidden text-base text-ink min-[768px]:block">{p.likely}</span>
        <span className="num hidden text-base text-ink-2 min-[768px]:block">{p.against}</span>
        <span className="hidden min-[768px]:block">
          <AvatarStack names={p.people} size="sm" max={3} />
        </span>
      </a>
    </li>
  );
}

function ProjectList() {
  return (
    <div className="flex flex-col">
      <div
        aria-hidden
        className="hidden grid-cols-[88px_minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_96px] gap-x-6 border-b border-line pb-2 text-sm text-ink-3 min-[768px]:grid"
      >
        <span />
        <span>Project</span>
        <span>Due</span>
        <span>Likely</span>
        <span>Against plan</span>
        <span>People</span>
      </div>
      <ul className="flex flex-col">
        {PROJECTS.map((p) => (
          <ProjectRow key={p.name} p={p} />
        ))}
      </ul>
    </div>
  );
}

function ToastDemo() {
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      onClick={() =>
        toast.show({
          message: "Task moved to Done",
          action: { label: "Undo", onAction: () => toast.show({ message: "Task moved back to In progress" }) },
        })
      }
    >
      Show undo toast
    </Button>
  );
}

export function DesignLab() {
  const [selectValue, setSelectValue] = useState("forecast");
  return (
    <TooltipProvider>
      <ToastProvider>
        <main className="mx-auto flex max-w-[1180px] flex-col gap-10 px-4 py-8 sm:px-8 sm:py-12">
          <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex max-w-prose flex-col gap-2">
              <h1 className="text-display text-2xl sm:text-3xl">Design lab</h1>
              <p className="text-ink-2">
                Every primitive, health state, dial and visual effect in one place, for screenshot review. All numbers on this page
                are demo values.
              </p>
            </div>
          </header>

          {/* Dials first: the signature component */}
          <Section
            id="dials"
            title="Dial"
            note="Arc = actual progress, butt caps, about 3% of the diameter, over a 1 px track. The short ink mark = planned progress for today. Outer hairline = milestones (darker where finished) or, when stale, a dashed ring."
          >
            <div className="flex flex-col items-center gap-10 py-4 lg:flex-row lg:items-center lg:justify-around">
              <DialCell
                caption="Header, 200 px. 62% done, plan says 70%, 4 milestones"
                bp={6240}
                text="62%"
                planned={70}
                health="at-risk"
                size="header"
                milestones={MILESTONES}
              />
              <DialCell caption="Share page, 280 px. 74% done, ahead of plan" bp={7460} text="74%" planned={68} health="on-track" size="share" milestones={MILESTONES} />
            </div>
            <div className="grid grid-cols-2 justify-items-center gap-x-6 gap-y-10 py-4 sm:grid-cols-3 lg:grid-cols-5">
              <DialCell caption="On track, 38% vs plan 35%" bp={3810} text="38%" planned={35} health="on-track" size="card" />
              <DialCell caption="At risk with milestones" bp={6240} text="62%" planned={70} health="at-risk" size="card" milestones={MILESTONES} />
              <DialCell caption="Off track and stale" bp={4100} text="41%" planned={66} health="off-track" size="card" stale />
              <DialCell caption="Under 1%: shows <1" bp={40} text="<1%" planned={6} health="on-track" size="card" />
              <DialCell caption="99.6% floors to 99" bp={9960} text="99%" planned={100} health="on-track" size="card" />
              <DialCell caption="All points done, one open 0-point task: 99%, not done" bp={9999} text="99%" planned={100} health="on-track" size="card" />
              <DialCell caption="Done" bp={10000} text="100%" done planned={100} health="on-track" size="card" />
              <DialCell caption="Set by hand" bp={4500} text="45%" planned={50} health="at-risk" size="card" manual />
              <DialCell caption="No data yet" bp={null} text="—" health="none" size="card" />
              <DialCell caption="Loading" value={0} health="none" size="card" loading />
              <DialCell caption="Phone row, 64 px" bp={6240} text="62%" planned={70} health="at-risk" size="card" px={64} />
            </div>
            <div className="flex flex-wrap items-start justify-around gap-10 py-4">
              <DialCell caption="Header, done" bp={10000} text="100%" done health="on-track" size="header" milestones={MILESTONES} />
              <DialCell caption="Header, set by hand" bp={4500} text="45%" planned={50} health="at-risk" size="header" manual />
              <DialCell caption="Header, no data" bp={null} text="—" health="none" size="header" />
            </div>
          </Section>

          <Section
            id="visual"
            title="Visual"
            note="Motion and type pieces with no pictures: row entrance and press, section intros, stat blocks and the change ticker (DESIGN.md §17)."
          >
            <VisualLab />
          </Section>

          <Section
            id="projects"
            title="Project list"
            note="Dashboard composition: one row per project, no boxes. Dial at left, then name and health, due date, likely finish (italic: a forecast), distance from plan, people. Hairlines between rows."
          >
            <ProjectList />
          </Section>

          <Section id="health" title="Health" note="Icon + word in the health colour. Never a fill, never colour alone. Stale is a flag shown beside the main state.">
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {(Object.keys(HEALTH) as Health[]).map((h) => (
                <HealthChip key={h} health={h} />
              ))}
              <HealthChip health="stale" detail="6 days" />
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {(Object.keys(HEALTH) as Health[]).map((h) => (
                <HealthChip key={h} health={h} size="sm" />
              ))}
            </div>
          </Section>

          <Section id="type" title="Type" note="Switzer by Indian Type Foundry throughout. Every figure is tabular; forecasts in italic.">
            <div className="flex flex-col gap-4">
              <p className="text-display text-3xl">Checkout rebuild</p>
              <p className="text-display text-2xl">Projects</p>
              <p className="text-display text-xl">
                62% done, likely by <span className="forecast">18 Dec</span>
              </p>
              <p className="text-lg font-medium">Burn-up</p>
              <p className="text-md font-medium">Milestones</p>
              <p className="max-w-prose">
                Progress counts only finished work, weighted by effort. 34 of 55 points are done. Three tasks have no
                estimate, so they count at the project&apos;s median of 3 points.
              </p>
              <p className="text-sm text-ink-2">
                Forecasts are set in italic: likely by <span className="forecast">18 Dec</span> (85% confidence).
              </p>
              <p className="text-xs text-ink-3">As of 11 Dec, 09:40</p>
              <table className="num w-full max-w-md text-sm">
                <caption className="sr-only">Tabular figures</caption>
                <thead>
                  <tr className="border-b border-line text-left text-ink-3">
                    <th className="py-2 font-normal">Person</th>
                    <th className="py-2 text-right font-normal">Done</th>
                    <th className="py-2 text-right font-normal">Open points</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-line">
                    <td className="py-2">Asha Kumar</td>
                    <td className="text-right">11</td>
                    <td className="text-right">8</td>
                  </tr>
                  <tr className="border-b border-line">
                    <td className="py-2">Ravi Shah</td>
                    <td className="text-right">7</td>
                    <td className="text-right">21</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Section>

          <Section
            id="colour"
            title="Colour tokens"
            note="Canvas is the only background. Every surface token (surface, raised, sunken, tooltip, chip, avatar) equals it. Colour appears only where it carries data."
          >
            <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:grid-cols-6">
              <TextSample name="Ink" token="--ink" />
              <TextSample name="Ink 2" token="--ink-2" />
              <TextSample name="Ink 3" token="--ink-3" />
              <TextSample name="Danger" token="--danger" />
              <StrokeSample name="Line" token="--line" />
              <StrokeSample name="Line strong" token="--line-strong" />
              <StrokeSample name="Input border" token="--line-input" />
              <StrokeSample name="Series 1" token="--series-1" width={4} />
              <StrokeSample name="Series 2" token="--series-2" width={4} />
              <StrokeSample name="Series 3" token="--series-3" width={4} />
              <StrokeSample name="Series 4" token="--series-4" width={4} />
              <StrokeSample name="On track" token="--health-on-track" width={4} />
              <StrokeSample name="At risk" token="--health-at-risk" width={4} />
              <StrokeSample name="Off track" token="--health-off-track" width={4} />
              <StrokeSample name="Stale" token="--health-stale" width={4} />
              <StrokeSample name="No data" token="--health-none" width={4} />
            </div>
          </Section>

          <Section id="buttons" title="Buttons">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" icon={<IconCheckIn size={16} />} shortcut="C">
                Log check-in
              </Button>
              <Button icon={<IconShare size={16} />}>Share</Button>
              <Button variant="ghost" icon={<IconFilter size={16} />}>
                Filter
              </Button>
              <Button variant="danger" icon={<IconTrash size={16} />}>
                Delete project
              </Button>
              <Button variant="primary" disabled>
                Saving
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm">Small</Button>
              <Button size="md">Medium</Button>
              <Button size="lg" variant="primary">
                Large, for phones
              </Button>
              <IconButton label="Search" shortcut="⌘K" icon={<IconSearch size={16} />} />
              <IconButton label="New project" shortcut="N" variant="secondary" icon={<IconPlus size={16} />} />
              <IconButton label="More actions" icon={<IconMore size={16} />} size="sm" />
              <span className="flex items-center gap-1 text-sm text-ink-2">
                Search <Kbd>⌘K</Kbd>, new task <Kbd>C</Kbd>
              </span>
            </div>
          </Section>

          <Section id="forms" title="Inputs">
            <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
              <Field label="Project name" hint="Shown on the dashboard and on share links.">
                {(p) => <Input {...p} defaultValue="Checkout rebuild" />}
              </Field>
              <Field label="Target date" error="Pick a date after the start date (2 Dec).">
                {(p) => <Input {...p} defaultValue="28 Nov 2026" />}
              </Field>
              <Field label="Sort projects by">
                {(p) => (
                  <Select
                    id={p.id}
                    value={selectValue}
                    onValueChange={setSelectValue}
                    options={[
                      { value: "forecast", label: "Forecast vs due date" },
                      { value: "due", label: "Due date" },
                      { value: "health", label: "Health" },
                      { value: "owner", label: "Owner" },
                    ]}
                  />
                )}
              </Field>
              <Field label="Search tasks">
                {(p) => <Input {...p} placeholder="Type a task name" />}
              </Field>
              <Field label="Blockers" className="sm:col-span-2" hint="One line each. Leave empty if nothing is blocked.">
                {(p) => <Textarea {...p} defaultValue="Waiting on the payments provider to enable saved cards." />}
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <Chip>Owner: Ravi</Chip>
              <Chip tone="accent" onRemove={() => {}} removeLabel="Remove filter: At risk">
                At risk
              </Chip>
              <Chip tone="outline" icon={<IconCalendar size={13} />}>
                Due this week
              </Chip>
            </div>
          </Section>

          <Section id="overlays" title="Overlays" note="Tooltip with shortcut, the &quot;How is this calculated?&quot; popover, dialog, sheet and toast.">
            <div className="flex flex-wrap items-center gap-3">
              <Tooltip content="Edit the project" shortcut="E">
                <Button icon={<IconPencil size={16} />}>Hover for tooltip</Button>
              </Tooltip>
              <span className="inline-flex items-center gap-1 text-sm text-ink-2">
                Forecast finish <span className="forecast font-semibold text-ink">18–24 Dec</span>
                <HowCalculated
                  title="Forecast finish"
                  formula="5,000 simulated futures, each drawing daily throughput from the last 40 working days."
                  steps={[
                    { label: "Remaining scope", value: "21 points" },
                    { label: "Median throughput", value: "1.6 points/day" },
                    { label: "50% of runs finish by", value: "18 Dec" },
                    { label: "85% of runs finish by", value: "24 Dec" },
                  ]}
                  method="Monte Carlo on throughput"
                  asOf="11 Dec, 09:40"
                  footnote="Our 85% forecasts were right 83% of the time across 120 past forecasts. (Demo numbers.)"
                />
              </span>
              <Dialog
                trigger={<Button>Open dialog</Button>}
                title="Revoke this share link?"
                description="Anyone who has the link will see a page saying it no longer works. You can make a new link later."
                footer={
                  <>
                    <DialogClose asChild>
                      <Button variant="ghost">Keep link</Button>
                    </DialogClose>
                    <Button variant="danger">Revoke link</Button>
                  </>
                }
              />
              <Sheet
                trigger={<Button>Open sheet</Button>}
                title="Log check-in"
                description="Checkout rebuild"
                footer={<Button variant="primary">Save check-in</Button>}
              >
                <div className="flex flex-col gap-4">
                  <Field label="What changed since the last check-in?">{(p) => <Textarea {...p} />}</Field>
                  <Field label="Blockers">{(p) => <Textarea {...p} rows={2} />}</Field>
                </div>
              </Sheet>
              <ToastDemo />
            </div>
            <div className="flex flex-col gap-2">
              <ToastCard message="Task moved to Done" action={{ label: "Undo", onAction: () => {} }} onDismiss={() => {}} />
            </div>
          </Section>

          <Section id="data" title="Tabs, progress, people">
            <div>
              <Tabs
                aria-label="Project sections"
                items={[
                  {
                    value: "overview",
                    label: "Overview",
                    content: (
                      <div className="grid gap-x-10 gap-y-5 pt-2 sm:grid-cols-2">
                        <Progress label="Design" value={100} health="on-track" valueText="Done" />
                        <Progress label="Payments" value={74} health="at-risk" valueText="74%" />
                        <Progress label="Checkout flow" value={12} valueText="12%" />
                        <Progress label="Launch" value={0} valueText="Not started" />
                      </div>
                    ),
                  },
                  { value: "tasks", label: "Tasks", count: 41, content: <p className="text-ink-2">Task list goes here.</p> },
                  { value: "people", label: "Contributors", count: 4, content: <p className="text-ink-2">Contributors go here.</p> },
                  { value: "activity", label: "Activity", content: <p className="text-ink-2">Activity goes here.</p> },
                ]}
              />
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <Avatar name="Asha Kumar" size="lg" />
              <Avatar name="Ravi Shah" />
              <Avatar name="Mei Lin" size="sm" />
              <AvatarStack names={["Asha Kumar", "Ravi Shah", "Mei Lin", "Tom Okafor", "Jon Tate"]} />
            </div>
          </Section>

          <Section id="states" title="Empty, loading, error, offline" note="No boxes and no illustrations: a short heading, one line, the actions.">
            <div className="grid gap-x-10 gap-y-8 md:grid-cols-2">
              <EmptyState
                title="No projects yet"
                action={
                  <Button variant="primary" icon={<IconPlus size={16} />}>
                    New project
                  </Button>
                }
              >
                Start from a PRD, a Notion database, or a blank project you update by hand.
              </EmptyState>
              <EmptyState
                tone="error"
                icon={<Icons.IconAtRisk size={18} />}
                title="Couldn't load this project"
                action={
                  <Button icon={<IconRefresh size={16} />}>Try again</Button>
                }
              >
                Your data is safe. The server didn&apos;t answer in 10 seconds.
              </EmptyState>
              <div className="flex items-center gap-4 border-b border-line py-4" aria-busy="true" aria-label="Loading project">
                <Dial value={0} health="none" size="card" px={88} loading />
                <div className="flex flex-1 flex-col gap-2.5">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-20" />
                  <SkeletonText lines={2} />
                </div>
              </div>
              <div role="status" className="flex items-start gap-2.5 self-start border-b border-line py-2 text-sm">
                <IconOffline size={16} className="mt-0.5 shrink-0 text-ink-2" />
                <p>
                  <span className="font-medium">You&apos;re offline.</span>{" "}
                  <span className="text-ink-2">
                    Changes are saved on this device and will sync when you reconnect. 2 changes waiting.
                  </span>
                </p>
              </div>
            </div>
          </Section>

          <Section id="icons" title="Icons" note="Drawn on a 20 px grid, 1.6 stroke. Decorative unless given a label.">
            <div className="grid grid-cols-6 gap-2 sm:grid-cols-10 lg:grid-cols-14">
              {Object.entries(Icons)
                .filter(([n]) => n.startsWith("Icon") && n !== "IconWarning")
                .map(([n, I]) => {
                  const Ico = I as (p: { size?: number }) => ReactNode;
                  return (
                    <Tooltip key={n} content={n.replace("Icon", "")}>
                      <span
                        tabIndex={0}
                        className="flex size-10 items-center justify-center rounded-sm text-ink-2 hover:text-ink"
                      >
                        <Ico size={18} />
                      </span>
                    </Tooltip>
                  );
                })}
            </div>
          </Section>
        </main>
      </ToastProvider>
    </TooltipProvider>
  );
}
