import path from "node:path";
import { defineConfig } from "vitest/config";

const TEST_APP_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://reckon_app:app_dev_pw@localhost:5432/reckon_test";
const TEST_OWNER_URL =
  process.env.TEST_DATABASE_OWNER_URL ?? "postgres://reckon_owner:owner_dev_pw@localhost:5432/reckon_test";

// `server-only` throws outside the react-server condition; tests are plain Node.
const alias = {
  "@": path.resolve(__dirname, "src"),
  "server-only": path.resolve(__dirname, "test/stubs/server-only.ts"),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "test/unit/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          include: ["test/integration/**/*.test.ts"],
          environment: "node",
          globalSetup: ["test/integration/global-setup.ts"],
          setupFiles: ["test/integration/per-file-setup.ts"],
          // One shared database; files run one after another.
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 60_000,
          env: {
            NODE_ENV: "test",
            DATABASE_URL: TEST_APP_URL,
            DATABASE_OWNER_URL: TEST_OWNER_URL,
            BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
            ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
            APP_URL: "http://localhost:3000",
            CRON_SECRET: "test-cron-secret-0123456789",
          },
        },
      },
    ],
  },
});
