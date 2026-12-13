import type { DifficultyFactorKey } from "@/server/services/contribution-types";

/** The six factors of MATH_SPEC 25.2 with their anchors (level 1 to 5), in the spec's wording. */
export const FACTORS: { key: DifficultyFactorKey; label: string; question: string; anchors: [string, string, string, string, string] }[] = [
  {
    key: "scope",
    label: "Scope",
    question: "Size of the deliverable, uninterrupted",
    anchors: [
      "1-2 hours: a copy or config fix, one icon, a 15 s social cut",
      "Half a day: a static page, one screen variant, a 500-word post",
      "1-2 days: an endpoint with tests, a full screen with states, a 3 min edited video",
      "3-5 days: a service integration, a multi-screen flow, a long report",
      "About 2 weeks: a subsystem, design-system foundations, a short film (usually worth splitting)",
    ],
  },
  {
    key: "novelty",
    label: "Novelty",
    question: "How much is new to the team",
    anchors: ["Done many times, a template exists", "Familiar, small variations", "Some new parts, known approach", "Mostly new, the approach must be found", "No precedent; open whether it can be done"],
  },
  {
    key: "skill",
    label: "Skill",
    question: "Expertise and depth of reasoning",
    anchors: [
      "Anyone on the team after a short brief",
      "Routine for the role",
      "Solid practitioner",
      "Senior judgement, multi-step analysis",
      "Specialist few could do (security design, VFX, statistical modelling)",
    ],
  },
  {
    key: "iteration",
    label: "Iteration",
    question: "Expected rounds of manual rework",
    anchors: ["One pass, no rounds", "1 round", "2 rounds", "About 4 rounds (client-facing design, edit cuts)", "7 or more rounds (frame-level edits, brand identity)"],
  },
  {
    key: "coordination",
    label: "Coordination",
    question: "People to align",
    anchors: ["Nobody else", "One other person", "A few people in one team", "Several teams or one outside party", "Many stakeholders, outside approvals"],
  },
  {
    key: "risk",
    label: "Risk",
    question: "Cost of a mistake",
    anchors: ["Trivially reversible, internal", "Small visible blemish", "User-visible, fixed quickly", "Money, data or reputation; hard to roll back", "Irreversible, security, legal or safety"],
  },
];

export const AI_LEVERAGE: { value: "none" | "partial" | "heavy"; label: string; hint: string }[] = [
  { value: "none", label: "None", hint: "Done by hand" },
  { value: "partial", label: "Partial", hint: "Tools shorten parts of it (effort x 3/4)" },
  { value: "heavy", label: "Heavy", hint: "Mostly generated or automated (effort x 1/2)" },
];

export const SOURCE_LABEL = { ai: "Suggested by AI", rule: "Suggested by rules", lead: "Confirmed by lead" } as const;
