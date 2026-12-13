import type { getDocumentProxy } from "unpdf";

/**
 * Extract text from an uploaded PRD (PDF, DOCX, Markdown or plain text).
 *
 * The output text is the canonical document: section offsets, quotes and coverage all index into it.
 * DOCX is converted to Markdown-style text (headings as `#`, lists as `-`/`1.`, tables as `|` rows)
 * so the section parser sees the document structure.
 */

export type PrdFormat = "pdf" | "docx" | "markdown" | "text";

export interface ExtractInput {
  data: Uint8Array | ArrayBuffer | string;
  filename?: string;
  mimeType?: string;
}

export interface ExtractedDocument {
  format: PrdFormat;
  text: string;
  warnings: string[];
  pageCount?: number;
}

/** Hard limit on extracted characters (about 100k tokens). Longer documents are refused, not truncated. */
export const MAX_PRD_CHARS = 400_000;

export class PrdExtractError extends Error {
  constructor(
    message: string,
    readonly code: "unsupported_format" | "empty" | "too_long" | "parse_failed",
  ) {
    super(message);
    this.name = "PrdExtractError";
  }
}

function toBytes(data: Uint8Array | ArrayBuffer): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

export function detectFormat(input: ExtractInput): PrdFormat {
  const name = (input.filename ?? "").toLowerCase();
  const mime = (input.mimeType ?? "").toLowerCase();
  if (typeof input.data !== "string") {
    const b = toBytes(input.data);
    if (b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "pdf"; // %PDF
    if (b.length >= 2 && b[0] === 0x50 && b[1] === 0x4b) {
      if (name.endsWith(".docx") || mime.includes("wordprocessingml") || !name) return "docx";
      throw new PrdExtractError("This zip file is not a Word document. Upload a .docx, .pdf, .md or .txt file.", "unsupported_format");
    }
  }
  if (mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (mime.includes("wordprocessingml") || name.endsWith(".docx")) return "docx";
  if (name.endsWith(".doc")) {
    throw new PrdExtractError("Old .doc files are not supported. Save the file as .docx or PDF and try again.", "unsupported_format");
  }
  if (mime === "text/markdown" || /\.(md|markdown|mdx)$/.test(name)) return "markdown";
  return "text";
}

/** Normalise line endings and strip a BOM. */
export function normaliseText(text: string): string {
  return text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
}

export async function extractText(input: ExtractInput): Promise<ExtractedDocument> {
  const format = detectFormat(input);
  const warnings: string[] = [];
  let text: string;
  let pageCount: number | undefined;

  if (format === "pdf") {
    if (typeof input.data === "string") throw new PrdExtractError("PDF data must be binary.", "parse_failed");
    // Bounded decode of every stream first: pdf.js inflates content into memory with no limit (RV4).
    const { assertPdfWithinLimit, PdfLimitError } = await import("./pdf-limit");
    try {
      await assertPdfWithinLimit(toBytes(input.data));
    } catch (err) {
      if (err instanceof PdfLimitError) throw new PrdExtractError(err.message, err.code);
      throw err;
    }
    let pages: string[];
    try {
      const { getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(toBytes(input.data).slice());
      pageCount = pdf.numPages;
      if (pageCount > PDF_MAX_PAGES) {
        await pdf.loadingTask.destroy();
        throw new PrdExtractError(
          `This PDF has ${pageCount.toLocaleString("en")} pages; the limit is ${PDF_MAX_PAGES}. Split it into smaller PRDs.`,
          "too_long",
        );
      }
      pages = await pdfPageTexts(pdf, Date.now() + PDF_EXTRACT_MS);
    } catch (err) {
      if (err instanceof PrdExtractError) throw err;
      throw new PrdExtractError(`Could not read this PDF (${(err as Error).message}).`, "parse_failed");
    }
    text = cleanPdfText(pages);
    if (text.trim().length < 50 && (pageCount ?? 0) > 0) {
      warnings.push("Very little text was found. If this PDF is a scan, export it with selectable text.");
    }
  } else if (format === "docx") {
    if (typeof input.data === "string") throw new PrdExtractError("DOCX data must be binary.", "parse_failed");
    // Bounded inflate first: mammoth would inflate every part in memory, whatever its size (review R2).
    const { assertZipWithinLimit, ZipLimitError } = await import("./zip-limit");
    try {
      assertZipWithinLimit(toBytes(input.data));
    } catch (err) {
      if (err instanceof ZipLimitError) throw new PrdExtractError(err.message, "too_long");
      throw err;
    }
    try {
      const mammoth = (await import("mammoth")).default;
      const res = await mammoth.convertToHtml({ buffer: Buffer.from(toBytes(input.data)) });
      text = htmlToStructuredText(res.value);
      for (const m of res.messages) if (m.type === "error") warnings.push(m.message);
    } catch (err) {
      throw new PrdExtractError(`Could not read this Word document (${(err as Error).message}).`, "parse_failed");
    }
  } else {
    text = typeof input.data === "string" ? input.data : new TextDecoder("utf-8").decode(toBytes(input.data));
  }

  text = normaliseText(text);
  if (text.trim() === "") throw new PrdExtractError("The document has no text.", "empty");
  if (text.length > MAX_PRD_CHARS) {
    throw new PrdExtractError(
      `The document is ${text.length.toLocaleString("en")} characters; the limit is ${MAX_PRD_CHARS.toLocaleString("en")}. Split it into smaller PRDs.`,
      "too_long",
    );
  }
  return { format, text, warnings, pageCount };
}

/** A PRD longer than this is several PRDs. pdf.js work grows faster than linearly with pages (RV4: 20,000 pages took 39 s). */
export const PDF_MAX_PAGES = 500;
/** Wall-clock budget for reading the pages, checked between pages (each page's streams are already bounded). */
export const PDF_EXTRACT_MS = 20_000;

type PdfDoc = Awaited<ReturnType<typeof getDocumentProxy>>;

/**
 * One page at a time (and with a deadline between pages), with the same text per page as
 * unpdf's: each item's string plus a newline where pdf.js marks the end of a line.
 */
async function pdfPageTexts(pdf: PdfDoc, deadline: number): Promise<string[]> {
  const out: string[] = [];
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      if (Date.now() > deadline) {
        throw new PrdExtractError("This PDF takes too long to read. Export it again or upload the document as .docx or .md.", "too_long");
      }
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      out.push(
        content.items
          .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
          .join(""),
      );
      page.cleanup();
    }
  } finally {
    await pdf.loadingTask.destroy();
  }
  return out;
}

/**
 * Join PDF pages, drop bare page-number lines, and re-join words hyphenated across line breaks.
 */
export function cleanPdfText(pages: string[]): string {
  const cleaned = pages.map((page) =>
    page
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .filter((line) => !/^\s*(?:page\s+)?\d+(?:\s*(?:of|\/)\s*\d+)?\s*$/i.test(line))
      .join("\n")
      .replace(/([a-z])-\n([a-z])/g, "$1$2"),
  );
  return cleaned
    .join("\n\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Convert the simple HTML mammoth produces into Markdown-style text that keeps headings,
 * lists (with nesting) and tables. Not a general HTML converter.
 */
export function htmlToStructuredText(html: string): string {
  const out: string[] = [];
  const listStack: Array<{ ordered: boolean; n: number }> = [];
  let buf = "";
  let inCell = false;
  let row: string[] | null = null;
  let rowsInTable = 0;
  let block: "p" | "h" | "li" | null = null;
  let headingLevel = 0;

  const flushBlock = () => {
    const t = buf.replace(/\s+/g, " ").trim();
    buf = "";
    if (!t) return;
    if (block === "h") out.push(`${"#".repeat(headingLevel)} ${t}`, "");
    else if (block === "li") {
      const top = listStack[listStack.length - 1];
      const indent = "  ".repeat(Math.max(0, listStack.length - 1));
      const marker = top?.ordered ? `${top.n}.` : "-";
      out.push(`${indent}${marker} ${t}`);
    } else {
      out.push(t, "");
    }
  };

  const tagRe = /<(\/?)([a-zA-Z0-9]+)[^>]*>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[3] !== undefined) {
      buf += decodeEntities(m[3]);
      continue;
    }
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      if (!closing) {
        flushBlock();
        block = "h";
        headingLevel = Number(tag[1]);
      } else {
        flushBlock();
        block = null;
      }
    } else if (tag === "p") {
      if (inCell) {
        if (closing) buf += " ";
        continue;
      }
      if (!closing) {
        if (block !== "li") flushBlock();
        if (block !== "li") block = "p";
      } else if (block === "p") {
        flushBlock();
        block = null;
      }
    } else if (tag === "ul" || tag === "ol") {
      if (!closing) {
        if (block === "li") flushBlock();
        listStack.push({ ordered: tag === "ol", n: 0 });
      } else {
        if (block === "li") flushBlock();
        listStack.pop();
        block = null;
        if (listStack.length === 0) out.push("");
      }
    } else if (tag === "li") {
      if (!closing) {
        if (block === "li") flushBlock();
        const top = listStack[listStack.length - 1];
        if (top) top.n++;
        block = "li";
      } else if (block === "li") {
        flushBlock();
        block = null;
      }
    } else if (tag === "table") {
      if (!closing) {
        flushBlock();
        rowsInTable = 0;
      } else out.push("");
    } else if (tag === "tr") {
      if (!closing) row = [];
      else if (row) {
        out.push(`| ${row.join(" | ")} |`);
        if (rowsInTable === 0) out.push(`|${row.map(() => "---").join("|")}|`);
        rowsInTable++;
        row = null;
      }
    } else if (tag === "td" || tag === "th") {
      if (!closing) {
        inCell = true;
        buf = "";
      } else {
        inCell = false;
        row?.push(buf.replace(/\s+/g, " ").replace(/\|/g, "/").trim());
        buf = "";
      }
    } else if (tag === "br") {
      buf += inCell ? " " : "\n";
    } else if (tag === "strong" || tag === "b") {
      if (!inCell && block !== "h") buf += "**";
    }
  }
  flushBlock();
  return out
    .join("\n")
    .replace(/\*\*\s*\*\*/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
