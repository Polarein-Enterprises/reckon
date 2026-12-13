"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Field, Input, Textarea, fieldClass } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { IconAtRisk, IconClose, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { createProject } from "@/server/actions/projects";
import { parseTaskList } from "@/server/services/paste-list";
import { plural, todayIso } from "./format";
import { Optional } from "./ProjectFields";

interface MilestoneRow {
  key: number;
  name: string;
  dueDate: string;
}

function Section({ title, optional, children }: { title: string; optional?: boolean; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-x-10 gap-y-3 border-t border-line pt-5 min-[1024px]:grid-cols-[200px_minmax(0,1fr)]">
      <h2 className="text-base font-medium text-ink">
        {title}
        {optional ? <Optional /> : null}
      </h2>
      <div className="flex max-w-2xl flex-col gap-4">{children}</div>
    </section>
  );
}

/**
 * A blank project: details, optional milestones and a pasted task list. Progress is always the
 * difficulty-weighted default; there is no method choice (owner, 13 Dec).
 * One createProject call; with tasks or milestones it also freezes the first baseline.
 */
export function NewProjectForm() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [milestones, setMilestones] = useState<MilestoneRow[]>([]);
  const [nextKey, setNextKey] = useState(1);
  const [pasted, setPasted] = useState("");
  const [pasteMilestone, setPasteMilestone] = useState("none");
  const [error, setError] = useState<{ message: string; fields?: Record<string, string> } | null>(null);

  const parsed = useMemo(() => parseTaskList(pasted), [pasted]);
  const named = milestones.filter((m) => m.name.trim());
  const subtaskLines = parsed.items.filter((i) => i.parentIndex !== null).length;
  const pointed = parsed.items.filter((i) => i.estimatePoints !== null).length;
  const sized = parsed.items.filter((i) => i.size !== null).length;

  function addMilestone() {
    setMilestones((ms) => [...ms, { key: nextKey, name: "", dueDate: "" }]);
    setNextKey((k) => k + 1);
  }

  function submit(form: FormData) {
    const s = (k: string) => String(form.get(k) ?? "").trim();
    const name = s("name");
    if (!name) {
      setError({ message: "Give the project a name.", fields: { name: "Required" } });
      return;
    }
    const msIndex = pasteMilestone === "none" ? null : named.findIndex((m) => String(m.key) === pasteMilestone);
    const input = {
      name,
      description: s("description") || null,
      startDate: s("startDate") || null,
      targetDate: s("targetDate") || null,
      milestones: named.length ? named.map((m) => ({ name: m.name.trim(), dueDate: m.dueDate || null, weight: 1 })) : undefined,
      tasks: parsed.items.length
        ? parsed.items.map((it) => ({
            title: it.title,
            status: it.status ?? "todo",
            estimatePoints: it.estimatePoints,
            size: it.size,
            milestoneIndex: msIndex != null && msIndex >= 0 ? msIndex : null,
          }))
        : undefined,
    };
    setError(null);
    start(async () => {
      const r = await createProject(input).catch(() => null);
      if (!r) {
        setError({ message: "The server didn’t answer. Nothing was created. Try again." });
        return;
      }
      if (!r.ok) {
        setError({ message: r.error.message, fields: r.error.fields });
        return;
      }
      router.push(`/projects/${r.data.project.id}`);
    });
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit(new FormData(e.currentTarget));
      }}
      className="flex flex-col gap-8"
      data-testid="new-project-form"
    >
      <Section title="Details">
        <Field label="Name" error={error?.fields?.name}>
          {(p) => <Input {...p} name="name" maxLength={200} autoFocus placeholder="Checkout rebuild" />}
        </Field>
        <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2">
          <Field label="Start date" error={error?.fields?.startDate}>
            {(p) => <Input {...p} name="startDate" type="date" className="num" defaultValue={todayIso()} />}
          </Field>
          <Field
            label={
              <>
                Target date
                <Optional />
              </>
            }
            error={error?.fields?.targetDate}
          >
            {(p) => <Input {...p} name="targetDate" type="date" className="num" />}
          </Field>
        </div>
        <Field
          label={
            <>
              Description
              <Optional />
            </>
          }
        >
          {(p) => <Textarea {...p} name="description" rows={2} maxLength={5000} />}
        </Field>
      </Section>

      <Section title="Milestones" optional>
        {milestones.length ? (
          <ul className="flex flex-col gap-2">
            {milestones.map((m, i) => (
              <li key={m.key} className="flex items-end gap-2">
                <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm font-medium text-ink">
                  <span className={i === 0 ? undefined : "sr-only"}>Milestone name</span>
                  <input
                    value={m.name}
                    maxLength={200}
                    placeholder={["Design signed off", "Payments live", "Launch"][i % 3]}
                    onChange={(e) => setMilestones((ms) => ms.map((x) => (x.key === m.key ? { ...x, name: e.target.value } : x)))}
                    className={cx(fieldClass, "h-9 border-line-input px-3 text-base")}
                  />
                </label>
                <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
                  <span className={i === 0 ? undefined : "sr-only"}>Due date</span>
                  <input
                    type="date"
                    value={m.dueDate}
                    onChange={(e) => setMilestones((ms) => ms.map((x) => (x.key === m.key ? { ...x, dueDate: e.target.value } : x)))}
                    className={cx(fieldClass, "num h-9 w-40 border-line-input px-2 text-base")}
                  />
                </label>
                <IconButton
                  label={`Remove milestone ${m.name || i + 1}`}
                  icon={<IconClose size={14} />}
                  onClick={() => setMilestones((ms) => ms.filter((x) => x.key !== m.key))}
                />
              </li>
            ))}
          </ul>
        ) : null}
        <div>
          <Button size="sm" variant="secondary" icon={<IconPlus size={14} />} onClick={addMilestone}>
            Add milestone
          </Button>
        </div>
      </Section>

      <Section title="Tasks" optional>
        <Textarea
          aria-label="Paste tasks, one per line"
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
          rows={5}
          placeholder={"[x] Design checkout form (M)\nStore card token [3]\nRetry failed payments [5]"}
          className="text-sm"
        />
        {parsed.items.length || parsed.skipped.length ? (
          <div className="flex flex-col gap-2" aria-live="polite">
            <p className="text-sm text-ink-2" data-testid="paste-summary">
              {plural(parsed.items.length, "task")}
              {pointed ? `, ${pointed} with points` : ""}
              {sized ? `, ${sized} with a size` : ""}
              {parsed.skipped.length ? `. ${plural(parsed.skipped.length, "line")} skipped (headings or empty titles)` : ""}.
              {subtaskLines ? ` Indented lines become separate tasks.` : ""}
            </p>
            {named.length ? (
              <div className="flex items-center gap-2 text-sm text-ink-2">
                <span>Put these tasks in</span>
                <Select
                  size="sm"
                  aria-label="Milestone for the pasted tasks"
                  value={pasteMilestone}
                  onValueChange={setPasteMilestone}
                  className="w-auto! min-w-40"
                  options={[{ value: "none", label: "No milestone" }, ...named.map((m) => ({ value: String(m.key), label: m.name.trim() }))]}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </Section>

      <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 -mx-4 flex flex-col gap-2 border-t border-line bg-canvas px-4 py-3 min-[768px]:bottom-0 min-[768px]:mx-0 min-[768px]:px-0">
        {error && !error.fields?.name ? (
          <p role="alert" className="flex items-start gap-1.5 text-sm text-off-track-ink">
            <IconAtRisk size={15} className="mt-px shrink-0" />
            {error.message}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3 min-[1024px]:pl-[240px]">
          <Button type="submit" variant="primary" size="lg" disabled={pending}>
            {pending ? "Creating…" : parsed.items.length ? `Create project with ${plural(parsed.items.length, "task")}` : "Create project"}
          </Button>
          <Button variant="ghost" size="lg" onClick={() => router.push("/projects")}>
            Cancel
          </Button>
        </div>
      </div>
    </form>
  );
}
