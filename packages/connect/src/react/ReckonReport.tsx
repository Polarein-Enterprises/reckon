"use client";

import { useState, type ReactNode } from "react";
import type { Block, Field, ReckonReport as Report, Section, Tone } from "../types";
import { BarsChart, DotsChart, LinesChart, ProgressBar, RowName, SimpleTable, type Ctx } from "./charts";
import { sayWith, type Labels } from "./labels";
import { ReckonState } from "./ReckonState";
import { Tip } from "./Tip";

export interface ReckonReportProps {
  report: Report;
  /** Opens one task in the host. Without it names are plain text. */
  onOpenRow?: (rowId: string) => void;
  /** The person wants to say which column is which: about one part of a task, or all of them (null). Open ReckonColumns. */
  onCorrect?: (field: Field | null) => void;
  /** The host's words for what the renderer itself writes. */
  labels?: Labels;
  locale?: string;
  /** The heading level of the sections, to fit the host page's outline. */
  headingLevel?: 2 | 3 | 4;
  /** A newer report is on its way: this one stays readable and fades a little. */
  busy?: boolean;
}

const SIGN: Record<Exclude<Tone, "neutral">, string> = { good: "M3.5 8.5l3 3L12.5 5", warning: "M8 3v6M8 12.6v.2", bad: "M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" };

/** A tone is a shape and a word as well as a colour. */
function Sign({ tone, ctx }: { tone: Tone | undefined; ctx: Ctx }) {
  if (!tone || !(tone in SIGN) || tone === "neutral") return null;
  return (
    <svg className={`rk-sign rk-tone-${tone}`} width="14" height="14" viewBox="0 0 16 16" role="img" aria-label={ctx.say(tone)}>
      <path d={SIGN[tone]} fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function BlockView({ b, ctx }: { b: Block; ctx: Ctx }) {
  switch (b.type) {
    case "stats":
      return (
        <dl className="rk-stats">
          {b.items.map((s) => (
            <div key={s.id} className="rk-stat">
              <dt>{s.explain ? <Tip text={s.explain}>{s.label}</Tip> : s.label}</dt>
              <dd className="rk-stat-value">
                <span>{s.value}</span>
                <Sign tone={s.tone} ctx={ctx} />
              </dd>
              {s.note ? <dd className="rk-stat-note">{s.note}</dd> : null}
            </div>
          ))}
        </dl>
      );
    case "progress":
      return <ProgressBar b={b} ctx={ctx} />;
    case "lines":
      return <LinesChart b={b} ctx={ctx} />;
    case "bars":
      return <BarsChart b={b} ctx={ctx} />;
    case "dots":
      return <DotsChart b={b} ctx={ctx} />;
    case "table":
      if (!b.rows.length) return null;
      return (
        <div className="rk-figure">
          {b.title && b.title !== ctx.under ? (
            <div className="rk-cap">
              <span className="rk-cap-title">{b.title}</span>
            </div>
          ) : null}
          <SimpleTable
            caption={b.title}
            stack={b.columns.length > 2}
            say={ctx.say}
            head={b.columns.map((c) => ({ label: c.label, right: c.align === "right" }))}
            rows={b.rows.map((r) => ({
              key: r.id,
              cells: r.cells.map((c, i) => (
                <span key={i} className="rk-cell">
                  <Sign tone={c.tone} ctx={ctx} />
                  {i === 0 && r.rowId ? <RowName name={c.text} rowId={r.rowId} ctx={ctx} /> : c.explain ? <Tip text={c.explain} label={i > 0 ? `${c.text}: ${r.cells[0]?.text ?? ""}` : undefined}>{c.text}</Tip> : <span>{c.text}</span>}
                </span>
              )),
            }))}
          />
        </div>
      );
    case "note":
      return (
        <p className="rk-note">
          <Sign tone={b.tone} ctx={ctx} />
          <span>{b.text}</span>
        </p>
      );
    default:
      return null; // a block from a newer engine: skipped, so the page still works
  }
}

/** Open to begin with. The browser keeps what the person folded, also when a new report arrives. */
function Fold({ id, title, H, children }: { id: string; title: string; H: "h2" | "h3" | "h4"; children: ReactNode }) {
  return (
    <details className="rk-section" open data-reckon-section={id}>
      <summary>
        <H className="rk-h">{title}</H>
        <svg className="rk-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
          <path d="M4.5 2.5L8 6l-3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <div className="rk-section-body">{children}</div>
    </details>
  );
}

const SectionView = ({ s, ctx, H }: { s: Section; ctx: Ctx; H: "h2" | "h3" | "h4" }) => (
  <Fold id={s.id} title={s.title} H={H}>
    {s.missing ? <p className="rk-soft">{s.missing}</p> : null}
    {s.blocks.map((b, i) => (
      <BlockView key={`${b.type}${i}`} b={b} ctx={{ ...ctx, under: s.title }} />
    ))}
  </Fold>
);

/** Shown at once; the rest behind "Show all". Serious ones are never hidden. */
const FIRST_GAPS = 3;

/** What is missing, what it may do to the report, and how to fix it. */
function GapList({ report, ctx, onCorrect }: { report: Report; ctx: Ctx; onCorrect?: ReckonReportProps["onCorrect"] }) {
  const { say } = ctx;
  const { gaps } = report;
  const known = new Set(report.recognition.fields.filter((f) => f.columnId).map((f) => f.field));
  const [all, setAll] = useState(false);
  const first = Math.max(FIRST_GAPS, gaps.filter((g) => g.tone === "bad").length);
  const long = gaps.length > first + 1;
  return (
    <>
      <ul className="rk-gaps">
        {(long && !all ? gaps.slice(0, first) : gaps).map((g, i) => (
          <li key={i}>
            <p className="rk-gap-what">
              <Sign tone={g.tone} ctx={ctx} />
              <strong>{g.text}</strong>
            </p>
            {g.effect ? <p><span className="rk-soft">{say("gapEffect")}:</span> {g.effect}</p> : null}
            {g.fix ? <p><span className="rk-soft">{say("gapFix")}:</span> {g.fix}</p> : null}
            {g.rows?.length ? (
              <p className="rk-gap-rows">
                {g.rows.map((r) => (
                  <RowName key={r.rowId} name={r.name} rowId={r.rowId} ctx={ctx} />
                ))}
                {(g.rowCount ?? 0) > g.rows.length ? <span className="rk-soft">{say("andMore", { count: (g.rowCount ?? 0) - g.rows.length })}</span> : null}
              </p>
            ) : null}
            {/* Empty or wrong cells in the right column are fixed in the table, not by choosing another one. */}
            {g.field && onCorrect && !(g.rows && known.has(g.field)) ? (
              <button type="button" className="rk-link rk-underlined" aria-label={`${say("chooseColumn")}: ${say(`field.${g.field}`)}`} onClick={() => onCorrect(g.field)}>
                {say("chooseColumn")}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {long ? (
        <button type="button" className="rk-quiet rk-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? say("showFewer") : say("showAll", { count: gaps.length })}
        </button>
      ) : null}
    </>
  );
}

/** The whole report. Every word in it is untrusted plain text: React writes it as text, never as markup. */
export function ReckonReport({ report, onOpenRow, onCorrect, labels, locale = "en-GB", headingLevel = 3, busy }: ReckonReportProps) {
  const say = sayWith(labels);
  const ctx: Ctx = { say, locale, openRow: onOpenRow };
  const H = `h${headingLevel}` as const;
  if (!report.recognition.isTaskSheet)
    return (
      <div className="rk">
        <ReckonState kind="not_task_sheet" reason={report.recognition.reason} onCorrect={onCorrect && (() => onCorrect(null))} labels={labels} />
        {report.gaps.length ? <GapList report={report} ctx={ctx} onCorrect={onCorrect} /> : null}
      </div>
    );
  if (!report.sections.length && !report.summary) return <ReckonState kind="empty" labels={labels} />;
  return (
    <div className="rk" aria-busy={busy || undefined}>
      {report.summary ? (
        <p className="rk-summary">
          <Sign tone={report.tone} ctx={ctx} />
          <span>{report.summary}</span>
        </p>
      ) : null}
      {report.gaps.length ? (
        <Fold id="gaps" title={say("gaps")} H={H}>
          <GapList report={report} ctx={ctx} onCorrect={onCorrect} />
        </Fold>
      ) : null}
      {report.sections.map((s) => (
        <SectionView key={s.id} s={s} ctx={ctx} H={H} />
      ))}
    </div>
  );
}
