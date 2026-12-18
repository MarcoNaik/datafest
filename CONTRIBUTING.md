# Contributing to DataFest

Contributions of bug fixes, storage adapters, SDK improvements, documentation, and tests are welcome.

## Prerequisites

- [Bun](https://bun.sh) `1.3.13` or newer (`packageManager` in root `package.json`)
- PostgreSQL 16 (optional for local SQLite development; required when running PostgreSQL or Drizzle tests without local `postgres` binaries)

## Local Development Setup

Clone the repository, install workspace dependencies, seed a demo workspace, and start the dev server:

```bash
git clone https://github.com/MarcoNaik/datafest.git
cd datafest
bun install
bun run seed
bun run dev
```

Open `http://localhost:3000` to explore the dashboard with deterministic synthetic visitor, funnel, crawler, and payment data.

## Monorepo Layout

```text
apps/
  web/                 Next.js 16 dashboard UI and standalone BFF
packages/
  core/                Zero-dependency contracts, types, seams, currency, geo, crawler rules
  engine/              Fetch HTTP router, attribution pipeline, FX, webhooks, importers
  sdk/                 Browser bundles (<12 KB gz), React, Next.js, React Native, server, crawler, SSRF
  adapter-sql/         SQLite, LibSQL, PostgreSQL stores and standalone auth
  adapter-drizzle/     Drizzle PostgreSQL schema, store, and UserBridgeAdapter
  adapter-convex/      Convex tables, queries/mutations, HTTP handlers, Node actions, React client
  mcp/                 69-tool datafest_* MCP server (HTTP + stdio)
  cli/                 datafest CLI (init, dev, start, seed, setup, import, verify, tokens, query, export, mcp)
docs/                  Architecture, self-hosting, embedded mode, and API/MCP reference
examples/              Standalone Docker, Next.js + Drizzle, Next.js + Convex, Expo, and static HTML examples
```

## Verification Checks

Run the full verification suite before opening a pull request:

```bash
bun run typecheck
bun test --max-concurrency=1
bun run build
bun run build:sdk && git diff --exit-code packages/sdk/src/assets.ts
```

To run PostgreSQL and Drizzle integration tests against a dedicated Postgres 16 instance, set `TEST_DATABASE_URL` instead of global `DATABASE_URL` so SQLite CLI tests stay isolated:

```bash
TEST_DATABASE_URL="postgresql://postgres:postgres@localhost:5432/postgres" bun test --max-concurrency=1
```

## Pull Request Guidelines

1. Branch from `main` and keep changes focused on one problem or feature.
2. Use concise [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `chore:`).
3. Add or update tests in the matching package for every behavior change or bug fix.
4. Confirm `packages/core` and `packages/engine` introduce zero `node:*` imports so V8-isolate runtimes keep working.
5. Do not include secrets, `.env` files, build outputs, or local SQLite database files.
