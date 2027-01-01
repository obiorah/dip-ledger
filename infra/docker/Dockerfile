# syntax=docker/dockerfile:1
# The images of staging and production, one target each: api, worker, web and admin (docs/STAGING.md).
# The api image also runs the migrations. Build from the repository's root:
#   docker build -f infra/docker/Dockerfile --target api .

# The Node version of .nvmrc, pinned to one release. Raise it here and in .nvmrc together.
FROM docker.io/library/node:24.24.0-bookworm-slim AS node
ENV NEXT_TELEMETRY_DISABLED=1

# ---- Packages: this layer is made again only when the lockfile changes.
FROM node AS packages
RUN npm install --global --no-audit --no-fund pnpm@10.6.5
WORKDIR /fetch
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
# Only pnpm's store is wanted of this: every later install takes from it what it needs.
RUN pnpm fetch && rm -rf node_modules
WORKDIR /repo

FROM packages AS source
COPY . .
# The station app is not built here, so its packages are left out.
RUN pnpm install --offline --frozen-lockfile --filter api... --filter worker... --filter web... --filter admin...
RUN pnpm --filter '@dip-ledger/*' --filter '!@dip-ledger/config' --if-present run build

# ---- API and worker: one tree of files, as the worker runs the API's services
FROM source AS server-build
RUN pnpm --filter api run build && pnpm --filter worker run build
# NFR-13: which version an error came from. The API and the worker read it when they start.
RUN node scripts/release.mjs > /repo/RELEASE

# What they need to run, from the same lockfile, without the tools that build them.
FROM packages AS server-tree
COPY . .
# Drizzle and Better Auth name React Native, Next.js and build tools as optional companions, and pnpm brings the
# station app's and the web's. The server loads none of them, and they are two thirds of the size.
RUN pnpm install --prod --offline --frozen-lockfile --filter api... --filter worker... \
  && (cd node_modules/.pnpm && rm -rf @op-engineering+* react-native@* @react-native+* hermes-* expo@* expo-* @expo+* \
    react-devtools-core@* fb-dotslash@* metro* next@* @next+* lightningcss* typescript@* \
    @typescript-eslint+* typescript-eslint@* eslint* @eslint* rolldown@* @rolldown+* vite@* vitest@* @vitest+* jsdom@* parse5@* \
    drizzle-kit@* esbuild@* @esbuild+* @babel+* *-linuxmusl-* *-linux-x64-musl@*) \
  && mkdir -p /app/apps /app/packages \
  && cp -a node_modules package.json /app/ \
  && cp -a apps/api apps/worker /app/apps/ \
  && cp -a packages/contracts packages/db packages/domain packages/ui packages/config packages/error-reports /app/packages/ \
  && rm -rf /app/apps/*/src /app/apps/*/test /app/packages/*/test /app/packages/contracts/src /app/packages/db/src /app/packages/domain/src /app/packages/error-reports/src
COPY --from=server-build /repo/apps/api/dist /app/apps/api/dist
COPY --from=server-build /repo/apps/worker/dist /app/apps/worker/dist
COPY --from=server-build /repo/RELEASE /app/RELEASE
COPY --from=server-build /repo/packages/error-reports/dist /app/packages/error-reports/dist
COPY --from=server-build /repo/packages/contracts/dist /app/packages/contracts/dist
COPY --from=server-build /repo/packages/db/dist /app/packages/db/dist
COPY --from=server-build /repo/packages/domain/dist /app/packages/domain/dist
COPY --from=server-build /repo/packages/ui/dist /app/packages/ui/dist

FROM node AS server
# npm and yarn are not needed to run, and they only bring their own security notices.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn* /usr/local/bin/npm /usr/local/bin/npx \
  /usr/local/bin/corepack /usr/local/bin/yarn*
ENV NODE_ENV=production
WORKDIR /app
USER node

FROM server AS api
COPY --from=server-tree /app /app
WORKDIR /app/apps/api
ENV API_PORT=4000
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --start-interval=1s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.API_PORT).then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

FROM server AS worker
COPY --from=server-tree /app /app
WORKDIR /app/apps/worker
# The worker answers no requests: it touches this file every 15 seconds (apps/worker/src/alive.ts).
ENV ALIVE_FILE=/tmp/alive
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "process.exit(Date.now()-require('fs').statSync(process.env.ALIVE_FILE).mtimeMs<60000?0:1)"]
CMD ["node", "dist/main.js"]

# ---- Web and admin: the API's public address is built into the pages, so each environment builds its own.
FROM source AS web-build
ARG API_URL GLITCHTIP_DSN="" APP_ENVIRONMENT=""
ENV API_URL=$API_URL GLITCHTIP_DSN=$GLITCHTIP_DSN APP_ENVIRONMENT=$APP_ENVIRONMENT NEXT_OUTPUT=standalone
RUN test -n "$API_URL" && RELEASE="$(node scripts/release.mjs)" pnpm --filter web run build

FROM source AS admin-build
ARG API_URL GLITCHTIP_DSN="" APP_ENVIRONMENT=""
ENV API_URL=$API_URL GLITCHTIP_DSN=$GLITCHTIP_DSN APP_ENVIRONMENT=$APP_ENVIRONMENT NEXT_OUTPUT=standalone
RUN test -n "$API_URL" && RELEASE="$(node scripts/release.mjs)" pnpm --filter admin run build

FROM server AS pages
ENV PORT=3000 HOSTNAME=0.0.0.0
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --start-interval=1s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/',{redirect:'manual'}).then((r)=>process.exit(r.status<500?0:1),()=>process.exit(1))"]

FROM pages AS web
COPY --from=web-build /repo/apps/web/.next/standalone ./
COPY --from=web-build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=web-build /repo/apps/web/public ./apps/web/public
CMD ["node", "apps/web/server.js"]

FROM pages AS admin
COPY --from=admin-build /repo/apps/admin/.next/standalone ./
COPY --from=admin-build /repo/apps/admin/.next/static ./apps/admin/.next/static
COPY --from=admin-build /repo/apps/admin/public ./apps/admin/public
CMD ["node", "apps/admin/server.js"]
