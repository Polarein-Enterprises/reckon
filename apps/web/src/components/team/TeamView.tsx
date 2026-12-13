"use client";

import Link from "next/link";
import { useState, type CSSProperties } from "react";
import { dayLabel } from "@/components/score/format";
import { Chip } from "@/components/ui/Chip";
import { HowCalculated } from "@/components/ui/Popover";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { removeProjectMember, setProjectLead, setProjectMember, setProjectOwner } from "@/server/actions/assignments";
import type { Relation, TeamPersonDTO, TeamProjectDTO, TeamProjectLoadDTO, TeamViewDTO } from "@/server/services/assignments";

const NONE = "__none";
const RELATION_LABEL: Record<Relation, string> = { owner: "Owner", lead: "Lead", member: "On project", assigned: "Has tasks" };
const ROLE_LABEL: Record<string, string> = { founder: "Founder", admin: "Admin", team_lead: "Team lead", member: "Member", viewer: "Viewer", guest: "Guest" };

/** One project's load in a few words, for the explanation list. */
function shortLoad(x: TeamProjectLoadDTO): string {
  const l = x.load;
  if (l.days === null) return "No recent completions";
  if (l.display === 0) return "Under 1 working day";
  return `${l.display} working ${l.display === 1 ? "day" : "days"}`;
}

/** The workspace load as a short value ("13 days"); the full sentence is the cell's tooltip. */
function shortWorkspaceLoad(w: TeamPersonDTO["load"]): string {
  if (w.projectsWithOpenWork === 0) return "–";
  if (w.display === null) return "No pace yet";
  if (w.display === 0) return "Under 1 day";
  return `${w.display} ${w.display === 1 ? "day" : "days"}`;
}

/** MATH_SPEC 17 workspace load for one person, with "How is this calculated?". */
function WorkspaceLoad({ person, asOf }: { person: TeamPersonDTO; asOf: string | null }) {
  const w = person.load;
  const open = person.projects.filter((x) => x.openItems > 0);
  return (
    <p className="num flex flex-wrap items-center gap-x-1 text-ink" data-testid="team-person-load" title={w.text}>
      <span>{shortWorkspaceLoad(w)}</span>
      {w.projectsWithOpenWork > 0 ? (
        <HowCalculated
          title="Load across projects"
          formula="The largest of the per-project loads. A project's load is the open points assigned to this person divided by the points they finished per working day there over the last 30 working days."
          steps={open.map((x) => ({
            label: x.projectId === w.bindingProjectId ? `${x.projectName} (sets the number)` : x.projectName,
            value: shortLoad(x),
          }))}
          method="Not added up: each project's pace was measured while the person also worked on the others, so the projects run side by side. Points are never compared across projects"
          asOf={asOf ? dayLabel(asOf, true) : undefined}
          footnote={
            w.unpacedProjects > 0
              ? `${w.unpacedProjects === 1 ? "One project has" : `${w.unpacedProjects} projects have`} open work but no completions in the last 30 working days, so there is no pace to measure it by. ${w.unpacedProjects === 1 ? "It is" : "They are"} named here and left out of the number.`
              : undefined
          }
        />
      ) : null}
    </p>
  );
}

function PeopleList({ people, asOf }: { people: TeamPersonDTO[]; asOf: string | null }) {
  if (people.length === 0) return <p className="text-sm text-ink-3">No people yet</p>;
  return (
    <div className="flex flex-col">
      <div aria-hidden className="sticky top-(--sticky-top) z-10 hidden h-8 grid-cols-[minmax(0,1.2fr)_8rem_5rem_9rem_minmax(0,2.4fr)] items-center gap-x-4 border-b border-line bg-canvas text-xs text-ink-3 min-[900px]:grid">
        <span>Person</span>
        <span>Role</span>
        <span className="text-right">Open</span>
        <span>Load</span>
        <span>Projects</span>
      </div>
      <ul className="flex flex-col" aria-label="People">
        {people.map((p, i) => (
          <li
            key={p.personId}
            className="enter grid grid-cols-1 items-start gap-x-4 gap-y-1 border-b border-line py-2.5 text-sm pointer-coarse:max-[899px]:[&>ul]:mt-2 min-[900px]:grid-cols-[minmax(0,1.2fr)_8rem_5rem_9rem_minmax(0,2.4fr)]"
            style={{ "--i": i } as CSSProperties}
            data-testid="team-person"
          >
            <span className="truncate font-medium text-ink" title={p.displayName}>
              {p.displayName}
            </span>
            <span className="text-ink-2">{p.userId ? (p.role ? ROLE_LABEL[p.role] : "Member") : "No account"}</span>
            <span className="num text-ink min-[900px]:text-right">
              {p.openItems}
              <span className="text-ink-3 min-[900px]:hidden"> open</span>
            </span>
            <WorkspaceLoad person={p} asOf={asOf} />
            {p.projects.length === 0 ? (
              <span className="text-ink-3">–</span>
            ) : (
              <ul className="flex flex-col gap-0.5 pointer-coarse:gap-0">
                {p.projects.map((x) => (
                  <li key={x.projectId} className="flex min-w-0 items-baseline justify-between gap-3">
                    <Link href={`/projects/${x.projectId}`} className="truncate text-ink-2 hover:text-ink hover:underline hover:underline-offset-4 pointer-coarse:leading-11" title={`${x.projectName}: ${x.relations.map((r) => RELATION_LABEL[r]).join(", ")}`}>
                      {x.projectName}
                    </Link>
                    <span className="num shrink-0 text-xs text-ink-3" title={x.loadText}>
                      {x.openItems > 0 ? `${x.openItems} open, ${x.openPoints} pts${x.overdue > 0 ? `, ${x.overdue} late` : ""}` : "–"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ProjectRow({ project, users, onChange }: { project: TeamProjectDTO; users: TeamViewDTO["users"]; onChange: (p: TeamProjectDTO) => void }) {
  const toast = useToast();
  const name = (id: string) => users.find((u) => u.userId === id)?.name ?? "Someone";
  const options = [{ value: NONE, label: "Nobody" }, ...users.map((u) => ({ value: u.userId, label: u.name }))];
  const addable = users.filter((u) => !project.members.some((m) => m.userId === u.userId));

  async function owner(v: string) {
    const userId = v === NONE ? null : v;
    const before = project;
    onChange({ ...project, ownerUserId: userId });
    const r = await setProjectOwner({ projectId: project.id, userId });
    if (!r.ok) {
      onChange(before);
      toast.show({ message: r.error.message, tone: "error" });
      return;
    }
    toast.show({ message: userId ? `${name(userId)} now owns ${project.name}` : `${project.name} has no owner` });
  }
  async function lead(v: string) {
    const userId = v === NONE ? null : v;
    const before = project;
    const members = userId && !project.members.some((m) => m.userId === userId && m.role === "editor")
      ? [...project.members.filter((m) => m.userId !== userId), { userId, role: "editor" as const }]
      : project.members;
    onChange({ ...project, leadUserId: userId, members });
    const r = await setProjectLead({ projectId: project.id, userId });
    if (!r.ok) {
      onChange(before);
      toast.show({ message: r.error.message, tone: "error" });
      return;
    }
    toast.show({ message: userId ? `${name(userId)} now leads ${project.name}` : `${project.name} has no lead` });
  }
  async function add(userId: string) {
    const before = project;
    onChange({ ...project, members: [...project.members, { userId, role: "editor" }] });
    const r = await setProjectMember({ projectId: project.id, userId, role: "editor" });
    if (!r.ok) {
      onChange(before);
      toast.show({ message: r.error.message, tone: "error" });
      return;
    }
    toast.show({ message: `${name(userId)} added to ${project.name}` });
  }
  async function remove(userId: string) {
    const before = project;
    onChange({ ...project, members: project.members.filter((m) => m.userId !== userId) });
    const r = await removeProjectMember({ projectId: project.id, userId });
    if (!r.ok) {
      onChange(before);
      toast.show({ message: r.error.message, tone: "error" });
      return;
    }
    toast.show({ message: `${name(userId)} removed from ${project.name}` });
  }

  return (
    <li className="grid grid-cols-1 items-center gap-x-4 gap-y-2 border-b border-line py-2.5 min-[900px]:grid-cols-[minmax(0,1.2fr)_10rem_10rem_minmax(0,2fr)]" data-testid="team-project">
      <Link href={`/projects/${project.id}`} className="truncate text-sm font-medium text-ink hover:underline hover:decoration-line-strong hover:underline-offset-4 pointer-coarse:leading-11" title={project.name}>
        {project.name}
      </Link>
      {/* Below 900 px the column header is gone, so each select carries its own label. */}
      <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-center min-[900px]:block">
        <span aria-hidden className="text-sm text-ink-3 min-[900px]:hidden">Owner</span>
        <Select size="sm" aria-label={`Owner of ${project.name}`} value={project.ownerUserId ?? NONE} onValueChange={(v) => void owner(v)} options={options} />
      </div>
      <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-center min-[900px]:block">
        <span aria-hidden className="text-sm text-ink-3 min-[900px]:hidden">Lead</span>
        <Select size="sm" aria-label={`Lead of ${project.name}`} value={project.leadUserId ?? NONE} onValueChange={(v) => void lead(v)} options={options} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {project.members.map((m) => (
          <Chip key={m.userId} onRemove={() => void remove(m.userId)} removeLabel={`Remove ${name(m.userId)} from ${project.name}`}>
            {name(m.userId)}
            {m.role === "viewer" ? <span className="text-ink-3"> (view only)</span> : null}
          </Chip>
        ))}
        {addable.length > 0 ? (
          <div className="w-36">
            <Select
              aria-label={`Add a person to ${project.name}`}
              placeholder="Add a person"
              value=""
              onValueChange={(v) => void add(v)}
              options={addable.map((u) => ({ value: u.userId, label: u.name }))}
              size="sm"
              className="w-36"
            />
          </div>
        ) : null}
      </div>
    </li>
  );
}

export function TeamView({ view }: { view: TeamViewDTO }) {
  const [projects, setProjects] = useState(view.projects);
  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="team-people" className="flex flex-col gap-3">
        <h2 id="team-people" className="text-md font-semibold text-ink">
          People
        </h2>
        <PeopleList people={view.people} asOf={view.asOf} />
      </section>
      <section aria-labelledby="team-projects" className="flex flex-col gap-3">
        <h2 id="team-projects" className="text-md font-semibold text-ink">
          Assign projects
        </h2>
        <div aria-hidden className="hidden h-8 grid-cols-[minmax(0,1.2fr)_10rem_10rem_minmax(0,2fr)] items-center gap-x-4 border-b border-line text-xs text-ink-3 min-[900px]:grid">
          <span>Project</span>
          <span>Owner</span>
          <span>Lead</span>
          <span>People</span>
        </div>
        {projects.length === 0 ? (
          <p className="text-sm text-ink-3">No active projects</p>
        ) : (
          <ul className="flex flex-col" aria-label="Projects">
            {projects.map((p) => (
              <ProjectRow key={p.id} project={p} users={view.users} onChange={(np) => setProjects((l) => l.map((x) => (x.id === np.id ? np : x)))} />
            ))}
          </ul>
        )}
        {view.projectsOmitted > 0 ? <p className="num text-xs text-ink-3">Load from the first {projects.length - view.projectsOmitted} projects; {view.projectsOmitted} not included</p> : null}
      </section>
    </div>
  );
}
