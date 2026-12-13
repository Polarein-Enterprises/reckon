"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { IconAtRisk, IconCheck } from "@/components/ui/icons";
import { Field, Input } from "@/components/ui/Input";
import { saveMappingAndImport } from "@/server/actions/notion";
import type { ImportResult } from "@/server/notion/import";
import { FIELDS, STATUS_LABEL, plural, type ReckonStatus } from "./copy";
import type { MappingState } from "./MappingStep";

/** Seconds since `since`, ticking once a second while `on`. */
function useElapsed(on: boolean): number {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (!on) return;
    const start = Date.now();
    const id = window.setInterval(() => setSecs(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => {
      window.clearInterval(id);
      setSecs(0);
    };
  }, [on]);
  return secs;
}

/**
 * Step 3: name the project, choose write-back, import. The import is one server call that
 * creates the project, reads every row and freezes baseline 1, all or nothing, so progress is
 * shown as elapsed time and what is happening, not as a made-up percentage.
 */
export function ImportStep({
  integrationId,
  defaultName,
  state,
  onBack,
  onImported,
}: {
  integrationId: string;
  defaultName: string;
  state: MappingState;
  onBack: () => void;
  onImported: (r: ImportResult) => void;
}) {
  const [name, setName] = useState(defaultName);
  const [writeBack, setWriteBack] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ImportResult | null>(null);
  const elapsed = useElapsed(busy);
  const wbId = useId();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setNameError("Give the project a name.");
      return;
    }
    setNameError(null);
    setBusy(true);
    try {
      const r = await saveMappingAndImport({
        integrationId,
        dataSourceId: state.dataSourceId,
        projectName: name.trim(),
        mapping: state.mapping,
        statusMapping: state.statusMapping,
        writeBack,
      });
      if (!r.ok) {
        setError(`${r.error.message} Nothing was created.`);
        return;
      }
      setDone(r.data);
      onImported(r.data);
    } catch {
      setError("The connection dropped during the import. Nothing was created if it did not finish; check Projects before trying again.");
    } finally {
      setBusy(false);
    }
  }

  const byStatus: Partial<Record<ReckonStatus, string[]>> = {};
  for (const [option, st] of Object.entries(state.statusMapping)) (byStatus[st] ??= []).push(option);
  const mapped = FIELDS.filter((f) => f.field === "title" || state.mapping[f.field]);

  return (
    <form onSubmit={submit} noValidate className="flex max-w-2xl flex-col gap-8" aria-labelledby="import-h">
      <h2 id="import-h" className="sr-only">
        Import
      </h2>
      <Field label="Project name" error={nameError} hint="You can rename it later.">
        {(p) => <Input {...p} name="projectName" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} disabled={busy || !!done} />}
      </Field>

      <section aria-labelledby="import-summary-h" className="flex flex-col gap-2">
        <h3 id="import-summary-h" className="text-sm font-medium text-ink">
          What will be imported
        </h3>
        <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-4 text-sm min-[640px]:grid-cols-[12rem_minmax(0,1fr)]">
          {mapped.map((f) => {
            const ref = f.field === "title" ? state.mapping.title : state.mapping[f.field];
            return (
              <div key={f.field} className="col-span-2 grid grid-cols-subgrid border-b border-line py-2">
                <dt className="text-ink-3">{f.label}</dt>
                <dd className="text-ink">from {ref?.name}</dd>
              </div>
            );
          })}
          <div className="col-span-2 grid grid-cols-subgrid border-b border-line py-2">
            <dt className="text-ink-3">Statuses</dt>
            <dd className="flex flex-col gap-0.5 text-ink">
              {(["todo", "in_progress", "blocked", "in_review", "done", "backlog", "cancelled"] as ReckonStatus[])
                .filter((st) => byStatus[st]?.length)
                .map((st) => (
                  <span key={st}>
                    <span className="text-ink-2">{st === "cancelled" ? "Left out" : STATUS_LABEL[st]}:</span> {byStatus[st]?.join(", ")}
                  </span>
                ))}
            </dd>
          </div>
        </dl>
      </section>

      <div className="flex items-start gap-3">
        <span className="relative mt-0.5 inline-flex size-4 shrink-0">
          <input
            id={wbId}
            type="checkbox"
            checked={writeBack}
            onChange={(e) => setWriteBack(e.target.checked)}
            disabled={busy || !!done}
            aria-describedby={`${wbId}-h`}
            className="peer size-4 cursor-pointer appearance-none rounded-xs border border-line-input bg-transparent checked:border-ink hover:border-ink-3 focus-visible:outline-2 focus-visible:outline-offset-2"
          />
          <IconCheck size={12} strokeWidth={2.2} className="pointer-events-none absolute inset-0 m-auto text-ink opacity-0 peer-checked:opacity-100" />
        </span>
        <label htmlFor={wbId} className="flex cursor-pointer flex-col gap-1 text-base text-ink">
          Write status changes back to Notion
          <span id={`${wbId}-h`} className="max-w-prose text-sm text-ink-3">
            Off by default. When on, moving a task in Reckon sets its status in Notion. If the page changed in Notion since the last sync, Reckon’s change wins and the old value is kept in the activity log. The integration needs Update content. You can change this later.
          </span>
        </label>
      </div>

      <div aria-live="polite" className="flex flex-col gap-3">
        {busy ? (
          <p className="flex items-start gap-2.5 text-sm text-ink" data-testid="import-progress">
            <span className="animate-breathe mt-px inline-block size-4 text-center text-ink-3" aria-hidden>
              ·
            </span>
            <span>
              Importing from Notion: creating the project, reading every row, freezing the plan as baseline 1.{" "}
              <span className="num text-ink-3">{elapsed} s</span>
              <span className="block text-ink-3">Notion allows about three requests a second, so a few thousand rows take a few minutes. Keep this page open.</span>
            </span>
          </p>
        ) : null}
        {done ? (
          <p className="flex items-start gap-2 text-sm text-ink" data-testid="import-done">
            <IconCheck size={16} className="mt-px shrink-0" aria-hidden />
            Imported {plural(done.taskCount, "task")} into the plan
            {done.sync.errors.length ? `, ${plural(done.sync.errors.length, "row")} skipped` : ""}. Opening the project…
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="flex items-start gap-2 text-sm text-off-track-ink">
            <IconAtRisk size={16} className="mt-px shrink-0" />
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-6">
        <Button type="submit" variant="primary" disabled={busy || !!done}>
          {busy ? "Importing…" : "Import and create project"}
        </Button>
        <Button variant="ghost" onClick={onBack} disabled={busy || !!done}>
          Back
        </Button>
      </div>
    </form>
  );
}
