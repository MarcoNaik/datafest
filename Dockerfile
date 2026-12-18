FROM oven/bun:1-alpine AS deps
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json ./
COPY apps/web/package.json ./apps/web/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/sdk/package.json ./packages/sdk/package.json
COPY packages/engine/package.json ./packages/engine/package.json
COPY packages/adapter-sql/package.json ./packages/adapter-sql/package.json
COPY packages/adapter-drizzle/package.json ./packages/adapter-drizzle/package.json
COPY packages/adapter-convex/package.json ./packages/adapter-convex/package.json
COPY packages/mcp/package.json ./packages/mcp/package.json
COPY packages/cli/package.json ./packages/cli/package.json

RUN bun install --frozen-lockfile

FROM deps AS builder
WORKDIR /app

RUN apk add --no-cache nodejs

COPY packages ./packages
COPY apps/web ./apps/web

ENV NEXT_TELEMETRY_DISABLED=1
RUN bun run --cwd apps/web build \
  && mkdir -p apps/web/.next/standalone/apps/web/.next \
  && cp -r apps/web/public apps/web/.next/standalone/apps/web/public \
  && cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static \
  && rm -rf apps/web/.next/cache

FROM oven/bun:1-alpine AS runner
WORKDIR /app

RUN addgroup -S datafest \
  && adduser -S datafest -G datafest \
  && mkdir -p /data /app/data \
  && chown -R datafest:datafest /data /app

ENV NODE_ENV=production \
  NEXT_TELEMETRY_DISABLED=1 \
  HOSTNAME=0.0.0.0 \
  PORT=3000 \
  DATAFEST_SQLITE_PATH=/data/datafest.db

COPY --from=builder --chown=datafest:datafest /app/apps/web/.next/standalone ./

USER datafest
EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "--bun", "apps/web/server.js"]
