import type { InferSelectModel } from "drizzle-orm";
import type { comments, milestones, notifications, people, projects, statusUpdates, taskRequests, tasks } from "../../db/schema";
import { taskKey } from "../../db/schema/tasks";
import { iso } from "./types";

/* Explicit, serialisable DTOs. Numeric columns stay strings (exact decimals); timestamps are ISO strings. */

export type TaskStatus = InferSelectModel<typeof tasks>["status"];

export interface PersonDTO {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  userId: string | null;
}

export const toPersonDTO = (p: Pick<InferSelectModel<typeof people>, "id" | "displayName" | "avatarUrl" | "userId">): PersonDTO => ({
  id: p.id,
  displayName: p.displayName,
  avatarUrl: p.avatarUrl,
  userId: p.userId,
});

export interface ProjectDTO {
  id: string;
  name: string;
  description: string | null;
  status: InferSelectModel<typeof projects>["status"];
  source: InferSelectModel<typeof projects>["source"];
  progressMethod: InferSelectModel<typeof projects>["progressMethod"];
  manualPercent: string | null;
  manualPercentSetAt: string | null;
  startDate: string | null;
  targetDate: string | null;
  colour: string | null;
  icon: string | null;
  ownerUserId: string | null;
  isDemo: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const toProjectDTO = (p: InferSelectModel<typeof projects>): ProjectDTO => ({
  id: p.id,
  name: p.name,
  description: p.description,
  status: p.status,
  source: p.source,
  progressMethod: p.progressMethod,
  manualPercent: p.manualPercent,
  manualPercentSetAt: iso(p.manualPercentSetAt),
  startDate: p.startDate,
  targetDate: p.targetDate,
  colour: p.colour,
  icon: p.icon,
  ownerUserId: p.ownerUserId,
  isDemo: (p.settings as { demo?: unknown } | null)?.demo === true,
  archivedAt: iso(p.archivedAt),
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

export interface MilestoneDTO {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  dueDate: string | null;
  weight: string;
  position: number;
  status: InferSelectModel<typeof milestones>["status"];
  completedAt: string | null;
}

export const toMilestoneDTO = (m: InferSelectModel<typeof milestones>): MilestoneDTO => ({
  id: m.id,
  projectId: m.projectId,
  name: m.name,
  description: m.description,
  dueDate: m.dueDate,
  weight: m.weight,
  position: m.position,
  status: m.status,
  completedAt: iso(m.completedAt),
});

export interface TaskDTO {
  id: string;
  projectId: string;
  milestoneId: string | null;
  parentId: string | null;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: InferSelectModel<typeof tasks>["priority"];
  size: InferSelectModel<typeof tasks>["size"];
  estimatePoints: string | null;
  /** Estimated hours (numeric as text), or null. MATH_SPEC §21. */
  estimateHours: string | null;
  /** Workspace task category (see listTaskCategories), or null for uncategorised. */
  categoryId: string | null;
  /** The recurring series this task is an occurrence of, or null. */
  recurrenceId: string | null;
  position: number;
  startDate: string | null;
  dueDate: string | null;
  startedAt: string | null;
  completedAt: string | null;
  blockedReason: string | null;
  reopenCount: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  assignees: PersonDTO[];
  /** Task ids this task depends on. */
  dependsOn: string[];
  /* ---- E8 tracker parity. Planned start / end = startDate / dueDate; actual completion = completedAt. */
  /** Per-workspace number; `key` is "RK-<number>", matched in branch names, PR titles and commits. */
  number: number;
  key: string;
  reviewerPersonId: string | null;
  /** Person who last added an assignee (set automatically). */
  assignedByPersonId: string | null;
  /** Rework (revision) rounds; null = unknown. */
  revisions: number | null;
  /** The rework count was confirmed (a confirmed 0 differs from unknown). */
  reworkConfirmed: boolean;
  reworkReason: string | null;
  deliveryPhase: InferSelectModel<typeof tasks>["deliveryPhase"];
  module: string | null;
  featureId: string | null;
  outputUrl: string | null;
  sourceUrl: string | null;
  origin: InferSelectModel<typeof tasks>["origin"];
  uatCriteria: string | null;
  evidenceNotes: string | null;
  sprint: string | null;
  /** Reported progress 0-100. Informational only, never used in a score. */
  progressPct: number | null;
  /** The tracker's priority label: urgent = P0, high = P1, medium or low = P2, none = null. */
  priorityCode: PriorityCode | null;
  /** Times the task went from in review back to in progress or to do (computed from task events). */
  reviewBounces: number;
  /** What an owner might still fill in. Informational, never blocks anything. */
  missing: TaskMissingField[];
  /**
   * GitHub evidence linked to the task, summed over everyone (never per person: MATH_SPEC 26.7). `linesHand` excludes
   * lockfiles, vendored, minified, snapshot and generated paths. Null when no code is linked; always set by the server
   * (optional only so a client-side draft task can leave it out).
   */
  code?: TaskCodeDTO | null;
  /*
   * Always set by the server; optional only so a client-side draft task can leave them out (as `code`).
   * createdByUserId: who created the task in Reckon (null for imports and syncs); with viewer.isLead and the assignees'
   * userId it decides who may edit the task (OWN1). difficulty*: the six-factor rating (MATH_SPEC 25), its source and
   * the suggester's reason per factor (DR1); null when unrated.
   */
  createdByUserId?: string | null;
  difficulty?: InferSelectModel<typeof tasks>["difficulty"];
  aiLeverage?: InferSelectModel<typeof tasks>["aiLeverage"];
  difficultySource?: InferSelectModel<typeof tasks>["difficultySource"];
  difficultyReasons?: InferSelectModel<typeof tasks>["difficultyReasons"];
}

export interface TaskCodeDTO {
  commits: number;
  prs: number;
  linesHand: number;
}

export type PriorityCode = "P0" | "P1" | "P2";
export const PRIORITY_CODE: Record<InferSelectModel<typeof tasks>["priority"], PriorityCode | null> = {
  urgent: "P0",
  high: "P1",
  medium: "P2",
  low: "P2",
  none: null,
};

export type TaskMissingField = "assignee" | "plannedEnd" | "reviewer" | "uatCriteria" | "difficulty" | "output" | "rework";

/** Inputs an owner might want to add, in the order a form shows them. Cancelled and deleted tasks need nothing. */
export function missingFields(t: InferSelectModel<typeof tasks>, assigneeCount: number): TaskMissingField[] {
  if (t.status === "cancelled" || t.deletedAt) return [];
  const out: TaskMissingField[] = [];
  if (assigneeCount === 0) out.push("assignee");
  if (!t.dueDate) out.push("plannedEnd");
  if (!t.reviewerPersonId) out.push("reviewer");
  if (!t.uatCriteria) out.push("uatCriteria");
  if (!t.difficulty) out.push("difficulty");
  if (t.status === "done" && !t.outputUrl && !t.evidenceNotes) out.push("output");
  if (t.status === "done" && !t.reworkConfirmed) out.push("rework");
  return out;
}

export const toTaskDTO = (
  t: InferSelectModel<typeof tasks>,
  assignees: PersonDTO[] = [],
  dependsOn: string[] = [],
  reviewBounces = 0,
  code: TaskCodeDTO | null = null,
): TaskDTO => ({
  id: t.id,
  projectId: t.projectId,
  milestoneId: t.milestoneId,
  parentId: t.parentId,
  title: t.title,
  description: t.description,
  status: t.status,
  priority: t.priority,
  size: t.size,
  estimatePoints: t.estimatePoints,
  estimateHours: t.estimateHours,
  categoryId: t.categoryId,
  recurrenceId: t.recurrenceId,
  position: t.position,
  startDate: t.startDate,
  dueDate: t.dueDate,
  startedAt: iso(t.startedAt),
  completedAt: iso(t.completedAt),
  blockedReason: t.blockedReason,
  reopenCount: t.reopenCount,
  createdAt: t.createdAt.toISOString(),
  updatedAt: t.updatedAt.toISOString(),
  deletedAt: iso(t.deletedAt),
  assignees,
  dependsOn,
  number: t.number,
  key: taskKey(t.number),
  reviewerPersonId: t.reviewerPersonId,
  assignedByPersonId: t.assignedByPersonId,
  revisions: t.revisions,
  reworkConfirmed: t.reworkConfirmed,
  reworkReason: t.reworkReason,
  deliveryPhase: t.deliveryPhase,
  module: t.module,
  featureId: t.featureId,
  outputUrl: t.outputUrl,
  sourceUrl: t.sourceUrl,
  origin: t.origin,
  uatCriteria: t.uatCriteria,
  evidenceNotes: t.evidenceNotes,
  sprint: t.sprint,
  progressPct: t.progressPct,
  priorityCode: PRIORITY_CODE[t.priority],
  reviewBounces,
  missing: missingFields(t, assignees.length),
  code,
  createdByUserId: t.createdByUserId,
  difficulty: t.difficulty,
  aiLeverage: t.aiLeverage,
  difficultySource: t.difficultySource,
  difficultyReasons: t.difficultyReasons,
});

export interface CheckinDTO {
  id: string;
  projectId: string;
  authorUserId: string | null;
  note: string | null;
  confidence: number | null;
  blockers: string | null;
  nextSteps: string | null;
  progressPercent: string | null;
  createdAt: string;
}

export const toCheckinDTO = (s: InferSelectModel<typeof statusUpdates>): CheckinDTO => ({
  id: s.id,
  projectId: s.projectId,
  authorUserId: s.authorUserId,
  note: s.note,
  confidence: s.confidence,
  blockers: s.blockers,
  nextSteps: s.nextSteps,
  progressPercent: s.progressPercent,
  createdAt: s.createdAt.toISOString(),
});

export interface BaselineDTO {
  id: string;
  projectId: string;
  version: number;
  reason: string | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  totalPoints: string;
  taskCount: number;
  createdAt: string;
}

/* ------------------------------------------------------------- E9: blockers, requests, notifications */

export interface TaskRequestDTO {
  id: string;
  projectId: string;
  taskId: string | null;
  /** "RK-<n>" of the task, or null for a project-level request. */
  taskKey: string | null;
  taskTitle: string | null;
  kind: InferSelectModel<typeof taskRequests>["kind"];
  title: string;
  /** What is blocked and what the tagged people must do. */
  body: string;
  status: InferSelectModel<typeof taskRequests>["status"];
  createdByUserId: string | null;
  createdByName: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  mentions: PersonDTO[];
  replyCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RequestReplyDTO {
  id: string;
  requestId: string;
  authorUserId: string | null;
  authorName: string | null;
  body: string;
  /** Person ids tagged in this reply. */
  mentions: string[];
  createdAt: string;
}

export const toRequestReplyDTO = (c: InferSelectModel<typeof comments>, authorName: string | null): RequestReplyDTO => ({
  id: c.id,
  requestId: c.requestId ?? "",
  authorUserId: c.authorUserId,
  authorName,
  body: c.body,
  mentions: c.mentions,
  createdAt: c.createdAt.toISOString(),
});

export interface NotificationDTO {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  projectId: string | null;
  taskId: string | null;
  requestId: string | null;
  actorUserId: string | null;
  /** The actor's person display name in this workspace, else account name, else email local part; null if no actor. */
  actorName: string | null;
  actorInitials: string | null;
  readAt: string | null;
  createdAt: string;
}

/** First letter of the first and last word, as the Avatar component shows them. */
export function initialsOf(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  if (w.length === 0) return "?";
  return (w[0].charAt(0) + (w.length > 1 ? w[w.length - 1].charAt(0) : "")).toUpperCase();
}

export const toNotificationDTO = (n: InferSelectModel<typeof notifications>, actorName: string | null = null): NotificationDTO => ({
  id: n.id,
  kind: n.kind,
  title: n.title,
  body: n.body,
  projectId: n.projectId,
  taskId: n.taskId,
  requestId: n.requestId,
  actorUserId: n.actorUserId,
  actorName: n.actorUserId ? actorName : null,
  actorInitials: n.actorUserId && actorName ? initialsOf(actorName) : null,
  readAt: iso(n.readAt),
  createdAt: n.createdAt.toISOString(),
});
