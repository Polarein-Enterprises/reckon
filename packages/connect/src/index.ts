/** The server half: recognition and the report. Pages import `./types` (light) and `./react`, never this file. */
export * from "./types";
export { recognise } from "./recognise";
export { toProjectInput, type HistoryFacts, type ProjectView } from "./project";
export { buildReport } from "./report";
