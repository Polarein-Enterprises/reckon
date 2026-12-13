"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { IconAtRisk, IconUpload } from "@/components/ui/icons";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { megabytes } from "@/server/prd/format";
import type { PrdUploadResult } from "@/server/services/prd-import";

const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPT = ".pdf,.docx,.md,.markdown,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/markdown,text/plain";

/** Step 1: a PRD file or pasted text, plus optional dates, team and the person's own task list. */
export function UploadForm({ onUploaded }: { onUploaded: (res: PrdUploadResult) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<"file" | "paste">("file");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileId = useId();

  const pick = (f: File | null) => {
    setError(null);
    if (f && f.size > MAX_BYTES) {
      setError("That file is larger than 10 MB. Split the PRD or remove images and try again.");
      setFile(null);
      return;
    }
    setFile(f);
  };

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const form = new FormData(e.currentTarget);
    if (mode === "file") {
      form.delete("text");
      if (!file) {
        setError("Choose a PRD file, or paste the text instead.");
        return;
      }
      form.set("file", file);
    } else {
      form.delete("file");
      if (!String(form.get("text") ?? "").trim()) {
        setError("Paste the PRD text, or choose a file instead.");
        return;
      }
    }
    const csv = form.get("tasksCsv");
    if (csv instanceof File && csv.size === 0) form.delete("tasksCsv");
    setBusy(true);
    try {
      const res = await fetch("/api/prd/upload", { method: "POST", body: form });
      const body = (await res.json().catch(() => ({}))) as PrdUploadResult & { error?: string };
      if (!res.ok) {
        setError(body.error ?? `The upload failed (${res.status}).`);
        return;
      }
      onUploaded(body);
    } catch {
      setError("The upload did not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-8" aria-describedby={error ? "prd-upload-error" : undefined}>
      <fieldset className="flex flex-col gap-4">
        <legend className="mb-3 text-md font-medium">The PRD</legend>
        <div role="radiogroup" aria-label="How to add the PRD" className="flex gap-5 text-sm">
          {(["file", "paste"] as const).map((m) => (
            <label key={m} className="flex min-h-11 cursor-pointer items-center gap-2 min-[768px]:min-h-0">
              <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="accent-current" />
              {m === "file" ? "Upload a file" : "Paste text"}
            </label>
          ))}
        </div>
        {mode === "file" ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              pick(e.dataTransfer.files[0] ?? null);
            }}
            className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-b py-4 ${dragging ? "border-ink" : "border-line"}`}
          >
            <input
              ref={fileRef}
              id={fileId}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              onChange={(e) => pick(e.target.files?.[0] ?? null)}
              aria-describedby={`${fileId}-hint`}
            />
            <Button variant="secondary" onClick={() => fileRef.current?.click()} icon={<IconUpload size={16} />}>
              Choose file
            </Button>
            <label htmlFor={fileId} className="text-sm text-ink-2">
              {file ? (
                <span className="text-ink" data-testid="chosen-file">
                  {file.name} <span className="text-ink-3 tabular-nums">({formatBytes(file.size)})</span>
                </span>
              ) : (
                "or drop it here"
              )}
            </label>
            <p id={`${fileId}-hint`} className="w-full text-sm text-ink-3">
              PDF, Word (.docx), Markdown or text, up to 10 MB. Scanned PDFs without selectable text will not work.
            </p>
          </div>
        ) : (
          <Field label="PRD text" hint="Markdown headings and lists are kept.">
            {(p) => <Textarea {...p} name="text" rows={12} placeholder="# Checkout v3&#10;&#10;## Saved cards&#10;- Users can save a card at checkout" />}
          </Field>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="mb-1 text-md font-medium">Optional</legend>
        <p className="text-sm text-ink-2">Dates are only used if you give them; nothing is guessed. Team names are context for the plan, not assignments.</p>
        <div className="grid gap-4 min-[640px]:grid-cols-3">
          <Field label="Project name">{(p) => <Input {...p} name="title" maxLength={200} placeholder="From the file name" />}</Field>
          <Field label="Start date">{(p) => <Input {...p} name="startDate" type="date" />}</Field>
          <Field label="Target date">{(p) => <Input {...p} name="targetDate" type="date" />}</Field>
        </div>
        <Field label="Team" hint="Names separated by commas.">
          {(p) => <Input {...p} name="team" maxLength={5000} placeholder="Asha, Ben, Chiara" />}
        </Field>
        <Field label="Your task list" hint="One task per line. Shorthand like [3] for points and (M) for size is kept. Each task is linked to the PRD section it matches.">
          {(p) => <Textarea {...p} name="taskList" rows={4} placeholder="- Card token storage [3]&#10;- Retry failed payments (M)" />}
        </Field>
        <Field label="Or a CSV of tasks" hint="Columns: title, points, size, due.">
          {(p) => <input {...p} name="tasksCsv" type="file" accept=".csv,text/csv" className="min-h-11 text-sm text-ink-2 file:mr-3 file:h-11 file:cursor-pointer min-[768px]:min-h-0 min-[768px]:file:h-8 file:rounded-sm file:border file:border-line-strong file:bg-transparent file:px-3 file:text-sm file:text-ink" />}
        </Field>
      </fieldset>

      {error ? (
        <p id="prd-upload-error" role="alert" className="flex items-start gap-2 text-sm text-off-track-ink">
          <IconAtRisk size={16} className="mt-px shrink-0" />
          {error}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="primary" disabled={busy} aria-busy={busy}>
          {busy ? "Reading the PRD…" : "Read PRD and draft a plan"}
        </Button>
      </div>
    </form>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return megabytes(n);
}
