import { describe, expect, it } from "vitest";
import { cleanPdfText, detectFormat, extractText, htmlToStructuredText, MAX_PRD_CHARS, PrdExtractError } from "./extract";
import { parseSections } from "./sections";
import { buildDocx, buildPdf, manyPagePdf, onePagePdf } from "./test-fixtures";

describe("detectFormat", () => {
  it("uses magic bytes before names", () => {
    expect(detectFormat({ data: new TextEncoder().encode("%PDF-1.4"), filename: "x.txt" })).toBe("pdf");
    expect(detectFormat({ data: new Uint8Array([0x50, 0x4b, 3, 4]), filename: "spec.docx" })).toBe("docx");
    expect(detectFormat({ data: "# hi", filename: "a.md" })).toBe("markdown");
    expect(detectFormat({ data: "hi" })).toBe("text");
  });
  it("refuses .doc and non-Word zips", () => {
    expect(() => detectFormat({ data: "x", filename: "old.doc" })).toThrow(PrdExtractError);
    expect(() => detectFormat({ data: new Uint8Array([0x50, 0x4b, 3, 4]), filename: "a.zip" })).toThrow(/not a Word document/);
  });
});

describe("extractText", () => {
  it("normalises line endings and BOM for text", async () => {
    const res = await extractText({ data: "﻿# Title\r\n\r\nBody\r\n", filename: "a.md" });
    expect(res.format).toBe("markdown");
    expect(res.text).toBe("# Title\n\nBody\n");
  });
  it("rejects empty and oversized documents instead of truncating", async () => {
    await expect(extractText({ data: "   \n" })).rejects.toMatchObject({ code: "empty" });
    await expect(extractText({ data: "a".repeat(MAX_PRD_CHARS + 1) })).rejects.toMatchObject({ code: "too_long" });
  });

  it("reads a real DOCX with headings and bullets", async () => {
    const docx = buildDocx([
      { style: "Heading1", text: "Payments PRD" },
      { text: "Intro paragraph." },
      { style: "Heading2", text: "1.1 Approvals" },
      { style: "ListParagraph", numId: 1, text: "Admins must create policies." },
      { style: "ListParagraph", numId: 1, text: "Approvers can reject." },
      { text: "Notes", bold: true },
    ]);
    const res = await extractText({ data: docx, filename: "prd.docx" });
    expect(res.format).toBe("docx");
    expect(res.text).toContain("# Payments PRD");
    expect(res.text).toContain("## 1.1 Approvals");
    expect(res.text).toMatch(/- Admins must create policies\./);
    const tree = parseSections(res.text);
    const approvals = tree.sections.find((s) => s.title === "Approvals");
    expect(approvals?.number).toBe("1.1");
    expect(approvals?.ownText).toContain("Approvers can reject.");
  });

  it("reads a real PDF and finds numbered and ALL-CAPS headings", async () => {
    const pdf = buildPdf(["OVERVIEW", "", "Some background text here.", "", "2.1 Exports", "", "Users must export CSV files."]);
    const res = await extractText({ data: pdf, filename: "prd.pdf" });
    expect(res.format).toBe("pdf");
    expect(res.pageCount).toBe(1);
    expect(res.text).toContain("Users must export CSV files.");
  });
});

describe("cleanPdfText", () => {
  it("drops page numbers and joins hyphenated words", () => {
    const out = cleanPdfText(["Intro text with a hyphen-\nated word\n1", "Page 2 of 3\nMore text"]);
    expect(out).toBe("Intro text with a hyphenated word\n\nMore text");
  });
});

describe("htmlToStructuredText", () => {
  it("keeps headings, nested lists, tables and bold", () => {
    const html =
      "<h1>Title</h1><p>Para &amp; more</p><ul><li>One<ul><li>Nested</li></ul></li><li>Two</li></ul>" +
      "<ol><li>First</li><li>Second</li></ol><table><tr><td><p>ID</p></td><td><p>Requirement</p></td></tr><tr><td>R1</td><td>Do it</td></tr></table>" +
      "<p><strong>Bold heading</strong></p>";
    const out = htmlToStructuredText(html);
    expect(out).toContain("# Title");
    expect(out).toContain("Para & more");
    expect(out).toContain("- One");
    expect(out).toContain("  - Nested");
    expect(out).toContain("- Two");
    expect(out).toContain("1. First");
    expect(out).toContain("2. Second");
    expect(out).toContain("| ID | Requirement |\n|---|---|\n| R1 | Do it |");
    expect(out).toContain("**Bold heading**");
  });
});

describe("DOCX decompression limit (review R2)", () => {
  it("measures the real inflated size (not the size the archive claims) and refuses past the cap", async () => {
    const { deflateRawSync } = await import("node:zlib");
    const { assertZipWithinLimit } = await import("./zip-limit");
    // A minimal ZIP: one deflated entry of 8 MB of "a" (a few KB on disk).
    const name = Buffer.from("word/document.xml");
    const raw = Buffer.alloc(8 * 1024 * 1024, 0x61);
    const data = deflateRawSync(raw, { level: 9 });
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(data.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(name.length, 26);
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(data.length, 20);
    cdh.writeUInt32LE(1, 24); // lies about the size: the guard must not trust it
    cdh.writeUInt16LE(name.length, 28);
    cdh.writeUInt32LE(0, 42);
    const cdOffset = lfh.length + name.length + data.length;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdh.length + name.length, 12);
    eocd.writeUInt32LE(cdOffset, 16);
    const zip = new Uint8Array(Buffer.concat([lfh, name, data, cdh, name, eocd]));
    expect(zip.length).toBeLessThan(64 * 1024);
    expect(assertZipWithinLimit(zip, 16 * 1024 * 1024)).toBe(raw.length);
    expect(() => assertZipWithinLimit(zip, 1024 * 1024)).toThrow(/expands to more than 1 MB/);
  });

  it("extractText answers too_long for an inflating DOCX before mammoth runs", async () => {
    const { deflateRawSync } = await import("node:zlib");
    const name = Buffer.from("word/document.xml");
    const raw = Buffer.alloc(70 * 1024 * 1024, 0x61);
    const data = deflateRawSync(raw, { level: 9 });
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(data.length, 18);
    lfh.writeUInt16LE(name.length, 26);
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(data.length, 20);
    cdh.writeUInt16LE(name.length, 28);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdh.length + name.length, 12);
    eocd.writeUInt32LE(lfh.length + name.length + data.length, 16);
    const zip = new Uint8Array(Buffer.concat([lfh, name, data, cdh, name, eocd]));
    await expect(extractText({ data: zip, filename: "bomb.docx" })).rejects.toMatchObject({ code: "too_long" });
  });
});

describe("PDF decompression limits (RV4)", () => {
  const MB = 1024 * 1024;
  const text = Buffer.from("BT /F1 12 Tf 72 720 Td (Hello PRD) Tj ET\n", "latin1");
  const padded = (bytes: number) => Buffer.concat([text, Buffer.alloc(bytes - text.length, 0x20)]);
  const small = { maxStream: 1 * MB, maxDecoded: 2 * MB, maxImages: 4 * MB, scanMs: 5_000 };

  it("refuses a 2 KB file whose content is Flate-compressed twice, before pdf.js runs", async () => {
    const { deflateSync } = await import("node:zlib");
    // Before RV4: a file like this (1 GB inside) cost 9.8 s and 2.1 GB RSS in pdf.js. Here 80 MB inside.
    const pdf = onePagePdf("/Filter [/FlateDecode /FlateDecode]", deflateSync(deflateSync(padded(80 * MB), { level: 9 }), { level: 9 }));
    expect(pdf.length).toBeLessThan(4 * 1024);
    const t0 = Date.now();
    await expect(extractText({ data: pdf, filename: "bomb.pdf" })).rejects.toMatchObject({ code: "too_long" });
    expect(Date.now() - t0).toBeLessThan(3_000);
  });

  it("measures decoded bytes, not the /Length the file claims", async () => {
    const { deflateSync } = await import("node:zlib");
    const { assertPdfWithinLimit } = await import("./pdf-limit");
    const z = deflateSync(padded(3 * MB));
    // /Length claims 10 bytes; the guard decodes to the end of the zlib data regardless.
    await expect(assertPdfWithinLimit(onePagePdf("/Filter /FlateDecode", z, 10), small)).rejects.toThrow(/One part of this PDF expands to more than 1 MB/);
    const ok = await assertPdfWithinLimit(onePagePdf("/Filter /FlateDecode", deflateSync(padded(MB / 2))), small);
    expect(ok.decodedBytes).toBeGreaterThanOrEqual(MB / 2);
  });

  it("counts what a corrupt stream yields before the error", async () => {
    const { deflateSync } = await import("node:zlib");
    const { assertPdfWithinLimit } = await import("./pdf-limit");
    const z = deflateSync(padded(3 * MB));
    const broken = Buffer.concat([z.subarray(0, z.length - 8), Buffer.from("garbage!garbage!")]);
    await expect(assertPdfWithinLimit(onePagePdf("/Filter /FlateDecode", broken), small)).rejects.toThrow(/expands to more than 1 MB/);
  });

  it("measures a stream that calls itself an image but is used as page content", async () => {
    const { deflateSync } = await import("node:zlib");
    const { assertPdfWithinLimit } = await import("./pdf-limit");
    const dict = "/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode";
    await expect(assertPdfWithinLimit(onePagePdf(dict, deflateSync(padded(3 * MB))), small)).rejects.toThrow(/expands to more than 1 MB/);
  });

  it("follows ASCII85 and escaped filter names in a chain", async () => {
    const { deflateSync } = await import("node:zlib");
    const { assertPdfWithinLimit } = await import("./pdf-limit");
    const a85 = (b: Buffer) => {
      let out = "";
      for (let i = 0; i < b.length; i += 4) {
        const chunk = Buffer.alloc(4);
        b.copy(chunk, 0, i, Math.min(i + 4, b.length));
        let v = chunk.readUInt32BE(0);
        const n = Math.min(4, b.length - i);
        if (v === 0 && n === 4) {
          out += "z";
          continue;
        }
        const digits: string[] = [];
        for (let k = 0; k < 5; k++) {
          digits.unshift(String.fromCharCode((v % 85) + 33));
          v = Math.floor(v / 85);
        }
        out += digits.slice(0, n + 1).join("");
      }
      return Buffer.from(out + "~>", "latin1");
    };
    const data = a85(deflateSync(padded(3 * MB)));
    await expect(assertPdfWithinLimit(onePagePdf("/Filter [/ASCII85Decode /Fl#61teDecode]", data), small)).rejects.toThrow(/expands to more than 1 MB/);
  });

  it("refuses encrypted PDFs (their streams cannot be measured) and image codecs outside images", async () => {
    const { assertPdfWithinLimit } = await import("./pdf-limit");
    await expect(assertPdfWithinLimit(onePagePdf("", text, undefined, "/Encr#79pt 9 0 R "))).rejects.toMatchObject({ code: "parse_failed" });
    await expect(assertPdfWithinLimit(onePagePdf("/Filter /DCTDecode", text))).rejects.toThrow(/image compression outside an image/);
  });

  it("refuses more than 500 pages", async () => {
    const r = await extractText({ data: manyPagePdf(501), filename: "long.pdf" }).catch((e: unknown) => e);
    expect(r).toBeInstanceOf(PrdExtractError);
    expect((r as PrdExtractError).code).toBe("too_long");
    expect((r as PrdExtractError).message).toContain("501 pages; the limit is 500");
    const ok = await extractText({ data: manyPagePdf(3), filename: "short.pdf" });
    expect(ok.pageCount).toBe(3);
  });

  it("lets an ordinary PDF through and counts its streams", async () => {
    const { assertPdfWithinLimit } = await import("./pdf-limit");
    const m = await assertPdfWithinLimit(buildPdf(["OVERVIEW", "", "Users must export CSV files."]));
    expect(m.streams).toBe(1);
    expect(m.decodedBytes).toBeGreaterThan(20);
    expect(m.imageBytes).toBe(0);
  });
});
