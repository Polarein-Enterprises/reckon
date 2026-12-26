/**
 * What a member may not see: other people. A column of tasks can hold people under any name ("Team", "Epic", "Owner
 * notes"), by itself or because somebody picked it by hand, and every count beside such a label is a number about
 * someone. So for a member the labels themselves are checked, not only the column that was read as the assignee.
 */
import { fold, nameFit } from "./names";
import type { ProjectView } from "./project";
import type { Reading } from "./recognise";
import type { Field, Recognition, SheetInput } from "./types";

/** Columns that name a person whose job is not the task itself. */
const OTHER_ROLE = /(^| )(reviewer|approver|creator|reporter|requester|requested by|created by|approved by|reviewed by|contact|collaborator|follower|watcher|tester|manager)( |$)/;
const HIDDEN = "Someone";

export class PeopleGuard {
  private readonly on: boolean;
  /** Nobody in this table: not even a name inside a sentence stays. */
  private readonly visitor: boolean;
  private readonly ids = new Set<string>();
  /** The words of each known name, folded. */
  private readonly names = new Map<string, string[]>();
  private readonly byWord = new Map<string, string[][]>();
  private readonly inText: RegExp | null = null;
  private readonly columnOf: (f: Field) => { id: string; kind: string; folded: string } | null;

  constructor(input: SheetInput, reading: Reading, v: ProjectView) {
    this.on = input.viewer.role !== "lead";
    const me = input.viewer.personId ?? null;
    const known = me !== null && ((input.people ?? []).some((p) => p.id === me) || v.people.has(me));
    this.visitor = !known;
    this.columnOf = (f) => {
      const c = reading.columns.get(reading.recognition.fields.find((m) => m.field === f)?.columnId ?? "");
      return c ? { id: c.id, kind: c.col.kind, folded: c.folded } : null;
    };
    if (!this.on) return;

    const raw = new Set<string>();
    const add = (id: string, name: string) => {
      if (id === me) return;
      this.ids.add(id);
      const f = fold(name);
      if (f === "") return;
      raw.add(name.trim());
      const words = f.split(" ");
      if (this.names.has(f)) return;
      this.names.set(f, words);
      for (const w of words) this.byWord.set(w, [...(this.byWord.get(w) ?? []), words]);
    };
    for (const p of input.people ?? []) add(p.id, String(p.name ?? ""));
    for (const [id, name] of v.people) add(id, name === "Unnamed person" ? "" : name);
    // Every column of people counts, also one that was not read as the assignee.
    for (const c of reading.columns.values()) if (c.col.kind === "person") for (const o of c.options.values()) add(o.id, String(o.name ?? ""));

    // Inside a sentence: whole names for every member, single names too for a visitor.
    const inside = [...raw].filter((n) => n.length >= 3 && n.length <= 80 && (this.visitor || /\s/.test(n)));
    if (this.visitor) for (const n of raw) if (/\s/.test(n)) inside.push(...n.split(/\s+/).filter((w) => w.length >= 3));
    const list = [...new Set(inside)].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (list.length > 0) this.inText = new RegExp(`(?<![\\p{L}\\p{N}])(?:${list.join("|")})(?![\\p{L}\\p{N}])`, "gu");
  }

  /** A label that is somebody: a full name, a part of one ("Asha" of "Asha Rao"), or one with something added. */
  private isPerson(label: string): boolean {
    const f = fold(label);
    if (f === "") return false;
    if (this.names.has(f)) return true;
    const words = f.split(" ");
    const has = (outer: readonly string[], inner: readonly string[]) => inner.every((w) => outer.includes(w));
    return words.some((w) => (this.byWord.get(w) ?? []).some((name) => has(name, words) || has(words, name)));
  }

  /** True when the labels of this field are people, by the column or by any one of the labels. */
  hides(field: Field, labels: readonly { id: string; name: string }[]): boolean {
    if (!this.on) return false;
    const c = this.columnOf(field);
    if (!c) return false;
    if (c.kind === "person" || c.id === this.columnOf("assignee")?.id) return true;
    if (nameFit("assignee", c.folded) >= 0.8 || OTHER_ROLE.test(c.folded)) return true;
    return labels.some((l) => this.ids.has(l.id) || this.isPerson(l.name));
  }

  /** A title or a reason: hidden when it is only a name, and without the names inside it. */
  clean(text: string): string {
    if (!this.on) return text;
    if (this.names.has(fold(text))) return HIDDEN;
    return this.inText ? text.replace(this.inText, HIDDEN) : text;
  }

  /** The choices of a status column that holds people are not passed on. */
  recognition(r: Recognition): Recognition {
    if (!this.on || !this.hides("status", r.statuses.map((s) => ({ id: s.optionId, name: s.name })))) return r;
    return { ...r, statuses: [] };
  }
}
