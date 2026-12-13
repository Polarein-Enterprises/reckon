/**
 * Mentions in the composer. The textarea shows plain "@Name"; on send, each picked person still named in the text
 * becomes the server's token `@[Name](person:<uuid>)` and is also sent in `mentionIds` (the server validates both).
 */
export interface MentionPerson {
  id: string;
  displayName: string;
}

/** The "@que" being typed just before the caret, or null. Names have spaces, so the query may too. `start` is the "@". */
export function mentionQuery(text: string, caret: number): { query: string; start: number } | null {
  const m = /(^|\s)@([^\n@]{0,30})$/.exec(text.slice(0, caret));
  if (!m) return null;
  return { query: m[2], start: caret - m[2].length - 1 };
}

/** Replaces the "@que" before the caret with "@Name ". Returns the new text and caret. */
export function insertMention(text: string, caret: number, name: string): { text: string; caret: number } {
  const q = mentionQuery(text, caret);
  const start = q ? q.start : caret;
  const ins = `@${name} `;
  return { text: text.slice(0, start) + ins + text.slice(caret), caret: start + ins.length };
}

/** Turns "@Name" of picked people into tokens; people no longer named are dropped. */
export function encodeMentions(text: string, picked: readonly MentionPerson[]): { body: string; mentionIds: string[] } {
  const present = [...new Map(picked.map((p) => [p.id, p])).values()]
    .filter((p) => text.includes(`@${p.displayName}`))
    // Longest name first, so "@Ana Lima" is not taken by "@Ana".
    .sort((a, b) => b.displayName.length - a.displayName.length);
  let body = text;
  const marks: string[] = [];
  for (const p of present) {
    const mark = `\u0000${marks.length}\u0000`;
    marks.push(`@[${p.displayName.replace(/[\]\n]/g, "")}](person:${p.id})`);
    body = body.split(`@${p.displayName}`).join(mark);
  }
  body = body.replace(/\u0000(\d+)\u0000/g, (_, i: string) => marks[Number(i)]);
  return { body, mentionIds: present.map((p) => p.id) };
}

export type BodyPart = { text: string } | { mention: string; personId: string };

/** Splits a stored body into text and mentions for display. */
export function splitMentions(body: string): BodyPart[] {
  const out: BodyPart[] = [];
  const re = /@\[([^\]\n]{0,200})\]\(person:([0-9a-f-]{36})\)/gi;
  let last = 0;
  for (const m of body.matchAll(re)) {
    const i = m.index;
    if (i > last) out.push({ text: body.slice(last, i) });
    out.push({ mention: m[1], personId: m[2] });
    last = i + m[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}
