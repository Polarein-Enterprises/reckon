"use client";

import Link from "next/link";
import { startTransition, Suspense, use, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tabs } from "@/components/ui/Tabs";
import { IconBlocked, IconCheckIn, IconChevronRight } from "@/components/ui/icons";
import { useRegisterCommands } from "@/hooks/useRegisterCommands";
import { useShortcut } from "@/hooks/useShortcut";
import type { PaletteCommand } from "@/lib/commands";
import { shortcutLabel } from "@/lib/shortcuts";
import { useToast } from "@/components/ui/Toast";
import { ShareDialog } from "@/components/share";
import { usePaletteCheckIn } from "@/hooks/usePaletteSources";
import { unarchiveProject } from "@/server/actions/projects";
import type { ProjectPageData } from "@/server/dal-projects";
import { CheckinReminder } from "@/components/checkin/CheckinReminder";
import { CheckinSheet } from "@/components/checkin/CheckinSheet";
import { TasksSection } from "@/components/tasks/TasksSection";
import { useTaskStore } from "@/components/tasks/useTaskStore";
import { TaskDetail } from "@/components/tasks/TaskDetail";
import { OpenRequestsContext } from "@/components/requests/context";
import { RequestsSection, useRequests } from "@/components/requests/Requests";
import { useProjectContribution } from "@/components/contribution/useContribution";
import { DialTransitionStyle } from "./DialTransition";
import { formatDay } from "./format";
import { OverviewSection } from "./OverviewSection";
import { ProjectHeader } from "./ProjectHeader";
import { useUrlState } from "./useUrlState";

// "contributors" is the old name of the Team tab, kept so older links still open it.
const SECTIONS = ["overview", "tasks", "requests", "milestones", "team", "board", "contributors", "risks", "prd", "activity", "settings"] as const;
type Section = (typeof SECTIONS)[number];
const SECTIONS_NO_PRD = SECTIONS.filter((s) => s !== "prd");

function TabSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading" className="flex flex-col border-t border-line">
      {[56, 48, 40].map((w) => (
        <div key={w} className="flex h-10 items-center border-b border-line">
          <Skeleton className="h-3.5" style={{ width: `${w}%` }} />
        </div>
      ))}
    </div>
  );
}

/**
 * A tab whose code loads apart from the page's first load (R6-10). The page preloads every one once it
 * is idle; a loaded panel then renders on the same frame as the tab switch, without suspending, so the
 * panel's `enter` animation plays as before. Until then, or on a deep link, the skeleton shows.
 */
function lazyTab<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | null = null;
  let loading: Promise<ComponentType<P>> | null = null;
  const preload = () =>
    (loading ??= load().then(
      (c) => (loaded = c),
      (e: unknown) => {
        loading = null; // try again next time
        throw e;
      },
    ));
  function Panel(props: P) {
    const C = loaded ?? use(preload());
    // eslint-disable-next-line react-hooks/static-components -- C is the module's export, the same on every render
    return <C {...props} />;
  }
  function Tab(props: P) {
    return (
      <Suspense fallback={<TabSkeleton />}>
        <Panel {...props} />
      </Suspense>
    );
  }
  return Object.assign(Tab, { preload });
}

const TeamSection = lazyTab(() => import("@/components/contribution/TeamSection").then((m) => m.TeamSection));
const ContributorsSection = lazyTab(() => import("./ContributorsSection").then((m) => m.ContributorsSection));
const ProjectBoard = lazyTab(() => import("@/components/contribution/ProjectBoard").then((m) => m.ProjectBoard));
const MilestonesSection = lazyTab(() => import("./MilestonesSection").then((m) => m.MilestonesSection));
const RisksSection = lazyTab(() => import("./RisksSection").then((m) => m.RisksSection));
const PrdCoverageSection = lazyTab(() => import("./PrdCoverageSection").then((m) => m.PrdCoverageSection));
const ActivitySection = lazyTab(() => import("./ActivitySection").then((m) => m.ActivitySection));
const ProjectSettings = lazyTab(() => import("./ProjectSettings").then((m) => m.ProjectSettings));
const LAZY_TABS = [TeamSection, ContributorsSection, ProjectBoard, MilestonesSection, RisksSection, PrdCoverageSection, ActivitySection, ProjectSettings];

/**
 * The project page: header (dial, status, health and the three numbers from the engine), the
 * check-in reminder, and the sections as URL-synced tabs (`?section=`). Tasks are optimistic
 * (useTaskStore); every figure comes from `data.view` (B4's project view).
 */
export function ProjectPage({ data, notionBadge }: { data: ProjectPageData; /** Server-rendered "Notion · synced …" link (N2), or nothing. */ notionBadge?: ReactNode }) {
  const { project, milestones, people, settings, view } = data;
  const { userId, isLead } = data.viewer;
  const viewer = useMemo(() => ({ userId, isLead }), [userId, isLead]);
  const store = useTaskStore(project.id, data.tasks, people, viewer);
  const hasPrd = !!data.prdCoverage.document;
  const [urlSection, setSection] = useUrlState<Section>("section", "overview", hasPrd ? SECTIONS : SECTIONS_NO_PRD);
  // Slice 13: loaded once per visit; it decides who sees every member's row, the project board and "Confirm".
  const contribution = useProjectContribution(project.id);
  const access = contribution.data?.access ?? null;
  const section: Section = urlSection === "contributors" ? "team" : urlSection === "board" && access === "own" ? "team" : urlSection;
  // Fetch the Team figures again each time the tab opens, so task changes made on other tabs show there.
  const reloadContribution = contribution.reload;
  const lastSection = useRef(section);
  useEffect(() => {
    if (section === "team" && lastSection.current !== "team") reloadContribution();
    lastSection.current = section;
  }, [section, reloadContribution]);
  // Fetch the other tabs' code once the page is idle, so switching to one never waits on the network.
  useEffect(() => {
    const preload = () => LAZY_TABS.forEach((t) => void t.preload().catch(() => undefined));
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(preload, { timeout: 2000 });
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(preload, 500);
    return () => clearTimeout(id);
  }, []);
  const canConfirmDifficulty = data.viewer.canConfirmDifficulty;
  const [checkin, setCheckin] = useState(false);
  const openCheckin = useCallback(() => setCheckin(true), []);
  usePaletteCheckIn(openCheckin, project.name);

  const ownerName = useMemo(
    () => (project.ownerUserId ? (people.find((p) => p.userId === project.ownerUserId)?.displayName ?? null) : null),
    [people, project.ownerUserId],
  );
  const titles = useMemo(() => new Map(store.tasks.map((t) => [t.id, t.title])), [store.tasks]);
  // Activity details name people by person id (assignees) or user id (actors).
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of people) {
      m.set(p.id, p.displayName);
      if (p.userId) m.set(p.userId, p.displayName);
    }
    return m;
  }, [people]);
  const taskCount = store.tasks.length;
  const canEdit = data.viewer.canEdit;

  // Task detail and request threads are in the URL (`?task=`, `?request=`), so a notification can link to them.
  const taskIds = useMemo(() => store.tasks.map((t) => t.id), [store.tasks]);
  const [taskId, setTaskId] = useUrlState<string>("task", "", taskIds);
  const requests = useRequests(project.id);
  const requestIds = useMemo(() => (requests.items ?? []).map((r) => r.id), [requests.items]);
  const [requestId, setRequestId] = useUrlState<string>("request", "", requestIds);
  const openTask = taskId ? (store.tasks.find((t) => t.id === taskId) ?? null) : null;
  const openCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of requests.items ?? []) if (r.status === "open" && r.taskId && r.kind !== "note") m.set(r.taskId, (m.get(r.taskId) ?? 0) + 1);
    return m;
  }, [requests.items]);
  const openRequestCount = (requests.items ?? []).filter((r) => r.status === "open").length;

  // Palette and shortcuts (UI1): jump to a tab, raise a blocker (B).
  const [composeSignal, setComposeSignal] = useState(0);
  const raiseBlocker = useCallback(() => {
    setSection("requests");
    setComposeSignal((n) => n + 1);
  }, [setSection]);
  useShortcut("raise-blocker", raiseBlocker, !project.archivedAt);
  const tabCommands = useMemo<PaletteCommand[]>(() => {
    const tab = (value: Section, label: string, keywords: string[]): PaletteCommand => ({
      id: `tab:${value}`,
      label: `Go to ${label}`,
      group: "On this page",
      icon: <IconChevronRight size={16} />,
      keywords: ["tab", "open", ...keywords],
      perform: () => setSection(value),
    });
    return [
      {
        id: "action:raise-blocker",
        label: "Raise a blocker",
        group: "On this page",
        icon: <IconBlocked size={16} />,
        keywords: ["blocked", "request", "stuck", "help"],
        shortcut: shortcutLabel("raise-blocker"),
        perform: raiseBlocker,
      },
      tab("tasks", "Tasks", ["list", "board", "timeline"]),
      tab("requests", "Requests", ["blockers", "asks"]),
      tab("team", "Team", ["people", "contribution", "members"]),
      ...(access === "all" ? [tab("board", "Leaderboard", ["ranking", "scores"])] : []),
      tab("milestones", "Milestones", ["stages"]),
      tab("risks", "Risks", ["signals"]),
    ];
  }, [access, raiseBlocker, setSection]);
  useRegisterCommands(tabCommands);

  return (
    <OpenRequestsContext value={openCounts}>
    <div className="flex flex-col gap-4 pb-16 min-[768px]:pb-0">
      <DialTransitionStyle />
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-ink-2">
          <Link href="/projects" className="hover:text-ink hover:underline hover:underline-offset-4">
            Projects
          </Link>
          <IconChevronRight size={12} className="shrink-0 text-ink-3" />
          <span aria-current="page" className="truncate text-ink">
            {project.name}
          </span>
        </nav>
        <div className="flex items-center gap-2">
          {data.sharing ? (
            <ShareDialog projectId={project.id} projectName={project.name} links={data.sharing.links} members={data.sharing.members} invites={data.sharing.invites} />
          ) : null}
          <Button variant="primary" icon={<IconCheckIn size={16} />} onClick={openCheckin} className="max-[767px]:w-8 max-[767px]:gap-0 max-[767px]:px-0">
            <span className="max-[767px]:sr-only">Log check-in</span>
          </Button>
        </div>
      </div>

      {project.archivedAt ? <ArchivedLine projectId={project.id} archivedAt={project.archivedAt} /> : null}

      <ProjectHeader
        project={project}
        ownerName={ownerName}
        header={view.header}
        calibration={view.calibration}
        baseline={data.baseline}
        titles={titles}
        canEdit={canEdit}
        extra={
          <>
            {project.archivedAt ? null : (
              <CheckinReminder
                projectId={project.id}
                lastCheckinAt={data.latestStatusUpdate?.createdAt ?? null}
                createdAt={project.createdAt}
                staleDays={settings.effective.staleDays}
                onCheckIn={openCheckin}
              />
            )}
            {notionBadge}
          </>
        }
      />

      <Tabs
        className="mt-4"
        aria-label="Project sections"
        value={section}
        onValueChange={(v) => setSection(v as Section)}
        items={[
          {
            value: "overview",
            label: "Overview",
            content:
              taskCount > 0 ? (
                <OverviewSection view={view} />
              ) : (
                <EmptyState
                  title="No tasks in this project"
                  action={
                    <Button variant="primary" onClick={() => setSection("tasks")}>
                      Add tasks
                    </Button>
                  }
                />
              ),
          },
          {
            value: "tasks",
            label: "Tasks",
            count: taskCount,
            content: (
              <TasksSection
                onOpenTask={(t) => setTaskId(t.id)}
                projectId={project.id}
                store={store}
                milestones={milestones}
                people={people}
                projectStart={project.startDate}
                projectTarget={project.targetDate}
              />
            ),
          },
          {
            value: "requests",
            label: "Requests",
            count: openRequestCount,
            content: (
              <RequestsSection
                projectId={project.id}
                people={people}
                data={requests}
                openId={requestId || null}
                onOpenChange={(id) => setRequestId(id ?? "")}
                composeSignal={composeSignal}
              />
            ),
          },
          {
            value: "milestones",
            label: "Milestones",
            count: view.milestones.length,
            content: <MilestonesSection projectId={project.id} milestones={view.milestones} view={view} canEdit={canEdit} />,
          },
          {
            value: "team",
            label: "Team",
            count: contribution.data?.members.length,
            content: (
              <TeamSection
                projectId={project.id}
                contribution={contribution}
                header={view.header}
                canEdit={canEdit}
                load={<ContributorsSection contributors={view.contributors} asOf={view.header.asOf} />}
              />
            ),
          },
          // Founders and the project's leads only; shown while loading when the URL asks for it.
          ...(access === "all" || (access === null && section === "board")
            ? [
                {
                  value: "board",
                  label: "Leaderboard",
                  content: contribution.data ? (
                    <ProjectBoard projectId={project.id} projectName={project.name} thisMonth={contribution.data.asOf.slice(0, 7)} />
                  ) : null,
                },
              ]
            : []),
          {
            value: "risks",
            label: "Risks",
            count: view.risks.length,
            content: <RisksSection risks={view.risks} titles={titles} onShowTask={() => setSection("tasks")} />,
          },
          ...(hasPrd
            ? [
                {
                  value: "prd",
                  label: "PRD",
                  content: <PrdCoverageSection coverage={data.prdCoverage} />,
                },
              ]
            : []),
          {
            value: "activity",
            label: "Activity",
            content: <ActivitySection projectId={project.id} initial={view.activity} names={names} />,
          },
          {
            value: "settings",
            label: "Settings",
            content: <ProjectSettings project={project} settings={settings} canDelete={data.viewer.canDelete} />,
          },
        ]}
      />

      <TaskDetail
        task={openTask}
        open={!!openTask}
        onOpenChange={(o) => {
          if (o) return;
          const id = taskId;
          setTaskId("");
          // Focus goes back to the task's row or card (it may have re-rendered while the sheet was open).
          requestAnimationFrame(() =>
            requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-task-row][data-task-id="${id}"], [data-task-card][data-task-id="${id}"]`)?.focus()),
          );
        }}
        store={store}
        people={people}
        requests={(requests.items ?? []).filter((r) => r.taskId === taskId)}
        onRequestsChanged={requests.reload}
        openRequestId={requestId || null}
        onOpenRequest={(id) => setRequestId(id ?? "")}
        canConfirmDifficulty={canConfirmDifficulty}
        onDifficultyConfirmed={contribution.reload}
        isLead={data.viewer.isLead}
      />

      <CheckinSheet
        open={checkin}
        onOpenChange={setCheckin}
        projectId={project.id}
        projectName={project.name}
        manual={project.progressMethod === "manual"}
        manualPercent={project.manualPercent}
        tasks={store.tasks}
      />

    </div>
    </OpenRequestsContext>
  );
}

function ArchivedLine({ projectId, archivedAt }: { projectId: string; archivedAt: string }) {
  const toast = useToast();
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line pb-2 text-sm text-ink-2">
      <span className="flex-1">Archived {formatDay(archivedAt.slice(0, 10))}</span>
      <button
        type="button"
        className="h-8 font-medium text-ink underline decoration-line-input underline-offset-4 hover:decoration-ink"
        onClick={() =>
          startTransition(async () => {
            const r = await unarchiveProject({ projectId }).catch(() => null);
            toast.show(r?.ok ? { message: "Project is back in the list" } : { tone: "error", message: "Couldn’t unarchive the project. Try again." });
          })
        }
      >
        Unarchive
      </button>
    </p>
  );
}
