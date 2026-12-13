#!/usr/bin/env bash
# Creates the two Reckon roles and databases. Idempotent.
# Runs from the postgres image's /docker-entrypoint-initdb.d on first boot,
# and from CI against a service container (PGHOST/PGUSER set by the caller).
set -euo pipefail

OWNER_PW="${RECKON_OWNER_PASSWORD:-owner_dev_pw}"
APP_PW="${RECKON_APP_PASSWORD:-app_dev_pw}"
SUPERUSER="${POSTGRES_USER:-postgres}"

psql -v ON_ERROR_STOP=1 --username "$SUPERUSER" --dbname postgres \
  -v owner_pw="$OWNER_PW" -v app_pw="$APP_PW" <<'SQL'
SELECT format('CREATE ROLE reckon_owner LOGIN PASSWORD %L', :'owner_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reckon_owner') \gexec
SELECT format('CREATE ROLE reckon_app LOGIN NOBYPASSRLS PASSWORD %L', :'app_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reckon_app') \gexec
SELECT 'CREATE DATABASE reckon OWNER reckon_owner'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'reckon') \gexec
SELECT 'CREATE DATABASE reckon_test OWNER reckon_owner'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'reckon_test') \gexec
GRANT CONNECT ON DATABASE reckon, reckon_test TO reckon_app;
SQL
