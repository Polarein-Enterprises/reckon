/**
 * Validation for POST /api/prd/upload: body size limit enforced while reading, file type by
 * extension and MIME type, and Zod for the text fields.
 */
import { z } from "zod";

/** Largest PRD file (or pasted text) accepted. */
export const PRD_UPLOAD_LIMIT_BYTES = 10 * 1024 * 1024;
/** Room for the multipart envelope, extras and a task CSV on top of the file. */
const ENVELOPE_BYTES = 2 * 1024 * 1024;
export const TASK_CSV_LIMIT_BYTES = 1024 * 1024;

export class UploadRejected extends Error {
  constructor(
    readonly status: 400 | 413 | 415,
    message: string,
  ) {
    super(message);
    this.name = "UploadRejected";
  }
}

const tooBig = () => new UploadRejected(413, `The file is larger than ${PRD_UPLOAD_LIMIT_BYTES / 1024 / 1024} MB. Split the PRD or remove images and try again.`);

/**
 * Reads a multipart body, refusing it as soon as it passes the limit (checked on Content-Length
 * first, then while streaming, so a missing or false header does not get past it).
 */
export async function readLimitedForm(request: Request, fileLimit: number): Promise<FormData> {
  const max = fileLimit + ENVELOPE_BYTES;
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data")) {
    throw new UploadRejected(415, "Send the PRD as multipart/form-data.");
  }
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw tooBig();
  if (!request.body) throw new UploadRejected(400, "The request has no body.");
  let seen = 0;
  const limited = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) controller.error(tooBig());
        else controller.enqueue(chunk);
      },
    }),
  );
  try {
    return await new Response(limited, { headers: { "content-type": type } }).formData();
  } catch (err) {
    if (seen > max) throw tooBig();
    throw err;
  }
}

const ALLOWED: Record<string, { mimes: string[] }> = {
  pdf: { mimes: ["application/pdf"] },
  docx: { mimes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"] },
  md: { mimes: ["text/markdown", "text/x-markdown", "text/plain"] },
  markdown: { mimes: ["text/markdown", "text/x-markdown", "text/plain"] },
  txt: { mimes: ["text/plain"] },
};
/** Browsers send these when they do not know the type; the extension then decides. */
const GENERIC_MIMES = ["", "application/octet-stream"];

export function checkFileType(fileName: string, mimeType: string): void {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? "";
  const mime = mimeType.toLowerCase().split(";")[0].trim();
  const rule = ALLOWED[ext];
  if (!rule || !(rule.mimes.includes(mime) || GENERIC_MIMES.includes(mime))) {
    throw new UploadRejected(415, "Upload a PDF, Word (.docx), Markdown (.md) or text (.txt) file.");
  }
}

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Not a real date");

export const uploadFieldsSchema = z
  .object({
    title: z.preprocess(emptyToUndefined, z.string().trim().max(200).optional()),
    text: z.preprocess(emptyToUndefined, z.string().max(PRD_UPLOAD_LIMIT_BYTES).optional()),
    startDate: z.preprocess(emptyToUndefined, isoDate.optional()),
    targetDate: z.preprocess(emptyToUndefined, isoDate.optional()),
    team: z.preprocess(emptyToUndefined, z.string().max(5_000).optional()),
    taskList: z.preprocess(emptyToUndefined, z.string().max(200_000).optional()),
  })
  .refine((v) => !v.startDate || !v.targetDate || v.startDate <= v.targetDate, {
    message: "The target date is before the start date",
    path: ["targetDate"],
  });

export interface ParsedUpload {
  data: Uint8Array | string;
  fileName: string | null;
  mimeType: string | null;
  byteSize: number;
  fields: z.output<typeof uploadFieldsSchema>;
  tasksCsv: string | null;
}

function str(form: FormData, key: string): string | undefined {
  const v = form.get(key);
  return typeof v === "string" ? v : undefined;
}

export async function parsePrdUploadForm(form: FormData): Promise<ParsedUpload> {
  const parsed = uploadFieldsSchema.safeParse({
    title: str(form, "title"),
    text: str(form, "text"),
    startDate: str(form, "startDate"),
    targetDate: str(form, "targetDate"),
    team: str(form, "team"),
    taskList: str(form, "taskList"),
  });
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new UploadRejected(400, first ? `${first.path.join(".") || "input"}: ${first.message}` : "The form is not valid.");
  }
  const fields = parsed.data;

  let tasksCsv: string | null = null;
  const csv = form.get("tasksCsv");
  if (csv instanceof File && csv.size > 0) {
    if (csv.size > TASK_CSV_LIMIT_BYTES) throw new UploadRejected(413, "The task CSV is larger than 1 MB.");
    const ext = /\.([a-z0-9]+)$/i.exec(csv.name)?.[1]?.toLowerCase();
    if (ext !== "csv" && ext !== "txt") throw new UploadRejected(415, "The task list must be a .csv file.");
    tasksCsv = await csv.text();
  }

  const file = form.get("file");
  if (file instanceof File && file.size > 0) {
    if (file.size > PRD_UPLOAD_LIMIT_BYTES) throw tooBig();
    checkFileType(file.name, file.type);
    return {
      data: new Uint8Array(await file.arrayBuffer()),
      fileName: file.name.slice(0, 255),
      mimeType: file.type || null,
      byteSize: file.size,
      fields,
      tasksCsv,
    };
  }
  if (fields.text?.trim()) {
    const bytes = new TextEncoder().encode(fields.text).byteLength;
    if (bytes > PRD_UPLOAD_LIMIT_BYTES) throw tooBig();
    return { data: fields.text, fileName: null, mimeType: null, byteSize: bytes, fields, tasksCsv };
  }
  throw new UploadRejected(400, "Choose a PRD file or paste the PRD text.");
}
