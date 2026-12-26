/**
 * Words: how column names are folded so that case, plurals, punctuation and accents do not matter, and which names
 * mean which part of a task. English first, with common Hindi / Hinglish and a few other wordings.
 */
import type { Field } from "./types";

/** "Assigned_To (s)" -> "assigned to"; "DueDate" -> "due date"; "Points" -> "point". */
export function fold(raw: string): string {
  return raw
    .slice(0, 200)
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}%]+/gu, " ")
    .trim()
    .split(/\s+/)
    .map(singular)
    .join(" ");
}

function singular(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 2 && w.endsWith("s") && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

const set = (s: string): Set<string> => new Set(s.split("|").map(fold).filter((x) => x !== ""));
const phrases = (s: string): string[] => [...set(s)].map((x) => ` ${x} `);
/** Whole words only: "dev" is not found in "device". */
export const hasPhrase = (folded: string, list: readonly string[]): boolean => {
  const s = ` ${folded} `;
  return list.some((p) => s.includes(p));
};

export interface FieldWords {
  /** Names that can only mean this field. */
  strong: Set<string>;
  /** Names that usually mean this field. */
  good: Set<string>;
  /** Words that hint at it inside a longer name. */
  hint: string[];
  /** Words that rule it out. */
  not: string[];
}

const w = (strong: string, good: string, hint: string, not: string): FieldWords => ({ strong: set(strong), good: set(good), hint: phrases(hint), not: phrases(not) });

export const WORDS: Record<Field, FieldWords> = {
  title: w("task|task name|task title|title|todo|to do|to-do item|action item|काम|कार्य|kaam|tarea|aufgabe|tache", "name|item|activity|subject|summary|deliverable|issue|ticket|story|user story|work item|what|feature|step", "task|title|activity|deliverable", "id|type|status|owner|category|company|client|number|no"),
  status: w("status|task status|state|task state|current status|work status|progress status|स्थिति|sthiti|estado|statut", "stage|progress|workflow|kanban|column|list|kanban status|board column", "status|state|stage", "payment|invoice|billing|approval|budget|marital|employment|account|subscription|kyc|hiring|visa|order|delivery|lead|health|client|customer|previous|old"),
  start: w("start|start date|began|begun on|commenced|commenced on|started|started on|start on|starting date|begin|begins|begin date|beginning|commence|actual start|actual start date|planned start|planned start date|shuru|shuruat|शुरू|शुरुआत|प्रारंभ|inicio|fecha de inicio|startdatum|debut", "kickoff|kick off|from|from date|work start", "start|begin", "end|due|created"),
  due: w("due|due date|due on|due by|deadline|target date|finish by|by when|complete by|needed by|due day|last date|antim tithi|samay seema|अंतिम तिथि|समय सीमा|नियत तिथि|fecha limite|vencimiento|falligkeit|falligkeitsdatum|echeance|date limite", "target|end|end date|eta|delivery date|planned end|planned end date|planned finish|expected completion|expected completion date|to date|finish date|completion date|expected by|finish", "due|deadline|target|eta|end", "actual|start|created|invoice|payment|contract|birth"),
  completed: w("completed on|completed at|completed date|date completed|done date|done on|date done|finished on|finished at|closed on|closed at|closed date|date closed|resolved on|resolved at|resolved date|actual end|actual end date|actual finish|actual finish date|actual completion|actual completion date|completion on|khatam|samapt|समाप्ति तिथि|पूर्ण तिथि", "completed|completion date|finish date|closed|resolved|finished|done|ended|ended on", "completed|closed|resolved|actual end|actual completion", "expected|planned|target|estimated|due"),
  assignee: w("resp|assignee|assigned to|assigned|assign to|task owner|doer|who|person responsible|responsible person|person in charge|pic|dri|responsible|allocated to|kaun|kisko|jimmedar|zimmedar|जिम्मेदार|जिम्मेदारी|कौन|karta|asignado a|asignado|responsable|zustandig|verantwortlich|assigne a", "owner|lead|member|team member|resource|developer|designer|worker|handled by|person|people|staff|working on it|worked by", "assign|assigned|owner|responsible|doer|who", "review|reviewer|reviewed|approver|approved|approve|created|creator|reporter|reported|requested|requester|client|customer|watcher|follower|collaborator|by|informed|consulted|contact|vendor|support|backup|tester|qa"),
  points: w("points|story points|story point|sp|task points|effort points|estimate points|estimation points|ank", "estimate|original estimate|initial estimate|estimation|effort|complexity|weight|size|size estimate|story size|weightage", "point|story point", "hour|hr|time|minute|day|actual|cost|price|spent|remaining|score|bonus|reward|loyalty"),
  size: w("size|t shirt size|tshirt|t shirt|task size|effort size|tee shirt size|story size|आकार", "effort|estimate|estimation|complexity|scope|sizing", "size|shirt|effort", "company|team|file|budget|order|lot|deal"),
  estimate_hours: w("original estimate hours|hours|estimated hours|estimate hours|estimate h|est hours|est hrs|hrs|hour|time estimate|estimated time|est time|planned hours|estimate hrs|hours estimate|estimated hrs|ghante|घंटे|horas|stunden|heures|estimated effort hours|effort hours|effort hrs|estimated duration|estimated minutes|estimate min", "duration|estimate|original estimate|effort|time needed|time required|time", "hour|hr|estimate h", "completed|done|elapsed|consumed|burned|actual|spent|logged|remaining|worked|tracked|billed|billable|rate|office|overtime"),
  milestone: w("milestone|epic|phase|project phase|मील का पत्थर|charan|चरण|hito", "sprint|release|iteration|version|fix version|module|cycle|workstream|project|stage|section", "milestone|epic|phase|sprint|release", "status|date|owner|start|due|end"),
  priority: w("priority|prio|urgency|importance|task priority|priority level|prathmikta|प्राथमिकता|prioridad|prioritat|priorite", "severity|impact|moscow|how urgent|criticality", "priority|urgency", ""),
  category: w("category|task type|work type|type of work|kind of work|type of task|shreni|श्रेणी|categoria|kategorie|categorie", "type|kind|area|discipline|department|function|work area|label|tag|team", "category|type", "status|payment|customer|client|file|priority"),
  parent: w("parent|parent task|parent item|parent issue|subtask of|sub task of|part of|main task", "belongs to|under|parent id", "parent", "sub item|child|children"),
  blocked_by: w("blocked by|depends on|dependency|predecessor|waiting on|waiting for|prerequisite|requires|needs|after", "dependent on|previous task|must finish first", "blocked by|depend|predecessor|prerequisite", "blocking|block|successor|enables"),
  blocked_reason: w("blocker|blocked reason|reason blocked|reason for block|why blocked|blocking issue|impediment|block reason|rukawat|रुकावट", "reason for delay|delay reason|waiting on|waiting for|stuck because|hold reason|on hold because|issue|reason", "blocker|blocked|impediment", "blocked by|is blocked"),
  created: w("created|created on|created at|created date|date created|creation date|created time|added on|date added|added at|opened on|date opened|logged on", "added|opened|reported on|requested on|request date|entry date", "created|added", "by"),
};

/** 1 = can only mean it, 0.8 = usually, 0.5 = a hint, 0 = says nothing, -1 = says something else. */
export function nameFit(field: Field, folded: string): number {
  const d = WORDS[field];
  if (d.strong.has(folded)) return 1;
  if (d.good.has(folded)) return 0.8;
  if (hasPhrase(folded, d.not)) return -1;
  return hasPhrase(folded, d.hint) ? 0.5 : 0;
}

/** Column names of lists that are not about work: money, contacts, staff records, stock. */
export const FOREIGN_COLUMN = phrases(
  "renewal|renewal date|expiry|expiry date|expires on|monthly price|email|e mail|phone|mobile|whatsapp|address|city|pincode|zip|country|website|linkedin|amount|invoice|invoice no|invoice number|gst|gstin|tax|salary|net pay|basic pay|ctc|deduction|allowance|price|unit price|qty|quantity|sku|stock|in stock|warehouse|supplier|payment|payment mode|payment date|paid on|bank|ifsc|account number|balance|expense|receipt|date of birth|dob|birthday|designation|joining date|date of joining|employee id|marital|gender|blood group|resume|cv|experience|expected salary|notice period|deal value|lead source|probability|isbn|author|calorie|leave type|total|discount|merchant|check in|check out|passport|license plate|plate|serial number|warranty|venue|guest",
);
export const FOREIGN_TITLE = phrases("company|company name|contact|contact name|customer|customer name|client name|vendor|vendor name|supplier|employee|employee name|candidate|candidate name|invoice|invoice no|product|product name|expense|full name|first name|book|asset|device|vehicle|deal|lead|lead name|account name|guest|student|policy|subscription|recipe|merchant");
export const FOREIGN_SHEET = phrases("invoice|contact|salary|payroll|customer|lead|crm|inventory|stock|expense|attendance|leave request|leaves|candidate|recruitment|hiring|vendor|supplier|employee|directory|address book|asset|book|subscription|budget|price list|order|guest list|student|deal|sales pipeline|payment|receipt|recipe");
export const TASK_TITLE = phrases("task|todo|to do|action item|user story|ticket|issue|deliverable|work item|काम|कार्य|kaam|tarea|aufgabe|tache|activity");
export const TASK_SHEET = phrases("task|todo|to do|sprint|backlog|roadmap|action item|project plan|work plan|kanban|checklist|tracker|issue|bug|काम|कार्य|kaam|plan|launch");
