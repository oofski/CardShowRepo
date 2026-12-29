# The web app. It knows no secret: everybody can read all of its settings (src/server/settings.ts).
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/web/package.json apps/web/
COPY packages/domain/package.json packages/domain/
COPY packages/slab/package.json packages/slab/
# With the root, because TypeScript is there. Next would install a package that it misses by itself, whatever the lockfile
# says. So the build has no network.
RUN npm ci --workspace @app/web --include-workspace-root --no-audit --no-fund
COPY . .
# CI has checked the types.
ENV NEXT_TELEMETRY_DISABLED=1 SKIP_TYPES=1
RUN --network=none npm run build --workspace @app/web

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
# Nothing here installs packages, and an attacker should not find the tools for it either.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn* /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn*
WORKDIR /app
# Next leaves the two others out of what a server needs, because a host can also send them itself.
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static apps/web/.next/static
COPY --from=build /app/apps/web/public apps/web/public
ARG RELEASE=
# As in the other image. The address that Next listens on is that of the container. A connection waits for the next request
# as long as one to the API: with the 5 seconds of Node a host often used one in the moment in which we closed it.
ENV NODE_ENV=production RELEASE=$RELEASE NODE_OPTIONS=--disable-sigusr1 NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 KEEP_ALIVE_TIMEOUT=72000
# All files belong to root, so the app cannot change its own code.
USER node
EXPOSE 3000
# No npm in front: Node has to get the SIGTERM of the host itself.
CMD ["node", "apps/web/server.js"]
