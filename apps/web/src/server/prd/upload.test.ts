import { describe, expect, it } from "vitest";
import { checkFileType, parsePrdUploadForm, readLimitedForm, UploadRejected } from "./upload";

const status = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === "function" ? p() : p);
    return 0;
  } catch (e) {
    return e instanceof UploadRejected ? e.status : -1;
  }
};

describe("checkFileType", () => {
  it("accepts PRD formats by extension and MIME, including generic browser MIME types", () => {
    for (const [name, mime] of [
      ["a.pdf", "application/pdf"],
      ["a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["a.md", "text/markdown"],
      ["a.md", ""],
      ["a.markdown", "text/plain"],
      ["a.txt", "text/plain; charset=utf-8"],
      ["a.PDF", "application/octet-stream"],
    ]) expect(() => checkFileType(name, mime)).not.toThrow();
  });

  it("refuses other types and mismatched MIME types", async () => {
    expect(await status(() => checkFileType("a.exe", "application/x-msdownload"))).toBe(415);
    expect(await status(() => checkFileType("a.doc", "application/msword"))).toBe(415);
    expect(await status(() => checkFileType("a.pdf", "text/html"))).toBe(415);
    expect(await status(() => checkFileType("noext", "text/plain"))).toBe(415);
  });
});

describe("readLimitedForm", () => {
  it("stops reading once the body passes the limit, even without a Content-Length", async () => {
    const big = new FormData();
    big.set("file", new File([new Uint8Array(4_000_000)], "a.txt", { type: "text/plain" }));
    const body = await new Response(big).arrayBuffer();
    const type = new Response(big).headers.get("content-type")!;
    const chunked = new Request("http://x/", {
      method: "POST",
      headers: { "content-type": type },
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(body));
          c.close();
        },
      }),
      duplex: "half",
    } as RequestInit);
    expect(await status(readLimitedForm(chunked, 1_000_000))).toBe(413);
  });
});

describe("parsePrdUploadForm", () => {
  it("validates fields with Zod and needs a file or text", async () => {
    expect(await status(parsePrdUploadForm(new FormData()))).toBe(400);
    const f = new FormData();
    f.set("text", "# PRD");
    f.set("startDate", "2027-02-01");
    f.set("targetDate", "2027-01-01");
    expect(await status(parsePrdUploadForm(f))).toBe(400);
    const ok = new FormData();
    ok.set("text", "# PRD\n- one");
    ok.set("targetDate", "");
    const parsed = await parsePrdUploadForm(ok);
    expect(parsed.data).toBe("# PRD\n- one");
    expect(parsed.fields.targetDate).toBeUndefined();
  });

  it("refuses a task list that is not a CSV", async () => {
    const f = new FormData();
    f.set("text", "# PRD");
    f.set("tasksCsv", new File(["x"], "tasks.xlsx"));
    expect(await status(parsePrdUploadForm(f))).toBe(415);
  });
});
