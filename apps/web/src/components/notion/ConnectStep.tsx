"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { IconAtRisk, IconLock } from "@/components/ui/icons";
import { Field, Input } from "@/components/ui/Input";
import { connectNotion, startNotionOAuth } from "@/server/actions/notion";
import type { ConnectResult } from "@/server/notion/connect";
import { SetupGuide } from "./SetupGuide";

const NOTION_HOST = /^https?:\/\/([a-z0-9-]+\.)*notion\.(so|site|com)\//i;

/** Cheap checks before asking Notion; the server repeats them. */
function checkUrl(url: string): string | null {
  const v = url.trim();
  if (!v) return "Paste the link to your Notion database.";
  if (/^https?:\/\//i.test(v) && !NOTION_HOST.test(v)) return "That link is not from Notion. It should start with https://www.notion.so/.";
  return null;
}

/**
 * Step 1: the database link and how Reckon signs in (internal token, or OAuth when configured).
 * The token lives in this form only until it is sent; the field is cleared afterwards and the
 * server never returns it.
 */
export function ConnectStep({
  oauthEnabled,
  serverToken,
  initialError,
  onConnected,
}: {
  oauthEnabled: boolean;
  serverToken: boolean;
  initialError: string | null;
  onConnected: (r: ConnectResult) => void;
}) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"token" | "oauth" | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const ue = checkUrl(url);
    const te = !token.trim() && !serverToken ? "Paste the integration token. It starts with ntn_ or secret_." : null;
    setUrlError(ue);
    setTokenError(te);
    if (ue || te) return;
    setBusy("token");
    try {
      const r = await connectNotion({ url: url.trim(), ...(token.trim() ? { token: token.trim() } : {}) });
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      setToken("");
      onConnected(r.data);
    } catch {
      setError("Could not reach Reckon. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function oauth() {
    setError(null);
    const ue = checkUrl(url);
    setUrlError(ue);
    setTokenError(null);
    if (ue) return;
    setBusy("oauth");
    try {
      const r = await startNotionOAuth({ url: url.trim() });
      if (!r.ok) {
        setError(r.error.message);
        setBusy(null);
        return;
      }
      window.location.assign(r.data.authorizeUrl);
    } catch {
      setError("Could not reach Reckon. Check your connection and try again.");
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-x-12 gap-y-8 min-[960px]:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="min-[960px]:col-start-2 min-[960px]:row-start-1 min-[960px]:border-l min-[960px]:border-line min-[960px]:pl-8">
        <SetupGuide oauthEnabled={oauthEnabled} />
      </div>
      <form onSubmit={submit} noValidate className="flex max-w-xl flex-col gap-6 min-[960px]:col-start-1 min-[960px]:row-start-1" aria-labelledby="notion-connect-h">
        <h2 id="notion-connect-h" className="text-md font-medium">
          Connect a database
        </h2>
        <Field
          label="Database link"
          hint="Open the database in Notion, then Share, then Copy link. A link to a page that holds the database also works."
          error={urlError}
        >
          {(p) => (
            <Input
              {...p}
              name="url"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://www.notion.so/…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          )}
        </Field>

        {oauthEnabled ? (
          <div className="flex flex-col gap-3">
            <div>
              <Button variant="primary" onClick={oauth} disabled={busy !== null}>
                {busy === "oauth" ? "Opening Notion…" : "Connect with Notion"}
              </Button>
            </div>
            <p className="text-sm text-ink-3">Notion asks you to sign in and pick the pages to share, then sends you back here.</p>
            <p className="flex items-center gap-3 pt-2 text-sm text-ink-3" aria-hidden>
              <span className="flex-1 border-t border-line" />
              or paste an internal integration token
              <span className="flex-1 border-t border-line" />
            </p>
          </div>
        ) : null}

        <Field
          label="Integration token"
          hint={
            <span className="flex items-start gap-1.5">
              <IconLock size={14} className="mt-0.5 shrink-0" aria-hidden />
              <span>
                Stored encrypted at rest and never shown again, not even to you.
                {serverToken ? " Leave it empty to use the token set on the server." : ""}
              </span>
            </span>
          }
          error={tokenError}
        >
          {(p) => (
            <Input
              {...p}
              name="token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="ntn_…"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          )}
        </Field>

        {error ? (
          <p role="alert" className="flex items-start gap-2 text-sm text-off-track-ink">
            <IconAtRisk size={16} className="mt-px shrink-0" />
            {error}
          </p>
        ) : null}

        <div>
          <Button type="submit" variant={oauthEnabled ? "secondary" : "primary"} disabled={busy !== null}>
            {busy === "token" ? "Checking with Notion…" : "Check and continue"}
          </Button>
        </div>
      </form>
    </div>
  );
}
