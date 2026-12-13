import path from "node:path";
import type { NextConfig } from "next";

const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.googleusercontent.com",
  "font-src 'self'",
  "connect-src 'self'",
  // Nothing in the app starts a worker or service worker (the generated covers that used one were removed in E4).
  "worker-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: process.env.NODE_ENV === "production" ? `${csp}; upgrade-insecure-requests` : csp.replace("script-src 'self' 'unsafe-inline'", "script-src 'self' 'unsafe-inline' 'unsafe-eval'") },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  // The e2e suite builds into its own folder so it never overwrites (or ships) the real build.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  compiler: {
    // Inlined into server code at build time: only a build made with RECKON_E2E_BUILD=1 turns on
    // the test hooks in production mode (src/server/e2e-build.ts). Nothing set on a running
    // server, or on the tsx worker (which Next does not compile), can turn them on.
    defineServer: { __RECKON_E2E_BUILD__: process.env.RECKON_E2E_BUILD === "1" },
  },
  outputFileTracingRoot: path.join(__dirname, "../.."),
  transpilePackages: ["@reckon/metrics"],
  cacheComponents: true,
  partialPrefetching: true,
  devIndicators: false,
  ...(process.env.DEPLOYMENT_ID ? { deploymentId: process.env.DEPLOYMENT_ID } : {}),
  turbopack: {
    root: path.join(__dirname, "../.."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/s/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex" }, { key: "Cache-Control", value: "private, no-store" }] },
    ];
  },
};

export default nextConfig;
