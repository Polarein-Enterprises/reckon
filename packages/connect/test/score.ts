import { recognise } from "../src/recognise";
import { FIELDS } from "../src/types";
import { build, type Layout } from "./make";

export interface Score {
  layouts: number;
  /** Fields that exist in the sheet and were found in the right column. */
  right: number;
  expected: number;
  /** A column was named and it is the wrong one, or the sheet has none. The costly mistake. */
  wrong: string[];
  /** The sheet has it, nothing was picked. */
  missed: string[];
  verdictWrong: string[];
  statusWrong: string[];
}

export function score(layouts: readonly Layout[]): Score {
  const s: Score = { layouts: layouts.length, right: 0, expected: 0, wrong: [], missed: [], verdictWrong: [], statusWrong: [] };
  for (const l of layouts) {
    const r = recognise(build(l));
    if (r.isTaskSheet !== (l.task ?? true)) s.verdictWrong.push(`${l.name}: said ${r.isTaskSheet ? "tasks" : "not tasks"}`);
    if (l.task === false) continue;
    for (const f of FIELDS) {
      const got = r.fields.find((m) => m.field === f)?.columnName ?? null;
      const want = l.want[f] ?? null;
      if (want !== null) s.expected++;
      if (got === want) s.right += want === null ? 0 : 1;
      else if (got === null) s.missed.push(`${l.name}: ${f} is "${want}", not found`);
      else s.wrong.push(`${l.name}: ${f} read from "${got}", should be ${want === null ? "none" : `"${want}"`}`);
    }
    for (const [name, meaning] of Object.entries(l.statuses ?? {})) {
      const got = r.statuses.find((x) => x.name === name)?.meaning;
      if (got !== meaning) s.statusWrong.push(`${l.name}: "${name}" read as ${got}, should be ${meaning}`);
    }
  }
  return s;
}
