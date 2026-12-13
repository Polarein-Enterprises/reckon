import { inflateRawSync } from "node:zlib";

/**
 * Decompression-bomb guard for DOCX uploads (review R2). A DOCX is a ZIP; mammoth inflates every part
 * in memory, so a 350 KB upload that inflates to 150 MB of XML cost 1.4 GB of memory and 5.6 s before
 * the character limit refused it. This walks the ZIP's central directory and inflates each entry with
 * a hard output cap (zlib's maxOutputLength), so the sizes the archive claims are never trusted.
 * Throws a plain Error with a readable message; extract.ts wraps it.
 */
export const DOCX_MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 2_000;

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

export class ZipLimitError extends Error {}

export function assertZipWithinLimit(bytes: Uint8Array, maxTotal: number = DOCX_MAX_UNCOMPRESSED_BYTES): number {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: 22 bytes plus a comment of at most 65535 bytes, at the end.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipLimitError("The file is not a valid Word document.");
  const entries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdOffset === 0xffffffff) throw new ZipLimitError("This Word document is too large to read.");
  if (entries > MAX_ENTRIES) throw new ZipLimitError("This Word document has too many parts.");

  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CDH_SIG) throw new ZipLimitError("The file is not a valid Word document.");
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    p += 46 + nameLen + extraLen + commentLen;
    if (compressed === 0xffffffff || local === 0xffffffff) throw new ZipLimitError("This Word document is too large to read.");
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== LFH_SIG) throw new ZipLimitError("The file is not a valid Word document.");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, Math.min(buf.length, start + compressed));
    const budget = maxTotal - total;
    if (method === 0) {
      total += data.length;
    } else if (method === 8) {
      try {
        total += inflateRawSync(data, { maxOutputLength: Math.max(1, budget) }).length;
      } catch (err) {
        if (err instanceof RangeError || (err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
          throw new ZipLimitError(tooBig(maxTotal));
        }
        throw new ZipLimitError("The file is not a valid Word document.");
      }
    } else {
      throw new ZipLimitError("This Word document uses a compression method we cannot read.");
    }
    if (total > maxTotal) throw new ZipLimitError(tooBig(maxTotal));
  }
  return total;
}

function tooBig(max: number): string {
  return `This Word document expands to more than ${Math.round(max / 1024 / 1024)} MB. Remove large images or split it, then try again.`;
}
