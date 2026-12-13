import { z } from "zod";

/** Zod schemas for every service input. Server Actions parse with these; services trust them. */

export const uuid = z.uuid();
const trimmed = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

/** YYYY-MM-DD, a real calendar date. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Not a real date");

export const TASK_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "cancelled"] as const;
export const TASK_SIZES = ["XS", "S", "M", "L", "XL"] as const;
export const TASK_PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
export const PROGRESS_METHODS = ["weighted_effort", "milestone_weighted", "task_count", "manual"] as const;
export const PROJECT_STATUSES = ["planning", "active", "paused", "done", "cancelled"] as const;

export const taskStatus = z.enum(TASK_STATUSES);
export const taskSize = z.enum(TASK_SIZES);
export const taskPriority = z.enum(TASK_PRIORITIES);
export const progressMethod = z.enum(PROGRESS_METHODS);
export const projectStatus = z.enum(PROJECT_STATUSES);

/** Points: a non-negative number with at most two decimals, as the numeric(10,2) column holds. */
export const points = z
  .number()
  .finite()
  .min(0)
  .max(100000)
  .refine((n) => Math.round(n * 100) / 100 === n, "At most two decimals");

/** Estimated hours (MATH_SPEC §21): non-negative, at most two decimals, as the numeric(8,2) column holds. */
export const hours = z
  .number()
  .finite()
  .min(0)
  .max(10000)
  .refine((n) => Math.round(n * 100) / 100 === n, "At most two decimals");

const colour = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$|^[a-z][a-z0-9-]{0,31}$/, "Use a #rrggbb colour or a token name")
  .nullish();

/* ---------------------------------------------------------------- milestones */

export const milestoneDraft = z.object({
  name: trimmed(200),
  description: optionalText(2000),
  dueDate: isoDate.nullish(),
  weight: z.number().min(0).max(1000).default(1),
});
export type MilestoneDraft = z.infer<typeof milestoneDraft>;

export const createMilestoneInput = milestoneDraft.extend({ projectId: uuid });
export const updateMilestoneInput = z.object({
  milestoneId: uuid,
  name: trimmed(200).optional(),
  description: optionalText(2000).optional(),
  dueDate: isoDate.nullable().optional(),
  weight: z.number().min(0).max(1000).optional(),
  status: z.enum(["upcoming", "active", "done", "cancelled"]).optional(),
});
export const reorderMilestonesInput = z.object({
  projectId: uuid,
  orderedIds: z.array(uuid).min(1).max(500),
});

/* --------------------------------------------------------------------- tasks */

export const taskDraft = z.object({
  title: trimmed(300),
  description: optionalText(20000),
  status: taskStatus.default("todo"),
  priority: taskPriority.default("none"),
  size: taskSize.nullish(),
  estimatePoints: points.nullish(),
  estimateHours: hours.nullish(),
  categoryId: uuid.nullish(),
  milestoneId: uuid.nullish(),
  parentId: uuid.nullish(),
  startDate: isoDate.nullish(),
  dueDate: isoDate.nullish(),
  blockedReason: optionalText(1000),
  assigneeIds: z.array(uuid).max(20).optional(),
});
export type TaskDraft = z.infer<typeof taskDraft>;
export type TaskDraftInput = z.input<typeof taskDraft>;

export const createTaskInput = taskDraft.extend({ projectId: uuid });

export const updateTaskInput = z.object({
  taskId: uuid,
  title: trimmed(300).optional(),
  description: optionalText(20000).optional(),
  status: taskStatus.optional(),
  priority: taskPriority.optional(),
  size: taskSize.nullable().optional(),
  estimatePoints: points.nullable().optional(),
  estimateHours: hours.nullable().optional(),
  categoryId: uuid.nullable().optional(),
  milestoneId: uuid.nullable().optional(),
  parentId: uuid.nullable().optional(),
  startDate: isoDate.nullable().optional(),
  dueDate: isoDate.nullable().optional(),
  blockedReason: optionalText(1000).optional(),
});
export type UpdateTaskInput = z.infer<typeof updateTaskInput>;

export const createTasksFromTextInput = z.object({
  projectId: uuid,
  text: z.string().max(200_000),
  milestoneId: uuid.nullish(),
  status: taskStatus.default("todo"),
});

export const taskIdInput = z.object({ taskId: uuid });
export const reorderTasksInput = z.object({
  projectId: uuid,
  orderedIds: z.array(uuid).min(1).max(2000),
  /** Optional: also moves every listed task to this status or milestone (board drag and drop). */
  status: taskStatus.optional(),
  milestoneId: uuid.nullable().optional(),
});
export const assigneeInput = z
  .object({ taskId: uuid, personId: uuid.optional(), name: trimmed(120).optional() })
  .refine((v) => v.personId || v.name, "Give a person or a name");
export const removeAssigneeInput = z.object({ taskId: uuid, personId: uuid });
export const dependencyInput = z.object({ taskId: uuid, dependsOnTaskId: uuid });

/* ------------------------------------------------------------------ projects */

export const createProjectInput = z
  .object({
    name: trimmed(200),
    description: optionalText(5000),
    startDate: isoDate.nullish(),
    targetDate: isoDate.nullish(),
    progressMethod: progressMethod.default("weighted_effort"),
    colour,
    icon: z.string().trim().max(40).nullish(),
    /** A reviewed plan (PRD import, template). When present a baseline v1 is frozen. */
    milestones: z.array(milestoneDraft).max(200).optional(),
    tasks: z
      .array(taskDraft.extend({ milestoneIndex: z.number().int().min(0).nullish() }))
      .max(2000)
      .optional(),
  })
  .refine((v) => !v.startDate || !v.targetDate || v.startDate <= v.targetDate, {
    message: "The target date is before the start date",
    path: ["targetDate"],
  });
export type CreateProjectInput = z.input<typeof createProjectInput>;

export const updateProjectInput = z.object({
  projectId: uuid,
  name: trimmed(200).optional(),
  description: optionalText(5000).optional(),
  status: projectStatus.optional(),
  startDate: isoDate.nullable().optional(),
  targetDate: isoDate.nullable().optional(),
  progressMethod: progressMethod.optional(),
  colour: colour.optional(),
  icon: z.string().trim().max(40).nullable().optional(),
});
export const projectIdInput = z.object({ projectId: uuid });
export const rebaselineInput = z.object({
  projectId: uuid,
  reason: z.string().trim().min(3, "Say why the plan is changing").max(1000),
});
export const listProjectsInput = z
  .object({
    includeArchived: z.boolean().default(false),
    sort: z.enum(["name", "target_date", "last_activity", "created"]).default("last_activity"),
  })
  .default({ includeArchived: false, sort: "last_activity" });

/* ------------------------------------------------------------------ check-ins */

export const checkinInput = z
  .object({
    projectId: uuid,
    note: optionalText(5000),
    confidence: z.number().int().min(1).max(5).nullish(),
    blockers: optionalText(3000),
    nextSteps: optionalText(3000),
    /** Only for projects whose progress method is manual. */
    progressPercent: z.number().min(0).max(100).nullish(),
    taskMoves: z
      .array(z.object({ taskId: uuid, status: taskStatus }))
      .max(100)
      .default([]),
  })
  .refine(
    (v) =>
      v.note ||
      v.blockers ||
      v.nextSteps ||
      v.confidence != null ||
      v.progressPercent != null ||
      v.taskMoves.length > 0,
    { message: "Add a note, a confidence, blockers, next steps, a percent or a task move" },
  );
export type CheckinInput = z.input<typeof checkinInput>;

/* ----------------------------------------------------------------------- csv */

export const csvInput = z.object({
  projectId: uuid,
  csv: z.string().max(2_000_000),
});
export const csvCommitInput = csvInput.extend({
  /** "skip": import valid rows and report the rest. "abort": import nothing if any row is bad. */
  onError: z.enum(["skip", "abort"]).default("abort"),
});
