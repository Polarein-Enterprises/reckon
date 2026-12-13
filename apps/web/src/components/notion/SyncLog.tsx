import { formatStamp } from "@/components/projects/format";
import { IconAtRisk, IconCheck } from "@/components/ui/icons";
import type { SyncRunDTO, WriteBackDTO } from "@/server/dal-notion";
import { TRIGGER_LABEL } from "./copy";

type Entry =
  | { kind: "run"; at: string; run: SyncRunDTO }
  | { kind: "write"; at: string; write: WriteBackDTO };

function counts(r: SyncRunDTO): string {
  const parts = [r.created ? `${r.created} created` : "", r.updated ? `${r.updated} updated` : "", r.deleted ? `${r.deleted} removed` : ""].filter(Boolean);
  return parts.length ? parts.join(", ") : "No changes";
}

function RunResult({ r }: { r: SyncRunDTO }) {
  if (r.status === "running") return <span className="animate-breathe text-ink-2">Running</span>;
  if (r.status === "failed")
    return (
      <span className="flex items-start gap-1.5 text-off-track-ink">
        <IconAtRisk size={14} className="mt-0.5 shrink-0" aria-hidden />
        <span>Failed{r.error ? `: ${r.error}` : ""}</span>
      </span>
    );
  if (r.status === "partial")
    return (
      <span className="flex items-start gap-1.5 text-at-risk-ink">
        <IconAtRisk size={14} className="mt-0.5 shrink-0" aria-hidden />
        <span>Some rows skipped{r.error ? `: ${r.error}` : ""}</span>
      </span>
    );
  return (
    <span className="flex items-center gap-1.5 text-ink-2">
      <IconCheck size={14} aria-hidden />
      Done
    </span>
  );
}

/**
 * Every sync run (Notion to Reckon) and every status Reckon wrote back (Reckon to Notion), newest
 * first. A table from 720 px; below that each entry is a short block.
 */
export function SyncLog({ runs, writes }: { runs: SyncRunDTO[]; writes: WriteBackDTO[] }) {
  const entries: Entry[] = [...runs.map((run) => ({ kind: "run" as const, at: run.startedAt, run })), ...writes.map((write) => ({ kind: "write" as const, at: write.at, write }))].sort((a, b) =>
    b.at.localeCompare(a.at),
  );
  if (!entries.length) return <p className="text-sm text-ink-2">No syncs yet.</p>;
  return (
    <div data-testid="sync-log">
      <table className="hidden w-full border-collapse text-sm min-[720px]:table">
        <thead>
          <tr className="border-b border-line text-left text-ink-3">
            <th scope="col" className="py-2 pr-4 font-normal">Time</th>
            <th scope="col" className="py-2 pr-4 font-normal">Direction</th>
            <th scope="col" className="py-2 pr-4 font-normal">Trigger</th>
            <th scope="col" className="py-2 pr-4 font-normal">Changes</th>
            <th scope="col" className="py-2 font-normal">Result</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) =>
            e.kind === "run" ? (
              <tr key={e.run.id} className="border-b border-line align-top" data-testid="sync-log-row">
                <td className="num py-2.5 pr-4 whitespace-nowrap text-ink-2">{formatStamp(e.at)}</td>
                <td className="py-2.5 pr-4 whitespace-nowrap text-ink-2">Notion to Reckon</td>
                <td className="py-2.5 pr-4 whitespace-nowrap text-ink-2">{TRIGGER_LABEL[e.run.trigger] ?? e.run.trigger}</td>
                <td className="num py-2.5 pr-4 text-ink">{counts(e.run)}</td>
                <td className="py-2.5"><RunResult r={e.run} /></td>
              </tr>
            ) : (
              <tr key={e.write.id} className="border-b border-line align-top" data-testid="sync-log-row">
                <td className="num py-2.5 pr-4 whitespace-nowrap text-ink-2">{formatStamp(e.at)}</td>
                <td className="py-2.5 pr-4 whitespace-nowrap text-ink-2">Reckon to Notion</td>
                <td className="py-2.5 pr-4 whitespace-nowrap text-ink-2">Write-back</td>
                <td className="py-2.5 pr-4 text-ink">1 status written</td>
                <td className="py-2.5 text-ink-2">{e.write.overwrote ? "Replaced a newer Notion change (kept in the activity log)" : "Done"}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      <ul className="flex flex-col min-[720px]:hidden">
        {entries.map((e) => (
          <li key={e.kind === "run" ? e.run.id : e.write.id} className="flex flex-col gap-0.5 border-b border-line py-2.5 text-sm">
            <span className="num text-ink-3">
              {formatStamp(e.at)} · {e.kind === "run" ? `Notion to Reckon · ${TRIGGER_LABEL[e.run.trigger] ?? e.run.trigger}` : "Reckon to Notion · Write-back"}
            </span>
            {e.kind === "run" ? (
              <>
                <span className="num text-ink">{counts(e.run)}</span>
                <RunResult r={e.run} />
              </>
            ) : (
              <span className="text-ink">{e.write.overwrote ? "1 status written, replacing a newer Notion change" : "1 status written"}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
