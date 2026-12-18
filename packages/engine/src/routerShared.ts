import {
  CRAWLERS,
  DEFAULT_TIMEZONE,
  SITE_KEY_DEFAULT_SCOPES,
  extractClientIp,
  isValidTimeZone,
  normalizeTokenScopes,
  parseBound,
  parseTrustedProxies,
  resolvePeriodWindow,
} from "@datafest/core";
import type {
  AnalyticsFilter,
  AnalyticsFilterOperator,
  AnalyticsStore,
  ApiTokenRecord,
  AuthAdapter,
  AuthUserStore,
  BotSettingsConfig,
  CrawlerVerifier,
  DataFestScriptAssets,
  FxRateProvider,
  MailerAdapter,
  OperatorIdentity,
  PasswordHasher,
  PaymentAdapter,
  Period,
  RateLimitDecision,
  SafeUrlFetcher,
  TokenScope,
  TransportMeta,
  TrustedProxyConfig,
  UserBridgeAdapter,
  WebhookDispatcher,
  WebhookUrlVerifier,
  WebsiteRecord,
  WebsiteRole,
} from "@datafest/core";
import {
  createHttpError,
  createPbkdf2PasswordHasher,
  digestApiToken,
  parseEncryptionKeyRing,
  requireCurrencyCode,
  sha256Hex,
  type EncryptionKeyRing,
} from "./crypto";
import { createDefaultPaymentAdapters } from "./payments";

const encoder = new TextEncoder();

export type DataFestHandlerDeps = {
  store: AnalyticsStore;
  auth: AuthAdapter;
  userBridge?: UserBridgeAdapter;
  authUserStore?: AuthUserStore;
  scriptAssets: DataFestScriptAssets;
  passwordHasher?: PasswordHasher;
  fxRates?: FxRateProvider;
  payments?: PaymentAdapter[];
  mailer?: MailerAdapter;
  crawlerVerifier?: CrawlerVerifier;
  webhookUrlVerifier?: WebhookUrlVerifier;
  webhookDispatcher?: WebhookDispatcher;
  safeFetch?: SafeUrlFetcher;
  mcpHandler?: (req: Request, transportMeta?: TransportMeta) => Promise<Response>;
  encryptionKeys?: string;
  cookielessSalt?: string;
  trustedProxies?: string | readonly string[];
  trustProxyHeaders?: boolean;
  publicBaseUrl?: string;
  nowMs?: () => number;
  sseHeartbeatMs?: number;
  sseMaxDurationMs?: number;
};

export type EngineContext = {
  deps: DataFestHandlerDeps;
  store: AnalyticsStore;
  auth: AuthAdapter;
  passwordHasher: PasswordHasher;
  paymentAdapters: PaymentAdapter[];
  webhookDispatcher?: WebhookDispatcher;
  trustedProxies: TrustedProxyConfig;
  trustProxyHeaders: boolean;
  nowMs: () => number;
  getKeyRing: () => EncryptionKeyRing;
  hasKeyRing: () => boolean;
};

export function createEngineContext(deps: DataFestHandlerDeps): EngineContext {
  const trustedProxies = parseTrustedProxies(deps.trustedProxies ?? null);
  const trustProxyHeaders = deps.trustProxyHeaders ?? Boolean(deps.trustedProxies);
  const passwordHasher = deps.passwordHasher ?? createPbkdf2PasswordHasher();
  const paymentAdapters =
    deps.payments && deps.payments.length > 0 ? deps.payments : createDefaultPaymentAdapters();
  const webhookDispatcher = deps.webhookDispatcher;
  let cachedKeyRing: EncryptionKeyRing | null = null;

  return {
    deps,
    store: deps.store,
    auth: deps.auth,
    passwordHasher,
    paymentAdapters,
    webhookDispatcher,
    trustedProxies,
    trustProxyHeaders,
    nowMs: deps.nowMs ?? (() => Date.now()),
    getKeyRing(): EncryptionKeyRing {
      if (!cachedKeyRing) {
        cachedKeyRing = parseEncryptionKeyRing(deps.encryptionKeys);
      }
      return cachedKeyRing;
    },
    hasKeyRing(): boolean {
      if (cachedKeyRing) return true;
      if (!deps.encryptionKeys) return false;
      try {
        cachedKeyRing = parseEncryptionKeyRing(deps.encryptionKeys);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function extractSafeClientIp(
  ctx: EngineContext,
  req: Request,
  transportMeta?: TransportMeta,
): string | null {
  return extractClientIp(req, {
    trustProxyHeaders: ctx.trustProxyHeaders,
    trustedProxies: ctx.trustedProxies,
    transportMeta,
  });
}

export function corsHeaders(origin?: string | null): Record<string, string> {
  return {
    "access-control-allow-origin": origin || "*",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers":
      "authorization, content-type, idempotency-key, x-datafest-token, x-api-key, mcp-session-id",
    "access-control-expose-headers":
      "x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset, retry-after",
  };
}

export function applyRateLimitHeaders(
  headers: Headers,
  decision: RateLimitDecision | null | undefined,
): void {
  if (!decision) return;
  headers.set("x-ratelimit-limit", String(decision.limit));
  headers.set("x-ratelimit-remaining", String(decision.remaining));
  headers.set("x-ratelimit-reset", String(Math.ceil(decision.resetAtMs / 1000)));
  if (!decision.allowed) {
    headers.set("retry-after", String(Math.max(1, decision.retryAfterSeconds)));
  }
}

export function jsonResponse(
  body: unknown,
  status = 200,
  options: {
    headers?: Record<string, string>;
    rateLimit?: RateLimitDecision | null;
    setCookie?: string | null;
  } = {},
): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    ...corsHeaders(),
    ...(options.headers ?? {}),
  });
  applyRateLimitHeaders(headers, options.rateLimit);
  if (options.setCookie) {
    headers.append("set-cookie", options.setCookie);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function handleErrorResponse(
  err: unknown,
  rateLimit?: RateLimitDecision | null,
): Response {
  const maybe = err as { status?: unknown; code?: unknown; message?: unknown } | null;
  const status =
    maybe && typeof maybe.status === "number" && maybe.status >= 400 && maybe.status < 600
      ? maybe.status
      : 500;
  const code =
    maybe && typeof maybe.code === "string"
      ? maybe.code
      : status === 401
        ? "unauthorized"
        : status === 403
          ? "forbidden"
          : status === 404
            ? "not_found"
            : status === 409
              ? "conflict"
              : status >= 500
                ? "internal_error"
                : "bad_request";
  const message =
    maybe && typeof maybe.message === "string" && status < 500
      ? maybe.message
      : status >= 500
        ? "Internal server error."
        : "Request failed.";
  return jsonResponse(
    {
      status: "error",
      error: message,
      code,
    },
    status,
    { rateLimit },
  );
}

export function hasDuplicateJsonKeys(raw: string): boolean {
  let i = 0;
  const len = raw.length;

  function skipWs(): void {
    while (i < len && /\s/.test(raw[i]!)) i++;
  }

  function readString(): string | null {
    if (raw[i] !== "\"") return null;
    i++;
    let out = "";
    while (i < len) {
      const ch = raw[i]!;
      if (ch === "\"") {
        i++;
        return out;
      }
      if (ch === "\\") {
        i++;
        if (i >= len) return null;
        const esc = raw[i]!;
        if (esc === "u" && i + 4 < len) {
          out += raw.slice(i - 1, i + 5);
          i += 5;
        } else {
          out += esc;
          i++;
        }
      } else {
        out += ch;
        i++;
      }
    }
    return null;
  }

  function scanValue(): boolean {
    skipWs();
    if (i >= len) return false;
    const ch = raw[i]!;
    if (ch === "\"") {
      readString();
      return false;
    }
    if (ch === "{") {
      i++;
      skipWs();
      const seen = new Set<string>();
      if (raw[i] === "}") {
        i++;
        return false;
      }
      while (i < len) {
        skipWs();
        const key = readString();
        if (key === null) return false;
        if (seen.has(key)) return true;
        seen.add(key);
        skipWs();
        if (raw[i] !== ":") return false;
        i++;
        if (scanValue()) return true;
        skipWs();
        if (raw[i] === ",") {
          i++;
          continue;
        }
        if (raw[i] === "}") {
          i++;
          return false;
        }
        return false;
      }
      return false;
    }
    if (ch === "[") {
      i++;
      skipWs();
      if (raw[i] === "]") {
        i++;
        return false;
      }
      while (i < len) {
        if (scanValue()) return true;
        skipWs();
        if (raw[i] === ",") {
          i++;
          continue;
        }
        if (raw[i] === "]") {
          i++;
          return false;
        }
        return false;
      }
      return false;
    }
    while (i < len && !",}] \t\r\n".includes(raw[i]!)) i++;
    return false;
  }

  return scanValue();
}

export async function readBodyTextLimited(req: Request, maxBytes: number): Promise<string> {
  const lenHdr = req.headers.get("content-length");
  if (lenHdr) {
    const parsed = Number.parseInt(lenHdr, 10);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      throw createHttpError(`Request payload exceeds ${maxBytes} byte limit.`, 413, "payload_too_large");
    }
  }
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw createHttpError(`Request payload exceeds ${maxBytes} byte limit.`, 413, "payload_too_large");
  }
  return new TextDecoder().decode(buf);
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: Request,
  options: { maxBytes?: number; rejectDuplicateKeys?: boolean; allowEmpty?: boolean } = {},
): Promise<T> {
  const maxBytes = options.maxBytes ?? 65_536;
  const raw = await readBodyTextLimited(req, maxBytes);
  if (!raw.trim()) {
    if (options.allowEmpty) return {} as T;
    throw createHttpError("Request body is empty.", 400, "invalid_json");
  }
  if (options.rejectDuplicateKeys && hasDuplicateJsonKeys(raw)) {
    throw createHttpError("Duplicate JSON object keys are not allowed.", 400, "duplicate_json_keys");
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw createHttpError("Invalid JSON request body.", 400, "invalid_json");
  }
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  const alt = req.headers.get("x-api-key") ?? req.headers.get("x-datafest-token");
  return alt && alt.trim().length > 0 ? alt.trim() : null;
}

export type ResolvedBearerAuth = {
  kind: "api_token" | "oauth_token";
  tokenType: "site" | "account" | "management" | "notes" | "bot" | "oauth";
  tokenId: string;
  ownerUserId: string;
  createdByUserId: string;
  oauthConsentId: string | null;
  websiteId: string | null;
  websiteIds: string[];
  permissions: Set<string>;
  rateLimit: RateLimitDecision;
  apiTokenRecord?: ApiTokenRecord;
};

export function inferTokenKind(rawToken: string): ResolvedBearerAuth["tokenType"] {
  if (rawToken.startsWith("dfst_m_")) return "management";
  if (rawToken.startsWith("dfst_a_")) return "notes";
  if (rawToken.startsWith("dfst_b_")) return "bot";
  if (rawToken.startsWith("dfst_k_")) return "site";
  if (rawToken.startsWith("dfst_o_")) return "oauth";
  return "account";
}

function parseJsonStringArray(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export async function authenticateBearerToken(
  ctx: EngineContext,
  req: Request,
  options: { rateLimitPerMinute?: number; skipRateLimit?: boolean } = {},
): Promise<ResolvedBearerAuth> {
  const rawToken = extractBearerToken(req);
  if (!rawToken) {
    throw createHttpError("Missing Bearer authentication token.", 401, "unauthorized");
  }

  const now = ctx.nowMs();
  const limit = options.rateLimitPerMinute ?? 60;
  const digest = await digestApiToken(rawToken);
  const apiToken = await ctx.store.findApiTokenByDigest(digest);

  if (apiToken) {
    if (!apiToken.active || apiToken.revokedAt) {
      throw createHttpError("API token is revoked or inactive.", 401, "invalid_token");
    }
    const rl = options.skipRateLimit
      ? { allowed: true, limit, remaining: limit, resetAtMs: now + 60_000, retryAfterSeconds: 0 }
      : await ctx.store.consumeTokenRateLimit(apiToken.id, limit, now);
    if (!rl.allowed) {
      throw Object.assign(
        createHttpError("Rate limit exceeded.", 429, "rate_limit_exceeded"),
        { rateLimit: rl },
      );
    }

    const tokenType: ResolvedBearerAuth["tokenType"] =
      apiToken.scope === "website"
        ? "site"
        : apiToken.scope === "management"
          ? "management"
          : apiToken.scope === "notes"
            ? "notes"
            : apiToken.scope === "bot"
              ? "bot"
              : "account";

    const rawPerms = parseJsonStringArray(apiToken.permissionsJson);
    let normalizedPerms: Set<string>;
    if (tokenType === "site") {
      const ceiling = new Set<string>(SITE_KEY_DEFAULT_SCOPES);
      const filtered = normalizeTokenScopes(rawPerms).filter(
        (p) => ceiling.has(p) || p === "visitors:details",
      );
      normalizedPerms = new Set(
        rawPerms.length === 0 ? SITE_KEY_DEFAULT_SCOPES : filtered,
      );
    } else {
      normalizedPerms = new Set(normalizeTokenScopes(rawPerms));
    }

    const websiteIds = parseJsonStringArray(apiToken.websiteIdsJson);
    if (apiToken.websiteId && !websiteIds.includes(apiToken.websiteId)) {
      websiteIds.unshift(apiToken.websiteId);
    }

    return {
      kind: "api_token",
      tokenType,
      tokenId: apiToken.id,
      ownerUserId: apiToken.ownerUserId,
      createdByUserId: apiToken.createdByUserId,
      oauthConsentId: apiToken.oauthConsentId ?? null,
      websiteId: apiToken.websiteId ?? null,
      websiteIds,
      permissions: normalizedPerms,
      rateLimit: rl,
      apiTokenRecord: apiToken,
    };
  }

  const sessionHash = await sha256Hex(rawToken);
  const authSession = await ctx.store.findAuthSessionByTokenHash(sessionHash);
  if (authSession && authSession.kind === "oauth_token") {
    if (authSession.revokedAt || authSession.expiresAt <= now) {
      throw createHttpError("OAuth access token is expired or revoked.", 401, "invalid_token");
    }
    const rl = options.skipRateLimit
      ? { allowed: true, limit, remaining: limit, resetAtMs: now + 60_000, retryAfterSeconds: 0 }
      : await ctx.store.consumeRateLimitBucket(`oauth:${authSession.id}`, limit, 60_000, now);
    if (!rl.allowed) {
      throw Object.assign(
        createHttpError("Rate limit exceeded.", 429, "rate_limit_exceeded"),
        { rateLimit: rl },
      );
    }
    const scopes = normalizeTokenScopes(parseJsonStringArray(authSession.scopesJson));
    const websiteIds = parseJsonStringArray(authSession.websiteIdsJson);
    return {
      kind: "oauth_token",
      tokenType: "oauth",
      tokenId: authSession.id,
      ownerUserId: authSession.userId ?? "",
      createdByUserId: authSession.userId ?? "",
      oauthConsentId: authSession.consentId ?? null,
      websiteId: websiteIds.length === 1 ? websiteIds[0]! : null,
      websiteIds,
      permissions: new Set(scopes),
      rateLimit: rl,
    };
  }

  throw createHttpError("Invalid API or OAuth token.", 401, "invalid_token");
}

export function assertPermission(
  auth: ResolvedBearerAuth,
  requiredScope: string,
): void {
  if (auth.permissions.has(requiredScope)) {
    return;
  }
  throw Object.assign(
    createHttpError(`Missing required scope: ${requiredScope}.`, 403, "insufficient_scope"),
    { rateLimit: auth.rateLimit },
  );
}

export async function resolveAuthorizedWebsiteForToken(
  ctx: EngineContext,
  auth: ResolvedBearerAuth,
  requestedWebsiteId?: string | null,
  options: { minRole?: WebsiteRole; allowSiteKey?: boolean; requireOwner?: boolean } = {},
): Promise<{ website: WebsiteRecord; role: WebsiteRole }> {
  const allowSiteKey = options.allowSiteKey ?? true;
  if (auth.tokenType === "site" && !allowSiteKey) {
    throw Object.assign(
      createHttpError("Website API keys are not permitted on this endpoint.", 403, "forbidden"),
      { rateLimit: auth.rateLimit },
    );
  }

  let targetWebsiteId = requestedWebsiteId?.trim() || auth.websiteId || null;
  if (!targetWebsiteId && auth.websiteIds.length === 1) {
    targetWebsiteId = auth.websiteIds[0]!;
  }
  if (!targetWebsiteId) {
    const owned = await ctx.store.listWebsitesForUser(auth.ownerUserId);
    if (owned.length === 1) {
      targetWebsiteId = owned[0]!.websiteId;
    }
  }
  if (!targetWebsiteId) {
    throw Object.assign(
      createHttpError("websiteId query parameter is required.", 400, "missing_website_id"),
      { rateLimit: auth.rateLimit },
    );
  }

  if (auth.tokenType === "site" && auth.websiteId && auth.websiteId !== targetWebsiteId) {
    throw Object.assign(
      createHttpError("Website API key does not grant access to this website.", 403, "forbidden"),
      { rateLimit: auth.rateLimit },
    );
  }
  if (auth.websiteIds.length > 0 && !auth.websiteIds.includes(targetWebsiteId)) {
    throw Object.assign(
      createHttpError("Token is not authorized for the requested websiteId.", 403, "forbidden"),
      { rateLimit: auth.rateLimit },
    );
  }

  const website = await ctx.store.getWebsiteById(targetWebsiteId);
  if (!website) {
    throw Object.assign(
      createHttpError("Website not found.", 404, "website_not_found"),
      { rateLimit: auth.rateLimit },
    );
  }

  let role: WebsiteRole | null = null;
  if (website.ownerUserId === auth.ownerUserId) {
    role = "owner";
  } else {
    const members = await ctx.store.listWebsiteMembers(website.websiteId);
    const active = members.find(
      (m) => m.status === "active" && m.userId === auth.ownerUserId,
    );
    role = active?.role ?? null;
  }

  if (!role) {
    throw Object.assign(
      createHttpError("Operator lacks access to this website.", 403, "forbidden"),
      { rateLimit: auth.rateLimit },
    );
  }
  if (options.requireOwner && role !== "owner") {
    throw Object.assign(
      createHttpError("Website owner privileges required.", 403, "forbidden"),
      { rateLimit: auth.rateLimit },
    );
  }
  if (options.minRole) {
    const rank: Record<WebsiteRole, number> = { viewer: 1, member: 2, owner: 3 };
    if (rank[role] < rank[options.minRole]) {
      throw Object.assign(
        createHttpError(`Minimum role ${options.minRole} required.`, 403, "forbidden"),
        { rateLimit: auth.rateLimit },
      );
    }
  }

  return { website, role };
}

export async function requireDashboardOperator(
  ctx: EngineContext,
  req: Request,
): Promise<OperatorIdentity> {
  const operator = await ctx.auth.resolveOperator(req);
  if (!operator) {
    throw createHttpError("Authentication required.", 401, "unauthorized");
  }
  return operator;
}

export async function requireDashboardSiteAccess(
  ctx: EngineContext,
  operator: OperatorIdentity,
  websiteId: string,
  minRole: WebsiteRole,
): Promise<{ website: WebsiteRecord; role: WebsiteRole }> {
  const access = await ctx.auth.authorizeSiteAccess(operator, websiteId, minRole);
  if (!access.allowed || !access.role) {
    throw createHttpError("Forbidden for this website.", 403, "forbidden");
  }
  const website = await ctx.store.getWebsiteById(websiteId);
  if (!website) {
    throw createHttpError("Website not found.", 404, "website_not_found");
  }
  return { website, role: access.role };
}

export function rejectDuplicateOrUnknownParams(
  url: URL,
  allowedParams: ReadonlySet<string>,
): void {
  const seen = new Set<string>();
  for (const [k] of url.searchParams.entries()) {
    if (seen.has(k)) {
      throw createHttpError(`Duplicate query parameter "${k}".`, 400, "duplicate_query_param");
    }
    seen.add(k);
    if (!allowedParams.has(k)) {
      throw createHttpError(`Unknown query parameter "${k}".`, 400, "unknown_query_param");
    }
  }
}

export function parseBoundedInt(
  raw: string | null,
  name: string,
  min: number,
  max: number,
  defaultVal: number,
): number {
  if (raw === null || raw === "") return defaultVal;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw createHttpError(`Parameter "${name}" must be an integer.`, 400, "invalid_query_param");
  }
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw createHttpError(
      `Parameter "${name}" must be between ${min} and ${max}.`,
      400,
      "invalid_query_param",
    );
  }
  return n;
}

export function parseTimezoneParam(raw: string | null, fallback: string): string {
  const tz = raw?.trim() || fallback || DEFAULT_TIMEZONE;
  if (!isValidTimeZone(tz)) {
    throw createHttpError(`Invalid timezone "${tz}".`, 400, "invalid_timezone");
  }
  return tz;
}

export function parseCurrencyParam(raw: string | null, fallback: string): string {
  return requireCurrencyCode(raw?.trim() || fallback || "USD", fallback || "USD");
}

export function resolvePeriodWindowMs(
  periodRaw: string | null | undefined,
  timezone: string,
  nowMs: number,
): { startAt: number; endAtExclusive: number } {
  const aliasMap: Record<string, Period> = {
    today: "Today",
    yesterday: "Yesterday",
    last_24_hours: "Last 24 hours",
    last_7_days: "Last 7 days",
    last_30_days: "Last 30 days",
    last_12_months: "Last 12 months",
    week_to_date: "Week to date",
    month_to_date: "Month to date",
    year_to_date: "Year to date",
    all_time: "All time",
    now: "Now",
  };
  const trimmed = (periodRaw ?? "Last 30 days").trim();
  const period = aliasMap[trimmed.toLowerCase()] ?? (trimmed as Period);
  try {
    const resolved = resolvePeriodWindow(period, timezone, { nowMs });
    return {
      startAt: Date.parse(resolved.startAt),
      endAtExclusive: Date.parse(resolved.endAt),
    };
  } catch {
    throw createHttpError(`Invalid period "${trimmed}".`, 400, "invalid_period");
  }
}

export function parseRestWindow(
  url: URL,
  timezone: string,
  nowMs: number,
  options: { maxDays?: number; defaultDays?: number; allowOmittedBoth?: boolean } = {},
): { startAt: number | null; endAtExclusive: number | null } {
  const startRaw = url.searchParams.get("startAt") ?? url.searchParams.get("start");
  const endRaw = url.searchParams.get("endAt") ?? url.searchParams.get("end");
  const periodRaw = url.searchParams.get("period");

  if ((startRaw !== null) !== (endRaw !== null)) {
    throw createHttpError(
      "Both startAt and endAt must be provided together.",
      400,
      "invalid_time_range",
    );
  }

  if (startRaw === null && endRaw === null) {
    if (options.allowOmittedBoth && !periodRaw) {
      return { startAt: null, endAtExclusive: null };
    }
    if (periodRaw) {
      return resolvePeriodWindowMs(periodRaw, timezone, nowMs);
    }
    const days = options.defaultDays ?? 30;
    const maxDays = options.maxDays ?? 366;
    const clampedDays = Math.min(days, maxDays);
    const endAtExclusive = nowMs;
    const startAt = endAtExclusive - clampedDays * 86_400_000;
    return { startAt, endAtExclusive };
  }

  const startAt = parseBoundHttp(startRaw!, timezone, false);
  const endAtExclusive = parseBoundHttp(endRaw!, timezone, true);
  if (!Number.isFinite(startAt) || !Number.isFinite(endAtExclusive) || endAtExclusive <= startAt) {
    throw createHttpError("endAt must be after startAt.", 400, "invalid_time_range");
  }
  const maxDays = options.maxDays ?? 366;
  if (endAtExclusive - startAt > maxDays * 86_400_000 + 3_600_000) {
    throw createHttpError(
      `Date range cannot exceed ${maxDays} days.`,
      400,
      "time_range_too_large",
    );
  }
  return { startAt, endAtExclusive };
}

const FILTER_PARAM_TO_KEY: Record<string, string> = {
  filter_page: "page",
  filter_goal: "goal",
  filter_entry_page: "entryPage",
  filter_visit_count: "visitCount",
  filter_hostname: "hostname",
  filter_country: "country",
  filter_region: "region",
  filter_city: "city",
  filter_browser: "browser",
  filter_device: "device",
  filter_os: "os",
  filter_referrer: "referrer",
  filter_channel: "channel",
  filter_utm_source: "utm_source",
  filter_utm_medium: "utm_medium",
  filter_utm_campaign: "utm_campaign",
  filter_utm_content: "utm_content",
  filter_utm_term: "utm_term",
  filter_via: "via",
  filter_ref: "ref",
  filter_source: "source",
};

const VALID_OPERATORS: readonly AnalyticsFilterOperator[] = [
  "is",
  "is_not",
  "contains",
  "does_not_contain",
  "gte",
  "lte",
];

export const ALL_FILTER_QUERY_PARAMS = Object.keys(FILTER_PARAM_TO_KEY);

export function parseAnalyticsFiltersFromUrl(url: URL): AnalyticsFilter[] {
  const filters: AnalyticsFilter[] = [];
  for (const [param, key] of Object.entries(FILTER_PARAM_TO_KEY)) {
    const raw = url.searchParams.get(param);
    if (raw === null || raw.trim() === "") continue;
    const colonIdx = raw.indexOf(":");
    let operator: AnalyticsFilterOperator = "is";
    let valueStr = raw;
    if (colonIdx > 0) {
      const maybeOp = raw.slice(0, colonIdx).trim();
      if ((VALID_OPERATORS as readonly string[]).includes(maybeOp)) {
        operator = maybeOp as AnalyticsFilterOperator;
        valueStr = raw.slice(colonIdx + 1);
      }
    }
    const items = valueStr
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length > 50) {
      throw createHttpError(
        `Filter "${param}" exceeds 50 comma-separated values.`,
        400,
        "invalid_filter",
      );
    }
    if (items.length <= 1) {
      filters.push({
        key: key as AnalyticsFilter["key"],
        operator,
        value: items[0] ?? valueStr,
      });
    } else {
      filters.push({
        key: key as AnalyticsFilter["key"],
        operator,
        value: items[0] ?? "",
        values: items,
      });
    }
  }
  return filters;
}

export function tokenPrefixForScope(scope: string): string {
  if (scope === "account") return "dfst_t_";
  if (scope === "management") return "dfst_m_";
  if (scope === "notes") return "dfst_a_";
  if (scope === "bot") return "dfst_b_";
  return "dfst_k_";
}

export function isDashboardTokenVisibleToWebsite(
  token: { scope: string; websiteId?: string | null; websiteIdsJson?: string | null },
  websiteId: string,
): boolean {
  if (token.scope !== "account") {
    return token.websiteId === websiteId;
  }
  if (!token.websiteIdsJson) return true;
  try {
    const parsed = JSON.parse(token.websiteIdsJson);
    if (!Array.isArray(parsed)) return false;
    const sites = parsed.filter(
      (w): w is string => typeof w === "string" && w.trim().length > 0,
    );
    return sites.length === 0 || sites.includes(websiteId);
  } catch {
    return false;
  }
}

export function isDashboardTokenStrictlyScopedToWebsite(
  token: { scope: string; websiteId?: string | null; websiteIdsJson?: string | null },
  websiteId: string,
): boolean {
  if (token.scope !== "account") {
    return token.websiteId === websiteId;
  }
  if (!token.websiteIdsJson) return false;
  try {
    const parsed = JSON.parse(token.websiteIdsJson);
    if (!Array.isArray(parsed)) return false;
    const sites = parsed.filter(
      (w): w is string => typeof w === "string" && w.trim().length > 0,
    );
    return sites.length === 1 && sites[0] === websiteId;
  } catch {
    return false;
  }
}

export function sanitizeNoSecretsResponse(value: unknown): unknown {
  const forbiddenKeys = new Set([
    "credentialsEncryptedJson",
    "webhookSecretEncrypted",
    "publicPasswordHash",
    "publicShareTokenHash",
    "botTokenDigest",
    "digest",
    "clientSecretHash",
    "tokenHash",
    "refreshTokenHash",
    "invitationTokenHash",
  ]);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNoSecretsResponse(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (forbiddenKeys.has(k)) continue;
      out[k] = sanitizeNoSecretsResponse(v);
    }
    return out;
  }
  return value;
}

export function jsonByteLength(data: unknown): number {
  return encoder.encode(JSON.stringify(data)).byteLength;
}

export function maskSecretValue(secret: string): string {
  if (secret.length <= 8) return "****";
  return `${secret.slice(0, 8)}...${secret.slice(-4)}`;
}

export function parseJsonRecord(raw?: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function stripUrlQueryAndHash(urlOrPath?: string | null): string | null {
  if (!urlOrPath) return null;
  const qIdx = urlOrPath.indexOf("?");
  const hIdx = urlOrPath.indexOf("#");
  let cut = urlOrPath.length;
  if (qIdx >= 0) cut = Math.min(cut, qIdx);
  if (hIdx >= 0) cut = Math.min(cut, hIdx);
  return urlOrPath.slice(0, cut) || "/";
}

export const ROLE_HIERARCHY: Record<WebsiteRole, number> = {
  viewer: 1,
  member: 2,
  owner: 3,
};

export function generateOpaqueApiKey(prefix: string): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return `${prefix}${hex}`;
}

export function withRateLimit(auth: ResolvedBearerAuth, data: unknown, status = 200): Response {
  return jsonResponse(data, status, { rateLimit: auth.rateLimit });
}

export function rateLimitContextFromError(err: unknown): RateLimitDecision | null {
  const maybe = err as { rateLimit?: unknown } | null;
  if (maybe && maybe.rateLimit && typeof maybe.rateLimit === "object") {
    return maybe.rateLimit as RateLimitDecision;
  }
  return null;
}

export function handleAuthorizedError(err: unknown): Response {
  return handleErrorResponse(err, rateLimitContextFromError(err));
}

export function parseCsvFields(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseSafeScopeToken(scope: TokenScope): TokenScope {
  return scope;
}

export function parseBoundHttp(raw: string, timezone: string, inclusiveEnd: boolean): number {
  try {
    return parseBound(raw, timezone, inclusiveEnd);
  } catch (err) {
    throw createHttpError(
      err instanceof Error ? err.message : "Invalid time bound.",
      400,
      "invalid_time_range",
    );
  }
}

const CRAWLER_AGENT_BY_LOWER = new Map<string, string>();
const CRAWLERS_BY_COMPANY_LOWER = new Map<string, string[]>();
const ALL_CANONICAL_CRAWLER_AGENTS: string[] = [];

for (const [company, agent] of CRAWLERS) {
  CRAWLER_AGENT_BY_LOWER.set(agent.toLowerCase(), agent);
  if (!ALL_CANONICAL_CRAWLER_AGENTS.includes(agent)) {
    ALL_CANONICAL_CRAWLER_AGENTS.push(agent);
  }
  const compKey = company.toLowerCase();
  const list = CRAWLERS_BY_COMPANY_LOWER.get(compKey) ?? [];
  if (!list.includes(agent)) list.push(agent);
  CRAWLERS_BY_COMPANY_LOWER.set(compKey, list);
}

function readCleanBotStringArray(raw: unknown, fieldName: string): string[] {
  if (!Array.isArray(raw)) {
    throw createHttpError(`${fieldName} must be an array of strings.`, 400, "invalid_bot_settings");
  }
  const clean: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw createHttpError(
        `${fieldName} entries must be non-empty strings.`,
        400,
        "invalid_bot_settings",
      );
    }
    clean.push(item.trim());
  }
  return clean;
}

function canonicalizeKnownCrawlerAgent(rawId: string, fieldName: string): string {
  const canonical = CRAWLER_AGENT_BY_LOWER.get(rawId.toLowerCase());
  if (!canonical) {
    throw createHttpError(
      `Unknown crawler ID "${rawId}" in ${fieldName}.`,
      400,
      "invalid_bot_settings",
    );
  }
  return canonical;
}

export function applyBotSettingsPatch(
  existingJson: string | BotSettingsConfig | Record<string, unknown> | null | undefined,
  body: Record<string, unknown>,
  options?: { hasBotToken?: boolean },
): BotSettingsConfig & { requireAuthToken?: boolean } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw createHttpError("Bot settings payload must be an object.", 400, "invalid_bot_settings");
  }
  if (jsonByteLength(body) > 8192) {
    throw createHttpError("Bot settings exceed 8 KiB limit.", 400, "invalid_bot_settings");
  }
  const hasExcludedField = "excludedCrawlerIds" in body || "excludedAgents" in body;
  const hasAllowField = "allowCrawlerIds" in body;
  const hasFullList = hasExcludedField || hasAllowField;
  const hasIncremental =
    "disableCompanies" in body ||
    "enableCompanies" in body ||
    "disableCrawlerIds" in body ||
    "enableCrawlerIds" in body;
  if (hasFullList && hasIncremental) {
    throw createHttpError(
      "Cannot combine excludedCrawlerIds or allowCrawlerIds with incremental enable/disable flags.",
      400,
      "invalid_bot_settings",
    );
  }
  if (hasAllowField && hasExcludedField) {
    throw createHttpError(
      "Cannot combine allowCrawlerIds with excludedCrawlerIds or excludedAgents.",
      400,
      "invalid_bot_settings",
    );
  }
  if (body.requireAuthToken === true && options?.hasBotToken === false) {
    throw createHttpError(
      "Cannot enable requireAuthToken before configuring a bot traffic token.",
      400,
      "missing_bot_token",
    );
  }

  const current =
    typeof existingJson === "string"
      ? (parseJsonRecord(existingJson) as BotSettingsConfig & { requireAuthToken?: boolean })
      : existingJson && typeof existingJson === "object" && !Array.isArray(existingJson)
        ? ({ ...existingJson } as BotSettingsConfig & { requireAuthToken?: boolean })
        : {};

  const next: Record<string, unknown> = { ...current };
  for (const key of [
    "trackBots",
    "trackAiAnswers",
    "trackSearchIndex",
    "trackTraining",
    "trackOtherCrawlers",
    "requireAuthToken",
  ]) {
    if (key in body) {
      if (typeof body[key] !== "boolean") {
        throw createHttpError(
          `Bot setting "${key}" must be a boolean.`,
          400,
          "invalid_bot_settings",
        );
      }
      next[key] = body[key];
    }
  }

  if (hasExcludedField) {
    const merged: string[] = [];
    const seenLower = new Set<string>();
    for (const field of ["excludedCrawlerIds", "excludedAgents"] as const) {
      if (!(field in body)) continue;
      for (const entry of readCleanBotStringArray(body[field], field)) {
        const canonical = CRAWLER_AGENT_BY_LOWER.get(entry.toLowerCase()) ?? entry;
        const key = canonical.toLowerCase();
        if (!seenLower.has(key)) {
          seenLower.add(key);
          merged.push(canonical);
        }
      }
    }
    next.excludedCrawlerIds = merged;
  } else if (hasAllowField) {
    const allowedEntries = readCleanBotStringArray(body.allowCrawlerIds, "allowCrawlerIds");
    const allowedLower = new Set(
      allowedEntries.map((id) => canonicalizeKnownCrawlerAgent(id, "allowCrawlerIds").toLowerCase()),
    );
    next.excludedCrawlerIds = ALL_CANONICAL_CRAWLER_AGENTS.filter(
      (agent) => !allowedLower.has(agent.toLowerCase()),
    );
  } else if (hasIncremental) {
    const existingList = Array.isArray(current.excludedCrawlerIds)
      ? current.excludedCrawlerIds.filter(
          (item): item is string => typeof item === "string" && item.trim().length > 0,
        )
      : [];
    const excludedByLower = new Map<string, string>();
    for (const item of existingList) {
      const canonical = CRAWLER_AGENT_BY_LOWER.get(item.trim().toLowerCase()) ?? item.trim();
      excludedByLower.set(canonical.toLowerCase(), canonical);
    }

    if ("enableCompanies" in body) {
      for (const company of readCleanBotStringArray(body.enableCompanies, "enableCompanies")) {
        const agents = CRAWLERS_BY_COMPANY_LOWER.get(company.toLowerCase());
        if (!agents) {
          throw createHttpError(
            `Unknown crawler company "${company}" in enableCompanies.`,
            400,
            "invalid_bot_settings",
          );
        }
        for (const agent of agents) {
          excludedByLower.delete(agent.toLowerCase());
        }
      }
    }

    if ("disableCompanies" in body) {
      for (const company of readCleanBotStringArray(body.disableCompanies, "disableCompanies")) {
        const agents = CRAWLERS_BY_COMPANY_LOWER.get(company.toLowerCase());
        if (!agents) {
          throw createHttpError(
            `Unknown crawler company "${company}" in disableCompanies.`,
            400,
            "invalid_bot_settings",
          );
        }
        for (const agent of agents) {
          excludedByLower.set(agent.toLowerCase(), agent);
        }
      }
    }

    if ("enableCrawlerIds" in body) {
      for (const id of readCleanBotStringArray(body.enableCrawlerIds, "enableCrawlerIds")) {
        const canonical = canonicalizeKnownCrawlerAgent(id, "enableCrawlerIds");
        excludedByLower.delete(canonical.toLowerCase());
      }
    }

    if ("disableCrawlerIds" in body) {
      for (const id of readCleanBotStringArray(body.disableCrawlerIds, "disableCrawlerIds")) {
        const canonical = canonicalizeKnownCrawlerAgent(id, "disableCrawlerIds");
        excludedByLower.set(canonical.toLowerCase(), canonical);
      }
    }

    next.excludedCrawlerIds = Array.from(excludedByLower.values());
  }

  return next as BotSettingsConfig & { requireAuthToken?: boolean };
}
