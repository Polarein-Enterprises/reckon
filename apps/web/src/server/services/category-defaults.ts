/**
 * The default kinds of work (MATH_SPEC 21.0) every workspace starts with. Pure, no server imports: the PRD planner, the
 * CSV and Notion importers and client components share it. Migration 0015 seeds these names (in this order) for every
 * workspace; founders and admins rename, reorder, add and archive them afterwards.
 */
export const DEFAULT_TASK_CATEGORIES = [
  { key: "build", name: "Build" },
  { key: "fix", name: "Fix" },
  { key: "design", name: "Design" },
  { key: "write", name: "Write" },
  { key: "research", name: "Research" },
  { key: "review", name: "Review" },
  { key: "operate", name: "Operate" },
  { key: "support", name: "Support" },
  { key: "other", name: "Other" },
] as const;

export type DefaultCategoryKey = (typeof DEFAULT_TASK_CATEGORIES)[number]["key"];
export const DEFAULT_CATEGORY_KEYS = DEFAULT_TASK_CATEGORIES.map((c) => c.key) as [DefaultCategoryKey, ...DefaultCategoryKey[]];

/** A category name as the importers compare it: trimmed, inner whitespace folded, lower case. */
export const categoryKey = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

/** The longest category name (task_categories_name_check). */
export const CATEGORY_NAME_MAX = 60;

/** The default category's display name for a key ("build" -> "Build"); other text is returned as given. */
export const defaultCategoryName = (keyOrName: string): string =>
  DEFAULT_TASK_CATEGORIES.find((c) => c.key === keyOrName)?.name ?? keyOrName;

/** Ordered: the first rule whose words appear in the text wins. */
const CATEGORY_RULES: [DefaultCategoryKey, RegExp][] = [
  ["fix", /\b(fix|fixes|bug|bugs|defect|regression|broken|crash(es)?|hotfix|patch)\b/i],
  ["research", /\b(research|investigate|explore|evaluate|spike|analy[sz]e|analysis|survey|interviews?|benchmark|assess|discovery)\b/i],
  ["design", /\b(design|mock-?ups?|wireframes?|prototypes?|ux|ui|layout|visual|branding|style guide)\b/i],
  ["write", /\b(write|copy|content|docs|documentation|document|article|blog|guide|faq|translate|translation|release notes)\b/i],
  ["review", /\b(review|audit|approve|approval|qa|test|tests|testing|verify|validate|sign-?off)\b/i],
  ["operate", /\b(deploy|deployment|release|monitor|monitoring|alerting|migrate|migration|configure|infrastructure|backups?|upgrade|ci|pipeline|on-?call|rollout|roll out|hosting)\b/i],
  ["support", /\b(support tickets?|customer support|help ?desk|onboard|onboarding|training|train users)\b/i],
];

/**
 * Rule-based category suggestion for a task (PRD planner, MATH_SPEC 21): keyword rules in a fixed order; a
 * requirement that names none of them is something to build. A suggestion only: the person reviews it.
 */
export function suggestCategory(text: string): DefaultCategoryKey {
  for (const [key, re] of CATEGORY_RULES) if (re.test(text)) return key;
  return "build";
}
