"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconAtRisk, IconUpload } from "@/components/ui/icons";
import { useToast } from "@/components/ui/Toast";
import { cx } from "@/components/ui/cx";
import { importTaskCsv, previewTaskCsv } from "@/server/actions/csv";
import type { CsvPreview } from "@/server/services/csv";
import { formatDay, plural } from "@/components/projects/format";
import { STATUS_LABEL } from "./model";

const MAX_BYTES = 2_000_000;

/** Upload a CSV, check it against the project (nothing changes), then import. */
export function CsvImportDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();

  function reset() {
    setCsv(null);
    setFileName(null);
    setPreview(null);
    setError(null);
    if (input.current) input.current.value = "";
  }

  async function onFile(file: File | undefined) {
    setError(null);
    setPreview(null);
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setError(`${file.name} is larger than 2 MB. Split it into smaller files.`);
      return;
    }
    const text = await file.text();
    setCsv(text);
    setFileName(file.name);
    start(async () => {
      const r = await previewTaskCsv({ projectId, csv: text }).catch(() => null);
      if (!r) setError("The server didn’t answer. Check your connection and try again.");
      else if (!r.ok) setError(r.error.message);
      else setPreview(r.data);
    });
  }

  function onImport() {
    if (!csv || !preview) return;
    const skip = preview.errorRows > 0;
    start(async () => {
      const r = await importTaskCsv({ projectId, csv, onError: skip ? "skip" : "abort" }).catch(() => null);
      if (!r) {
        setError("The server didn’t answer. Nothing was imported. Try again.");
        return;
      }
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      const d = r.data;
      const extra = [
        d.skipped ? `${plural(d.skipped, "row")} skipped` : null,
        d.createdMilestones ? `${plural(d.createdMilestones, "milestone")} created` : null,
        d.createdPeople ? `${plural(d.createdPeople, "person", "people")} added` : null,
      ].filter(Boolean);
      toast.show({ message: `Imported ${plural(d.imported, "task")}${extra.length ? `. ${extra.join(", ")}.` : "."}` });
      reset();
      onOpenChange(false);
    });
  }

  const canImport = !!preview && preview.validRows > 0 && preview.fileErrors.length === 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
      title="Import tasks from CSV"
      description="title (required), status, points, size, assignee, due, milestone"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!canImport || pending} onClick={onImport}>
            {preview && preview.errorRows > 0 ? `Import ${plural(preview.validRows, "valid row")}` : preview ? `Import ${plural(preview.validRows, "task")}` : "Import"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <label className="flex flex-wrap items-center gap-3">
          <span className="sr-only">CSV file</span>
          <input ref={input} type="file" accept=".csv,text/csv,text/plain" className="peer sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
          <span className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-sm border border-line-strong px-3.5 text-base font-medium text-ink-2 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink hover:border-ink-3 hover:text-ink">
            <IconUpload size={16} />
            {fileName ? "Choose another file" : "Choose a CSV file"}
          </span>
          {fileName ? <span className="truncate text-sm text-ink-2">{fileName}</span> : null}
        </label>

        {pending && !preview ? <p className="text-sm text-ink-3" role="status">Checking the file…</p> : null}
        {error ? (
          <p role="alert" className="flex items-start gap-1.5 text-sm text-off-track-ink">
            <IconAtRisk size={15} className="mt-px shrink-0" />
            {error}
          </p>
        ) : null}

        {preview ? <PreviewTable preview={preview} /> : null}
      </div>
    </Dialog>
  );
}

function PreviewTable({ preview }: { preview: CsvPreview }) {
  const p = preview;
  return (
    <div className="flex flex-col gap-3" data-testid="csv-preview">
      <p className="text-base text-ink">
        {plural(p.totalRows, "row")}: {p.validRows} ready
        {p.errorRows ? (
          <>
            , <span className="text-off-track-ink">{p.errorRows} with errors</span>
          </>
        ) : null}
        .
      </p>
      {p.fileErrors.map((e) => (
        <p key={e} className="text-sm text-off-track-ink">
          {e}
        </p>
      ))}
      {p.newMilestones.length || p.newPeople.length || p.ignoredColumns.length ? (
        <ul className="flex flex-col gap-0.5 text-sm text-ink-2">
          {p.newMilestones.length ? <li>New milestones: {p.newMilestones.join(", ")}</li> : null}
          {p.newPeople.length ? <li>New people: {p.newPeople.join(", ")}</li> : null}
          {p.ignoredColumns.length ? <li>Ignored columns: {p.ignoredColumns.join(", ")}</li> : null}
        </ul>
      ) : null}
      <div className="max-h-72 overflow-auto border-t border-line">
        <table className="num w-full text-sm">
          <caption className="sr-only">First {Math.min(100, p.totalRows)} rows of the file</caption>
          <thead className="sticky top-0 bg-canvas">
            <tr className="border-b border-line text-left text-ink-3">
              <th className="py-1.5 pr-2 font-normal">Row</th>
              <th className="py-1.5 pr-2 font-normal">Title</th>
              <th className="py-1.5 pr-2 font-normal">Status</th>
              <th className="py-1.5 pr-2 text-right font-normal">Points</th>
              <th className="py-1.5 pr-2 font-normal">Due</th>
            </tr>
          </thead>
          <tbody>
            {p.rows.map((r) => (
              <tr key={r.rowNumber} className="border-b border-line align-top">
                <td className="py-1.5 pr-2 text-ink-3">{r.rowNumber}</td>
                <td className="py-1.5 pr-2">
                  <span className={cx("block", r.errors.length ? "text-ink-2" : "text-ink")}>{r.title || "—"}</span>
                  {r.errors.map((e) => (
                    <span key={e} className="flex items-start gap-1 text-off-track-ink">
                      <IconAtRisk size={13} className="mt-0.5 shrink-0" />
                      {e}
                    </span>
                  ))}
                </td>
                <td className="py-1.5 pr-2 text-ink-2">{STATUS_LABEL[r.status]}</td>
                <td className="py-1.5 pr-2 text-right text-ink-2">{r.points ?? ""}</td>
                <td className="py-1.5 pr-2 text-ink-2">{r.dueDate ? formatDay(r.dueDate) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.totalRows > p.rows.length ? <p className="text-xs text-ink-3">Showing the first {p.rows.length} rows.</p> : null}
    </div>
  );
}
