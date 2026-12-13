/** ICS (RFC 5545) for milestone due dates. Pure: no I/O. */

const CRLF = "\r\n";

function escapeText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Lines longer than 75 octets are folded: CRLF plus one space. Never splits a UTF-8 character. */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch, "utf8");
    const limit = out.length === 0 ? 75 : 74; // continuation lines start with a space
    if (bytes + b > limit) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join(`${CRLF} `);
}

const ymd = (iso: string) => iso.replace(/-/g, "");

function nextDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

export interface IcsMilestone {
  id: string;
  name: string;
  description: string | null;
  dueDate: string | null;
  status: string;
}

export function buildMilestonesIcs(project: { id: string; name: string }, ms: IcsMilestone[], now: Date = new Date()): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Reckon//Milestones//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(`${project.name} milestones`)}`,
  ];
  for (const m of ms) {
    if (!m.dueDate) continue;
    lines.push(
      "BEGIN:VEVENT",
      `UID:milestone-${m.id}@reckon`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART;VALUE=DATE:${ymd(m.dueDate)}`,
      `DTEND;VALUE=DATE:${ymd(nextDay(m.dueDate))}`,
      `SUMMARY:${escapeText(`${m.name} (${project.name})`)}`,
      ...(m.description ? [`DESCRIPTION:${escapeText(m.description)}`] : []),
      `STATUS:${m.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`,
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join(CRLF) + CRLF;
}
