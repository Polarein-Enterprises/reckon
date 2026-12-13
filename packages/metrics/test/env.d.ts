// Minimal ambient types for the test files. The package itself compiles against ES2022 only (no DOM, no Node), so
// that it runs unchanged in a browser, a Web Worker or on the server.
interface ImportMeta {
  glob<T = unknown>(pattern: string, options: { eager: true; import?: string }): Record<string, T>;
}
declare const performance: { now(): number };
declare const console: { log(...args: unknown[]): void };
declare const process: { env: Record<string, string | undefined> };
