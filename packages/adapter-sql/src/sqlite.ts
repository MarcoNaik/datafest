import type { Client as LibsqlClient } from "@libsql/client";
import {
  createLibsqlDialect,
  createNodeSqliteDialect,
  createSqliteDialect,
  type SqlDialect,
} from "./dialect";
import { createSqlAnalyticsStore, SqlAnalyticsStore, SqlAuthUserStore } from "./store";

export { createLibsqlDialect, createNodeSqliteDialect, createSqliteDialect };
export type { SqlDialect };

export async function createSqliteStore(opts?: {
  filename?: string;
  runtime?: "auto" | "bun" | "node";
  ensureSchema?: boolean;
  includeAuthUsers?: boolean;
}): Promise<{
  dialect: SqlDialect;
  store: SqlAnalyticsStore;
  authUsers: SqlAuthUserStore;
}> {
  const dialect = createSqliteDialect({
    filename: opts?.filename,
    runtime: opts?.runtime,
  });
  if (opts?.ensureSchema !== false) {
    await dialect.ensureSchema({ includeAuthUsers: opts?.includeAuthUsers ?? true });
  }
  return {
    dialect,
    ...createSqlAnalyticsStore(dialect),
  };
}

export async function createLibsqlStore(opts: {
  url: string;
  authToken?: string;
  syncUrl?: string;
  client?: LibsqlClient;
  ensureSchema?: boolean;
  includeAuthUsers?: boolean;
}): Promise<{
  dialect: SqlDialect;
  store: SqlAnalyticsStore;
  authUsers: SqlAuthUserStore;
}> {
  const dialect = await createLibsqlDialect({
    url: opts.url,
    authToken: opts.authToken,
    syncUrl: opts.syncUrl,
    client: opts.client,
  });
  if (opts.ensureSchema !== false) {
    await dialect.ensureSchema({ includeAuthUsers: opts.includeAuthUsers ?? true });
  }
  return {
    dialect,
    ...createSqlAnalyticsStore(dialect),
  };
}
