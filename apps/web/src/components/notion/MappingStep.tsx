"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDay, formatPoints } from "@/components/projects/format";
import { Button } from "@/components/ui/Button";
import { IconAtRisk, IconInfo } from "@/components/ui/icons";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { previewMapping } from "@/server/actions/notion";
import type { FieldGuess } from "@/server/notion/mapping";
import type { MappingPreview } from "@/server/notion/import";
import type { PropertyMapping, StatusMapping } from "@/server/notion/types";
import { FIELDS, STATUS_LABEL, STATUS_ORDER, TYPE_LABEL, plural, type MappedField, type ReckonStatus } from "./copy";

export interface NotionProp {
  id: string;
  name: string;
  type: string;
}

/** Everything the mapping step knows; kept by the wizard so Back from Import restores it. */
export interface MappingState {
  dataSourceId: string;
  properties: NotionProp[];
  guesses: FieldGuess[];
  mapping: PropertyMapping;
  statusOptions: { name: string; group: string | null }[];
  statusMapping: StatusMapping;
  rows: MappingPreview["preview"];
}

const NONE = "__none";
const SAMPLE = 5;

type Ref = { id: string; name: string };

/** The set of Notion properties: the detected ones plus the ones left over. */
function propertiesOf(p: MappingPreview): NotionProp[] {
  const out = new Map<string, NotionProp>();
  for (const f of p.detected.fields) if (f.property) out.set(f.property.id, f.property);
  for (const u of p.detected.unmapped) out.set(u.id, u);
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function withField(mapping: PropertyMapping, field: MappedField, prop: NotionProp | null): PropertyMapping {
  const next = { ...mapping } as Record<string, unknown>;
  if (!prop) {
    delete next[field];
    return next as PropertyMapping;
  }
  const ref: Ref = { id: prop.id, name: prop.name };
  if (field === "status") next.status = { ...ref, type: prop.type === "select" ? "select" : "status" };
  else if (field === "points") next.points = { ...ref, type: prop.type === "select" ? "select" : "number" };
  else if (field === "milestone") next.milestone = { ...ref, type: prop.type === "select" ? "select" : "relation" };
  else next[field] = ref;
  return next as PropertyMapping;
}

/** Problems that stop the import, in plain words. Empty when the mapping can be imported. */
export function mappingErrors(state: Pick<MappingState, "mapping" | "statusOptions" | "statusMapping">): { status?: string; statuses?: string } {
  if (!state.mapping.status) return { status: "Choose the Notion property that holds each task’s status. Without it Reckon cannot tell which tasks are done." };
  if (state.statusOptions.length === 0) return { statuses: "That property has no options in Notion. Add the statuses in Notion, or pick another property." };
  if (!state.statusOptions.some((o) => state.statusMapping[o.name] === "done")) {
    return { statuses: "Pick at least one Notion status that means Done. Reckon measures progress by finished tasks." };
  }
  return {};
}

/** Notes that do not stop the import. */
function mappingWarnings(state: Pick<MappingState, "mapping">): string[] {
  const w: string[] = [];
  if (!state.mapping.points) w.push("No points or estimate: every task counts as unsized, so the forecast range is wider.");
  if (!state.mapping.due) w.push("No due date: the plan’s end date comes from the project, not from tasks.");
  return w;
}

/**
 * Step 2: which Notion property feeds which Reckon field, what each Notion status means, and the
 * first five rows as they would import. Changing a property asks the server for a fresh preview;
 * changing a status re-labels the rows here at once.
 */
export function MappingStep({
  integrationId,
  dataSources,
  dataSourceId,
  initial,
  onSourceChange,
  onBack,
  onContinue,
}: {
  integrationId: string;
  dataSources: { id: string; name: string }[];
  dataSourceId: string;
  initial: MappingState | null;
  onSourceChange: (id: string) => void;
  onBack: () => void;
  onContinue: (s: MappingState) => void;
}) {
  const [state, setState] = useState<MappingState | null>(initial?.dataSourceId === dataSourceId ? initial : null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const seq = useRef(0);

  /** Applies a preview answer, if it is still the newest request. */
  const apply = useCallback(
    (n: number, r: Awaited<ReturnType<typeof previewMapping>>, keep?: StatusMapping) => {
      if (n !== seq.current) return;
      setRefreshing(false);
      if (!r.ok) {
        setLoadError(r.error.message);
        return;
      }
      const p = r.data;
      if (!p.mapping) {
        setLoadError("Notion sent this table without a title property, so there is nothing to name the tasks by. Pick another table.");
        return;
      }
      setLoadError(null);
      // Keep the user's choices for options that still exist; new options get the suggestion.
      const statusMapping: StatusMapping = {};
      for (const o of p.statusOptions) statusMapping[o.name] = keep?.[o.name] ?? p.suggestedStatusMapping[o.name] ?? "todo";
      setState({
        dataSourceId,
        properties: propertiesOf(p),
        guesses: p.detected.fields,
        mapping: p.mapping,
        statusOptions: p.statusOptions,
        statusMapping,
        rows: p.preview,
      });
    },
    [dataSourceId],
  );

  const failed = useCallback((n: number) => {
    if (n !== seq.current) return;
    setRefreshing(false);
    setLoadError("Could not reach Reckon. Check your connection and try again.");
  }, []);

  /** Asks the server for a preview with this mapping (or the detected one). */
  const load = (mapping?: PropertyMapping, keep?: StatusMapping) => {
    const n = ++seq.current;
    setLoadError(null);
    if (mapping) setRefreshing(true);
    previewMapping({ integrationId, dataSourceId, ...(mapping ? { mapping } : {}) }).then(
      (r) => apply(n, r, keep),
      () => failed(n),
    );
  };

  // First visit to this table: the detected mapping. (The wizard re-mounts this step per table.)
  const restored = useRef(state !== null);
  useEffect(() => {
    if (restored.current) return;
    const n = ++seq.current;
    previewMapping({ integrationId, dataSourceId }).then(
      (r) => apply(n, r),
      () => failed(n),
    );
  }, [integrationId, dataSourceId, apply, failed]);

  const setField = (field: MappedField, propId: string) => {
    if (!state) return;
    const prop = propId === NONE ? null : (state.properties.find((p) => p.id === propId) ?? null);
    const mapping = withField(state.mapping, field, prop);
    setState({ ...state, mapping, ...(field === "status" && !prop ? { statusOptions: [], statusMapping: {} } : {}) });
    load(mapping, field === "status" ? undefined : state.statusMapping);
  };

  const setStatus = (option: string, status: ReckonStatus) => {
    if (!state) return;
    setState({ ...state, statusMapping: { ...state.statusMapping, [option]: status } });
  };

  const errors = useMemo(() => (state ? mappingErrors(state) : {}), [state]);
  const warnings = useMemo(() => (state ? mappingWarnings(state) : []), [state]);
  const blocked = Boolean(errors.status || errors.statuses);

  const source = dataSources.length > 1 ? (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="notion-source" className="text-sm font-medium text-ink">
        Table
      </label>
      <Select
        id="notion-source"
        value={dataSourceId}
        onValueChange={(v) => {
          setState(null);
          setAttempted(false);
          onSourceChange(v);
        }}
        options={dataSources.map((d) => ({ value: d.id, label: d.name }))}
        className="max-w-sm"
      />
      <p className="text-sm text-ink-3">That link holds {plural(dataSources.length, "table")}. Pick the one with your tasks.</p>
    </div>
  ) : null;

  if (!state) {
    return (
      <div className="flex flex-col gap-6">
        {source}
        {loadError ? (
          <div className="flex flex-col gap-3">
            <p role="alert" className="flex items-start gap-2 text-sm text-off-track-ink">
              <IconAtRisk size={16} className="mt-px shrink-0" />
              {loadError}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => load()}>
                Try again
              </Button>
              <Button variant="ghost" onClick={onBack}>
                Back
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3" aria-busy="true" aria-live="polite">
            <p className="text-sm text-ink-2">Reading the table’s properties and the first rows from Notion…</p>
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-9 w-full max-w-2xl" />
            ))}
          </div>
        )}
      </div>
    );
  }

  const guessFor = (field: string) => state.guesses.find((g) => g.field === field);
  const rows = state.rows.slice(0, SAMPLE);

  return (
    <div className="flex flex-col gap-10">
      {source}

      <section aria-labelledby="map-fields-h" className="flex flex-col gap-2">
        <h2 id="map-fields-h" className="text-md font-medium">
          Fields
        </h2>
        <p className="max-w-prose text-sm text-ink-2">Reckon guessed these from the property names and types. Change any that look wrong. Reckon reads only the properties you map.</p>
        <ul className="mt-2 flex flex-col">
          {FIELDS.map((f) => {
            const current = f.field === "title" ? state.mapping.title : (state.mapping[f.field] as Ref | undefined);
            const options = state.properties.filter((p) => f.types.includes(p.type));
            const guess = guessFor(f.field);
            const isGuess = guess?.property && current && guess.property.id === current.id;
            const note =
              f.field === "title"
                ? "Always the first column in Notion."
                : isGuess
                  ? guess.confidence < 0.5
                    ? `Check this: ${guess.reason}`
                    : `Suggested: ${guess.reason}`
                  : !current && guess && !guess.property
                    ? `${guess.reason}.`
                    : null;
            const id = `map-${f.field}`;
            return (
              <li key={f.field} className="grid gap-x-6 gap-y-1.5 border-b border-line py-3 min-[720px]:grid-cols-[12rem_minmax(0,18rem)_minmax(0,1fr)] min-[720px]:items-center">
                <div className="flex flex-col">
                  <label htmlFor={id} className="text-base font-medium text-ink">
                    {f.label}
                  </label>
                  <span className="text-sm text-ink-3">{f.hint}</span>
                </div>
                {f.field === "title" ? (
                  <p id={id} className="text-base text-ink">
                    {state.mapping.title.name}
                  </p>
                ) : (
                  <Select
                    id={id}
                    value={current?.id ?? NONE}
                    onValueChange={(v) => setField(f.field as MappedField, v)}
                    options={[
                      { value: NONE, label: "Not mapped" },
                      ...options.map((p) => ({ value: p.id, label: `${p.name} (${TYPE_LABEL[p.type] ?? p.type})` })),
                    ]}
                  />
                )}
                <p className={cx("text-sm", isGuess && guess.confidence < 0.5 ? "text-at-risk-ink" : "text-ink-3")}>
                  {note}
                  {f.field !== "title" && options.length === 0 ? ` No ${f.types.map((t) => TYPE_LABEL[t] ?? t).join(" or ")} property in this table.` : null}
                </p>
                {f.field === "status" && errors.status && attempted ? (
                  <p role="alert" className="flex items-start gap-1.5 text-sm text-off-track-ink min-[720px]:col-span-3">
                    <IconAtRisk size={15} className="mt-px shrink-0" />
                    {errors.status}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>

      {state.mapping.status ? (
        <section aria-labelledby="map-status-h" className="flex flex-col gap-2">
          <h2 id="map-status-h" className="text-md font-medium">
            Statuses
          </h2>
          <p className="max-w-prose text-sm text-ink-2">
            What each option in {state.mapping.status.name} means in Reckon. At least one must be Done. Left-out tasks are imported but do not count towards the plan.
          </p>
          {state.statusOptions.length ? (
            <ul className="mt-2 flex flex-col">
              {state.statusOptions.map((o) => {
                const id = `status-${o.name}`;
                return (
                  <li key={o.name} className="grid grid-cols-[minmax(0,1fr)_11rem] items-center gap-x-6 border-b border-line py-2.5 min-[720px]:grid-cols-[12rem_minmax(0,18rem)_minmax(0,1fr)]">
                    <div className="flex min-w-0 flex-col">
                      <label htmlFor={id} className="truncate text-base text-ink">
                        {o.name}
                      </label>
                      {o.group ? <span className="text-sm text-ink-3">Notion group: {o.group}</span> : null}
                    </div>
                    <Select
                      id={id}
                      value={state.statusMapping[o.name] ?? "todo"}
                      onValueChange={(v) => setStatus(o.name, v as ReckonStatus)}
                      options={STATUS_ORDER.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
                    />
                  </li>
                );
              })}
            </ul>
          ) : null}
          {errors.statuses && (attempted || state.statusOptions.length === 0) ? (
            <p role="alert" className="flex items-start gap-1.5 pt-1 text-sm text-off-track-ink">
              <IconAtRisk size={15} className="mt-px shrink-0" />
              {errors.statuses}
            </p>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby="map-preview-h" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="map-preview-h" className="text-md font-medium">
            Preview
          </h2>
          <p className="text-sm text-ink-3" aria-live="polite">
            {refreshing ? "Updating from Notion…" : rows.length ? `First ${plural(rows.length, "row")}, as they will import` : ""}
          </p>
        </div>
        {loadError ? (
          <p role="alert" className="flex items-start gap-2 text-sm text-off-track-ink">
            <IconAtRisk size={16} className="mt-px shrink-0" />
            {loadError}
          </p>
        ) : null}
        {rows.length === 0 ? (
          <p className="text-sm text-ink-2">This table has no rows yet. The import creates an empty project that fills up as rows appear in Notion.</p>
        ) : (
          <PreviewRows rows={rows} statusMapping={state.statusMapping} mapping={state.mapping} dim={refreshing} />
        )}
      </section>

      {warnings.length ? (
        <ul className="flex flex-col gap-1.5 text-sm text-ink-2">
          {warnings.map((w) => (
            <li key={w} className="flex items-start gap-2">
              <IconInfo size={15} className="mt-px shrink-0 text-ink-3" aria-hidden />
              {w}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-6">
        <Button
          variant="primary"
          disabled={refreshing}
          onClick={() => {
            setAttempted(true);
            if (!blocked) onContinue(state);
          }}
        >
          Continue
        </Button>
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        {attempted && blocked ? <p className="text-sm text-off-track-ink">Fix the status mapping above to continue.</p> : null}
      </div>
    </div>
  );
}

function statusText(row: MappingState["rows"][number], statusMapping: StatusMapping, mapped: boolean) {
  if (!mapped) return { from: null, to: STATUS_LABEL.todo };
  const to = (row.statusName ? statusMapping[row.statusName] : undefined) ?? "todo";
  if (to === "blocked") return { from: row.statusName ?? "No status", to: `Blocked: ${row.blockedReasonText ?? `Marked ${row.statusName} in Notion`}` };
  return { from: row.statusName ?? "No status", to: to === "cancelled" ? "Left out" : STATUS_LABEL[to] };
}

/** "Subtask of Design schema", or of a row outside the first five. */
const parentText = (r: MappingState["rows"][number]) => (r.parentPageId ? `Subtask of ${r.parentTitle ?? "another row"}` : "");

const points = (r: MappingState["rows"][number]) => (r.points ? formatPoints(r.points) : (r.size ?? ""));

/** "5 pts", "1 pt", or a size such as "M". */
function pointsLabel(r: MappingState["rows"][number]): string {
  if (r.points) return points(r) === "1" ? "1 pt" : `${points(r)} pts`;
  return r.size ?? "";
}

/** A table from 640 px, a list of short rows below it. Same data in both. */
function PreviewRows({ rows, statusMapping, mapping, dim }: { rows: MappingState["rows"]; statusMapping: StatusMapping; mapping: PropertyMapping; dim: boolean }) {
  const mapped = Boolean(mapping.status);
  return (
    <div className={cx("transition-opacity duration-150", dim ? "opacity-50" : null)} data-testid="mapping-preview">
      <table className="hidden w-full border-collapse text-sm min-[640px]:table">
        <thead>
          <tr className="border-b border-line text-left text-ink-3">
            <th scope="col" className="py-2 pr-4 font-normal">Task</th>
            <th scope="col" className="py-2 pr-4 font-normal">Status</th>
            {mapping.assignee ? <th scope="col" className="py-2 pr-4 font-normal">Assignee</th> : null}
            {mapping.due ? <th scope="col" className="py-2 pr-4 font-normal">Due</th> : null}
            {mapping.points ? <th scope="col" className="py-2 pr-4 text-right font-normal">Points</th> : null}
            {mapping.milestone ? <th scope="col" className="py-2 font-normal">Milestone</th> : null}
            {mapping.parent ? <th scope="col" className="py-2 pl-4 font-normal">Parent</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const s = statusText(r, statusMapping, mapped);
            return (
              <tr key={r.pageId} className="border-b border-line align-top" data-testid="preview-row">
                <td className="py-2.5 pr-4 text-base text-ink">{r.title || <span className="text-ink-3">Untitled</span>}</td>
                <td className="py-2.5 pr-4 text-ink-2" data-testid="preview-status">
                  {s.from ? <span className="text-ink-3">{s.from} · </span> : null}
                  <span className="text-ink">{s.to}</span>
                </td>
                {mapping.assignee ? <td className="py-2.5 pr-4 text-ink-2">{r.assignees.join(", ") || <span className="text-ink-3">Nobody</span>}</td> : null}
                {mapping.due ? <td className="num py-2.5 pr-4 text-ink-2">{r.dueDate ? formatDay(r.dueDate) : <span className="text-ink-3">None</span>}</td> : null}
                {mapping.points ? <td className="num py-2.5 pr-4 text-right text-ink-2">{points(r) || <span className="text-ink-3">None</span>}</td> : null}
                {mapping.milestone ? <td className="py-2.5 text-ink-2">{r.milestone ?? <span className="text-ink-3">None</span>}</td> : null}
                {mapping.parent ? <td className="py-2.5 pl-4 text-ink-2">{r.parentPageId ? (r.parentTitle ?? "Another row") : <span className="text-ink-3">None</span>}</td> : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      <ul className="flex flex-col min-[640px]:hidden">
        {rows.map((r) => {
          const s = statusText(r, statusMapping, mapped);
          const meta = [
            r.assignees.join(", "),
            r.dueDate ? `due ${formatDay(r.dueDate)}` : "",
            pointsLabel(r),
            r.milestone ?? "",
            parentText(r),
          ].filter(Boolean);
          return (
            <li key={r.pageId} className="flex flex-col gap-0.5 border-b border-line py-2.5">
              <span className="text-base text-ink">{r.title || "Untitled"}</span>
              <span className="text-sm text-ink-2">
                {s.from ? <span className="text-ink-3">{s.from} · </span> : null}
                <span className="text-ink">{s.to}</span>
              </span>
              {meta.length ? <span className="num text-sm text-ink-3">{meta.join(" · ")}</span> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
