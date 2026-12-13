"use client";

import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Chip";
import { Dialog } from "@/components/ui/Dialog";
import { IconCheck, IconCopy, IconLink, IconShare } from "@/components/ui/icons";
import { Field, Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { createShareLink, inviteToProject, removeProjectMember, revokeShareLink } from "@/server/actions/sharing";
import type { PendingInviteDTO, ProjectMemberDTO, ShareLinkDTO } from "@/server/services/sharing";
import { shortDate } from "./format";

export interface ShareDialogProps {
  projectId: string;
  projectName?: string;
  links: ShareLinkDTO[];
  members: ProjectMemberDTO[];
  invites: PendingInviteDTO[];
  /** Element that opens the dialog. Defaults to a "Share" button. */
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const dayLabel = (iso: string) => shortDate(iso, new Date().toISOString());

function CheckRow({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <span className="relative mt-0.5 inline-flex size-4 shrink-0">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={hint ? `${id}-h` : undefined}
          className="peer size-4 cursor-pointer appearance-none rounded-xs border border-line-input bg-transparent checked:border-ink hover:border-ink-3 focus-visible:outline-2 focus-visible:outline-offset-2"
        />
        <IconCheck size={12} strokeWidth={2.2} className="pointer-events-none absolute inset-0 m-auto text-ink opacity-0 peer-checked:opacity-100" />
      </span>
      <label htmlFor={id} className="flex cursor-pointer flex-col text-base text-ink">
        {label}
        {hint ? <span id={`${id}-h`} className="text-sm text-ink-3">{hint}</span> : null}
      </label>
    </div>
  );
}

function linkState(l: ShareLinkDTO): "revoked" | "expired" | "active" {
  if (l.revokedAt) return "revoked";
  if (l.expiresAt && new Date(l.expiresAt).getTime() <= Date.now()) return "expired";
  return "active";
}

function Err({ children }: { children: ReactNode }) {
  return children ? <p role="alert" className="text-sm text-off-track-ink">{children}</p> : null;
}

/**
 * Share management for one project: public links (with options, shown once on creation, revoked
 * with a confirmation) and people (invite by email, list, remove). Data comes in as props from the
 * server (listShareLinks, listProjectMembers, listPendingInvites) and is kept in sync from the
 * action results, so it never needs a second fetch.
 */
export function ShareDialog({ projectId, projectName, links: l0, members: m0, invites: i0, trigger, open, onOpenChange }: ShareDialogProps) {
  const [links, setLinks] = useState(l0);
  const [members, setMembers] = useState(m0);
  const [invites, setInvites] = useState(i0);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger ?? <Button icon={<IconShare size={16} />}>Share</Button>}
      title={projectName ? `Share ${projectName}` : "Share project"}
    >
      <div className="flex flex-col gap-8">
        <LinksSection projectId={projectId} links={links} setLinks={setLinks} />
        <PeopleSection projectId={projectId} members={members} setMembers={setMembers} invites={invites} setInvites={setInvites} />
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ links */

function LinksSection({ projectId, links, setLinks }: { projectId: string; links: ShareLinkDTO[]; setLinks: (f: (p: ShareLinkDTO[]) => ShareLinkDTO[]) => void }) {
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ url: string } | null>(null);
  const active = links.filter((l) => linkState(l) === "active");
  const gone = links.filter((l) => linkState(l) !== "active");

  return (
    <section aria-labelledby="share-links-h" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h3 id="share-links-h" className="text-md font-medium text-ink">Links</h3>
        {!creating ? <Button size="sm" icon={<IconLink size={14} />} onClick={() => { setCreating(true); setCreated(null); }}>New link</Button> : null}
      </div>

      {created ? <CreatedLink url={created.url} onDone={() => setCreated(null)} /> : null}
      {creating ? (
        <CreateForm
          projectId={projectId}
          onCancel={() => setCreating(false)}
          onCreated={(link, url) => {
            setLinks((p) => [link, ...p]);
            setCreated({ url });
            setCreating(false);
          }}
        />
      ) : null}

      {active.length === 0 && !creating && !created ? <p className="text-base text-ink-2">No links yet</p> : null}
      <ul className="m-0 list-none p-0">
        {active.map((l) => <LinkRow key={l.id} link={l} onRevoked={(r) => setLinks((p) => p.map((x) => (x.id === r.id ? r : x)))} />)}
        {gone.map((l) => <LinkRow key={l.id} link={l} />)}
      </ul>
    </section>
  );
}

function CreatedLink({ url, onDone }: { url: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return (
    <div className="flex flex-col gap-2 border-l border-ink pl-3" role="status" data-testid="created-link">
      <p className="text-base font-medium text-ink">Copy this link now. We only show it once.</p>
      <div className="flex gap-2">
        <Input readOnly value={url} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 font-mono text-sm" />
        <Button variant="primary" icon={copied ? <IconCheck size={16} /> : <IconCopy size={16} />} onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
      </div>
      {failed ? <p className="text-sm text-off-track-ink">Couldn’t copy automatically. Select the link above and copy it by hand.</p> : null}
      <div><Button size="sm" variant="ghost" onClick={onDone}>I’ve copied it</Button></div>
    </div>
  );
}

function CreateForm({ projectId, onCancel, onCreated }: { projectId: string; onCancel: () => void; onCreated: (l: ShareLinkDTO, url: string) => void }) {
  const [label, setLabel] = useState("");
  const [hideNames, setHideNames] = useState(false);
  const [hideTaskDetails, setHideTaskDetails] = useState(false);
  const [dialOnly, setDialOnly] = useState(false);
  const [password, setPassword] = useState("");
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [today] = useState(() => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    const res = await createShareLink({
      projectId,
      label: label.trim() || null,
      hideNames,
      hideTaskDetails,
      dialAndMilestonesOnly: dialOnly,
      password: password || null,
      // The link works through the end of the chosen day.
      expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error.message);
      setFields(res.error.fields ?? {});
      return;
    }
    onCreated(res.data.link, res.data.url);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 border-t border-line pt-4">
      <Field label="Name (optional)" hint="Only you see this. For example, the client it is for.">
        {(p) => <Input {...p} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} />}
      </Field>
      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-2 text-sm font-medium text-ink">What visitors see</legend>
        <CheckRow checked={hideNames} onChange={setHideNames} label="Hide names" hint="People show as Contributor 1, 2 and so on." />
        <CheckRow checked={hideTaskDetails} onChange={setHideTaskDetails} label="Hide task details" hint="Task titles are removed. Status counts stay." />
        <CheckRow checked={dialOnly} onChange={setDialOnly} label="Dial and milestones only" hint="No chart and no task list." />
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Password (optional)" error={fields.password} hint="At least 8 characters. Share it separately.">
          {(p) => <Input {...p} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <Field label="Expires after (optional)" error={fields.expiresAt}>
          {(p) => <Input {...p} type="date" min={today} value={expires} onChange={(e) => setExpires(e.target.value)} />}
        </Field>
      </div>
      <Err>{error && Object.keys(fields).length === 0 ? error : null}</Err>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy}>{busy ? "Creating" : "Create link"}</Button>
      </div>
    </form>
  );
}

function LinkRow({ link: l, onRevoked }: { link: ShareLinkDTO; onRevoked?: (l: ShareLinkDTO) => void }) {
  const state = linkState(l);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function revoke() {
    setBusy(true);
    setError(null);
    const res = await revokeShareLink({ shareLinkId: l.id });
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    setConfirm(false);
    onRevoked?.(res.data);
  }

  const chips: string[] = [];
  if (l.hideNames) chips.push("Names hidden");
  if (l.hideTaskDetails) chips.push("Task details hidden");
  if (l.dialAndMilestonesOnly) chips.push("Dial and milestones only");
  if (l.hasPassword) chips.push("Password");
  if (chips.length === 0) chips.push("Everything shown");

  return (
    <li className="flex flex-col gap-2 border-t border-line py-3 first:border-t-0" data-state={state}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={state === "active" ? "truncate text-base text-ink" : "truncate text-base text-ink-3"}>{l.label || `Link from ${dayLabel(l.createdAt)}`}</p>
          <p className="text-sm text-ink-3">
            Created {dayLabel(l.createdAt)} · {l.viewCount} {l.viewCount === 1 ? "view" : "views"}
            {l.lastViewedAt ? `, last ${dayLabel(l.lastViewedAt)}` : ""}
            {state === "active" && l.expiresAt ? ` · Expires ${dayLabel(l.expiresAt)}` : ""}
            {state === "expired" ? ` · Expired ${dayLabel(l.expiresAt as string)}` : ""}
            {state === "revoked" ? ` · Revoked ${dayLabel(l.revokedAt as string)}` : ""}
          </p>
        </div>
        {state === "active" && !confirm ? <Button size="sm" variant="secondary" onClick={() => setConfirm(true)} aria-label={`Revoke ${l.label || "link"}`}>Revoke</Button> : null}
      </div>
      <div className="flex flex-wrap gap-1.5">{chips.map((c) => <Chip key={c}>{c}</Chip>)}</div>
      {confirm ? (
        <div className="flex flex-col gap-2 border-l border-danger pl-3" role="group" aria-label="Confirm revoking">
          <p className="text-base text-ink">Revoke this link? Anyone using it loses access straight away. This can’t be undone; you would create a new link.</p>
          <div className="flex gap-2">
            <Button size="sm" variant="danger" onClick={revoke} disabled={busy}>{busy ? "Revoking" : "Revoke link"}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>Keep link</Button>
          </div>
        </div>
      ) : null}
      <Err>{error}</Err>
    </li>
  );
}

/* ----------------------------------------------------------------- people */

function PeopleSection({
  projectId,
  members,
  setMembers,
  invites,
  setInvites,
}: {
  projectId: string;
  members: ProjectMemberDTO[];
  setMembers: (f: (p: ProjectMemberDTO[]) => ProjectMemberDTO[]) => void;
  invites: PendingInviteDTO[];
  setInvites: (f: (p: PendingInviteDTO[]) => PendingInviteDTO[]) => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"viewer" | "editor">("viewer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSent(null);
    const res = await inviteToProject({ projectId, email, role });
    setBusy(false);
    if (!res.ok) return setError(res.error.fields?.email ?? res.error.message);
    const d = res.data;
    setInvites((p) => [...p.filter((x) => x.email !== d.email), { id: d.invitationId, email: d.email, role: d.role, expiresAt: d.expiresAt }]);
    setSent(d.email);
    setEmail("");
  }

  return (
    <section aria-labelledby="share-people-h" className="flex flex-col gap-3">
      <h3 id="share-people-h" className="text-md font-medium text-ink">People</h3>
      <form onSubmit={invite} className="flex flex-col gap-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="Invite by email" className="flex-1">
            {(p) => <Input {...p} type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" />}
          </Field>
          <Select
            aria-label="Role"
            value={role}
            onValueChange={(v) => setRole(v as "viewer" | "editor")}
            options={[
              { value: "viewer", label: "Can view" },
              { value: "editor", label: "Can edit" },
            ]}
            className="sm:w-32"
          />
          <Button type="submit" variant="primary" disabled={busy || !email}>{busy ? "Sending" : "Invite"}</Button>
        </div>
        <Err>{error}</Err>
        {sent ? <p role="status" className="text-sm text-ink-2">Invitation sent to {sent}. The link works for 7 days.</p> : null}
      </form>
      <ul className="m-0 list-none p-0">
        {members.map((m) => <MemberRow key={m.userId} projectId={projectId} m={m} onRemoved={() => setMembers((p) => p.filter((x) => x.userId !== m.userId))} />)}
        {invites.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-3 border-t border-line py-2.5 first:border-t-0">
            <div className="min-w-0">
              <p className="truncate text-base text-ink-2">{i.email}</p>
              <p className="text-sm text-ink-3">Invited as {i.role === "editor" ? "editor" : "viewer"} · Waiting, expires {dayLabel(i.expiresAt)}</p>
            </div>
          </li>
        ))}
      </ul>
      {members.length === 0 && invites.length === 0 ? <p className="text-base text-ink-2">No one invited</p> : null}
    </section>
  );
}

function MemberRow({ projectId, m, onRemoved }: { projectId: string; m: ProjectMemberDTO; onRemoved: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    setBusy(true);
    const res = await removeProjectMember({ projectId, userId: m.userId });
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    onRemoved();
  }
  return (
    <li className="flex flex-col gap-2 border-t border-line py-2.5 first:border-t-0">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-base text-ink">{m.name}</p>
          <p className="truncate text-sm text-ink-3">{m.email} · {m.role === "editor" ? "Can edit" : "Can view"}</p>
        </div>
        {!confirm ? <Button size="sm" variant="secondary" onClick={() => setConfirm(true)} aria-label={`Remove ${m.name}`}>Remove</Button> : null}
      </div>
      {confirm ? (
        <div className="flex flex-col gap-2 border-l border-danger pl-3" role="group" aria-label="Confirm removing">
          <p className="text-base text-ink">Remove {m.name} from this project? They stay in the workspace but lose access to it.</p>
          <div className="flex gap-2">
            <Button size="sm" variant="danger" onClick={remove} disabled={busy}>{busy ? "Removing" : "Remove"}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>Cancel</Button>
          </div>
        </div>
      ) : null}
      <Err>{error}</Err>
    </li>
  );
}
