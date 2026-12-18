# Changelog

All notable changes to DataFest live in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-18

### Added

- **Core and V8-Pure Engine (`@datafest/core`, `@datafest/engine`)**: Fetch-standard HTTP router (`createDataFestHandler`), WebCrypto AES-256-GCM encryption, minor-unit multi-currency FX conversion, 11-channel acquisition classifier, 62 AI crawler signatures, late-context attribution (`event_contexts`), and rollup compaction.
- **Storage Adapters (`@datafest/adapter-sql`, `@datafest/adapter-drizzle`, `@datafest/adapter-convex`)**: Parity across SQLite, LibSQL/Turso, PostgreSQL, Drizzle PostgreSQL (`defineDataFestPgSchema`, `createDrizzleUserBridge`), and Convex (`defineDataFestTables`, `"use node";` isolation, `createConvexUserBridge`, `ConvexDashboardClient`).
- **SDK (`@datafest/sdk`)**: Zero-comment `<12 KB` gzipped tracker bundles (`script.js`, `script.hash.js`, `script.cookieless.js`), React provider, Next.js `<DataFestScript />` plus `createDataFestProxy`, React Native offline queue client (`datafest://ios/*`, `datafest://android/*`), server tracker, AI crawler verifier, and Node SSRF IP-pinning guards.
- **Payment and Source Integrations**: Signature-verified webhooks for Stripe, Lemon Squeezy, Polar, Paddle, Square, Shopify, WooCommerce, and generic signed webhooks, plus Google Search Console, Meta Ads, GitHub, X, and Reddit connectors.
- **MCP Server and OAuth 2.1 PKCE (`@datafest/mcp`)**: 69 `datafest_*` tools exposed over Streamable HTTP (`/api/mcp`, `/api/chatgpt/mcp`) and stdio (`datafest-mcp`), with Dynamic Client Registration, S256 PKCE, rotating refresh tokens, and idempotent write gates.
- **CLI and Dashboard UI (`@datafest/cli`, `apps/web`)**: 17 `datafest` CLI commands (`init`, `dev`, `start`, `seed`, `setup`, `import`, `verify`, `tokens`, `login`, `logout`, `whoami`, `config`, `sites`, `query`, `export`, `completion`, `mcp`), resumable JSON/Plausible ZIP/CSV importers, formula-safe CSV exports, Next.js 16 dashboard, live globe map, funnels, `AccountsAddon`, and `Person360Drawer`.
- **Docker and Reference Examples**: Root `Dockerfile` plus PostgreSQL 16 / SQLite `docker-compose.yml`, alongside `standalone-docker`, `nextjs-drizzle`, `nextjs-convex`, `react-native-expo`, and `static-html` examples.
