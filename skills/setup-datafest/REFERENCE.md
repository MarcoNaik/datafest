# Setup DataFest Reference

## 1. Package Exports

| Package / Subpath | Key Exports |
| --- | --- |
| `@datafest/core` | `CANONICAL_TOKEN_SCOPES`, `SITE_KEY_DEFAULT_SCOPES`, `VISITOR_COOKIE` (`datafest_visitor_id`), `IGNORE_COOKIE` (`datafest_ignore`), `CRAWLERS`, `classifyCrawler`, `majorToMinor`, `minorToMajor`, `AnalyticsStore`, `AuthAdapter`, `UserBridgeAdapter`, `PaymentAdapter`, `DashboardClient`. |
| `@datafest/engine` | `createDataFestHandler`, `CachedHttpFxRateProvider`, `StubFxRateProvider`, `StaticFxRateProvider`, `createPbkdf2PasswordHasher`, `createDefaultPaymentAdapters`, `runJsonImport`, `runPlausibleZipImport`, `runCsvImport`, `rollbackImportRun`, `seedSyntheticWorkspace`. |
| `@datafest/sdk/browser` | `initDataFest`, `createDataFestClient`, `getDataFestClient`, `track`, `trackPageview`, `identify`, `flush`, `reset`, `setConsent`, `setOptOut`, `buildCrossDomainUrl`, `localStorageAdapter`, `memoryStorageAdapter`. |
| `@datafest/sdk/react` | `DataFestProvider`, `useDataFest`, `useTrackGoal`. |
| `@datafest/sdk/next` | `DataFestScript`, `NextPageviewTracker`, `createDataFestProxy`. |
| `@datafest/sdk/react-native` | `DataFestProvider`, `createReactNativeClient`, `buildMobileScreenPath`, `createAsyncStorageAdapter`, `createNetInfoAdapter`, `useDataFest`, `useDataFestScreen`, `useDataFestTrack`. |
| `@datafest/sdk/server` | `createServerTracker`, `DataFestServerError`. |
| `@datafest/sdk/crawler` | `detectCrawler`, `classifyCrawler`, `createCrawlerIpVerifier`, `trackAICrawlerRequest`, `trackAICrawlerResponse`, `withAICrawlerTracking`, `createExpressAICrawlerMiddleware`. |
| `@datafest/sdk/ssrf` | `createNodeSsrfGuards`, `createNodeWebhookUrlVerifier`, `createNodePinnedWebhookDispatcher`, `createNodeSafeUrlFetcher`, `isPublicRoutableIp`. |
| `@datafest/sdk/assets` | `scriptAssets` (`script.js`, `script.hash.js`, `script.cookieless.js`). |
| `@datafest/adapter-sql` | `createSqliteStore`, `createLibsqlStore`, `createPostgresStore`, `StandaloneAuthAdapter`, `DemoUserBridge`, `MANDATORY_TABLE_NAMES`, `OPTIONAL_AUTH_USERS_TABLE`. |
| `@datafest/adapter-drizzle` | `defineDataFestPgSchema`, `generateDataFestPgDdl`, `ensureDataFestPgSchema`, `createDrizzleAnalyticsStore`, `createDrizzleAuthUserStore`, `createDrizzleUserBridge`. |
| `@datafest/adapter-convex` | Root re-exports plus subpaths `./schema` (`defineDataFestTables`, `resolveConvexTableNames`), `./functions` (`defineDataFestConvexFunctions`), `./node` (`defineDataFestConvexNodeActions`), `./http` (`createConvexHttpHandlers`), `./user-bridge` (`createConvexUserBridge`), `./react` (`createConvexDashboardClient`, `ConvexDashboardClient`). |
| `@datafest/mcp` | `createDataFestMcpServer`, `createMcpHttpExecutor`, `DATAFEST_TOOLS`, `DATAFEST_TOOL_NAMES`, `executeDataFestTool`, `datafest-mcp` stdio binary. |
| `@datafest/cli` | `datafest` CLI binary (`init`, `dev`, `start`, `seed`, `setup`, `import`, `verify`, `tokens`, `login`, `logout`, `whoami`, `config`, `sites`, `query`, `export`, `completion`, `mcp`). |

## 2. Environment Variables

| Variable | Target | Notes |
| --- | --- | --- |
| `DATAFEST_STORAGE_MODE` | Standalone / CLI | `sqlite`, `libsql`, `postgres`, `drizzle`, or `convex`. |
| `DATAFEST_SQLITE_PATH` | Standalone / CLI | Path to `.db` file (default `./datafest.db`). Relative CLI paths resolve against `--dir`. |
| `LIBSQL_URL`, `LIBSQL_AUTH_TOKEN` | Standalone / CLI | LibSQL / Turso endpoint and auth token (`DATAFEST_LIBSQL_AUTH_TOKEN` also works). |
| `DATABASE_URL` | Postgres / Drizzle | PostgreSQL connection string. |
| `TEST_DATABASE_URL` | Test suites | Optional PostgreSQL connection string isolated from runtime `DATABASE_URL`. |
| `DATAFEST_ENCRYPTION_KEYS` | All servers | Comma-separated `<kid>=<base64url-32-byte-key>` keyring for AES-256-GCM secrets. |
| `DATAFEST_SESSION_SECRET` | Standalone | HMAC-SHA256 cookie secret (`>= 16` chars; 32-byte hex recommended). |
| `DATAFEST_COOKIELESS_SALT` | All servers | Daily rotating salt seed for cookieless visitor hashes. |
| `DATAFEST_PUBLIC_URL` | All servers | External base URL for OAuth 2.1 metadata, share URLs, and emails. |
| `DATAFEST_DEFAULT_TIMEZONE` | All servers | Default site IANA timezone (`UTC`). |
| `DATAFEST_DEFAULT_CURRENCY` | All servers | Default site ISO 4217 currency (`USD`). |
| `DATAFEST_TRUSTED_PROXIES` | Standalone / Next.js | Trusted proxy CIDRs or `vercel` / `cloudflare`. |
| `DATAFEST_TRUST_PROXY_HEADERS` | Standalone / Next.js | `true` to parse forwarded client IP headers when peer matches `DATAFEST_TRUSTED_PROXIES`. |
| `DATAFEST_FX_API_URL`, `DATAFEST_FX_OFFLINE` | Engine / CLI | Custom Frankfurter-compatible FX base URL or offline stub toggle. |
| `DATAFEST_MAILER_PROVIDER`, `RESEND_API_KEY`, `DATAFEST_EMAIL_FROM` | Alerts / Digests | Transactional email dispatch via Resend (`DATAFEST_MAILER_PROVIDER=resend`). |
| `DATAFEST_ADMIN_TOKEN`, `DATAFEST_TOKEN`, `DATAFEST_API_KEY`, `DATAFEST_WEBSITE_ID` | CLI / MCP / Web | Bearer token (`dfst_*`) and default website ID. |
| `NEXT_PUBLIC_DATAFEST_WEBSITE_ID`, `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_SITE_URL` | Frontend | Client tracker website ID and Convex URLs. |
| `EXPO_PUBLIC_DATAFEST_WEBSITE_ID`, `EXPO_PUBLIC_DATAFEST_DOMAIN`, `EXPO_PUBLIC_DATAFEST_API_URL` | Expo / RN | Mobile tracker website ID, hostname, and ingest endpoint. |

## 3. Token Prefixes and All 29 `CANONICAL_TOKEN_SCOPES`

| Prefix | Scope Class | Permitted Endpoints |
| --- | --- | --- |
| `dfst_t_` | `account` | `/api/v1/*`, `/api/v1/admin/*`, `/api/mcp` |
| `dfst_k_` | `website` | `/api/v1/goals`, `/api/v1/identify`, `/api/v1/payments`, `/api/v1/analytics/*`, `/api/v1/visitors*` (`403` on `/admin/*`) |
| `dfst_m_` | `management` | `/api/v1/management/websites/{websiteId}/*` |
| `dfst_a_` | `notes` | `/api/v1/admin/websites/{websiteId}/notes*` |
| `dfst_b_` | `bot` | `POST /api/crawler`, `POST /api/ai-crawls` |
| `dfst_o_` | `oauth` | OAuth 2.1 PKCE bearer token (`confirm: true` plus `idempotencyKey` required on MCP writes) |

All 29 scopes exported by `CANONICAL_TOKEN_SCOPES`:

```text
analytics:read        visitors:read         visitors:details
goals:read            goals:write           identify:write
payments:read         payments:write
access-tokens:read    access-tokens:write
account:read          account:write         account-usage:read
websites:read         websites:write
settings:read         settings:write
api-keys:read         api-keys:write
alerts:read           alerts:write
funnels:read          funnels:write
notes:read            notes:write
bot-credentials:read  bot-credentials:write
team:read             team:write
```

`SITE_KEY_DEFAULT_SCOPES`: `goals:write`, `identify:write`, `payments:write`, `analytics:read`, `visitors:read`.

## 4. Payment Webhook Paths and Headers

Point providers to `POST /api/webhooks/payments/<provider>?websiteId=<websiteId>` (prefix with `/api/datafest` when mounted under `app/api/datafest/[[...slug]]/route.ts`):

| Provider | Path Segment | Signature Header |
| --- | --- | --- |
| Stripe | `/api/webhooks/payments/stripe` | `stripe-signature` |
| Lemon Squeezy | `/api/webhooks/payments/lemonsqueezy` | `x-signature` |
| Polar | `/api/webhooks/payments/polar` | `webhook-id`, `webhook-timestamp`, `webhook-signature` |
| Paddle | `/api/webhooks/payments/paddle` | `paddle-signature` |
| Square | `/api/webhooks/payments/square` | `x-square-hmacsha256-signature` |
| Shopify | `/api/webhooks/payments/shopify` | `x-shopify-hmac-sha256` |
| WooCommerce | `/api/webhooks/payments/woocommerce` | `x-wc-webhook-signature` |
| Generic | `/api/webhooks/payments/generic` | `x-datafest-signature`, `x-webhook-signature`, or `Authorization: Bearer <secret>` |

## 5. Common REST and `AccountsAddon` Rules

- `GET /api/v1/analytics/*`: Pass `startAt` and `endAt` as `YYYY-MM-DD` or ISO 8601 UTC (`YYYY-MM-DDTHH:mm:ssZ`). Epoch integer timestamps return `400`.
- `GET /api/v1/analytics/timeseries`: Pass both `interval` (`hour|day|week|month`) and `fields` (comma-separated).
- `POST /api/v1/identify`: Send `{ user_id, datafest_visitor_id, name?, image?, ...flatTraits }` with flat primitive values (no nested `metadata: {}` object).
- `AccountsAddon` BFF routes under `/api/dashboard/accounts*`: `/overview`, `/` (list), `/person`, and `/visitors`. These require an authenticated `AuthAdapter` operator session (`dfst_*` bearer tokens return `401`).

## 6. MCP Client Setup

### Streamable HTTP (`POST /api/mcp`)

Connect OAuth 2.1 PKCE clients to `https://<your-host>/api/mcp` (or `https://<deployment>.convex.site/api/mcp` in Convex mode), or pass a static bearer header (`Authorization: Bearer dfst_t_...`):

```json
{
  "mcpServers": {
    "datafest": {
      "url": "https://analytics.example.com/api/mcp",
      "headers": {
        "Authorization": "Bearer dfst_t_your_token"
      }
    }
  }
}
```

### Stdio (`datafest-mcp` or `datafest mcp`)

```json
{
  "mcpServers": {
    "datafest": {
      "command": "bun",
      "args": [
        "packages/cli/src/bin.ts",
        "mcp",
        "--url",
        "http://localhost:3000",
        "--token",
        "dfst_t_your_token",
        "--website-id",
        "dfid_your_site_id"
      ]
    }
  }
}
```
