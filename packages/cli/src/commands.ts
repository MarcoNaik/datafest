import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { hashScryptPassword } from "@datafest/adapter-sql";
import {
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  calendarRange,
  formatDateInZone,
  isValidCurrencyCode,
  isValidTimeZone,
  majorToMinor,
  parseBound,
  type TokenScope,
} from "@datafest/core";
import { seedSyntheticWorkspace, sha256Hex } from "@datafest/engine";
import {
  clearCliConfigToken,
  generateCookielessSalt,
  generateEncryptionKeysEnvValue,
  generateSessionSecret,
  getBooleanFlag,
  getMultiStringFlag,
  getStringFlag,
  loadCliConfig,
  loadProjectDataFestConfig,
  loadProjectEnv,
  maskSecret,
  parseCliArgs,
  resolveCliSettings,
  saveCliConfig,
  toCsvString,
  upsertEnvFile,
  type ParsedCliArgs,
} from "./config";
import {
  buildConvexCronsTemplate,
  buildConvexDatafestNodeTemplate,
  buildConvexDatafestTemplate,
  buildConvexHttpTemplate,
  buildConvexSchemaTemplate,
  buildDrizzleRuntimeTemplate,
  buildDrizzleSchemaTemplate,
  detectDataFestProject,
  runImportCommand,
  runMintToken,
  runSetupCommand,
  runSetupRollback,
  runVerifyCommand,
  type ImportCommandOptions,
  type MintTokenOptions,
} from "./setup";
import { openCliStore, startMcpHttpServer, startStandaloneServer } from "./server";

export type CliIo = {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  readStdin?: () => Promise<string>;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
};

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  env: process.env,
};

function printOutput(io: CliIo, jsonMode: boolean, payload: unknown, textLines: string[]): void {
  if (jsonMode) {
    io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    io.stdout(`${textLines.join("\n")}\n`);
  }
}

async function readStdinText(io: CliIo): Promise<string> {
  if (io.readStdin) {
    return io.readStdin();
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseBoolOption(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const low = raw.trim().toLowerCase();
  if (low === "true" || low === "1" || low === "yes" || low === "on") return true;
  if (low === "false" || low === "0" || low === "no" || low === "off") return false;
  throw new Error(`Invalid boolean value "${raw}".`);
}

function parseParsedBooleanFlag(parsed: ParsedCliArgs, name: string): boolean | undefined {
  if (!parsed.flags.has(name)) return undefined;
  const raw = parsed.flags.get(name);
  return typeof raw === "boolean" ? raw : parseBoolOption(raw);
}

function buildDrizzleInitConfig(schemaRelPath: string): string {
  return [
    `import { defineConfig } from "drizzle-kit";`,
    ``,
    `export default defineConfig({`,
    `  schema: "${schemaRelPath}",`,
    `  out: "./drizzle",`,
    `  dialect: "postgresql",`,
    `  dbCredentials: {`,
    `    url: process.env.DATABASE_URL ?? "",`,
    `  },`,
    `});`,
    ``,
  ].join("\n");
}

export type InitResult = {
  dir: string;
  mode: "standalone" | "drizzle" | "convex";
  db: "sqlite" | "libsql" | "postgres";
  domain: string;
  timezone: string;
  currency: string;
  files: string[];
  encryptionKeyKid: string;
};

export async function runInitCommand(
  parsed: ParsedCliArgs,
  io: CliIo = defaultIo,
): Promise<InitResult> {
  const projectDir = path.resolve(getStringFlag(parsed, "dir") ?? process.cwd());
  const nonInteractive =
    getBooleanFlag(parsed, "non-interactive", "yes", "y", "json") ||
    !process.stdin.isTTY ||
    parsed.flags.has("mode") ||
    parsed.flags.has("domain");

  let modeRaw = getStringFlag(parsed, "mode");
  let dbRaw = getStringFlag(parsed, "db");
  let domain = getStringFlag(parsed, "domain");
  let timezone = getStringFlag(parsed, "timezone");
  let currency = getStringFlag(parsed, "currency");

  if (!nonInteractive) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!modeRaw) {
        const ans = await rl.question("Deployment mode (standalone/drizzle/convex) [standalone]: ");
        modeRaw = ans.trim() || "standalone";
      }
      if (!dbRaw && modeRaw === "standalone") {
        const ans = await rl.question("Database engine (sqlite/libsql/postgres) [sqlite]: ");
        dbRaw = ans.trim() || "sqlite";
      }
      if (!domain) {
        const ans = await rl.question("Primary website domain [localhost]: ");
        domain = ans.trim() || "localhost";
      }
      if (!timezone) {
        const ans = await rl.question(`Default timezone [${DEFAULT_TIMEZONE}]: `);
        timezone = ans.trim() || DEFAULT_TIMEZONE;
      }
      if (!currency) {
        const ans = await rl.question(`Default currency [${DEFAULT_CURRENCY}]: `);
        currency = ans.trim() || DEFAULT_CURRENCY;
      }
    } finally {
      rl.close();
    }
  }

  const modeNorm = (modeRaw ?? "standalone").trim().toLowerCase();
  if (modeNorm !== "standalone" && modeNorm !== "drizzle" && modeNorm !== "convex") {
    throw new Error(`Invalid --mode "${modeRaw}". Expected standalone, drizzle, or convex.`);
  }
  const mode = modeNorm;

  const dbNorm = (dbRaw ?? (mode === "drizzle" ? "postgres" : "sqlite")).trim().toLowerCase();
  if (dbNorm !== "sqlite" && dbNorm !== "libsql" && dbNorm !== "postgres") {
    throw new Error(`Invalid --db "${dbRaw}". Expected sqlite, libsql, or postgres.`);
  }
  if (mode === "drizzle" && dbNorm !== "postgres") {
    throw new Error(`Drizzle mode requires --db postgres (got "${dbNorm}").`);
  }
  const db = dbNorm;

  const cleanDomain = (domain ?? "localhost").trim().toLowerCase();
  const cleanTz = (timezone ?? DEFAULT_TIMEZONE).trim();
  if (!isValidTimeZone(cleanTz)) {
    throw new Error(`Invalid timezone "${cleanTz}".`);
  }
  const cleanCur = (currency ?? DEFAULT_CURRENCY).trim().toUpperCase();
  if (!isValidCurrencyCode(cleanCur)) {
    throw new Error(`Invalid currency "${cleanCur}".`);
  }

  const force = getBooleanFlag(parsed, "force");
  const existingEnv = loadProjectEnv(projectDir, io.env ?? {});
  const encKeys =
    !force && existingEnv.DATAFEST_ENCRYPTION_KEYS?.trim()
      ? existingEnv.DATAFEST_ENCRYPTION_KEYS.trim()
      : generateEncryptionKeysEnvValue("v1");
  const sessionSecret =
    !force && existingEnv.DATAFEST_SESSION_SECRET?.trim()
      ? existingEnv.DATAFEST_SESSION_SECRET.trim()
      : generateSessionSecret();
  const cookielessSalt =
    !force && existingEnv.DATAFEST_COOKIELESS_SALT?.trim()
      ? existingEnv.DATAFEST_COOKIELESS_SALT.trim()
      : generateCookielessSalt();

  const envEntries: Record<string, string> = {
    DATAFEST_STORAGE_MODE: mode === "standalone" ? db : mode,
    DATAFEST_ENCRYPTION_KEYS: encKeys,
    DATAFEST_SESSION_SECRET: sessionSecret,
    DATAFEST_COOKIELESS_SALT: cookielessSalt,
    DATAFEST_PUBLIC_URL: existingEnv.DATAFEST_PUBLIC_URL?.trim() || "http://localhost:3000",
    DATAFEST_DEFAULT_TIMEZONE: cleanTz,
    DATAFEST_DEFAULT_CURRENCY: cleanCur,
    DATAFEST_DOMAIN: cleanDomain,
  };
  if (db === "sqlite" && mode === "standalone") {
    envEntries.DATAFEST_SQLITE_PATH =
      getStringFlag(parsed, "sqlite-path") ??
      (existingEnv.DATAFEST_SQLITE_PATH?.trim() || "./datafest.db");
  } else if (db === "libsql" && mode === "standalone") {
    const rawSqlitePath = existingEnv.DATAFEST_SQLITE_PATH?.trim();
    const libsqlUrl =
      getStringFlag(parsed, "libsql-url", "sqlite-path") ??
      (existingEnv.LIBSQL_URL?.trim() ||
        existingEnv.TURSO_DATABASE_URL?.trim() ||
        (rawSqlitePath && (rawSqlitePath.startsWith("libsql://") || rawSqlitePath.startsWith("https://"))
          ? rawSqlitePath
          : undefined)) ??
      "libsql://your-db.turso.io";
    envEntries.LIBSQL_URL = libsqlUrl;
    const libsqlToken =
      getStringFlag(parsed, "libsql-auth-token") ??
      (existingEnv.LIBSQL_AUTH_TOKEN?.trim() ||
        existingEnv.TURSO_AUTH_TOKEN?.trim() ||
        existingEnv.DATAFEST_LIBSQL_AUTH_TOKEN?.trim());
    if (libsqlToken) {
      envEntries.LIBSQL_AUTH_TOKEN = libsqlToken;
    }
  } else if (db === "postgres") {
    envEntries.DATABASE_URL =
      getStringFlag(parsed, "database-url") ??
      (existingEnv.DATABASE_URL?.trim() || "postgresql://postgres:postgres@localhost:5432/datafest");
  }

  const explicitFestApiKey = existingEnv.DATAFEST_API_KEY?.trim();
  if (explicitFestApiKey && !explicitFestApiKey.startsWith("dft_")) {
    envEntries.DATAFEST_API_KEY = explicitFestApiKey;
  }
  const inheritedApiBase = existingEnv.DATAFEST_API_BASE?.trim();
  if (inheritedApiBase) {
    envEntries.DATAFEST_API_BASE = inheritedApiBase;
  }
  const inheritedSiteId = existingEnv.DATAFEST_WEBSITE_ID?.trim();
  if (inheritedSiteId) {
    envEntries.DATAFEST_WEBSITE_ID = inheritedSiteId;
  }

  mkdirSync(projectDir, { recursive: true });
  const files: string[] = [];

  upsertEnvFile(path.join(projectDir, ".env"), envEntries, { overwriteExisting: force });
  files.push(".env");
  upsertEnvFile(path.join(projectDir, ".env.local"), envEntries, { overwriteExisting: force });
  files.push(".env.local");

  if (mode === "standalone") {
    const configPath = path.join(projectDir, "datafest.config.json");
    if (!existsSync(configPath) || force) {
      writeFileSync(
        configPath,
        `${JSON.stringify(
          {
            mode,
            db,
            domain: cleanDomain,
            timezone: cleanTz,
            currency: cleanCur,
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      files.push("datafest.config.json");
    }
  } else if (mode === "drizzle") {
    const tablePrefix = getStringFlag(parsed, "table-prefix") ?? "df_";
    const schemaPath = path.join(projectDir, "src", "db", "schema.ts");
    const drizzleConfigPath = path.join(projectDir, "drizzle.config.ts");
    const libPath = path.join(projectDir, "src", "lib", "datafest.ts");

    if (!existsSync(schemaPath) || force) {
      mkdirSync(path.dirname(schemaPath), { recursive: true });
      writeFileSync(schemaPath, buildDrizzleSchemaTemplate(tablePrefix), "utf8");
      files.push("src/db/schema.ts");
    }
    if (!existsSync(drizzleConfigPath) || force) {
      writeFileSync(drizzleConfigPath, buildDrizzleInitConfig("./src/db/schema.ts"), "utf8");
      files.push("drizzle.config.ts");
    }
    if (!existsSync(libPath) || force) {
      mkdirSync(path.dirname(libPath), { recursive: true });
      writeFileSync(libPath, buildDrizzleRuntimeTemplate("../db/schema", { tablePrefix }), "utf8");
      files.push("src/lib/datafest.ts");
    }
  } else if (mode === "convex") {
    const convexDir = path.join(projectDir, "convex");
    mkdirSync(convexDir, { recursive: true });
    let includeMcp = false;
    const pkgPath = path.join(projectDir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
        };
        includeMcp = Boolean(
          pkg.dependencies?.["@datafest/mcp"] || pkg.devDependencies?.["@datafest/mcp"],
        );
      } catch {
        includeMcp = false;
      }
    }
    const convexTemplates: Array<[string, string]> = [
      ["schema.ts", buildConvexSchemaTemplate()],
      ["datafest.ts", buildConvexDatafestTemplate()],
      ["datafestNode.ts", buildConvexDatafestNodeTemplate()],
      ["http.ts", buildConvexHttpTemplate({ includeMcp })],
      ["crons.ts", buildConvexCronsTemplate()],
    ];
    for (const [fileName, content] of convexTemplates) {
      const target = path.join(convexDir, fileName);
      if (!existsSync(target) || force) {
        writeFileSync(target, content, "utf8");
        files.push(`convex/${fileName}`);
      }
    }
  }

  return {
    dir: projectDir,
    mode,
    db,
    domain: cleanDomain,
    timezone: cleanTz,
    currency: cleanCur,
    files,
    encryptionKeyKid: encKeys.split("=")[0] ?? "v1",
  };
}

export async function runSeedCommand(
  parsed: ParsedCliArgs,
  io: CliIo = defaultIo,
) {
  const projectDir = path.resolve(getStringFlag(parsed, "dir") ?? process.cwd());
  const days = Number.parseInt(getStringFlag(parsed, "days") ?? "90", 10);
  const visitors = Number.parseInt(getStringFlag(parsed, "visitors") ?? "1200", 10);
  const domain = (getStringFlag(parsed, "domain") ?? "demo.datafest.example.test").toLowerCase();
  const timezone = getStringFlag(parsed, "timezone") ?? DEFAULT_TIMEZONE;
  const currency = (getStringFlag(parsed, "currency") ?? DEFAULT_CURRENCY).toUpperCase();
  const websiteId = getStringFlag(parsed, "website-id");
  const seed = getStringFlag(parsed, "seed");
  const withDemoAccounts = getBooleanFlag(parsed, "with-demo-accounts", "demo");

  if (!Number.isFinite(days) || days < 1) {
    throw new Error("--days must be a positive integer.");
  }
  if (!Number.isFinite(visitors) || visitors < 1) {
    throw new Error("--visitors must be a positive integer.");
  }
  if (!isValidTimeZone(timezone)) {
    throw new Error(`Invalid timezone "${timezone}".`);
  }
  if (!isValidCurrencyCode(currency)) {
    throw new Error(`Invalid currency "${currency}".`);
  }

  const opened = await openCliStore({
    dir: projectDir,
    db: getStringFlag(parsed, "db") as "sqlite" | "libsql" | "postgres" | undefined,
    sqlitePath: getStringFlag(parsed, "sqlite-path"),
    databaseUrl: getStringFlag(parsed, "database-url"),
    tablePrefix: getStringFlag(parsed, "table-prefix"),
    env: io.env,
  });

  try {
    let ownerUserId = "seed_owner";
    let demoOwnerEmail: string | null = null;
    if (withDemoAccounts) {
      demoOwnerEmail = (getStringFlag(parsed, "owner-email") ?? "demo@datafest.example.test").toLowerCase();
      const existingUser = await opened.authUsers.getAuthUserByEmail(demoOwnerEmail);
      if (existingUser) {
        ownerUserId = existingUser.id;
      } else {
        const passwordHash = await hashScryptPassword("demo-password-1234");
        const createdUser = await opened.authUsers.upsertAuthUser({
          email: demoOwnerEmail,
          name: "Demo Operator",
          passwordHash,
        });
        ownerUserId = createdUser.id;
      }
    }

    const existingWebsite = websiteId
      ? await opened.store.getWebsiteById(websiteId)
      : await opened.store.getWebsiteByDomain(domain);

    const seeded = await seedSyntheticWorkspace(opened.store, {
      website: existingWebsite ?? undefined,
      websiteId,
      ownerUserId,
      domain,
      timezone,
      currency,
      visitorCount: visitors,
      days,
      seed,
    });

    if (withDemoAccounts && existsSync(path.join(projectDir, ".env"))) {
      upsertEnvFile(path.join(projectDir, ".env"), { DATAFEST_DEMO_MODE: "true" }, { overwriteExisting: true });
    }

    return {
      seeded: true,
      withDemoAccounts,
      demoOwnerEmail,
      ...seeded,
    };
  } finally {
    await opened.dialect.close();
  }
}

async function apiRequest(
  opts: {
    apiBase: string;
    token?: string;
    method?: string;
    path: string;
    query?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    fetchFn?: typeof fetch;
  },
): Promise<{ status: number; data: unknown }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const url = new URL(`${opts.apiBase}${opts.path.startsWith("/") ? opts.path : `/${opts.path}`}`);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined && v !== "") {
        url.searchParams.set(k, String(v));
      }
    }
  }
  const headers: Record<string, string> = {
    accept: "application/json",
  };
  if (opts.token) {
    headers.authorization = `Bearer ${opts.token}`;
  }
  let bodyStr: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    bodyStr = JSON.stringify(opts.body);
  }
  const res = await fetchFn(url.toString(), {
    method: opts.method ?? "GET",
    headers,
    body: bodyStr,
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
  }
  if (!res.ok) {
    const rec = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    const msg =
      (typeof rec.error === "string" && rec.error) ||
      (typeof rec.message === "string" && rec.message) ||
      `HTTP ${res.status}`;
    const err = new Error(msg) as Error & { status?: number; payload?: unknown };
    err.status = res.status;
    err.payload = parsed;
    throw err;
  }
  return { status: res.status, data: parsed };
}

export async function runLoginCommand(parsed: ParsedCliArgs, io: CliIo = defaultIo) {
  const env = io.env ?? process.env;
  const settings = resolveCliSettings(
    {
      url: getStringFlag(parsed, "url", "api-base"),
      websiteId: getStringFlag(parsed, "website-id"),
    },
    env,
  );
  let token = getStringFlag(parsed, "token");
  if (!token) {
    if (!process.stdin.isTTY || io.readStdin) {
      token = (await readStdinText(io)).trim();
    } else {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        token = (await rl.question("DataFest API / OAuth token: ")).trim();
      } finally {
        rl.close();
      }
    }
  }
  if (!token) {
    throw new Error("Token is required. Pass --token <token> or pipe via stdin.");
  }

  let verifiedVia: string | null = null;
  if (!getBooleanFlag(parsed, "no-verify")) {
    try {
      await apiRequest({
        apiBase: settings.apiBase,
        token,
        path: "/api/v1/admin/account",
        fetchFn: io.fetchFn,
      });
      verifiedVia = "account";
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 401) {
        throw err;
      }
      if (status === 403 || status === 404) {
        try {
          await apiRequest({
            apiBase: settings.apiBase,
            token,
            path: "/api/v1/analytics/metadata",
            query: settings.websiteId ? { websiteId: settings.websiteId } : undefined,
            fetchFn: io.fetchFn,
          });
          verifiedVia = "metadata";
        } catch (err2) {
          const st2 = (err2 as { status?: number }).status;
          if (st2 === 401) throw err2;
          await apiRequest({
            apiBase: settings.apiBase,
            token,
            path: "/api/v1/admin/websites",
            fetchFn: io.fetchFn,
          });
          verifiedVia = "websites";
        }
      } else {
        throw err;
      }
    }
  }

  const saved = saveCliConfig(
    {
      apiBase: settings.apiBase,
      token,
      ...(settings.websiteId ? { websiteId: settings.websiteId } : {}),
    },
    env,
  );
  return {
    loggedIn: true,
    apiBase: saved.apiBase ?? settings.apiBase,
    tokenPreview: maskSecret(token),
    websiteId: saved.websiteId ?? null,
    verifiedVia,
    configPath: settings.configPath,
  };
}

export async function runWhoamiCommand(parsed: ParsedCliArgs, io: CliIo = defaultIo) {
  const env = io.env ?? process.env;
  const settings = resolveCliSettings(
    {
      url: getStringFlag(parsed, "url", "api-base"),
      token: getStringFlag(parsed, "token"),
      websiteId: getStringFlag(parsed, "website-id"),
    },
    env,
  );
  if (!settings.token) {
    throw new Error("Not logged in. Run `datafest login` or set DATAFEST_TOKEN.");
  }

  try {
    const res = await apiRequest({
      apiBase: settings.apiBase,
      token: settings.token,
      path: "/api/v1/admin/account",
      fetchFn: io.fetchFn,
    });
    const payload = res.data as { data?: Record<string, unknown> };
    return {
      authenticated: true,
      apiBase: settings.apiBase,
      tokenPreview: maskSecret(settings.token),
      account: payload.data ?? payload,
      defaultWebsiteId: settings.websiteId ?? null,
    };
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 403 && status !== 404) throw err;
    const sitesRes = await apiRequest({
      apiBase: settings.apiBase,
      token: settings.token,
      path: "/api/v1/analytics/metadata",
      query: settings.websiteId ? { websiteId: settings.websiteId } : undefined,
      fetchFn: io.fetchFn,
    }).catch(() =>
      apiRequest({
        apiBase: settings.apiBase,
        token: settings.token,
        path: "/api/v1/admin/websites",
        fetchFn: io.fetchFn,
      }),
    );
    return {
      authenticated: true,
      apiBase: settings.apiBase,
      tokenPreview: maskSecret(settings.token),
      scopedData: (sitesRes.data as { data?: unknown }).data ?? sitesRes.data,
      defaultWebsiteId: settings.websiteId ?? null,
    };
  }
}

export function runConfigCommand(parsed: ParsedCliArgs, io: CliIo = defaultIo) {
  const env = io.env ?? process.env;
  const sub = parsed.positionals[1] ?? "show";
  if (sub === "show") {
    const settings = resolveCliSettings({}, env);
    const stored = loadCliConfig(env);
    return {
      configPath: settings.configPath,
      apiBase: settings.apiBase,
      websiteId: settings.websiteId ?? null,
      hasToken: Boolean(settings.token),
      tokenPreview: maskSecret(settings.token),
      stored,
    };
  }
  if (sub === "set-website") {
    const id = parsed.positionals[2] ?? getStringFlag(parsed, "website-id", "id");
    if (!id) {
      throw new Error("Website ID is required: datafest config set-website <websiteId>");
    }
    const saved = saveCliConfig({ websiteId: id }, env);
    return { websiteId: saved.websiteId ?? null };
  }
  if (sub === "clear-website") {
    saveCliConfig({ websiteId: undefined }, env);
    return { websiteId: null };
  }
  if (sub === "set-url") {
    const url = parsed.positionals[2] ?? getStringFlag(parsed, "url");
    if (!url) {
      throw new Error("URL is required: datafest config set-url <url>");
    }
    const saved = saveCliConfig({ apiBase: url.replace(/\/+$/, "") }, env);
    return { apiBase: saved.apiBase ?? null };
  }
  throw new Error(`Unknown config subcommand "${sub}". Use show, set-website, clear-website, or set-url.`);
}

export async function runSitesCommand(parsed: ParsedCliArgs, io: CliIo = defaultIo) {
  const env = io.env ?? process.env;
  const sub = parsed.positionals[1] ?? "list";
  const settings = resolveCliSettings(
    {
      url: getStringFlag(parsed, "url", "api-base"),
      token: getStringFlag(parsed, "token"),
      websiteId: getStringFlag(parsed, "website-id"),
    },
    env,
  );
  if (!settings.token) {
    throw new Error("Missing authentication token. Run `datafest login` or pass --token.");
  }

  if (sub === "list") {
    const res = await apiRequest({
      apiBase: settings.apiBase,
      token: settings.token,
      path: "/api/v1/admin/websites",
      fetchFn: io.fetchFn,
    });
    return res.data;
  }

  if (sub === "create") {
    const domain = getStringFlag(parsed, "domain") ?? parsed.positionals[2];
    if (!domain) {
      throw new Error("--domain is required for `sites create`.");
    }
    const isCookieless = parseParsedBooleanFlag(parsed, "cookieless");
    const isPublicDashboardEnabled = parseParsedBooleanFlag(parsed, "public-dashboard");
    const body: Record<string, unknown> = {
      domain,
      ...(getStringFlag(parsed, "name") ? { name: getStringFlag(parsed, "name") } : {}),
      ...(getStringFlag(parsed, "timezone") ? { timezone: getStringFlag(parsed, "timezone") } : {}),
      ...(getStringFlag(parsed, "currency") ? { currency: getStringFlag(parsed, "currency") } : {}),
      ...(isCookieless !== undefined ? { isCookieless } : {}),
      ...(isPublicDashboardEnabled !== undefined ? { isPublicDashboardEnabled } : {}),
    };
    const res = await apiRequest({
      apiBase: settings.apiBase,
      token: settings.token,
      method: "POST",
      path: "/api/v1/admin/websites",
      body,
      fetchFn: io.fetchFn,
    });
    return res.data;
  }

  if (sub === "update") {
    const siteId =
      getStringFlag(parsed, "website-id") ??
      parsed.positionals[2] ??
      settings.websiteId;
    if (!siteId) {
      throw new Error("Website ID is required (--website-id <id>).");
    }
    const body: Record<string, unknown> = {};
    const domain = getStringFlag(parsed, "domain");
    const name = getStringFlag(parsed, "name");
    const timezone = getStringFlag(parsed, "timezone");
    const currency = getStringFlag(parsed, "currency");
    if (domain) body.domain = domain;
    if (name !== undefined) body.name = name;
    if (timezone) body.timezone = timezone;
    if (currency) body.currency = currency;
    const isCookieless = parseParsedBooleanFlag(parsed, "cookieless");
    const isPublicDashboardEnabled = parseParsedBooleanFlag(parsed, "public-dashboard");
    if (isCookieless !== undefined) body.isCookieless = isCookieless;
    if (isPublicDashboardEnabled !== undefined) {
      body.isPublicDashboardEnabled = isPublicDashboardEnabled;
    }
    const res = await apiRequest({
      apiBase: settings.apiBase,
      token: settings.token,
      method: "PUT",
      path: `/api/v1/admin/websites/${encodeURIComponent(siteId)}`,
      body,
      fetchFn: io.fetchFn,
    });
    return res.data;
  }

  throw new Error(`Unknown sites subcommand "${sub}". Use list, create, or update.`);
}

const ANALYTICS_DIMENSIONS = new Set([
  "pages",
  "referrers",
  "campaigns",
  "countries",
  "regions",
  "cities",
  "devices",
  "browsers",
  "operating-systems",
  "hostnames",
  "goals",
  "exit-clicks",
]);

export async function runQueryCommand(parsed: ParsedCliArgs, io: CliIo = defaultIo) {
  const env = io.env ?? process.env;
  const sub = (parsed.positionals[1] ?? "overview").trim();
  const settings = resolveCliSettings(
    {
      url: getStringFlag(parsed, "url", "api-base"),
      token: getStringFlag(parsed, "token"),
      websiteId: getStringFlag(parsed, "website-id"),
    },
    env,
  );
  if (!settings.token) {
    throw new Error("Missing authentication token. Run `datafest login` or pass --token.");
  }

  const query: Record<string, string | number | boolean | undefined> = {
    websiteId: settings.websiteId,
    period: getStringFlag(parsed, "period"),
    startAt: getStringFlag(parsed, "from", "start-at", "start"),
    endAt: getStringFlag(parsed, "to", "end-at", "end"),
    timezone: getStringFlag(parsed, "timezone"),
    currency: getStringFlag(parsed, "currency"),
    fields: getStringFlag(parsed, "fields"),
    limit: getStringFlag(parsed, "limit"),
    offset: getStringFlag(parsed, "offset"),
  };

  for (const rawFilter of getMultiStringFlag(parsed, "filter")) {
    const eqIdx = rawFilter.indexOf("=");
    if (eqIdx > 0) {
      const k = rawFilter.slice(0, eqIdx).trim();
      const v = rawFilter.slice(eqIdx + 1).trim();
      const paramKey = k.startsWith("filter_") ? k : `filter_${k}`;
      query[paramKey] = v;
    }
  }

  let apiPath = "";
  if (sub === "overview") {
    apiPath = "/api/v1/analytics/overview";
    const comparison = getStringFlag(parsed, "comparison");
    if (comparison) query.comparison = comparison;
  } else if (sub === "timeseries") {
    apiPath = "/api/v1/analytics/timeseries";
    query.interval = getStringFlag(parsed, "interval") ?? "day";
    query.fields =
      query.fields ??
      "visitors,sessions,pageviews,revenue,payments,conversion_rate";
  } else if (sub === "metadata") {
    apiPath = "/api/v1/analytics/metadata";
  } else if (sub === "realtime") {
    apiPath = "/api/v1/analytics/realtime";
    query.minutes = getStringFlag(parsed, "minutes");
  } else if (sub === "realtime-map") {
    apiPath = "/api/v1/analytics/realtime/map";
    query.minutes = getStringFlag(parsed, "minutes");
  } else if (sub === "bot-traffic") {
    apiPath = "/api/v1/analytics/bot-traffic";
    query.interval = getStringFlag(parsed, "interval") ?? "day";
  } else if (sub === "bot-traffic-pages") {
    apiPath = "/api/v1/analytics/bot-traffic/pages";
    query.interval = getStringFlag(parsed, "interval") ?? "day";
  } else if (sub === "goal-properties") {
    apiPath = "/api/v1/analytics/goals/properties";
    query.eventName = getStringFlag(parsed, "event-name") ?? parsed.positionals[2];
    query.propertyName = getStringFlag(parsed, "property-name");
  } else if (sub === "mentions") {
    apiPath = "/api/v1/mentions";
  } else if (sub === "visitors") {
    apiPath = "/api/v1/visitors";
  } else if (sub === "funnels") {
    let funnelId = getStringFlag(parsed, "funnel-id") ?? parsed.positionals[2];
    if (!funnelId) {
      const metaRes = await apiRequest({
        apiBase: settings.apiBase,
        token: settings.token,
        path: "/api/v1/analytics/metadata",
        query: settings.websiteId ? { websiteId: settings.websiteId } : undefined,
        fetchFn: io.fetchFn,
      });
      const meta = (metaRes.data as { data?: { funnels?: Array<{ id: string }> } }).data;
      const list = meta?.funnels ?? [];
      if (list.length === 0) {
        return metaRes.data;
      }
      if (list.length === 1) {
        funnelId = list[0]!.id;
      } else {
        return { status: "success", funnels: list };
      }
    }
    apiPath = `/api/v1/analytics/funnels/${encodeURIComponent(funnelId)}`;
  } else if (ANALYTICS_DIMENSIONS.has(sub)) {
    apiPath = `/api/v1/analytics/${sub}`;
  } else {
    throw new Error(`Unknown query target "${sub}".`);
  }

  const res = await apiRequest({
    apiBase: settings.apiBase,
    token: settings.token,
    path: apiPath,
    query,
    fetchFn: io.fetchFn,
  });
  return res.data;
}

export async function runExportCommand(parsed: ParsedCliArgs, io: CliIo = defaultIo) {
  const env = io.env ?? process.env;
  const settings = resolveCliSettings(
    {
      url: getStringFlag(parsed, "url", "api-base"),
      token: getStringFlag(parsed, "token"),
      websiteId: getStringFlag(parsed, "website-id"),
    },
    env,
  );
  if (!settings.token) {
    throw new Error("Missing authentication token. Run `datafest login` or pass --token.");
  }
  if (!settings.websiteId) {
    throw new Error("websiteId is required (--website-id <id>).");
  }
  const outDir = path.resolve(getStringFlag(parsed, "out") ?? "./datafest-export");
  const from = getStringFlag(parsed, "from", "start-at");
  const to = getStringFlag(parsed, "to", "end-at");
  const timezone = getStringFlag(parsed, "timezone");
  const currency = getStringFlag(parsed, "currency");

  const commonQuery: Record<string, string | undefined> = {
    websiteId: settings.websiteId,
    ...(from ? { startAt: from } : {}),
    ...(to ? { endAt: to } : {}),
    ...(timezone ? { timezone } : {}),
    ...(currency ? { currency } : {}),
  };

  const [metaRes, ovRes, tsRes] = await Promise.all([
    apiRequest({
      apiBase: settings.apiBase,
      token: settings.token,
      path: "/api/v1/analytics/metadata",
      query: { websiteId: settings.websiteId },
      fetchFn: io.fetchFn,
    }),
    apiRequest({
      apiBase: settings.apiBase,
      token: settings.token,
      path: "/api/v1/analytics/overview",
      query: commonQuery,
      fetchFn: io.fetchFn,
    }),
    apiRequest({
      apiBase: settings.apiBase,
      token: settings.token,
      path: "/api/v1/analytics/timeseries",
      query: {
        ...commonQuery,
        interval: "day",
        fields: "visitors,sessions,pageviews,revenue,payments,conversion_rate,bounce_rate,avg_session_duration",
      },
      fetchFn: io.fetchFn,
    }),
  ]);

  const breakdownDims = ["pages", "referrers", "countries", "campaigns", "devices", "browsers", "operating-systems", "goals"] as const;
  const breakdowns: Record<string, Array<Record<string, unknown>>> = {};
  for (const dim of breakdownDims) {
    const res = await apiRequest({
      apiBase: settings.apiBase,
      token: settings.token,
      path: `/api/v1/analytics/${dim}`,
      query: { ...commonQuery, limit: "1000" },
      fetchFn: io.fetchFn,
    });
    const rows = (res.data as { data?: Array<Record<string, unknown>> }).data;
    breakdowns[dim] = Array.isArray(rows) ? rows : [];
  }

  mkdirSync(outDir, { recursive: true });

  const metaData = (metaRes.data as { data?: Record<string, unknown> }).data ?? {};
  const tsRows = ((tsRes.data as { data?: Array<Record<string, unknown>> }).data ?? []);
  const siteTz = String(timezone || metaData.timezone || DEFAULT_TIMEZONE);
  const siteCur = String(currency || metaData.currency || DEFAULT_CURRENCY);
  const siteDomain = String(metaData.domain ?? "unknown");

  const bundle = {
    version: 1,
    exportedAt: new Date().toISOString(),
    websiteId: settings.websiteId,
    metadata: metaData,
    overview: (ovRes.data as { data?: unknown }).data ?? ovRes.data,
    timeseries: tsRows,
    breakdowns,
  };
  writeFileSync(path.join(outDir, "export.json"), `${JSON.stringify(bundle, null, 2)}\n`, "utf8");

  writeFileSync(
    path.join(outDir, "timeseries.csv"),
    toCsvString(
      ["date", "timestamp", "visitors", "sessions", "pageviews", "payments", "revenue", "conversion_rate", "bounce_rate", "avg_session_duration"],
      tsRows,
    ),
    "utf8",
  );

  const writtenFiles = ["export.json", "timeseries.csv"];
  for (const dim of ["pages", "referrers", "countries", "campaigns", "goals"] as const) {
    const rows = breakdowns[dim] ?? [];
    const fileName = `${dim}.csv`;
    writeFileSync(
      path.join(outDir, fileName),
      toCsvString(
        ["value", "visitors", "sessions", "pageviews", "events", "payments", "revenue", "conversion_rate"],
        rows,
      ),
      "utf8",
    );
    writtenFiles.push(fileName);
  }

  const rollupRows = tsRows.map((pt) => {
    const rawDate = typeof pt.date === "string" ? pt.date.trim() : "";
    const rawTs = typeof pt.timestamp === "string" ? pt.timestamp.trim() : "";
    const parsedTs = rawTs ? Date.parse(rawTs) : Number.NaN;
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? rawDate
      : Number.isFinite(parsedTs)
        ? formatDateInZone(parsedTs, siteTz)
        : rawTs.slice(0, 10);
    const bounds = calendarRange(dateKey, dateKey, siteTz);
    const startAt = Date.parse(bounds.startAt);
    const endAtExclusive = Date.parse(bounds.endAt);
    const sessions = Number(pt.sessions ?? 0);
    const bounceRate = Number(pt.bounce_rate ?? 0);
    const avgDurSec = Number(pt.avg_session_duration ?? 0);
    return {
      kind: "archive_period",
      dateKey,
      startAt,
      endAtExclusive,
      timezone: siteTz,
      currency: siteCur,
      metrics: {
        visitors: Number(pt.visitors ?? 0),
        newVisitors: Number(pt.visitors ?? 0),
        returningVisitors: 0,
        sessions,
        pageviews: Number(pt.pageviews ?? 0),
        bounces: Math.round((sessions * bounceRate) / 100),
        durationMsSum: Math.round(sessions * avgDurSec * 1000),
        payments: Number(pt.payments ?? 0),
        grossMinor: majorToMinor(Number(pt.revenue ?? 0), siteCur),
      },
    };
  });

  const rollupPageJson = JSON.stringify(rollupRows, null, 2);
  writeFileSync(path.join(outDir, "page-001.json"), `${rollupPageJson}\n`, "utf8");
  const pageSha = await sha256Hex(`${rollupPageJson}\n`);
  const fallbackStart = rollupRows[0]?.startAt ?? Date.now() - 30 * 86_400_000;
  const fallbackEnd = rollupRows[rollupRows.length - 1]?.endAtExclusive ?? Date.now();
  const startAtMs = from ? parseBound(from, siteTz, false) : fallbackStart;
  const endAtMs = to ? parseBound(to, siteTz, true) : fallbackEnd;

  const manifest = {
    version: 1,
    domain: siteDomain,
    timezone: siteTz,
    currency: siteCur,
    startAt: Number.isFinite(startAtMs) ? startAtMs : 0,
    endAtExclusive: Number.isFinite(endAtMs) ? endAtMs : Date.now(),
    pages: [
      {
        path: "page-001.json",
        sha256: pageSha,
        kind: "rollups",
        rows: rollupRows.length,
      },
    ],
  };
  writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writtenFiles.push("page-001.json", "manifest.json");

  return {
    outDir,
    websiteId: settings.websiteId,
    files: writtenFiles,
    timeseriesCount: tsRows.length,
  };
}

const COMPLETION_START_MARKER = "# >>> datafest completion >>>";
const COMPLETION_END_MARKER = "# <<< datafest completion <<<";

function generateCompletionScript(shell: "bash" | "zsh" | "fish"): string {
  const cmds = "init dev start seed setup import verify tokens login logout whoami config sites query export completion mcp";
  if (shell === "bash") {
    return [
      "_datafest_completions() {",
      `  local cur="\${COMP_WORDS[COMP_CWORD]}"`,
      `  if [ "\${COMP_CWORD}" -eq 1 ]; then`,
      `    COMPREPLY=( $(compgen -W "${cmds}" -- "\${cur}") )`,
      "  fi",
      "}",
      "complete -F _datafest_completions datafest",
      "",
    ].join("\n");
  }
  if (shell === "zsh") {
    return [
      "#compdef datafest",
      "_datafest() {",
      "  local -a commands",
      "  commands=(",
      "    'init:Initialize DataFest configuration'",
      "    'dev:Start development server'",
      "    'start:Start production server'",
      "    'seed:Seed deterministic synthetic analytics'",
      "    'setup:Detect, configure, or roll back DataFest integration'",
      "    'import:Import historical analytics (json, plausible_zip, csv)'",
      "    'verify:Verify telemetry, webhooks, analytics, and MCP parity'",
      "    'tokens:Mint, list, or revoke DataFest API tokens'",
      "    'login:Authenticate CLI session'",
      "    'logout:Clear saved CLI token'",
      "    'whoami:Inspect authenticated account'",
      "    'config:Manage CLI config'",
      "    'sites:Manage websites'",
      "    'query:Query analytics endpoints'",
      "    'export:Export analytics CSV and JSON bundle'",
      "    'completion:Install or uninstall shell completion'",
      "    'mcp:Start DataFest MCP server'",
      "  )",
      "  _describe 'command' commands",
      "}",
      "compdef _datafest datafest",
      "",
    ].join("\n");
  }
  return [
    "complete -c datafest -f",
    ...cmds
      .split(" ")
      .map((c) => `complete -c datafest -n "__fish_use_subcommand" -a "${c}"`),
    "",
  ].join("\n");
}

function detectShellName(raw: string | undefined, env: Record<string, string | undefined>): "bash" | "zsh" | "fish" {
  const cand = (raw ?? env.SHELL ?? "zsh").toLowerCase();
  if (cand.includes("fish")) return "fish";
  if (cand.includes("bash")) return "bash";
  return "zsh";
}

function stripMarkedBlock(content: string): string {
  const startIdx = content.indexOf(COMPLETION_START_MARKER);
  if (startIdx < 0) return content;
  const endIdx = content.indexOf(COMPLETION_END_MARKER, startIdx);
  if (endIdx < 0) return content;
  const afterEnd = endIdx + COMPLETION_END_MARKER.length;
  const before = content.slice(0, startIdx).replace(/\n+$/, "");
  const after = content.slice(afterEnd).replace(/^\n+/, "");
  if (!before && !after) return "";
  if (!before) return `${after}\n`;
  if (!after) return `${before}\n`;
  return `${before}\n\n${after}\n`;
}

export function runCompletionCommand(parsed: ParsedCliArgs, io: CliIo = defaultIo) {
  const env = io.env ?? process.env;
  const action = (parsed.positionals[1] ?? "install").toLowerCase();
  const shell = detectShellName(
    getStringFlag(parsed, "shell") ?? parsed.positionals[2],
    env,
  );
  const home = env.HOME?.trim() || os.homedir();
  const configDir = env.DATAFEST_CONFIG_DIR?.trim()
    ? path.resolve(env.DATAFEST_CONFIG_DIR)
    : path.join(home, ".config", "datafest");

  const completionFile =
    shell === "fish"
      ? path.join(home, ".config", "fish", "completions", "datafest.fish")
      : path.join(configDir, "completions", `datafest.${shell}`);

  const rcFile =
    getStringFlag(parsed, "rc-file") ??
    (shell === "bash"
      ? path.join(home, ".bashrc")
      : shell === "zsh"
        ? path.join(home, ".zshrc")
        : null);

  if (action === "install") {
    mkdirSync(path.dirname(completionFile), { recursive: true });
    writeFileSync(completionFile, generateCompletionScript(shell), "utf8");
    if (rcFile) {
      const existing = existsSync(rcFile) ? readFileSync(rcFile, "utf8") : "";
      const stripped = stripMarkedBlock(existing);
      const block = `${COMPLETION_START_MARKER}\n[ -f "${completionFile}" ] && source "${completionFile}"\n${COMPLETION_END_MARKER}\n`;
      const next = stripped ? `${stripped.trimEnd()}\n\n${block}` : block;
      mkdirSync(path.dirname(rcFile), { recursive: true });
      writeFileSync(rcFile, next, "utf8");
    }
    return {
      installed: true,
      shell,
      completionFile,
      rcFile,
    };
  }

  if (action === "uninstall") {
    if (existsSync(completionFile)) {
      rmSync(completionFile, { force: true });
    }
    if (rcFile && existsSync(rcFile)) {
      const existing = readFileSync(rcFile, "utf8");
      const next = stripMarkedBlock(existing);
      writeFileSync(rcFile, next, "utf8");
    }
    return {
      uninstalled: true,
      shell,
      completionFile,
      rcFile,
    };
  }

  throw new Error(`Unknown completion action "${action}". Use install or uninstall.`);
}

function getSetupHelpText(): string {
  return [
    "datafest setup — Detect, scaffold, provision, and roll back DataFest integration",
    "",
    "Usage:",
    "  bunx datafest setup <subcommand> [options]",
    "  bun <path-to-datafest>/packages/cli/src/bin.ts setup <subcommand> [options]",
    "",
    "Subcommands:",
    "  detect     Inspect frameworks, databases, env vars, payment providers, and canonical scopes",
    "  apply      Snapshot backups, write .env/.env.local & datafest.config.json, scaffold Drizzle/Convex/Next.js routes, provision DB & website, optionally mint dfst_t_* token",
    "  rollback   Restore original files and remove newly generated files from .datafest/backups/",
    "",
    "Common Flags:",
    "  --dir <path>             Target project directory (default: cwd)",
    "  --mode <mode>            standalone | drizzle | embedded-drizzle | convex | embedded-convex",
    "  --db <engine>            sqlite | postgres",
    "  --table-prefix <prefix>  PostgreSQL Drizzle table prefix (default: df_)",
    "  --sqlite-path <path>     SQLite database path (resolved relative to --dir)",
    "  --database-url <url>     PostgreSQL connection string (updates .env and .env.local)",
    "  --website-id <id>        Target Website ID (DATAFEST_WEBSITE_ID)",
    "  --domain <domain>        Primary website domain",
    "  --timezone <tz>          IANA timezone (default: UTC)",
    "  --currency <cur>         ISO 4217 currency code (default: USD)",
    "  --mint-token             Mint a scoped dfst_t_* admin token and save DATAFEST_ADMIN_TOKEN to .env.local",
    "  --scopes <csv>           Comma-separated canonical scopes for --mint-token",
    "  --token-name <name>      Display name for minted token",
    "  --owner-user-id <id>     Owner user ID for created website / minted token",
    "  --script-base-url <url>  Custom script/API origin override (writes DATAFEST_PUBLIC_URL)",
    "  --root-proxy             Skip mounting app/api/datafest/* when using root /js/script.js proxy",
    "  --force                  Overwrite existing generated files and secrets",
    "  --yes, --apply           Run setup apply directly without subcommand",
    "  --json                   Output structured JSON",
    "",
    "Run `datafest setup <subcommand> --help` for subcommand-specific usage.",
  ].join("\n");
}

function getSetupSubcommandHelpText(sub: string): string | null {
  if (sub === "detect") {
    return [
      "Usage: datafest setup detect [--dir <path>] [--json]",
      "",
      "Inspect project frameworks, databases, DataFest config, env vars, payment providers, and canonical scopes.",
    ].join("\n");
  }
  if (sub === "apply") {
    return [
      "Usage: datafest setup apply [options]",
      "",
      "Snapshot touched files to .datafest/backups/, write .env/.env.local & datafest.config.json, scaffold Drizzle/Convex/Next.js files, provision DB, upsert the initial website, and optionally mint a dfst_t_* admin token.",
      "",
      "Flags:",
      "  --dir <path>             Target project directory",
      "  --mode <mode>            standalone | drizzle | embedded-drizzle | convex | embedded-convex",
      "  --db <engine>            sqlite | postgres",
      "  --table-prefix <prefix>  Drizzle PostgreSQL table prefix (default: df_)",
      "  --sqlite-path <path>     SQLite DB path (relative to --dir)",
      "  --database-url <url>     PostgreSQL URL (overwrites DATABASE_URL in .env and .env.local)",
      "  --website-id <id>        Explicit Website ID to upsert",
      "  --domain <domain>        Website domain",
      "  --timezone <tz>          Website timezone (default: UTC)",
      "  --currency <cur>         Website currency (default: USD)",
      "  --owner-user-id <id>     Owner user ID for created website",
      "  --mint-token             Mint dfst_t_* token and save DATAFEST_ADMIN_TOKEN to .env.local",
      "  --scopes <csv>           Canonical token scopes for --mint-token",
      "  --token-name <name>      Minted token name",
      "  --script-base-url <url>  Custom script/API origin override (writes DATAFEST_PUBLIC_URL)",
      "  --root-proxy             Skip mounting app/api/datafest/* Next.js proxy route",
      "  --force                  Overwrite existing config/schema/secrets",
      "  --json                   Output JSON",
    ].join("\n");
  }
  if (sub === "rollback") {
    return [
      "Usage: datafest setup rollback [--dir <path>] [--backup <timestamp>] [--json]",
      "",
      "Restore modified files and remove newly created files recorded in .datafest/backups/.",
    ].join("\n");
  }
  return null;
}

function getImportHelpText(): string {
  return [
    "datafest import — Import historical analytics from JSON archives, Plausible ZIP, or CSV",
    "",
    "Usage:",
    "  bunx datafest import [options]",
    "  bun <path-to-datafest>/packages/cli/src/bin.ts import [options]",
    "",
    "Flags:",
    "  --dir <path>             Target project directory (default: cwd)",
    "  --source <src>           json | plausible | plausible_zip | csv",
    "  --from <path>            Archive dir (manifest.json / export.json), .json, .zip, or .csv path (aliases: --export-dir, --file)",
    "  --website-id <id>        Target DataFest websiteId (honored before .env/manifest)",
    "  --domain <domain>        Target domain if creating site",
    "  --timezone <tz>          Target timezone",
    "  --currency <cur>         Target currency",
    "  --owner-user-id <id>     Owner user ID if creating site (default: setup_owner)",
    "  --db <engine>            sqlite | libsql | postgres",
    "  --sqlite-path <path>     SQLite DB path (relative to --dir)",
    "  --database-url <url>     PostgreSQL URL",
    "  --table-prefix <prefix>  Drizzle PostgreSQL table prefix",
    "  --max-pages <n>          Batch limit for checkpoint testing",
    "  --resume <runId>         Resume an incomplete import run",
    "  --dry-run                Validate checksums and count rows without mutating the database",
    "  --json                   Output JSON",
  ].join("\n");
}

function getVerifyHelpText(): string {
  return [
    "datafest verify — Run 12-point live E2E verification across ingress, telemetry, webhooks, analytics, and MCP",
    "",
    "Usage:",
    "  bunx datafest verify [options]",
    "  bun <path-to-datafest>/packages/cli/src/bin.ts verify [options]",
    "",
    "Flags:",
    "  --dir <path>             Target project directory (default: cwd)",
    "  --url <url>              Verify against a running server URL (e.g. http://localhost:3000 or http://localhost:3000/api/datafest)",
    "  --website-id <id>        Website ID to verify",
    "  --token <token>          Bearer dfst_t_* token (defaults to DATAFEST_ADMIN_TOKEN or ephemeral probe token)",
    "  --webhook-secret <sec>   Existing generic webhook secret",
    "  --db <engine>            sqlite | libsql | postgres",
    "  --sqlite-path <path>     SQLite DB path",
    "  --database-url <url>     PostgreSQL URL",
    "  --table-prefix <prefix>  Drizzle PostgreSQL table prefix",
    "  --keep-verify-data       Preserve Verify Probe events, visitor, and test records",
    "  --json                   Output JSON",
  ].join("\n");
}

function getTokensHelpText(): string {
  return [
    "datafest tokens — Headless API token management",
    "",
    "Usage:",
    "  datafest tokens mint [options]           Mint a dfst_t_ / dfst_k_ / dfst_m_ / dfst_a_ / dfst_b_ token",
    "  datafest tokens list [options]           List API tokens for an owner/website",
    "  datafest tokens revoke <tokenId> [opts]  Revoke an API token (or bot:<websiteId>)",
    "",
    "Mint Flags:",
    "  --dir <path>             Target project directory (default: cwd)",
    "  --scope <type>           account (dfst_t_) | website (dfst_k_) | management (dfst_m_) | notes (dfst_a_) | bot (dfst_b_)",
    "  --scopes <csv>           Comma-separated canonical scopes (defaults to all canonical scopes for account)",
    "  --website-id <id>        Target website ID",
    "  --domain <domain>        Target website domain",
    "  --owner-user-id <id>     Owner user ID (defaults to website owner or setup_owner)",
    "  --owner-email <email>    Lookup standalone auth user email for ownerUserId",
    "  --name <name>            Token label",
    "  --restrict-website       Restrict account/management/notes token to --website-id only",
    "  --save-env               Save minted token to .env.local (DATAFEST_ADMIN_TOKEN / DATAFEST_API_KEY)",
    "  --db, --sqlite-path, --database-url, --table-prefix, --json",
  ].join("\n");
}

export async function runTokensCommand(parsed: ParsedCliArgs, io: CliIo = defaultIo) {
  const sub = parsed.positionals[1];
  if (!sub || sub === "help") {
    return { help: getTokensHelpText() };
  }
  const dir = path.resolve(getStringFlag(parsed, "dir") ?? process.cwd());
  const db = getStringFlag(parsed, "db") as "sqlite" | "libsql" | "postgres" | undefined;
  const sqlitePath = getStringFlag(parsed, "sqlite-path");
  const databaseUrl = getStringFlag(parsed, "database-url");
  const tablePrefix = getStringFlag(parsed, "table-prefix");

  if (sub === "mint") {
    const scopeRaw = (getStringFlag(parsed, "scope") ?? "account").trim().toLowerCase();
    if (
      scopeRaw !== "account" &&
      scopeRaw !== "website" &&
      scopeRaw !== "management" &&
      scopeRaw !== "notes" &&
      scopeRaw !== "bot"
    ) {
      throw new Error(`Invalid --scope "${scopeRaw}". Use account, website, management, notes, or bot.`);
    }
    const scopesRaw = getStringFlag(parsed, "scopes");
    const scopes = scopesRaw
      ? scopesRaw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
      : undefined;
    return await runMintToken({
      dir,
      db,
      sqlitePath,
      databaseUrl,
      tablePrefix,
      websiteId: getStringFlag(parsed, "website-id"),
      domain: getStringFlag(parsed, "domain"),
      ownerUserId: getStringFlag(parsed, "owner-user-id"),
      ownerEmail: getStringFlag(parsed, "owner-email"),
      scope: scopeRaw as MintTokenOptions["scope"],
      scopes,
      name: getStringFlag(parsed, "name", "token-name"),
      restrictWebsite: getBooleanFlag(parsed, "restrict-website") && !getBooleanFlag(parsed, "all-websites"),
      saveEnv: getBooleanFlag(parsed, "save-env"),
    });
  }

  const opened = await openCliStore({
    dir,
    db,
    sqlitePath,
    databaseUrl,
    tablePrefix,
    env: io.env,
  });
  try {
    const projectCfg = loadProjectDataFestConfig(dir);
    const websiteId =
      getStringFlag(parsed, "website-id") ??
      opened.env.DATAFEST_WEBSITE_ID?.trim() ??
      projectCfg?.websiteId;
    let ownerUserId = getStringFlag(parsed, "owner-user-id");
    if (!ownerUserId && websiteId) {
      const site = await opened.store.getWebsiteById(websiteId);
      if (site) ownerUserId = site.ownerUserId;
    }
    if (!ownerUserId) ownerUserId = "setup_owner";

    if (sub === "list") {
      const scopeFlag = getStringFlag(parsed, "scope") as TokenScope | undefined;
      const allWebsites = getBooleanFlag(parsed, "all-websites");
      const rawTokens = await opened.store.listApiTokens({
        ownerUserId,
        scope: scopeFlag,
      });
      const tokens =
        websiteId && !allWebsites
          ? rawTokens.filter((t) => {
              if (t.websiteId === websiteId) return true;
              if (t.websiteId !== null && t.websiteId !== undefined) return false;
              try {
                const parsedIds = JSON.parse(t.websiteIdsJson) as unknown;
                const ids = Array.isArray(parsedIds)
                  ? parsedIds.filter((v): v is string => typeof v === "string")
                  : [];
                return ids.length === 0 || ids.includes(websiteId);
              } catch {
                return true;
              }
            })
          : rawTokens;
      const formattedTokens = tokens.map((t) => {
        let websiteIds: string[] = [];
        try {
          const parsedIds = JSON.parse(t.websiteIdsJson) as unknown;
          if (Array.isArray(parsedIds)) {
            websiteIds = parsedIds.filter((v): v is string => typeof v === "string");
          }
        } catch {
          websiteIds = [];
        }
        return {
          id: t.id,
          name: t.name ?? null,
          scope: t.scope,
          displayKey: t.displayKey,
          websiteId: t.websiteId ?? null,
          websiteIds,
          active: t.active,
          createdAt: t.createdAt,
          revokedAt: t.revokedAt ?? null,
        };
      });
      if (!scopeFlag || scopeFlag === "bot") {
        const explicitOwner = getStringFlag(parsed, "owner-user-id");
        const candidateSites =
          websiteId && !allWebsites
            ? await opened.store
                .getWebsiteById(websiteId)
                .then((site) =>
                  site && (!explicitOwner || site.ownerUserId === explicitOwner)
                    ? [site]
                    : [],
                )
            : await opened.store
                .listWebsitesForUser(ownerUserId)
                .then((list) => list.filter((w) => w.ownerUserId === ownerUserId));
        for (const site of candidateSites) {
          if (!site.botTokenDigest) continue;
          formattedTokens.push({
            id: `bot:${site.websiteId}`,
            name: "Bot Traffic Token",
            scope: "bot",
            displayKey: site.botDisplayToken ?? "dfst_b_****",
            websiteId: site.websiteId,
            websiteIds: [site.websiteId],
            active: true,
            createdAt: site.botTokenCreatedAt ?? site.updatedAt,
            revokedAt: null,
          });
        }
      }
      return {
        ownerUserId,
        websiteId: websiteId ?? null,
        tokens: formattedTokens,
      };
    }

    if (sub === "revoke") {
      const tokenId = parsed.positionals[2] ?? getStringFlag(parsed, "id", "token-id");
      if (!tokenId) {
        throw new Error("Token ID is required: datafest tokens revoke <tokenId>");
      }
      if (tokenId.startsWith("bot:")) {
        const botSiteId = tokenId.slice("bot:".length).trim();
        if (!botSiteId) {
          throw new Error("Website ID is required in bot:<websiteId>.");
        }
        const site = await opened.store.getWebsiteById(botSiteId);
        const explicitOwner = getStringFlag(parsed, "owner-user-id");
        if (
          !site ||
          (explicitOwner && site.ownerUserId !== explicitOwner) ||
          !site.botTokenDigest
        ) {
          return {
            tokenId,
            ownerUserId: site?.ownerUserId ?? ownerUserId,
            revoked: false,
          };
        }
        const rotated = await opened.store.rotateBotTrafficToken(site.websiteId, {
          previousDigest: site.botTokenDigest,
          expectedRevision: site.botTokenRevision,
          digest: "",
          displayToken: "",
          createdAt: Date.now(),
          createdByUserId: site.ownerUserId,
        });
        return {
          tokenId,
          ownerUserId: site.ownerUserId,
          revoked: rotated.status === "rotated",
        };
      }
      const res = await opened.store.revokeApiToken(tokenId, ownerUserId);
      return { tokenId, ownerUserId, revoked: res.revoked };
    }

    throw new Error(`Unknown tokens subcommand "${sub}". Use mint, list, or revoke.`);
  } finally {
    await opened.dialect.close();
  }
}

async function runSetupSubcommand(parsed: ParsedCliArgs) {
  const sub = parsed.positionals[1];
  const dir = getStringFlag(parsed, "dir") ?? process.cwd();
  const tablePrefix = getStringFlag(parsed, "table-prefix");
  const scopesRaw = getStringFlag(parsed, "scopes");
  const scopes = scopesRaw
    ? scopesRaw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
    : undefined;

  if (sub === "detect") {
    return detectDataFestProject(dir);
  }
  if (sub === "rollback") {
    return await runSetupRollback({
      dir,
      backup: getStringFlag(parsed, "backup"),
    });
  }
  if (sub === "apply" || (!sub && (getBooleanFlag(parsed, "apply") || getBooleanFlag(parsed, "yes", "y")))) {
    return await runSetupCommand({
      dir,
      mode: getStringFlag(parsed, "mode"),
      db: getStringFlag(parsed, "db"),
      tablePrefix,
      websiteId: getStringFlag(parsed, "website-id"),
      domain: getStringFlag(parsed, "domain"),
      timezone: getStringFlag(parsed, "timezone"),
      currency: getStringFlag(parsed, "currency"),
      sqlitePath: getStringFlag(parsed, "sqlite-path"),
      databaseUrl: getStringFlag(parsed, "database-url"),
      ownerUserId: getStringFlag(parsed, "owner-user-id"),
      mintToken: getBooleanFlag(parsed, "mint-token"),
      scopes,
      tokenName: getStringFlag(parsed, "token-name"),
      force: getBooleanFlag(parsed, "force"),
      rootProxy: getBooleanFlag(parsed, "root-proxy"),
      scriptBaseUrl: getStringFlag(parsed, "script-base-url", "api-url"),
    });
  }

  throw new Error(`Unknown setup subcommand "${sub ?? ""}". Run "datafest setup --help" for usage.`);
}

async function runImportCliCommand(parsed: ParsedCliArgs) {
  const dir = getStringFlag(parsed, "dir") ?? process.cwd();
  const rawPages = getStringFlag(parsed, "max-pages");
  return await runImportCommand({
    dir,
    db: getStringFlag(parsed, "db") as "sqlite" | "libsql" | "postgres" | undefined,
    sqlitePath: getStringFlag(parsed, "sqlite-path"),
    databaseUrl: getStringFlag(parsed, "database-url"),
    tablePrefix: getStringFlag(parsed, "table-prefix"),
    source: getStringFlag(parsed, "source") as ImportCommandOptions["source"],
    from: getStringFlag(parsed, "from"),
    exportDir: getStringFlag(parsed, "export-dir"),
    file: getStringFlag(parsed, "file"),
    websiteId: getStringFlag(parsed, "website-id"),
    domain: getStringFlag(parsed, "domain"),
    timezone: getStringFlag(parsed, "timezone"),
    currency: getStringFlag(parsed, "currency"),
    ownerUserId: getStringFlag(parsed, "owner-user-id"),
    resumeRunId: getStringFlag(parsed, "resume"),
    dryRun: getBooleanFlag(parsed, "dry-run"),
    maxPagesPerBatch: rawPages ? Number.parseInt(rawPages, 10) : undefined,
  });
}

async function runVerifyCliCommand(parsed: ParsedCliArgs) {
  return await runVerifyCommand({
    dir: getStringFlag(parsed, "dir") ?? process.cwd(),
    url: getStringFlag(parsed, "url"),
    websiteId: getStringFlag(parsed, "website-id"),
    token: getStringFlag(parsed, "token"),
    webhookSecret: getStringFlag(parsed, "webhook-secret"),
    db: getStringFlag(parsed, "db") as "sqlite" | "libsql" | "postgres" | undefined,
    sqlitePath: getStringFlag(parsed, "sqlite-path"),
    databaseUrl: getStringFlag(parsed, "database-url"),
    tablePrefix: getStringFlag(parsed, "table-prefix"),
    keepVerifyData: getBooleanFlag(parsed, "keep-verify-data"),
  });
}

function getServerCommandHelpText(mode: "dev" | "start"): string {
  const isDev = mode === "dev";
  return [
    `datafest ${mode} — ${isDev ? "Start DataFest development ingress server" : "Start DataFest production ingress server"}`,
    "",
    "Usage:",
    `  bunx datafest ${mode} [options]`,
    `  bun <path-to-datafest>/packages/cli/src/bin.ts ${mode} [options]`,
    "",
    "Flags:",
    "  --dir <path>             Target project directory (default: cwd)",
    "  --port <port>            HTTP listen port (default: PORT env or 3000)",
    "  --hostname <host>        Bind hostname (default: 127.0.0.1)",
    "  --ui-url <url>           Proxy non-API/script routes to an upstream Next.js UI URL",
    "  --no-ui                  Disable auto-starting/proxying apps/web UI (API + tracker only)",
    "  --db <engine>            Storage engine: sqlite | libsql | postgres",
    "  --sqlite-path <path>     SQLite file path (resolved relative to --dir)",
    "  --database-url <url>     PostgreSQL connection string",
    "  --table-prefix <prefix>  Drizzle PostgreSQL table prefix (default: df_)",
    "  --with-demo-accounts     Enable DemoUserBridge AccountsAddon endpoints (alias: --demo)",
    "  --json                   Print startup URL metadata as JSON",
    "  --help, -h               Show this help text",
    "",
    "Examples:",
    ...(isDev
      ? [
          "  datafest dev --port 3000",
          "  datafest dev --dir ./my-app --db sqlite --port 3001 --no-ui",
          "  datafest dev --port 3000 --ui-url http://127.0.0.1:3001",
        ]
      : [
          "  datafest start --port 3000",
          "  datafest start --dir ./my-app --db postgres --database-url \"$DATABASE_URL\"",
          "  datafest start --port 3000 --ui-url http://127.0.0.1:3001 --no-ui=false",
        ]),
  ].join("\n");
}

function getInitHelpText(): string {
  return [
    "datafest init — Initialize .env, encryption keys, and starter config",
    "",
    "Usage:",
    "  bunx datafest init [options]",
    "  bun <path-to-datafest>/packages/cli/src/bin.ts init [options]",
    "",
    "Flags:",
    "  --dir <path>             Target project directory (default: cwd)",
    "  --mode <mode>            standalone | drizzle | convex (default: standalone)",
    "  --db <engine>            sqlite | libsql | postgres (drizzle requires postgres)",
    "  --table-prefix <prefix>  PostgreSQL Drizzle table prefix (default: df_)",
    "  --sqlite-path <path>     SQLite DB path (for --db sqlite)",
    "  --libsql-url <url>       LibSQL/Turso URL (for --db libsql)",
    "  --libsql-auth-token <t>  LibSQL/Turso auth token",
    "  --database-url <url>     PostgreSQL URL (for --db postgres)",
    "  --domain <domain>        Primary website domain (default: localhost)",
    "  --timezone <tz>          IANA timezone (default: UTC)",
    "  --currency <cur>         ISO 4217 currency code (default: USD)",
    "  --force                  Overwrite existing .env / config / scaffolded files",
    "  --non-interactive, --yes Skip interactive prompts",
    "  --json                   Output structured JSON",
    "",
    "Examples:",
    "  datafest init --mode standalone --db sqlite --domain example.com",
    "  datafest init --mode standalone --db libsql --libsql-url libsql://db.turso.io",
    "  datafest init --mode drizzle --db postgres --domain app.example.com",
  ].join("\n");
}

function getQueryHelpText(): string {
  return [
    "datafest query — Query analytics, funnels, visitors, and crawler endpoints",
    "",
    "Usage:",
    "  bunx datafest query <target> [options]",
    "  bun <path-to-datafest>/packages/cli/src/bin.ts query <target> [options]",
    "",
    "Targets:",
    "  overview | timeseries | metadata | realtime | realtime-map",
    "  bot-traffic | bot-traffic-pages | goal-properties | mentions | visitors | funnels [id]",
    "  pages | referrers | campaigns | countries | regions | cities | devices",
    "  browsers | operating-systems | hostnames | goals | exit-clicks",
    "",
    "Flags:",
    "  --url <url>              DataFest server URL (default: saved login or http://localhost:3000)",
    "  --token <token>          Bearer dfst_t_* / dfst_k_* token",
    "  --website-id <id>        Target website ID",
    "  --period <label>         Preset period (e.g. \"Last 7 days\", \"Last 30 days\")",
    "  --from <iso|date>        Start bound (YYYY-MM-DD or ISO 8601 UTC timestamp)",
    "  --to <iso|date>          End bound (YYYY-MM-DD or ISO 8601 UTC timestamp)",
    "  --timezone <tz>          Override reporting timezone",
    "  --currency <cur>         Override reporting currency",
    "  --interval <unit>        hour | day | week | month (timeseries / bot-traffic)",
    "  --fields <csv>           Comma-separated timeseries fields",
    "  --filter <key=value>     Repeatable filter (e.g. --filter country=US)",
    "  --funnel-id <id>         Funnel ID for `funnels`",
    "  --event-name <name>      Goal event name for `goal-properties`",
    "  --property-name <name>   Property key for `goal-properties`",
    "  --minutes <n>            Realtime lookback window in minutes",
    "  --limit <n>              Max rows",
    "  --offset <n>             Pagination offset",
    "  --json                   Output structured JSON",
  ].join("\n");
}

function getSitesHelpText(): string {
  return [
    "datafest sites — List, create, or update websites via the Admin API",
    "",
    "Usage:",
    "  bunx datafest sites list [options]",
    "  bunx datafest sites create --domain <domain> [options]",
    "  bunx datafest sites update [<websiteId>] [options]",
    "",
    "Flags:",
    "  --url <url>                 DataFest server URL (default: saved login or http://localhost:3000)",
    "  --token <token>             Bearer dfst_t_* admin token",
    "  --website-id <id>           Target website ID (ahead of positional/default for update)",
    "  --domain <domain>           Website domain",
    "  --name <name>               Website display name",
    "  --timezone <tz>             IANA timezone (default: UTC)",
    "  --currency <cur>            ISO 4217 currency code (default: USD)",
    "  --cookieless [bool]         Enable or disable cookieless tracking (true|false|1|0|yes|no|on|off)",
    "  --public-dashboard [bool]   Enable or disable public share dashboard (true|false|1|0|yes|no|on|off)",
    "  --json                      Output structured JSON",
  ].join("\n");
}

function getExportHelpText(): string {
  return [
    "datafest export — Export formula-safe CSVs and resumable JSON archive bundle",
    "",
    "Usage:",
    "  bunx datafest export --website-id <id> [options]",
    "  bun <path-to-datafest>/packages/cli/src/bin.ts export --website-id <id> [options]",
    "",
    "Flags:",
    "  --url <url>              DataFest server URL",
    "  --token <token>          Bearer dfst_t_* / dfst_k_* token",
    "  --website-id <id>        Target website ID (required if not saved in config/env)",
    "  --from <iso|date>        Start bound (YYYY-MM-DD or ISO 8601 timestamp)",
    "  --to <iso|date>          End bound (YYYY-MM-DD or ISO 8601 timestamp)",
    "  --timezone <tz>          Override export timezone",
    "  --currency <cur>         Override export currency",
    "  --out <dir>              Output directory (default: ./datafest-export)",
    "  --json                   Output structured JSON",
  ].join("\n");
}

function getHelpText(): string {
  return [
    "datafest — Open-source self-hosted analytics CLI",
    "",
    "Usage:",
    "  bunx datafest <command> [options]",
    "  bun <path-to-datafest>/packages/cli/src/bin.ts <command> [options]",
    "",
    "Setup & Server:",
    "  init       Initialize .env, encryption keys, and starter config (standalone|drizzle|convex)",
    "  dev        Start DataFest development ingress server",
    "  start      Start DataFest production ingress server",
    "  seed       Populate deterministic synthetic analytics data (0 real PII)",
    "  setup      Detect, scaffold, provision, or roll back DataFest (detect|apply|rollback)",
    "  import     Import historical analytics (json|plausible_zip|csv)",
    "  verify     Run 12-point live E2E verification across ingress, webhooks, and MCP",
    "  tokens     Mint, list, or revoke DataFest API tokens headlessly (mint|list|revoke)",
    "",
    "Analytics & Operations:",
    "  login      Save DataFest API/OAuth token to CLI config",
    "  logout     Clear saved CLI authentication token",
    "  whoami     Verify token and show operator/account info",
    "  config     Inspect or update CLI config (show|set-website|clear-website|set-url)",
    "  sites      List, create, or update websites",
    "  query      Query overview, timeseries, breakdowns, funnels, realtime, or bot-traffic",
    "  export     Export CSV (formula-escaped) and JSON archive bundle",
    "  completion Install or uninstall shell completion (bash|zsh|fish)",
    "  mcp        Start DataFest MCP server (--stdio or --port 3001)",
  ].join("\n");
}

function resolveMcpCliPath(): string {
  const req = createRequire(import.meta.url);
  const pkgPath = req.resolve("@datafest/mcp/package.json");
  return path.join(path.dirname(pkgPath), "src", "cli.ts");
}

export async function runCli(
  argv: readonly string[] = process.argv.slice(2),
  io: CliIo = defaultIo,
): Promise<number> {
  const parsed = parseCliArgs(argv);
  const command = parsed.positionals[0];
  const jsonMode = getBooleanFlag(parsed, "json");
  const helpFlag = getBooleanFlag(parsed, "help", "h");

  if (command === "setup") {
    const sub = parsed.positionals[1];
    if (helpFlag) {
      if (sub && sub !== "help") {
        const subHelp = getSetupSubcommandHelpText(sub);
        if (subHelp) {
          io.stdout(`${subHelp}\n`);
          return 0;
        }
      }
      io.stdout(`${getSetupHelpText()}\n`);
      return 0;
    }
    if (sub === "help") {
      const topic = parsed.positionals[2];
      const subHelp = topic ? getSetupSubcommandHelpText(topic) : null;
      io.stdout(`${subHelp ?? getSetupHelpText()}\n`);
      return 0;
    }
    if (!sub && !getBooleanFlag(parsed, "apply") && !getBooleanFlag(parsed, "yes", "y")) {
      io.stdout(`${getSetupHelpText()}\n`);
      return 0;
    }
  }

  if (command === "import" && helpFlag) {
    io.stdout(`${getImportHelpText()}\n`);
    return 0;
  }

  if (command === "verify" && helpFlag) {
    io.stdout(`${getVerifyHelpText()}\n`);
    return 0;
  }

  if (command === "tokens" && (helpFlag || !parsed.positionals[1] || parsed.positionals[1] === "help")) {
    io.stdout(`${getTokensHelpText()}\n`);
    return 0;
  }

  if ((command === "dev" || command === "start") && helpFlag) {
    io.stdout(`${getServerCommandHelpText(command)}\n`);
    return 0;
  }

  if (command === "init" && helpFlag) {
    io.stdout(`${getInitHelpText()}\n`);
    return 0;
  }

  if (command === "query" && helpFlag) {
    io.stdout(`${getQueryHelpText()}\n`);
    return 0;
  }

  if (command === "export" && helpFlag) {
    io.stdout(`${getExportHelpText()}\n`);
    return 0;
  }

  if (command === "sites" && (helpFlag || parsed.positionals[1] === "help")) {
    io.stdout(`${getSitesHelpText()}\n`);
    return 0;
  }

  if (!command || command === "help" || helpFlag) {
    if (command === "help" && parsed.positionals[1] === "setup") {
      const topic = parsed.positionals[2];
      const subHelp = topic ? getSetupSubcommandHelpText(topic) : null;
      io.stdout(`${subHelp ?? getSetupHelpText()}\n`);
      return 0;
    }
    if (command === "help" && parsed.positionals[1] === "import") {
      io.stdout(`${getImportHelpText()}\n`);
      return 0;
    }
    if (command === "help" && parsed.positionals[1] === "verify") {
      io.stdout(`${getVerifyHelpText()}\n`);
      return 0;
    }
    if (command === "help" && parsed.positionals[1] === "tokens") {
      io.stdout(`${getTokensHelpText()}\n`);
      return 0;
    }
    if (command === "help" && (parsed.positionals[1] === "dev" || parsed.positionals[1] === "start")) {
      io.stdout(`${getServerCommandHelpText(parsed.positionals[1])}\n`);
      return 0;
    }
    if (command === "help" && parsed.positionals[1] === "init") {
      io.stdout(`${getInitHelpText()}\n`);
      return 0;
    }
    if (command === "help" && parsed.positionals[1] === "query") {
      io.stdout(`${getQueryHelpText()}\n`);
      return 0;
    }
    if (command === "help" && parsed.positionals[1] === "export") {
      io.stdout(`${getExportHelpText()}\n`);
      return 0;
    }
    if (command === "help" && parsed.positionals[1] === "sites") {
      io.stdout(`${getSitesHelpText()}\n`);
      return 0;
    }
    io.stdout(`${getHelpText()}\n`);
    return 0;
  }

  try {
    if (command === "init") {
      const result = await runInitCommand(parsed, io);
      printOutput(io, jsonMode, result, [
        `Initialized DataFest (${result.mode}, db=${result.db}) in ${result.dir}`,
        `Files: ${result.files.join(", ")}`,
      ]);
      return 0;
    }

    if (command === "seed") {
      const result = await runSeedCommand(parsed, io);
      printOutput(io, jsonMode, result, [
        `Seeded ${result.visitorCount} visitors (${result.eventCount} events, ${result.paymentCount} payments) for ${result.domain} (${result.websiteId})`,
      ]);
      return 0;
    }

    if (command === "dev" || command === "start") {
      const portStr = getStringFlag(parsed, "port");
      const port = portStr ? Number.parseInt(portStr, 10) : Number(io.env?.PORT ?? 3000);
      const srv = await startStandaloneServer({
        dir: getStringFlag(parsed, "dir") ?? process.cwd(),
        mode: command,
        port,
        hostname: getStringFlag(parsed, "hostname") ?? "127.0.0.1",
        uiUrl: getStringFlag(parsed, "ui-url"),
        noUi: getBooleanFlag(parsed, "no-ui"),
        db: getStringFlag(parsed, "db") as "sqlite" | "libsql" | "postgres" | undefined,
        sqlitePath: getStringFlag(parsed, "sqlite-path"),
        databaseUrl: getStringFlag(parsed, "database-url"),
        tablePrefix: getStringFlag(parsed, "table-prefix"),
        withDemoAccounts: getBooleanFlag(parsed, "with-demo-accounts", "demo"),
        env: io.env,
      });
      printOutput(io, jsonMode, { url: srv.url, uiUrl: srv.uiUrl, mode: command }, [
        `DataFest ${command} server listening at ${srv.url}`,
      ]);
      await new Promise<void>((resolve) => {
        const shutdown = () => {
          void srv.stop().finally(resolve);
        };
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);
      });
      return 0;
    }

    if (command === "setup") {
      const result = await runSetupSubcommand(parsed);
      printOutput(io, jsonMode, result, [JSON.stringify(result, null, 2)]);
      if (
        !jsonMode &&
        result &&
        typeof result === "object" &&
        "warnings" in result &&
        Array.isArray((result as { warnings?: unknown }).warnings)
      ) {
        for (const warning of (result as { warnings: unknown[] }).warnings) {
          if (typeof warning === "string" && warning.trim()) {
            io.stderr(`datafest warning: ${warning}\n`);
          }
        }
      }
      return 0;
    }

    if (command === "import") {
      const result = await runImportCliCommand(parsed);
      printOutput(io, jsonMode, result, [JSON.stringify(result, null, 2)]);
      return 0;
    }

    if (command === "verify") {
      const result = await runVerifyCliCommand(parsed);
      printOutput(io, jsonMode, result, [JSON.stringify(result, null, 2)]);
      if (result.ok === false) {
        return 1;
      }
      return 0;
    }

    if (command === "tokens") {
      const result = await runTokensCommand(parsed, io);
      if ("help" in result && typeof result.help === "string") {
        io.stdout(`${result.help}\n`);
        return 0;
      }
      printOutput(io, jsonMode, result, [JSON.stringify(result, null, 2)]);
      return 0;
    }

    if (command === "login") {
      const result = await runLoginCommand(parsed, io);
      printOutput(io, jsonMode, result, [
        `Authenticated with ${result.apiBase} (token ${result.tokenPreview})`,
        `Saved config to ${result.configPath}`,
      ]);
      return 0;
    }

    if (command === "logout") {
      const env = io.env ?? process.env;
      const cfgPath = resolveCliSettings({}, env).configPath;
      clearCliConfigToken(env);
      printOutput(io, jsonMode, { loggedOut: true, configPath: cfgPath }, [
        `Cleared saved token from ${cfgPath}`,
      ]);
      return 0;
    }

    if (command === "whoami") {
      const result = await runWhoamiCommand(parsed, io);
      printOutput(io, jsonMode, result, [JSON.stringify(result, null, 2)]);
      return 0;
    }

    if (command === "config") {
      const result = runConfigCommand(parsed, io);
      printOutput(io, jsonMode, result, [JSON.stringify(result, null, 2)]);
      return 0;
    }

    if (command === "sites") {
      const result = await runSitesCommand(parsed, io);
      printOutput(io, jsonMode, result, [JSON.stringify(result, null, 2)]);
      return 0;
    }

    if (command === "query") {
      const result = await runQueryCommand(parsed, io);
      printOutput(io, jsonMode, result, [JSON.stringify(result, null, 2)]);
      return 0;
    }

    if (command === "export") {
      const result = await runExportCommand(parsed, io);
      printOutput(io, jsonMode, result, [
        `Exported ${result.files.length} files to ${result.outDir}`,
      ]);
      return 0;
    }

    if (command === "completion") {
      const result = runCompletionCommand(parsed, io);
      printOutput(io, jsonMode, result, [JSON.stringify(result, null, 2)]);
      return 0;
    }

    if (command === "mcp") {
      const env = io.env ?? process.env;
      const settings = resolveCliSettings(
        {
          url: getStringFlag(parsed, "url", "api-base"),
          token: getStringFlag(parsed, "token"),
          websiteId: getStringFlag(parsed, "website-id"),
        },
        env,
      );
      const portStr = getStringFlag(parsed, "port");
      if (portStr && !getBooleanFlag(parsed, "stdio")) {
        const port = Number.parseInt(portStr, 10);
        const srv = await startMcpHttpServer({
          port,
          hostname: getStringFlag(parsed, "hostname") ?? "127.0.0.1",
          baseUrl: getStringFlag(parsed, "url", "api-base"),
          token: settings.token,
          defaultWebsiteId: settings.websiteId,
          dir: getStringFlag(parsed, "dir"),
          db: getStringFlag(parsed, "db") as "sqlite" | "libsql" | "postgres" | undefined,
          sqlitePath: getStringFlag(parsed, "sqlite-path"),
          databaseUrl: getStringFlag(parsed, "database-url"),
          tablePrefix: getStringFlag(parsed, "table-prefix"),
        });
        printOutput(io, jsonMode, { url: srv.url, port: srv.port }, [
          `DataFest MCP HTTP server listening at ${srv.url}/api/mcp`,
        ]);
        await new Promise<void>((resolve) => {
          const shutdown = () => {
            void srv.stop().finally(resolve);
          };
          process.once("SIGINT", shutdown);
          process.once("SIGTERM", shutdown);
        });
        return 0;
      }

      const cliPath = resolveMcpCliPath();
      const childArgs = ["run", cliPath];
      if (settings.apiBase) childArgs.push("--url", settings.apiBase);
      if (settings.token) childArgs.push("--token", settings.token);
      if (settings.websiteId) childArgs.push("--website-id", settings.websiteId);

      const proc = Bun.spawn([process.execPath, ...childArgs], {
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
        env: {
          ...process.env,
          ...(settings.apiBase ? { DATAFEST_API_URL: settings.apiBase } : {}),
          ...(settings.token ? { DATAFEST_TOKEN: settings.token } : {}),
          ...(settings.websiteId ? { DATAFEST_WEBSITE_ID: settings.websiteId } : {}),
        },
      });
      return await proc.exited;
    }

    throw new Error(`Unknown command "${command}". Run "datafest --help" for usage.`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const importRunId =
      err &&
      typeof err === "object" &&
      typeof (err as { importRunId?: unknown }).importRunId === "string"
        ? (err as { importRunId: string }).importRunId
        : undefined;
    if (jsonMode) {
      io.stderr(
        `${JSON.stringify({
          status: "error",
          error: msg,
          ...(importRunId ? { importRunId } : {}),
        })}\n`,
      );
    } else {
      io.stderr(`datafest error: ${msg}${importRunId ? ` (importRunId: ${importRunId})` : ""}\n`);
    }
    return 1;
  }
}
