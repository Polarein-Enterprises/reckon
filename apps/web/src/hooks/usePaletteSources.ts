"use client";

/*
 * Typed helpers for pages that feed the command palette. Each one registers commands while the
 * page is mounted. The palette itself lives in `components/app/CommandPalette.tsx`.
 *
 *   usePaletteProjects(projects)                 "Jump to project" (dashboard, any list of projects)
 *   usePaletteCheckIn(onCheckIn, projectName?)   "Log check-in" (project pages)
 *   usePaletteTaskStatus(task, onChange)         "Change task status" (the task being viewed or selected)
 */
import { useRouter } from "next/navigation";
import { createElement, useMemo } from "react";
import { IconCheckIn, IconChevronRight, IconProjects } from "@/components/ui/icons";
import type { PaletteCommand } from "@/lib/commands";
import { useRegisterCommands } from "./useRegisterCommands";

export interface PaletteProject {
  id: string;
  name: string;
  /** Plain-words health ("At risk") shown as a hint. */
  healthLabel?: string;
}

/** One "Jump to project" row per project. Navigates to `/projects/{id}`. */
export function usePaletteProjects(projects: readonly PaletteProject[]): void {
  const router = useRouter();
  const commands = useMemo<PaletteCommand[]>(
    () =>
      projects.map((p) => ({
        id: `project:${p.id}`,
        label: `Jump to ${p.name}`,
        group: "Projects",
        icon: createElement(IconProjects, { size: 16 }),
        keywords: ["project", "open", p.name],
        hint: p.healthLabel,
        perform: () => router.push(`/projects/${p.id}`),
      })),
    [projects, router],
  );
  useRegisterCommands(commands);
}

/** "Log check-in" for the current project. `onCheckIn` normally opens the check-in sheet. */
export function usePaletteCheckIn(onCheckIn: () => void, projectName?: string): void {
  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: "action:log-check-in",
        label: projectName ? `Log check-in for ${projectName}` : "Log check-in",
        group: "On this page",
        icon: createElement(IconCheckIn, { size: 16 }),
        keywords: ["status", "update", "progress", "confidence"],
        perform: onCheckIn,
      },
    ],
    [onCheckIn, projectName],
  );
  useRegisterCommands(commands);
}

export const TASK_STATUS_LABELS = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
} as const;
export type PaletteTaskStatus = keyof typeof TASK_STATUS_LABELS;

export interface PaletteTask {
  id: string;
  title: string;
  status: PaletteTaskStatus;
}

/** "Change status to …" rows for one task (the one open or selected). Pass null when none is. */
export function usePaletteTaskStatus(
  task: PaletteTask | null,
  onChange: (taskId: string, status: PaletteTaskStatus) => void,
): void {
  const commands = useMemo<PaletteCommand[]>(() => {
    if (!task) return [];
    return (Object.keys(TASK_STATUS_LABELS) as PaletteTaskStatus[])
      .filter((s) => s !== task.status)
      .map((s) => ({
        id: `task-status:${task.id}:${s}`,
        label: `Move “${task.title}” to ${TASK_STATUS_LABELS[s]}`,
        group: "Tasks",
        icon: createElement(IconChevronRight, { size: 16 }),
        keywords: ["status", "change", "task", TASK_STATUS_LABELS[s]],
        perform: () => onChange(task.id, s),
      }));
  }, [task, onChange]);
  useRegisterCommands(commands);
}
