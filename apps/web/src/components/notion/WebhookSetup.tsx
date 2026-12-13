"use client";

import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { formatStamp } from "@/components/projects/format";
import { Button } from "@/components/ui/Button";
import { IconAtRisk, IconCheck, IconCopy, IconEye } from "@/components/ui/icons";
import { Field, Input } from "@/components/ui/Input";
import { cancelWebhookSetup, confirmWebhookToken, getWebhookSetup, revealWebhookToken, startWebhookSetup } from "@/server/actions/notion";
import type { WebhookSetupState } from "@/server/notion/webhook-setup";
import { WEBHOOK_EVENTS } from "./copy";

const POLL_MS = 3000;

function useCountdown(untilIso: string | null): number | null {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!untilIso) return;
    const tick = () => setLeft(Math.max(0, Math.round((new Date(untilIso).getTime() - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [untilIso]);
  return untilIso ? left : null;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function CopyField({ label, value, testId }: { label: string; value: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={id}
          readOnly
          value={value}
          data-testid={testId}
          onFocus={(e) => e.currentTarget.select()}
          className="h-9 min-w-0 flex-1 basis-64 rounded-sm border border-line-input bg-transparent px-3 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-1"
        />
        <Button
          icon={copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            } catch {
              // Clipboard blocked: the field is selected on focus, so the user can copy by hand.
            }
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

function Alert({ children }: { children: string | null }) {
  return children ? (
    <p role="alert" className="flex items-start gap-2 text-sm text-off-track-ink">
      <IconAtRisk size={16} className="mt-px shrink-0" />
      {children}
    </p>
  ) : null;
}

/**
 * Webhook verification for the integration (shared by every project that uses it):
 * start → paste the endpoint into Notion → wait for Notion's verification request → reveal the
 * token once → paste it into Notion → type its last four characters → confirmed. The revealed
 * token lives in this component's state only and is dropped on confirm; it is never shown again.
 */
export function WebhookSetup({ integrationId, endpoint, initial }: { integrationId: string; endpoint: string; initial: WebhookSetupState }) {
  const [state, setState] = useState<WebhookSetupState>(initial);
  const [token, setToken] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [last4, setLast4] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last4Error, setLast4Error] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const left = useCountdown(state.status === "pending" ? state.expiresAt : null);

  const refresh = useCallback(async () => {
    const r = await getWebhookSetup({ integrationId });
    if (r.ok) setState(r.data);
    return r;
  }, [integrationId]);

  // While waiting for Notion, ask every few seconds whether the verification request arrived.
  useEffect(() => {
    if (state.status !== "pending") return;
    const id = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(id);
  }, [state.status, refresh]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch {
      setError("Could not reach Reckon. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    run(async () => {
      const r = await startWebhookSetup({ integrationId });
      if (!r.ok) return setError(r.error.message);
      setToken(null);
      setRevealed(false);
      setLast4("");
      setState({ status: "pending", expiresAt: r.data.expiresAt });
    });

  const cancel = () =>
    run(async () => {
      const r = await cancelWebhookSetup({ integrationId });
      if (!r.ok) return setError(r.error.message);
      setToken(null);
      setConfirmRemove(false);
      setState({ status: "none" });
    });

  const reveal = () =>
    run(async () => {
      const r = await revealWebhookToken({ integrationId });
      if (!r.ok) {
        setError(r.error.message);
        await refresh();
        return;
      }
      setToken(r.data.token);
      setRevealed(true);
    });

  const confirm = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (last4.trim().length !== 4) {
      setLast4Error("Type exactly 4 characters: the end of the token you pasted into Notion.");
      return;
    }
    setLast4Error(null);
    void run(async () => {
      const r = await confirmWebhookToken({ integrationId, last4: last4.trim() });
      if (!r.ok) {
        if (r.error.code === "validation") setLast4Error(r.error.message);
        else setError(r.error.message);
        return;
      }
      setToken(null);
      setLast4("");
      await refresh();
    });
  };

  const expired = state.status === "pending" && left === 0;

  return (
    <div className="flex flex-col gap-4" data-testid="webhook-setup" data-state={state.status}>
      {state.status === "none" || state.status === "expired" || expired ? (
        <>
          <p className="max-w-prose text-sm text-ink-2">
            {state.status === "expired" || expired
              ? "The last setup ran out of time before Notion sent its verification request. Start again."
              : "Optional. With a webhook, changes in Notion show up here within a minute or two. Without one, Reckon checks every ten minutes. You need a public HTTPS address for Reckon."}
          </p>
          <div>
            <Button variant="secondary" onClick={start} disabled={busy}>
              Set up webhook
            </Button>
          </div>
        </>
      ) : null}

      {state.status === "pending" && !expired ? (
        <>
          <ol className="flex max-w-prose list-decimal flex-col gap-3 pl-5 text-sm text-ink-2 marker:text-ink-3">
            <li>In Notion, open your integration, then Webhooks, then Create a subscription.</li>
            <li>
              <div className="flex flex-col gap-2">
                <span>Paste this URL as the endpoint:</span>
                <CopyField label="Webhook endpoint URL" value={endpoint} testId="webhook-endpoint" />
              </div>
            </li>
            <li>Tick these events: {WEBHOOK_EVENTS.join(", ")}.</li>
            <li>Save. Notion sends a verification request to Reckon, and this page picks it up.</li>
          </ol>
          <p className="flex items-start gap-2 text-sm text-ink" aria-live="polite" data-testid="webhook-waiting">
            <span className="animate-breathe inline-block size-4 shrink-0 text-center text-ink-3" aria-hidden>
              ·
            </span>
            <span>
              Waiting for Notion’s verification request. {left !== null ? <span className="num whitespace-nowrap text-ink-3">Expires in {mmss(left)}</span> : null}
            </span>
          </p>
          <div>
            <Button variant="ghost" onClick={cancel} disabled={busy}>
              Cancel setup
            </Button>
          </div>
        </>
      ) : null}

      {state.status === "received" ? (
        <>
          <p className="text-sm text-ink" aria-live="polite">
            <IconCheck size={16} className="mr-1.5 inline align-[-3px]" aria-hidden />
            Notion’s verification request arrived at <span className="num">{formatStamp(state.receivedAt)}</span>.
          </p>
          {!revealed ? (
            <div className="flex flex-col gap-2">
              <p className="max-w-prose text-sm text-ink-2">Reveal the token, copy it into the Verify dialog in Notion, then confirm it here. It is shown once.</p>
              <div>
                <Button variant="primary" icon={<IconEye size={16} />} onClick={reveal} disabled={busy}>
                  Reveal token
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {token ? (
                <div className="flex flex-col gap-1.5">
                  <p className="text-sm font-medium text-ink">Verification token</p>
                  <CopyField label="Verification token" value={token} testId="webhook-token" />
                  <p className="text-sm text-ink-3">Paste it into Notion’s Verify dialog. It disappears from this page when you confirm.</p>
                </div>
              ) : null}
              <form onSubmit={confirm} noValidate className="flex flex-col gap-3">
                <Field label="Last 4 characters of the token" hint="Type them from the token you pasted into Notion. This proves the token came from your Notion subscription." error={last4Error}>
                  {(p) => (
                    <div className="w-32">
                      <Input {...p} name="last4" value={last4} maxLength={4} autoComplete="off" spellCheck={false} onChange={(e) => setLast4(e.target.value)} />
                    </div>
                  )}
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" variant="primary" disabled={busy}>
                    Confirm
                  </Button>
                  <Button variant="ghost" onClick={cancel} disabled={busy}>
                    Cancel setup
                  </Button>
                </div>
              </form>
            </div>
          )}
        </>
      ) : null}

      {state.status === "confirmed" ? (
        <>
          <p className="flex items-start gap-2 text-sm text-ink" data-testid="webhook-confirmed">
            <IconCheck size={16} className="mt-px shrink-0" aria-hidden />
            <span>
              Webhook verified on <span className="num">{formatStamp(state.confirmedAt)}</span>. Notion changes arrive within a minute or two. The token is stored encrypted and is not shown again.
            </span>
          </p>
          {confirmRemove ? (
            <div className="flex flex-col gap-2" role="group" aria-label="Remove the webhook token">
              <p className="text-sm text-ink">Remove the token? Webhook deliveries stop being trusted; Reckon goes back to checking every ten minutes.</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" onClick={cancel} disabled={busy}>
                  Remove token
                </Button>
                <Button variant="ghost" onClick={() => setConfirmRemove(false)} disabled={busy}>
                  Keep it
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={start} disabled={busy}>
                Set up again
              </Button>
              <Button variant="ghost" onClick={() => setConfirmRemove(true)} disabled={busy}>
                Remove token
              </Button>
            </div>
          )}
        </>
      ) : null}

      <Alert>{error}</Alert>
    </div>
  );
}
