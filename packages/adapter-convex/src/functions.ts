import {
  actionGeneric,
  internalActionGeneric,
  internalMutationGeneric,
  internalQueryGeneric,
  mutationGeneric,
  queryGeneric,
} from "convex/server";
import type { FunctionReference, GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import { v } from "convex/values";
import type {
  AlertHistoryView,
  AlertRecord,
  AlertView,
  ApiTokenRecord,
  ApiTokenSummary,
  ApiTokensBundle,
  AuthContext,
  BotSettingsConfig,
  BotTrafficQuery,
  BotTrafficSettingsView,
  BotTrafficWindowQuery,
  BridgeContext,
  ConvexAuthHost,
  ConvexFunctionsFactoryOptions,
  ConvexRunMutation,
  ConvexRunQuery,
  CrawlerCategory,
  DailySummary,
  DataFestConvexInternalRefs,
  ExploreRequest,
  FunnelRecord,
  GoalDefinitionEntry,
  GoalDefinitionPatch,
  GoalPropertiesQuery,
  IntegrationConnectionRecord,
  IntegrationConnectionStatus,
  MailerAdapter,
  MentionsQuery,
  NoteRecord,
  OAuthConnectionSummary,
  OperatorIdentity,
  OperatorPreferences,
  ReportWindowQuery,
  RoasQuery,
  SearchConsoleQuery,
  SessionBootstrapStatus,
  UpdateWebsitePatch,
  UpsertDailyRollupInput,
  VisitorListQuery,
  WebsiteMemberRecord,
  WebsiteRecord,
  WebsiteRole,
} from "@datafest/core";
import {
  SITE_KEY_DEFAULT_SCOPES,
  assertValidTokenScopes,
  calendarRange,
  classifyCrawler,
  formatDateInZone,
  isValidCurrencyCode,
  isValidTimeZone,
  normalizeCurrencyCode,
  normalizeGoalName,
  stripReservedPublicTraits,
  validateFunnelSteps,
} from "@datafest/core";
import {
  applyBotSettingsPatch,
  CachedHttpFxRateProvider,
  connectSourceIntegration,
  createHttpError,
  createPbkdf2PasswordHasher,
  digestApiToken,
  encryptSecretWithAad,
  evaluateAlertsForEvents,
  getPaymentAdapter,
  integrationAad,
  isDashboardTokenStrictlyScopedToWebsite,
  isDashboardTokenVisibleToWebsite,
  maskApiToken,
  normalizeAlertCounters,
  parseEncryptionKeyRing,
  queryFunnelWithFx,
  queryReportWindowWithFx,
  queryVisitorsWithFx,
  randomBase64Url,
  randomUuid,
  requireCurrencyCode,
  requireGoalName,
  rescaleWebsiteCurrency,
  rollbackImportRun,
  runCsvImport,
  runDigestReport,
  runJsonImport,
  runPlausibleZipImport,
  sanitizeNoSecretsResponse,
  seedSyntheticWorkspace,
  sha256Hex,
  syncSourceIntegration,
} from "@datafest/engine";
import { resolveConvexTableNames } from "./schema";
import {
  addBotMetrics,
  emptyBotMetrics,
  emptyRollupMetrics,
  parseJsonObject,
  parseStringRecord,
  resolveEventMinorAmount,
  toArrayBuffer,
  visitorAudienceDigestHex,
} from "./helpers";
import type { ConvexStoreInternalRefs } from "./store";
import {
  ConvexAnalyticsStore,
  ConvexAuthUserStore,
  defineConvexStoreInternalHandlers,
  mapWebsiteDoc,
} from "./store";

export type ConvexFunctionsExtraOptions = ConvexFunctionsFactoryOptions & {
  includeAuthUsers?: boolean;
  nowMs?: () => number;
};

const ROLE_ORDER: Record<WebsiteRole, number> = {
  viewer: 1,
  member: 2,
  owner: 3,
};

const MAX_AUDIENCE_DIGESTS_PER_CHUNK = 4000;
const MAX_ACCOUNT_TOKENS = 20;
const MAX_SITE_API_KEYS = 10;
const SITE_KEY_ALLOWED_SCOPES = [...SITE_KEY_DEFAULT_SCOPES, "visitors:details"] as const;

function tokenPrefixForScope(scope: string): string {
  if (scope === "account") return "dfst_t_";
  if (scope === "management") return "dfst_m_";
  if (scope === "notes") return "dfst_a_";
  if (scope === "bot") return "dfst_b_";
  return "dfst_k_";
}

function defaultScopesForTokenScope(
  scope: "account" | "website" | "management" | "notes" | "bot",
): string[] {
  if (scope === "website") return [...SITE_KEY_DEFAULT_SCOPES];
  if (scope === "notes") return ["notes:read", "notes:write"];
  if (scope === "management") return ["websites:read", "settings:read"];
  if (scope === "bot") return ["bot-credentials:read"];
  return ["analytics:read"];
}

function validateConvexTokenPermissions(
  rawPermissions: unknown,
  tokenScope: string,
  allowUndefinedDefault = false,
): string[] {
  if (rawPermissions === undefined) {
    if (allowUndefinedDefault) {
      return defaultScopesForTokenScope(
        tokenScope as "account" | "website" | "management" | "notes" | "bot",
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

function chunkItems<T>(items: readonly T[], size = 32): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function resolveNowMs(nowMs?: () => number): number {
  return typeof nowMs === "function" ? nowMs() : Date.now();
}

function getEnvEncryptionKeys(explicit?: string): string | undefined {
  if (explicit !== undefined) return explicit;
  if (typeof process !== "undefined" && process.env && typeof process.env.DATAFEST_ENCRYPTION_KEYS === "string") {
    return process.env.DATAFEST_ENCRYPTION_KEYS;
  }
  return undefined;
}

function resolveKeyRing(explicit?: string) {
  const raw = getEnvEncryptionKeys(explicit);
  if (!raw) {
    throw createHttpError("Encryption keys are not configured.", 500, "encryption_keys_missing");
  }
  return parseEncryptionKeyRing(raw);
}

function getFxProvider(fxRates?: ConvexFunctionsFactoryOptions["fxRates"]) {
  if (fxRates) return fxRates;
  const endpointBase =
    typeof process !== "undefined" && process.env && typeof process.env.DATAFEST_FX_API_URL === "string"
      ? process.env.DATAFEST_FX_API_URL.trim() || undefined
      : undefined;
  return new CachedHttpFxRateProvider({ endpointBase });
}

function asStoreInternals(refs: DataFestConvexInternalRefs): ConvexStoreInternalRefs {
  return {
    storeReadPage: refs.storeReadPage,
    storeGetById: refs.storeGetById,
    storeMutate: refs.storeMutate,
    storeReadBatch: (refs as Record<string, unknown>).storeReadBatch,
  };
}

function toRunQuery(runQuery: (ref: any, args: any) => Promise<any>): ConvexRunQuery {
  return (ref, args) => runQuery(ref, args);
}

function toRunMutation(runMutation: (ref: any, args: any) => Promise<any>): ConvexRunMutation {
  return (ref, args) => runMutation(ref, args);
}

function parseJsonArray<T>(raw: string | null | undefined, fallback: T[]): T[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function parseJsonOrNull<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function requireOperator(authHost: ConvexAuthHost, authCtx: AuthContext): Promise<OperatorIdentity> {
  const operator = await authHost.resolveOperator(authCtx);
  if (!operator) {
    throw createHttpError("Authentication required.", 401, "unauthorized");
  }
  return operator;
}

async function authorizeSite(
  store: ConvexAnalyticsStore,
  operator: OperatorIdentity,
  websiteId: string,
  minRole: WebsiteRole = "viewer",
): Promise<{ website: WebsiteRecord; role: WebsiteRole }> {
  const website = await store.getWebsiteById(websiteId);
  if (!website) {
    throw createHttpError("Website not found.", 404, "not_found");
  }
  let role: WebsiteRole | null = null;
  if (website.ownerUserId === operator.userId) {
    role = "owner";
  } else {
    const members = await store.listWebsiteMembers(websiteId);
    const active = members.find((m) => m.userId === operator.userId && m.status === "active");
    if (active) {
      role = active.role;
    }
  }
  if (!role) {
    throw createHttpError("Access denied to website.", 403, "forbidden");
  }
  if (ROLE_ORDER[role] < ROLE_ORDER[minRole]) {
    throw createHttpError("Insufficient website role.", 403, "forbidden");
  }
  return { website, role };
}

function toAlertView(rule: AlertRecord, nowMs: number): AlertView {
  const c = normalizeAlertCounters(rule, nowMs);
  return {
    alertId: rule.alertId,
    name: rule.name,
    trigger: rule.trigger,
    goalNames: parseJsonArray<string>(rule.goalNamesJson, []),
    threshold: parseJsonOrNull(rule.thresholdJson),
    filters: parseStringRecord(rule.filtersJson),
    destinationType: rule.destinationType,
    recipients: parseJsonArray<string>(rule.recipientsJson, []),
    webhookUrl: rule.webhookUrl ?? null,
    subject: rule.subject ?? null,
    message: rule.message,
    enabled: rule.enabled,
    revision: rule.definitionRevision,
    triggerCount: c.triggerCount,
    deliveryCount: c.deliveryCount,
    sentCount: c.sentCount,
    failedCount: c.failedCount,
    monthlyCount: c.monthlyCount,
    dailyCount: c.dailyCount,
    lastTriggeredAt: rule.lastTriggeredAt ?? null,
    lastError: rule.lastError ?? null,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt,
  };
}

function toApiTokenSummary(token: ApiTokenRecord): ApiTokenSummary {
  return {
    id: token.id,
    scope: token.scope,
    websiteId: token.websiteId ?? null,
    websiteIds: parseJsonArray<string>(token.websiteIdsJson, []),
    permissions: parseJsonArray<string>(token.permissionsJson, []),
    name: token.name ?? null,
    keyPrefix: token.keyPrefix,
    displayKey: token.displayKey,
    createdByUserId: token.createdByUserId,
    createdAt: token.createdAt,
    lastUsedAt: token.lastUsedAt ?? null,
    usageCount: token.usageCount,
  };
}

function scrubVisitorAccountForRole<
  T extends { accountId: string; displayName: string | null; email?: string | null; segment: unknown },
>(info: T, role: WebsiteRole): T {
  return role === "viewer"
    ? ({
        accountId: info.accountId,
        displayName: info.displayName,
        email: null,
        segment: info.segment,
      } as T)
    : info;
}

function sanitizeIntegration(record: IntegrationConnectionRecord): IntegrationConnectionStatus {
  return {
    provider: record.provider,
    category: record.category,
    connected: record.connected,
    currency: record.currency ?? null,
    keyExpiresAt: record.keyExpiresAt ?? null,
    lastSyncedAt: record.lastSyncedAt ?? null,
    lastSyncStatus: record.lastSyncStatus ?? null,
    lastSyncError: record.lastSyncError ?? null,
    config: parseStringRecord(record.configJson),
  };
}

function normalizeDomain(domainRaw: string): string {
  const cleaned = domainRaw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
  if (!cleaned || (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleaned) && cleaned !== "localhost")) {
    throw createHttpError("Invalid website domain.", 400, "invalid_domain");
  }
  return cleaned;
}

function createActionMailer(
  ctx: { runAction: (ref: any, args: any) => Promise<any> },
  options: ConvexFunctionsExtraOptions,
): MailerAdapter | undefined {
  if (options.mailer && options.mailer.supportsIsolate !== false) {
    return options.mailer;
  }
  const dispatchEmail = options.nodeInternalFunctions?.dispatchEmail;
  if (!dispatchEmail) {
    return undefined;
  }
  return {
    supportsIsolate: false,
    async sendEmail(input) {
      const result = await ctx.runAction(dispatchEmail as FunctionReference<"action", "internal">, input);
      if (result && result.skipped) {
        throw createHttpError("Mailer adapter is not configured.", 500, "mailer_not_configured");
      }
      return {
        providerMessageId: result?.providerMessageId,
      };
    },
  };
}

function createActionWebhookDispatcher(
  ctx: { runAction: (ref: any, args: any) => Promise<any> },
  options: ConvexFunctionsExtraOptions,
) {
  const dispatchWebhook = options.nodeInternalFunctions?.dispatchWebhook;
  if (!dispatchWebhook) {
    return undefined;
  }
  return async (input: { url: string; headers: Record<string, string>; body: string; timeoutMs?: number }) => {
    const result = await ctx.runAction(dispatchWebhook as FunctionReference<"action", "internal">, input);
    return {
      status: Number(result?.status ?? 500),
      ok: Boolean(result?.ok),
      error: typeof result?.error === "string" ? result.error : undefined,
    };
  };
}

function buildBridgeContext(
  ctx: { runQuery: (ref: any, args: any) => Promise<any> },
  store: ConvexAnalyticsStore,
  website: WebsiteRecord,
  role: WebsiteRole,
): BridgeContext {
  return {
    websiteId: website.websiteId,
    timezone: website.timezone,
    currency: website.currency,
    store,
    convexActionCtx: {
      runQuery: toRunQuery(ctx.runQuery),
    },
    operatorRole: role,
  } as BridgeContext;
}

function hexDigestToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function packDigestsBytes(digests: Uint8Array[]): Uint8Array {
  const combined = new Uint8Array(digests.length * 32);
  for (let i = 0; i < digests.length; i += 1) {
    combined.set(digests[i], i * 32);
  }
  return combined;
}

function buildAudienceChunksForSet(
  websiteId: string,
  dateKey: string,
  startAt: number,
  endAtExclusive: number,
  timezone: string,
  siteCurrency: string,
  audienceKey: "all" | "customer" | "new_visitor" | "returning_visitor",
  visitorIds: Iterable<string>,
  hashInputs: Map<string, Uint8Array>,
  now: number,
): UpsertDailyRollupInput[] {
  const buckets = new Map<number, Uint8Array[]>();
  for (const visitorId of visitorIds) {
    const digest = hashInputs.get(visitorId);
    if (!digest || digest.length < 32) {
      continue;
    }
    const shard = digest[0] & 0x3f;
    let list = buckets.get(shard);
    if (!list) {
      list = [];
      buckets.set(shard, list);
    }
    list.push(digest);
  }
  const rows: UpsertDailyRollupInput[] = [];
  for (const [shardIndex, list] of buckets.entries()) {
    list.sort((a, b) => {
      for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
        if (a[i] !== b[i]) {
          return a[i] - b[i];
        }
      }
      return a.length - b.length;
    });
    for (
      let offset = 0, chunkIndex = 0;
      offset < list.length;
      offset += MAX_AUDIENCE_DIGESTS_PER_CHUNK, chunkIndex += 1
    ) {
      const slice = list.slice(offset, offset + MAX_AUDIENCE_DIGESTS_PER_CHUNK);
      rows.push({
        kind: "audience_hashes",
        dateKey,
        startDateKey: dateKey,
        endDateKey: dateKey,
        startAt,
        endAtExclusive,
        timezone,
        siteCurrency,
        dimensionKey: audienceKey,
        dimensionValue: "",
        shardIndex,
        chunkIndex,
        metricsJson: "{}",
        blobBytes: packDigestsBytes(slice),
        importRunId: null,
        updatedAt: now,
      });
    }
  }
  return rows;
}

export function defineDataFestConvexFunctions(options: ConvexFunctionsExtraOptions) {
  const { authHost, userBridge, internalFunctions } = options;
  const tableNames = resolveConvexTableNames({
    tablePrefix: options.tablePrefix,
    includeAuthUsers: options.includeAuthUsers,
  });
  const storeInternals = defineConvexStoreInternalHandlers({
    tablePrefix: options.tablePrefix,
    includeAuthUsers: options.includeAuthUsers,
  });
  const storeOptions = {
    tablePrefix: options.tablePrefix,
    includeAuthUsers: options.includeAuthUsers,
    internalFunctions: asStoreInternals(internalFunctions),
  };

  const makeDbStore = (db: GenericDatabaseReader<any> | GenericDatabaseWriter<any>) =>
    new ConvexAnalyticsStore({ db }, storeOptions);

  const makeActionStore = (ctx: {
    runQuery: any;
    runMutation: any;
  }) =>
    new ConvexAnalyticsStore(
      {
        runQuery: ctx.runQuery,
        runMutation: ctx.runMutation,
      },
      storeOptions,
    );

  const liveRealtime = queryGeneric({
    args: {
      websiteId: v.string(),
      minutesAgo: v.optional(v.number()),
      limit: v.optional(v.number()),
      nowMs: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      const now = args.nowMs ?? resolveNowMs(options.nowMs);
      const minutes = Math.max(1, args.minutesAgo ?? 30);
      return await store.queryRealtimeSnapshot(args.websiteId, now - minutes * 60_000, args.limit);
    },
  });

  const listNotes = queryGeneric({
    args: {
      websiteId: v.string(),
      startAt: v.optional(v.number()),
      endAt: v.optional(v.number()),
      limit: v.optional(v.number()),
      offset: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      const page = await store.listNotes({
        websiteId: args.websiteId,
        startAt: args.startAt,
        endAtExclusive: args.endAt,
        limit: args.limit ?? 200,
        offset: args.offset ?? 0,
      });
      const authorIds = Array.from(
        new Set(
          page.rows
            .map((n) => n.authorUserId)
            .filter((id): id is string => typeof id === "string" && id.length > 0),
        ),
      );
      const profiles =
        authorIds.length > 0 && authHost.readOperatorsFromDb
          ? await authHost.readOperatorsFromDb(ctx.db, authorIds)
          : {};
      return page.rows.map((note: NoteRecord) => {
        const profile = note.authorUserId ? profiles[note.authorUserId] : undefined;
        return {
          ...note,
          authorName: profile?.name ?? note.authorName ?? null,
        };
      });
    },
  });

  const listAlerts = queryGeneric({
    args: {
      websiteId: v.string(),
      alertId: v.optional(v.string()),
      limit: v.optional(v.number()),
      offset: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      const now = resolveNowMs(options.nowMs);
      const allRules = await store.listAlerts(args.websiteId);
      const alerts = allRules.filter((r) => !r.archivedAt).map((r) => toAlertView(r, now));
      const deliveries = await store.listDeliveries({
        websiteId: args.websiteId,
        alertId: args.alertId,
        limit: args.limit ?? 50,
        offset: args.offset ?? 0,
      });
      const history: AlertHistoryView[] = deliveries.rows.map((d) => ({
        id: d.id,
        alertId: d.alertId ?? null,
        alertName: d.alertName ?? null,
        kind: d.kind,
        goalName: d.goalName ?? null,
        visitorId: d.visitorId ?? null,
        recipient: d.recipient,
        status: d.status,
        error: d.error ?? null,
        triggeredAt: d.triggeredAt,
        completedAt: d.completedAt ?? null,
      }));
      return {
        alerts,
        history,
        counts: deliveries.counts,
        hasMore: deliveries.hasMore,
      };
    },
  });

  const listDeliveries = queryGeneric({
    args: {
      websiteId: v.string(),
      kind: v.optional(
        v.union(v.literal("alert"), v.literal("weekly_report"), v.literal("spike_report")),
      ),
      alertId: v.optional(v.string()),
      status: v.optional(
        v.union(
          v.literal("pending"),
          v.literal("sending"),
          v.literal("sent"),
          v.literal("failed"),
          v.literal("skipped"),
          v.literal("uncertain"),
        ),
      ),
      limit: v.optional(v.number()),
      offset: v.optional(v.number()),
      cursor: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      return await store.listDeliveries({
        websiteId: args.websiteId,
        kind: args.kind,
        alertId: args.alertId,
        status: args.status,
        limit: args.limit ?? 50,
        offset: args.offset,
        cursor: args.cursor,
      });
    },
  });

  const listWebsites = queryGeneric({
    args: {},
    handler: async (ctx) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const websites = await store.listWebsitesForUser(operator.userId);
      return websites.map((w) => sanitizeNoSecretsResponse(w) as typeof w);
    },
  });

  const getSessionStatus = queryGeneric({
    args: {},
    handler: async (ctx): Promise<SessionBootstrapStatus> => {
      const operator = await authHost.resolveOperator({
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      if (!operator) {
        return {
          authenticated: false,
          mode: "embedded",
          needsOnboarding: false,
          operator: null,
          websites: [],
          accountsAddonEnabled: Boolean(userBridge),
        };
      }
      const store = makeDbStore(ctx.db);
      const websites = await store.listWebsitesForUser(operator.userId);
      return {
        authenticated: true,
        mode: "embedded",
        needsOnboarding: websites.length === 0,
        operator,
        websites: websites.map((w) => sanitizeNoSecretsResponse(w) as typeof w),
        accountsAddonEnabled: Boolean(userBridge),
      };
    },
  });

  const listTeamMembers = queryGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website, role } = await authorizeSite(store, operator, args.websiteId, "viewer");
      const members = await store.listWebsiteMembers(args.websiteId);
      const userIds = Array.from(
        new Set(
          [website.ownerUserId, ...members.map((m) => m.userId)].filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          ),
        ),
      );
      const profiles =
        userIds.length > 0 && authHost.readOperatorsFromDb
          ? await authHost.readOperatorsFromDb(ctx.db, userIds)
          : {};
      const hydrated: WebsiteMemberRecord[] = members.map((member) => {
        const profile = member.userId ? profiles[member.userId] : undefined;
        const isSelf = member.userId === operator.userId;
        const emailVisible = role !== "viewer" || isSelf;
        const { invitationTokenHash: _hidden, ...rest } = member;
        return {
          ...rest,
          email: emailVisible ? (profile?.email ?? member.email) : "",
          memberName: profile?.name ?? member.memberName ?? null,
          memberImageUrl: profile?.imageUrl ?? member.memberImageUrl ?? null,
          invitationTokenHash: null,
        };
      });
      if (!hydrated.some((m) => m.userId === website.ownerUserId && m.role === "owner")) {
        const ownerProfile = profiles[website.ownerUserId];
        hydrated.unshift({
          id: `owner:${website.websiteId}:${website.ownerUserId}`,
          websiteId: website.websiteId,
          userId: website.ownerUserId,
          email: role !== "viewer" || website.ownerUserId === operator.userId ? (ownerProfile?.email ?? "") : "",
          memberName: ownerProfile?.name ?? null,
          memberImageUrl: ownerProfile?.imageUrl ?? null,
          role: "owner",
          status: "active",
          invitedByUserId: website.ownerUserId,
          invitationTokenHash: null,
          invitationExpiresAt: null,
          joinedAt: website.createdAt,
          createdAt: website.createdAt,
          updatedAt: website.updatedAt,
        });
      }
      return hydrated;
    },
  });

  const listApiTokens = queryGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args): Promise<ApiTokensBundle> => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const isPrimaryOwner = operator.userId === website.ownerUserId;
      const [opAccountRows, ownerAccountRows, ownerSiteRows, opSiteRows] = await Promise.all([
        store.listApiTokens({ ownerUserId: operator.userId, scope: "account" }),
        isPrimaryOwner
          ? Promise.resolve([])
          : store.listApiTokens({ ownerUserId: website.ownerUserId, scope: "account" }),
        store.listApiTokens({
          ownerUserId: website.ownerUserId,
          scope: "website",
          websiteId: website.websiteId,
        }),
        isPrimaryOwner
          ? Promise.resolve([])
          : store.listApiTokens({
              ownerUserId: operator.userId,
              scope: "website",
              websiteId: website.websiteId,
            }),
      ]);
      const seenAccountIds = new Set<string>();
      const accountTokens: ApiTokenSummary[] = [...opAccountRows, ...ownerAccountRows]
        .filter((t) => {
          if (!t.active || t.revokedAt) return false;
          const visible =
            t.ownerUserId === operator.userId
              ? isDashboardTokenVisibleToWebsite(t, website.websiteId)
              : isDashboardTokenStrictlyScopedToWebsite(t, website.websiteId);
          if (!visible || seenAccountIds.has(t.id)) return false;
          seenAccountIds.add(t.id);
          return true;
        })
        .map((t) => sanitizeNoSecretsResponse(toApiTokenSummary(t)) as ApiTokenSummary);
      const seenSiteKeyIds = new Set<string>();
      const siteKeys: ApiTokenSummary[] = [...ownerSiteRows, ...opSiteRows]
        .filter((k) => {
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
        })
        .map((k) => sanitizeNoSecretsResponse(toApiTokenSummary(k)) as ApiTokenSummary);
      return { accountTokens, siteKeys };
    },
  });

  const listOAuthConnections = queryGeneric({
    args: {},
    handler: async (ctx): Promise<OAuthConnectionSummary[]> => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const rows = await ctx.db
        .query(tableNames.authSessions)
        .withIndex("by_user_kind", (q: any) => q.eq("userId", operator.userId))
        .collect();
      const byConsent = new Map<
        string,
        {
          consentId: string;
          clientId: string;
          clientName: string | null;
          scopes: Set<string>;
          websiteIds: Set<string>;
          createdAt: number;
          expiresAt: number | null;
        }
      >();
      for (const row of rows) {
        if (row.revokedAt) continue;
        if (
          row.kind !== "oauth_consent" &&
          row.kind !== "oauth_token" &&
          row.kind !== "oauth_refresh"
        ) {
          continue;
        }
        const consentId = (row.consentId as string | undefined) || String(row._id);
        const scopes = parseJsonArray<string>(row.scopesJson as string | undefined, []);
        const websiteIds = parseJsonArray<string>(row.websiteIdsJson as string | undefined, []);
        const rowCreatedAt = Number(row.createdAt ?? 0);
        const rawExpires =
          row.kind === "oauth_consent"
            ? (row.consentExpiresAt as number | null | undefined) ??
              (row.expiresAt as number | null | undefined) ??
              null
            : (row.expiresAt as number | null | undefined) ?? null;
        const existing = byConsent.get(consentId);
        if (!existing) {
          byConsent.set(consentId, {
            consentId,
            clientId: (row.clientId as string | undefined) ?? "",
            clientName: (row.clientName as string | undefined) ?? null,
            scopes: new Set(scopes),
            websiteIds: new Set(websiteIds),
            createdAt: rowCreatedAt,
            expiresAt: rawExpires,
          });
        } else {
          if (!existing.clientId && row.clientId) existing.clientId = row.clientId as string;
          if (!existing.clientName && row.clientName) {
            existing.clientName = row.clientName as string;
          }
          for (const s of scopes) existing.scopes.add(s);
          for (const w of websiteIds) existing.websiteIds.add(w);
          if (rowCreatedAt > 0 && (existing.createdAt === 0 || rowCreatedAt < existing.createdAt)) {
            existing.createdAt = rowCreatedAt;
          }
          if (rawExpires !== null) {
            existing.expiresAt =
              existing.expiresAt === null ? rawExpires : Math.max(existing.expiresAt, rawExpires);
          }
        }
      }
      return [...byConsent.values()]
        .map((entry) => ({
          consentId: entry.consentId,
          clientId: entry.clientId,
          clientName: entry.clientName,
          scopes: [...entry.scopes],
          websiteIds: [...entry.websiteIds],
          createdAt: entry.createdAt,
          expiresAt: entry.expiresAt,
        }))
        .sort((a, b) => b.createdAt - a.createdAt);
    },
  });

  const listFunnels = queryGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      return await store.listFunnels(args.websiteId);
    },
  });

  const listIntegrations = queryGeneric({
    args: {
      websiteId: v.string(),
      category: v.optional(v.union(v.literal("payment"), v.literal("source"))),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      const records = await store.listIntegrationConnections(
        args.websiteId,
        args.category ? { category: args.category } : undefined,
      );
      return records.map(sanitizeIntegration);
    },
  });

  const listPaymentIntegrations = queryGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      const records = await store.listIntegrationConnections(args.websiteId, { category: "payment" });
      return records.map(sanitizeIntegration);
    },
  });

  const getBotTrafficSettings = queryGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args): Promise<BotTrafficSettingsView> => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "viewer");
      const settings = parseJsonObject(website.botSettingsJson) as BotSettingsConfig;
      return {
        ...settings,
        showBotTraffic: website.showBotTraffic,
      };
    },
  });

  const getBotTrafficToken = queryGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      return {
        configured: Boolean(website.botTokenDigest),
        displayToken: website.botDisplayToken ?? null,
        createdAt: website.botTokenCreatedAt ?? null,
        revision: website.botTokenRevision,
      };
    },
  });

  const listImports = queryGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "query",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      return await store.listImportRuns(args.websiteId);
    },
  });

  const queryReportWindow = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = (rawQuery ?? topLevel) as ReportWindowQuery;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, payload.websiteId, "viewer");
      return await queryReportWindowWithFx(store, payload, getFxProvider(options.fxRates));
    },
  });

  const queryFunnel = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = (rawQuery ?? topLevel) as any;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, payload.websiteId, "viewer");
      return await queryFunnelWithFx(
        store,
        {
          websiteId: website.websiteId,
          funnelId: payload.funnelId,
          steps: payload.steps ?? [],
          startAt: payload.startAt ?? null,
          endAtExclusive: payload.endAtExclusive ?? null,
          timezone: payload.timezone ?? website.timezone,
          currency: payload.currency ?? website.currency,
          filters: payload.filters,
          asOf: payload.asOf,
        },
        getFxProvider(options.fxRates),
      );
    },
  });

  const queryBotTraffic = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = { ...(rawQuery ?? topLevel), websiteId: args.websiteId } as BotTrafficWindowQuery;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, payload.websiteId, "viewer");
      return await store.queryBotTraffic(payload);
    },
  });

  const queryMentions = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = { ...(rawQuery ?? topLevel), websiteId: args.websiteId } as MentionsQuery;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, payload.websiteId, "viewer");
      return await store.queryMentions(payload);
    },
  });

  const queryVisitors = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = { ...(rawQuery ?? topLevel), websiteId: args.websiteId } as VisitorListQuery;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, payload.websiteId, "viewer");
      return await queryVisitorsWithFx(
        store,
        {
          ...payload,
          revenueMetric: payload.revenueMetric ?? website.revenueMetric,
        },
        getFxProvider(options.fxRates),
      );
    },
  });

  const queryVisitorTimelines = actionGeneric({
    args: {
      websiteId: v.string(),
      visitorIds: v.array(v.string()),
      opts: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      return await store.queryVisitorTimelines(args.websiteId, args.visitorIds, args.opts);
    },
  });

  const queryVisitorActivity = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = (rawQuery ?? topLevel) as {
        visitorId: string;
        startAt: number;
        endAtExclusive: number;
        timezone: string;
        asOf?: number;
      };
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, args.websiteId, "viewer");
      return await store.queryVisitorActivity(args.websiteId, {
        ...payload,
        timezone: payload.timezone ?? website.timezone,
      });
    },
  });

  const queryGoalProperties = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = { ...(rawQuery ?? topLevel), websiteId: args.websiteId } as GoalPropertiesQuery;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, payload.websiteId, "viewer");
      return await store.queryGoalProperties(payload);
    },
  });

  const getDailySummary = actionGeneric({
    args: {
      websiteId: v.string(),
      from: v.optional(v.string()),
      through: v.optional(v.string()),
    },
    handler: async (ctx, args): Promise<DailySummary> => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, args.websiteId, "viewer");
      const now = resolveNowMs(options.nowMs);
      const todayKey = formatDateInZone(now, website.timezone);
      const fromKey = args.from ?? todayKey;
      const throughKey = args.through ?? fromKey;
      const cal = calendarRange(fromKey, throughKey, website.timezone);
      const report = await queryReportWindowWithFx(
        store,
        {
          websiteId: website.websiteId,
          startAt: Date.parse(cal.startAt),
          endAtExclusive: Date.parse(cal.endAt),
          timezone: website.timezone,
          currency: website.currency,
          interval: "day",
          includeRenewalRevenue: website.includeRenewalRevenue,
          revenueMetric: website.revenueMetric,
        },
        getFxProvider(options.fxRates),
      );
      return {
        websiteId: website.websiteId,
        timezone: website.timezone,
        currency: website.currency,
        days: report.series.map((pt) => ({
          dateKey: pt.dateKey,
          visitors: pt.visitors,
          sessions: pt.sessions,
          pageviews: pt.pageviews,
          payments: pt.payments,
          grossMinor: pt.grossMinor,
          refundsMinor: pt.refundsMinor,
          netFlowMinor: pt.netFlowMinor,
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
    },
  });

  const getSearchConsoleData = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = (rawQuery ?? topLevel) as SearchConsoleQuery;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, args.websiteId, "viewer");
      return await store.getSearchConsoleRollups(args.websiteId, payload);
    },
  });

  const getRoasData = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = (rawQuery ?? topLevel) as RoasQuery;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, args.websiteId, "viewer");
      return await store.getRoasRollups(args.websiteId, {
        ...payload,
        currency: payload.currency ?? website.currency,
        timezone: payload.timezone ?? website.timezone,
      });
    },
  });

  const getDashboardReport = actionGeneric({
    args: {
      query: v.any(),
    },
    handler: async (ctx, args) => {
      const req = args.query as ExploreRequest;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, req.websiteId, "viewer");
      const fx = getFxProvider(options.fxRates);
      const asOf = req.asOf ?? resolveNowMs(options.nowMs);
      const report = await queryReportWindowWithFx(
        store,
        {
          websiteId: website.websiteId,
          startAt: req.startAt,
          endAtExclusive: req.endAtExclusive,
          timezone: req.timezone || website.timezone,
          currency: website.currency,
          interval: req.interval,
          filters: req.filters,
          comparison: req.comparison,
          fields: req.dimensions,
          asOf,
          includeRenewalRevenue: website.includeRenewalRevenue,
          revenueMetric: website.revenueMetric,
        },
        fx,
      );
      const notesPage = await store.listNotes({
        websiteId: website.websiteId,
        startAt: req.startAt,
        endAtExclusive: req.endAtExclusive,
        limit: 200,
        offset: 0,
      });
      const funnels = await store.listFunnels(website.websiteId);
      const funnelResults = [];
      for (const funnel of funnels.filter((f) => f.active && !f.archivedAt)) {
        const steps = parseJsonArray<any>(funnel.stepsJson, []);
        if (steps.length < 2) continue;
        funnelResults.push(
          await queryFunnelWithFx(
            store,
            {
              websiteId: website.websiteId,
              funnelId: funnel.funnelId,
              steps,
              startAt: req.startAt,
              endAtExclusive: req.endAtExclusive,
              timezone: req.timezone || website.timezone,
              currency: website.currency,
              filters: req.filters,
              asOf,
            },
            fx,
          ),
        );
      }
      return {
        website: {
          websiteId: website.websiteId,
          domain: website.domain,
          name: website.name ?? null,
          timezone: website.timezone,
          currency: website.currency,
          kpi: website.kpi ?? null,
          kpiColorScheme: website.kpiColorScheme,
          revenueMetric: website.revenueMetric,
          includeRenewalRevenue: website.includeRenewalRevenue,
          showBotTraffic: website.showBotTraffic,
        },
        asOf,
        status: "complete" as const,
        report,
        goalDefinitions: parseJsonObject(website.goalDefinitionsJson) as Record<string, GoalDefinitionEntry>,
        notes: notesPage.rows,
        funnels,
        funnelResults,
        preferences: parseJsonObject(website.preferencesJson) as OperatorPreferences,
        preferencesRevision: website.preferencesRevision,
        coverage: {
          complete: report.coverage.complete,
          visitorDedup: report.coverage.visitorDedup,
          visitorRange: report.coverage.visitorRange,
          reasons: [],
        },
      };
    },
  });

  const getPublicDashboard = actionGeneric({
    args: {
      slug: v.string(),
      query: v.any(),
      auth: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const req = args.query as ExploreRequest;
      const store = makeActionStore(ctx);
      const website = await store.getWebsiteBySlug(args.slug);
      if (!website || !website.isPublicDashboardEnabled) {
        throw createHttpError("Public dashboard not found.", 404, "not_found");
      }
      if (website.publicShareTokenHash) {
        const rawShare = typeof args.auth?.shareToken === "string" ? args.auth.shareToken : "";
        const shareHash = rawShare ? await sha256Hex(rawShare) : "";
        if (!shareHash || shareHash !== website.publicShareTokenHash) {
          throw createHttpError("Valid public share token required.", 403, "forbidden");
        }
      }
      if (website.publicPasswordHash) {
        const password = typeof args.auth?.password === "string" ? args.auth.password : "";
        const hasher = options.passwordHasher ?? createPbkdf2PasswordHasher();
        const ok = password ? await hasher.verify(password, website.publicPasswordHash) : false;
        if (!ok) {
          throw createHttpError("Public dashboard password required.", 401, "unauthorized");
        }
      }
      const fx = getFxProvider(options.fxRates);
      const asOf = req.asOf ?? resolveNowMs(options.nowMs);
      const report = await queryReportWindowWithFx(
        store,
        {
          websiteId: website.websiteId,
          startAt: req.startAt,
          endAtExclusive: req.endAtExclusive,
          timezone: req.timezone || website.timezone,
          currency: website.currency,
          interval: req.interval,
          filters: req.filters,
          comparison: req.comparison,
          fields: req.dimensions,
          asOf,
          includeRenewalRevenue: website.includeRenewalRevenue,
          revenueMetric: website.revenueMetric,
        },
        fx,
      );
      const funnels = await store.listFunnels(website.websiteId);
      const funnelResults = [];
      for (const funnel of funnels.filter((f) => f.active && !f.archivedAt)) {
        const steps = parseJsonArray<any>(funnel.stepsJson, []);
        if (steps.length < 2) continue;
        funnelResults.push(
          await queryFunnelWithFx(
            store,
            {
              websiteId: website.websiteId,
              funnelId: funnel.funnelId,
              steps,
              startAt: req.startAt,
              endAtExclusive: req.endAtExclusive,
              timezone: req.timezone || website.timezone,
              currency: website.currency,
              filters: req.filters,
              asOf,
            },
            fx,
          ),
        );
      }
      return {
        website: {
          websiteId: website.websiteId,
          domain: website.domain,
          name: website.name ?? null,
          timezone: website.timezone,
          currency: website.currency,
          kpi: website.kpi ?? null,
          kpiColorScheme: website.kpiColorScheme,
          revenueMetric: website.revenueMetric,
          includeRenewalRevenue: website.includeRenewalRevenue,
          showBotTraffic: website.showBotTraffic,
        },
        asOf,
        status: "complete" as const,
        report,
        goalDefinitions: parseJsonObject(website.goalDefinitionsJson) as Record<string, GoalDefinitionEntry>,
        funnels,
        funnelResults,
        coverage: {
          complete: report.coverage.complete,
          visitorDedup: report.coverage.visitorDedup,
          visitorRange: report.coverage.visitorRange,
          reasons: [],
        },
      };
    },
  });

  const getVisitorJourney = actionGeneric({
    args: {
      websiteId: v.string(),
      visitorId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website, role } = await authorizeSite(store, operator, args.websiteId, "viewer");
      const visitorRecord = await store.getVisitor(args.websiteId, args.visitorId);
      if (!visitorRecord) {
        throw createHttpError("Visitor not found.", 404, "not_found");
      }
      const fx = getFxProvider(options.fxRates);
      const page = await queryVisitorsWithFx(
        store,
        {
          websiteId: args.websiteId,
          timezone: website.timezone,
          currency: website.currency,
          revenueMetric: website.revenueMetric,
          filters: [{ key: "visitorId", operator: "is", value: args.visitorId }],
          limit: 1,
          offset: 0,
        },
        fx,
      );
      const matchedRow = page.rows.find((vRow) => vRow.visitorId === args.visitorId) ?? null;
      const timelines = await store.queryVisitorTimelines(args.websiteId, [args.visitorId], {
        includeTechnical: true,
      });
      const timeline = timelines[args.visitorId] ?? { events: [], sessions: [], totalEvents: 0 };
      const row = matchedRow ?? {
        visitorId: visitorRecord.visitorId,
        profileId: visitorRecord.profileId ?? null,
        externalUserId: visitorRecord.externalUserId ?? null,
        identifiedAt: visitorRecord.identifiedAt ?? null,
        firstSeenAt: visitorRecord.firstSeenAt,
        lastSeenAt: visitorRecord.lastSeenAt,
        visitCount: visitorRecord.visitCount,
        pageviews: 0,
        goalsCount: 0,
        paymentsCount: 0,
        revenueMinor: 0,
        currency: website.currency,
        traits: stripReservedPublicTraits(parseStringRecord(visitorRecord.traitsJson)),
        traitName: visitorRecord.traitName ?? null,
        traitImage: visitorRecord.traitImage ?? null,
      };
      let account = null;
      if (userBridge) {
        const lookup = await userBridge.lookupByVisitorIds(buildBridgeContext(ctx, store, website, role), {
          websiteId: args.websiteId,
          visitorIds: [args.visitorId],
        });
        const raw = lookup?.[args.visitorId] ?? null;
        account = raw ? scrubVisitorAccountForRole(raw, role) : null;
      }
      return {
        visitor: row,
        timeline,
        account,
      };
    },
  });

  const getAccountsOverview = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      if (!userBridge) return null;
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = { ...(rawQuery ?? topLevel), websiteId: args.websiteId } as any;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website, role } = await authorizeSite(store, operator, args.websiteId, "member");
      return await userBridge.getOverview(buildBridgeContext(ctx, store, website, role), payload);
    },
  });

  const listAccounts = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      if (!userBridge) return null;
      const { query: rawQuery, ...topLevel } = args as { websiteId: string; query?: Record<string, unknown> };
      const payload = { ...(rawQuery ?? topLevel), websiteId: args.websiteId } as any;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website, role } = await authorizeSite(store, operator, args.websiteId, "member");
      return await userBridge.listAccounts(buildBridgeContext(ctx, store, website, role), payload);
    },
  });

  const getPerson360 = actionGeneric({
    args: {
      websiteId: v.string(),
      query: v.any(),
    },
    handler: async (ctx, args) => {
      if (!userBridge) return null;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website, role } = await authorizeSite(store, operator, args.websiteId, "member");
      return await userBridge.getPerson360(buildBridgeContext(ctx, store, website, role), {
        websiteId: args.websiteId,
        ...(args.query ?? {}),
      });
    },
  });

  const lookupVisitorAccounts = actionGeneric({
    args: {
      websiteId: v.string(),
      visitorIds: v.array(v.string()),
    },
    handler: async (ctx, args) => {
      if (!userBridge) return null;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website, role } = await authorizeSite(store, operator, args.websiteId, "viewer");
      const rawLookup = await userBridge.lookupByVisitorIds(buildBridgeContext(ctx, store, website, role), {
        websiteId: args.websiteId,
        visitorIds: args.visitorIds,
      });
      if (role !== "viewer") {
        return rawLookup;
      }
      const scrubbed: typeof rawLookup = {};
      for (const [vid, info] of Object.entries(rawLookup ?? {})) {
        if (info) {
          scrubbed[vid] = scrubVisitorAccountForRole(info, role);
        }
      }
      return scrubbed;
    },
  });

  const createWebsite = mutationGeneric({
    args: {
      ownerUserId: v.optional(v.string()),
      domain: v.string(),
      name: v.optional(v.union(v.string(), v.null())),
      logoUrl: v.optional(v.union(v.string(), v.null())),
      timezone: v.optional(v.string()),
      currency: v.optional(v.string()),
      kpi: v.optional(v.any()),
      kpiColorScheme: v.optional(v.any()),
      revenueMetric: v.optional(v.any()),
      includeRenewalRevenue: v.optional(v.boolean()),
      isCookieless: v.optional(v.boolean()),
      allowedHostnames: v.optional(v.array(v.string())),
      isAllHostnamesAllowed: v.optional(v.boolean()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const domain = normalizeDomain(args.domain);
      const timezone = args.timezone ?? "UTC";
      if (!isValidTimeZone(timezone)) {
        throw createHttpError("Invalid timezone.", 400, "invalid_timezone");
      }
      const normalizedCur = normalizeCurrencyCode(args.currency ?? "USD") ?? "USD";
      if (!isValidCurrencyCode(normalizedCur)) {
        throw createHttpError("Invalid currency.", 400, "invalid_currency");
      }
      const created = await store.createWebsite({
        websiteId: randomUuid(),
        ownerUserId: operator.userId,
        domain,
        name: args.name ?? domain,
        logoUrl: args.logoUrl ?? null,
        trackingId: `df_${randomBase64Url(12)}`,
        timezone,
        currency: normalizedCur,
        kpi: args.kpi,
        kpiColorScheme: args.kpiColorScheme,
        revenueMetric: args.revenueMetric,
        includeRenewalRevenue: args.includeRenewalRevenue,
        isCookieless: args.isCookieless,
        allowedHostnames: args.allowedHostnames,
        isAllHostnamesAllowed: args.isAllHostnamesAllowed,
      });
      return sanitizeNoSecretsResponse(created) as WebsiteRecord;
    },
  });

  const updatePreferences = mutationGeneric({
    args: {
      websiteId: v.string(),
      patch: v.any(),
      expectedRevision: v.optional(v.number()),
    },
    handler: async (ctx, args): Promise<OperatorPreferences> => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const current = parseJsonObject(website.preferencesJson) as OperatorPreferences;
      const merged: OperatorPreferences = {
        ...current,
        ...(args.patch ?? {}),
      };
      const updated = await store.updateWebsite(
        args.websiteId,
        { preferencesJson: JSON.stringify(merged) },
        args.expectedRevision,
      );
      return parseJsonObject(updated.preferencesJson) as OperatorPreferences;
    },
  });

  const rotatePublicShareToken = mutationGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "owner");
      const plaintext = randomBase64Url(24);
      const hash = await sha256Hex(plaintext);
      await store.updateWebsite(args.websiteId, {
        isPublicDashboardEnabled: true,
        publicShareTokenHash: hash,
      });
      return { plaintext };
    },
  });

  const saveGoalDefinitions = mutationGeneric({
    args: {
      websiteId: v.string(),
      definitions: v.array(v.any()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const existing = parseJsonObject(website.goalDefinitionsJson) as Record<string, GoalDefinitionEntry>;
      const next: Record<string, GoalDefinitionEntry> = { ...existing };
      for (const patch of args.definitions as GoalDefinitionPatch[]) {
        const key = requireGoalName(patch.eventName);
        next[key] = {
          displayName: patch.displayName,
          color: patch.color,
          description: patch.description,
          hidden: patch.hidden,
          sortOrder: patch.sortOrder,
        };
      }
      const updated = await store.updateWebsite(args.websiteId, {
        goalDefinitionsJson: JSON.stringify(next),
      });
      return sanitizeNoSecretsResponse(updated) as WebsiteRecord;
    },
  });

  const resetGoalDefinition = mutationGeneric({
    args: {
      websiteId: v.string(),
      eventName: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const target = normalizeGoalName(args.eventName);
      const existing = parseJsonObject(website.goalDefinitionsJson) as Record<string, GoalDefinitionEntry>;
      const next: Record<string, GoalDefinitionEntry> = {};
      for (const [key, entry] of Object.entries(existing)) {
        if (normalizeGoalName(key) !== target) {
          next[key] = entry;
        }
      }
      const updated = await store.updateWebsite(args.websiteId, {
        goalDefinitionsJson: JSON.stringify(next),
      });
      return sanitizeNoSecretsResponse(updated) as WebsiteRecord;
    },
  });

  const saveFunnels = mutationGeneric({
    args: {
      websiteId: v.string(),
      funnels: v.array(v.any()),
      expectedRevision: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      if (typeof args.expectedRevision === "number" && args.expectedRevision !== website.preferencesRevision) {
        throw createHttpError("Website revision conflict.", 409, "conflict");
      }
      const existing = await store.listFunnels(args.websiteId);
      const keepIds = new Set<string>();
      let mutated = false;
      for (let i = 0; i < args.funnels.length; i += 1) {
        const funnel = args.funnels[i] as { id?: string; name?: string; steps?: unknown[] };
        const steps = Array.isArray(funnel.steps) ? (funnel.steps as any[]) : [];
        validateFunnelSteps(steps);
        const funnelId = typeof funnel.id === "string" && funnel.id ? funnel.id : randomUuid();
        keepIds.add(funnelId);
        const name = String(funnel.name ?? "Funnel").trim();
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "funnel";
        await store.saveFunnel({
          websiteId: args.websiteId,
          funnelId,
          name,
          slug,
          stepsJson: JSON.stringify(steps),
          sortOrder: i,
          active: true,
        });
        mutated = true;
      }
      for (const oldFunnel of existing) {
        if (oldFunnel.active && !keepIds.has(oldFunnel.funnelId)) {
          const del = await store.deleteFunnel(args.websiteId, oldFunnel.funnelId);
          if (del.deleted) mutated = true;
        }
      }
      if (mutated) {
        const refreshed = await store.getWebsiteById(args.websiteId);
        return { revision: refreshed?.preferencesRevision ?? website.preferencesRevision };
      }
      const updated = await store.updateWebsite(args.websiteId, {});
      return { revision: updated.preferencesRevision };
    },
  });

  const createNote = mutationGeneric({
    args: {
      websiteId: v.string(),
      text: v.string(),
      timestamp: v.number(),
      idempotencyKey: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "member");
      const res = await store.upsertNoteIdempotent({
        websiteId: args.websiteId,
        authorUserId: operator.userId,
        authorName: operator.name ?? operator.email ?? null,
        source: "manual",
        timestamp: args.timestamp,
        text: args.text.trim(),
        idempotencyKey: args.idempotencyKey ?? null,
      });
      return res.note;
    },
  });

  const updateNote = mutationGeneric({
    args: {
      websiteId: v.string(),
      noteId: v.string(),
      text: v.optional(v.string()),
      timestamp: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "member");
      const updated = await store.updateNote(args.websiteId, args.noteId, {
        text: args.text?.trim(),
        timestamp: args.timestamp,
      });
      if (!updated) {
        throw createHttpError("Note not found.", 404, "not_found");
      }
      return updated;
    },
  });

  const deleteNote = mutationGeneric({
    args: {
      websiteId: v.string(),
      noteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "member");
      await store.deleteNote(args.websiteId, args.noteId);
    },
  });

  const deleteAlert = mutationGeneric({
    args: {
      websiteId: v.string(),
      alertId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "owner");
      await store.deleteAlert(args.websiteId, args.alertId);
    },
  });

  const createApiToken = mutationGeneric({
    args: {
      websiteId: v.string(),
      scope: v.union(
        v.literal("account"),
        v.literal("website"),
        v.literal("management"),
        v.literal("notes"),
        v.literal("bot"),
      ),
      name: v.optional(v.string()),
      permissions: v.optional(v.array(v.string())),
      websiteIds: v.optional(v.array(v.string())),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const isPrimaryOwner = operator.userId === website.ownerUserId;
      const tokenOwnerUserId = args.scope === "account" ? operator.userId : website.ownerUserId;

      if (args.scope === "account") {
        const existingAccount = await store.listApiTokens({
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
      } else if (args.scope === "website") {
        const existingSite = await store.listApiTokens({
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

      const permissions = validateConvexTokenPermissions(args.permissions, args.scope, true);
      let websiteIds: string[] = [website.websiteId];
      if (args.scope === "account") {
        if (args.websiteIds === undefined) {
          websiteIds = isPrimaryOwner ? [] : [website.websiteId];
        } else {
          const cleanSites = [...new Set(args.websiteIds.map((w) => w.trim()).filter(Boolean))];
          if (!isPrimaryOwner && cleanSites.length === 0) {
            throw createHttpError(
              "Delegated website owners cannot mint all-sites account tokens.",
              403,
              "forbidden",
            );
          }
          for (const wid of cleanSites) {
            await authorizeSite(store, operator, wid, "owner");
          }
          websiteIds = cleanSites;
        }
      }

      const prefix = tokenPrefixForScope(args.scope);
      const plaintext = `${prefix}${randomBase64Url(24)}`;
      const digest = await digestApiToken(plaintext);
      const record = await store.createApiToken({
        ownerUserId: tokenOwnerUserId,
        createdByUserId: operator.userId,
        scope: args.scope,
        websiteId: args.scope === "account" ? null : website.websiteId,
        websiteIds,
        permissions,
        name: args.name?.trim().slice(0, 120) || null,
        keyPrefix: prefix,
        displayKey: maskApiToken(plaintext),
        digest,
      });
      return {
        token: toApiTokenSummary(record),
        plaintext,
      };
    },
  });

  const rotateSiteApiKey = mutationGeneric({
    args: {
      websiteId: v.string(),
      tokenId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const isPrimaryOwner = operator.userId === website.ownerUserId;
      const ownedTokens = [
        ...(await store.listApiTokens({
          ownerUserId: website.ownerUserId,
          websiteId: website.websiteId,
        })),
        ...(isPrimaryOwner
          ? []
          : await store.listApiTokens({
              ownerUserId: operator.userId,
              websiteId: website.websiteId,
            })),
      ];
      const existing = ownedTokens.find(
        (t) =>
          t.id === args.tokenId &&
          t.active &&
          !t.revokedAt &&
          isDashboardTokenVisibleToWebsite(t, website.websiteId),
      );
      if (!existing) {
        throw createHttpError("API token not found.", 404, "not_found");
      }
      const prefix = tokenPrefixForScope(existing.scope);
      const plaintext = `${prefix}${randomBase64Url(24)}`;
      const digest = await digestApiToken(plaintext);
      const now = resolveNowMs(options.nowMs);
      const updated = await store.rotateApiToken(args.websiteId, args.tokenId, existing.ownerUserId, {
        keyPrefix: prefix,
        displayKey: maskApiToken(plaintext),
        digest,
        rotatedByUserId: operator.userId,
        nowMs: now,
      });
      if (!updated) {
        throw createHttpError("API token not found.", 404, "not_found");
      }
      return {
        token: toApiTokenSummary(updated),
        plaintext,
      };
    },
  });

  const updateApiTokenPermissions = mutationGeneric({
    args: {
      tokenId: v.string(),
      permissions: v.array(v.string()),
      websiteId: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      let target: ApiTokenRecord | undefined;
      if (args.websiteId) {
        const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
        const isPrimaryOwner = operator.userId === website.ownerUserId;
        const pools = [
          ...(await store.listApiTokens({ ownerUserId: operator.userId })),
          ...(isPrimaryOwner
            ? []
            : await store.listApiTokens({ ownerUserId: website.ownerUserId })),
        ];
        target = pools.find(
          (t) => t.id === args.tokenId && isDashboardTokenVisibleToWebsite(t, website.websiteId),
        );
        if (target && target.scope === "account" && target.ownerUserId !== operator.userId) {
          if (!isDashboardTokenStrictlyScopedToWebsite(target, website.websiteId)) {
            throw createHttpError("API token not found.", 404, "not_found");
          }
          throw createHttpError("Insufficient website role.", 403, "forbidden");
        }
      } else {
        const normalizedId = ctx.db.normalizeId(tableNames.apiTokens, args.tokenId);
        const doc = normalizedId ? await ctx.db.get(tableNames.apiTokens, normalizedId) : null;
        if (!doc) {
          throw createHttpError("API token not found.", 404, "not_found");
        }
        if (doc.websiteId) {
          const { website } = await authorizeSite(store, operator, doc.websiteId as string, "owner");
          const isPrimaryOwner = operator.userId === website.ownerUserId;
          const tokens = [
            ...(await store.listApiTokens({
              ownerUserId: website.ownerUserId,
              websiteId: website.websiteId,
            })),
            ...(isPrimaryOwner
              ? []
              : await store.listApiTokens({
                  ownerUserId: operator.userId,
                  websiteId: website.websiteId,
                })),
          ];
          target = tokens.find((t) => t.id === args.tokenId);
        } else {
          if (doc.ownerUserId !== operator.userId) {
            throw createHttpError("Insufficient website role.", 403, "forbidden");
          }
          const tokens = await store.listApiTokens({ ownerUserId: operator.userId });
          target = tokens.find((t) => t.id === args.tokenId);
        }
      }
      if (!target) {
        throw createHttpError("API token not found.", 404, "not_found");
      }
      const permissions = validateConvexTokenPermissions(args.permissions, target.scope, false);
      const updated = await store.updateApiTokenPermissions(
        args.tokenId,
        target.ownerUserId,
        permissions,
      );
      if (!updated) {
        throw createHttpError("API token not found.", 404, "not_found");
      }
      return toApiTokenSummary(updated);
    },
  });

  const revokeApiToken = mutationGeneric({
    args: {
      websiteId: v.string(),
      tokenId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const isPrimaryOwner = operator.userId === website.ownerUserId;
      const pools = [
        ...(await store.listApiTokens({ ownerUserId: operator.userId })),
        ...(isPrimaryOwner
          ? []
          : await store.listApiTokens({ ownerUserId: website.ownerUserId })),
      ];
      const target = pools.find(
        (t) => t.id === args.tokenId && isDashboardTokenVisibleToWebsite(t, website.websiteId),
      );
      if (!target) {
        throw createHttpError("API token not found.", 404, "not_found");
      }
      if (target.scope === "account" && target.ownerUserId !== operator.userId) {
        if (!isDashboardTokenStrictlyScopedToWebsite(target, website.websiteId)) {
          throw createHttpError("API token not found.", 404, "not_found");
        }
        throw createHttpError("Insufficient website role.", 403, "forbidden");
      }
      await store.revokeApiToken(args.tokenId, target.ownerUserId);
    },
  });

  const revokeOAuthConnection = mutationGeneric({
    args: {
      connectionId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const sessions = await store.listAuthSessionsByUserOrClient({ userId: operator.userId });
      const owned = sessions.find((s) => s.id === args.connectionId || s.consentId === args.connectionId);
      if (!owned) {
        throw createHttpError("OAuth connection not found.", 404, "not_found");
      }
      if (owned.consentId && owned.consentId === args.connectionId) {
        await store.revokeAuthSession({ consentId: args.connectionId, userId: operator.userId });
      } else {
        await store.revokeAuthSession({ sessionId: owned.id, userId: operator.userId });
      }
    },
  });

  const saveBotTrafficSettings = mutationGeneric({
    args: {
      websiteId: v.string(),
      patch: v.any(),
      expectedRevision: v.optional(v.number()),
    },
    handler: async (ctx, args): Promise<BotTrafficSettingsView> => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      if (!args.patch || typeof args.patch !== "object" || Array.isArray(args.patch)) {
        throw createHttpError("Bot settings payload must be an object.", 400, "invalid_bot_settings");
      }
      const rawPatch = args.patch as Record<string, unknown>;
      const { showBotTraffic, ...restPatch } = rawPatch;
      if (showBotTraffic !== undefined && typeof showBotTraffic !== "boolean") {
        throw createHttpError('Bot setting "showBotTraffic" must be a boolean.', 400, "invalid_bot_settings");
      }
      const merged = applyBotSettingsPatch(website.botSettingsJson, restPatch, {
        hasBotToken: Boolean(website.botTokenDigest),
      }) as BotSettingsConfig;
      const updated = await store.updateWebsite(
        args.websiteId,
        {
          botSettingsJson: JSON.stringify(merged),
          showBotTraffic: typeof showBotTraffic === "boolean" ? showBotTraffic : website.showBotTraffic,
        },
        args.expectedRevision,
      );
      return {
        ...(parseJsonObject(updated.botSettingsJson) as BotSettingsConfig),
        showBotTraffic: updated.showBotTraffic,
      };
    },
  });

  const createBotTrafficToken = mutationGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const plaintext = `dfst_b_${randomBase64Url(24)}`;
      const digest = await digestApiToken(plaintext);
      const displayToken = maskApiToken(plaintext);
      const now = resolveNowMs(options.nowMs);
      const res = await store.rotateBotTrafficToken(args.websiteId, {
        previousDigest: website.botTokenDigest ?? null,
        expectedRevision: website.botTokenRevision,
        digest,
        displayToken,
        createdAt: now,
        createdByUserId: operator.userId,
      });
      if (res.status !== "rotated") {
        throw createHttpError("Bot traffic token conflict.", 409, "conflict");
      }
      return {
        status: {
          configured: true,
          displayToken,
          createdAt: now,
          revision: res.revision,
        },
        plaintext,
      };
    },
  });

  const rotateBotTrafficToken = mutationGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const plaintext = `dfst_b_${randomBase64Url(24)}`;
      const digest = await digestApiToken(plaintext);
      const displayToken = maskApiToken(plaintext);
      const now = resolveNowMs(options.nowMs);
      const res = await store.rotateBotTrafficToken(args.websiteId, {
        previousDigest: website.botTokenDigest ?? null,
        expectedRevision: website.botTokenRevision,
        digest,
        displayToken,
        createdAt: now,
        createdByUserId: operator.userId,
      });
      if (res.status !== "rotated") {
        throw createHttpError("Bot traffic token conflict.", 409, "conflict");
      }
      return {
        status: {
          configured: true,
          displayToken,
          createdAt: now,
          revision: res.revision,
        },
        plaintext,
      };
    },
  });

  const deleteBotTrafficToken = mutationGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const row = await ctx.db
        .query(tableNames.websites)
        .withIndex("by_website_id", (q: any) => q.eq("websiteId", website.websiteId))
        .first();
      if (row) {
        await ctx.db.patch(row._id, {
          botTokenDigest: null,
          botDisplayToken: null,
          botTokenCreatedAt: null,
          botTokenRevision: website.botTokenRevision + 1,
          updatedAt: resolveNowMs(options.nowMs),
        });
      }
    },
  });

  const acceptTeamInvitation = mutationGeneric({
    args: {
      token: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const now = resolveNowMs(options.nowMs);
      const tokenHash = await sha256Hex(args.token.trim());
      const invite = await store.findWebsiteInvitationByTokenHash(tokenHash);
      if (!invite || invite.status !== "pending") {
        throw createHttpError("Invitation not found or already claimed.", 404, "invitation_not_found");
      }
      if (!invite.invitationExpiresAt || invite.invitationExpiresAt <= now) {
        throw createHttpError("Team invitation has expired.", 410, "invitation_expired");
      }
      const inviteEmail = invite.email?.trim().toLowerCase() ?? "";
      const operatorEmail = operator.email?.trim().toLowerCase() ?? "";
      if (!inviteEmail || !operatorEmail || inviteEmail !== operatorEmail) {
        throw createHttpError("Invitation belongs to a different email address.", 403, "forbidden");
      }
      const activated = await store.activateWebsiteInvitation({
        tokenHash,
        userId: operator.userId,
        nowMs: now,
      });
      if (!activated) {
        throw createHttpError("Invitation activation failed.", 409, "conflict");
      }
      if (operator.name !== undefined || operator.imageUrl !== undefined) {
        const row = await ctx.db
          .query(tableNames.websiteMembers)
          .withIndex("by_site_user", (q: any) =>
            q.eq("websiteId", activated.websiteId).eq("userId", operator.userId),
          )
          .first();
        if (row) {
          await ctx.db.patch(row._id, {
            memberName: operator.name ?? row.memberName ?? null,
            memberImageUrl: operator.imageUrl ?? row.memberImageUrl ?? null,
            updatedAt: now,
          });
        }
      }
      return {
        websiteId: activated.websiteId,
        role: activated.role as "member" | "viewer",
      };
    },
  });

  const removeTeamMember = mutationGeneric({
    args: {
      websiteId: v.string(),
      userIdOrEmail: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      const { website, role } = await authorizeSite(store, operator, args.websiteId, "viewer");
      const targetRaw = args.userIdOrEmail.trim();
      const targetLower = targetRaw.toLowerCase();
      if (!targetRaw) {
        throw createHttpError("Team member identifier is required.", 400, "missing_user_id");
      }
      const members = await store.listWebsiteMembers(args.websiteId);
      const target = members.find(
        (m) => m.userId === targetRaw || m.email.toLowerCase() === targetLower || m.id === targetRaw,
      );
      const isSelf =
        (target && target.userId === operator.userId) ||
        targetRaw === operator.userId ||
        Boolean(operator.email?.trim() && targetLower === operator.email.trim().toLowerCase());
      if (!isSelf && role !== "owner") {
        throw createHttpError("Only owners can remove other team members.", 403, "forbidden");
      }
      if (
        (target && target.userId === website.ownerUserId) ||
        targetRaw === website.ownerUserId ||
        Boolean(
          operator.userId === website.ownerUserId &&
            operator.email?.trim() &&
            targetLower === operator.email.trim().toLowerCase(),
        )
      ) {
        throw createHttpError("Cannot remove the website owner.", 400, "cannot_remove_owner");
      }
      const targetUserId = target?.userId ?? (!targetLower.includes("@") ? targetRaw : null);
      await store.removeWebsiteMember(args.websiteId, target?.userId ?? target?.email ?? targetLower);
      if (targetUserId) {
        await store.revokeWebsiteTokensForUser(args.websiteId, targetUserId);
      }
    },
  });

  const disconnectIntegration = mutationGeneric({
    args: {
      websiteId: v.string(),
      provider: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "mutation",
        convexAuth: ctx.auth,
        db: ctx.db,
      });
      const store = makeDbStore(ctx.db);
      await authorizeSite(store, operator, args.websiteId, "owner");
      await store.deleteIntegrationConnection(args.websiteId, args.provider as any);
    },
  });

  const updateWebsite = actionGeneric({
    args: {
      websiteId: v.string(),
      patch: v.optional(v.any()),
      expectedRevision: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const { patch: rawPatch, expectedRevision, ...topLevel } = args as {
        websiteId: string;
        patch?: UpdateWebsitePatch;
        expectedRevision?: number;
      };
      const patch = (rawPatch ?? topLevel) as UpdateWebsitePatch;
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const now = resolveNowMs(options.nowMs);
      let nextExpectedRevision = expectedRevision;
      if (patch.currency !== undefined) {
        const nextCurrency = requireCurrencyCode(patch.currency);
        if (nextCurrency !== website.currency) {
          const rescaled = await rescaleWebsiteCurrency(store, {
            websiteId: args.websiteId,
            nextCurrency,
            expectedRevision: nextExpectedRevision,
            fxProvider: getFxProvider(options.fxRates),
            nowMs: now,
          });
          nextExpectedRevision = rescaled.website.preferencesRevision;
        }
      }
      const allowedKeys: Array<keyof UpdateWebsitePatch> = [
        "domain",
        "name",
        "logoUrl",
        "timezone",
        "kpi",
        "kpiColorScheme",
        "revenueMetric",
        "includeRenewalRevenue",
        "isPublicDashboardEnabled",
        "publicShareSlug",
        "publicPasswordHash",
        "publicShareTokenHash",
        "isPublicDataEnabled",
        "isCookieless",
        "isAttackModeEnabled",
        "allowedHostnamesJson",
        "isAllHostnamesAllowed",
        "exclusionsJson",
        "botSettingsJson",
        "showBotTraffic",
        "reportConfigJson",
        "goalDefinitionsJson",
        "mentionKeywordsJson",
        "integrationPreferencesJson",
        "preferencesJson",
      ];
      const remainingPatch: UpdateWebsitePatch = {};
      const patchObj = patch as Record<string, unknown>;
      for (const key of allowedKeys) {
        if (patchObj[key] !== undefined) {
          (remainingPatch as Record<string, unknown>)[key] = patchObj[key];
        }
      }
      if ("publicPassword" in patchObj) {
        if (typeof patchObj.publicPassword === "string" && patchObj.publicPassword.length > 0) {
          const hasher = options.passwordHasher ?? createPbkdf2PasswordHasher();
          remainingPatch.publicPasswordHash = await hasher.hash(patchObj.publicPassword);
        } else if (patchObj.publicPassword === null) {
          remainingPatch.publicPasswordHash = null;
        }
      }
      if (remainingPatch.domain !== undefined) {
        remainingPatch.domain = normalizeDomain(remainingPatch.domain);
      }
      if (remainingPatch.timezone !== undefined && !isValidTimeZone(remainingPatch.timezone)) {
        throw createHttpError("Invalid timezone.", 400, "invalid_timezone");
      }
      if (
        remainingPatch.revenueMetric !== undefined &&
        remainingPatch.revenueMetric !== "net" &&
        remainingPatch.revenueMetric !== "gross"
      ) {
        throw createHttpError("Invalid revenueMetric.", 400, "invalid_revenue_metric");
      }
      if (Object.keys(remainingPatch).length === 0) {
        const refreshed = await store.getWebsiteById(args.websiteId);
        const site = refreshed ?? website;
        return sanitizeNoSecretsResponse(site) as WebsiteRecord;
      }
      const updated = await store.updateWebsite(args.websiteId, remainingPatch, nextExpectedRevision);
      return sanitizeNoSecretsResponse(updated) as WebsiteRecord;
    },
  });

  const deleteWebsite = actionGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, args.websiteId, "owner");
      await store.deleteWebsite(args.websiteId);
    },
  });

  const seedDemoDataset = actionGeneric({
    args: {
      websiteId: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      if (args.websiteId) {
        await authorizeSite(store, operator, args.websiteId, "owner");
      }
      const seeded = await seedSyntheticWorkspace(store, {
        websiteId: args.websiteId,
        ownerUserId: operator.userId,
        nowMs: resolveNowMs(options.nowMs),
      });
      return {
        seeded: true as const,
        events: seeded.eventCount,
        visitors: seeded.visitorCount,
      };
    },
  });

  const startImport = actionGeneric({
    args: {
      websiteId: v.string(),
      source: v.string(),
      payloadJson: v.optional(v.string()),
      csvText: v.optional(v.string()),
      zipBase64: v.optional(v.string()),
      currency: v.optional(v.string()),
      resumeRunId: v.optional(v.string()),
      dryRun: v.optional(v.boolean()),
      payload: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const extra = (args.payload ?? {}) as Record<string, any>;
      let res;
      if (args.source === "csv") {
        res = await runCsvImport(store, {
          website,
          csvText: String(args.csvText ?? args.payloadJson ?? extra.csvText ?? ""),
          currency: args.currency ?? extra.currency,
          resumeRunId: args.resumeRunId ?? extra.resumeRunId,
          dryRun: args.dryRun ?? extra.dryRun,
        });
      } else if (args.source === "plausible" || args.source === "plausible_zip") {
        let zipBytes: Uint8Array;
        if (extra.zipBytes instanceof Uint8Array) {
          zipBytes = extra.zipBytes;
        } else if (Array.isArray(extra.zipBytes)) {
          zipBytes = new Uint8Array(extra.zipBytes);
        } else {
          const b64 = String(
            args.zipBase64 ?? args.payloadJson ?? extra.zipBase64 ?? extra.payloadJson ?? "",
          ).trim();
          if (b64) {
            const binStr = atob(b64);
            zipBytes = new Uint8Array(binStr.length);
            for (let i = 0; i < binStr.length; i++) zipBytes[i] = binStr.charCodeAt(i);
          } else {
            zipBytes = new Uint8Array(0);
          }
        }
        res = await runPlausibleZipImport(store, {
          website,
          zipBytes,
          currency: args.currency ?? extra.currency,
          dryRun: args.dryRun ?? extra.dryRun,
        });
      } else if (args.source === "json") {
        res = await runJsonImport(store, {
          website,
          payloadJson: args.payloadJson ?? extra.payloadJson,
          ...(extra.payload !== undefined ? { payload: extra.payload } : {}),
          manifest: extra.manifest,
          readPage: extra.readPage,
          currency: args.currency ?? extra.currency,
          resumeRunId: args.resumeRunId ?? extra.resumeRunId,
          dryRun: args.dryRun ?? extra.dryRun,
        });
      } else {
        throw createHttpError(
          `Unsupported import source: ${args.source}`,
          400,
          "invalid_import_source",
        );
      }
      if (res.importRunId) {
        const runs = await store.listImportRuns(args.websiteId);
        const found = runs.find((r) => r.id === res.importRunId);
        if (found) return found;
      }
      return res;
    },
  });

  const deleteImportRunData = actionGeneric({
    args: {
      websiteId: v.string(),
      importRunId: v.string(),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, args.websiteId, "owner");
      return await rollbackImportRun(store, {
        websiteId: args.websiteId,
        importRunId: args.importRunId,
      });
    },
  });

  const inviteTeamMember = actionGeneric({
    args: {
      websiteId: v.string(),
      email: v.string(),
      role: v.optional(v.union(v.literal("viewer"), v.literal("member"))),
      inviteUrlBase: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const normalizedEmail = args.email.trim().toLowerCase();
      if (!normalizedEmail || !normalizedEmail.includes("@")) {
        throw createHttpError("Invalid email address.", 400, "invalid_email");
      }
      const role = args.role ?? "viewer";
      const rawToken = randomBase64Url(24);
      const invitationTokenHash = await sha256Hex(rawToken);
      const now = resolveNowMs(options.nowMs);
      const saved = await store.upsertWebsiteMember({
        websiteId: args.websiteId,
        userId: null,
        email: normalizedEmail,
        memberName: null,
        memberImageUrl: null,
        role,
        status: "pending",
        invitedByUserId: operator.userId,
        invitationTokenHash,
        invitationExpiresAt: now + 7 * 86_400_000,
      });
      const mailer = createActionMailer(ctx, options);
      if (mailer) {
        const acceptUrl = args.inviteUrlBase
          ? `${args.inviteUrlBase.replace(/\/$/, "")}?token=${encodeURIComponent(rawToken)}`
          : rawToken;
        try {
          await mailer.sendEmail({
            to: normalizedEmail,
            subject: `You were invited to ${website.name ?? website.domain}`,
            text: `You have been invited as a ${role} on ${website.name ?? website.domain}. Invitation token: ${acceptUrl}`,
            idempotencyKey: `invite:${saved.id}`,
          });
        } catch {
          throw createHttpError("Failed to deliver team invitation email.", 502, "email_delivery_failed");
        }
      }
      return {
        ...saved,
        invitationTokenHash: null,
      };
    },
  });

  const updateAccountProfile = actionGeneric({
    args: {
      name: v.optional(v.union(v.string(), v.null())),
      imageUrl: v.optional(v.union(v.string(), v.null())),
    },
    handler: async (ctx, args) => {
      const actionCtx: Extract<AuthContext, { kind: "action" }> = {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      };
      const operator = await requireOperator(authHost, actionCtx);
      const updated = authHost.updateOperatorProfile
        ? await authHost.updateOperatorProfile(actionCtx, operator.userId, {
            name: args.name,
            imageUrl: args.imageUrl,
          })
        : {
            ...operator,
            name: args.name !== undefined ? args.name : operator.name,
            imageUrl: args.imageUrl !== undefined ? args.imageUrl : operator.imageUrl,
          };
      const effectiveName = updated?.name ?? args.name;
      const effectiveImage = updated?.imageUrl ?? args.imageUrl;
      if (internalFunctions.updateMemberSnapshotsInternal) {
        await ctx.runMutation(
          internalFunctions.updateMemberSnapshotsInternal as FunctionReference<"mutation", "internal">,
          {
            userId: operator.userId,
            memberName: effectiveName,
            memberImageUrl: effectiveImage,
            noteAuthorName: effectiveName,
          },
        );
      }
      return updated ?? operator;
    },
  });

  const connectIntegration = actionGeneric({
    args: {
      websiteId: v.string(),
      provider: v.string(),
      credentials: v.any(),
      config: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, args.websiteId, "owner");
      const keyRing = resolveKeyRing(options.encryptionKeys);
      const paymentProviders = new Set([
        "stripe",
        "lemonsqueezy",
        "polar",
        "paddle",
        "square",
        "shopify",
        "woocommerce",
        "generic",
      ]);
      if (paymentProviders.has(args.provider)) {
        const rawCreds =
          args.credentials && typeof args.credentials === "object"
            ? (args.credentials as Record<string, unknown>)
            : {};
        const creds: Record<string, string> = {};
        for (const [k, val] of Object.entries(rawCreds)) {
          if (k !== "webhookSecret" && typeof val === "string") {
            creds[k] = val;
          }
        }
        if (args.provider === "paddle") {
          const adapter = getPaymentAdapter("paddle", options.payments);
          if (adapter?.validateCredentials) {
            const check = await adapter.validateCredentials(creds);
            if (!check.ok) {
              throw createHttpError(
                check.error ?? "Invalid credentials.",
                400,
                "invalid_credentials",
              );
            }
          }
        }
        const rawWebhookSecret =
          typeof rawCreds.webhookSecret === "string" && rawCreds.webhookSecret
            ? rawCreds.webhookSecret
            : typeof (args.config as Record<string, unknown> | undefined)?.webhookSecret === "string"
              ? String((args.config as Record<string, unknown>).webhookSecret)
              : "";
        const aad = integrationAad(args.websiteId, args.provider);
        const saved = await store.upsertIntegrationConnection({
          websiteId: args.websiteId,
          provider: args.provider as any,
          category: "payment",
          connected: true,
          credentialsEncryptedJson: await encryptSecretWithAad(
            JSON.stringify(creds),
            aad,
            keyRing,
          ),
          webhookSecretEncrypted: rawWebhookSecret
            ? await encryptSecretWithAad(rawWebhookSecret, aad, keyRing)
            : null,
          configJson: args.config ? JSON.stringify(args.config) : null,
        });
        return sanitizeIntegration(saved);
      }
      const connected = await connectSourceIntegration({
        store,
        websiteId: args.websiteId,
        provider: args.provider as any,
        credentials: args.credentials ?? {},
        config: args.config,
        keyRing,
      });
      return sanitizeIntegration(connected);
    },
  });

  const syncIntegration = actionGeneric({
    args: {
      websiteId: v.string(),
      provider: v.string(),
      sinceMs: v.optional(v.number()),
      from: v.optional(v.string()),
      through: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      const { website } = await authorizeSite(store, operator, args.websiteId, "owner");
      const keyRing = resolveKeyRing(options.encryptionKeys);
      const now = resolveNowMs(options.nowMs);
      const result = await syncSourceIntegration({
        store,
        website,
        provider: args.provider as any,
        keyRing,
        fxProvider: getFxProvider(options.fxRates),
        startDate: args.from ?? (typeof args.sinceMs === "number" ? formatDateInZone(args.sinceMs, website.timezone) : undefined),
        endDate: args.through,
        nowMs: now,
      });
      return {
        syncedCount: result.synced,
        status: "ok",
      };
    },
  });

  const softDeleteGoals = actionGeneric({
    args: {
      websiteId: v.string(),
      visitorId: v.optional(v.string()),
      name: v.optional(v.string()),
      startAt: v.optional(v.number()),
      endAtExclusive: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, args.websiteId, "member");
      return await store.softDeleteGoals({
        websiteId: args.websiteId,
        visitorId: args.visitorId,
        name: args.name,
        startAt: args.startAt,
        endAtExclusive: args.endAtExclusive,
        deletedAt: resolveNowMs(options.nowMs),
      });
    },
  });

  const softDeletePayments = actionGeneric({
    args: {
      websiteId: v.string(),
      paymentId: v.optional(v.string()),
      visitorId: v.optional(v.string()),
      startAt: v.optional(v.number()),
      endAtExclusive: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const operator = await requireOperator(authHost, {
        kind: "action",
        convexAuth: ctx.auth,
        runQuery: toRunQuery(ctx.runQuery),
        runMutation: toRunMutation(ctx.runMutation),
      });
      const store = makeActionStore(ctx);
      await authorizeSite(store, operator, args.websiteId, "member");
      return await store.softDeletePayments({
        websiteId: args.websiteId,
        paymentId: args.paymentId,
        visitorId: args.visitorId,
        startAt: args.startAt,
        endAtExclusive: args.endAtExclusive,
        deletedAt: resolveNowMs(options.nowMs),
      });
    },
  });

  const saveAlertInternal = internalMutationGeneric({
    args: {
      input: v.any(),
      expectedRevision: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      return await store.saveAlert(args.input, args.expectedRevision);
    },
  });

  const updateDeliveryStatusInternal = internalMutationGeneric({
    args: {
      deliveryId: v.string(),
      status: v.union(v.literal("pending"), v.literal("sent"), v.literal("failed"), v.literal("skipped")),
      patch: v.optional(v.any()),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      await store.updateDeliveryStatus(args.deliveryId, args.status, args.patch);
      return { updated: true };
    },
  });

  const recordDeliveryIdempotentInternal = internalMutationGeneric({
    args: {
      delivery: v.any(),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      return await store.recordDeliveryIdempotent(args.delivery);
    },
  });

  const upsertDailyRollupsInternal = internalMutationGeneric({
    args: {
      websiteId: v.string(),
      rows: v.array(v.any()),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      await store.upsertDailyRollups(args.websiteId, args.rows);
      return { upserted: args.rows.length };
    },
  });

  const ingestBatchInternal = internalMutationGeneric({
    args: {
      batch: v.any(),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      return await store.ingestBatch(args.batch);
    },
  });

  const deleteWebsiteChunkInternal = internalMutationGeneric({
    args: {
      websiteId: v.string(),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      return await store.deleteWebsite(args.websiteId);
    },
  });

  const updateMemberSnapshotsInternal = internalMutationGeneric({
    args: {
      userId: v.string(),
      websiteId: v.optional(v.string()),
      memberName: v.optional(v.union(v.string(), v.null())),
      memberImageUrl: v.optional(v.union(v.string(), v.null())),
      noteAuthorName: v.optional(v.union(v.string(), v.null())),
    },
    handler: async (ctx, args) => {
      const now = resolveNowMs(options.nowMs);
      let updatedMembers = 0;
      let updatedNotes = 0;
      const memberRows = await ctx.db
        .query(tableNames.websiteMembers)
        .withIndex("by_user_status", (q: any) => q.eq("userId", args.userId))
        .collect();
      for (const row of memberRows) {
        if (args.websiteId && row.websiteId !== args.websiteId) {
          continue;
        }
        const patch: Record<string, unknown> = { updatedAt: now };
        if (args.memberName !== undefined) patch.memberName = args.memberName;
        if (args.memberImageUrl !== undefined) patch.memberImageUrl = args.memberImageUrl;
        await ctx.db.patch(row._id, patch);
        updatedMembers += 1;
      }
      if (args.noteAuthorName !== undefined) {
        const ownerSites = args.websiteId
          ? []
          : await ctx.db
              .query(tableNames.websites)
              .withIndex("by_owner_domain", (q: any) => q.eq("ownerUserId", args.userId))
              .collect();
        const siteIds = Array.from(
          new Set([
            ...(args.websiteId ? [args.websiteId] : []),
            ...memberRows.map((m) => m.websiteId as string),
            ...ownerSites.map((s) => s.websiteId as string),
          ]),
        );
        for (const siteId of siteIds) {
          const notes = await ctx.db
            .query(tableNames.notes)
            .withIndex("by_site_timestamp", (q: any) => q.eq("websiteId", siteId))
            .collect();
          for (const note of notes) {
            if (note.authorUserId === args.userId) {
              await ctx.db.patch(note._id, {
                authorName: args.noteAuthorName,
                updatedAt: now,
              });
              updatedNotes += 1;
            }
          }
        }
      }
      return { updatedMembers, updatedNotes };
    },
  });

  const purgeExpiredAuthSessionsInternal = internalMutationGeneric({
    args: {
      nowMs: v.optional(v.number()),
      limit: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      const now = args.nowMs ?? resolveNowMs(options.nowMs);
      const res = await store.purgeExpiredAuthSessions(now, { limit: args.limit });
      if (options.includeAuthUsers) {
        new ConvexAuthUserStore({ db: ctx.db }, { tablePrefix: options.tablePrefix });
      }
      return res;
    },
  });

  const listWebsitesInternal = internalQueryGeneric({
    args: {},
    handler: async (ctx) => {
      const results: WebsiteRecord[] = [];
      let cursor: string | null = null;
      let isDone = false;
      while (!isDone) {
        const page = await ctx.db.query(tableNames.websites).paginate({ cursor, numItems: 200 });
        for (const row of page.page) {
          results.push(mapWebsiteDoc(row));
        }
        isDone = page.isDone;
        cursor = page.continueCursor;
      }
      return results;
    },
  });

  const listDirtyRollupDaysInternal = internalQueryGeneric({
    args: {
      websiteId: v.string(),
      beforeMs: v.optional(v.number()),
      limit: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      const website = await store.getWebsiteById(args.websiteId);
      const dateSet = new Set<string>();
      let dirtyCursor: string | null = null;
      let dirtyDone = false;
      while (!dirtyDone) {
        const dirtyPage = await ctx.db
          .query(tableNames.dailyRollups)
          .withIndex("by_site_kind_date", (q: any) =>
            q.eq("websiteId", args.websiteId).eq("kind", "dirty_day"),
          )
          .paginate({ cursor: dirtyCursor, numItems: 500 });
        for (const r of dirtyPage.page) {
          dateSet.add(r.dateKey as string);
        }
        dirtyDone = dirtyPage.isDone;
        dirtyCursor = dirtyPage.continueCursor;
      }
      if (website && typeof args.beforeMs === "number") {
        const prevWatermark = website.rollupCompactedBeforeAt ?? 0;
        if (prevWatermark < args.beforeMs) {
          let evCursor: string | null = null;
          let evDone = false;
          while (!evDone) {
            const evPage = await ctx.db
              .query(tableNames.events)
              .withIndex("by_site_occurred", (q: any) =>
                q
                  .eq("websiteId", args.websiteId)
                  .gte("occurredAt", prevWatermark)
                  .lt("occurredAt", args.beforeMs),
              )
              .paginate({ cursor: evCursor, numItems: 500 });
            for (const ev of evPage.page) {
              if (!ev.deletedAt) {
                dateSet.add(formatDateInZone(ev.occurredAt as number, website.timezone));
              }
            }
            evDone = evPage.isDone;
            evCursor = evPage.continueCursor;
          }
        }
      }
      const dates = Array.from(dateSet).sort();
      return typeof args.limit === "number" ? dates.slice(0, args.limit) : dates;
    },
  });

  const compactDirtyRollupDayInternal = internalMutationGeneric({
    args: {
      websiteId: v.string(),
      dateKey: v.string(),
      nowMs: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      const website = await store.getWebsiteById(args.websiteId);
      if (!website) {
        return { dateKey: args.dateKey, events: 0 };
      }
      const now = args.nowMs ?? resolveNowMs(options.nowMs);
      const cal = calendarRange(args.dateKey, args.dateKey, website.timezone);
      const startAt = Date.parse(cal.startAt);
      const endAtExclusive = Date.parse(cal.endAt);

      const committed: any[] = [];
      let dayEvCursor: string | null = null;
      let dayEvDone = false;
      while (!dayEvDone) {
        const page = await ctx.db
          .query(tableNames.events)
          .withIndex("by_site_occurred", (q: any) =>
            q.eq("websiteId", args.websiteId).gte("occurredAt", startAt).lt("occurredAt", endAtExclusive),
          )
          .paginate({ cursor: dayEvCursor, numItems: 500 });
        for (const ev of page.page) {
          if (!ev.deletedAt) committed.push(ev);
        }
        dayEvDone = page.isDone;
        dayEvCursor = page.continueCursor;
      }

      for (const kind of ["site_day", "crawler_day", "audience_hashes", "dirty_day"] as const) {
        while (true) {
          const staleRows = await ctx.db
            .query(tableNames.dailyRollups)
            .withIndex("by_site_kind_date", (q: any) =>
              q.eq("websiteId", args.websiteId).eq("kind", kind).eq("dateKey", args.dateKey),
            )
            .take(200);
          if (staleRows.length === 0) break;
          for (const stale of staleRows) {
            await ctx.db.delete(stale._id);
          }
        }
      }

      const siteMetrics = emptyRollupMetrics();
      const botMetrics = emptyBotMetrics();
      const allVisitors = new Set<string>();
      const customerVisitors = new Set<string>();
      const newVisitors = new Set<string>();
      const returningVisitors = new Set<string>();
      const digestByVisitor = new Map<string, Uint8Array>();
      const sessionCounts = new Map<string, number>();

      for (const ev of committed) {
        if (ev.kind === "crawler") {
          const meta = parseStringRecord(ev.metadataJson as string | undefined);
          const rawId =
            meta.crawlerId ||
            meta.agent ||
            meta.crawler ||
            (ev.name as string | undefined) ||
            "unknown";
          const rawUa = meta.userAgent || (ev.name as string | undefined) || rawId;
          const classified = classifyCrawler(rawUa) ?? classifyCrawler(rawId);
          const category = (meta.category || classified?.category || "ai_crawler") as CrawlerCategory;
          const verification = meta.verification || "unverified";
          addBotMetrics(botMetrics, category, verification);
          siteMetrics.crawlerCount += 1;
          continue;
        }
        if (ev.kind === "identify") {
          continue;
        }
        const visitorId = ev.visitorId as string;
        if (visitorId) {
          allVisitors.add(visitorId);
          if (!digestByVisitor.has(visitorId)) {
            const hex = await visitorAudienceDigestHex(args.websiteId, visitorId);
            digestByVisitor.set(visitorId, hexDigestToBytes(hex));
          }
        }
        if (ev.kind === "pageview") {
          siteMetrics.pageviews += 1;
          const sid = ev.sessionId as string;
          if (sid) sessionCounts.set(sid, (sessionCounts.get(sid) ?? 0) + 1);
        } else if (ev.kind === "capture" || ev.kind === "refund") {
          const fx = resolveEventMinorAmount(ev as any, website.currency, website.timezone);
          if (ev.kind === "capture" && ev.conversionEligible) {
            siteMetrics.payments += 1;
            if (visitorId) customerVisitors.add(visitorId);
            if (fx.mapped) {
              const amountMinor = Math.max(0, fx.amountMinor);
              siteMetrics.grossMinor += amountMinor;
              if (ev.isRenewal) {
                siteMetrics.renewalPayments += 1;
                siteMetrics.renewalMinor += amountMinor;
              }
            } else if (ev.isRenewal) {
              siteMetrics.renewalPayments += 1;
            }
          } else if (ev.kind === "refund" && fx.mapped) {
            const refundMinor = Math.abs(fx.amountMinor);
            siteMetrics.refundsMinor += refundMinor;
            if (ev.isRenewal) {
              siteMetrics.renewalRefundsMinor += refundMinor;
            }
          }
        }
      }

      const distinctVisitors = [...allVisitors];
      for (const vChunk of chunkItems(distinctVisitors, 32)) {
        const priorResults = await Promise.all(
          vChunk.map(async (visitorId) => {
            const prior = await ctx.db
              .query(tableNames.events)
              .withIndex("by_site_visitor_occurred", (q: any) =>
                q.eq("websiteId", args.websiteId).eq("visitorId", visitorId).lt("occurredAt", startAt),
              )
              .filter((q: any) =>
                q.and(
                  q.eq(q.field("deletedAt"), null),
                  q.neq(q.field("kind"), "crawler"),
                  q.neq(q.field("kind"), "identify"),
                ),
              )
              .first();
            return { visitorId, hasPrior: Boolean(prior) };
          }),
        );
        for (const { visitorId, hasPrior } of priorResults) {
          if (hasPrior) {
            returningVisitors.add(visitorId);
          } else {
            newVisitors.add(visitorId);
          }
        }
      }

      let totalSessions = 0;
      let bouncedCount = 0;
      let durationTotalMs = 0;
      let sessCursor: string | null = null;
      let sessDone = false;
      while (!sessDone) {
        const sessPage = await ctx.db
          .query(tableNames.visitorSessions)
          .withIndex("by_site_started", (q: any) =>
            q.eq("websiteId", args.websiteId).gte("startedAt", startAt).lt("startedAt", endAtExclusive),
          )
          .paginate({ cursor: sessCursor, numItems: 500 });
        for (const sess of sessPage.page) {
          totalSessions += 1;
          if (Boolean(sess.bounced)) bouncedCount += 1;
          durationTotalMs += Math.max(0, Number(sess.durationMs ?? 0));
        }
        sessDone = sessPage.isDone;
        sessCursor = sessPage.continueCursor;
      }

      siteMetrics.visitors = allVisitors.size;
      siteMetrics.newVisitors = newVisitors.size;
      siteMetrics.returningVisitors = returningVisitors.size;
      siteMetrics.customers = customerVisitors.size;
      siteMetrics.sessions = totalSessions || sessionCounts.size;
      siteMetrics.bounces = bouncedCount;
      siteMetrics.durationMsSum = durationTotalMs;

      await ctx.db.insert(tableNames.dailyRollups, {
        websiteId: args.websiteId,
        kind: "site_day",
        dateKey: args.dateKey,
        startDateKey: args.dateKey,
        endDateKey: args.dateKey,
        startAt,
        endAtExclusive,
        timezone: website.timezone,
        siteCurrency: website.currency,
        archiveCurrency: null,
        archiveMetricsJson: null,
        dimensionKey: "",
        dimensionValue: "",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify(siteMetrics),
        importRunId: null,
        updatedAt: now,
      });

      if (botMetrics.requestCount > 0) {
        await ctx.db.insert(tableNames.dailyRollups, {
          websiteId: args.websiteId,
          kind: "crawler_day",
          dateKey: args.dateKey,
          startDateKey: args.dateKey,
          endDateKey: args.dateKey,
          startAt,
          endAtExclusive,
          timezone: website.timezone,
          siteCurrency: website.currency,
          archiveCurrency: null,
          archiveMetricsJson: null,
          dimensionKey: "",
          dimensionValue: "",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify(botMetrics),
          importRunId: null,
          updatedAt: now,
        });
      }

      const audienceRows = [
        ...buildAudienceChunksForSet(
          args.websiteId,
          args.dateKey,
          startAt,
          endAtExclusive,
          website.timezone,
          website.currency,
          "all",
          allVisitors,
          digestByVisitor,
          now,
        ),
        ...buildAudienceChunksForSet(
          args.websiteId,
          args.dateKey,
          startAt,
          endAtExclusive,
          website.timezone,
          website.currency,
          "customer",
          customerVisitors,
          digestByVisitor,
          now,
        ),
        ...buildAudienceChunksForSet(
          args.websiteId,
          args.dateKey,
          startAt,
          endAtExclusive,
          website.timezone,
          website.currency,
          "new_visitor",
          newVisitors,
          digestByVisitor,
          now,
        ),
        ...buildAudienceChunksForSet(
          args.websiteId,
          args.dateKey,
          startAt,
          endAtExclusive,
          website.timezone,
          website.currency,
          "returning_visitor",
          returningVisitors,
          digestByVisitor,
          now,
        ),
      ];
      for (const chunk of audienceRows) {
        await ctx.db.insert(tableNames.dailyRollups, {
          websiteId: args.websiteId,
          kind: chunk.kind,
          dateKey: chunk.dateKey,
          startDateKey: chunk.startDateKey ?? null,
          endDateKey: chunk.endDateKey ?? null,
          startAt: chunk.startAt,
          endAtExclusive: chunk.endAtExclusive,
          timezone: chunk.timezone,
          siteCurrency: chunk.siteCurrency,
          archiveCurrency: null,
          archiveMetricsJson: null,
          dimensionKey: chunk.dimensionKey,
          dimensionValue: chunk.dimensionValue,
          shardIndex: chunk.shardIndex,
          chunkIndex: chunk.chunkIndex,
          metricsJson: chunk.metricsJson,
          blobBytes: toArrayBuffer(chunk.blobBytes) ?? undefined,
          importRunId: null,
          updatedAt: chunk.updatedAt,
        });
      }

      return { dateKey: args.dateKey, events: committed.length, chunks: audienceRows.length };
    },
  });

  const advanceRollupWatermarkInternal = internalMutationGeneric({
    args: {
      websiteId: v.string(),
      cutoffMs: v.number(),
    },
    handler: async (ctx, args) => {
      const store = makeDbStore(ctx.db);
      const website = await store.getWebsiteById(args.websiteId);
      if (!website) {
        return { advanced: false };
      }
      const remainingDirty = await ctx.db
        .query(tableNames.dailyRollups)
        .withIndex("by_site_kind_date", (q: any) => q.eq("websiteId", args.websiteId).eq("kind", "dirty_day"))
        .collect();
      let safeCutoff = args.cutoffMs;
      for (const row of remainingDirty) {
        const dayBounds = calendarRange(row.dateKey as string, row.dateKey as string, website.timezone);
        const dayStartMs = Date.parse(dayBounds.startAt);
        if (dayStartMs < safeCutoff) {
          safeCutoff = Math.min(safeCutoff, dayStartMs);
        }
      }
      const prev = website.rollupCompactedBeforeAt ?? 0;
      if (safeCutoff <= prev) {
        return { advanced: false, rollupCompactedBeforeAt: prev };
      }
      const updated = await store.updateWebsite(
        args.websiteId,
        {
          rollupCompactedBeforeAt: safeCutoff,
        },
        website.preferencesRevision,
      );
      return { advanced: true, rollupCompactedBeforeAt: updated.rollupCompactedBeforeAt };
    },
  });

  const compactDirtyRollups = internalActionGeneric({
    args: {
      websiteId: v.optional(v.string()),
      maxDirtyDays: v.optional(v.number()),
      nowMs: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const now = args.nowMs ?? resolveNowMs(options.nowMs);
      const maxDays = Math.max(1, args.maxDirtyDays ?? 14);
      const websites: WebsiteRecord[] = await ctx.runQuery(
        internalFunctions.listWebsitesInternal as FunctionReference<"query", "internal">,
        {},
      );
      const targets = args.websiteId ? websites.filter((w) => w.websiteId === args.websiteId) : websites;
      const compacted: Array<{ websiteId: string; days: number }> = [];
      for (const site of targets) {
        const todayKey = formatDateInZone(now, site.timezone);
        const todayStartMs = Date.parse(calendarRange(todayKey, todayKey, site.timezone).startAt);
        const dateSet = new Set<string>(
          await ctx.runQuery(
            internalFunctions.listDirtyRollupDaysInternal as FunctionReference<"query", "internal">,
            {
              websiteId: site.websiteId,
            },
          ),
        );
        const prevWatermark = site.rollupCompactedBeforeAt ?? 0;
        if (prevWatermark < todayStartMs) {
          let cursor: string | null = null;
          while (true) {
            const page: {
              page: Array<{ occurredAt: number; deletedAt?: number | null }>;
              isDone: boolean;
              continueCursor: string | null;
            } = await ctx.runQuery(
              internalFunctions.storeReadPage as FunctionReference<"query", "internal">,
              {
                tableName: tableNames.events,
                indexName: "by_site_occurred",
                spec: {
                  eq: [{ field: "websiteId", value: site.websiteId }],
                  gte: { field: "occurredAt", value: prevWatermark },
                  lt: { field: "occurredAt", value: todayStartMs },
                },
                cursor,
                numItems: 1000,
              },
            );
            for (const ev of page.page) {
              if (!ev.deletedAt) {
                dateSet.add(formatDateInZone(ev.occurredAt, site.timezone));
              }
            }
            if (page.isDone) break;
            cursor = page.continueCursor;
          }
        }
        const allDirtyDates = Array.from(dateSet).sort();
        const dirtyDates = allDirtyDates.slice(0, maxDays);
        for (const dateKey of dirtyDates) {
          await ctx.runMutation(
            internalFunctions.compactDirtyRollupDayInternal as FunctionReference<"mutation", "internal">,
            {
              websiteId: site.websiteId,
              dateKey,
              nowMs: now,
            },
          );
        }
        const cutoffMs =
          allDirtyDates.length > maxDays
            ? Date.parse(
                calendarRange(allDirtyDates[maxDays]!, allDirtyDates[maxDays]!, site.timezone).startAt,
              )
            : todayStartMs;
        await ctx.runMutation(
          internalFunctions.advanceRollupWatermarkInternal as FunctionReference<"mutation", "internal">,
          {
            websiteId: site.websiteId,
            cutoffMs,
          },
        );
        compacted.push({ websiteId: site.websiteId, days: dirtyDates.length });
      }
      return { compacted };
    },
  });

  const evaluateAlertsForWebsiteInternal = internalActionGeneric({
    args: {
      websiteId: v.string(),
      events: v.array(v.any()),
      nowMs: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const store = makeActionStore(ctx);
      const website = await store.getWebsiteById(args.websiteId);
      if (!website) {
        return { dispatched: 0, sent: 0, failed: 0 };
      }
      const keyRing = getEnvEncryptionKeys(options.encryptionKeys)
        ? resolveKeyRing(options.encryptionKeys)
        : undefined;
      return await evaluateAlertsForEvents({
        store,
        website,
        events: args.events,
        mailer: createActionMailer(ctx, options),
        webhookDispatcher: createActionWebhookDispatcher(ctx, options),
        keyRing,
        fxProvider: getFxProvider(options.fxRates),
        nowMs: args.nowMs ?? resolveNowMs(options.nowMs),
      });
    },
  });

  const runScheduledReports = internalActionGeneric({
    args: {
      kind: v.optional(v.union(v.literal("weekly_report"), v.literal("spike_report"), v.literal("all"))),
      websiteId: v.optional(v.string()),
      recipients: v.optional(v.array(v.string())),
      nowMs: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const now = args.nowMs ?? resolveNowMs(options.nowMs);
      const store = makeActionStore(ctx);
      const websites: WebsiteRecord[] = await ctx.runQuery(
        internalFunctions.listWebsitesInternal as FunctionReference<"query", "internal">,
        {},
      );
      const targets = args.websiteId ? websites.filter((w) => w.websiteId === args.websiteId) : websites;
      const mailer = createActionMailer(ctx, options);
      const fxProvider = getFxProvider(options.fxRates);
      const results: Array<{ websiteId: string; kind: string; recorded: boolean; status: string }> = [];
      for (const site of targets) {
        const reportConfig = parseJsonObject(site.reportConfigJson);
        const alertEmailRecipients = (await store.listAlerts(site.websiteId))
          .filter((a) => !a.archivedAt && a.enabled && a.destinationType === "email")
          .flatMap((a) => parseJsonArray<string>(a.recipientsJson, []));
        const kinds: Array<"weekly_report" | "spike_report"> =
          !args.kind || args.kind === "all" ? ["weekly_report", "spike_report"] : [args.kind];
        for (const reportKind of kinds) {
          const rawRecipients =
            reportKind === "weekly_report"
              ? reportConfig.weeklyRecipients
              : reportConfig.spikeRecipients;
          const configuredRecipients = Array.isArray(rawRecipients)
            ? rawRecipients.filter((r): r is string => typeof r === "string")
            : [];
          const recipients =
            args.recipients ??
            (configuredRecipients.length > 0 ? configuredRecipients : alertEmailRecipients);
          const outcome = await runDigestReport({
            store,
            website: site,
            kind: reportKind,
            recipients,
            mailer,
            fxProvider,
            nowMs: now,
          });
          results.push({
            websiteId: site.websiteId,
            kind: reportKind,
            recorded: outcome.recorded,
            status: outcome.status,
          });
        }
      }
      return { results };
    },
  });

  return {
    ...storeInternals,
    liveRealtime,
    listNotes,
    listAlerts,
    listDeliveries,
    listWebsites,
    getSessionStatus,
    listTeamMembers,
    listApiTokens,
    listOAuthConnections,
    listFunnels,
    listIntegrations,
    listPaymentIntegrations,
    getBotTrafficSettings,
    getBotTrafficToken,
    listImports,
    queryReportWindow,
    queryFunnel,
    queryBotTraffic,
    queryMentions,
    queryVisitors,
    queryVisitorTimelines,
    queryVisitorActivity,
    queryGoalProperties,
    getDailySummary,
    getSearchConsoleData,
    getRoasData,
    getDashboardReport,
    getPublicDashboard,
    getVisitorJourney,
    getAccountsOverview,
    listAccounts,
    getPerson360,
    lookupVisitorAccounts,
    createWebsite,
    updatePreferences,
    rotatePublicShareToken,
    saveGoalDefinitions,
    resetGoalDefinition,
    saveFunnels,
    createNote,
    updateNote,
    deleteNote,
    deleteAlert,
    createApiToken,
    rotateSiteApiKey,
    updateApiTokenPermissions,
    revokeApiToken,
    revokeOAuthConnection,
    saveBotTrafficSettings,
    createBotTrafficToken,
    rotateBotTrafficToken,
    deleteBotTrafficToken,
    acceptTeamInvitation,
    removeTeamMember,
    disconnectIntegration,
    updateWebsite,
    deleteWebsite,
    seedDemoDataset,
    startImport,
    deleteImportRunData,
    inviteTeamMember,
    updateAccountProfile,
    connectIntegration,
    syncIntegration,
    softDeleteGoals,
    softDeletePayments,
    compactDirtyRollups,
    purgeExpiredAuthSessions: purgeExpiredAuthSessionsInternal,
    purgeExpiredAuthSessionsInternal,
    runScheduledReports,
    saveAlertInternal,
    updateDeliveryStatusInternal,
    recordDeliveryIdempotentInternal,
    upsertDailyRollupsInternal,
    ingestBatchInternal,
    deleteWebsiteChunkInternal,
    updateMemberSnapshotsInternal,
    listWebsitesInternal,
    listDirtyRollupDaysInternal,
    compactDirtyRollupDayInternal,
    advanceRollupWatermarkInternal,
    evaluateAlertsForWebsiteInternal,
  };
}
