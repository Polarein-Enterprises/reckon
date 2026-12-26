/** The demo page: `#<fixture>` shows one report the way a host would, `#states` the plain states, `#columns` the corrections. */
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Field, MappingOverrides, ReckonReport as Report } from "../../types";
import { ReckonBadge, ReckonColumns, ReckonReport, ReckonState } from "../index";
import { COLUMNS, FIXTURES, NOT_TASKS, type FixtureName } from "./fixtures";

declare global {
  interface Window {
    /** Set by a script before the page loads: a report made by the engine, shown under `#given`. */
    __given?: Report;
    __log: string[];
    /** Asks for another part while the corrections are open. */
    __focus: (f: Field) => void;
  }
}
window.__log = [];
const log = (s: string) => void window.__log.push(s);
const name = location.hash.slice(1) || "good";

function Heading() {
  return (
    <h1 className="demo-title">
      ZZ Task sheet <ReckonBadge onClick={() => log("badge")} />
    </h1>
  );
}

function Columns() {
  const [over, setOver] = useState<MappingOverrides>({});
  const [part, setPart] = useState<Field>("due");
  useEffect(() => void (window.__focus = setPart), []);
  const r = FIXTURES.good.recognition;
  return (
    <ReckonColumns
      recognition={{ ...r, statuses: r.statuses.map((s) => ({ ...s, meaning: over.statuses?.[s.optionId] ?? s.meaning })) }}
      columns={COLUMNS}
      overrides={over}
      focusField={part}
      onChange={(o) => {
        log(JSON.stringify(o));
        setOver(o);
      }}
    />
  );
}

const States = () => (
  <div style={{ display: "grid", gap: 40 }}>
    <ReckonState kind="error" onRetry={() => log("retry")} />
    <ReckonState kind="no_access" />
    <ReckonReport report={NOT_TASKS} onCorrect={(f) => log(`correct ${f}`)} />
    <ReckonState kind="empty" />
    <ReckonState kind="loading" />
  </div>
);

createRoot(document.getElementById("root")!).render(
  <>
    <Heading />
    {name === "states" ? <States /> : name === "columns" ? <Columns /> : <ReckonReport report={name === "given" ? window.__given! : FIXTURES[name as FixtureName]} onOpenRow={(id) => log(`open ${id}`)} onCorrect={(f) => log(`correct ${f}`)} />}
  </>,
);
