import { createServer, type Server } from "node:http";
import { createMockNotion, IDS } from "../../test/support/notion-mock";

/**
 * A local stand-in for api.notion.com, for e2e runs. It serves the same in-memory mock the
 * integration tests use (test/support/notion-mock.ts: one database, six task rows, a status
 * property with groups), over HTTP, so the dev server's real Notion client talks to it.
 *
 * Start the dev server with NOTION_API_BASE pointing here (env.ts refuses that variable in
 * production):
 *
 *   pnpm exec tsx e2e/helpers/fake-notion.ts            # listens on FAKE_NOTION_PORT or 3399
 *   NOTION_API_BASE=http://localhost:3399 pnpm dev --port 3300
 *
 * The spec also starts it in-process when nothing answers on the port.
 */

export const FAKE_NOTION_PORT = Number(process.env.FAKE_NOTION_PORT ?? 3399);
export const FAKE_NOTION_TOKEN = "secret_test_token_123456";
export const FAKE_DB_URL = `https://www.notion.so/acme/Project-tracker-${IDS.db.replace(/-/g, "")}`;

export function startFakeNotion(port = FAKE_NOTION_PORT): Promise<Server> {
  const mock = createMockNotion();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        if (req.url === "/__health") {
          res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
          return;
        }
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
        const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
        const r = await mock.fetch(`http://localhost:${port}${req.url ?? "/"}`, { method: req.method, headers, body });
        res.writeHead(r.status, Object.fromEntries(r.headers.entries())).end(await r.text());
      })();
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => resolve(server));
  });
}

/** True when something answers /__health on the port. */
export async function fakeNotionUp(port = FAKE_NOTION_PORT): Promise<boolean> {
  try {
    const r = await fetch(`http://localhost:${port}/__health`);
    return r.ok;
  } catch {
    return false;
  }
}

/** Uses a running fake, or starts one in this process. A parallel worker may win the race; that is fine. */
export async function ensureFakeNotion(port = FAKE_NOTION_PORT): Promise<void> {
  if (await fakeNotionUp(port)) return;
  try {
    const s = await startFakeNotion(port);
    s.unref();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
  }
}

if (process.argv[1] && /fake-notion\.ts$/.test(process.argv[1])) {
  void startFakeNotion().then(() => {
    console.info(`fake Notion API on http://localhost:${FAKE_NOTION_PORT} (token ${FAKE_NOTION_TOKEN}, database ${FAKE_DB_URL})`);
  });
}
