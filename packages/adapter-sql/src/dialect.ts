import type { Client as LibsqlClient, InValue, ResultSet } from "@libsql/client";
import { createRequire } from "node:module";
import type { Pool, PoolClient, PoolConfig } from "pg";
import { getSchemaStatements, type SqlEngineFlavor } from "./schema";

export type SqlDialectKind = "sqlite" | "libsql" | "postgres";

export interface SqlExecutor {
  readonly kind: SqlDialectKind;
  readonly flavor: SqlEngineFlavor;
  queryAll<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
  queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T | null>;
  execute(sql: string, params?: readonly unknown[]): Promise<{ rowCount: number }>;
}

export interface SqlDialect extends SqlExecutor {
  withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  ensureSchema(opts?: { includeAuthUsers?: boolean }): Promise<void>;
  close(): Promise<void>;
}

export type SqlDialectConfig =
  | {
      driver: "sqlite";
      filename?: string;
      runtime?: "auto" | "bun" | "node";
    }
  | {
      driver: "libsql";
      url: string;
      authToken?: string;
      syncUrl?: string;
      client?: LibsqlClient;
    }
  | {
      driver: "postgres";
      connectionString?: string;
      pool?: Pool;
      poolConfig?: PoolConfig;
    };

type SyncStatementLike = {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes?: number | bigint };
};

type SyncSqliteDbLike = {
  exec(sql: string): void;
  query?: (sql: string) => SyncStatementLike;
  prepare?: (sql: string) => SyncStatementLike;
  close(): void;
};

export class SqlQueryBuilder {
  private readonly chunks: string[] = [];
  private readonly values: unknown[] = [];

  append(sql: string, ...params: unknown[]): this {
    if (sql) this.chunks.push(sql);
    for (const param of params) this.values.push(param);
    return this;
  }

  pushParam(value: unknown): string {
    this.values.push(value);
    return "?";
  }

  pushParams(values: readonly unknown[]): string {
    const placeholders: string[] = [];
    for (const value of values) {
      this.values.push(value);
      placeholders.push("?");
    }
    return placeholders.join(", ");
  }

  build(): { sql: string; params: unknown[] } {
    return {
      sql: this.chunks.join(" "),
      params: this.values,
    };
  }
}

export function translatePlaceholders(sql: string, isPostgres: boolean): string {
  if (!isPostgres) return sql;
  let out = "";
  let index = 1;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inSingle) {
      out += ch;
      if (ch === "'" && sql[i + 1] === "'") {
        out += sql[i + 1];
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '"' && sql[i + 1] === '"') {
        out += sql[i + 1];
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      continue;
    }
    if (ch === "?") {
      out += `$${index++}`;
      continue;
    }
    out += ch;
  }

  return out;
}

function bindParams(params: readonly unknown[] | undefined, isPostgres: boolean): unknown[] {
  if (!params || params.length === 0) return [];
  return params.map((value) => {
    if (value === undefined) return null;
    if (typeof value === "boolean") return isPostgres ? value : value ? 1 : 0;
    if (typeof value === "bigint") {
      const asNum = Number(value);
      return Number.isSafeInteger(asNum) ? asNum : value.toString();
    }
    return value;
  });
}

function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    out[key] = value;
  }
  return out;
}

function createAsyncQueue(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const waitFor = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await waitFor;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

function openSyncSqliteDb(
  filename: string,
  runtime: "auto" | "bun" | "node" = "auto",
): SyncSqliteDbLike {
  const req = createRequire(import.meta.url);
  if (runtime === "bun" || (runtime === "auto" && typeof Bun !== "undefined")) {
    if (typeof Bun !== "undefined") {
      const mod = req("bun:sqlite") as {
        Database: new (path: string, opts?: { create?: boolean }) => SyncSqliteDbLike;
      };
      return new mod.Database(filename, { create: true });
    }
  }
  const nodeMod = req("node:sqlite") as {
    DatabaseSync: new (location: string) => SyncSqliteDbLike;
  };
  return new nodeMod.DatabaseSync(filename);
}

function createSyncSqliteExecutor(db: SyncSqliteDbLike): SqlExecutor {
  const prepareStmt = (sql: string): SyncStatementLike => {
    if (db.query) return db.query(sql);
    if (db.prepare) return db.prepare(sql);
    throw new Error("SQLite driver does not expose query/prepare.");
  };

  return {
    kind: "sqlite",
    flavor: "sqlite",
    async queryAll<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const stmt = prepareStmt(sql);
      const rows = stmt.all(...bindParams(params, false));
      return rows.map((row) => normalizeRow(row as Record<string, unknown>) as T);
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T | null> {
      const stmt = prepareStmt(sql);
      if (stmt.get) {
        const row = stmt.get(...bindParams(params, false));
        return row ? (normalizeRow(row as Record<string, unknown>) as T) : null;
      }
      const rows = stmt.all(...bindParams(params, false));
      return rows[0] ? (normalizeRow(rows[0] as Record<string, unknown>) as T) : null;
    },
    async execute(sql: string, params?: readonly unknown[]): Promise<{ rowCount: number }> {
      const stmt = prepareStmt(sql);
      const res = stmt.run(...bindParams(params, false));
      return { rowCount: Number(res?.changes ?? 0) };
    },
  };
}

function applySqlitePragmasSync(db: SyncSqliteDbLike): void {
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
}

export function createSqliteDialect(opts?: {
  filename?: string;
  runtime?: "auto" | "bun" | "node";
}): SqlDialect {
  const db = openSyncSqliteDb(opts?.filename ?? ":memory:", opts?.runtime ?? "auto");
  applySqlitePragmasSync(db);
  const direct = createSyncSqliteExecutor(db);
  const enqueue = createAsyncQueue();

  return {
    kind: "sqlite",
    flavor: "sqlite",
    queryAll: (sql, params) => enqueue(() => direct.queryAll(sql, params)),
    queryOne: (sql, params) => enqueue(() => direct.queryOne(sql, params)),
    execute: (sql, params) => enqueue(() => direct.execute(sql, params)),
    withTransaction: (fn) =>
      enqueue(async () => {
        db.exec("BEGIN IMMEDIATE;");
        try {
          const result = await fn(direct);
          db.exec("COMMIT;");
          return result;
        } catch (error) {
          try {
            db.exec("ROLLBACK;");
          } catch {}
          throw error;
        }
      }),
    ensureSchema: (schemaOpts) =>
      enqueue(async () => {
        const stmts = getSchemaStatements("sqlite", schemaOpts);
        db.exec("BEGIN IMMEDIATE;");
        try {
          for (const stmt of stmts) {
            db.exec(stmt);
          }
          db.exec("COMMIT;");
        } catch (error) {
          try {
            db.exec("ROLLBACK;");
          } catch {}
          throw error;
        }
      }),
    close: () =>
      enqueue(async () => {
        db.close();
      }),
  };
}

export function createNodeSqliteDialect(opts?: { filename?: string }): SqlDialect {
  return createSqliteDialect({ filename: opts?.filename, runtime: "node" });
}

function libsqlRowsToRecords<T extends Record<string, unknown>>(rs: ResultSet): T[] {
  return rs.rows.map((row) => {
    const record: Record<string, unknown> = {};
    for (let i = 0; i < rs.columns.length; i++) {
      const col = rs.columns[i];
      record[col] = row[i];
    }
    return record as T;
  });
}

export async function createLibsqlDialect(opts: {
  url: string;
  authToken?: string;
  syncUrl?: string;
  client?: LibsqlClient;
}): Promise<SqlDialect> {
  let client = opts.client;
  const ownsClient = !client;
  if (!client) {
    const mod = await import("@libsql/client");
    client = mod.createClient({
      url: opts.url,
      ...(opts.authToken ? { authToken: opts.authToken } : {}),
      ...(opts.syncUrl ? { syncUrl: opts.syncUrl } : {}),
    });
  }

  const isLocal = opts.url === ":memory:" || opts.url.startsWith("file:");
  if (isLocal) {
    try {
      await client.execute("PRAGMA journal_mode = WAL");
      await client.execute("PRAGMA synchronous = NORMAL");
      await client.execute("PRAGMA busy_timeout = 5000");
    } catch {}
  }
  try {
    await client.execute("PRAGMA foreign_keys = ON");
  } catch {}

  const enqueue = createAsyncQueue();

  const makeExecutor = (target: {
    execute(stmt: { sql: string; args?: InValue[] }): Promise<ResultSet>;
  }): SqlExecutor => ({
    kind: "libsql",
    flavor: "sqlite",
    async queryAll<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const rs = await target.execute({
        sql,
        args: bindParams(params, false) as InValue[],
      });
      return libsqlRowsToRecords<T>(rs);
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T | null> {
      const rs = await target.execute({
        sql,
        args: bindParams(params, false) as InValue[],
      });
      const rows = libsqlRowsToRecords<T>(rs);
      return rows[0] ?? null;
    },
    async execute(sql: string, params?: readonly unknown[]): Promise<{ rowCount: number }> {
      const rs = await target.execute({
        sql,
        args: bindParams(params, false) as InValue[],
      });
      return { rowCount: rs.rowsAffected };
    },
  });

  const direct = makeExecutor(client);
  const runOp = <T>(fn: () => Promise<T>): Promise<T> => (isLocal ? enqueue(fn) : fn());

  return {
    kind: "libsql",
    flavor: "sqlite",
    queryAll: (sql, params) => runOp(() => direct.queryAll(sql, params)),
    queryOne: (sql, params) => runOp(() => direct.queryOne(sql, params)),
    execute: (sql, params) => runOp(() => direct.execute(sql, params)),
    withTransaction: (fn) =>
      runOp(async () => {
        const tx = await client!.transaction("write");
        try {
          const result = await fn(makeExecutor(tx));
          await tx.commit();
          return result;
        } catch (error) {
          try {
            await tx.rollback();
          } catch {}
          throw error;
        } finally {
          tx.close();
        }
      }),
    ensureSchema: (schemaOpts) =>
      runOp(async () => {
        const stmts = getSchemaStatements("sqlite", schemaOpts);
        const tx = await client!.transaction("write");
        try {
          for (const stmt of stmts) {
            await tx.execute(stmt);
          }
          await tx.commit();
        } catch (error) {
          try {
            await tx.rollback();
          } catch {}
          throw error;
        } finally {
          tx.close();
        }
      }),
    close: () =>
      runOp(async () => {
        if (ownsClient) {
          client!.close();
        }
      }),
  };
}

export function createPostgresDialect(opts: {
  connectionString?: string;
  pool?: Pool;
  poolConfig?: PoolConfig;
}): SqlDialect {
  let pool = opts.pool;
  const ownsPool = !pool;
  if (!pool) {
    const req = createRequire(import.meta.url);
    const pgMod = req("pg") as { Pool: new (cfg: PoolConfig) => Pool };
    pool = new pgMod.Pool({
      ...(opts.poolConfig ?? {}),
      ...(opts.connectionString ? { connectionString: opts.connectionString } : {}),
    });
  }

  const makeExecutor = (target: {
    query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
  }): SqlExecutor => ({
    kind: "postgres",
    flavor: "postgres",
    async queryAll<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const translated = translatePlaceholders(sql, true);
      const res = await target.query(translated, bindParams(params, true));
      return res.rows as T[];
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T | null> {
      const translated = translatePlaceholders(sql, true);
      const res = await target.query(translated, bindParams(params, true));
      return (res.rows[0] as T | undefined) ?? null;
    },
    async execute(sql: string, params?: readonly unknown[]): Promise<{ rowCount: number }> {
      const translated = translatePlaceholders(sql, true);
      const res = await target.query(translated, bindParams(params, true));
      return { rowCount: res.rowCount ?? 0 };
    },
  });

  const direct = makeExecutor(pool);

  return {
    kind: "postgres",
    flavor: "postgres",
    queryAll: (sql, params) => direct.queryAll(sql, params),
    queryOne: (sql, params) => direct.queryOne(sql, params),
    execute: (sql, params) => direct.execute(sql, params),
    async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      const client: PoolClient = await pool!.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(makeExecutor(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {}
        throw error;
      } finally {
        client.release();
      }
    },
    async ensureSchema(schemaOpts): Promise<void> {
      const stmts = getSchemaStatements("postgres", schemaOpts);
      const client: PoolClient = await pool!.connect();
      try {
        await client.query("BEGIN");
        for (const stmt of stmts) {
          await client.query(stmt);
        }
        await client.query("COMMIT");
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {}
        throw error;
      } finally {
        client.release();
      }
    },
    async close(): Promise<void> {
      if (ownsPool) {
        await pool!.end();
      }
    },
  };
}

export async function openSqlDialect(config: SqlDialectConfig): Promise<SqlDialect> {
  if (config.driver === "sqlite") {
    return createSqliteDialect({ filename: config.filename, runtime: config.runtime });
  }
  if (config.driver === "libsql") {
    return createLibsqlDialect({
      url: config.url,
      authToken: config.authToken,
      syncUrl: config.syncUrl,
      client: config.client,
    });
  }
  return createPostgresDialect({
    connectionString: config.connectionString,
    pool: config.pool,
    poolConfig: config.poolConfig,
  });
}
