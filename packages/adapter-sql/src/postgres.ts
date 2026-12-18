import type { Pool, PoolConfig } from "pg";
import { createPostgresDialect, type SqlDialect } from "./dialect";
import { createSqlAnalyticsStore, SqlAnalyticsStore, SqlAuthUserStore } from "./store";

export { createPostgresDialect };
export type { SqlDialect };

export async function createPostgresStore(opts: {
  connectionString?: string;
  pool?: Pool;
  poolConfig?: PoolConfig;
  ensureSchema?: boolean;
  includeAuthUsers?: boolean;
}): Promise<{
  dialect: SqlDialect;
  store: SqlAnalyticsStore;
  authUsers: SqlAuthUserStore;
}> {
  const dialect = createPostgresDialect({
    connectionString: opts.connectionString,
    pool: opts.pool,
    poolConfig: opts.poolConfig,
  });
  if (opts.ensureSchema !== false) {
    await dialect.ensureSchema({ includeAuthUsers: opts.includeAuthUsers ?? true });
  }
  return {
    dialect,
    ...createSqlAnalyticsStore(dialect),
  };
}
