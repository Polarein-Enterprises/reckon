#!/bin/sh
# `pnpm build`. On Firebase App Hosting (RECKON_MIGRATE_ON_BUILD=1, DATABASE_OWNER_URL available at
# build time only) migrations run first, so a rollout never serves code ahead of its schema.
set -e
if [ "${RECKON_MIGRATE_ON_BUILD:-}" = "1" ]; then
  if [ -z "${DATABASE_OWNER_URL:-}" ]; then echo "RECKON_MIGRATE_ON_BUILD=1 but DATABASE_OWNER_URL is not set" >&2; exit 1; fi
  pnpm exec tsx scripts/migrate.ts
fi
exec next build
