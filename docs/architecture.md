# Architecture

DataFest splits analytics processing, storage adapters, tracking SDKs, MCP tooling, an embeddable React UI library, and the standalone dashboard app across nine packages and one Next.js app. You run the full platform standalone with SQLite, LibSQL, or PostgreSQL, or mount the engine, schemas, and `@datafest/ui` directly inside an existing Drizzle PostgreSQL or Convex app.

## Package Dependency Graph

```mermaid
flowchart TD
  core["@datafest/core"]
  sdk["@datafest/sdk"]
  engine["@datafest/engine"]
  sql["@datafest/adapter-sql"]
  drizzle["@datafest/adapter-drizzle"]
  convex["@datafest/adapter-convex"]
  mcp["@datafest/mcp"]
  cli["@datafest/cli"]
  web["@datafest/web (apps/web)"]

  core --> sdk
  core --> engine
  core --> sql
  core --> drizzle
  core --> convex
  engine --> convex
  core --> mcp
  engine --> mcp
  core --> cli
  engine --> cli
  sdk --> cli
  sql --> cli
  mcp --> cli
  core --> web
  engine --> web
  sdk --> web
  sql --> web
  mcp --> web
```

| Package | Role |
| --- | --- |
| `@datafest/core` | Shared types, seam interfaces (`AnalyticsStore`, `AuthAdapter`, `UserBridgeAdapter`, `PaymentAdapter`, `DashboardClient`), validation contracts, currency minor-unit math, calendar windows, geo helpers, and AI crawler definitions. |
| `@datafest/engine` | Fetch-standard HTTP router (`createDataFestHandler`), event and payment pipelines, FX resolution, CSV/JSON/Plausible importers, synthetic seeder, alerts, and OAuth 2.1 PKCE. |
| `@datafest/sdk` | Browser script bundles (`<12 KB` gzipped), React provider, Next.js script and proxy components, React Native client, server tracker, crawler IP verifier, and Node SSRF guards. |
| `@datafest/adapter-sql` | SQLite, LibSQL/Turso, and PostgreSQL implementations of `AnalyticsStore` and `AuthUserStore`, plus `StandaloneAuthAdapter` and `DemoUserBridge`. |
| `@datafest/adapter-drizzle` | Drizzle PostgreSQL schema builder (`defineDataFestPgSchema`), `DrizzleAnalyticsStore`, `DrizzleAuthUserStore`, and `createDrizzleUserBridge`. |
| `@datafest/adapter-convex` | Convex schema tables (`defineDataFestTables`), query/mutation/action factories, V8 HTTP handlers, Node SSRF/email actions, `createConvexUserBridge`, and `ConvexDashboardClient`. |
| `@datafest/mcp` | Model Context Protocol server exposing 69 `datafest_*` tools over HTTP (`/api/mcp`) and stdio (`datafest-mcp`). |
| `@datafest/cli` | `datafest` CLI for initialization, local server runtime, synthetic seeding, project setup, historical imports, live verification, token minting, queries, and exports. |
| `@datafest/ui` | Reusable, embeddable React dashboard library (`DataFestAnalytics`, `DataFastChart`, `DataFastBreakdowns`, `DataFastConversions`, `DataFastCrawlers`) for host Next.js/React apps. |
| `@datafest/web` | Next.js 16 App Router dashboard UI, onboarding flow, public shared dashboards, and embedded `AccountsAddon` plus `Person360Drawer` views. |

## V8-Pure `@datafest/engine`

Both `@datafest/core` and `@datafest/engine` import zero `node:*` built-in modules. Every cryptographic routine in `@datafest/engine` uses WebCrypto (`crypto.subtle` for AES-256-GCM credential encryption, HMAC-SHA256 webhook verification, SHA-256 token digests, PBKDF2-SHA256 password hashing, and RS256 JWT signing), `TextEncoder`, and a `FetchLike` HTTP function interface.

Because `createDataFestHandler` operates on standard Fetch `Request` and `Response` objects, the same request pipeline runs inside Convex V8 isolates, Bun, and Node.js. Runtime packages inject Node capabilities through dependency seams:

- `@datafest/sdk/ssrf` (`createNodeSsrfGuards`) and `@datafest/adapter-convex/node` (`defineDataFestConvexNodeActions`) run `node:dns/promises` and `node:https` IP pinning outside the V8 isolate.
- `@datafest/adapter-sql` (`StandaloneAuthAdapter`) hashes standalone operator passwords with `node:crypto` `scrypt`, whereas Convex HTTP handlers default to `createPbkdf2PasswordHasher` from `@datafest/engine`.

## Router Dispatch Order

`createDataFestHandler(deps)` routes every incoming request through eight deterministic stages before returning `404`:

1. `GET /js/script*.js` serves the prebuilt browser tracker variants (`script.js`, `script.hash.js`, `script.cookieless.js`).
2. `POST /api/events`, `POST /api/goal`, and `POST /api/crawler` (`POST /api/ai-crawls`) handle unauthenticated and bot-token ingest.
3. `POST /api/webhooks/payments/<provider>` verifies and records payment captures and refunds across eight providers.
4. `handleOAuthAndMcpRoutes` handles `/.well-known/*`, `/api/oauth/*`, `/api/mcp`, and `/api/chatgpt/mcp`.
5. `handleDashboardBff` serves operator session endpoints under `/api/dashboard/*` (guarded by `AuthAdapter`) and public shared dashboards under `/api/dashboard/public/*`.
6. `handleManagementRestApi` serves `/api/v1/management/websites/*` for `dfst_m_*` tokens.
7. `handleAdminRestApi`, `handleAnalyticsRestApi`, and `handlePublicRestApi` serve `/api/v1/admin/*`, `/api/v1/analytics/*`, and `/api/v1/{goals,identify,payments,mentions,visitors}`.
8. `GET /api/health` calls `store.ping()` and returns `{ ok, dialect }`.

## Adapter Seams

Deployments implement the seam interfaces in `packages/core/src/seams.ts` and wire them into `createDataFestHandler(deps)`:

| Seam | Purpose | Implementations |
| --- | --- | --- |
| `AnalyticsStore` | Reads and writes sites, tokens, OAuth sessions, visitors, sessions, events, funnels, alerts, integrations, imports, and daily rollups. | `SqlAnalyticsStore`, `DrizzleAnalyticsStore`, `ConvexAnalyticsStore` |
| `AuthAdapter` | Resolves the active dashboard operator, checks site role (`owner`, `member`, `viewer`), and exposes optional standalone sign-in/sign-up handlers. | `StandaloneAuthAdapter` (standalone), host `EmbeddedAuthAdapter` or `ConvexAuthHost` (embedded) |
| `AuthUserStore` | Persists standalone operator credentials when `includeAuthUsers` is true. | `SqlAuthUserStore`, `DrizzleAuthUserStore`, `ConvexAuthUserStore` |
| `UserBridgeAdapter` | Joins host application `users`, payments, and activity onto DataFest visitors for `AccountsAddon`, `Person360Drawer`, and `datafest_accounts_list` / `datafest_person360_get` MCP tools. | `createDrizzleUserBridge`, `createConvexUserBridge`, `DemoUserBridge` |
| `PaymentAdapter` | Verifies webhook signatures, parses captures and refunds into `NormalizedPaymentEvent[]`, and supports credential checks or history resync. | `StripePaymentAdapter`, `LemonSqueezyPaymentAdapter`, `PolarPaymentAdapter`, `PaddlePaymentAdapter`, `SquarePaymentAdapter`, `ShopifyPaymentAdapter`, `WooCommercePaymentAdapter`, `GenericWebhookPaymentAdapter` |
| `FxRateProvider` | Converts payment amounts into the site currency using daily historical rates. | `CachedHttpFxRateProvider`, `StaticFxRateProvider`, `StubFxRateProvider` |
| `MailerAdapter` | Sends alert emails and weekly or spike digest reports. | Resend HTTP mailer in CLI/web or custom host mailer |
| `WebhookUrlVerifier`, `WebhookDispatcher`, `SafeUrlFetcher` | Checks outbound HTTPS webhook and connector URLs against private IP ranges and pins DNS resolution. | `createNodeSsrfGuards`, `createConvexNodeSafeFetch`, `createConvexNodeWebhookUrlVerifier` |
| `DashboardClient` | Abstracts dashboard data fetching and real-time subscriptions in the React UI. | `FetchDashboardClient` (HTTP BFF), `ConvexDashboardClient` (Convex queries and `watchQuery`) |

## Storage Backend Architecture

Each storage adapter implements the full `AnalyticsStore` contract while adapting to its host runtime:

- **Standalone SQL (`@datafest/adapter-sql`)**: Supports SQLite (`node:sqlite` or `bun:sqlite`), LibSQL/Turso (`@libsql/client`), and PostgreSQL (`pg`). `StandaloneAuthAdapter` issues HMAC-signed `df_session` cookies backed by `auth_users`.
- **Embedded Drizzle (`@datafest/adapter-drizzle`)**: Defines 16 prefixed `pgTable` definitions (`tablePrefix: "df_"`) with `jsonb` and `bytea` columns via `defineDataFestPgSchema`. Host apps keep their own `users` and billing tables and expose `EmbeddedAuthAdapter` plus `createDrizzleUserBridge`.
- **Embedded Convex (`@datafest/adapter-convex`)**: Splits V8 functions (`defineDataFestConvexFunctions`, `createConvexHttpHandlers`) from `"use node";` actions (`defineDataFestConvexNodeActions`) for outbound DNS pinning and mail delivery. `ConvexDashboardClient` pairs `ConvexReactClient` `watchQuery` subscriptions with HTTP actions.

## Event, Attribution, and Rollup Pipeline

1. **Ingest (`POST /api/events`)**: The public router enforces per-site and per-IP rate limits, applies site exclusions (paths, IPs, countries, hostnames), strips reserved or PII-like metadata keys, and calls `store.ingestBatch(...)`.
2. **Sessions, Channels, and Late Context**: Browser events group into 30-minute sessions inside `visitor_sessions`. `classifyChannel` maps referrer and UTM parameters into 11 acquisition channels (`Newsletter`, `Email`, `Affiliate`, `Display`, `Paid social`, `Paid search`, `Organic social`, `AI`, `Organic search`, `Direct`, `Referral`). Out-of-order context updates (`birth_snapshot`, `browser_backfill`, `checkout_freeze`, `server_goal`, `payment_reconcile`) append to `event_contexts` so attribution folds in deterministic order at query time without mutating past captures.
3. **AI Crawler Classification**: `POST /api/crawler` and `POST /api/ai-crawls` run `classifyCrawler` against 62 patterns in `CRAWLERS`, grouping hits into `answer_fetch`, `search_index`, `training`, and `ai_crawler`. When `CrawlerVerifier` checks `CRAWLER_VERIFICATION_FEEDS`, each hit records `ip_verified`, `user_agent_only`, or `unverified`.
4. **Payments and Minor-Unit FX Math**: Payment webhooks verify provider signatures, check `checkouts` freeze records for checkout-to-visitor attribution, convert amounts across 0-decimal (`JPY`, `KRW`), 2-decimal (`USD`, `EUR`), and 3-decimal (`BHD`, `KWD`, `OMR`) currencies using integer minor units and `fx_rate_micros`, and reconcile refunds against captures.
5. **Rollup Compaction**: Live queries combine recent raw `events` with compacted `daily_rollups` rows keyed by site, date, and dimension, keeping historical queries fast across SQLite, PostgreSQL, and Convex.

## Security and Isolation Boundaries

- **Fail-Closed Proxy IP Resolution**: `extractSafeClientIp` ignores `X-Forwarded-For`, `X-Real-IP`, and `CF-Connecting-IP` unless `DATAFEST_TRUST_PROXY_HEADERS=true` and the direct peer or `transportMeta` matches `DATAFEST_TRUSTED_PROXIES`.
- **Token Scoping and Hashing**: Raw `dfst_*` bearer tokens return once at creation; storage layers persist SHA-256 digests (`digest`). Management (`dfst_m_*`), notes (`dfst_a_*`), bot (`dfst_b_*`), and site (`dfst_k_*`) tokens enforce route and scope ceilings in `routerShared.ts`, `routerManagement.ts`, and `routerAdmin.ts`.
- **OAuth 2.1 PKCE and Write Idempotency**: Dynamic Client Registration (`df_oauth_*`), S256 PKCE authorization codes, and rotating `dfst_r_*` refresh tokens detect code or refresh token replay and revoke the whole consent family. OAuth write MCP calls require `confirm: true` and an `idempotencyKey`.
- **SSRF Pinning**: Outbound alert webhooks and source connectors require HTTPS, block private/reserved IPv4 and IPv6 ranges (`isPublicRoutableIp`), disable HTTP redirects, and pin the verified DNS address on the socket.
- **Credential Encryption**: Integration secrets and alert webhook secrets encrypt via AES-256-GCM with AAD bound to `(websiteId, provider)` or `(websiteId, alertId)`.

## Historical Import, Export, and Verification

- **Resumable Importers (`packages/engine/src/importer.ts`)**: `runJsonImport`, `runPlausibleZipImport`, and `runCsvImport` ingest historical rollups and archives into `daily_rollups`, `events`, `visitors`, and `visitor_sessions`. Each run stores SHA-256 checksums and page cursors inside `import_runs` so interrupted jobs resume without duplicating counts and `rollbackImportRun` reverts a run by `importRunId`.
- **Formula-Safe Exports**: `datafest export` writes `manifest.json`, SHA-256 hashed rollup pages (`page-001.json`), and CSV files escaped through `sanitizeCsvCell` to block spreadsheet formula injection.
- **12-Point Live Verification**: `datafest verify` validates encryption keys, session secrets, tracker config, `/api/health`, `/js/script.js` (`<12 KB` gzipped), synthetic pageviews, REST goals, `identify`, signed generic payment webhook replay, analytics readback, visitor lookup, and `datafest_analytics_overview` over `/api/mcp`, then deletes its probe records.

## Client Trackers and Mobile Streams

- **Compiled Script Variants**: `packages/sdk/scripts/build-assets.ts` bundles `scriptEntry.ts` into three zero-comment IIFE strings inside `packages/sdk/src/assets.ts` (`script.js`, `script.hash.js`, and `script.cookieless.js`), enforcing `<12 KB` gzipped (`~10.8 KB` gzipped) per variant.
- **Browser and Mobile Contracts**: Web trackers set `datafest_visitor_id`, respect `datafest_ignore`, expose `window.datafest(...)`, and read `data-fest-goal*` plus `data-fest-scroll*`. React Native (`@datafest/sdk/react-native`) emits `datafest://ios/...` and `datafest://android/...` screen paths and buffers offline queues through `AsyncStorage` and `NetInfo`.

## Storage Schema (16 Mandatory + 1 Optional Table)

All three storage adapters model the same 16 core tables plus one optional `auth_users` table. Prefix-capable adapters (`@datafest/adapter-drizzle` and `@datafest/adapter-convex`) default to `"df_"`, creating SQL tables such as `df_websites` or Convex tables such as `dfWebsites`.

| Table (SQL / Drizzle / Convex) | Purpose |
| --- | --- |
| `auth_sessions` | Web session cookies, OAuth 2.1 clients, PKCE codes, refresh families, write idempotency cache, and rate-limit buckets. |
| `websites` | Tenant settings, tracking IDs (`dft_*`), timezone, currency, exclusions, goal definitions, and bot token hashes. |
| `website_members` | Active team memberships and pending invitation token hashes. |
| `api_tokens` | SHA-256 digests and canonical scopes for `dfst_*` bearer tokens. |
| `visitors` | Pseudonymous visitor summaries, geo/device snapshots, `external_user_id`, and `identify` traits. |
| `visitor_sessions` | 30-minute session windows, entry/exit paths, channels, UTMs, and bounce flags. |
| `events` | Pageviews, heartbeats, exits, outbound clicks, goals, payment captures, refunds, and AI crawler hits. |
| `event_contexts` | Sequence-ordered attribution snapshots linked to `event_key`. |
| `checkouts` | Short-lived checkout session snapshots tying `checkout_id` to `visitor_id` and attribution. |
| `funnels` | Multi-step conversion funnel definitions (`pageview`, `goal`, `outbound`). |
| `notes` | Manual and synced release annotations (`manual`, `github`, `x`, `reddit`). |
| `alerts` | Threshold, goal, and revenue alert rules with encrypted webhook secrets. |
| `deliveries` | Deduplicated delivery log for alert emails, alert webhooks, and scheduled digests. |
| `integration_connections` | Encrypted credentials and sync cursors for payment and source providers (`gsc`, `meta_ads`, `github`, `x`, `reddit`). |
| `import_runs` | Resumable import checkpoints, SHA-256 manifest checksums, and imported row statistics. |
| `daily_rollups` | Pre-aggregated daily site, breakdown, funnel, ROAS, search, crawler, and audience digests. |
| `auth_users` *(optional)* | Standalone operator email and password credentials. Omit in embedded mode (`includeAuthUsers: false`) when host auth owns users. |

## Next Steps

- [Self-Hosting Guide](self-hosting.md): Run DataFest with Docker Compose, SQLite, LibSQL, or PostgreSQL.
- [Embedded Mode Guide](embedded-mode.md): Embed DataFest inside Drizzle PostgreSQL or Convex apps with `AccountsAddon`.
- [API, SDK, CLI, and MCP Reference](api-and-mcp.md): REST routes, payment webhooks, SDK subpaths, 69 MCP tools, and CLI usage.
