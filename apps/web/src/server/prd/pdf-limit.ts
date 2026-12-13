import { createInflate } from "node:zlib";

/**
 * Decompression-bomb guard for PDF uploads (RV4), the PDF counterpart of zip-limit.ts.
 *
 * pdf.js (through unpdf) decodes a content stream fully into memory and has no size limit. Measured
 * before this guard (scratch script, same machine as R2-3): a 2.4 KB PDF whose page content is
 * Flate-compressed twice cost 2.1 GB RSS and 10 s; a 522 KB single-Flate page 1.1 GB and 4.9 s; a
 * 3 MB PDF with 20,000 tiny pages 39 s. It also decodes a stream used as page content even when the
 * stream calls itself an image.
 *
 * So before pdf.js runs, every stream in the file is decoded here with its filter chain and a hard
 * output cap, counting bytes (the /Length and the sizes a file claims are never trusted):
 * - any single stream: at most PDF_MAX_STREAM_BYTES decoded;
 * - every stream that is not an image (content, fonts, object streams): at most
 *   PDF_MAX_DECODED_BYTES together (the same 64 MB as the DOCX cap);
 * - image streams together: at most PDF_MAX_IMAGE_BYTES (text extraction never decodes a real image,
 *   but a stream that only claims to be one can be used as content, so images are bounded too);
 * - encrypted PDFs are refused: their streams cannot be measured without decrypting them.
 * Page count and extraction time are bounded in extract.ts.
 */
export const PDF_MAX_STREAM_BYTES = 64 * 1024 * 1024;
export const PDF_MAX_DECODED_BYTES = 64 * 1024 * 1024;
export const PDF_MAX_IMAGE_BYTES = 512 * 1024 * 1024;
/** More streams than this is not a document someone wrote. */
const MAX_STREAMS = 50_000;
/** Backstop for files built to make the walk itself slow; a real 10 MB PDF takes well under a second. */
export const PDF_SCAN_MS = 5_000;

export class PdfLimitError extends Error {
  constructor(
    message: string,
    readonly code: "too_long" | "parse_failed",
  ) {
    super(message);
    this.name = "PdfLimitError";
  }
}

export interface PdfLimits {
  maxStream: number;
  maxDecoded: number;
  maxImages: number;
  scanMs: number;
}

const DEFAULT_LIMITS: PdfLimits = {
  maxStream: PDF_MAX_STREAM_BYTES,
  maxDecoded: PDF_MAX_DECODED_BYTES,
  maxImages: PDF_MAX_IMAGE_BYTES,
  scanMs: PDF_SCAN_MS,
};

export interface PdfMeasure {
  streams: number;
  decodedBytes: number;
  imageBytes: number;
}

/* ------------------------------------------------------------------ a minimal PDF object lexer */

type PdfValue =
  | { t: "name"; v: string }
  | { t: "num"; v: number }
  | { t: "str" }
  | { t: "arr"; v: PdfValue[] }
  | { t: "dict"; v: Map<string, PdfValue> }
  | { t: "kw"; v: string };

const isWs = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelim = (c: number) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;

class Lexer {
  constructor(
    private readonly b: Buffer,
    public pos: number,
  ) {}

  skip(): void {
    const b = this.b;
    for (;;) {
      while (this.pos < b.length && isWs(b[this.pos])) this.pos++;
      if (b[this.pos] !== 37 /* % */) return;
      while (this.pos < b.length && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++;
    }
  }

  /** Parses one value; depth-limited so a hostile nesting cannot blow the stack. */
  value(depth = 0): PdfValue {
    if (depth > 64) throw new PdfLimitError("This PDF is nested too deeply to read.", "parse_failed");
    this.skip();
    const b = this.b;
    const c = b[this.pos];
    if (c === undefined) throw new PdfLimitError("This PDF ends unexpectedly.", "parse_failed");
    if (c === 47 /* / */) {
      this.pos++;
      let name = "";
      while (this.pos < b.length && !isWs(b[this.pos]) && !isDelim(b[this.pos])) {
        if (b[this.pos] === 35 /* # */ && this.pos + 2 < b.length) {
          const hex = b.toString("latin1", this.pos + 1, this.pos + 3);
          if (/^[0-9a-f]{2}$/i.test(hex)) {
            name += String.fromCharCode(parseInt(hex, 16));
            this.pos += 3;
            continue;
          }
        }
        name += String.fromCharCode(b[this.pos]);
        this.pos++;
      }
      return { t: "name", v: name };
    }
    if (c === 60 /* < */ && b[this.pos + 1] === 60) {
      this.pos += 2;
      const v = new Map<string, PdfValue>();
      for (;;) {
        this.skip();
        if (b[this.pos] === 62 && b[this.pos + 1] === 62) {
          this.pos += 2;
          return { t: "dict", v };
        }
        const k = this.value(depth + 1);
        if (k.t !== "name") throw new PdfLimitError("This PDF has a malformed dictionary.", "parse_failed");
        v.set(k.v, this.value(depth + 1));
      }
    }
    if (c === 60) {
      const end = b.indexOf(62, this.pos);
      if (end < 0) throw new PdfLimitError("This PDF ends unexpectedly.", "parse_failed");
      this.pos = end + 1;
      return { t: "str" };
    }
    if (c === 40 /* ( */) {
      let nest = 0;
      while (this.pos < b.length) {
        const ch = b[this.pos++];
        if (ch === 92 /* \ */) this.pos++;
        else if (ch === 40) nest++;
        else if (ch === 41 && --nest === 0) return { t: "str" };
      }
      throw new PdfLimitError("This PDF ends unexpectedly.", "parse_failed");
    }
    if (c === 91 /* [ */) {
      this.pos++;
      const v: PdfValue[] = [];
      for (;;) {
        this.skip();
        if (b[this.pos] === 93) {
          this.pos++;
          return { t: "arr", v };
        }
        if (this.pos >= b.length) throw new PdfLimitError("This PDF ends unexpectedly.", "parse_failed");
        v.push(this.value(depth + 1));
      }
    }
    if (isDelim(c)) {
      // A stray ) ] > { }: not a value; step over it so the caller fails on its own terms.
      this.pos++;
      return { t: "kw", v: String.fromCharCode(c) };
    }
    const start = this.pos;
    while (this.pos < b.length && !isWs(b[this.pos]) && !isDelim(b[this.pos])) this.pos++;
    const word = b.toString("latin1", start, this.pos);
    const n = Number(word);
    return Number.isFinite(n) && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(word) ? { t: "num", v: n } : { t: "kw", v: word };
  }
}

/* ------------------------------------------------------------------ bounded decoders */

class Over extends Error {}

/** Decodes and counts; throws Over once the output passes `cap`. Data after the end of the encoded stream is ignored. */
type Decoder = (input: Buffer, cap: number) => Promise<Buffer>;

const flate: Decoder = (input, cap) =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    let done = false;
    const z = createInflate({ chunkSize: 64 * 1024 });
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      z.destroy();
      if (err) reject(err);
      else resolve(Buffer.concat(chunks, n));
    };
    z.on("data", (c: Buffer) => {
      n += c.length;
      if (n > cap) return finish(new Over());
      chunks.push(c);
    });
    // pdf.js keeps what it decoded before a corrupt block, so a decode error counts what came out until then.
    z.on("error", () => finish());
    z.on("end", () => finish());
    z.end(input);
  });

const asciiHex: Decoder = async (input, cap) => {
  const out: number[] = [];
  let hi = -1;
  for (const c of input) {
    if (c === 62 /* > */) break;
    const d = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    if (d < 0) continue;
    if (hi < 0) hi = d;
    else {
      out.push(hi * 16 + d);
      hi = -1;
      if (out.length > cap) throw new Over();
    }
  }
  if (hi >= 0) out.push(hi * 16);
  return Buffer.from(out);
};

const ascii85: Decoder = async (input, cap) => {
  const out: number[] = [];
  const group: number[] = [];
  const flush = (len: number) => {
    let v = 0;
    for (let i = 0; i < 5; i++) v = v * 85 + (group[i] ?? 84);
    for (let i = 0; i < len - 1; i++) out.push((v >>> (24 - 8 * i)) & 0xff);
  };
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === 126 /* ~ */) break;
    if (c === 122 /* z */ && group.length === 0) {
      out.push(0, 0, 0, 0);
    } else if (c >= 33 && c <= 117) {
      group.push(c - 33);
      if (group.length === 5) {
        flush(5);
        group.length = 0;
      }
    }
    if (out.length > cap) throw new Over();
  }
  if (group.length > 1) flush(group.length);
  return Buffer.from(out);
};

const runLength: Decoder = async (input, cap) => {
  const out: Buffer[] = [];
  let n = 0;
  for (let i = 0; i < input.length; ) {
    const len = input[i++];
    if (len === 128) break;
    if (len < 128) {
      const chunk = input.subarray(i, i + len + 1);
      out.push(chunk);
      n += chunk.length;
      i += len + 1;
    } else {
      const chunk = Buffer.alloc(257 - len, input[i] ?? 0);
      out.push(chunk);
      n += chunk.length;
      i++;
    }
    if (n > cap) throw new Over();
  }
  return Buffer.concat(out, n);
};

/** LZW as PDF uses it (EarlyChange 1, the default). Counts output; one table string can be at most 4,096 bytes. */
const lzw: Decoder = async (input, cap) => {
  const out: Buffer[] = [];
  let n = 0;
  let table: Buffer[] = [];
  const reset = () => {
    table = Array.from({ length: 258 }, (_, i) => Buffer.from([i & 0xff]));
  };
  reset();
  let bits = 9;
  let acc = 0;
  let accBits = 0;
  let prev: Buffer | null = null;
  for (let i = 0; i < input.length; i++) {
    acc = ((acc << 8) | input[i]) >>> 0;
    accBits += 8;
    while (accBits >= bits) {
      const code = (acc >>> (accBits - bits)) & ((1 << bits) - 1);
      accBits -= bits;
      acc &= (1 << accBits) - 1;
      if (code === 256) {
        reset();
        bits = 9;
        prev = null;
        continue;
      }
      if (code === 257) return Buffer.concat(out, n);
      let entry = table[code];
      if (!entry) {
        if (!prev || code !== table.length) return Buffer.concat(out, n);
        entry = Buffer.concat([prev, prev.subarray(0, 1)]);
      }
      out.push(entry);
      n += entry.length;
      if (n > cap) throw new Over();
      if (prev && table.length < 4096) table.push(Buffer.concat([prev, entry.subarray(0, 1)]));
      prev = entry;
      if (table.length + 1 >= 1 << bits && bits < 12) bits++;
    }
  }
  return Buffer.concat(out, n);
};

const DECODERS: Record<string, Decoder> = {
  FlateDecode: flate,
  Fl: flate,
  ASCIIHexDecode: asciiHex,
  AHx: asciiHex,
  ASCII85Decode: ascii85,
  A85: ascii85,
  RunLengthDecode: runLength,
  RL: runLength,
  LZWDecode: lzw,
  LZW: lzw,
};
/** Image codecs: text extraction never runs them on a real image; anywhere else they are refused. */
const IMAGE_CODECS = new Set(["DCTDecode", "DCT", "JPXDecode", "JBIG2Decode", "CCITTFaxDecode", "CCF"]);

function filtersOf(dict: Map<string, PdfValue>): string[] {
  const f = dict.get("Filter") ?? dict.get("F");
  if (!f) return [];
  if (f.t === "name") return [f.v];
  if (f.t === "arr") return f.v.flatMap((x) => (x.t === "name" ? [x.v] : []));
  return [];
}

/** `/Encrypt` as a name token, also when spelled with #xx escapes (/Encr#79pt), which pdf.js decodes. */
const ENCRYPT_RE = new RegExp(
  "/" +
    [..."Encrypt"]
      .map((ch) => {
        const hex = ch.charCodeAt(0).toString(16);
        return `(?:${ch}|#${hex[0]}[${hex[1].toLowerCase()}${hex[1].toUpperCase()}])`;
      })
      .join("") +
    "(?![^\\x00\\t\\n\\f\\r ()<>\\[\\]{}/%])",
);

const EXPORT_AGAIN = "Export it again (Print to PDF usually works) or upload the document as .docx or .md.";
const tooBig = (what: "part" | "text" | "images", limit: number) =>
  new PdfLimitError(
    `${
      what === "part" ? "One part of this PDF expands" : what === "text" ? "The text and fonts in this PDF expand" : "The images in this PDF expand"
    } to more than ${Math.round(limit / 1024 / 1024)} MB when unpacked, which is more than a PRD needs. ${EXPORT_AGAIN}`,
    "too_long",
  );

/**
 * Walks every indirect object in the file (found by its `obj` keyword, so a broken or lying xref table
 * cannot hide one) and decodes each stream with its filters and the caps above. Resolves with what it
 * measured, or rejects with PdfLimitError.
 */
export async function assertPdfWithinLimit(bytes: Uint8Array, limits: PdfLimits = DEFAULT_LIMITS): Promise<PdfMeasure> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const latin1 = buf.toString("latin1");
  if (ENCRYPT_RE.test(latin1)) {
    throw new PdfLimitError("This PDF is encrypted or password protected. Export it again without protection and upload that copy.", "parse_failed");
  }
  const m: PdfMeasure = { streams: 0, decodedBytes: 0, imageBytes: 0 };
  const deadline = Date.now() + limits.scanMs;
  const objRe = /(?<![^\x00\t\n\f\r ()<>[\]{}/%])obj(?![^\x00\t\n\f\r ()<>[\]{}/%])/g;
  for (let hit = objRe.exec(latin1); hit; hit = objRe.exec(latin1)) {
    if (Date.now() > deadline) throw new PdfLimitError(`This PDF is too complex to read. ${EXPORT_AGAIN}`, "too_long");
    const lx = new Lexer(buf, hit.index + 3);
    let dict: Map<string, PdfValue>;
    try {
      const v = lx.value();
      if (v.t !== "dict") continue;
      dict = v.v;
      lx.skip();
    } catch (err) {
      if (err instanceof PdfLimitError && err.message.includes("nested")) throw err;
      continue; // not an object we can read; pdf.js cannot read it as a stream either
    }
    if (latin1.slice(lx.pos, lx.pos + 6) !== "stream") continue;
    let start = lx.pos + 6;
    if (buf[start] === 13) start++;
    if (buf[start] === 10) start++;
    if (++m.streams > MAX_STREAMS) throw new PdfLimitError("This PDF has too many parts to read.", "too_long");

    const subtype = dict.get("Subtype");
    const isImage = subtype?.t === "name" && subtype.v === "Image";
    // The rest of the file, not /Length: a decoder stops at the end of its own data, and a /Length
    // that lies (or a fake endstream inside the data) cannot make the measured stream shorter.
    let data: Buffer = buf.subarray(start);
    let measured = 0;
    const budget = Math.min(limits.maxStream, isImage ? limits.maxImages - m.imageBytes : limits.maxDecoded - m.decodedBytes);
    const filters = filtersOf(dict);
    if (filters.length === 0) {
      // Unfiltered: the stored bytes, which the upload cap already bounds. Count up to the next endstream.
      const end = buf.indexOf("endstream", start, "latin1");
      measured = (end < 0 ? buf.length : end) - start;
    }
    for (const [i, name] of filters.entries()) {
      if (IMAGE_CODECS.has(name)) {
        if (!isImage || i !== filters.length - 1) {
          throw new PdfLimitError("This PDF uses image compression outside an image, which a PRD never needs. Export it again and upload that copy.", "parse_failed");
        }
        measured = i === 0 ? 0 : data.length;
        break;
      }
      if (name === "Crypt") throw new PdfLimitError("This PDF is encrypted or password protected. Export it again without protection and upload that copy.", "parse_failed");
      const decode = DECODERS[name];
      if (!decode) throw new PdfLimitError(`This PDF uses a compression method (${name.slice(0, 40)}) that cannot be read.`, "parse_failed");
      try {
        data = await decode(data, Math.max(0, budget));
      } catch (err) {
        if (err instanceof Over) {
          if (budget >= limits.maxStream) throw tooBig("part", limits.maxStream);
          throw isImage ? tooBig("images", limits.maxImages) : tooBig("text", limits.maxDecoded);
        }
        throw err;
      }
      measured = data.length;
    }
    if (isImage) m.imageBytes += measured;
    else m.decodedBytes += measured;
    if (m.imageBytes > limits.maxImages) throw tooBig("images", limits.maxImages);
    if (m.decodedBytes > limits.maxDecoded) throw tooBig("text", limits.maxDecoded);
  }
  return m;
}
