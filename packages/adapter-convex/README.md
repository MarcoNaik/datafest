# @datafest/adapter-convex

Convex schema, reactive query and mutation factories, Node SSRF actions, HTTP router handlers, React client, and host user bridge for DataFest.

## Exports

- `@datafest/adapter-convex`: re-exports schema, store, user bridge, functions, HTTP handlers, and React client.
- `@datafest/adapter-convex/schema`: `defineDataFestTables` and `resolveConvexTableNames`.
- `@datafest/adapter-convex/functions`: `defineDataFestConvexFunctions`.
- `@datafest/adapter-convex/node`: `defineDataFestConvexNodeActions` for webhook verification and outbound alerts.
- `@datafest/adapter-convex/http`: `createConvexHttpHandlers` for `/api/*`, `/js/*`, `/oauth/*`, and MCP endpoints.
- `@datafest/adapter-convex/user-bridge`: `createConvexUserBridge`.
- `@datafest/adapter-convex/store`: `createConvexAnalyticsStore` and `defineConvexStoreInternalHandlers`.
- `@datafest/adapter-convex/react`: `createConvexDashboardClient` and `ConvexDashboardClient`.

## Usage

```ts
import { defineSchema } from "convex/server";
import { defineDataFestTables } from "@datafest/adapter-convex/schema";

export default defineSchema({ ...defineDataFestTables({ includeAuthUsers: false }) });
```
