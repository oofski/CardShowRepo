# One image for the API, the worker and the migration. The command says which one runs (docs/RUNBOOK.md, "Host").
# trixie and not bookworm: only its setpriv can lock the process that reads the photos of strangers.
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS packages
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY packages/config/package.json packages/config/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/
COPY packages/observability/package.json packages/observability/
COPY packages/payments/package.json packages/payments/
COPY packages/providers/package.json packages/providers/
COPY packages/slab/package.json packages/slab/
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
# Nothing here installs packages, and an attacker should not find the tools for it either.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn* /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn*
WORKDIR /app
COPY --from=packages /app/ ./
COPY . .
ARG RELEASE=
# The last one: a signal opens the debugger of Node, and with it every key.
ENV NODE_ENV=production RELEASE=$RELEASE NODE_OPTIONS=--disable-sigusr1
# All files belong to root, so the app cannot change its own code.
USER node
EXPOSE 3000
# No npm in front: Node has to get the SIGTERM of the host itself.
CMD ["node", "apps/api/src/main.ts"]
