import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type {
  AnalyticsStore,
  AuthAdapter,
  AuthUserStore,
  FxRateProvider,
  PaymentAdapter,
  SafeUrlFetcher,
  TransportMeta,
  UserBridgeAdapter,
  WebhookUrlVerifier,
} from "@datafest/core";
import {
  StandaloneAuthAdapter,
  createDemoUserBridge,
  createLibsqlStore,
  createPostgresStore,
  createSqliteStore,
  type SqlDialect,
  type SqlAnalyticsStore,
  type SqlAuthUserStore,
} from "@datafest/adapter-sql";
import {
  CachedHttpFxRateProvider,
  StubFxRateProvider,
  createDataFestHandler,
  createDefaultPaymentAdapters,
  createHttpError,
  createPbkdf2PasswordHasher,
  type DataFestFetchHandler,
} from "@datafest/engine";
import { createMcpHttpExecutor, type McpHttpExecutor } from "@datafest/mcp";
import { scriptAssets } from "@datafest/sdk/assets";
import { createCrawlerIpVerifier } from "@datafest/sdk/crawler";
import { createEnvMailerAdapter } from "./mailer";
import { createNodeSsrfGuards } from "./ssrfGuard";

export type WebServerRuntime = {
  dialect: SqlDialect;
  store: AnalyticsStore;
  auth: AuthAdapter;
  authUsers: AuthUserStore;
  fxRates: FxRateProvider;
  userBridge?: UserBridgeAdapter;
  paymentAdapters: PaymentAdapter[];
  webhookUrlVerifier: WebhookUrlVerifier;
  safeFetch: SafeUrlFetcher;
  encryptionKeys?: string;
  explicitDemoBridge: boolean;
  demoBridgeDisabled: boolean;
  knownDemoWebsites: Set<string>;
  handler: DataFestFetchHandler;
};

async function siteHasDemoOrExternalAccounts(
  store: AnalyticsStore,
  knownDemoWebsites: Set<string>,
  websiteId: string,
): Promise<boolean> {
  if (knownDemoWebsites.has(websiteId)) {
    return true;
  }
  const site = await store.getWebsiteById(websiteId);
  if (!site) {
    return false;
  }
  if (site.domain === "demo.datafest.example.test") {
    knownDemoWebsites.add(websiteId);
    return true;
  }
  const visitors = await store.queryVisitors({
    websiteId,
    timezone: site.timezone,
    currency: site.currency,
    limit: 1000,
    offset: 0,
  });
  if (visitors.rows.some((row) => Boolean(row.externalUserId))) {
    knownDemoWebsites.add(websiteId);
    return true;
  }
  return false;
}

export function createAdaptiveDemoBridge(
  store: AnalyticsStore,
  knownDemoWebsites: Set<string>,
  delegate: UserBridgeAdapter,
  alwaysEnabled: boolean,
): UserBridgeAdapter {
  const isSiteAllowed = async (websiteId: string) =>
    alwaysEnabled || siteHasDemoOrExternalAccounts(store, knownDemoWebsites, websiteId);

  return {
    capabilities: delegate.capabilities,
    async getOverview(ctx, query) {
      if (!(await isSiteAllowed(ctx.websiteId))) {
        return {
          totals: {
            registered: 0,
            paid: 0,
            active: 0,
            free: 0,
            secondaryCount: 0,
          },
          series: [],
        };
      }
      return delegate.getOverview(ctx, query);
    },
    async listAccounts(ctx, query) {
      if (!(await isSiteAllowed(ctx.websiteId))) {
        return { rows: [], total: 0, hasMore: false };
      }
      return delegate.listAccounts(ctx, query);
    },
    async getPerson360(ctx, query) {
      if (!(await isSiteAllowed(ctx.websiteId))) {
        return null;
      }
      return delegate.getPerson360(ctx, query);
    },
    async lookupByVisitorIds(ctx, query) {
      if (!(await isSiteAllowed(ctx.websiteId))) {
        return {};
      }
      return delegate.lookupByVisitorIds(ctx, query);
    },
  };
}

type GlobalWithRuntime = typeof globalThis & {
  __datafestWebRuntimePromise?: Promise<WebServerRuntime>;
};

type LocalSecretsFile = {
  sessionSecret: string;
  encryptionKeys: string;
};

type StorageMode = "sqlite" | "libsql" | "postgres";

function resolveStorageMode(): StorageMode {
  const explicit = process.env.DATAFEST_STORAGE_MODE?.trim().toLowerCase();
  if (explicit === "postgres" || explicit === "postgresql") return "postgres";
  if (explicit === "libsql" || explicit === "turso") return "libsql";
  if (explicit === "sqlite") return "sqlite";
  if (process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim()) {
    return "postgres";
  }
  if (
    process.env.LIBSQL_URL?.trim() ||
    process.env.TURSO_DATABASE_URL?.trim() ||
    process.env.DATAFEST_SQLITE_PATH?.trim().startsWith("libsql://")
  ) {
    return "libsql";
  }
  return "sqlite";
}

type RuntimeFs = {
  chmodSync: typeof chmodSync;
  existsSync: typeof existsSync;
  mkdirSync: typeof mkdirSync;
  readFileSync: (filePath: string, encoding: "utf8") => string;
  writeFileSync: typeof writeFileSync;
};

const readTextFileSync: RuntimeFs["readFileSync"] = readFileSync;

const fsOps = new Map<keyof RuntimeFs, RuntimeFs[keyof RuntimeFs]>([
  ["chmodSync", chmodSync],
  ["existsSync", existsSync],
  ["mkdirSync", mkdirSync],
  ["readFileSync", readTextFileSync],
  ["writeFileSync", writeFileSync],
]);

function runtimeFs<K extends keyof RuntimeFs>(name: K): RuntimeFs[K] {
  const fn = fsOps.get(name);
  if (!fn) {
    throw new Error(`Missing fs operation: ${name}`);
  }
  return fn as RuntimeFs[K];
}

function runtimeCwd(): string {
  return Reflect.apply(process.cwd, process, []) as string;
}

function resolveSqliteFilename(): string {
  const raw = process.env.DATAFEST_SQLITE_PATH?.trim();
  if (!raw) {
    return path.resolve(runtimeCwd(), "datafest.db");
  }
  if (raw === ":memory:" || raw.startsWith("file:")) {
    return raw;
  }
  return path.isAbsolute(raw) ? raw : path.resolve(runtimeCwd(), raw);
}

function ensureLocalSecrets(sqliteFilename?: string): {
  sessionSecret: string;
  encryptionKeys?: string;
} {
  const envSession =
    process.env.DATAFEST_SESSION_SECRET?.trim() || process.env.SESSION_SECRET?.trim();
  const envEncryption = process.env.DATAFEST_ENCRYPTION_KEYS?.trim();

  if (envSession && envSession.length >= 16 && envEncryption) {
    return { sessionSecret: envSession, encryptionKeys: envEncryption };
  }

  let secretDir = path.resolve(runtimeCwd(), "data");
  if (sqliteFilename && sqliteFilename !== ":memory:" && !sqliteFilename.startsWith("file:")) {
    secretDir = path.dirname(sqliteFilename);
  } else if (sqliteFilename === ":memory:") {
    secretDir = path.join(os.tmpdir(), "datafest-runtime");
  }

  let persisted: LocalSecretsFile | null = null;
  const secretPath = path.join(secretDir, ".datafest-secrets.json");
  if (runtimeFs("existsSync")(secretDir)) {
    try {
      runtimeFs("chmodSync")(secretDir, 0o700);
    } catch {
    }
  }
  try {
    if (runtimeFs("existsSync")(secretPath)) {
      runtimeFs("chmodSync")(secretPath, 0o600);
      const parsed = JSON.parse(
        runtimeFs("readFileSync")(secretPath, "utf8"),
      ) as Partial<LocalSecretsFile>;
      if (
        typeof parsed.sessionSecret === "string" &&
        parsed.sessionSecret.length >= 16 &&
        typeof parsed.encryptionKeys === "string" &&
        parsed.encryptionKeys.length >= 32
      ) {
        persisted = {
          sessionSecret: parsed.sessionSecret,
          encryptionKeys: parsed.encryptionKeys,
        };
      }
    }
  } catch {
  }

  if (!persisted) {
    persisted = {
      sessionSecret: randomBytes(32).toString("hex"),
      encryptionKeys: `k1=${randomBytes(32).toString("base64")}`,
    };
    try {
      runtimeFs("mkdirSync")(secretDir, { recursive: true, mode: 0o700 });
      try {
        runtimeFs("chmodSync")(secretDir, 0o700);
      } catch {
      }
      runtimeFs("writeFileSync")(secretPath, JSON.stringify(persisted), { mode: 0o600 });
      runtimeFs("chmodSync")(secretPath, 0o600);
    } catch {
    }
  }

  return {
    sessionSecret:
      envSession && envSession.length >= 16 ? envSession : persisted.sessionSecret,
    encryptionKeys: envEncryption || persisted.encryptionKeys,
  };
}

async function openStorage(): Promise<{
  dialect: SqlDialect;
  store: SqlAnalyticsStore;
  authUsers: SqlAuthUserStore;
  sqliteFilename?: string;
}> {
  const mode = resolveStorageMode();
  if (mode === "postgres") {
    const connectionString =
      process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim();
    if (!connectionString) {
      throw new Error("DATABASE_URL is required when DATAFEST_STORAGE_MODE=postgres.");
    }
    const opened = await createPostgresStore({
      connectionString,
      ensureSchema: true,
      includeAuthUsers: true,
    });
    return opened;
  }

  if (mode === "libsql") {
    const sqlitePathFallback = process.env.DATAFEST_SQLITE_PATH?.trim();
    const rawUrl =
      process.env.LIBSQL_URL?.trim() ||
      process.env.TURSO_DATABASE_URL?.trim() ||
      sqlitePathFallback;
    if (!rawUrl) {
      throw new Error(
        "LIBSQL_URL (or DATAFEST_SQLITE_PATH) is required when DATAFEST_STORAGE_MODE=libsql.",
      );
    }
    const resolvedUrl =
      rawUrl === ":memory:" ||
      rawUrl.startsWith("libsql://") ||
      rawUrl.startsWith("https://") ||
      rawUrl.startsWith("http://") ||
      rawUrl.startsWith("file:")
        ? rawUrl
        : `file:${path.isAbsolute(rawUrl) ? rawUrl : path.resolve(runtimeCwd(), rawUrl)}`;
    const opened = await createLibsqlStore({
      url: resolvedUrl,
      authToken:
        process.env.LIBSQL_AUTH_TOKEN?.trim() ||
        process.env.TURSO_AUTH_TOKEN?.trim() ||
        process.env.DATAFEST_LIBSQL_AUTH_TOKEN?.trim(),
      ensureSchema: true,
      includeAuthUsers: true,
    });
    return {
      ...opened,
      ...(resolvedUrl.startsWith("file:")
        ? { sqliteFilename: resolvedUrl }
        : {}),
    };
  }

  const filename = resolveSqliteFilename();
  if (filename !== ":memory:" && !filename.startsWith("file:")) {
    runtimeFs("mkdirSync")(path.dirname(filename), { recursive: true });
  }
  const opened = await createSqliteStore({
    filename,
    runtime: "auto",
    ensureSchema: true,
    includeAuthUsers: true,
  });
  return { ...opened, sqliteFilename: filename };
}

async function buildWebServerRuntime(): Promise<WebServerRuntime> {
  const { dialect, store, authUsers, sqliteFilename } = await openStorage();
  const { sessionSecret, encryptionKeys } = ensureLocalSecrets(sqliteFilename);

  const publicBaseUrl = process.env.DATAFEST_PUBLIC_URL?.trim() || undefined;
  const cookieSecure =
    process.env.DATAFEST_COOKIE_SECURE === "true" ||
    Boolean(publicBaseUrl?.startsWith("https://"));

  const auth = new StandaloneAuthAdapter({
    store,
    userStore: authUsers,
    sessionSecret,
    cookieSecure,
  });

  const fxRates = new CachedHttpFxRateProvider({
    endpointBase: process.env.DATAFEST_FX_API_URL?.trim() || undefined,
    staticFallback: new StubFxRateProvider(),
  });
  const passwordHasher = createPbkdf2PasswordHasher();
  const paymentAdapters = createDefaultPaymentAdapters();
  const mailer = createEnvMailerAdapter() ?? undefined;
  const crawlerVerifier = createCrawlerIpVerifier();
  const cookielessSalt = process.env.DATAFEST_COOKIELESS_SALT?.trim() || undefined;
  const { webhookUrlVerifier, webhookDispatcher, safeFetch } = createNodeSsrfGuards();

  const demoBridgeEnv = process.env.DATAFEST_DEMO_BRIDGE?.trim().toLowerCase();
  const demoModeEnv = process.env.DATAFEST_DEMO_MODE?.trim().toLowerCase();
  const demoBridgeDisabled = demoBridgeEnv === "false";
  const explicitDemoBridge = demoBridgeEnv === "true" || demoModeEnv === "true";
  const knownDemoWebsites = new Set<string>();

  let userBridge: UserBridgeAdapter | undefined;
  if (!demoBridgeDisabled) {
    const baseBridge = createDemoUserBridge();
    userBridge = createAdaptiveDemoBridge(
      store,
      knownDemoWebsites,
      baseBridge,
      explicitDemoBridge,
    );
  }

  const trustedProxiesRaw = process.env.DATAFEST_TRUSTED_PROXIES?.trim();
  const trustedProxies = trustedProxiesRaw
    ? trustedProxiesRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  const trustProxyHeaders =
    process.env.DATAFEST_TRUST_PROXY_HEADERS === "true"
      ? true
      : process.env.DATAFEST_TRUST_PROXY_HEADERS === "false"
        ? false
        : undefined;

  let mcpExecutor: McpHttpExecutor | null = null;

  const engineHandler = createDataFestHandler({
    store,
    auth,
    userBridge,
    authUserStore: authUsers,
    scriptAssets,
    passwordHasher,
    fxRates,
    payments: paymentAdapters,
    mailer,
    crawlerVerifier,
    webhookUrlVerifier,
    webhookDispatcher,
    safeFetch,
    mcpHandler: (req, meta) => {
      if (!mcpExecutor) {
        throw createHttpError("MCP executor unavailable.", 503, "mcp_unavailable");
      }
      return mcpExecutor(req, meta);
    },
    encryptionKeys,
    cookielessSalt,
    trustedProxies,
    trustProxyHeaders,
    publicBaseUrl,
  });

  mcpExecutor = createMcpHttpExecutor({
    handler: engineHandler,
    store,
    auth,
    userBridge: userBridge ?? null,
    enableAccountsAddon: !demoBridgeDisabled,
    publicBaseUrl,
  });

  return {
    dialect,
    store,
    auth,
    authUsers,
    fxRates,
    userBridge,
    paymentAdapters,
    webhookUrlVerifier,
    safeFetch,
    encryptionKeys,
    explicitDemoBridge,
    demoBridgeDisabled,
    knownDemoWebsites,
    handler: engineHandler,
  };
}

export function getWebServerRuntime(): Promise<WebServerRuntime> {
  const g = globalThis as GlobalWithRuntime;
  if (!g.__datafestWebRuntimePromise) {
    g.__datafestWebRuntimePromise = buildWebServerRuntime().catch((err) => {
      delete g.__datafestWebRuntimePromise;
      throw err;
    });
  }
  return g.__datafestWebRuntimePromise;
}

export async function dispatchDataFestApiRequest(
  req: Request,
  meta?: TransportMeta,
): Promise<Response> {
  const runtime = await getWebServerRuntime();
  return runtime.handler(req, meta);
}
