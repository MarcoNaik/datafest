# Embedded Mode Guide

Embed DataFest inside an existing Next.js + Drizzle PostgreSQL or Next.js + Convex application to share your database, reuse host authentication, and surface `AccountsAddon` plus `Person360Drawer` joined against your `users` and billing tables.

## Embedded Drizzle (PostgreSQL)

Install or link `@datafest/core`, `@datafest/engine`, `@datafest/adapter-drizzle`, `@datafest/sdk`, and `@datafest/mcp` alongside `drizzle-orm` and `pg`. See `examples/nextjs-drizzle/` for a working reference layout.

### 1. Define the Schema (`db/schema.ts`)

Use `defineDataFestPgSchema` from `@datafest/adapter-drizzle` with `tablePrefix: "df_"` and `includeAuthUsers: false` so DataFest stores its 16 tables beside your existing `users` and `orders` tables:

```ts
import { integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { defineDataFestPgSchema } from "@datafest/adapter-drizzle";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
  plan: text("plan").notNull().default("free"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  amountMinor: integer("amount_minor").notNull(),
  currency: text("currency").notNull().default("USD"),
  status: text("status").notNull().default("paid"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const datafestSchema = defineDataFestPgSchema({
  tablePrefix: "df_",
  includeAuthUsers: false,
});

export const schema = { users, orders, ...datafestSchema };
```

Push tables with `npx drizzle-kit push`, or run `ensureDataFestPgSchema(pool, { tablePrefix: "df_", includeAuthUsers: false })` from `@datafest/adapter-drizzle` during migrations (`generateDataFestPgDdl` returns the DDL strings).

### 2. Wire Store, AuthAdapter, UserBridge, and Handler (`lib/datafest.ts`)

Instantiate the analytics store with `createDrizzleAnalyticsStore(db, { schema: datafestSchema, tablePrefix: "df_" })`. Implement `AuthAdapter` (`mode: "embedded"`) against your host session cookie or auth library (NextAuth, Clerk, BetterAuth), and pass `createDrizzleUserBridge` to join host accounts onto DataFest visitors:

```ts
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { AuthAdapter } from "@datafest/core";
import {
  createDrizzleAnalyticsStore,
  createDrizzleUserBridge,
} from "@datafest/adapter-drizzle";
import {
  CachedHttpFxRateProvider,
  StubFxRateProvider,
  createDataFestHandler,
  createPbkdf2PasswordHasher,
} from "@datafest/engine";
import { createMcpHttpExecutor, type McpHttpExecutor } from "@datafest/mcp";
import { scriptAssets } from "@datafest/sdk/assets";
import { createCrawlerIpVerifier } from "@datafest/sdk/crawler";
import { createNodeSsrfGuards } from "@datafest/sdk/ssrf";
import { datafestSchema, orders, schema, users } from "../db/schema";

const pool = new Pool({ connectionString: process.env.DATABASE_URL! });
export const db = drizzle(pool, { schema });

export const store = createDrizzleAnalyticsStore(db, {
  schema: datafestSchema,
  tablePrefix: "df_",
});

const auth: AuthAdapter = yourEmbeddedAuthAdapter;

export const userBridge = createDrizzleUserBridge({
  db,
  scopeToWebsite: (ctx) => Boolean(ctx.websiteId),
  usersTable: users,
  paymentsTable: orders,
  capabilities: {
    secondarySeriesLabel: "Orders",
    columns: [
      { key: "plan", label: "Plan", kind: "badge", sortable: true },
      { key: "ordersCount", label: "Orders", kind: "number", sortable: true },
    ],
  },
  mapAccount: ({ user, payments, visitors }) => {
    const paidMinor = payments
      .filter((p) => p.status === "paid")
      .reduce((sum, p) => sum + Number(p.amountMinor), 0);
    return {
      accountId: String(user.id),
      email: String(user.email),
      displayName: (user.name as string | null) ?? null,
      registeredAt: user.createdAt instanceof Date ? user.createdAt.getTime() : Number(user.createdAt),
      segment: paidMinor > 0 ? "paid" : visitors.length > 0 ? "active" : "free",
      statusLabel: String(user.plan),
      statusTone: paidMinor > 0 ? "success" : "info",
      paidMinor,
      currency: "USD",
      paymentCount: payments.length,
      visitorIds: visitors.map((v) => v.visitorId),
      customFields: { plan: String(user.plan), ordersCount: payments.length },
      secondaryCount: payments.length,
    };
  },
  mapPerson360: ({ user, payments }) => ({
    customSections: [
      {
        title: "Subscription",
        fields: [{ label: "Plan", value: String(user.plan), badgeTone: "info" }],
      },
    ],
    payments: payments.map((p) => ({
      id: String(p.id),
      provider: "stripe",
      amountMinor: Number(p.amountMinor),
      currency: String(p.currency),
      status: p.status === "refunded" ? "refunded" : "paid",
      occurredAt: p.createdAt instanceof Date ? p.createdAt.getTime() : Number(p.createdAt),
    })),
  }),
});

const ssrfGuards = createNodeSsrfGuards();
let mcpExecutor!: McpHttpExecutor;

export const datafestHandler = createDataFestHandler({
  store,
  auth,
  userBridge,
  scriptAssets,
  passwordHasher: createPbkdf2PasswordHasher(),
  fxRates: new CachedHttpFxRateProvider({
    endpointBase: process.env.DATAFEST_FX_API_URL?.trim() || undefined,
    staticFallback: new StubFxRateProvider(),
  }),
  crawlerVerifier: createCrawlerIpVerifier(),
  webhookUrlVerifier: ssrfGuards.webhookUrlVerifier,
  webhookDispatcher: ssrfGuards.webhookDispatcher,
  safeFetch: ssrfGuards.safeFetch,
  mcpHandler: (req, meta) => mcpExecutor(req, meta),
  encryptionKeys: process.env.DATAFEST_ENCRYPTION_KEYS,
  cookielessSalt: process.env.DATAFEST_COOKIELESS_SALT?.trim() || undefined,
  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",
});

mcpExecutor = createMcpHttpExecutor({
  handler: datafestHandler,
  store,
  auth,
  userBridge,
  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",
});
```

`createDrizzleUserBridge` enforces tenant isolation: pass `allowedWebsiteIds` or `scopeToWebsite`, or instantiation throws. When your host `users` or `orders` tables lack a `websiteId` column or use `serial` integers, `createDrizzleUserBridge` adapts column lookups and ID coercion (`examples/nextjs-drizzle/lib/datafest.ts` includes `EmbeddedAuthAdapter` with `serial` ID and `Date` coercion).

If you create the initial site via CLI (`bun packages/cli/src/bin.ts setup apply --mode drizzle --owner-user-id <hostUserId>`), match `--owner-user-id` to the `userId` returned by `AuthAdapter.resolveOperator(request)` or add an active row in `df_website_members`.

### 3. Mount the Next.js Route Handler (`app/api/datafest/[[...slug]]/route.ts`)

Forward `/api/datafest/js/*` to `/js/*`, `/api/datafest` to `/api/health`, and `/api/datafest/*` to `/api/*` using `export const runtime = "nodejs"` and `export const dynamic = "force-dynamic"`.

## Embedded Convex

Convex separates V8-isolate files (`schema.ts`, `datafest.ts`, `http.ts`, `crons.ts`) from Node-runtime actions (`convex/datafestNode.ts`). Keep `"use node";` isolated inside `convex/datafestNode.ts` so Convex builds succeed. See `examples/nextjs-convex/` for the complete template.

### 1. Schema (`convex/schema.ts`)

Spread `defineDataFestTables({ includeAuthUsers: false })` from `@datafest/adapter-convex/schema` into your schema (`resolveConvexTableNames` resolves prefixed table names such as `dfWebsites`):

```ts
import { defineSchema } from "convex/server";
import { defineDataFestTables } from "@datafest/adapter-convex/schema";

export default defineSchema({
  ...defineDataFestTables({ includeAuthUsers: false }),
});
```

### 2. Node Actions Isolation (`convex/datafestNode.ts`)

```ts
"use node";

import { anyApi } from "convex/server";
import { defineDataFestConvexNodeActions } from "@datafest/adapter-convex/node";
import { hostAuth } from "./lib/host";

export const { verifyWebhookUrl, safeFetch, dispatchWebhook, dispatchEmail, saveAlert } =
  defineDataFestConvexNodeActions({
    internalFunctions: anyApi.datafest,
    authHost: hostAuth,
  });
```

### 3. Convex Functions and `createConvexUserBridge` (`convex/datafest.ts`)

Build `hostAuth` (`ConvexAuthHost`) and `hostUserBridge` (`createConvexUserBridge` from `@datafest/adapter-convex/user-bridge`). Inside `ConvexAuthHost`, read `ctx.db` during `query` or `mutation` contexts and call `ctx.runQuery(...)` during `action` or `http` contexts. `createConvexUserBridge` delegates `resolveOverview`, `resolveAccounts`, `resolvePerson360`, and `resolveVisitorAccounts` through `actionCtx.runQuery(...)`.

Export the full handler bundle from `defineDataFestConvexFunctions({ authHost, userBridge: hostUserBridge, internalFunctions: anyApi.datafest, nodeInternalFunctions: anyApi.datafestNode })` in `@datafest/adapter-convex/functions`.

### 4. HTTP Router and Scheduled Crons (`convex/http.ts`, `convex/crons.ts`)

Mount `/api/*`, `/js/*`, and `/.well-known/*` with `createConvexHttpHandlers` from `@datafest/adapter-convex/http` (passing `trustedPlatformIngress: "convex"`, `scriptAssets`, and optional `createMcpHandler` calling `createMcpHttpExecutor` with `enableStatefulSessions: false`), then call `datafestHttp.registerRoutes(http)`.

In `convex/crons.ts`, schedule:
- `internal.datafest.compactDirtyRollups` every hour
- `internal.datafest.purgeExpiredAuthSessionsInternal` every 6 hours
- `internal.datafest.runScheduledReports` weekly (`{ kind: "weekly_report" }`)

### 5. Frontend Client (`ConvexDashboardClient`)

Create the browser client with `createConvexDashboardClient` from `@datafest/adapter-convex/react`:

```ts
import { ConvexReactClient } from "convex/react";
import { anyApi } from "convex/server";
import {
  createConvexDashboardClient,
  type ConvexDataFestFunctionRefs,
  type ConvexDataFestNodeFunctionRefs,
} from "@datafest/adapter-convex/react";

const convex = new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL!);

export const dashboardClient = createConvexDashboardClient({
  client: convex,
  functions: anyApi.datafest as unknown as ConvexDataFestFunctionRefs,
  nodeFunctions: anyApi.datafestNode as unknown as ConvexDataFestNodeFunctionRefs,
  httpBaseUrl: process.env.NEXT_PUBLIC_CONVEX_SITE_URL,
});
```

`ConvexDashboardClient` drives real-time `watchQuery` subscriptions for live visitor counts, maps, notes, and alerts, and routes `saveAlert` through `nodeFunctions.saveAlert` for SSRF DNS verification.

## Embeddable React Dashboard (`@datafest/ui`)

Host Next.js or React apps can mount the full DataFest UI directly from `@datafest/ui` without duplicating `apps/web`:

```tsx
"use client";

import { DataFestAnalytics } from "@datafest/ui";

export function AdminAnalytics() {
  return (
    <DataFestAnalytics
      brandName="MyApp"
      brandShortMark="MA"
      domain="myapp.com"
      currency="USD"
      fetchReport={fetchAnalyticsReport}
      fetchJourney={fetchVisitorJourney}
    />
  );
}
```

## `AccountsAddon` and `Person360Drawer` Integration

When you wire `userBridge` into `createDataFestHandler`, the dashboard enables `AccountsAddon` and `Person360Drawer` (`apps/web/app/components/analytics/AccountsAddon.tsx` and `Person360Drawer.tsx`):

- **`AccountsAddon` props**: `websiteId`, optional `span` (`WindowSpec`), `timezone` (default `"UTC"`), `onFilterAnalytics?: (key: string, value: string) => void`, `initialTarget?: Person360Target | null`, and `onClearInitialTarget?: () => void`.
- **`Person360Drawer` props**: `websiteId`, `target: Person360Target | null` (`{ accountId?, email?, visitorId? }`), `timezone`, `onClose: () => void`, and optional `onFilterAnalytics`.
- **BFF endpoints** (used by `FetchDashboardClient` in Drizzle/standalone mode; prefixed with `/api/datafest` when mounted under `[[...slug]]`):
  - `GET /api/dashboard/accounts/overview?websiteId=<id>` (requires `member` or `owner` role)
  - `GET /api/dashboard/accounts?websiteId=<id>&segment=all|paid|active|free&search=...&sortBy=registeredAt|paidMinor|secondaryCount|lastSeen&sortDir=asc|desc&limit=50&offset=0`
  - `GET /api/dashboard/accounts/person?websiteId=<id>&accountId=<id>` (or `email` / `visitorId`)
  - `GET|POST /api/dashboard/accounts/visitors?websiteId=<id>&visitorIds=<csv>` (requires `viewer` role or higher; `viewer` redacts `email` to `null`)
- **MCP access**: When you pass `userBridge` to `createMcpHttpExecutor`, `dfst_t_*` and OAuth callers also gain `datafest_accounts_list` and `datafest_person360_get`.
