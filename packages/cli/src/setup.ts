import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { SqlDialect } from "@datafest/adapter-sql";
import {
  CANONICAL_TOKEN_SCOPES,
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  SITE_KEY_DEFAULT_SCOPES,
  assertValidTokenScopes,
  isCanonicalTokenScope,
  isValidCurrencyCode,
  isValidTimeZone,
  type AnalyticsStore,
  type TokenScope,
  type WebsiteRecord,
} from "@datafest/core";
import {
  createHttpError,
  decryptSecretWithAad,
  encryptSecretWithAad,
  hmacSha256Hex,
  integrationAad,
  maskApiToken,
  parseEncryptionKeyRing,
  randomHex,
  randomUuid,
  runCsvImport,
  runJsonImport,
  runPlausibleZipImport,
  sha256Hex,
  type ExportArchiveManifest,
  type ImportRunResult,
} from "@datafest/engine";
import {
  formatCliError,
  generateCookielessSalt,
  generateEncryptionKeysEnvValue,
  generateSessionSecret,
  loadProjectDataFestConfig,
  loadProjectEnv,
  parseEnvText,
  upsertEnvFile,
} from "./config";
import {
  openCliStore,
  resolveCliSqlitePath,
  startStandaloneServer,
} from "./server";

const IGNORED_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "coverage",
  ".datafest",
  ".turbo",
  ".vercel",
]);

const SOURCE_SCAN_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".astro",
  ".vue",
  ".svelte",
  ".py",
  ".rb",
  ".go",
  ".php",
]);

const PAYMENT_PROVIDERS = [
  "stripe",
  "lemonsqueezy",
  "polar",
  "paddle",
  "square",
  "shopify",
  "woocommerce",
  "generic",
] as const;

export type SetupRecommendation =
  | "standalone"
  | "embedded-drizzle"
  | "embedded-convex";

export type SetupDetectReport = {
  dir: string;
  recommendation: SetupRecommendation;
  frameworks: string[];
  databases: string[];
  filesWithDatafest: string[];
  scriptTags: Array<{ file: string; src: string; websiteId?: string; domain?: string }>;
  domainsDetected: string[];
  envVarsFound: Array<{ file: string; key: string }>;
  paymentProvidersDetected: string[];
  hasVisitorCookieRefs: boolean;
  hasClientSdkCalls: boolean;
  hasDeclarativeAttributes: boolean;
  websiteIds: string[];
  scopesFound: string[];
  canonicalScopes: string[];
};

export type BackupEntry = {
  relativePath: string;
  existed: boolean;
  backupFile?: string;
  sha256Before?: string;
};

export type BackupManifest = {
  timestamp: string;
  operation: "setup";
  createdAt: string;
  entries: BackupEntry[];
};

function collectProjectFiles(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8 || !existsSync(dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED_SCAN_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        out.push(fullPath);
      }
    }
  };
  walk(rootDir, 0);
  return out;
}

function readPackageJson(projectDir: string): Record<string, unknown> | null {
  const pkgPath = path.join(projectDir, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    return JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function detectDataFestProject(dir: string): SetupDetectReport {
  const projectDir = path.resolve(dir);
  const pkg = readPackageJson(projectDir);
  const allDeps: Record<string, unknown> = {
    ...((pkg?.dependencies as Record<string, unknown> | undefined) ?? {}),
    ...((pkg?.devDependencies as Record<string, unknown> | undefined) ?? {}),
  };

  const frameworks = new Set<string>();
  const databases = new Set<string>();

  if (
    "next" in allDeps ||
    existsSync(path.join(projectDir, "next.config.ts")) ||
    existsSync(path.join(projectDir, "next.config.js")) ||
    existsSync(path.join(projectDir, "next.config.mjs"))
  ) {
    frameworks.add("nextjs");
  }
  if ("astro" in allDeps) frameworks.add("astro");
  if ("@remix-run/react" in allDeps || "@remix-run/node" in allDeps) frameworks.add("remix");
  if ("vue" in allDeps || "nuxt" in allDeps) frameworks.add("vue");
  if ("svelte" in allDeps || "@sveltejs/kit" in allDeps) frameworks.add("svelte");
  if ("vite" in allDeps) frameworks.add("vite");
  if ("expo" in allDeps || "react-native" in allDeps) frameworks.add("react-native");

  if (
    "convex" in allDeps ||
    existsSync(path.join(projectDir, "convex", "schema.ts")) ||
    existsSync(path.join(projectDir, "convex.json"))
  ) {
    databases.add("convex");
  }
  if (
    "drizzle-orm" in allDeps ||
    existsSync(path.join(projectDir, "drizzle.config.ts")) ||
    existsSync(path.join(projectDir, "drizzle.config.js")) ||
    existsSync(path.join(projectDir, "drizzle.config.mjs"))
  ) {
    databases.add("drizzle");
  }
  if ("pg" in allDeps || "postgres" in allDeps) databases.add("postgres");
  if ("better-sqlite3" in allDeps || "@libsql/client" in allDeps) databases.add("sqlite");

  const files = collectProjectFiles(projectDir);
  const filesWithDatafest = new Set<string>();
  const scriptTags: Array<{ file: string; src: string; websiteId?: string; domain?: string }> = [];
  const domainsDetected = new Set<string>();
  const envVarsFound: Array<{ file: string; key: string }> = [];
  const paymentProviders = new Set<string>();
  const websiteIds = new Set<string>();
  const scopesFound = new Set<string>();

  let hasVisitorCookieRefs = false;
  let hasClientSdkCalls = false;
  let hasDeclarativeAttributes = false;

  const scriptSrcRe =
    /src\s*=\s*["']([^"']*\/js\/script(?:\.hash|\.cookieless)?\.js(?:\?[^"']*)?)["']/gi;
  const websiteIdAttrRe = /data-website-id\s*=\s*["']([^"']+)["']/gi;
  const domainAttrRe = /data-domain\s*=\s*["']([^"']+)["']/gi;

  for (const fullPath of files) {
    const relPath = path.relative(projectDir, fullPath);
    const baseName = path.basename(fullPath);

    if (baseName === ".env" || baseName.startsWith(".env.")) {
      let content = "";
      try {
        content = readFileSync(fullPath, "utf8");
      } catch {
        continue;
      }
      const parsed = parseEnvText(content);
      for (const [k, v] of Object.entries(parsed)) {
        if (k.includes("DATAFEST")) {
          envVarsFound.push({ file: relPath, key: k });
          filesWithDatafest.add(relPath);
          if ((k === "DATAFEST_WEBSITE_ID" || k === "NEXT_PUBLIC_DATAFEST_WEBSITE_ID") && v) {
            websiteIds.add(v);
          }
          if (k.includes("SCOPES") && v) {
            for (const s of v.split(/[,\s]+/).filter(Boolean)) {
              scopesFound.add(s);
            }
          }
        }
        if (k.includes("STRIPE")) paymentProviders.add("stripe");
        if (k.includes("LEMONSQUEEZY") || k.includes("LEMON_SQUEEZY")) paymentProviders.add("lemonsqueezy");
        if (k.includes("POLAR")) paymentProviders.add("polar");
        if (k.includes("PADDLE")) paymentProviders.add("paddle");
        if (k.includes("SQUARE")) paymentProviders.add("square");
        if (k.includes("SHOPIFY")) paymentProviders.add("shopify");
        if (k.includes("WOOCOMMERCE")) paymentProviders.add("woocommerce");
      }
      continue;
    }

    const ext = path.extname(fullPath).toLowerCase();
    if (!SOURCE_SCAN_EXTENSIONS.has(ext) && baseName !== "package.json") {
      continue;
    }
    let content = "";
    try {
      const st = statSync(fullPath);
      if (st.size > 1_048_576) continue;
      content = readFileSync(fullPath, "utf8");
    } catch {
      continue;
    }

    let matchedFile = false;
    const srcMatches = [...content.matchAll(scriptSrcRe)];
    if (srcMatches.length > 0) {
      matchedFile = true;
      const widMatches = [...content.matchAll(websiteIdAttrRe)];
      const domMatches = [...content.matchAll(domainAttrRe)];
      for (const match of srcMatches) {
        const src = match[1]!;
        const wid = widMatches[0]?.[1];
        const dom = domMatches[0]?.[1]?.trim().toLowerCase();
        if (wid) websiteIds.add(wid);
        if (dom) domainsDetected.add(dom);
        scriptTags.push({
          file: relPath,
          src,
          ...(wid ? { websiteId: wid } : {}),
          ...(dom ? { domain: dom } : {}),
        });
      }
    }

    if (/datafest_visitor_id|datafest_ignore/i.test(content)) {
      matchedFile = true;
      hasVisitorCookieRefs = true;
    }
    if (/window\.datafest\b|\bdatafest\s*\(/i.test(content)) {
      matchedFile = true;
      hasClientSdkCalls = true;
    }
    if (/data-fest-(?:goal|scroll)/i.test(content)) {
      matchedFile = true;
      hasDeclarativeAttributes = true;
    }
    if (/DATAFEST_[A-Z0-9_]+/.test(content)) {
      matchedFile = true;
    }

    if (relPath.toLowerCase().includes("webhook") || content.toLowerCase().includes("webhook")) {
      for (const provider of PAYMENT_PROVIDERS) {
        if (provider !== "generic" && new RegExp(`\\b${provider}\\b`, "i").test(content)) {
          paymentProviders.add(provider);
        }
      }
    }

    if (matchedFile) {
      filesWithDatafest.add(relPath);
    }
  }

  const recommendation: SetupRecommendation = databases.has("convex")
    ? "embedded-convex"
    : databases.has("drizzle")
      ? "embedded-drizzle"
      : "standalone";

  const allScopes = [...scopesFound].sort();
  const canonicalScopes = allScopes.filter((s) => isCanonicalTokenScope(s));

  return {
    dir: projectDir,
    recommendation,
    frameworks: [...frameworks].sort(),
    databases: [...databases].sort(),
    filesWithDatafest: [...filesWithDatafest].sort(),
    scriptTags,
    domainsDetected: [...domainsDetected].sort(),
    envVarsFound,
    paymentProvidersDetected: [...paymentProviders].sort(),
    hasVisitorCookieRefs,
    hasClientSdkCalls,
    hasDeclarativeAttributes,
    websiteIds: [...websiteIds].sort(),
    scopesFound: allScopes,
    canonicalScopes,
  };
}

function getBackupsRoot(projectDir: string): string {
  return path.join(projectDir, ".datafest", "backups");
}

function makeBackupTimestamp(): string {
  const iso = new Date().toISOString().replace(/[:.]/g, "-");
  return `${iso}-${randomUuid().slice(0, 8)}`;
}

async function openBackupSession(
  projectDir: string,
  operation: BackupManifest["operation"],
  reuseActive: boolean,
): Promise<{
  timestamp: string;
  backupDir: string;
  manifestPath: string;
  manifest: BackupManifest;
}> {
  const backupsRoot = getBackupsRoot(projectDir);
  mkdirSync(backupsRoot, { recursive: true, mode: 0o700 });
  const activePointer = path.join(backupsRoot, "active.txt");

  let timestamp = "";
  if (reuseActive && existsSync(activePointer)) {
    const candidate = readFileSync(activePointer, "utf8").trim();
    if (candidate && existsSync(path.join(backupsRoot, candidate, "manifest.json"))) {
      timestamp = candidate;
    }
  }
  if (!timestamp) {
    timestamp = makeBackupTimestamp();
    writeFileSync(activePointer, `${timestamp}\n`, { encoding: "utf8", mode: 0o600 });
  }

  const backupDir = path.join(backupsRoot, timestamp);
  mkdirSync(path.join(backupDir, "files"), { recursive: true, mode: 0o700 });
  const manifestPath = path.join(backupDir, "manifest.json");

  let manifest: BackupManifest;
  if (existsSync(manifestPath)) {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as BackupManifest;
  } else {
    manifest = {
      timestamp,
      operation,
      createdAt: new Date().toISOString(),
      entries: [],
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  return { timestamp, backupDir, manifestPath, manifest };
}

async function recordFileSnapshot(
  projectDir: string,
  session: Awaited<ReturnType<typeof openBackupSession>>,
  targetPath: string,
): Promise<void> {
  const rel = path.relative(projectDir, targetPath);
  if (session.manifest.entries.some((e) => e.relativePath === rel)) {
    return;
  }
  if (existsSync(targetPath)) {
    const backupFileRel = path.join("files", rel);
    const backupDest = path.join(session.backupDir, backupFileRel);
    mkdirSync(path.dirname(backupDest), { recursive: true, mode: 0o700 });
    copyFileSync(targetPath, backupDest);
    const bytes = readFileSync(targetPath);
    const hash = await sha256Hex(new Uint8Array(bytes));
    session.manifest.entries.push({
      relativePath: rel,
      existed: true,
      backupFile: backupFileRel,
      sha256Before: hash,
    });
  } else {
    session.manifest.entries.push({
      relativePath: rel,
      existed: false,
    });
  }
  writeFileSync(session.manifestPath, `${JSON.stringify(session.manifest, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
}

function buildDrizzleConfigTemplate(schemaImportPath: string): string {
  return [
    `import { defineConfig } from "drizzle-kit";`,
    ``,
    `export default defineConfig({`,
    `  schema: "${schemaImportPath}",`,
    `  out: "./drizzle",`,
    `  dialect: "postgresql",`,
    `  dbCredentials: {`,
    `    url: process.env.DATABASE_URL ?? "",`,
    `  },`,
    `});`,
    ``,
  ].join("\n");
}

export function buildDrizzleSchemaTemplate(tablePrefix = "df_"): string {
  return [
    `import { defineDataFestPgSchema } from "@datafest/adapter-drizzle";`,
    ``,
    `export const datafestSchema = defineDataFestPgSchema({`,
    `  tablePrefix: ${JSON.stringify(tablePrefix)},`,
    `  includeAuthUsers: false,`,
    `});`,
    ``,
  ].join("\n");
}

type DrizzleSchemaInspection = {
  hasUsers: boolean;
  hasOrders: boolean;
  isNumericUserId: boolean;
  usersHasEmail: boolean;
  usersHasName: boolean;
  usersHasPlan: boolean;
  usersHasCreatedAt: boolean;
  ordersHasCurrency: boolean;
  ordersHasStatus: boolean;
  ordersHasAmountMinor: boolean;
  ordersHasOccurredAt: boolean;
  ordersHasCreatedAt: boolean;
  ordersHasProvider: boolean;
};

function extractPgTableBody(content: string, tableVarName: string): string | null {
  const re = new RegExp(`export\\s+(?:const|let)\\s+${tableVarName}\\s*=\\s*pgTable\\s*\\(`, "m");
  const match = re.exec(content);
  if (!match) return null;
  const openBrace = content.indexOf("{", match.index + match[0].length);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let i = openBrace; i < content.length; i++) {
    const ch = content[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return content.slice(openBrace, i + 1);
      }
    }
  }
  return content.slice(openBrace);
}

function inspectDrizzleSchemaContent(content: string): DrizzleSchemaInspection {
  const usersBody = extractPgTableBody(content, "users");
  const ordersBody = extractPgTableBody(content, "orders");
  return {
    hasUsers: usersBody !== null,
    hasOrders: ordersBody !== null,
    isNumericUserId: Boolean(
      usersBody && /\bid\s*:\s*(?:serial|bigserial|smallserial|integer|bigint|smallint)\s*\(/.test(usersBody),
    ),
    usersHasEmail: Boolean(usersBody && /\bemail\s*:/.test(usersBody)),
    usersHasName: Boolean(usersBody && /\bname\s*:/.test(usersBody)),
    usersHasPlan: Boolean(usersBody && /\bplan\s*:/.test(usersBody)),
    usersHasCreatedAt: Boolean(usersBody && /\bcreatedAt\s*:/.test(usersBody)),
    ordersHasCurrency: Boolean(ordersBody && /\bcurrency\s*:/.test(ordersBody)),
    ordersHasStatus: Boolean(ordersBody && /\bstatus\s*:/.test(ordersBody)),
    ordersHasAmountMinor: Boolean(ordersBody && /\bamountMinor\s*:/.test(ordersBody)),
    ordersHasOccurredAt: Boolean(ordersBody && /\boccurredAt\s*:/.test(ordersBody)),
    ordersHasCreatedAt: Boolean(ordersBody && /\bcreatedAt\s*:/.test(ordersBody)),
    ordersHasProvider: Boolean(ordersBody && /\bprovider\s*:/.test(ordersBody)),
  };
}

export function buildDrizzleRuntimeTemplate(
  schemaRelImport: string,
  options: { tablePrefix?: string; schemaContent?: string } = {},
): string {
  const tablePrefix = options.tablePrefix ?? "df_";
  const inspected = inspectDrizzleSchemaContent(options.schemaContent ?? "");

  if (!inspected.hasUsers) {
    return [
      `import { drizzle } from "drizzle-orm/node-postgres";`,
      `import { Pool } from "pg";`,
      `import type {`,
      `  AnalyticsStore,`,
      `  AuthAdapter,`,
      `  OperatorIdentity,`,
      `  WebsiteRole,`,
      `} from "@datafest/core";`,
      `import {`,
      `  createDrizzleAnalyticsStore,`,
      `  createDrizzleUserBridge,`,
      `  type DrizzlePgDatabase,`,
      `} from "@datafest/adapter-drizzle";`,
      `import {`,
      `  CachedHttpFxRateProvider,`,
      `  StubFxRateProvider,`,
      `  createDataFestHandler,`,
      `  createPbkdf2PasswordHasher,`,
      `  type DataFestFetchHandler,`,
      `} from "@datafest/engine";`,
      `import { createMcpHttpExecutor, type McpHttpExecutor } from "@datafest/mcp";`,
      `import { scriptAssets } from "@datafest/sdk/assets";`,
      `import { createCrawlerIpVerifier } from "@datafest/sdk/crawler";`,
      `import { createNodeSsrfGuards } from "@datafest/sdk/ssrf";`,
      `import { datafestSchema } from "${schemaRelImport}";`,
      ``,
      `const ROLE_RANK: Record<WebsiteRole, number> = { viewer: 1, member: 2, owner: 3 };`,
      ``,
      `export type HostSessionResolver = (request: Request) => Promise<OperatorIdentity | null>;`,
      ``,
      `export class EmbeddedAuthAdapter implements AuthAdapter {`,
      `  readonly mode = "embedded" as const;`,
      ``,
      `  constructor(`,
      `    private readonly store: AnalyticsStore,`,
      `    private readonly hostAuth: {`,
      `      resolveOperator: HostSessionResolver;`,
      `      getOperatorsByIds: (userIds: string[]) => Promise<Record<string, OperatorIdentity>>;`,
      `      updateOperatorProfile?: (`,
      `        userId: string,`,
      `        patch: { name?: string | null; imageUrl?: string | null },`,
      `      ) => Promise<OperatorIdentity | null>;`,
      `    },`,
      `  ) {}`,
      ``,
      `  resolveOperator(request: Request) {`,
      `    return this.hostAuth.resolveOperator(request);`,
      `  }`,
      ``,
      `  async authorizeSiteAccess(`,
      `    operator: OperatorIdentity,`,
      `    websiteId: string,`,
      `    minRole: WebsiteRole,`,
      `  ): Promise<{ allowed: boolean; role: WebsiteRole | null }> {`,
      `    const website = await this.store.getWebsiteById(websiteId);`,
      `    if (!website) return { allowed: false, role: null };`,
      `    if (website.ownerUserId === operator.userId) {`,
      `      return { allowed: true, role: "owner" };`,
      `    }`,
      `    const members = await this.store.listWebsiteMembers(websiteId);`,
      `    const active = members.find((m) => m.status === "active" && m.userId === operator.userId);`,
      `    if (!active) return { allowed: false, role: null };`,
      `    return { allowed: ROLE_RANK[active.role] >= ROLE_RANK[minRole], role: active.role };`,
      `  }`,
      ``,
      `  async getOperatorById(userId: string) {`,
      `    const map = await this.hostAuth.getOperatorsByIds([userId]);`,
      `    return map[userId] ?? null;`,
      `  }`,
      ``,
      `  getOperatorsByIds(userIds: string[]) {`,
      `    return this.hostAuth.getOperatorsByIds(userIds);`,
      `  }`,
      ``,
      `  async updateOperatorProfile(`,
      `    userId: string,`,
      `    patch: { name?: string | null; imageUrl?: string | null },`,
      `  ) {`,
      `    if (!this.hostAuth.updateOperatorProfile) return null;`,
      `    return this.hostAuth.updateOperatorProfile(userId, patch);`,
      `  }`,
      `}`,
      ``,
      `const globalForPool = globalThis as { __datafestPgPool?: Pool };`,
      `const pool =`,
      `  globalForPool.__datafestPgPool ??`,
      `  new Pool({`,
      `    connectionString: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/datafest",`,
      `  });`,
      `if (process.env.NODE_ENV !== "production") {`,
      `  globalForPool.__datafestPgPool = pool;`,
      `}`,
      ``,
      `export const db: DrizzlePgDatabase = drizzle(pool, { schema: { ...datafestSchema } });`,
      `export const store = createDrizzleAnalyticsStore(db, {`,
      `  schema: datafestSchema,`,
      `  tablePrefix: ${JSON.stringify(tablePrefix)},`,
      `});`,
      `export const auth = new EmbeddedAuthAdapter(store, {`,
      `  async resolveOperator() {`,
      `    return null;`,
      `  },`,
      `  async getOperatorsByIds() {`,
      `    return {};`,
      `  },`,
      `});`,
      `const ssrfGuards = createNodeSsrfGuards();`,
      `let mcpExecutor!: McpHttpExecutor;`,
      `export const datafestHandler: DataFestFetchHandler = createDataFestHandler({`,
      `  store,`,
      `  auth,`,
      `  scriptAssets,`,
      `  passwordHasher: createPbkdf2PasswordHasher(),`,
      `  fxRates: new CachedHttpFxRateProvider({`,
      `    endpointBase: process.env.DATAFEST_FX_API_URL?.trim() || undefined,`,
      `    staticFallback: new StubFxRateProvider(),`,
      `  }),`,
      `  crawlerVerifier: createCrawlerIpVerifier(),`,
      `  webhookUrlVerifier: ssrfGuards.webhookUrlVerifier,`,
      `  webhookDispatcher: ssrfGuards.webhookDispatcher,`,
      `  safeFetch: ssrfGuards.safeFetch,`,
      `  mcpHandler: (req, meta) => mcpExecutor(req, meta),`,
      `  encryptionKeys: process.env.DATAFEST_ENCRYPTION_KEYS,`,
      `  cookielessSalt: process.env.DATAFEST_COOKIELESS_SALT?.trim() || undefined,`,
      `  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",`,
      `});`,
      `mcpExecutor = createMcpHttpExecutor({`,
      `  handler: datafestHandler,`,
      `  store,`,
      `  auth,`,
      `  userBridge: null,`,
      `  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",`,
      `});`,
      ``,
      `export function createEmbeddedDrizzleDataFest(opts: {`,
      `  db: DrizzlePgDatabase;`,
      `  auth: AuthAdapter;`,
      `  userBridge?: ReturnType<typeof createDrizzleUserBridge>;`,
      `}): DataFestFetchHandler {`,
      `  const customStore = createDrizzleAnalyticsStore(opts.db, {`,
      `    schema: datafestSchema,`,
      `    tablePrefix: ${JSON.stringify(tablePrefix)},`,
      `  });`,
      `  let customMcpExecutor!: McpHttpExecutor;`,
      `  const handler = createDataFestHandler({`,
      `    store: customStore,`,
      `    auth: opts.auth,`,
      `    userBridge: opts.userBridge,`,
      `    scriptAssets,`,
      `    passwordHasher: createPbkdf2PasswordHasher(),`,
      `    fxRates: new CachedHttpFxRateProvider({`,
      `      endpointBase: process.env.DATAFEST_FX_API_URL?.trim() || undefined,`,
      `      staticFallback: new StubFxRateProvider(),`,
      `    }),`,
      `    crawlerVerifier: createCrawlerIpVerifier(),`,
      `    webhookUrlVerifier: ssrfGuards.webhookUrlVerifier,`,
      `    webhookDispatcher: ssrfGuards.webhookDispatcher,`,
      `    safeFetch: ssrfGuards.safeFetch,`,
      `    mcpHandler: (req, meta) => customMcpExecutor(req, meta),`,
      `    encryptionKeys: process.env.DATAFEST_ENCRYPTION_KEYS,`,
      `    cookielessSalt: process.env.DATAFEST_COOKIELESS_SALT?.trim() || undefined,`,
      `    publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",`,
      `  });`,
      `  customMcpExecutor = createMcpHttpExecutor({`,
      `    handler,`,
      `    store: customStore,`,
      `    auth: opts.auth,`,
      `    userBridge: opts.userBridge ?? null,`,
      `    publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",`,
      `  });`,
      `  return handler;`,
      `}`,
      ``,
    ].join("\n");
  }

  const schemaImports = ["datafestSchema", "users", ...(inspected.hasOrders ? ["orders"] : [])].join(", ");
  const emailExpr = inspected.usersHasEmail ? "String(row.email)" : "`${String(row.id)}@users.local`";
  const nameExpr = inspected.usersHasName ? "(row.name ?? null)" : "null";
  const createdExpr = inspected.usersHasCreatedAt ? "toTimestampMs(row.createdAt)" : "0";
  const planExpr = inspected.usersHasPlan ? "String(user.plan)" : `"active"`;

  const lines: string[] = [
    `import { createHmac, timingSafeEqual } from "node:crypto";`,
    `import { eq, inArray } from "drizzle-orm";`,
    `import { drizzle } from "drizzle-orm/node-postgres";`,
    `import { Pool } from "pg";`,
    `import type {`,
    `  AnalyticsStore,`,
    `  AuthAdapter,`,
    `  OperatorIdentity,`,
    `  WebsiteRole,`,
    `} from "@datafest/core";`,
    `import {`,
    `  createDrizzleAnalyticsStore,`,
    `  createDrizzleUserBridge,`,
    `  type DrizzlePgDatabase,`,
    `} from "@datafest/adapter-drizzle";`,
    `import {`,
    `  CachedHttpFxRateProvider,`,
    `  StubFxRateProvider,`,
    `  createDataFestHandler,`,
    `  createPbkdf2PasswordHasher,`,
    `  type DataFestFetchHandler,`,
    `} from "@datafest/engine";`,
    `import { createMcpHttpExecutor, type McpHttpExecutor } from "@datafest/mcp";`,
    `import { scriptAssets } from "@datafest/sdk/assets";`,
    `import { createCrawlerIpVerifier } from "@datafest/sdk/crawler";`,
    `import { createNodeSsrfGuards } from "@datafest/sdk/ssrf";`,
    `import { ${schemaImports} } from "${schemaRelImport}";`,
    ``,
    `const ROLE_RANK: Record<WebsiteRole, number> = { viewer: 1, member: 2, owner: 3 };`,
    ``,
    `export type HostSessionResolver = (request: Request) => Promise<OperatorIdentity | null>;`,
    ``,
    `function toTimestampMs(value: unknown): number {`,
    `  if (value instanceof Date) return value.getTime();`,
    `  if (typeof value === "number" && Number.isFinite(value)) return value;`,
    `  if (typeof value === "bigint") return Number(value);`,
    `  if (typeof value === "string") {`,
    `    const num = Number(value);`,
    `    if (Number.isFinite(num)) return num;`,
    `    const parsed = Date.parse(value);`,
    `    if (Number.isFinite(parsed)) return parsed;`,
    `  }`,
    `  return 0;`,
    `}`,
  ];

  if (inspected.isNumericUserId) {
    lines.push(
      ``,
      `function parseNumericUserId(raw: string): number | null {`,
      `  const num = Number(raw);`,
      `  return Number.isInteger(num) && num > 0 ? num : null;`,
      `}`,
    );
  }

  lines.push(
    ``,
    `export class EmbeddedAuthAdapter implements AuthAdapter {`,
    `  readonly mode = "embedded" as const;`,
    ``,
    `  constructor(`,
    `    private readonly store: AnalyticsStore,`,
    `    private readonly dbInstance: DrizzlePgDatabase,`,
    `    private readonly resolveHostOperator: HostSessionResolver,`,
    `  ) {}`,
    ``,
    `  async resolveOperator(request: Request): Promise<OperatorIdentity | null> {`,
    `    return await this.resolveHostOperator(request);`,
    `  }`,
    ``,
    `  async authorizeSiteAccess(`,
    `    operator: OperatorIdentity,`,
    `    websiteId: string,`,
    `    minRole: WebsiteRole,`,
    `  ): Promise<{ allowed: boolean; role: WebsiteRole | null }> {`,
    `    const website = await this.store.getWebsiteById(websiteId);`,
    `    if (!website) return { allowed: false, role: null };`,
    `    if (website.ownerUserId === operator.userId) {`,
    `      return { allowed: true, role: "owner" };`,
    `    }`,
    `    const members = await this.store.listWebsiteMembers(websiteId);`,
    `    const active = members.find((m) => m.status === "active" && m.userId === operator.userId);`,
    `    if (!active) return { allowed: false, role: null };`,
    `    return {`,
    `      allowed: ROLE_RANK[active.role] >= ROLE_RANK[minRole],`,
    `      role: active.role,`,
    `    };`,
    `  }`,
    ``,
    `  async getOperatorById(userId: string): Promise<OperatorIdentity | null> {`,
  );

  if (inspected.isNumericUserId) {
    lines.push(
      `    const parsedId = parseNumericUserId(userId);`,
      `    if (parsedId === null) return null;`,
      `    const rows = await this.dbInstance.select().from(users).where(eq(users.id, parsedId)).limit(1);`,
    );
  } else {
    lines.push(
      `    const rows = await this.dbInstance.select().from(users).where(eq(users.id, userId)).limit(1);`,
    );
  }

  lines.push(
    `    const row = rows[0];`,
    `    if (!row) return null;`,
    `    return {`,
    `      userId: String(row.id),`,
    `      email: ${emailExpr},`,
    `      name: ${nameExpr},`,
    `      imageUrl: null,`,
    `      createdAt: ${createdExpr},`,
    `    };`,
    `  }`,
    ``,
    `  async getOperatorsByIds(userIds: string[]): Promise<Record<string, OperatorIdentity>> {`,
  );

  if (inspected.isNumericUserId) {
    lines.push(
      `    const unique = [`,
      `      ...new Set(`,
      `        userIds.map((id) => parseNumericUserId(id)).filter((id): id is number => id !== null),`,
      `      ),`,
      `    ];`,
    );
  } else {
    lines.push(`    const unique = [...new Set(userIds.filter(Boolean))];`);
  }

  lines.push(
    `    if (unique.length === 0) return {};`,
    `    const rows = await this.dbInstance.select().from(users).where(inArray(users.id, unique));`,
    `    const out: Record<string, OperatorIdentity> = {};`,
    `    for (const row of rows) {`,
    `      const uid = String(row.id);`,
    `      out[uid] = {`,
    `        userId: uid,`,
    `        email: ${emailExpr},`,
    `        name: ${nameExpr},`,
    `        imageUrl: null,`,
    `        createdAt: ${createdExpr},`,
    `      };`,
    `    }`,
    `    return out;`,
    `  }`,
    ``,
    `  async updateOperatorProfile(`,
    `    userId: string,`,
    `    patch: { name?: string | null; imageUrl?: string | null },`,
    `  ): Promise<OperatorIdentity | null> {`,
  );

  if (inspected.usersHasName) {
    if (inspected.isNumericUserId) {
      lines.push(
        `    const parsedId = parseNumericUserId(userId);`,
        `    if (parsedId === null) return null;`,
        `    if (typeof patch.name === "string" && patch.name.trim()) {`,
        `      await this.dbInstance.update(users).set({ name: patch.name.trim() }).where(eq(users.id, parsedId));`,
        `    }`,
      );
    } else {
      lines.push(
        `    if (typeof patch.name === "string" && patch.name.trim()) {`,
        `      await this.dbInstance.update(users).set({ name: patch.name.trim() }).where(eq(users.id, userId));`,
        `    }`,
      );
    }
  } else {
    lines.push(`    void patch;`);
  }

  lines.push(
    `    return await this.getOperatorById(userId);`,
    `  }`,
    `}`,
    ``,
    `const globalForPool = globalThis as { __datafestPgPool?: Pool };`,
    `const pool =`,
    `  globalForPool.__datafestPgPool ??`,
    `  new Pool({`,
    `    connectionString: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/datafest",`,
    `  });`,
    `if (process.env.NODE_ENV !== "production") {`,
    `  globalForPool.__datafestPgPool = pool;`,
    `}`,
    ``,
    `const combinedSchema = { ${schemaImports}, ...datafestSchema };`,
    `export const db = drizzle(pool, { schema: combinedSchema });`,
    ``,
    `export const store = createDrizzleAnalyticsStore(db, {`,
    `  schema: datafestSchema,`,
    `  tablePrefix: ${JSON.stringify(tablePrefix)},`,
    `});`,
    ``,
    `const HOST_SESSION_COOKIE = "host_session";`,
    ``,
    `function readCookieValue(request: Request, cookieName: string): string | null {`,
    `  const header = request.headers.get("cookie");`,
    `  if (!header) return null;`,
    `  for (const part of header.split(";")) {`,
    `    const eqIdx = part.indexOf("=");`,
    `    if (eqIdx <= 0) continue;`,
    `    if (part.slice(0, eqIdx).trim() === cookieName) {`,
    `      try {`,
    `        return decodeURIComponent(part.slice(eqIdx + 1).trim());`,
    `      } catch {`,
    `        return null;`,
    `      }`,
    `    }`,
    `  }`,
    `  return null;`,
    `}`,
    ``,
    `function verifyHostSessionCookie(token: string, secret: string): string | null {`,
    `  const dotIdx = token.indexOf(".");`,
    `  if (dotIdx <= 0) return null;`,
    `  const payloadB64 = token.slice(0, dotIdx);`,
    `  const sigB64 = token.slice(dotIdx + 1);`,
    `  if (!payloadB64 || !sigB64 || sigB64.includes(".")) return null;`,
    `  const expectedSig = createHmac("sha256", secret).update(payloadB64).digest();`,
    `  let providedSig: Buffer;`,
    `  try {`,
    `    providedSig = Buffer.from(sigB64, "base64url");`,
    `  } catch {`,
    `    return null;`,
    `  }`,
    `  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {`,
    `    return null;`,
    `  }`,
    `  try {`,
    `    const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {`,
    `      sub?: unknown;`,
    `      userId?: unknown;`,
    `      exp?: unknown;`,
    `    };`,
    `    if (typeof parsed.exp === "number" && parsed.exp <= Date.now()) {`,
    `      return null;`,
    `    }`,
    `    const rawId =`,
    `      typeof parsed.sub === "string"`,
    `        ? parsed.sub`,
    `        : typeof parsed.userId === "string" || typeof parsed.userId === "number"`,
    `          ? String(parsed.userId)`,
    `          : "";`,
    `    return rawId.trim() || null;`,
    `  } catch {`,
    `    return null;`,
    `  }`,
    `}`,
    ``,
    `export async function resolveVerifiedHostUser(request: Request): Promise<OperatorIdentity | null> {`,
    `  const secret = process.env.HOST_SESSION_SECRET?.trim() || process.env.DATAFEST_SESSION_SECRET?.trim();`,
    `  if (!secret || secret.length < 16) return null;`,
    `  const token = readCookieValue(request, HOST_SESSION_COOKIE);`,
    `  if (!token) return null;`,
    `  const hostUserId = verifyHostSessionCookie(token, secret);`,
    `  if (!hostUserId) return null;`,
  );

  if (inspected.isNumericUserId) {
    lines.push(
      `  const parsedId = parseNumericUserId(hostUserId);`,
      `  if (parsedId === null) return null;`,
      `  const rows = await db.select().from(users).where(eq(users.id, parsedId)).limit(1);`,
    );
  } else {
    lines.push(`  const rows = await db.select().from(users).where(eq(users.id, hostUserId)).limit(1);`);
  }

  lines.push(
    `  const row = rows[0];`,
    `  if (!row) return null;`,
    `  return {`,
    `    userId: String(row.id),`,
    `    email: ${emailExpr},`,
    `    name: ${nameExpr},`,
    `    imageUrl: null,`,
    `    createdAt: ${createdExpr},`,
    `  };`,
    `}`,
    ``,
    `export const auth = new EmbeddedAuthAdapter(store, db, resolveVerifiedHostUser);`,
    ``,
    `type HostUserRow = typeof users.$inferSelect;`,
  );

  if (inspected.hasOrders) {
    lines.push(`type HostOrderRow = typeof orders.$inferSelect;`, ``);
    const amountExpr = inspected.ordersHasAmountMinor ? "Number(p.amountMinor)" : "0";
    const statusExpr = inspected.ordersHasStatus ? `p.status === "paid"` : "true";
    const refundedExpr = inspected.ordersHasStatus ? `p.status === "refunded" ? "refunded" : "paid"` : `"paid"`;
    const currencyExpr = inspected.ordersHasCurrency ? "String(p.currency)" : "ctx.currency";
    const providerExpr = inspected.ordersHasProvider ? "String(p.provider)" : `"stripe"`;
    const orderTimeExpr = inspected.ordersHasOccurredAt
      ? "toTimestampMs(p.occurredAt)"
      : inspected.ordersHasCreatedAt
        ? "toTimestampMs(p.createdAt)"
        : "0";

    lines.push(
      `export const userBridge = createDrizzleUserBridge<HostUserRow, HostOrderRow>({`,
      `  db,`,
      `  scopeToWebsite: (ctx) => Boolean(ctx.websiteId),`,
      `  usersTable: users,`,
      `  paymentsTable: orders,`,
      `  capabilities: {`,
      `    secondarySeriesLabel: "Orders",`,
      `    columns: [`,
      `      { key: "plan", label: "Plan", kind: "badge", sortable: true },`,
      `      { key: "ordersCount", label: "Orders", kind: "number", sortable: true },`,
      `    ],`,
      `  },`,
      `  mapAccount: ({ user, payments, visitors, ctx }) => {`,
      `    const paidMinor = payments`,
      `      .filter((p) => ${statusExpr})`,
      `      .reduce((sum, p) => sum + ${amountExpr}, 0);`,
      `    return {`,
      `      accountId: String(user.id),`,
      `      email: ${inspected.usersHasEmail ? "String(user.email)" : "`${String(user.id)}@users.local`"},`,
      `      displayName: ${inspected.usersHasName ? "(user.name ?? null)" : "null"},`,
      `      registeredAt: ${inspected.usersHasCreatedAt ? "toTimestampMs(user.createdAt)" : "0"},`,
      `      segment: paidMinor > 0 ? "paid" : visitors.length > 0 ? "active" : "free",`,
      `      statusLabel: ${planExpr},`,
      `      statusTone: paidMinor > 0 ? "success" : "info",`,
      `      paidMinor,`,
      `      currency: ctx.currency,`,
      `      paymentCount: payments.length,`,
      `      visitorIds: visitors.map((v) => v.visitorId),`,
      `      customFields: {`,
      `        plan: ${planExpr},`,
      `        ordersCount: payments.length,`,
      `      },`,
      `      secondaryCount: payments.length,`,
      `    };`,
      `  },`,
      `  mapPerson360: ({ user, payments, ctx }) => ({`,
      `    customSections: [`,
      `      {`,
      `        title: "Subscription",`,
      `        fields: [`,
      `          { label: "Plan", value: ${planExpr}, badgeTone: "info" },`,
      `          { label: "Orders", value: payments.length },`,
      `        ],`,
      `      },`,
      `    ],`,
      `    payments: payments.map((p) => ({`,
      `      id: String(p.id),`,
      `      provider: ${providerExpr},`,
      `      amountMinor: ${amountExpr},`,
      `      currency: ${currencyExpr},`,
      `      status: ${refundedExpr},`,
      `      occurredAt: ${orderTimeExpr},`,
      `    })),`,
      `  }),`,
      `});`,
    );
  } else {
    lines.push(
      `export const userBridge = createDrizzleUserBridge<HostUserRow>({`,
      `  db,`,
      `  scopeToWebsite: (ctx) => Boolean(ctx.websiteId),`,
      `  usersTable: users,`,
      `  capabilities: {`,
      `    secondarySeriesLabel: "Activity",`,
      `    columns: [`,
      `      { key: "plan", label: "Plan", kind: "badge", sortable: true },`,
      `    ],`,
      `  },`,
      `  mapAccount: ({ user, visitors, ctx }) => ({`,
      `    accountId: String(user.id),`,
      `    email: ${inspected.usersHasEmail ? "String(user.email)" : "`${String(user.id)}@users.local`"},`,
      `    displayName: ${inspected.usersHasName ? "(user.name ?? null)" : "null"},`,
      `    registeredAt: ${inspected.usersHasCreatedAt ? "toTimestampMs(user.createdAt)" : "0"},`,
      `    segment: visitors.length > 0 ? "active" : "free",`,
      `    statusLabel: ${planExpr},`,
      `    statusTone: "info",`,
      `    paidMinor: 0,`,
      `    currency: ctx.currency,`,
      `    paymentCount: 0,`,
      `    visitorIds: visitors.map((v) => v.visitorId),`,
      `    customFields: { plan: ${planExpr} },`,
      `  }),`,
      `  mapPerson360: ({ user }) => ({`,
      `    customSections: [`,
      `      {`,
      `        title: "Account",`,
      `        fields: [{ label: "Plan", value: ${planExpr}, badgeTone: "info" }],`,
      `      },`,
      `    ],`,
      `    payments: [],`,
      `  }),`,
      `});`,
    );
  }

  lines.push(
    ``,
    `const ssrfGuards = createNodeSsrfGuards();`,
    `let mcpExecutor!: McpHttpExecutor;`,
    `export const datafestHandler: DataFestFetchHandler = createDataFestHandler({`,
    `  store,`,
    `  auth,`,
    `  userBridge,`,
    `  scriptAssets,`,
    `  passwordHasher: createPbkdf2PasswordHasher(),`,
    `  fxRates: new CachedHttpFxRateProvider({`,
    `    endpointBase: process.env.DATAFEST_FX_API_URL?.trim() || undefined,`,
    `    staticFallback: new StubFxRateProvider(),`,
    `  }),`,
    `  crawlerVerifier: createCrawlerIpVerifier(),`,
    `  webhookUrlVerifier: ssrfGuards.webhookUrlVerifier,`,
    `  webhookDispatcher: ssrfGuards.webhookDispatcher,`,
    `  safeFetch: ssrfGuards.safeFetch,`,
    `  mcpHandler: (req, meta) => mcpExecutor(req, meta),`,
    `  encryptionKeys: process.env.DATAFEST_ENCRYPTION_KEYS,`,
    `  cookielessSalt: process.env.DATAFEST_COOKIELESS_SALT?.trim() || undefined,`,
    `  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",`,
    `});`,
    `mcpExecutor = createMcpHttpExecutor({`,
    `  handler: datafestHandler,`,
    `  store,`,
    `  auth,`,
    `  userBridge,`,
    `  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",`,
    `});`,
    ``,
    `export function createEmbeddedDrizzleDataFest(opts: {`,
    `  db: DrizzlePgDatabase;`,
    `  auth: AuthAdapter;`,
    `  userBridge?: ReturnType<typeof createDrizzleUserBridge>;`,
    `}): DataFestFetchHandler {`,
    `  const customStore = createDrizzleAnalyticsStore(opts.db, {`,
    `    schema: datafestSchema,`,
    `    tablePrefix: ${JSON.stringify(tablePrefix)},`,
    `  });`,
    `  const effectiveBridge = opts.userBridge ?? userBridge;`,
    `  let customMcpExecutor!: McpHttpExecutor;`,
    `  const handler = createDataFestHandler({`,
    `    store: customStore,`,
    `    auth: opts.auth,`,
    `    userBridge: effectiveBridge,`,
    `    scriptAssets,`,
    `    passwordHasher: createPbkdf2PasswordHasher(),`,
    `    fxRates: new CachedHttpFxRateProvider({`,
    `      endpointBase: process.env.DATAFEST_FX_API_URL?.trim() || undefined,`,
    `      staticFallback: new StubFxRateProvider(),`,
    `    }),`,
    `    crawlerVerifier: createCrawlerIpVerifier(),`,
    `    webhookUrlVerifier: ssrfGuards.webhookUrlVerifier,`,
    `    webhookDispatcher: ssrfGuards.webhookDispatcher,`,
    `    safeFetch: ssrfGuards.safeFetch,`,
    `    mcpHandler: (req, meta) => customMcpExecutor(req, meta),`,
    `    encryptionKeys: process.env.DATAFEST_ENCRYPTION_KEYS,`,
    `    cookielessSalt: process.env.DATAFEST_COOKIELESS_SALT?.trim() || undefined,`,
    `    publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",`,
    `  });`,
    `  customMcpExecutor = createMcpHttpExecutor({`,
    `    handler,`,
    `    store: customStore,`,
    `    auth: opts.auth,`,
    `    userBridge: effectiveBridge,`,
    `    publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",`,
    `  });`,
    `  return handler;`,
    `}`,
    ``,
  );

  return lines.join("\n");
}

export function buildConvexSchemaTemplate(): string {
  return [
    `import { defineSchema } from "convex/server";`,
    `import { defineDataFestTables } from "@datafest/adapter-convex/schema";`,
    ``,
    `export default defineSchema({`,
    `  ...defineDataFestTables(),`,
    `});`,
    ``,
  ].join("\n");
}

export function buildConvexDatafestTemplate(): string {
  return [
    `import { defineDataFestConvexFunctions } from "@datafest/adapter-convex/functions";`,
    `import type { ConvexAuthHost } from "@datafest/adapter-convex";`,
    `import { internal } from "./_generated/api";`,
    ``,
    `const authHost: ConvexAuthHost = {`,
    `  async resolveOperator(ctx) {`,
    `    const identity = await ctx.convexAuth?.getUserIdentity();`,
    `    if (!identity) return null;`,
    `    return {`,
    `      userId: identity.subject,`,
    `      email: identity.email ?? \`\${identity.subject}@users.local\`,`,
    `      name: identity.name ?? null,`,
    `      imageUrl: identity.pictureUrl ?? null,`,
    `      createdAt: 0,`,
    `    };`,
    `  },`,
    `};`,
    ``,
    `const handlers = defineDataFestConvexFunctions({`,
    `  authHost,`,
    `  internalFunctions: internal.datafest,`,
    `  nodeInternalFunctions: internal.datafestNode,`,
    `});`,
    ``,
    `export const {`,
    `  storeReadPage,`,
    `  storeGetById,`,
    `  storeMutate,`,
    `  storeReadBatch,`,
    `  liveRealtime,`,
    `  listNotes,`,
    `  listAlerts,`,
    `  listDeliveries,`,
    `  listWebsites,`,
    `  getSessionStatus,`,
    `  listTeamMembers,`,
    `  listApiTokens,`,
    `  listOAuthConnections,`,
    `  listFunnels,`,
    `  listIntegrations,`,
    `  listPaymentIntegrations,`,
    `  getBotTrafficSettings,`,
    `  getBotTrafficToken,`,
    `  listImports,`,
    `  queryReportWindow,`,
    `  queryFunnel,`,
    `  queryBotTraffic,`,
    `  queryMentions,`,
    `  queryVisitors,`,
    `  queryVisitorTimelines,`,
    `  queryVisitorActivity,`,
    `  queryGoalProperties,`,
    `  getDailySummary,`,
    `  getSearchConsoleData,`,
    `  getRoasData,`,
    `  getDashboardReport,`,
    `  getPublicDashboard,`,
    `  getVisitorJourney,`,
    `  getAccountsOverview,`,
    `  listAccounts,`,
    `  getPerson360,`,
    `  lookupVisitorAccounts,`,
    `  createWebsite,`,
    `  updatePreferences,`,
    `  rotatePublicShareToken,`,
    `  saveGoalDefinitions,`,
    `  resetGoalDefinition,`,
    `  saveFunnels,`,
    `  createNote,`,
    `  updateNote,`,
    `  deleteNote,`,
    `  deleteAlert,`,
    `  createApiToken,`,
    `  rotateSiteApiKey,`,
    `  updateApiTokenPermissions,`,
    `  revokeApiToken,`,
    `  revokeOAuthConnection,`,
    `  saveBotTrafficSettings,`,
    `  createBotTrafficToken,`,
    `  rotateBotTrafficToken,`,
    `  deleteBotTrafficToken,`,
    `  acceptTeamInvitation,`,
    `  removeTeamMember,`,
    `  disconnectIntegration,`,
    `  updateWebsite,`,
    `  deleteWebsite,`,
    `  seedDemoDataset,`,
    `  startImport,`,
    `  deleteImportRunData,`,
    `  inviteTeamMember,`,
    `  updateAccountProfile,`,
    `  connectIntegration,`,
    `  syncIntegration,`,
    `  softDeleteGoals,`,
    `  softDeletePayments,`,
    `  compactDirtyRollups,`,
    `  purgeExpiredAuthSessions,`,
    `  purgeExpiredAuthSessionsInternal,`,
    `  runScheduledReports,`,
    `  saveAlertInternal,`,
    `  updateDeliveryStatusInternal,`,
    `  recordDeliveryIdempotentInternal,`,
    `  upsertDailyRollupsInternal,`,
    `  ingestBatchInternal,`,
    `  deleteWebsiteChunkInternal,`,
    `  updateMemberSnapshotsInternal,`,
    `  listWebsitesInternal,`,
    `  listDirtyRollupDaysInternal,`,
    `  compactDirtyRollupDayInternal,`,
    `  advanceRollupWatermarkInternal,`,
    `  evaluateAlertsForWebsiteInternal,`,
    `} = handlers;`,
    ``,
  ].join("\n");
}

export function buildConvexDatafestNodeTemplate(): string {
  return [
    `"use node";`,
    ``,
    `import { defineDataFestConvexNodeActions } from "@datafest/adapter-convex/node";`,
    `import type { ConvexAuthHost } from "@datafest/adapter-convex";`,
    `import { internal } from "./_generated/api";`,
    ``,
    `const authHost: ConvexAuthHost = {`,
    `  async resolveOperator(ctx) {`,
    `    const identity = await ctx.convexAuth?.getUserIdentity();`,
    `    if (!identity) return null;`,
    `    return {`,
    `      userId: identity.subject,`,
    `      email: identity.email ?? \`\${identity.subject}@users.local\`,`,
    `      name: identity.name ?? null,`,
    `      imageUrl: identity.pictureUrl ?? null,`,
    `      createdAt: 0,`,
    `    };`,
    `  },`,
    `};`,
    ``,
    `const nodeActions = defineDataFestConvexNodeActions({`,
    `  internalFunctions: internal.datafest,`,
    `  authHost,`,
    `});`,
    ``,
    `export const { verifyWebhookUrl, safeFetch, dispatchWebhook, dispatchEmail, saveAlert } = nodeActions;`,
    ``,
  ].join("\n");
}

export function buildConvexHttpTemplate(options?: { includeMcp?: boolean }): string {
  const includeMcp = Boolean(options?.includeMcp);
  return [
    `import { httpRouter } from "convex/server";`,
    `import { createConvexHttpHandlers } from "@datafest/adapter-convex/http";`,
    `import type { ConvexAuthHost } from "@datafest/adapter-convex";`,
    ...(includeMcp ? [`import { createMcpHttpExecutor } from "@datafest/mcp";`] : []),
    `import { scriptAssets } from "@datafest/sdk/assets";`,
    `import { api, internal } from "./_generated/api";`,
    ``,
    `const authHost: ConvexAuthHost = {`,
    `  async resolveOperator(ctx) {`,
    `    const identity = await ctx.convexAuth?.getUserIdentity();`,
    `    if (!identity) return null;`,
    `    return {`,
    `      userId: identity.subject,`,
    `      email: identity.email ?? \`\${identity.subject}@users.local\`,`,
    `      name: identity.name ?? null,`,
    `      imageUrl: identity.pictureUrl ?? null,`,
    `      createdAt: 0,`,
    `    };`,
    `  },`,
    `};`,
    ``,
    `const http = httpRouter();`,
    `const datafestHttp = createConvexHttpHandlers({`,
    `  functions: api.datafest,`,
    `  internalFunctions: internal.datafest,`,
    `  nodeInternalFunctions: internal.datafestNode,`,
    `  authHost,`,
    `  scriptAssets,`,
    `  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL?.trim() || undefined,`,
    ...(includeMcp
      ? [
          `  createMcpHandler: ({ handler, store, auth, userBridge }) =>`,
          `    createMcpHttpExecutor({`,
          `      handler,`,
          `      store,`,
          `      auth,`,
          `      userBridge,`,
          `      publicBaseUrl: process.env.DATAFEST_PUBLIC_URL?.trim() || undefined,`,
          `      enableStatefulSessions: false,`,
          `    }),`,
        ]
      : []),
    `});`,
    ``,
    `datafestHttp.registerRoutes(http);`,
    ``,
    `export default http;`,
    ``,
  ].join("\n");
}

export function buildConvexCronsTemplate(): string {
  return [
    `import { cronJobs } from "convex/server";`,
    `import { internal } from "./_generated/api";`,
    ``,
    `const crons = cronJobs();`,
    ``,
    `crons.interval("datafest compact dirty rollups", { hours: 1 }, internal.datafest.compactDirtyRollups, {});`,
    `crons.interval("datafest purge expired auth sessions", { hours: 6 }, internal.datafest.purgeExpiredAuthSessionsInternal, {});`,
    `crons.weekly(`,
    `  "datafest weekly reports",`,
    `  { dayOfWeek: "monday", hourUTC: 8, minuteUTC: 0 },`,
    `  internal.datafest.runScheduledReports,`,
    `  { kind: "weekly_report" },`,
    `);`,
    ``,
    `export default crons;`,
    ``,
  ].join("\n");
}

export function buildNextProxyRouteTemplate(): string {
  return [
    `import { createDataFestProxy } from "@datafest/sdk/next";`,
    ``,
    `const proxy = createDataFestProxy({`,
    `  targetOrigin: process.env.DATAFEST_PUBLIC_URL ?? process.env.DATAFEST_API_URL ?? "http://localhost:3000",`,
    `  stripPrefix: "/api/datafest",`,
    `  serveLocalAssets: true,`,
    `});`,
    ``,
    `export const GET = proxy.GET;`,
    `export const POST = proxy.POST;`,
    `export const PUT = proxy.PUT;`,
    `export const PATCH = proxy.PATCH;`,
    `export const DELETE = proxy.DELETE;`,
    `export const OPTIONS = proxy.OPTIONS;`,
    ``,
  ].join("\n");
}

export function buildNextEmbeddedRouteTemplate(datafestImportPath: string): string {
  return [
    `import type { NextRequest } from "next/server";`,
    `import type { TransportMeta } from "@datafest/core";`,
    `import { datafestHandler } from "${datafestImportPath}";`,
    ``,
    `export const runtime = "nodejs";`,
    `export const dynamic = "force-dynamic";`,
    ``,
    `type RouteContext = {`,
    `  params: Promise<{ slug?: string[] }>;`,
    `};`,
    ``,
    `function resolvePlatformIngress(): TransportMeta["trustedPlatformIngress"] | undefined {`,
    `  const explicit = process.env.DATAFEST_PLATFORM_INGRESS?.trim();`,
    `  if (explicit === "vercel" || explicit === "cloudflare" || explicit === "convex") {`,
    `    return explicit;`,
    `  }`,
    `  if (process.env.VERCEL === "1") return "vercel";`,
    `  if (process.env.CF_PAGES === "1") return "cloudflare";`,
    `  return undefined;`,
    `}`,
    ``,
    `async function handle(request: NextRequest, context: RouteContext): Promise<Response> {`,
    `  const { slug } = await context.params;`,
    `  const url = new URL(request.url);`,
    `  if (!slug || slug.length === 0) {`,
    `    url.pathname = "/api/health";`,
    `  } else if (slug[0] === "js") {`,
    `    url.pathname = \`/\${slug.join("/")}\`;`,
    `  } else {`,
    `    url.pathname = \`/api/\${slug.join("/")}\`;`,
    `  }`,
    ``,
    `  const method = request.method.toUpperCase();`,
    `  const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";`,
    `  const body = hasBody ? await request.arrayBuffer() : undefined;`,
    ``,
    `  const forwarded = new Request(url.toString(), {`,
    `    method,`,
    `    headers: request.headers,`,
    `    body,`,
    `  });`,
    ``,
    `  const maybeIp = (request as NextRequest & { ip?: string }).ip ?? null;`,
    `  return await datafestHandler(forwarded, {`,
    `    remoteAddress: maybeIp,`,
    `    trustedPlatformIngress: resolvePlatformIngress(),`,
    `  });`,
    `}`,
    ``,
    `export const GET = handle;`,
    `export const POST = handle;`,
    `export const PUT = handle;`,
    `export const PATCH = handle;`,
    `export const DELETE = handle;`,
    `export const OPTIONS = handle;`,
    ``,
  ].join("\n");
}

function patchConvexSchemaContent(existing: string): string {
  if (existing.includes("defineDataFestTables")) {
    return existing;
  }
  const importLine = `import { defineDataFestTables } from "@datafest/adapter-convex/schema";\n`;
  let next = existing.includes("defineSchema") ? `${importLine}${existing}` : existing;
  const schemaCallIdx = next.indexOf("defineSchema({");
  if (schemaCallIdx >= 0) {
    const insertAt = schemaCallIdx + "defineSchema({".length;
    next = `${next.slice(0, insertAt)}\n  ...defineDataFestTables(),${next.slice(insertAt)}`;
  } else {
    next = `${next}\nexport const datafestTables = defineDataFestTables();\n`;
  }
  return next;
}

function patchDrizzleSchemaContent(existing: string, tablePrefix = "df_"): string {
  if (existing.includes("defineDataFestPgSchema")) {
    return existing;
  }
  const importLine = `import { defineDataFestPgSchema } from "@datafest/adapter-drizzle";\n`;
  return `${importLine}${existing.trimEnd()}\n\nexport const datafestSchema = defineDataFestPgSchema({ tablePrefix: ${JSON.stringify(tablePrefix)}, includeAuthUsers: false });\n`;
}

function normalizeSetupMode(
  rawMode: string | undefined,
  recommended: SetupRecommendation,
): SetupRecommendation {
  if (!rawMode) return recommended;
  const m = rawMode.trim().toLowerCase();
  if (m === "standalone") return "standalone";
  if (m === "drizzle" || m === "embedded-drizzle") return "embedded-drizzle";
  if (m === "convex" || m === "embedded-convex") return "embedded-convex";
  throw new Error(`Unsupported setup mode "${rawMode}". Use standalone, drizzle, or convex.`);
}

export type MintedTokenResult = {
  id: string;
  token: string;
  displayKey: string;
  keyPrefix: string;
  scope: "account" | "website" | "management" | "notes" | "bot";
  ownerUserId: string;
  websiteId: string | null;
  websiteIds: string[];
  permissions: string[];
  name: string;
  createdAt: number;
};

export type MintTokenOptions = {
  dir?: string;
  db?: "sqlite" | "libsql" | "postgres";
  sqlitePath?: string;
  databaseUrl?: string;
  tablePrefix?: string;
  websiteId?: string;
  domain?: string;
  ownerUserId?: string;
  ownerEmail?: string;
  scope?: "account" | "website" | "management" | "notes" | "bot";
  scopes?: string[];
  name?: string;
  restrictWebsite?: boolean;
  saveEnv?: boolean;
};

const SCOPE_KEY_PREFIX: Record<NonNullable<MintTokenOptions["scope"]>, string> = {
  account: "dfst_t_",
  website: "dfst_k_",
  management: "dfst_m_",
  notes: "dfst_a_",
  bot: "dfst_b_",
};

function resolveRequestedTokenPermissions(
  scope: NonNullable<MintTokenOptions["scope"]>,
  rawScopes?: readonly string[],
): string[] {
  if (rawScopes && rawScopes.length > 0) {
    let validated: string[];
    try {
      validated = assertValidTokenScopes(rawScopes);
    } catch (err) {
      throw createHttpError(
        err instanceof Error
          ? `${err.message} Valid canonical scopes: ${CANONICAL_TOKEN_SCOPES.join(", ")}`
          : `Unsupported token scope. Valid canonical scopes: ${CANONICAL_TOKEN_SCOPES.join(", ")}`,
        400,
        "invalid_scope",
      );
    }
    if (scope === "website") {
      const ceiling = new Set<string>([...SITE_KEY_DEFAULT_SCOPES, "visitors:details"]);
      const filtered = validated.filter((s) => ceiling.has(s));
      if (filtered.length === 0) {
        return [...SITE_KEY_DEFAULT_SCOPES];
      }
      return filtered;
    }
    return validated;
  }
  if (scope === "website") return [...SITE_KEY_DEFAULT_SCOPES];
  if (scope === "management") {
    return [
      "analytics:read",
      "funnels:read",
      "funnels:write",
      "settings:read",
      "settings:write",
      "websites:read",
    ];
  }
  if (scope === "notes") return ["notes:read", "notes:write"];
  if (scope === "bot") return ["bot-credentials:read", "bot-credentials:write"];
  return [...CANONICAL_TOKEN_SCOPES];
}

const MAX_ACCOUNT_TOKENS = 20;
const MAX_SITE_API_KEYS = 10;

export async function mintTokenOnStore(
  store: AnalyticsStore,
  opts: {
    ownerUserId: string;
    site?: WebsiteRecord | null;
    scope?: NonNullable<MintTokenOptions["scope"]>;
    scopes?: readonly string[];
    name?: string;
    restrictWebsite?: boolean;
  },
): Promise<MintedTokenResult> {
  const scope = opts.scope ?? "account";
  const keyPrefix = SCOPE_KEY_PREFIX[scope];
  const permissions = resolveRequestedTokenPermissions(scope, opts.scopes);
  const rawToken = `${keyPrefix}${randomHex(24)}`;
  const digest = await sha256Hex(rawToken);
  const displayKey = maskApiToken(rawToken);
  const now = Date.now();
  const defaultName =
    scope === "account"
      ? "Headless Admin Token"
      : scope === "website"
        ? "Website API Key"
        : scope === "management"
          ? "Management Token"
          : scope === "notes"
            ? "Notes Token"
            : "Bot Traffic Token";
  const name = (opts.name?.trim() || defaultName).slice(0, 120);

  if (scope === "bot") {
    if (!opts.site) {
      throw createHttpError("Website is required to mint a bot traffic token.", 400, "missing_website_id");
    }
    await store.rotateBotTrafficToken(opts.site.websiteId, {
      digest,
      displayToken: displayKey,
      createdAt: now,
      createdByUserId: opts.ownerUserId,
    });
    return {
      id: `bot:${opts.site.websiteId}`,
      token: rawToken,
      displayKey,
      keyPrefix,
      scope,
      ownerUserId: opts.ownerUserId,
      websiteId: opts.site.websiteId,
      websiteIds: [opts.site.websiteId],
      permissions,
      name,
      createdAt: now,
    };
  }

  if (scope === "website" && !opts.site) {
    throw createHttpError("Website is required to mint a dfst_k_ website key.", 400, "missing_website_id");
  }

  if (scope === "account") {
    const existing = await store.listApiTokens({
      ownerUserId: opts.ownerUserId,
      scope: "account",
    });
    const activeCount = existing.filter((t) => t.active && !t.revokedAt).length;
    if (activeCount >= MAX_ACCOUNT_TOKENS) {
      throw createHttpError(
        `Maximum of ${MAX_ACCOUNT_TOKENS} active account tokens reached.`,
        400,
        "token_limit_reached",
      );
    }
  } else if (scope === "website" && opts.site) {
    const existing = await store.listApiTokens({
      ownerUserId: opts.site.ownerUserId,
      scope: "website",
      websiteId: opts.site.websiteId,
    });
    const activeCount = existing.filter((k) => k.active && !k.revokedAt).length;
    if (activeCount >= MAX_SITE_API_KEYS) {
      throw createHttpError(
        `Maximum of ${MAX_SITE_API_KEYS} active API keys per website reached.`,
        400,
        "api_key_limit_reached",
      );
    }
  }

  const websiteId = scope === "website" && opts.site ? opts.site.websiteId : null;
  const websiteIds =
    scope === "website" && opts.site
      ? [opts.site.websiteId]
      : opts.restrictWebsite && opts.site
        ? [opts.site.websiteId]
        : [];

  const created = await store.createApiToken({
    ownerUserId: opts.ownerUserId,
    createdByUserId: opts.ownerUserId,
    scope: scope as TokenScope,
    websiteId,
    websiteIds,
    permissions,
    name,
    keyPrefix,
    displayKey,
    digest,
  });

  return {
    id: created.id,
    token: rawToken,
    displayKey: created.displayKey,
    keyPrefix,
    scope,
    ownerUserId: opts.ownerUserId,
    websiteId: created.websiteId ?? null,
    websiteIds,
    permissions,
    name: created.name ?? name,
    createdAt: created.createdAt,
  };
}

export async function runMintToken(opts: MintTokenOptions = {}): Promise<
  MintedTokenResult & { savedEnvPath: string | null; savedEnvKey: string | null }
> {
  const projectDir = path.resolve(opts.dir ?? process.cwd());
  const opened = await openCliStore({
    dir: projectDir,
    db: opts.db,
    sqlitePath: opts.sqlitePath,
    databaseUrl: opts.databaseUrl,
    tablePrefix: opts.tablePrefix,
  });

  try {
    const projectCfg = loadProjectDataFestConfig(projectDir);
    const targetWebsiteId =
      opts.websiteId?.trim() ??
      opened.env.DATAFEST_WEBSITE_ID?.trim() ??
      projectCfg?.websiteId?.trim();
    const targetDomain =
      opts.domain?.trim().toLowerCase() ??
      opened.env.DATAFEST_DOMAIN?.trim().toLowerCase() ??
      projectCfg?.domain?.trim().toLowerCase();

    let site: WebsiteRecord | null = null;
    if (targetWebsiteId) {
      site = await opened.store.getWebsiteById(targetWebsiteId);
    }
    if (!site && targetDomain) {
      site = await opened.store.getWebsiteByDomain(targetDomain);
    }
    if (!site) {
      for (const candidateOwner of [
        opts.ownerUserId,
        "setup_owner",
        "seed_owner",
        "verify_owner",
        "demo_owner",
      ]) {
        if (!candidateOwner) continue;
        const list = await opened.store.listWebsitesForUser(candidateOwner);
        if (list[0]) {
          site = list[0];
          break;
        }
      }
    }

    let ownerUserId = opts.ownerUserId?.trim() || "";
    if (!ownerUserId && opts.ownerEmail?.trim()) {
      const user = await opened.authUsers.getAuthUserByEmail(opts.ownerEmail.trim().toLowerCase());
      if (user) ownerUserId = user.id;
    }
    if (!ownerUserId && site) {
      ownerUserId = site.ownerUserId;
    }
    if (!ownerUserId) {
      ownerUserId = "setup_owner";
    }

    const minted = await mintTokenOnStore(opened.store, {
      ownerUserId,
      site,
      scope: opts.scope ?? "account",
      scopes: opts.scopes,
      name: opts.name,
      restrictWebsite: opts.restrictWebsite,
    });

    let savedEnvPath: string | null = null;
    let savedEnvKey: string | null = null;
    if (opts.saveEnv) {
      const envKeyMap: Record<MintedTokenResult["scope"], string> = {
        account: "DATAFEST_ADMIN_TOKEN",
        website: "DATAFEST_API_KEY",
        management: "DATAFEST_MANAGEMENT_TOKEN",
        notes: "DATAFEST_NOTES_TOKEN",
        bot: "DATAFEST_BOT_TOKEN",
      };
      savedEnvKey = envKeyMap[minted.scope];
      const envLocalPath = path.join(projectDir, ".env.local");
      upsertEnvFile(
        envLocalPath,
        {
          [savedEnvKey]: minted.token,
          ...(site ? { DATAFEST_WEBSITE_ID: site.websiteId } : {}),
        },
        { overwriteKeys: new Set([savedEnvKey]) },
      );
      savedEnvPath = ".env.local";
    }

    return {
      ...minted,
      savedEnvPath,
      savedEnvKey,
    };
  } finally {
    await opened.dialect.close();
  }
}

export type SetupApplyResult = {
  dir: string;
  mode: SetupRecommendation;
  db: "sqlite" | "postgres" | "convex";
  tablePrefix: string | null;
  websiteId: string | null;
  ownerUserId: string;
  domain: string;
  timezone: string;
  currency: string;
  databaseProvisioned: boolean;
  databaseWarning?: string;
  adminToken?: string;
  adminTokenDisplay?: string;
  adminTokenScopes?: string[];
  backupTimestamp: string;
  backupDir: string;
  modifiedFiles: string[];
  createdProxyRoute: string | null;
  canonicalScopes: string[];
  envKeysGenerated: boolean;
  webhookEndpoints: Array<{ provider: string; endpoint: string }>;
  warnings: string[];
};

export async function runSetupCommand(opts: {
  dir?: string;
  mode?: string;
  db?: string;
  tablePrefix?: string;
  websiteId?: string;
  domain?: string;
  timezone?: string;
  currency?: string;
  sqlitePath?: string;
  databaseUrl?: string;
  ownerUserId?: string;
  mintToken?: boolean;
  scopes?: string[];
  tokenName?: string;
  force?: boolean;
  rootProxy?: boolean;
  scriptBaseUrl?: string;
} = {}): Promise<SetupApplyResult> {
  const projectDir = path.resolve(opts.dir ?? process.cwd());
  const detected = detectDataFestProject(projectDir);
  const projectCfg = loadProjectDataFestConfig(projectDir);
  const mode = normalizeSetupMode(opts.mode, detected.recommendation);
  const db: "sqlite" | "postgres" | "convex" =
    mode === "embedded-convex"
      ? "convex"
      : opts.db === "postgres" || mode === "embedded-drizzle"
        ? "postgres"
        : "sqlite";

  const existingEnv = loadProjectEnv(projectDir, {});
  const tablePrefix =
    mode === "embedded-drizzle"
      ? opts.tablePrefix?.trim() ||
        existingEnv.DATAFEST_TABLE_PREFIX?.trim() ||
        projectCfg?.tablePrefix?.trim() ||
        "df_"
      : opts.tablePrefix?.trim() || null;

  if (tablePrefix && !/^[a-zA-Z0-9_]*$/.test(tablePrefix)) {
    throw new Error("Invalid --table-prefix: only alphanumeric and underscore characters are allowed.");
  }

  const domain = (
    opts.domain ??
    existingEnv.DATAFEST_DOMAIN ??
    projectCfg?.domain ??
    detected.domainsDetected[0] ??
    "localhost"
  )
    .trim()
    .toLowerCase();
  const timezone = (
    opts.timezone ??
    existingEnv.DATAFEST_DEFAULT_TIMEZONE ??
    projectCfg?.timezone ??
    DEFAULT_TIMEZONE
  ).trim();
  if (!isValidTimeZone(timezone)) {
    throw new Error(`Invalid timezone "${timezone}".`);
  }
  const currency = (
    opts.currency ??
    existingEnv.DATAFEST_DEFAULT_CURRENCY ??
    projectCfg?.currency ??
    DEFAULT_CURRENCY
  )
    .trim()
    .toUpperCase();
  if (!isValidCurrencyCode(currency)) {
    throw new Error(`Invalid currency "${currency}".`);
  }

  const session = await openBackupSession(projectDir, "setup", false);
  const modifiedFiles: string[] = [];
  const warnings: string[] = [];

  const encKeys = existingEnv.DATAFEST_ENCRYPTION_KEYS?.trim()
    ? existingEnv.DATAFEST_ENCRYPTION_KEYS.trim()
    : generateEncryptionKeysEnvValue("v1");
  const sessionSecret = existingEnv.DATAFEST_SESSION_SECRET?.trim()
    ? existingEnv.DATAFEST_SESSION_SECRET.trim()
    : generateSessionSecret();
  const cookielessSalt = existingEnv.DATAFEST_COOKIELESS_SALT?.trim()
    ? existingEnv.DATAFEST_COOKIELESS_SALT.trim()
    : generateCookielessSalt();

  const customScriptBase = opts.scriptBaseUrl ? opts.scriptBaseUrl.trim().replace(/\/+$/, "") : "";
  const publicUrl =
    customScriptBase || existingEnv.DATAFEST_PUBLIC_URL?.trim() || "http://localhost:3000";

  const envUpdates: Record<string, string> = {
    DATAFEST_STORAGE_MODE:
      mode === "embedded-convex" ? "convex" : mode === "embedded-drizzle" ? "drizzle" : db,
    DATAFEST_ENCRYPTION_KEYS: encKeys,
    DATAFEST_SESSION_SECRET: sessionSecret,
    DATAFEST_COOKIELESS_SALT: cookielessSalt,
    DATAFEST_DEFAULT_TIMEZONE: timezone,
    DATAFEST_DEFAULT_CURRENCY: currency,
    DATAFEST_DOMAIN: domain,
    DATAFEST_PUBLIC_URL: publicUrl,
  };
  if (tablePrefix) {
    envUpdates.DATAFEST_TABLE_PREFIX = tablePrefix;
  }
  if (db === "sqlite" && mode === "standalone") {
    envUpdates.DATAFEST_SQLITE_PATH =
      opts.sqlitePath ?? existingEnv.DATAFEST_SQLITE_PATH ?? "./datafest.db";
  } else if (db === "postgres") {
    envUpdates.DATABASE_URL =
      opts.databaseUrl ?? existingEnv.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/datafest";
  }
  const inheritedApiKey = existingEnv.DATAFEST_API_KEY?.trim();
  if (inheritedApiKey) envUpdates.DATAFEST_API_KEY = inheritedApiKey;
  let resolvedWebsiteId: string | null =
    opts.websiteId?.trim() ||
    existingEnv.DATAFEST_WEBSITE_ID?.trim() ||
    projectCfg?.websiteId?.trim() ||
    detected.websiteIds[0] ||
    null;
  if (resolvedWebsiteId) envUpdates.DATAFEST_WEBSITE_ID = resolvedWebsiteId;

  const overwriteKeys = new Set<string>();
  if (opts.mode || opts.db) overwriteKeys.add("DATAFEST_STORAGE_MODE");
  if (opts.databaseUrl) overwriteKeys.add("DATABASE_URL");
  if (opts.sqlitePath) overwriteKeys.add("DATAFEST_SQLITE_PATH");
  if (opts.tablePrefix) overwriteKeys.add("DATAFEST_TABLE_PREFIX");
  if (opts.domain) overwriteKeys.add("DATAFEST_DOMAIN");
  if (opts.timezone) overwriteKeys.add("DATAFEST_DEFAULT_TIMEZONE");
  if (opts.currency) overwriteKeys.add("DATAFEST_DEFAULT_CURRENCY");
  if (opts.websiteId) overwriteKeys.add("DATAFEST_WEBSITE_ID");
  if (customScriptBase) overwriteKeys.add("DATAFEST_PUBLIC_URL");

  const envPath = path.join(projectDir, ".env");
  const envLocalPath = path.join(projectDir, ".env.local");
  await recordFileSnapshot(projectDir, session, envPath);
  upsertEnvFile(envPath, envUpdates, { overwriteExisting: Boolean(opts.force), overwriteKeys });
  modifiedFiles.push(".env");

  await recordFileSnapshot(projectDir, session, envLocalPath);
  upsertEnvFile(envLocalPath, envUpdates, { overwriteExisting: Boolean(opts.force), overwriteKeys });
  modifiedFiles.push(".env.local");

  const cfgPath = path.join(projectDir, "datafest.config.json");
  await recordFileSnapshot(projectDir, session, cfgPath);
  const writeProjectConfig = (siteId: string | null) => {
    const configPayload: Record<string, unknown> = {
      mode,
      db: mode === "embedded-convex" ? "convex" : db,
      ...(tablePrefix ? { tablePrefix } : {}),
      ...(siteId ? { websiteId: siteId } : {}),
      domain,
      timezone,
      currency,
      canonicalScopes: detected.canonicalScopes,
    };
    writeFileSync(cfgPath, `${JSON.stringify(configPayload, null, 2)}\n`, "utf8");
  };
  writeProjectConfig(resolvedWebsiteId);
  modifiedFiles.push("datafest.config.json");

  let databaseProvisioned = false;
  let databaseWarning: string | undefined;
  let mintedToken: MintedTokenResult | null = null;
  const explicitOwnerUserId = Boolean(opts.ownerUserId?.trim());
  let resolvedOwnerUserId = opts.ownerUserId?.trim() || "setup_owner";

  if (mode === "standalone") {
    if (db === "sqlite") {
      const dbFile = resolveCliSqlitePath(projectDir, envUpdates.DATAFEST_SQLITE_PATH ?? "./datafest.db");
      await recordFileSnapshot(projectDir, session, dbFile);
      const opened = await openCliStore({
        dir: projectDir,
        storageMode: "standalone",
        db: "sqlite",
        sqlitePath: dbFile,
        includeAuthUsers: true,
      });
      try {
        const site = await upsertSetupWebsite(opened.store, {
          dialect: opened.dialect,
          tablePrefix: opened.tablePrefix,
          websiteId: resolvedWebsiteId ?? undefined,
          ownerUserId: resolvedOwnerUserId,
          explicitOwnerUserId,
          domain,
          timezone,
          currency,
          explicitDomain: Boolean(opts.domain),
          explicitTimezone: Boolean(opts.timezone),
          explicitCurrency: Boolean(opts.currency),
        });
        resolvedWebsiteId = site.websiteId;
        resolvedOwnerUserId = site.ownerUserId;
        databaseProvisioned = true;
        if (opts.mintToken) {
          mintedToken = await mintTokenOnStore(opened.store, {
            ownerUserId: site.ownerUserId,
            site,
            scope: "account",
            scopes: opts.scopes,
            name: opts.tokenName,
          });
        }
      } finally {
        await opened.dialect.close();
      }
      if (existsSync(dbFile)) {
        modifiedFiles.push(path.relative(projectDir, dbFile));
      }
    } else if (opts.databaseUrl || existingEnv.DATABASE_URL?.trim() || opts.mintToken) {
      try {
        const opened = await openCliStore({
          dir: projectDir,
          storageMode: "standalone",
          db: "postgres",
          databaseUrl: envUpdates.DATABASE_URL,
          includeAuthUsers: true,
        });
        try {
          const site = await upsertSetupWebsite(opened.store, {
            dialect: opened.dialect,
            tablePrefix: opened.tablePrefix,
            websiteId: resolvedWebsiteId ?? undefined,
            ownerUserId: resolvedOwnerUserId,
            explicitOwnerUserId,
            domain,
            timezone,
            currency,
            explicitDomain: Boolean(opts.domain),
            explicitTimezone: Boolean(opts.timezone),
            explicitCurrency: Boolean(opts.currency),
          });
          resolvedWebsiteId = site.websiteId;
          resolvedOwnerUserId = site.ownerUserId;
          databaseProvisioned = true;
          if (opts.mintToken) {
            mintedToken = await mintTokenOnStore(opened.store, {
              ownerUserId: site.ownerUserId,
              site,
              scope: "account",
              scopes: opts.scopes,
              name: opts.tokenName,
            });
          }
        } finally {
          await opened.dialect.close();
        }
      } catch (err) {
        if (opts.databaseUrl || opts.mintToken) throw err;
        databaseWarning = formatCliError(err);
      }
    }
  } else if (mode === "embedded-drizzle") {
    const schemaCandidates = [
      path.join(projectDir, "src", "db", "schema.ts"),
      path.join(projectDir, "db", "schema.ts"),
      path.join(projectDir, "schema.ts"),
    ];
    const existingSchema = schemaCandidates.find((p) => existsSync(p));
    const targetSchema =
      existingSchema ??
      path.join(projectDir, existsSync(path.join(projectDir, "src")) ? "src/db/schema.ts" : "db/schema.ts");
    await recordFileSnapshot(projectDir, session, targetSchema);
    mkdirSync(path.dirname(targetSchema), { recursive: true });
    let schemaContent: string;
    if (existingSchema) {
      schemaContent = patchDrizzleSchemaContent(readFileSync(existingSchema, "utf8"), tablePrefix ?? "df_");
      writeFileSync(existingSchema, schemaContent, "utf8");
    } else {
      schemaContent = buildDrizzleSchemaTemplate(tablePrefix ?? "df_");
      writeFileSync(targetSchema, schemaContent, "utf8");
    }
    modifiedFiles.push(path.relative(projectDir, targetSchema));

    const drizzleConfigPath = path.join(projectDir, "drizzle.config.ts");
    if (!existsSync(drizzleConfigPath) || opts.force) {
      await recordFileSnapshot(projectDir, session, drizzleConfigPath);
      const relSchema = `./${path.relative(projectDir, targetSchema).replace(/\\/g, "/")}`;
      writeFileSync(drizzleConfigPath, buildDrizzleConfigTemplate(relSchema), "utf8");
      modifiedFiles.push("drizzle.config.ts");
    }

    const libDir = existsSync(path.join(projectDir, "src"))
      ? path.join(projectDir, "src", "lib")
      : path.join(projectDir, "lib");
    const runtimePath = path.join(libDir, "datafest.ts");
    await recordFileSnapshot(projectDir, session, runtimePath);
    mkdirSync(path.dirname(runtimePath), { recursive: true });
    let relSchemaImport = path.relative(path.dirname(runtimePath), targetSchema).replace(/\\/g, "/");
    relSchemaImport = relSchemaImport.replace(/\.ts$/, "");
    if (!relSchemaImport.startsWith(".")) relSchemaImport = `./${relSchemaImport}`;
    writeFileSync(
      runtimePath,
      buildDrizzleRuntimeTemplate(relSchemaImport, {
        tablePrefix: tablePrefix ?? "df_",
        schemaContent,
      }),
      "utf8",
    );
    modifiedFiles.push(path.relative(projectDir, runtimePath));

    if (opts.databaseUrl || existingEnv.DATABASE_URL?.trim() || opts.mintToken) {
      try {
        const opened = await openCliStore({
          dir: projectDir,
          storageMode: "embedded-drizzle",
          db: "postgres",
          databaseUrl: envUpdates.DATABASE_URL,
          tablePrefix: tablePrefix ?? "df_",
          includeAuthUsers: false,
        });
        try {
          const site = await upsertSetupWebsite(opened.store, {
            dialect: opened.dialect,
            tablePrefix: opened.tablePrefix,
            websiteId: resolvedWebsiteId ?? undefined,
            ownerUserId: resolvedOwnerUserId,
            explicitOwnerUserId,
            domain,
            timezone,
            currency,
            explicitDomain: Boolean(opts.domain),
            explicitTimezone: Boolean(opts.timezone),
            explicitCurrency: Boolean(opts.currency),
          });
          resolvedWebsiteId = site.websiteId;
          resolvedOwnerUserId = site.ownerUserId;
          databaseProvisioned = true;
          if (opts.mintToken) {
            mintedToken = await mintTokenOnStore(opened.store, {
              ownerUserId: site.ownerUserId,
              site,
              scope: "account",
              scopes: opts.scopes,
              name: opts.tokenName,
            });
          }
        } finally {
          await opened.dialect.close();
        }
      } catch (err) {
        if (opts.databaseUrl || opts.mintToken) throw err;
        databaseWarning = formatCliError(err);
      }
    }
  } else if (mode === "embedded-convex") {
    if (opts.mintToken) {
      throw createHttpError(
        "Token minting via CLI is only supported for SQLite/Postgres/Drizzle deployments. In Convex mode, manage tokens from the Convex dashboard or Convex Auth host.",
        400,
        "unsupported_mint_mode",
      );
    }
    const convexDir = path.join(projectDir, "convex");
    mkdirSync(convexDir, { recursive: true });

    const schemaPath = path.join(convexDir, "schema.ts");
    await recordFileSnapshot(projectDir, session, schemaPath);
    if (existsSync(schemaPath)) {
      writeFileSync(schemaPath, patchConvexSchemaContent(readFileSync(schemaPath, "utf8")), "utf8");
    } else {
      writeFileSync(schemaPath, buildConvexSchemaTemplate(), "utf8");
    }
    modifiedFiles.push("convex/schema.ts");

    const pkg = readPackageJson(projectDir);
    const pkgDeps: Record<string, unknown> = {
      ...((pkg?.dependencies as Record<string, unknown> | undefined) ?? {}),
      ...((pkg?.devDependencies as Record<string, unknown> | undefined) ?? {}),
    };
    const includeMcp = "@datafest/mcp" in pkgDeps;
    const templates: Array<[string, string]> = [
      ["datafest.ts", buildConvexDatafestTemplate()],
      ["datafestNode.ts", buildConvexDatafestNodeTemplate()],
      ["http.ts", buildConvexHttpTemplate({ includeMcp })],
      ["crons.ts", buildConvexCronsTemplate()],
    ];
    for (const [fileName, content] of templates) {
      const target = path.join(convexDir, fileName);
      if (!existsSync(target) || opts.force || fileName === "datafest.ts" || fileName === "datafestNode.ts") {
        await recordFileSnapshot(projectDir, session, target);
        writeFileSync(target, content, "utf8");
        modifiedFiles.push(`convex/${fileName}`);
      }
    }
  }

  const isNextJs = detected.frameworks.includes("nextjs");
  const appDir = isNextJs
    ? existsSync(path.join(projectDir, "src", "app"))
      ? path.join(projectDir, "src", "app")
      : existsSync(path.join(projectDir, "app"))
        ? path.join(projectDir, "app")
        : null
    : null;
  const mountsNextRoute = Boolean(isNextJs && appDir && !opts.rootProxy && mode !== "embedded-convex");
  const isEmbeddedDrizzleNext = mode === "embedded-drizzle" && isNextJs;

  let createdProxyRoute: string | null = null;
  if (mountsNextRoute && appDir) {
    if (isEmbeddedDrizzleNext) {
      const routePath = path.join(appDir, "api", "datafest", "[[...slug]]", "route.ts");
      if (!existsSync(routePath) || opts.force) {
        const libCandidates = [
          path.join(projectDir, "src", "lib", "datafest.ts"),
          path.join(projectDir, "lib", "datafest.ts"),
        ];
        const libTarget =
          libCandidates.find((p) => existsSync(p)) ??
          (existsSync(path.join(projectDir, "src")) ? libCandidates[0]! : libCandidates[1]!);
        let relLibImport = path.relative(path.dirname(routePath), libTarget).replace(/\\/g, "/");
        relLibImport = relLibImport.replace(/\.ts$/, "");
        if (!relLibImport.startsWith(".")) relLibImport = `./${relLibImport}`;
        await recordFileSnapshot(projectDir, session, routePath);
        mkdirSync(path.dirname(routePath), { recursive: true });
        writeFileSync(routePath, buildNextEmbeddedRouteTemplate(relLibImport), "utf8");
        createdProxyRoute = path.relative(projectDir, routePath);
        modifiedFiles.push(createdProxyRoute);
      }
    } else {
      const routePath = path.join(appDir, "api", "datafest", "[...path]", "route.ts");
      if (!existsSync(routePath) || opts.force) {
        await recordFileSnapshot(projectDir, session, routePath);
        mkdirSync(path.dirname(routePath), { recursive: true });
        writeFileSync(routePath, buildNextProxyRouteTemplate(), "utf8");
        createdProxyRoute = path.relative(projectDir, routePath);
        modifiedFiles.push(createdProxyRoute);
      }
    }
  }

  if (resolvedWebsiteId) {
    if (envUpdates.DATAFEST_WEBSITE_ID !== resolvedWebsiteId) {
      const sitePatch = { DATAFEST_WEBSITE_ID: resolvedWebsiteId };
      upsertEnvFile(envPath, sitePatch, { overwriteKeys: new Set(["DATAFEST_WEBSITE_ID"]) });
      upsertEnvFile(envLocalPath, sitePatch, { overwriteKeys: new Set(["DATAFEST_WEBSITE_ID"]) });
    }
    writeProjectConfig(resolvedWebsiteId);
  }

  if (mintedToken) {
    upsertEnvFile(
      envLocalPath,
      { DATAFEST_ADMIN_TOKEN: mintedToken.token },
      { overwriteKeys: new Set(["DATAFEST_ADMIN_TOKEN"]) },
    );
  }

  const providers =
    detected.paymentProvidersDetected.length > 0
      ? detected.paymentProvidersDetected
      : ["stripe", "lemonsqueezy", "polar", "paddle", "generic"];
  const webhookPathPrefix = isEmbeddedDrizzleNext ? "/api/datafest/webhooks/payments" : "/api/webhooks/payments";
  const webhookSiteId = resolvedWebsiteId ?? "<websiteId>";
  const webhookEndpoints = providers.map((provider) => ({
    provider,
    endpoint: `${webhookPathPrefix}/${provider}?websiteId=${webhookSiteId}`,
  }));

  return {
    dir: projectDir,
    mode,
    db,
    tablePrefix,
    websiteId: resolvedWebsiteId,
    ownerUserId: resolvedOwnerUserId,
    domain,
    timezone,
    currency,
    databaseProvisioned,
    ...(databaseWarning ? { databaseWarning } : {}),
    ...(mintedToken
      ? {
          adminToken: mintedToken.token,
          adminTokenDisplay: mintedToken.displayKey,
          adminTokenScopes: mintedToken.permissions,
        }
      : {}),
    backupTimestamp: session.timestamp,
    backupDir: session.backupDir,
    modifiedFiles: [...new Set(modifiedFiles)],
    createdProxyRoute,
    canonicalScopes: detected.canonicalScopes,
    envKeysGenerated: !existingEnv.DATAFEST_ENCRYPTION_KEYS,
    webhookEndpoints,
    warnings,
  };
}

async function upsertSetupWebsite(
  store: AnalyticsStore,
  opts: {
    dialect: SqlDialect;
    tablePrefix: string;
    websiteId?: string;
    ownerUserId: string;
    explicitOwnerUserId: boolean;
    domain: string;
    timezone: string;
    currency: string;
    explicitDomain: boolean;
    explicitTimezone: boolean;
    explicitCurrency: boolean;
  },
): Promise<WebsiteRecord> {
  const applyExplicitOwner = async (existing: WebsiteRecord): Promise<WebsiteRecord> => {
    if (!opts.explicitOwnerUserId || existing.ownerUserId === opts.ownerUserId) {
      return existing;
    }
    const websitesTable = `"${`${opts.tablePrefix}websites`.replace(/"/g, "\"\"")}"`;
    await opts.dialect.execute(
      `UPDATE ${websitesTable} SET owner_user_id = ?, updated_at = ? WHERE website_id = ?`,
      [opts.ownerUserId, Date.now(), existing.websiteId],
    );
    return (await store.getWebsiteById(existing.websiteId)) ?? { ...existing, ownerUserId: opts.ownerUserId };
  };

  if (opts.websiteId) {
    const byId = await store.getWebsiteById(opts.websiteId);
    if (byId) {
      let current = await applyExplicitOwner(byId);
      const patch: Record<string, string> = {};
      if (opts.explicitDomain && opts.domain && current.domain !== opts.domain) {
        patch.domain = opts.domain;
      }
      if (opts.explicitTimezone && opts.timezone && current.timezone !== opts.timezone) {
        patch.timezone = opts.timezone;
      }
      if (opts.explicitCurrency && opts.currency && current.currency !== opts.currency) {
        patch.currency = opts.currency;
      }
      if (Object.keys(patch).length > 0) {
        current = await store.updateWebsite(current.websiteId, patch);
      }
      return current;
    }
    return await store.createWebsite({
      websiteId: opts.websiteId,
      ownerUserId: opts.ownerUserId,
      domain: opts.domain,
      timezone: opts.timezone,
      currency: opts.currency,
    });
  }

  const byDom = await store.getWebsiteByDomain(opts.domain);
  if (byDom) {
    let current = await applyExplicitOwner(byDom);
    const patch: Record<string, string> = {};
    if (opts.explicitTimezone && opts.timezone && current.timezone !== opts.timezone) {
      patch.timezone = opts.timezone;
    }
    if (opts.explicitCurrency && opts.currency && current.currency !== opts.currency) {
      patch.currency = opts.currency;
    }
    if (Object.keys(patch).length > 0) {
      current = await store.updateWebsite(current.websiteId, patch);
    }
    return current;
  }

  return await store.createWebsite({
    ownerUserId: opts.ownerUserId,
    domain: opts.domain,
    timezone: opts.timezone,
    currency: opts.currency,
  });
}

export async function runSetupRollback(opts: {
  dir?: string;
  backup?: string;
} = {}): Promise<{
  dir: string;
  rolledBackTimestamps: string[];
  restoredFiles: string[];
  removedFiles: string[];
}> {
  const projectDir = path.resolve(opts.dir ?? process.cwd());
  const backupsRoot = getBackupsRoot(projectDir);
  if (!existsSync(backupsRoot)) {
    throw new Error(`No setup backup directory found under ${backupsRoot}.`);
  }

  const targetTimestamps: string[] = [];
  if (opts.backup) {
    const requested = opts.backup.trim();
    if (!/^[A-Za-z0-9._-]+$/.test(requested) || requested.includes("..")) {
      throw new Error(`Invalid backup identifier "${opts.backup}".`);
    }
    const resolvedBackup = path.resolve(backupsRoot, requested);
    const resolvedRoot = path.resolve(backupsRoot);
    if (!resolvedBackup.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new Error(`Backup path escapes backups root: "${opts.backup}".`);
    }
    targetTimestamps.push(requested);
  } else {
    const dirs = readdirSync(backupsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse();
    targetTimestamps.push(...dirs);
  }

  if (targetTimestamps.length === 0) {
    throw new Error("No setup backups available to roll back.");
  }

  const restoredFiles: string[] = [];
  const removedFiles: string[] = [];
  const rolledBackTimestamps: string[] = [];

  for (const ts of targetTimestamps) {
    const backupDir = path.join(backupsRoot, ts);
    const manifestPath = path.join(backupDir, "manifest.json");
    if (!existsSync(manifestPath)) continue;

    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as BackupManifest;
    for (let i = manifest.entries.length - 1; i >= 0; i--) {
      const entry = manifest.entries[i]!;
      const absTarget = path.join(projectDir, entry.relativePath);
      if (entry.existed && entry.backupFile) {
        const backupSource = path.join(backupDir, entry.backupFile);
        if (existsSync(backupSource)) {
          mkdirSync(path.dirname(absTarget), { recursive: true });
          copyFileSync(backupSource, absTarget);
          restoredFiles.push(entry.relativePath);
        }
      } else if (!entry.existed && existsSync(absTarget)) {
        rmSync(absTarget, { force: true });
        if (absTarget.endsWith(".db") || absTarget.endsWith(".sqlite")) {
          rmSync(`${absTarget}-wal`, { force: true });
          rmSync(`${absTarget}-shm`, { force: true });
        }
        removedFiles.push(entry.relativePath);
        let parent = path.dirname(absTarget);
        while (parent !== projectDir && parent.startsWith(projectDir)) {
          try {
            const left = readdirSync(parent);
            if (left.length === 0) {
              rmSync(parent, { recursive: true, force: true });
              parent = path.dirname(parent);
            } else {
              break;
            }
          } catch {
            break;
          }
        }
      }
    }

    rmSync(backupDir, { recursive: true, force: true });
    rolledBackTimestamps.push(ts);
  }

  const activePointer = path.join(backupsRoot, "active.txt");
  if (existsSync(activePointer)) {
    rmSync(activePointer, { force: true });
  }
  try {
    if (readdirSync(backupsRoot).length === 0) {
      rmSync(backupsRoot, { recursive: true, force: true });
    }
    const dotDatafest = path.join(projectDir, ".datafest");
    if (existsSync(dotDatafest) && readdirSync(dotDatafest).length === 0) {
      rmSync(dotDatafest, { recursive: true, force: true });
    }
  } catch {
  }

  return {
    dir: projectDir,
    rolledBackTimestamps,
    restoredFiles: [...new Set(restoredFiles)],
    removedFiles: [...new Set(removedFiles)],
  };
}

export type ImportCommandOptions = {
  dir?: string;
  db?: "sqlite" | "libsql" | "postgres";
  sqlitePath?: string;
  databaseUrl?: string;
  tablePrefix?: string;
  source?: "json" | "plausible" | "plausible_zip" | "csv";
  from?: string;
  exportDir?: string;
  file?: string;
  websiteId?: string;
  domain?: string;
  timezone?: string;
  currency?: string;
  ownerUserId?: string;
  resumeRunId?: string;
  dryRun?: boolean;
  maxPagesPerBatch?: number;
};

type ResolvedImportTarget = {
  websiteId?: string;
  domain?: string;
  timezone: string;
  currency: string;
};

function resolveImportTarget(
  projectDir: string,
  env: Record<string, string | undefined>,
  opts: ImportCommandOptions,
  metadata?: { websiteId?: string; domain?: string; timezone?: string; currency?: string },
): ResolvedImportTarget {
  const projectCfg = loadProjectDataFestConfig(projectDir);
  const websiteId =
    opts.websiteId?.trim() ||
    env.DATAFEST_WEBSITE_ID?.trim() ||
    projectCfg?.websiteId?.trim() ||
    (typeof metadata?.websiteId === "string" ? metadata.websiteId.trim() : "") ||
    undefined;
  const domain =
    (
      opts.domain?.trim() ||
      (typeof metadata?.domain === "string" ? metadata.domain.trim() : "") ||
      projectCfg?.domain?.trim() ||
      env.DATAFEST_DOMAIN?.trim() ||
      ""
    ).toLowerCase() || undefined;
  const timezone =
    opts.timezone?.trim() ||
    (typeof metadata?.timezone === "string" ? metadata.timezone.trim() : "") ||
    projectCfg?.timezone?.trim() ||
    env.DATAFEST_DEFAULT_TIMEZONE?.trim() ||
    DEFAULT_TIMEZONE;
  const currency = (
    opts.currency?.trim() ||
    (typeof metadata?.currency === "string" ? metadata.currency.trim() : "") ||
    projectCfg?.currency?.trim() ||
    env.DATAFEST_DEFAULT_CURRENCY?.trim() ||
    DEFAULT_CURRENCY
  ).toUpperCase();

  return {
    websiteId,
    domain,
    timezone,
    currency,
  };
}

function buildDryRunPreviewWebsite(target: ResolvedImportTarget): WebsiteRecord {
  const now = Date.now();
  return {
    id: "dry_run_preview",
    websiteId: target.websiteId ?? "dfid_dry_run_preview",
    ownerUserId: "setup_owner",
    domain: target.domain ?? "imported.example.test",
    name: null,
    logoUrl: null,
    trackingId: "dft_dry_run_preview",
    timezone: target.timezone,
    currency: target.currency,
    kpi: null,
    kpiColorScheme: "Ocean",
    revenueMetric: "net",
    includeRenewalRevenue: false,
    isPublicDashboardEnabled: false,
    publicShareSlug: null,
    publicPasswordHash: null,
    publicShareTokenHash: null,
    isPublicDataEnabled: false,
    isCookieless: false,
    isAttackModeEnabled: false,
    allowedHostnamesJson: "[]",
    isAllHostnamesAllowed: false,
    exclusionsJson: JSON.stringify({ paths: [], ips: [], countries: [], hostnames: [] }),
    botSettingsJson: "{}",
    botTokenDigest: null,
    botDisplayToken: null,
    botTokenCreatedAt: null,
    botTokenRevision: 0,
    showBotTraffic: false,
    reportConfigJson: "{}",
    goalDefinitionsJson: "{}",
    mentionKeywordsJson: "[]",
    integrationPreferencesJson: "{}",
    deliveryCountersJson: "{}",
    rollupCompactedBeforeAt: null,
    preferencesJson: "{}",
    preferencesRevision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

async function resolveImportWebsiteReadOnly(
  store: AnalyticsStore,
  target: ResolvedImportTarget,
  ownerUserId: string,
): Promise<WebsiteRecord> {
  if (target.websiteId) {
    const byId = await store.getWebsiteById(target.websiteId);
    if (byId) return byId;
    return buildDryRunPreviewWebsite(target);
  }
  if (target.domain) {
    const byDom = await store.getWebsiteByDomain(target.domain);
    if (byDom) return byDom;
    return buildDryRunPreviewWebsite(target);
  }
  const existing = await store.listWebsitesForUser(ownerUserId);
  if (existing[0]) return existing[0];
  return buildDryRunPreviewWebsite(target);
}

async function resolveOrCreateImportWebsite(
  store: AnalyticsStore,
  target: ResolvedImportTarget,
  ownerUserId: string,
): Promise<WebsiteRecord> {
  if (target.websiteId) {
    const byId = await store.getWebsiteById(target.websiteId);
    if (byId) return byId;
    return await store.createWebsite({
      websiteId: target.websiteId,
      ownerUserId,
      domain: target.domain ?? "imported.example.test",
      timezone: target.timezone,
      currency: target.currency,
    });
  }
  if (target.domain) {
    const byDom = await store.getWebsiteByDomain(target.domain);
    if (byDom) return byDom;
    return await store.createWebsite({
      ownerUserId,
      domain: target.domain,
      timezone: target.timezone,
      currency: target.currency,
    });
  }
  const existing = await store.listWebsitesForUser(ownerUserId);
  if (existing[0]) {
    return existing[0];
  }
  return await store.createWebsite({
    ownerUserId,
    domain: "imported.example.test",
    timezone: target.timezone,
    currency: target.currency,
  });
}

function extractJsonMetadataHints(parsed: unknown): {
  websiteId?: string;
  domain?: string;
  timezone?: string;
  currency?: string;
} {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const rec = parsed as Record<string, unknown>;
  const meta =
    rec.metadata && typeof rec.metadata === "object" && !Array.isArray(rec.metadata)
      ? (rec.metadata as Record<string, unknown>)
      : undefined;
  return {
    websiteId:
      typeof rec.websiteId === "string"
        ? rec.websiteId
        : typeof meta?.websiteId === "string"
          ? meta.websiteId
          : undefined,
    domain:
      typeof rec.domain === "string"
        ? rec.domain
        : typeof meta?.domain === "string"
          ? meta.domain
          : undefined,
    timezone:
      typeof rec.timezone === "string"
        ? rec.timezone
        : typeof meta?.timezone === "string"
          ? meta.timezone
          : undefined,
    currency:
      typeof rec.currency === "string"
        ? rec.currency
        : typeof meta?.currency === "string"
          ? meta.currency
          : undefined,
  };
}

export async function runImportCommand(
  opts: ImportCommandOptions,
): Promise<ImportRunResult & { websiteId: string }> {
  const projectDir = path.resolve(opts.dir ?? process.cwd());
  const preEnv = loadProjectEnv(projectDir, process.env);
  const projectCfg = loadProjectDataFestConfig(projectDir);
  const inputPath = opts.exportDir ?? opts.file ?? opts.from;
  let source = opts.source;

  if (!source) {
    if (inputPath && existsSync(inputPath)) {
      const st = statSync(inputPath);
      if (st.isDirectory()) {
        if (
          existsSync(path.join(inputPath, "manifest.json")) ||
          existsSync(path.join(inputPath, "export.json"))
        ) {
          source = "json";
        }
      } else if (inputPath.toLowerCase().endsWith(".json")) {
        source = "json";
      } else if (inputPath.toLowerCase().endsWith(".zip")) {
        source = "plausible_zip";
      } else if (inputPath.toLowerCase().endsWith(".csv")) {
        source = "csv";
      }
    }
  }

  if (!source) {
    throw createHttpError(
      "Unable to infer import source. Pass --source <json|plausible_zip|csv> or --from <path>.",
      400,
      "missing_import_source",
    );
  }

  if (
    source !== "json" &&
    source !== "plausible" &&
    source !== "plausible_zip" &&
    source !== "csv"
  ) {
    throw createHttpError(
      `Unsupported import source "${source}". Use json, plausible_zip, or csv.`,
      400,
      "invalid_import_source",
    );
  }

  let manifest: (ExportArchiveManifest & { websiteId?: string }) | null = null;
  let payloadJsonText: string | null = null;
  let metadataHints: { websiteId?: string; domain?: string; timezone?: string; currency?: string } = {};
  let absInputPath = "";

  if (source === "json") {
    if (!inputPath) {
      throw createHttpError("JSON file or archive directory path is required (--from <path>).", 400, "missing_export_dir");
    }
    absInputPath = path.resolve(inputPath);
    if (!existsSync(absInputPath)) {
      throw createHttpError(`Import path not found: ${absInputPath}.`, 400, "missing_import_path");
    }
    const st = statSync(absInputPath);
    if (st.isDirectory()) {
      const manifestPath = path.join(absInputPath, "manifest.json");
      const exportJsonPath = path.join(absInputPath, "export.json");
      if (existsSync(manifestPath)) {
        manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ExportArchiveManifest & {
          websiteId?: string;
        };
        metadataHints = extractJsonMetadataHints(manifest);
      } else if (existsSync(exportJsonPath)) {
        payloadJsonText = readFileSync(exportJsonPath, "utf8");
        metadataHints = extractJsonMetadataHints(JSON.parse(payloadJsonText));
      } else {
        throw createHttpError(
          `manifest.json or export.json not found in ${absInputPath}.`,
          400,
          "missing_manifest",
        );
      }
    } else {
      payloadJsonText = readFileSync(absInputPath, "utf8");
      metadataHints = extractJsonMetadataHints(JSON.parse(payloadJsonText));
    }
  }

  const rawMode = (opts.db ?? preEnv.DATAFEST_STORAGE_MODE ?? projectCfg?.mode ?? "").trim().toLowerCase();
  const rawSqlite =
    opts.sqlitePath ??
    preEnv.DATAFEST_SQLITE_PATH?.trim() ??
    "datafest.db";
  const resolvedSqlite = resolveCliSqlitePath(projectDir, rawSqlite);
  const useMemoryForDryRun = Boolean(
    opts.dryRun &&
      (rawMode === "" || rawMode === "sqlite") &&
      !opts.databaseUrl &&
      !preEnv.DATABASE_URL?.trim() &&
      resolvedSqlite !== ":memory:" &&
      !resolvedSqlite.startsWith("libsql://") &&
      !resolvedSqlite.startsWith("https://") &&
      !existsSync(resolvedSqlite),
  );

  const opened = await openCliStore({
    dir: projectDir,
    db: useMemoryForDryRun ? "sqlite" : opts.db,
    sqlitePath: useMemoryForDryRun ? ":memory:" : opts.sqlitePath,
    databaseUrl: opts.databaseUrl,
    tablePrefix: opts.tablePrefix,
  });

  const onSigInt = () => {
    process.stderr.write("\nImport interrupted. Checkpoint preserved in importRuns for --resume.\n");
    process.exit(130);
  };
  process.once("SIGINT", onSigInt);

  try {
    const target = resolveImportTarget(projectDir, opened.env, opts, metadataHints);
    const ownerUserId = opts.ownerUserId?.trim() || "setup_owner";
    const website = opts.dryRun
      ? await resolveImportWebsiteReadOnly(opened.store, target, ownerUserId)
      : await resolveOrCreateImportWebsite(opened.store, target, ownerUserId);
    const priorRunIds = !opts.dryRun
      ? new Set((await opened.store.listImportRuns(website.websiteId)).map((r) => r.id))
      : null;

    let result: ImportRunResult;
    try {
      if (source === "json") {
        if (manifest) {
          const rootPrefix = absInputPath.endsWith(path.sep)
            ? absInputPath
            : `${absInputPath}${path.sep}`;
          result = await runJsonImport(opened.store, {
            website,
            manifest,
            readPage: async (pagePath) => {
              const targetPath = path.resolve(absInputPath, pagePath);
              if (!targetPath.startsWith(rootPrefix)) {
                throw createHttpError("Invalid archive page path.", 400, "invalid_page_path");
              }
              return readFileSync(targetPath, "utf8");
            },
            currency: opts.currency,
            resumeRunId: opts.resumeRunId,
            dryRun: opts.dryRun,
            maxPagesPerBatch: opts.maxPagesPerBatch,
          });
        } else {
          result = await runJsonImport(opened.store, {
            website,
            payloadJson: payloadJsonText ?? "",
            currency: opts.currency,
            resumeRunId: opts.resumeRunId,
            dryRun: opts.dryRun,
            maxPagesPerBatch: opts.maxPagesPerBatch,
          });
        }
      } else if (source === "plausible" || source === "plausible_zip") {
        if (!inputPath) {
          throw createHttpError("Plausible ZIP path is required (--from <file.zip>).", 400, "missing_zip_file");
        }
        const zipBytes = new Uint8Array(readFileSync(path.resolve(inputPath)));
        result = await runPlausibleZipImport(opened.store, {
          website,
          zipBytes,
          currency: opts.currency ?? website.currency,
          dryRun: opts.dryRun,
        });
      } else {
        if (!inputPath) {
          throw createHttpError("CSV file path is required (--from <file.csv>).", 400, "missing_csv_file");
        }
        const csvText = readFileSync(path.resolve(inputPath), "utf8");
        result = await runCsvImport(opened.store, {
          website,
          csvText,
          currency: opts.currency ?? website.currency,
          resumeRunId: opts.resumeRunId,
          dryRun: opts.dryRun,
        });
      }
    } catch (importErr) {
      if (!opts.dryRun) {
        const runs = await opened.store.listImportRuns(website.websiteId).catch(() => []);
        const failedRun = opts.resumeRunId
          ? runs.find((r) => r.id === opts.resumeRunId)
          : runs.find((r) => !priorRunIds?.has(r.id) && r.status === "failed") ??
            runs.find((r) => !priorRunIds?.has(r.id));
        if (failedRun) {
          if (importErr && typeof importErr === "object") {
            (importErr as { importRunId?: string }).importRunId = failedRun.id;
          } else {
            const wrapped = new Error(String(importErr));
            (wrapped as { importRunId?: string }).importRunId = failedRun.id;
            throw wrapped;
          }
        }
      }
      throw importErr;
    }

    return {
      ...result,
      websiteId: website.websiteId,
    };
  } finally {
    process.removeListener("SIGINT", onSigInt);
    await opened.dialect.close();
  }
}

export type VerifyCheckItem = {
  name: string;
  ok: boolean;
  detail: string;
};

export type VerifyReport = {
  ok: boolean;
  dir: string;
  baseUrl: string;
  websiteId: string;
  cleanedUp: boolean;
  envStatus: {
    hasEncryptionKeys: boolean;
    encryptionKeyCount: number;
    hasSessionSecret: boolean;
    hasDatafestKeys: boolean;
    apiKeySource: string | null;
    websiteIdSource: string | null;
  };
  checks: VerifyCheckItem[];
};

function resolveVerifyUrl(baseUrl: string, apiPath: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const parsed = new URL(cleanBase);
  if (parsed.pathname && parsed.pathname !== "/") {
    const stripped = apiPath.startsWith("/api/") ? apiPath.slice("/api".length) : apiPath;
    return `${cleanBase}${stripped}`;
  }
  return `${cleanBase}${apiPath}`;
}

export async function runVerifyCommand(opts: {
  dir?: string;
  url?: string;
  websiteId?: string;
  token?: string;
  webhookSecret?: string;
  db?: "sqlite" | "libsql" | "postgres";
  sqlitePath?: string;
  databaseUrl?: string;
  tablePrefix?: string;
  keepVerifyData?: boolean;
} = {}): Promise<VerifyReport> {
  const projectDir = path.resolve(opts.dir ?? process.cwd());
  const env = loadProjectEnv(projectDir, process.env);
  const projectCfg = loadProjectDataFestConfig(projectDir);
  const detected = detectDataFestProject(projectDir);

  let hasEncryptionKeys = false;
  let encryptionKeyCount = 0;
  try {
    const ring = parseEncryptionKeyRing(env.DATAFEST_ENCRYPTION_KEYS);
    hasEncryptionKeys = ring.keys.size > 0;
    encryptionKeyCount = ring.keys.size;
  } catch {
    hasEncryptionKeys = false;
  }

  const hasSessionSecret = Boolean(env.DATAFEST_SESSION_SECRET && env.DATAFEST_SESSION_SECRET.length >= 16);
  const hasDatafestKeys = Boolean(
    env.DATAFEST_API_KEY ||
      env.DATAFEST_ADMIN_TOKEN ||
      env.DATAFEST_WEBSITE_ID ||
      env.DATAFEST_ENCRYPTION_KEYS,
  );
  const apiKeySource = env.DATAFEST_API_KEY
    ? "DATAFEST_API_KEY"
    : env.DATAFEST_ADMIN_TOKEN
      ? "DATAFEST_ADMIN_TOKEN"
      : env.DATAFEST_TOKEN
        ? "DATAFEST_TOKEN"
        : null;
  const websiteIdSource = env.DATAFEST_WEBSITE_ID ? "DATAFEST_WEBSITE_ID" : null;

  const invalidScopes = detected.scopesFound.filter((s) => !isCanonicalTokenScope(s));
  const validConfigMode =
    !projectCfg?.mode ||
    projectCfg.mode === "standalone" ||
    projectCfg.mode === "embedded-drizzle" ||
    projectCfg.mode === "embedded-convex";
  const invalidScriptTags = detected.scriptTags.filter(
    (tag) =>
      !tag.src.startsWith("/js/") &&
      !tag.src.startsWith("/api/datafest/js/") &&
      !tag.src.startsWith("https://") &&
      !tag.src.startsWith("http://"),
  );
  const trackerConfigOk =
    invalidScopes.length === 0 && validConfigMode && invalidScriptTags.length === 0;

  const checks: VerifyCheckItem[] = [];
  checks.push({
    name: "env_encryption_keys",
    ok: hasEncryptionKeys,
    detail: hasEncryptionKeys
      ? `Parsed ${encryptionKeyCount} 32-byte key(s) from DATAFEST_ENCRYPTION_KEYS`
      : "Missing or invalid DATAFEST_ENCRYPTION_KEYS",
  });
  checks.push({
    name: "env_session_secret",
    ok: hasSessionSecret,
    detail: hasSessionSecret
      ? "DATAFEST_SESSION_SECRET configured"
      : "DATAFEST_SESSION_SECRET missing or < 16 chars",
  });
  checks.push({
    name: "tracker_config_clean",
    ok: trackerConfigOk,
    detail: trackerConfigOk
      ? `DataFest config, ${CANONICAL_TOKEN_SCOPES.length} canonical scopes, and ${detected.scriptTags.length} script ref(s) valid`
      : [
          invalidScopes.length > 0 ? `Invalid scopes: ${invalidScopes.join(", ")}` : "",
          !validConfigMode ? `Invalid datafest.config.json mode: ${String(projectCfg?.mode)}` : "",
          invalidScriptTags.length > 0 ? `Invalid script tags: ${invalidScriptTags.length}` : "",
        ]
          .filter(Boolean)
          .join("; "),
  });

  let localServer: Awaited<ReturnType<typeof startStandaloneServer>> | null = null;
  let baseUrl = opts.url ? opts.url.replace(/\/+$/, "") : "";
  let token =
    opts.token ??
    env.DATAFEST_ADMIN_TOKEN?.trim() ??
    env.DATAFEST_TOKEN?.trim();
  let websiteId =
    opts.websiteId ??
    env.DATAFEST_WEBSITE_ID?.trim() ??
    projectCfg?.websiteId ??
    "";
  let webhookSecret = opts.webhookSecret;

  let createdSiteId: string | null = null;
  let createdTokenId: string | null = null;
  let createdGenericIntegration = false;
  let verifyVisitorId: string | null = null;
  let createdPayId: string | null = null;

  try {
    if (!baseUrl) {
      localServer = await startStandaloneServer({
        dir: projectDir,
        port: 0,
        hostname: "127.0.0.1",
        noUi: true,
        offlineFx: true,
        db: opts.db,
        sqlitePath: opts.sqlitePath,
        databaseUrl: opts.databaseUrl,
        tablePrefix: opts.tablePrefix,
      });
      baseUrl = localServer.url;
      const runtime = localServer.runtime;

      let site = websiteId ? await runtime.store.getWebsiteById(websiteId) : null;
      if (!site && env.DATAFEST_DOMAIN) {
        site = await runtime.store.getWebsiteByDomain(env.DATAFEST_DOMAIN.trim().toLowerCase());
      }
      if (!site) {
        for (const fallbackOwner of ["verify_owner", "setup_owner", "seed_owner", "demo_owner"]) {
          const list = await runtime.store.listWebsitesForUser(fallbackOwner);
          if (list[0]) {
            site = list[0];
            break;
          }
        }
      }
      if (!site) {
        site = await runtime.store.createWebsite({
          websiteId: websiteId || undefined,
          ownerUserId: "verify_owner",
          domain: env.DATAFEST_DOMAIN ?? projectCfg?.domain ?? "verify.example.test",
          timezone: env.DATAFEST_DEFAULT_TIMEZONE ?? projectCfg?.timezone ?? DEFAULT_TIMEZONE,
          currency: env.DATAFEST_DEFAULT_CURRENCY ?? projectCfg?.currency ?? DEFAULT_CURRENCY,
        });
        createdSiteId = site.websiteId;
      }
      websiteId = site.websiteId;

      if (!opts.token) {
        const rawTok = `dfst_t_${randomUuid().replace(/-/g, "")}`;
        const createdTok = await runtime.store.createApiToken({
          ownerUserId: site.ownerUserId,
          createdByUserId: site.ownerUserId,
          scope: "account",
          websiteIds: [site.websiteId],
          permissions: [
            "analytics:read",
            "visitors:read",
            "visitors:details",
            "goals:write",
            "identify:write",
            "payments:write",
            "websites:read",
          ],
          name: "Verify Probe Token",
          keyPrefix: "dfst_t_",
          displayKey: "dfst_t_verify",
          digest: await sha256Hex(rawTok),
        });
        createdTokenId = createdTok.id;
        token = rawTok;
      }
    }

    if (!websiteId) {
      throw createHttpError("websiteId is required for live verification.", 400, "missing_website_id");
    }

    const healthRes = await fetch(resolveVerifyUrl(baseUrl, "/api/health"));
    const healthOk = healthRes.ok;
    checks.push({
      name: "health_endpoint",
      ok: healthOk,
      detail: `GET /api/health -> ${healthRes.status}`,
    });

    const scriptRes = await fetch(resolveVerifyUrl(baseUrl, "/js/script.js"));
    const scriptText = await scriptRes.text();
    const scriptOk = scriptRes.ok && scriptText.includes("datafest_visitor_id");
    checks.push({
      name: "tracker_script",
      ok: scriptOk,
      detail: `GET /js/script.js -> ${scriptRes.status} (${scriptText.length} bytes, datafest_visitor_id=${scriptText.includes("datafest_visitor_id")})`,
    });

    verifyVisitorId = randomUuid();
    const verifySessionId = randomUuid();
    const pvRes = await fetch(resolveVerifyUrl(baseUrl, "/api/events"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        websiteId,
        events: [
          {
            eventId: `verify_pv_${randomUuid()}`,
            kind: "pageview",
            visitorId: verifyVisitorId,
            sessionId: verifySessionId,
            path: "/?__df_verify=1",
            hostname: env.DATAFEST_DOMAIN ?? projectCfg?.domain ?? "verify.example.test",
            occurredAt: Date.now(),
          },
        ],
      }),
    });
    const pvJson = (await pvRes.json().catch(() => ({}))) as { accepted?: number };
    checks.push({
      name: "synthetic_pageview",
      ok: pvRes.ok && (pvJson.accepted ?? 0) >= 1,
      detail: `POST /api/events -> ${pvRes.status} (accepted=${pvJson.accepted ?? 0})`,
    });

    if (token) {
      const authHeaders = {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      };

      const goalRes = await fetch(
        `${resolveVerifyUrl(baseUrl, "/api/v1/goals")}?websiteId=${encodeURIComponent(websiteId)}`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            datafest_visitor_id: verifyVisitorId,
            name: "datafest_verify_goal",
            metadata: { source: "cli_verify" },
          }),
        },
      );
      checks.push({
        name: "custom_goal",
        ok: goalRes.ok,
        detail: `POST /api/v1/goals -> ${goalRes.status}`,
      });

      const idRes = await fetch(
        `${resolveVerifyUrl(baseUrl, "/api/v1/identify")}?websiteId=${encodeURIComponent(websiteId)}`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            user_id: `verify_user_${verifyVisitorId.slice(0, 8)}`,
            datafest_visitor_id: verifyVisitorId,
            name: "Verify Probe",
            plan: "pro",
          }),
        },
      );
      checks.push({
        name: "visitor_identify",
        ok: idRes.ok,
        detail: `POST /api/v1/identify -> ${idRes.status}`,
      });

      let webhookProvisionError: string | null = null;
      if (!webhookSecret) {
        if (localServer) {
          const existingGeneric = await localServer.runtime.store.getIntegrationConnection(websiteId, "generic");
          if (!existingGeneric) {
            webhookSecret = `whsec_verify_${randomUuid().replace(/-/g, "")}`;
            const ring = parseEncryptionKeyRing(
              env.DATAFEST_ENCRYPTION_KEYS ?? localServer.runtime.env.DATAFEST_ENCRYPTION_KEYS,
            );
            const encrypted = await encryptSecretWithAad(
              webhookSecret,
              integrationAad(websiteId, "generic"),
              ring,
            );
            await localServer.runtime.store.upsertIntegrationConnection({
              websiteId,
              provider: "generic",
              category: "payment",
              connected: true,
              credentialsEncryptedJson: encrypted,
              webhookSecretEncrypted: encrypted,
            });
            createdGenericIntegration = true;
          } else if (existingGeneric.webhookSecretEncrypted) {
            const ring = parseEncryptionKeyRing(
              env.DATAFEST_ENCRYPTION_KEYS ?? localServer.runtime.env.DATAFEST_ENCRYPTION_KEYS,
            );
            webhookSecret = await decryptSecretWithAad(
              existingGeneric.webhookSecretEncrypted,
              integrationAad(websiteId, "generic"),
              ring,
            );
          }
        } else {
          const intListRes = await fetch(
            resolveVerifyUrl(baseUrl, `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/integrations`),
            { headers: { authorization: `Bearer ${token}` } },
          ).catch(() => null);
          const intListJson = intListRes
            ? ((await intListRes.json().catch(() => ({}))) as {
                data?: Array<{ provider?: string; connected?: boolean }>;
              })
            : null;
          const hasGeneric =
            Boolean(intListRes?.ok) &&
            Array.isArray(intListJson?.data) &&
            intListJson.data.some((c) => c.provider === "generic" && c.connected);

          if (intListRes?.ok && !hasGeneric) {
            const candidateSecret = `whsec_verify_${randomUuid().replace(/-/g, "")}`;
            const intPostRes = await fetch(
              resolveVerifyUrl(
                baseUrl,
                `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/integrations/generic`,
              ),
              {
                method: "POST",
                headers: authHeaders,
                body: JSON.stringify({ webhookSecret: candidateSecret }),
              },
            ).catch(() => null);
            if (intPostRes?.ok) {
              webhookSecret = candidateSecret;
              createdGenericIntegration = true;
            } else {
              webhookProvisionError = `Failed to configure temporary generic webhook integration (status=${intPostRes?.status ?? "network_error"})`;
            }
          } else if (hasGeneric && hasEncryptionKeys) {
            const hasLocalDb = Boolean(
              env.DATABASE_URL ||
                opts.databaseUrl ||
                opts.sqlitePath ||
                env.DATAFEST_SQLITE_PATH ||
                existsSync(resolveCliSqlitePath(projectDir, "datafest.db")),
            );
            if (hasLocalDb) {
              try {
                const opened = await openCliStore({
                  dir: projectDir,
                  db: opts.db,
                  sqlitePath: opts.sqlitePath,
                  databaseUrl: opts.databaseUrl,
                  tablePrefix: opts.tablePrefix,
                });
                try {
                  const existingGeneric = await opened.store.getIntegrationConnection(websiteId, "generic");
                  if (existingGeneric?.webhookSecretEncrypted) {
                    const ring = parseEncryptionKeyRing(env.DATAFEST_ENCRYPTION_KEYS);
                    webhookSecret = await decryptSecretWithAad(
                      existingGeneric.webhookSecretEncrypted,
                      integrationAad(websiteId, "generic"),
                      ring,
                    );
                  }
                } finally {
                  await opened.dialect.close();
                }
              } catch {
              }
            }
            if (!webhookSecret) {
              webhookProvisionError = "Generic webhook already connected; pass --webhook-secret to verify replay";
            }
          } else {
            webhookProvisionError = `Unable to inspect generic webhook integration (status=${intListRes?.status ?? "network_error"})`;
          }
        }
      }

      if (webhookSecret) {
        createdPayId = `verify_pay_${randomUuid().slice(0, 8)}`;
        const payBody = JSON.stringify({
          kind: "capture",
          paymentId: createdPayId,
          amountMinor: 4900,
          currency: env.DATAFEST_DEFAULT_CURRENCY ?? projectCfg?.currency ?? DEFAULT_CURRENCY,
          visitorId: verifyVisitorId,
          occurredAt: Date.now(),
        });
        const tsSec = Math.floor(Date.now() / 1000);
        const sig = await hmacSha256Hex(webhookSecret, `${tsSec}.${payBody}`);
        const whUrl = `${resolveVerifyUrl(baseUrl, "/api/webhooks/payments/generic")}?websiteId=${encodeURIComponent(websiteId)}`;
        const wh1 = await fetch(whUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-datafest-signature": `t=${tsSec},v1=${sig}`,
          },
          body: payBody,
        });
        const wh1Json = (await wh1.json().catch(() => ({}))) as { processed?: number };
        const wh2 = await fetch(whUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-datafest-signature": `t=${tsSec},v1=${sig}`,
          },
          body: payBody,
        });
        const wh2Json = (await wh2.json().catch(() => ({}))) as { processed?: number };
        checks.push({
          name: "payment_webhook_idempotency",
          ok: wh1.ok && wh2.ok && (wh1Json.processed ?? 0) >= 1 && (wh2Json.processed ?? 0) >= 1,
          detail: `POST /api/webhooks/payments/generic -> ${wh1.status} (processed=${wh1Json.processed ?? 0}) / replay ${wh2.status} (processed=${wh2Json.processed ?? 0})`,
        });
      } else {
        checks.push({
          name: "payment_webhook_idempotency",
          ok: false,
          detail: webhookProvisionError ?? "Generic webhook secret unavailable; pass --webhook-secret",
        });
      }

      const ovRes = await fetch(
        `${resolveVerifyUrl(baseUrl, "/api/v1/analytics/overview")}?websiteId=${encodeURIComponent(websiteId)}`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      const ovJson = (await ovRes.json().catch(() => ({}))) as {
        data?: { visitors?: number; pageviews?: number };
      };
      checks.push({
        name: "analytics_overview",
        ok: ovRes.ok && (ovJson.data?.visitors ?? 0) >= 1 && (ovJson.data?.pageviews ?? 0) >= 1,
        detail: `GET /api/v1/analytics/overview -> ${ovRes.status} (visitors=${ovJson.data?.visitors ?? 0}, pageviews=${ovJson.data?.pageviews ?? 0})`,
      });

      const visRes = await fetch(
        `${resolveVerifyUrl(baseUrl, "/api/v1/visitors")}?websiteId=${encodeURIComponent(websiteId)}`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      const visJson = (await visRes.json().catch(() => ({}))) as {
        data?: Array<{ visitorId?: string }>;
      };
      const foundVis = Array.isArray(visJson.data)
        ? visJson.data.some((v) => v.visitorId === verifyVisitorId)
        : false;
      checks.push({
        name: "visitors_readback",
        ok: visRes.ok && foundVis,
        detail: `GET /api/v1/visitors -> ${visRes.status} (verifyVisitorFound=${foundVis})`,
      });

      const mcpListRes = await fetch(resolveVerifyUrl(baseUrl, "/api/mcp"), {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
        }),
      });
      const mcpListJson = (await mcpListRes.json().catch(() => ({}))) as {
        result?: { tools?: Array<{ name?: string }> };
      };
      const listedTools = Array.isArray(mcpListJson.result?.tools) ? mcpListJson.result.tools : [];
      const hasOverviewTool = listedTools.some((t) => t.name === "datafest_analytics_overview");

      const mcpRes = await fetch(resolveVerifyUrl(baseUrl, "/api/mcp"), {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "datafest_analytics_overview",
            arguments: { websiteId },
          },
        }),
      });
      const mcpJson = (await mcpRes.json().catch(() => ({}))) as {
        result?: { isError?: boolean };
      };
      checks.push({
        name: "mcp_tool_parity",
        ok:
          mcpListRes.ok &&
          listedTools.length >= 67 &&
          hasOverviewTool &&
          mcpRes.ok &&
          mcpJson.result !== undefined &&
          mcpJson.result.isError !== true,
        detail: `POST /api/mcp -> list=${mcpListRes.status} (tools=${listedTools.length}, overview=${hasOverviewTool}), call=${mcpRes.status}`,
      });
    } else {
      for (const missingCheck of [
        "custom_goal",
        "visitor_identify",
        "payment_webhook_idempotency",
        "analytics_overview",
        "visitors_readback",
        "mcp_tool_parity",
      ]) {
        checks.push({
          name: missingCheck,
          ok: false,
          detail: "Missing bearer token (pass --token or set DATAFEST_ADMIN_TOKEN)",
        });
      }
    }
  } finally {
    if (!opts.keepVerifyData) {
      const tokenDigest = token ? await sha256Hex(token).catch(() => undefined) : undefined;
      if (localServer) {
        try {
          if (websiteId && verifyVisitorId) {
            await localServer.runtime.cleanupVerifyProbe({
              websiteId,
              visitorId: verifyVisitorId,
              tokenId: createdTokenId ?? undefined,
              tokenDigest,
            });
            if (!createdSiteId) {
              await localServer.runtime.store.invalidateSiteRollups(websiteId, { nativeOnly: true });
            }
          } else if (createdTokenId || tokenDigest) {
            await localServer.runtime.cleanupVerifyProbe({
              websiteId: websiteId || "",
              visitorId: "",
              tokenId: createdTokenId ?? undefined,
              tokenDigest,
            });
          }
          if (createdGenericIntegration && websiteId) {
            await localServer.runtime.store.deleteIntegrationConnection(websiteId, "generic");
          }
          if (createdSiteId) {
            await localServer.runtime.store.deleteWebsite(createdSiteId);
          }
        } catch {
        }
      } else {
        if (token && websiteId && verifyVisitorId) {
          await fetch(
            `${resolveVerifyUrl(baseUrl, "/api/v1/goals")}?websiteId=${encodeURIComponent(websiteId)}&datafest_visitor_id=${encodeURIComponent(verifyVisitorId)}`,
            {
              method: "DELETE",
              headers: { authorization: `Bearer ${token}` },
            },
          ).catch(() => {});
          if (createdPayId) {
            await fetch(
              `${resolveVerifyUrl(baseUrl, "/api/v1/payments")}?websiteId=${encodeURIComponent(websiteId)}&transaction_id=${encodeURIComponent(createdPayId)}`,
              {
                method: "DELETE",
                headers: { authorization: `Bearer ${token}` },
              },
            ).catch(() => {});
          }
          if (createdGenericIntegration) {
            await fetch(
              resolveVerifyUrl(
                baseUrl,
                `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/integrations/generic`,
              ),
              {
                method: "DELETE",
                headers: { authorization: `Bearer ${token}` },
              },
            ).catch(() => {});
          }
        }
        const canOpenLocalDb = Boolean(
          env.DATABASE_URL ||
            opts.databaseUrl ||
            opts.sqlitePath ||
            env.DATAFEST_SQLITE_PATH ||
            existsSync(resolveCliSqlitePath(projectDir, "datafest.db")),
        );
        if (websiteId && verifyVisitorId && canOpenLocalDb) {
          try {
            const opened = await openCliStore({
              dir: projectDir,
              db: opts.db,
              sqlitePath: opts.sqlitePath,
              databaseUrl: opts.databaseUrl,
              tablePrefix: opts.tablePrefix,
            });
            try {
              await opened.cleanupVerifyProbe({
                websiteId,
                visitorId: verifyVisitorId,
                tokenDigest,
              });
              await opened.store.invalidateSiteRollups(websiteId, { nativeOnly: true });
            } finally {
              await opened.dialect.close();
            }
          } catch {
          }
        }
      }
    }
    if (localServer) {
      await localServer.stop();
    }
  }

  return {
    ok: checks.every((c) => c.ok),
    dir: projectDir,
    baseUrl,
    websiteId,
    cleanedUp: !opts.keepVerifyData,
    envStatus: {
      hasEncryptionKeys,
      encryptionKeyCount,
      hasSessionSecret,
      hasDatafestKeys,
      apiKeySource,
      websiteIdSource,
    },
    checks,
  };
}
