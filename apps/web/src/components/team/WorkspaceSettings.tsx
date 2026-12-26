"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";
import { addHoliday, removeHoliday } from "@/server/actions/workspace";
import type { HolidayDTO, WorkspaceSettingsViewDTO } from "@/server/services/workspace";
import { Members } from "./Members";
import { Toggle } from "./Toggle";
import { useSettingsSave } from "./useSettingsSave";

const DAYS = [
  { n: 1, short: "Mon", long: "Monday" },
  { n: 2, short: "Tue", long: "Tuesday" },
  { n: 3, short: "Wed", long: "Wednesday" },
  { n: 4, short: "Thu", long: "Thursday" },
  { n: 5, short: "Fri", long: "Friday" },
  { n: 6, short: "Sat", long: "Saturday" },
  { n: 7, short: "Sun", long: "Sunday" },
];

const WEIGHTS = [
  { key: "delivery", label: "Delivery" },
  { key: "reliability", label: "Reliability" },
  { key: "estimateAccuracy", label: "Estimate accuracy" },
  { key: "quality", label: "Quality" },
  { key: "collaboration", label: "Collaboration" },
] as const;

/**
 * A consent switch, so it states exactly what leaves Reckon, as facts and not prose. Keep in step with
 * `buildUserMessage` in server/ai/start-inputs.ts (a unit test compares the limit).
 */
const START_DAY_AI = {
  label: "Let AI read each task once it starts",
  facts: [
    ["Sent", "Title, first 2,000 characters of the description, category"],
    ["To", "Anthropic (Claude)"],
    ["When", "Once per task, after it starts"],
    ["Not covered", "Difficulty suggestions and PRD import. They also send text to Anthropic, whether this is on or off."],
  ],
} as const;

/** A settings section: heading and controls, no prose (DESIGN.md §0). Listed in the settings nav via `data-settings`. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section id={slug(title)} data-settings={title} className="flex scroll-mt-20 flex-col gap-3 border-t border-line pt-6" aria-label={title}>
      <h2 className="text-md font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

const num = (s: string) => (s.trim() === "" ? Number.NaN : Number(s));

function HolidayList({ initial, canEdit }: { initial: HolidayDTO[]; canEdit: boolean }) {
  const toast = useToast();
  const [list, setList] = useState(initial);
  const [date, setDate] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function add() {
    setError(null);
    const entry = { date, name: name.trim() };
    const before = list;
    setList([...list, entry].sort((a, b) => a.date.localeCompare(b.date)));
    setDate("");
    setName("");
    const r = await addHoliday(entry);
    if (!r.ok) {
      setList(before);
      setDate(entry.date);
      setName(entry.name);
      setError(r.error.fields?.name ?? r.error.fields?.date ?? r.error.message);
      toast.show({ message: r.error.message, tone: "error" });
      return;
    }
    toast.show({ message: `${entry.name} added to holidays` });
  }

  async function remove(h: HolidayDTO) {
    const before = list;
    setList(list.filter((x) => x.date !== h.date));
    const r = await removeHoliday({ date: h.date });
    if (!r.ok) {
      setList(before);
      toast.show({ message: r.error.message, tone: "error" });
      return;
    }
    toast.show({ message: `${h.name} removed from holidays` });
  }

  return (
    <div className="flex flex-col gap-3">
      {list.length === 0 ? (
        <p className="text-sm text-ink-3">No holidays</p>
      ) : (
        <ul className="flex flex-col" aria-label="Holidays">
          {list.map((h) => (
            <li key={h.date} className="flex items-center justify-between gap-3 border-b border-line py-2.5">
              <span className="min-w-0 truncate text-base">
                <span className="num text-ink-2">{h.date}</span>
                <span className="ml-3">{h.name}</span>
              </span>
              {canEdit ? (
                <Button variant="ghost" size="sm" onClick={() => void remove(h)} aria-label={`Remove ${h.name}, ${h.date}`}>
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (date && name.trim()) void add();
          }}
        >
          <Field label="Date" className="w-40">{(p) => <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} {...p} />}</Field>
          <Field label="Name" error={error} className="min-w-48 flex-1">
            {(p) => <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Republic Day" {...p} />}
          </Field>
          <Button type="submit" variant="secondary" disabled={!date || !name.trim()}>
            Add holiday
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/**
 * Workspace settings for founders and admins. Every control saves on its own with an optimistic update and a
 * specific toast; groups that must be valid together (health thresholds, score weights) have a Save button.
 */
export function WorkspaceSettings({ view }: { view: WorkspaceSettingsViewDTO }) {
  const { name, settings, save } = useSettingsSave(view);
  const canEdit = view.canEdit;
  const [nameDraft, setNameDraft] = useState(view.name);
  const [stale, setStale] = useState(String(view.settings.staleDays));
  const [retention, setRetention] = useState(String(view.settings.retentionMonths));
  const [th, setTh] = useState({
    onTrackSpi: String(view.settings.healthThresholds.onTrackSpi),
    atRiskSpi: String(view.settings.healthThresholds.atRiskSpi),
    atRiskOverrunPct: String(view.settings.healthThresholds.atRiskOverrunPct),
  });
  const [w, setW] = useState<Record<(typeof WEIGHTS)[number]["key"], string>>({
    delivery: String(view.settings.scoreWeights.delivery),
    reliability: String(view.settings.scoreWeights.reliability),
    estimateAccuracy: String(view.settings.scoreWeights.estimateAccuracy),
    quality: String(view.settings.scoreWeights.quality),
    collaboration: String(view.settings.scoreWeights.collaboration),
  });

  const total = WEIGHTS.reduce((a, k) => a + (Number.isFinite(num(w[k.key])) ? num(w[k.key]) : 0), 0);
  const weightsValid = WEIGHTS.every((k) => Number.isInteger(num(w[k.key])) && num(w[k.key]) >= 0 && num(w[k.key]) <= 100) && total === 100;
  const thOn = num(th.onTrackSpi);
  const thRisk = num(th.atRiskSpi);
  const thPct = num(th.atRiskOverrunPct);
  const thError = !Number.isFinite(thOn) || !Number.isFinite(thRisk) || !Number.isFinite(thPct) ? "Enter all three numbers." : thRisk >= thOn ? "At risk must start below on track." : null;

  return (
    <div className="flex flex-col gap-6" data-testid="workspace-settings">
      <Section title="Workspace">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const next = nameDraft.trim();
            if (next && next !== name) void save({ name: next }, `Workspace renamed to ${next}`);
          }}
        >
          <Field label="Workspace name" className="min-w-56 flex-1">
            {(p) => <Input value={nameDraft} maxLength={80} disabled={!canEdit} onChange={(e) => setNameDraft(e.target.value)} {...p} />}
          </Field>
          <Button type="submit" variant="secondary" disabled={!canEdit || !nameDraft.trim() || nameDraft.trim() === name}>
            Save name
          </Button>
        </form>
      </Section>

      <Section title="Working days">
        <div role="group" aria-label="Working days" className="flex flex-wrap gap-2">
          {DAYS.map((d) => {
            const on = settings.workingWeekdays.includes(d.n);
            return (
              <button
                key={d.n}
                type="button"
                aria-pressed={on}
                disabled={!canEdit}
                onClick={() => {
                  const next = on ? settings.workingWeekdays.filter((x) => x !== d.n) : [...settings.workingWeekdays, d.n].sort();
                  if (next.length === 0) return;
                  void save({ workingWeekdays: next }, `${d.long} ${on ? "is no longer" : "is now"} a working day`);
                }}
                className={`h-9 w-14 rounded-sm border text-base transition-colors disabled:opacity-45 ${on ? "border-ink font-semibold text-ink" : "border-line-strong text-ink-3 hover:border-ink-3 hover:text-ink"}`}
              >
                <span aria-hidden>{d.short}</span>
                <span className="sr-only">{d.long}</span>
              </button>
            );
          })}
        </div>
        <h3 className="pt-2 text-sm font-semibold text-ink">Holidays</h3>
        <HolidayList initial={view.holidays} canEdit={canEdit} />
      </Section>

      <Section title="Health thresholds">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!thError) void save({ healthThresholds: { onTrackSpi: thOn, atRiskSpi: thRisk, atRiskOverrunPct: thPct } }, "Health thresholds saved");
          }}
        >
          <Field label="On track from (SPI)" className="w-40">
            {(p) => <Input type="number" step="0.01" min={0.5} max={1.5} value={th.onTrackSpi} disabled={!canEdit} onChange={(e) => setTh({ ...th, onTrackSpi: e.target.value })} {...p} />}
          </Field>
          <Field label="At risk from (SPI)" className="w-40" error={thError}>
            {(p) => <Input type="number" step="0.01" min={0.1} max={1.5} value={th.atRiskSpi} disabled={!canEdit} onChange={(e) => setTh({ ...th, atRiskSpi: e.target.value })} {...p} />}
          </Field>
          <Field label="At risk if late by up to (%)" hint="Not used while trained models predict" className="w-48">
            {(p) => <Input type="number" step="1" min={0} max={100} value={th.atRiskOverrunPct} disabled={!canEdit} onChange={(e) => setTh({ ...th, atRiskOverrunPct: e.target.value })} {...p} />}
          </Field>
          <Button type="submit" variant="secondary" disabled={!canEdit || !!thError}>
            Save thresholds
          </Button>
        </form>
      </Section>

      <Section title="Predictions">
        <div className="flex items-start justify-between gap-6">
          <p className="text-sm text-ink">Predict with trained models</p>
          <Toggle
            checked={settings.mlPredictions}
            disabled={!canEdit}
            label="Predict with trained models"
            onCheckedChange={(v) => void save({ mlPredictions: v }, v ? "Forecasts now come from the trained models" : "Forecasts are back to the previous method")}
          />
        </div>
      </Section>

      <Section title="Stale after">
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const n = num(stale);
            if (Number.isInteger(n) && n >= 1 && n <= 90 && n !== settings.staleDays) void save({ staleDays: n }, `Projects are stale after ${n} ${n === 1 ? "day" : "days"}`);
          }}
        >
          <Field label="Days" className="w-28">
            {(p) => <Input type="number" min={1} max={90} value={stale} disabled={!canEdit} onChange={(e) => setStale(e.target.value)} onBlur={(e) => e.currentTarget.form?.requestSubmit()} {...p} />}
          </Field>
        </form>
      </Section>

      <Section title="Score weights">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!weightsValid) return;
            const sw = Object.fromEntries(WEIGHTS.map((k) => [k.key, num(w[k.key])])) as Record<(typeof WEIGHTS)[number]["key"], number>;
            void save({ scoreWeights: sw }, "Score weights saved");
          }}
        >
          <div className="flex flex-wrap gap-3">
            {WEIGHTS.map((k) => (
              <Field key={k.key} label={k.label} className="w-32">
                {(p) => <Input type="number" min={0} max={100} step={1} value={w[k.key]} disabled={!canEdit} onChange={(e) => setW({ ...w, [k.key]: e.target.value })} {...p} />}
              </Field>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <p className={`num text-base ${total === 100 ? "text-ink-2" : "text-off-track-ink"}`} role="status" data-testid="weights-total">
              {total === 100 ? "Total 100" : `Total ${total}. The weights must add up to 100.`}
            </p>
            <Button type="submit" variant="secondary" disabled={!canEdit || !weightsValid}>
              Save weights
            </Button>
          </div>
        </form>
      </Section>

      <Section title="Data retention">
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const n = num(retention);
            if (Number.isInteger(n) && n >= 1 && n <= 120 && n !== settings.retentionMonths) void save({ retentionMonths: n }, `Score history kept for ${n} ${n === 1 ? "month" : "months"}`);
          }}
        >
          <Field label="Months" className="w-28">
            {(p) => <Input type="number" min={1} max={120} value={retention} disabled={!canEdit} onChange={(e) => setRetention(e.target.value)} onBlur={(e) => e.currentTarget.form?.requestSubmit()} {...p} />}
          </Field>
        </form>
      </Section>

      <Section title="Privacy">
        <div className="flex items-start justify-between gap-6">
          <p id="own-breakdown-label" className="text-sm text-ink">
            People can see their own score breakdown
          </p>
          <Toggle
            checked={settings.showOwnBreakdown}
            disabled={!canEdit}
            label="People can see their own score breakdown"
            onCheckedChange={(v) => void save({ showOwnBreakdown: v }, v ? "People can now see their own score breakdown" : "Score breakdowns are now hidden from the people they belong to")}
          />
        </div>
        <div className="flex items-start justify-between gap-6 border-t border-line pt-3">
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-sm text-ink">{START_DAY_AI.label}</p>
            <dl id="start-day-ai-facts" className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
              {START_DAY_AI.facts.map(([term, value]) => (
                <div key={term} className="contents">
                  <dt className="text-ink-3">{term}</dt>
                  <dd className="text-ink-2">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
          <Toggle
            checked={settings.startDayAi}
            disabled={!canEdit}
            label={START_DAY_AI.label}
            describedBy="start-day-ai-facts"
            onCheckedChange={(v) => void save({ startDayAi: v }, v ? "AI now reads tasks once they start" : "AI no longer reads tasks once they start")}
          />
        </div>
      </Section>

      {view.phase2Available ? (
        <Section title="Phase 2">
          <div className="flex items-start justify-between gap-6">
            <p id="phase2-label" className="text-sm text-ink">
              Turn on Phase 2 for this workspace
            </p>
            <Toggle
              checked={settings.phase2Enabled}
              disabled={!view.canTogglePhase2}
              label="Turn on Phase 2 for this workspace"
              onCheckedChange={(v) => void save({ phase2Enabled: v }, v ? "Phase 2 is on: Team and Leaderboard are in the menu" : "Phase 2 is off")}
            />
          </div>
          {!view.canTogglePhase2 ? <p className="text-xs text-ink-3">Founders only</p> : null}
        </Section>
      ) : null}

      {view.members ? (
        <Section title="Members and roles">
          <Members initial={view.members} viewerRole={view.role} />
        </Section>
      ) : null}
    </div>
  );
}
