# Next.js 16 + Embedded Drizzle Example

Embed DataFest directly inside a Next.js 16 App Router application using PostgreSQL and `drizzle-orm` alongside your existing `users` and `orders` tables.

## Files

- `db/schema.ts`: Mounts `defineDataFestPgSchema({ tablePrefix: "df_", includeAuthUsers: false })` next to host `users` and `orders` tables.
- `lib/datafest.ts`: Wires `createDrizzleAnalyticsStore`, `EmbeddedAuthAdapter`, `createDrizzleUserBridge`, `createNodeSsrfGuards` from `@datafest/sdk/ssrf`, `createMcpHttpExecutor`, and `createDataFestHandler` with `scriptAssets`.
- `app/api/datafest/[[...slug]]/route.ts`: Next.js 16 catch-all Route Handler awaiting `context.params` and forwarding `/api/datafest/*` to `datafestHandler`.

## Packages: Workspace vs. Published

`package.json` pins `@datafest/*` packages to `^0.1.0` for standalone Next.js apps installing from npm. When running or testing this example inside the DataFest monorepo before npm publishing, switch the `@datafest/*` entries in `package.json` to `"workspace:*"`, add `"examples/nextjs-drizzle"` to the root `package.json` `"workspaces"` array (or copy these files into an active workspace), and run `bun install`.

## Setup

1. Configure PostgreSQL and encryption secrets in `.env.local`:

```dotenv
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/app
DATAFEST_ENCRYPTION_KEYS=v1=<32-byte-base64url-key>
DATAFEST_PUBLIC_URL=http://localhost:3000
```

2. Push the schema using `drizzle-kit`:

```bash
npx drizzle-kit push
```

3. Replace `resolveVerifiedHostUser` in `lib/datafest.ts` with your app session lookup (NextAuth, Clerk, BetterAuth, Lucia, or an HMAC-signed `host_session` cookie).

4. Add tracking in `app/layout.tsx`.

Use `<DataFestScript />` from `@datafest/sdk/next` to load `script.js`. It auto-captures initial and Next.js App Router navigation pageviews, outbound links, scroll depth, and declarative `data-fest-goal` clicks:

```tsx
import { DataFestScript } from "@datafest/sdk/next";

<DataFestScript
  websiteId={process.env.NEXT_PUBLIC_DATAFEST_WEBSITE_ID!}
  apiUrl="/api/datafest/events"
  src="/api/datafest/js/script.js"
/>
```

If you bundle the client SDK instead of loading `script.js`, initialize `initDataFest` from `@datafest/sdk/browser` with `autoCapturePageviews: false` and mount `<NextPageviewTracker />` from `@datafest/sdk/next`. Avoid mounting `<NextPageviewTracker />` alongside `<DataFestScript />`, or every route change records two pageviews:

```tsx
"use client";

import { useEffect } from "react";
import { initDataFest } from "@datafest/sdk/browser";
import { NextPageviewTracker } from "@datafest/sdk/next";

export function AnalyticsClient({ websiteId }: { websiteId: string }) {
  useEffect(() => {
    const client = initDataFest({
      websiteId,
      apiUrl: "/api/datafest/events",
      autoCapturePageviews: false,
    });
    return () => client.destroy();
  }, [websiteId]);

  return <NextPageviewTracker />;
}
```

5. Point payment provider webhooks to `POST /api/datafest/webhooks/payments/<provider>?websiteId=<websiteId>`.
