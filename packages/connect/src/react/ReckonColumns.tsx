"use client";

import { useEffect, useRef } from "react";
import type { Field, MappingOverrides, Recognition, StatusMeaning } from "../types";
import { sayWith, type LabelKey, type Labels } from "./labels";
import { Tip } from "./Tip";

const MEANINGS: StatusMeaning[] = ["todo", "in_progress", "blocked", "in_review", "done", "cancelled"];

export interface ReckonColumnsProps {
  recognition: Recognition;
  /** The sheet's columns this person can see, to choose from. */
  columns: { id: string; name: string }[];
  /** Called with everything a person has now corrected: store it and work the report out again. Left out: for reading only. */
  onChange?: (next: MappingOverrides) => void;
  /** What is stored now. Left out: read from what the recognition marks as set by a person. */
  overrides?: MappingOverrides;
  /** The part to start at, such as the gap the person pressed. Focus moves there each time this changes. */
  focusField?: Field | null;
  labels?: Labels;
}

/** The corrections already in a recognition. */
export function correctionsOf(r: Recognition): Required<MappingOverrides> {
  return {
    columns: Object.fromEntries(r.fields.filter((f) => f.confidence === "set_by_person").map((f) => [f.field, f.columnId])),
    statuses: Object.fromEntries(r.statuses.filter((s) => s.confidence === "set_by_person").map((s) => [s.optionId, s.meaning])),
  };
}

/** Both tables share their column widths, so the two lists line up. */
const Widths = () => (
  <colgroup>
    <col style={{ width: "32%" }} />
    <col style={{ width: "41%" }} />
    <col />
  </colgroup>
);

/** Which column was read as what, why, and a way to correct it. */
export function ReckonColumns({ recognition, columns, onChange, overrides, focusField, labels }: ReckonColumnsProps) {
  const say = sayWith(labels);
  const { columns: cols = {}, statuses: stats = {} } = overrides ?? correctionsOf(recognition);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusField) box.current?.querySelector<HTMLElement>(`[data-field="${focusField}"]`)?.focus();
  }, [focusField]);
  const changed = Object.keys(cols).length + Object.keys(stats).length > 0;
  const put = (field: Field, v: string) => {
    const next = { ...cols };
    if (v === "auto") delete next[field];
    else next[field] = v === "none" ? null : v;
    // Another status column has other options: corrections of the old ones say nothing about it.
    onChange?.({ columns: next, statuses: field === "status" ? {} : stats });
  };
  const putStatus = (id: string, v: string) => {
    const next = { ...stats };
    if (v === "auto") delete next[id];
    else next[id] = v as StatusMeaning;
    onChange?.({ columns: cols, statuses: next });
  };
  return (
    <div className="rk rk-columns" ref={box}>
      <table className="rk-table">
        <Widths />
        <thead className="rk-sr">
          <tr>
            <th scope="col">{say("fields")}</th>
            <th scope="col">{say("readAs")}</th>
            <th scope="col">{say("why")}</th>
          </tr>
        </thead>
        <tbody>
          {recognition.fields.map((f) => {
            const name = say(`field.${f.field}` as LabelKey);
            const set = cols[f.field];
            // A corrected column that is gone counts as not corrected, as the recognition does.
            const value = set === null ? "none" : set !== undefined && columns.some((c) => c.id === set) ? set : "auto";
            return (
              <tr key={f.field}>
                <th scope="row">{name}</th>
                <td>
                  {onChange ? (
                    <select aria-label={name} value={value} data-field={f.field} onChange={(e) => put(f.field, e.target.value)}>
                      <option value="auto">{value === "auto" ? (f.columnName ? say("automatic", { name: f.columnName }) : say("notFound")) : say("automaticNone")}</option>
                      {columns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                      <option value="none">{say("noColumn")}</option>
                    </select>
                  ) : (
                    (f.columnName ?? say("noColumn"))
                  )}
                </td>
                <td>
                  {/* Just corrected, and the new report is not here yet: the old reason no longer fits. */}
                  {value !== "auto" && f.confidence !== "set_by_person" ? say("confidence.set_by_person") : <Tip text={f.why} label={`${say(`confidence.${f.confidence}`)}: ${name}`}>{say(`confidence.${f.confidence}`)}</Tip>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {recognition.statuses.length ? (
        <table className="rk-table">
          <caption>{say("statuses")}</caption>
          <Widths />
          <tbody>
            {recognition.statuses.map((s) => (
              <tr key={s.optionId}>
                <th scope="row">{s.name}</th>
                <td>
                  {onChange ? (
                    <select aria-label={s.name} value={stats[s.optionId] ?? s.meaning} onChange={(e) => putStatus(s.optionId, e.target.value)}>
                      {MEANINGS.map((m) => (
                        <option key={m} value={m}>
                          {say(`meaning.${m}`)}
                        </option>
                      ))}
                      {s.optionId in stats ? <option value="auto">{say("automaticNone")}</option> : null}
                    </select>
                  ) : (
                    say(`meaning.${s.meaning}`)
                  )}
                </td>
                <td className="rk-soft">{say(`confidence.${s.optionId in stats ? "set_by_person" : s.confidence}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {onChange && changed ? (
        <button type="button" className="rk-quiet rk-more" onClick={() => onChange({})}>
          {say("reset")}
        </button>
      ) : null}
    </div>
  );
}
