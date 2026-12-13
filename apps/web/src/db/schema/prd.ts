import {
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  pk,
  prdQuestionStatus,
  tstz,
  user,
  workspaceId,
  wsKey,
} from "./base";
import { projects } from "./projects";

export const prdDocuments = pgTable(
  "prd_documents",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id"),
    title: text("title").notNull(),
    /** pdf | docx | md | text */
    sourceType: text("source_type").notNull().default("text"),
    fileName: text("file_name"),
    contentText: text("content_text").notNull(),
    contentHash: text("content_hash").notNull(),
    /** MIME type as uploaded (null for pasted text). */
    mimeType: text("mime_type"),
    /** Size of the uploaded file or pasted text in bytes. */
    byteSize: integer("byte_size"),
    /** ai | rules */
    parsedBy: text("parsed_by"),
    /** Extras given with the upload: target/start date, team names, task list, extraction warnings. */
    context: jsonb("context").notNull().default({}),
    /** Review draft (see `src/server/prd/draft.ts`), saved server-side so a refresh keeps edits. */
    proposal: jsonb("proposal"),
    proposalUpdatedAt: tstz("proposal_updated_at"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("prd_documents", t),
    foreignKey({
      name: "prd_documents_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    index("prd_documents_project_idx").on(t.workspaceId, t.projectId),
  ],
);

export const prdSections = pgTable(
  "prd_sections",
  {
    workspaceId: workspaceId(),
    id: pk(),
    prdDocumentId: uuid("prd_document_id").notNull(),
    parentId: uuid("parent_id"),
    /** Heading numbering as written, e.g. "3.2". */
    numbering: text("numbering"),
    heading: text("heading").notNull(),
    level: integer("level").notNull().default(1),
    body: text("body").notNull().default(""),
    position: integer("position").notNull().default(0),
    /** Id from `sections.ts` (hash of the heading path); stable when body text changes. */
    stableId: text("stable_id").notNull(),
    /** Headings from the root down to this section. */
    path: jsonb("path").$type<string[]>().notNull().default([]),
    /** atx | setext | bold | numbered | caps | preamble */
    kind: text("kind").notNull().default("atx"),
    /** work | non_work | non_goals | questions | milestones | acceptance (rule-plan.ts sectionRole). */
    role: text("role").notNull().default("work"),
    /** Character offsets into prd_documents.content_text: heading start, body start, own body end, end with children. */
    startOffset: integer("start_offset").notNull().default(0),
    bodyStart: integer("body_start").notNull().default(0),
    ownEnd: integer("own_end").notNull().default(0),
    endOffset: integer("end_offset").notNull().default(0),
  },
  (t) => [
    wsKey("prd_sections", t),
    foreignKey({
      name: "prd_sections_document_fk",
      columns: [t.workspaceId, t.prdDocumentId],
      foreignColumns: [prdDocuments.workspaceId, prdDocuments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "prd_sections_parent_fk",
      columns: [t.workspaceId, t.parentId],
      foreignColumns: [t.workspaceId, t.id],
    }),
    unique("prd_sections_doc_position_key").on(t.prdDocumentId, t.position),
    unique("prd_sections_doc_stable_key").on(t.prdDocumentId, t.stableId),
  ],
);

/** Open questions for the PRD owner; anything the AI could not place becomes one of these. */
export const prdQuestions = pgTable(
  "prd_questions",
  {
    workspaceId: workspaceId(),
    id: pk(),
    prdDocumentId: uuid("prd_document_id").notNull(),
    prdSectionId: uuid("prd_section_id"),
    question: text("question").notNull(),
    status: prdQuestionStatus("status").notNull().default("open"),
    answer: text("answer"),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => user.id, { onDelete: "set null" }),
    resolvedAt: tstz("resolved_at"),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("prd_questions", t),
    foreignKey({
      name: "prd_questions_document_fk",
      columns: [t.workspaceId, t.prdDocumentId],
      foreignColumns: [prdDocuments.workspaceId, prdDocuments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "prd_questions_section_fk",
      columns: [t.workspaceId, t.prdSectionId],
      foreignColumns: [prdSections.workspaceId, prdSections.id],
    }),
    index("prd_questions_doc_status_idx").on(t.workspaceId, t.prdDocumentId, t.status),
  ],
);
