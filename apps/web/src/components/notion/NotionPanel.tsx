"use client";

import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { IconAtRisk, IconCheck, IconLink, IconRefresh } from "@/components/ui/icons";
import { disconnect, getSyncLog, setWriteBack, syncNow } from "@/server/actions/notion";
import type { NotionPanelData, SyncRunDTO } from "@/server/dal-notion";
import { plural } from "./copy";
import { SyncLog } from "./SyncLog";
import { TimeAgo } from "./TimeAgo";
import { WebhookSetup } from "./WebhookSetup";

/** getSyncLog crosses the action boundary with Dates; the log wants ISO strings. */
function toRun(r: { id: string; trigger: SyncRunDTO["trigger"]; status: SyncRunDTO["status"]; startedAt: Date | string; finishedAt: Date | string | null; created: number; updated: number; deleted: number; error: string | null }): SyncRunDTO {
  return { ...r, startedAt: new Date(r.startedAt).toISOString(), finishedAt: r.finishedAt ? new Date(r.finishedAt).toISOString() : null };
}

function Section({ id, title, children, aside }: { id: string; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 border-t border-line pt-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={id} className="text-md font-medium">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * Project → Notion: connection state, Sync now, write-back, webhook setup, sync log, disconnect.
 * Server data comes in as props; actions update local state from their results.
 */
export function NotionPanel({ data }: { data: NotionPanelData }) {
  const c = data.connection;
  const [connected, setConnected] = useState(Boolean(c));
  const [lastSyncedAt, setLastSyncedAt] = useState(c?.lastSyncedAt ?? null);
  const [lastError, setLastError] = useState(c?.lastError ?? null);
  const [runs, setRuns] = useState(data.runs);
  const [writeBack, setWB] = useState(c?.writeBack ?? false);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [wbBusy, setWbBusy] = useState(false);
  const [wbError, setWbError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [dcBusy, setDcBusy] = useState(false);
  const [dcError, setDcError] = useState<string | null>(null);
  const wbId = useId();

  if (!c || !connected) {
    return (
      <div className="flex max-w-prose flex-col gap-3 py-2" data-testid="notion-not-connected">
        <p className="text-lg font-semibold text-ink">{c ? "Disconnected from Notion" : "Not connected to Notion"}</p>
        <p className="text-base text-ink-2">
          {c
            ? "Reckon no longer syncs this project. Its tasks and history stay as they are. The stored token was wiped unless another project still uses it."
            : "This project was not imported from Notion. A Notion import creates a new project that stays in sync."}
        </p>
        <div className="flex flex-wrap gap-2 pt-2">
          <Button asChild variant="secondary">
            <Link href={`/projects/${data.project.id}`}>Back to {data.project.name}</Link>
          </Button>
          {data.canManage ? (
            <Button asChild variant="ghost">
              <Link href="/projects/new/notion">Import a Notion database</Link>
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  const sync = async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const r = await syncNow({ connectionId: c.id });
      if (!r.ok) {
        setSyncMsg({ tone: "error", text: r.error.message });
      } else if (r.data.status === "failed") {
        setSyncMsg({ tone: "error", text: r.data.error ?? "The sync failed." });
      } else {
        const d = r.data;
        const changed = [d.created ? `${d.created} created` : "", d.updated ? `${d.updated} updated` : "", d.deleted ? `${d.deleted} removed` : ""].filter(Boolean);
        setSyncMsg({
          tone: "ok",
          text: `Synced. ${changed.length ? changed.join(", ") : "Nothing changed"}${d.status === "partial" ? `. Some rows were skipped: ${d.error ?? "see the log"}` : ""}.`,
        });
      }
      const log = await getSyncLog({ connectionId: c.id });
      if (log.ok) {
        setRuns(log.data.runs.map(toRun));
        setLastSyncedAt(log.data.connection?.lastSyncedAt ? new Date(log.data.connection.lastSyncedAt).toISOString() : null);
        setLastError(log.data.connection?.lastError ?? null);
      }
    } catch {
      setSyncMsg({ tone: "error", text: "Could not reach Reckon. Check your connection and try again." });
    } finally {
      setSyncing(false);
    }
  };

  const toggleWriteBack = async (enabled: boolean) => {
    setWB(enabled);
    setWbBusy(true);
    setWbError(null);
    try {
      const r = await setWriteBack({ connectionId: c.id, enabled });
      if (!r.ok) {
        setWB(!enabled);
        setWbError(r.error.message);
      }
    } catch {
      setWB(!enabled);
      setWbError("Could not reach Reckon. The setting was not changed.");
    } finally {
      setWbBusy(false);
    }
  };

  const doDisconnect = async () => {
    setDcBusy(true);
    setDcError(null);
    try {
      const r = await disconnect({ connectionId: c.id });
      if (!r.ok) {
        setDcError(r.error.message);
        return;
      }
      setConnected(false);
    } catch {
      setDcError("Could not reach Reckon. Nothing was changed.");
    } finally {
      setDcBusy(false);
    }
  };

  const state = !c.integrationActive ? "off" : lastError ? "error" : "ok";

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="notion-conn-h" className="flex flex-col gap-3">
        <h2 id="notion-conn-h" className="sr-only">
          Connection
        </h2>
        <div className="flex flex-col gap-1.5" data-testid="notion-connection">
          <p className="flex items-start gap-2 text-base text-ink">
            {state === "ok" ? <IconCheck size={18} className="mt-0.5 shrink-0" aria-hidden /> : <IconAtRisk size={18} className="mt-0.5 shrink-0 text-off-track-ink" aria-hidden />}
            <span>
              {state === "off" ? "The Notion integration is disconnected. Import again to reconnect." : state === "error" ? "The last sync failed." : `Connected to ${c.integrationName}.`}{" "}
              <a href={c.sourceUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink hover:decoration-ink-3">
                <IconLink size={14} aria-hidden />
                Open the database in Notion
              </a>
            </span>
          </p>
          {state === "error" ? <p className="pl-6.5 text-sm text-off-track-ink">{lastError}</p> : null}
          <p className="pl-6.5 text-sm text-ink-2" data-testid="last-synced">
            {lastSyncedAt ? (
              <>
                Last synced <TimeAgo iso={lastSyncedAt} />. Reckon also checks every ten minutes.
              </>
            ) : (
              "Not synced yet."
            )}
          </p>
        </div>
        {data.canManage ? (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button variant="primary" icon={<IconRefresh size={16} className={syncing ? "animate-breathe" : undefined} />} onClick={sync} disabled={syncing || state === "off"}>
              {syncing ? "Syncing…" : "Sync now"}
            </Button>
            <p aria-live="polite" className={syncMsg?.tone === "error" ? "text-sm text-off-track-ink" : "text-sm text-ink-2"} data-testid="sync-result">
              {syncing ? "Reading every row from Notion." : (syncMsg?.text ?? "")}
            </p>
          </div>
        ) : (
          <p className="text-sm text-ink-3">Only workspace founders and admins can change the Notion connection.</p>
        )}
      </section>

      {data.canManage ? (
        <Section id="notion-wb-h" title="Write-back">
          <div className="flex items-start gap-3">
            <span className="relative mt-0.5 inline-flex size-4 shrink-0">
              <input
                id={wbId}
                type="checkbox"
                checked={writeBack}
                disabled={wbBusy}
                onChange={(e) => void toggleWriteBack(e.target.checked)}
                aria-describedby={`${wbId}-h`}
                className="peer size-4 cursor-pointer appearance-none rounded-xs border border-line-input bg-transparent checked:border-ink hover:border-ink-3 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50"
              />
              <IconCheck size={12} strokeWidth={2.2} className="pointer-events-none absolute inset-0 m-auto text-ink opacity-0 peer-checked:opacity-100" />
            </span>
            <label htmlFor={wbId} className="flex cursor-pointer flex-col gap-1 text-base text-ink">
              Write status changes back to Notion
              <span id={`${wbId}-h`} className="max-w-prose text-sm text-ink-3">
                When on, moving a task in Reckon sets its status in Notion. Only status is written; nothing else changes in Notion. If the page changed in Notion since the last sync, Reckon’s change wins and the replaced value is kept in the activity log. The integration needs the Update content capability.
              </span>
            </label>
          </div>
          {wbError ? <p role="alert" className="text-sm text-off-track-ink">{wbError}</p> : null}
        </Section>
      ) : null}

      {data.webhook ? (
        <Section id="notion-webhook-h" title="Webhook" aside={<span className="text-sm text-ink-3">Shared by every project that uses this Notion integration</span>}>
          <WebhookSetup integrationId={c.integrationId} endpoint={data.webhook.endpoint} initial={data.webhook.state} />
        </Section>
      ) : null}

      <Section id="notion-log-h" title="Sync log" aside={runs.length ? <span className="text-sm text-ink-3">{plural(runs.length, "run")} shown</span> : undefined}>
        <SyncLog runs={runs} writes={data.writes} />
      </Section>

      {data.canManage ? (
        <Section id="notion-dc-h" title="Disconnect">
          <p className="max-w-prose text-sm text-ink-2">Stops syncing this project and deletes its sync log. Imported tasks and their history stay. If no other project uses the integration, its stored token is wiped.</p>
          {confirming ? (
            <div role="group" aria-label="Confirm disconnect" className="flex flex-col gap-2" data-testid="disconnect-confirm">
              <p className="text-sm font-medium text-ink">Disconnect {data.project.name} from Notion?</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" onClick={doDisconnect} disabled={dcBusy}>
                  {dcBusy ? "Disconnecting…" : "Disconnect"}
                </Button>
                <Button variant="ghost" onClick={() => setConfirming(false)} disabled={dcBusy}>
                  Keep syncing
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button variant="danger" onClick={() => setConfirming(true)}>
                Disconnect from Notion
              </Button>
            </div>
          )}
          {dcError ? <p role="alert" className="text-sm text-off-track-ink">{dcError}</p> : null}
        </Section>
      ) : null}
    </div>
  );
}
