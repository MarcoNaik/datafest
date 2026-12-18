# Next.js 16 + Embedded Convex Example

Embed DataFest directly inside an existing Next.js 16 + Convex application with real-time `watchQuery` subscriptions, scheduled compaction crons, SSRF-hardened Node actions, 69 MCP tools on `/api/mcp`, and `AccountsAddon` + `Person360Drawer` joined via `createConvexUserBridge`.

## Packages: Workspace vs. Published

`package.json` pins `convex`, `@datafest/core`, `@datafest/engine`, `@datafest/sdk`, `@datafest/adapter-convex`, and `@datafest/mcp` to `^0.1.0` for standalone apps installing published packages from npm. When running inside this monorepo before npm publishing, change `@datafest/*` versions in `package.json` to `"workspace:*"`, add `"examples/nextjs-convex"` to the root `package.json` `"workspaces"` array, and run `bun install`.

## Files

- `convex/schema.ts`: Spreads `defineDataFestTables({ includeAuthUsers: false })` alongside `hostUsers` and `hostAccounts`.
- `convex/lib/host.ts`: Defines `hostAuth` (`ConvexAuthHost`) and `hostUserBridge` (`createConvexUserBridge`).
- `convex/datafest.ts`: Exports `defineDataFestConvexFunctions()` queries, mutations, actions, compaction handlers, and internal host bridge queries.
- `convex/datafestNode.ts`: `"use node";` actions module exporting `verifyWebhookUrl`, `safeFetch`, `dispatchWebhook`, `dispatchEmail`, and `saveAlert`.
- `convex/http.ts`: HTTP router mounting `/api/*`, `/js/*`, `/.well-known/*`, `/api/mcp`, and `/api/chatgpt/mcp` via `createConvexHttpHandlers`.
- `convex/crons.ts`: Hourly `compactDirtyRollups`, 6-hour `purgeExpiredAuthSessionsInternal`, and weekly `runScheduledReports`.
- `lib/DataFestProvider.tsx`: React provider initializing `createConvexDashboardClient`.

## Setup

1. Set the required Convex encryption key, plus optional server variables read by `convex/http.ts`:

```bash
npx convex env set DATAFEST_ENCRYPTION_KEYS "v1=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"

# Optional:
npx convex env set DATAFEST_COOKIELESS_SALT "$(openssl rand -hex 24)"
npx convex env set DATAFEST_FX_API_URL "https://fx.example.com/rates"
npx convex env set DATAFEST_PUBLIC_URL "https://app.example.com"
```

- `DATAFEST_COOKIELESS_SALT`: server-side daily salt for cookieless visitor hashing.
- `DATAFEST_FX_API_URL`: HTTP FX rate endpoint base URL (falls back to built-in `StubFxRateProvider` when unset).
- `DATAFEST_PUBLIC_URL`: canonical origin used for OAuth 2.1 and MCP metadata.

2. Set Next.js client environment variables in `.env.local`:

```dotenv
NEXT_PUBLIC_CONVEX_URL=https://your-deployment.convex.cloud
NEXT_PUBLIC_CONVEX_SITE_URL=https://your-deployment.convex.site
NEXT_PUBLIC_DATAFEST_WEBSITE_ID=dfid_your_site_id
```

3. Run `npx convex dev` to deploy the schema and functions. Once generated types exist, you can switch `anyApi.datafest` / `anyApi.datafestNode` to `api.datafest` / `api.datafestNode` and `internal.datafest` / `internal.datafestNode` from `./_generated/api`.

4. Point `<DataFestScript />`, MCP clients, and payment webhooks to your `.convex.site` origin:
   - Script: `https://your-deployment.convex.site/js/script.js`
   - Ingest: `https://your-deployment.convex.site/api/events`
   - MCP: `https://your-deployment.convex.site/api/mcp`
   - Webhooks: `https://your-deployment.convex.site/api/webhooks/payments/<provider>?websiteId=<websiteId>`
