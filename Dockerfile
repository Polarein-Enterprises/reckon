# syntax=docker/dockerfile:1.7
# Reckon: one image, three roles (app, worker, migrate).
#   docker build --target app    -t reckon-app .
#   docker build --target worker -t reckon-worker .
# Needs `output: "standalone"` and `outputFileTracingRoot: <repo root>` in
# apps/web/next.config.ts (frontend-developer request in ARCHITECTURE/REVIEW).

ARG NODE_VERSION=22.23.5
ARG PNPM_VERSION=10.28.0

# ---------- base ----------
FROM node:${NODE_VERSION}-bookworm-slim AS base
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1 \
    CI=1
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate
WORKDIR /repo

# ---------- deps: fetch once per lockfile change ----------
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm fetch --frozen-lockfile
COPY apps/web/package.json apps/web/package.json
COPY packages/metrics/package.json packages/metrics/package.json
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --offline

# ---------- build ----------
FROM deps AS build
COPY . .
# Optional, for multi-instance deploys: a stable Server Actions key.
#   docker build --secret id=next_sa_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY .
# Build-time env must not need real secrets: env validation is skipped during
# `next build` (NEXT_PHASE=phase-production-build).
RUN --mount=type=secret,id=next_sa_key,required=false \
    if [ -f /run/secrets/next_sa_key ]; then \
      export NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="$(cat /run/secrets/next_sa_key)"; \
    fi; \
    pnpm --filter @reckon/web build \
 && rm -f apps/web/.next/standalone/.env* apps/web/.next/standalone/apps/web/.env*

# ---------- worker / migrate: full workspace + tsx ----------
# Jobs import src/server/* (which imports "server-only"), so they run with the
# react-server export condition.
FROM deps AS worker
COPY . .
RUN groupadd --system --gid 1001 reckon && useradd --system --uid 1001 --gid reckon reckon \
 && chown -R reckon:reckon /repo/apps/web
USER reckon
WORKDIR /repo/apps/web
ENV NODE_ENV=production
CMD ["node", "--conditions=react-server", "--import", "tsx", "scripts/worker.ts"]

# ---------- app: minimal standalone runtime ----------
FROM node:${NODE_VERSION}-bookworm-slim AS app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
RUN groupadd --system --gid 1001 reckon && useradd --system --uid 1001 --gid reckon reckon
COPY --from=build --chown=reckon:reckon /repo/apps/web/.next/standalone ./
COPY --from=build --chown=reckon:reckon /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=reckon:reckon /repo/apps/web/public ./apps/web/public
USER reckon
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
