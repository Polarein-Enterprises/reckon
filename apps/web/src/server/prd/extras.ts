import "server-only";
/**
 * Optional extras sent with a PRD: the person's own task list (pasted lines or a CSV file) and team
 * names. Tasks keep only what the person wrote (title, points, size, due date); nothing is inferred.
 */
import { parseTaskCsv } from "../services/csv";
import { MAX_PASTED_TASKS, parseTaskList } from "../services/paste-list";
import type { UserTask } from "./draft";

export const MAX_USER_TASKS = 500;

export function parseUserTasks(lines: string | null, csv: string | null): { tasks: UserTask[]; warnings: string[] } {
  const tasks: UserTask[] = [];
  const warnings: string[] = [];
  if (lines?.trim()) {
    const parsed = parseTaskList(lines);
    for (const it of parsed.items.slice(0, MAX_PASTED_TASKS)) {
      tasks.push({ title: it.title, points: it.estimatePoints, size: it.size, dueDate: null });
    }
    if (parsed.skipped.length) {
      warnings.push(`${parsed.skipped.length} ${parsed.skipped.length === 1 ? "line" : "lines"} of your task list ${parsed.skipped.length === 1 ? "was" : "were"} skipped (${parsed.skipped[0].reason.toLowerCase()}).`);
    }
  }
  if (csv?.trim()) {
    const parsed = parseTaskCsv(csv);
    warnings.push(...parsed.fileErrors.map((e) => `Task CSV: ${e}`));
    let bad = 0;
    for (const r of parsed.rows) {
      if (r.errors.length || !r.title) {
        bad++;
        continue;
      }
      tasks.push({ title: r.title, points: r.points, size: r.size, dueDate: r.dueDate });
    }
    if (bad) warnings.push(`${bad} ${bad === 1 ? "row" : "rows"} of the task CSV had errors and ${bad === 1 ? "was" : "were"} skipped.`);
  }
  // Same title twice in the person's own list: keep the first.
  const seen = new Set<string>();
  const unique = tasks.filter((t) => {
    const k = t.title.toLowerCase().replace(/\s+/g, " ").trim();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (unique.length > MAX_USER_TASKS) {
    warnings.push(`Only the first ${MAX_USER_TASKS} of your ${unique.length} tasks were kept.`);
    return { tasks: unique.slice(0, MAX_USER_TASKS), warnings };
  }
  return { tasks: unique, warnings };
}

/** Team names from a comma- or newline-separated field. */
export function parseTeam(raw: string | null): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[,\n;]/).map((s) => s.trim().replace(/\s+/g, " ")).filter((s) => s.length > 0 && s.length <= 120))].slice(0, 50);
}
