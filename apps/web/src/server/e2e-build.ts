/**
 * Defined for server code by next.config.ts (`compiler.defineServer`): `true` only in a build made
 * with `RECKON_E2E_BUILD=1 next build` (playwright.config.ts does this into `.next-e2e`), `false`
 * in every other Next build. Code that Next did not compile (the tsx worker, scripts, vitest) has
 * no such identifier at all.
 */
declare const __RECKON_E2E_BUILD__: unknown;

/**
 * True only inside a Next server build made for the e2e suite. Fails closed: no environment
 * variable at runtime can turn it on, in the Next server (the constant is inlined at build time)
 * or in a process Next did not build (the worker runs `NODE_ENV=production` under tsx, where a
 * runtime `process.env.RECKON_E2E_BUILD` check would have been honoured; review R4-1).
 */
export function builtForE2E(): boolean {
  try {
    return __RECKON_E2E_BUILD__ === true;
  } catch {
    return false; // ReferenceError: not compiled by Next
  }
}

/**
 * Test hooks (the sign-in code file, lifted per-IP OTP limits, the fake Notion base URL) run in
 * development and in tests. A production build gets them only when it was built for the e2e suite
 * (builtForE2E); the Docker image and CI never build with RECKON_E2E_BUILD.
 * `scripts/check-e2e-build.ts` builds both ways and checks the compiled server output.
 */
export function testHooksAllowed(): boolean {
  return process.env.NODE_ENV !== "production" || builtForE2E();
}
