-- One-time setup on a managed Postgres (Neon, Cloud SQL, Supabase…), run as the database's
-- admin/owner role in the SQL editor. Replace the password placeholder first; never commit it.
-- The app connects as reckon_app: it owns nothing and cannot bypass row-level security.
CREATE ROLE reckon_app LOGIN NOBYPASSRLS PASSWORD 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD';
GRANT CONNECT ON DATABASE reckon TO reckon_app;
-- Migrations (`pnpm db:migrate`, or the App Hosting build) run as the owner role and grant
-- reckon_app exactly what it needs; see drizzle/0001_rls_roles_functions.sql.
