#!/usr/bin/env bash
# Run Reckon locally on a Mac (Apple silicon or Intel).
#
#   cd reckon && ./start-mac.sh
#
# First run: installs Node 22, pnpm and Postgres 16 with Homebrew if they are missing, creates the
# database and its two roles, writes apps/web/.env.local with fresh random secrets, applies the
# migrations, adds the labelled demo project, then starts the app at http://localhost:3000.
# Later runs: makes sure Postgres is running and starts the app. Safe to run again at any time.
# Stop the app with Ctrl+C. Postgres keeps running in the background
# (brew services stop postgresql@16 to stop it).
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
ENV_FILE="$ROOT/apps/web/.env.local"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "this script is for macOS. On Linux, follow 'Run it locally' in README.md."

# Homebrew ---------------------------------------------------------------------------------------
if ! command -v brew >/dev/null 2>&1; then
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && eval "$("$b" shellenv)"; done
fi
command -v brew >/dev/null 2>&1 || die "Homebrew is not installed. Install it from https://brew.sh (one command, asks for your Mac password), then run ./start-mac.sh again."

# Node 22+ ---------------------------------------------------------------------------------------
node_major() { node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'; }
if ! command -v node >/dev/null 2>&1 || [ "$(node_major)" -lt 22 ]; then
  say "Installing Node 22"
  brew list node@22 >/dev/null 2>&1 || brew install node@22
  export PATH="$(brew --prefix node@22)/bin:$PATH"
fi
say "Node $(node -v)"

# pnpm (the version pinned in package.json, through corepack) ------------------------------------
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
if ! command -v pnpm >/dev/null 2>&1; then
  say "Enabling pnpm"
  if command -v corepack >/dev/null 2>&1; then
    corepack enable --install-directory "$(dirname "$(command -v node)")" 2>/dev/null || corepack enable
  fi
  command -v pnpm >/dev/null 2>&1 || npm install -g pnpm@10
fi


# Postgres 16 ------------------------------------------------------------------------------------
if ! brew list postgresql@16 >/dev/null 2>&1; then
  say "Installing Postgres 16"
  brew install postgresql@16
fi
PG_BIN="$(brew --prefix postgresql@16)/bin"
export PATH="$PG_BIN:$PATH"
if ! pg_isready -h localhost -p 5432 -q; then
  say "Starting Postgres"
  brew services start postgresql@16
  for _ in $(seq 1 30); do pg_isready -h localhost -p 5432 -q && break; sleep 1; done
fi
pg_isready -h localhost -p 5432 -q || die "Postgres is not answering on localhost:5432. If another Postgres (Postgres.app, Docker) uses that port, stop it and run this again."

say "Creating the database and roles (skipped if they exist)"
POSTGRES_USER="$(whoami)" PGHOST=localhost bash docker/postgres/init.sh >/dev/null

# Packages ---------------------------------------------------------------------------------------
say "Installing packages (first run takes a few minutes)"
pnpm install --frozen-lockfile

# Settings ---------------------------------------------------------------------------------------
FIRST_RUN=0
if [ ! -f "$ENV_FILE" ]; then
  FIRST_RUN=1
  say "Writing apps/web/.env.local with new random secrets"
  rnd() { openssl rand -base64 32; }
  umask 077
  cat >"$ENV_FILE" <<EOF
# Written by start-mac.sh for local use on this Mac. Keep this file private.
DATABASE_URL=postgres://reckon_app:app_dev_pw@localhost:5432/reckon
DATABASE_OWNER_URL=postgres://reckon_owner:owner_dev_pw@localhost:5432/reckon
APP_URL=http://localhost:3000
BETTER_AUTH_URL=http://localhost:3000
BETTER_AUTH_SECRET=$(rnd)
ENCRYPTION_KEY=$(rnd)
CRON_SECRET=$(openssl rand -hex 24)
# Empty: anyone can sign in. Sign-in codes are printed in this terminal (no email is sent).
ALLOWED_EMAILS=
RESEND_API_KEY=
EMAIL_FROM=Reckon <onboarding@resend.dev>
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
# Optional: paste an Anthropic API key to turn on PRD parsing with Claude.
ANTHROPIC_API_KEY=
# Optional: a Notion internal integration token to import from Notion.
NOTION_TOKEN=
JOBS_MODE=inline
FEATURE_PHASE2=false
EOF
fi

say "Applying database migrations"
(cd apps/web && pnpm db:migrate)

if [ "$FIRST_RUN" = 1 ]; then
  say "Adding the demo project (labelled \"Demo\", fictional people)"
  (cd apps/web && pnpm db:seed)
fi

# Run --------------------------------------------------------------------------------------------
say "Starting Reckon at http://localhost:3000"
cat <<'EOF'

  Sign in:  type any email address, then look in THIS terminal for a line containing
            "email:dev" - it holds your 6-digit sign-in code (no email is actually sent).
            To look around the demo project, sign in as  demo@reckon.local

  Stop:     press Ctrl+C here.   Start again later:  ./start-mac.sh

EOF
( for _ in $(seq 1 120); do
    curl -fs -o /dev/null http://localhost:3000/api/health && { open http://localhost:3000; exit 0; }
    sleep 1
  done ) &
exec pnpm dev
