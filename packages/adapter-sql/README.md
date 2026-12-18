# @datafest/adapter-sql

SQLite, libSQL, and PostgreSQL storage adapters, standalone cookie auth, and demo user bridge for DataFest.

## Exports

- `@datafest/adapter-sql`: re-exports schema helpers, SQL dialects, stores, auth, and demo bridge.
- `@datafest/adapter-sql/sqlite`: `createSqliteStore`, `createLibsqlStore`, and `createSqliteDialect`.
- `@datafest/adapter-sql/postgres`: `createPostgresStore` and `createPostgresDialect`.
- `@datafest/adapter-sql/auth`: `StandaloneAuthAdapter`, `hashScryptPassword`, and `verifyScryptPassword`.
- `@datafest/adapter-sql/demo`: `DemoUserBridge` and `createDemoUserBridge`.

## Usage

```ts
import { createSqliteStore } from "@datafest/adapter-sql/sqlite";
import { StandaloneAuthAdapter } from "@datafest/adapter-sql/auth";

const { store, authUsers } = await createSqliteStore({ filename: "./.datafest/datafest.db" });
const auth = new StandaloneAuthAdapter({
  store,
  userStore: authUsers,
  sessionSecret: process.env.DATAFEST_SESSION_SECRET!,
});
```
