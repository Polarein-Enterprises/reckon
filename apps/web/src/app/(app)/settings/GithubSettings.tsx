"use client";

import { startTransition, useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { cx } from "@/components/ui/cx";
import { useToast } from "@/components/ui/Toast";
import { TimeAgo } from "@/components/notion/TimeAgo";
import {
  connectGithub,
  connectMyGithub,
  disconnectGithub,
  disconnectMyGithub,
  getGithubSettings,
  getMyGithub,
  linkGithubRepo,
  listGithubRepos,
  mapGithubIdentity,
  selectGithubRepos,
  type GithubSettings as Settings,
} from "@/server/github/actions";
import type { AvailableRepoDTO, GithubStatusDTO, MyGithubDTO } from "@/server/github/service";
import type { Result } from "@/server/result";
import type { PersonDTO } from "@/server/services/dto";

interface ProjectOption {
  id: string;
  name: string;
}

const NONE = "none";
const NOBODY = "nobody";

async function run<T>(p: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await p();
  } catch {
    return { ok: false, error: { code: "internal", message: "The server didn’t answer. Check your connection and try again." } };
  }
}

function Sub({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

/** The token's scope as values, with a link to GitHub's page that creates it. */
function TokenSteps({ workspace }: { workspace?: boolean }) {
  return (
    <p className="num text-xs text-ink-3">
      Fine-grained, read-only: Contents, Pull requests, Metadata{workspace ? ", owner: organisation" : ", Email addresses"}.{" "}
      <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer noopener" className="text-ink-2 underline decoration-line-input underline-offset-4 hover:text-ink">
        Create on GitHub
      </a>
    </p>
  );
}

function TokenForm({ label, busy, onSubmit }: { label: string; busy: boolean; onSubmit: (token: string) => void }) {
  const id = useId();
  const [token, setToken] = useState("");
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (token.trim()) onSubmit(token.trim());
        setToken("");
      }}
    >
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="github_pat_…"
          className="min-w-0 flex-1 basis-64"
        />
        <Button type="submit" variant="primary" disabled={busy || !token.trim()}>
          {busy ? "Checking…" : "Connect"}
        </Button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- member */

function MyGithub({ projects }: { projects: readonly ProjectOption[] }) {
  const toast = useToast();
  const [me, setMe] = useState<MyGithubDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [linked, setLinked] = useState<GithubStatusDTO["repos"]>([]);

  useEffect(() => {
    startTransition(async () => {
      const r = await run(() => getMyGithub());
      if (r.ok) setMe(r.data);
      else setError(r.error.message);
    });
  }, []);

  const act = (fn: () => Promise<Result<MyGithubDTO>>, done: string) => {
    setBusy(true);
    startTransition(async () => {
      const r = await run(fn);
      setBusy(false);
      if (r.ok) {
        setMe(r.data);
        setError(null);
        toast.show({ message: done });
      } else setError(r.error.message);
    });
  };

  if (!me && !error) return <p className="text-sm text-ink-3">Loading your GitHub connection…</p>;
  return (
    <div className="flex flex-col gap-6">
      <Sub title="Your GitHub account">
        {me?.connected ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-base text-ink">
              Connected as <span className="font-medium">{me.githubLogin}</span>
              <span className="text-ink-2">
                {me.verifiedEmails.length ? `, ${me.verifiedEmails.length === 1 ? "1 verified email" : `${me.verifiedEmails.length} verified emails`}` : ", no emails (commits match by login only)"}
              </span>
            </p>
            <Button variant="secondary" disabled={busy} onClick={() => act(() => disconnectMyGithub(), "GitHub disconnected")}>
              Disconnect
            </Button>
          </div>
        ) : (
          <>
            <TokenSteps />
            <TokenForm label="Fine-grained personal access token" busy={busy} onSubmit={(token) => act(() => connectMyGithub({ token }), "GitHub connected")} />
          </>
        )}
        {me?.status === "error" && me.lastError ? <p className="text-sm text-off-track-ink">GitHub stopped answering for this token: {me.lastError}</p> : null}
        {error ? (
          <p role="alert" className="text-sm text-off-track-ink">
            {error}
          </p>
        ) : null}
      </Sub>
      {me?.connected && projects.length ? <LinkRepo projects={projects} onLinked={setLinked} /> : null}
      {linked.length ? (
        <ul className="flex flex-col border-t border-line text-sm">
          {linked
            .filter((r) => r.projectId)
            .map((r) => (
              <li key={r.fullName} className="flex justify-between gap-3 border-b border-line py-2">
                <span className="text-ink">{r.fullName}</span>
                <span className="text-ink-2">{projects.find((p) => p.id === r.projectId)?.name ?? "A project"}</span>
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}

function LinkRepo({ projects, onLinked }: { projects: readonly ProjectOption[]; onLinked: (repos: GithubStatusDTO["repos"]) => void }) {
  const toast = useToast();
  const id = useId();
  const [repo, setRepo] = useState("");
  const [project, setProject] = useState(projects[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Sub title="Link a repository to a project">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          startTransition(async () => {
            const r = await run(() => linkGithubRepo({ fullName: repo.trim(), projectId: project }));
            setBusy(false);
            if (!r.ok) return setError(r.error.message);
            setError(null);
            setRepo("");
            onLinked(r.data.repos);
            toast.show({ message: `${repo.trim()} linked` });
          });
        }}
      >
        <label htmlFor={id} className="flex min-w-0 flex-1 basis-56 flex-col gap-1.5 text-sm font-medium text-ink">
          Repository
          <Input id={id} value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repository" spellCheck={false} className="font-normal" />
        </label>
        <Select aria-label="Project" value={project} onValueChange={setProject} className="w-auto! min-w-48" options={projects.map((p) => ({ value: p.id, label: p.name }))} />
        <Button type="submit" variant="secondary" disabled={busy || !/^[\w.-]+\/[\w.-]+$/.test(repo.trim())}>
          Link
        </Button>
      </form>
      {error ? (
        <p role="alert" className="text-sm text-off-track-ink">
          {error}
        </p>
      ) : null}
    </Sub>
  );
}

/* ---------------------------------------------------------------- admin */

function WorkspaceGithub({ projects, people }: { projects: readonly ProjectOption[]; people: readonly PersonDTO[] }) {
  const toast = useToast();
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState<AvailableRepoDTO[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());

  const load = useCallback(() => {
    startTransition(async () => {
      const r = await run(() => getGithubSettings());
      if (r.ok) setS(r.data);
      else setError(r.error.message);
    });
  }, []);
  useEffect(load, [load]);

  const withStatus = (fn: () => Promise<Result<GithubStatusDTO>>, done: string) => {
    setBusy(true);
    startTransition(async () => {
      const r = await run(fn);
      setBusy(false);
      if (!r.ok) return setError(r.error.message);
      setError(null);
      setS((x) => (x ? { ...x, status: r.data } : x));
      toast.show({ message: done });
    });
  };

  const chooseRepos = () => {
    startTransition(async () => {
      const r = await run(() => listGithubRepos());
      if (!r.ok) return setError(r.error.message);
      setAvailable(r.data);
      setChosen(new Set(r.data.filter((x) => x.selected).map((x) => x.fullName)));
    });
  };

  if (!s && !error) return <p className="text-sm text-ink-3">Loading the workspace connection…</p>;
  if (!s) return <p className="text-sm text-off-track-ink">{error}</p>;
  const { status, identities, members } = s;
  const unmatched = identities.filter((i) => !i.personId && !i.mappedByAdmin);
  const mapped = identities.filter((i) => i.personId);
  const personOptions = [{ value: NONE, label: "Choose a person" }, ...people.map((p) => ({ value: p.id, label: p.displayName })), { value: NOBODY, label: "Not in this workspace" }];

  return (
    <div className="flex flex-col gap-8">
      <Sub title="Workspace token">
        {status.connected ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-base text-ink">
              Connected as <span className="font-medium">{status.accountLogin}</span>
              {status.lastPolledAt ? (
                <span className="text-ink-2">
                  . Last read <TimeAgo iso={status.lastPolledAt} />
                </span>
              ) : (
                <span className="text-ink-2">. Not read yet</span>
              )}
            </p>
            <Button variant="secondary" disabled={busy} onClick={() => withStatus(() => disconnectGithub(), "Workspace token removed")}>
              Disconnect
            </Button>
          </div>
        ) : (
          <>
            <TokenSteps workspace />
            <TokenForm label="Workspace fine-grained token" busy={busy} onSubmit={(token) => withStatus(() => connectGithub({ token }), "Workspace token connected")} />
          </>
        )}
        {status.status === "error" && status.lastError ? <p className="text-sm text-off-track-ink">GitHub stopped answering: {status.lastError}</p> : null}
      </Sub>

      {status.connected ? (
        <Sub title="Repositories">
          {available ? (
            <div className="flex flex-col gap-3">
              <ul className="flex max-h-72 flex-col overflow-auto border-t border-line">
                {available.map((r) => (
                  <li key={r.fullName} className="border-b border-line">
                    <label className="flex h-10 items-center gap-3 text-base text-ink">
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--ink)]"
                        checked={chosen.has(r.fullName)}
                        onChange={(e) =>
                          setChosen((c) => {
                            const n = new Set(c);
                            if (e.target.checked) n.add(r.fullName);
                            else n.delete(r.fullName);
                            return n;
                          })
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">{r.fullName}</span>
                      {r.private ? <span className="text-sm text-ink-3">Private</span> : null}
                    </label>
                  </li>
                ))}
              </ul>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setAvailable(null)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    withStatus(async () => {
                      const r = await selectGithubRepos({ fullNames: [...chosen] });
                      if (r.ok) setAvailable(null);
                      return r;
                    }, "Repository choice saved")
                  }
                >
                  Save {chosen.size} {chosen.size === 1 ? "repository" : "repositories"}
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button variant="secondary" onClick={chooseRepos}>
                Choose repositories
              </Button>
            </div>
          )}
          {status.repos.length ? (
            <ul className="flex flex-col border-t border-line">
              {status.repos.map((r) => (
                <li key={r.fullName} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line py-2.5">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-base text-ink">{r.fullName}</span>
                    <span className={cx("text-sm", r.lastError ? "text-off-track-ink" : "text-ink-3")}>
                      {r.lastError ?? (r.lastPolledAt ? <>Read <TimeAgo iso={r.lastPolledAt} /></> : "Not read yet")}
                      {r.viaMemberToken ? " · read with a member’s token" : null}
                    </span>
                  </span>
                  <Select
                    size="sm"
                    aria-label={`Project for ${r.fullName}`}
                    value={r.projectId ?? NONE}
                    onValueChange={(v) => withStatus(() => linkGithubRepo({ fullName: r.fullName, projectId: v === NONE ? null : v }), v === NONE ? `${r.fullName} unlinked` : `${r.fullName} linked`)}
                    className="w-auto! min-w-48"
                    options={[{ value: NONE, label: "No project" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-3">No repositories chosen yet.</p>
          )}
        </Sub>
      ) : null}

      <Sub title="Commit authors">
        {unmatched.length ? (
          <>
            <ul className="flex flex-col border-t border-line">
              {unmatched.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line py-2.5">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-base text-ink">{i.displayName ?? i.value}</span>
                    <span className="truncate text-sm text-ink-3">
                      {i.kind === "login" ? "GitHub login" : "Email"} {i.value}, seen <TimeAgo iso={i.lastSeenAt} />
                    </span>
                  </span>
                  <Select
                    size="sm"
                    aria-label={`Who is ${i.value}`}
                    value={NONE}
                    onValueChange={(v) => {
                      if (v === NONE) return;
                      startTransition(async () => {
                        const r = await run(() => mapGithubIdentity({ identityId: i.id, personId: v === NOBODY ? null : v }));
                        if (!r.ok) return setError(r.error.message);
                        setS((x) => (x ? { ...x, identities: r.data } : x));
                        toast.show({ message: v === NOBODY ? `${i.value} marked as not in this workspace` : `${i.value} matched` });
                      });
                    }}
                    className="w-auto! min-w-48"
                    options={personOptions}
                  />
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-sm text-ink-3">All authors matched</p>
        )}
        {mapped.length ? <p className="text-sm text-ink-3">{mapped.length === 1 ? "1 author is matched." : `${mapped.length} authors are matched.`}</p> : null}
        {members.length ? (
          <p className="text-sm text-ink-2">
            Members connected: {members.map((m) => m.githubLogin).join(", ")}.
          </p>
        ) : null}
      </Sub>
      {error ? (
        <p role="alert" className="text-sm text-off-track-ink">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Settings → GitHub. Every member connects their own account; admins also manage the workspace token, repos and authors. */
export function GithubSettings({ projects, people, isAdmin }: { projects: readonly ProjectOption[]; people: readonly PersonDTO[]; isAdmin: boolean }) {
  return (
    <section id="github" data-settings="GitHub" aria-labelledby="github-settings" className="flex flex-col gap-6">
      <h2 id="github-settings" className="text-md font-semibold text-ink">
        GitHub
      </h2>
      <MyGithub projects={projects} />
      {isAdmin ? (
        <div className="flex flex-col gap-6 border-t border-line pt-5">
          <WorkspaceGithub projects={projects} people={people} />
        </div>
      ) : null}
    </section>
  );
}
