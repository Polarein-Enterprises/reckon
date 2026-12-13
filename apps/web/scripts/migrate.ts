import { config } from "dotenv";
import { runMigrations } from "../src/db/migrate";

config({ path: ".env.local", quiet: true });

const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  console.error("DATABASE_OWNER_URL is not set. Migrations run as the owner role, not the app role.");
  process.exit(1);
}

runMigrations(url)
  .then(() => console.info("migrations applied, RLS and grants re-applied"))
  .catch((err) => {
    console.error("migration failed:", err);
    process.exit(1);
  });
