# Deploy Reckon on Firebase App Hosting

Result: a shareable `https://<backend>--<project>.<region>.hosted.app` link that redeploys on every push to `main`.

Costs: App Hosting needs the **Blaze** (pay-as-you-go) plan; light use stays near the free allowance.
Nothing here puts a secret in the repo: every secret lives in Cloud Secret Manager.

## 1. GitHub
The code lives in a **private** repo (the Switzer font licence forbids redistributing the font files).

## 2. Database (Postgres 16)
Reckon needs real Postgres (row-level security, roles, `SECURITY DEFINER` functions).
Recommended: **Neon** (free tier, reachable from App Hosting over TLS with no network setup).

1. Create a Neon project with a database named `reckon` and a role named `reckon_owner`.
2. In the Neon SQL editor, connected as `reckon_owner`, run `docker/postgres/managed-setup.sql`
   with your own long random password for `reckon_app`.
3. Note two connection strings (both with `?sslmode=require`):
   - owner, **direct** host: `postgres://reckon_owner:…@ep-xxx.region.aws.neon.tech/reckon?sslmode=require`
   - app, **pooled** host: `postgres://reckon_app:…@ep-xxx-pooler.region.aws.neon.tech/reckon?sslmode=require`

(Cloud SQL also works but needs VPC egress: add `runConfig.vpcAccess` to `apps/web/apphosting.yaml`.)

## 3. Firebase project and backend
1. console.firebase.google.com → create a project → upgrade to **Blaze**.
2. Build → **App Hosting** → Get started → connect GitHub → pick the repo, branch `main`.
3. **Root directory: `apps/web`**. Runtime: Node.js 22. Automatic rollouts: on.
4. Backend ID: `reckon`. Don't roll out yet (or let the first rollout fail; it needs the secrets).

## 4. Secrets
Install the CLI (`npm i -g firebase-tools`, v14.4+), `firebase login`, then from `apps/web/`:

```bash
firebase use <project-id>
# generate random values with: openssl rand -base64 32
firebase apphosting:secrets:set reckonDatabaseUrl          # app (pooled) connection string
firebase apphosting:secrets:set reckonDatabaseOwnerUrl     # owner (direct) connection string
firebase apphosting:secrets:set reckonBetterAuthSecret     # random
firebase apphosting:secrets:set reckonEncryptionKey        # random (32 bytes base64)
firebase apphosting:secrets:set reckonServerActionsKey     # random (32 bytes base64)
firebase apphosting:secrets:set reckonCronSecret           # random
firebase apphosting:secrets:set reckonAppUrl               # the backend URL, e.g. https://reckon--my-proj.us-central1.hosted.app
```
Answer **yes** when asked to grant the backend access.

## 5. Sign-in (pick at least one, or nobody can sign in in production)
- **Google** (simplest with Firebase): Google Cloud console of the same project → APIs & Services → Credentials →
  OAuth client ID (Web). Authorised redirect URI: `<APP_URL>/api/auth/callback/google`.
  Then `firebase apphosting:secrets:set reckonGoogleClientId` and `reckonGoogleClientSecret`.
- **Email codes** via Resend: verify a sending domain, then set `reckonResendApiKey` and `reckonEmailFrom`
  (e.g. `Reckon <noreply@yourdomain.com>`).
- Optional allowlist: `reckonAllowedEmails` (comma-separated exact addresses).

Uncomment the matching lines at the bottom of `apps/web/apphosting.yaml`, commit, push.

## 6. Roll out
Push to `main` (or "Create rollout" in the console). The build runs the database migrations first
(`RECKON_MIGRATE_ON_BUILD=1`), then `next build`. Open the backend URL.

Optional demo data (clearly labelled "Demo"): from your machine,
`DATABASE_OWNER_URL=<owner url> DATABASE_URL=<app url> SEED_TODAY=$(date +%F) pnpm --filter @reckon/web db:seed`.

## 7. Daily jobs
App Hosting has no always-on worker, so `JOBS_MODE=inline` runs recomputes in the request that caused
them. The daily snapshot, Notion poll, weekly digest and monthly score freeze are called by
**Cloud Scheduler** (same project):

| Job | Schedule (UTC) | URL |
|---|---|---|
| snapshots.daily | `15 0 * * *` | `POST <APP_URL>/api/cron/snapshots.daily` |
| notion.poll | `*/15 * * * *` | `POST <APP_URL>/api/cron/notion.poll` |
| digest.weekly | `0 7 * * 1` | `POST <APP_URL>/api/cron/digest.weekly` |
| scores.monthly | `0 2 1,2 * *` | `POST <APP_URL>/api/cron/scores.monthly` |

Each with header `Authorization: Bearer <CRON_SECRET>`.

## Troubleshooting
- Build fails at "migrate": check `reckonDatabaseOwnerUrl` (direct host, `sslmode=require`).
- Build fails installing packages: App Hosting officially documents Nx/Turborepo monorepos; this is a
  plain pnpm workspace. If the build can't resolve `@reckon/metrics`, set the root directory to the repo
  root and add `scripts.buildCommand: pnpm --filter @reckon/web build` and
  `scripts.runCommand: pnpm --filter @reckon/web start` to `apphosting.yaml` (moved to the repo root).
- "Sign-in by code is unavailable": no Resend key in production; use Google or add Resend.
