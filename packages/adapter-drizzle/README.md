# @datafest/adapter-drizzle

PostgreSQL Drizzle ORM schema, analytics store, and host user bridge for embedding DataFest inside an existing database.

## Exports

- `@datafest/adapter-drizzle`: re-exports schema, store, and user bridge helpers plus core adapter types.
- `@datafest/adapter-drizzle/schema`: `defineDataFestPgSchema`, `generateDataFestPgDdl`, and `ensureDataFestPgSchema`.
- `@datafest/adapter-drizzle/store`: `createDrizzleAnalyticsStore`, `createDrizzleAuthUserStore`, and `DrizzleAnalyticsStore`.
- `@datafest/adapter-drizzle/user-bridge`: `createDrizzleUserBridge` for `AccountsAddon` and `Person360Drawer`.

## Usage

```ts
import { drizzle } from "drizzle-orm/node-postgres";
import { defineDataFestPgSchema } from "@datafest/adapter-drizzle/schema";
import { createDrizzleAnalyticsStore } from "@datafest/adapter-drizzle/store";

const datafestSchema = defineDataFestPgSchema({ tablePrefix: "df_", includeAuthUsers: false });
const db = drizzle(pool, { schema: datafestSchema });
const store = createDrizzleAnalyticsStore(db, { schema: datafestSchema, tablePrefix: "df_" });
```
