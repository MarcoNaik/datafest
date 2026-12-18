import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeCsvCell } from "@datafest/core";
import { bytesToBase64Url, bytesToHex, randomBytes } from "@datafest/engine";

export type DataFestCliConfig = {
  apiBase?: string;
  token?: string;
  websiteId?: string;
  updatedAt?: string;
};

export type ResolvedCliSettings = {
  configDir: string;
  configPath: string;
  apiBase: string;
  token?: string;
  websiteId?: string;
  config: DataFestCliConfig;
};

export type ParsedCliArgs = {
  positionals: string[];
  flags: Map<string, string | boolean>;
  multiFlags: Map<string, string[]>;
};

const BOOLEAN_FLAGS = new Set([
  "help",
  "h",
  "json",
  "verbose",
  "dry-run",
  "with-demo-accounts",
  "demo",
  "cookieless",
  "public-dashboard",
  "non-interactive",
  "yes",
  "y",
  "force",
  "stdio",
  "no-ui",
  "no-verify",
  "all",
  "local",
  "mint-token",
  "keep-verify-data",
  "save-env",
  "restrict-website",
  "all-websites",
  "root-proxy",
]);

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  const multiFlags = new Map<string, string[]>();

  const pushFlag = (key: string, val: string | boolean) => {
    flags.set(key, val);
    if (typeof val === "string") {
      const existing = multiFlags.get(key) ?? [];
      existing.push(val);
      multiFlags.set(key, existing);
    }
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--") {
      for (let j = i + 1; j < argv.length; j++) {
        if (argv[j] !== undefined) positionals.push(argv[j]!);
      }
      break;
    }
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf("=");
      if (eqIdx > 0) {
        const key = body.slice(0, eqIdx);
        const val = body.slice(eqIdx + 1);
        pushFlag(key, val);
        continue;
      }
      if (BOOLEAN_FLAGS.has(body)) {
        const next = argv[i + 1];
        if (next !== undefined && /^(?:true|false|1|0|yes|no|on|off)$/i.test(next)) {
          pushFlag(body, next);
          i++;
        } else {
          pushFlag(body, true);
        }
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        pushFlag(body, next);
        i++;
      } else {
        pushFlag(body, true);
      }
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const shortKey = arg.slice(1);
      if (BOOLEAN_FLAGS.has(shortKey)) {
        pushFlag(shortKey, true);
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        pushFlag(shortKey, next);
        i++;
      } else {
        pushFlag(shortKey, true);
      }
      continue;
    }
    positionals.push(arg);
  }

  return { positionals, flags, multiFlags };
}

export function getStringFlag(
  parsed: ParsedCliArgs,
  ...names: string[]
): string | undefined {
  for (const name of names) {
    const val = parsed.flags.get(name);
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

export function getBooleanFlag(parsed: ParsedCliArgs, ...names: string[]): boolean {
  for (const name of names) {
    const val = parsed.flags.get(name);
    if (val === true) return true;
    if (typeof val === "string") {
      const low = val.trim().toLowerCase();
      if (low === "true" || low === "1" || low === "yes" || low === "on") return true;
    }
  }
  return false;
}

export function getMultiStringFlag(parsed: ParsedCliArgs, name: string): string[] {
  return parsed.multiFlags.get(name) ?? [];
}

export function getCliConfigDir(
  env: Record<string, string | undefined> = process.env,
): string {
  const override = env.DATAFEST_CONFIG_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  const home = env.HOME?.trim() || os.homedir();
  return path.join(home, ".config", "datafest");
}

export function getCliConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  return path.join(getCliConfigDir(env), "config.json");
}

export function loadCliConfig(
  env: Record<string, string | undefined> = process.env,
): DataFestCliConfig {
  const configPath = getCliConfigPath(env);
  if (!existsSync(configPath)) {
    return {};
  }
  try {
    const raw = readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const rec = parsed as Record<string, unknown>;
    return {
      ...(typeof rec.apiBase === "string" ? { apiBase: rec.apiBase } : {}),
      ...(typeof rec.token === "string" ? { token: rec.token } : {}),
      ...(typeof rec.websiteId === "string" ? { websiteId: rec.websiteId } : {}),
      ...(typeof rec.updatedAt === "string" ? { updatedAt: rec.updatedAt } : {}),
    };
  } catch {
    return {};
  }
}

export function saveCliConfig(
  patch: Partial<DataFestCliConfig>,
  env: Record<string, string | undefined> = process.env,
): DataFestCliConfig {
  const dir = getCliConfigDir(env);
  const configPath = path.join(dir, "config.json");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const current = loadCliConfig(env);
  const next: DataFestCliConfig = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  if (patch.token === undefined && "token" in patch) {
    delete next.token;
  }
  if (patch.websiteId === undefined && "websiteId" in patch) {
    delete next.websiteId;
  }
  if (patch.apiBase === undefined && "apiBase" in patch) {
    delete next.apiBase;
  }
  writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return next;
}

export function clearCliConfigToken(
  env: Record<string, string | undefined> = process.env,
): DataFestCliConfig {
  return saveCliConfig({ token: undefined }, env);
}

function firstNonEmptyValue(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

export function resolveCliSettings(
  opts: {
    url?: string;
    token?: string;
    websiteId?: string;
  } = {},
  env: Record<string, string | undefined> = process.env,
): ResolvedCliSettings {
  const configDir = getCliConfigDir(env);
  const configPath = path.join(configDir, "config.json");
  const config = loadCliConfig(env);

  const rawBase =
    firstNonEmptyValue(
      opts.url,
      env.DATAFEST_API_URL,
      env.DATAFEST_API_BASE,
      config.apiBase,
      env.DATAFEST_PUBLIC_URL,
    ) ?? "http://localhost:3000";
  const apiBase = rawBase.replace(/\/+$/, "");

  const token = firstNonEmptyValue(
    opts.token,
    env.DATAFEST_TOKEN,
    env.DATAFEST_ADMIN_TOKEN,
    config.token,
    env.DATAFEST_API_KEY,
    env.DATAFEST_SITE_KEY,
  );

  const websiteId = firstNonEmptyValue(
    opts.websiteId,
    env.DATAFEST_WEBSITE_ID,
    config.websiteId,
  );

  return {
    configDir,
    configPath,
    apiBase,
    token,
    websiteId,
    config,
  };
}

export function formatCliError(err: unknown, depth = 0): string {
  if (depth > 4) return "Unexpected error.";
  if (err && typeof err === "object") {
    const agg = err as { errors?: unknown; cause?: unknown; message?: unknown; code?: unknown };
    if (typeof agg.message === "string" && agg.message.trim()) {
      return agg.message.trim();
    }
    if (Array.isArray(agg.errors) && agg.errors.length > 0) {
      const nested = agg.errors
        .map((item) => formatCliError(item, depth + 1))
        .filter((msg) => Boolean(msg) && msg !== "Error");
      if (nested.length > 0) return nested.join("; ");
    }
    if (agg.cause !== undefined) {
      const causeMsg = formatCliError(agg.cause, depth + 1);
      if (causeMsg) return causeMsg;
    }
    if (typeof agg.code === "string" && agg.code.trim()) {
      return agg.code.trim();
    }
  }
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  const str = String(err ?? "").trim();
  return str || "Unexpected error.";
}

export function maskSecret(secret?: string): string | null {
  if (!secret) return null;
  if (secret.length <= 12) return "****";
  return `${secret.slice(0, 8)}...${secret.slice(-4)}`;
}

export function parseEnvText(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const withoutExport = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;
    const eqIdx = withoutExport.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = withoutExport.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = withoutExport.slice(eqIdx + 1).trim();
    if (
      (val.startsWith("\"") && val.endsWith("\"") && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function loadProjectEnv(
  projectDir: string,
  baseEnv: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = {};
  const candidates = [".env", ".env.production", ".env.local"];
  for (const name of candidates) {
    const filePath = path.join(projectDir, name);
    if (!existsSync(filePath)) continue;
    try {
      const parsed = parseEnvText(readFileSync(filePath, "utf8"));
      for (const [k, v] of Object.entries(parsed)) {
        merged[k] = v;
      }
    } catch {
    }
  }
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v !== undefined) {
      merged[k] = v;
    }
  }
  return merged;
}

export function formatEnvValue(val: string): string {
  if (val === "" || /[\s"'`#$\\]/.test(val)) {
    return `"${val.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
  }
  return val;
}

export type DataFestProjectConfig = {
  mode?: "standalone" | "embedded-drizzle" | "embedded-convex";
  db?: "sqlite" | "libsql" | "postgres";
  tablePrefix?: string;
  websiteId?: string;
  domain?: string;
  timezone?: string;
  currency?: string;
  normalizedScopes?: string[];
};

export function loadProjectDataFestConfig(projectDir: string): DataFestProjectConfig | null {
  const cfgPath = path.join(path.resolve(projectDir), "datafest.config.json");
  if (!existsSync(cfgPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(cfgPath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    return {
      ...(typeof rec.mode === "string"
        ? { mode: rec.mode as DataFestProjectConfig["mode"] }
        : {}),
      ...(typeof rec.db === "string" ? { db: rec.db as DataFestProjectConfig["db"] } : {}),
      ...(typeof rec.tablePrefix === "string" ? { tablePrefix: rec.tablePrefix } : {}),
      ...(typeof rec.websiteId === "string" ? { websiteId: rec.websiteId } : {}),
      ...(typeof rec.domain === "string" ? { domain: rec.domain } : {}),
      ...(typeof rec.timezone === "string" ? { timezone: rec.timezone } : {}),
      ...(typeof rec.currency === "string" ? { currency: rec.currency } : {}),
      ...(Array.isArray(rec.normalizedScopes)
        ? {
            normalizedScopes: rec.normalizedScopes.filter(
              (s): s is string => typeof s === "string",
            ),
          }
        : {}),
    };
  } catch {
    return null;
  }
}

export function upsertEnvFile(
  filePath: string,
  updates: Record<string, string>,
  options: { overwriteExisting?: boolean; overwriteKeys?: ReadonlySet<string> } = {},
): string {
  const existingContent = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const remaining = new Map<string, string>(Object.entries(updates));
  const outLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      outLines.push(line);
      continue;
    }
    const clean = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;
    const eqIdx = clean.indexOf("=");
    if (eqIdx <= 0) {
      outLines.push(line);
      continue;
    }
    const key = clean.slice(0, eqIdx).trim();
    if (remaining.has(key)) {
      const currentVal = clean.slice(eqIdx + 1).trim();
      const nextVal = remaining.get(key)!;
      remaining.delete(key);
      if (
        options.overwriteExisting ||
        options.overwriteKeys?.has(key) ||
        currentVal === "" ||
        currentVal === "\"\"" ||
        currentVal === "''"
      ) {
        outLines.push(`${key}=${formatEnvValue(nextVal)}`);
      } else {
        outLines.push(line);
      }
      continue;
    }
    outLines.push(line);
  }

  for (const [key, value] of remaining.entries()) {
    outLines.push(`${key}=${formatEnvValue(value)}`);
  }

  while (outLines.length > 0 && outLines[outLines.length - 1] === "") {
    outLines.pop();
  }
  const finalContent = `${outLines.join("\n")}\n`;
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, finalContent, { encoding: "utf8", mode: 0o600 });
  chmodSync(filePath, 0o600);
  return finalContent;
}

export function generateEncryptionKeysEnvValue(kid = "v1"): string {
  const key = bytesToBase64Url(randomBytes(32));
  return `${kid}=${key}`;
}

export function generateSessionSecret(): string {
  return bytesToHex(randomBytes(32));
}

export function generateCookielessSalt(): string {
  return bytesToHex(randomBytes(24));
}

export function escapeCsvCell(value: unknown): string {
  const normalizedInput =
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "string"
      ? value
      : JSON.stringify(value);
  const neutralized = sanitizeCsvCell(normalizedInput);
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, "\"\"")}"`;
  }
  return neutralized;
}

export function toCsvString(
  headers: readonly string[],
  rows: readonly Record<string, unknown>[],
): string {
  const lines = [headers.map((h) => escapeCsvCell(h)).join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function resolveEnvAlias(
  env: Record<string, string | undefined>,
  primaryKey: string,
  ...fallbackKeys: string[]
): string | undefined {
  const primary = env[primaryKey]?.trim();
  if (primary) return primary;
  for (const fb of fallbackKeys) {
    const val = env[fb]?.trim();
    if (val) return val;
  }
  return undefined;
}
