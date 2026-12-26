/** What a status option means. The host's own grouping decides first; the name only refines it. */
import { fold, hasPhrase } from "./names";
import type { SheetOption, StatusMeaning } from "./types";

const p = (s: string): string[] => s.split("|").map((x) => ` ${fold(x)} `);

/** Checked in this order. "Not done" must not read as done. */
const NOT_YET = p("not started|not done|not complete|not completed|incomplete|undone|yet to start|to be started|not yet|not begun|unstarted|shuru nahi hua|nahi hua|शुरू नहीं हुआ|नहीं हुआ|no iniciado|nicht begonnen|pas commence");
const CANCELLED = p("cancelled|canceled|cancel|wont do|wont fix|will not do|abandoned|dropped|rejected|obsolete|invalid|duplicate|descoped|scrapped|not needed|not required|n a|discarded|radd|रद्द|cancelado|abgebrochen|annule|killed|skipped|void");
const BLOCKED = p("blocked|on hold|hold|stuck|impeded|waiting|waiting for|waiting on|awaiting|paused|halted|ruka|ruka hua|atka|atka hua|रुका|रुका हुआ|अटका|bloqueado|en espera|blockiert|bloque|held up|pending from client");
const REVIEW = p("review|in review|reviewing|qa|testing|test|in test|uat|verify|verification|verifying|approval|for approval|pending approval|awaiting approval|waiting for approval|waiting for review|pr open|staging|feedback|proofreading|quality check|qc|janch|jaanch|जांच|जाँच|समीक्षा|en revision|sign off");
const DONE = p("done|complete|completed|shipped|released|closed|finished|merged|resolved|live|delivered|deployed|published|posted|launched|fixed|submitted|handed over|ho gaya|hogaya|हो गया|पूर्ण|पूरा|पूरा हुआ|khatam|poora|pura|samapt|समाप्त|hecho|terminado|completado|fertig|erledigt|termine|fini");
const DOING = p("in progress|progress|doing|started|wip|working|working on it|ongoing|on going|in development|development|underway|under way|in work|executing|running|chalu|chaalu|chalu hai|chal raha|chal raha hai|jari|jaari|चालू|जारी|चल रहा|चल रहा है|प्रगति में|en progreso|en curso|in arbeit|en cours|in dev|designing|building|drafting|coding|implementing|delayed|scheduled|today");
const TODO = p("todo|to do|backlog|icebox|ice box|someday|triage|idea|unscheduled|open|new|planned|planning|next|next up|up next|queued|queue|ready|selected for development|pending|baaki|baki|बाकी|karna hai|करना है|por hacer|pendiente|offen|a faire|later|upcoming|inbox|deferred|postponed|parked|this week|not assigned");
/** Read before the lists above, because they contain a word of another meaning. */
const PART_DONE = p("half done|partially done|partly done|reopened|re opened");
const READY = p("ready to start|ready for development|ready for dev|to be done");
/** Read, but too general to say on their own that a list is about work. */
const VAGUE_DOING = p("active|current|draft|assigned|accepted");
const VAGUE_DONE = p("approved|archived|signed off|passed");
const VAGUE_TODO = p("inactive|proposed|requested");
/** Turns the finished word after it around: "Not live", "Needs to be published", "Yet to be closed". */
const BEFORE_DONE = p("not|never|yet to|to be|need|need to|must|should|should be|will be|cannot|cant be|isnt|hasnt|wasnt|arent|havent|waiting to|ready to|ready for|before|until");
const NEAR_DONE = p("almost|nearly|mostly|half|partly|partially|semi|soon|about to|close to");
const UNDONE = p("unresolved|unfinished|undelivered|unpublished|unreleased|unshipped|unfixed|unmerged|unposted|qa failed|test failed|review failed");
/** Options of other kinds of list: money, sales, hiring, leave. */
const FOREIGN = p("paid|unpaid|partially paid|partly paid|overdue|refunded|sent|viewed|won|lost|qualified|unqualified|contacted|negotiation|proposal|proposal sent|prospect|customer|churned|hired|applied|interview|interviewed|offer|offered|shortlisted|screening|onboarded|resigned|terminated|on leave|probation|in stock|out of stock|low stock|ordered|returned|single|married|present|absent|half day|subscribed|unsubscribed|expired|trial|vip|reimbursed|to read|reading|read|cold|warm|hot");

/** A turning word stands before the first finished word. "Completed (not verified)" is not negated. */
function negated(n: string): boolean {
  const s = ` ${n} `;
  const at = (list: readonly string[]) => Math.min(...list.map((x) => s.indexOf(x)).filter((i) => i >= 0), Infinity);
  return at(BEFORE_DONE) < Math.min(at(DONE), at(VAGUE_DONE));
}

export interface MeaningGuess {
  meaning: StatusMeaning;
  /** How sure: the host's group, a work word, a vague word, or nothing at all. */
  by: "group" | "word" | "vague" | "nothing";
  foreign: boolean;
}

/**
 * The host's group first: "complete" is finished whatever the option is called, "todo" and "in_progress" are never
 * finished. Inside a group the name can only refine: cancelled work is closed but not delivered, and work in progress
 * may be blocked or in review.
 */
export function meaningOf(name: string, group?: SheetOption["group"]): MeaningGuess {
  const n = fold(name) || (/[✅✔☑]/u.test(name) ? "done" : "");
  const is = (list: readonly string[]) => hasPhrase(n, list);
  const foreign = is(FOREIGN);
  const cancelled = is(CANCELLED) && !is(NOT_YET);
  if (group === "complete") return { meaning: cancelled ? "cancelled" : "done", by: "group", foreign };
  if (group === "in_progress") return { meaning: cancelled ? "cancelled" : is(REVIEW) ? "in_review" : is(BLOCKED) ? "blocked" : "in_progress", by: "group", foreign };
  if (group === "todo") return { meaning: cancelled ? "cancelled" : is(BLOCKED) ? "blocked" : "todo", by: "group", foreign };
  const say = (meaning: StatusMeaning, by: MeaningGuess["by"] = "word"): MeaningGuess => ({ meaning, by, foreign });
  if (is(NOT_YET)) return say("todo");
  if (is(CANCELLED)) return say("cancelled");
  if (is(PART_DONE)) return say("in_progress");
  if (is(READY)) return say("todo");
  if (is(UNDONE)) return say(n.includes("fail") ? "in_progress" : "todo");
  if (is(DONE) && is(NEAR_DONE)) return say("in_progress");
  if (is(DONE) && negated(n)) return say("todo");
  if (is(REVIEW)) return say("in_review");
  if (is(BLOCKED)) return say("blocked");
  if (is(DONE)) return say("done");
  if (is(DOING)) return say("in_progress");
  if (is(TODO)) return say("todo");
  if (is(VAGUE_DONE)) return negated(n) ? say("todo") : say("done", "vague");
  if (is(VAGUE_DOING)) return say("in_progress", "vague");
  if (is(VAGUE_TODO)) return say("todo", "vague");
  return say("todo", "nothing");
}
