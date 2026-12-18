import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  DemoUserBridge,
  StandaloneAuthAdapter,
  createLibsqlStore,
  createPostgresStore,
  createSqliteStore,
  translatePlaceholders,
  type SqlDialect,
  type SqlExecutor,
} from "@datafest/adapter-sql";
import {
  createCrawlerIpVerifier,
  type AnalyticsStore,
  type AuthUserStore,
  type FxRateProvider,
  type MailerAdapter,
  type SafeUrlFetcher,
  type TransportMeta,
  type UserBridgeAdapter,
  type WebhookDispatcher,
  type WebhookUrlVerifier,
} from "@datafest/core";
import {
  CachedHttpFxRateProvider,
  StubFxRateProvider,
  createDataFestHandler,
  type DataFestFetchHandler,
} from "@datafest/engine";
import { createMcpHttpExecutor, type McpHttpExecutor } from "@datafest/mcp";
import { scriptAssets } from "@datafest/sdk/assets";
import {
  createNodeSsrfGuards as createSdkNodeSsrfGuards,
  isPublicRoutableIp,
} from "@datafest/sdk/ssrf";
import {
  formatCliError,
  generateEncryptionKeysEnvValue,
  generateSessionSecret,
  loadProjectDataFestConfig,
  loadProjectEnv,
  resolveEnvAlias,
} from "./config";

export { isPublicRoutableIp };
export type DnsRecord = { address: string; family: 4 | 6 };

export function createNodeSsrfGuards(opts: {
  dnsLookup?: (hostname: string) => Promise<DnsRecord[]>;
} = {}): {
  webhookUrlVerifier: WebhookUrlVerifier;
  webhookDispatcher: WebhookDispatcher;
  safeFetch: SafeUrlFetcher;
} {
  return createSdkNodeSsrfGuards(opts);
}

export function createEnvMailerAdapter(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch = fetch,
): MailerAdapter | undefined {
  const resendKey = env.RESEND_API_KEY?.trim();
  if (!resendKey) return undefined;
  const from = env.DATAFEST_EMAIL_FROM?.trim() || "DataFest <noreply@datafest.local>";
  return {
    supportsIsolate: true,
    async sendEmail(input) {
      const res = await fetchFn("https://api.resend.com/emails", {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: `Bearer ${resendKey}`,
          "content-type": "application/json",
          ...(input.idempotencyKey ? { "idempotency-key": input.idempotencyKey } : {}),
        },
        body: JSON.stringify({
          from,
          to: Array.isArray(input.to) ? input.to : [input.to],
          subject: input.subject,
          text: input.text,
          ...(input.html ? { html: input.html } : {}),
          ...(input.replyTo ? { reply_to: input.replyTo } : {}),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) {
        throw new Error(json.message ?? `Resend HTTP ${res.status}`);
      }
      return { providerMessageId: json.id };
    },
  };
}

export type OpenStoreOptions = {
  dir?: string;
  storageMode?: string;
  db?: "sqlite" | "libsql" | "postgres";
  sqlitePath?: string;
  databaseUrl?: string;
  tablePrefix?: string;
  libsqlAuthToken?: string;
  env?: Record<string, string | undefined>;
  includeAuthUsers?: boolean;
};

export type VerifyProbeCleanupInput = {
  websiteId: string;
  visitorId: string;
  tokenId?: string;
  tokenDigest?: string;
};

type PgPoolLike = {
  query(sqlText: string, params?: readonly unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  connect(): Promise<{
    query(sqlText: string, params?: readonly unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
    release(): void;
  }>;
  end(): Promise<void>;
};

type AdapterDrizzleDynamicModule = {
  defineDataFestPgSchema(opts?: { tablePrefix?: string; includeAuthUsers?: boolean }): unknown;
  ensureDataFestPgSchema(
    executor: { query(sqlText: string): Promise<unknown> },
    opts?: { tablePrefix?: string; includeAuthUsers?: boolean },
  ): Promise<void>;
  createDrizzleAnalyticsStore(
    db: unknown,
    opts?: { schema?: unknown; tablePrefix?: string },
  ): AnalyticsStore;
  createDrizzleAuthUserStore(
    db: unknown,
    opts?: { schema?: unknown; tablePrefix?: string },
  ): AuthUserStore;
};

export function resolveCliSqlitePath(projectDir: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  if (
    trimmed === ":memory:" ||
    trimmed.startsWith("libsql://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://")
  ) {
    return trimmed;
  }
  if (trimmed.startsWith("file:")) {
    const filePart = trimmed.slice("file:".length);
    return path.isAbsolute(filePart) ? filePart : path.resolve(projectDir, filePart);
  }
  return path.resolve(projectDir, trimmed);
}

function validateTablePrefix(prefix: string): string {
  if (!/^[a-zA-Z0-9_]*$/.test(prefix)) {
    throw new Error("Invalid tablePrefix: only alphanumeric and underscore characters are allowed.");
  }
  return prefix;
}

function quoteSqlIdent(name: string): string {
  return `"${name.replace(/"/g, "\"\"")}"`;
}

function createPoolDialect(pool: PgPoolLike): SqlDialect {
  const makeExecutor = (
    runner: {
      query(sqlText: string, params?: readonly unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
    },
  ): SqlExecutor => ({
    kind: "postgres",
    flavor: "postgres",
    async queryAll<T extends Record<string, unknown> = Record<string, unknown>>(
      sqlText: string,
      params: readonly unknown[] = [],
    ): Promise<T[]> {
      const translated = translatePlaceholders(sqlText, true);
      const res = await runner.query(translated, params);
      return res.rows as T[];
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sqlText: string,
      params: readonly unknown[] = [],
    ): Promise<T | null> {
      const translated = translatePlaceholders(sqlText, true);
      const res = await runner.query(translated, params);
      return (res.rows[0] as T | undefined) ?? null;
    },
    async execute(sqlText: string, params: readonly unknown[] = []): Promise<{ rowCount: number }> {
      const translated = translatePlaceholders(sqlText, true);
      const res = await runner.query(translated, params);
      return { rowCount: res.rowCount ?? 0 };
    },
  });

  const base = makeExecutor(pool);
  return {
    ...base,
    async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(makeExecutor(client));
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    async ensureSchema(): Promise<void> {
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

function createEmbeddedAuthUsersStub(): AuthUserStore {
  return {
    async countAuthUsers() {
      return 0;
    },
    async upsertAuthUser() {
      throw new Error("Embedded Drizzle mode uses host application users unless includeAuthUsers is enabled.");
    },
    async getAuthUserByEmail() {
      return null;
    },
    async getAuthUserById() {
      return null;
    },
    async updateAuthUser() {
      return null;
    },
  };
}

async function openDrizzleCliStore(opts: {
  projectDir: string;
  databaseUrl: string;
  tablePrefix: string;
  includeAuthUsers: boolean;
}): Promise<{
  dialect: SqlDialect;
  store: AnalyticsStore;
  authUsers: AuthUserStore;
}> {
  const pkgJsonPath = path.join(opts.projectDir, "package.json");
  const projectReq = existsSync(pkgJsonPath) ? createRequire(pkgJsonPath) : null;
  const fallbackAdapterPkg = path.resolve(import.meta.dir, "..", "..", "adapter-drizzle", "package.json");
  const fallbackAdapterReq = existsSync(fallbackAdapterPkg) ? createRequire(fallbackAdapterPkg) : null;
  const monorepoAdapterEntry = path.resolve(import.meta.dir, "..", "..", "adapter-drizzle", "src", "index.ts");

  let adapterEntryPath = "";
  if (projectReq) {
    try {
      adapterEntryPath = projectReq.resolve("@datafest/adapter-drizzle");
    } catch {
    }
  }
  if (!adapterEntryPath && existsSync(monorepoAdapterEntry)) {
    adapterEntryPath = monorepoAdapterEntry;
  }
  if (!adapterEntryPath) {
    throw new Error("Unable to locate @datafest/adapter-drizzle for embedded-drizzle store.");
  }

  const resolveDep = <T>(id: string): T => {
    if (projectReq) {
      try {
        return projectReq(id) as T;
      } catch {
      }
    }
    if (fallbackAdapterReq) {
      try {
        return fallbackAdapterReq(id) as T;
      } catch {
      }
    }
    const selfReq = createRequire(import.meta.url);
    return selfReq(id) as T;
  };

  const adapterMod = (await import(pathToFileURL(adapterEntryPath).href)) as AdapterDrizzleDynamicModule;
  const pgMod = resolveDep<{ Pool: new (cfg: { connectionString: string }) => PgPoolLike }>("pg");
  const drizzlePgMod = resolveDep<{ drizzle: (pool: PgPoolLike, cfg: { schema: unknown }) => unknown }>(
    "drizzle-orm/node-postgres",
  );

  const pool = new pgMod.Pool({ connectionString: opts.databaseUrl });
  try {
    const schema = adapterMod.defineDataFestPgSchema({
      tablePrefix: opts.tablePrefix,
      includeAuthUsers: opts.includeAuthUsers,
    });
    await adapterMod.ensureDataFestPgSchema(pool, {
      tablePrefix: opts.tablePrefix,
      includeAuthUsers: opts.includeAuthUsers,
    });
    const db = drizzlePgMod.drizzle(pool, { schema });
    const store = adapterMod.createDrizzleAnalyticsStore(db, {
      schema,
      tablePrefix: opts.tablePrefix,
    });
    const authUsers = opts.includeAuthUsers
      ? adapterMod.createDrizzleAuthUserStore(db, { schema, tablePrefix: opts.tablePrefix })
      : createEmbeddedAuthUsersStub();
    return {
      dialect: createPoolDialect(pool),
      store,
      authUsers,
    };
  } catch (err) {
    await pool.end().catch(() => {});
    throw new Error(formatCliError(err));
  }
}

async function runVerifyProbeCleanup(
  dialect: SqlDialect,
  tablePrefix: string,
  input: VerifyProbeCleanupInput,
): Promise<void> {
  const ecTable = quoteSqlIdent(`${tablePrefix}event_contexts`);
  const eventsTable = quoteSqlIdent(`${tablePrefix}events`);
  const sessionsTable = quoteSqlIdent(`${tablePrefix}visitor_sessions`);
  const visitorsTable = quoteSqlIdent(`${tablePrefix}visitors`);
  const tokensTable = quoteSqlIdent(`${tablePrefix}api_tokens`);
  const authSessionsTable = quoteSqlIdent(`${tablePrefix}auth_sessions`);

  await dialect.execute(
    `DELETE FROM ${ecTable} WHERE website_id = ? AND event_key IN (SELECT event_key FROM ${eventsTable} WHERE website_id = ? AND visitor_id = ?)`,
    [input.websiteId, input.websiteId, input.visitorId],
  );
  await dialect.execute(
    `DELETE FROM ${eventsTable} WHERE website_id = ? AND visitor_id = ?`,
    [input.websiteId, input.visitorId],
  );
  await dialect.execute(
    `DELETE FROM ${sessionsTable} WHERE website_id = ? AND visitor_id = ?`,
    [input.websiteId, input.visitorId],
  );
  await dialect.execute(
    `DELETE FROM ${visitorsTable} WHERE website_id = ? AND visitor_id = ?`,
    [input.websiteId, input.visitorId],
  );

  let targetTokenId = input.tokenId;
  if (!targetTokenId && input.tokenDigest) {
    const tokenRow = await dialect.queryOne<{ id: string }>(
      `SELECT id FROM ${tokensTable} WHERE digest = ?`,
      [input.tokenDigest],
    );
    if (tokenRow?.id) {
      targetTokenId = tokenRow.id;
    }
  }
  if (input.websiteId) {
    await dialect.execute(
      `DELETE FROM ${authSessionsTable} WHERE kind = 'rate_limit' AND token_hash LIKE ?`,
      [`rl:ingest:${input.websiteId}:%`],
    );
  }
  if (targetTokenId) {
    await dialect.execute(
      `DELETE FROM ${authSessionsTable} WHERE kind = 'rate_limit' AND token_hash = ?`,
      [`rl:mcp:${targetTokenId}`],
    );
  }
  if (input.tokenDigest) {
    await dialect.execute(
      `DELETE FROM ${authSessionsTable} WHERE kind = 'rate_limit' AND token_hash = ?`,
      [`rl:mcp:tok:${input.tokenDigest}`],
    );
  }

  if (input.tokenId) {
    await dialect.execute(`DELETE FROM ${tokensTable} WHERE id = ?`, [input.tokenId]);
  }
}

export async function openCliStore(opts: OpenStoreOptions = {}): Promise<{
  dialect: SqlDialect;
  store: AnalyticsStore;
  authUsers: AuthUserStore;
  env: Record<string, string | undefined>;
  mode: "standalone" | "embedded-drizzle";
  tablePrefix: string;
  cleanupVerifyProbe: (input: VerifyProbeCleanupInput) => Promise<void>;
}> {
  const projectDir = path.resolve(opts.dir ?? process.cwd());
  const env = loadProjectEnv(projectDir, opts.env ?? process.env);
  const projectCfg = loadProjectDataFestConfig(projectDir);
  const dbOverride = opts.db?.trim().toLowerCase() ?? "";
  const rawMode = (opts.storageMode ?? env.DATAFEST_STORAGE_MODE ?? projectCfg?.mode ?? "")
    .trim()
    .toLowerCase();
  const explicitPrefix =
    opts.tablePrefix?.trim() ??
    env.DATAFEST_TABLE_PREFIX?.trim() ??
    projectCfg?.tablePrefix?.trim();
  const databaseUrl = opts.databaseUrl ?? env.DATABASE_URL?.trim();

  const rawSqlitePath =
    opts.sqlitePath ??
    env.DATAFEST_SQLITE_PATH?.trim() ??
    "datafest.db";
  const sqlitePath = resolveCliSqlitePath(projectDir, rawSqlitePath);

  const forceSqliteOrLibsql = dbOverride === "sqlite" || dbOverride === "libsql";
  const isDrizzleMode =
    !forceSqliteOrLibsql &&
    (rawMode === "drizzle" ||
      rawMode === "embedded-drizzle" ||
      (Boolean(explicitPrefix) && (dbOverride === "postgres" || Boolean(databaseUrl))));

  if (isDrizzleMode) {
    if (!databaseUrl) {
      throw new Error("DATABASE_URL is required when using embedded-drizzle mode.");
    }
    const tablePrefix = validateTablePrefix(explicitPrefix || "df_");
    const includeAuthUsers = opts.includeAuthUsers ?? false;
    const opened = await openDrizzleCliStore({
      projectDir,
      databaseUrl,
      tablePrefix,
      includeAuthUsers,
    });
    return {
      ...opened,
      env,
      mode: "embedded-drizzle",
      tablePrefix,
      cleanupVerifyProbe: (input) => runVerifyProbeCleanup(opened.dialect, tablePrefix, input),
    };
  }

  const effectiveSqlMode = dbOverride || rawMode || (projectCfg?.db ?? "");
  if (
    effectiveSqlMode === "postgres" ||
    (effectiveSqlMode !== "sqlite" && effectiveSqlMode !== "libsql" && databaseUrl)
  ) {
    if (!databaseUrl) {
      throw new Error("DATABASE_URL is required when using postgres storage mode.");
    }
    let opened: Awaited<ReturnType<typeof createPostgresStore>>;
    try {
      opened = await createPostgresStore({
        connectionString: databaseUrl,
        includeAuthUsers: opts.includeAuthUsers ?? true,
      });
    } catch (err) {
      throw new Error(formatCliError(err));
    }
    return {
      ...opened,
      env,
      mode: "standalone",
      tablePrefix: "",
      cleanupVerifyProbe: (input) => runVerifyProbeCleanup(opened.dialect, "", input),
    };
  }

  const libsqlUrl =
    opts.sqlitePath ??
    env.LIBSQL_URL?.trim() ??
    env.TURSO_DATABASE_URL?.trim() ??
    (sqlitePath.startsWith("libsql://") || sqlitePath.startsWith("https://")
      ? sqlitePath
      : undefined);

  if (
    effectiveSqlMode === "libsql" ||
    sqlitePath.startsWith("libsql://") ||
    sqlitePath.startsWith("https://")
  ) {
    const resolvedUrl = libsqlUrl ?? sqlitePath;
    const opened = await createLibsqlStore({
      url:
        resolvedUrl === ":memory:" ||
        resolvedUrl.startsWith("libsql://") ||
        resolvedUrl.startsWith("https://") ||
        resolvedUrl.startsWith("http://") ||
        resolvedUrl.startsWith("file:")
          ? resolvedUrl
          : `file:${resolvedUrl}`,
      authToken:
        opts.libsqlAuthToken ??
        env.LIBSQL_AUTH_TOKEN?.trim() ??
        env.TURSO_AUTH_TOKEN?.trim() ??
        env.DATAFEST_LIBSQL_AUTH_TOKEN?.trim(),
      includeAuthUsers: opts.includeAuthUsers ?? true,
    });
    return {
      ...opened,
      env,
      mode: "standalone",
      tablePrefix: "",
      cleanupVerifyProbe: (input) => runVerifyProbeCleanup(opened.dialect, "", input),
    };
  }

  if (sqlitePath !== ":memory:" && !sqlitePath.startsWith("file:")) {
    mkdirSync(path.dirname(sqlitePath), { recursive: true });
  }
  const opened = await createSqliteStore({
    filename: sqlitePath,
    includeAuthUsers: opts.includeAuthUsers ?? true,
  });
  return {
    ...opened,
    env,
    mode: "standalone",
    tablePrefix: "",
    cleanupVerifyProbe: (input) => runVerifyProbeCleanup(opened.dialect, "", input),
  };
}

export type CliServerRuntimeOptions = OpenStoreOptions & {
  publicBaseUrl?: string;
  encryptionKeys?: string;
  sessionSecret?: string;
  cookieSecure?: boolean;
  withDemoAccounts?: boolean;
  trustedProxies?: string | readonly string[];
  trustProxyHeaders?: boolean;
  fxRates?: FxRateProvider;
  offlineFx?: boolean;
  mailer?: MailerAdapter;
  cookielessSalt?: string;
  dnsLookup?: (hostname: string) => Promise<DnsRecord[]>;
  nowMs?: () => number;
};

export type CliServerRuntime = {
  dialect: SqlDialect;
  store: AnalyticsStore;
  authUsers: AuthUserStore;
  auth: StandaloneAuthAdapter;
  userBridge?: UserBridgeAdapter;
  handler: DataFestFetchHandler;
  mcpExecutor: McpHttpExecutor;
  env: Record<string, string | undefined>;
  mode: "standalone" | "embedded-drizzle";
  tablePrefix: string;
  cleanupVerifyProbe: (input: VerifyProbeCleanupInput) => Promise<void>;
  close: () => Promise<void>;
};

export async function createCliServerRuntime(
  opts: CliServerRuntimeOptions = {},
): Promise<CliServerRuntime> {
  const { dialect, store, authUsers, env, mode, tablePrefix, cleanupVerifyProbe } =
    await openCliStore(opts);
  const publicBaseUrl =
    opts.publicBaseUrl ??
    resolveEnvAlias(env, "DATAFEST_PUBLIC_URL", "DATAFEST_API_URL") ??
    "http://localhost:3000";

  const sessionSecret =
    opts.sessionSecret ??
    env.DATAFEST_SESSION_SECRET?.trim() ??
    generateSessionSecret();

  const encryptionKeys =
    opts.encryptionKeys ??
    env.DATAFEST_ENCRYPTION_KEYS?.trim() ??
    generateEncryptionKeysEnvValue("v1");

  const cookieSecure =
    opts.cookieSecure ?? publicBaseUrl.toLowerCase().startsWith("https://");

  const auth = new StandaloneAuthAdapter({
    store,
    userStore: authUsers,
    sessionSecret,
    cookieSecure,
  });

  const demoMode = opts.withDemoAccounts ?? env.DATAFEST_DEMO_MODE === "true";
  const userBridge = demoMode ? new DemoUserBridge() : undefined;
  const { webhookUrlVerifier, webhookDispatcher, safeFetch } = createNodeSsrfGuards({
    dnsLookup: opts.dnsLookup,
  });

  const fxRates =
    opts.fxRates ??
    (opts.offlineFx || env.DATAFEST_FX_OFFLINE === "true"
      ? new StubFxRateProvider()
      : new CachedHttpFxRateProvider({
          endpointBase: env.DATAFEST_FX_API_URL?.trim() || undefined,
          staticFallback: new StubFxRateProvider(),
        }));

  const mailer = opts.mailer ?? createEnvMailerAdapter(env);
  const trustedProxies = opts.trustedProxies ?? env.DATAFEST_TRUSTED_PROXIES;
  const trustProxyHeaders =
    opts.trustProxyHeaders ??
    (env.DATAFEST_TRUST_PROXY_HEADERS === "true" || Boolean(trustedProxies));

  let dataFestHandler!: DataFestFetchHandler;
  const mcpExecutor = createMcpHttpExecutor({
    handler: (req: Request, meta?: TransportMeta) => dataFestHandler(req, meta),
    store,
    auth,
    userBridge: userBridge ?? null,
    publicBaseUrl,
    nowMs: opts.nowMs,
  });

  dataFestHandler = createDataFestHandler({
    store,
    auth,
    userBridge,
    authUserStore: authUsers,
    scriptAssets,
    fxRates,
    mailer,
    crawlerVerifier: createCrawlerIpVerifier(),
    webhookUrlVerifier,
    webhookDispatcher,
    safeFetch,
    mcpHandler: (req, meta) => mcpExecutor(req, meta),
    encryptionKeys,
    cookielessSalt:
      opts.cookielessSalt ?? (env.DATAFEST_COOKIELESS_SALT?.trim() || undefined),
    trustedProxies,
    trustProxyHeaders,
    publicBaseUrl,
    nowMs: opts.nowMs,
  });

  return {
    dialect,
    store,
    authUsers,
    auth,
    userBridge,
    handler: dataFestHandler,
    mcpExecutor,
    env,
    mode,
    tablePrefix,
    cleanupVerifyProbe,
    close: async () => {
      await mcpExecutor.close();
      await dialect.close();
    },
  };
}

export type StandaloneServerOptions = CliServerRuntimeOptions & {
  port?: number;
  hostname?: string;
  mode?: "dev" | "start";
  uiUrl?: string;
  noUi?: boolean;
};

export type RunningStandaloneServer = {
  port: number;
  hostname: string;
  url: string;
  uiUrl: string | null;
  runtime: CliServerRuntime;
  stop: () => Promise<void>;
};

async function findFreePort(hostname: string): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, hostname, () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 3001;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function findAppsWebRoot(startDir: string): string | null {
  const candidates = [
    path.join(startDir, "apps", "web"),
    path.resolve(startDir, "..", "..", "apps", "web"),
    path.resolve(import.meta.dir, "..", "..", "..", "apps", "web"),
  ];
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "package.json"))) {
      return candidate;
    }
  }
  return null;
}

async function proxyToUiServer(
  req: Request,
  uiBaseUrl: string,
  remoteAddress: string | null,
): Promise<Response> {
  const incomingUrl = new URL(req.url);
  const targetUrl = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, uiBaseUrl);
  const headers = new Headers(req.headers);
  headers.set("x-forwarded-host", incomingUrl.host);
  headers.set("x-forwarded-proto", incomingUrl.protocol.replace(/:$/, ""));
  if (remoteAddress) {
    const prev = headers.get("x-forwarded-for");
    headers.set("x-forwarded-for", prev ? `${prev}, ${remoteAddress}` : remoteAddress);
  }
  headers.delete("host");

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const body = hasBody ? await req.arrayBuffer() : undefined;

  try {
    const upstream = await fetch(targetUrl.toString(), {
      method: req.method,
      headers,
      body,
      redirect: "manual",
    });
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: upstream.headers,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "UI upstream unavailable.";
    return new Response(
      JSON.stringify({ status: "error", error: msg, code: "ui_upstream_error" }),
      {
        status: 502,
        headers: { "content-type": "application/json; charset=utf-8" },
      },
    );
  }
}

export async function startStandaloneServer(
  opts: StandaloneServerOptions = {},
): Promise<RunningStandaloneServer> {
  const projectDir = path.resolve(opts.dir ?? process.cwd());
  const hostname = opts.hostname ?? "127.0.0.1";
  const requestedPort = opts.port ?? Number(process.env.PORT ?? 3000);

  let readyPromise!: Promise<{
    runtime: CliServerRuntime;
    uiUrl: string | null;
    uiProc: ReturnType<typeof Bun.spawn> | null;
  }>;

  const server = Bun.serve({
    hostname,
    port: requestedPort,
    idleTimeout: 120,
    fetch: async (req, bunServer) => {
      const { runtime, uiUrl } = await readyPromise;
      const url = new URL(req.url);
      const pathname = url.pathname;
      const remoteAddress = bunServer.requestIP(req)?.address ?? null;

      if (
        pathname === "/api" ||
        pathname.startsWith("/api/") ||
        pathname.startsWith("/js/") ||
        pathname.startsWith("/.well-known/")
      ) {
        return runtime.handler(req, { remoteAddress });
      }

      if (uiUrl) {
        return proxyToUiServer(req, uiUrl, remoteAddress);
      }

      return new Response(
        JSON.stringify({
          service: "datafest",
          status: "ok",
          endpoints: {
            health: "/api/health",
            ingest: "/api/events",
            script: "/js/script.js",
            mcp: "/api/mcp",
          },
        }),
        {
          status: pathname === "/" ? 200 : 404,
          headers: { "content-type": "application/json; charset=utf-8" },
        },
      );
    },
  });

  const actualPort = server.port ?? requestedPort;
  const boundHostname = server.hostname ?? hostname;
  const publicBaseUrl = opts.publicBaseUrl ?? `http://${boundHostname}:${actualPort}`;

  readyPromise = (async () => {
    const runtime = await createCliServerRuntime({
      ...opts,
      storageMode: opts.storageMode,
      dir: projectDir,
      publicBaseUrl,
    });

    let uiUrl: string | null = opts.uiUrl ? opts.uiUrl.replace(/\/+$/, "") : null;
    let uiProc: ReturnType<typeof Bun.spawn> | null = null;

    if (!uiUrl && !opts.noUi) {
      const webRoot = findAppsWebRoot(projectDir);
      if (webRoot) {
        const standaloneEntry = path.join(webRoot, ".next", "standalone", "apps", "web", "server.js");
        if (opts.mode === "start" && existsSync(standaloneEntry)) {
          const uiPort = await findFreePort("127.0.0.1");
          uiProc = Bun.spawn([process.execPath, "--bun", standaloneEntry], {
            cwd: path.dirname(standaloneEntry),
            env: {
              ...process.env,
              ...Object.fromEntries(
                Object.entries(runtime.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
              ),
              PORT: String(uiPort),
              HOSTNAME: "127.0.0.1",
            },
            stdout: "inherit",
            stderr: "inherit",
          });
          uiUrl = `http://127.0.0.1:${uiPort}`;
        } else if (opts.mode === "dev" && existsSync(path.join(webRoot, "node_modules"))) {
          const uiPort = await findFreePort("127.0.0.1");
          uiProc = Bun.spawn([process.execPath, "run", "dev", "--port", String(uiPort)], {
            cwd: webRoot,
            env: {
              ...process.env,
              ...Object.fromEntries(
                Object.entries(runtime.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
              ),
              HOSTNAME: "127.0.0.1",
            },
            stdout: "inherit",
            stderr: "inherit",
          });
          uiUrl = `http://127.0.0.1:${uiPort}`;
        }
      }
    }

    return { runtime, uiUrl, uiProc };
  })();

  let started: Awaited<typeof readyPromise>;
  try {
    started = await readyPromise;
  } catch (err) {
    server.stop(true);
    throw err;
  }

  return {
    port: actualPort,
    hostname: boundHostname,
    url: `http://${boundHostname}:${actualPort}`,
    uiUrl: started.uiUrl,
    runtime: started.runtime,
    stop: async () => {
      server.stop(true);
      if (started.uiProc) {
        try {
          started.uiProc.kill();
        } catch {
        }
      }
      await started.runtime.close();
    },
  };
}

export async function startMcpHttpServer(opts: {
  port?: number;
  hostname?: string;
  baseUrl?: string;
  token?: string;
  defaultWebsiteId?: string;
  dir?: string;
  storageMode?: string;
  db?: "sqlite" | "libsql" | "postgres";
  sqlitePath?: string;
  databaseUrl?: string;
  tablePrefix?: string;
} = {}): Promise<{
  port: number;
  url: string;
  stop: () => Promise<void>;
}> {
  const hostname = opts.hostname ?? "127.0.0.1";
  const requestedPort = opts.port ?? 3001;

  if (opts.baseUrl) {
    const targetBase = opts.baseUrl.replace(/\/+$/, "");
    const server = Bun.serve({
      hostname,
      port: requestedPort,
      idleTimeout: 120,
      fetch: async (req) => {
        const url = new URL(req.url);
        if (url.pathname === "/api/mcp" || url.pathname === "/api/chatgpt/mcp") {
          const upstreamUrl = `${targetBase}${url.pathname}${url.search}`;
          const headers = new Headers();
          for (const key of [
            "authorization",
            "content-type",
            "accept",
            "mcp-session-id",
            "mcp-protocol-version",
            "last-event-id",
            "origin",
          ]) {
            const val = req.headers.get(key);
            if (val) headers.set(key, val);
          }
          const method = req.method.toUpperCase();
          const body =
            method === "GET" || method === "HEAD" || method === "OPTIONS"
              ? undefined
              : await req.arrayBuffer();
          const upstreamRes = await fetch(upstreamUrl, {
            method,
            headers,
            body,
            redirect: "error",
          });
          const resHeaders = new Headers();
          for (const key of [
            "content-type",
            "cache-control",
            "www-authenticate",
            "mcp-session-id",
            "x-ratelimit-limit",
            "x-ratelimit-remaining",
            "x-ratelimit-reset",
            "retry-after",
          ]) {
            const val = upstreamRes.headers.get(key);
            if (val) resHeaders.set(key, val);
          }
          return new Response(upstreamRes.body, {
            status: upstreamRes.status,
            headers: resHeaders,
          });
        }
        if (url.pathname === "/api/health") {
          return Response.json({ ok: true, mode: "mcp-proxy" });
        }
        return Response.json({ error: "Not found" }, { status: 404 });
      },
    });
    const port = server.port ?? requestedPort;
    return {
      port,
      url: `http://${hostname}:${port}`,
      stop: async () => {
        server.stop(true);
      },
    };
  }

  const runtime = await createCliServerRuntime({
    dir: opts.dir,
    storageMode: opts.storageMode,
    db: opts.db,
    sqlitePath: opts.sqlitePath,
    databaseUrl: opts.databaseUrl,
    tablePrefix: opts.tablePrefix,
    publicBaseUrl: `http://${hostname}:${requestedPort}`,
  });

  const server = Bun.serve({
    hostname,
    port: requestedPort,
    idleTimeout: 120,
    fetch: async (req, bunServer) => {
      const remoteAddress = bunServer.requestIP(req)?.address ?? null;
      return runtime.handler(req, { remoteAddress });
    },
  });
  const port = server.port ?? requestedPort;
  return {
    port,
    url: `http://${hostname}:${port}`,
    stop: async () => {
      server.stop(true);
      await runtime.close();
    },
  };
}
