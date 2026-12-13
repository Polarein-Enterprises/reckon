import type { BaselineInput, ProjectInput, TaskInput } from "../src/index";

export const CAL = { working_weekdays: [1, 2, 3, 4, 5], holidays: ["2026-01-26", "2026-03-04"] };

export function task(id: string, over: Partial<TaskInput> = {}): TaskInput {
  return {
    id,
    parent_id: null,
    milestone_id: null,
    status: "todo",
    points_c: 300,
    size: null,
    created_at: "2026-01-05T09:00:00Z",
    created_date: "2026-01-05",
    started_at: null,
    started_date: null,
    completed_at: null,
    completed_date: null,
    due_date: null,
    assignees: [],
    ...over,
  };
}

export function done(id: string, date: string, over: Partial<TaskInput> = {}): TaskInput {
  return task(id, {
    status: "done",
    started_at: "2026-01-05T10:00:00Z",
    started_date: "2026-01-05",
    completed_at: `${date}T16:00:00Z`,
    completed_date: date,
    ...over,
  });
}

export function project(tasks: TaskInput[], over: Partial<ProjectInput> = {}, baseline: BaselineInput | null = null): ProjectInput {
  return {
    schema: "reckon.project.v1",
    as_of: "2026-02-13",
    project: { id: "p1", start_date: "2026-01-05", target_date: "2026-03-27", progress_method: "effort" },
    calendar: CAL,
    settings: {},
    milestones: [],
    tasks,
    events: [],
    status_updates: [],
    baseline,
    ...over,
  };
}

export function baselineOf(tasks: TaskInput[], over: Partial<BaselineInput> = {}): BaselineInput {
  return {
    id: "b1",
    created_date: "2026-01-05",
    start_date: "2026-01-05",
    target_date: "2026-03-27",
    milestones: [],
    tasks: tasks
      .filter((t) => (t.parent_id ?? null) === null)
      .map((t) => ({ task_id: t.id, points_c: t.points_c ?? 300, due_date: t.due_date ?? null, milestone_id: t.milestone_id ?? null })),
    ...over,
  };
}
