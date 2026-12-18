import {
  DEFAULT_TIMEZONE,
  SITE_KEY_DEFAULT_SCOPES,
  UUID_RE,
  assertValidTokenScopes,
  isValidGoalColor,
  isValidTimeZone,
  normalizeExclusion,
  normalizeMentionKeywords,
  validateFunnelSteps,
} from "@datafest/core";
import type {
  AlertDestinationType,
  AlertTrigger,
  AnalyticsFilter,
  BotSettingsConfig,
  ExclusionsConfig,
  ExternalSourceProviderId,
  IntegrationProviderId,
  PaymentProviderId,
  WebsiteRole,
} from "@datafest/core";
import { normalizeAlertCounters, saveAlertWithGuard } from "./alerts";
import { connectSourceIntegration, syncSourceIntegration } from "./connectors";
import {
  createHttpError,
  decryptSecretWithAad,
  digestApiToken,
  encryptSecretWithAad,
  integrationAad,
  maskApiToken,
  randomUuid,
  requireCurrencyCode,
  sha256Hex,
} from "./crypto";
import { rescaleWebsiteCurrency } from "./fx";
import { getPaymentAdapter, processPaymentEvents } from "./payments";
import {
  applyBotSettingsPatch,
  assertPermission,
  authenticateBearerToken,
  generateOpaqueApiKey,
  handleAuthorizedError,
  parseBoundedInt,
  parseJsonRecord,
  parseRestWindow,
  parseTimezoneParam,
  readJsonBody,
  rejectDuplicateOrUnknownParams,
  resolveAuthorizedWebsiteForToken,
  sanitizeNoSecretsResponse,
  tokenPrefixForScope,
  withRateLimit,
  type EngineContext,
  type ResolvedBearerAuth,
} from "./routerShared";

const MAX_ACCOUNT_TOKENS = 20;
const MAX_SITE_API_KEYS = 10;
const SITE_KEY_ALLOWED_SCOPES = [...SITE_KEY_DEFAULT_SCOPES, "visitors:details"] as const;

function validateTokenScopeRequest(
  rawPerms: string[],
  auth: ResolvedBearerAuth,
  options: { allowlist?: readonly string[]; enforceCallerCeiling?: boolean } = {},
): string[] {
  if (rawPerms.length === 0) {
    throw Object.assign(
      createHttpError("At least one valid permission scope is required.", 400, "invalid_scope"),
      { rateLimit: auth.rateLimit },
    );
  }
  let validated: string[];
  try {
    validated = assertValidTokenScopes(rawPerms, { allowlist: options.allowlist });
  } catch (err) {
    throw Object.assign(
      createHttpError(err instanceof Error ? err.message : "Invalid token scope.", 400, "invalid_scope"),
      { rateLimit: auth.rateLimit },
    );
  }
  if (options.enforceCallerCeiling !== false) {
    const disallowed = validated.filter((perm) => !auth.permissions.has(perm));
    if (disallowed.length > 0) {
      throw Object.assign(
        createHttpError(
          `Cannot mint token with permissions exceeding caller ceiling: [${disallowed.join(", ")}].`,
          403,
          "insufficient_scope",
        ),
        { rateLimit: auth.rateLimit },
      );
    }
  }
  return validated;
}

function getAuthAllowedWebsiteIds(auth: ResolvedBearerAuth): string[] {
  const out = new Set<string>(auth.websiteIds);
  if (auth.websiteId) out.add(auth.websiteId);
  return [...out];
}

const SOURCE_PROVIDERS = new Set<string>(["gsc", "meta_ads", "github", "x", "reddit"]);
const PAYMENT_PROVIDERS = new Set<string>([
  "stripe",
  "lemonsqueezy",
  "polar",
  "paddle",
  "square",
  "shopify",
  "woocommerce",
  "generic",
]);

function assertNotSiteOrManagementToken(auth: ResolvedBearerAuth): void {
  if (auth.tokenType === "site") {
    throw Object.assign(
      createHttpError("Website API keys are not permitted on /api/v1/admin endpoints.", 403, "forbidden"),
      { rateLimit: auth.rateLimit },
    );
  }
  if (auth.tokenType === "management" || auth.tokenType === "bot") {
    throw Object.assign(
      createHttpError("Token type is not permitted on /api/v1/admin endpoints.", 403, "forbidden"),
      { rateLimit: auth.rateLimit },
    );
  }
}

function assertAllowedForPath(auth: ResolvedBearerAuth, isNotesRoute: boolean): void {
  assertNotSiteOrManagementToken(auth);
  if (auth.tokenType === "notes" && !isNotesRoute) {
    throw Object.assign(
      createHttpError("Notes tokens can only access /notes endpoints.", 403, "forbidden"),
      { rateLimit: auth.rateLimit },
    );
  }
}

function parseArray(raw?: string | null): unknown[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseTokenWebsiteIds(raw?: string | null): string[] {
  return parseArray(raw).filter(
    (w): w is string => typeof w === "string" && w.trim().length > 0,
  );
}

function isTokenWithinCallerWebsites(
  websiteIdsJson: string | null | undefined,
  callerAllowedSites: string[],
): boolean {
  if (callerAllowedSites.length === 0) return true;
  const allowedSet = new Set(callerAllowedSites);
  const targetSites = parseTokenWebsiteIds(websiteIdsJson);
  return targetSites.length > 0 && targetSites.every((wid) => allowedSet.has(wid));
}

function slugifyFunnelName(name: string): string {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "funnel";
}

function sanitizeIntegrationSummary(conn: {
  id: string;
  websiteId: string;
  provider: IntegrationProviderId;
  category: string;
  connected: boolean;
  configJson?: string | null;
  currency?: string | null;
  keyExpiresAt?: number | null;
  lastSyncedAt?: number | null;
  lastSyncCursor?: string | null;
  lastSyncStatus?: string | null;
  lastSyncError?: string | null;
  createdAt: number;
  updatedAt: number;
}) {
  return {
    id: conn.id,
    websiteId: conn.websiteId,
    provider: conn.provider,
    category: conn.category,
    connected: conn.connected,
    config: parseJsonRecord(conn.configJson),
    currency: conn.currency ?? null,
    keyExpiresAt: conn.keyExpiresAt ?? null,
    lastSyncedAt: conn.lastSyncedAt ?? null,
    lastSyncStatus: conn.lastSyncStatus ?? null,
    lastSyncError: conn.lastSyncError ?? null,
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt,
  };
}

export async function handleAdminRestApi(
  ctx: EngineContext,
  req: Request,
  url: URL,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/api/v1/admin/")) {
    return null;
  }

  const subPath = url.pathname.slice("/api/v1/admin/".length);
  const method = req.method;

  if (subPath === "access-tokens" || subPath.startsWith("access-tokens/")) {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertAllowedForPath(auth, false);

      if (subPath === "access-tokens" && method === "GET") {
        assertPermission(auth, "access-tokens:read");
        const callerAllowedSites = getAuthAllowedWebsiteIds(auth);
        const tokens = await ctx.store.listApiTokens({
          ownerUserId: auth.ownerUserId,
          scope: "account",
          oauthConsentId: auth.oauthConsentId ?? undefined,
        });
        const filtered = tokens
          .filter((t) => !auth.oauthConsentId || t.oauthConsentId === auth.oauthConsentId)
          .filter((t) => isTokenWithinCallerWebsites(t.websiteIdsJson, callerAllowedSites))
          .map((t) => ({
            id: t.id,
            name: t.name ?? null,
            displayKey: t.displayKey,
            permissions: parseArray(t.permissionsJson),
            websiteIds: parseArray(t.websiteIdsJson),
            oauthConsentId: t.oauthConsentId ?? null,
            active: t.active,
            usageCount: t.usageCount,
            lastUsedAt: t.lastUsedAt ?? null,
            createdAt: t.createdAt,
            revokedAt: t.revokedAt ?? null,
          }));
        return withRateLimit(auth, { status: "success", data: filtered });
      }

      if (subPath === "access-tokens" && method === "POST") {
        assertPermission(auth, "access-tokens:write");
        const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
        const existing = await ctx.store.listApiTokens({
          ownerUserId: auth.ownerUserId,
          scope: "account",
        });
        const activeCount = existing.filter((t) => t.active && !t.revokedAt).length;
        if (activeCount >= MAX_ACCOUNT_TOKENS) {
          throw Object.assign(
            createHttpError(
              `Maximum of ${MAX_ACCOUNT_TOKENS} active account tokens reached.`,
              400,
              "token_limit_reached",
            ),
            { rateLimit: auth.rateLimit },
          );
        }
        let rawPerms: string[];
        if (body.permissions === undefined) {
          rawPerms = ["analytics:read"];
        } else if (Array.isArray(body.permissions)) {
          const validStrings = body.permissions.filter((p): p is string => typeof p === "string");
          if (validStrings.length !== body.permissions.length) {
            throw Object.assign(
              createHttpError("permissions entries must be non-empty scope strings.", 400, "invalid_scope"),
              { rateLimit: auth.rateLimit },
            );
          }
          rawPerms = validStrings;
        } else {
          throw Object.assign(
            createHttpError("permissions must be an array of scope strings.", 400, "invalid_scope"),
            { rateLimit: auth.rateLimit },
          );
        }
        const permissions = validateTokenScopeRequest(rawPerms, auth, {
          enforceCallerCeiling: true,
        });

        let websiteIds: string[];
        if (body.websiteIds === undefined) {
          websiteIds = [];
        } else if (Array.isArray(body.websiteIds)) {
          const cleanSites = body.websiteIds.filter(
            (w): w is string => typeof w === "string" && w.trim().length > 0,
          );
          if (cleanSites.length !== body.websiteIds.length) {
            throw Object.assign(
              createHttpError("websiteIds must contain valid string website IDs.", 400, "bad_request"),
              { rateLimit: auth.rateLimit },
            );
          }
          websiteIds = [...new Set(cleanSites.map((w) => w.trim()))];
        } else {
          throw Object.assign(
            createHttpError("websiteIds must be an array of strings.", 400, "bad_request"),
            { rateLimit: auth.rateLimit },
          );
        }

        const callerAllowedSites = getAuthAllowedWebsiteIds(auth);
        if (callerAllowedSites.length > 0) {
          if (websiteIds.length === 0) {
            throw Object.assign(
              createHttpError(
                "Site-scoped callers cannot mint all-sites access tokens; specify authorized websiteIds.",
                403,
                "forbidden",
              ),
              { rateLimit: auth.rateLimit },
            );
          }
          const allowedSet = new Set(callerAllowedSites);
          const disallowedSites = websiteIds.filter((wid) => !allowedSet.has(wid));
          if (disallowedSites.length > 0) {
            throw Object.assign(
              createHttpError(
                `Cannot mint token for unauthorized websiteIds: [${disallowedSites.join(", ")}].`,
                403,
                "forbidden",
              ),
              { rateLimit: auth.rateLimit },
            );
          }
        }
        for (const wid of websiteIds) {
          await resolveAuthorizedWebsiteForToken(ctx, auth, wid, { allowSiteKey: false });
        }
        const rawKey = generateOpaqueApiKey("dfst_t_");
        const digest = await digestApiToken(rawKey);
        const created = await ctx.store.createApiToken({
          ownerUserId: auth.ownerUserId,
          createdByUserId: auth.createdByUserId,
          oauthConsentId: auth.oauthConsentId,
          scope: "account",
          websiteIds,
          permissions,
          name: typeof body.name === "string" ? body.name.trim().slice(0, 120) : "Access Token",
          keyPrefix: "dfst_t_",
          displayKey: maskApiToken(rawKey),
          digest,
        });
        return withRateLimit(
          auth,
          {
            status: "success",
            data: {
              id: created.id,
              name: created.name,
              displayKey: created.displayKey,
              token: rawKey,
              permissions,
              websiteIds,
              createdAt: created.createdAt,
            },
          },
          201,
        );
      }

      if (subPath.startsWith("access-tokens/") && method === "DELETE") {
        assertPermission(auth, "access-tokens:write");
        const tokenId = decodeURIComponent(subPath.slice("access-tokens/".length)).trim();
        const existing = await ctx.store.listApiTokens({
          ownerUserId: auth.ownerUserId,
          scope: "account",
        });
        const target = existing.find((t) => t.id === tokenId);
        if (!target) {
          throw Object.assign(createHttpError("Token not found.", 404, "not_found"), {
            rateLimit: auth.rateLimit,
          });
        }
        if (auth.oauthConsentId && target.oauthConsentId !== auth.oauthConsentId) {
          throw Object.assign(
            createHttpError("Cannot revoke token outside granted OAuth consent.", 403, "forbidden"),
            { rateLimit: auth.rateLimit },
          );
        }
        const callerAllowedSites = getAuthAllowedWebsiteIds(auth);
        if (!isTokenWithinCallerWebsites(target.websiteIdsJson, callerAllowedSites)) {
          throw Object.assign(
            createHttpError(
              "Cannot revoke access token outside caller allowed websiteIds.",
              403,
              "forbidden",
            ),
            { rateLimit: auth.rateLimit },
          );
        }
        await ctx.store.revokeApiToken(tokenId, auth.ownerUserId);
        return withRateLimit(auth, { status: "success", data: { revoked: true, id: tokenId } });
      }
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath === "account") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertAllowedForPath(auth, false);
      if (method === "GET") {
        assertPermission(auth, "account:read");
        const op = await ctx.auth.getOperatorById(auth.ownerUserId);
        if (!op) {
          throw Object.assign(createHttpError("Operator not found.", 404, "not_found"), {
            rateLimit: auth.rateLimit,
          });
        }
        return withRateLimit(auth, {
          status: "success",
          data: {
            id: op.userId,
            email: op.email,
            name: op.name ?? null,
            image: op.imageUrl ?? null,
            createdAt: op.createdAt ?? null,
          },
        });
      }
      if (method === "PUT" || method === "PATCH") {
        assertPermission(auth, "account:write");
        const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
        const patch: { name?: string | null; imageUrl?: string | null } = {};
        if ("name" in body) {
          patch.name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : null;
        }
        if ("image" in body || "imageUrl" in body) {
          const img = body.image ?? body.imageUrl;
          patch.imageUrl = typeof img === "string" ? img.trim().slice(0, 250) : null;
        }
        const updated = await ctx.auth.updateOperatorProfile(auth.ownerUserId, patch);
        if (!updated) {
          throw Object.assign(createHttpError("Operator not found.", 404, "not_found"), {
            rateLimit: auth.rateLimit,
          });
        }
        return withRateLimit(auth, {
          status: "success",
          data: {
            id: updated.userId,
            email: updated.email,
            name: updated.name ?? null,
            image: updated.imageUrl ?? null,
            createdAt: updated.createdAt ?? null,
          },
        });
      }
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath === "bot-traffic/usage" && method === "GET") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertAllowedForPath(auth, false);
      assertPermission(auth, "account-usage:read");
      if (auth.websiteId !== null || auth.websiteIds.length > 0) {
        throw Object.assign(
          createHttpError(
            "Bot traffic usage requires full-account owner token scope.",
            403,
            "forbidden",
          ),
          { rateLimit: auth.rateLimit },
        );
      }
      rejectDuplicateOrUnknownParams(url, new Set(["startAt", "endAt", "start", "end", "timezone"]));
      const now = ctx.nowMs();
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), DEFAULT_TIMEZONE);
      const win = parseRestWindow(url, tz, now, { maxDays: 366, defaultDays: 30 });
      const sites = (await ctx.store.listWebsitesForUser(auth.ownerUserId)).filter(
        (s) => s.ownerUserId === auth.ownerUserId,
      );
      let totalRequests = 0;
      const byWebsite: Array<{ websiteId: string; domain: string; requestCount: number }> = [];
      for (const site of sites) {
        const res = await ctx.store.queryBotTraffic({
          websiteId: site.websiteId,
          startAt: win.startAt!,
          endAtExclusive: win.endAtExclusive!,
          timezone: site.timezone,
          interval: "day",
        });
        totalRequests += res.summary.requestCount;
        byWebsite.push({
          websiteId: site.websiteId,
          domain: site.domain,
          requestCount: res.summary.requestCount,
        });
      }
      return withRateLimit(auth, {
        status: "success",
        data: {
          totalRequests,
          websites: byWebsite,
          startAt: win.startAt,
          endAt: win.endAtExclusive,
        },
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath === "websites") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertAllowedForPath(auth, false);
      if (method === "GET") {
        assertPermission(auth, "websites:read");
        const list = await ctx.store.listWebsitesForUser(auth.ownerUserId);
        const visible =
          auth.websiteIds.length > 0
            ? list.filter((w) => auth.websiteIds.includes(w.websiteId))
            : list;
        return withRateLimit(auth, {
          status: "success",
          data: visible.map((w) => sanitizeNoSecretsResponse(w)),
        });
      }
      if (method === "POST") {
        assertPermission(auth, "websites:write");
        if (auth.websiteIds.length > 0 || auth.websiteId !== null) {
          throw Object.assign(
            createHttpError("Site-restricted tokens cannot create new websites.", 403, "forbidden"),
            { rateLimit: auth.rateLimit },
          );
        }
        const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
        const domain = typeof body.domain === "string" ? body.domain.trim().toLowerCase() : "";
        if (!domain) {
          throw createHttpError("domain is required.", 400, "invalid_domain");
        }
        const timezone =
          typeof body.timezone === "string" && body.timezone.trim()
            ? body.timezone.trim()
            : DEFAULT_TIMEZONE;
        if (!isValidTimeZone(timezone)) {
          throw createHttpError(`Invalid timezone "${timezone}".`, 400, "invalid_timezone");
        }
        const currency = requireCurrencyCode(
          typeof body.currency === "string" ? body.currency : "USD",
        );
        const created = await ctx.store.createWebsite({
          ownerUserId: auth.ownerUserId,
          domain,
          name: typeof body.name === "string" ? body.name.trim() : null,
          timezone,
          currency,
          isCookieless: body.isCookieless === true,
        });
        return withRateLimit(auth, { status: "success", data: sanitizeNoSecretsResponse(created) }, 201);
      }
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath.startsWith("websites/")) {
    const rest = subPath.slice("websites/".length);
    const slashIdx = rest.indexOf("/");
    const websiteId = decodeURIComponent(slashIdx >= 0 ? rest.slice(0, slashIdx) : rest).trim();
    const tail = slashIdx >= 0 ? rest.slice(slashIdx + 1) : "";

    if (!tail) {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        if (method === "DELETE") {
          throw Object.assign(
            createHttpError(
              "Website deletion is disabled on the REST Admin API. Delete via the dashboard.",
              403,
              "rest_delete_forbidden",
            ),
            { rateLimit: auth.rateLimit },
          );
        }
        if (method === "GET") {
          assertPermission(auth, "websites:read");
          const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
            allowSiteKey: false,
          });
          return withRateLimit(auth, { status: "success", data: sanitizeNoSecretsResponse(website) });
        }
        if (method === "PUT" || method === "PATCH") {
          assertPermission(auth, "settings:write");
          const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
            allowSiteKey: false,
            minRole: "owner",
          });
          const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 32_768 });
          const expectedRev =
            typeof body.expectedRevision === "number" ? body.expectedRevision : undefined;

          const patch: Record<string, unknown> = {};
          if (typeof body.domain === "string") patch.domain = body.domain.trim().toLowerCase();
          if ("name" in body) patch.name = typeof body.name === "string" ? body.name.trim() : null;
          if ("logoUrl" in body) patch.logoUrl = typeof body.logoUrl === "string" ? body.logoUrl.trim() : null;
          if (typeof body.timezone === "string") {
            if (!isValidTimeZone(body.timezone)) {
              throw createHttpError(`Invalid timezone "${body.timezone}".`, 400, "invalid_timezone");
            }
            patch.timezone = body.timezone;
          }
          if (typeof body.isCookieless === "boolean") patch.isCookieless = body.isCookieless;
          if (typeof body.isAllHostnamesAllowed === "boolean") {
            patch.isAllHostnamesAllowed = body.isAllHostnamesAllowed;
          }
          if (Array.isArray(body.allowedHostnames)) {
            patch.allowedHostnamesJson = JSON.stringify(body.allowedHostnames);
          }
          if (typeof body.revenueMetric === "string") {
            if (body.revenueMetric !== "gross" && body.revenueMetric !== "net") {
              throw createHttpError("revenueMetric must be 'gross' or 'net'.", 400, "bad_request");
            }
            patch.revenueMetric = body.revenueMetric;
          }
          if (typeof body.includeRenewalRevenue === "boolean") {
            patch.includeRenewalRevenue = body.includeRenewalRevenue;
          }
          if (typeof body.isAttackModeEnabled === "boolean") {
            patch.isAttackModeEnabled = body.isAttackModeEnabled;
          }
          if (typeof body.isPublicDashboardEnabled === "boolean") {
            patch.isPublicDashboardEnabled = body.isPublicDashboardEnabled;
          }
          if ("publicShareSlug" in body) {
            patch.publicShareSlug =
              typeof body.publicShareSlug === "string" ? body.publicShareSlug.trim() : null;
          }
          if (typeof body.publicPassword === "string" && body.publicPassword.length > 0) {
            patch.publicPasswordHash = await ctx.passwordHasher.hash(body.publicPassword);
          } else if (body.publicPassword === null) {
            patch.publicPasswordHash = null;
          }
          if (Array.isArray(body.mentionKeywords)) {
            if (body.mentionKeywords.some((k) => typeof k !== "string")) {
              throw createHttpError(
                "mentionKeywords must be an array of strings.",
                400,
                "invalid_mention_keywords",
              );
            }
            const normalizedKeywords = normalizeMentionKeywords(body.mentionKeywords);
            if (!normalizedKeywords) {
              throw createHttpError(
                "Invalid mentionKeywords value.",
                400,
                "invalid_mention_keywords",
              );
            }
            patch.mentionKeywordsJson = JSON.stringify(normalizedKeywords);
          }
          if (body.exclusions && typeof body.exclusions === "object") {
            const ex = body.exclusions as Partial<ExclusionsConfig>;
            const normalizeList = (kind: keyof ExclusionsConfig, list: unknown): string[] => {
              if (list === undefined) return [];
              if (!Array.isArray(list)) {
                throw createHttpError(
                  `Invalid exclusions.${kind}: expected an array of strings.`,
                  400,
                  "invalid_exclusion",
                );
              }
              const out: string[] = [];
              for (const item of list) {
                if (typeof item !== "string") {
                  throw createHttpError(
                    `Invalid exclusions.${kind} entry.`,
                    400,
                    "invalid_exclusion",
                  );
                }
                const norm = normalizeExclusion(kind, item);
                if (norm === null) {
                  throw createHttpError(
                    `Invalid exclusions.${kind} entry "${item}".`,
                    400,
                    "invalid_exclusion",
                  );
                }
                out.push(norm);
              }
              return out;
            };
            patch.exclusionsJson = JSON.stringify({
              paths: normalizeList("paths", ex.paths),
              ips: normalizeList("ips", ex.ips),
              countries: normalizeList("countries", ex.countries),
              hostnames: normalizeList("hostnames", ex.hostnames),
            });
          }

          let activeWebsite = website;
          let nextExpectedRev = expectedRev;
          if (typeof body.currency === "string") {
            const nextCur = requireCurrencyCode(body.currency);
            if (nextCur !== website.currency) {
              const rescaled = await rescaleWebsiteCurrency(ctx.store, {
                websiteId: website.websiteId,
                nextCurrency: nextCur,
                expectedRevision: expectedRev,
                fxProvider: ctx.deps.fxRates,
                nowMs: ctx.nowMs(),
              });
              activeWebsite = rescaled.website;
              nextExpectedRev = rescaled.website.preferencesRevision;
            }
          }

          if (
            Object.keys(patch).length === 0 &&
            activeWebsite === website &&
            nextExpectedRev !== undefined &&
            website.preferencesRevision !== nextExpectedRev
          ) {
            throw createHttpError(
              "Website preferences revision conflict.",
              409,
              "revision_conflict",
            );
          }

          const updated =
            Object.keys(patch).length > 0
              ? await ctx.store.updateWebsite(website.websiteId, patch, nextExpectedRev)
              : activeWebsite;
          return withRateLimit(auth, {
            status: "success",
            data: sanitizeNoSecretsResponse(updated),
          });
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "apikeys" || tail.startsWith("apikeys/")) {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        const minRole: WebsiteRole = "owner";
        const perm = method === "GET" ? "api-keys:read" : "api-keys:write";
        assertPermission(auth, perm);
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
          minRole,
        });

        if (tail === "apikeys" && method === "GET") {
          const all = await ctx.store.listApiTokens({
            ownerUserId: website.ownerUserId,
            scope: "website",
            websiteId: website.websiteId,
          });
          const visible = all
            .filter((k) => !k.isMobile && k.integrationProvider !== "woocommerce")
            .map((k) => ({
              id: k.id,
              name: k.name ?? null,
              displayKey: k.displayKey,
              permissions: parseArray(k.permissionsJson),
              active: k.active,
              usageCount: k.usageCount,
              lastUsedAt: k.lastUsedAt ?? null,
              createdAt: k.createdAt,
              revokedAt: k.revokedAt ?? null,
            }));
          return withRateLimit(auth, { status: "success", data: visible });
        }

        if (tail === "apikeys" && method === "POST") {
          const all = await ctx.store.listApiTokens({
            ownerUserId: website.ownerUserId,
            scope: "website",
            websiteId: website.websiteId,
          });
          const activeCount = all.filter((k) => k.active && !k.revokedAt).length;
          if (activeCount >= MAX_SITE_API_KEYS) {
            throw Object.assign(
              createHttpError(
                `Maximum of ${MAX_SITE_API_KEYS} active API keys per website reached.`,
                400,
                "api_key_limit_reached",
              ),
              { rateLimit: auth.rateLimit },
            );
          }
          const body = await readJsonBody<Record<string, unknown>>(req, {
            maxBytes: 8192,
            allowEmpty: true,
          });
          let requestedPerms: string[];
          if (body.permissions === undefined) {
            requestedPerms = [...SITE_KEY_DEFAULT_SCOPES];
          } else if (Array.isArray(body.permissions)) {
            const validStrings = body.permissions.filter((p): p is string => typeof p === "string");
            if (validStrings.length !== body.permissions.length) {
              throw Object.assign(
                createHttpError("permissions entries must be scope strings.", 400, "invalid_scope"),
                { rateLimit: auth.rateLimit },
              );
            }
            requestedPerms = validStrings;
          } else {
            throw Object.assign(
              createHttpError("permissions must be an array of scope strings.", 400, "invalid_scope"),
              { rateLimit: auth.rateLimit },
            );
          }
          const safePerms = validateTokenScopeRequest(requestedPerms, auth, {
            allowlist: SITE_KEY_ALLOWED_SCOPES,
            enforceCallerCeiling: true,
          });
          const rawKey = generateOpaqueApiKey("dfst_k_");
          const created = await ctx.store.createApiToken({
            ownerUserId: website.ownerUserId,
            createdByUserId: auth.ownerUserId,
            oauthConsentId: auth.oauthConsentId,
            scope: "website",
            websiteId: website.websiteId,
            websiteIds: [website.websiteId],
            permissions: safePerms,
            name: typeof body.name === "string" ? body.name.trim().slice(0, 120) : "Website Key",
            keyPrefix: "dfst_k_",
            displayKey: maskApiToken(rawKey),
            digest: await digestApiToken(rawKey),
          });
          return withRateLimit(
            auth,
            {
              status: "success",
              data: {
                id: created.id,
                name: created.name,
                displayKey: created.displayKey,
                key: rawKey,
                permissions: parseArray(created.permissionsJson),
                createdAt: created.createdAt,
              },
            },
            201,
          );
        }

        if (tail.startsWith("apikeys/")) {
          const apiKeyId = decodeURIComponent(tail.slice("apikeys/".length)).trim();
          if (method === "PUT" || method === "DELETE") {
            const ownedTokens = await ctx.store.listApiTokens({
              ownerUserId: website.ownerUserId,
            });
            const target = ownedTokens.find(
              (t) =>
                t.id === apiKeyId &&
                t.websiteId === website.websiteId &&
                t.scope === "website" &&
                !t.isMobile &&
                t.integrationProvider !== "woocommerce",
            );
            if (!target) {
              throw Object.assign(createHttpError("API key not found.", 404, "not_found"), {
                rateLimit: auth.rateLimit,
              });
            }
            if (auth.oauthConsentId && target.oauthConsentId !== auth.oauthConsentId) {
              throw Object.assign(
                createHttpError(
                  "Cannot modify API key outside granted OAuth consent.",
                  403,
                  "forbidden",
                ),
                { rateLimit: auth.rateLimit },
              );
            }
            if (method === "PUT") {
              const prefix = tokenPrefixForScope(target.scope);
              const rawKey = generateOpaqueApiKey(prefix);
              const rotated = await ctx.store.rotateApiToken(
                website.websiteId,
                apiKeyId,
                website.ownerUserId,
                {
                  keyPrefix: prefix,
                  displayKey: maskApiToken(rawKey),
                  digest: await digestApiToken(rawKey),
                  rotatedByUserId: auth.ownerUserId,
                  nowMs: ctx.nowMs(),
                },
              );
              if (!rotated) {
                throw Object.assign(createHttpError("API key not found.", 404, "not_found"), {
                  rateLimit: auth.rateLimit,
                });
              }
              return withRateLimit(auth, {
                status: "success",
                data: {
                  id: rotated.id,
                  name: rotated.name,
                  displayKey: rotated.displayKey,
                  key: rawKey,
                  updatedAt: rotated.updatedAt,
                },
              });
            }
            await ctx.store.revokeApiToken(apiKeyId, website.ownerUserId);
            return withRateLimit(auth, { status: "success", data: { revoked: true, id: apiKeyId } });
          }
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "alerts" || tail === "alerts/history" || tail.startsWith("alerts/")) {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        const perm = method === "GET" ? "alerts:read" : "alerts:write";
        assertPermission(auth, perm);
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
          minRole: method === "GET" ? "viewer" : "owner",
        });

        if (tail === "alerts/history" && method === "GET") {
          const limit = parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 100, 50);
          const offset = parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0);
          const kind = url.searchParams.get("kind") as
            | "alert"
            | "weekly_report"
            | "spike_report"
            | null;
          const status = url.searchParams.get("status") as
            | "pending"
            | "sending"
            | "sent"
            | "failed"
            | "skipped"
            | "uncertain"
            | null;
          const alertId = url.searchParams.get("alertId")?.trim() || undefined;
          const res = await ctx.store.listDeliveries({
            websiteId: website.websiteId,
            kind: kind ?? undefined,
            alertId,
            status: status ?? undefined,
            limit,
            offset,
          });
          return withRateLimit(auth, {
            status: "success",
            data: res.rows,
            counts: res.counts,
            pagination: { limit, offset, hasMore: res.hasMore },
          });
        }

        if (tail === "alerts" && method === "GET") {
          const now = ctx.nowMs();
          const all = (await ctx.store.listAlerts(website.websiteId))
            .filter((a) => !a.archivedAt)
            .map((a) => normalizeAlertCounters(a, now));
          const recentLogsMap = new Map<string, unknown[]>();
          const hist = await ctx.store.listDeliveries({
            websiteId: website.websiteId,
            kind: "alert",
            limit: 50,
          });
          for (const d of hist.rows) {
            if (!d.alertId) continue;
            const list = recentLogsMap.get(d.alertId) ?? [];
            if (list.length < 5) list.push(d);
            recentLogsMap.set(d.alertId, list);
          }
          return withRateLimit(auth, {
            status: "success",
            data: all.map((a) => ({
              ...(sanitizeNoSecretsResponse(a) as Record<string, unknown>),
              recentLogs: recentLogsMap.get(a.alertId) ?? [],
            })),
          });
        }

        if (tail === "alerts" && method === "POST") {
          const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
          const alertId =
            typeof body.alertId === "string" && UUID_RE.test(body.alertId)
              ? body.alertId
              : randomUuid();
          const saved = await saveAlertWithGuard(
            ctx.store,
            {
              websiteId: website.websiteId,
              alertId,
              name: String(body.name ?? ""),
              trigger: (body.trigger as AlertTrigger) ?? "capture",
              goalNames: Array.isArray(body.goalNames)
                ? body.goalNames.filter((g): g is string => typeof g === "string")
                : undefined,
              threshold:
                body.threshold && typeof body.threshold === "object"
                  ? (body.threshold as {
                      metric: "visitors" | "pageviews" | "payments" | "revenue";
                      operator: "gte" | "lte";
                      value: number;
                      windowMinutes?: number;
                    })
                  : null,
              filters: Array.isArray(body.filters) ? (body.filters as AnalyticsFilter[]) : undefined,
              destinationType: (body.destinationType as AlertDestinationType) ?? "email",
              recipients: Array.isArray(body.recipients)
                ? body.recipients.filter((r): r is string => typeof r === "string")
                : undefined,
              webhookUrl: typeof body.webhookUrl === "string" ? body.webhookUrl : null,
              webhookSecret: typeof body.webhookSecret === "string" ? body.webhookSecret : null,
              subject: typeof body.subject === "string" ? body.subject : null,
              message: String(body.message ?? ""),
              enabled: body.isEnabled !== undefined ? Boolean(body.isEnabled) : body.enabled !== false,
            },
            {
              keyRing: ctx.hasKeyRing() ? ctx.getKeyRing() : undefined,
              webhookUrlVerifier: ctx.deps.webhookUrlVerifier,
            },
          );
          return withRateLimit(
            auth,
            { status: "success", data: sanitizeNoSecretsResponse(saved) },
            201,
          );
        }

        if (tail.startsWith("alerts/")) {
          const alertId = decodeURIComponent(tail.slice("alerts/".length)).trim();
          if (method === "PUT" || method === "PATCH") {
            const existing = (await ctx.store.listAlerts(website.websiteId)).find(
              (a) => a.alertId === alertId && !a.archivedAt,
            );
            if (!existing) {
              throw Object.assign(createHttpError("Alert not found.", 404, "not_found"), {
                rateLimit: auth.rateLimit,
              });
            }
            const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
            const saved = await saveAlertWithGuard(
              ctx.store,
              {
                websiteId: website.websiteId,
                alertId,
                name: typeof body.name === "string" ? body.name : existing.name,
                trigger: (body.trigger as AlertTrigger) ?? existing.trigger,
                goalNames: Array.isArray(body.goalNames)
                  ? body.goalNames.filter((g): g is string => typeof g === "string")
                  : (parseArray(existing.goalNamesJson) as string[]),
                threshold:
                  body.threshold && typeof body.threshold === "object"
                    ? (body.threshold as {
                        metric: "visitors" | "pageviews" | "payments" | "revenue";
                        operator: "gte" | "lte";
                        value: number;
                        windowMinutes?: number;
                      })
                    : existing.thresholdJson
                      ? (JSON.parse(existing.thresholdJson) as {
                          metric: "visitors" | "pageviews" | "payments" | "revenue";
                          operator: "gte" | "lte";
                          value: number;
                          windowMinutes?: number;
                        })
                      : null,
                filters: Array.isArray(body.filters)
                  ? (body.filters as AnalyticsFilter[])
                  : (parseArray(existing.filtersJson) as AnalyticsFilter[]),
                destinationType:
                  (body.destinationType as AlertDestinationType) ?? existing.destinationType,
                recipients: Array.isArray(body.recipients)
                  ? body.recipients.filter((r): r is string => typeof r === "string")
                  : (parseArray(existing.recipientsJson) as string[]),
                webhookUrl:
                  "webhookUrl" in body
                    ? typeof body.webhookUrl === "string"
                      ? body.webhookUrl
                      : null
                    : existing.webhookUrl ?? null,
                webhookSecret:
                  typeof body.webhookSecret === "string" ? body.webhookSecret : undefined,
                subject:
                  "subject" in body
                    ? typeof body.subject === "string"
                      ? body.subject
                      : null
                    : existing.subject ?? null,
                message: typeof body.message === "string" ? body.message : existing.message,
                enabled:
                  body.isEnabled !== undefined
                    ? Boolean(body.isEnabled)
                    : body.enabled !== undefined
                      ? Boolean(body.enabled)
                      : existing.enabled,
                expectedRevision:
                  typeof body.expectedRevision === "number" ? body.expectedRevision : undefined,
              },
              {
                keyRing: ctx.hasKeyRing() ? ctx.getKeyRing() : undefined,
                webhookUrlVerifier: ctx.deps.webhookUrlVerifier,
              },
            );
            return withRateLimit(auth, {
              status: "success",
              data: sanitizeNoSecretsResponse(saved),
            });
          }

          if (method === "DELETE") {
            const deleted = await ctx.store.deleteAlert(website.websiteId, alertId);
            if (!deleted.deleted) {
              throw Object.assign(createHttpError("Alert not found.", 404, "not_found"), {
                rateLimit: auth.rateLimit,
              });
            }
            return withRateLimit(auth, { status: "success", data: { archived: true, alertId } });
          }
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "funnels" || tail.startsWith("funnels/")) {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        assertPermission(auth, method === "GET" ? "funnels:read" : "funnels:write");
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
          minRole: method === "GET" ? "viewer" : "member",
        });

        if (tail === "funnels" && method === "GET") {
          const all = (await ctx.store.listFunnels(website.websiteId)).filter((f) => f.active);
          return withRateLimit(auth, {
            status: "success",
            data: all.map((f) => ({
              id: f.funnelId,
              name: f.name,
              slug: f.slug,
              steps: parseArray(f.stepsJson),
              sortOrder: f.sortOrder,
              createdAt: f.createdAt,
              updatedAt: f.updatedAt,
            })),
          });
        }

        if (tail === "funnels" && method === "POST") {
          const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 32_768 });
          const name = typeof body.name === "string" ? body.name.trim() : "";
          if (!name || name.length > 100) {
            throw createHttpError("Funnel name must be 1..100 characters.", 400, "invalid_funnel_name");
          }
          const existing = (await ctx.store.listFunnels(website.websiteId)).filter((f) => f.active);
          if (existing.some((f) => f.name.toLowerCase() === name.toLowerCase())) {
            throw Object.assign(
              createHttpError("A funnel with this name already exists.", 409, "duplicate_funnel_name"),
              { rateLimit: auth.rateLimit },
            );
          }
          const steps = validateFunnelSteps(body.steps, {
            minSteps: 2,
            maxSteps: 8,
            allowOutbound: false,
          });
          const funnelId =
            typeof body.funnelId === "string" && body.funnelId.trim()
              ? body.funnelId.trim()
              : randomUuid();
          const saved = await ctx.store.saveFunnel({
            websiteId: website.websiteId,
            funnelId,
            name,
            slug: slugifyFunnelName(name),
            stepsJson: JSON.stringify(steps),
            sortOrder: existing.length,
            active: true,
          });
          await ctx.store.updateWebsite(website.websiteId, {});
          return withRateLimit(
            auth,
            {
              status: "success",
              data: {
                id: saved.funnelId,
                name: saved.name,
                slug: saved.slug,
                steps,
              },
            },
            201,
          );
        }

        if (tail.startsWith("funnels/")) {
          const funnelId = decodeURIComponent(tail.slice("funnels/".length)).trim();
          const all = await ctx.store.listFunnels(website.websiteId);
          const target = all.find((f) => f.active && (f.funnelId === funnelId || f.id === funnelId));
          if (!target) {
            throw Object.assign(createHttpError("Funnel not found or inactive.", 404, "not_found"), {
              rateLimit: auth.rateLimit,
            });
          }
          if (method === "PUT" || method === "PATCH") {
            const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 32_768 });
            const nextName =
              typeof body.name === "string" && body.name.trim() ? body.name.trim() : target.name;
            if (
              all.some(
                (f) =>
                  f.active &&
                  f.funnelId !== target.funnelId &&
                  f.name.toLowerCase() === nextName.toLowerCase(),
              )
            ) {
              throw Object.assign(
                createHttpError("A funnel with this name already exists.", 409, "duplicate_funnel_name"),
                { rateLimit: auth.rateLimit },
              );
            }
            const nextSteps =
              body.steps !== undefined
                ? validateFunnelSteps(body.steps, {
                    minSteps: 2,
                    maxSteps: 10,
                    allowOutbound: false,
                  })
                : (parseArray(target.stepsJson) as ReturnType<typeof validateFunnelSteps>);
            const saved = await ctx.store.saveFunnel({
              websiteId: website.websiteId,
              funnelId: target.funnelId,
              name: nextName,
              slug: slugifyFunnelName(nextName),
              stepsJson: JSON.stringify(nextSteps),
              sortOrder: target.sortOrder,
              active: true,
            });
            await ctx.store.updateWebsite(website.websiteId, {});
            return withRateLimit(auth, {
              status: "success",
              data: {
                id: saved.funnelId,
                name: saved.name,
                slug: saved.slug,
                steps: nextSteps,
              },
            });
          }
          if (method === "DELETE") {
            await ctx.store.deleteFunnel(website.websiteId, target.funnelId);
            await ctx.store.updateWebsite(website.websiteId, {});
            return withRateLimit(auth, { status: "success", data: { deleted: true, funnelId: target.funnelId } });
          }
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "goals" && method === "GET") {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        assertPermission(auth, "goals:read");
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
        });
        const win = parseRestWindow(url, website.timezone, ctx.nowMs(), {
          maxDays: 366,
          defaultDays: 30,
        });
        const report = await ctx.store.queryReportWindow({
          websiteId: website.websiteId,
          startAt: win.startAt!,
          endAtExclusive: win.endAtExclusive!,
          timezone: website.timezone,
          currency: website.currency,
          fields: ["goal"],
        });
        const defs = parseJsonRecord(website.goalDefinitionsJson);
        return withRateLimit(auth, {
          status: "success",
          data: {
            goals: report.breakdowns.goal ?? [],
            customizations: defs,
          },
        });
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "goals/customizations") {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        assertPermission(auth, method === "GET" ? "goals:read" : "goals:write");
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
          minRole: method === "GET" ? "viewer" : "member",
        });

        if (method === "GET") {
          return withRateLimit(auth, {
            status: "success",
            data: parseJsonRecord(website.goalDefinitionsJson),
          });
        }
        if (method === "PATCH" || method === "PUT") {
          const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 4096 });
          const current = parseJsonRecord(website.goalDefinitionsJson);
          const entries =
            body.customizations && typeof body.customizations === "object"
              ? (body.customizations as Record<string, unknown>)
              : body;
          for (const [goalKey, cfgRaw] of Object.entries(entries)) {
            if (!cfgRaw || typeof cfgRaw !== "object" || Array.isArray(cfgRaw)) continue;
            const cfg = cfgRaw as Record<string, unknown>;
            if (typeof cfg.color === "string" && !isValidGoalColor(cfg.color)) {
              throw createHttpError(`Invalid goal color "${cfg.color}".`, 400, "invalid_goal_color");
            }
            current[goalKey] = cfg;
          }
          await ctx.store.updateWebsite(website.websiteId, {
            goalDefinitionsJson: JSON.stringify(current),
          });
          return withRateLimit(auth, { status: "success", data: current });
        }
        if (method === "DELETE") {
          const goalName = url.searchParams.get("name")?.trim();
          const current = parseJsonRecord(website.goalDefinitionsJson);
          if (goalName) {
            delete current[goalName];
          }
          const next = goalName ? current : {};
          await ctx.store.updateWebsite(website.websiteId, {
            goalDefinitionsJson: JSON.stringify(next),
          });
          return withRateLimit(auth, { status: "success", data: next });
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "notes" || tail.startsWith("notes/")) {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, true);
        assertPermission(auth, method === "GET" ? "notes:read" : "notes:write");
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
          minRole: method === "GET" ? "viewer" : "member",
        });

        if (tail === "notes" && method === "GET") {
          const notesPage = await ctx.store.listNotes({
            websiteId: website.websiteId,
            limit: 100,
            offset: 0,
          });
          const notes = notesPage.rows;
          const authorIds = [...new Set(notes.map((n) => n.authorUserId).filter(Boolean))];
          const authors =
            authorIds.length > 0 ? await ctx.auth.getOperatorsByIds(authorIds) : {};
          return withRateLimit(auth, {
            status: "success",
            data: notes.map((n) => {
              const author = authors[n.authorUserId];
              return {
                id: n.id,
                source: n.source,
                timestamp: n.timestamp,
                text: n.text,
                externalUrl: n.externalUrl ?? null,
                author: author
                  ? { id: author.userId, name: author.name ?? null, image: author.imageUrl ?? null }
                  : null,
                createdAt: n.createdAt,
                updatedAt: n.updatedAt,
              };
            }),
          });
        }

        if (tail === "notes" && method === "POST") {
          const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
          const text = typeof body.text === "string" ? body.text.trim() : "";
          if (!text || text.length > 1000) {
            throw createHttpError("Note text must be 1..1000 characters.", 400, "invalid_note");
          }
          const idem =
            req.headers.get("idempotency-key")?.trim() ||
            (typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : null);
          const operator = await ctx.auth.getOperatorById(auth.ownerUserId);
          const ts =
            typeof body.timestamp === "number" && Number.isFinite(body.timestamp)
              ? body.timestamp
              : ctx.nowMs();
          const res = await ctx.store.upsertNoteIdempotent({
            websiteId: website.websiteId,
            authorUserId: auth.ownerUserId,
            authorName: operator?.name ?? null,
            source: "manual",
            timestamp: ts,
            text,
            idempotencyKey: idem,
          });
          if (idem && !res.created && res.note.text !== text) {
            throw Object.assign(
              createHttpError(
                "Idempotency key already used with different payload.",
                409,
                "idempotency_conflict",
              ),
              { rateLimit: auth.rateLimit },
            );
          }
          return withRateLimit(
            auth,
            { status: "success", data: res.note },
            res.created ? 201 : 200,
          );
        }

        if (tail.startsWith("notes/")) {
          const noteId = decodeURIComponent(tail.slice("notes/".length)).trim();
          if (method === "PUT" || method === "PATCH") {
            const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
            const patch: { text?: string; timestamp?: number } = {};
            if (typeof body.text === "string") {
              if (!body.text.trim() || body.text.trim().length > 1000) {
                throw createHttpError("Note text must be 1..1000 characters.", 400, "invalid_note");
              }
              patch.text = body.text.trim();
            }
            if (typeof body.timestamp === "number" && Number.isFinite(body.timestamp)) {
              patch.timestamp = body.timestamp;
            }
            const updated = await ctx.store.updateNote(website.websiteId, noteId, patch);
            if (!updated) {
              throw Object.assign(createHttpError("Note not found.", 404, "not_found"), {
                rateLimit: auth.rateLimit,
              });
            }
            return withRateLimit(auth, { status: "success", data: updated });
          }
          if (method === "DELETE") {
            const deleted = await ctx.store.deleteNote(website.websiteId, noteId);
            if (!deleted.deleted) {
              throw Object.assign(createHttpError("Note not found.", 404, "not_found"), {
                rateLimit: auth.rateLimit,
              });
            }
            return withRateLimit(auth, { status: "success", data: { deleted: true, noteId } });
          }
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "bot-traffic/token") {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        assertPermission(auth, method === "GET" ? "bot-credentials:read" : "bot-credentials:write");
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
          requireOwner: true,
        });

        if (method === "GET") {
          return withRateLimit(auth, {
            status: "success",
            data: {
              configured: Boolean(website.botTokenDigest),
              displayToken: website.botDisplayToken ?? null,
              createdAt: website.botTokenCreatedAt ?? null,
              revision: website.botTokenRevision,
            },
          });
        }

        if (method === "POST" || method === "PUT") {
          const body = await readJsonBody<Record<string, unknown>>(req, {
            maxBytes: 4096,
            allowEmpty: true,
          });
          if (method === "PUT") {
            const expectedRev =
              typeof body.expectedRevision === "number"
                ? body.expectedRevision
                : typeof body.botTokenRevision === "number"
                  ? body.botTokenRevision
                  : undefined;
            const prevDigest =
              typeof body.previousDigest === "string" ? body.previousDigest : undefined;
            if (expectedRev !== undefined && expectedRev !== website.botTokenRevision) {
              throw Object.assign(
                createHttpError("Bot token revision conflict.", 409, "bot_token_conflict"),
                { rateLimit: auth.rateLimit },
              );
            }
            if (prevDigest !== undefined && prevDigest !== (website.botTokenDigest ?? "")) {
              throw Object.assign(
                createHttpError("Bot token digest conflict.", 409, "bot_token_conflict"),
                { rateLimit: auth.rateLimit },
              );
            }
          }
          const rawToken = generateOpaqueApiKey("dfst_b_");
          const now = ctx.nowMs();
          const digest = await sha256Hex(rawToken);
          const displayToken = maskApiToken(rawToken);
          const rotated = await ctx.store.rotateBotTrafficToken(website.websiteId, {
            previousDigest:
              method === "PUT" ? (website.botTokenDigest ?? null) : undefined,
            expectedRevision:
              method === "PUT" ? website.botTokenRevision : undefined,
            digest,
            displayToken,
            createdAt: now,
            createdByUserId: auth.ownerUserId,
          });
          if (rotated.status === "conflict") {
            throw Object.assign(
              createHttpError("Bot token revision conflict.", 409, "bot_token_conflict"),
              { rateLimit: auth.rateLimit },
            );
          }
          return withRateLimit(
            auth,
            {
              status: "success",
              data: {
                token: rawToken,
                displayToken,
                revision: rotated.revision,
                createdAt: now,
              },
            },
            method === "POST" ? 201 : 200,
          );
        }

        if (method === "DELETE") {
          const updated = await ctx.store.rotateBotTrafficToken(website.websiteId, {
            digest: null,
            displayToken: null,
            createdAt: ctx.nowMs(),
            createdByUserId: auth.ownerUserId,
          });
          if (updated.status === "conflict") {
            throw Object.assign(
              createHttpError("Bot token revision conflict.", 409, "bot_token_conflict"),
              { rateLimit: auth.rateLimit },
            );
          }
          return withRateLimit(auth, {
            status: "success",
            data: { revoked: true, revision: updated.revision },
          });
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "bot-traffic/settings") {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        assertPermission(auth, method === "GET" ? "settings:read" : "settings:write");
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
          requireOwner: true,
        });

        const current = parseJsonRecord(website.botSettingsJson) as BotSettingsConfig & {
          requireAuthToken?: boolean;
        };
        if (method === "GET") {
          return withRateLimit(auth, {
            status: "success",
            data: {
              ...current,
              showBotTraffic: website.showBotTraffic,
              hasToken: Boolean(website.botTokenDigest),
            },
          });
        }
        if (method === "PATCH" || method === "PUT") {
          const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
          const sanitizedBody: Record<string, unknown> = { ...body };
          delete sanitizedBody.showBotTraffic;
          const next = applyBotSettingsPatch(website.botSettingsJson, sanitizedBody, {
            hasBotToken: Boolean(website.botTokenDigest),
          });
          const updated = await ctx.store.updateWebsite(website.websiteId, {
            botSettingsJson: JSON.stringify(next),
            ...(typeof body.showBotTraffic === "boolean"
              ? { showBotTraffic: body.showBotTraffic }
              : {}),
          });
          return withRateLimit(auth, {
            status: "success",
            data: {
              ...next,
              showBotTraffic: updated.showBotTraffic,
              hasToken: Boolean(updated.botTokenDigest),
            },
          });
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "team" || tail.startsWith("team/")) {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        assertPermission(auth, method === "GET" ? "team:read" : "team:write");
        const { website, role } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
          requireOwner: method !== "GET",
          minRole: "viewer",
        });

        if (tail === "team" && method === "GET") {
          const members = await ctx.store.listWebsiteMembers(website.websiteId);
          const uids = [...new Set([website.ownerUserId, ...members.map((m) => m.userId).filter((u): u is string => Boolean(u))])];
          const ops = uids.length > 0 ? await ctx.auth.getOperatorsByIds(uids) : {};
          return withRateLimit(auth, {
            status: "success",
            data: members.map((m) => {
              const op = m.userId ? ops[m.userId] : undefined;
              const isSelf = m.userId === auth.ownerUserId;
              return sanitizeNoSecretsResponse({
                id: m.id,
                userId: m.userId ?? null,
                email: role === "viewer" && !isSelf ? "" : m.email,
                name: op?.name ?? m.memberName ?? null,
                image: op?.imageUrl ?? m.memberImageUrl ?? null,
                role: m.role,
                status: m.status,
                joinedAt: m.joinedAt ?? null,
                createdAt: m.createdAt,
              });
            }),
          });
        }

        if (tail === "team" && method === "POST") {
          const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
          const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
          if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            throw createHttpError("Valid member email is required.", 400, "invalid_email");
          }
          const ownerOp = await ctx.auth.getOperatorById(website.ownerUserId);
          if (ownerOp && ownerOp.email.trim().toLowerCase() === email) {
            throw createHttpError("Website owner cannot invite themselves.", 400, "cannot_invite_owner");
          }
          const roleRaw = typeof body.role === "string" ? body.role : "viewer";
          if (roleRaw !== "viewer" && roleRaw !== "member") {
            throw createHttpError("Team invite role must be viewer or member.", 400, "invalid_role");
          }
          const now = ctx.nowMs();
          const rawInviteToken = generateOpaqueApiKey("dfinv_");
          const inviteHash = await sha256Hex(rawInviteToken);
          const expiresAt = now + 7 * 86_400_000;
          const saved = await ctx.store.upsertWebsiteMember({
            websiteId: website.websiteId,
            email,
            role: roleRaw,
            status: "pending",
            invitedByUserId: auth.ownerUserId,
            invitationTokenHash: inviteHash,
            invitationExpiresAt: expiresAt,
          });
          if (ctx.deps.mailer) {
            const baseUrl = ctx.deps.publicBaseUrl ?? "https://app.datafest.local";
            await ctx.deps.mailer.sendEmail({
              to: email,
              subject: `You were invited to ${website.domain}`,
              text: `Accept invitation: ${baseUrl}/dashboard/team/accept?token=${rawInviteToken}`,
              idempotencyKey: `invite:${saved.id}:${inviteHash.slice(0, 12)}`,
            });
          }
          return withRateLimit(
            auth,
            {
              status: "success",
              data: {
                id: saved.id,
                email: saved.email,
                role: saved.role,
                status: saved.status,
                invitationToken: rawInviteToken,
                invitationExpiresAt: expiresAt,
              },
            },
            201,
          );
        }

        if ((tail === "team" || tail.startsWith("team/")) && method === "DELETE") {
          const targetParam = tail.startsWith("team/")
            ? decodeURIComponent(tail.slice("team/".length)).trim()
            : "";
          const body = await readJsonBody<Record<string, unknown>>(req, {
            maxBytes: 4096,
            allowEmpty: true,
          });
          const target =
            targetParam ||
            (typeof body.userId === "string" && body.userId.trim()) ||
            (typeof body.email === "string" && body.email.trim()) ||
            url.searchParams.get("userId")?.trim() ||
            url.searchParams.get("email")?.trim() ||
            "";
          if (!target) {
            throw createHttpError("userId is required to remove a team member.", 400, "missing_user_id");
          }
          const ownerOp = await ctx.auth.getOperatorById(website.ownerUserId);
          const targetLower = target.toLowerCase();
          if (
            target === website.ownerUserId ||
            (ownerOp && ownerOp.email.trim().toLowerCase() === targetLower)
          ) {
            throw createHttpError("Website owner cannot remove themselves.", 400, "cannot_remove_owner");
          }
          const members = await ctx.store.listWebsiteMembers(website.websiteId);
          const member = members.find(
            (m) => m.userId === target || m.email.toLowerCase() === targetLower || m.id === target,
          );
          if (!member) {
            throw Object.assign(createHttpError("Team member not found.", 404, "not_found"), {
              rateLimit: auth.rateLimit,
            });
          }
          if (
            member.userId === website.ownerUserId ||
            (ownerOp && member.email.toLowerCase() === ownerOp.email.trim().toLowerCase())
          ) {
            throw createHttpError("Website owner cannot remove themselves.", 400, "cannot_remove_owner");
          }
          const removed = await ctx.store.removeWebsiteMember(
            website.websiteId,
            member.userId ?? member.email,
          );
          if (!removed.removed) {
            throw Object.assign(createHttpError("Team member not found.", 404, "not_found"), {
              rateLimit: auth.rateLimit,
            });
          }
          if (member.userId) {
            await ctx.store.revokeWebsiteTokensForUser(website.websiteId, member.userId);
          }
          return withRateLimit(auth, {
            status: "success",
            data: { removed: true, userId: member.userId ?? member.email },
          });
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }

    if (tail === "integrations" || tail.startsWith("integrations/")) {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        assertAllowedForPath(auth, false);
        assertPermission(auth, method === "GET" ? "settings:read" : "settings:write");
        const { website } = await resolveAuthorizedWebsiteForToken(ctx, auth, websiteId, {
          allowSiteKey: false,
          minRole: method === "GET" ? "viewer" : "owner",
        });

        if (tail === "integrations" && method === "GET") {
          const conns = await ctx.store.listIntegrationConnections(website.websiteId);
          return withRateLimit(auth, {
            status: "success",
            data: conns.map((c) => sanitizeIntegrationSummary(c)),
          });
        }

        const intTail = tail.slice("integrations/".length);
        const [providerRaw, action] = intTail.split("/");
        if (!providerRaw) return null;

        if (PAYMENT_PROVIDERS.has(providerRaw)) {
          const provider = providerRaw as PaymentProviderId;
          if (method === "DELETE" && !action) {
            const del = await ctx.store.deleteIntegrationConnection(website.websiteId, provider);
            return withRateLimit(auth, {
              status: "success",
              data: { deleted: del.deleted, provider },
            });
          }

          if (method === "PATCH" && provider === "paddle" && !action) {
            const conn = await ctx.store.getIntegrationConnection(website.websiteId, "paddle");
            if (!conn || !conn.connected) {
              throw Object.assign(
                createHttpError("Paddle is not connected on this website.", 404, "not_found"),
                { rateLimit: auth.rateLimit },
              );
            }
            const body = await readJsonBody<Record<string, unknown>>(req, {
              maxBytes: 8192,
              allowEmpty: true,
            });
            const adapter = getPaymentAdapter("paddle", ctx.paymentAdapters);
            if (!adapter?.resyncHistory) {
              throw createHttpError("Paddle resync adapter not available.", 500, "missing_adapter");
            }
            const plainCreds = JSON.parse(
              await decryptSecretWithAad(
                conn.credentialsEncryptedJson,
                integrationAad(website.websiteId, "paddle"),
                ctx.getKeyRing(),
              ),
            ) as Record<string, string>;
            const sinceMs = typeof body.sinceMs === "number" ? body.sinceMs : undefined;
            let cursor = typeof body.cursor === "string" ? body.cursor : undefined;
            let importedCount = 0;
            for (let page = 0; page < 20; page++) {
              const resynced = await adapter.resyncHistory({
                credentials: plainCreds,
                sinceMs,
                cursor,
              });
              if (resynced.events.length > 0) {
                const outcomes = await processPaymentEvents({
                  store: ctx.store,
                  website,
                  events: resynced.events,
                  fxProvider: ctx.deps.fxRates,
                  nowMs: ctx.nowMs(),
                });
                importedCount += outcomes.length;
              }
              if (!resynced.nextCursor) break;
              cursor = resynced.nextCursor;
            }
            return withRateLimit(auth, {
              status: "success",
              data: { provider: "paddle", syncedEvents: importedCount },
            });
          }

          if (method === "POST" && !action) {
            const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
            const credentials: Record<string, string> = {};
            const config: Record<string, string> = {};

            if (provider === "stripe") {
              if (typeof body.stripeRak !== "string" || !body.stripeRak.trim()) {
                throw createHttpError("stripeRak is required.", 400, "invalid_credentials");
              }
              credentials.apiKey = body.stripeRak.trim();
            } else if (provider === "lemonsqueezy") {
              if (
                typeof body.lemonsqueezyApiKey !== "string" ||
                typeof body.lemonsqueezyStoreId !== "string"
              ) {
                throw createHttpError(
                  "lemonsqueezyApiKey and lemonsqueezyStoreId are required.",
                  400,
                  "invalid_credentials",
                );
              }
              credentials.apiKey = body.lemonsqueezyApiKey.trim();
              credentials.storeId = body.lemonsqueezyStoreId.trim();
              config.storeId = credentials.storeId;
            } else if (provider === "paddle") {
              if (typeof body.paddleApiKey !== "string" || !body.paddleApiKey.trim()) {
                throw createHttpError("paddleApiKey is required.", 400, "invalid_credentials");
              }
              credentials.apiKey = body.paddleApiKey.trim();
              if (typeof body.environment === "string") {
                credentials.environment = body.environment.trim();
              }
              const adapter = getPaymentAdapter("paddle", ctx.paymentAdapters);
              if (adapter?.validateCredentials) {
                const check = await adapter.validateCredentials(credentials);
                if (!check.ok) {
                  throw createHttpError(
                    check.error ?? "Paddle credential validation failed.",
                    400,
                    "invalid_credentials",
                  );
                }
                if (check.currency) config.currency = check.currency;
              }
            } else if (provider === "polar") {
              if (
                typeof body.polarAccessToken !== "string" ||
                typeof body.polarOrgId !== "string"
              ) {
                throw createHttpError(
                  "polarAccessToken and polarOrgId are required.",
                  400,
                  "invalid_credentials",
                );
              }
              credentials.accessToken = body.polarAccessToken.trim();
              credentials.organizationId = body.polarOrgId.trim();
              config.organizationId = credentials.organizationId;
            } else {
              for (const [k, v] of Object.entries(body)) {
                if (k === "webhookSecret" || k === "config") continue;
                if (typeof v === "string") credentials[k] = v;
              }
            }

            if (typeof body.notificationUrl === "string") {
              config.notificationUrl = body.notificationUrl.trim();
            }

            const keyRing = ctx.getKeyRing();
            const aad = integrationAad(website.websiteId, provider);
            const credsEnc = await encryptSecretWithAad(JSON.stringify(credentials), aad, keyRing);
            let webhookSecretEncrypted: string | null = null;
            if (typeof body.webhookSecret === "string" && body.webhookSecret.trim()) {
              webhookSecretEncrypted = await encryptSecretWithAad(
                body.webhookSecret.trim(),
                aad,
                keyRing,
              );
            }

            const saved = await ctx.store.upsertIntegrationConnection({
              websiteId: website.websiteId,
              provider,
              category: "payment",
              connected: true,
              credentialsEncryptedJson: credsEnc,
              webhookSecretEncrypted,
              configJson: Object.keys(config).length > 0 ? JSON.stringify(config) : null,
              currency: config.currency ?? null,
            });
            return withRateLimit(
              auth,
              { status: "success", data: sanitizeIntegrationSummary(saved) },
              201,
            );
          }
        }

        if (SOURCE_PROVIDERS.has(providerRaw)) {
          const provider = providerRaw as ExternalSourceProviderId;
          if (method === "POST" && !action) {
            const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 32_768 });
            const credentials: Record<string, string> = {};
            for (const [k, v] of Object.entries(body)) {
              if (k !== "config" && typeof v === "string") credentials[k] = v;
            }
            const saved = await connectSourceIntegration({
              store: ctx.store,
              websiteId: website.websiteId,
              provider,
              credentials,
              config:
                body.config && typeof body.config === "object"
                  ? (body.config as Record<string, unknown>)
                  : undefined,
              keyRing: ctx.getKeyRing(),
            });
            return withRateLimit(
              auth,
              { status: "success", data: sanitizeIntegrationSummary(saved) },
              201,
            );
          }
          if (method === "POST" && action === "sync") {
            const syncRes = await syncSourceIntegration({
              store: ctx.store,
              website,
              provider,
              keyRing: ctx.getKeyRing(),
              fxProvider: ctx.deps.fxRates,
              nowMs: ctx.nowMs(),
            });
            return withRateLimit(auth, { status: "success", data: syncRes });
          }
          if (method === "DELETE" && !action) {
            const del = await ctx.store.deleteIntegrationConnection(website.websiteId, provider);
            return withRateLimit(auth, {
              status: "success",
              data: { deleted: del.deleted, provider },
            });
          }
        }
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }
  }

  return null;
}
