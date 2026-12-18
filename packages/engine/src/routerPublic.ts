import {
  UUID_RE,
  VisitorOwnershipConflictError,
  classifyChannel,
  classifyCrawler,
  convertMinorWithRate,
  extractAdClickIdsFromUrl,
  formatDateInZone,
  isExcludedEvent,
  isValidAnalyticsPath,
  majorToMinor,
  minorToMajor,
  parseAdClickIds,
  parseRichContext,
  reportedTechnology,
  sanitizeGoalMetadata,
  sanitizeIdentifyPayload,
  sanitizePath,
  sanitizeReferrer,
  stripReservedPublicTraits,
  validateHttpsImageUrl,
} from "@datafest/core";
import type {
  AnalyticsFilter,
  BotSettingsConfig,
  ExclusionsConfig,
  IngestEventInput,
  NormalizedPaymentEvent,
  PaymentProviderId,
  TransportMeta,
  VisitorSummaryRow,
  WebsiteRecord,
} from "@datafest/core";
import { evaluateAlertsForEvents, type AlertCandidateEvent } from "./alerts";
import {
  bytesToHex,
  createHttpError,
  decryptSecretWithAad,
  integrationAad,
  randomUuid,
  requireCurrencyCode,
  requireGoalName,
  sha256Bytes,
  sha256Hex,
  timingSafeEqualStrings,
} from "./crypto";
import { queryVisitorsWithFx } from "./fx";
import { getPaymentAdapter, processPaymentEvents } from "./payments";
import {
  assertPermission,
  authenticateBearerToken,
  extractSafeClientIp,
  handleAuthorizedError,
  handleErrorResponse,
  jsonResponse,
  parseBoundHttp,
  parseBoundedInt,
  parseCurrencyParam,
  parseJsonRecord,
  parseRestWindow,
  parseTimezoneParam,
  readBodyTextLimited,
  readJsonBody,
  rejectDuplicateOrUnknownParams,
  resolveAuthorizedWebsiteForToken,
  stripUrlQueryAndHash,
  withRateLimit,
  type EngineContext,
} from "./routerShared";

const PAYMENT_PROVIDERS: ReadonlySet<string> = new Set([
  "stripe",
  "lemonsqueezy",
  "polar",
  "paddle",
  "square",
  "shopify",
  "woocommerce",
  "generic",
]);

function normalizeHost(raw?: string | null): string {
  if (!raw) return "";
  return raw.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0]!.split(":")[0]!;
}

function isHostnameAuthorized(website: WebsiteRecord, rawHost?: string | null): boolean {
  if (website.isAllHostnamesAllowed) return true;
  const host = normalizeHost(rawHost);
  if (!host) return true;
  const primary = normalizeHost(website.domain);
  if (host === primary || host.endsWith(`.${primary}`)) return true;
  if (host === "localhost" || host === "127.0.0.1") return true;
  try {
    const allowed = JSON.parse(website.allowedHostnamesJson || "[]");
    if (Array.isArray(allowed)) {
      for (const h of allowed) {
        if (typeof h === "string") {
          const norm = normalizeHost(h);
          if (norm && (host === norm || host.endsWith(`.${norm}`))) return true;
        }
      }
    }
  } catch {
  }
  return false;
}

function sanitizeEventPathWithHash(rawPath: unknown): string {
  if (typeof rawPath !== "string" || !rawPath.trim()) return "/";
  const trimmed = rawPath.trim();
  if (trimmed.startsWith("datafest://")) {
    return isValidAnalyticsPath(trimmed) ? trimmed.slice(0, 512) : "/";
  }
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx >= 0) {
    const basePart = trimmed.slice(0, hashIdx) || "/";
    const fragPart = trimmed.slice(hashIdx + 1).replace(/[\u0000-\u001f\u007f<>]/g, "").slice(0, 200);
    const sanitizedBase = sanitizePath(basePart) || "/";
    return fragPart ? `${sanitizedBase}#${fragPart}`.slice(0, 512) : sanitizedBase;
  }
  return sanitizePath(trimmed) || "/";
}

async function deriveCookielessVisitorUuid(
  utcDateKey: string,
  websiteId: string,
  clientIp: string | null,
  userAgent: string,
  cookielessSalt?: string,
): Promise<string> {
  const saltPart = cookielessSalt && cookielessSalt.trim() ? `|${cookielessSalt.trim()}` : "";
  const digest = await sha256Bytes(
    `${utcDateKey}|${websiteId}|${clientIp ?? "anon"}|${userAgent}${saltPart}`,
  );
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

async function resolveIngestWebsite(
  ctx: EngineContext,
  req: Request,
  body: Record<string, unknown>,
): Promise<WebsiteRecord> {
  const siteHint =
    (typeof body.websiteId === "string" && body.websiteId.trim()) ||
    (typeof body.trackingId === "string" && body.trackingId.trim()) ||
    null;

  if (siteHint) {
    const byId =
      (await ctx.store.getWebsiteById(siteHint)) ??
      (await ctx.store.getWebsiteByTrackingId(siteHint));
    if (!byId) {
      throw createHttpError("Website not found.", 404, "website_not_found");
    }
    const eventHost =
      (typeof body.domain === "string" && body.domain) ||
      (typeof body.hostname === "string" && body.hostname) ||
      req.headers.get("origin") ||
      null;
    if (eventHost && !isHostnameAuthorized(byId, eventHost)) {
      throw createHttpError("Origin hostname is not authorized for this website.", 403, "forbidden_hostname");
    }
    return byId;
  }

  const domainHint =
    (typeof body.domain === "string" && normalizeHost(body.domain)) ||
    normalizeHost(req.headers.get("origin")) ||
    normalizeHost(req.headers.get("host"));
  if (domainHint) {
    const byDom = await ctx.store.getWebsiteByDomain(domainHint);
    if (byDom) return byDom;
  }

  throw createHttpError("websiteId or domain is required for event ingest.", 400, "missing_website_id");
}

function parseExclusions(website: WebsiteRecord): ExclusionsConfig {
  const empty: ExclusionsConfig = { paths: [], ips: [], countries: [], hostnames: [] };
  const cleanList = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
      : [];
  try {
    const parsed = JSON.parse(website.exclusionsJson || "{}") as Partial<ExclusionsConfig>;
    return {
      paths: cleanList(parsed.paths),
      ips: cleanList(parsed.ips),
      countries: cleanList(parsed.countries),
      hostnames: cleanList(parsed.hostnames),
    };
  } catch {
    return empty;
  }
}

export async function handleScriptAssetRoute(
  ctx: EngineContext,
  pathname: string,
): Promise<Response | null> {
  const map: Record<string, keyof typeof ctx.deps.scriptAssets> = {
    "/js/script.js": "script.js",
    "/js/script.hash.js": "script.hash.js",
    "/js/script.cookieless.js": "script.cookieless.js",
  };
  const assetKey = map[pathname];
  if (!assetKey) return null;
  const code = ctx.deps.scriptAssets[assetKey] ?? "";
  return new Response(code, {
    status: 200,
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=3600",
      "access-control-allow-origin": "*",
    },
  });
}

export async function handleIngestEvents(
  ctx: EngineContext,
  req: Request,
  transportMeta?: TransportMeta,
): Promise<Response> {
  try {
    const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
    const website = await resolveIngestWebsite(ctx, req, body);
    const now = ctx.nowMs();
    const clientIp = extractSafeClientIp(ctx, req, transportMeta);
    const rlLimit = website.isAttackModeEnabled ? 20 : 600;
    const rlKey = `${website.isAttackModeEnabled ? "attack" : "ingest"}:${website.websiteId}:${clientIp ?? "anon"}`;
    const rl = await ctx.store.consumeRateLimitBucket(rlKey, rlLimit, 60_000, now);
    if (!rl.allowed) {
      return jsonResponse({ status: "error", error: "Rate limit exceeded." }, 429, { rateLimit: rl });
    }

    const rawEvents = Array.isArray(body.events) ? body.events : [body];
    if (rawEvents.length === 0 || rawEvents.length > 20) {
      throw createHttpError("Batch must contain 1..20 events.", 400, "invalid_batch_size");
    }

    const exclusions = parseExclusions(website);
    const userAgent = req.headers.get("user-agent") ?? "";
    const utcDateKey = formatDateInZone(now, "UTC");
    const cookieless = body.cookieless === true || website.isCookieless;
    const batchInputs: IngestEventInput[] = [];
    const alertCandidates: AlertCandidateEvent[] = [];

    for (const rawItem of rawEvents) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      const kindRaw = typeof item.kind === "string" ? item.kind : typeof item.type === "string" ? item.type : "pageview";
      const occurredAt =
        typeof item.occurredAt === "number" && Number.isFinite(item.occurredAt)
          ? Math.round(item.occurredAt)
          : now;
      const hostname = normalizeHost(
        (typeof item.hostname === "string" && item.hostname) ||
          (typeof body.domain === "string" && body.domain) ||
          website.domain,
      );
      if (hostname && !isHostnameAuthorized(website, hostname)) continue;

      const cleanPath = sanitizeEventPathWithHash(item.path ?? item.url ?? "/");
      const rawCountry =
        (typeof item.country === "string" && item.country) ||
        req.headers.get("x-vercel-ip-country") ||
        req.headers.get("cf-ipcountry") ||
        undefined;
      if (
        isExcludedEvent(exclusions, {
          path: cleanPath,
          ip: clientIp ?? undefined,
          country: rawCountry,
          hostname,
        })
      ) {
        continue;
      }

      let visitorId =
        typeof item.visitorId === "string" && UUID_RE.test(item.visitorId)
          ? item.visitorId
          : typeof item.datafest_visitor_id === "string" && UUID_RE.test(item.datafest_visitor_id)
            ? item.datafest_visitor_id
            : "";
      if (cookieless || !visitorId) {
        visitorId = await deriveCookielessVisitorUuid(
          utcDateKey,
          website.websiteId,
          clientIp,
          userAgent,
          ctx.deps.cookielessSalt,
        );
      }

      const sessionId =
        typeof item.sessionId === "string" && item.sessionId.trim() ? item.sessionId.trim() : null;
      const referrer =
        typeof item.referrer === "string" ? sanitizeReferrer(item.referrer) : null;

      let attrObj: Record<string, string> = {};
      if (item.attribution && typeof item.attribution === "object" && !Array.isArray(item.attribution)) {
        for (const [ak, av] of Object.entries(item.attribution as Record<string, unknown>)) {
          if (typeof av === "string" && av.trim()) attrObj[ak] = av.trim().slice(0, 200);
        }
      }
      const urlForClickIds =
        (typeof item.url === "string" && item.url) ||
        (typeof item.fullUrl === "string" && item.fullUrl) ||
        cleanPath;
      const parsedClickIds = {
        ...(extractAdClickIdsFromUrl(urlForClickIds) ?? {}),
        ...(parseAdClickIds(item.adClickIds) ?? {}),
      };

      const rawDims =
        item.dimensions && typeof item.dimensions === "object" && !Array.isArray(item.dimensions)
          ? (item.dimensions as Record<string, unknown>)
          : {};
      const reportedTech = reportedTechnology(userAgent);
      const dimsObj: Record<string, string> = {};
      for (const dk of ["country", "region", "city", "device", "browser", "os"]) {
        const dv = rawDims[dk];
        if (typeof dv === "string" && dv.trim()) dimsObj[dk] = dv.trim();
      }
      if (!dimsObj.country && rawCountry) dimsObj.country = rawCountry.toUpperCase();
      if (!dimsObj.browser && reportedTech.browser) dimsObj.browser = reportedTech.browser;
      if (!dimsObj.os && reportedTech.os) dimsObj.os = reportedTech.os;
      if (!dimsObj.device && reportedTech.device) dimsObj.device = reportedTech.device;

      const clientRich = parseRichContext(item.richContext ?? item.clientContext);
      const rich = {
        version: 1 as const,
        ...reportedTech,
        ...(clientRich ?? {}),
      };
      const channel =
        typeof item.channel === "string" && item.channel.trim()
          ? item.channel.trim()
          : classifyChannel({
              referrer,
              utm_medium: attrObj.utm_medium,
              utm_source: attrObj.utm_source,
              hostname,
            });

      if (kindRaw === "identify") {
        const mergedIdentifyInput: Record<string, unknown> = {
          ...(item.traits && typeof item.traits === "object" && !Array.isArray(item.traits)
            ? (item.traits as Record<string, unknown>)
            : {}),
          ...(item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata)
            ? (item.metadata as Record<string, unknown>)
            : {}),
          user_id: item.user_id,
          datafest_visitor_id: visitorId,
          ...(typeof item.name === "string" ? { name: item.name } : {}),
          ...(typeof item.image === "string" ? { image: item.image } : {}),
        };
        const parsedId = sanitizeIdentifyPayload(mergedIdentifyInput);
        if (!parsedId) continue;
        await ctx.store.linkVisitorToExternalUser({
          websiteId: website.websiteId,
          visitorId: parsedId.visitorId,
          externalUserId: parsedId.userId,
          profileId: await sha256Hex(`${website.websiteId}:${parsedId.userId}`),
          traitName: parsedId.name ?? null,
          traitImage: parsedId.image ?? null,
          traitsJson: Object.keys(parsedId.traits).length > 0 ? JSON.stringify(parsedId.traits) : null,
          nowMs: occurredAt,
        });
        continue;
      }

      if (kindRaw === "checkout") {
        const checkoutRef =
          (typeof item.session_id === "string" && item.session_id.trim()) ||
          (typeof item.order_id === "string" && item.order_id.trim()) ||
          (typeof item.checkout_id === "string" && item.checkout_id.trim()) ||
          (typeof item.checkoutId === "string" && item.checkoutId.trim()) ||
          randomUuid();
        await ctx.store.createCheckoutSnapshot({
          websiteId: website.websiteId,
          checkoutId: checkoutRef,
          externalCheckoutRef: checkoutRef,
          externalUserId: typeof item.user_id === "string" ? item.user_id.trim() : null,
          visitorId,
          sessionId,
          hostname,
          path: cleanPath,
          referrer,
          channel,
          attributionJson: Object.keys(attrObj).length > 0 ? JSON.stringify(attrObj) : null,
          dimensionsJson: Object.keys(dimsObj).length > 0 ? JSON.stringify(dimsObj) : null,
          createdAt: occurredAt,
          expiresAt: occurredAt + 30 * 60_000,
        });
        continue;
      }

      const eventKey =
        typeof item.eventId === "string" && item.eventId.trim()
          ? `sdk:${item.eventId.trim()}`
          : `sdk:${randomUuid()}`;
      let cleanGoalName: string | null = null;
      let metadataJson: string | null = null;

      if (kindRaw === "goal") {
        cleanGoalName = requireGoalName(item.name);
        const meta = sanitizeGoalMetadata(item.metadata ?? {});
        if (meta && Object.keys(meta).length > 0) metadataJson = JSON.stringify(meta);
        alertCandidates.push({
          kind: "goal",
          eventKey,
          goalName: cleanGoalName,
          visitorId,
          country: dimsObj.country ?? null,
          channel,
          hostname,
          path: cleanPath,
          referrer,
          occurredAt,
        });
      } else if (kindRaw === "outbound" || kindRaw === "heartbeat" || kindRaw === "exit") {
        const meta = sanitizeGoalMetadata(item.metadata ?? {}) ?? {};
        if (typeof item.destination === "string") meta.destination = item.destination.slice(0, 500);
        if (typeof item.engagedMs === "number") meta.engagedMs = String(Math.max(0, Math.round(item.engagedMs)));
        if (Object.keys(meta).length > 0) metadataJson = JSON.stringify(meta);
      }

      const allowedKinds = new Set(["pageview", "heartbeat", "exit", "outbound", "goal"]);
      const finalKind = allowedKinds.has(kindRaw) ? (kindRaw as IngestEventInput["kind"]) : "pageview";

      batchInputs.push({
        eventKey,
        kind: finalKind,
        name: cleanGoalName,
        occurredAt,
        receivedAt: now,
        visitorId,
        sessionId,
        requestedSessionId: sessionId,
        entryPath: typeof item.entryPath === "string" ? sanitizeEventPathWithHash(item.entryPath) : cleanPath,
        hostname,
        path: cleanPath,
        referrer,
        channel,
        attributionJson: Object.keys(attrObj).length > 0 ? JSON.stringify(attrObj) : null,
        adClickIdsJson: Object.keys(parsedClickIds).length > 0 ? JSON.stringify(parsedClickIds) : null,
        richContextJson: rich ? JSON.stringify(rich) : null,
        metadataJson,
        dimensionsJson: Object.keys(dimsObj).length > 0 ? JSON.stringify(dimsObj) : null,
        source: cookieless ? "sdk" : "browser",
      });
    }

    const result =
      batchInputs.length > 0
        ? await ctx.store.ingestBatch({ websiteId: website.websiteId, events: batchInputs })
        : { accepted: 0, duplicates: 0, tombstonedSkipped: 0, dirtyDateKeys: [] };

    if (alertCandidates.length > 0 && result.accepted > 0) {
      await evaluateAlertsForEvents({
        store: ctx.store,
        website,
        events: alertCandidates,
        mailer: ctx.deps.mailer,
        webhookDispatcher: ctx.webhookDispatcher,
        webhookUrlVerifier: ctx.deps.webhookUrlVerifier,
        keyRing: ctx.hasKeyRing() ? ctx.getKeyRing() : undefined,
        fxProvider: ctx.deps.fxRates,
        nowMs: now,
      });
    }

    return jsonResponse(
      {
        status: "success",
        accepted: result.accepted,
        duplicates: result.duplicates,
      },
      200,
      { rateLimit: rl },
    );
  } catch (err) {
    return handleAuthorizedError(err);
  }
}

export async function handleIngestGoal(
  ctx: EngineContext,
  req: Request,
  transportMeta?: TransportMeta,
): Promise<Response> {
  try {
    const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
    const website = await resolveIngestWebsite(ctx, req, body);
    const now = ctx.nowMs();
    const clientIp = extractSafeClientIp(ctx, req, transportMeta);
    const rl = await ctx.store.consumeRateLimitBucket(
      `ingest:${website.websiteId}:${clientIp ?? "anon"}`,
      600,
      60_000,
      now,
    );
    if (!rl.allowed) {
      return jsonResponse({ status: "error", error: "Rate limit exceeded." }, 429, { rateLimit: rl });
    }
    const cleanName = requireGoalName(body.name ?? body.goal ?? "");
    const visitorIdRaw =
      (typeof body.visitorId === "string" && body.visitorId.trim()) ||
      (typeof body.datafest_visitor_id === "string" && body.datafest_visitor_id.trim()) ||
      "";
    const userAgent = req.headers.get("user-agent") ?? "";
    const utcDateKey = formatDateInZone(now, "UTC");
    const visitorId = UUID_RE.test(visitorIdRaw)
      ? visitorIdRaw
      : await deriveCookielessVisitorUuid(
          utcDateKey,
          website.websiteId,
          clientIp,
          userAgent,
          ctx.deps.cookielessSalt,
        );
    const meta = sanitizeGoalMetadata(body.metadata ?? {});
    if (body.metadata !== undefined && !meta) {
      throw createHttpError("Invalid goal metadata.", 400, "invalid_metadata");
    }
    const cleanPath = sanitizeEventPathWithHash(body.path ?? "/");
    const eventKey =
      typeof body.eventId === "string" && body.eventId.trim()
        ? `goal:${body.eventId.trim()}`
        : `goal:${randomUuid()}`;
    const res = await ctx.store.ingestBatch({
      websiteId: website.websiteId,
      events: [
        {
          eventKey,
          kind: "goal",
          name: cleanName,
          occurredAt:
            typeof body.occurredAt === "number" && Number.isFinite(body.occurredAt)
              ? Math.round(body.occurredAt)
              : now,
          receivedAt: now,
          visitorId,
          sessionId: typeof body.sessionId === "string" ? body.sessionId.trim() : null,
          hostname: normalizeHost(
            (typeof body.hostname === "string" && body.hostname) || website.domain,
          ),
          path: cleanPath,
          referrer: typeof body.referrer === "string" ? sanitizeReferrer(body.referrer) : null,
          metadataJson: meta && Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
          source: "sdk",
        },
      ],
    });
    if (res.accepted > 0) {
      await evaluateAlertsForEvents({
        store: ctx.store,
        website,
        events: [
          {
            kind: "goal",
            eventKey,
            goalName: cleanName,
            visitorId,
            hostname: website.domain,
            path: cleanPath,
            occurredAt: now,
          },
        ],
        mailer: ctx.deps.mailer,
        webhookDispatcher: ctx.webhookDispatcher,
        webhookUrlVerifier: ctx.deps.webhookUrlVerifier,
        keyRing: ctx.hasKeyRing() ? ctx.getKeyRing() : undefined,
        fxProvider: ctx.deps.fxRates,
        nowMs: now,
      });
    }
    return jsonResponse(
      { status: "success", accepted: res.accepted, duplicates: res.duplicates, eventId: eventKey },
      200,
      { rateLimit: rl },
    );
  } catch (err) {
    return handleAuthorizedError(err);
  }
}

export async function handleIngestCrawler(
  ctx: EngineContext,
  req: Request,
  transportMeta?: TransportMeta,
): Promise<Response> {
  try {
    const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
    const website = await resolveIngestWebsite(ctx, req, body);
    const now = ctx.nowMs();
    const remoteClientIp = extractSafeClientIp(ctx, req, transportMeta);
    const botRl = await ctx.store.consumeRateLimitBucket(
      `bot:${website.websiteId}:${remoteClientIp ?? "anon"}`,
      600,
      60_000,
      now,
    );
    if (!botRl.allowed) {
      return jsonResponse(
        { status: "error", error: "Rate limit exceeded.", code: "rate_limit_exceeded" },
        429,
        { rateLimit: botRl },
      );
    }

    const botSettings = parseJsonRecord(website.botSettingsJson) as BotSettingsConfig & {
      requireAuthToken?: boolean;
    };

    const authHdr = req.headers.get("authorization") ?? "";
    const rawBotToken = authHdr.startsWith("Bearer ") ? authHdr.slice(7).trim() : "";
    let authenticatedBot = false;
    if (rawBotToken && website.botTokenDigest) {
      const digest = await sha256Hex(rawBotToken);
      if (timingSafeEqualStrings(digest, website.botTokenDigest)) {
        authenticatedBot = true;
      } else if (botSettings.requireAuthToken) {
        throw createHttpError("Invalid bot ingestion token.", 403, "invalid_bot_token");
      }
    } else if (botSettings.requireAuthToken) {
      throw createHttpError("Bot ingestion token is required.", 401, "missing_bot_token");
    }

    if (botSettings.trackBots === false) {
      return jsonResponse({ status: "ignored", reason: "bot_tracking_disabled" }, 200);
    }

    const ua =
      (typeof body.userAgent === "string" && body.userAgent) ||
      req.headers.get("user-agent") ||
      "";
    const classified = classifyCrawler(ua);
    if (!classified) {
      return jsonResponse({ status: "ignored", reason: "not_a_known_crawler" }, 200);
    }
    const excluded = new Set(
      (botSettings.excludedCrawlerIds ?? []).map((id) => id.trim().toLowerCase()),
    );
    if (excluded.has(classified.agent.toLowerCase())) {
      return jsonResponse({ status: "ignored", reason: "crawler_excluded" }, 200);
    }
    if (classified.category === "answer_fetch" && botSettings.trackAiAnswers === false) {
      return jsonResponse({ status: "ignored", reason: "category_disabled" }, 200);
    }
    if (classified.category === "search_index" && botSettings.trackSearchIndex === false) {
      return jsonResponse({ status: "ignored", reason: "category_disabled" }, 200);
    }
    if (classified.category === "training" && botSettings.trackTraining === false) {
      return jsonResponse({ status: "ignored", reason: "category_disabled" }, 200);
    }
    if (classified.category === "ai_crawler" && botSettings.trackOtherCrawlers === false) {
      return jsonResponse({ status: "ignored", reason: "category_disabled" }, 200);
    }

    const clientIp =
      authenticatedBot && typeof body.clientIp === "string" && body.clientIp.trim()
        ? body.clientIp.trim()
        : remoteClientIp;
    const verification = ctx.deps.crawlerVerifier
      ? await ctx.deps.crawlerVerifier({ clientIp, agent: classified.agent })
      : "user_agent_only";

    const cleanPath = sanitizeEventPathWithHash(body.path ?? body.url ?? "/");
    const occurredAt =
      typeof body.occurredAt === "number" && Number.isFinite(body.occurredAt)
        ? Math.round(body.occurredAt)
        : now;
    const eventKey =
      typeof body.eventId === "string" && body.eventId.trim()
        ? `bot:${body.eventId.trim()}`
        : `bot:${randomUuid()}`;

    await ctx.store.ingestBatch({
      websiteId: website.websiteId,
      events: [
        {
          eventKey,
          kind: "crawler",
          name: classified.agent,
          occurredAt,
          receivedAt: now,
          hostname: normalizeHost(
            (typeof body.hostname === "string" && body.hostname) || website.domain,
          ),
          path: cleanPath,
          source: "crawler",
          metadataJson: JSON.stringify({
            crawler: classified.agent,
            crawlerId: classified.agent,
            agent: classified.agent,
            category: classified.category,
            company: classified.provider,
            verification,
            statusCode: String(body.statusCode ?? 200),
            userAgent: ua.slice(0, 300),
          }),
        },
      ],
    });

    return jsonResponse({ status: "success", crawler: classified.agent, verification }, 200);
  } catch (err) {
    return handleErrorResponse(err);
  }
}

export async function handlePaymentWebhook(
  ctx: EngineContext,
  req: Request,
  providerRaw: string,
): Promise<Response> {
  try {
    if (!PAYMENT_PROVIDERS.has(providerRaw)) {
      throw createHttpError(`Unsupported payment provider "${providerRaw}".`, 404, "unknown_provider");
    }
    const provider = providerRaw as PaymentProviderId;
    const url = new URL(req.url);
    const siteParam = url.searchParams.get("websiteId") ?? url.searchParams.get("trackingId");
    if (!siteParam) {
      throw createHttpError("websiteId or trackingId query parameter is required.", 400, "missing_website_id");
    }
    const website =
      (await ctx.store.getWebsiteById(siteParam)) ??
      (await ctx.store.getWebsiteByTrackingId(siteParam));
    if (!website) {
      throw createHttpError("Website not found.", 404, "website_not_found");
    }

    const conn = await ctx.store.getIntegrationConnection(website.websiteId, provider);
    if (!conn || !conn.connected || !conn.webhookSecretEncrypted) {
      throw createHttpError(
        `Webhook integration for ${provider} is not configured on this website.`,
        404,
        "integration_not_configured",
      );
    }

    const rawBody = await readBodyTextLimited(req, 262_144);
    const webhookSecret = await decryptSecretWithAad(
      conn.webhookSecretEncrypted,
      integrationAad(website.websiteId, provider),
      ctx.getKeyRing(),
    );
    const config = parseJsonRecord(conn.configJson) as Record<string, string>;
    const adapter = getPaymentAdapter(provider, ctx.paymentAdapters);
    if (!adapter) {
      throw createHttpError(`No adapter registered for ${provider}.`, 500, "missing_adapter");
    }

    const now = ctx.nowMs();
    const events = await adapter.verifyAndParseWebhook({
      headers: req.headers,
      rawBody,
      webhookSecret,
      requestUrl: req.url,
      config,
      nowMs: now,
    });

    const outcomes = await processPaymentEvents({
      store: ctx.store,
      website,
      events,
      fxProvider: ctx.deps.fxRates,
      nowMs: now,
    });

    const alertCandidates: AlertCandidateEvent[] = outcomes
      .filter((o) => o.reconcile.inserted && o.conversionEligible && o.event.kind === "capture")
      .map((o) => ({
        kind: "capture",
        eventKey: o.eventKey,
        visitorId: o.attribution.visitorId ?? o.event.visitorId ?? null,
        channel: o.attribution.channel ?? null,
        hostname: o.attribution.hostname ?? null,
        path: o.attribution.path ?? null,
        referrer: o.attribution.referrer ?? null,
        amountMinor: o.siteAmountMinor,
        currency: o.siteCurrency,
        occurredAt: o.event.occurredAt,
      }));

    if (alertCandidates.length > 0) {
      await evaluateAlertsForEvents({
        store: ctx.store,
        website,
        events: alertCandidates,
        mailer: ctx.deps.mailer,
        webhookDispatcher: ctx.webhookDispatcher,
        webhookUrlVerifier: ctx.deps.webhookUrlVerifier,
        keyRing: ctx.hasKeyRing() ? ctx.getKeyRing() : undefined,
        fxProvider: ctx.deps.fxRates,
        nowMs: now,
      });
    }

    return jsonResponse(
      {
        status: "success",
        received: events.length,
        processed: outcomes.length,
      },
      200,
    );
  } catch (err) {
    return handleErrorResponse(err);
  }
}

export async function handlePublicRestApi(
  ctx: EngineContext,
  req: Request,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname;

  if (path === "/api/v1/goals" && req.method === "POST") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "goals:write");
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
      const visitorId =
        (typeof body.datafest_visitor_id === "string" && body.datafest_visitor_id.trim()) ||
        (typeof body.visitorId === "string" && body.visitorId.trim()) ||
        "";
      if (!UUID_RE.test(visitorId)) {
        throw createHttpError("Valid datafest_visitor_id UUID is required.", 400, "invalid_visitor_id");
      }
      const cleanName = requireGoalName(body.name);
      if (body.description !== undefined && body.description !== null) {
        if (typeof body.description !== "string" || body.description.length > 255) {
          throw createHttpError("description must be <= 255 characters.", 400, "invalid_description");
        }
      }
      const meta = sanitizeGoalMetadata(body.metadata ?? {});
      if (body.metadata !== undefined && !meta) {
        throw createHttpError("Invalid goal metadata (max 10 keys).", 400, "invalid_metadata");
      }

      const visitor = await ctx.store.getVisitor(website.websiteId, visitorId);
      if (!visitor) {
        throw createHttpError("Visitor not found for this website.", 404, "visitor_not_found");
      }

      const now = ctx.nowMs();
      const occurredAt = body.timestamp ? parseBoundHttp(String(body.timestamp), website.timezone, false) : now;
      const idemKey =
        req.headers.get("idempotency-key")?.trim() ||
        (typeof body.eventId === "string" ? body.eventId.trim() : "") ||
        randomUuid();
      const eventKey = `public_goal:${idemKey}`;

      const ingestRes = await ctx.store.ingestBatch({
        websiteId: website.websiteId,
        events: [
          {
            eventKey,
            kind: "goal",
            name: cleanName,
            occurredAt,
            receivedAt: now,
            visitorId,
            hostname: website.domain,
            path: visitor.lastPath ?? "/",
            channel: visitor.lastChannel ?? "Direct",
            metadataJson: meta && Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
            source: "public_api",
          },
        ],
      });

      if (ingestRes.accepted > 0) {
        await evaluateAlertsForEvents({
          store: ctx.store,
          website,
          events: [
            {
              kind: "goal",
              eventKey,
              goalName: cleanName,
              visitorId,
              country: visitor.lastCountry ?? null,
              channel: visitor.lastChannel ?? null,
              hostname: visitor.lastHostname ?? website.domain,
              path: visitor.lastPath ?? "/",
              referrer: visitor.lastReferrer ?? null,
              occurredAt,
            },
          ],
          mailer: ctx.deps.mailer,
          webhookDispatcher: ctx.webhookDispatcher,
          webhookUrlVerifier: ctx.deps.webhookUrlVerifier,
          keyRing: ctx.hasKeyRing() ? ctx.getKeyRing() : undefined,
          fxProvider: ctx.deps.fxRates,
          nowMs: now,
        });
      }

      return withRateLimit(auth, {
        status: "success",
        data: [
          {
            message: ingestRes.duplicates > 0 ? "Goal already recorded." : "Goal recorded.",
            eventId: eventKey,
          },
        ],
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (path === "/api/v1/goals" && req.method === "DELETE") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "goals:write");
      rejectDuplicateOrUnknownParams(
        url,
        new Set([
          "websiteId",
          "datafest_visitor_id",
          "name",
          "startAt",
          "endAt",
          "start",
          "end",
          "timezone",
        ]),
      );
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const visitorId = url.searchParams.get("datafest_visitor_id")?.trim() || undefined;
      if (visitorId && !UUID_RE.test(visitorId)) {
        throw createHttpError("datafest_visitor_id must be a valid UUID.", 400, "invalid_visitor_id");
      }
      const rawName = url.searchParams.get("name")?.trim() || undefined;
      const cleanName = rawName ? requireGoalName(rawName) : undefined;
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const startRaw = url.searchParams.get("startAt") ?? url.searchParams.get("start");
      const endRaw = url.searchParams.get("endAt") ?? url.searchParams.get("end");
      const startAt = startRaw ? parseBoundHttp(startRaw, tz, false) : undefined;
      const endAtExclusive = endRaw ? parseBoundHttp(endRaw, tz, true) : undefined;
      if (!visitorId && !cleanName && startAt === undefined && endAtExclusive === undefined) {
        throw createHttpError(
          "At least one deletion filter (datafest_visitor_id, name, or time range) is required.",
          400,
          "missing_delete_filter",
        );
      }

      const deleted = await ctx.store.softDeleteGoals({
        websiteId: website.websiteId,
        visitorId,
        name: cleanName,
        startAt,
        endAtExclusive,
        deletedAt: ctx.nowMs(),
      });
      return withRateLimit(auth, {
        status: "success",
        data: [
          {
            message: "Goals deleted.",
            deletedCount: deleted.deletedCount,
            datafest_visitor_id: visitorId ?? null,
            goal_name: cleanName ?? null,
            timeRange:
              startAt !== undefined || endAtExclusive !== undefined
                ? { startAt: startAt ?? null, endAt: endAtExclusive ?? null }
                : null,
          },
        ],
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (path === "/api/v1/identify" && req.method === "POST") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "identify:write");
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
      const userId = typeof body.user_id === "string" ? body.user_id.trim() : "";
      if (!userId || userId.length > 255) {
        throw createHttpError("user_id is required and must be <= 255 characters.", 400, "invalid_user_id");
      }
      const visitorId =
        (typeof body.datafest_visitor_id === "string" && body.datafest_visitor_id.trim()) ||
        (typeof body.visitorId === "string" && body.visitorId.trim()) ||
        "";
      if (!UUID_RE.test(visitorId)) {
        throw createHttpError("Valid datafest_visitor_id UUID is required.", 400, "invalid_visitor_id");
      }
      const visitor = await ctx.store.getVisitor(website.websiteId, visitorId);
      if (!visitor) {
        throw createHttpError("Visitor not found for this website.", 404, "visitor_not_found");
      }
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : undefined;
      let image: string | undefined;
      if (body.image !== undefined && body.image !== null) {
        if (typeof body.image !== "string" || !validateHttpsImageUrl(body.image)) {
          throw createHttpError("image must be a valid https:// URL <= 250 chars.", 400, "invalid_image_url");
        }
        image = body.image.trim();
      }
      const parsedIdentify = sanitizeIdentifyPayload(body);
      if (!parsedIdentify) {
        throw createHttpError(
          "Invalid identify payload (check user_id, visitorId, image URL, and metadata keys).",
          400,
          "invalid_identify_payload",
        );
      }
      const profileId = await sha256Hex(`${website.websiteId}:${parsedIdentify.userId}`);
      const linked = await ctx.store.linkVisitorToExternalUser({
        websiteId: website.websiteId,
        visitorId: parsedIdentify.visitorId,
        externalUserId: parsedIdentify.userId,
        profileId,
        traitName: parsedIdentify.name ?? null,
        traitImage: parsedIdentify.image ?? null,
        traitsJson:
          Object.keys(parsedIdentify.traits).length > 0
            ? JSON.stringify(parsedIdentify.traits)
            : null,
        nowMs: ctx.nowMs(),
      });

      return withRateLimit(auth, {
        status: "success",
        data: {
          message: "Visitor identified.",
          profileId: linked.visitor.profileId ?? profileId,
          action: linked.action,
        },
      });
    } catch (err) {
      if (err instanceof VisitorOwnershipConflictError) {
        return handleAuthorizedError(
          createHttpError(err.message, 409, "visitor_ownership_conflict"),
        );
      }
      return handleAuthorizedError(err);
    }
  }

  if (path === "/api/v1/payments" && req.method === "POST") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "payments:write");
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
      const amount = typeof body.amount === "number" ? body.amount : Number(body.amount);
      if (!Number.isFinite(amount) || amount < 0) {
        throw createHttpError("amount must be a non-negative number.", 400, "invalid_amount");
      }
      const currencyRaw = typeof body.currency === "string" ? body.currency.trim().toUpperCase() : "";
      if (!/^[A-Z]{3}$/.test(currencyRaw)) {
        throw createHttpError("Valid 3-letter ISO currency code is required.", 400, "invalid_currency");
      }
      const transactionId =
        typeof body.transaction_id === "string" ? body.transaction_id.trim() : "";
      if (!transactionId || transactionId.length > 255) {
        throw createHttpError("transaction_id is required.", 400, "invalid_transaction_id");
      }
      const visitorId =
        (typeof body.datafest_visitor_id === "string" && body.datafest_visitor_id.trim()) ||
        (typeof body.visitorId === "string" && body.visitorId.trim()) ||
        undefined;
      if (visitorId && !UUID_RE.test(visitorId)) {
        throw createHttpError("datafest_visitor_id must be a valid UUID.", 400, "invalid_visitor_id");
      }
      const now = ctx.nowMs();
      const occurredAt = body.timestamp
        ? parseBoundHttp(String(body.timestamp), website.timezone, false)
        : now;
      const currency = requireCurrencyCode(currencyRaw);
      const amountMinor = majorToMinor(amount, currency);
      const isRenewal = body.renewal === true || body.is_renewal === true;
      const isFreeTrial = body.is_free_trial === true || amountMinor === 0;
      const refunded = body.refunded === true;

      const normalizedEvents: NormalizedPaymentEvent[] = [
        {
          kind: "capture",
          provider: "generic",
          paymentId: transactionId,
          amountMinor,
          currency,
          occurredAt,
          visitorId,
          externalUserId: typeof body.customer_id === "string" ? body.customer_id.trim() : undefined,
          customerId: typeof body.customer_id === "string" ? body.customer_id.trim() : undefined,
          isRenewal,
          isFreeTrial,
        },
      ];
      if (refunded) {
        normalizedEvents.push({
          kind: "refund",
          provider: "generic",
          paymentId: transactionId,
          refundId: `${transactionId}:refund`,
          amountMinor,
          currency,
          occurredAt: occurredAt + 1,
          visitorId,
          externalUserId: typeof body.customer_id === "string" ? body.customer_id.trim() : undefined,
          isRenewal: false,
          isFreeTrial: false,
        });
      }

      const outcomes = await processPaymentEvents({
        store: ctx.store,
        website,
        events: normalizedEvents,
        fxProvider: ctx.deps.fxRates,
        nowMs: now,
      });

      const captureOutcome = outcomes.find((o) => o.event.kind === "capture");
      if (captureOutcome && captureOutcome.reconcile.inserted && !refunded && captureOutcome.conversionEligible) {
        await evaluateAlertsForEvents({
          store: ctx.store,
          website,
          events: [
            {
              kind: "capture",
              eventKey: captureOutcome.eventKey,
              visitorId: captureOutcome.attribution.visitorId ?? visitorId ?? null,
              channel: captureOutcome.attribution.channel ?? null,
              hostname: captureOutcome.attribution.hostname ?? website.domain,
              path: captureOutcome.attribution.path ?? "/",
              referrer: captureOutcome.attribution.referrer ?? null,
              amountMinor: captureOutcome.siteAmountMinor,
              currency: captureOutcome.siteCurrency,
              occurredAt,
            },
          ],
          mailer: ctx.deps.mailer,
          webhookDispatcher: ctx.webhookDispatcher,
          webhookUrlVerifier: ctx.deps.webhookUrlVerifier,
          keyRing: ctx.hasKeyRing() ? ctx.getKeyRing() : undefined,
          fxProvider: ctx.deps.fxRates,
          nowMs: now,
        });
      }

      return withRateLimit(auth, {
        message: "Payment recorded.",
        transaction_id: transactionId,
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (path === "/api/v1/payments" && req.method === "DELETE") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "payments:write");
      rejectDuplicateOrUnknownParams(
        url,
        new Set([
          "websiteId",
          "transaction_id",
          "tx_id",
          "datafest_visitor_id",
          "startAt",
          "endAt",
          "start",
          "end",
          "timezone",
        ]),
      );
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const txId =
        url.searchParams.get("transaction_id")?.trim() ||
        url.searchParams.get("tx_id")?.trim() ||
        undefined;
      const visitorId = url.searchParams.get("datafest_visitor_id")?.trim() || undefined;
      if (visitorId && !UUID_RE.test(visitorId)) {
        throw createHttpError("datafest_visitor_id must be a valid UUID.", 400, "invalid_visitor_id");
      }
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const startRaw = url.searchParams.get("startAt") ?? url.searchParams.get("start");
      const endRaw = url.searchParams.get("endAt") ?? url.searchParams.get("end");
      const startAt = startRaw ? parseBoundHttp(startRaw, tz, false) : undefined;
      const endAtExclusive = endRaw ? parseBoundHttp(endRaw, tz, true) : undefined;
      if (!txId && !visitorId && startAt === undefined && endAtExclusive === undefined) {
        throw createHttpError(
          "transaction_id, datafest_visitor_id, or time range is required.",
          400,
          "missing_delete_filter",
        );
      }

      const deleted = await ctx.store.softDeletePayments({
        websiteId: website.websiteId,
        paymentId: txId,
        visitorId: txId ? undefined : visitorId,
        startAt: txId ? undefined : startAt,
        endAtExclusive: txId ? undefined : endAtExclusive,
        deletedAt: ctx.nowMs(),
      });
      return withRateLimit(auth, {
        status: "success",
        data: [
          {
            message: "Payments deleted.",
            deletedCount: deleted.deletedCount,
            transaction_id: txId ?? null,
            datafest_visitor_id: txId ? null : visitorId ?? null,
            timeRange:
              !txId && (startAt !== undefined || endAtExclusive !== undefined)
                ? { startAt: startAt ?? null, endAt: endAtExclusive ?? null }
                : null,
          },
        ],
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (path === "/api/v1/mentions" && req.method === "GET") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      rejectDuplicateOrUnknownParams(
        url,
        new Set([
          "websiteId",
          "startAt",
          "endAt",
          "start",
          "end",
          "timezone",
          "q",
          "limit",
          "offset",
          "order",
          "platform",
        ]),
      );
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const startRaw = url.searchParams.get("startAt") ?? url.searchParams.get("start");
      const endRaw = url.searchParams.get("endAt") ?? url.searchParams.get("end");
      const startAt = startRaw ? parseBoundHttp(startRaw, tz, false) : undefined;
      const endAtExclusive = endRaw ? parseBoundHttp(endRaw, tz, true) : undefined;
      const q = url.searchParams.get("q")?.trim();
      if (q && q.length > 200) {
        throw createHttpError("Search query q must be <= 200 characters.", 400, "invalid_query_param");
      }
      const platformRaw = url.searchParams.get("platform")?.trim();
      if (platformRaw && platformRaw !== "x" && platformRaw !== "reddit") {
        throw createHttpError("platform must be x or reddit.", 400, "invalid_query_param");
      }
      const orderRaw = url.searchParams.get("order")?.trim() ?? "desc";
      if (orderRaw !== "asc" && orderRaw !== "desc") {
        throw createHttpError("order must be asc or desc.", 400, "invalid_query_param");
      }
      const limit = parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 1000, 100);
      const offset = parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0);

      const res = await ctx.store.queryMentions({
        websiteId: website.websiteId,
        startAt,
        endAtExclusive,
        platform: platformRaw as "x" | "reddit" | undefined,
        search: q || undefined,
        order: orderRaw,
        limit,
        offset,
      });

      return withRateLimit(auth, {
        status: "success",
        data: res.rows,
        pagination: {
          limit,
          offset,
          total: res.total,
          relevantTotal: res.relevantTotal,
          hasMore: res.hasMore,
          planLimit: null,
        },
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (path === "/api/v1/visitors" && req.method === "GET") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      assertPermission(auth, "visitors:read");
      rejectDuplicateOrUnknownParams(
        url,
        new Set([
          "websiteId",
          "startAt",
          "endAt",
          "start",
          "end",
          "timezone",
          "currency",
          "limit",
          "offset",
          "visitedPage",
          "page",
          "visitedPageContains",
          "pageContains",
          "completedGoal",
          "goal",
          "visitCount",
          "visit_count",
          "country",
          "region",
          "city",
          "browser",
          "os",
          "device",
          "referrer",
          "hostname",
          "utm_source",
          "utm_medium",
          "utm_campaign",
          "utm_content",
          "utm_term",
          "ref",
          "source",
          "via",
          "isCustomer",
          "hasRevenue",
        ]),
      );

      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const currency = parseCurrencyParam(url.searchParams.get("currency"), website.currency);
      const win = parseRestWindow(url, tz, ctx.nowMs(), {
        maxDays: 366,
        defaultDays: 30,
        allowOmittedBoth: true,
      });
      const limit = parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 100, 50);
      const offset = parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 10_000, 0);

      const filters: AnalyticsFilter[] = [];
      const addIs = (key: AnalyticsFilter["key"], val: string | null) => {
        if (val !== null && val.trim() !== "") {
          filters.push({ key, operator: "is", value: val.trim() });
        }
      };
      addIs("page", url.searchParams.get("visitedPage") ?? url.searchParams.get("page"));
      const pageContains =
        url.searchParams.get("visitedPageContains") ?? url.searchParams.get("pageContains");
      if (pageContains && pageContains.trim()) {
        filters.push({ key: "page", operator: "contains", value: pageContains.trim() });
      }
      addIs("visitCount", url.searchParams.get("visitCount") ?? url.searchParams.get("visit_count"));
      addIs("country", url.searchParams.get("country"));
      addIs("region", url.searchParams.get("region"));
      addIs("city", url.searchParams.get("city"));
      addIs("browser", url.searchParams.get("browser"));
      addIs("os", url.searchParams.get("os"));
      addIs("device", url.searchParams.get("device"));
      addIs("referrer", url.searchParams.get("referrer"));
      addIs("hostname", url.searchParams.get("hostname"));
      addIs("utm_source", url.searchParams.get("utm_source"));
      addIs("utm_medium", url.searchParams.get("utm_medium"));
      addIs("utm_campaign", url.searchParams.get("utm_campaign"));
      addIs("utm_content", url.searchParams.get("utm_content"));
      addIs("utm_term", url.searchParams.get("utm_term"));
      addIs("ref", url.searchParams.get("ref"));
      addIs("source", url.searchParams.get("source"));
      addIs("via", url.searchParams.get("via"));

      const completedGoal =
        (url.searchParams.get("completedGoal") ?? url.searchParams.get("goal"))?.trim() ||
        undefined;
      const custRaw = url.searchParams.get("isCustomer") ?? url.searchParams.get("hasRevenue");
      let isCustomer: boolean | undefined;
      if (custRaw !== null) {
        if (custRaw === "true") isCustomer = true;
        else if (custRaw === "false") isCustomer = false;
        else throw createHttpError("isCustomer must be true or false.", 400, "invalid_query_param");
      }

      const includeDetails = auth.permissions.has("visitors:details");
      const result = await queryVisitorsWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          startAt: win.startAt ?? undefined,
          endAtExclusive: win.endAtExclusive ?? undefined,
          timezone: tz,
          currency,
          revenueMetric: website.revenueMetric,
          filters: filters.length > 0 ? filters : undefined,
          completedGoal,
          isCustomer,
          limit,
          offset,
        },
        ctx.deps.fxRates,
      );

      const visitors = result.rows.map((row) =>
        formatVisitorListRow(row, currency, includeDetails),
      );

      return withRateLimit(auth, {
        status: "success",
        data: visitors,
        pagination: {
          limit,
          offset,
          total: result.total,
          hasMore: result.hasMore,
        },
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (path.startsWith("/api/v1/visitors/") && req.method === "GET") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      assertPermission(auth, "visitors:read");
      rejectDuplicateOrUnknownParams(url, new Set(["websiteId", "currency"]));

      const visitorId = decodeURIComponent(path.slice("/api/v1/visitors/".length)).trim();
      if (!UUID_RE.test(visitorId)) {
        throw createHttpError("Invalid visitorId UUID.", 400, "invalid_visitor_id");
      }

      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const currency = parseCurrencyParam(url.searchParams.get("currency"), website.currency);
      const includeDetails = auth.permissions.has("visitors:details");

      const visitor = await ctx.store.getVisitor(website.websiteId, visitorId);
      if (!visitor) {
        throw createHttpError("Visitor not found.", 404, "visitor_not_found");
      }

      const [summaryQuery, timelines, fullSiteOverview] = await Promise.all([
        queryVisitorsWithFx(
          ctx.store,
          {
            websiteId: website.websiteId,
            timezone: website.timezone,
            currency,
            revenueMetric: website.revenueMetric,
            limit: 1,
            offset: 0,
            filters: [{ key: "visitorId", operator: "is", value: visitorId }],
          },
          ctx.deps.fxRates,
        ),
        ctx.store.queryVisitorTimelines(website.websiteId, [visitorId], {
          limit: 200,
          includeTechnical: includeDetails,
        }),
        ctx.store.queryReportWindow({
          websiteId: website.websiteId,
          startAt: Math.max(0, ctx.nowMs() - 365 * 86_400_000),
          endAtExclusive: ctx.nowMs() + 1,
          timezone: website.timezone,
          currency,
          interval: "month",
        }),
      ]);

      const matchedSummary = summaryQuery.rows.find((r) => r.visitorId === visitorId);
      const timeline = timelines[visitorId] ?? { visitorId, events: [], total: 0, hasMore: false };
      const isCustomer =
        (matchedSummary?.paymentsCount ?? 0) > 0 && (matchedSummary?.revenueMinor ?? 0) > 0;
      const totalVisitors = fullSiteOverview.summary.visitors;
      const totalConversions = fullSiteOverview.summary.payments;
      const eligibleForPrediction =
        includeDetails && !isCustomer && totalVisitors >= 1000 && totalConversions >= 10;

      let prediction: { conversionScore: number; expectedValue: number; currency: "USD" } | undefined;
      if (eligibleForPrediction) {
        const aovMinorSite =
          totalConversions > 0 ? Math.round(fullSiteOverview.summary.netFlowMinor / totalConversions) : 0;
        let aovUsdMinor = aovMinorSite;
        if (currency !== "USD" && ctx.deps.fxRates && aovMinorSite > 0) {
          try {
            const fx = await ctx.deps.fxRates.getRate({
              fromCurrency: currency,
              toCurrency: "USD",
              atMs: ctx.nowMs(),
            });
            aovUsdMinor = convertMinorWithRate(aovMinorSite, currency, "USD", fx.rateMicros);
          } catch {
            aovUsdMinor = aovMinorSite;
          }
        }
        const engagement = Math.min(
          95,
          15 + (matchedSummary?.pageviews ?? 1) * 5 + (matchedSummary?.goalsCount ?? 0) * 20,
        );
        prediction = {
          conversionScore: engagement,
          expectedValue: Number(((minorToMajor(aovUsdMinor, "USD") * engagement) / 100).toFixed(2)),
          currency: "USD",
        };
      }

      const adClickIds = parseJsonRecord(visitor.adClickIdsJson);
      const richContext = parseJsonRecord(visitor.richContextJson) as {
        browserVersion?: string;
        osVersion?: string;
        deviceVendor?: string;
        deviceModel?: string;
        viewport?: { width: number; height: number };
      };

      const identityPayload: Record<string, unknown> = {
        visitorId: visitor.visitorId,
        country: visitor.lastCountry ?? null,
        region: visitor.lastRegion ?? null,
        city: visitor.lastCity ?? null,
        device: includeDetails
          ? {
              type: visitor.lastDevice ?? null,
              vendor: richContext.deviceVendor ?? null,
              model: richContext.deviceModel ?? null,
            }
          : visitor.lastDevice ?? null,
        browser: includeDetails
          ? {
              name: visitor.lastBrowser ?? null,
              version: richContext.browserVersion ?? null,
            }
          : visitor.lastBrowser ?? null,
        os: includeDetails
          ? {
              name: visitor.lastOs ?? null,
              version: richContext.osVersion ?? null,
            }
          : visitor.lastOs ?? null,
        channel: visitor.lastChannel ?? null,
        referrer: includeDetails
          ? visitor.lastReferrer ?? null
          : stripUrlQueryAndHash(visitor.lastReferrer),
        hostname: visitor.lastHostname ?? null,
        lastPath: includeDetails ? visitor.lastPath ?? null : stripUrlQueryAndHash(visitor.lastPath),
      };

      if (includeDetails) {
        if (Object.keys(adClickIds).length > 0) identityPayload.adClickIds = adClickIds;
        if (richContext.viewport) identityPayload.viewport = richContext.viewport;
      }

      const safeTimelineEvents = timeline.events.map((ev) => ({
        id: ev.eventKey,
        kind: ev.kind,
        name: ev.name ?? null,
        occurredAt: ev.occurredAt,
        path: includeDetails ? ev.path ?? null : stripUrlQueryAndHash(ev.path),
        referrer: includeDetails ? ev.referrer ?? null : stripUrlQueryAndHash(ev.referrer),
        hostname: ev.hostname ?? null,
        channel: ev.channel ?? null,
        ...(includeDetails && ev.metadata ? { metadata: ev.metadata } : {}),
      }));

      const responseData: Record<string, unknown> = {
        visitorId: visitor.visitorId,
        firstSeenAt: visitor.firstSeenAt,
        lastSeenAt: visitor.lastSeenAt,
        visitCount: visitor.visitCount,
        pageviews: matchedSummary?.pageviews ?? 0,
        goalsCount: matchedSummary?.goalsCount ?? 0,
        paymentsCount: matchedSummary?.paymentsCount ?? 0,
        revenue: matchedSummary ? minorToMajor(matchedSummary.revenueMinor, currency) : 0,
        currency,
        identity: identityPayload,
        timeline: {
          events: safeTimelineEvents,
          total: timeline.total,
          hasMore: timeline.hasMore,
        },
      };

      if (includeDetails) {
        if (visitor.profileId || visitor.externalUserId) {
          responseData.profile = {
            profileId: visitor.profileId ?? null,
            userId: visitor.externalUserId ?? null,
            identifiedAt: visitor.identifiedAt ?? null,
            name: visitor.traitName ?? null,
            image: visitor.traitImage ?? null,
            traits: stripReservedPublicTraits(parseJsonRecord(visitor.traitsJson)),
          };
        }
        if (prediction) {
          responseData.prediction = prediction;
        }
      }

      return withRateLimit(auth, { status: "success", data: responseData });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  return null;
}

function formatVisitorListRow(
  row: VisitorSummaryRow,
  currency: string,
  includeDetails: boolean,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    visitorId: row.visitorId,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    visitCount: row.visitCount,
    pageviews: row.pageviews,
    goalsCount: row.goalsCount,
    paymentsCount: row.paymentsCount,
    revenue: minorToMajor(row.revenueMinor, currency),
    currency,
    country: row.country ?? null,
    region: row.region ?? null,
    city: row.city ?? null,
    device: row.device ?? null,
    browser: row.browser ?? null,
    os: row.os ?? null,
    channel: row.channel ?? null,
    hostname: row.hostname ?? null,
    entryPath: includeDetails ? row.entryPath ?? null : stripUrlQueryAndHash(row.entryPath),
    lastPath: includeDetails ? row.lastPath ?? null : stripUrlQueryAndHash(row.lastPath),
    referrer: includeDetails ? row.referrer ?? null : stripUrlQueryAndHash(row.referrer),
  };
  if (includeDetails && (row.profileId || row.externalUserId)) {
    base.profile = {
      profileId: row.profileId ?? null,
      userId: row.externalUserId ?? null,
      identifiedAt: row.identifiedAt ?? null,
      name: row.traitName ?? null,
      image: row.traitImage ?? null,
      traits: row.traits ?? {},
    };
  }
  if (includeDetails && row.adClickIds) base.adClickIds = row.adClickIds;
  if (includeDetails && row.richContext) base.richContext = row.richContext;
  return base;
}
