---
name: setup-datafest
description: Installs, configures, and embeds DataFest analytics across Docker, Next.js (Drizzle PostgreSQL or Convex), Astro, Remix, Vite, and Expo apps, and verifies live telemetry and historical imports. Use when setting up DataFest, integrating @datafest/sdk or @datafest/adapter-* packages, configuring webhooks or MCP tools, or running datafest setup, import, and verify.
---

# Setup DataFest

Choose the integration path that matches the target stack, wire environment variables and routes, then run `datafest verify`.

## 1. Standalone Docker (PostgreSQL 16 or SQLite)

```bash
cp .env.example .env
echo "DATAFEST_ENCRYPTION_KEYS=v1=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')" >> .env
echo "DATAFEST_SESSION_SECRET=$(openssl rand -hex 32)" >> .env
echo "DATAFEST_COOKIELESS_SALT=$(openssl rand -hex 24)" >> .env
docker compose up -d --build
curl -fsS http://localhost:3000/api/health
```

For zero-Postgres SQLite on port `3001`, run `docker compose --profile sqlite up -d --build datafest-sqlite`. Open `http://localhost:3000/onboarding` to create the owner account and first website.

## 2. Next.js + Drizzle (PostgreSQL)

1. Run `bunx datafest setup apply --mode drizzle --owner-user-id <hostUserId> --mint-token` (or scaffold files per [REFERENCE.md](REFERENCE.md)).
2. Define `defineDataFestPgSchema({ tablePrefix: "df_", includeAuthUsers: false })` in `db/schema.ts` and push with `npx drizzle-kit push`.
3. Wire `createDrizzleAnalyticsStore`, `EmbeddedAuthAdapter`, `createDrizzleUserBridge`, `createNodeSsrfGuards`, `createMcpHttpExecutor`, and `createDataFestHandler` in `lib/datafest.ts`.
4. Mount `app/api/datafest/[[...slug]]/route.ts` with `runtime = "nodejs"` and `dynamic = "force-dynamic"`.
5. Add `<DataFestScript websiteId={process.env.NEXT_PUBLIC_DATAFEST_WEBSITE_ID!} apiUrl="/api/datafest/events" src="/api/datafest/js/script.js" />` and `<NextPageviewTracker />` from `@datafest/sdk/next` to `app/layout.tsx`.

## 3. Next.js + Convex

1. Spread `...defineDataFestTables({ includeAuthUsers: false })` from `@datafest/adapter-convex/schema` into `convex/schema.ts`.
2. Isolate `"use node";` inside `convex/datafestNode.ts` exporting `defineDataFestConvexNodeActions` (never place `"use node";` in `schema.ts`, `datafest.ts`, or `http.ts`).
3. Export queries, mutations, and actions via `defineDataFestConvexFunctions` in `convex/datafest.ts`, mount `createConvexHttpHandlers` in `convex/http.ts`, and schedule rollup compaction plus session cleanup in `convex/crons.ts`.
4. Set `DATAFEST_ENCRYPTION_KEYS` via `npx convex env set`, run `npx convex dev`, wrap the client with `createConvexDashboardClient`, and point `<DataFestScript />` to `https://<deployment>.convex.site/js/script.js` and `/api/events`.

## 4. Astro, Remix, Vite, or Static HTML

- **Zero-bundle script**: Add the pre-queue snippet for `window.datafest` and `<script defer data-website-id="dfid_..." data-api-url="https://<host>/api/events" src="https://<host>/js/script.js"></script>` in the root document layout. Use `data-fest-goal="name"` and `data-fest-scroll="name"` for declarative goals.
- **Bundled SPA / React**: Call `initDataFest({ websiteId, apiUrl, autoCapturePageviews: true })` from `@datafest/sdk/browser`, or wrap the app in `<DataFestProvider />` from `@datafest/sdk/react` and fire goals with `useTrackGoal()`.
- **AI Crawler middleware**: Call `trackAICrawlerRequest` or `createExpressAICrawlerMiddleware` from `@datafest/sdk/crawler`.

## 5. Expo / React Native

1. Install `@datafest/sdk`, `@react-native-async-storage/async-storage`, and `@react-native-community/netinfo`.
2. Set `EXPO_PUBLIC_DATAFEST_WEBSITE_ID`, `EXPO_PUBLIC_DATAFEST_DOMAIN`, and `EXPO_PUBLIC_DATAFEST_API_URL` (`http://10.0.2.2:3000/api/events` on Android emulator, LAN IP on device).
3. Wrap the root component in `<DataFestProvider />` from `@datafest/sdk/react-native` with `createAsyncStorageAdapter(AsyncStorage)` and `createNetInfoAdapter(NetInfo)`. Track views with `useDataFestScreen("Paywall")` (emits `datafest://ios/Paywall` or `datafest://android/Paywall`) and goals with `useDataFestTrack()`.

## 6. CLI `setup`, `import`, and `verify`

Invoke `bunx datafest ...` (or `bun <repo>/packages/cli/src/bin.ts ...` inside a monorepo checkout):

```bash
bunx datafest setup detect --json
bunx datafest setup apply --mode standalone --db sqlite --mint-token
bunx datafest import --source json --from ./export-dir --dry-run
bunx datafest import --source json --from ./export-dir
bunx datafest verify --json
```

Use `datafest setup rollback` to restore `.datafest/backups/` snapshots, `datafest import --source plausible_zip|csv`, and `datafest tokens mint --scope account|website|management|notes|bot` for headless token creation.

## Detailed Reference

Read [REFERENCE.md](REFERENCE.md) for package exports, environment variables, all 29 `CANONICAL_TOKEN_SCOPES`, payment webhook routes, REST contracts, and MCP setup.
