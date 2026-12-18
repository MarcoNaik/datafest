# API, SDK, CLI, and MCP Reference

## REST API (`/api/*` and `/api/v1/*`)

Every API route runs inside `createDataFestHandler`. Send bearer credentials in `Authorization: Bearer <token>` (or `x-api-key` where supported). Dashboard `/api/dashboard/*` routes require an authenticated operator session via `AuthAdapter` and reject API bearer tokens.

### Token Prefixes and Auth Rules

| Prefix | Scope Type | Purpose |
| --- | --- | --- |
| `dfst_t_` | `account` | Full or website-scoped admin, analytics, visitor, goal, payment, and MCP access. |
| `dfst_k_` | `website` | Single-site API key limited to `SITE_KEY_DEFAULT_SCOPES` plus optional `visitors:details`. Returns `403` on `/api/v1/admin/*`. |
| `dfst_m_` | `management` | Management endpoints under `/api/v1/management/websites/{websiteId}/*`. |
| `dfst_a_` | `notes` | Release notes under `/api/v1/admin/websites/{websiteId}/notes`. |
| `dfst_b_` | `bot` | Optional bearer token for `POST /api/crawler` and `POST /api/ai-crawls`. |
| `dfst_o_` | `oauth` | OAuth 2.1 PKCE access token (`3600s` TTL) issued with a rotating `dfst_r_` refresh token. |

### Public Tracker, Ingestion, and Health

| Method & Path | Purpose |
| --- | --- |
| `GET /js/script.js`, `/js/script.hash.js`, `/js/script.cookieless.js` | Serves the browser tracker bundle (`~10.8 KB` gzipped, `<12 KB` budget). |
| `POST /api/events` | Accepts 1..20 events (`pageview`, `heartbeat`, `exit`, `outbound`, `goal`, `identify`, `checkout`) up to `16 KB` per request. |
| `POST /api/goal` | Records a goal hit with `datafest_visitor_id` or `visitorId`. |
| `POST /api/crawler` (`POST /api/ai-crawls`) | Records AI crawler traffic (`userAgent`, `path`, `statusCode`, optional `clientIp` when authenticated with `dfst_b_*`). |
| `GET /api/health` | Returns `{ ok, dialect }`. |

### Public Write and Visitor Endpoints (`/api/v1/*`)

| Method & Path | Scope | Notes |
| --- | --- | --- |
| `POST /api/v1/goals` | `goals:write` | Body: `{ datafest_visitor_id, name, metadata?, description?, timestamp?, eventId? }`. |
| `DELETE /api/v1/goals` | `goals:write` | Soft-deletes goals filtered by `datafest_visitor_id`, `name`, or `startAt`/`endAt`. |
| `POST /api/v1/identify` | `identify:write` | Body: `{ user_id, datafest_visitor_id, name?, image?, ...flatTraits }` (max 20 flat primitive keys; nested `metadata: {}` returns `400`). |
| `POST /api/v1/payments` | `payments:write` | Body: `{ amount, currency, transaction_id, datafest_visitor_id?, customer_id?, renewal?, refunded?, is_free_trial?, timestamp? }`. |
| `DELETE /api/v1/payments` | `payments:write` | Soft-deletes payments by `transaction_id`, `datafest_visitor_id`, or `startAt`/`endAt`. |
| `GET /api/v1/mentions` | `analytics:read` | Lists synced X and Reddit mentions (`platform=x\|reddit`, `q`, `order`, `limit`, `offset`). |
| `GET /api/v1/visitors` | `analytics:read`, `visitors:read` | Lists visitors filtered by page, geo, device, UTM, `completedGoal`, or `isCustomer`. Add `visitors:details` for profiles, click IDs, and unstripped paths. |
| `GET /api/v1/visitors/{visitorId}` | `analytics:read`, `visitors:read` | Returns visitor summary, identity, timeline events, and conversion score when eligible. |

### Analytics Read Endpoints (`/api/v1/analytics/*`)

All analytics routes require `analytics:read`. Date bounds (`startAt`, `endAt`) require ISO 8601 UTC timestamps (`YYYY-MM-DDTHH:mm:ssZ`) or `YYYY-MM-DD` calendar dates (epoch integers return `400`).

- `GET /api/v1/analytics/metadata`: Site configuration, goals, and active funnels.
- `GET /api/v1/analytics/overview`: Summary totals with optional `comparison=previous_period|previous_year` and dimension filters (`filter_<dimension>`).
- `GET /api/v1/analytics/timeseries`: Time series points; pass both `interval` (`hour|day|week|month`) and `fields` (comma-separated).
- `GET /api/v1/analytics/realtime`: Active visitor count (`minutes=1..60`).
- `GET /api/v1/analytics/realtime/map`: Country buckets or detailed pins (`visitors:read`, plus `visitors:details` for pins and recent events).
- `GET /api/v1/analytics/funnels/{funnelId}`: Funnel step counts and overall conversion rate.
- `GET /api/v1/analytics/goals/properties`: Goal metadata property breakdown (`eventName`, optional `propertyName`).
- `GET /api/v1/analytics/bot-traffic` and `GET /api/v1/analytics/bot-traffic/pages`: Crawler totals, companies, agents, time series, and paginated paths (requires website owner token or owner-created `dfst_k_*` key).
- Breakdown routes: `GET /api/v1/analytics/{dimension}` for `pages`, `referrers`, `campaigns`, `countries`, `regions`, `cities`, `devices`, `browsers`, `operating-systems`, `hostnames`, `goals`, and `exit-clicks`.

### Management and Admin Endpoints

- **Management (`/api/v1/management/websites/{websiteId}/*`, `dfst_m_*` required)**: `GET /access`, `GET|PUT /settings`, `GET|POST /funnels`, `GET|PUT|DELETE /funnels/{funnelId}`, `GET /funnels/{funnelId}/results`.
- **Admin (`/api/v1/admin/*`, `dfst_t_*` or `dfst_o_*`, plus `dfst_a_*` for `/notes`)**:
  - Account: `GET|POST /access-tokens`, `DELETE /access-tokens/{id}`, `GET|PUT|PATCH /account`, `GET /bot-traffic/usage`, `GET|POST /websites`, `GET|PUT|PATCH /websites/{websiteId}`
  - Website resources under `/api/v1/admin/websites/{websiteId}/`: `apikeys`, `alerts`, `alerts/history`, `funnels`, `goals`, `goals/customizations`, `notes`, `bot-traffic/token`, `bot-traffic/settings`, `team`, `integrations/{provider}` (`POST`, `DELETE`, `PATCH` for Paddle resync, `POST .../sync` for source providers `gsc`, `meta_ads`, `github`, `x`, `reddit`).

## Payment Webhooks (8 Providers)

Mount webhooks at `POST /api/webhooks/payments/<provider>?websiteId=<websiteId>` (or `?trackingId=<dft_...>`).

| Provider | Verification Header | Signature / Auth Scheme |
| --- | --- | --- |
| `stripe` | `stripe-signature` | `t=...,v1=...` HMAC-SHA256 hex (`300s` tolerance). |
| `lemonsqueezy` | `x-signature` | HMAC-SHA256 hex of raw body. |
| `polar` | `webhook-id`, `webhook-timestamp`, `webhook-signature` | Standard Webhooks HMAC-SHA256 base64 (`v1,...`). |
| `paddle` | `paddle-signature` | `ts=...;h1=...` HMAC-SHA256 hex (`300s` tolerance). |
| `square` | `x-square-hmacsha256-signature` | HMAC-SHA256 base64 over `${notificationUrl}${rawBody}`. |
| `shopify` | `x-shopify-hmac-sha256` | HMAC-SHA256 base64 of raw body; reads `x-shopify-topic`. |
| `woocommerce` | `x-wc-webhook-signature` | HMAC-SHA256 base64 of raw body; reads `x-wc-webhook-topic`. |
| `generic` | `x-datafest-signature` / `x-webhook-signature` or `Authorization: Bearer` | Timestamped `t=...,v1=...` HMAC-SHA256 hex, raw HMAC-SHA256 hex, or bearer secret match. |

All adapters correlate `datafest_visitor_id`, `visitorId`, `datafest_checkout_id`, `checkout_id`, `session_id`, and `user_id` metadata, then freeze attribution and reconcile refunds.

## `@datafest/sdk` Subpaths and Tracker Contracts

| Import Path | Exports |
| --- | --- |
| `@datafest/sdk` | Combined browser client (`initDataFest`, `track`, `trackPageview`, `identify`, `flush`, `reset`, `setConsent`, `setOptOut`, `buildCrossDomainUrl`), crawler helpers, server tracker, and `scriptAssets`. |
| `@datafest/sdk/browser` | Browser client, `localStorageAdapter`, `memoryStorageAdapter`, cross-domain parameter helpers (`_df_vid`, `_df_sid`). |
| `@datafest/sdk/react` | `DataFestProvider`, `useDataFest`, `useTrackGoal`. |
| `@datafest/sdk/next` | `<DataFestScript />`, `<NextPageviewTracker />`, `createDataFestProxy`. |
| `@datafest/sdk/react-native` | `DataFestProvider`, `createReactNativeClient`, `buildMobileScreenPath` (emits `datafest://ios/...` and `datafest://android/...`), `useDataFest`, `useDataFestScreen`, `useDataFestTrack`, `createAsyncStorageAdapter`, `createNetInfoAdapter`. Reads `EXPO_PUBLIC_DATAFEST_WEBSITE_ID`, `EXPO_PUBLIC_DATAFEST_DOMAIN`, and `EXPO_PUBLIC_DATAFEST_API_URL`. |
| `@datafest/sdk/server` | `createServerTracker` (`trackGoal`, `identify`, `trackPayment`, `trackCrawler`) with `Idempotency-Key` retries and `DataFestServerError`. |
| `@datafest/sdk/crawler` | `detectCrawler`, `classifyCrawler`, `createCrawlerIpVerifier`, `trackAICrawlerRequest`, `withAICrawlerTracking`, `createExpressAICrawlerMiddleware`. |
| `@datafest/sdk/ssrf` | `createNodeSsrfGuards`, `createNodeWebhookUrlVerifier`, `createNodePinnedWebhookDispatcher`, `createNodeSafeUrlFetcher`, `isPublicRoutableIp`. |
| `@datafest/sdk/assets` | Prebuilt `scriptAssets` (`script.js`, `script.hash.js`, `script.cookieless.js`). |

Browser tracking contracts:
- Cookies and storage: `datafest_visitor_id` cookie/visitor ID, `df_session` session state, `datafest_ignore` opt-out cookie and `localStorage.datafest_ignore` flag.
- Queue API: `window.datafest("goal_name", { key: "value" })` and `window.datafest("identify", { user_id, ... })`.
- Declarative DOM attributes: `data-fest-goal="<name>"` with `data-fest-goal-<prop>="<val>"` on click, plus `data-fest-scroll="<name>"` with `data-fest-scroll-threshold`, `data-fest-scroll-delay`, and `data-fest-scroll-<prop>` via `IntersectionObserver`.

## MCP Server (69 `datafest_*` Tools) and OAuth 2.1 PKCE

`@datafest/mcp` exposes 69 tools prefixed with `datafest_*` (`DATAFEST_TOOLS`) over two transports:
- **HTTP Streamable MCP**: `POST /api/mcp` and `POST /api/chatgpt/mcp` via `createMcpHttpExecutor`.
- **Stdio MCP**: `datafest-mcp --url <baseUrl> --token <bearerToken> [--website-id <id>]` (or `bun packages/cli/src/bin.ts mcp`).

Tool families cover `datafest_analytics_*` (19 tools including breakdowns, overview, timeseries, realtime, map, metadata, goal properties, funnels), `datafest_bot_traffic_*` (9), `datafest_mentions_list` (1), `datafest_notes_*` (4), `datafest_websites_*` (4), `datafest_apikeys_*` (4), `datafest_team_*` (3), `datafest_goals_*` (6), `datafest_funnels_*` (4), `datafest_visitors_*` (2), `datafest_alerts_*` (5), `datafest_account_*` (2), `datafest_access_tokens_*` (3), `datafest_integrations_status` (1), `datafest_accounts_list` (1), and `datafest_person360_get` (1).

OAuth 2.1 PKCE discovery and token endpoints:
- `GET /.well-known/oauth-protected-resource`
- `GET /.well-known/oauth-authorization-server` and `GET /.well-known/openid-configuration`
- `POST /api/oauth/register` (Dynamic Client Registration returning `df_oauth_*`)
- `GET|POST /api/oauth/authorize` (consent screen and S256 PKCE code grant)
- `POST /api/oauth/token` (`authorization_code` and rotating `refresh_token` grants)

OAuth callers must pass `confirm: true` and an 8..128 character `idempotencyKey` on every write tool (`isWrite: true`).

## CLI Reference (`datafest`)

Invoke with `bunx datafest <command>` when installed or `bun packages/cli/src/bin.ts <command>` inside this repository.

| Command | Purpose |
| --- | --- |
| `init` | Writes `.env`, `.env.local`, generated encryption/session/cookieless secrets, and starter config for `standalone`, `drizzle`, or `convex`. |
| `dev` / `start` | Starts the standalone `Bun.serve` ingress and dashboard runtime (`--port`, `--db`, `--sqlite-path`, `--database-url`, `--no-ui`, `--with-demo-accounts`). |
| `setup <detect\|apply\|rollback>` | Inspects frameworks and databases, snapshots `.datafest/backups/`, provisions schemas and initial website, scaffolds Next.js/Drizzle/Convex files, and mints `dfst_t_*` with `--mint-token`. |
| `import` | Dry-run (`--dry-run`) or live resumable ingestion for `--source json\|plausible_zip\|csv` (`--from <path>`, `--resume <runId>`). |
| `verify` | Runs the 12-point live check against health, `script.js`, pageview, goal, identify, webhook replay, analytics overview, visitors, and MCP tools, then cleans up probe data. |
| `seed` | Populates deterministic synthetic analytics data (`--days`, `--visitors`, `--with-demo-accounts`). |
| `tokens <mint\|list\|revoke>` | Headless token management across `account`, `website`, `management`, `notes`, and `bot` token scopes. |
| `login` / `logout` / `whoami` / `config` | Manages saved CLI server URL, bearer token, and default `websiteId` in `~/.config/datafest/config.json`. |
| `sites <list\|create\|update>` | Manages websites over the Admin REST API. |
| `query <target>` | Queries `overview`, `timeseries`, `metadata`, `realtime`, `realtime-map`, `bot-traffic`, `visitors`, `funnels`, or breakdown tables from the terminal. |
| `export` | Exports formula-safe CSV files plus a SHA-256 verified JSON archive (`manifest.json` and `page-001.json`) to `--out <dir>`. |
| `completion <install\|uninstall>` | Installs or removes `bash`, `zsh`, or `fish` shell completions. |
| `mcp` | Starts the stdio MCP server or an HTTP MCP bridge (`--port <n>`). |
