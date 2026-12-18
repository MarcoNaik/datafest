import {
  DEFAULT_TIMEZONE,
  SITE_KEY_DEFAULT_SCOPES,
  UUID_RE,
  assertValidTokenScopes,
  isValidGoalColor,
  isValidTimeZone,
  normalizeExclusion,
  normalizeMentionKeywords,
  stripReservedPublicTraits,
  validateFunnelSteps,
} from "@datafest/core";
import type {
  AlertDestinationType,
  AlertTrigger,
  AnalyticsFilter,
  BotSettingsConfig,
  BotTrafficResult,
  BreakdownDimension,
  BreakdownItem,
  BridgeContext,
  CrawlerCategory,
  CrawlerVerificationStatus,
  DailySummary,
  DashboardResult,
  ExclusionsConfig,
  ExternalSourceProviderId,
  FunnelRecord,
  FunnelResult,
  FunnelStep,
  FunnelWindowResult,
  GoalPropertiesResult,
  NoteSource,
  PaymentProviderId,
  PublicDashboardResult,
  ReportInterval,
  VisitorJourneyDossier,
  VisitorSummaryRow,
  WebsiteRecord,
  WebsiteRole,
  WebsiteWithRole,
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
  randomBase64Url,
  randomUuid,
  requireCurrencyCode,
  requireGoalName,
  sha256Hex,
  timingSafeEqualStrings,
} from "./crypto";
import { queryFunnelWithFx, queryReportWindowWithFx, queryVisitorsWithFx, rescaleWebsiteCurrency } from "./fx";
import {
  rollbackImportRun,
  runCsvImport,
  runJsonImport,
  runPlausibleZipImport,
  type ExportArchiveManifest,
} from "./importer";
import { getPaymentAdapter, processPaymentEvents } from "./payments";
import {
  applyBotSettingsPatch,
  extractSafeClientIp,
  generateOpaqueApiKey,
  handleErrorResponse,
  isDashboardTokenStrictlyScopedToWebsite,
  isDashboardTokenVisibleToWebsite,
  jsonResponse,
  parseBoundHttp,
  parseBoundedInt,
  parseJsonRecord,
  parseTimezoneParam,
  readJsonBody,
  requireDashboardOperator,
  requireDashboardSiteAccess,
  resolvePeriodWindowMs,
  sanitizeNoSecretsResponse,
  tokenPrefixForScope,
  type EngineContext,
} from "./routerShared";
import { seedSyntheticWorkspace } from "./seeder";

const MAX_ACCOUNT_TOKENS = 20;
const MAX_SITE_API_KEYS = 10;
const SITE_KEY_ALLOWED_SCOPES = [...SITE_KEY_DEFAULT_SCOPES, "visitors:details"] as const;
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
const ALL_DASHBOARD_DIMENSIONS: BreakdownDimension[] = [
  "channel",
  "referrer",
  "campaign",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "via",
  "ref",
  "source",
  "hostname",
  "page",
  "entryPage",
  "exitLink",
  "country",
  "region",
  "city",
  "browser",
  "device",
  "os",
  "goal",
];

function parseArray(raw?: string | null): unknown[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function slugifyFunnel(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "funnel"
  );
}

function getQueryWebsiteId(url: URL, pathSiteId?: string, body?: Record<string, unknown>): string {
  const fromPath = pathSiteId?.trim();
  const fromQuery = url.searchParams.get("websiteId")?.trim();
  const fromBody = body && typeof body.websiteId === "string" ? body.websiteId.trim() : "";
  const resolved = fromPath || fromQuery || fromBody;
  if (!resolved) {
    throw createHttpError("websiteId is required.", 400, "missing_website_id");
  }
  return resolved;
}

function parseOptionalWindowBounds(
  url: URL,
  timezone: string,
  body?: Record<string, unknown>,
): { startAt?: number; endAtExclusive?: number; interval: ReportInterval } {
  const intervalRaw =
    url.searchParams.get("interval") ??
    (typeof body?.interval === "string" ? body.interval : "day");
  const interval: ReportInterval =
    intervalRaw === "hour" || intervalRaw === "week" || intervalRaw === "month"
      ? intervalRaw
      : "day";

  if (typeof body?.startAt === "number" && typeof body?.endAtExclusive === "number") {
    return { startAt: body.startAt, endAtExclusive: body.endAtExclusive, interval };
  }

  const startRaw = url.searchParams.get("startAt") ?? url.searchParams.get("start");
  const endRaw = url.searchParams.get("endAt") ?? url.searchParams.get("end");
  if (startRaw && endRaw) {
    if (/^\d+$/.test(startRaw.trim()) && /^\d+$/.test(endRaw.trim())) {
      return { startAt: Number(startRaw), endAtExclusive: Number(endRaw), interval };
    }
    return {
      startAt: parseBoundHttp(startRaw, timezone, false),
      endAtExclusive: parseBoundHttp(endRaw, timezone, true),
      interval,
    };
  }
  return { interval };
}

function extractWindowFromSearch(
  url: URL,
  timezone: string,
  nowMs: number,
  body?: Record<string, unknown>,
): { startAt: number; endAtExclusive: number; interval: ReportInterval } {
  const explicit = parseOptionalWindowBounds(url, timezone, body);
  if (explicit.startAt !== undefined && explicit.endAtExclusive !== undefined) {
    return {
      startAt: explicit.startAt,
      endAtExclusive: explicit.endAtExclusive,
      interval: explicit.interval,
    };
  }
  const period =
    url.searchParams.get("period") ??
    (typeof body?.period === "string" ? body.period : "last_30_days");
  const win = resolvePeriodWindowMs(period, timezone, nowMs);
  return { startAt: win.startAt, endAtExclusive: win.endAtExclusive, interval: explicit.interval };
}

function parseFiltersParam(raw: unknown): AnalyticsFilter[] | undefined {
  if (Array.isArray(raw)) {
    return raw as AnalyticsFilter[];
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw createHttpError("filters must be a valid JSON array.", 400, "invalid_filters");
    }
    if (!Array.isArray(parsed)) {
      throw createHttpError("filters must be a JSON array.", 400, "invalid_filters");
    }
    return parsed as AnalyticsFilter[];
  }
  return undefined;
}

function parseAlertFiltersInput(raw: unknown): AnalyticsFilter[] | undefined {
  if (Array.isArray(raw)) {
    return raw as AnalyticsFilter[];
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw createHttpError("filtersJson must be valid JSON.", 400, "invalid_filters");
    }
    return parseAlertFiltersInput(parsed);
  }
  if (raw && typeof raw === "object") {
    const out: AnalyticsFilter[] = [];
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      if (!key || typeof val !== "string") continue;
      const trimmed = val.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("!contains:")) {
        out.push({ key, operator: "does_not_contain", value: trimmed.slice(10) });
      } else if (trimmed.startsWith("contains:")) {
        out.push({ key, operator: "contains", value: trimmed.slice(9) });
      } else if (trimmed.startsWith("!")) {
        out.push({ key, operator: "is_not", value: trimmed.slice(1) });
      } else {
        out.push({ key, operator: "is", value: trimmed });
      }
    }
    return out;
  }
  return undefined;
}

function parseAsOfParam(url: URL, body?: Record<string, unknown>): number | undefined {
  if (typeof body?.asOf === "number" && Number.isFinite(body.asOf)) {
    return body.asOf;
  }
  const raw = url.searchParams.get("asOf")?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw createHttpError("asOf must be a numeric epoch timestamp.", 400, "invalid_query_param");
  }
  return Number(raw);
}

function buildFallbackVisitorRow(
  visitor: NonNullable<Awaited<ReturnType<EngineContext["store"]["getVisitor"]>>>,
  website: WebsiteRecord,
  timeline: Awaited<ReturnType<EngineContext["store"]["queryVisitorTimelines"]>>[string] | undefined,
): VisitorSummaryRow {
  const events = timeline?.events ?? [];
  let pageviews = 0;
  let goalsCount = 0;
  let paymentsCount = 0;
  let revenueMinor = 0;
  let entryPath: string | null = visitor.lastPath ?? null;
  for (const ev of events) {
    if (ev.kind === "pageview") {
      pageviews += 1;
      if (ev.path) entryPath = ev.path;
    } else if (ev.kind === "goal") {
      goalsCount += 1;
    } else if (ev.kind === "capture") {
      paymentsCount += 1;
      revenueMinor += ev.siteAmountMinor ?? ev.amountMinor ?? 0;
    } else if (ev.kind === "refund") {
      revenueMinor -= ev.siteAmountMinor ?? ev.amountMinor ?? 0;
    }
  }
  return {
    visitorId: visitor.visitorId,
    profileId: visitor.profileId ?? null,
    externalUserId: visitor.externalUserId ?? null,
    identifiedAt: visitor.identifiedAt ?? null,
    firstSeenAt: visitor.firstSeenAt,
    lastSeenAt: visitor.lastSeenAt,
    visitCount: visitor.visitCount,
    pageviews,
    goalsCount,
    paymentsCount,
    revenueMinor,
    currency: requireCurrencyCode(website.currency, "USD"),
    country: visitor.lastCountry ?? null,
    region: visitor.lastRegion ?? null,
    city: visitor.lastCity ?? null,
    device: visitor.lastDevice ?? null,
    browser: visitor.lastBrowser ?? null,
    os: visitor.lastOs ?? null,
    referrer: visitor.lastReferrer ?? null,
    channel: visitor.lastChannel ?? null,
    hostname: visitor.lastHostname ?? null,
    entryPath,
    lastPath: visitor.lastPath ?? null,
    traits: stripReservedPublicTraits(parseJsonRecord(visitor.traitsJson)) as Record<string, string>,
    traitName: visitor.traitName ?? null,
    traitImage: visitor.traitImage ?? null,
  };
}

function sortBreakdownItems(
  items: readonly BreakdownItem[],
  sortRaw?: string | null,
  sortDirRaw?: string | null,
): BreakdownItem[] {
  if (!sortRaw || !sortRaw.trim()) return [...items];
  const raw = sortRaw.trim();
  const explicitSign = raw.startsWith("-") ? "desc" : raw.startsWith("+") ? "asc" : null;
  const fieldRaw = explicitSign ? raw.slice(1) : raw;
  const dir =
    sortDirRaw?.trim().toLowerCase() === "asc"
      ? "asc"
      : sortDirRaw?.trim().toLowerCase() === "desc"
        ? "desc"
        : explicitSign ?? "desc";
  const mult = dir === "asc" ? 1 : -1;
  const field = fieldRaw === "revenue" ? "revenueMinor" : fieldRaw;
  const copy = [...items];
  if (field === "value") {
    copy.sort((a, b) => a.value.localeCompare(b.value) * mult);
    return copy;
  }
  const numericKey = field as keyof Pick<
    BreakdownItem,
    | "visitors"
    | "sessions"
    | "pageviews"
    | "events"
    | "payments"
    | "customers"
    | "revenueMinor"
    | "bounceRatePercent"
    | "avgSessionDurationMs"
    | "conversionRatePercent"
  >;
  const allowedKeys = new Set<string>([
    "visitors",
    "sessions",
    "pageviews",
    "events",
    "payments",
    "customers",
    "revenueMinor",
    "bounceRatePercent",
    "avgSessionDurationMs",
    "conversionRatePercent",
  ]);
  if (!allowedKeys.has(field)) {
    throw createHttpError(`Unsupported breakdown sort field "${field}".`, 400, "invalid_query_param");
  }
  copy.sort((a, b) => {
    const va = a[numericKey];
    const vb = b[numericKey];
    const na = typeof va === "number" && Number.isFinite(va) ? va : dir === "asc" ? Infinity : -Infinity;
    const nb = typeof vb === "number" && Number.isFinite(vb) ? vb : dir === "asc" ? Infinity : -Infinity;
    if (na === nb) return a.value.localeCompare(b.value);
    return (na - nb) * mult;
  });
  return copy;
}

function defaultScopesForTokenScope(scope: "account" | "website" | "management" | "notes"): string[] {
  if (scope === "website") return [...SITE_KEY_DEFAULT_SCOPES];
  if (scope === "notes") return ["notes:read", "notes:write"];
  if (scope === "management") return ["websites:read", "settings:read"];
  return ["analytics:read"];
}

function validateDashboardTokenPermissions(
  rawPermissions: unknown,
  tokenScope: string,
  allowUndefinedDefault = false,
): string[] {
  if (rawPermissions === undefined) {
    if (allowUndefinedDefault) {
      return defaultScopesForTokenScope(
        tokenScope as "account" | "website" | "management" | "notes",
      );
    }
    throw createHttpError("permissions array is required.", 400, "invalid_scope");
  }
  if (!Array.isArray(rawPermissions)) {
    throw createHttpError("permissions must be an array of scope strings.", 400, "invalid_scope");
  }
  const strings = rawPermissions.filter((p): p is string => typeof p === "string");
  if (strings.length !== rawPermissions.length || strings.length === 0) {
    throw createHttpError("permissions must contain at least one valid scope string.", 400, "invalid_scope");
  }
  try {
    return assertValidTokenScopes(
      strings,
      tokenScope === "website" ? { allowlist: SITE_KEY_ALLOWED_SCOPES } : undefined,
    );
  } catch (err) {
    throw createHttpError(
      err instanceof Error ? err.message : "Invalid token permissions.",
      400,
      "invalid_scope",
    );
  }
}

async function hasRegisteredOwner(ctx: EngineContext): Promise<boolean> {
  if (!ctx.deps.authUserStore) {
    return false;
  }
  return (await ctx.deps.authUserStore.countAuthUsers()) > 0;
}

async function buildDashboardReportPayload(
  ctx: EngineContext,
  website: WebsiteRecord,
  input: {
    startAt: number;
    endAtExclusive: number;
    timezone: string;
    interval: ReportInterval;
    fields?: BreakdownDimension[];
    filters?: AnalyticsFilter[];
    comparison?: { startAt: number; endAtExclusive: number };
    asOf?: number;
    includePrivateNotes: boolean;
  },
): Promise<DashboardResult> {
  const cur = requireCurrencyCode(website.currency, "USD");
  const fields: BreakdownDimension[] = input.fields ?? ALL_DASHBOARD_DIMENSIONS;
  const [report, funnels, notesPage] = await Promise.all([
    queryReportWindowWithFx(
      ctx.store,
      {
        websiteId: website.websiteId,
        startAt: input.startAt,
        endAtExclusive: input.endAtExclusive,
        timezone: input.timezone,
        currency: cur,
        interval: input.interval,
        fields,
        filters: input.filters,
        comparison: input.comparison,
        asOf: input.asOf,
        revenueMetric: website.revenueMetric,
        includeRenewalRevenue: website.includeRenewalRevenue,
      },
      ctx.deps.fxRates,
    ),
    ctx.store.listFunnels(website.websiteId),
    input.includePrivateNotes
      ? ctx.store.listNotes({
          websiteId: website.websiteId,
          startAt: input.startAt,
          endAtExclusive: input.endAtExclusive,
          limit: 100,
          offset: 0,
        })
      : Promise.resolve({ rows: [], total: 0, hasMore: false }),
  ]);

  const activeFunnels = funnels.filter((f) => f.active);
  const funnelResults: FunnelWindowResult[] = [];
  for (const f of activeFunnels) {
    const steps = parseArray(f.stepsJson) as FunnelStep[];
    const res = await queryFunnelWithFx(
      ctx.store,
      {
        websiteId: website.websiteId,
        funnelId: f.funnelId,
        steps,
        startAt: input.startAt,
        endAtExclusive: input.endAtExclusive,
        timezone: input.timezone,
        currency: cur,
        filters: input.filters,
        asOf: input.asOf,
      },
      ctx.deps.fxRates,
    );
    funnelResults.push(res);
  }

  return {
    website: sanitizeNoSecretsResponse(website) as DashboardResult["website"],
    asOf: input.asOf ?? ctx.nowMs(),
    status: "complete",
    report,
    goalDefinitions: parseJsonRecord(website.goalDefinitionsJson) as DashboardResult["goalDefinitions"],
    notes: notesPage.rows,
    funnels: activeFunnels,
    funnelResults,
    preferences: parseJsonRecord(website.preferencesJson) as DashboardResult["preferences"],
    preferencesRevision: website.preferencesRevision,
    firstObservedAt: report.firstObservedAt ?? null,
    coverage: {
      ...report.coverage,
      reasons: report.coverage.complete ? [] : ["approximate_visitor_union"],
    },
  };
}

export async function handleDashboardBff(
  ctx: EngineContext,
  req: Request,
  url: URL,
): Promise<Response | null> {
  if (!url.pathname.startsWith("/api/dashboard/")) {
    return null;
  }

  const rawTail = url.pathname.slice("/api/dashboard/".length);
  const method = req.method;

  try {
    if (rawTail === "bootstrap" && method === "GET") {
      const operator = await ctx.auth.resolveOperator(req);
      let websites: WebsiteWithRole[] = [];
      let needsOnboarding = false;
      if (operator) {
        websites = await ctx.store.listWebsitesForUser(operator.userId);
        needsOnboarding = websites.length === 0;
      } else {
        needsOnboarding = true;
      }
      const hasOwner = await hasRegisteredOwner(ctx);
      return jsonResponse({
        authenticated: Boolean(operator),
        mode: ctx.auth.mode,
        needsOnboarding,
        needsInitialOwnerSetup:
          !operator && ctx.auth.mode === "standalone" && !hasOwner,
        operator,
        websites: websites.map((w) => sanitizeNoSecretsResponse(w)),
        accountsAddonEnabled: Boolean(ctx.deps.userBridge),
      });
    }

    if (rawTail === "auth/sign-in" && method === "POST") {
      if (!ctx.auth.signInWithPassword) {
        throw createHttpError("Password sign-in is disabled in embedded auth mode.", 400, "unsupported_auth_mode");
      }
      const now = ctx.nowMs();
      const ip = extractSafeClientIp(ctx, req) ?? "anon";
      const rl = await ctx.store.consumeRateLimitBucket(`auth:signin:${ip}`, 30, 60_000, now);
      if (!rl.allowed) {
        return jsonResponse({ status: "error", error: "Too many sign-in attempts." }, 429, { rateLimit: rl });
      }
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!email || !password) {
        throw createHttpError("Email and password are required.", 400, "invalid_credentials");
      }
      const signed = await ctx.auth.signInWithPassword(email, password);
      if (!signed) {
        throw createHttpError("Invalid email or password.", 401, "invalid_credentials");
      }
      const websites = await ctx.store.listWebsitesForUser(signed.operator.userId);
      return jsonResponse(
        {
          authenticated: true,
          mode: ctx.auth.mode,
          needsOnboarding: websites.length === 0,
          needsInitialOwnerSetup: false,
          operator: signed.operator,
          websites: websites.map((w) => sanitizeNoSecretsResponse(w)),
          accountsAddonEnabled: Boolean(ctx.deps.userBridge),
        },
        200,
        { setCookie: signed.setCookieHeader, rateLimit: rl },
      );
    }

    if (rawTail === "auth/sign-up" && method === "POST") {
      if (!ctx.auth.signUpInitialOwner) {
        throw createHttpError("Sign-up is disabled in embedded auth mode.", 400, "unsupported_auth_mode");
      }
      if (await hasRegisteredOwner(ctx)) {
        return jsonResponse(
          {
            status: "error",
            code: "initial_owner_already_exists",
            error: "Initial owner account already exists. Please sign in.",
          },
          403,
        );
      }
      const now = ctx.nowMs();
      const ip = extractSafeClientIp(ctx, req) ?? "anon";
      const rl = await ctx.store.consumeRateLimitBucket(`auth:signup:${ip}`, 20, 60_000, now);
      if (!rl.allowed) {
        return jsonResponse({ status: "error", error: "Too many sign-up attempts." }, 429, { rateLimit: rl });
      }
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw createHttpError("Valid email is required.", 400, "invalid_email");
      }
      if (password.length < 8) {
        throw createHttpError("Password must be at least 8 characters.", 400, "weak_password");
      }
      const created = await ctx.auth.signUpInitialOwner({
        email,
        password,
        name: typeof body.name === "string" ? body.name.trim() : undefined,
      });
      return jsonResponse(
        {
          authenticated: true,
          mode: ctx.auth.mode,
          needsOnboarding: true,
          needsInitialOwnerSetup: false,
          operator: created.operator,
          websites: [],
          accountsAddonEnabled: Boolean(ctx.deps.userBridge),
        },
        201,
        { setCookie: created.setCookieHeader, rateLimit: rl },
      );
    }

    if (rawTail === "auth/sign-out" && method === "POST") {
      const signedOut = ctx.auth.signOut ? await ctx.auth.signOut(req) : null;
      return jsonResponse(
        { ok: true },
        200,
        signedOut ? { setCookie: signedOut.setCookieHeader } : undefined,
      );
    }

    if (rawTail === "onboarding" && method === "POST") {
      let operator = await ctx.auth.resolveOperator(req);
      let setCookie: string | null = null;
      if (!operator) {
        if (!ctx.auth.signUpInitialOwner) {
          throw createHttpError("Authentication required.", 401, "unauthorized");
        }
        if (await hasRegisteredOwner(ctx)) {
          return jsonResponse(
            {
              status: "error",
              code: "initial_owner_already_exists",
              error: "Sign in required before creating additional websites.",
            },
            403,
          );
        }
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
      const currency = requireCurrencyCode(typeof body.currency === "string" ? body.currency : "USD");
      if (!operator) {
        const ownerEmail = typeof body.ownerEmail === "string" ? body.ownerEmail.trim().toLowerCase() : "";
        const ownerPassword = typeof body.ownerPassword === "string" ? body.ownerPassword : "";
        if (!ownerEmail || ownerPassword.length < 8) {
          throw createHttpError("Valid ownerEmail and ownerPassword (>=8 chars) required.", 400, "invalid_onboarding");
        }
        const signup = await ctx.auth.signUpInitialOwner!({
          email: ownerEmail,
          password: ownerPassword,
          name: typeof body.ownerName === "string" ? body.ownerName.trim() : undefined,
        });
        operator = signup.operator;
        setCookie = signup.setCookieHeader;
      }
      const website = await ctx.store.createWebsite({
        ownerUserId: operator.userId,
        domain,
        name: typeof body.name === "string" ? body.name.trim() : null,
        timezone,
        currency,
      });
      return jsonResponse({ website: sanitizeNoSecretsResponse(website), operator }, 201, { setCookie });
    }

    if (rawTail.startsWith("public/") && method === "GET") {
      const slug = decodeURIComponent(rawTail.slice("public/".length)).trim();
      const website = await ctx.store.getWebsiteBySlug(slug);
      if (!website || !website.isPublicDashboardEnabled) {
        throw createHttpError("Public dashboard not found.", 404, "not_found");
      }
      if (website.publicShareTokenHash) {
        const provided =
          req.headers.get("x-share-token")?.trim() ||
          url.searchParams.get("shareToken")?.trim() ||
          url.searchParams.get("token")?.trim() ||
          "";
        if (!provided) {
          throw createHttpError("Public share token required.", 401, "share_token_required");
        }
        const providedHash = await sha256Hex(provided);
        if (!timingSafeEqualStrings(providedHash, website.publicShareTokenHash)) {
          throw createHttpError("Invalid share token.", 403, "invalid_share_token");
        }
      }
      if (website.publicPasswordHash) {
        const providedPass =
          req.headers.get("x-public-password") ?? url.searchParams.get("password") ?? "";
        if (!providedPass) {
          return jsonResponse(
            { status: "error", error: "Password required.", code: "password_required", requiresPassword: true },
            401,
          );
        }
        const valid = await ctx.passwordHasher.verify(providedPass, website.publicPasswordHash);
        if (!valid) {
          return jsonResponse(
            { status: "error", error: "Incorrect password.", code: "invalid_password", requiresPassword: true },
            401,
          );
        }
      }

      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const win = extractWindowFromSearch(url, tz, ctx.nowMs());
      const compStartRaw = url.searchParams.get("comparisonStartAt");
      const compEndRaw = url.searchParams.get("comparisonEndAt");
      let comparison: { startAt: number; endAtExclusive: number } | undefined;
      if (compStartRaw && compEndRaw) {
        comparison = {
          startAt: /^\d+$/.test(compStartRaw.trim())
            ? Number(compStartRaw)
            : parseBoundHttp(compStartRaw, tz, false),
          endAtExclusive: /^\d+$/.test(compEndRaw.trim())
            ? Number(compEndRaw)
            : parseBoundHttp(compEndRaw, tz, true),
        };
      }
      const filters = parseFiltersParam(url.searchParams.get("filters"));
      const asOf = parseAsOfParam(url);
      const full = await buildDashboardReportPayload(ctx, website, {
        ...win,
        timezone: tz,
        filters,
        comparison,
        asOf,
        includePrivateNotes: false,
      });
      const publicPayload: PublicDashboardResult & { firstObservedAt?: number | null } = {
        website: full.website,
        asOf: full.asOf,
        status: full.status,
        report: full.report,
        goalDefinitions: full.goalDefinitions,
        funnels: full.funnels,
        funnelResults: full.funnelResults,
        coverage: full.coverage,
        firstObservedAt: full.firstObservedAt ?? null,
      };
      return jsonResponse(publicPayload);
    }

    const operator = await requireDashboardOperator(ctx, req);

    if (rawTail === "oauth/preview" && method === "GET") {
      const clientId = url.searchParams.get("client_id")?.trim() ?? "";
      if (!clientId) {
        throw createHttpError("client_id is required.", 400, "invalid_client");
      }
      const clientRec = await ctx.store.findAuthSessionByTokenHash(
        await sha256Hex(`client:${clientId}`),
      );
      if (!clientRec || clientRec.kind !== "oauth_client" || clientRec.revokedAt) {
        throw createHttpError("Unknown OAuth client_id.", 400, "invalid_client");
      }
      const redirectUris = parseArray(clientRec.redirectUrisJson).filter(
        (x): x is string => typeof x === "string",
      );
      const requestedRedirect = url.searchParams.get("redirect_uri")?.trim();
      if (requestedRedirect && !redirectUris.includes(requestedRedirect)) {
        throw createHttpError(
          "redirect_uri is not registered for this client.",
          400,
          "invalid_redirect_uri",
        );
      }
      const allowedScopes = parseArray(clientRec.scopesJson).filter(
        (x): x is string => typeof x === "string",
      );
      return jsonResponse({
        clientId,
        clientName: clientRec.clientName ?? "MCP Client",
        redirectUris,
        allowedScopes,
      });
    }

    if (rawTail === "account" && method === "PATCH") {
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
      const updated = await ctx.auth.updateOperatorProfile(operator.userId, {
        ...(typeof body.name === "string" || body.name === null ? { name: body.name } : {}),
        ...(typeof body.imageUrl === "string" || body.imageUrl === null
          ? { imageUrl: body.imageUrl }
          : {}),
      });
      return jsonResponse({ operator: updated });
    }

    if (rawTail === "team/accept" && method === "POST") {
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 4096 });
      const token = typeof body.token === "string" ? body.token.trim() : "";
      if (!token) {
        throw createHttpError("Invitation token is required.", 400, "missing_token");
      }
      const now = ctx.nowMs();
      const tokenHash = await sha256Hex(token);
      const invite = await ctx.store.findWebsiteInvitationByTokenHash(tokenHash);
      if (!invite || invite.status !== "pending") {
        throw createHttpError("Team invitation not found.", 404, "invitation_not_found");
      }
      if (!invite.invitationExpiresAt || invite.invitationExpiresAt <= now) {
        throw createHttpError("Team invitation has expired.", 410, "invitation_expired");
      }
      const inviteEmail = invite.email?.trim().toLowerCase() ?? "";
      const operatorEmail = operator.email?.trim().toLowerCase() ?? "";
      if (!inviteEmail || !operatorEmail || inviteEmail !== operatorEmail) {
        throw createHttpError(
          "Signed-in email does not match the invited email address.",
          403,
          "email_mismatch",
        );
      }
      const activated = await ctx.store.activateWebsiteInvitation({
        tokenHash,
        userId: operator.userId,
        nowMs: now,
      });
      if (!activated) {
        throw createHttpError("Team invitation could not be activated.", 404, "invitation_not_found");
      }
      return jsonResponse({ websiteId: activated.websiteId, role: activated.role });
    }

    if (rawTail === "oauth" && method === "GET") {
      const sessions = await ctx.store.listAuthSessionsByUserOrClient({
        userId: operator.userId,
        kind: "oauth_consent",
      });
      return jsonResponse({
        connections: sessions
          .filter((s) => !s.revokedAt)
          .map((s) => ({
            consentId: s.consentId ?? s.id,
            clientId: s.clientId ?? "",
            clientName: s.clientName ?? null,
            scopes: parseArray(s.scopesJson),
            websiteIds: parseArray(s.websiteIdsJson),
            createdAt: s.createdAt,
            expiresAt: s.consentExpiresAt ?? null,
          })),
      });
    }

    if (rawTail.startsWith("oauth/") && method === "DELETE") {
      const consentId = decodeURIComponent(rawTail.slice("oauth/".length)).trim();
      const now = ctx.nowMs();
      await ctx.store.revokeAuthSession({ userId: operator.userId, consentId });
      const derived = await ctx.store.listApiTokens({
        ownerUserId: operator.userId,
        oauthConsentId: consentId,
      });
      for (const tok of derived) {
        await ctx.store.revokeApiToken(tok.id, tok.ownerUserId);
      }
      return jsonResponse({ revoked: true, consentId });
    }

    if (rawTail === "seed" && method === "POST") {
      const body = await readJsonBody<Record<string, unknown>>(req, {
        maxBytes: 8192,
        allowEmpty: true,
      });
      const maybeId =
        typeof body.websiteId === "string" && body.websiteId.trim()
          ? body.websiteId.trim()
          : url.searchParams.get("websiteId")?.trim();
      let targetSite: WebsiteRecord | undefined;
      if (maybeId) {
        const access = await requireDashboardSiteAccess(ctx, operator, maybeId, "member");
        targetSite = access.website;
      }
      const seeded = await seedSyntheticWorkspace(ctx.store, {
        website: targetSite,
        ownerUserId: operator.userId,
        domain: typeof body.domain === "string" ? body.domain : undefined,
        timezone: typeof body.timezone === "string" ? body.timezone : undefined,
        currency: typeof body.currency === "string" ? body.currency : undefined,
        visitorCount: typeof body.visitorCount === "number" ? body.visitorCount : undefined,
        days: typeof body.days === "number" ? body.days : undefined,
        seed: typeof body.seed === "string" ? body.seed : undefined,
        nowMs: ctx.nowMs(),
      });
      return jsonResponse({ seeded: true, ...seeded });
    }

    if (rawTail === "websites") {
      if (method === "GET") {
        const list = await ctx.store.listWebsitesForUser(operator.userId);
        return jsonResponse({ websites: list.map((w) => sanitizeNoSecretsResponse(w)) });
      }
      if (method === "POST") {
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
        const created = await ctx.store.createWebsite({
          ownerUserId: operator.userId,
          domain,
          name: typeof body.name === "string" ? body.name.trim() : null,
          timezone,
          currency: requireCurrencyCode(typeof body.currency === "string" ? body.currency : "USD"),
          isCookieless: body.isCookieless === true,
        });
        return jsonResponse({ website: sanitizeNoSecretsResponse(created) }, 201);
      }
    }

    let pathSiteId: string | undefined;
    let route = rawTail;
    if (rawTail.startsWith("websites/")) {
      const rest = rawTail.slice("websites/".length);
      const slash = rest.indexOf("/");
      pathSiteId = decodeURIComponent(slash >= 0 ? rest.slice(0, slash) : rest).trim();
      route = slash >= 0 ? rest.slice(slash + 1) : "";

      if (route === "") {
        if (method === "GET") {
          const { website, role } = await requireDashboardSiteAccess(ctx, operator, pathSiteId, "viewer");
          return jsonResponse({ website: sanitizeNoSecretsResponse(website), role });
        }
        if (method === "DELETE") {
          await requireDashboardSiteAccess(ctx, operator, pathSiteId, "owner");
          const deleted = await ctx.store.deleteWebsite(pathSiteId);
          return jsonResponse({ deleted: deleted.deleted, websiteId: pathSiteId });
        }
        if (method === "PATCH" || method === "PUT") {
          const { website } = await requireDashboardSiteAccess(ctx, operator, pathSiteId, "owner");
          const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 32_768 });
          const expectedRev =
            typeof body.expectedRevision === "number" ? body.expectedRevision : undefined;

          const patch: Record<string, unknown> = {};
          for (const key of [
            "domain",
            "name",
            "logoUrl",
            "kpi",
            "kpiColorScheme",
            "revenueMetric",
            "includeRenewalRevenue",
            "isPublicDashboardEnabled",
            "publicShareSlug",
            "isPublicDataEnabled",
            "isCookieless",
            "isAttackModeEnabled",
            "isAllHostnamesAllowed",
            "showBotTraffic",
          ]) {
            if (key in body) patch[key] = body[key];
          }
          if (typeof body.revenueMetric === "string") {
            if (body.revenueMetric !== "gross" && body.revenueMetric !== "net") {
              throw createHttpError("revenueMetric must be 'gross' or 'net'.", 400, "bad_request");
            }
          }
          if (typeof body.timezone === "string") {
            if (!isValidTimeZone(body.timezone)) {
              throw createHttpError(`Invalid timezone "${body.timezone}".`, 400, "invalid_timezone");
            }
            patch.timezone = body.timezone;
          }
          if ("reportConfig" in body && body.reportConfig && typeof body.reportConfig === "object") {
            patch.reportConfigJson = JSON.stringify(body.reportConfig);
          } else if (typeof body.reportConfigJson === "string") {
            patch.reportConfigJson = JSON.stringify(parseJsonRecord(body.reportConfigJson));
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
          } else if (typeof body.mentionKeywordsJson === "string") {
            const rawKeywords = parseArray(body.mentionKeywordsJson).filter(
              (k): k is string => typeof k === "string",
            );
            const normalizedKeywords = normalizeMentionKeywords(rawKeywords);
            if (!normalizedKeywords) {
              throw createHttpError(
                "Invalid mentionKeywords value.",
                400,
                "invalid_mention_keywords",
              );
            }
            patch.mentionKeywordsJson = JSON.stringify(normalizedKeywords);
          }
          if (
            "integrationPreferences" in body &&
            body.integrationPreferences &&
            typeof body.integrationPreferences === "object"
          ) {
            patch.integrationPreferencesJson = JSON.stringify(body.integrationPreferences);
          } else if (typeof body.integrationPreferencesJson === "string") {
            patch.integrationPreferencesJson = JSON.stringify(
              parseJsonRecord(body.integrationPreferencesJson),
            );
          }
          if (
            "goalDefinitions" in body &&
            body.goalDefinitions &&
            typeof body.goalDefinitions === "object"
          ) {
            patch.goalDefinitionsJson = JSON.stringify(body.goalDefinitions);
          } else if (typeof body.goalDefinitionsJson === "string") {
            patch.goalDefinitionsJson = JSON.stringify(parseJsonRecord(body.goalDefinitionsJson));
          }
          if (
            ("botSettings" in body && body.botSettings && typeof body.botSettings === "object") ||
            typeof body.botSettingsJson === "string"
          ) {
            const rawBot =
              "botSettings" in body && body.botSettings && typeof body.botSettings === "object"
                ? (body.botSettings as Record<string, unknown>)
                : parseJsonRecord(body.botSettingsJson as string);
            patch.botSettingsJson = JSON.stringify(
              applyBotSettingsPatch(website.botSettingsJson, rawBot, {
                hasBotToken: Boolean(website.botTokenDigest),
              }),
            );
          }
          if (body.publicShareTokenHash === null) {
            patch.publicShareTokenHash = null;
          }
          if (typeof body.publicPassword === "string" && body.publicPassword) {
            patch.publicPasswordHash = await ctx.passwordHasher.hash(body.publicPassword);
          } else if (body.publicPassword === null) {
            patch.publicPasswordHash = null;
          }
          if (Array.isArray(body.allowedHostnames)) {
            patch.allowedHostnamesJson = JSON.stringify(body.allowedHostnames);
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
          return jsonResponse({ website: sanitizeNoSecretsResponse(updated) });
        }
      }

      if (route === "share-token" && method === "POST") {
        const { website } = await requireDashboardSiteAccess(ctx, operator, pathSiteId, "owner");
        const plaintext = `dfsh_${randomBase64Url(24)}`;
        const hash = await sha256Hex(plaintext);
        await ctx.store.updateWebsite(website.websiteId, { publicShareTokenHash: hash });
        return jsonResponse({ plaintext });
      }
    }

    if (route === "preferences" && (method === "PATCH" || method === "PUT")) {
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "member");
      const currentPrefs = parseJsonRecord(website.preferencesJson);
      const merged = { ...currentPrefs, ...(body.preferences as Record<string, unknown> ?? body) };
      delete (merged as Record<string, unknown>).expectedRevision;
      delete (merged as Record<string, unknown>).websiteId;
      const expectedRev =
        typeof body.expectedRevision === "number" ? body.expectedRevision : undefined;
      const updated = await ctx.store.updateWebsite(
        website.websiteId,
        { preferencesJson: JSON.stringify(merged) },
        expectedRev,
      );
      return jsonResponse({
        preferences: parseJsonRecord(updated.preferencesJson),
        preferencesRevision: updated.preferencesRevision,
      });
    }

    if (route === "report" && (method === "GET" || method === "POST")) {
      const body =
        method === "POST"
          ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384, allowEmpty: true })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const tz = parseTimezoneParam(
        url.searchParams.get("timezone") ?? (typeof body?.timezone === "string" ? body.timezone : null),
        website.timezone,
      );
      const win = extractWindowFromSearch(url, tz, ctx.nowMs(), body);
      const filters = parseFiltersParam(body?.filters ?? url.searchParams.get("filters"));
      const rawFields = Array.isArray(body?.dimensions)
        ? body.dimensions
        : Array.isArray(body?.fields)
          ? body.fields
          : undefined;
      const fields = rawFields
        ? (rawFields.filter((f): f is BreakdownDimension => typeof f === "string") as BreakdownDimension[])
        : undefined;
      const compBody =
        body?.comparison && typeof body.comparison === "object"
          ? (body.comparison as { startAt?: unknown; endAtExclusive?: unknown })
          : undefined;
      const comparison =
        compBody &&
        typeof compBody.startAt === "number" &&
        typeof compBody.endAtExclusive === "number"
          ? { startAt: compBody.startAt, endAtExclusive: compBody.endAtExclusive }
          : undefined;
      const asOf = parseAsOfParam(url, body);
      const isAllTime = body?.allTime === true || url.searchParams.get("allTime") === "true";

      let payload = await buildDashboardReportPayload(ctx, website, {
        ...win,
        timezone: tz,
        filters,
        fields,
        comparison,
        asOf,
        includePrivateNotes: true,
      });
      if (
        isAllTime &&
        typeof payload.firstObservedAt === "number" &&
        payload.firstObservedAt < win.startAt &&
        payload.firstObservedAt < win.endAtExclusive
      ) {
        payload = await buildDashboardReportPayload(ctx, website, {
          ...win,
          startAt: payload.firstObservedAt,
          timezone: tz,
          filters,
          fields,
          comparison,
          asOf,
          includePrivateNotes: true,
        });
      }
      return jsonResponse(payload);
    }

    if (route === "daily" && method === "GET") {
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const win = extractWindowFromSearch(url, tz, ctx.nowMs());
      const filters = parseFiltersParam(url.searchParams.get("filters"));
      const asOf = parseAsOfParam(url);
      const currency = requireCurrencyCode(website.currency, "USD");
      const report = await queryReportWindowWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          startAt: win.startAt,
          endAtExclusive: win.endAtExclusive,
          timezone: tz,
          currency,
          interval: "day",
          filters,
          asOf,
          revenueMetric: website.revenueMetric,
          includeRenewalRevenue: website.includeRenewalRevenue,
        },
        ctx.deps.fxRates,
      );
      const summary: DailySummary = {
        websiteId: website.websiteId,
        timezone: tz,
        currency,
        days: report.series.map((p) => ({
          dateKey: p.dateKey,
          visitors: p.visitors,
          sessions: p.sessions,
          pageviews: p.pageviews,
          payments: p.payments,
          grossMinor: p.grossMinor,
          refundsMinor: p.refundsMinor,
          netFlowMinor: p.netFlowMinor,
        })),
        totals: {
          visitors: report.summary.visitors,
          sessions: report.summary.sessions,
          pageviews: report.summary.pageviews,
          payments: report.summary.payments,
          grossMinor: report.summary.grossMinor,
          refundsMinor: report.summary.refundsMinor,
          netFlowMinor: report.summary.netFlowMinor,
        },
      };
      return jsonResponse(summary);
    }

    if (route === "history" && method === "GET") {
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const win = extractWindowFromSearch(url, tz, ctx.nowMs());
      const filters = parseFiltersParam(url.searchParams.get("filters"));
      const asOf = parseAsOfParam(url);
      const currency = requireCurrencyCode(website.currency, "USD");
      const report = await queryReportWindowWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          startAt: win.startAt,
          endAtExclusive: win.endAtExclusive,
          timezone: tz,
          currency,
          interval: win.interval,
          filters,
          asOf,
          revenueMetric: website.revenueMetric,
          includeRenewalRevenue: website.includeRenewalRevenue,
        },
        ctx.deps.fxRates,
      );
      return jsonResponse({
        websiteId: website.websiteId,
        timezone: tz,
        currency,
        interval: win.interval,
        summary: report.summary,
        totals: report.summary,
        series: report.series,
      });
    }

    if (route === "breakdowns" && (method === "GET" || method === "POST")) {
      const body =
        method === "POST"
          ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384, allowEmpty: true })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const dim = ((typeof body?.dimension === "string" ? body.dimension.trim() : "") ||
        url.searchParams.get("dimension")?.trim() ||
        "country") as BreakdownDimension;
      const tz = parseTimezoneParam(
        url.searchParams.get("timezone") ?? (typeof body?.timezone === "string" ? body.timezone : null),
        website.timezone,
      );
      const win = extractWindowFromSearch(url, tz, ctx.nowMs(), body);
      const filters = parseFiltersParam(body?.filters ?? url.searchParams.get("filters"));
      const asOf = parseAsOfParam(url, body);
      const searchRaw =
        (typeof body?.search === "string" ? body.search : url.searchParams.get("search")) ?? "";
      const sortRaw =
        (typeof body?.sort === "string" ? body.sort : url.searchParams.get("sort")) ?? null;
      const sortDirRaw =
        (typeof body?.sortDir === "string" ? body.sortDir : url.searchParams.get("sortDir")) ?? null;
      const hasLimitParam =
        typeof body?.limit === "number" || url.searchParams.has("limit");
      const hasOffsetParam =
        typeof body?.offset === "number" || url.searchParams.has("offset");
      const limit = hasLimitParam
        ? typeof body?.limit === "number"
          ? parseBoundedInt(String(Math.trunc(body.limit)), "limit", 1, 1000, 100)
          : parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 1000, 100)
        : null;
      const offset = hasOffsetParam
        ? typeof body?.offset === "number"
          ? parseBoundedInt(String(Math.trunc(body.offset)), "offset", 0, 100_000, 0)
          : parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0)
        : 0;

      const report = await queryReportWindowWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          startAt: win.startAt,
          endAtExclusive: win.endAtExclusive,
          timezone: tz,
          currency: requireCurrencyCode(website.currency, "USD"),
          fields: [dim],
          filters,
          asOf,
          revenueMetric: website.revenueMetric,
          includeRenewalRevenue: website.includeRenewalRevenue,
        },
        ctx.deps.fxRates,
      );
      const rawItems = report.breakdowns[dim] ?? [];
      const searchLower = searchRaw.trim().toLowerCase();
      const filtered = searchLower
        ? rawItems.filter((item) => item.value.toLowerCase().includes(searchLower))
        : rawItems;
      const sorted = sortBreakdownItems(filtered, sortRaw, sortDirRaw);
      const paged =
        limit !== null ? sorted.slice(offset, offset + limit) : sorted.slice(offset);
      return jsonResponse({
        dimension: dim,
        rows: paged,
        items: paged,
        total: sorted.length,
        hasMore: limit !== null ? offset + paged.length < sorted.length : false,
      });
    }

    if (route === "mentions" && method === "GET") {
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const bounds = parseOptionalWindowBounds(url, website.timezone);
      const platformRaw = url.searchParams.get("platform")?.trim();
      const platform = platformRaw === "x" || platformRaw === "reddit" ? platformRaw : undefined;
      const search = url.searchParams.get("search")?.trim() || undefined;
      const limit = parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 200, 100);
      const offset = parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0);
      const res = await ctx.store.queryMentions({
        websiteId: website.websiteId,
        ...(bounds.startAt !== undefined ? { startAt: bounds.startAt } : {}),
        ...(bounds.endAtExclusive !== undefined ? { endAtExclusive: bounds.endAtExclusive } : {}),
        ...(platform ? { platform } : {}),
        ...(search ? { search } : {}),
        limit,
        offset,
      });
      return jsonResponse(res);
    }

    if (route === "realtime" && method === "GET") {
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const minutes = Math.max(1, Math.min(60, Number(url.searchParams.get("minutes") ?? 10) || 10));
      const snap = await ctx.store.queryRealtimeSnapshot(
        websiteId,
        ctx.nowMs() - minutes * 60_000,
        2000,
      );
      return jsonResponse(snap);
    }

    if (route === "realtime/stream" && method === "GET") {
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const minutes = Math.max(1, Math.min(60, Number(url.searchParams.get("minutes") ?? 10) || 10));
      const encoder = new TextEncoder();
      const heartbeatMs = ctx.deps.sseHeartbeatMs ?? 5000;
      const maxDurationMs = ctx.deps.sseMaxDurationMs ?? 30_000;

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const pushSnapshot = async () => {
            const snap = await ctx.store.queryRealtimeSnapshot(
              websiteId,
              ctx.nowMs() - minutes * 60_000,
              2000,
            );
            controller.enqueue(encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`));
          };
          await pushSnapshot();

          const intervalId = setInterval(() => {
            pushSnapshot().catch(() => {
              clearInterval(intervalId);
            });
          }, heartbeatMs);

          const timeoutId = setTimeout(() => {
            clearInterval(intervalId);
            try {
              controller.close();
            } catch {
            }
          }, maxDurationMs);

          req.signal.addEventListener("abort", () => {
            clearInterval(intervalId);
            clearTimeout(timeoutId);
            try {
              controller.close();
            } catch {
            }
          });
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        },
      });
    }

    if (route === "funnels" && (method === "GET" || method === "PUT" || method === "POST")) {
      if (method === "GET") {
        const websiteId = getQueryWebsiteId(url, pathSiteId);
        await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
        const funnels = (await ctx.store.listFunnels(websiteId)).filter((f) => f.active);
        return jsonResponse({ funnels });
      }
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 65_536 });
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "member");
      if (Array.isArray(body.funnels)) {
        const expectedRev =
          typeof body.expectedRevision === "number" ? body.expectedRevision : undefined;
        if (expectedRev !== undefined && expectedRev !== website.preferencesRevision) {
          throw createHttpError("Funnel revision conflict.", 409, "revision_conflict");
        }
        const incoming = body.funnels as Array<Record<string, unknown>>;
        const existingFunnels = await ctx.store.listFunnels(website.websiteId);
        const incomingIds = new Set<string>();
        const validated: Array<{
          funnelId: string;
          name: string;
          slug: string;
          stepsJson: string;
          sortOrder: number;
        }> = [];
        for (let i = 0; i < incoming.length; i++) {
          const item = incoming[i]!;
          const rawSteps =
            typeof item.stepsJson === "string"
              ? parseArray(item.stepsJson)
              : Array.isArray(item.steps)
                ? item.steps
                : [];
          const steps = validateFunnelSteps(rawSteps, {
            minSteps: 2,
            maxSteps: 20,
            allowOutbound: true,
          });
          const name = String(item.name ?? "").trim();
          if (!name) {
            throw createHttpError("Funnel name is required.", 400, "invalid_funnel_name");
          }
          const funnelId =
            typeof item.funnelId === "string" && item.funnelId.trim()
              ? item.funnelId.trim()
              : typeof item.id === "string" && item.id.trim()
                ? item.id.trim()
                : randomUuid();
          incomingIds.add(funnelId);
          validated.push({
            funnelId,
            name,
            slug:
              typeof item.slug === "string" && item.slug.trim()
                ? item.slug.trim()
                : slugifyFunnel(name),
            stepsJson: JSON.stringify(steps),
            sortOrder: typeof item.sortOrder === "number" ? item.sortOrder : i,
          });
        }
        let mutated = false;
        for (const f of validated) {
          await ctx.store.saveFunnel({
            websiteId: website.websiteId,
            funnelId: f.funnelId,
            name: f.name,
            slug: f.slug,
            stepsJson: f.stepsJson,
            sortOrder: f.sortOrder,
            active: true,
          });
          mutated = true;
        }
        for (const existing of existingFunnels) {
          if (existing.active && !incomingIds.has(existing.funnelId)) {
            const del = await ctx.store.deleteFunnel(website.websiteId, existing.funnelId);
            if (del.deleted) mutated = true;
          }
        }
        if (mutated) {
          const refreshed = await ctx.store.getWebsiteById(website.websiteId);
          return jsonResponse({
            revision: refreshed?.preferencesRevision ?? website.preferencesRevision,
          });
        }
        const updated = await ctx.store.updateWebsite(website.websiteId, {}, expectedRev);
        return jsonResponse({ revision: updated.preferencesRevision });
      }

      const steps = validateFunnelSteps(body.steps, {
        minSteps: 2,
        maxSteps: 20,
        allowOutbound: true,
      });
      const name = String(body.name ?? "").trim();
      const funnel = await ctx.store.saveFunnel({
        websiteId: website.websiteId,
        funnelId: typeof body.funnelId === "string" && body.funnelId ? body.funnelId : randomUuid(),
        name,
        slug: slugifyFunnel(name),
        stepsJson: JSON.stringify(steps),
        sortOrder: 0,
        active: true,
      });
      return jsonResponse({ funnel }, method === "POST" ? 201 : 200);
    }

    if (
      route.startsWith("funnels/") &&
      route.endsWith("/results") &&
      (method === "GET" || method === "POST")
    ) {
      const funnelId = decodeURIComponent(
        route.slice("funnels/".length, -"/results".length),
      ).trim();
      const body =
        method === "POST"
          ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384, allowEmpty: true })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const funnels = await ctx.store.listFunnels(website.websiteId);
      const funnel: FunnelRecord | undefined = funnels.find(
        (f) => f.active && (f.funnelId === funnelId || f.slug === funnelId),
      );
      if (!funnel) {
        throw createHttpError("Funnel not found.", 404, "funnel_not_found");
      }
      const tz = parseTimezoneParam(
        url.searchParams.get("timezone") ?? (typeof body?.timezone === "string" ? body.timezone : null),
        website.timezone,
      );
      const bounds = parseOptionalWindowBounds(url, tz, body);
      const range =
        bounds.startAt !== undefined && bounds.endAtExclusive !== undefined
          ? { startAt: bounds.startAt, endAtExclusive: bounds.endAtExclusive }
          : body?.startAt === null && body?.endAtExclusive === null
            ? { startAt: null, endAtExclusive: null }
            : (() => {
                const win = resolvePeriodWindowMs("last_30_days", tz, ctx.nowMs());
                return { startAt: win.startAt, endAtExclusive: win.endAtExclusive };
              })();
      const currency = requireCurrencyCode(website.currency, "USD");
      const filters = parseFiltersParam(body?.filters ?? url.searchParams.get("filters"));
      const asOf = parseAsOfParam(url, body);
      const steps = parseArray(funnel.stepsJson) as FunnelStep[];
      const winRes = await queryFunnelWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          funnelId: funnel.funnelId,
          steps,
          startAt: range.startAt,
          endAtExclusive: range.endAtExclusive,
          timezone: tz,
          currency,
          filters,
          asOf,
        },
        ctx.deps.fxRates,
      );
      const payload: FunnelResult = {
        ...winRes,
        funnel,
        startAt: range.startAt,
        endAtExclusive: range.endAtExclusive,
        timezone: tz,
        currency,
      };
      return jsonResponse(payload);
    }

    if (route.startsWith("funnels/") && method === "DELETE") {
      const funnelId = decodeURIComponent(route.slice("funnels/".length)).trim();
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      await requireDashboardSiteAccess(ctx, operator, websiteId, "member");
      const del = await ctx.store.deleteFunnel(websiteId, funnelId);
      await ctx.store.updateWebsite(websiteId, {});
      return jsonResponse({ deleted: del.deleted, funnelId });
    }

    if (route === "goals/properties" && method === "GET") {
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const eventName = requireGoalName(url.searchParams.get("eventName") ?? "");
      const propertyName = url.searchParams.get("propertyName")?.trim() || null;
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const win = extractWindowFromSearch(url, tz, ctx.nowMs());
      const filters = parseFiltersParam(url.searchParams.get("filters"));
      const asOf = parseAsOfParam(url);
      const limit = parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 200, 50);
      const offset = parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0);
      const res = await ctx.store.queryGoalProperties({
        websiteId: website.websiteId,
        eventName,
        propertyName,
        startAt: win.startAt,
        endAtExclusive: win.endAtExclusive,
        timezone: tz,
        filters,
        asOf,
        limit,
        offset,
      });
      const payload: GoalPropertiesResult = {
        ...res,
        startAt: new Date(win.startAt).toISOString(),
        endAt: new Date(win.endAtExclusive).toISOString(),
        timezone: tz,
      };
      return jsonResponse(payload);
    }

    if (route === "goals/definitions" && method === "DELETE") {
      const body = await readJsonBody<Record<string, unknown>>(req, {
        maxBytes: 8192,
        allowEmpty: true,
      });
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "member");
      const rawEventName =
        url.searchParams.get("eventName") ??
        (typeof body.eventName === "string" ? body.eventName : "");
      const eventName = requireGoalName(rawEventName);
      const current = parseJsonRecord(website.goalDefinitionsJson);
      delete current[eventName];
      const updated = await ctx.store.updateWebsite(website.websiteId, {
        goalDefinitionsJson: JSON.stringify(current),
      });
      return jsonResponse({ website: sanitizeNoSecretsResponse(updated) });
    }

    if (route === "goals/definitions" && (method === "PATCH" || method === "POST")) {
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "member");
      const current = parseJsonRecord(website.goalDefinitionsJson);
      const defs = Array.isArray(body.definitions) ? body.definitions : [body];
      for (const itemRaw of defs) {
        if (!itemRaw || typeof itemRaw !== "object") continue;
        const item = itemRaw as Record<string, unknown>;
        const eventName = typeof item.eventName === "string" ? requireGoalName(item.eventName) : "";
        if (!eventName) continue;
        if (typeof item.color === "string" && !isValidGoalColor(item.color)) {
          throw createHttpError(`Invalid goal color "${item.color}".`, 400, "invalid_goal_color");
        }
        current[eventName] = item;
      }
      const updated = await ctx.store.updateWebsite(website.websiteId, {
        goalDefinitionsJson: JSON.stringify(current),
      });
      return jsonResponse({ website: sanitizeNoSecretsResponse(updated) });
    }

    if (route === "visitors/query" && method === "POST") {
      const body = await readJsonBody<Record<string, unknown>>(req, {
        maxBytes: 16_384,
        allowEmpty: true,
      });
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const tz = parseTimezoneParam(
        typeof body.timezone === "string" ? body.timezone : null,
        website.timezone,
      );
      const currency = requireCurrencyCode(
        typeof body.currency === "string" ? body.currency : website.currency,
        "USD",
      );
      const limit = parseBoundedInt(
        body.limit !== undefined ? String(Math.trunc(Number(body.limit))) : null,
        "limit",
        1,
        100,
        50,
      );
      const offset = parseBoundedInt(
        body.offset !== undefined ? String(Math.trunc(Number(body.offset))) : null,
        "offset",
        0,
        100_000,
        0,
      );
      const asOf = parseAsOfParam(url, body);
      const res = await queryVisitorsWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          startAt: typeof body.startAt === "number" ? body.startAt : undefined,
          endAtExclusive:
            typeof body.endAtExclusive === "number" ? body.endAtExclusive : undefined,
          timezone: tz,
          currency,
          revenueMetric:
            body.revenueMetric === "gross" || body.revenueMetric === "net"
              ? body.revenueMetric
              : website.revenueMetric,
          filters: parseFiltersParam(body.filters),
          completedGoal:
            typeof body.completedGoal === "string" ? body.completedGoal : undefined,
          isCustomer:
            typeof body.isCustomer === "boolean" ? body.isCustomer : undefined,
          limit,
          offset,
          asOf,
        },
        ctx.deps.fxRates,
      );
      return jsonResponse({ rows: res.rows, total: res.total, hasMore: res.hasMore });
    }

    if ((route === "visitors" || route.startsWith("visitors/")) && method === "GET") {
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      const { website, role } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      if (route === "visitors") {
        const limit = parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 100, 50);
        const offset = parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0);
        const asOf = parseAsOfParam(url);
        const res = await queryVisitorsWithFx(
          ctx.store,
          {
            websiteId,
            timezone: website.timezone,
            currency: requireCurrencyCode(website.currency, "USD"),
            revenueMetric: website.revenueMetric,
            completedGoal: url.searchParams.get("completedGoal") ?? undefined,
            isCustomer:
              url.searchParams.get("isCustomer") === "true"
                ? true
                : url.searchParams.get("isCustomer") === "false"
                  ? false
                  : undefined,
            asOf,
            limit,
            offset,
          },
          ctx.deps.fxRates,
        );
        return jsonResponse(res);
      }

      const vTail = route.slice("visitors/".length);
      const [visitorIdRaw, sub] = vTail.split("/");
      const visitorId = decodeURIComponent(visitorIdRaw ?? "").trim();
      if (!UUID_RE.test(visitorId)) {
        throw createHttpError("Invalid visitorId.", 400, "invalid_visitor_id");
      }
      const asOf = parseAsOfParam(url);
      if (sub === "activity") {
        const win = extractWindowFromSearch(url, website.timezone, ctx.nowMs());
        const heatmap = await ctx.store.queryVisitorActivity(websiteId, {
          visitorId,
          startAt: win.startAt,
          endAtExclusive: win.endAtExclusive,
          timezone: website.timezone,
          asOf,
        });
        return jsonResponse(heatmap);
      }
      const visitorRec = await ctx.store.getVisitor(websiteId, visitorId);
      if (!visitorRec) {
        throw createHttpError("Visitor not found.", 404, "visitor_not_found");
      }
      const timelines = await ctx.store.queryVisitorTimelines(websiteId, [visitorId], {
        limit: 200,
        includeTechnical: true,
        asOf,
      });
      const timeline = timelines[visitorId] ?? {
        visitorId,
        events: [],
        total: 0,
        hasMore: false,
      };
      if (sub === "journey") {
        const currency = requireCurrencyCode(website.currency, "USD");
        const directSummary = await queryVisitorsWithFx(
          ctx.store,
          {
            websiteId,
            timezone: website.timezone,
            currency,
            revenueMetric: website.revenueMetric,
            filters: [{ key: "visitorId", operator: "is", value: visitorId }],
            asOf,
            limit: 1,
            offset: 0,
          },
          ctx.deps.fxRates,
        );
        const visitorSummary =
          directSummary.rows.find((r) => r.visitorId === visitorId) ??
          buildFallbackVisitorRow(visitorRec, website, timeline);

        let account: VisitorJourneyDossier["account"] = null;
        if (ctx.deps.userBridge) {
          const bridgeCtx: BridgeContext & { operatorRole?: WebsiteRole } = {
            websiteId: website.websiteId,
            timezone: website.timezone,
            currency,
            store: ctx.store,
            operatorRole: role,
          };
          const lookup = await ctx.deps.userBridge.lookupByVisitorIds(bridgeCtx, {
            websiteId: website.websiteId,
            visitorIds: [visitorId],
          });
          const raw = lookup[visitorId];
          if (raw) {
            account =
              role === "viewer"
                ? {
                    accountId: raw.accountId,
                    displayName: raw.displayName,
                    email: null,
                    segment: raw.segment,
                  }
                : raw;
          }
        }
        const dossier: VisitorJourneyDossier = {
          visitor: visitorSummary,
          timeline,
          account,
        };
        return jsonResponse(dossier);
      }
      const sanitizedTraits = visitorRec.traitsJson
        ? stripReservedPublicTraits(parseJsonRecord(visitorRec.traitsJson))
        : {};
      const sanitizedVisitor = {
        visitorId: visitorRec.visitorId,
        websiteId: visitorRec.websiteId,
        externalUserId: visitorRec.externalUserId ?? null,
        identifiedAt: visitorRec.identifiedAt ?? null,
        traitEmail: role === "viewer" ? null : (visitorRec.traitEmail ?? null),
        traitName: visitorRec.traitName ?? null,
        traitImage: visitorRec.traitImage ?? null,
        traits: sanitizedTraits,
        firstSeenAt: visitorRec.firstSeenAt,
        lastSeenAt: visitorRec.lastSeenAt,
        visitCount: visitorRec.visitCount,
        lastCountry: visitorRec.lastCountry ?? null,
        lastRegion: visitorRec.lastRegion ?? null,
        lastCity: visitorRec.lastCity ?? null,
        lastDevice: visitorRec.lastDevice ?? null,
        lastBrowser: visitorRec.lastBrowser ?? null,
        lastOs: visitorRec.lastOs ?? null,
        lastReferrer: visitorRec.lastReferrer ?? null,
        lastChannel: visitorRec.lastChannel ?? null,
        lastHostname: visitorRec.lastHostname ?? null,
        lastPath: visitorRec.lastPath ?? null,
      };
      return jsonResponse({ visitor: sanitizedVisitor, timeline: timelines[visitorId] ?? null });
    }

    if (route === "bot-traffic" && method === "GET") {
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const win = extractWindowFromSearch(url, tz, ctx.nowMs());
      const category = url.searchParams.get("category") as CrawlerCategory | "all" | null;
      const verification = url.searchParams.get("verification") as
        | CrawlerVerificationStatus
        | "all"
        | null;
      const company = url.searchParams.get("company");
      const crawlerId = url.searchParams.get("crawlerId");
      const pages = url.searchParams.get("pages") === "true";
      const pageSearch = url.searchParams.get("pageSearch") ?? undefined;
      const limit = url.searchParams.has("limit")
        ? parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 500, 100)
        : undefined;
      const offset = url.searchParams.has("offset")
        ? parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0)
        : undefined;
      const asOf = parseAsOfParam(url);
      const res = await ctx.store.queryBotTraffic({
        websiteId,
        startAt: win.startAt,
        endAtExclusive: win.endAtExclusive,
        timezone: tz,
        interval: win.interval,
        ...(category ? { category } : {}),
        ...(verification ? { verification } : {}),
        ...(company ? { company } : {}),
        ...(crawlerId ? { crawlerId } : {}),
        ...(pages ? { pages: true } : {}),
        ...(pageSearch ? { pageSearch } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
        ...(asOf !== undefined ? { asOf } : {}),
      });
      const payload: BotTrafficResult = {
        ...res,
        websiteId,
        domain: website.domain,
        timezone: tz,
        interval: win.interval,
      };
      return jsonResponse(payload);
    }

    if (route === "bot-traffic/settings") {
      const body =
        method === "PATCH" || method === "PUT"
          ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(
        ctx,
        operator,
        websiteId,
        method === "GET" ? "viewer" : "owner",
      );
      const current = parseJsonRecord(website.botSettingsJson) as BotSettingsConfig & {
        requireAuthToken?: boolean;
      };
      if (method === "GET") {
        return jsonResponse({
          ...current,
          showBotTraffic: website.showBotTraffic,
          hasToken: Boolean(website.botTokenDigest),
        });
      }
      if (method === "PATCH" || method === "PUT") {
        const sanitizedBody: Record<string, unknown> = { ...(body ?? {}) };
        delete sanitizedBody.websiteId;
        delete sanitizedBody.showBotTraffic;
        const next = applyBotSettingsPatch(website.botSettingsJson, sanitizedBody, {
          hasBotToken: Boolean(website.botTokenDigest),
        });
        const updated = await ctx.store.updateWebsite(website.websiteId, {
          botSettingsJson: JSON.stringify(next),
          ...(typeof body?.showBotTraffic === "boolean"
            ? { showBotTraffic: body.showBotTraffic }
            : {}),
        });
        return jsonResponse({
          ...next,
          showBotTraffic: updated.showBotTraffic,
          hasToken: Boolean(updated.botTokenDigest),
        });
      }
    }

    if (route === "bot-traffic/token") {
      const websiteId = getQueryWebsiteId(url, pathSiteId);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "owner");
      if (method === "GET") {
        return jsonResponse({
          configured: Boolean(website.botTokenDigest),
          displayToken: website.botDisplayToken ?? null,
          createdAt: website.botTokenCreatedAt ?? null,
          revision: website.botTokenRevision,
        });
      }
      if (method === "POST" || method === "PUT") {
        const rawToken = generateOpaqueApiKey("dfst_b_");
        const displayToken = maskApiToken(rawToken);
        const now = ctx.nowMs();
        const rotated = await ctx.store.rotateBotTrafficToken(website.websiteId, {
          previousDigest: method === "PUT" ? (website.botTokenDigest ?? undefined) : undefined,
          expectedRevision: method === "PUT" ? website.botTokenRevision : undefined,
          digest: await sha256Hex(rawToken),
          displayToken,
          createdAt: now,
          createdByUserId: operator.userId,
        });
        if (rotated.status === "conflict") {
          throw createHttpError(
            "Bot traffic token was modified concurrently. Refresh and retry.",
            409,
            "conflict",
          );
        }
        return jsonResponse({
          status: {
            configured: true,
            displayToken,
            createdAt: now,
            revision: rotated.revision,
          },
          plaintext: rawToken,
        });
      }
      if (method === "DELETE") {
        await ctx.store.rotateBotTrafficToken(website.websiteId, {
          digest: null,
          displayToken: null,
          createdAt: ctx.nowMs(),
          createdByUserId: operator.userId,
        });
        return jsonResponse({ revoked: true });
      }
    }

    if (route === "notes" || route.startsWith("notes/")) {
      const body =
        method === "POST" || method === "PATCH" || method === "PUT"
          ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(
        ctx,
        operator,
        websiteId,
        method === "GET" ? "viewer" : "member",
      );
      if (route === "notes" && method === "GET") {
        const bounds = parseOptionalWindowBounds(url, website.timezone);
        const sourceRaw = url.searchParams.get("source")?.trim();
        const source =
          sourceRaw === "manual" ||
          sourceRaw === "github" ||
          sourceRaw === "x" ||
          sourceRaw === "reddit"
            ? (sourceRaw as NoteSource)
            : undefined;
        const limit = parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 200, 100);
        const offset = parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0);
        const notesPage = await ctx.store.listNotes({
          websiteId: website.websiteId,
          ...(bounds.startAt !== undefined ? { startAt: bounds.startAt } : {}),
          ...(bounds.endAtExclusive !== undefined
            ? { endAtExclusive: bounds.endAtExclusive }
            : {}),
          ...(source ? { source } : {}),
          limit,
          offset,
        });
        return jsonResponse({ notes: notesPage.rows });
      }
      if (route === "notes" && method === "POST") {
        const res = await ctx.store.upsertNoteIdempotent({
          websiteId: website.websiteId,
          authorUserId: operator.userId,
          authorName: operator.name ?? null,
          source: "manual",
          timestamp: typeof body?.timestamp === "number" ? body.timestamp : ctx.nowMs(),
          text: String(body?.text ?? "").trim(),
          idempotencyKey:
            typeof body?.idempotencyKey === "string" ? body.idempotencyKey : null,
        });
        return jsonResponse({ note: res.note }, 201);
      }
      if (route.startsWith("notes/")) {
        const noteId = decodeURIComponent(route.slice("notes/".length)).trim();
        if (method === "PATCH" || method === "PUT") {
          const updated = await ctx.store.updateNote(website.websiteId, noteId, {
            ...(typeof body?.text === "string" ? { text: body.text.trim() } : {}),
            ...(typeof body?.timestamp === "number" ? { timestamp: body.timestamp } : {}),
          });
          return jsonResponse({ note: updated });
        }
        if (method === "DELETE") {
          await ctx.store.deleteNote(website.websiteId, noteId);
          return jsonResponse({ deleted: true });
        }
      }
    }

    if (route === "alerts" || route.startsWith("alerts/")) {
      const body =
        method === "POST" || method === "PUT"
          ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(
        ctx,
        operator,
        websiteId,
        method === "GET" ? "viewer" : "owner",
      );
      if (route === "alerts" && method === "GET") {
        const now = ctx.nowMs();
        const alerts = (await ctx.store.listAlerts(website.websiteId))
          .filter((a) => !a.archivedAt)
          .map((a) => sanitizeNoSecretsResponse(normalizeAlertCounters(a, now)));
        const hist = await ctx.store.listDeliveries({
          websiteId: website.websiteId,
          kind: "alert",
          limit: 50,
        });
        return jsonResponse({ alerts, history: hist.rows, counts: hist.counts });
      }
      if ((route === "alerts" && method === "POST") || (route.startsWith("alerts/") && method === "PUT")) {
        const alertId =
          route.startsWith("alerts/")
            ? decodeURIComponent(route.slice("alerts/".length)).trim()
            : typeof body?.alertId === "string" && UUID_RE.test(body.alertId)
              ? body.alertId
              : randomUuid();
        const goalNames = Array.isArray(body?.goalNames)
          ? body.goalNames.filter((g): g is string => typeof g === "string")
          : typeof body?.goalNamesJson === "string"
            ? parseArray(body.goalNamesJson).filter((g): g is string => typeof g === "string")
            : undefined;
        const recipients = Array.isArray(body?.recipients)
          ? body.recipients.filter((r): r is string => typeof r === "string")
          : typeof body?.recipientsJson === "string"
            ? parseArray(body.recipientsJson).filter((r): r is string => typeof r === "string")
            : undefined;
        const thresholdRaw =
          body?.threshold && typeof body.threshold === "object"
            ? (body.threshold as Record<string, unknown>)
            : typeof body?.thresholdJson === "string"
              ? parseJsonRecord(body.thresholdJson)
              : null;
        const filters = parseAlertFiltersInput(body?.filters ?? body?.filtersJson);
        const expectedRevision =
          typeof body?.expectedRevision === "number" ? body.expectedRevision : undefined;
        const saved = await saveAlertWithGuard(
          ctx.store,
          {
            websiteId: website.websiteId,
            alertId,
            name: String(body?.name ?? ""),
            trigger: (body?.trigger as AlertTrigger) ?? "capture",
            goalNames,
            threshold:
              thresholdRaw && typeof thresholdRaw.metric === "string"
                ? (thresholdRaw as {
                    metric: "visitors" | "pageviews" | "payments" | "revenue";
                    operator: "gte" | "lte";
                    value: number;
                    windowMinutes?: number;
                  })
                : null,
            filters,
            destinationType: (body?.destinationType as AlertDestinationType) ?? "email",
            recipients,
            webhookUrl: typeof body?.webhookUrl === "string" ? body.webhookUrl : null,
            webhookSecret: typeof body?.webhookSecret === "string" ? body.webhookSecret : null,
            subject: typeof body?.subject === "string" ? body.subject : null,
            message: String(body?.message ?? ""),
            enabled: body?.enabled !== false,
            expectedRevision,
          },
          {
            keyRing: ctx.hasKeyRing() ? ctx.getKeyRing() : undefined,
            webhookUrlVerifier: ctx.deps.webhookUrlVerifier,
          },
        );
        return jsonResponse({ alert: sanitizeNoSecretsResponse(saved) });
      }
      if (route.startsWith("alerts/") && method === "DELETE") {
        const alertId = decodeURIComponent(route.slice("alerts/".length)).trim();
        await ctx.store.deleteAlert(website.websiteId, alertId);
        return jsonResponse({ deleted: true });
      }
    }

    if (
      !pathSiteId &&
      route.startsWith("tokens/") &&
      !route.includes("/rotate") &&
      method === "PATCH"
    ) {
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 });
      const tokenId = decodeURIComponent(route.slice("tokens/".length)).trim();
      const maybeSiteId =
        url.searchParams.get("websiteId")?.trim() ||
        (typeof body.websiteId === "string" ? body.websiteId.trim() : "");
      let targetToken: Awaited<ReturnType<EngineContext["store"]["listApiTokens"]>>[number] | undefined;
      if (maybeSiteId) {
        const { website } = await requireDashboardSiteAccess(ctx, operator, maybeSiteId, "owner");
        const candidatePools = [
          await ctx.store.listApiTokens({ ownerUserId: operator.userId }),
          ...(operator.userId !== website.ownerUserId
            ? [await ctx.store.listApiTokens({ ownerUserId: website.ownerUserId })]
            : []),
        ];
        const candidate = candidatePools
          .flat()
          .find((t) => t.id === tokenId && isDashboardTokenVisibleToWebsite(t, website.websiteId));
        if (candidate) {
          if (candidate.scope === "account" && candidate.ownerUserId !== operator.userId) {
            if (!isDashboardTokenStrictlyScopedToWebsite(candidate, website.websiteId)) {
              throw createHttpError("Token not found.", 404, "not_found");
            }
            throw createHttpError(
              "Only the account token owner can modify this token.",
              403,
              "forbidden",
            );
          }
          targetToken = candidate;
        }
      } else {
        const ownTokens = await ctx.store.listApiTokens({ ownerUserId: operator.userId });
        targetToken = ownTokens.find((t) => t.id === tokenId);
        if (!targetToken) {
          const ownedWebsites = await ctx.store.listWebsitesForUser(operator.userId);
          for (const w of ownedWebsites) {
            if (w.role !== "owner") continue;
            const siteTokens = await ctx.store.listApiTokens({
              ownerUserId: w.ownerUserId,
              websiteId: w.websiteId,
            });
            targetToken = siteTokens.find((t) => t.id === tokenId && t.websiteId === w.websiteId);
            if (targetToken) break;
          }
        }
        if (targetToken) {
          if (targetToken.websiteId) {
            await requireDashboardSiteAccess(ctx, operator, targetToken.websiteId, "owner");
          } else if (targetToken.scope === "account" && targetToken.ownerUserId !== operator.userId) {
            throw createHttpError(
              "Only the account token owner can modify this token.",
              403,
              "forbidden",
            );
          }
        }
      }
      if (!targetToken) {
        throw createHttpError("Token not found.", 404, "not_found");
      }
      const perms = validateDashboardTokenPermissions(body.permissions, targetToken.scope, false);
      const updated = await ctx.store.updateApiTokenPermissions(
        tokenId,
        targetToken.ownerUserId,
        perms,
      );
      if (!updated) {
        throw createHttpError("Token not found.", 404, "not_found");
      }
      return jsonResponse({ token: sanitizeNoSecretsResponse(updated) });
    }

    if (route === "tokens" || route.startsWith("tokens/")) {
      const body =
        method === "POST" || method === "PATCH"
          ? await readJsonBody<Record<string, unknown>>(req, {
              maxBytes: 8192,
              allowEmpty: route.endsWith("/rotate"),
            })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(ctx, operator, websiteId, "owner");
      const isPrimaryOwner = operator.userId === website.ownerUserId;

      if (route === "tokens" && method === "GET") {
        const [opAccountTokens, ownerAccountTokens, ownerSiteKeys, opSiteKeys] = await Promise.all([
          ctx.store.listApiTokens({ ownerUserId: operator.userId, scope: "account" }),
          isPrimaryOwner
            ? Promise.resolve([])
            : ctx.store.listApiTokens({ ownerUserId: website.ownerUserId, scope: "account" }),
          ctx.store.listApiTokens({
            ownerUserId: website.ownerUserId,
            scope: "website",
            websiteId: website.websiteId,
          }),
          isPrimaryOwner
            ? Promise.resolve([])
            : ctx.store.listApiTokens({
                ownerUserId: operator.userId,
                scope: "website",
                websiteId: website.websiteId,
              }),
        ]);
        const seenAccountIds = new Set<string>();
        const visibleAccountTokens = [...opAccountTokens, ...ownerAccountTokens].filter((t) => {
          if (!t.active || t.revokedAt) return false;
          const visible =
            t.ownerUserId === operator.userId
              ? isDashboardTokenVisibleToWebsite(t, website.websiteId)
              : isDashboardTokenStrictlyScopedToWebsite(t, website.websiteId);
          if (!visible || seenAccountIds.has(t.id)) return false;
          seenAccountIds.add(t.id);
          return true;
        });
        const seenSiteKeyIds = new Set<string>();
        const visibleSiteKeys = [...ownerSiteKeys, ...opSiteKeys].filter((k) => {
          if (
            !k.active ||
            k.revokedAt ||
            k.isMobile ||
            k.integrationProvider === "woocommerce" ||
            seenSiteKeyIds.has(k.id)
          ) {
            return false;
          }
          seenSiteKeyIds.add(k.id);
          return true;
        });
        return jsonResponse({
          accountTokens: visibleAccountTokens.map((t) => sanitizeNoSecretsResponse(t)),
          siteKeys: visibleSiteKeys.map((k) => sanitizeNoSecretsResponse(k)),
        });
      }
      if (route === "tokens" && method === "POST") {
        const scopeRaw = body?.scope === undefined ? "website" : body.scope;
        if (
          scopeRaw !== "account" &&
          scopeRaw !== "website" &&
          scopeRaw !== "management" &&
          scopeRaw !== "notes"
        ) {
          throw createHttpError(
            "scope must be one of account, website, management, notes.",
            400,
            "invalid_scope",
          );
        }
        const scope = scopeRaw;
        const tokenOwnerUserId = scope === "account" ? operator.userId : website.ownerUserId;
        if (scope === "account") {
          const existingAccount = await ctx.store.listApiTokens({
            ownerUserId: tokenOwnerUserId,
            scope: "account",
          });
          const activeAccountCount = existingAccount.filter((t) => t.active && !t.revokedAt).length;
          if (activeAccountCount >= MAX_ACCOUNT_TOKENS) {
            throw createHttpError(
              `Maximum of ${MAX_ACCOUNT_TOKENS} active account tokens reached.`,
              400,
              "token_limit_reached",
            );
          }
        } else if (scope === "website") {
          const existingSite = await ctx.store.listApiTokens({
            ownerUserId: website.ownerUserId,
            scope: "website",
            websiteId: website.websiteId,
          });
          const activeSiteCount = existingSite.filter(
            (k) => !k.isMobile && k.integrationProvider !== "woocommerce" && k.active && !k.revokedAt,
          ).length;
          if (activeSiteCount >= MAX_SITE_API_KEYS) {
            throw createHttpError(
              `Maximum of ${MAX_SITE_API_KEYS} active API keys per website reached.`,
              400,
              "api_key_limit_reached",
            );
          }
        }

        const perms = validateDashboardTokenPermissions(body?.permissions, scope, true);
        let websiteIds: string[] = [website.websiteId];
        if (scope === "account") {
          if (body?.websiteIds === undefined) {
            websiteIds = isPrimaryOwner ? [] : [website.websiteId];
          } else if (Array.isArray(body.websiteIds)) {
            const cleanSites = body.websiteIds.filter(
              (w): w is string => typeof w === "string" && w.trim().length > 0,
            );
            if (cleanSites.length !== body.websiteIds.length) {
              throw createHttpError("websiteIds must contain valid strings.", 400, "bad_request");
            }
            websiteIds = [...new Set(cleanSites.map((w) => w.trim()))];
            if (!isPrimaryOwner && websiteIds.length === 0) {
              throw createHttpError(
                "Delegated website owners cannot mint all-sites account tokens.",
                403,
                "forbidden",
              );
            }
            for (const wid of websiteIds) {
              await requireDashboardSiteAccess(ctx, operator, wid, "owner");
            }
          } else {
            throw createHttpError("websiteIds must be an array of strings.", 400, "bad_request");
          }
        }

        const prefix = tokenPrefixForScope(scope);
        const raw = generateOpaqueApiKey(prefix);
        const created = await ctx.store.createApiToken({
          ownerUserId: tokenOwnerUserId,
          createdByUserId: operator.userId,
          scope,
          websiteId: scope === "account" ? null : website.websiteId,
          websiteIds,
          permissions: perms,
          name: typeof body?.name === "string" ? body.name.trim().slice(0, 120) : null,
          keyPrefix: prefix,
          displayKey: maskApiToken(raw),
          digest: await digestApiToken(raw),
        });
        return jsonResponse({ token: sanitizeNoSecretsResponse(created), plaintext: raw }, 201);
      }
      if (route.startsWith("tokens/")) {
        const tokTail = route.slice("tokens/".length);
        const [tokenIdRaw, action] = tokTail.split("/");
        const tokenId = decodeURIComponent(tokenIdRaw ?? "").trim();
        if (action === "rotate" && method === "POST") {
          const siteTokens = [
            ...(await ctx.store.listApiTokens({
              ownerUserId: website.ownerUserId,
              websiteId: website.websiteId,
            })),
            ...(isPrimaryOwner
              ? []
              : await ctx.store.listApiTokens({
                  ownerUserId: operator.userId,
                  websiteId: website.websiteId,
                })),
          ];
          const existing = siteTokens.find((t) => t.id === tokenId && t.active && !t.revokedAt);
          if (!existing) {
            throw createHttpError("API token not found.", 404, "not_found");
          }
          const prefix = tokenPrefixForScope(existing.scope);
          const raw = generateOpaqueApiKey(prefix);
          const rotated = await ctx.store.rotateApiToken(
            website.websiteId,
            tokenId,
            existing.ownerUserId,
            {
              keyPrefix: prefix,
              displayKey: maskApiToken(raw),
              digest: await digestApiToken(raw),
              rotatedByUserId: operator.userId,
              nowMs: ctx.nowMs(),
            },
          );
          if (!rotated) {
            throw createHttpError("API token not found.", 404, "not_found");
          }
          return jsonResponse({ token: sanitizeNoSecretsResponse(rotated), plaintext: raw });
        }
        if (method === "PATCH") {
          const pools = [
            ...(await ctx.store.listApiTokens({ ownerUserId: operator.userId })),
            ...(isPrimaryOwner
              ? []
              : await ctx.store.listApiTokens({ ownerUserId: website.ownerUserId })),
          ];
          const target = pools.find(
            (t) => t.id === tokenId && isDashboardTokenVisibleToWebsite(t, website.websiteId),
          );
          if (!target) {
            throw createHttpError("Token not found.", 404, "not_found");
          }
          if (target.scope === "account" && target.ownerUserId !== operator.userId) {
            if (!isDashboardTokenStrictlyScopedToWebsite(target, website.websiteId)) {
              throw createHttpError("Token not found.", 404, "not_found");
            }
            throw createHttpError(
              "Only the account token owner can modify this token.",
              403,
              "forbidden",
            );
          }
          const perms = validateDashboardTokenPermissions(body?.permissions, target.scope, false);
          const updated = await ctx.store.updateApiTokenPermissions(
            tokenId,
            target.ownerUserId,
            perms,
          );
          if (!updated) {
            throw createHttpError("Token not found.", 404, "not_found");
          }
          return jsonResponse({ token: sanitizeNoSecretsResponse(updated) });
        }
        if (method === "DELETE") {
          const pools = [
            ...(await ctx.store.listApiTokens({ ownerUserId: operator.userId })),
            ...(isPrimaryOwner
              ? []
              : await ctx.store.listApiTokens({ ownerUserId: website.ownerUserId })),
          ];
          const target = pools.find(
            (t) => t.id === tokenId && isDashboardTokenVisibleToWebsite(t, website.websiteId),
          );
          if (!target) {
            throw createHttpError("Token not found.", 404, "not_found");
          }
          if (target.scope === "account" && target.ownerUserId !== operator.userId) {
            if (!isDashboardTokenStrictlyScopedToWebsite(target, website.websiteId)) {
              throw createHttpError("Token not found.", 404, "not_found");
            }
            throw createHttpError(
              "Only the account token owner can revoke this token.",
              403,
              "forbidden",
            );
          }
          await ctx.store.revokeApiToken(tokenId, target.ownerUserId);
          return jsonResponse({ revoked: true });
        }
      }
    }

    if (route === "team" || route.startsWith("team/")) {
      const body =
        method === "POST"
          ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 8192 })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website, role } = await requireDashboardSiteAccess(
        ctx,
        operator,
        websiteId,
        method === "GET" ? "viewer" : "owner",
      );
      if (route === "team" && method === "GET") {
        const members = await ctx.store.listWebsiteMembers(website.websiteId);
        return jsonResponse({
          members: members.map((m) =>
            sanitizeNoSecretsResponse({
              ...m,
              email: role === "viewer" && m.userId !== operator.userId ? "" : m.email,
            }),
          ),
        });
      }
      if (route === "team" && method === "POST") {
        const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          throw createHttpError("Valid member email is required.", 400, "invalid_email");
        }
        const ownerOp = await ctx.auth.getOperatorById(website.ownerUserId);
        if (
          (ownerOp && ownerOp.email.trim().toLowerCase() === email) ||
          (operator.userId === website.ownerUserId &&
            operator.email.trim().toLowerCase() === email)
        ) {
          throw createHttpError(
            "Website owner cannot invite themselves.",
            400,
            "cannot_invite_owner",
          );
        }
        const roleRaw = typeof body?.role === "string" ? body.role : "viewer";
        if (roleRaw !== "viewer" && roleRaw !== "member") {
          throw createHttpError("Team invite role must be viewer or member.", 400, "invalid_role");
        }
        const rawInvite = generateOpaqueApiKey("dfinv_");
        const member = await ctx.store.upsertWebsiteMember({
          websiteId: website.websiteId,
          email,
          role: roleRaw,
          status: "pending",
          invitedByUserId: operator.userId,
          invitationTokenHash: await sha256Hex(rawInvite),
          invitationExpiresAt: ctx.nowMs() + 7 * 86_400_000,
        });
        if (ctx.deps.mailer) {
          await ctx.deps.mailer.sendEmail({
            to: email,
            subject: `Invite to ${website.domain}`,
            text: `Invitation token: ${rawInvite}`,
          });
        }
        return jsonResponse(
          { member: sanitizeNoSecretsResponse(member), invitationToken: rawInvite },
          201,
        );
      }
      if (route.startsWith("team/") && method === "DELETE") {
        const target = decodeURIComponent(route.slice("team/".length)).trim();
        if (!target) {
          throw createHttpError("Team member identifier is required.", 400, "missing_user_id");
        }
        const ownerOp = await ctx.auth.getOperatorById(website.ownerUserId);
        const targetLower = target.toLowerCase();
        if (
          target === website.ownerUserId ||
          (ownerOp && ownerOp.email.trim().toLowerCase() === targetLower)
        ) {
          throw createHttpError("Owner cannot remove themselves.", 400, "cannot_remove_owner");
        }
        const members = await ctx.store.listWebsiteMembers(website.websiteId);
        const member = members.find(
          (m) => m.userId === target || m.email.toLowerCase() === targetLower || m.id === target,
        );
        if (!member) {
          throw createHttpError("Team member not found.", 404, "not_found");
        }
        if (
          member.userId === website.ownerUserId ||
          (ownerOp && member.email.toLowerCase() === ownerOp.email.trim().toLowerCase())
        ) {
          throw createHttpError("Owner cannot remove themselves.", 400, "cannot_remove_owner");
        }
        await ctx.store.removeWebsiteMember(website.websiteId, member.userId ?? member.email);
        if (member.userId) {
          await ctx.store.revokeWebsiteTokensForUser(website.websiteId, member.userId);
        }
        return jsonResponse({ removed: true, userId: member.userId ?? null });
      }
    }

    if (route === "integrations" || route.startsWith("integrations/")) {
      const body =
        method === "POST"
          ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 32_768, allowEmpty: true })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(
        ctx,
        operator,
        websiteId,
        method === "GET" ? "viewer" : "owner",
      );

      if (route === "integrations" && method === "GET") {
        const rows = await ctx.store.listIntegrationConnections(website.websiteId);
        return jsonResponse({ integrations: rows.map((r) => sanitizeNoSecretsResponse(r)) });
      }
      if (route === "integrations/search-console" && method === "GET") {
        const win = extractWindowFromSearch(url, website.timezone, ctx.nowMs());
        const res = await ctx.store.getSearchConsoleRollups(website.websiteId, {
          startAt: win.startAt,
          endAtExclusive: win.endAtExclusive,
          timezone: website.timezone,
          searchPath: url.searchParams.get("searchPath") ?? undefined,
          limit: Number(url.searchParams.get("limit") ?? 100) || 100,
          offset: Number(url.searchParams.get("offset") ?? 0) || 0,
        });
        return jsonResponse(res);
      }
      if (route === "integrations/roas" && method === "GET") {
        const win = extractWindowFromSearch(url, website.timezone, ctx.nowMs());
        const res = await ctx.store.getRoasRollups(website.websiteId, {
          startAt: win.startAt,
          endAtExclusive: win.endAtExclusive,
          timezone: website.timezone,
          currency: requireCurrencyCode(website.currency, "USD"),
        });
        return jsonResponse(res);
      }

      const intTail = route.slice("integrations/".length);
      const [providerRaw, action] = intTail.split("/");
      if (providerRaw && SOURCE_PROVIDERS.has(providerRaw)) {
        const provider = providerRaw as ExternalSourceProviderId;
        if (method === "POST" && !action) {
          const creds: Record<string, string> = {};
          for (const [k, v] of Object.entries(body ?? {})) {
            if (k !== "websiteId" && k !== "config" && typeof v === "string") creds[k] = v;
          }
          const config: Record<string, unknown> =
            body?.config && typeof body.config === "object" && !Array.isArray(body.config)
              ? { ...(body.config as Record<string, unknown>) }
              : {};
          if (provider === "gsc" && creds.siteUrl) config.siteUrl = creds.siteUrl;
          if (provider === "meta_ads" && creds.adAccountId) config.adAccountId = creds.adAccountId;
          if (provider === "github" && creds.repo) config.repo = creds.repo;
          if ((provider === "x" || provider === "reddit") && creds.query) config.query = creds.query;
          const saved = await connectSourceIntegration({
            store: ctx.store,
            websiteId: website.websiteId,
            provider,
            credentials: creds,
            config: Object.keys(config).length > 0 ? config : undefined,
            keyRing: ctx.getKeyRing(),
          });
          return jsonResponse({ integration: sanitizeNoSecretsResponse(saved) }, 201);
        }
        if (method === "POST" && action === "sync") {
          const res = await syncSourceIntegration({
            store: ctx.store,
            website,
            provider,
            keyRing: ctx.getKeyRing(),
            fxProvider: ctx.deps.fxRates,
            nowMs: ctx.nowMs(),
          });
          return jsonResponse(res);
        }
        if (method === "DELETE" && !action) {
          await ctx.store.deleteIntegrationConnection(website.websiteId, provider);
          return jsonResponse({ deleted: true });
        }
      }
      if (providerRaw && PAYMENT_PROVIDERS.has(providerRaw)) {
        const provider = providerRaw as PaymentProviderId;
        if (method === "POST" && action === "sync") {
          const conn = await ctx.store.getIntegrationConnection(website.websiteId, provider);
          if (!conn || !conn.connected) {
            throw createHttpError(
              `Payment integration "${provider}" is not connected.`,
              404,
              "integration_not_connected",
            );
          }
          const adapter = getPaymentAdapter(provider, ctx.paymentAdapters);
          if (!adapter?.resyncHistory) {
            throw createHttpError(
              `History resync is not supported for "${provider}".`,
              400,
              "resync_unsupported",
            );
          }
          const keyRing = ctx.getKeyRing();
          const aad = integrationAad(website.websiteId, provider);
          const creds = JSON.parse(
            await decryptSecretWithAad(conn.credentialsEncryptedJson, aad, keyRing),
          ) as Record<string, string>;
          const sinceMs = typeof body?.sinceMs === "number" ? body.sinceMs : undefined;
          let cursor: string | undefined;
          let syncedCount = 0;
          const now = ctx.nowMs();
          do {
            const page = await adapter.resyncHistory({ credentials: creds, sinceMs, cursor });
            if (page.events.length > 0) {
              await processPaymentEvents({
                store: ctx.store,
                website,
                events: page.events,
                fxProvider: ctx.deps.fxRates,
                nowMs: now,
              });
              syncedCount += page.events.length;
            }
            cursor = page.nextCursor ?? undefined;
          } while (cursor);

          await ctx.store.upsertIntegrationConnection({
            websiteId: website.websiteId,
            provider,
            category: "payment",
            connected: true,
            credentialsEncryptedJson: conn.credentialsEncryptedJson,
            webhookSecretEncrypted: conn.webhookSecretEncrypted ?? null,
            configJson: conn.configJson ?? null,
            currency: conn.currency ?? null,
            keyExpiresAt: conn.keyExpiresAt ?? null,
            lastSyncedAt: now,
            lastSyncStatus: "ok",
            lastSyncError: null,
          });
          return jsonResponse({ syncedCount, status: "ok" });
        }
        if (method === "POST" && !action) {
          const creds: Record<string, string> = {};
          for (const [k, v] of Object.entries(body ?? {})) {
            if (k !== "websiteId" && k !== "webhookSecret" && typeof v === "string") creds[k] = v;
          }
          if (provider === "paddle") {
            const adapter = getPaymentAdapter("paddle", ctx.paymentAdapters);
            if (adapter?.validateCredentials) {
              const check = await adapter.validateCredentials(creds);
              if (!check.ok) throw createHttpError(check.error ?? "Invalid credentials.", 400, "invalid_credentials");
            }
          }
          const aad = integrationAad(website.websiteId, provider);
          const keyRing = ctx.getKeyRing();
          const saved = await ctx.store.upsertIntegrationConnection({
            websiteId: website.websiteId,
            provider,
            category: "payment",
            connected: true,
            credentialsEncryptedJson: await encryptSecretWithAad(JSON.stringify(creds), aad, keyRing),
            webhookSecretEncrypted:
              typeof body?.webhookSecret === "string" && body.webhookSecret
                ? await encryptSecretWithAad(body.webhookSecret, aad, keyRing)
                : null,
          });
          return jsonResponse({ integration: sanitizeNoSecretsResponse(saved) }, 201);
        }
        if (method === "DELETE" && !action) {
          await ctx.store.deleteIntegrationConnection(website.websiteId, provider);
          return jsonResponse({ deleted: true });
        }
      }
    }

    if (route === "imports" || route.startsWith("imports/")) {
      const body =
        method === "POST"
          ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 10 * 1024 * 1024 })
          : undefined;
      const websiteId = getQueryWebsiteId(url, pathSiteId, body);
      const { website } = await requireDashboardSiteAccess(
        ctx,
        operator,
        websiteId,
        method === "GET" ? "viewer" : "owner",
      );
      if (route === "imports" && method === "GET") {
        const runs = await ctx.store.listImportRuns(website.websiteId);
        return jsonResponse({ imports: runs });
      }
      if (route === "imports" && method === "POST") {
        const source = body?.source;
        const dryRun = body?.dryRun === true;
        if (source === "csv") {
          const csvText =
            typeof body?.csvText === "string" ? body.csvText : String(body?.payloadJson ?? "");
          const res = await runCsvImport(ctx.store, {
            website,
            csvText,
            currency: typeof body?.currency === "string" ? body.currency : undefined,
            resumeRunId: typeof body?.resumeRunId === "string" ? body.resumeRunId : undefined,
            dryRun,
          });
          return jsonResponse(res, 201);
        }
        if (source === "plausible_zip") {
          const b64 =
            typeof body?.zipBase64 === "string"
              ? body.zipBase64
              : String(body?.payloadJson ?? "");
          const binStr = atob(b64);
          const zipBytes = new Uint8Array(binStr.length);
          for (let i = 0; i < binStr.length; i++) zipBytes[i] = binStr.charCodeAt(i);
          const res = await runPlausibleZipImport(ctx.store, {
            website,
            zipBytes,
            currency: typeof body?.currency === "string" ? body.currency : undefined,
            dryRun,
          });
          return jsonResponse(res, 201);
        }
        if (source === "json") {
          const currency = typeof body?.currency === "string" ? body.currency : undefined;
          const resumeRunId = typeof body?.resumeRunId === "string" ? body.resumeRunId : undefined;
          if (body?.manifest) {
            const manifest = body.manifest as ExportArchiveManifest;
            const pages = (body.pages ?? {}) as Record<string, unknown>;
            const res = await runJsonImport(ctx.store, {
              website,
              manifest,
              readPage: async (pagePath) => {
                const entry = pages[pagePath];
                return typeof entry === "string" ? entry : JSON.stringify(entry ?? []);
              },
              currency,
              resumeRunId,
              dryRun,
            });
            return jsonResponse(res, 201);
          }
          if (typeof body?.payloadJson === "string") {
            const res = await runJsonImport(ctx.store, {
              website,
              payloadJson: body.payloadJson,
              currency,
              resumeRunId,
              dryRun,
            });
            return jsonResponse(res, 201);
          }
          const directPayload =
            body?.payload !== undefined
              ? body.payload
              : Array.isArray(body?.rollups) ||
                  Array.isArray(body?.events) ||
                  Array.isArray(body?.timeseries) ||
                  Array.isArray(body?.data)
                ? body
                : undefined;
          const res = await runJsonImport(ctx.store, {
            website,
            ...(directPayload !== undefined ? { payload: directPayload } : { payloadJson: "" }),
            currency,
            resumeRunId,
            dryRun,
          });
          return jsonResponse(res, 201);
        }
        throw createHttpError("Unsupported import source.", 400, "invalid_import_source");
      }
      if (route.startsWith("imports/") && method === "DELETE") {
        const importRunId = decodeURIComponent(route.slice("imports/".length)).trim();
        const rolled = await rollbackImportRun(ctx.store, { websiteId: website.websiteId, importRunId });
        return jsonResponse({ rolledBack: true, ...rolled });
      }
    }

    if (route.startsWith("accounts")) {
      const bridge = ctx.deps.userBridge;
      if (!bridge) {
        throw createHttpError("UserBridge addon is not configured.", 404, "accounts_addon_disabled");
      }

      if (route === "accounts/visitors" && (method === "GET" || method === "POST")) {
        const body =
          method === "POST"
            ? await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 })
            : undefined;
        const websiteId = getQueryWebsiteId(url, pathSiteId, body);
        const { website, role } = await requireDashboardSiteAccess(ctx, operator, websiteId, "viewer");
        const visitorIds = Array.isArray(body?.visitorIds)
          ? body.visitorIds.filter((v): v is string => typeof v === "string")
          : (url.searchParams.get("visitorIds") ?? "")
              .split(",")
              .map((v) => v.trim())
              .filter(Boolean);
        const bridgeCtx: BridgeContext & { operatorRole?: WebsiteRole } = {
          websiteId: website.websiteId,
          timezone: website.timezone,
          currency: requireCurrencyCode(website.currency, "USD"),
          store: ctx.store,
          operatorRole: role,
        };
        const rawLookup = await bridge.lookupByVisitorIds(bridgeCtx, {
          websiteId: website.websiteId,
          visitorIds,
        });
        const result: Record<string, unknown> = {};
        for (const [vid, info] of Object.entries(rawLookup)) {
          result[vid] =
            role === "viewer"
              ? {
                  accountId: info.accountId,
                  displayName: info.displayName,
                  email: null,
                  segment: info.segment,
                }
              : info;
        }
        return jsonResponse({ accounts: result, role });
      }

      const websiteId = getQueryWebsiteId(url, pathSiteId);
      const { website, role } = await requireDashboardSiteAccess(ctx, operator, websiteId, "member");
      const bridgeCtx: BridgeContext & { operatorRole?: WebsiteRole } = {
        websiteId: website.websiteId,
        timezone: website.timezone,
        currency: requireCurrencyCode(website.currency, "USD"),
        store: ctx.store,
        operatorRole: role,
      };

      if (route === "accounts/overview" && method === "GET") {
        const win = extractWindowFromSearch(url, website.timezone, ctx.nowMs());
        const overview = await bridge.getOverview(bridgeCtx, {
          websiteId: website.websiteId,
          startAt: win.startAt,
          endAtExclusive: win.endAtExclusive,
          timezone: website.timezone,
        });
        return jsonResponse(overview);
      }
      if (route === "accounts" && method === "GET") {
        const segment = url.searchParams.get("segment") as
          | "all"
          | "paid"
          | "active"
          | "free"
          | null;
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") ?? 50) || 50));
        const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
        const list = await bridge.listAccounts(bridgeCtx, {
          websiteId: website.websiteId,
          segment: segment ?? undefined,
          search: url.searchParams.get("search") ?? undefined,
          sortBy: (url.searchParams.get("sortBy") as
            | "registeredAt"
            | "paidMinor"
            | "secondaryCount"
            | "lastSeen"
            | null) ?? undefined,
          sortDir: (url.searchParams.get("sortDir") as "asc" | "desc" | null) ?? undefined,
          limit,
          offset,
        });
        return jsonResponse(list);
      }
      if (route === "accounts/person" && method === "GET") {
        const person = await bridge.getPerson360(bridgeCtx, {
          websiteId: website.websiteId,
          accountId: url.searchParams.get("accountId") ?? undefined,
          email: url.searchParams.get("email") ?? undefined,
          visitorId: url.searchParams.get("visitorId") ?? undefined,
        });
        if (!person) {
          throw createHttpError("Account person dossier not found.", 404, "not_found");
        }
        return jsonResponse({ person });
      }
    }

    return null;
  } catch (err) {
    return handleErrorResponse(err);
  }
}
