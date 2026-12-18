import type {
  AnalyticsStore,
  AuthAdapter,
  BridgeContext,
  UserBridgeAdapter,
} from "@datafest/core";
import {
  CANONICAL_TOKEN_SCOPES,
  DEFAULT_TIMEZONE,
  SITE_KEY_DEFAULT_SCOPES,
  normalizeTokenScopes,
} from "@datafest/core";
import {
  createHttpError,
  digestApiToken,
  sha256Hex,
  type DataFestFetchHandler,
} from "@datafest/engine";

export const MCP_MAX_INPUT_BYTES = 65_536;
export const MCP_MAX_OUTPUT_BYTES = 1_048_576;
export const OAUTH_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MCP_ORIGIN = "https://mcp.datafest.local";

export interface DataFestMcpToolContext {
  handler?: DataFestFetchHandler;
  baseUrl?: string;
  token?: string;
  cookie?: string;
  defaultWebsiteId?: string;
  store?: AnalyticsStore;
  auth?: AuthAdapter;
  userBridge?: UserBridgeAdapter | null;
  convexActionCtx?: BridgeContext["convexActionCtx"];
  enableAccountsAddon?: boolean;
  publicBaseUrl?: string;
  stdioMode?: boolean;
  nowMs?: () => number;
  fetchImpl?: typeof fetch;
}

export interface DataFestToolExecutionExtra {
  bearerToken?: string;
  cookie?: string;
  requestOrigin?: string;
  isHttpRequest?: boolean;
  httpMethod?: string;
  httpOriginHeader?: string | null;
  secFetchSite?: string | null;
  contentType?: string | null;
}

export interface ResolvedMcpCaller {
  token: string | null;
  tokenType: "account" | "site" | "oauth" | "management" | "notes" | "bot" | "cookie" | "unknown";
  tokenId: string | null;
  ownerUserId: string | null;
  createdByUserId: string | null;
  oauthClientId: string | null;
  oauthConsentId: string | null;
  websiteId: string | null;
  websiteIds: string[];
  permissions: Set<string>;
  authenticated: boolean;
  authError?: string;
  authErrorCode?: string;
}

const SAFE_SECRET_DISPLAY_KEYS = new Set([
  "displayKey",
  "displayToken",
  "keyPrefix",
  "hasToken",
  "configured",
  "idempotencyKey",
  "replayed",
]);

const ONE_TIME_SECRET_LEAF_KEYS = new Set(["token", "key"]);

const ALWAYS_SENSITIVE_KEYS = new Set([
  "token",
  "key",
  "plaintext",
  "secret",
  "webhookSecret",
  "clientSecret",
  "invitationToken",
  "password",
  "passwordHash",
  "publicPassword",
  "publicPasswordHash",
  "apiKey",
  "accessToken",
  "refreshToken",
  "stripeRak",
  "lemonsqueezyApiKey",
  "paddleApiKey",
  "polarAccessToken",
  "digest",
  "tokenDigest",
  "botTokenDigest",
  "tokenHash",
  "invitationTokenHash",
  "credentialsEncrypted",
  "webhookSecretEncrypted",
]);

const SENSITIVE_KEY_PATTERN = /(secret|password|digest|encrypted|tokenHash|invitationToken)/i;

const VISITOR_STRIPPED_KEYS = new Set([
  "profile",
  "prediction",
  "adClickIds",
  "richContext",
  "viewport",
  "email",
  "ip",
  "ipAddress",
  "fingerprint",
  "userAgent",
  "metadata",
]);

const VISITOR_URL_KEYS = new Set([
  "entryPath",
  "lastPath",
  "path",
  "referrer",
  "url",
  "landingPage",
  "externalUrl",
]);

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function assertMcpInputSize(args: unknown): void {
  const serialized = JSON.stringify(args ?? {});
  const bytes = utf8ByteLength(serialized);
  if (bytes > MCP_MAX_INPUT_BYTES) {
    throw createHttpError(
      `Tool input payload (${bytes} bytes) exceeds ${MCP_MAX_INPUT_BYTES} byte (64 KiB) limit.`,
      413,
      "input_too_large",
    );
  }
}

export function normalizeBearerToken(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^Bearer\s+(.+)$/i.exec(trimmed);
  return match && match[1] ? match[1].trim() : trimmed;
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

export function inferTokenTypeFromPrefix(
  rawToken: string,
): ResolvedMcpCaller["tokenType"] {
  if (rawToken.startsWith("dfst_o_")) return "oauth";
  if (rawToken.startsWith("dfst_k_")) return "site";
  if (rawToken.startsWith("dfst_m_")) return "management";
  if (rawToken.startsWith("dfst_a_")) return "notes";
  if (rawToken.startsWith("dfst_b_")) return "bot";
  if (rawToken.startsWith("dfst_t_")) return "account";
  return "unknown";
}

export async function resolveMcpCaller(
  ctx: DataFestMcpToolContext,
  extra?: DataFestToolExecutionExtra,
): Promise<ResolvedMcpCaller> {
  const rawToken = normalizeBearerToken(extra?.bearerToken ?? ctx.token ?? null);
  const cookie = extra?.cookie ?? ctx.cookie ?? null;
  const now = ctx.nowMs ? ctx.nowMs() : Date.now();

  const cookieFailure = (authError: string): ResolvedMcpCaller => ({
    token: null,
    tokenType: "cookie",
    tokenId: null,
    ownerUserId: null,
    createdByUserId: null,
    oauthClientId: null,
    oauthConsentId: null,
    websiteId: ctx.defaultWebsiteId ?? null,
    websiteIds: [],
    permissions: new Set<string>(),
    authenticated: false,
    authError,
    authErrorCode: "invalid_token",
  });

  if (!rawToken) {
    if (cookie) {
      const secFetchSite = extra?.secFetchSite?.trim().toLowerCase() ?? "";
      if (secFetchSite && secFetchSite !== "same-origin") {
        return cookieFailure("Cross-site cookie authentication is forbidden.");
      }
      const originHeader = extra?.httpOriginHeader;
      const expectedBase = extra?.requestOrigin ?? ctx.publicBaseUrl ?? ctx.baseUrl ?? DEFAULT_MCP_ORIGIN;
      let expectedOrigin: string | null = null;
      try {
        expectedOrigin = new URL(expectedBase).origin;
      } catch {
        expectedOrigin = null;
      }
      let originMatched = false;
      if (originHeader !== undefined && originHeader !== null) {
        const trimmedOrigin = originHeader.trim();
        let parsedHeaderOrigin: string | null = null;
        if (trimmedOrigin && trimmedOrigin.toLowerCase() !== "null") {
          try {
            parsedHeaderOrigin = new URL(trimmedOrigin).origin;
          } catch {
            parsedHeaderOrigin = null;
          }
        }
        if (!parsedHeaderOrigin || parsedHeaderOrigin === "null") {
          return cookieFailure("Invalid Origin header on cookie-authenticated MCP request.");
        }
        if (!expectedOrigin || parsedHeaderOrigin !== expectedOrigin) {
          return cookieFailure("Origin mismatch on cookie-authenticated MCP request.");
        }
        originMatched = true;
      }
      if (extra?.isHttpRequest) {
        if (!originMatched && secFetchSite !== "same-origin") {
          return cookieFailure(
            "Cookie-authenticated HTTP MCP requests require matching Origin or Sec-Fetch-Site: same-origin.",
          );
        }
        if ((extra.httpMethod ?? "").toUpperCase() === "POST" && extra.contentType !== undefined) {
          const ct = (extra.contentType ?? "").trim().toLowerCase();
          if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/.test(ct)) {
            return cookieFailure(
              "Cookie-authenticated HTTP MCP POST requests require application/json Content-Type.",
            );
          }
        }
      }
      if (ctx.auth?.resolveOperator) {
        const operator = await ctx.auth.resolveOperator(
          new Request(expectedBase, { headers: { cookie } }),
        );
        if (operator) {
          return {
            token: null,
            tokenType: "cookie",
            tokenId: null,
            ownerUserId: operator.userId,
            createdByUserId: operator.userId,
            oauthClientId: null,
            oauthConsentId: null,
            websiteId: ctx.defaultWebsiteId ?? null,
            websiteIds: [],
            permissions: new Set<string>(CANONICAL_TOKEN_SCOPES),
            authenticated: true,
          };
        }
      }
      return cookieFailure("Invalid or expired session cookie.");
    }
    if (!extra?.isHttpRequest && (ctx.stdioMode === true || (!ctx.auth && Boolean(ctx.defaultWebsiteId)))) {
      return {
        token: null,
        tokenType: "account",
        tokenId: null,
        ownerUserId: null,
        createdByUserId: null,
        oauthClientId: null,
        oauthConsentId: null,
        websiteId: ctx.defaultWebsiteId ?? null,
        websiteIds: ctx.defaultWebsiteId ? [ctx.defaultWebsiteId] : [],
        permissions: new Set<string>(CANONICAL_TOKEN_SCOPES),
        authenticated: true,
      };
    }
    return {
      token: null,
      tokenType: "unknown",
      tokenId: null,
      ownerUserId: null,
      createdByUserId: null,
      oauthClientId: null,
      oauthConsentId: null,
      websiteId: ctx.defaultWebsiteId ?? null,
      websiteIds: [],
      permissions: new Set<string>(),
      authenticated: false,
      authError: "Missing Bearer authentication token.",
      authErrorCode: "unauthorized",
    };
  }

  if (ctx.store) {
    const digest = await digestApiToken(rawToken);
    const apiToken = await ctx.store.findApiTokenByDigest(digest);
    if (apiToken) {
      if (!apiToken.active || apiToken.revokedAt) {
        return {
          token: rawToken,
          tokenType: inferTokenTypeFromPrefix(rawToken),
          tokenId: apiToken.id,
          ownerUserId: apiToken.ownerUserId,
          createdByUserId: apiToken.createdByUserId,
          oauthClientId: null,
          oauthConsentId: apiToken.oauthConsentId ?? null,
          websiteId: apiToken.websiteId ?? null,
          websiteIds: [],
          permissions: new Set<string>(),
          authenticated: false,
          authError: "API token is revoked or inactive.",
          authErrorCode: "invalid_token",
        };
      }

      const tokenType: ResolvedMcpCaller["tokenType"] =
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
      let permissions: Set<string>;
      if (tokenType === "site") {
        const ceiling = new Set<string>(SITE_KEY_DEFAULT_SCOPES);
        const filtered = normalizeTokenScopes(rawPerms).filter(
          (p) => ceiling.has(p) || p === "visitors:details",
        );
        permissions = new Set(rawPerms.length === 0 ? SITE_KEY_DEFAULT_SCOPES : filtered);
      } else {
        permissions = new Set(normalizeTokenScopes(rawPerms));
      }

      const websiteIds = parseJsonStringArray(apiToken.websiteIdsJson);
      if (apiToken.websiteId && !websiteIds.includes(apiToken.websiteId)) {
        websiteIds.unshift(apiToken.websiteId);
      }

      return {
        token: rawToken,
        tokenType,
        tokenId: apiToken.id,
        ownerUserId: apiToken.ownerUserId,
        createdByUserId: apiToken.createdByUserId,
        oauthClientId: null,
        oauthConsentId: apiToken.oauthConsentId ?? null,
        websiteId: apiToken.websiteId ?? null,
        websiteIds,
        permissions,
        authenticated: true,
      };
    }

    const sessionHash = await sha256Hex(rawToken);
    const authSession = await ctx.store.findAuthSessionByTokenHash(sessionHash, "oauth_token");
    if (authSession) {
      if (
        authSession.revokedAt ||
        authSession.expiresAt <= now ||
        (authSession.consentExpiresAt && authSession.consentExpiresAt <= now)
      ) {
        return {
          token: rawToken,
          tokenType: "oauth",
          tokenId: authSession.id,
          ownerUserId: authSession.userId ?? null,
          createdByUserId: authSession.userId ?? null,
          oauthClientId: authSession.clientId ?? null,
          oauthConsentId: authSession.consentId ?? null,
          websiteId: null,
          websiteIds: [],
          permissions: new Set<string>(),
          authenticated: false,
          authError: "OAuth access token is expired or revoked.",
          authErrorCode: "invalid_token",
        };
      }
      const scopes = normalizeTokenScopes(parseJsonStringArray(authSession.scopesJson));
      const websiteIds = parseJsonStringArray(authSession.websiteIdsJson);
      return {
        token: rawToken,
        tokenType: "oauth",
        tokenId: authSession.id,
        ownerUserId: authSession.userId ?? null,
        createdByUserId: authSession.userId ?? null,
        oauthClientId: authSession.clientId ?? "oauth_client",
        oauthConsentId: authSession.consentId ?? authSession.id,
        websiteId: websiteIds.length === 1 ? websiteIds[0]! : null,
        websiteIds,
        permissions: new Set(scopes),
        authenticated: true,
      };
    }

    return {
      token: rawToken,
      tokenType: inferTokenTypeFromPrefix(rawToken),
      tokenId: null,
      ownerUserId: null,
      createdByUserId: null,
      oauthClientId: null,
      oauthConsentId: null,
      websiteId: null,
      websiteIds: [],
      permissions: new Set<string>(),
      authenticated: false,
      authError: "Invalid API or OAuth token.",
      authErrorCode: "invalid_token",
    };
  }

  if (extra?.isHttpRequest) {
    return {
      token: null,
      tokenType: inferTokenTypeFromPrefix(rawToken),
      tokenId: null,
      ownerUserId: null,
      createdByUserId: null,
      oauthClientId: null,
      oauthConsentId: null,
      websiteId: ctx.defaultWebsiteId ?? null,
      websiteIds: [],
      permissions: new Set<string>(),
      authenticated: false,
      authError: "MCP token verification store is required for HTTP requests.",
      authErrorCode: "invalid_token",
    };
  }

  return {
    token: rawToken,
    tokenType: inferTokenTypeFromPrefix(rawToken),
    tokenId: null,
    ownerUserId: null,
    createdByUserId: null,
    oauthClientId: null,
    oauthConsentId: null,
    websiteId: ctx.defaultWebsiteId ?? null,
    websiteIds: [],
    permissions: new Set<string>(),
    authenticated: true,
  };
}

export function buildWwwAuthenticateHeader(
  origin: string,
  options?: { error?: string; errorDescription?: string; scope?: string },
): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const parts = [`Bearer resource_metadata="${cleanOrigin}/.well-known/oauth-protected-resource"`];
  if (options?.error) parts.push(`error="${options.error}"`);
  if (options?.errorDescription) {
    parts.push(`error_description="${options.errorDescription.replace(/"/g, "'")}"`);
  }
  if (options?.scope) parts.push(`scope="${options.scope}"`);
  return parts.join(", ");
}

export function callerHasScope(caller: ResolvedMcpCaller, scope: string): boolean {
  if (scope === "*") {
    return false;
  }
  return caller.permissions.has(scope);
}

export function assertCallerScopes(
  caller: ResolvedMcpCaller,
  requiredScopes: readonly string[],
  origin: string,
): { ok: true } | { ok: false; message: string; wwwAuthenticate: string } {
  if (!caller.authenticated) {
    return {
      ok: false,
      message: caller.authError ?? "Authentication required. Supply a valid DataFest API or OAuth Bearer token.",
      wwwAuthenticate: buildWwwAuthenticateHeader(origin, {
        error: "invalid_token",
        errorDescription: caller.authError ?? "Missing or invalid token",
      }),
    };
  }

  if (caller.permissions.size === 0 && caller.tokenId === null && caller.tokenType !== "cookie") {
    return { ok: true };
  }

  const missing = requiredScopes.filter((s) => !callerHasScope(caller, s));
  if (missing.length > 0) {
    const scopeStr = missing.join(" ");
    return {
      ok: false,
      message: `Insufficient scope: requires [${missing.join(", ")}]. Re-authorize or mint a token with these permissions.`,
      wwwAuthenticate: buildWwwAuthenticateHeader(origin, {
        error: "insufficient_scope",
        errorDescription: `Missing required scope: ${scopeStr}`,
        scope: scopeStr,
      }),
    };
  }

  return { ok: true };
}

export async function assertSiteMembershipForCaller(
  ctx: DataFestMcpToolContext,
  caller: ResolvedMcpCaller,
  websiteId: string,
): Promise<void> {
  if (!ctx.store || !caller.ownerUserId) return;
  if (caller.websiteId && caller.websiteId !== websiteId) {
    throw createHttpError(
      `Token is restricted to website "${caller.websiteId}" and cannot access "${websiteId}".`,
      403,
      "forbidden",
    );
  }
  if (caller.websiteIds.length > 0 && !caller.websiteIds.includes(websiteId)) {
    throw createHttpError(
      `Token authorization does not include website "${websiteId}".`,
      403,
      "forbidden",
    );
  }
  const website = await ctx.store.getWebsiteById(websiteId);
  if (!website) {
    throw createHttpError(`Website "${websiteId}" not found.`, 404, "not_found");
  }
  if (website.ownerUserId === caller.ownerUserId) return;
  const members = await ctx.store.listWebsiteMembers(website.websiteId);
  const activeMember = members.find(
    (m) => m.userId === caller.ownerUserId && m.status === "active",
  );
  if (!activeMember) {
    throw createHttpError(
      `Authenticated user is no longer an active member of website "${websiteId}".`,
      403,
      "forbidden",
    );
  }
}

export function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableJsonStringify(v)}`)
    .join(",")}}`;
}

export async function checkOrReplayOAuthWriteIdempotency(
  ctx: DataFestMcpToolContext,
  caller: ResolvedMcpCaller,
  toolName: string,
  argsWithoutControls: Record<string, unknown>,
  idempotencyKey: string,
): Promise<
  | { hit: false; argsHash: string; userId: string; clientId: string; consentId: string }
  | { hit: true; conflict: true; message: string }
  | { hit: true; conflict: false; cachedPayload: unknown }
> {
  const userId = caller.ownerUserId ?? "oauth_user";
  const clientId = caller.oauthClientId ?? "oauth_client";
  const consentId = caller.oauthConsentId ?? caller.tokenId ?? "oauth_consent";
  const argsHash = await sha256Hex(
    stableJsonStringify({ tool: toolName, args: argsWithoutControls }),
  );
  if (!ctx.store) {
    return { hit: false, argsHash, userId, clientId, consentId };
  }

  const now = ctx.nowMs ? ctx.nowMs() : Date.now();
  const idemHash = `idem:${await sha256Hex(`${userId}:${clientId}:${consentId}:${idempotencyKey}`)}`;
  const existing = await ctx.store.findAuthSessionByTokenHash(
    idemHash,
    "oauth_write_idempotency",
  );
  if (existing && existing.expiresAt > now) {
    if (existing.argsHash !== argsHash) {
      return {
        hit: true,
        conflict: true,
        message: `Conflict (409): idempotencyKey "${idempotencyKey}" was already used with different arguments.`,
      };
    }
    let parsed: unknown = {};
    try {
      parsed = existing.cachedResultJson ? JSON.parse(existing.cachedResultJson) : {};
    } catch {
      parsed = {};
    }
    return { hit: true, conflict: false, cachedPayload: parsed };
  }

  return { hit: false, argsHash, userId, clientId, consentId };
}

export async function persistOAuthWriteIdempotency(
  ctx: DataFestMcpToolContext,
  params: {
    userId: string;
    clientId: string;
    consentId: string;
    idempotencyKey: string;
    argsHash: string;
    safeNonSecretPayload: unknown;
  },
): Promise<{ status: "recorded" | "replay" | "conflict"; cachedPayload?: unknown }> {
  if (!ctx.store) {
    return { status: "recorded" };
  }
  const now = ctx.nowMs ? ctx.nowMs() : Date.now();
  const outcome = await ctx.store.recordOAuthWriteIdempotency({
    userId: params.userId,
    clientId: params.clientId,
    consentId: params.consentId,
    idempotencyKey: params.idempotencyKey,
    argsHash: params.argsHash,
    cachedResultJson: JSON.stringify(params.safeNonSecretPayload),
    expiresAt: now + OAUTH_IDEMPOTENCY_TTL_MS,
    nowMs: now,
  });
  if (outcome.status === "replay") {
    let cachedPayload: unknown = {};
    try {
      cachedPayload = outcome.cachedResultJson ? JSON.parse(outcome.cachedResultJson) : {};
    } catch {
      cachedPayload = {};
    }
    return { status: "replay", cachedPayload };
  }
  return { status: outcome.status };
}

export function sanitizeMcpOutput(
  value: unknown,
  options: { allowOneTimeSecret?: boolean; bearerToken?: string | null; keyPath?: string[] } = {},
): unknown {
  const path = options.keyPath ?? [];
  const bearerToken = options.bearerToken ?? null;

  if (typeof value === "string") {
    if (bearerToken && bearerToken.length >= 8 && value.includes(bearerToken)) {
      return value.split(bearerToken).join("[REDACTED]");
    }
    return value;
  }

  if (value === null || typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item, idx) =>
      sanitizeMcpOutput(item, {
        ...options,
        keyPath: [...path, String(idx)],
      }),
    );
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SAFE_SECRET_DISPLAY_KEYS.has(k)) {
      out[k] = sanitizeMcpOutput(v, { ...options, keyPath: [...path, k] });
      continue;
    }

    const isOneTimeAllowedHere =
      options.allowOneTimeSecret === true &&
      ONE_TIME_SECRET_LEAF_KEYS.has(k) &&
      (path.length === 0 || (path.length === 1 && path[0] === "data"));

    if (!isOneTimeAllowedHere && (ALWAYS_SENSITIVE_KEYS.has(k) || SENSITIVE_KEY_PATTERN.test(k))) {
      out[k] = "[REDACTED]";
      continue;
    }

    out[k] = sanitizeMcpOutput(v, { ...options, keyPath: [...path, k] });
  }
  return out;
}

export function stripUrlQueryAndHash(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const qIdx = trimmed.indexOf("?");
  const hIdx = trimmed.indexOf("#");
  const cut =
    qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx;
  return cut >= 0 ? trimmed.slice(0, cut) || "/" : trimmed;
}

function scrubVisitorRecord(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (VISITOR_STRIPPED_KEYS.has(k)) continue;
    if (VISITOR_URL_KEYS.has(k)) {
      out[k] = stripUrlQueryAndHash(v);
      continue;
    }
    if (k === "identity" && v && typeof v === "object" && !Array.isArray(v)) {
      const idObj = scrubVisitorRecord(v as Record<string, unknown>);
      for (const dimKey of ["device", "browser", "os"]) {
        const val = idObj[dimKey];
        if (val && typeof val === "object" && !Array.isArray(val)) {
          const rec = val as Record<string, unknown>;
          idObj[dimKey] = rec.type ?? rec.name ?? null;
        }
      }
      out[k] = idObj;
      continue;
    }
    if (k === "timeline" && v && typeof v === "object" && !Array.isArray(v)) {
      const tl = v as Record<string, unknown>;
      out[k] = {
        ...tl,
        events: Array.isArray(tl.events)
          ? tl.events.map((ev) =>
              ev && typeof ev === "object" && !Array.isArray(ev)
                ? scrubVisitorRecord(ev as Record<string, unknown>)
                : ev,
            )
          : tl.events,
      };
      continue;
    }
    out[k] = v;
  }
  return out;
}

export function applyVisitorPrivacyFilter(
  payload: unknown,
  includeDetails: boolean,
): unknown {
  if (includeDetails || !payload || typeof payload !== "object") {
    return payload;
  }
  const obj = payload as Record<string, unknown>;
  if (Array.isArray(obj.data)) {
    return {
      ...obj,
      data: obj.data.map((row) =>
        row && typeof row === "object" && !Array.isArray(row)
          ? scrubVisitorRecord(row as Record<string, unknown>)
          : row,
      ),
    };
  }
  if (obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)) {
    return {
      ...obj,
      data: scrubVisitorRecord(obj.data as Record<string, unknown>),
    };
  }
  return scrubVisitorRecord(obj);
}

export function applyRealtimeMapPrivacyFilter(
  payload: unknown,
  aggregateToBuckets: boolean,
): unknown {
  if (!aggregateToBuckets || !payload || typeof payload !== "object") {
    return payload;
  }
  const root = payload as Record<string, unknown>;
  const data =
    root.data && typeof root.data === "object" && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : root;

  const bucketMap = new Map<
    string,
    { latitude: number; longitude: number; country: string; visitors: number }
  >();
  const countryCounts = new Map<string, number>();

  if (Array.isArray(data.buckets)) {
    for (const raw of data.buckets) {
      if (!raw || typeof raw !== "object") continue;
      const b = raw as Record<string, unknown>;
      const cc = String(b.country ?? "XX").toUpperCase();
      const lat = Math.round(Number(b.latitude ?? 0) * 10) / 10;
      const lng = Math.round(Number(b.longitude ?? 0) * 10) / 10;
      const vis = Math.max(0, Number(b.visitors ?? 0));
      const key = `${cc}:${lat}:${lng}`;
      const existing = bucketMap.get(key);
      if (existing) existing.visitors += vis;
      else bucketMap.set(key, { latitude: lat, longitude: lng, country: cc, visitors: vis });
    }
    if (Array.isArray(data.countries)) {
      for (const raw of data.countries) {
        if (!raw || typeof raw !== "object") continue;
        const c = raw as Record<string, unknown>;
        const cc = String(c.country ?? "XX").toUpperCase();
        countryCounts.set(cc, (countryCounts.get(cc) ?? 0) + Math.max(0, Number(c.visitors ?? 0)));
      }
    }
  } else if (Array.isArray(data.visitors)) {
    for (const raw of data.visitors) {
      if (!raw || typeof raw !== "object") continue;
      const v = raw as Record<string, unknown>;
      const cc = String(v.country ?? "XX").toUpperCase();
      const lat = Math.round(Number(v.latitude ?? 0) * 10) / 10;
      const lng = Math.round(Number(v.longitude ?? 0) * 10) / 10;
      countryCounts.set(cc, (countryCounts.get(cc) ?? 0) + 1);
      const key = `${cc}:${lat}:${lng}`;
      const existing = bucketMap.get(key);
      if (existing) existing.visitors += 1;
      else bucketMap.set(key, { latitude: lat, longitude: lng, country: cc, visitors: 1 });
    }
  }

  const aggregated = {
    count:
      typeof data.count === "number"
        ? data.count
        : [...countryCounts.values()].reduce((acc, n) => acc + n, 0),
    buckets: [...bucketMap.values()],
    countries: [...countryCounts.entries()].map(([country, visitors]) => ({
      country,
      visitors,
    })),
    at: data.at ?? null,
    aggregated: true,
  };

  if (root.data && typeof root.data === "object") {
    return {
      status: root.status ?? "success",
      data: aggregated,
    };
  }
  return aggregated;
}

export function enforceMcpOutputCap(payload: unknown): { text: string; data: unknown } {
  let candidate = payload;
  let text = JSON.stringify(candidate);
  if (utf8ByteLength(text) <= MCP_MAX_OUTPUT_BYTES) {
    return { text, data: candidate };
  }

  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    const obj = candidate as Record<string, unknown>;
    const arrayKey = Array.isArray(obj.data)
      ? "data"
      : Array.isArray(obj.rows)
        ? "rows"
        : Array.isArray(obj.accounts)
          ? "accounts"
          : null;
    if (arrayKey) {
      const items = obj[arrayKey] as unknown[];
      let lo = 0;
      let hi = items.length;
      let best: Record<string, unknown> | null = null;
      let bestText = "";
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const attempt: Record<string, unknown> = {
          ...obj,
          [arrayKey]: items.slice(0, mid),
          truncated: true,
          truncatedFrom: items.length,
          truncatedTo: mid,
          maxOutputBytes: MCP_MAX_OUTPUT_BYTES,
        };
        const attemptText = JSON.stringify(attempt);
        if (utf8ByteLength(attemptText) <= MCP_MAX_OUTPUT_BYTES) {
          best = attempt;
          bestText = attemptText;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (best) {
        return { text: bestText, data: best };
      }
    }
  }

  throw createHttpError(
    `Tool response exceeds ${MCP_MAX_OUTPUT_BYTES} byte (1 MiB) MCP output limit. Narrow the time window, add filters, or lower limit.`,
    413,
    "output_too_large",
  );
}

export async function dispatchDataFestRest(
  ctx: DataFestMcpToolContext,
  extra: DataFestToolExecutionExtra | undefined,
  options: {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    headers?: Record<string, string>;
  },
): Promise<{ status: number; ok: boolean; payload: unknown }> {
  const origin = (ctx.baseUrl ?? extra?.requestOrigin ?? DEFAULT_MCP_ORIGIN).replace(/\/+$/, "");
  const url = new URL(`${origin}${options.path.startsWith("/") ? options.path : `/${options.path}`}`);
  if (options.query) {
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== "") {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const headers = new Headers();
  const bearer = normalizeBearerToken(extra?.bearerToken ?? ctx.token ?? null);
  const cookie = extra?.cookie ?? ctx.cookie ?? null;
  if (bearer) {
    headers.set("authorization", `Bearer ${bearer}`);
  }
  if (cookie) {
    headers.set("cookie", cookie);
  }
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      headers.set(k, v);
    }
  }

  let bodyText: string | undefined;
  if (options.body !== undefined && options.method !== "GET" && options.method !== "DELETE") {
    headers.set("content-type", "application/json");
    bodyText = JSON.stringify(options.body);
  } else if (options.body !== undefined && options.method === "DELETE") {
    headers.set("content-type", "application/json");
    bodyText = JSON.stringify(options.body);
  }

  const req = new Request(url.toString(), {
    method: options.method,
    headers,
    body: bodyText,
  });

  let res: Response;
  if (ctx.handler) {
    res = await ctx.handler(req);
  } else if (ctx.baseUrl) {
    const fetchFn = ctx.fetchImpl ?? fetch;
    res = await fetchFn(req);
  } else {
    throw createHttpError(
      "No DataFest handler or baseUrl configured for MCP execution.",
      500,
      "mcp_misconfigured",
    );
  }

  const rawText = await res.text();
  let parsed: unknown = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = { raw: rawText };
    }
  }
  return { status: res.status, ok: res.ok, payload: parsed };
}

export function extractRestErrorMessage(status: number, payload: unknown): {
  code?: string;
  message: string;
} {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>;
    const errObj =
      rec.error && typeof rec.error === "object" && !Array.isArray(rec.error)
        ? (rec.error as Record<string, unknown>)
        : null;
    const msg =
      (errObj && typeof errObj.message === "string" && errObj.message) ||
      (typeof rec.message === "string" && rec.message) ||
      (typeof rec.error_description === "string" && rec.error_description) ||
      (typeof rec.error === "string" && rec.error) ||
      `HTTP ${status}`;
    const code =
      (errObj && typeof errObj.code === "string" && errObj.code) ||
      (typeof rec.code === "string" && rec.code) ||
      (typeof rec.error === "string" && rec.error) ||
      undefined;
    return { code, message: msg };
  }
  return { message: `DataFest API returned HTTP ${status}.` };
}

export async function resolveWebsiteIdForTool(
  ctx: DataFestMcpToolContext,
  extra: DataFestToolExecutionExtra | undefined,
  caller: ResolvedMcpCaller,
  explicitWebsiteId?: string,
): Promise<string> {
  if (explicitWebsiteId && explicitWebsiteId.trim()) {
    return explicitWebsiteId.trim();
  }
  if (ctx.defaultWebsiteId && ctx.defaultWebsiteId.trim()) {
    return ctx.defaultWebsiteId.trim();
  }
  if (caller.websiteId) {
    return caller.websiteId;
  }
  if (caller.websiteIds.length === 1 && caller.websiteIds[0]) {
    return caller.websiteIds[0];
  }

  if (ctx.store && caller.ownerUserId) {
    const sites = await ctx.store.listWebsitesForUser(caller.ownerUserId);
    const filtered =
      caller.websiteIds.length > 0
        ? sites.filter((s) => caller.websiteIds.includes(s.websiteId))
        : sites;
    if (filtered.length === 1 && filtered[0]) {
      return filtered[0].websiteId;
    }
    if (filtered.length === 0) {
      throw createHttpError(
        "No accessible websites found for this credential. Create one first with datafest_websites_create.",
        404,
        "no_websites",
      );
    }
    const choices = filtered.map((s) => `${s.websiteId} (${s.domain})`).join(", ");
    throw createHttpError(
      `Multiple websites are accessible; pass websiteId explicitly. Available: ${choices}`,
      400,
      "website_id_required",
    );
  }

  const listRes = await dispatchDataFestRest(ctx, extra, {
    method: "GET",
    path: "/api/v1/admin/websites",
  });
  if (listRes.ok && listRes.payload && typeof listRes.payload === "object") {
    const rows = (listRes.payload as { data?: unknown }).data;
    if (Array.isArray(rows)) {
      if (rows.length === 1 && rows[0] && typeof rows[0] === "object") {
        const w = rows[0] as Record<string, unknown>;
        const wid = String(w.websiteId ?? w.id ?? "").trim();
        if (wid) return wid;
      }
      if (rows.length > 1) {
        const choices = rows
          .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
          .map((w) => `${String(w.websiteId ?? w.id ?? "")} (${String(w.domain ?? "")})`)
          .join(", ");
        throw createHttpError(
          `Multiple websites are accessible; pass websiteId explicitly. Available: ${choices}`,
          400,
          "website_id_required",
        );
      }
    }
  }

  throw createHttpError(
    `websiteId is required (pass websiteId explicitly or set default website). Default timezone context: ${DEFAULT_TIMEZONE}.`,
    400,
    "website_id_required",
  );
}
