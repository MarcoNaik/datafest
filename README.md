<p align="center">
  <img src="docs/assets/logo.svg" width="72" alt="DataFest logo" />
</p>

<h1 align="center">DataFest</h1>

<p align="center">
  Open-source, self-hosted web, mobile, and revenue analytics for standalone SQL or embedded Drizzle and Convex apps.
</p>

<p align="center">
  <a href="https://github.com/MarcoNaik/datafest/actions/workflows/ci.yml"><img src="https://github.com/MarcoNaik/datafest/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5.9" />
  <img src="https://img.shields.io/badge/Bun-1.3.13-fbf0df?logo=bun&logoColor=black" alt="Bun 1.3.13" />
  <img src="https://img.shields.io/badge/tracker-%3C11_KB_gz-e78468" alt="Tracker under 11 KB gzipped" />
</p>

<p align="center">
  <a href="#features">Features</a> &middot;
  <a href="#quickstart">Quickstart</a> &middot;
  <a href="#dual-storage-modes">Dual Storage</a> &middot;
  <a href="#sdk-rest-api-and-mcp">SDK &amp; MCP</a> &middot;
  <a href="#docs">Docs</a> &middot;
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/overview-light.png" />
    <img src="docs/assets/overview-dark.png" alt="DataFest overview dashboard showing KPI metrics, visitor trend line, revenue bars, channels, and top pages" />
  </picture>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/livemap-dark.png" alt="DataFest 3D live visitor globe map with referrers, countries, and devices HUD" /><br />
      <sub><strong>Live 3D Globe Map</strong>: Watch active visitors, referrers, countries, and devices in real time.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/conversions-funnel-dark.png" alt="DataFest multi-step conversion funnel chart showing step drop-off rates" /><br />
      <sub><strong>Conversion Funnels</strong>: Track multi-step drop-off across pageviews, goals, and outbound links.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/accounts-addon-dark.png" alt="DataFest Accounts and Journeys table linking host SaaS accounts with revenue and attributes" /><br />
      <sub><strong>Accounts &amp; Journeys</strong>: Join host SaaS users, plans, and payments onto visitor sessions via <code>UserBridgeAdapter</code>.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/person360-dark.png" alt="DataFest Person 360 profile drawer showing account metadata, acquisition timeline, and payments" /><br />
      <sub><strong>Person 360° Drawer</strong>: Inspect linked browsers, time to purchase, workspace activity, and payment events.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/crawlers-dark.png" alt="DataFest AI crawler traffic chart broken down by OpenAI, Perplexity, and crawler intent" /><br />
      <sub><strong>AI Crawler Analytics</strong>: Classify 62 AI bots across 21 vendors by answer fetch, indexing, and training hits.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/onboarding-dark.png" alt="DataFest workspace setup view with framework script tabs and live event verification" /><br />
      <sub><strong>Workspace Setup</strong>: Copy ready-to-paste tracker snippets for Next.js, Astro, Remix, Vite, Expo, HTML, or Proxy routes.</sub>
    </td>
  </tr>
</table>

## Features

- **Web, mobile, and revenue analytics**: Measure visitors, revenue, revenue per visitor, conversion rate, bounce rate, session duration, funnels, and live traffic from one dashboard.
- **Standalone or embedded storage**: Run standalone on SQLite, LibSQL/Turso, or PostgreSQL, or embed tables and routers inside your existing Drizzle PostgreSQL or Convex database.
- **Sub-11 KB browser bundles**: Serve `script.js` (`10.5 KB` gzipped), `script.hash.js`, or `script.cookieless.js` with pre-load `window.datafest(...)` queuing and cross-domain visitor linking.
- **Eight payment webhook parsers**: Verify signatures and reconcile captures, renewals, and refunds for Stripe, Lemon Squeezy, Polar, Paddle, Square, Shopify, WooCommerce, and generic HMAC/Bearer webhooks using integer minor-unit FX conversion.
- **Host account attribution**: Implement `UserBridgeAdapter` (`createDrizzleUserBridge` or `createConvexUserBridge`) to unlock `AccountsAddon` and `Person360Drawer` inside your app.
- **AI crawler telemetry**: Detect 62 crawler signatures across 21 companies and verify crawler IP feeds (`ip_verified`, `user_agent_only`, `unverified`).
- **69-tool MCP server and OAuth 2.1**: Expose `datafest_*` tools over Streamable HTTP (`/api/mcp`) and stdio (`datafest-mcp`) with PKCE S256, Dynamic Client Registration, and `confirm` plus `idempotencyKey` write checks.
- **Imports, exports, and verification**: Run resumable JSON, Plausible ZIP, and CSV imports, write formula-safe CSV and SHA-256 JSON exports, and run 12-point live checks via `datafest verify`.

## Quickstart

### Local Bun Workspace (SQLite + Demo Data)

Requires [Bun](https://bun.sh) `1.3.13` or newer.

```bash
git clone https://github.com/MarcoNaik/datafest.git
cd datafest
bun install
bun run seed
DATAFEST_DEMO_MODE=true bun run dev
```

`bun run seed` creates a local SQLite database with 90 days of synthetic data (`1,200` visitors) and the demo login `demo@datafest.example.test` (`demo-password-1234`). Setting `DATAFEST_DEMO_MODE=true` enables `DemoUserBridge` for `AccountsAddon` and `Person360Drawer`. Open `http://localhost:3000` to explore the dashboard, or run `bun packages/cli/src/bin.ts init` to initialize an empty workspace at `/onboarding`.

### Docker Compose (PostgreSQL 16 or SQLite)

```bash
cp .env.example .env
echo "DATAFEST_ENCRYPTION_KEYS=v1=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')" >> .env
echo "DATAFEST_SESSION_SECRET=$(openssl rand -hex 32)" >> .env
echo "DATAFEST_COOKIELESS_SALT=$(openssl rand -hex 24)" >> .env
docker compose up -d --build
curl -fsS http://localhost:3000/api/health
```

Run the single-container SQLite profile on port `3001` when you prefer zero external databases:

```bash
docker compose --profile sqlite up -d --build datafest-sqlite
curl -fsS http://localhost:3001/api/health
```

Open `http://localhost:3000/onboarding` (or `http://localhost:3001/onboarding`) to create the owner account and configure tracking. Read the [Self-Hosting Guide](docs/self-hosting.md) for reverse proxy trust settings, backups, and upgrades.

## Dual Storage Modes

`@datafest/core` and `@datafest/engine` keep zero `node:*` imports, allowing one Web Fetch router (`createDataFestHandler`) to run on Bun, Node.js, and Convex V8 isolates across four storage modes:

| Mode | Adapter | Schema | Operator Auth | Account Bridge | UI Client |
| --- | --- | --- | --- | --- | --- |
| **Standalone SQLite / LibSQL** | `SqlAnalyticsStore` (`@datafest/adapter-sql`) | Runs migrations on startup (`16` core tables + `auth_users`) | `StandaloneAuthAdapter` (`scrypt` + HMAC) | `DemoUserBridge` when `DATAFEST_DEMO_MODE=true` | `FetchDashboardClient` |
| **Standalone PostgreSQL** | `SqlAnalyticsStore` (`@datafest/adapter-sql`) | Runs migrations on startup (`16` core tables + `auth_users`) | `StandaloneAuthAdapter` (`scrypt` + HMAC) | `DemoUserBridge` when `DATAFEST_DEMO_MODE=true` | `FetchDashboardClient` |
| **Embedded Drizzle (Postgres)** | `DrizzleAnalyticsStore` (`@datafest/adapter-drizzle`) | `defineDataFestPgSchema({ tablePrefix: "df_" })` | Host `AuthAdapter` (`mode: "embedded"`) | `createDrizzleUserBridge()` | `FetchDashboardClient` |
| **Embedded Convex** | `ConvexAnalyticsStore` (`@datafest/adapter-convex`) | `defineDataFestTables()` (`schema.ts` + `"use node";` isolation) | `ConvexAuthHost` | `createConvexUserBridge()` | `ConvexDashboardClient` (`watchQuery`) |

See the [Architecture Guide](docs/architecture.md) and [Embedded Mode Guide](docs/embedded-mode.md) for schema wiring and `UserBridgeAdapter` examples.

## SDK, REST API, and MCP

### `@datafest/sdk` Subpaths and Tracker Contracts

Drop the browser snippet into any HTML `<head>` and fire declarative click or scroll goals without bundling JavaScript:

```html
<script>
  window.datafest = window.datafest || function () { (window.datafest.q = window.datafest.q || []).push(arguments); };
</script>
<script defer data-website-id="dfid_your_site_id" src="https://analytics.example.com/js/script.js"></script>

<button data-fest-goal="signup_started" data-fest-goal-plan="pro">Start trial</button>
<section data-fest-scroll="pricing_viewed" data-fest-scroll-threshold="0.5">Pricing</section>
```

The browser script sets `datafest_visitor_id`, honors `datafest_ignore` opt-outs, exposes `window.datafest(...)`, and reads `data-fest-goal*` plus `data-fest-scroll*` attributes. React Native clients emit virtual `datafest://ios/...` and `datafest://android/...` screen paths with `AsyncStorage` and `NetInfo` offline queuing.

| Import Path | Primary Exports |
| --- | --- |
| `@datafest/sdk` | Re-exports browser client, crawler helpers, server tracker, and `scriptAssets` |
| `@datafest/sdk/browser` | `initDataFest`, `track`, `trackPageview`, `identify`, `buildCrossDomainUrl`, `setConsent` |
| `@datafest/sdk/react` | `DataFestProvider`, `useDataFest`, `useTrackGoal` |
| `@datafest/sdk/next` | `DataFestScript`, `NextPageviewTracker`, `createDataFestProxy` |
| `@datafest/sdk/react-native` | `DataFestProvider`, `createReactNativeClient`, `buildMobileScreenPath`, `useDataFestScreen`, `useDataFestTrack` |
| `@datafest/sdk/server` | `createServerTracker` (`trackGoal`, `identify`, `trackPayment`, `trackCrawler`) |
| `@datafest/sdk/crawler` | `detectCrawler`, `classifyCrawler`, `createCrawlerIpVerifier`, `withAICrawlerTracking` |
| `@datafest/sdk/ssrf` | `createNodeSsrfGuards`, `createNodeWebhookUrlVerifier`, `createNodeSafeUrlFetcher`, `isPublicRoutableIp` |
| `@datafest/sdk/assets` | Prebuilt `scriptAssets` (`script.js`, `script.hash.js`, `script.cookieless.js`) |

### REST API, Payment Webhooks, MCP, and CLI

- **REST API (`/api/v1/*`)**: Covers public write/visitor endpoints (`goals`, `identify`, `payments`, `mentions`, `visitors`), 21 analytics and crawler read routes with 20 `filter_*` operators, management routes (`dfst_m_*`), and admin endpoints (`dfst_t_*` or `dfst_o_*`).
- **8 Payment Webhooks**: Receive signed events at `POST /api/webhooks/payments/<provider>?websiteId=<id>` for `stripe`, `lemonsqueezy`, `polar`, `paddle`, `square`, `shopify`, `woocommerce`, and `generic`.
- **69 MCP Tools (`@datafest/mcp`)**: Exposes `67` core `datafest_*` tools plus `datafest_accounts_list` and `datafest_person360_get` when `UserBridgeAdapter` connects, over Streamable HTTP (`/api/mcp`, `/api/chatgpt/mcp`) and stdio (`datafest-mcp`). Callers authenticate via `dfst_*` tokens or OAuth 2.1 PKCE, passing `confirm: true` and an `idempotencyKey` on mutations.
- **17 CLI Commands (`@datafest/cli`)**: Invoke `bunx datafest <command>` (or `bun packages/cli/src/bin.ts <command>` inside this repo) for `init`, `dev`, `start`, `seed`, `setup`, `import`, `verify`, `tokens`, `login`, `logout`, `whoami`, `config`, `sites`, `query`, `export`, `completion`, and `mcp`. Coding agents can automate installation and live verification using [skills/setup-datafest/SKILL.md](skills/setup-datafest/SKILL.md).

## Examples

| Example | Stack | Guide |
| --- | --- | --- |
| Standalone Docker | Docker Compose + PostgreSQL 16 or SQLite | [examples/standalone-docker](examples/standalone-docker/README.md) |
| Embedded Drizzle | Next.js 16 + Drizzle PostgreSQL + `UserBridgeAdapter` | [examples/nextjs-drizzle](examples/nextjs-drizzle/README.md) |
| Embedded Convex | Next.js 16 + Convex + `ConvexDashboardClient` + crons | [examples/nextjs-convex](examples/nextjs-convex/README.md) |
| Expo Mobile | React Native + `datafest://ios/*` & `datafest://android/*` + offline queue | [examples/react-native-expo](examples/react-native-expo/README.md) |
| Static HTML | Zero-build `<script>`, `window.datafest`, `data-fest-goal*`, `data-fest-scroll*` | [examples/static-html](examples/static-html/README.md) |

## Docs

- [Architecture Guide](docs/architecture.md): Package dependency graph, V8-pure `@datafest/engine`, adapter seams, and 16+1 storage schema.
- [Self-Hosting Guide](docs/self-hosting.md): Docker Compose profiles, environment variables, reverse proxy trust boundaries, backups, and upgrades.
- [Embedded Mode Guide](docs/embedded-mode.md): Drizzle PostgreSQL and Convex setup with `AccountsAddon` and `Person360Drawer`.
- [API, SDK, CLI, and MCP Reference](docs/api-and-mcp.md): REST paths, token prefixes, 8 payment webhooks, `@datafest/sdk` contracts, 69 MCP tools, and CLI subcommands.
- [Setup Skill](skills/setup-datafest/SKILL.md): Guided installation, `datafest setup`, historical `import`, and `verify` workflows.
- [Changelog](CHANGELOG.md) &middot; [Security Policy](SECURITY.md) &middot; [Workspace Manifest](package.json)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request. Run the full verification suite:

```bash
bun run typecheck
bun test --max-concurrency=1
bun run build
bun run build:sdk && git diff --exit-code packages/sdk/src/assets.ts
```

## License

DataFest uses the [MIT License](LICENSE).
