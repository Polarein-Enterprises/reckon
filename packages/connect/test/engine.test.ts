import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { engineServer } from "../server/engine";
import { buildReport } from "../src/index";
import { tracked } from "./make";

const KEY = "a-test-key-of-enough-length";
let server: Awaited<ReturnType<typeof engineServer>>;
let base = "";
beforeAll(async () => {
  server = await engineServer({ key: KEY });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
const post = (body: string, headers: Record<string, string> = {}) => fetch(`${base}/v1/report`, { method: "POST", body, headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, ...headers } });

describe("Reckon as a service", () => {
  it("gives the same report as the engine itself", async () => {
    const s = tracked(40);
    const r = await post(JSON.stringify(s));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(JSON.parse(JSON.stringify(buildReport(s))));
  });
  it("turns away a wrong key, a page, something that is not a sheet, and other paths", async () => {
    const s = JSON.stringify(tracked(5));
    expect((await post(s, { authorization: "Bearer nope" })).status).toBe(401);
    expect((await post(s, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post("{")).status).toBe(400);
    expect((await post("{}")).status).toBe(400);
    expect((await fetch(`${base}/v1/report`)).status).toBe(405);
    expect((await fetch(`${base}/etc`)).status).toBe(404);
    expect((await post(s)).headers.get("access-control-allow-origin")).toBeNull();
  });
  it("serves the drawing code to a page of another address, without the models", async () => {
    const js = await fetch(`${base}/ui.js`);
    expect(js.headers.get("access-control-allow-origin")).toBe("*");
    const text = await js.text();
    expect(text).toMatch(/export\s*\{/);
    expect(text.length).toBeLessThan(400_000);
    expect(await (await fetch(`${base}/ui.css`)).text()).toContain(".rk");
    expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ ok: true });
  });
});
