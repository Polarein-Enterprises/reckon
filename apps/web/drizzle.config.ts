import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";

config({ path: ".env.local", quiet: true });

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_OWNER_URL ?? "postgres://reckon_owner:owner_dev_pw@localhost:5432/reckon",
  },
  strict: true,
  verbose: true,
});
