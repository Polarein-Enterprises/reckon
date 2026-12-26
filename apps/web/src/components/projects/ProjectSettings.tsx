"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { IconAtRisk } from "@/components/ui/icons";
import { useToast } from "@/components/ui/Toast";
import { archiveProject, deleteProject, unarchiveProject, updateProject } from "@/server/actions/projects";
import { updateProjectSettings } from "@/server/actions/project-settings";
import type { ProjectDTO } from "@/server/services/dto";
import type { ProjectSettingsDTO } from "@/server/services/project-settings";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-x-10 gap-y-3 border-t border-line pt-5 min-[1024px]:grid-cols-[200px_minmax(0,1fr)]">
      <h3 className="text-base font-medium text-ink">{title}</h3>
      <div className="flex max-w-xl flex-col gap-4">{children}</div>
    </section>
  );
}

function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="flex items-start gap-1.5 text-sm text-off-track-ink">
      <IconAtRisk size={15} className="mt-px shrink-0" />
      {message}
    </p>
  );
}

export function ProjectSettings({
  project,
  settings,
  canDelete,
}: {
  project: ProjectDTO;
  settings: ProjectSettingsDTO;
  canDelete: boolean;
}) {
  return (
    <div className="flex flex-col gap-8" data-testid="project-settings">
      <DetailsBlock project={project} />
      <ThresholdsBlock project={project} settings={settings} />
      <Block title="Working days">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-base">
          <dt className="text-ink-2">Working days</dt>
          <dd className="text-ink">{settings.effective.workingWeekdays.map((d) => WEEKDAYS[d - 1]).join(", ")}</dd>
          <dt className="text-ink-2">Time zone</dt>
          <dd className="text-ink">{settings.effective.timezone}</dd>
        </dl>
      </Block>
      <Block title="Export">
        <ul className="flex flex-col items-start gap-2 text-base pointer-coarse:gap-0">
          <li>
            <a className="inline-block text-ink underline decoration-line-input underline-offset-4 hover:decoration-ink pointer-coarse:leading-11" href={`/api/projects/${project.id}/export.csv`} download>
              Tasks as CSV
            </a>
          </li>
          <li>
            <a className="inline-block text-ink underline decoration-line-input underline-offset-4 hover:decoration-ink pointer-coarse:leading-11" href={`/api/projects/${project.id}/export.json`} download>
              Everything as JSON
            </a>
          </li>
          <li>
            <a className="inline-block text-ink underline decoration-line-input underline-offset-4 hover:decoration-ink pointer-coarse:leading-11" href={`/api/projects/${project.id}/milestones.ics`} download>
              Milestones as a calendar file (ICS)
            </a>
          </li>
        </ul>
      </Block>
      <ArchiveBlock project={project} canDelete={canDelete} />
    </div>
  );
}

function DetailsBlock({ project }: { project: ProjectDTO }) {
  const [error, setError] = useState<{ message: string; fields?: Record<string, string> } | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Block title="Details">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const s = (k: string) => String(f.get(k) ?? "").trim();
          start(async () => {
            const r = await updateProject({
              projectId: project.id,
              name: s("name"),
              description: s("description") || null,
              startDate: s("startDate") || null,
              targetDate: s("targetDate") || null,
            }).catch(() => null);
            if (!r) return setError({ message: "The server didn’t answer. Nothing was saved." });
            if (!r.ok) return setError({ message: r.error.message, fields: r.error.fields });
            setError(null);
            toast.show({ message: "Project details saved" });
          });
        }}
      >
        <Field label="Name" error={error?.fields?.name}>
          {(p) => <Input {...p} name="name" required maxLength={200} defaultValue={project.name} />}
        </Field>
        <Field label="Description" error={error?.fields?.description}>
          {(p) => <Textarea {...p} name="description" rows={2} maxLength={5000} defaultValue={project.description ?? ""} />}
        </Field>
        <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2">
          <Field label="Start date" error={error?.fields?.startDate}>
            {(p) => <Input {...p} name="startDate" type="date" className="num" defaultValue={project.startDate ?? ""} />}
          </Field>
          <Field label="Target date" error={error?.fields?.targetDate}>
            {(p) => <Input {...p} name="targetDate" type="date" className="num" defaultValue={project.targetDate ?? ""} />}
          </Field>
        </div>
        <ErrorLine message={error?.fields ? null : (error?.message ?? null)} />
        <div>
          <Button type="submit" variant="primary" disabled={pending}>
            Save details
          </Button>
        </div>
      </form>
    </Block>
  );
}

function ThresholdsBlock({ project, settings }: { project: ProjectDTO; settings: ProjectSettingsDTO }) {
  const [error, setError] = useState<{ message: string; fields?: Record<string, string> } | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  const ws = settings.workspace;
  const o = settings.overrides;
  const num = (v: FormDataEntryValue | null) => {
    const s = String(v ?? "").trim();
    return s === "" ? null : Number(s);
  };
  return (
    <Block title="Health thresholds">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          start(async () => {
            const r = await updateProjectSettings({
              projectId: project.id,
              healthThresholds: { onTrackSpi: num(f.get("onTrackSpi")), atRiskSpi: num(f.get("atRiskSpi")), atRiskOverrunPct: num(f.get("atRiskOverrunPct")) },
              staleDays: num(f.get("staleDays")),
            }).catch(() => null);
            if (!r) return setError({ message: "The server didn’t answer. Nothing was saved." });
            if (!r.ok) return setError({ message: r.error.message, fields: r.error.fields });
            setError(null);
            toast.show({ message: "Thresholds saved. Health recalculates in a few seconds." });
          });
        }}
      >
        <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2">
          <Field label="On track at pace of at least" hint={`Workspace ${ws.healthThresholds.onTrackSpi}×`} error={error?.fields?.["healthThresholds.onTrackSpi"]}>
            {(p) => (
              <Input {...p} name="onTrackSpi" type="number" step={0.01} min={0.1} max={2} className="num" placeholder={String(ws.healthThresholds.onTrackSpi)} defaultValue={o.healthThresholds.onTrackSpi ?? ""} />
            )}
          </Field>
          <Field label="At risk at pace of at least" hint={`Workspace ${ws.healthThresholds.atRiskSpi}×`} error={error?.fields?.["healthThresholds.atRiskSpi"]}>
            {(p) => (
              <Input {...p} name="atRiskSpi" type="number" step={0.01} min={0.1} max={2} className="num" placeholder={String(ws.healthThresholds.atRiskSpi)} defaultValue={o.healthThresholds.atRiskSpi ?? ""} />
            )}
          </Field>
          <Field
            label="At risk when the later date misses the target by up to"
            hint={`Workspace ${ws.healthThresholds.atRiskOverrunPct}%. Not used while trained models predict`}
            error={error?.fields?.["healthThresholds.atRiskOverrunPct"]}
          >
            {(p) => (
              <Input
                {...p}
                name="atRiskOverrunPct"
                type="number"
                step={1}
                min={0}
                max={200}
                className="num"
                placeholder={String(ws.healthThresholds.atRiskOverrunPct)}
                defaultValue={o.healthThresholds.atRiskOverrunPct ?? ""}
              />
            )}
          </Field>
          <Field label="Flag as no recent change after" hint={`Workspace ${ws.staleDays} days`} error={error?.fields?.staleDays}>
            {(p) => <Input {...p} name="staleDays" type="number" step={1} min={1} max={90} className="num" placeholder={String(ws.staleDays)} defaultValue={o.staleDays ?? ""} />}
          </Field>
        </div>
        <ErrorLine message={error?.message ?? null} />
        <div>
          <Button type="submit" variant="primary" disabled={pending}>
            Save thresholds
          </Button>
        </div>
      </form>
    </Block>
  );
}

function ArchiveBlock({ project, canDelete }: { project: ProjectDTO; canDelete: boolean }) {
  const [confirm, setConfirm] = useState<"archive" | "delete" | null>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const toast = useToast();
  const archived = !!project.archivedAt;

  const run = (kind: "archive" | "unarchive" | "delete") =>
    start(async () => {
      const call = kind === "archive" ? archiveProject : kind === "unarchive" ? unarchiveProject : deleteProject;
      const r = await call({ projectId: project.id }).catch(() => null);
      if (!r?.ok) {
        setError(r ? r.error.message : "The server didn’t answer. Nothing changed.");
        return;
      }
      setConfirm(null);
      if (kind === "delete") {
        toast.show({ message: `Deleted ${project.name}` });
        router.push("/projects");
      } else {
        toast.show({ message: kind === "archive" ? `${project.name} archived` : `${project.name} is back in the project list` });
      }
    });

  return (
    <Block title="Archive or delete">
      <div className="flex flex-wrap gap-2">
        {archived ? (
          <Button variant="secondary" disabled={pending} onClick={() => run("unarchive")}>
            Unarchive
          </Button>
        ) : (
          <Button variant="secondary" onClick={() => setConfirm("archive")}>
            Archive project
          </Button>
        )}
        {canDelete ? (
          <Button variant="danger" onClick={() => setConfirm("delete")}>
            Delete project
          </Button>
        ) : null}
      </div>
      {!canDelete ? <p className="text-sm text-ink-3">Founders and admins only</p> : null}
      <ErrorLine message={confirm ? null : error} />

      <Dialog
        open={confirm === "archive"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Archive ${project.name}?`}
        description="It leaves the project list and stops sending reminders. You can unarchive it from its settings."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={pending} onClick={() => run("archive")}>
              Archive
            </Button>
          </>
        }
      >
        <ErrorLine message={error} />
      </Dialog>

      <Dialog
        open={confirm === "delete"}
        onOpenChange={(o) => {
          if (!o) {
            setConfirm(null);
            setTyped("");
          }
        }}
        title={`Delete ${project.name}?`}
        description="This removes the project, its tasks, milestones, check-ins and history. It can't be undone. Export first if you need a copy."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={pending || typed.trim() !== project.name.trim()} onClick={() => run("delete")}>
              Delete for good
            </Button>
          </>
        }
      >
        <Field label={`Type the project name to confirm: ${project.name}`}>
          {(p) => <Input {...p} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />}
        </Field>
        <ErrorLine message={error} />
      </Dialog>
    </Block>
  );
}
