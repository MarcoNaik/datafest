import {
  internalMutationGeneric,
  internalQueryGeneric,
  type GenericActionCtx,
  type GenericDatabaseReader,
  type GenericDatabaseWriter,
  type GenericMutationCtx,
  type GenericQueryCtx,
} from "convex/server";
import { createHttpError } from "@datafest/engine";
import { v } from "convex/values";
import {
  calendarRange,
  classifyChannel,
  classifyCrawler,
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  emptyExclusions,
  evaluateFunnel,
  formatDateInZone,
  matchesWildcardPath,
  normalizeCurrencyCode,
  normalizeTokenScopes,
  reportCalendar,
  stripReservedPublicTraits,
  VisitorOwnershipConflictError,
  type AlertRecord,
  type AnalyticsStore,
  type ApiTokenRecord,
  type AuthSessionKind,
  type AuthSessionRecord,
  type AuthUserRecord,
  type AuthUserStore,
  type BotTrafficAgentRow,
  type BotTrafficMetrics,
  type BotTrafficPageRow,
  type BotTrafficWindowQuery,
  type BotTrafficWindowResult,
  type BreakdownItem,
  type CaptureAttributionSnapshot,
  type CheckoutSnapshotRecord,
  type ConsumeOAuthCodeResult,
  type CrawlerCategory,
  type CreateApiTokenInput,
  type CreateCheckoutInput,
  type CreateImportRunInput,
  type CreateWebsiteInput,
  type CurrencyDayBucket,
  type DailyRollupKind,
  type DailyRollupMetrics,
  type DailyRollupRecord,
  type DeleteGoalsFilter,
  type DeletePaymentsFilter,
  type DeliveryCounters,
  type DeliveryKind,
  type DeliveryListQuery,
  type DeliveryRecord,
  type DeliveryStatus,
  type EventContextRecord,
  type EventKind,
  type EventRecord,
  type EventSource,
  type FunnelEvaluatableEvent,
  type FunnelRecord,
  type FunnelWindowQuery,
  type FunnelWindowResult,
  type GoalPropertiesQuery,
  type GoalPropertiesWindowResult,
  type GoalPropertyRow,
  type ImportRunRecord,
  type IngestBatchInput,
  type IngestBatchResult,
  type IntegrationConnectionRecord,
  type IntegrationProviderId,
  type LinkVisitorInput,
  type MentionRecord,
  type MentionsQuery,
  type NoteListQuery,
  type NoteRecord,
  type OAuthWriteIdempotencyInput,
  type PaymentProviderId,
  type RateLimitDecision,
  type RealtimeSnapshotData,
  type ReconcileCaptureInput,
  type ReconcileCaptureResult,
  type RecordDeliveryInput,
  type ReportSeriesPoint,
  type ReportSummaryTotals,
  type ReportWindowQuery,
  type ReportWindowResult,
  type RoasDayRow,
  type RoasQuery,
  type RoasRollupResult,
  type RotateApiTokenInput,
  type SaveAlertInput,
  type SaveAuthSessionInput,
  type SaveFunnelInput,
  type SearchConsoleKeywordRow,
  type SearchConsoleQuery,
  type SearchConsoleRollupResult,
  type TokenScope,
  type UnmappedCurrencyDay,
  type UpdateImportRunPatch,
  type UpdateWebsitePatch,
  type UpsertAuthUserInput,
  type UpsertDailyRollupInput,
  type UpsertIntegrationConnectionInput,
  type UpsertNoteInput,
  type UpsertWebsiteMemberInput,
  type VisitorActivityHeatmap,
  type VisitorListQuery,
  type VisitorRecord,
  type VisitorSessionRecord,
  type VisitorSummaryRow,
  type VisitorTimelineEvent,
  type VisitorTimelineResult,
  type WebsiteMemberRecord,
  type WebsiteRecord,
  type WebsiteRole,
  type WebsiteWithRole,
} from "@datafest/core";
import {
  addBotMetrics,
  areJsonPayloadsEqual,
  buildGoalFilterMatcher,
  computeBounced,
  convertRollupMetricsCurrency,
  dateKeysBetween,
  decodeBlobDigests,
  defaultDeliveryCounters,
  emptyBotMetrics,
  emptyRollupMetrics,
  emptySummaryTotals,
  evaluateCohortVisitors,
  finalizeSummaryRates,
  foldEventContextsAtAsOf,
  parseDeliveryCounters,
  parseElapsedMs,
  parseJsonObject,
  parseRollupMetrics,
  parseStringRecord,
  randomHex,
  resolveEventMinorAmount,
  sha256Hex,
  toArrayBuffer,
  fromArrayBuffer,
  visitorAudienceDigestHex,
} from "./helpers";
import {
  resolveConvexTableNames,
  type ConvexTableNames,
  type DefineDataFestTablesOptions,
} from "./schema";

type IndexFilterSpec = {
  eq?: Array<{ field: string; value: string | number | boolean | null }>;
  gte?: { field: string; value: string | number };
  gt?: { field: string; value: string | number };
  lte?: { field: string; value: string | number };
  lt?: { field: string; value: string | number };
  order?: "asc" | "desc";
};

type PageResult<T = Record<string, unknown>> = {
  page: T[];
  isDone: boolean;
  continueCursor: string | null;
};

export type ConvexStoreInternalRefs = {
  storeReadPage: unknown;
  storeGetById: unknown;
  storeMutate: unknown;
  storeReadBatch?: unknown;
};

type BatchQueryRequest = {
  tableName: string;
  indexName: string;
  spec: IndexFilterSpec;
  maxItems?: number;
};

export type ConvexStoreContext =
  | {
      db: GenericDatabaseReader<any> | GenericDatabaseWriter<any>;
      runQuery?: GenericActionCtx<any>["runQuery"];
      runMutation?: GenericActionCtx<any>["runMutation"];
    }
  | {
      db?: undefined;
      runQuery: GenericActionCtx<any>["runQuery"];
      runMutation?: GenericActionCtx<any>["runMutation"];
    };

export type ConvexStoreOptions = DefineDataFestTablesOptions & {
  internalFunctions?: ConvexStoreInternalRefs;
};

type WriteAction =
  | { op: "createWebsite"; input: CreateWebsiteInput }
  | { op: "updateWebsite"; websiteId: string; patch: UpdateWebsitePatch; expectedRevision?: number }
  | { op: "deleteWebsiteChunk"; websiteId: string }
  | { op: "upsertWebsiteMember"; input: UpsertWebsiteMemberInput }
  | { op: "activateWebsiteInvitation"; tokenHash: string; userId: string; nowMs: number }
  | { op: "removeWebsiteMember"; websiteId: string; userIdOrEmail: string }
  | { op: "createApiToken"; input: CreateApiTokenInput }
  | {
      op: "rotateApiToken";
      websiteId: string;
      tokenId: string;
      ownerUserId: string;
      replacement: RotateApiTokenInput;
    }
  | {
      op: "rotateBotTrafficToken";
      websiteId: string;
      input: {
        previousDigest?: string | null;
        expectedRevision?: number;
        digest: string | null;
        displayToken: string | null;
        createdAt: number;
        createdByUserId: string;
      };
    }
  | { op: "updateApiTokenPermissions"; tokenId: string; ownerUserId: string; permissions: string[] }
  | { op: "revokeApiToken"; tokenId: string; ownerUserId: string }
  | { op: "revokeWebsiteTokensForUser"; websiteId: string; userId: string }
  | { op: "consumeTokenRateLimit"; tokenId: string; limitPerMinute: number; nowMs: number }
  | { op: "consumeRateLimitBucket"; bucketKey: string; limit: number; windowMs: number; nowMs: number }
  | { op: "saveAuthSession"; input: SaveAuthSessionInput }
  | { op: "consumeOAuthCode"; codeHash: string; nowMs: number }
  | {
      op: "rotateOAuthRefreshToken";
      input: {
        refreshTokenHash: string;
        newAccessTokenHash: string;
        newRefreshTokenHash: string;
        accessExpiresAt: number;
        refreshExpiresAt: number;
        nowMs: number;
      };
    }
  | {
      op: "revokeAuthSession";
      filter: {
        sessionId?: string;
        tokenHash?: string;
        userId?: string;
        clientId?: string;
        consentId?: string;
        tokenFamilyId?: string;
      };
    }
  | { op: "recordOAuthWriteIdempotency"; input: OAuthWriteIdempotencyInput }
  | { op: "purgeExpiredAuthSessions"; nowMs: number; opts?: { kinds?: AuthSessionKind[]; limit?: number } }
  | { op: "ingestBatch"; batch: IngestBatchInput }
  | {
      op: "upsertRollupsChunk";
      websiteId: string;
      rows: Array<Omit<UpsertDailyRollupInput, "blobBytes"> & { blobBytes: ArrayBuffer | null }>;
    }
  | { op: "deleteDocsByIds"; tableName: string; ids: string[] }
  | { op: "resetSiteRollupWatermark"; websiteId: string }
  | { op: "deleteEventsChunk"; websiteId: string; eventDocs: Array<{ id: string; eventKey: string }> }
  | { op: "patchEventsDeleted"; websiteId: string; eventIds: string[]; deletedAt: number; sessionIds: string[]; occurredAts: number[] }
  | { op: "linkVisitorToExternalUser"; input: LinkVisitorInput }
  | { op: "reconcileCapture"; input: ReconcileCaptureInput }
  | { op: "matchRefundsToCapture"; websiteId: string; paymentId: string; attribution: CaptureAttributionSnapshot }
  | { op: "createCheckoutSnapshot"; input: CreateCheckoutInput }
  | { op: "saveFunnel"; input: SaveFunnelInput }
  | { op: "deleteFunnel"; websiteId: string; funnelId: string }
  | { op: "upsertNoteIdempotent"; input: UpsertNoteInput }
  | { op: "updateNote"; websiteId: string; noteId: string; patch: { text?: string; timestamp?: number } }
  | { op: "deleteNote"; websiteId: string; noteId: string }
  | { op: "saveAlert"; input: SaveAlertInput; expectedRevision?: number }
  | { op: "deleteAlert"; websiteId: string; alertId: string }
  | { op: "recordDeliveryIdempotent"; input: RecordDeliveryInput }
  | { op: "updateDeliveryStatus"; deliveryId: string; status: DeliveryStatus; receipt?: { providerMessageId?: string; error?: string } }
  | { op: "upsertIntegrationConnection"; input: UpsertIntegrationConnectionInput }
  | { op: "deleteIntegrationConnection"; websiteId: string; provider: IntegrationProviderId }
  | { op: "createImportRun"; input: CreateImportRunInput }
  | { op: "updateImportRun"; importRunId: string; patch: UpdateImportRunPatch }
  | { op: "createInitialAuthUser"; input: UpsertAuthUserInput }
  | { op: "upsertAuthUser"; input: UpsertAuthUserInput }
  | { op: "updateAuthUser"; userId: string; patch: { name?: string | null; imageUrl?: string | null; passwordHash?: string } };

function chunkItems<T>(items: readonly T[], size = 32): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function createConflictError(message: string): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = 409;
  return err;
}

function buildIndexedQuery(
  db: GenericDatabaseReader<any>,
  tableName: string,
  indexName: string,
  spec: IndexFilterSpec,
) {
  const base = db.query(tableName).withIndex(indexName, (q: any) => {
    let builder = q;
    if (spec.eq) {
      for (const item of spec.eq) {
        builder = builder.eq(item.field, item.value);
      }
    }
    if (spec.gte) builder = builder.gte(spec.gte.field, spec.gte.value);
    if (spec.gt) builder = builder.gt(spec.gt.field, spec.gt.value);
    if (spec.lte) builder = builder.lte(spec.lte.field, spec.lte.value);
    if (spec.lt) builder = builder.lt(spec.lt.field, spec.lt.value);
    return builder;
  });
  return spec.order ? base.order(spec.order) : base;
}

async function readPageDirect(
  db: GenericDatabaseReader<any>,
  tableName: string,
  indexName: string,
  spec: IndexFilterSpec,
  cursor: string | null,
  numItems: number,
): Promise<PageResult<any>> {
  const result = await buildIndexedQuery(db, tableName, indexName, spec).paginate({
    cursor,
    numItems,
  });
  return {
    page: result.page,
    isDone: result.isDone,
    continueCursor: result.continueCursor ?? null,
  };
}

const DEFAULT_BREAKDOWN_DIMENSIONS = [
  "channel",
  "referrer",
  "page",
  "entryPage",
  "exitLink",
  "hostname",
  "country",
  "region",
  "city",
  "browser",
  "device",
  "os",
  "goal",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "via",
  "ref",
  "source",
  "campaign",
] as const;

function mergeSpans(
  spans: ReadonlyArray<{ startAt: number; endAtExclusive: number }>,
): Array<{ startAt: number; endAtExclusive: number }> {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort(
    (a, b) => a.startAt - b.startAt || a.endAtExclusive - b.endAtExclusive,
  );
  const merged: Array<{ startAt: number; endAtExclusive: number }> = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    if (cur.startAt <= last.endAtExclusive) {
      last.endAtExclusive = Math.max(last.endAtExclusive, cur.endAtExclusive);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

export function mapWebsiteDoc(doc: any): WebsiteRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    ownerUserId: doc.ownerUserId,
    domain: doc.domain,
    name: doc.name ?? null,
    logoUrl: doc.logoUrl ?? null,
    trackingId: doc.trackingId,
    timezone: doc.timezone,
    currency: doc.currency,
    kpi: doc.kpi ?? null,
    kpiColorScheme: doc.kpiColorScheme,
    revenueMetric: doc.revenueMetric,
    includeRenewalRevenue: doc.includeRenewalRevenue,
    isPublicDashboardEnabled: doc.isPublicDashboardEnabled,
    publicShareSlug: doc.publicShareSlug ?? null,
    publicPasswordHash: doc.publicPasswordHash ?? null,
    publicShareTokenHash: doc.publicShareTokenHash ?? null,
    isPublicDataEnabled: doc.isPublicDataEnabled,
    isCookieless: doc.isCookieless,
    isAttackModeEnabled: doc.isAttackModeEnabled,
    allowedHostnamesJson: doc.allowedHostnamesJson,
    isAllHostnamesAllowed: doc.isAllHostnamesAllowed,
    exclusionsJson: doc.exclusionsJson,
    botSettingsJson: doc.botSettingsJson,
    botTokenDigest: doc.botTokenDigest ?? null,
    botDisplayToken: doc.botDisplayToken ?? null,
    botTokenCreatedAt: doc.botTokenCreatedAt ?? null,
    botTokenRevision: doc.botTokenRevision,
    showBotTraffic: doc.showBotTraffic,
    reportConfigJson: doc.reportConfigJson,
    goalDefinitionsJson: doc.goalDefinitionsJson,
    mentionKeywordsJson: doc.mentionKeywordsJson,
    integrationPreferencesJson: doc.integrationPreferencesJson,
    deliveryCountersJson: doc.deliveryCountersJson,
    rollupCompactedBeforeAt: doc.rollupCompactedBeforeAt ?? null,
    preferencesJson: doc.preferencesJson,
    preferencesRevision: doc.preferencesRevision,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapMemberDoc(doc: any): WebsiteMemberRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    userId: doc.userId ?? null,
    email: doc.email,
    memberName: doc.memberName ?? null,
    memberImageUrl: doc.memberImageUrl ?? null,
    role: doc.role,
    status: doc.status,
    invitedByUserId: doc.invitedByUserId,
    invitationTokenHash: doc.invitationTokenHash ?? null,
    invitationExpiresAt: doc.invitationExpiresAt ?? null,
    joinedAt: doc.joinedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapApiTokenDoc(doc: any): ApiTokenRecord {
  return {
    id: String(doc._id),
    ownerUserId: doc.ownerUserId,
    createdByUserId: doc.createdByUserId,
    oauthConsentId: doc.oauthConsentId ?? null,
    scope: doc.scope,
    websiteId: doc.websiteId ?? null,
    websiteIdsJson: doc.websiteIdsJson,
    permissionsJson: doc.permissionsJson,
    name: doc.name ?? null,
    keyPrefix: doc.keyPrefix,
    displayKey: doc.displayKey,
    digest: doc.digest,
    isMobile: doc.isMobile,
    integrationProvider: doc.integrationProvider ?? null,
    active: doc.active,
    rateMinute: doc.rateMinute,
    rateCount: doc.rateCount,
    usageCount: doc.usageCount,
    lastUsedAt: doc.lastUsedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    revokedAt: doc.revokedAt ?? null,
  };
}

function mapAuthSessionDoc(doc: any): AuthSessionRecord {
  return {
    id: String(doc._id),
    userId: doc.userId ?? null,
    kind: doc.kind,
    tokenHash: doc.tokenHash,
    clientId: doc.clientId ?? null,
    clientName: doc.clientName ?? null,
    clientSecretHash: doc.clientSecretHash ?? null,
    consentId: doc.consentId ?? null,
    tokenFamilyId: doc.tokenFamilyId ?? null,
    consumedAt: doc.consumedAt ?? null,
    codeChallenge: doc.codeChallenge ?? null,
    redirectUri: doc.redirectUri ?? null,
    redirectUrisJson: doc.redirectUrisJson ?? null,
    resourceUri: doc.resourceUri ?? null,
    scopesJson: doc.scopesJson ?? null,
    websiteIdsJson: doc.websiteIdsJson ?? null,
    refreshTokenHash: doc.refreshTokenHash ?? null,
    consentExpiresAt: doc.consentExpiresAt ?? null,
    clientRegistrationExpiresAt: doc.clientRegistrationExpiresAt ?? null,
    idempotencyKey: doc.idempotencyKey ?? null,
    argsHash: doc.argsHash ?? null,
    cachedResultJson: doc.cachedResultJson ?? null,
    rateCount: doc.rateCount ?? null,
    windowStartMs: doc.windowStartMs ?? null,
    revokedAt: doc.revokedAt ?? null,
    expiresAt: doc.expiresAt,
    createdAt: doc.createdAt,
  };
}

function mapVisitorDoc(doc: any): VisitorRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    visitorId: doc.visitorId,
    profileId: doc.profileId ?? null,
    externalUserId: doc.externalUserId ?? null,
    identifiedAt: doc.identifiedAt ?? null,
    traitEmail: doc.traitEmail ?? null,
    traitName: doc.traitName ?? null,
    traitImage: doc.traitImage ?? null,
    traitsJson: doc.traitsJson ?? null,
    firstSeenAt: doc.firstSeenAt,
    lastSeenAt: doc.lastSeenAt,
    visitCount: doc.visitCount,
    lastCountry: doc.lastCountry ?? null,
    lastRegion: doc.lastRegion ?? null,
    lastCity: doc.lastCity ?? null,
    lastDevice: doc.lastDevice ?? null,
    lastBrowser: doc.lastBrowser ?? null,
    lastOs: doc.lastOs ?? null,
    lastReferrer: doc.lastReferrer ?? null,
    lastChannel: doc.lastChannel ?? null,
    lastHostname: doc.lastHostname ?? null,
    lastPath: doc.lastPath ?? null,
    adClickIdsJson: doc.adClickIdsJson ?? null,
    richContextJson: doc.richContextJson ?? null,
    importRunId: doc.importRunId ?? null,
    updatedAt: doc.updatedAt,
  };
}

function mapSessionDoc(doc: any): VisitorSessionRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    sessionId: doc.sessionId,
    visitorId: doc.visitorId,
    visitOrdinal: doc.visitOrdinal,
    startedAt: doc.startedAt,
    lastSeenAt: doc.lastSeenAt,
    durationMs: doc.durationMs,
    pageviews: doc.pageviews,
    bounced: doc.bounced,
    entryContext: doc.entryContext,
    hostname: doc.hostname,
    entryPath: doc.entryPath,
    exitPath: doc.exitPath ?? null,
    referrer: doc.referrer ?? null,
    channel: doc.channel,
    attributionJson: doc.attributionJson,
    adClickIdsJson: doc.adClickIdsJson ?? null,
    richContextJson: doc.richContextJson ?? null,
    dimensionsJson: doc.dimensionsJson,
    goalsCount: doc.goalsCount,
    importRunId: doc.importRunId ?? null,
  };
}

function mapEventDoc(doc: any): EventRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    eventKey: doc.eventKey,
    kind: doc.kind as EventKind,
    name: doc.name ?? null,
    occurredAt: doc.occurredAt,
    receivedAt: doc.receivedAt,
    visitorId: doc.visitorId ?? null,
    sessionId: doc.sessionId ?? null,
    requestedSessionId: doc.requestedSessionId ?? null,
    visitOrdinal: doc.visitOrdinal ?? null,
    entryPath: doc.entryPath ?? null,
    externalUserId: doc.externalUserId ?? null,
    hostname: doc.hostname ?? null,
    path: doc.path ?? null,
    referrer: doc.referrer ?? null,
    channel: doc.channel ?? null,
    attributionJson: doc.attributionJson ?? null,
    adClickIdsJson: doc.adClickIdsJson ?? null,
    richContextJson: doc.richContextJson ?? null,
    metadataJson: doc.metadataJson ?? null,
    dimensionsJson: doc.dimensionsJson ?? null,
    entryContext: doc.entryContext ?? null,
    contextReceivedAt: doc.contextReceivedAt ?? null,
    eligibilityReceivedAt: doc.eligibilityReceivedAt ?? null,
    source: doc.source as EventSource,
    paymentProvider: (doc.paymentProvider as PaymentProviderId) ?? null,
    paymentId: doc.paymentId ?? null,
    refundId: doc.refundId ?? null,
    checkoutId: doc.checkoutId ?? null,
    amountMinor: doc.amountMinor ?? null,
    currency: doc.currency ?? null,
    siteAmountMinor: doc.siteAmountMinor ?? null,
    siteCurrency: doc.siteCurrency ?? null,
    fxRateMicros: doc.fxRateMicros ?? null,
    fxAt: doc.fxAt ?? null,
    isRenewal: doc.isRenewal,
    isFreeTrial: doc.isFreeTrial,
    conversionEligible: doc.conversionEligible,
    incompleteReason: doc.incompleteReason ?? null,
    deletedAt: doc.deletedAt ?? null,
    importRunId: doc.importRunId ?? null,
  };
}

function mapEventContextDoc(doc: any): EventContextRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    eventKey: doc.eventKey,
    visitorId: doc.visitorId ?? null,
    sessionId: doc.sessionId ?? null,
    requestedSessionId: doc.requestedSessionId ?? null,
    visitOrdinal: doc.visitOrdinal ?? null,
    entryPath: doc.entryPath ?? null,
    externalUserId: doc.externalUserId ?? null,
    hostname: doc.hostname ?? null,
    path: doc.path ?? null,
    referrer: doc.referrer ?? null,
    channel: doc.channel ?? null,
    attributionJson: doc.attributionJson ?? null,
    dimensionsJson: doc.dimensionsJson ?? null,
    entryContext: doc.entryContext ?? null,
    conversionEligible: doc.conversionEligible ?? null,
    sequence: doc.sequence,
    sourceKind: doc.sourceKind,
    contextReceivedAt: doc.contextReceivedAt,
    appliedAt: doc.appliedAt ?? null,
    createdAt: doc.createdAt,
  };
}

function mapCheckoutDoc(doc: any): CheckoutSnapshotRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    checkoutId: doc.checkoutId,
    externalCheckoutRef: doc.externalCheckoutRef ?? null,
    externalUserId: doc.externalUserId ?? null,
    visitorId: doc.visitorId ?? null,
    sessionId: doc.sessionId ?? null,
    entryContext: doc.entryContext ?? null,
    hostname: doc.hostname ?? null,
    path: doc.path ?? null,
    referrer: doc.referrer ?? null,
    channel: doc.channel ?? null,
    attributionJson: doc.attributionJson ?? null,
    dimensionsJson: doc.dimensionsJson ?? null,
    createdAt: doc.createdAt,
    expiresAt: doc.expiresAt,
  };
}

function mapFunnelDoc(doc: any): FunnelRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    funnelId: doc.funnelId,
    name: doc.name,
    slug: doc.slug,
    stepsJson: doc.stepsJson,
    sortOrder: doc.sortOrder,
    active: doc.active,
    archivedAt: doc.archivedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapNoteDoc(doc: any): NoteRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    authorUserId: doc.authorUserId,
    authorName: doc.authorName ?? null,
    source: doc.source,
    externalId: doc.externalId ?? null,
    externalUrl: doc.externalUrl ?? null,
    timestamp: doc.timestamp,
    text: doc.text,
    idempotencyKey: doc.idempotencyKey ?? null,
    initialText: doc.initialText ?? null,
    initialTimestamp: doc.initialTimestamp ?? null,
    metadataJson: doc.metadataJson ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapAlertDoc(doc: any, nowMs?: number): AlertRecord {
  const checkNow = nowMs ?? Date.now();
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    alertId: doc.alertId,
    name: doc.name,
    trigger: doc.trigger,
    goalNamesJson: doc.goalNamesJson ?? null,
    thresholdJson: doc.thresholdJson ?? null,
    filtersJson: doc.filtersJson ?? null,
    destinationType: doc.destinationType,
    recipientsJson: doc.recipientsJson ?? null,
    webhookUrl: doc.webhookUrl ?? null,
    webhookSecretEncrypted: doc.webhookSecretEncrypted ?? null,
    subject: doc.subject ?? null,
    message: doc.message,
    enabled: doc.enabled,
    archivedAt: doc.archivedAt ?? null,
    definitionRevision: doc.definitionRevision,
    triggerCount: doc.triggerCount,
    deliveryCount: doc.deliveryCount,
    sentCount: doc.sentCount,
    failedCount: doc.failedCount,
    monthlyCount: checkNow >= doc.monthlyCountResetAt ? 0 : doc.monthlyCount,
    monthlyCountResetAt: doc.monthlyCountResetAt,
    dailyCount: checkNow >= doc.dailyCountResetAt ? 0 : doc.dailyCount,
    dailyCountResetAt: doc.dailyCountResetAt,
    enabledAt: doc.enabledAt ?? null,
    lastTriggeredAt: doc.lastTriggeredAt ?? null,
    lastError: doc.lastError ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapDeliveryDoc(doc: any): DeliveryRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    dedupKey: doc.dedupKey,
    kind: doc.kind,
    alertId: doc.alertId ?? null,
    alertName: doc.alertName ?? null,
    eventKey: doc.eventKey ?? null,
    goalName: doc.goalName ?? null,
    visitorId: doc.visitorId ?? null,
    periodKey: doc.periodKey ?? null,
    recipient: doc.recipient,
    subject: doc.subject,
    body: doc.body,
    status: doc.status,
    providerMessageId: doc.providerMessageId ?? null,
    error: doc.error ?? null,
    triggeredAt: doc.triggeredAt,
    completedAt: doc.completedAt ?? null,
  };
}

function mapIntegrationDoc(doc: any): IntegrationConnectionRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    provider: doc.provider,
    category: doc.category,
    connected: doc.connected,
    credentialsEncryptedJson: doc.credentialsEncryptedJson,
    webhookSecretEncrypted: doc.webhookSecretEncrypted ?? null,
    configJson: doc.configJson ?? null,
    currency: doc.currency ?? null,
    keyExpiresAt: doc.keyExpiresAt ?? null,
    lastSyncedAt: doc.lastSyncedAt ?? null,
    lastSyncCursor: doc.lastSyncCursor ?? null,
    lastSyncStatus: doc.lastSyncStatus ?? null,
    lastSyncError: doc.lastSyncError ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapImportRunDoc(doc: any): ImportRunRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    source: doc.source,
    status: doc.status,
    startAt: doc.startAt,
    endAtExclusive: doc.endAtExclusive,
    timezone: doc.timezone,
    manifestJson: doc.manifestJson,
    cursorJson: doc.cursorJson,
    checksumSha256: doc.checksumSha256,
    statsJson: doc.statsJson,
    startedAt: doc.startedAt,
    completedAt: doc.completedAt ?? null,
    error: doc.error ?? null,
  };
}

function mapDailyRollupDoc(doc: any): DailyRollupRecord {
  return {
    id: String(doc._id),
    websiteId: doc.websiteId,
    kind: doc.kind,
    dateKey: doc.dateKey,
    startDateKey: doc.startDateKey ?? null,
    endDateKey: doc.endDateKey ?? null,
    startAt: doc.startAt,
    endAtExclusive: doc.endAtExclusive,
    timezone: doc.timezone,
    siteCurrency: doc.siteCurrency,
    archiveCurrency: doc.archiveCurrency ?? null,
    archiveMetricsJson: doc.archiveMetricsJson ?? null,
    dimensionKey: doc.dimensionKey,
    dimensionValue: doc.dimensionValue,
    shardIndex: doc.shardIndex,
    chunkIndex: doc.chunkIndex,
    metricsJson: doc.metricsJson,
    blobBytes: fromArrayBuffer(doc.blobBytes),
    importRunId: doc.importRunId ?? null,
    updatedAt: doc.updatedAt,
  };
}

function mapAuthUserDoc(doc: any): AuthUserRecord {
  return {
    id: String(doc._id),
    email: doc.email,
    name: doc.name ?? null,
    imageUrl: doc.imageUrl ?? null,
    passwordHash: doc.passwordHash,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

async function upsertDirtyDayMarkerDb(
  db: GenericDatabaseWriter<any>,
  tables: ConvexTableNames,
  websiteDoc: any,
  occurredAt: number,
): Promise<string | null> {
  if (
    websiteDoc.rollupCompactedBeforeAt === null ||
    websiteDoc.rollupCompactedBeforeAt === undefined ||
    occurredAt >= websiteDoc.rollupCompactedBeforeAt
  ) {
    return null;
  }
  const dateKey = formatDateInZone(occurredAt, websiteDoc.timezone);
  const bounds = calendarRange(dateKey, dateKey, websiteDoc.timezone);
  const startAt = Date.parse(bounds.startAt);
  const endAtExclusive = Date.parse(bounds.endAt);
  const now = Date.now();
  const existing = await buildIndexedQuery(db, tables.dailyRollups, "by_site_rollup_key", {
    eq: [
      { field: "websiteId", value: websiteDoc.websiteId },
      { field: "kind", value: "dirty_day" },
      { field: "startAt", value: startAt },
      { field: "endAtExclusive", value: endAtExclusive },
      { field: "dimensionKey", value: "dirty_day" },
      { field: "dimensionValue", value: dateKey },
      { field: "shardIndex", value: 0 },
      { field: "chunkIndex", value: 0 },
    ],
  }).first();
  if (existing) {
    await db.patch(tables.dailyRollups, existing._id, { updatedAt: now });
  } else {
    await db.insert(tables.dailyRollups, {
      websiteId: websiteDoc.websiteId,
      kind: "dirty_day",
      dateKey,
      startDateKey: dateKey,
      endDateKey: dateKey,
      startAt,
      endAtExclusive,
      timezone: websiteDoc.timezone,
      siteCurrency: websiteDoc.currency,
      archiveCurrency: null,
      archiveMetricsJson: null,
      dimensionKey: "dirty_day",
      dimensionValue: dateKey,
      shardIndex: 0,
      chunkIndex: 0,
      metricsJson: JSON.stringify(emptyRollupMetrics()),
      blobBytes: null,
      importRunId: null,
      updatedAt: now,
    });
  }
  return dateKey;
}

async function recomputeSessionsDb(
  db: GenericDatabaseWriter<any>,
  tables: ConvexTableNames,
  websiteId: string,
  sessionIds: string[],
): Promise<void> {
  const uniqueIds = [...new Set(sessionIds.filter(Boolean))];
  for (const sessionId of uniqueIds) {
    const sessDoc = await buildIndexedQuery(db, tables.visitorSessions, "by_site_session", {
      eq: [
        { field: "websiteId", value: websiteId },
        { field: "sessionId", value: sessionId },
      ],
    }).first();
    if (!sessDoc) continue;

    const sessionEvents = await buildIndexedQuery(db, tables.events, "by_site_session_occurred", {
      eq: [
        { field: "websiteId", value: websiteId },
        { field: "sessionId", value: sessionId },
      ],
    }).collect();
    let pageviews = 0;
    let goalsCount = 0;
    let eligibleCaptures = 0;
    let minOcc: number | null = null;
    let maxOcc: number | null = null;
    let maxElapsedMs = 0;
    for (const ev of sessionEvents) {
      if (ev.deletedAt !== null && ev.deletedAt !== undefined) continue;
      if (ev.kind === "crawler" || ev.kind === "identify") continue;
      if (ev.kind === "pageview") pageviews++;
      else if (ev.kind === "goal") goalsCount++;
      else if (ev.kind === "capture" && ev.conversionEligible) eligibleCaptures++;
      if (minOcc === null || ev.occurredAt < minOcc) minOcc = ev.occurredAt;
      if (maxOcc === null || ev.occurredAt > maxOcc) maxOcc = ev.occurredAt;
      const elapsedMs = parseElapsedMs(parseJsonObject(ev.metadataJson));
      if (elapsedMs > maxElapsedMs) maxElapsedMs = elapsedMs;
    }

    const spanDur = minOcc !== null && maxOcc !== null ? Math.max(0, maxOcc - minOcc) : 0;
    const durationMs = Math.max(sessDoc.durationMs, spanDur, maxElapsedMs);
    await db.patch(tables.visitorSessions, sessDoc._id, {
      pageviews,
      goalsCount,
      bounced: computeBounced(pageviews, goalsCount, eligibleCaptures),
      durationMs,
      ...(maxOcc !== null ? { lastSeenAt: maxOcc } : {}),
    });
  }
}

async function matchRefundsToCaptureDb(
  db: GenericDatabaseWriter<any>,
  tables: ConvexTableNames,
  websiteDoc: any,
  paymentId: string,
  attribution: CaptureAttributionSnapshot & { externalUserId?: string | null },
  nowMs: number,
): Promise<number> {
  const hasSnapshotAttribution =
    attribution.visitorId != null ||
    attribution.sessionId != null ||
    attribution.externalUserId != null ||
    attribution.entryContext != null ||
    attribution.hostname != null ||
    attribution.path != null ||
    attribution.referrer != null ||
    attribution.channel != null ||
    attribution.attributionJson != null ||
    attribution.dimensionsJson != null;
  if (!hasSnapshotAttribution) return 0;

  const refunds = await buildIndexedQuery(db, tables.events, "by_site_payment", {
    eq: [
      { field: "websiteId", value: websiteDoc.websiteId },
      { field: "paymentId", value: paymentId },
    ],
  }).collect();

  let matched = 0;
  for (const refund of refunds) {
    if (refund.kind !== "refund" || refund.deletedAt !== null) continue;
    const effectiveAt = Math.max(nowMs, refund.receivedAt);
    const existingCtxs = await buildIndexedQuery(db, tables.eventContexts, "by_site_event_seq", {
      eq: [
        { field: "websiteId", value: websiteDoc.websiteId },
        { field: "eventKey", value: refund.eventKey },
      ],
    }).collect();
    let maxSeq = 0;
    for (const c of existingCtxs) {
      if (c.sequence > maxSeq) maxSeq = c.sequence;
    }
    const nextSeq = maxSeq + 1;
    if (nextSeq <= 32) {
      await db.insert(tables.eventContexts, {
        websiteId: websiteDoc.websiteId,
        eventKey: refund.eventKey,
        visitorId: attribution.visitorId ?? null,
        sessionId: attribution.sessionId ?? null,
        requestedSessionId: null,
        visitOrdinal: null,
        entryPath: null,
        externalUserId: attribution.externalUserId ?? null,
        hostname: attribution.hostname ?? null,
        path: attribution.path ?? null,
        referrer: attribution.referrer ?? null,
        channel: attribution.channel ?? null,
        attributionJson: attribution.attributionJson ?? null,
        dimensionsJson: attribution.dimensionsJson ?? null,
        entryContext: attribution.entryContext ?? null,
        conversionEligible: null,
        sequence: nextSeq,
        sourceKind: "payment_reconcile",
        contextReceivedAt: effectiveAt,
        appliedAt: effectiveAt,
        createdAt: effectiveAt,
      });
    }
    await db.patch(tables.events, refund._id, {
      ...(attribution.visitorId != null ? { visitorId: attribution.visitorId } : {}),
      ...(attribution.sessionId != null ? { sessionId: attribution.sessionId } : {}),
      ...(attribution.externalUserId != null
        ? { externalUserId: attribution.externalUserId }
        : {}),
      ...(attribution.entryContext != null ? { entryContext: attribution.entryContext } : {}),
      ...(attribution.hostname != null ? { hostname: attribution.hostname } : {}),
      ...(attribution.path != null ? { path: attribution.path } : {}),
      ...(attribution.referrer != null ? { referrer: attribution.referrer } : {}),
      ...(attribution.channel != null ? { channel: attribution.channel } : {}),
      ...(attribution.attributionJson != null
        ? { attributionJson: attribution.attributionJson }
        : {}),
      ...(attribution.dimensionsJson != null
        ? { dimensionsJson: attribution.dimensionsJson }
        : {}),
      contextReceivedAt: effectiveAt,
    });
    await upsertDirtyDayMarkerDb(db, tables, websiteDoc, refund.occurredAt);
    matched++;
  }
  return matched;
}

async function cascadeRevokeOAuthDb(
  db: GenericDatabaseWriter<any>,
  tables: ConvexTableNames,
  existing: { tokenFamilyId?: string | null; consentId?: string | null },
  nowMs: number,
): Promise<void> {
  if (existing.tokenFamilyId) {
    const famRows = await buildIndexedQuery(
      db,
      tables.authSessions,
      "by_token_family_kind",
      { eq: [{ field: "tokenFamilyId", value: existing.tokenFamilyId }] },
    ).collect();
    for (const row of famRows) {
      if (row.revokedAt == null) {
        await db.patch(tables.authSessions, row._id, { revokedAt: nowMs });
      }
    }
  }
  if (existing.consentId) {
    const consentRows = await buildIndexedQuery(
      db,
      tables.authSessions,
      "by_consent_kind",
      { eq: [{ field: "consentId", value: existing.consentId }] },
    ).collect();
    for (const row of consentRows) {
      if (row.revokedAt == null) {
        await db.patch(tables.authSessions, row._id, { revokedAt: nowMs });
      }
    }
    const tokens = await buildIndexedQuery(db, tables.apiTokens, "by_oauth_consent", {
      eq: [
        { field: "oauthConsentId", value: existing.consentId },
        { field: "active", value: true },
      ],
    }).collect();
    for (const tok of tokens) {
      await db.patch(tables.apiTokens, tok._id, {
        active: false,
        revokedAt: nowMs,
        updatedAt: nowMs,
      });
    }
  }
}

async function executeWriteActionDb(
  db: GenericDatabaseWriter<any>,
  tables: ConvexTableNames,
  action: WriteAction,
): Promise<any> {
  switch (action.op) {
    case "createWebsite": {
      const now = Date.now();
      const input = action.input;
      const websiteId = input.websiteId ?? `dfid_${randomHex(10)}`;
      const trackingId = input.trackingId ?? `df_${randomHex(8)}`;
      const timezone = input.timezone ?? DEFAULT_TIMEZONE;
      const currency = normalizeCurrencyCode(input.currency ?? DEFAULT_CURRENCY) ?? DEFAULT_CURRENCY;
      const doc = {
        websiteId,
        ownerUserId: input.ownerUserId,
        domain: input.domain.trim().toLowerCase(),
        name: input.name ?? null,
        logoUrl: input.logoUrl ?? null,
        trackingId,
        timezone,
        currency,
        kpi: input.kpi ?? null,
        kpiColorScheme: input.kpiColorScheme ?? "Ocean",
        revenueMetric: input.revenueMetric ?? "net",
        includeRenewalRevenue: input.includeRenewalRevenue ?? true,
        isPublicDashboardEnabled: false,
        publicShareSlug: null,
        publicPasswordHash: null,
        publicShareTokenHash: null,
        isPublicDataEnabled: false,
        isCookieless: input.isCookieless ?? false,
        isAttackModeEnabled: false,
        allowedHostnamesJson: JSON.stringify(input.allowedHostnames ?? []),
        isAllHostnamesAllowed: input.isAllHostnamesAllowed ?? false,
        exclusionsJson: JSON.stringify(emptyExclusions()),
        botSettingsJson: JSON.stringify({
          trackBots: true,
          trackAiAnswers: true,
          trackSearchIndex: true,
          trackTraining: true,
          trackOtherCrawlers: true,
          excludedCrawlerIds: [],
        }),
        botTokenDigest: null,
        botDisplayToken: null,
        botTokenCreatedAt: null,
        botTokenRevision: 0,
        showBotTraffic: true,
        reportConfigJson: JSON.stringify({
          weeklyEnabled: false,
          weeklyRecipients: [],
          spikeEnabled: false,
          spikeThreshold: 0,
          spikeRecipients: [],
        }),
        goalDefinitionsJson: "{}",
        mentionKeywordsJson: "[]",
        integrationPreferencesJson: "{}",
        deliveryCountersJson: JSON.stringify(defaultDeliveryCounters()),
        rollupCompactedBeforeAt: null,
        preferencesJson: "{}",
        preferencesRevision: 0,
        createdAt: now,
        updatedAt: now,
      };
      const id = await db.insert(tables.websites, doc);
      return mapWebsiteDoc({ _id: id, ...doc });
    }

    case "updateWebsite": {
      const existing = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: action.websiteId }],
      }).first();
      if (!existing) throw new Error(`Website not found: ${action.websiteId}`);
      if (
        action.expectedRevision !== undefined &&
        existing.preferencesRevision !== action.expectedRevision
      ) {
        throw createConflictError("Website preferences revision conflict.");
      }
      const now = Date.now();
      const patch = action.patch;
      const updates: Record<string, unknown> = {
        ...(patch.domain !== undefined ? { domain: patch.domain.trim().toLowerCase() } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.logoUrl !== undefined ? { logoUrl: patch.logoUrl } : {}),
        ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
        ...(patch.currency !== undefined
          ? { currency: normalizeCurrencyCode(patch.currency) ?? existing.currency }
          : {}),
        ...(patch.kpi !== undefined ? { kpi: patch.kpi } : {}),
        ...(patch.kpiColorScheme !== undefined ? { kpiColorScheme: patch.kpiColorScheme } : {}),
        ...(patch.revenueMetric !== undefined ? { revenueMetric: patch.revenueMetric } : {}),
        ...(patch.includeRenewalRevenue !== undefined
          ? { includeRenewalRevenue: patch.includeRenewalRevenue }
          : {}),
        ...(patch.isPublicDashboardEnabled !== undefined
          ? { isPublicDashboardEnabled: patch.isPublicDashboardEnabled }
          : {}),
        ...(patch.publicShareSlug !== undefined ? { publicShareSlug: patch.publicShareSlug } : {}),
        ...(patch.publicPasswordHash !== undefined
          ? { publicPasswordHash: patch.publicPasswordHash }
          : {}),
        ...(patch.publicShareTokenHash !== undefined
          ? { publicShareTokenHash: patch.publicShareTokenHash }
          : {}),
        ...(patch.isPublicDataEnabled !== undefined
          ? { isPublicDataEnabled: patch.isPublicDataEnabled }
          : {}),
        ...(patch.isCookieless !== undefined ? { isCookieless: patch.isCookieless } : {}),
        ...(patch.isAttackModeEnabled !== undefined
          ? { isAttackModeEnabled: patch.isAttackModeEnabled }
          : {}),
        ...(patch.allowedHostnamesJson !== undefined
          ? { allowedHostnamesJson: patch.allowedHostnamesJson }
          : {}),
        ...(patch.isAllHostnamesAllowed !== undefined
          ? { isAllHostnamesAllowed: patch.isAllHostnamesAllowed }
          : {}),
        ...(patch.exclusionsJson !== undefined ? { exclusionsJson: patch.exclusionsJson } : {}),
        ...(patch.botSettingsJson !== undefined ? { botSettingsJson: patch.botSettingsJson } : {}),
        ...(patch.showBotTraffic !== undefined ? { showBotTraffic: patch.showBotTraffic } : {}),
        ...(patch.reportConfigJson !== undefined
          ? { reportConfigJson: patch.reportConfigJson }
          : {}),
        ...(patch.goalDefinitionsJson !== undefined
          ? { goalDefinitionsJson: patch.goalDefinitionsJson }
          : {}),
        ...(patch.mentionKeywordsJson !== undefined
          ? { mentionKeywordsJson: patch.mentionKeywordsJson }
          : {}),
        ...(patch.integrationPreferencesJson !== undefined
          ? { integrationPreferencesJson: patch.integrationPreferencesJson }
          : {}),
        ...(patch.rollupCompactedBeforeAt !== undefined
          ? { rollupCompactedBeforeAt: patch.rollupCompactedBeforeAt }
          : {}),
        ...(patch.preferencesJson !== undefined ? { preferencesJson: patch.preferencesJson } : {}),
        preferencesRevision: existing.preferencesRevision + 1,
        updatedAt: now,
      };
      await db.patch(tables.websites, existing._id, updates);
      return mapWebsiteDoc({ ...existing, ...updates });
    }

    case "deleteWebsiteChunk": {
      const siteTables: Array<{ name: string; index: string }> = [
        { name: tables.websiteMembers, index: "by_site_email" },
        { name: tables.apiTokens, index: "by_site_scope" },
        { name: tables.eventContexts, index: "by_site_event_seq" },
        { name: tables.events, index: "by_site_occurred" },
        { name: tables.visitorSessions, index: "by_site_started" },
        { name: tables.visitors, index: "by_site_visitor" },
        { name: tables.checkouts, index: "by_site_checkout" },
        { name: tables.funnels, index: "by_site_funnel" },
        { name: tables.notes, index: "by_site_timestamp" },
        { name: tables.deliveries, index: "by_site_triggered" },
        { name: tables.alerts, index: "by_site_alert" },
        { name: tables.integrationConnections, index: "by_site_provider" },
        { name: tables.importRuns, index: "by_site_started" },
        { name: tables.dailyRollups, index: "by_site_rollup_key" },
      ];
      let remaining = 200;
      for (const tbl of siteTables) {
        if (remaining <= 0) return { done: false, deletedSite: false };
        const rows = await buildIndexedQuery(db, tbl.name, tbl.index, {
          eq: [{ field: "websiteId", value: action.websiteId }],
        }).take(remaining);
        for (const r of rows) {
          await db.delete(tbl.name, r._id);
          remaining--;
        }
        if (rows.length > 0 && remaining <= 0) {
          return { done: false, deletedSite: false };
        }
      }
      const site = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: action.websiteId }],
      }).first();
      if (!site) return { done: true, deletedSite: false };
      await db.delete(tables.websites, site._id);
      return { done: true, deletedSite: true };
    }

    case "upsertWebsiteMember": {
      const input = action.input;
      const email = input.email.trim().toLowerCase();
      const now = Date.now();
      const existing = await buildIndexedQuery(db, tables.websiteMembers, "by_site_email", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "email", value: email },
        ],
      }).first();
      if (existing) {
        const patch = {
          ...(input.userId !== undefined ? { userId: input.userId } : {}),
          ...(input.memberName !== undefined ? { memberName: input.memberName } : {}),
          ...(input.memberImageUrl !== undefined ? { memberImageUrl: input.memberImageUrl } : {}),
          role: input.role,
          status: input.status,
          invitedByUserId: input.invitedByUserId,
          ...(input.invitationTokenHash !== undefined
            ? { invitationTokenHash: input.invitationTokenHash }
            : {}),
          ...(input.invitationExpiresAt !== undefined
            ? { invitationExpiresAt: input.invitationExpiresAt }
            : {}),
          ...(input.joinedAt !== undefined ? { joinedAt: input.joinedAt } : {}),
          updatedAt: now,
        };
        await db.patch(tables.websiteMembers, existing._id, patch);
        return mapMemberDoc({ ...existing, ...patch });
      }
      const doc = {
        websiteId: input.websiteId,
        userId: input.userId ?? null,
        email,
        memberName: input.memberName ?? null,
        memberImageUrl: input.memberImageUrl ?? null,
        role: input.role,
        status: input.status,
        invitedByUserId: input.invitedByUserId,
        invitationTokenHash: input.invitationTokenHash ?? null,
        invitationExpiresAt: input.invitationExpiresAt ?? null,
        joinedAt: input.joinedAt ?? null,
        createdAt: now,
        updatedAt: now,
      };
      const id = await db.insert(tables.websiteMembers, doc);
      return mapMemberDoc({ _id: id, ...doc });
    }

    case "activateWebsiteInvitation": {
      const existing = await buildIndexedQuery(db, tables.websiteMembers, "by_invitation_token", {
        eq: [{ field: "invitationTokenHash", value: action.tokenHash }],
      }).first();
      if (!existing || existing.status !== "pending") return null;
      if (!existing.invitationExpiresAt || existing.invitationExpiresAt <= action.nowMs) {
        return null;
      }
      const patch = {
        userId: action.userId,
        status: "active",
        joinedAt: action.nowMs,
        invitationTokenHash: null,
        invitationExpiresAt: null,
        updatedAt: action.nowMs,
      };
      await db.patch(tables.websiteMembers, existing._id, patch);
      return mapMemberDoc({ ...existing, ...patch });
    }

    case "removeWebsiteMember": {
      const email = action.userIdOrEmail.trim().toLowerCase();
      const rows = await buildIndexedQuery(db, tables.websiteMembers, "by_site_email", {
        eq: [{ field: "websiteId", value: action.websiteId }],
      }).collect();
      let removed = false;
      for (const r of rows) {
        if (r.userId === action.userIdOrEmail || r.email.toLowerCase() === email) {
          await db.delete(tables.websiteMembers, r._id);
          removed = true;
        }
      }
      return { removed };
    }

    case "createApiToken": {
      const now = Date.now();
      const input = action.input;
      const doc = {
        ownerUserId: input.ownerUserId,
        createdByUserId: input.createdByUserId,
        oauthConsentId: input.oauthConsentId ?? null,
        scope: input.scope,
        websiteId: input.websiteId ?? null,
        websiteIdsJson: JSON.stringify(input.websiteIds),
        permissionsJson: JSON.stringify(normalizeTokenScopes(input.permissions)),
        name: input.name ?? null,
        keyPrefix: input.keyPrefix,
        displayKey: input.displayKey,
        digest: input.digest,
        isMobile: input.isMobile ?? false,
        integrationProvider: input.integrationProvider ?? null,
        active: true,
        rateMinute: 0,
        rateCount: 0,
        usageCount: 0,
        lastUsedAt: null,
        createdAt: now,
        updatedAt: now,
        revokedAt: null,
      };
      const id = await db.insert(tables.apiTokens, doc);
      return mapApiTokenDoc({ _id: id, ...doc });
    }

    case "rotateApiToken": {
      const nid = db.normalizeId(tables.apiTokens, action.tokenId);
      if (!nid) return null;
      const existing = await db.get(tables.apiTokens, nid);
      if (
        !existing ||
        existing.websiteId !== action.websiteId ||
        existing.ownerUserId !== action.ownerUserId ||
        !existing.active
      ) {
        return null;
      }
      const patch = {
        keyPrefix: action.replacement.keyPrefix,
        displayKey: action.replacement.displayKey,
        digest: action.replacement.digest,
        updatedAt: action.replacement.nowMs,
      };
      await db.patch(tables.apiTokens, existing._id, patch);
      return mapApiTokenDoc({ ...existing, ...patch });
    }

    case "rotateBotTrafficToken": {
      const site = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: action.websiteId }],
      }).first();
      if (!site) return { status: "conflict" };
      if (
        action.input.previousDigest !== undefined &&
        (site.botTokenDigest ?? null) !== action.input.previousDigest
      ) {
        return { status: "conflict" };
      }
      if (
        action.input.expectedRevision !== undefined &&
        site.botTokenRevision !== action.input.expectedRevision
      ) {
        return { status: "conflict" };
      }
      const nextRev = site.botTokenRevision + 1;
      await db.patch(tables.websites, site._id, {
        botTokenDigest: action.input.digest,
        botDisplayToken: action.input.displayToken,
        botTokenCreatedAt: action.input.digest === null ? null : action.input.createdAt,
        botTokenRevision: nextRev,
        updatedAt: action.input.createdAt,
      });
      return { status: "rotated", revision: nextRev };
    }

    case "updateApiTokenPermissions": {
      const nid = db.normalizeId(tables.apiTokens, action.tokenId);
      if (!nid) return null;
      const existing = await db.get(tables.apiTokens, nid);
      if (!existing || existing.ownerUserId !== action.ownerUserId || !existing.active) {
        return null;
      }
      const patch = {
        permissionsJson: JSON.stringify(normalizeTokenScopes(action.permissions)),
        updatedAt: Date.now(),
      };
      await db.patch(tables.apiTokens, existing._id, patch);
      return mapApiTokenDoc({ ...existing, ...patch });
    }

    case "revokeApiToken": {
      const nid = db.normalizeId(tables.apiTokens, action.tokenId);
      if (!nid) return { revoked: false };
      const existing = await db.get(tables.apiTokens, nid);
      if (!existing || existing.ownerUserId !== action.ownerUserId || !existing.active) {
        return { revoked: false };
      }
      const now = Date.now();
      await db.patch(tables.apiTokens, existing._id, {
        active: false,
        revokedAt: now,
        updatedAt: now,
      });
      return { revoked: true };
    }

    case "revokeWebsiteTokensForUser": {
      const rows = await buildIndexedQuery(db, tables.apiTokens, "by_site_scope", {
        eq: [{ field: "websiteId", value: action.websiteId }],
      }).collect();
      const now = Date.now();
      let revokedCount = 0;
      for (const r of rows) {
        if (r.active && (r.ownerUserId === action.userId || r.createdByUserId === action.userId)) {
          await db.patch(tables.apiTokens, r._id, {
            active: false,
            revokedAt: now,
            updatedAt: now,
          });
          revokedCount++;
        }
      }
      return { revokedCount };
    }

    case "consumeTokenRateLimit": {
      const minute = Math.floor(action.nowMs / 60_000);
      const resetAtMs = (minute + 1) * 60_000;
      const nid = db.normalizeId(tables.apiTokens, action.tokenId);
      const token = nid ? await db.get(tables.apiTokens, nid) : null;
      if (!token || !token.active) {
        return {
          allowed: false,
          limit: action.limitPerMinute,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - action.nowMs) / 1000)),
        };
      }
      const currentCount = token.rateMinute === minute ? token.rateCount : 0;
      if (currentCount >= action.limitPerMinute) {
        return {
          allowed: false,
          limit: action.limitPerMinute,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - action.nowMs) / 1000)),
        };
      }
      const nextCount = currentCount + 1;
      await db.patch(tables.apiTokens, token._id, {
        rateMinute: minute,
        rateCount: nextCount,
        usageCount: token.usageCount + 1,
        lastUsedAt: action.nowMs,
        updatedAt: action.nowMs,
      });
      return {
        allowed: true,
        limit: action.limitPerMinute,
        remaining: Math.max(0, action.limitPerMinute - nextCount),
        resetAtMs,
        retryAfterSeconds: 0,
      };
    }

    case "consumeRateLimitBucket": {
      const tokenHash = `rl:${action.bucketKey}`;
      const existing = await buildIndexedQuery(db, tables.authSessions, "by_token_hash", {
        eq: [{ field: "tokenHash", value: tokenHash }],
      }).first();

      const windowStart =
        existing &&
        existing.windowStartMs !== null &&
        existing.windowStartMs !== undefined &&
        existing.expiresAt > action.nowMs &&
        existing.windowStartMs + action.windowMs > action.nowMs
          ? existing.windowStartMs
          : action.nowMs;
      const resetAtMs = windowStart + action.windowMs;
      const currentCount =
        existing &&
        existing.windowStartMs === windowStart &&
        existing.expiresAt > action.nowMs
          ? (existing.rateCount ?? 0)
          : 0;

      if (currentCount >= action.limit) {
        return {
          allowed: false,
          limit: action.limit,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - action.nowMs) / 1000)),
        };
      }

      const nextCount = currentCount + 1;
      if (existing) {
        await db.patch(tables.authSessions, existing._id, {
          kind: "rate_limit",
          rateCount: nextCount,
          windowStartMs: windowStart,
          expiresAt: resetAtMs,
        });
      } else {
        await db.insert(tables.authSessions, {
          userId: null,
          kind: "rate_limit",
          tokenHash,
          rateCount: nextCount,
          windowStartMs: windowStart,
          expiresAt: resetAtMs,
          createdAt: action.nowMs,
        });
      }

      return {
        allowed: true,
        limit: action.limit,
        remaining: Math.max(0, action.limit - nextCount),
        resetAtMs,
        retryAfterSeconds: 0,
      };
    }

    case "saveAuthSession": {
      const input = action.input;
      const now = Date.now();
      const existing = await buildIndexedQuery(db, tables.authSessions, "by_token_hash", {
        eq: [{ field: "tokenHash", value: input.tokenHash }],
      }).first();
      const doc = {
        userId: input.userId ?? null,
        kind: input.kind,
        tokenHash: input.tokenHash,
        clientId: input.clientId ?? null,
        clientName: input.clientName ?? null,
        clientSecretHash: input.clientSecretHash ?? null,
        consentId: input.consentId ?? null,
        tokenFamilyId: input.tokenFamilyId ?? null,
        consumedAt: input.consumedAt ?? null,
        codeChallenge: input.codeChallenge ?? null,
        redirectUri: input.redirectUri ?? null,
        redirectUrisJson: input.redirectUrisJson ?? null,
        resourceUri: input.resourceUri ?? null,
        scopesJson: input.scopesJson ?? null,
        websiteIdsJson: input.websiteIdsJson ?? null,
        refreshTokenHash: input.refreshTokenHash ?? null,
        consentExpiresAt: input.consentExpiresAt ?? null,
        clientRegistrationExpiresAt: input.clientRegistrationExpiresAt ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        argsHash: input.argsHash ?? null,
        cachedResultJson: input.cachedResultJson ?? null,
        rateCount: input.rateCount ?? null,
        windowStartMs: input.windowStartMs ?? null,
        revokedAt: null,
        expiresAt: input.expiresAt,
      };
      if (existing) {
        await db.patch(tables.authSessions, existing._id, doc);
        return mapAuthSessionDoc({ ...existing, ...doc });
      }
      const id = await db.insert(tables.authSessions, { ...doc, createdAt: now });
      return mapAuthSessionDoc({ _id: id, ...doc, createdAt: now });
    }

    case "consumeOAuthCode": {
      const existing = await buildIndexedQuery(db, tables.authSessions, "by_token_hash", {
        eq: [{ field: "tokenHash", value: action.codeHash }],
      }).first();
      if (!existing || existing.kind !== "oauth_code") return { status: "missing" };
      if (existing.consumedAt != null || existing.revokedAt != null) {
        await cascadeRevokeOAuthDb(db, tables, existing, action.nowMs);
        return {
          status: "consumed_reuse",
          session: mapAuthSessionDoc(existing),
          consentId: existing.consentId ?? null,
          tokenFamilyId: existing.tokenFamilyId ?? null,
        };
      }
      if (existing.expiresAt <= action.nowMs) {
        return {
          status: "expired",
          session: mapAuthSessionDoc(existing),
          consentId: existing.consentId ?? null,
          tokenFamilyId: existing.tokenFamilyId ?? null,
        };
      }
      await db.patch(tables.authSessions, existing._id, { consumedAt: action.nowMs });
      return {
        status: "ok",
        session: mapAuthSessionDoc({ ...existing, consumedAt: action.nowMs }),
        consentId: existing.consentId ?? null,
        tokenFamilyId: existing.tokenFamilyId ?? null,
      };
    }

    case "rotateOAuthRefreshToken": {
      const input = action.input;
      const existing = await buildIndexedQuery(db, tables.authSessions, "by_token_hash", {
        eq: [{ field: "tokenHash", value: input.refreshTokenHash }],
      }).first();
      if (!existing || existing.kind !== "oauth_refresh") return { status: "missing" };

      if (existing.consumedAt != null || existing.revokedAt != null) {
        await cascadeRevokeOAuthDb(db, tables, existing, input.nowMs);
        return { status: "reused_revoked" };
      }

      if (
        existing.expiresAt <= input.nowMs ||
        (existing.consentExpiresAt != null && existing.consentExpiresAt <= input.nowMs)
      ) {
        return { status: "expired" };
      }
      await db.patch(tables.authSessions, existing._id, { consumedAt: input.nowMs });

      const accessDoc = {
        userId: existing.userId ?? null,
        kind: "oauth_token",
        tokenHash: input.newAccessTokenHash,
        clientId: existing.clientId ?? null,
        clientName: existing.clientName ?? null,
        consentId: existing.consentId ?? null,
        tokenFamilyId: existing.tokenFamilyId ?? null,
        resourceUri: existing.resourceUri ?? null,
        scopesJson: existing.scopesJson ?? null,
        websiteIdsJson: existing.websiteIdsJson ?? null,
        consentExpiresAt: existing.consentExpiresAt ?? null,
        revokedAt: null,
        expiresAt: input.accessExpiresAt,
        createdAt: input.nowMs,
      };
      const refreshDoc = {
        ...accessDoc,
        kind: "oauth_refresh",
        tokenHash: input.newRefreshTokenHash,
        expiresAt: input.refreshExpiresAt,
      };
      const accessId = await db.insert(tables.authSessions, accessDoc);
      const refreshId = await db.insert(tables.authSessions, refreshDoc);
      return {
        status: "ok",
        accessSession: mapAuthSessionDoc({ _id: accessId, ...accessDoc }),
        refreshSession: mapAuthSessionDoc({ _id: refreshId, ...refreshDoc }),
      };
    }

    case "revokeAuthSession": {
      const f = action.filter;
      const now = Date.now();
      let candidates: any[] = [];
      if (f.sessionId) {
        const nid = db.normalizeId(tables.authSessions, f.sessionId);
        const doc = nid ? await db.get(tables.authSessions, nid) : null;
        if (doc) candidates = [doc];
      } else if (f.tokenHash) {
        const doc = await buildIndexedQuery(db, tables.authSessions, "by_token_hash", {
          eq: [{ field: "tokenHash", value: f.tokenHash }],
        }).first();
        if (doc) candidates = [doc];
      } else if (f.tokenFamilyId) {
        candidates = await buildIndexedQuery(db, tables.authSessions, "by_token_family_kind", {
          eq: [{ field: "tokenFamilyId", value: f.tokenFamilyId }],
        }).collect();
      } else if (f.consentId) {
        candidates = await buildIndexedQuery(db, tables.authSessions, "by_consent_kind", {
          eq: [{ field: "consentId", value: f.consentId }],
        }).collect();
      } else if (f.clientId) {
        candidates = await buildIndexedQuery(db, tables.authSessions, "by_client_kind", {
          eq: [{ field: "clientId", value: f.clientId }],
        }).collect();
      } else if (f.userId) {
        candidates = await buildIndexedQuery(db, tables.authSessions, "by_user_kind", {
          eq: [{ field: "userId", value: f.userId }],
        }).collect();
      }

      let revokedCount = 0;
      for (const row of candidates) {
        if (row.revokedAt != null) continue;
        if (f.userId && row.userId !== f.userId) continue;
        if (f.clientId && row.clientId !== f.clientId) continue;
        if (f.consentId && row.consentId !== f.consentId) continue;
        if (f.tokenFamilyId && row.tokenFamilyId !== f.tokenFamilyId) continue;
        await db.patch(tables.authSessions, row._id, { revokedAt: now });
        revokedCount++;
      }

      if (f.consentId) {
        const tokens = await buildIndexedQuery(db, tables.apiTokens, "by_oauth_consent", {
          eq: [
            { field: "oauthConsentId", value: f.consentId },
            { field: "active", value: true },
          ],
        }).collect();
        for (const tok of tokens) {
          await db.patch(tables.apiTokens, tok._id, {
            active: false,
            revokedAt: now,
            updatedAt: now,
          });
        }
      }

      return { revokedCount };
    }

    case "recordOAuthWriteIdempotency": {
      const input = action.input;
      const rows = await buildIndexedQuery(
        db,
        tables.authSessions,
        "by_user_client_consent_idem",
        {
          eq: [
            { field: "userId", value: input.userId },
            { field: "clientId", value: input.clientId },
            { field: "consentId", value: input.consentId },
            { field: "idempotencyKey", value: input.idempotencyKey },
          ],
        },
      ).collect();
      const existing = rows.find((r: any) => r.kind === "oauth_write_idempotency");
      if (existing && existing.expiresAt > input.nowMs) {
        if (existing.argsHash === input.argsHash) {
          return {
            status: "replay",
            cachedResultJson: existing.cachedResultJson ?? undefined,
          };
        }
        return { status: "conflict" };
      }
      const tokenHash = `idem:${await sha256Hex(
        `${input.userId}:${input.clientId}:${input.consentId}:${input.idempotencyKey}`,
      )}`;
      if (existing) {
        await db.patch(tables.authSessions, existing._id, {
          tokenHash,
          argsHash: input.argsHash,
          cachedResultJson: input.cachedResultJson,
          expiresAt: input.expiresAt,
          createdAt: input.nowMs,
        });
        return { status: "recorded" };
      }
      await db.insert(tables.authSessions, {
        userId: input.userId,
        kind: "oauth_write_idempotency",
        tokenHash,
        clientId: input.clientId,
        consentId: input.consentId,
        idempotencyKey: input.idempotencyKey,
        argsHash: input.argsHash,
        cachedResultJson: input.cachedResultJson,
        expiresAt: input.expiresAt,
        createdAt: input.nowMs,
      });
      return { status: "recorded" };
    }

    case "purgeExpiredAuthSessions": {
      const limit = Math.max(1, Math.min(action.opts?.limit ?? 250, 1000));
      const rows = await buildIndexedQuery(db, tables.authSessions, "by_expires", {
        lte: { field: "expiresAt", value: action.nowMs },
      }).take(limit * 2);
      let deletedCount = 0;
      for (const r of rows) {
        if (deletedCount >= limit) break;
        if (action.opts?.kinds && action.opts.kinds.length > 0 && !action.opts.kinds.includes(r.kind)) {
          continue;
        }
        await db.delete(tables.authSessions, r._id);
        deletedCount++;
      }
      return { deletedCount };
    }

    case "ingestBatch": {
      const batch = action.batch;
      if (batch.events.length === 0) {
        return { accepted: 0, duplicates: 0, tombstonedSkipped: 0, dirtyDateKeys: [] };
      }
      const website = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: batch.websiteId }],
      }).first();
      if (!website) throw new Error(`Website not found: ${batch.websiteId}`);

      let accepted = 0;
      let duplicates = 0;
      let tombstonedSkipped = 0;
      let hasLimitedEventsInSite: boolean | null = null;
      const dirtyDateKeys = new Set<string>();
      const seenInBatch = new Set<string>();

      for (const ev of batch.events) {
        const existing = await buildIndexedQuery(db, tables.events, "by_site_key", {
          eq: [
            { field: "websiteId", value: batch.websiteId },
            { field: "eventKey", value: ev.eventKey },
          ],
        }).first();
        if (existing) {
          if (existing.deletedAt !== null && existing.deletedAt !== undefined) {
            tombstonedSkipped++;
          } else {
            duplicates++;
          }
          continue;
        }
        if (seenInBatch.has(ev.eventKey)) {
          duplicates++;
          continue;
        }
        seenInBatch.add(ev.eventKey);

        const attrObj = parseStringRecord(ev.attributionJson);
        const dimObj = parseStringRecord(ev.dimensionsJson);
        const metaObj = parseStringRecord(ev.metadataJson);
        const resolvedChannel =
          ev.channel ??
          classifyChannel({
            utm_medium: attrObj.utm_medium,
            utm_source: attrObj.utm_source,
            referrer: ev.referrer,
            hostname: ev.hostname,
          });

        let resolvedSessionId = ev.sessionId ?? null;
        let resolvedVisitOrdinal = ev.visitOrdinal ?? null;
        let resolvedEntryPath = ev.entryPath ?? null;
        const resolvedEntryContext = ev.entryContext ?? "complete";
        const resolvedConversionEligible =
          ev.conversionEligible ?? (ev.kind === "capture" ? true : false);

        if (ev.kind !== "crawler" && ev.kind !== "identify" && ev.visitorId) {
          const existingVisitor = await buildIndexedQuery(db, tables.visitors, "by_site_visitor", {
            eq: [
              { field: "websiteId", value: batch.websiteId },
              { field: "visitorId", value: ev.visitorId },
            ],
          }).first();

          let sessionDoc: any = null;
          if (resolvedSessionId) {
            sessionDoc = await buildIndexedQuery(db, tables.visitorSessions, "by_site_session", {
              eq: [
                { field: "websiteId", value: batch.websiteId },
                { field: "sessionId", value: resolvedSessionId },
              ],
            }).first();
          } else {
            const recentSessions = await buildIndexedQuery(
              db,
              tables.visitorSessions,
              "by_site_visitor_start",
              {
                eq: [
                  { field: "websiteId", value: batch.websiteId },
                  { field: "visitorId", value: ev.visitorId },
                ],
                lte: { field: "startedAt", value: ev.occurredAt },
                order: "desc",
              },
            ).take(1);
            const candidate = recentSessions[0];
            if (candidate && candidate.lastSeenAt + 30 * 60_000 >= ev.occurredAt) {
              sessionDoc = candidate;
              resolvedSessionId = candidate.sessionId;
            } else if (ev.kind === "pageview") {
              resolvedSessionId = crypto.randomUUID();
            }
          }

          let createdNewSession = false;
          if (resolvedSessionId) {
            const elapsedMs = parseElapsedMs(parseJsonObject(ev.metadataJson));
            if (!sessionDoc) {
              createdNewSession = true;
              const visitOrdinal =
                ev.visitOrdinal ?? (existingVisitor ? existingVisitor.visitCount + 1 : 1);
              const entryPath = ev.entryPath ?? ev.path ?? "/";
              const isPv = ev.kind === "pageview" ? 1 : 0;
              const isGoal = ev.kind === "goal" ? 1 : 0;
              const eligibleCap = ev.kind === "capture" && resolvedConversionEligible ? 1 : 0;
              await db.insert(tables.visitorSessions, {
                websiteId: batch.websiteId,
                sessionId: resolvedSessionId,
                visitorId: ev.visitorId,
                visitOrdinal,
                startedAt: ev.occurredAt,
                lastSeenAt: ev.occurredAt,
                durationMs: elapsedMs,
                pageviews: isPv,
                bounced: computeBounced(isPv, isGoal, eligibleCap),
                entryContext: resolvedEntryContext,
                hostname: ev.hostname ?? website.domain,
                entryPath,
                exitPath: ev.path ?? null,
                referrer: ev.referrer ?? null,
                channel: resolvedChannel,
                attributionJson: ev.attributionJson ?? "{}",
                adClickIdsJson: ev.adClickIdsJson ?? null,
                richContextJson: ev.richContextJson ?? null,
                dimensionsJson: ev.dimensionsJson ?? "{}",
                goalsCount: isGoal,
                importRunId: ev.importRunId ?? null,
              });
              resolvedVisitOrdinal = visitOrdinal;
              resolvedEntryPath = entryPath;
            } else {
              const nextStartedAt = Math.min(sessionDoc.startedAt, ev.occurredAt);
              const nextLastSeenAt = Math.max(sessionDoc.lastSeenAt, ev.occurredAt);
              const nextDuration = Math.max(
                sessionDoc.durationMs,
                Math.max(0, nextLastSeenAt - nextStartedAt),
                elapsedMs,
              );
              const nextPageviews = sessionDoc.pageviews + (ev.kind === "pageview" ? 1 : 0);
              const nextGoals = sessionDoc.goalsCount + (ev.kind === "goal" ? 1 : 0);
              const eligibleCap = ev.kind === "capture" && resolvedConversionEligible ? 1 : 0;
              const nextBounced =
                sessionDoc.bounced && computeBounced(nextPageviews, nextGoals, eligibleCap);
              const shouldUpgradeContext =
                sessionDoc.entryContext === "limited" && resolvedEntryContext === "complete";

              await db.patch(tables.visitorSessions, sessionDoc._id, {
                startedAt: nextStartedAt,
                lastSeenAt: nextLastSeenAt,
                durationMs: nextDuration,
                pageviews: nextPageviews,
                goalsCount: nextGoals,
                bounced: nextBounced,
                ...(shouldUpgradeContext
                  ? {
                      entryContext: "complete",
                      hostname: ev.hostname ?? sessionDoc.hostname,
                      entryPath: ev.entryPath ?? ev.path ?? sessionDoc.entryPath,
                      referrer: ev.referrer ?? sessionDoc.referrer,
                      channel: resolvedChannel ?? sessionDoc.channel,
                      ...(ev.attributionJson ? { attributionJson: ev.attributionJson } : {}),
                      ...(ev.dimensionsJson ? { dimensionsJson: ev.dimensionsJson } : {}),
                    }
                  : {}),
                ...(ev.occurredAt >= sessionDoc.lastSeenAt && ev.path ? { exitPath: ev.path } : {}),
              });
              resolvedVisitOrdinal = ev.visitOrdinal ?? sessionDoc.visitOrdinal;
              resolvedEntryPath = shouldUpgradeContext
                ? (ev.entryPath ?? ev.path ?? sessionDoc.entryPath)
                : (ev.entryPath ?? sessionDoc.entryPath);
            }
          }

          if (!existingVisitor) {
            await db.insert(tables.visitors, {
              websiteId: batch.websiteId,
              visitorId: ev.visitorId,
              profileId: null,
              externalUserId: ev.externalUserId ?? null,
              identifiedAt: null,
              traitEmail: null,
              traitName: null,
              traitImage: null,
              traitsJson: null,
              firstSeenAt: ev.occurredAt,
              lastSeenAt: ev.occurredAt,
              visitCount: createdNewSession ? 1 : (resolvedVisitOrdinal ?? 0),
              lastCountry: dimObj.country ?? null,
              lastRegion: dimObj.region ?? null,
              lastCity: dimObj.city ?? null,
              lastDevice: dimObj.device ?? null,
              lastBrowser: dimObj.browser ?? null,
              lastOs: dimObj.os ?? null,
              lastReferrer: ev.referrer ?? null,
              lastChannel: resolvedChannel,
              lastHostname: ev.hostname ?? null,
              lastPath: ev.path ?? null,
              adClickIdsJson: ev.adClickIdsJson ?? null,
              richContextJson: ev.richContextJson ?? null,
              importRunId: ev.importRunId ?? null,
              updatedAt: ev.receivedAt,
            });
          } else {
            const isLatest = ev.occurredAt >= existingVisitor.lastSeenAt;
            const nextVisitCount = createdNewSession
              ? Math.max(existingVisitor.visitCount + 1, resolvedVisitOrdinal ?? 0)
              : Math.max(existingVisitor.visitCount, resolvedVisitOrdinal ?? 0);
            await db.patch(tables.visitors, existingVisitor._id, {
              firstSeenAt: Math.min(existingVisitor.firstSeenAt, ev.occurredAt),
              lastSeenAt: Math.max(existingVisitor.lastSeenAt, ev.occurredAt),
              visitCount: nextVisitCount,
              ...(isLatest && dimObj.country ? { lastCountry: dimObj.country } : {}),
              ...(isLatest && dimObj.region ? { lastRegion: dimObj.region } : {}),
              ...(isLatest && dimObj.city ? { lastCity: dimObj.city } : {}),
              ...(isLatest && dimObj.device ? { lastDevice: dimObj.device } : {}),
              ...(isLatest && dimObj.browser ? { lastBrowser: dimObj.browser } : {}),
              ...(isLatest && dimObj.os ? { lastOs: dimObj.os } : {}),
              ...(isLatest && ev.referrer !== undefined ? { lastReferrer: ev.referrer } : {}),
              ...(isLatest ? { lastChannel: resolvedChannel } : {}),
              ...(isLatest && ev.hostname !== undefined ? { lastHostname: ev.hostname } : {}),
              ...(isLatest && ev.path !== undefined ? { lastPath: ev.path } : {}),
              ...(isLatest && ev.adClickIdsJson ? { adClickIdsJson: ev.adClickIdsJson } : {}),
              ...(isLatest && ev.richContextJson ? { richContextJson: ev.richContextJson } : {}),
              updatedAt: ev.receivedAt,
            });
          }
        } else if (ev.kind === "identify" && ev.visitorId && ev.externalUserId) {
          const existingVisitor = await buildIndexedQuery(db, tables.visitors, "by_site_visitor", {
            eq: [
              { field: "websiteId", value: batch.websiteId },
              { field: "visitorId", value: ev.visitorId },
            ],
          }).first();
          const profileId = metaObj.profileId ?? null;
          const cleanedBatchTraits = stripReservedPublicTraits(metaObj);
          const cleanedBatchTraitsJson =
            Object.keys(cleanedBatchTraits).length > 0 ? JSON.stringify(cleanedBatchTraits) : null;
          if (!existingVisitor) {
            await db.insert(tables.visitors, {
              websiteId: batch.websiteId,
              visitorId: ev.visitorId,
              profileId,
              externalUserId: ev.externalUserId,
              identifiedAt: ev.receivedAt,
              traitEmail: metaObj.email ?? null,
              traitName: metaObj.name ?? null,
              traitImage: metaObj.image ?? null,
              traitsJson: cleanedBatchTraitsJson,
              firstSeenAt: ev.occurredAt,
              lastSeenAt: ev.occurredAt,
              visitCount: 0,
              importRunId: ev.importRunId ?? null,
              updatedAt: ev.receivedAt,
            });
          } else {
            const mergedTraits = {
              ...stripReservedPublicTraits(parseStringRecord(existingVisitor.traitsJson)),
              ...cleanedBatchTraits,
            };
            await db.patch(tables.visitors, existingVisitor._id, {
              externalUserId: ev.externalUserId,
              identifiedAt: existingVisitor.identifiedAt ?? ev.receivedAt,
              ...(profileId ? { profileId } : {}),
              ...(metaObj.email ? { traitEmail: metaObj.email } : {}),
              ...(metaObj.name ? { traitName: metaObj.name } : {}),
              ...(metaObj.image ? { traitImage: metaObj.image } : {}),
              ...(Object.keys(mergedTraits).length > 0
                ? { traitsJson: JSON.stringify(mergedTraits) }
                : {}),
              updatedAt: ev.receivedAt,
            });
          }
        }

        await db.insert(tables.events, {
          websiteId: batch.websiteId,
          eventKey: ev.eventKey,
          kind: ev.kind,
          name: ev.name ?? null,
          occurredAt: ev.occurredAt,
          receivedAt: ev.receivedAt,
          visitorId: ev.visitorId ?? null,
          sessionId: resolvedSessionId,
          requestedSessionId: ev.requestedSessionId ?? ev.sessionId ?? null,
          visitOrdinal: resolvedVisitOrdinal,
          entryPath: resolvedEntryPath,
          externalUserId: ev.externalUserId ?? null,
          hostname: ev.hostname ?? null,
          path: ev.path ?? null,
          referrer: ev.referrer ?? null,
          channel:
            ev.kind === "crawler" || ev.kind === "identify" ? (ev.channel ?? null) : resolvedChannel,
          attributionJson: ev.attributionJson ?? null,
          adClickIdsJson: ev.adClickIdsJson ?? null,
          richContextJson: ev.richContextJson ?? null,
          metadataJson: ev.metadataJson ?? null,
          dimensionsJson: ev.dimensionsJson ?? null,
          entryContext:
            ev.entryContext ??
            (ev.kind === "crawler" || ev.kind === "identify" ? null : resolvedEntryContext),
          contextReceivedAt: ev.receivedAt,
          eligibilityReceivedAt:
            ev.kind === "capture" && resolvedConversionEligible ? ev.receivedAt : null,
          source: ev.source,
          paymentProvider: ev.paymentProvider ?? null,
          paymentId: ev.paymentId ?? null,
          refundId: ev.refundId ?? null,
          checkoutId: ev.checkoutId ?? null,
          amountMinor: ev.amountMinor ?? null,
          currency: ev.currency ?? null,
          siteAmountMinor: ev.siteAmountMinor ?? null,
          siteCurrency: ev.siteCurrency ?? null,
          fxRateMicros: ev.fxRateMicros ?? null,
          fxAt: ev.fxAt ?? null,
          isRenewal: ev.isRenewal ?? false,
          isFreeTrial: ev.isFreeTrial ?? false,
          conversionEligible: resolvedConversionEligible,
          incompleteReason: ev.incompleteReason ?? null,
          deletedAt: null,
          importRunId: ev.importRunId ?? null,
        });

        await db.insert(tables.eventContexts, {
          websiteId: batch.websiteId,
          eventKey: ev.eventKey,
          visitorId: ev.visitorId ?? null,
          sessionId: resolvedSessionId,
          requestedSessionId: ev.requestedSessionId ?? ev.sessionId ?? null,
          visitOrdinal: resolvedVisitOrdinal,
          entryPath: resolvedEntryPath,
          externalUserId: ev.externalUserId ?? null,
          hostname: ev.hostname ?? null,
          path: ev.path ?? null,
          referrer: ev.referrer ?? null,
          channel:
            ev.kind === "crawler" || ev.kind === "identify" ? (ev.channel ?? null) : resolvedChannel,
          attributionJson: ev.attributionJson ?? null,
          dimensionsJson: ev.dimensionsJson ?? null,
          entryContext:
            ev.entryContext ??
            (ev.kind === "crawler" || ev.kind === "identify" ? null : resolvedEntryContext),
          conversionEligible: resolvedConversionEligible,
          sequence: 0,
          sourceKind: "birth_snapshot",
          contextReceivedAt: ev.receivedAt,
          appliedAt: ev.receivedAt,
          createdAt: ev.receivedAt,
        });

        const insertedEntryContext =
          ev.entryContext ??
          (ev.kind === "crawler" || ev.kind === "identify" ? null : resolvedEntryContext);
        if (insertedEntryContext === "limited") {
          hasLimitedEventsInSite = true;
        }
        if (resolvedSessionId && ev.kind === "pageview" && resolvedEntryContext === "complete") {
          if (hasLimitedEventsInSite === null) {
            const anyLimited = await buildIndexedQuery(db, tables.events, "by_site_entry_req_session", {
              eq: [
                { field: "websiteId", value: batch.websiteId },
                { field: "entryContext", value: "limited" },
              ],
            }).first();
            hasLimitedEventsInSite = Boolean(anyLimited);
          }
          if (hasLimitedEventsInSite) {
            const [reqDocs, sessDocs] = await Promise.all([
              buildIndexedQuery(db, tables.events, "by_site_entry_req_session", {
                eq: [
                  { field: "websiteId", value: batch.websiteId },
                  { field: "entryContext", value: "limited" },
                  { field: "requestedSessionId", value: resolvedSessionId },
                ],
              }).collect(),
              buildIndexedQuery(db, tables.events, "by_site_entry_session", {
                eq: [
                  { field: "websiteId", value: batch.websiteId },
                  { field: "entryContext", value: "limited" },
                  { field: "sessionId", value: resolvedSessionId },
                ],
              }).collect(),
            ]);
            const waitingById = new Map<string, any>();
            for (const candidate of [...reqDocs, ...sessDocs]) {
              if (
                candidate.deletedAt === null &&
                candidate.eventKey !== ev.eventKey &&
                candidate.entryContext === "limited"
              ) {
                waitingById.set(String(candidate._id), candidate);
              }
            }
            for (const waiting of waitingById.values()) {
              const wCtxs = await buildIndexedQuery(db, tables.eventContexts, "by_site_event_seq", {
                eq: [
                  { field: "websiteId", value: batch.websiteId },
                  { field: "eventKey", value: waiting.eventKey },
                ],
              }).collect();
              let wMaxSeq = 0;
              for (const c of wCtxs) {
                if (c.sequence > wMaxSeq) wMaxSeq = c.sequence;
              }
              const wNextSeq = wMaxSeq + 1;
              const nextVisitorId = waiting.visitorId ?? ev.visitorId ?? null;
              const nextVisitOrd = resolvedVisitOrdinal ?? waiting.visitOrdinal ?? null;
              const nextEntry = resolvedEntryPath ?? waiting.entryPath ?? null;
              const nextHost = ev.hostname ?? waiting.hostname ?? null;
              const nextRef = ev.referrer ?? waiting.referrer ?? null;
              const nextChan = resolvedChannel ?? waiting.channel ?? null;
              const nextAttr = ev.attributionJson ?? waiting.attributionJson ?? null;
              const nextDim = ev.dimensionsJson ?? waiting.dimensionsJson ?? null;
              if (wNextSeq <= 32) {
                await db.insert(tables.eventContexts, {
                  websiteId: batch.websiteId,
                  eventKey: waiting.eventKey,
                  visitorId: nextVisitorId,
                  sessionId: resolvedSessionId,
                  requestedSessionId: waiting.requestedSessionId ?? null,
                  visitOrdinal: nextVisitOrd,
                  entryPath: nextEntry,
                  externalUserId: waiting.externalUserId ?? null,
                  hostname: nextHost,
                  path: waiting.path ?? null,
                  referrer: nextRef,
                  channel: nextChan,
                  attributionJson: nextAttr,
                  dimensionsJson: nextDim,
                  entryContext: "complete",
                  conversionEligible: null,
                  sequence: wNextSeq,
                  sourceKind: "browser_backfill",
                  contextReceivedAt: ev.receivedAt,
                  appliedAt: ev.receivedAt,
                  createdAt: ev.receivedAt,
                });
              }
              await db.patch(tables.events, waiting._id, {
                ...(waiting.visitorId == null && nextVisitorId ? { visitorId: nextVisitorId } : {}),
                sessionId: resolvedSessionId,
                visitOrdinal: nextVisitOrd,
                entryPath: nextEntry,
                hostname: nextHost,
                referrer: nextRef,
                channel: nextChan,
                attributionJson: nextAttr,
                dimensionsJson: nextDim,
                entryContext: "complete",
                contextReceivedAt: ev.receivedAt,
              });
              const wDirty = await upsertDirtyDayMarkerDb(db, tables, website, waiting.occurredAt);
              if (wDirty) dirtyDateKeys.add(wDirty);
            }
            if (waitingById.size > 0) {
              await recomputeSessionsDb(db, tables, batch.websiteId, [resolvedSessionId]);
            }
          }
        }

        const dirtyKey = await upsertDirtyDayMarkerDb(db, tables, website, ev.occurredAt);
        if (dirtyKey) dirtyDateKeys.add(dirtyKey);
        accepted++;
      }

      return {
        accepted,
        duplicates,
        tombstonedSkipped,
        dirtyDateKeys: [...dirtyDateKeys].sort(),
      };
    }

    case "upsertRollupsChunk": {
      for (const row of action.rows) {
        const existing = await buildIndexedQuery(db, tables.dailyRollups, "by_site_rollup_key", {
          eq: [
            { field: "websiteId", value: action.websiteId },
            { field: "kind", value: row.kind },
            { field: "startAt", value: row.startAt },
            { field: "endAtExclusive", value: row.endAtExclusive },
            { field: "dimensionKey", value: row.dimensionKey },
            { field: "dimensionValue", value: row.dimensionValue },
            { field: "shardIndex", value: row.shardIndex },
            { field: "chunkIndex", value: row.chunkIndex },
          ],
        }).first();

        const payload = {
          dateKey: row.dateKey,
          startDateKey: row.startDateKey ?? null,
          endDateKey: row.endDateKey ?? null,
          timezone: row.timezone,
          siteCurrency: row.siteCurrency,
          archiveCurrency: row.archiveCurrency ?? null,
          archiveMetricsJson: row.archiveMetricsJson ?? null,
          metricsJson: row.metricsJson,
          blobBytes: row.blobBytes ?? null,
          importRunId: row.importRunId ?? null,
          updatedAt: row.updatedAt,
        };
        if (existing) {
          await db.patch(tables.dailyRollups, existing._id, payload);
        } else {
          await db.insert(tables.dailyRollups, {
            websiteId: action.websiteId,
            kind: row.kind,
            startAt: row.startAt,
            endAtExclusive: row.endAtExclusive,
            dimensionKey: row.dimensionKey,
            dimensionValue: row.dimensionValue,
            shardIndex: row.shardIndex,
            chunkIndex: row.chunkIndex,
            ...payload,
          });
        }
      }
      return { upserted: action.rows.length };
    }

    case "deleteDocsByIds": {
      let deleted = 0;
      for (const id of action.ids) {
        const nid = db.normalizeId(action.tableName, id);
        if (!nid) continue;
        const doc = await db.get(action.tableName, nid);
        if (doc) {
          await db.delete(action.tableName, nid);
          deleted++;
        }
      }
      return { deleted };
    }

    case "resetSiteRollupWatermark": {
      const website = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: action.websiteId }],
      }).first();
      if (website && website.rollupCompactedBeforeAt !== null) {
        await db.patch(tables.websites, website._id, {
          rollupCompactedBeforeAt: null,
          updatedAt: Date.now(),
        });
      }
      return { reset: Boolean(website) };
    }

    case "deleteEventsChunk": {
      let deleted = 0;
      for (const ev of action.eventDocs) {
        const ctxRows = await buildIndexedQuery(db, tables.eventContexts, "by_site_event_seq", {
          eq: [
            { field: "websiteId", value: action.websiteId },
            { field: "eventKey", value: ev.eventKey },
          ],
        }).collect();
        for (const c of ctxRows) {
          await db.delete(tables.eventContexts, c._id);
        }
        const nid = db.normalizeId(tables.events, ev.id);
        if (nid) {
          const doc = await db.get(tables.events, nid);
          if (doc) {
            await db.delete(tables.events, nid);
            deleted++;
          }
        }
      }
      return { deleted };
    }

    case "patchEventsDeleted": {
      let deletedCount = 0;
      for (const id of action.eventIds) {
        const nid = db.normalizeId(tables.events, id);
        if (!nid) continue;
        const doc = await db.get(tables.events, nid);
        if (doc && doc.deletedAt === null) {
          await db.patch(tables.events, nid, { deletedAt: action.deletedAt });
          deletedCount++;
        }
      }
      await recomputeSessionsDb(db, tables, action.websiteId, action.sessionIds);

      const website = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: action.websiteId }],
      }).first();
      if (website) {
        const dates = new Set<string>();
        for (const ts of action.occurredAts) {
          dates.add(formatDateInZone(ts, website.timezone));
          await upsertDirtyDayMarkerDb(db, tables, website, ts);
        }
        for (const dk of dates) {
          for (const kind of ["site_day", "audience_hashes"] as const) {
            const rollups = await buildIndexedQuery(db, tables.dailyRollups, "by_site_kind_date", {
              eq: [
                { field: "websiteId", value: action.websiteId },
                { field: "kind", value: kind },
                { field: "dateKey", value: dk },
              ],
            }).collect();
            for (const r of rollups) {
              if (r.importRunId === null || r.importRunId === undefined) {
                await db.delete(tables.dailyRollups, r._id);
              }
            }
          }
        }
      }
      return { deletedCount };
    }

    case "linkVisitorToExternalUser": {
      const input = action.input;
      const existing = await buildIndexedQuery(db, tables.visitors, "by_site_visitor", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "visitorId", value: input.visitorId },
        ],
      }).first();
      if (
        existing &&
        existing.externalUserId !== null &&
        existing.externalUserId !== undefined &&
        existing.externalUserId !== input.externalUserId &&
        !input.forceReassign
      ) {
        throw new VisitorOwnershipConflictError();
      }

      const isUnchanged =
        existing !== null &&
        existing.externalUserId === input.externalUserId &&
        existing.profileId === input.profileId &&
        (existing.traitEmail ?? null) === (input.traitEmail ?? null) &&
        (existing.traitName ?? null) === (input.traitName ?? null) &&
        (existing.traitImage ?? null) === (input.traitImage ?? null) &&
        (existing.traitsJson ?? null) === (input.traitsJson ?? null);
      if (isUnchanged) {
        return { visitor: mapVisitorDoc(existing), action: "unchanged" };
      }

      let savedVisitor: VisitorRecord;
      let linkAction: "created" | "updated";
      if (!existing) {
        linkAction = "created";
        const doc = {
          websiteId: input.websiteId,
          visitorId: input.visitorId,
          profileId: input.profileId,
          externalUserId: input.externalUserId,
          identifiedAt: input.nowMs,
          traitEmail: input.traitEmail ?? null,
          traitName: input.traitName ?? null,
          traitImage: input.traitImage ?? null,
          traitsJson: input.traitsJson ?? null,
          firstSeenAt: input.nowMs,
          lastSeenAt: input.nowMs,
          visitCount: 0,
          importRunId: null,
          updatedAt: input.nowMs,
        };
        const id = await db.insert(tables.visitors, doc);
        savedVisitor = mapVisitorDoc({ _id: id, ...doc });
      } else {
        linkAction = "updated";
        const patch = {
          profileId: input.profileId,
          externalUserId: input.externalUserId,
          identifiedAt: existing.identifiedAt ?? input.nowMs,
          traitEmail: input.traitEmail ?? existing.traitEmail ?? null,
          traitName: input.traitName ?? existing.traitName ?? null,
          traitImage: input.traitImage ?? existing.traitImage ?? null,
          ...(input.traitsJson !== undefined ? { traitsJson: input.traitsJson } : {}),
          updatedAt: input.nowMs,
        };
        await db.patch(tables.visitors, existing._id, patch);
        savedVisitor = mapVisitorDoc({ ...existing, ...patch });
      }

      const identifyMeta: Record<string, unknown> = {
        ...parseStringRecord(input.traitsJson),
        externalUserId: input.externalUserId,
        profileId: input.profileId,
        ...(input.traitName ? { name: input.traitName } : {}),
        ...(input.traitImage ? { image: input.traitImage } : {}),
        ...(input.traitEmail ? { email: input.traitEmail } : {}),
      };
      const identifyKey = `identify:${input.visitorId}:${input.nowMs}:${randomHex(4)}`;
      await db.insert(tables.events, {
        websiteId: input.websiteId,
        eventKey: identifyKey,
        kind: "identify",
        name: "identify",
        occurredAt: input.nowMs,
        receivedAt: input.nowMs,
        visitorId: input.visitorId,
        externalUserId: input.externalUserId,
        metadataJson: JSON.stringify(identifyMeta),
        contextReceivedAt: input.nowMs,
        source: "public_api",
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
        deletedAt: null,
        importRunId: null,
      });
      await db.insert(tables.eventContexts, {
        websiteId: input.websiteId,
        eventKey: identifyKey,
        visitorId: input.visitorId,
        externalUserId: input.externalUserId,
        conversionEligible: false,
        sequence: 0,
        sourceKind: "birth_snapshot",
        contextReceivedAt: input.nowMs,
        appliedAt: input.nowMs,
        createdAt: input.nowMs,
      });
      return { visitor: savedVisitor, action: linkAction };
    }

    case "reconcileCapture": {
      const input = action.input;
      const website = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: input.websiteId }],
      }).first();
      if (!website) throw new Error(`Website not found: ${input.websiteId}`);

      const existing = await buildIndexedQuery(db, tables.events, "by_site_key", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "eventKey", value: input.eventKey },
        ],
      }).first();

      if (existing && existing.deletedAt !== null) {
        return {
          inserted: false,
          updated: false,
          tombstoned: true,
          eventKey: input.eventKey,
          matchedRefunds: 0,
        };
      }

      let checkout: any = null;
      if (input.checkoutId) {
        checkout =
          (await buildIndexedQuery(db, tables.checkouts, "by_site_checkout", {
            eq: [
              { field: "websiteId", value: input.websiteId },
              { field: "checkoutId", value: input.checkoutId },
            ],
          }).first()) ??
          (await buildIndexedQuery(db, tables.checkouts, "by_site_ext_ref", {
            eq: [
              { field: "websiteId", value: input.websiteId },
              { field: "externalCheckoutRef", value: input.checkoutId },
            ],
          }).first());
      }

      let captureDoc: any = null;
      if (
        input.kind === "refund" &&
        ((!input.attribution?.visitorId && !checkout?.visitorId) ||
          (!input.attribution?.attributionJson && !checkout?.attributionJson))
      ) {
        const paymentCandidates = await buildIndexedQuery(db, tables.events, "by_site_payment", {
          eq: [
            { field: "websiteId", value: input.websiteId },
            { field: "paymentId", value: input.paymentId },
          ],
        }).collect();
        captureDoc =
          paymentCandidates.find((d) => d.kind === "capture" && d.deletedAt === null) ?? null;
      }

      let resolvedVisitorId =
        input.attribution?.visitorId ?? checkout?.visitorId ?? captureDoc?.visitorId ?? null;
      const resolvedExternalUserId = input.externalUserId ?? captureDoc?.externalUserId ?? null;
      if (!resolvedVisitorId && resolvedExternalUserId) {
        const byUser = await buildIndexedQuery(db, tables.visitors, "by_site_external_user", {
          eq: [
            { field: "websiteId", value: input.websiteId },
            { field: "externalUserId", value: resolvedExternalUserId },
          ],
        }).first();
        if (byUser) resolvedVisitorId = byUser.visitorId;
      }

      const resolvedSessionId =
        input.attribution?.sessionId ?? checkout?.sessionId ?? captureDoc?.sessionId ?? null;
      const resolvedEntryContext =
        input.attribution?.entryContext ??
        checkout?.entryContext ??
        captureDoc?.entryContext ??
        null;
      const resolvedHostname =
        input.attribution?.hostname ?? checkout?.hostname ?? captureDoc?.hostname ?? null;
      const resolvedPath = input.attribution?.path ?? checkout?.path ?? captureDoc?.path ?? null;
      const resolvedReferrer =
        input.attribution?.referrer ?? checkout?.referrer ?? captureDoc?.referrer ?? null;
      const resolvedAttributionJson =
        input.attribution?.attributionJson ??
        checkout?.attributionJson ??
        captureDoc?.attributionJson ??
        null;
      const resolvedDimensionsJson =
        input.attribution?.dimensionsJson ??
        checkout?.dimensionsJson ??
        captureDoc?.dimensionsJson ??
        null;
      const attrParsed = parseStringRecord(resolvedAttributionJson);
      const resolvedChannel =
        input.attribution?.channel ??
        checkout?.channel ??
        captureDoc?.channel ??
        (resolvedReferrer || attrParsed.utm_source || attrParsed.utm_medium
          ? classifyChannel({
              utm_medium: attrParsed.utm_medium,
              utm_source: attrParsed.utm_source,
              referrer: resolvedReferrer,
              hostname: resolvedHostname,
            })
          : null);

      const snapshot: CaptureAttributionSnapshot = {
        visitorId: resolvedVisitorId,
        sessionId: resolvedSessionId,
        entryContext: resolvedEntryContext,
        hostname: resolvedHostname,
        path: resolvedPath,
        referrer: resolvedReferrer,
        channel: resolvedChannel,
        attributionJson: resolvedAttributionJson,
        dimensionsJson: resolvedDimensionsJson,
      };

      if (!existing) {
        await db.insert(tables.events, {
          websiteId: input.websiteId,
          eventKey: input.eventKey,
          kind: input.kind,
          name: input.kind,
          occurredAt: input.occurredAt,
          receivedAt: input.receivedAt,
          visitorId: resolvedVisitorId,
          sessionId: resolvedSessionId,
          externalUserId: resolvedExternalUserId,
          hostname: resolvedHostname,
          path: resolvedPath,
          referrer: resolvedReferrer,
          channel: resolvedChannel,
          attributionJson: resolvedAttributionJson,
          metadataJson: input.rawMetadataJson ?? null,
          dimensionsJson: resolvedDimensionsJson,
          entryContext: resolvedEntryContext,
          contextReceivedAt: input.receivedAt,
          eligibilityReceivedAt: input.conversionEligible ? input.receivedAt : null,
          source: "payment_webhook",
          paymentProvider: input.paymentProvider,
          paymentId: input.paymentId,
          refundId: input.refundId ?? null,
          checkoutId: input.checkoutId ?? null,
          amountMinor: input.amountMinor,
          currency: input.currency,
          siteAmountMinor: input.siteAmountMinor,
          siteCurrency: input.siteCurrency,
          fxRateMicros: input.fxRateMicros,
          fxAt: input.fxAt,
          isRenewal: input.isRenewal,
          isFreeTrial: input.isFreeTrial,
          conversionEligible: input.conversionEligible,
          deletedAt: null,
          importRunId: input.importRunId ?? null,
        });
        await db.insert(tables.eventContexts, {
          websiteId: input.websiteId,
          eventKey: input.eventKey,
          visitorId: resolvedVisitorId,
          sessionId: resolvedSessionId,
          externalUserId: resolvedExternalUserId,
          hostname: resolvedHostname,
          path: resolvedPath,
          referrer: resolvedReferrer,
          channel: resolvedChannel,
          attributionJson: resolvedAttributionJson,
          dimensionsJson: resolvedDimensionsJson,
          entryContext: resolvedEntryContext,
          conversionEligible: input.conversionEligible,
          sequence: 0,
          sourceKind: "birth_snapshot",
          contextReceivedAt: input.receivedAt,
          appliedAt: input.receivedAt,
          createdAt: input.receivedAt,
        });
        if (resolvedSessionId) {
          await recomputeSessionsDb(db, tables, input.websiteId, [resolvedSessionId]);
        }
        await upsertDirtyDayMarkerDb(db, tables, website, input.occurredAt);
        const matchedRefunds =
          input.kind === "capture"
            ? await matchRefundsToCaptureDb(
                db,
                tables,
                website,
                input.paymentId,
                {
                  ...snapshot,
                  ...(resolvedExternalUserId != null
                    ? { externalUserId: resolvedExternalUserId }
                    : {}),
                },
                input.receivedAt,
              )
            : 0;
        return {
          inserted: true,
          updated: false,
          tombstoned: false,
          eventKey: input.eventKey,
          matchedRefunds,
        };
      }

      const ctxRows = await buildIndexedQuery(db, tables.eventContexts, "by_site_event_seq", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "eventKey", value: input.eventKey },
        ],
      }).collect();
      let maxSeq = 0;
      for (const c of ctxRows) if (c.sequence > maxSeq) maxSeq = c.sequence;
      const nextSeq = maxSeq + 1;

      const eligibilityChanged = existing.conversionEligible !== input.conversionEligible;
      const hasChanges =
        eligibilityChanged ||
        (resolvedVisitorId !== null && existing.visitorId !== resolvedVisitorId) ||
        (resolvedSessionId !== null && existing.sessionId !== resolvedSessionId) ||
        (resolvedExternalUserId != null && existing.externalUserId !== resolvedExternalUserId) ||
        (resolvedChannel !== null && existing.channel !== resolvedChannel) ||
        (resolvedHostname !== null && existing.hostname !== resolvedHostname) ||
        (resolvedPath !== null && existing.path !== resolvedPath) ||
        (resolvedReferrer !== null && existing.referrer !== resolvedReferrer) ||
        (resolvedAttributionJson !== null &&
          !areJsonPayloadsEqual(existing.attributionJson, resolvedAttributionJson)) ||
        (resolvedDimensionsJson !== null &&
          !areJsonPayloadsEqual(existing.dimensionsJson, resolvedDimensionsJson)) ||
        (resolvedEntryContext !== null && existing.entryContext !== resolvedEntryContext);

      let updated = false;
      if (hasChanges && nextSeq <= 32) {
        await db.insert(tables.eventContexts, {
          websiteId: input.websiteId,
          eventKey: input.eventKey,
          visitorId: resolvedVisitorId,
          sessionId: resolvedSessionId,
          externalUserId: resolvedExternalUserId,
          hostname: resolvedHostname,
          path: resolvedPath,
          referrer: resolvedReferrer,
          channel: resolvedChannel,
          attributionJson: resolvedAttributionJson,
          dimensionsJson: resolvedDimensionsJson,
          entryContext: resolvedEntryContext,
          conversionEligible: eligibilityChanged ? input.conversionEligible : null,
          sequence: nextSeq,
          sourceKind: "payment_reconcile",
          contextReceivedAt: input.receivedAt,
          appliedAt: input.receivedAt,
          createdAt: input.receivedAt,
        });
        await db.patch(tables.events, existing._id, {
          ...(resolvedVisitorId !== null ? { visitorId: resolvedVisitorId } : {}),
          ...(resolvedSessionId !== null ? { sessionId: resolvedSessionId } : {}),
          ...(resolvedExternalUserId != null
            ? { externalUserId: resolvedExternalUserId }
            : {}),
          ...(resolvedHostname !== null ? { hostname: resolvedHostname } : {}),
          ...(resolvedPath !== null ? { path: resolvedPath } : {}),
          ...(resolvedReferrer !== null ? { referrer: resolvedReferrer } : {}),
          ...(resolvedChannel !== null ? { channel: resolvedChannel } : {}),
          ...(resolvedAttributionJson !== null
            ? { attributionJson: resolvedAttributionJson }
            : {}),
          ...(resolvedDimensionsJson !== null ? { dimensionsJson: resolvedDimensionsJson } : {}),
          ...(resolvedEntryContext !== null ? { entryContext: resolvedEntryContext } : {}),
          ...(eligibilityChanged
            ? {
                conversionEligible: input.conversionEligible,
                eligibilityReceivedAt: input.conversionEligible ? input.receivedAt : null,
              }
            : {}),
          contextReceivedAt: input.receivedAt,
        });
        if (resolvedSessionId) {
          await recomputeSessionsDb(db, tables, input.websiteId, [resolvedSessionId]);
        }
        await upsertDirtyDayMarkerDb(db, tables, website, existing.occurredAt);
        updated = true;
      }

      const matchedRefunds =
        input.kind === "capture"
          ? await matchRefundsToCaptureDb(
              db,
              tables,
              website,
              input.paymentId,
              {
                ...snapshot,
                ...(resolvedExternalUserId != null
                  ? { externalUserId: resolvedExternalUserId }
                  : {}),
              },
              input.receivedAt,
            )
          : 0;
      return {
        inserted: false,
        updated,
        tombstoned: false,
        eventKey: input.eventKey,
        matchedRefunds,
      };
    }

    case "matchRefundsToCapture": {
      const website = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: action.websiteId }],
      }).first();
      if (!website) return 0;
      return matchRefundsToCaptureDb(
        db,
        tables,
        website,
        action.paymentId,
        action.attribution,
        Date.now(),
      );
    }

    case "createCheckoutSnapshot": {
      const input = action.input;
      const existing = await buildIndexedQuery(db, tables.checkouts, "by_site_checkout", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "checkoutId", value: input.checkoutId },
        ],
      }).first();
      const doc = {
        websiteId: input.websiteId,
        checkoutId: input.checkoutId,
        externalCheckoutRef: input.externalCheckoutRef ?? null,
        externalUserId: input.externalUserId ?? null,
        visitorId: input.visitorId ?? null,
        sessionId: input.sessionId ?? null,
        entryContext: input.entryContext ?? null,
        hostname: input.hostname ?? null,
        path: input.path ?? null,
        referrer: input.referrer ?? null,
        channel: input.channel ?? null,
        attributionJson: input.attributionJson ?? null,
        dimensionsJson: input.dimensionsJson ?? null,
        createdAt: input.createdAt,
        expiresAt: input.expiresAt,
      };
      if (existing) {
        await db.patch(tables.checkouts, existing._id, doc);
        return mapCheckoutDoc({ ...existing, ...doc });
      }
      const id = await db.insert(tables.checkouts, doc);
      return mapCheckoutDoc({ _id: id, ...doc });
    }

    case "saveFunnel": {
      const input = action.input;
      const now = Date.now();
      const existing = await buildIndexedQuery(db, tables.funnels, "by_site_funnel", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "funnelId", value: input.funnelId },
        ],
      }).first();
      let saved: FunnelRecord;
      if (existing) {
        const patch = {
          name: input.name,
          slug: input.slug,
          stepsJson: input.stepsJson,
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          active: input.active ?? true,
          archivedAt: null,
          updatedAt: now,
        };
        await db.patch(tables.funnels, existing._id, patch);
        saved = mapFunnelDoc({ ...existing, ...patch });
      } else {
        const doc = {
          websiteId: input.websiteId,
          funnelId: input.funnelId,
          name: input.name,
          slug: input.slug,
          stepsJson: input.stepsJson,
          sortOrder: input.sortOrder ?? 0,
          active: input.active ?? true,
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        const id = await db.insert(tables.funnels, doc);
        saved = mapFunnelDoc({ _id: id, ...doc });
      }
      const site = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: input.websiteId }],
      }).first();
      if (site) {
        await db.patch(tables.websites, site._id, {
          preferencesRevision: site.preferencesRevision + 1,
          updatedAt: now,
        });
      }
      return saved;
    }

    case "deleteFunnel": {
      const now = Date.now();
      const existing = await buildIndexedQuery(db, tables.funnels, "by_site_funnel", {
        eq: [
          { field: "websiteId", value: action.websiteId },
          { field: "funnelId", value: action.funnelId },
        ],
      }).first();
      if (!existing || existing.archivedAt !== null) return { deleted: false };
      await db.patch(tables.funnels, existing._id, {
        active: false,
        archivedAt: now,
        updatedAt: now,
      });
      const site = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: action.websiteId }],
      }).first();
      if (site) {
        await db.patch(tables.websites, site._id, {
          preferencesRevision: site.preferencesRevision + 1,
          updatedAt: now,
        });
      }
      return { deleted: true };
    }

    case "upsertNoteIdempotent": {
      const input = action.input;
      const now = Date.now();
      if (input.idempotencyKey) {
        const existing = await buildIndexedQuery(db, tables.notes, "by_site_author_idem", {
          eq: [
            { field: "websiteId", value: input.websiteId },
            { field: "authorUserId", value: input.authorUserId },
            { field: "idempotencyKey", value: input.idempotencyKey },
          ],
        }).first();
        if (existing) {
          if (existing.text === input.text && existing.timestamp === input.timestamp) {
            return { note: mapNoteDoc(existing), created: false };
          }
          throw createConflictError("Note idempotency key conflict.");
        }
      }
      if (input.externalId) {
        const existingExt = await buildIndexedQuery(db, tables.notes, "by_site_source_ext", {
          eq: [
            { field: "websiteId", value: input.websiteId },
            { field: "source", value: input.source },
            { field: "externalId", value: input.externalId },
          ],
        }).first();
        if (existingExt) {
          const patch = {
            text: input.text,
            timestamp: input.timestamp,
            externalUrl: input.externalUrl ?? existingExt.externalUrl ?? null,
            ...(input.metadataJson !== undefined ? { metadataJson: input.metadataJson } : {}),
            updatedAt: now,
          };
          await db.patch(tables.notes, existingExt._id, patch);
          return { note: mapNoteDoc({ ...existingExt, ...patch }), created: false };
        }
      }
      const doc = {
        websiteId: input.websiteId,
        authorUserId: input.authorUserId,
        authorName: input.authorName ?? null,
        source: input.source,
        externalId: input.externalId ?? null,
        externalUrl: input.externalUrl ?? null,
        timestamp: input.timestamp,
        text: input.text,
        idempotencyKey: input.idempotencyKey ?? null,
        initialText: input.text,
        initialTimestamp: input.timestamp,
        metadataJson: input.metadataJson ?? null,
        createdAt: now,
        updatedAt: now,
      };
      const id = await db.insert(tables.notes, doc);
      return { note: mapNoteDoc({ _id: id, ...doc }), created: true };
    }

    case "updateNote": {
      const nid = db.normalizeId(tables.notes, action.noteId);
      if (!nid) return null;
      const existing = await db.get(tables.notes, nid);
      if (!existing || existing.websiteId !== action.websiteId) return null;
      const patch = {
        ...(action.patch.text !== undefined ? { text: action.patch.text } : {}),
        ...(action.patch.timestamp !== undefined ? { timestamp: action.patch.timestamp } : {}),
        updatedAt: Date.now(),
      };
      await db.patch(tables.notes, existing._id, patch);
      return mapNoteDoc({ ...existing, ...patch });
    }

    case "deleteNote": {
      const nid = db.normalizeId(tables.notes, action.noteId);
      if (!nid) return { deleted: false };
      const existing = await db.get(tables.notes, nid);
      if (!existing || existing.websiteId !== action.websiteId) return { deleted: false };
      await db.delete(tables.notes, existing._id);
      return { deleted: true };
    }

    case "saveAlert": {
      const input = action.input;
      const now = Date.now();
      const existing = await buildIndexedQuery(db, tables.alerts, "by_site_alert", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "alertId", value: input.alertId },
        ],
      }).first();
      if (existing && existing.archivedAt === null) {
        if (
          action.expectedRevision !== undefined &&
          existing.definitionRevision !== action.expectedRevision
        ) {
          throw createConflictError("Alert definition revision conflict.");
        }
        const patch = {
          name: input.name,
          trigger: input.trigger,
          goalNamesJson: input.goalNamesJson ?? null,
          thresholdJson: input.thresholdJson ?? null,
          filtersJson: input.filtersJson ?? null,
          destinationType: input.destinationType,
          recipientsJson: input.recipientsJson ?? null,
          webhookUrl: input.webhookUrl ?? null,
          webhookSecretEncrypted:
            input.webhookSecretEncrypted ?? existing.webhookSecretEncrypted ?? null,
          subject: input.subject ?? null,
          message: input.message,
          enabled: input.enabled,
          definitionRevision: existing.definitionRevision + 1,
          enabledAt: input.enabled && !existing.enabled ? now : existing.enabledAt ?? null,
          updatedAt: now,
        };
        await db.patch(tables.alerts, existing._id, patch);
        return mapAlertDoc({ ...existing, ...patch }, now);
      }

      const activeAlerts = await buildIndexedQuery(db, tables.alerts, "by_site_archived", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "archivedAt", value: null },
        ],
      }).take(25);
      if (activeAlerts.length >= 25) {
        throw new Error("Maximum of 25 active alerts per website exceeded.");
      }

      if (existing) {
        const patch = {
          name: input.name,
          trigger: input.trigger,
          goalNamesJson: input.goalNamesJson ?? null,
          thresholdJson: input.thresholdJson ?? null,
          filtersJson: input.filtersJson ?? null,
          destinationType: input.destinationType,
          recipientsJson: input.recipientsJson ?? null,
          webhookUrl: input.webhookUrl ?? null,
          webhookSecretEncrypted: input.webhookSecretEncrypted ?? null,
          subject: input.subject ?? null,
          message: input.message,
          enabled: input.enabled,
          archivedAt: null,
          definitionRevision: existing.definitionRevision + 1,
          enabledAt: input.enabled ? now : null,
          updatedAt: now,
        };
        await db.patch(tables.alerts, existing._id, patch);
        return mapAlertDoc({ ...existing, ...patch }, now);
      }

      const doc = {
        websiteId: input.websiteId,
        alertId: input.alertId,
        name: input.name,
        trigger: input.trigger,
        goalNamesJson: input.goalNamesJson ?? null,
        thresholdJson: input.thresholdJson ?? null,
        filtersJson: input.filtersJson ?? null,
        destinationType: input.destinationType,
        recipientsJson: input.recipientsJson ?? null,
        webhookUrl: input.webhookUrl ?? null,
        webhookSecretEncrypted: input.webhookSecretEncrypted ?? null,
        subject: input.subject ?? null,
        message: input.message,
        enabled: input.enabled,
        archivedAt: null,
        definitionRevision: 1,
        triggerCount: 0,
        deliveryCount: 0,
        sentCount: 0,
        failedCount: 0,
        monthlyCount: 0,
        monthlyCountResetAt: now + 30 * 86_400_000,
        dailyCount: 0,
        dailyCountResetAt: now + 86_400_000,
        enabledAt: input.enabled ? now : null,
        lastTriggeredAt: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      const id = await db.insert(tables.alerts, doc);
      return mapAlertDoc({ _id: id, ...doc }, now);
    }

    case "deleteAlert": {
      const existing = await buildIndexedQuery(db, tables.alerts, "by_site_alert", {
        eq: [
          { field: "websiteId", value: action.websiteId },
          { field: "alertId", value: action.alertId },
        ],
      }).first();
      if (!existing || existing.archivedAt !== null) return { deleted: false };
      const now = Date.now();
      await db.patch(tables.alerts, existing._id, {
        archivedAt: now,
        enabled: false,
        updatedAt: now,
      });
      return { deleted: true };
    }

    case "recordDeliveryIdempotent": {
      const input = action.input;
      const existing = await buildIndexedQuery(db, tables.deliveries, "by_site_dedup", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "dedupKey", value: input.dedupKey },
        ],
      }).first();
      if (existing) {
        return { inserted: false, delivery: mapDeliveryDoc(existing) };
      }

      const doc = {
        websiteId: input.websiteId,
        dedupKey: input.dedupKey,
        kind: input.kind,
        alertId: input.alertId ?? null,
        alertName: input.alertName ?? null,
        eventKey: input.eventKey ?? null,
        goalName: input.goalName ?? null,
        visitorId: input.visitorId ?? null,
        periodKey: input.periodKey ?? null,
        recipient: input.recipient,
        subject: input.subject,
        body: input.body,
        status: input.status,
        providerMessageId: null,
        error: null,
        triggeredAt: input.triggeredAt,
        completedAt:
          input.status === "sent" || input.status === "failed" || input.status === "skipped"
            ? input.triggeredAt
            : null,
      };
      const id = await db.insert(tables.deliveries, doc);

      const site = await buildIndexedQuery(db, tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: input.websiteId }],
      }).first();
      if (site) {
        const counters = parseDeliveryCounters(site.deliveryCountersJson);
        counters[input.kind].total += 1;
        if (input.status === "sent") counters[input.kind].sent += 1;
        if (input.status === "failed") counters[input.kind].failed += 1;
        await db.patch(tables.websites, site._id, {
          deliveryCountersJson: JSON.stringify(counters),
          updatedAt: Date.now(),
        });
      }

      if (input.alertId) {
        const alert = await buildIndexedQuery(db, tables.alerts, "by_site_alert", {
          eq: [
            { field: "websiteId", value: input.websiteId },
            { field: "alertId", value: input.alertId },
          ],
        }).first();
        if (alert) {
          const dayReset = input.triggeredAt >= alert.dailyCountResetAt;
          const monthReset = input.triggeredAt >= alert.monthlyCountResetAt;
          await db.patch(tables.alerts, alert._id, {
            triggerCount: alert.triggerCount + 1,
            deliveryCount: alert.deliveryCount + 1,
            sentCount: alert.sentCount + (input.status === "sent" ? 1 : 0),
            failedCount: alert.failedCount + (input.status === "failed" ? 1 : 0),
            dailyCount: (dayReset ? 0 : alert.dailyCount) + 1,
            dailyCountResetAt: dayReset ? input.triggeredAt + 86_400_000 : alert.dailyCountResetAt,
            monthlyCount: (monthReset ? 0 : alert.monthlyCount) + 1,
            monthlyCountResetAt: monthReset
              ? input.triggeredAt + 30 * 86_400_000
              : alert.monthlyCountResetAt,
            lastTriggeredAt: input.triggeredAt,
            updatedAt: Date.now(),
          });
        }
      }

      return { inserted: true, delivery: mapDeliveryDoc({ _id: id, ...doc }) };
    }

    case "updateDeliveryStatus": {
      const nid = db.normalizeId(tables.deliveries, action.deliveryId);
      const existing = nid ? await db.get(tables.deliveries, nid) : null;
      if (!existing) return null;

      const prev = existing.status as DeliveryStatus;
      const sentDelta = (action.status === "sent" ? 1 : 0) - (prev === "sent" ? 1 : 0);
      const failedDelta = (action.status === "failed" ? 1 : 0) - (prev === "failed" ? 1 : 0);
      const now = Date.now();

      await db.patch(tables.deliveries, existing._id, {
        status: action.status,
        ...(action.receipt?.providerMessageId !== undefined
          ? { providerMessageId: action.receipt.providerMessageId }
          : {}),
        ...(action.receipt?.error !== undefined ? { error: action.receipt.error } : {}),
        completedAt:
          action.status === "sent" || action.status === "failed" || action.status === "skipped"
            ? now
            : null,
      });

      if (sentDelta !== 0 || failedDelta !== 0) {
        const site = await buildIndexedQuery(db, tables.websites, "by_website_id", {
          eq: [{ field: "websiteId", value: existing.websiteId }],
        }).first();
        if (site) {
          const counters = parseDeliveryCounters(site.deliveryCountersJson);
          const kind = existing.kind as DeliveryKind;
          counters[kind].sent = Math.max(0, counters[kind].sent + sentDelta);
          counters[kind].failed = Math.max(0, counters[kind].failed + failedDelta);
          await db.patch(tables.websites, site._id, {
            deliveryCountersJson: JSON.stringify(counters),
            updatedAt: now,
          });
        }
        if (existing.alertId) {
          const alert = await buildIndexedQuery(db, tables.alerts, "by_site_alert", {
            eq: [
              { field: "websiteId", value: existing.websiteId },
              { field: "alertId", value: existing.alertId },
            ],
          }).first();
          if (alert) {
            await db.patch(tables.alerts, alert._id, {
              sentCount: Math.max(0, alert.sentCount + sentDelta),
              failedCount: Math.max(0, alert.failedCount + failedDelta),
              ...(action.receipt?.error !== undefined ? { lastError: action.receipt.error } : {}),
              updatedAt: now,
            });
          }
        }
      }
      return null;
    }

    case "upsertIntegrationConnection": {
      const input = action.input;
      const now = Date.now();
      const existing = await buildIndexedQuery(db, tables.integrationConnections, "by_site_provider", {
        eq: [
          { field: "websiteId", value: input.websiteId },
          { field: "provider", value: input.provider },
        ],
      }).first();
      const payload = {
        category: input.category,
        connected: input.connected,
        credentialsEncryptedJson: input.credentialsEncryptedJson,
        webhookSecretEncrypted: input.webhookSecretEncrypted ?? null,
        configJson: input.configJson ?? null,
        currency: input.currency ?? null,
        keyExpiresAt: input.keyExpiresAt ?? null,
        lastSyncedAt: input.lastSyncedAt ?? null,
        lastSyncCursor: input.lastSyncCursor ?? null,
        lastSyncStatus: input.lastSyncStatus ?? null,
        lastSyncError: input.lastSyncError ?? null,
        updatedAt: now,
      };
      if (existing) {
        await db.patch(tables.integrationConnections, existing._id, payload);
        return mapIntegrationDoc({ ...existing, ...payload });
      }
      const doc = {
        websiteId: input.websiteId,
        provider: input.provider,
        ...payload,
        createdAt: now,
      };
      const id = await db.insert(tables.integrationConnections, doc);
      return mapIntegrationDoc({ _id: id, ...doc });
    }

    case "deleteIntegrationConnection": {
      const existing = await buildIndexedQuery(db, tables.integrationConnections, "by_site_provider", {
        eq: [
          { field: "websiteId", value: action.websiteId },
          { field: "provider", value: action.provider },
        ],
      }).first();
      if (!existing) return { deleted: false };
      await db.delete(tables.integrationConnections, existing._id);
      return { deleted: true };
    }

    case "createImportRun": {
      const input = action.input;
      const now = Date.now();
      const doc = {
        websiteId: input.websiteId,
        source: input.source,
        status: "pending",
        startAt: input.startAt,
        endAtExclusive: input.endAtExclusive,
        timezone: input.timezone,
        manifestJson: input.manifestJson,
        cursorJson: input.cursorJson,
        checksumSha256: input.checksumSha256,
        statsJson: input.statsJson,
        startedAt: now,
        completedAt: null,
        error: null,
      };
      const id = await db.insert(tables.importRuns, doc);
      return mapImportRunDoc({ _id: id, ...doc });
    }

    case "updateImportRun": {
      const nid = db.normalizeId(tables.importRuns, action.importRunId);
      const existing = nid ? await db.get(tables.importRuns, nid) : null;
      if (!existing) throw new Error(`Import run not found: ${action.importRunId}`);
      const patch = {
        ...(action.patch.status !== undefined ? { status: action.patch.status } : {}),
        ...(action.patch.cursorJson !== undefined ? { cursorJson: action.patch.cursorJson } : {}),
        ...(action.patch.statsJson !== undefined ? { statsJson: action.patch.statsJson } : {}),
        ...(action.patch.completedAt !== undefined ? { completedAt: action.patch.completedAt } : {}),
        ...(action.patch.error !== undefined ? { error: action.patch.error } : {}),
      };
      await db.patch(tables.importRuns, existing._id, patch);
      return mapImportRunDoc({ ...existing, ...patch });
    }

    case "createInitialAuthUser": {
      if (!tables.authUsers) {
        throw new Error("authUsers table is not enabled in Convex schema options.");
      }
      const existingAny = await db.query(tables.authUsers).first();
      if (existingAny) {
        throw createHttpError(
          "Initial owner setup is already completed.",
          403,
          "initial_owner_already_exists",
        );
      }
      const email = action.input.email.trim().toLowerCase();
      const now = Date.now();
      const doc = {
        email,
        name: action.input.name ?? null,
        imageUrl: action.input.imageUrl ?? null,
        passwordHash: action.input.passwordHash,
        createdAt: now,
        updatedAt: now,
      };
      const id = await db.insert(tables.authUsers, doc);
      return mapAuthUserDoc({ _id: id, ...doc });
    }

    case "upsertAuthUser": {
      if (!tables.authUsers) {
        throw new Error("authUsers table is not enabled in Convex schema options.");
      }
      const email = action.input.email.trim().toLowerCase();
      const now = Date.now();
      const existing = await buildIndexedQuery(db, tables.authUsers, "by_email", {
        eq: [{ field: "email", value: email }],
      }).first();
      if (existing) {
        const patch = {
          ...(action.input.name !== undefined ? { name: action.input.name } : {}),
          ...(action.input.imageUrl !== undefined ? { imageUrl: action.input.imageUrl } : {}),
          passwordHash: action.input.passwordHash,
          updatedAt: now,
        };
        await db.patch(tables.authUsers, existing._id, patch);
        return mapAuthUserDoc({ ...existing, ...patch });
      }
      const doc = {
        email,
        name: action.input.name ?? null,
        imageUrl: action.input.imageUrl ?? null,
        passwordHash: action.input.passwordHash,
        createdAt: now,
        updatedAt: now,
      };
      const id = await db.insert(tables.authUsers, doc);
      return mapAuthUserDoc({ _id: id, ...doc });
    }

    case "updateAuthUser": {
      if (!tables.authUsers) {
        throw new Error("authUsers table is not enabled in Convex schema options.");
      }
      const nid = db.normalizeId(tables.authUsers, action.userId);
      const existing = nid ? await db.get(tables.authUsers, nid) : null;
      if (!existing) return null;
      const patch = {
        ...(action.patch.name !== undefined ? { name: action.patch.name } : {}),
        ...(action.patch.imageUrl !== undefined ? { imageUrl: action.patch.imageUrl } : {}),
        ...(action.patch.passwordHash !== undefined
          ? { passwordHash: action.patch.passwordHash }
          : {}),
        updatedAt: Date.now(),
      };
      await db.patch(tables.authUsers, existing._id, patch);
      return mapAuthUserDoc({ ...existing, ...patch });
    }
  }
}

export function defineConvexStoreInternalHandlers(options?: DefineDataFestTablesOptions) {
  const tables = resolveConvexTableNames(options);
  return {
    storeReadPage: internalQueryGeneric({
      args: {
        tableName: v.string(),
        indexName: v.string(),
        spec: v.any(),
        cursor: v.union(v.string(), v.null()),
        numItems: v.number(),
      },
      handler: async (ctx, args) => {
        return readPageDirect(
          ctx.db,
          args.tableName,
          args.indexName,
          args.spec as IndexFilterSpec,
          args.cursor,
          args.numItems,
        );
      },
    }),
    storeGetById: internalQueryGeneric({
      args: {
        tableName: v.string(),
        id: v.string(),
      },
      handler: async (ctx, args) => {
        const nid = ctx.db.normalizeId(args.tableName, args.id);
        if (!nid) return null;
        return ctx.db.get(args.tableName, nid);
      },
    }),
    storeMutate: internalMutationGeneric({
      args: {
        action: v.any(),
      },
      handler: async (ctx, args) => {
        return executeWriteActionDb(ctx.db, tables, args.action as WriteAction);
      },
    }),
    storeReadBatch: internalQueryGeneric({
      args: {
        queries: v.array(
          v.object({
            tableName: v.string(),
            indexName: v.string(),
            spec: v.any(),
            maxItems: v.optional(v.number()),
          }),
        ),
      },
      handler: async (ctx, args) => {
        return Promise.all(
          args.queries.map((q) => {
            const indexed = buildIndexedQuery(
              ctx.db,
              q.tableName,
              q.indexName,
              q.spec as IndexFilterSpec,
            );
            if (q.maxItems === 1) {
              return indexed.first().then((doc) => (doc ? [doc] : []));
            }
            if (q.maxItems && q.maxItems > 0) {
              return indexed.take(q.maxItems);
            }
            return indexed.collect();
          }),
        );
      },
    }),
  };
}

export class ConvexAnalyticsStore implements AnalyticsStore {
  readonly tables: ConvexTableNames;
  private readonly ctx: ConvexStoreContext;
  private readonly internalFunctions?: ConvexStoreInternalRefs;

  constructor(ctx: ConvexStoreContext, options?: ConvexStoreOptions) {
    this.ctx = ctx;
    this.tables = resolveConvexTableNames(options);
    this.internalFunctions = options?.internalFunctions;
  }

  private get db(): GenericDatabaseReader<any> | null {
    return "db" in this.ctx && this.ctx.db ? this.ctx.db : null;
  }

  private get writableDb(): GenericDatabaseWriter<any> | null {
    const db = this.db as GenericDatabaseWriter<any> | null;
    if (db && typeof db.insert === "function") return db;
    return null;
  }

  private async readPage(
    tableName: string,
    indexName: string,
    spec: IndexFilterSpec,
    cursor: string | null,
    numItems: number,
  ): Promise<PageResult<any>> {
    if (this.db) {
      return readPageDirect(this.db, tableName, indexName, spec, cursor, numItems);
    }
    if (!this.internalFunctions || !this.ctx.runQuery) {
      throw new Error(
        "ConvexAnalyticsStore in ActionCtx requires options.internalFunctions (defineConvexStoreInternalHandlers).",
      );
    }
    return this.ctx.runQuery(this.internalFunctions.storeReadPage as any, {
      tableName,
      indexName,
      spec,
      cursor,
      numItems,
    });
  }

  private async collectAllPages(
    tableName: string,
    indexName: string,
    spec: IndexFilterSpec,
    pageSize = 500,
  ): Promise<any[]> {
    if (this.db) {
      return buildIndexedQuery(this.db, tableName, indexName, spec).collect();
    }
    const out: any[] = [];
    let cursor: string | null = null;
    let isDone = false;
    while (!isDone) {
      const page = await this.readPage(tableName, indexName, spec, cursor, pageSize);
      out.push(...page.page);
      isDone = page.isDone;
      cursor = page.continueCursor;
    }
    return out;
  }

  private async getFirst(
    tableName: string,
    indexName: string,
    spec: IndexFilterSpec,
  ): Promise<any | null> {
    if (this.db) {
      return buildIndexedQuery(this.db, tableName, indexName, spec).first();
    }
    const page = await this.readPage(tableName, indexName, spec, null, 1);
    return page.page[0] ?? null;
  }

  private async getById(tableName: string, id: string): Promise<any | null> {
    if (this.db) {
      const nid = this.db.normalizeId(tableName, id);
      return nid ? this.db.get(tableName, nid) : null;
    }
    if (!this.internalFunctions || !this.ctx.runQuery) {
      throw new Error("ConvexAnalyticsStore requires db or internalFunctions.");
    }
    return this.ctx.runQuery(this.internalFunctions.storeGetById as any, { tableName, id });
  }

  private async readBatch(queries: readonly BatchQueryRequest[]): Promise<any[][]> {
    if (queries.length === 0) return [];
    if (this.db) {
      const db = this.db;
      return Promise.all(
        queries.map((q) => {
          const indexed = buildIndexedQuery(db, q.tableName, q.indexName, q.spec);
          if (q.maxItems === 1) {
            return indexed.first().then((doc) => (doc ? [doc] : []));
          }
          if (q.maxItems && q.maxItems > 0) {
            return indexed.take(q.maxItems);
          }
          return indexed.collect();
        }),
      );
    }
    if (this.internalFunctions?.storeReadBatch && this.ctx.runQuery) {
      return this.ctx.runQuery(this.internalFunctions.storeReadBatch as any, { queries });
    }
    return Promise.all(
      queries.map(async (q) => {
        if (q.maxItems && q.maxItems > 0) {
          const page = await this.readPage(q.tableName, q.indexName, q.spec, null, q.maxItems);
          return page.page;
        }
        return this.collectAllPages(q.tableName, q.indexName, q.spec);
      }),
    );
  }

  private async runWrite<T = any>(action: WriteAction): Promise<T> {
    const wdb = this.writableDb;
    if (wdb) {
      return executeWriteActionDb(wdb, this.tables, action);
    }
    if (!this.internalFunctions || !this.ctx.runMutation) {
      throw new Error(
        "ConvexAnalyticsStore write operation requires MutationCtx db or ActionCtx runMutation + internalFunctions.",
      );
    }
    return this.ctx.runMutation(this.internalFunctions.storeMutate as any, { action });
  }

  async ping(): Promise<{
    ok: boolean;
    dialect: "sqlite" | "libsql" | "postgres" | "drizzle" | "convex";
  }> {
    return { ok: true, dialect: "convex" };
  }

  async createWebsite(input: CreateWebsiteInput): Promise<WebsiteRecord> {
    return this.runWrite({ op: "createWebsite", input });
  }

  async getWebsiteById(websiteId: string): Promise<WebsiteRecord | null> {
    const doc = await this.getFirst(this.tables.websites, "by_website_id", {
      eq: [{ field: "websiteId", value: websiteId }],
    });
    return doc ? mapWebsiteDoc(doc) : null;
  }

  async getWebsiteByTrackingId(trackingId: string): Promise<WebsiteRecord | null> {
    const doc = await this.getFirst(this.tables.websites, "by_tracking_id", {
      eq: [{ field: "trackingId", value: trackingId }],
    });
    return doc ? mapWebsiteDoc(doc) : null;
  }

  async getWebsiteByDomain(domain: string): Promise<WebsiteRecord | null> {
    const normalized = domain.trim().toLowerCase();
    const doc = await this.getFirst(this.tables.websites, "by_domain", {
      eq: [{ field: "domain", value: normalized }],
    });
    return doc ? mapWebsiteDoc(doc) : null;
  }

  async getWebsiteBySlug(slug: string): Promise<WebsiteRecord | null> {
    const doc = await this.getFirst(this.tables.websites, "by_public_slug", {
      eq: [{ field: "publicShareSlug", value: slug }],
    });
    return doc ? mapWebsiteDoc(doc) : null;
  }

  async listWebsitesForUser(userId: string): Promise<WebsiteWithRole[]> {
    const ownedDocs = this.db
      ? await buildIndexedQuery(this.db, this.tables.websites, "by_owner_domain", {
          eq: [{ field: "ownerUserId", value: userId }],
        }).collect()
      : await this.collectAllPages(this.tables.websites, "by_owner_domain", {
          eq: [{ field: "ownerUserId", value: userId }],
        });

    const memberDocs = this.db
      ? await buildIndexedQuery(this.db, this.tables.websiteMembers, "by_user_status", {
          eq: [
            { field: "userId", value: userId },
            { field: "status", value: "active" },
          ],
        }).collect()
      : await this.collectAllPages(this.tables.websiteMembers, "by_user_status", {
          eq: [
            { field: "userId", value: userId },
            { field: "status", value: "active" },
          ],
        });

    const bySite = new Map<string, WebsiteWithRole>();
    for (const doc of ownedDocs) {
      bySite.set(doc.websiteId, { ...mapWebsiteDoc(doc), role: "owner" });
    }
    for (const m of memberDocs) {
      if (bySite.has(m.websiteId)) continue;
      const site = await this.getWebsiteById(m.websiteId);
      if (site) {
        bySite.set(m.websiteId, { ...site, role: m.role as WebsiteRole });
      }
    }
    return [...bySite.values()].sort(
      (a, b) => a.createdAt - b.createdAt || a.websiteId.localeCompare(b.websiteId),
    );
  }

  async updateWebsite(
    websiteId: string,
    patch: UpdateWebsitePatch,
    expectedRevision?: number,
  ): Promise<WebsiteRecord> {
    return this.runWrite({ op: "updateWebsite", websiteId, patch, expectedRevision });
  }

  async deleteWebsite(websiteId: string): Promise<{ deleted: boolean }> {
    let deletedSite = false;
    while (true) {
      const res = await this.runWrite<{ done: boolean; deletedSite: boolean }>({
        op: "deleteWebsiteChunk",
        websiteId,
      });
      if (res.deletedSite) deletedSite = true;
      if (res.done) break;
    }
    return { deleted: deletedSite };
  }

  async listWebsiteMembers(websiteId: string): Promise<WebsiteMemberRecord[]> {
    const docs = this.db
      ? await buildIndexedQuery(this.db, this.tables.websiteMembers, "by_site_email", {
          eq: [{ field: "websiteId", value: websiteId }],
        }).collect()
      : await this.collectAllPages(this.tables.websiteMembers, "by_site_email", {
          eq: [{ field: "websiteId", value: websiteId }],
        });
    return docs.map(mapMemberDoc).sort((a, b) => a.createdAt - b.createdAt);
  }

  async upsertWebsiteMember(input: UpsertWebsiteMemberInput): Promise<WebsiteMemberRecord> {
    return this.runWrite({ op: "upsertWebsiteMember", input });
  }

  async findWebsiteInvitationByTokenHash(tokenHash: string): Promise<WebsiteMemberRecord | null> {
    const doc = await this.getFirst(this.tables.websiteMembers, "by_invitation_token", {
      eq: [{ field: "invitationTokenHash", value: tokenHash }],
    });
    return doc ? mapMemberDoc(doc) : null;
  }

  async activateWebsiteInvitation(input: {
    tokenHash: string;
    userId: string;
    nowMs: number;
  }): Promise<WebsiteMemberRecord | null> {
    return this.runWrite({ op: "activateWebsiteInvitation", ...input });
  }

  async removeWebsiteMember(
    websiteId: string,
    userIdOrEmail: string,
  ): Promise<{ removed: boolean }> {
    return this.runWrite({ op: "removeWebsiteMember", websiteId, userIdOrEmail });
  }

  async createApiToken(input: CreateApiTokenInput): Promise<ApiTokenRecord> {
    return this.runWrite({ op: "createApiToken", input });
  }

  async findApiTokenByDigest(digest: string): Promise<ApiTokenRecord | null> {
    const doc = await this.getFirst(this.tables.apiTokens, "by_digest", {
      eq: [{ field: "digest", value: digest }],
    });
    return doc ? mapApiTokenDoc(doc) : null;
  }

  async listApiTokens(filter: {
    ownerUserId: string;
    scope?: TokenScope;
    websiteId?: string;
    oauthConsentId?: string;
  }): Promise<ApiTokenRecord[]> {
    let docs: any[];
    if (filter.oauthConsentId !== undefined) {
      docs = this.db
        ? await buildIndexedQuery(this.db, this.tables.apiTokens, "by_oauth_consent", {
            eq: [
              { field: "oauthConsentId", value: filter.oauthConsentId },
              { field: "active", value: true },
            ],
          }).collect()
        : await this.collectAllPages(this.tables.apiTokens, "by_oauth_consent", {
            eq: [
              { field: "oauthConsentId", value: filter.oauthConsentId },
              { field: "active", value: true },
            ],
          });
    } else if (filter.scope !== undefined) {
      docs = this.db
        ? await buildIndexedQuery(this.db, this.tables.apiTokens, "by_owner_scope", {
            eq: [
              { field: "ownerUserId", value: filter.ownerUserId },
              { field: "scope", value: filter.scope },
              { field: "active", value: true },
            ],
          }).collect()
        : await this.collectAllPages(this.tables.apiTokens, "by_owner_scope", {
            eq: [
              { field: "ownerUserId", value: filter.ownerUserId },
              { field: "scope", value: filter.scope },
              { field: "active", value: true },
            ],
          });
    } else {
      docs = this.db
        ? await buildIndexedQuery(this.db, this.tables.apiTokens, "by_owner_scope", {
            eq: [{ field: "ownerUserId", value: filter.ownerUserId }],
          }).collect()
        : await this.collectAllPages(this.tables.apiTokens, "by_owner_scope", {
            eq: [{ field: "ownerUserId", value: filter.ownerUserId }],
          });
    }

    return docs
      .filter((d) => {
        if (!d.active || d.ownerUserId !== filter.ownerUserId) return false;
        if (filter.scope !== undefined && d.scope !== filter.scope) return false;
        if (filter.websiteId !== undefined && d.websiteId !== filter.websiteId) return false;
        if (
          filter.oauthConsentId !== undefined &&
          d.oauthConsentId !== filter.oauthConsentId
        ) {
          return false;
        }
        return true;
      })
      .map(mapApiTokenDoc)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async rotateApiToken(
    websiteId: string,
    tokenId: string,
    ownerUserId: string,
    replacement: RotateApiTokenInput,
  ): Promise<ApiTokenRecord | null> {
    return this.runWrite({
      op: "rotateApiToken",
      websiteId,
      tokenId,
      ownerUserId,
      replacement,
    });
  }

  async rotateBotTrafficToken(
    websiteId: string,
    input: {
      previousDigest?: string | null;
      expectedRevision?: number;
      digest: string | null;
      displayToken: string | null;
      createdAt: number;
      createdByUserId: string;
    },
  ): Promise<{ status: "rotated"; revision: number } | { status: "conflict" }> {
    return this.runWrite({ op: "rotateBotTrafficToken", websiteId, input });
  }

  async updateApiTokenPermissions(
    tokenId: string,
    ownerUserId: string,
    permissions: string[],
  ): Promise<ApiTokenRecord | null> {
    return this.runWrite({ op: "updateApiTokenPermissions", tokenId, ownerUserId, permissions });
  }

  async revokeApiToken(tokenId: string, ownerUserId: string): Promise<{ revoked: boolean }> {
    return this.runWrite({ op: "revokeApiToken", tokenId, ownerUserId });
  }

  async revokeWebsiteTokensForUser(
    websiteId: string,
    userId: string,
  ): Promise<{ revokedCount: number }> {
    return this.runWrite({ op: "revokeWebsiteTokensForUser", websiteId, userId });
  }

  async consumeTokenRateLimit(
    tokenId: string,
    limitPerMinute: number,
    nowMs: number,
  ): Promise<RateLimitDecision> {
    return this.runWrite({ op: "consumeTokenRateLimit", tokenId, limitPerMinute, nowMs });
  }

  async consumeRateLimitBucket(
    bucketKey: string,
    limit: number,
    windowMs: number,
    nowMs: number,
  ): Promise<RateLimitDecision> {
    return this.runWrite({ op: "consumeRateLimitBucket", bucketKey, limit, windowMs, nowMs });
  }

  async saveAuthSession(input: SaveAuthSessionInput): Promise<AuthSessionRecord> {
    return this.runWrite({ op: "saveAuthSession", input });
  }

  async findAuthSessionByTokenHash(
    tokenHash: string,
    kind?: AuthSessionKind,
  ): Promise<AuthSessionRecord | null> {
    const doc = await this.getFirst(this.tables.authSessions, "by_token_hash", {
      eq: [{ field: "tokenHash", value: tokenHash }],
    });
    if (!doc) return null;
    if (kind !== undefined && doc.kind !== kind) return null;
    return mapAuthSessionDoc(doc);
  }

  async listAuthSessionsByUserOrClient(filter: {
    userId?: string;
    clientId?: string;
    kind?: AuthSessionKind;
  }): Promise<AuthSessionRecord[]> {
    let docs: any[] = [];
    if (filter.userId !== undefined) {
      const eqList: Array<{ field: string; value: string }> = [
        { field: "userId", value: filter.userId },
      ];
      if (filter.kind !== undefined) eqList.push({ field: "kind", value: filter.kind });
      docs = this.db
        ? await buildIndexedQuery(this.db, this.tables.authSessions, "by_user_kind", {
            eq: eqList,
          }).collect()
        : await this.collectAllPages(this.tables.authSessions, "by_user_kind", { eq: eqList });
    } else if (filter.clientId !== undefined) {
      const eqList: Array<{ field: string; value: string }> = [
        { field: "clientId", value: filter.clientId },
      ];
      if (filter.kind !== undefined) eqList.push({ field: "kind", value: filter.kind });
      docs = this.db
        ? await buildIndexedQuery(this.db, this.tables.authSessions, "by_client_kind", {
            eq: eqList,
          }).collect()
        : await this.collectAllPages(this.tables.authSessions, "by_client_kind", { eq: eqList });
    }
    return docs
      .filter((d) => {
        if (filter.userId !== undefined && d.userId !== filter.userId) return false;
        if (filter.clientId !== undefined && d.clientId !== filter.clientId) return false;
        if (filter.kind !== undefined && d.kind !== filter.kind) return false;
        return true;
      })
      .map(mapAuthSessionDoc)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async consumeOAuthCode(
    codeHash: string,
    nowMs: number,
  ): Promise<ConsumeOAuthCodeResult> {
    return this.runWrite({ op: "consumeOAuthCode", codeHash, nowMs });
  }

  async rotateOAuthRefreshToken(input: {
    refreshTokenHash: string;
    newAccessTokenHash: string;
    newRefreshTokenHash: string;
    accessExpiresAt: number;
    refreshExpiresAt: number;
    nowMs: number;
  }): Promise<{
    status: "ok" | "reused_revoked" | "expired" | "missing";
    accessSession?: AuthSessionRecord;
    refreshSession?: AuthSessionRecord;
  }> {
    return this.runWrite({ op: "rotateOAuthRefreshToken", input });
  }

  async revokeAuthSession(filter: {
    sessionId?: string;
    tokenHash?: string;
    userId?: string;
    clientId?: string;
    consentId?: string;
    tokenFamilyId?: string;
  }): Promise<{ revokedCount: number }> {
    return this.runWrite({ op: "revokeAuthSession", filter });
  }

  async recordOAuthWriteIdempotency(
    input: OAuthWriteIdempotencyInput,
  ): Promise<{
    status: "recorded" | "replay" | "conflict";
    cachedResultJson?: string;
  }> {
    return this.runWrite({ op: "recordOAuthWriteIdempotency", input });
  }

  async purgeExpiredAuthSessions(
    nowMs: number,
    opts?: { kinds?: AuthSessionKind[]; limit?: number },
  ): Promise<{ deletedCount: number }> {
    return this.runWrite({ op: "purgeExpiredAuthSessions", nowMs, opts });
  }

  async ingestBatch(batch: IngestBatchInput): Promise<IngestBatchResult> {
    return this.runWrite({ op: "ingestBatch", batch });
  }

  async scanDailyRollupsPage(
    websiteId: string,
    filter?: { kinds?: DailyRollupKind[]; startAt?: number; endAtExclusive?: number },
    cursor?: string | null,
    limit = 100,
  ): Promise<{ rows: DailyRollupRecord[]; nextCursor: string | null; isDone: boolean }> {
    const safeLimit = Math.max(1, Math.min(limit, 500));
    const singleKind = filter?.kinds && filter.kinds.length === 1 ? filter.kinds[0] : undefined;
    const eq: IndexFilterSpec["eq"] = [{ field: "websiteId", value: websiteId }];
    if (singleKind) {
      eq.push({ field: "kind", value: singleKind });
    }
    const res = await this.readPage(
      this.tables.dailyRollups,
      "by_site_rollup_key",
      { eq },
      cursor ?? null,
      safeLimit,
    );

    const rows = res.page
      .filter((doc) => {
        if (filter?.kinds && filter.kinds.length > 0 && !filter.kinds.includes(doc.kind)) {
          return false;
        }
        if (filter?.startAt !== undefined && doc.endAtExclusive <= filter.startAt) return false;
        if (filter?.endAtExclusive !== undefined && doc.startAt >= filter.endAtExclusive) {
          return false;
        }
        return true;
      })
      .map(mapDailyRollupDoc);

    return {
      rows,
      nextCursor: res.isDone ? null : res.continueCursor,
      isDone: res.isDone,
    };
  }

  async upsertDailyRollups(websiteId: string, rows: UpsertDailyRollupInput[]): Promise<void> {
    if (rows.length === 0) return;
    const MAX_DOCS_PER_CHUNK = 100;
    const MAX_BYTES_PER_CHUNK = 1_800_000;

    let chunk: Array<Omit<UpsertDailyRollupInput, "blobBytes"> & { blobBytes: ArrayBuffer | null }> = [];
    let chunkBytes = 0;

    for (const row of rows) {
      const encodedBlob = toArrayBuffer(row.blobBytes);
      const estBytes =
        (encodedBlob?.byteLength ?? 0) +
        row.metricsJson.length +
        (row.archiveMetricsJson?.length ?? 0) +
        512;

      if (
        chunk.length > 0 &&
        (chunk.length >= MAX_DOCS_PER_CHUNK || chunkBytes + estBytes > MAX_BYTES_PER_CHUNK)
      ) {
        await this.runWrite({ op: "upsertRollupsChunk", websiteId, rows: chunk });
        chunk = [];
        chunkBytes = 0;
      }

      const { blobBytes: _orig, ...rest } = row;
      chunk.push({ ...rest, blobBytes: encodedBlob });
      chunkBytes += estBytes;
    }

    if (chunk.length > 0) {
      await this.runWrite({ op: "upsertRollupsChunk", websiteId, rows: chunk });
    }
  }

  async invalidateSiteRollups(
    websiteId: string,
    filter?: { kinds?: DailyRollupKind[]; nativeOnly?: boolean },
  ): Promise<{ invalidatedCount: number }> {
    const idsToDelete: string[] = [];
    let cursor: string | null = null;
    let isDone = false;

    while (!isDone) {
      const page = await this.readPage(
        this.tables.dailyRollups,
        "by_site_rollup_key",
        { eq: [{ field: "websiteId", value: websiteId }] },
        cursor,
        500,
      );
      for (const doc of page.page) {
        if (filter?.kinds && filter.kinds.length > 0 && !filter.kinds.includes(doc.kind)) {
          continue;
        }
        if (filter?.nativeOnly && doc.importRunId !== null && doc.importRunId !== undefined) {
          continue;
        }
        idsToDelete.push(String(doc._id));
      }
      isDone = page.isDone;
      cursor = page.continueCursor;
    }

    const shouldResetWatermark =
      !filter?.kinds ||
      filter.kinds.length === 0 ||
      filter.kinds.includes("site_day") ||
      filter.kinds.includes("dirty_day");
    if (shouldResetWatermark) {
      await this.runWrite({ op: "resetSiteRollupWatermark", websiteId });
    }

    let invalidatedCount = 0;
    for (const chunk of chunkItems(idsToDelete, 200)) {
      const res = await this.runWrite<{ deleted: number }>({
        op: "deleteDocsByIds",
        tableName: this.tables.dailyRollups,
        ids: chunk,
      });
      invalidatedCount += res.deleted;
    }

    return { invalidatedCount };
  }

  async deleteImportRunData(
    websiteId: string,
    importRunId: string,
  ): Promise<{
    deletedEvents: number;
    deletedSessions: number;
    deletedVisitors: number;
    deletedRollups: number;
  }> {
    let deletedEvents = 0;
    let deletedSessions = 0;
    let deletedVisitors = 0;
    let deletedRollups = 0;

    while (true) {
      const pageDocs = this.db
        ? await buildIndexedQuery(this.db, this.tables.events, "by_site_import_run", {
            eq: [
              { field: "websiteId", value: websiteId },
              { field: "importRunId", value: importRunId },
            ],
          }).take(200)
        : (
            await this.readPage(
              this.tables.events,
              "by_site_import_run",
              {
                eq: [
                  { field: "websiteId", value: websiteId },
                  { field: "importRunId", value: importRunId },
                ],
              },
              null,
              200,
            )
          ).page;
      if (pageDocs.length === 0) break;
      const eventDocs = pageDocs.map((d) => ({
        id: String(d._id),
        eventKey: d.eventKey as string,
      }));
      const res = await this.runWrite<{ deleted: number }>({
        op: "deleteEventsChunk",
        websiteId,
        eventDocs,
      });
      deletedEvents += res.deleted;
    }

    while (true) {
      const pageDocs = this.db
        ? await buildIndexedQuery(this.db, this.tables.visitorSessions, "by_site_import_run", {
            eq: [
              { field: "websiteId", value: websiteId },
              { field: "importRunId", value: importRunId },
            ],
          }).take(200)
        : (
            await this.readPage(
              this.tables.visitorSessions,
              "by_site_import_run",
              {
                eq: [
                  { field: "websiteId", value: websiteId },
                  { field: "importRunId", value: importRunId },
                ],
              },
              null,
              200,
            )
          ).page;
      if (pageDocs.length === 0) break;
      const ids = pageDocs.map((d) => String(d._id));
      const res = await this.runWrite<{ deleted: number }>({
        op: "deleteDocsByIds",
        tableName: this.tables.visitorSessions,
        ids,
      });
      deletedSessions += res.deleted;
    }

    const importedVisitorDocs = await this.collectAllPages(
      this.tables.visitors,
      "by_site_import_run",
      {
        eq: [
          { field: "websiteId", value: websiteId },
          { field: "importRunId", value: importRunId },
        ],
      },
      200,
    );
    const importedVisitorIds = importedVisitorDocs.map((v) => ({
      id: String(v._id),
      visitorId: v.visitorId as string,
    }));

    const orphanDocIds: string[] = [];
    for (const chunk of chunkItems(importedVisitorIds, 32)) {
      const results = await Promise.all(
        chunk.map(async (v) => {
          const [hasEv, hasSess] = await Promise.all([
            this.getFirst(this.tables.events, "by_site_visitor_occurred", {
              eq: [
                { field: "websiteId", value: websiteId },
                { field: "visitorId", value: v.visitorId },
              ],
            }),
            this.getFirst(this.tables.visitorSessions, "by_site_visitor_start", {
              eq: [
                { field: "websiteId", value: websiteId },
                { field: "visitorId", value: v.visitorId },
              ],
            }),
          ]);
          return !hasEv && !hasSess ? v.id : null;
        }),
      );
      for (const id of results) {
        if (id) orphanDocIds.push(id);
      }
    }

    for (let i = 0; i < orphanDocIds.length; i += 200) {
      const res = await this.runWrite<{ deleted: number }>({
        op: "deleteDocsByIds",
        tableName: this.tables.visitors,
        ids: orphanDocIds.slice(i, i + 200),
      });
      deletedVisitors += res.deleted;
    }

    while (true) {
      const pageDocs = this.db
        ? await buildIndexedQuery(this.db, this.tables.dailyRollups, "by_site_import_run", {
            eq: [
              { field: "websiteId", value: websiteId },
              { field: "importRunId", value: importRunId },
            ],
          }).take(200)
        : (
            await this.readPage(
              this.tables.dailyRollups,
              "by_site_import_run",
              {
                eq: [
                  { field: "websiteId", value: websiteId },
                  { field: "importRunId", value: importRunId },
                ],
              },
              null,
              200,
            )
          ).page;
      if (pageDocs.length === 0) break;
      const res = await this.runWrite<{ deleted: number }>({
        op: "deleteDocsByIds",
        tableName: this.tables.dailyRollups,
        ids: pageDocs.map((d) => String(d._id)),
      });
      deletedRollups += res.deleted;
    }

    return { deletedEvents, deletedSessions, deletedVisitors, deletedRollups };
  }

  async linkVisitorToExternalUser(
    input: LinkVisitorInput,
  ): Promise<{ visitor: VisitorRecord; action: "created" | "updated" | "unchanged" }> {
    return this.runWrite({ op: "linkVisitorToExternalUser", input });
  }

  async getVisitor(websiteId: string, visitorId: string): Promise<VisitorRecord | null> {
    const doc = await this.getFirst(this.tables.visitors, "by_site_visitor", {
      eq: [
        { field: "websiteId", value: websiteId },
        { field: "visitorId", value: visitorId },
      ],
    });
    return doc ? mapVisitorDoc(doc) : null;
  }

  async getVisitorsByIds(
    websiteId: string,
    visitorIds: string[],
  ): Promise<Record<string, VisitorRecord>> {
    const uniqueIds = [...new Set(visitorIds.filter(Boolean))];
    const out: Record<string, VisitorRecord> = {};
    for (const chunk of chunkItems(uniqueIds, 32)) {
      const batches = await this.readBatch(
        chunk.map((vid) => ({
          tableName: this.tables.visitors,
          indexName: "by_site_visitor",
          spec: {
            eq: [
              { field: "websiteId", value: websiteId },
              { field: "visitorId", value: vid },
            ],
          },
          maxItems: 1,
        })),
      );
      for (let i = 0; i < chunk.length; i++) {
        const doc = batches[i]?.[0];
        if (doc) out[chunk[i]] = mapVisitorDoc(doc);
      }
    }
    return out;
  }

  async findVisitorsByExternalUserIds(
    websiteId: string,
    externalUserIds: string[],
    limitPerUser = 10,
  ): Promise<VisitorRecord[]> {
    const uniqueIds = [...new Set(externalUserIds.filter(Boolean))];
    const out: VisitorRecord[] = [];
    for (const chunk of chunkItems(uniqueIds, 32)) {
      const batches = await Promise.all(
        chunk.map((extId) =>
          this.collectAllPages(this.tables.visitors, "by_site_external_user", {
            eq: [
              { field: "websiteId", value: websiteId },
              { field: "externalUserId", value: extId },
            ],
          }),
        ),
      );
      for (const docs of batches) {
        const mapped = docs
          .map(mapVisitorDoc)
          .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
          .slice(0, limitPerUser);
        out.push(...mapped);
      }
    }
    return out;
  }

  async softDeleteGoals(filter: DeleteGoalsFilter): Promise<{ deletedCount: number }> {
    const eq: IndexFilterSpec["eq"] = [
      { field: "websiteId", value: filter.websiteId },
      { field: "kind", value: "goal" },
    ];
    let indexName = "by_site_kind_occurred";
    if (filter.name !== undefined) {
      eq.push({ field: "name", value: filter.name });
      indexName = "by_site_kind_name_occurred";
    }
    const spec: IndexFilterSpec = {
      eq,
      ...(filter.startAt !== undefined
        ? { gte: { field: "occurredAt", value: filter.startAt } }
        : {}),
      ...(filter.endAtExclusive !== undefined
        ? { lt: { field: "occurredAt", value: filter.endAtExclusive } }
        : {}),
    };

    const processPageDocs = async (docs: any[]) => {
      const eventIds: string[] = [];
      const sessionIds: string[] = [];
      const occurredAts: number[] = [];
      for (const doc of docs) {
        if (doc.source !== "public_api" || doc.deletedAt !== null) continue;
        if (filter.visitorId !== undefined && doc.visitorId !== filter.visitorId) continue;
        eventIds.push(String(doc._id));
        if (doc.sessionId) sessionIds.push(doc.sessionId);
        occurredAts.push(doc.occurredAt);
      }
      if (eventIds.length === 0) return 0;
      const res = await this.runWrite<{ deletedCount: number }>({
        op: "patchEventsDeleted",
        websiteId: filter.websiteId,
        eventIds,
        deletedAt: filter.deletedAt,
        sessionIds,
        occurredAts,
      });
      return res.deletedCount;
    };

    if (this.db) {
      const docs = await buildIndexedQuery(this.db, this.tables.events, indexName, spec).collect();
      let deletedCount = 0;
      for (let i = 0; i < docs.length; i += 200) {
        deletedCount += await processPageDocs(docs.slice(i, i + 200));
      }
      return { deletedCount };
    }

    let cursor: string | null = null;
    let isDone = false;
    let deletedCount = 0;
    while (!isDone) {
      const page = await this.readPage(this.tables.events, indexName, spec, cursor, 200);
      deletedCount += await processPageDocs(page.page);
      isDone = page.isDone;
      cursor = page.continueCursor;
    }

    return { deletedCount };
  }

  async softDeletePayments(filter: DeletePaymentsFilter): Promise<{ deletedCount: number }> {
    const indexName = filter.paymentId !== undefined ? "by_site_payment" : "by_site_occurred";
    const eq: IndexFilterSpec["eq"] = [{ field: "websiteId", value: filter.websiteId }];
    if (filter.paymentId !== undefined) {
      eq.push({ field: "paymentId", value: filter.paymentId });
    }
    const spec: IndexFilterSpec = {
      eq,
      ...(filter.paymentId === undefined && filter.startAt !== undefined
        ? { gte: { field: "occurredAt", value: filter.startAt } }
        : {}),
      ...(filter.paymentId === undefined && filter.endAtExclusive !== undefined
        ? { lt: { field: "occurredAt", value: filter.endAtExclusive } }
        : {}),
    };

    const processPageDocs = async (docs: any[]) => {
      const eventIds: string[] = [];
      const sessionIds: string[] = [];
      const occurredAts: number[] = [];
      for (const doc of docs) {
        if (doc.deletedAt !== null) continue;
        if (doc.kind !== "capture" && doc.kind !== "refund") continue;
        if (filter.visitorId !== undefined && doc.visitorId !== filter.visitorId) continue;
        if (filter.startAt !== undefined && doc.occurredAt < filter.startAt) continue;
        if (filter.endAtExclusive !== undefined && doc.occurredAt >= filter.endAtExclusive) {
          continue;
        }
        eventIds.push(String(doc._id));
        if (doc.sessionId) sessionIds.push(doc.sessionId);
        occurredAts.push(doc.occurredAt);
      }
      if (eventIds.length === 0) return 0;
      const res = await this.runWrite<{ deletedCount: number }>({
        op: "patchEventsDeleted",
        websiteId: filter.websiteId,
        eventIds,
        deletedAt: filter.deletedAt,
        sessionIds,
        occurredAts,
      });
      return res.deletedCount;
    };

    if (this.db) {
      const docs = await buildIndexedQuery(this.db, this.tables.events, indexName, spec).collect();
      let deletedCount = 0;
      for (let i = 0; i < docs.length; i += 200) {
        deletedCount += await processPageDocs(docs.slice(i, i + 200));
      }
      return { deletedCount };
    }

    let cursor: string | null = null;
    let isDone = false;
    let deletedCount = 0;
    while (!isDone) {
      const page = await this.readPage(this.tables.events, indexName, spec, cursor, 200);
      deletedCount += await processPageDocs(page.page);
      isDone = page.isDone;
      cursor = page.continueCursor;
    }

    return { deletedCount };
  }

  async reconcileCapture(input: ReconcileCaptureInput): Promise<ReconcileCaptureResult> {
    return this.runWrite({ op: "reconcileCapture", input });
  }

  async matchRefundsToCapture(
    websiteId: string,
    paymentId: string,
    attribution: CaptureAttributionSnapshot,
  ): Promise<number> {
    return this.runWrite({ op: "matchRefundsToCapture", websiteId, paymentId, attribution });
  }

  async createCheckoutSnapshot(input: CreateCheckoutInput): Promise<CheckoutSnapshotRecord> {
    return this.runWrite({ op: "createCheckoutSnapshot", input });
  }

  async findCheckoutSnapshot(
    websiteId: string,
    checkoutIdOrRef: string,
  ): Promise<CheckoutSnapshotRecord | null> {
    const byId = await this.getFirst(this.tables.checkouts, "by_site_checkout", {
      eq: [
        { field: "websiteId", value: websiteId },
        { field: "checkoutId", value: checkoutIdOrRef },
      ],
    });
    if (byId) return mapCheckoutDoc(byId);
    const byRef = await this.getFirst(this.tables.checkouts, "by_site_ext_ref", {
      eq: [
        { field: "websiteId", value: websiteId },
        { field: "externalCheckoutRef", value: checkoutIdOrRef },
      ],
    });
    return byRef ? mapCheckoutDoc(byRef) : null;
  }

  private async loadEffectiveEvents(
    websiteId: string,
    opts: {
      startAt?: number | null;
      endAtExclusive?: number | null;
      asOf?: number;
      visitorIds?: string[];
      kind?: EventKind;
    },
  ): Promise<EventRecord[]> {
    const asOf = opts.asOf;
    const rawDocsMap = new Map<string, any>();

    if (opts.visitorIds && opts.visitorIds.length > 0) {
      const uniqueVisitors = [...new Set(opts.visitorIds.filter(Boolean))];
      const missingKeys = new Set<string>();
      for (const chunk of chunkItems(uniqueVisitors, 32)) {
        const [evBatches, ctxBatches] = await Promise.all([
          this.readBatch(
            chunk.map((vid) => ({
              tableName: this.tables.events,
              indexName: "by_site_visitor_occurred",
              spec: {
                eq: [
                  { field: "websiteId", value: websiteId },
                  { field: "visitorId", value: vid },
                ],
                ...(opts.startAt !== null && opts.startAt !== undefined
                  ? { gte: { field: "occurredAt", value: opts.startAt } }
                  : {}),
                ...(opts.endAtExclusive !== null && opts.endAtExclusive !== undefined
                  ? { lt: { field: "occurredAt", value: opts.endAtExclusive } }
                  : {}),
              },
            })),
          ),
          asOf !== undefined
            ? this.readBatch(
                chunk.map((vid) => ({
                  tableName: this.tables.eventContexts,
                  indexName: "by_site_visitor_received",
                  spec: {
                    eq: [
                      { field: "websiteId", value: websiteId },
                      { field: "visitorId", value: vid },
                    ],
                    lte: { field: "contextReceivedAt", value: asOf },
                  },
                })),
              )
            : Promise.resolve([] as any[][]),
        ]);
        for (let i = 0; i < chunk.length; i++) {
          for (const d of evBatches[i] ?? []) rawDocsMap.set(d.eventKey, d);
          for (const cd of ctxBatches[i] ?? []) {
            if (!rawDocsMap.has(cd.eventKey)) missingKeys.add(cd.eventKey);
          }
        }
      }
      if (missingKeys.size > 0) {
        for (const keyChunk of chunkItems([...missingKeys], 32)) {
          const batchResults = await this.readBatch(
            keyChunk.map((eventKey) => ({
              tableName: this.tables.events,
              indexName: "by_site_key",
              spec: {
                eq: [
                  { field: "websiteId", value: websiteId },
                  { field: "eventKey", value: eventKey },
                ],
              },
              maxItems: 1,
            })),
          );
          for (const docs of batchResults) {
            const evDoc = docs[0];
            if (evDoc) rawDocsMap.set(evDoc.eventKey, evDoc);
          }
        }
      }
    } else if (opts.kind !== undefined) {
      const docs = await this.collectAllPages(this.tables.events, "by_site_kind_occurred", {
        eq: [
          { field: "websiteId", value: websiteId },
          { field: "kind", value: opts.kind },
        ],
        ...(opts.startAt !== null && opts.startAt !== undefined
          ? { gte: { field: "occurredAt", value: opts.startAt } }
          : {}),
        ...(opts.endAtExclusive !== null && opts.endAtExclusive !== undefined
          ? { lt: { field: "occurredAt", value: opts.endAtExclusive } }
          : {}),
      });
      for (const d of docs) rawDocsMap.set(d.eventKey, d);
    } else if (
      (opts.startAt !== null && opts.startAt !== undefined) ||
      (opts.endAtExclusive !== null && opts.endAtExclusive !== undefined)
    ) {
      const docs = await this.collectAllPages(this.tables.events, "by_site_occurred", {
        eq: [{ field: "websiteId", value: websiteId }],
        ...(opts.startAt !== null && opts.startAt !== undefined
          ? { gte: { field: "occurredAt", value: opts.startAt } }
          : {}),
        ...(opts.endAtExclusive !== null && opts.endAtExclusive !== undefined
          ? { lt: { field: "occurredAt", value: opts.endAtExclusive } }
          : {}),
      });
      for (const d of docs) rawDocsMap.set(d.eventKey, d);
    } else if (asOf !== undefined) {
      const docs = await this.collectAllPages(this.tables.events, "by_site_received", {
        eq: [{ field: "websiteId", value: websiteId }],
        lte: { field: "receivedAt", value: asOf },
      });
      for (const d of docs) rawDocsMap.set(d.eventKey, d);
    } else {
      const docs = await this.collectAllPages(this.tables.events, "by_site_occurred", {
        eq: [{ field: "websiteId", value: websiteId }],
      });
      for (const d of docs) rawDocsMap.set(d.eventKey, d);
    }

    const out: EventRecord[] = [];
    const eligibleDocs: any[] = [];
    for (const doc of rawDocsMap.values()) {
      if (opts.kind !== undefined && doc.kind !== opts.kind) continue;
      if (opts.startAt !== null && opts.startAt !== undefined && doc.occurredAt < opts.startAt) {
        continue;
      }
      if (
        opts.endAtExclusive !== null &&
        opts.endAtExclusive !== undefined &&
        doc.occurredAt >= opts.endAtExclusive
      ) {
        continue;
      }

      if (asOf !== undefined) {
        if (doc.receivedAt > asOf) continue;
        if (doc.deletedAt !== null && doc.deletedAt !== undefined && doc.deletedAt <= asOf) {
          continue;
        }
        eligibleDocs.push(doc);
      } else {
        if (doc.deletedAt !== null && doc.deletedAt !== undefined) continue;
        out.push(mapEventDoc(doc));
      }
    }

    if (asOf !== undefined && eligibleDocs.length > 0) {
      const visitorSet =
        opts.visitorIds && opts.visitorIds.length > 0 ? new Set(opts.visitorIds) : null;
      const mutatedDocs: any[] = [];
      for (const doc of eligibleDocs) {
        const lastCtxAt = doc.contextReceivedAt ?? doc.receivedAt;
        const needsFold =
          lastCtxAt > asOf || (doc.eligibilityReceivedAt != null && doc.eligibilityReceivedAt > asOf);
        if (!needsFold) {
          const ev = mapEventDoc(doc);
          if (visitorSet && (!ev.visitorId || !visitorSet.has(ev.visitorId))) continue;
          out.push(ev);
        } else {
          mutatedDocs.push(doc);
        }
      }
      for (const chunk of chunkItems(mutatedDocs, 32)) {
        const ctxBatches = await this.readBatch(
          chunk.map((doc) => ({
            tableName: this.tables.eventContexts,
            indexName: "by_site_event_received",
            spec: {
              eq: [
                { field: "websiteId", value: websiteId },
                { field: "eventKey", value: doc.eventKey },
              ],
              lte: { field: "contextReceivedAt", value: asOf },
            },
          })),
        );
        for (let i = 0; i < chunk.length; i++) {
          const folded = foldEventContextsAtAsOf(
            mapEventDoc(chunk[i]),
            (ctxBatches[i] ?? []).map(mapEventContextDoc),
            asOf,
          );
          if (visitorSet && (!folded.visitorId || !visitorSet.has(folded.visitorId))) continue;
          out.push(folded);
        }
      }
    }

    return out;
  }

  private async loadSessionsForEvents(
    websiteId: string,
    events: readonly EventRecord[],
  ): Promise<Map<string, VisitorSessionRecord>> {
    const sessionIds = [
      ...new Set(events.map((e) => e.sessionId).filter((s): s is string => Boolean(s))),
    ];
    const out = new Map<string, VisitorSessionRecord>();
    for (const chunk of chunkItems(sessionIds, 32)) {
      const batchDocs = await this.readBatch(
        chunk.map((sid) => ({
          tableName: this.tables.visitorSessions,
          indexName: "by_site_session",
          spec: {
            eq: [
              { field: "websiteId", value: websiteId },
              { field: "sessionId", value: sid },
            ],
          },
          maxItems: 1,
        })),
      );
      for (let i = 0; i < chunk.length; i++) {
        const doc = batchDocs[i]?.[0];
        if (doc) out.set(chunk[i], mapSessionDoc(doc));
      }
    }
    return out;
  }

  private computeGoalSeriesFromEvents(
    events: readonly EventRecord[],
    calendar: ReturnType<typeof reportCalendar>,
    slots: readonly ReportSeriesPoint[],
    startAt: number,
    endAtExclusive: number,
  ): Record<string, Array<{ at: number; visitors: number; completions: number }>> {
    const goalBuckets = new Map<
      string,
      { visitors: Array<Set<string>>; completions: number[] }
    >();
    for (const ev of events) {
      if (ev.kind === "crawler" || ev.kind === "identify") continue;
      if (ev.occurredAt < startAt || ev.occurredAt >= endAtExclusive) continue;
      const goalKey =
        ev.kind === "goal" && ev.name
          ? ev.name
          : ev.kind === "capture" && ev.conversionEligible
            ? "@payment"
            : null;
      if (!goalKey) continue;
      const slotIdx = calendar.index(ev.occurredAt);
      if (slotIdx < 0 || slotIdx >= slots.length) continue;
      let gb = goalBuckets.get(goalKey);
      if (!gb) {
        gb = {
          visitors: slots.map(() => new Set<string>()),
          completions: slots.map(() => 0),
        };
        goalBuckets.set(goalKey, gb);
      }
      gb.completions[slotIdx] += 1;
      if (ev.visitorId) gb.visitors[slotIdx].add(ev.visitorId);
    }
    const goalSeries: Record<string, Array<{ at: number; visitors: number; completions: number }>> = {};
    for (const [goalName, gb] of goalBuckets) {
      goalSeries[goalName] = slots.map((pt, idx) => ({
        at: pt.startAt,
        visitors: gb.visitors[idx].size,
        completions: gb.completions[idx],
      }));
    }
    return goalSeries;
  }

  private async evaluateLiveWindow(
    query: ReportWindowQuery,
    events: readonly EventRecord[],
    sessionsById: ReadonlyMap<string, VisitorSessionRecord> | null,
  ): Promise<{
    summary: ReportSummaryTotals;
    series: ReportSeriesPoint[];
    breakdowns: Record<string, BreakdownItem[]>;
    breakdownSets: Map<string, Map<string, { visitors: Set<string>; customers: Set<string> }>>;
    breakdownSessionAggs: Map<
      string,
      Map<string, { sessions: number; bounces: number; durationMsSum: number }>
    >;
    goalSeries: Record<string, Array<{ at: number; visitors: number; completions: number }>>;
    currencyBuckets: CurrencyDayBucket[];
    unmappedCurrencyDays: UnmappedCurrencyDay[];
    visitorHashes: {
      all: Set<string>;
      customer: Set<string>;
      newVisitor: Set<string>;
      returningVisitor: Set<string>;
    };
  }> {
    const includeRenewalRevenue = query.includeRenewalRevenue ?? true;
    const revenueMetric = query.revenueMetric ?? "net";
    const interval = query.interval ?? "day";
    const calendar = reportCalendar(
      { interval, timezone: query.timezone },
      query.startAt,
      query.endAtExclusive,
    );

    const goalMatcher = buildGoalFilterMatcher(query.filters);
    const summaryGoalVisitors = new Set<string>();
    let summaryGoalCompletions = 0;

    const cohort = evaluateCohortVisitors(
      events,
      query.filters,
      query.startAt,
      query.endAtExclusive,
    );

    const windowed = events.filter((ev) => {
      if (ev.kind === "crawler" || ev.kind === "identify") return false;
      if (ev.occurredAt < query.startAt || ev.occurredAt >= query.endAtExclusive) return false;
      if (cohort !== null && (!ev.visitorId || !cohort.has(ev.visitorId))) return false;
      return true;
    });

    const series: ReportSeriesPoint[] = calendar.slots.map((slotStart, idx) => ({
      ...emptySummaryTotals(query.currency),
      startAt: slotStart,
      endAtExclusive:
        idx + 1 < calendar.slots.length ? calendar.slots[idx + 1] : query.endAtExclusive,
      dateKey: formatDateInZone(slotStart, query.timezone),
    }));

    const summaryBase = emptySummaryTotals(query.currency);
    const visitorStats = new Map<string, { minOrd: number | null; isCustomer: boolean }>();
    const bucketVisitorStats = series.map(
      () => new Map<string, { minOrd: number | null; isCustomer: boolean }>(),
    );
    const sessionGroups = new Map<
      string,
      {
        firstAt: number;
        lastAt: number;
        pv: number;
        goals: number;
        eligibleCaptures: number;
        maxElapsedMs: number;
      }
    >();
    const slotSessionIds = series.map(() => new Set<string>());

    const currencyBucketMap = new Map<string, CurrencyDayBucket>();
    const unmappedMap = new Map<string, UnmappedCurrencyDay>();

    const breakdownDims =
      query.fields && query.fields.length > 0
        ? query.fields.filter((f) => (DEFAULT_BREAKDOWN_DIMENSIONS as readonly string[]).includes(f))
        : [...DEFAULT_BREAKDOWN_DIMENSIONS];

    const pageGoalMap = new Map<string, { visitors: Set<string>; completions: number }>();
    const bdMaps = new Map<
      string,
      Map<
        string,
        {
          visitors: Set<string>;
          sessions: Set<string>;
          customers: Set<string>;
          goalVisitors: Set<string>;
          goalCompletions: number;
          pageviews: number;
          events: number;
          payments: number;
          grossMinor: number;
          refundsMinor: number;
        }
      >
    >();
    for (const d of breakdownDims) bdMaps.set(d, new Map());

    const recordBreakdown = (
      dim: string,
      val: string | null | undefined,
      ev: EventRecord,
      resolvedMinor: number,
      isGoalMatch: boolean,
    ) => {
      const m = bdMaps.get(dim);
      if (!m || !val) return;
      let entry = m.get(val);
      if (!entry) {
        entry = {
          visitors: new Set(),
          sessions: new Set(),
          customers: new Set(),
          goalVisitors: new Set(),
          goalCompletions: 0,
          pageviews: 0,
          events: 0,
          payments: 0,
          grossMinor: 0,
          refundsMinor: 0,
        };
        m.set(val, entry);
      }
      if (ev.visitorId) entry.visitors.add(ev.visitorId);
      if (ev.sessionId) entry.sessions.add(ev.sessionId);
      entry.events += 1;
      if (ev.kind === "pageview") entry.pageviews += 1;
      if (isGoalMatch) {
        entry.goalCompletions += 1;
        if (ev.visitorId) entry.goalVisitors.add(ev.visitorId);
      }
      if (ev.kind === "capture" && ev.conversionEligible) {
        entry.payments += 1;
        if (includeRenewalRevenue || !ev.isRenewal) {
          entry.grossMinor += resolvedMinor;
        }
        if (ev.visitorId) entry.customers.add(ev.visitorId);
      } else if (ev.kind === "refund") {
        if (includeRenewalRevenue || !ev.isRenewal) {
          entry.refundsMinor += resolvedMinor;
        }
      }
    };

    for (const ev of windowed) {
      const slotIdx = calendar.index(ev.occurredAt);
      const pt = slotIdx >= 0 && slotIdx < series.length ? series[slotIdx] : null;
      const isGoalMatch = goalMatcher ? goalMatcher(ev) : false;
      if (isGoalMatch) {
        summaryGoalCompletions += 1;
        if (ev.visitorId) summaryGoalVisitors.add(ev.visitorId);
        if (ev.path && breakdownDims.includes("page")) {
          let pge = pageGoalMap.get(ev.path);
          if (!pge) {
            pge = { visitors: new Set(), completions: 0 };
            pageGoalMap.set(ev.path, pge);
          }
          pge.completions += 1;
          if (ev.visitorId) pge.visitors.add(ev.visitorId);
        }
      }

      let resolvedMinor = 0;
      if (ev.kind === "capture" || ev.kind === "refund") {
        const fx = resolveEventMinorAmount(
          ev,
          query.currency,
          query.timezone,
          query.fxRatesByCurrencyDay,
        );
        if (fx.mapped) {
          resolvedMinor = fx.amountMinor;
        } else {
          const bkKey = `${fx.currency}:${fx.dateKey}`;
          unmappedMap.set(bkKey, { currency: fx.currency, dateKey: fx.dateKey });
          const cb = currencyBucketMap.get(bkKey) ?? {
            bucketKey: bkKey,
            dateKey: fx.dateKey,
            currency: fx.currency,
            grossMinor: 0,
            refundsMinor: 0,
            renewalMinor: 0,
            renewalRefundsMinor: 0,
          };
          if (ev.kind === "capture") {
            cb.grossMinor += fx.rawAmountMinor;
            if (ev.isRenewal) cb.renewalMinor += fx.rawAmountMinor;
          } else {
            cb.refundsMinor += fx.rawAmountMinor;
            if (ev.isRenewal) cb.renewalRefundsMinor += fx.rawAmountMinor;
          }
          currencyBucketMap.set(bkKey, cb);
        }
      }

      if (ev.visitorId) {
        const st = visitorStats.get(ev.visitorId) ?? { minOrd: null, isCustomer: false };
        if (ev.visitOrdinal !== null && ev.visitOrdinal !== undefined) {
          st.minOrd = st.minOrd === null ? ev.visitOrdinal : Math.min(st.minOrd, ev.visitOrdinal);
        }
        if (ev.kind === "capture" && ev.conversionEligible) st.isCustomer = true;
        visitorStats.set(ev.visitorId, st);

        if (slotIdx >= 0 && slotIdx < bucketVisitorStats.length) {
          const bst = bucketVisitorStats[slotIdx].get(ev.visitorId) ?? {
            minOrd: null,
            isCustomer: false,
          };
          if (ev.visitOrdinal !== null && ev.visitOrdinal !== undefined) {
            bst.minOrd =
              bst.minOrd === null ? ev.visitOrdinal : Math.min(bst.minOrd, ev.visitOrdinal);
          }
          if (ev.kind === "capture" && ev.conversionEligible) bst.isCustomer = true;
          bucketVisitorStats[slotIdx].set(ev.visitorId, bst);
        }
      }

      const metaObj = parseJsonObject(ev.metadataJson);
      if (ev.sessionId) {
        const sg = sessionGroups.get(ev.sessionId) ?? {
          firstAt: ev.occurredAt,
          lastAt: ev.occurredAt,
          pv: 0,
          goals: 0,
          eligibleCaptures: 0,
          maxElapsedMs: 0,
        };
        sg.firstAt = Math.min(sg.firstAt, ev.occurredAt);
        sg.lastAt = Math.max(sg.lastAt, ev.occurredAt);
        const elapsedMs = parseElapsedMs(metaObj);
        if (elapsedMs > sg.maxElapsedMs) sg.maxElapsedMs = elapsedMs;
        if (ev.kind === "pageview") sg.pv++;
        else if (ev.kind === "goal") sg.goals++;
        else if (ev.kind === "capture" && ev.conversionEligible) sg.eligibleCaptures++;
        sessionGroups.set(ev.sessionId, sg);
        if (slotIdx >= 0 && slotIdx < slotSessionIds.length) {
          slotSessionIds[slotIdx].add(ev.sessionId);
        }
      }

      if (ev.kind === "pageview") {
        summaryBase.pageviews += 1;
        if (pt) pt.pageviews += 1;
      } else if (ev.kind === "capture" && ev.conversionEligible) {
        summaryBase.payments += 1;
        summaryBase.grossMinor += resolvedMinor;
        if (ev.isRenewal) {
          summaryBase.renewalPayments += 1;
          summaryBase.renewalMinor += resolvedMinor;
        }
        if (pt) {
          pt.payments += 1;
          pt.grossMinor += resolvedMinor;
          if (ev.isRenewal) {
            pt.renewalPayments += 1;
            pt.renewalMinor += resolvedMinor;
          }
        }
      } else if (ev.kind === "refund") {
        summaryBase.refundsMinor += resolvedMinor;
        if (ev.isRenewal) summaryBase.renewalRefundsMinor += resolvedMinor;
        if (pt) {
          pt.refundsMinor += resolvedMinor;
          if (ev.isRenewal) pt.renewalRefundsMinor += resolvedMinor;
        }
      }

      const dims = parseStringRecord(ev.dimensionsJson);
      const attr = parseStringRecord(ev.attributionJson);
      const meta = parseStringRecord(ev.metadataJson);

      recordBreakdown("channel", ev.channel, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("referrer", ev.referrer, ev, resolvedMinor, isGoalMatch);
      if (ev.kind === "pageview") recordBreakdown("page", ev.path, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("entryPage", ev.entryPath, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("hostname", ev.hostname, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("country", dims.country, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("region", dims.region, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("city", dims.city, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("browser", dims.browser, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("device", dims.device, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("os", dims.os, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("utm_source", attr.utm_source, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("utm_medium", attr.utm_medium, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("utm_campaign", attr.utm_campaign, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("utm_content", attr.utm_content, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("utm_term", attr.utm_term, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("via", attr.via, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("ref", attr.ref, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("source", attr.source, ev, resolvedMinor, isGoalMatch);
      recordBreakdown("campaign", attr.utm_campaign, ev, resolvedMinor, isGoalMatch);
      if (ev.kind === "outbound" && meta.protocol && meta.destination) {
        recordBreakdown("exitLink", `${meta.protocol}://${meta.destination}`, ev, resolvedMinor, isGoalMatch);
      }
      if (ev.kind === "goal" && ev.name) {
        recordBreakdown("goal", ev.name, ev, resolvedMinor, isGoalMatch);
      } else if (ev.kind === "capture" && ev.conversionEligible) {
        recordBreakdown("goal", "@payment", ev, resolvedMinor, isGoalMatch);
      }
    }

    const resolvedSessionStats = new Map<string, { bounced: boolean; durationMs: number }>();
    for (const [sid, sg] of sessionGroups) {
      const sess = query.asOf === undefined && sessionsById ? sessionsById.get(sid) : undefined;
      const spanDur = Math.max(0, sg.lastAt - sg.firstAt, sg.maxElapsedMs);
      const durationMs = sess ? Math.max(sess.durationMs, spanDur) : spanDur;
      const bounced = sess ? sess.bounced : computeBounced(sg.pv, sg.goals, sg.eligibleCaptures);
      resolvedSessionStats.set(sid, { bounced, durationMs });
      summaryBase.sessions += 1;
      if (bounced) summaryBase.bounces += 1;
      summaryBase.durationMsSum += durationMs;
    }

    for (let idx = 0; idx < series.length; idx++) {
      for (const sid of slotSessionIds[idx]) {
        const st = resolvedSessionStats.get(sid);
        if (!st) continue;
        series[idx].sessions += 1;
        if (st.bounced) series[idx].bounces += 1;
        series[idx].durationMsSum += st.durationMs;
      }
    }

    const visitorHashes = {
      all: new Set<string>(),
      customer: new Set<string>(),
      newVisitor: new Set<string>(),
      returningVisitor: new Set<string>(),
    };

    for (const [vid, st] of visitorStats) {
      const digest = await visitorAudienceDigestHex(query.websiteId, vid);
      visitorHashes.all.add(digest);
      summaryBase.visitors += 1;
      if (st.isCustomer) {
        summaryBase.customers += 1;
        visitorHashes.customer.add(digest);
      }
      if (st.minOrd === 1) {
        summaryBase.newVisitors += 1;
        visitorHashes.newVisitor.add(digest);
      } else if (st.minOrd !== null && st.minOrd > 1) {
        summaryBase.returningVisitors += 1;
        visitorHashes.returningVisitor.add(digest);
      } else {
        summaryBase.unknownVisitors += 1;
      }
    }

    for (let idx = 0; idx < series.length; idx++) {
      const pt = series[idx];
      for (const st of bucketVisitorStats[idx].values()) {
        pt.visitors += 1;
        if (st.isCustomer) pt.customers += 1;
        if (st.minOrd === 1) pt.newVisitors += 1;
        else if (st.minOrd !== null && st.minOrd > 1) pt.returningVisitors += 1;
        else pt.unknownVisitors += 1;
      }
      series[idx] = {
        ...finalizeSummaryRates(pt, { includeRenewalRevenue, revenueMetric }),
        startAt: pt.startAt,
        endAtExclusive: pt.endAtExclusive,
        dateKey: pt.dateKey,
      };
    }

    const breakdowns: Record<string, BreakdownItem[]> = {};
    const breakdownSets = new Map<
      string,
      Map<string, { visitors: Set<string>; customers: Set<string> }>
    >();
    const breakdownSessionAggs = new Map<
      string,
      Map<string, { sessions: number; bounces: number; durationMsSum: number }>
    >();
    for (const [dim, m] of bdMaps) {
      const dimSets = new Map<string, { visitors: Set<string>; customers: Set<string> }>();
      const dimSessAggs = new Map<
        string,
        { sessions: number; bounces: number; durationMsSum: number }
      >();
      breakdownSets.set(dim, dimSets);
      breakdownSessionAggs.set(dim, dimSessAggs);
      breakdowns[dim] = [...m.entries()]
        .map(([value, agg]) => {
          dimSets.set(value, { visitors: agg.visitors, customers: agg.customers });
          const visitors = agg.visitors.size;
          const customers = agg.customers.size;
          let sessCount = 0;
          let bounces = 0;
          let durationMsSum = 0;
          for (const sid of agg.sessions) {
            const st = resolvedSessionStats.get(sid);
            if (!st) continue;
            sessCount += 1;
            if (st.bounced) bounces += 1;
            durationMsSum += st.durationMs;
          }
          dimSessAggs.set(value, { sessions: sessCount, bounces, durationMsSum });
          const goalFields = goalMatcher
            ? dim === "page"
              ? {
                  goalVisitors: pageGoalMap.get(value)?.visitors.size ?? 0,
                  goalCompletions: pageGoalMap.get(value)?.completions ?? 0,
                }
              : {
                  goalVisitors: agg.goalVisitors.size,
                  goalCompletions: agg.goalCompletions,
                }
            : dim === "goal"
              ? { goalVisitors: visitors, goalCompletions: agg.events }
              : {};
          return {
            value,
            visitors,
            sessions: agg.sessions.size,
            pageviews: agg.pageviews,
            events: agg.events,
            payments: agg.payments,
            customers,
            revenueMinor:
              revenueMetric === "gross" ? agg.grossMinor : agg.grossMinor - agg.refundsMinor,
            bounceRatePercent:
              sessCount > 0 ? Number(((bounces / sessCount) * 100).toFixed(2)) : null,
            avgSessionDurationMs: sessCount > 0 ? Math.round(durationMsSum / sessCount) : null,
            conversionRatePercent:
              visitors > 0 ? Number(((customers / visitors) * 100).toFixed(2)) : null,
            ...goalFields,
          };
        })
        .sort((a, b) => b.visitors - a.visitors || b.events - a.events || a.value.localeCompare(b.value));
    }

    const goalSeries = this.computeGoalSeriesFromEvents(
      windowed,
      calendar,
      series,
      query.startAt,
      query.endAtExclusive,
    );

    return {
      summary: finalizeSummaryRates(
        {
          ...summaryBase,
          ...(goalMatcher
            ? {
                goalVisitors: summaryGoalVisitors.size,
                goalCompletions: summaryGoalCompletions,
              }
            : {}),
        },
        { includeRenewalRevenue, revenueMetric },
      ),
      series,
      breakdowns,
      breakdownSets,
      breakdownSessionAggs,
      goalSeries,
      currencyBuckets: [...currencyBucketMap.values()],
      unmappedCurrencyDays: [...unmappedMap.values()],
      visitorHashes,
    };
  }

  private async loadRollupsForWindow(
    website: WebsiteRecord,
    startAt: number,
    endAtExclusive: number,
    timezone: string,
  ): Promise<{
    nativeSiteDays: DailyRollupRecord[];
    archivePeriods: DailyRollupRecord[];
    archiveBreakdowns: DailyRollupRecord[];
    audienceHashes: DailyRollupRecord[];
    dirtyDateKeys: Set<string>;
  }> {
    const dateKeys = new Set(dateKeysBetween(startAt, endAtExclusive, timezone));
    const minWindowStart = startAt - 2 * 86_400_000;
    const maxDailyEnd = endAtExclusive + 2 * 86_400_000;
    const [dirtyDocs, siteDayDocs, archivePeriodDocs, archiveBreakdownDocs, audienceHashDocs] =
      await Promise.all([
        this.collectAllPages(this.tables.dailyRollups, "by_site_rollup_key", {
          eq: [
            { field: "websiteId", value: website.websiteId },
            { field: "kind", value: "dirty_day" },
          ],
        }),
        this.collectAllPages(this.tables.dailyRollups, "by_site_kind_end", {
          eq: [
            { field: "websiteId", value: website.websiteId },
            { field: "kind", value: "site_day" },
          ],
          gt: { field: "endAtExclusive", value: minWindowStart },
          lt: { field: "endAtExclusive", value: maxDailyEnd },
        }),
        this.collectAllPages(this.tables.dailyRollups, "by_site_kind_end", {
          eq: [
            { field: "websiteId", value: website.websiteId },
            { field: "kind", value: "archive_period" },
          ],
          gt: { field: "endAtExclusive", value: minWindowStart },
        }),
        this.collectAllPages(this.tables.dailyRollups, "by_site_kind_end", {
          eq: [
            { field: "websiteId", value: website.websiteId },
            { field: "kind", value: "archive_breakdown" },
          ],
          gt: { field: "endAtExclusive", value: minWindowStart },
        }),
        this.collectAllPages(this.tables.dailyRollups, "by_site_kind_end", {
          eq: [
            { field: "websiteId", value: website.websiteId },
            { field: "kind", value: "audience_hashes" },
          ],
          gt: { field: "endAtExclusive", value: minWindowStart },
        }),
      ]);
    const allRollups = [
      ...dirtyDocs,
      ...siteDayDocs,
      ...archivePeriodDocs,
      ...archiveBreakdownDocs,
      ...audienceHashDocs,
    ];

    const nativeSiteDays: DailyRollupRecord[] = [];
    const archivePeriods: DailyRollupRecord[] = [];
    const archiveBreakdowns: DailyRollupRecord[] = [];
    const audienceHashes: DailyRollupRecord[] = [];
    const dirtyDateKeys = new Set<string>();

    for (const doc of allRollups) {
      const r = mapDailyRollupDoc(doc);
      const overlaps = r.endAtExclusive > startAt && r.startAt < endAtExclusive;
      const dateMatch = r.importRunId !== null && timezone !== website.timezone && dateKeys.has(r.dateKey);
      if (!overlaps && !dateMatch) continue;

      if (r.kind === "dirty_day") {
        dirtyDateKeys.add(r.dateKey);
      } else if (
        r.kind === "site_day" &&
        r.importRunId === null &&
        r.timezone === timezone &&
        r.siteCurrency === website.currency &&
        typeof website.rollupCompactedBeforeAt === "number" &&
        r.endAtExclusive <= website.rollupCompactedBeforeAt
      ) {
        nativeSiteDays.push(r);
      } else if (r.kind === "archive_period") {
        archivePeriods.push(r);
      } else if (r.kind === "archive_breakdown") {
        archiveBreakdowns.push(r);
      } else if (r.kind === "audience_hashes") {
        if (r.importRunId !== null || (r.timezone === timezone && r.siteCurrency === website.currency)) {
          audienceHashes.push(r);
        }
      }
    }

    return { nativeSiteDays, archivePeriods, archiveBreakdowns, audienceHashes, dirtyDateKeys };
  }

  private mergeArchiveBreakdownsInto(
    mergedBreakdowns: Record<string, Map<string, BreakdownItem>>,
    archiveBaseCounts: Map<string, Map<string, { visitors: number; customers: number }>>,
    mergedSessionAggs: Map<
      string,
      Map<string, { sessions: number; bounces: number; durationMsSum: number }>
    >,
    archiveBreakdowns: readonly DailyRollupRecord[],
    query: ReportWindowQuery,
    includeRenewalRevenue: boolean,
    revenueMetric: "net" | "gross",
    unmappedMap: Map<string, UnmappedCurrencyDay>,
  ): void {
    for (const ar of archiveBreakdowns) {
      const dim = ar.dimensionKey;
      if (query.fields?.length && !query.fields.includes(dim)) continue;
      if (!mergedBreakdowns[dim]) mergedBreakdowns[dim] = new Map();
      let dimBase = archiveBaseCounts.get(dim);
      if (!dimBase) {
        dimBase = new Map();
        archiveBaseCounts.set(dim, dimBase);
      }
      let dimSessAggs = mergedSessionAggs.get(dim);
      if (!dimSessAggs) {
        dimSessAggs = new Map();
        mergedSessionAggs.set(dim, dimSessAggs);
      }
      const fx = convertRollupMetricsCurrency(ar, query.currency, query.fxRatesByCurrencyDay);
      if (fx.unmapped) {
        unmappedMap.set(`${fx.unmapped.currency}:${fx.unmapped.dateKey}`, fx.unmapped);
      }
      const m = fx.metrics;
      const evCount = m.events ?? (m.pageviews > 0 ? m.pageviews : m.payments);
      const existing = mergedBreakdowns[dim].get(ar.dimensionValue) ?? {
        value: ar.dimensionValue,
        visitors: 0,
        sessions: 0,
        pageviews: 0,
        events: 0,
        payments: 0,
        customers: 0,
        revenueMinor: 0,
        bounceRatePercent: null,
        avgSessionDurationMs: null,
        conversionRatePercent: null,
        ...(dim === "goal" ? { goalVisitors: 0, goalCompletions: 0 } : {}),
      };
      const base = dimBase.get(ar.dimensionValue) ?? { visitors: 0, customers: 0 };
      const customersCount = m.customers ?? 0;
      base.visitors += m.visitors;
      base.customers += customersCount;
      dimBase.set(ar.dimensionValue, base);

      const sessAgg = dimSessAggs.get(ar.dimensionValue) ?? {
        sessions: 0,
        bounces: 0,
        durationMsSum: 0,
      };
      sessAgg.sessions += m.sessions;
      sessAgg.bounces += m.bounces;
      sessAgg.durationMsSum += m.durationMsSum;
      dimSessAggs.set(ar.dimensionValue, sessAgg);

      existing.visitors += m.visitors;
      existing.sessions += m.sessions;
      existing.pageviews += m.pageviews;
      existing.events += evCount;
      existing.payments += m.payments;
      existing.customers += customersCount;
      if (dim === "goal") {
        existing.goalVisitors = (existing.goalVisitors ?? 0) + m.visitors;
        existing.goalCompletions = (existing.goalCompletions ?? 0) + evCount;
      }
      const gross = includeRenewalRevenue ? m.grossMinor : m.grossMinor - m.renewalMinor;
      const ref = includeRenewalRevenue ? m.refundsMinor : m.refundsMinor - m.renewalRefundsMinor;
      existing.revenueMinor += revenueMetric === "gross" ? gross : gross - ref;
      mergedBreakdowns[dim].set(ar.dimensionValue, existing);
    }
  }

  private async executeReportWindow(
    query: ReportWindowQuery,
  ): Promise<Omit<ReportWindowResult, "comparison" | "firstObservedAt">> {
    const includeRenewalRevenue = query.includeRenewalRevenue ?? true;
    const revenueMetric = query.revenueMetric ?? "net";
    const interval = query.interval ?? "day";
    const calendar = reportCalendar(
      { interval, timezone: query.timezone },
      query.startAt,
      query.endAtExclusive,
    );

    const website =
      query.asOf === undefined && (!query.filters || query.filters.length === 0)
        ? await this.getWebsiteById(query.websiteId)
        : null;

    if (!website) {
      const events = await this.loadEffectiveEvents(query.websiteId, {
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
        asOf: query.asOf,
      });
      const sessions =
        query.asOf === undefined ? await this.loadSessionsForEvents(query.websiteId, events) : null;
      const live = await this.evaluateLiveWindow(query, events, sessions);
      return {
        summary: live.summary,
        series: live.series,
        breakdowns: live.breakdowns,
        goalSeries: live.goalSeries,
        coverage: { complete: true, visitorDedup: "exact" },
        ...(live.currencyBuckets.length ? { currencyBuckets: live.currencyBuckets } : {}),
        ...(live.unmappedCurrencyDays.length ? { unmappedCurrencyDays: live.unmappedCurrencyDays } : {}),
      };
    }

    const rollups = await this.loadRollupsForWindow(
      website,
      query.startAt,
      query.endAtExclusive,
      query.timezone,
    );
    const cleanNativeDays =
      interval === "hour"
        ? []
        : rollups.nativeSiteDays.filter(
            (r) =>
              !rollups.dirtyDateKeys.has(r.dateKey) &&
              r.startAt >= query.startAt &&
              r.endAtExclusive <= query.endAtExclusive,
          );
    const hasRollupData = cleanNativeDays.length > 0 || rollups.archivePeriods.length > 0;

    if (!hasRollupData) {
      const events = await this.loadEffectiveEvents(query.websiteId, {
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
      });
      const sessions = await this.loadSessionsForEvents(query.websiteId, events);
      const live = await this.evaluateLiveWindow(query, events, sessions);
      if (rollups.archiveBreakdowns.length === 0) {
        return {
          summary: live.summary,
          series: live.series,
          breakdowns: live.breakdowns,
          goalSeries: live.goalSeries,
          coverage: { complete: true, visitorDedup: "exact" },
          ...(live.currencyBuckets.length ? { currencyBuckets: live.currencyBuckets } : {}),
          ...(live.unmappedCurrencyDays.length ? { unmappedCurrencyDays: live.unmappedCurrencyDays } : {}),
        };
      }
      const unmappedMap = new Map<string, UnmappedCurrencyDay>(
        live.unmappedCurrencyDays.map((u) => [`${u.currency}:${u.dateKey}`, u]),
      );
      const mergedBreakdowns: Record<string, Map<string, BreakdownItem>> = {};
      const archiveBaseCounts = new Map<string, Map<string, { visitors: number; customers: number }>>();
      const mergedSessAggs = new Map<
        string,
        Map<string, { sessions: number; bounces: number; durationMsSum: number }>
      >();
      this.mergeArchiveBreakdownsInto(
        mergedBreakdowns,
        archiveBaseCounts,
        mergedSessAggs,
        rollups.archiveBreakdowns,
        query,
        includeRenewalRevenue,
        revenueMetric,
        unmappedMap,
      );
      for (const [dim, items] of Object.entries(live.breakdowns)) {
        if (!mergedBreakdowns[dim]) mergedBreakdowns[dim] = new Map();
        const liveSessMap = live.breakdownSessionAggs.get(dim);
        let dimSessAggs = mergedSessAggs.get(dim);
        if (!dimSessAggs) {
          dimSessAggs = new Map();
          mergedSessAggs.set(dim, dimSessAggs);
        }
        for (const item of items) {
          const prev = mergedBreakdowns[dim].get(item.value);
          const sessAgg = liveSessMap?.get(item.value);
          if (!prev) {
            mergedBreakdowns[dim].set(item.value, { ...item });
            if (sessAgg) {
              dimSessAggs.set(item.value, { ...sessAgg });
            }
          } else {
            prev.visitors += item.visitors;
            prev.sessions += item.sessions;
            prev.pageviews += item.pageviews;
            prev.events += item.events;
            prev.payments += item.payments;
            prev.customers += item.customers;
            prev.revenueMinor += item.revenueMinor;
            if (dim === "goal" || item.goalVisitors !== undefined || item.goalCompletions !== undefined) {
              prev.goalVisitors =
                dim === "goal"
                  ? prev.visitors
                  : (prev.goalVisitors ?? 0) + (item.goalVisitors ?? 0);
              prev.goalCompletions =
                dim === "goal"
                  ? prev.events
                  : (prev.goalCompletions ?? 0) + (item.goalCompletions ?? 0);
            }
            if (sessAgg) {
              const combined = dimSessAggs.get(item.value) ?? {
                sessions: 0,
                bounces: 0,
                durationMsSum: 0,
              };
              combined.sessions += sessAgg.sessions;
              combined.bounces += sessAgg.bounces;
              combined.durationMsSum += sessAgg.durationMsSum;
              dimSessAggs.set(item.value, combined);
            }
          }
        }
      }
      const breakdownsOut: Record<string, BreakdownItem[]> = {};
      for (const [dim, m] of Object.entries(mergedBreakdowns)) {
        const dimSessAggs = mergedSessAggs.get(dim);
        breakdownsOut[dim] = [...m.values()]
          .map((item) => {
            const sessAgg = dimSessAggs?.get(item.value);
            return {
              ...item,
              bounceRatePercent:
                sessAgg && sessAgg.sessions > 0
                  ? Number(((sessAgg.bounces / sessAgg.sessions) * 100).toFixed(2))
                  : item.bounceRatePercent,
              avgSessionDurationMs:
                sessAgg && sessAgg.sessions > 0
                  ? Math.round(sessAgg.durationMsSum / sessAgg.sessions)
                  : item.avgSessionDurationMs,
              conversionRatePercent:
                item.visitors > 0 ? Number(((item.customers / item.visitors) * 100).toFixed(2)) : null,
            };
          })
          .sort((a, b) => b.visitors - a.visitors || b.events - a.events || a.value.localeCompare(b.value));
      }
      const combinedUnmapped = [...unmappedMap.values()];
      return {
        summary: live.summary,
        series: live.series,
        breakdowns: breakdownsOut,
        goalSeries: live.goalSeries,
        coverage: { complete: true, visitorDedup: "exact" },
        ...(live.currencyBuckets.length ? { currencyBuckets: live.currencyBuckets } : {}),
        ...(combinedUnmapped.length ? { unmappedCurrencyDays: combinedUnmapped } : {}),
      };
    }

    const coveredDates = new Set<string>();
    const coveredSpans: Array<{ startAt: number; endAtExclusive: number }> = [];
    for (const r of cleanNativeDays) {
      coveredDates.add(r.dateKey);
      coveredSpans.push({ startAt: r.startAt, endAtExclusive: r.endAtExclusive });
    }
    for (const r of rollups.archivePeriods) {
      if (!coveredDates.has(r.dateKey)) {
        coveredDates.add(r.dateKey);
        coveredSpans.push({ startAt: r.startAt, endAtExclusive: r.endAtExclusive });
      }
    }

    const series: ReportSeriesPoint[] = calendar.slots.map((slotStart, idx) => ({
      ...emptySummaryTotals(query.currency),
      startAt: slotStart,
      endAtExclusive:
        idx + 1 < calendar.slots.length ? calendar.slots[idx + 1] : query.endAtExclusive,
      dateKey: formatDateInZone(slotStart, query.timezone),
    }));

    const hashSets = {
      all: new Set<string>(),
      customer: new Set<string>(),
      newVisitor: new Set<string>(),
      returningVisitor: new Set<string>(),
    };

    const currencyBucketMap = new Map<string, CurrencyDayBucket>();
    const unmappedMap = new Map<string, UnmappedCurrencyDay>();
    const mergeCurrencyBucket = (bucket: CurrencyDayBucket) => {
      const bKey = bucket.bucketKey ?? `${bucket.currency}:${bucket.dateKey}`;
      const existing = currencyBucketMap.get(bKey);
      if (!existing) {
        currencyBucketMap.set(bKey, { ...bucket, bucketKey: bKey });
      } else {
        existing.grossMinor += bucket.grossMinor;
        existing.refundsMinor += bucket.refundsMinor;
        existing.renewalMinor += bucket.renewalMinor;
        existing.renewalRefundsMinor += bucket.renewalRefundsMinor;
      }
    };

    const usedRollup = new Set<string>();
    const appliedPeriodRows: DailyRollupRecord[] = [];
    const rollupTotals = emptySummaryTotals(query.currency);
    let archiveFallbackCustomers = 0;
    let maxRollupVisitors = 0;
    let sumRollupVisitors = 0;

    const applyRollup = (r: DailyRollupRecord) => {
      const key = `${r.dateKey}:${r.dimensionKey}:${r.dimensionValue}`;
      if (usedRollup.has(key)) return;
      usedRollup.add(key);
      appliedPeriodRows.push(r);
      const fx = convertRollupMetricsCurrency(r, query.currency, query.fxRatesByCurrencyDay);
      if (fx.unmapped) {
        unmappedMap.set(`${fx.unmapped.currency}:${fx.unmapped.dateKey}`, fx.unmapped);
      }
      if (fx.currencyBucket) {
        mergeCurrencyBucket(fx.currencyBucket);
      }
      const m = fx.metrics;
      const v = m.visitors;
      const nv = m.newVisitors;
      const rv = m.returningVisitors;
      const cust = m.customers ?? 0;
      const sess = m.sessions;
      const pv = m.pageviews;
      const bnc = m.bounces;
      const dur = m.durationMsSum;
      const pay = m.payments;
      const rPay = m.renewalPayments;
      const gross = m.grossMinor;
      const ref = m.refundsMinor;
      const rGross = m.renewalMinor;
      const rRef = m.renewalRefundsMinor;

      maxRollupVisitors = Math.max(maxRollupVisitors, v);
      sumRollupVisitors += v;
      archiveFallbackCustomers += cust;
      rollupTotals.sessions += sess;
      rollupTotals.pageviews += pv;
      rollupTotals.bounces += bnc;
      rollupTotals.durationMsSum += dur;
      rollupTotals.payments += pay;
      rollupTotals.renewalPayments += rPay;
      rollupTotals.grossMinor += gross;
      rollupTotals.refundsMinor += ref;
      rollupTotals.renewalMinor += rGross;
      rollupTotals.renewalRefundsMinor += rRef;

      const slotIdx =
        r.timezone === query.timezone
          ? calendar.index(r.startAt)
          : series.findIndex((pt) => pt.dateKey === r.dateKey);
      if (slotIdx >= 0 && slotIdx < series.length) {
        const pt = series[slotIdx];
        pt.visitors += v;
        pt.newVisitors += nv;
        pt.returningVisitors += rv;
        pt.customers += cust;
        pt.sessions += sess;
        pt.pageviews += pv;
        pt.bounces += bnc;
        pt.durationMsSum += dur;
        pt.payments += pay;
        pt.renewalPayments += rPay;
        pt.grossMinor += gross;
        pt.refundsMinor += ref;
        pt.renewalMinor += rGross;
        pt.renewalRefundsMinor += rRef;
      }
    };

    for (const r of cleanNativeDays) applyRollup(r);
    for (const r of rollups.archivePeriods) {
      if (!cleanNativeDays.some((n) => n.dateKey === r.dateKey)) {
        applyRollup(r);
      }
    }

    const allHashRows: DailyRollupRecord[] = [];
    const customerHashRows: DailyRollupRecord[] = [];
    const newHashRows: DailyRollupRecord[] = [];
    const returningHashRows: DailyRollupRecord[] = [];

    for (const hr of rollups.audienceHashes) {
      if (hr.importRunId === null) {
        if (
          hr.timezone !== query.timezone ||
          rollups.dirtyDateKeys.has(hr.dateKey) ||
          hr.startAt < query.startAt ||
          hr.endAtExclusive > query.endAtExclusive
        ) {
          continue;
        }
      }
      const digests = decodeBlobDigests(hr.blobBytes);
      if (hr.dimensionKey === "all") {
        allHashRows.push(hr);
        for (const d of digests) hashSets.all.add(d);
      } else if (hr.dimensionKey === "customer") {
        customerHashRows.push(hr);
        for (const d of digests) hashSets.customer.add(d);
      } else if (hr.dimensionKey === "new_visitor") {
        newHashRows.push(hr);
        for (const d of digests) hashSets.newVisitor.add(d);
      } else if (hr.dimensionKey === "returning_visitor") {
        returningHashRows.push(hr);
        for (const d of digests) hashSets.returningVisitor.add(d);
      }
    }

    const hashRowCoversPeriod = (hr: DailyRollupRecord, pr: DailyRollupRecord): boolean => {
      if (hr.dateKey === pr.dateKey) return true;
      if (
        hr.startDateKey &&
        hr.endDateKey &&
        pr.dateKey >= hr.startDateKey &&
        pr.dateKey < hr.endDateKey
      ) {
        return true;
      }
      return (
        hr.timezone === pr.timezone &&
        hr.startAt < pr.endAtExclusive &&
        hr.endAtExclusive > pr.startAt
      );
    };

    const hasAllHashes =
      allHashRows.length > 0 &&
      appliedPeriodRows.every(
        (pr) =>
          parseRollupMetrics(pr.metricsJson).visitors === 0 ||
          allHashRows.some((hr) => hashRowCoversPeriod(hr, pr)),
      );
    const hasCustomerHashes =
      (customerHashRows.length > 0 || hasAllHashes) &&
      appliedPeriodRows.every(
        (pr) =>
          (parseRollupMetrics(pr.metricsJson).customers ?? 0) === 0 ||
          customerHashRows.some((hr) => hashRowCoversPeriod(hr, pr)),
      );
    const hasNewHashes =
      (newHashRows.length > 0 || hasAllHashes) &&
      appliedPeriodRows.every(
        (pr) =>
          parseRollupMetrics(pr.metricsJson).newVisitors === 0 ||
          newHashRows.some((hr) => hashRowCoversPeriod(hr, pr)),
      );
    const hasReturningHashes =
      (returningHashRows.length > 0 || hasAllHashes) &&
      appliedPeriodRows.every(
        (pr) =>
          parseRollupMetrics(pr.metricsJson).returningVisitors === 0 ||
          returningHashRows.some((hr) => hashRowCoversPeriod(hr, pr)),
      );

    const sortedSpans = coveredSpans.sort((a, b) => a.startAt - b.startAt);
    const uncovered: Array<{ startAt: number; endAtExclusive: number }> = [];
    let cur = query.startAt;
    for (const span of sortedSpans) {
      const s = Math.max(query.startAt, span.startAt);
      const e = Math.min(query.endAtExclusive, span.endAtExclusive);
      if (e <= s) continue;
      if (s > cur) uncovered.push({ startAt: cur, endAtExclusive: s });
      cur = Math.max(cur, e);
    }
    if (cur < query.endAtExclusive) {
      uncovered.push({ startAt: cur, endAtExclusive: query.endAtExclusive });
    }

    const mergedBreakdowns: Record<string, Map<string, BreakdownItem>> = {};
    const archiveBaseCounts = new Map<string, Map<string, { visitors: number; customers: number }>>();
    const liveBdSets = new Map<
      string,
      Map<string, { visitors: Set<string>; customers: Set<string> }>
    >();
    const mergedSessionAggs = new Map<
      string,
      Map<string, { sessions: number; bounces: number; durationMsSum: number }>
    >();
    this.mergeArchiveBreakdownsInto(
      mergedBreakdowns,
      archiveBaseCounts,
      mergedSessionAggs,
      rollups.archiveBreakdowns,
      query,
      includeRenewalRevenue,
      revenueMetric,
      unmappedMap,
    );
    const mergeLiveBreakdownsInto = (
      live: Awaited<ReturnType<ConvexAnalyticsStore["evaluateLiveWindow"]>>,
    ) => {
      for (const [dim, items] of Object.entries(live.breakdowns)) {
        if (!mergedBreakdowns[dim]) mergedBreakdowns[dim] = new Map();
        let dimLiveSets = liveBdSets.get(dim);
        if (!dimLiveSets) {
          dimLiveSets = new Map();
          liveBdSets.set(dim, dimLiveSets);
        }
        let dimSessAggs = mergedSessionAggs.get(dim);
        if (!dimSessAggs) {
          dimSessAggs = new Map();
          mergedSessionAggs.set(dim, dimSessAggs);
        }
        const liveDimSets = live.breakdownSets.get(dim);
        const liveSessMap = live.breakdownSessionAggs.get(dim);
        for (const item of items) {
          const prev = mergedBreakdowns[dim].get(item.value);
          if (!prev) {
            mergedBreakdowns[dim].set(item.value, { ...item });
          } else {
            prev.sessions += item.sessions;
            prev.pageviews += item.pageviews;
            prev.events += item.events;
            prev.payments += item.payments;
            prev.revenueMinor += item.revenueMinor;
          }
          const srcSet = liveDimSets?.get(item.value);
          if (srcSet) {
            let destSet = dimLiveSets.get(item.value);
            if (!destSet) {
              destSet = { visitors: new Set(), customers: new Set() };
              dimLiveSets.set(item.value, destSet);
            }
            for (const v of srcSet.visitors) destSet.visitors.add(v);
            for (const c of srcSet.customers) destSet.customers.add(c);
          }
          const srcSess = liveSessMap?.get(item.value);
          if (srcSess) {
            let destSess = dimSessAggs.get(item.value);
            if (!destSess) {
              destSess = { sessions: 0, bounces: 0, durationMsSum: 0 };
              dimSessAggs.set(item.value, destSess);
            }
            destSess.sessions += srcSess.sessions;
            destSess.bounces += srcSess.bounces;
            destSess.durationMsSum += srcSess.durationMsSum;
          }
        }
      }
    };
    const requestedBreakdownDims =
      query.fields && query.fields.length > 0
        ? query.fields.filter((f) => (DEFAULT_BREAKDOWN_DIMENSIONS as readonly string[]).includes(f))
        : [...DEFAULT_BREAKDOWN_DIMENSIONS];
    const cleanSiteDaySpans = mergeSpans(
      cleanNativeDays
        .map((r) => ({
          startAt: Math.max(query.startAt, r.startAt),
          endAtExclusive: Math.min(query.endAtExclusive, r.endAtExclusive),
        }))
        .filter((s) => s.endAtExclusive > s.startAt),
    );
    let liveVisitors = 0;
    let liveCustomers = 0;
    const liveNewSet = new Set<string>();
    const liveReturningSet = new Set<string>();

    const [goalEvents, captureEvents] = await Promise.all([
      this.loadEffectiveEvents(query.websiteId, {
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
        kind: "goal",
      }),
      this.loadEffectiveEvents(query.websiteId, {
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
        kind: "capture",
      }),
    ]);
    const goalSeries = this.computeGoalSeriesFromEvents(
      [...goalEvents, ...captureEvents],
      calendar,
      series,
      query.startAt,
      query.endAtExclusive,
    );

    for (const sub of uncovered) {
      const evs = await this.loadEffectiveEvents(query.websiteId, {
        startAt: sub.startAt,
        endAtExclusive: sub.endAtExclusive,
      });
      const sess = await this.loadSessionsForEvents(query.websiteId, evs);
      const live = await this.evaluateLiveWindow(
        { ...query, startAt: sub.startAt, endAtExclusive: sub.endAtExclusive },
        evs,
        sess,
      );
      rollupTotals.sessions += live.summary.sessions;
      rollupTotals.pageviews += live.summary.pageviews;
      rollupTotals.bounces += live.summary.bounces;
      rollupTotals.durationMsSum += live.summary.durationMsSum;
      rollupTotals.payments += live.summary.payments;
      rollupTotals.renewalPayments += live.summary.renewalPayments;
      rollupTotals.grossMinor += live.summary.grossMinor;
      rollupTotals.refundsMinor += live.summary.refundsMinor;
      rollupTotals.renewalMinor += live.summary.renewalMinor;
      rollupTotals.renewalRefundsMinor += live.summary.renewalRefundsMinor;
      rollupTotals.unknownVisitors += live.summary.unknownVisitors;

      liveVisitors += live.summary.visitors;
      liveCustomers += live.summary.customers;

      for (const d of live.visitorHashes.all) hashSets.all.add(d);
      for (const d of live.visitorHashes.customer) hashSets.customer.add(d);
      for (const d of live.visitorHashes.newVisitor) {
        hashSets.newVisitor.add(d);
        liveNewSet.add(d);
      }
      for (const d of live.visitorHashes.returningVisitor) {
        hashSets.returningVisitor.add(d);
        liveReturningSet.add(d);
      }

      for (const pt of live.series) {
        const idx = calendar.index(pt.startAt);
        if (idx >= 0 && idx < series.length) {
          const dest = series[idx];
          dest.visitors += pt.visitors;
          dest.newVisitors += pt.newVisitors;
          dest.returningVisitors += pt.returningVisitors;
          dest.unknownVisitors += pt.unknownVisitors;
          dest.customers += pt.customers;
          dest.sessions += pt.sessions;
          dest.pageviews += pt.pageviews;
          dest.bounces += pt.bounces;
          dest.durationMsSum += pt.durationMsSum;
          dest.payments += pt.payments;
          dest.renewalPayments += pt.renewalPayments;
          dest.grossMinor += pt.grossMinor;
          dest.refundsMinor += pt.refundsMinor;
          dest.renewalMinor += pt.renewalMinor;
          dest.renewalRefundsMinor += pt.renewalRefundsMinor;
        }
      }

      mergeLiveBreakdownsInto(live);

      for (const bucket of live.currencyBuckets) mergeCurrencyBucket(bucket);
      for (const u of live.unmappedCurrencyDays) {
        unmappedMap.set(`${u.currency}:${u.dateKey}`, u);
      }
    }

    if (requestedBreakdownDims.length > 0 && cleanSiteDaySpans.length > 0) {
      for (const sub of cleanSiteDaySpans) {
        const evs = await this.loadEffectiveEvents(query.websiteId, {
          startAt: sub.startAt,
          endAtExclusive: sub.endAtExclusive,
        });
        const sess = await this.loadSessionsForEvents(query.websiteId, evs);
        const nativeLive = await this.evaluateLiveWindow(
          {
            ...query,
            startAt: sub.startAt,
            endAtExclusive: sub.endAtExclusive,
            fields: requestedBreakdownDims,
          },
          evs,
          sess,
        );
        mergeLiveBreakdownsInto(nativeLive);
      }
    }

    const exactHashesAvailable = appliedPeriodRows.length === 0 || hasAllHashes;
    rollupTotals.visitors = exactHashesAvailable
      ? hashSets.all.size
      : maxRollupVisitors + liveVisitors;
    rollupTotals.customers = hasCustomerHashes
      ? hashSets.customer.size
      : archiveFallbackCustomers + liveCustomers;
    rollupTotals.newVisitors = hasNewHashes ? hashSets.newVisitor.size : liveNewSet.size;
    const activeNewSet = hasNewHashes ? hashSets.newVisitor : liveNewSet;
    let returningVisitors = 0;
    if (hasReturningHashes) {
      for (const h of hashSets.returningVisitor) {
        if (!activeNewSet.has(h)) returningVisitors++;
      }
    } else {
      for (const h of liveReturningSet) {
        if (!activeNewSet.has(h)) returningVisitors++;
      }
    }
    rollupTotals.returningVisitors = returningVisitors;
    rollupTotals.unknownVisitors = Math.max(
      0,
      rollupTotals.visitors - rollupTotals.newVisitors - rollupTotals.returningVisitors,
    );

    const breakdownsOut: Record<string, BreakdownItem[]> = {};
    for (const [dim, m] of Object.entries(mergedBreakdowns)) {
      const dimArchiveBase = archiveBaseCounts.get(dim);
      const dimLiveSets = liveBdSets.get(dim);
      const dimSessAggs = mergedSessionAggs.get(dim);
      breakdownsOut[dim] = [...m.values()]
        .map((item) => {
          const archiveVisitors = dimArchiveBase?.get(item.value)?.visitors ?? 0;
          const archiveCustomers = dimArchiveBase?.get(item.value)?.customers ?? 0;
          const liveSets = dimLiveSets?.get(item.value);
          const sessAgg = dimSessAggs?.get(item.value);
          const visitors = liveSets ? archiveVisitors + liveSets.visitors.size : item.visitors;
          const customers = liveSets ? archiveCustomers + liveSets.customers.size : item.customers;
          return {
            ...item,
            visitors,
            customers,
            bounceRatePercent:
              sessAgg && sessAgg.sessions > 0
                ? Number(((sessAgg.bounces / sessAgg.sessions) * 100).toFixed(2))
                : item.bounceRatePercent,
            avgSessionDurationMs:
              sessAgg && sessAgg.sessions > 0
                ? Math.round(sessAgg.durationMsSum / sessAgg.sessions)
                : item.avgSessionDurationMs,
            conversionRatePercent:
              visitors > 0 ? Number(((customers / visitors) * 100).toFixed(2)) : null,
            ...(dim === "goal" ? { goalVisitors: visitors, goalCompletions: item.events } : {}),
          };
        })
        .sort((a, b) => b.visitors - a.visitors || b.events - a.events || a.value.localeCompare(b.value));
    }

    const allCurrencyBuckets = [...currencyBucketMap.values()];
    const allUnmappedDays = [...unmappedMap.values()];

    return {
      summary: finalizeSummaryRates(rollupTotals, { includeRenewalRevenue, revenueMetric }),
      series: series.map((pt) => ({
        ...finalizeSummaryRates(pt, { includeRenewalRevenue, revenueMetric }),
        startAt: pt.startAt,
        endAtExclusive: pt.endAtExclusive,
        dateKey: pt.dateKey,
      })),
      breakdowns: breakdownsOut,
      goalSeries,
      coverage: exactHashesAvailable
        ? { complete: true, visitorDedup: "exact" }
        : {
            complete: false,
            visitorDedup: "approximate",
            visitorRange: [
              Math.max(maxRollupVisitors, liveVisitors),
              sumRollupVisitors + liveVisitors,
            ],
          },
      ...(allCurrencyBuckets.length ? { currencyBuckets: allCurrencyBuckets } : {}),
      ...(allUnmappedDays.length ? { unmappedCurrencyDays: allUnmappedDays } : {}),
    };
  }

  private async resolveFirstObservedAt(
    websiteId: string,
    asOf?: number,
  ): Promise<number | null> {
    let eventMin: number | null = null;
    let cursor: string | null = null;
    while (true) {
      const page = await this.readPage(
        this.tables.events,
        "by_site_occurred",
        { eq: [{ field: "websiteId", value: websiteId }], order: "asc" },
        cursor,
        64,
      );
      for (const doc of page.page) {
        if (doc.kind === "crawler" || doc.kind === "identify") continue;
        if (asOf !== undefined) {
          if (doc.receivedAt > asOf) continue;
          if (doc.deletedAt !== null && doc.deletedAt !== undefined && doc.deletedAt <= asOf) {
            continue;
          }
        } else if (doc.deletedAt !== null && doc.deletedAt !== undefined) {
          continue;
        }
        eventMin = doc.occurredAt as number;
        break;
      }
      if (eventMin !== null || page.isDone) break;
      cursor = page.continueCursor;
    }

    let rollupMin: number | null = null;
    for (const kind of ["site_day", "archive_period"] as const) {
      let rCursor: string | null = null;
      while (true) {
        const page = await this.readPage(
          this.tables.dailyRollups,
          "by_site_kind_end",
          {
            eq: [
              { field: "websiteId", value: websiteId },
              { field: "kind", value: kind },
            ],
            order: "asc",
          },
          rCursor,
          64,
        );
        let exceededWindow = false;
        for (const doc of page.page) {
          const startAt = doc.startAt as number;
          if (rollupMin !== null && (doc.endAtExclusive as number) - 172_800_000 > rollupMin) {
            exceededWindow = true;
            break;
          }
          if (asOf !== undefined && (startAt > asOf || (doc.updatedAt as number) > asOf)) {
            continue;
          }
          const m = parseRollupMetrics(doc.metricsJson);
          if (
            m.visitors > 0 ||
            m.sessions > 0 ||
            m.pageviews > 0 ||
            m.payments > 0 ||
            (m.events ?? 0) > 0
          ) {
            rollupMin = rollupMin === null ? startAt : Math.min(rollupMin, startAt);
          }
        }
        if (exceededWindow || page.isDone) break;
        rCursor = page.continueCursor;
      }
    }

    if (eventMin === null) return rollupMin;
    if (rollupMin === null) return eventMin;
    return Math.min(eventMin, rollupMin);
  }

  async queryReportWindow(query: ReportWindowQuery): Promise<ReportWindowResult> {
    const [primary, firstObservedAt] = await Promise.all([
      this.executeReportWindow(query),
      this.resolveFirstObservedAt(query.websiteId, query.asOf),
    ]);
    if (!query.comparison) {
      return { ...primary, firstObservedAt };
    }
    const comp = await this.executeReportWindow({
      ...query,
      startAt: query.comparison.startAt,
      endAtExclusive: query.comparison.endAtExclusive,
      comparison: undefined,
    });
    const combinedUnmapped = [
      ...(primary.unmappedCurrencyDays ?? []),
      ...(comp.unmappedCurrencyDays ?? []),
    ];
    const dedupUnmapped = [
      ...new Map(combinedUnmapped.map((u) => [`${u.currency}:${u.dateKey}`, u])).values(),
    ];
    return {
      ...primary,
      firstObservedAt,
      comparison: { summary: comp.summary, series: comp.series },
      ...(dedupUnmapped.length ? { unmappedCurrencyDays: dedupUnmapped } : {}),
    };
  }

  async queryFunnel(query: FunnelWindowQuery): Promise<FunnelWindowResult> {
    const events = await this.loadEffectiveEvents(query.websiteId, {
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      asOf: query.asOf,
    });

    const cohort = evaluateCohortVisitors(
      events,
      query.filters,
      query.startAt,
      query.endAtExclusive,
    );

    const currencyBucketMap = new Map<string, CurrencyDayBucket>();
    const unmappedMap = new Map<string, UnmappedCurrencyDay>();
    const evalEvents: FunnelEvaluatableEvent[] = [];

    for (const ev of events) {
      if (ev.kind === "crawler" || ev.kind === "identify") continue;
      if (cohort !== null && (!ev.visitorId || !cohort.has(ev.visitorId))) continue;

      let resolvedMinor = ev.siteAmountMinor ?? ev.amountMinor ?? 0;
      if (ev.kind === "capture" || ev.kind === "refund") {
        const fx = resolveEventMinorAmount(
          ev,
          query.currency,
          query.timezone,
          query.fxRatesByCurrencyDay,
        );
        if (fx.mapped) {
          resolvedMinor = fx.amountMinor;
        } else {
          resolvedMinor = 0;
          const bkKey = `${fx.currency}:${fx.dateKey}`;
          unmappedMap.set(bkKey, { currency: fx.currency, dateKey: fx.dateKey });
          const cb = currencyBucketMap.get(bkKey) ?? {
            bucketKey: bkKey,
            dateKey: fx.dateKey,
            currency: fx.currency,
            grossMinor: 0,
            refundsMinor: 0,
            renewalMinor: 0,
            renewalRefundsMinor: 0,
          };
          if (ev.kind === "capture") {
            cb.grossMinor += fx.rawAmountMinor;
            if (ev.isRenewal) cb.renewalMinor += fx.rawAmountMinor;
          } else {
            cb.refundsMinor += fx.rawAmountMinor;
            if (ev.isRenewal) cb.renewalRefundsMinor += fx.rawAmountMinor;
          }
          currencyBucketMap.set(bkKey, cb);
        }
      }

      const dims = parseStringRecord(ev.dimensionsJson);
      const meta = parseStringRecord(ev.metadataJson);
      evalEvents.push({
        eventKey: ev.eventKey,
        kind: ev.kind,
        name: ev.name,
        occurredAt: ev.occurredAt,
        receivedAt: ev.receivedAt,
        visitorId: ev.visitorId,
        hostname: ev.hostname,
        path: ev.path,
        referrer: ev.referrer,
        country: dims.country ?? null,
        metadata: meta,
        amountMinor: resolvedMinor,
        siteAmountMinor: resolvedMinor,
        conversionEligible: ev.conversionEligible,
        eligibilityReceivedAt: ev.eligibilityReceivedAt,
        deletedAt: ev.deletedAt,
      });
    }

    const base = evaluateFunnel(query.steps, evalEvents, {
      funnelId: query.funnelId,
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      asOf: query.asOf,
    });

    const currencyBuckets = [...currencyBucketMap.values()];
    const unmappedCurrencyDays = [...unmappedMap.values()];
    return {
      ...base,
      ...(currencyBuckets.length ? { currencyBuckets } : {}),
      ...(unmappedCurrencyDays.length ? { unmappedCurrencyDays } : {}),
    };
  }

  async queryGoalProperties(query: GoalPropertiesQuery): Promise<GoalPropertiesWindowResult> {
    const events = await this.loadEffectiveEvents(query.websiteId, {
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      asOf: query.asOf,
    });
    const cohort = evaluateCohortVisitors(
      events,
      query.filters,
      query.startAt,
      query.endAtExclusive,
    );

    const isPaymentGoal = query.eventName === "@payment" || query.eventName === "payment";
    const agg = new Map<string, { completions: number; visitors: Set<string> }>();

    for (const ev of events) {
      if (cohort !== null && (!ev.visitorId || !cohort.has(ev.visitorId))) continue;
      if (isPaymentGoal) {
        if (ev.kind !== "capture" || !ev.conversionEligible) continue;
      } else if (ev.kind !== "goal" || ev.name !== query.eventName) {
        continue;
      }
      const meta = parseStringRecord(ev.metadataJson);
      if (query.propertyName) {
        const val = meta[query.propertyName];
        if (val === undefined) continue;
        const entry = agg.get(val) ?? { completions: 0, visitors: new Set() };
        entry.completions += 1;
        if (ev.visitorId) entry.visitors.add(ev.visitorId);
        agg.set(val, entry);
      } else {
        for (const k of Object.keys(meta)) {
          const entry = agg.get(k) ?? { completions: 0, visitors: new Set() };
          entry.completions += 1;
          if (ev.visitorId) entry.visitors.add(ev.visitorId);
          agg.set(k, entry);
        }
      }
    }

    const sorted: GoalPropertyRow[] = [...agg.entries()]
      .map(([key, item]) => ({
        key,
        completions: item.completions,
        visitors: item.visitors.size,
      }))
      .sort((a, b) => b.completions - a.completions || b.visitors - a.visitors || a.key.localeCompare(b.key));

    const limit = Math.max(1, Math.min(query.limit, 1000));
    const offset = Math.max(0, query.offset);
    const slice = sorted.slice(offset, offset + limit);
    return {
      eventName: query.eventName,
      propertyName: query.propertyName ?? null,
      rows: slice,
      total: sorted.length,
      hasMore: offset + slice.length < sorted.length,
    };
  }

  async queryBotTraffic(query: BotTrafficWindowQuery): Promise<BotTrafficWindowResult> {
    const calendar = reportCalendar(
      { interval: query.interval, timezone: query.timezone },
      query.startAt,
      query.endAtExclusive,
    );
    const events = await this.loadEffectiveEvents(query.websiteId, {
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      asOf: query.asOf,
      kind: "crawler",
    });

    const summary = emptyBotMetrics();
    const series = calendar.slots.map((startAt) => ({
      ...emptyBotMetrics(),
      date: formatDateInZone(startAt, query.timezone),
      startAt,
    }));
    const companyMap = new Map<string, BotTrafficMetrics>();
    const agentMap = new Map<string, BotTrafficAgentRow>();
    const pageMap = new Map<
      string,
      {
        hostname: string;
        path: string;
        requestCount: number;
        ipVerifiedRequests: number;
        userAgentOnlyRequests: number;
        statusCodes: Map<number, number>;
        crawlers: Map<string, BotTrafficAgentRow>;
      }
    >();

    for (const ev of events) {
      const meta = parseStringRecord(ev.metadataJson);
      const rawId = meta.crawlerId || meta.agent || ev.name || "unknown";
      const rawUa = meta.userAgent || ev.name || rawId;
      const classified = classifyCrawler(rawUa) ?? classifyCrawler(rawId);
      const category = (meta.category || classified?.category || "ai_crawler") as CrawlerCategory;
      const company = meta.company || meta.provider || classified?.provider || "Other";
      const verification = meta.verification || "unverified";
      const statusCode = Number.parseInt(meta.statusCode || "200", 10) || 200;

      if (query.category && query.category !== "all" && category !== query.category) continue;
      if (query.verification && query.verification !== "all" && verification !== query.verification) {
        continue;
      }
      if (query.company && query.company !== "all" && company !== query.company) continue;
      if (query.crawlerId && rawId !== query.crawlerId) continue;

      addBotMetrics(summary, category, verification, 1);
      const idx = calendar.index(ev.occurredAt);
      if (idx >= 0 && idx < series.length) {
        addBotMetrics(series[idx], category, verification, 1);
      }

      const comp = companyMap.get(company) ?? emptyBotMetrics();
      addBotMetrics(comp, category, verification, 1);
      companyMap.set(company, comp);

      const agentKey = `${rawId}::${company}`;
      const agent = agentMap.get(agentKey) ?? {
        id: rawId,
        company,
        userAgent: rawUa,
        category,
        ...emptyBotMetrics(),
      };
      addBotMetrics(agent, category, verification, 1);
      agentMap.set(agentKey, agent);

      if (query.pages) {
        const path = ev.path ?? "/";
        if (query.pageSearch && !matchesWildcardPath(path, query.pageSearch)) continue;
        const hostname = ev.hostname ?? "";
        const pKey = `${hostname}\u0000${path}`;
        let pEntry = pageMap.get(pKey);
        if (!pEntry) {
          pEntry = {
            hostname,
            path,
            requestCount: 0,
            ipVerifiedRequests: 0,
            userAgentOnlyRequests: 0,
            statusCodes: new Map(),
            crawlers: new Map(),
          };
          pageMap.set(pKey, pEntry);
        }
        pEntry.requestCount += 1;
        if (verification === "ip_verified") pEntry.ipVerifiedRequests += 1;
        else if (verification === "user_agent_only") pEntry.userAgentOnlyRequests += 1;
        pEntry.statusCodes.set(statusCode, (pEntry.statusCodes.get(statusCode) ?? 0) + 1);
        const pAgent = pEntry.crawlers.get(rawId) ?? {
          id: rawId,
          company,
          userAgent: rawUa,
          category,
          ...emptyBotMetrics(),
        };
        addBotMetrics(pAgent, category, verification, 1);
        pEntry.crawlers.set(rawId, pAgent);
      }
    }

    const totalReqs = summary.requestCount;
    const companies = [...companyMap.entries()]
      .map(([company, m]) => ({
        ...m,
        company,
        percentage: totalReqs > 0 ? Number(((m.requestCount / totalReqs) * 100).toFixed(2)) : 0,
      }))
      .sort((a, b) => b.requestCount - a.requestCount || a.company.localeCompare(b.company));

    const crawlers = [...agentMap.values()]
      .map((a) => ({
        ...a,
        percentage: totalReqs > 0 ? Number(((a.requestCount / totalReqs) * 100).toFixed(2)) : 0,
      }))
      .sort((a, b) => b.requestCount - a.requestCount || a.id.localeCompare(b.id));

    let pages: BotTrafficPageRow[] = [];
    let totalPages = 0;
    let hasMorePages = false;
    if (query.pages) {
      const allPages: BotTrafficPageRow[] = [...pageMap.values()]
        .map((p) => ({
          id: `${p.hostname}${p.path}`,
          hostname: p.hostname,
          path: p.path,
          requestCount: p.requestCount,
          ipVerifiedRequests: p.ipVerifiedRequests,
          userAgentOnlyRequests: p.userAgentOnlyRequests,
          statusCodes: [...p.statusCodes.entries()]
            .map(([statusCode, requestCount]) => ({ statusCode, requestCount }))
            .sort((a, b) => b.requestCount - a.requestCount || a.statusCode - b.statusCode),
          crawlers: [...p.crawlers.values()].sort((a, b) => b.requestCount - a.requestCount),
        }))
        .sort(
          (a, b) =>
            b.requestCount - a.requestCount ||
            a.hostname.localeCompare(b.hostname) ||
            a.path.localeCompare(b.path),
        );
      totalPages = allPages.length;
      const offset = Math.max(0, query.offset ?? 0);
      const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
      pages = allPages.slice(offset, offset + limit);
      hasMorePages = offset + pages.length < totalPages;
    }

    return { summary, companies, crawlers, series, pages, totalPages, hasMorePages };
  }

  async queryMentions(query: MentionsQuery): Promise<{
    rows: MentionRecord[];
    total: number;
    relevantTotal: number;
    hasMore: boolean;
  }> {
    const docs = await this.collectAllPages(this.tables.notes, "by_site_timestamp", {
      eq: [{ field: "websiteId", value: query.websiteId }],
      ...(query.startAt !== undefined ? { gte: { field: "timestamp", value: query.startAt } } : {}),
      ...(query.endAtExclusive !== undefined
        ? { lt: { field: "timestamp", value: query.endAtExclusive } }
        : {}),
      order: query.order === "asc" ? "asc" : "desc",
    });

    const search = query.search?.trim().toLowerCase() ?? "";
    const filtered: MentionRecord[] = [];
    let relevantTotal = 0;

    for (const doc of docs) {
      if (doc.source !== "x" && doc.source !== "reddit") continue;
      if (query.platform && doc.source !== query.platform) continue;
      if (search && !String(doc.text).toLowerCase().includes(search)) continue;
      const meta = parseJsonObject(doc.metadataJson);
      const relevant = meta.relevant !== false;
      if (relevant) relevantTotal++;
      filtered.push({
        id: String(doc._id),
        platform: doc.source,
        externalId: doc.externalId ?? String(doc._id),
        externalUrl: doc.externalUrl ?? null,
        timestamp: doc.timestamp,
        text: doc.text,
        authorHandle: typeof meta.authorHandle === "string" ? meta.authorHandle : null,
        subreddit: typeof meta.subreddit === "string" ? meta.subreddit : null,
        score: typeof meta.score === "number" ? meta.score : null,
        commentsCount: typeof meta.commentsCount === "number" ? meta.commentsCount : null,
        relevant,
      });
    }

    const offset = Math.max(0, query.offset);
    const limit = Math.max(1, Math.min(query.limit, 1000));
    const slice = filtered.slice(offset, offset + limit);
    return {
      rows: slice,
      total: filtered.length,
      relevantTotal,
      hasMore: offset + slice.length < filtered.length,
    };
  }

  async queryVisitors(query: VisitorListQuery): Promise<{
    rows: VisitorSummaryRow[];
    total: number;
    hasMore: boolean;
    unmappedCurrencyDays?: UnmappedCurrencyDay[];
  }> {
    const effectiveFilters = [...(query.filters ?? [])];
    if (query.completedGoal) {
      effectiveFilters.push({ key: "goal", operator: "is", value: query.completedGoal });
    }
    const visitorIdFilter = effectiveFilters.find(
      (f) =>
        (f.key === "visitorId" || f.key === "visitor_id" || f.key === "filter_visitorId") &&
        f.operator === "is",
    );
    const scopedVisitorIds = visitorIdFilter
      ? (visitorIdFilter.values && visitorIdFilter.values.length > 0
          ? visitorIdFilter.values
          : [visitorIdFilter.value]
        ).filter(Boolean)
      : undefined;

    const allEvents = await this.loadEffectiveEvents(query.websiteId, {
      asOf: query.asOf,
      ...(scopedVisitorIds && scopedVisitorIds.length > 0 ? { visitorIds: scopedVisitorIds } : {}),
      ...(query.asOf === undefined
        ? { startAt: query.startAt, endAtExclusive: query.endAtExclusive }
        : {}),
    });

    const cohort = evaluateCohortVisitors(
      allEvents,
      effectiveFilters,
      query.startAt,
      query.endAtExclusive,
    );

    const byVisitorAll = new Map<string, EventRecord[]>();
    const byVisitorWin = new Map<string, EventRecord[]>();

    for (const ev of allEvents) {
      if (ev.kind === "crawler" || !ev.visitorId) continue;
      if (cohort !== null && !cohort.has(ev.visitorId)) continue;

      let allList = byVisitorAll.get(ev.visitorId);
      if (!allList) {
        allList = [];
        byVisitorAll.set(ev.visitorId, allList);
      }
      allList.push(ev);

      if (ev.kind === "identify") continue;
      if (query.startAt !== undefined && ev.occurredAt < query.startAt) continue;
      if (query.endAtExclusive !== undefined && ev.occurredAt >= query.endAtExclusive) continue;

      let winList = byVisitorWin.get(ev.visitorId);
      if (!winList) {
        winList = [];
        byVisitorWin.set(ev.visitorId, winList);
      }
      winList.push(ev);
    }

    const unmappedMap = new Map<string, UnmappedCurrencyDay>();
    const summaryRows: VisitorSummaryRow[] = [];

    const visitorDocsById =
      query.asOf === undefined
        ? await this.getVisitorsByIds(query.websiteId, [...byVisitorWin.keys()])
        : {};

    for (const [visitorId, winEvents] of byVisitorWin) {
      let pageviews = 0;
      let goalsCount = 0;
      let paymentsCount = 0;
      let revenueMinor = 0;
      let latestWinEntryPath: string | null = null;
      let latestWinAttr: string | null = null;
      let latestWinAt = -1;

      for (const ev of winEvents) {
        if (ev.kind === "pageview") pageviews++;
        if (ev.kind === "goal") goalsCount++;
        if (ev.kind === "capture" && ev.conversionEligible) {
          paymentsCount++;
          const fx = resolveEventMinorAmount(
            ev,
            query.currency,
            query.timezone,
            query.fxRatesByCurrencyDay,
          );
          if (fx.mapped) {
            revenueMinor += fx.amountMinor;
          } else {
            unmappedMap.set(`${fx.currency}:${fx.dateKey}`, {
              currency: fx.currency,
              dateKey: fx.dateKey,
            });
          }
        } else if (ev.kind === "refund" && query.revenueMetric !== "gross") {
          const fx = resolveEventMinorAmount(
            ev,
            query.currency,
            query.timezone,
            query.fxRatesByCurrencyDay,
          );
          if (fx.mapped) {
            revenueMinor -= fx.amountMinor;
          } else {
            unmappedMap.set(`${fx.currency}:${fx.dateKey}`, {
              currency: fx.currency,
              dateKey: fx.dateKey,
            });
          }
        }
        if (ev.occurredAt >= latestWinAt) {
          latestWinAt = ev.occurredAt;
          if (ev.entryPath) latestWinEntryPath = ev.entryPath;
          if (ev.attributionJson) latestWinAttr = ev.attributionJson;
        }
      }

      if (query.isCustomer === true && (paymentsCount === 0 || revenueMinor <= 0)) continue;
      if (query.isCustomer === false && paymentsCount > 0 && revenueMinor > 0) continue;

      if (query.asOf !== undefined) {
        const lifeEvents = byVisitorAll.get(visitorId) ?? winEvents;
        let firstSeenAt = lifeEvents[0].occurredAt;
        let lastSeenAt = lifeEvents[0].occurredAt;
        const sessions = new Set<string>();
        let maxOrd = 0;
        let extUserId: string | null = null;
        let profileId: string | null = null;
        let identifiedAt: number | null = null;
        let traitName: string | null = null;
        let traitImage: string | null = null;
        let traits: Record<string, string> | undefined;

        const sortedLife = [...lifeEvents].sort(
          (a, b) => a.occurredAt - b.occurredAt || a.receivedAt - b.receivedAt,
        );
        let country: string | null = null;
        let region: string | null = null;
        let city: string | null = null;
        let device: string | null = null;
        let browser: string | null = null;
        let os: string | null = null;
        let referrer: string | null = null;
        let channel: string | null = null;
        let hostname: string | null = null;
        let entryPath: string | null = latestWinEntryPath;
        let lastPath: string | null = null;
        let attributionJson: string | null = latestWinAttr;
        let adClickIdsJson: string | null = null;
        let richContextJson: string | null = null;

        for (const ev of sortedLife) {
          firstSeenAt = Math.min(firstSeenAt, ev.occurredAt);
          lastSeenAt = Math.max(lastSeenAt, ev.occurredAt);
          if (ev.sessionId) sessions.add(ev.sessionId);
          if (ev.visitOrdinal && ev.visitOrdinal > maxOrd) maxOrd = ev.visitOrdinal;
          if (ev.externalUserId) extUserId = ev.externalUserId;

          if (ev.kind === "identify") {
            identifiedAt = identifiedAt === null ? ev.receivedAt : Math.min(identifiedAt, ev.receivedAt);
            const meta = parseStringRecord(ev.metadataJson);
            if (meta.profileId) profileId = meta.profileId;
            if (meta.name) traitName = meta.name;
            if (meta.image) traitImage = meta.image;
            const cleanTraits = stripReservedPublicTraits(meta);
            if (Object.keys(cleanTraits).length > 0) traits = cleanTraits;
          }

          const dims = parseStringRecord(ev.dimensionsJson);
          if (dims.country) country = dims.country;
          if (dims.region) region = dims.region;
          if (dims.city) city = dims.city;
          if (dims.device) device = dims.device;
          if (dims.browser) browser = dims.browser;
          if (dims.os) os = dims.os;
          if (ev.referrer) referrer = ev.referrer;
          if (ev.channel) channel = ev.channel;
          if (ev.hostname) hostname = ev.hostname;
          if (ev.entryPath) entryPath = ev.entryPath;
          if (ev.path) lastPath = ev.path;
          if (ev.attributionJson) attributionJson = ev.attributionJson;
          if (ev.adClickIdsJson) adClickIdsJson = ev.adClickIdsJson;
          if (ev.richContextJson) richContextJson = ev.richContextJson;
        }

        const attr = parseStringRecord(attributionJson);
        const adClickIds = parseStringRecord(adClickIdsJson);
        const richCtx = parseJsonObject(richContextJson);

        summaryRows.push({
          visitorId,
          profileId,
          externalUserId: extUserId,
          identifiedAt,
          firstSeenAt,
          lastSeenAt,
          visitCount: Math.max(sessions.size, maxOrd),
          pageviews,
          goalsCount,
          paymentsCount,
          revenueMinor,
          currency: query.currency,
          country,
          region,
          city,
          device,
          browser,
          os,
          referrer,
          channel,
          hostname,
          entryPath,
          lastPath,
          ...(Object.keys(attr).length ? { attribution: attr } : {}),
          ...(Object.keys(adClickIds).length ? { adClickIds } : {}),
          ...(Object.keys(richCtx).length ? { richContext: richCtx as VisitorSummaryRow["richContext"] } : {}),
          ...(traits ? { traits } : {}),
          traitName,
          traitImage,
        });
      } else {
        const vDoc = visitorDocsById[visitorId];
        if (!vDoc) continue;
        const rawTraits = stripReservedPublicTraits(parseStringRecord(vDoc.traitsJson));
        const attr = parseStringRecord(latestWinAttr);
        const adClickIds = parseStringRecord(vDoc.adClickIdsJson);
        const richCtx = parseJsonObject(vDoc.richContextJson);

        summaryRows.push({
          visitorId,
          profileId: vDoc.profileId ?? null,
          externalUserId: vDoc.externalUserId ?? null,
          identifiedAt: vDoc.identifiedAt ?? null,
          firstSeenAt: vDoc.firstSeenAt,
          lastSeenAt: vDoc.lastSeenAt,
          visitCount: vDoc.visitCount,
          pageviews,
          goalsCount,
          paymentsCount,
          revenueMinor,
          currency: query.currency,
          country: vDoc.lastCountry ?? null,
          region: vDoc.lastRegion ?? null,
          city: vDoc.lastCity ?? null,
          device: vDoc.lastDevice ?? null,
          browser: vDoc.lastBrowser ?? null,
          os: vDoc.lastOs ?? null,
          referrer: vDoc.lastReferrer ?? null,
          channel: vDoc.lastChannel ?? null,
          hostname: vDoc.lastHostname ?? null,
          entryPath: latestWinEntryPath,
          lastPath: vDoc.lastPath ?? null,
          ...(Object.keys(attr).length ? { attribution: attr } : {}),
          ...(Object.keys(adClickIds).length ? { adClickIds } : {}),
          ...(Object.keys(richCtx).length ? { richContext: richCtx as VisitorSummaryRow["richContext"] } : {}),
          ...(Object.keys(rawTraits).length ? { traits: rawTraits } : {}),
          traitName: vDoc.traitName ?? null,
          traitImage: vDoc.traitImage ?? null,
        });
      }
    }

    summaryRows.sort((a, b) => b.lastSeenAt - a.lastSeenAt || a.visitorId.localeCompare(b.visitorId));
    const offset = Math.max(0, query.offset);
    const limit = Math.max(1, Math.min(query.limit, 100));
    const slice = summaryRows.slice(offset, offset + limit);
    const unmappedCurrencyDays = [...unmappedMap.values()].sort(
      (a, b) => a.dateKey.localeCompare(b.dateKey) || a.currency.localeCompare(b.currency),
    );

    return {
      rows: slice,
      total: summaryRows.length,
      hasMore: offset + slice.length < summaryRows.length,
      ...(unmappedCurrencyDays.length ? { unmappedCurrencyDays } : {}),
    };
  }

  async queryVisitorTimelines(
    websiteId: string,
    visitorIds: string[],
    opts?: { limit?: number; includeTechnical?: boolean; asOf?: number },
  ): Promise<Record<string, VisitorTimelineResult>> {
    const uniqueIds = [...new Set(visitorIds.filter(Boolean))];
    const out: Record<string, VisitorTimelineResult> = {};
    for (const vid of uniqueIds) {
      out[vid] = { visitorId: vid, events: [], total: 0, hasMore: false };
    }
    if (uniqueIds.length === 0) return out;

    const events = await this.loadEffectiveEvents(websiteId, {
      visitorIds: uniqueIds,
      asOf: opts?.asOf,
    });
    const includeTech = opts?.includeTechnical ?? false;
    const filtered = events
      .filter((ev) => {
        if (ev.kind === "crawler") return false;
        if (!includeTech && (ev.kind === "heartbeat" || ev.kind === "exit")) return false;
        return true;
      })
      .sort(
        (a, b) =>
          a.occurredAt - b.occurredAt ||
          a.receivedAt - b.receivedAt ||
          a.eventKey.localeCompare(b.eventKey),
      );

    for (const ev of filtered) {
      if (!ev.visitorId || !out[ev.visitorId]) continue;
      const meta = parseStringRecord(ev.metadataJson);
      const item: VisitorTimelineEvent = {
        eventKey: ev.eventKey,
        kind: ev.kind,
        ...(ev.name ? { name: ev.name } : {}),
        occurredAt: ev.occurredAt,
        receivedAt: ev.receivedAt,
        ...(ev.path ? { path: ev.path } : {}),
        ...(ev.hostname ? { hostname: ev.hostname } : {}),
        ...(ev.referrer ? { referrer: ev.referrer } : {}),
        ...(ev.channel ? { channel: ev.channel } : {}),
        ...(ev.amountMinor !== null && ev.amountMinor !== undefined
          ? { amountMinor: ev.amountMinor }
          : {}),
        ...(ev.currency ? { currency: ev.currency } : {}),
        ...(ev.siteAmountMinor !== null && ev.siteAmountMinor !== undefined
          ? { siteAmountMinor: ev.siteAmountMinor }
          : {}),
        ...(ev.siteCurrency ? { siteCurrency: ev.siteCurrency } : {}),
        ...(ev.isRenewal ? { isRenewal: ev.isRenewal } : {}),
        ...(ev.isFreeTrial ? { isFreeTrial: ev.isFreeTrial } : {}),
        ...(ev.conversionEligible !== undefined
          ? { conversionEligible: ev.conversionEligible }
          : {}),
        ...(Object.keys(meta).length ? { metadata: meta } : {}),
      };
      out[ev.visitorId].events.push(item);
    }

    for (const vid of uniqueIds) {
      const bucket = out[vid];
      bucket.total = bucket.events.length;
      if (opts?.limit !== undefined && bucket.events.length > opts.limit) {
        bucket.events = bucket.events.slice(0, opts.limit);
        bucket.hasMore = true;
      }
    }

    return out;
  }

  async queryVisitorActivity(
    websiteId: string,
    query: {
      visitorId: string;
      startAt: number;
      endAtExclusive: number;
      timezone: string;
      asOf?: number;
    },
  ): Promise<VisitorActivityHeatmap> {
    const events = await this.loadEffectiveEvents(websiteId, {
      visitorIds: [query.visitorId],
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      asOf: query.asOf,
    });

    const dayMap = new Map<
      string,
      { events: number; pageviews: number; goals: number; payments: number }
    >();
    for (const ev of events) {
      if (ev.kind === "crawler") continue;
      const dateKey = formatDateInZone(ev.occurredAt, query.timezone);
      const entry = dayMap.get(dateKey) ?? { events: 0, pageviews: 0, goals: 0, payments: 0 };
      entry.events += 1;
      if (ev.kind === "pageview") entry.pageviews += 1;
      if (ev.kind === "goal") entry.goals += 1;
      if (ev.kind === "capture" && ev.conversionEligible) entry.payments += 1;
      dayMap.set(dateKey, entry);
    }

    return {
      visitorId: query.visitorId,
      asOf: query.asOf ?? Date.now(),
      timezone: query.timezone,
      days: [...dayMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, counts]) => ({ date, ...counts })),
    };
  }

  async queryRealtimeSnapshot(
    websiteId: string,
    sinceMs: number,
    limit = 2000,
  ): Promise<RealtimeSnapshotData> {
    const now = Date.now();
    const safeLimit = Math.max(1, Math.min(limit, 2000));
    const takeLimit = Math.min(safeLimit * 4, 2000);
    let docs: any[];
    let complete: boolean;
    if (this.db) {
      docs = await buildIndexedQuery(this.db, this.tables.events, "by_site_occurred", {
        eq: [{ field: "websiteId", value: websiteId }],
        gte: { field: "occurredAt", value: sinceMs },
        order: "desc",
      }).take(takeLimit);
      complete = docs.length < takeLimit;
    } else {
      const page = await this.readPage(
        this.tables.events,
        "by_site_occurred",
        {
          eq: [{ field: "websiteId", value: websiteId }],
          gte: { field: "occurredAt", value: sinceMs },
          order: "desc",
        },
        null,
        takeLimit,
      );
      docs = page.page;
      complete = page.isDone;
    }

    const visitorMap = new Map<string, RealtimeSnapshotData["visitors"][number]>();
    const liveEvents: RealtimeSnapshotData["events"] = [];
    const paidVisitors = new Set<string>();
    const sessionStarts = new Map<string, number>();

    const recentEvents = docs
      .filter((d) => d.deletedAt === null && d.kind !== "crawler")
      .map(mapEventDoc);

    const vIds = [...new Set(recentEvents.map((e) => e.visitorId).filter((v): v is string => Boolean(v)))];
    for (const chunk of chunkItems(vIds, 32)) {
      const capBatches = await this.readBatch(
        chunk.map((vid) => ({
          tableName: this.tables.events,
          indexName: "by_site_visitor_kind",
          spec: {
            eq: [
              { field: "websiteId", value: websiteId },
              { field: "visitorId", value: vid },
              { field: "kind", value: "capture" },
            ],
          },
        })),
      );
      for (let i = 0; i < chunk.length; i++) {
        if ((capBatches[i] ?? []).some((cap) => cap.conversionEligible && cap.deletedAt === null)) {
          paidVisitors.add(chunk[i]);
        }
      }
    }

    const rtSessionIds = [
      ...new Set(recentEvents.map((e) => e.sessionId).filter((s): s is string => Boolean(s))),
    ];
    for (const chunk of chunkItems(rtSessionIds, 32)) {
      const sessBatches = await this.readBatch(
        chunk.map((sid) => ({
          tableName: this.tables.visitorSessions,
          indexName: "by_site_session",
          spec: {
            eq: [
              { field: "websiteId", value: websiteId },
              { field: "sessionId", value: sid },
            ],
          },
          maxItems: 1,
        })),
      );
      for (let i = 0; i < chunk.length; i++) {
        const sess = sessBatches[i]?.[0];
        if (sess) sessionStarts.set(chunk[i], sess.startedAt);
      }
    }

    for (const ev of recentEvents) {
      if (
        ev.visitorId &&
        (ev.kind === "pageview" || ev.kind === "goal" || ev.kind === "capture" || ev.kind === "outbound") &&
        liveEvents.length < Math.min(safeLimit, 100)
      ) {
        liveEvents.push({
          id: ev.eventKey,
          visitorId: ev.visitorId,
          at: ev.occurredAt,
          kind: ev.kind === "capture" ? "payment" : ev.kind,
          label: ev.name ?? ev.path ?? ev.kind,
        });
      }
      if (!ev.visitorId) continue;
      const dims = parseStringRecord(ev.dimensionsJson);
      let existing = visitorMap.get(ev.visitorId);
      if (!existing && visitorMap.size < safeLimit) {
        existing = {
          id: ev.visitorId,
          active: true,
          at: ev.occurredAt,
          country: dims.country ?? "",
          region: dims.region ?? "",
          city: dims.city ?? "",
          browser: dims.browser ?? "",
          device: dims.device ?? "",
          referrer: ev.referrer ?? "",
          path: ev.path ?? "/",
          goals: [],
          paid: paidVisitors.has(ev.visitorId),
          visitOrdinal: ev.visitOrdinal ?? null,
          sessionStartedAt: ev.sessionId ? (sessionStarts.get(ev.sessionId) ?? null) : null,
        };
        visitorMap.set(ev.visitorId, existing);
      }
      if (existing && ev.kind === "goal" && ev.name && !existing.goals.includes(ev.name)) {
        existing.goals.push(ev.name);
      }
    }

    return {
      at: now,
      visitors: [...visitorMap.values()],
      events: liveEvents,
      complete,
    };
  }

  async listFunnels(websiteId: string): Promise<FunnelRecord[]> {
    const docs = this.db
      ? await buildIndexedQuery(this.db, this.tables.funnels, "by_site_active_order", {
          eq: [
            { field: "websiteId", value: websiteId },
            { field: "active", value: true },
          ],
        }).collect()
      : await this.collectAllPages(this.tables.funnels, "by_site_active_order", {
          eq: [
            { field: "websiteId", value: websiteId },
            { field: "active", value: true },
          ],
        });
    return docs
      .filter((d) => d.archivedAt === null)
      .map(mapFunnelDoc)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  }

  async saveFunnel(input: SaveFunnelInput): Promise<FunnelRecord> {
    return this.runWrite({ op: "saveFunnel", input });
  }

  async deleteFunnel(websiteId: string, funnelId: string): Promise<{ deleted: boolean }> {
    return this.runWrite({ op: "deleteFunnel", websiteId, funnelId });
  }

  async listNotes(query: NoteListQuery): Promise<{
    rows: NoteRecord[];
    total: number;
    hasMore: boolean;
  }> {
    const docs = this.db
      ? await buildIndexedQuery(this.db, this.tables.notes, "by_site_timestamp", {
          eq: [{ field: "websiteId", value: query.websiteId }],
          ...(query.startAt !== undefined
            ? { gte: { field: "timestamp", value: query.startAt } }
            : {}),
          ...(query.endAtExclusive !== undefined
            ? { lt: { field: "timestamp", value: query.endAtExclusive } }
            : {}),
          order: "desc",
        }).collect()
      : await this.collectAllPages(this.tables.notes, "by_site_timestamp", {
          eq: [{ field: "websiteId", value: query.websiteId }],
          ...(query.startAt !== undefined
            ? { gte: { field: "timestamp", value: query.startAt } }
            : {}),
          ...(query.endAtExclusive !== undefined
            ? { lt: { field: "timestamp", value: query.endAtExclusive } }
            : {}),
          order: "desc",
        });

    const filtered = docs
      .filter((d) => query.source === undefined || d.source === query.source)
      .map(mapNoteDoc);
    const offset = Math.max(0, query.offset);
    const limit = Math.max(1, Math.min(query.limit, 1000));
    const slice = filtered.slice(offset, offset + limit);
    return {
      rows: slice,
      total: filtered.length,
      hasMore: offset + slice.length < filtered.length,
    };
  }

  async upsertNoteIdempotent(
    input: UpsertNoteInput,
  ): Promise<{ note: NoteRecord; created: boolean }> {
    return this.runWrite({ op: "upsertNoteIdempotent", input });
  }

  async updateNote(
    websiteId: string,
    noteId: string,
    patch: { text?: string; timestamp?: number },
  ): Promise<NoteRecord | null> {
    return this.runWrite({ op: "updateNote", websiteId, noteId, patch });
  }

  async deleteNote(websiteId: string, noteId: string): Promise<{ deleted: boolean }> {
    return this.runWrite({ op: "deleteNote", websiteId, noteId });
  }

  async listAlerts(websiteId: string): Promise<AlertRecord[]> {
    const now = Date.now();
    const docs = this.db
      ? await buildIndexedQuery(this.db, this.tables.alerts, "by_site_archived", {
          eq: [
            { field: "websiteId", value: websiteId },
            { field: "archivedAt", value: null },
          ],
        }).collect()
      : await this.collectAllPages(this.tables.alerts, "by_site_archived", {
          eq: [
            { field: "websiteId", value: websiteId },
            { field: "archivedAt", value: null },
          ],
        });
    return docs
      .map((d) => mapAlertDoc(d, now))
      .sort((a, b) => a.createdAt - b.createdAt || a.alertId.localeCompare(b.alertId));
  }

  async saveAlert(input: SaveAlertInput, expectedRevision?: number): Promise<AlertRecord> {
    return this.runWrite({ op: "saveAlert", input, expectedRevision });
  }

  async deleteAlert(websiteId: string, alertId: string): Promise<{ deleted: boolean }> {
    return this.runWrite({ op: "deleteAlert", websiteId, alertId });
  }

  async recordDeliveryIdempotent(
    input: RecordDeliveryInput,
  ): Promise<{ inserted: boolean; delivery: DeliveryRecord }> {
    return this.runWrite({ op: "recordDeliveryIdempotent", input });
  }

  async updateDeliveryStatus(
    deliveryId: string,
    status: DeliveryStatus,
    receipt?: { providerMessageId?: string; error?: string },
  ): Promise<void> {
    await this.runWrite({ op: "updateDeliveryStatus", deliveryId, status, receipt });
  }

  async listDeliveries(query: DeliveryListQuery): Promise<{
    rows: DeliveryRecord[];
    counts: { sent: number; failed: number; total: number };
    hasMore: boolean;
  }> {
    let counts = { sent: 0, failed: 0, total: 0 };
    if (query.alertId) {
      if (query.kind && query.kind !== "alert") {
        counts = { sent: 0, failed: 0, total: 0 };
      } else {
        const alertDoc = await this.getFirst(this.tables.alerts, "by_site_alert", {
          eq: [
            { field: "websiteId", value: query.websiteId },
            { field: "alertId", value: query.alertId },
          ],
        });
        if (alertDoc) {
          counts = {
            sent: alertDoc.sentCount,
            failed: alertDoc.failedCount,
            total: alertDoc.deliveryCount,
          };
        }
      }
    } else {
      const siteDoc = await this.getFirst(this.tables.websites, "by_website_id", {
        eq: [{ field: "websiteId", value: query.websiteId }],
      });
      if (siteDoc) {
        const all = parseDeliveryCounters(siteDoc.deliveryCountersJson);
        if (query.kind) {
          counts = { ...all[query.kind] };
        } else {
          counts = {
            sent: all.alert.sent + all.weekly_report.sent + all.spike_report.sent,
            failed: all.alert.failed + all.weekly_report.failed + all.spike_report.failed,
            total: all.alert.total + all.weekly_report.total + all.spike_report.total,
          };
        }
      }
    }

    const needsExactStatusCount =
      query.status !== undefined && query.status !== "sent" && query.status !== "failed";
    if (query.status === "sent") {
      counts = { sent: counts.sent, failed: 0, total: counts.sent };
    } else if (query.status === "failed") {
      counts = { sent: 0, failed: counts.failed, total: counts.failed };
    }

    const limit = Math.max(1, Math.min(query.limit, 100));
    const parsedCursor =
      query.cursor && /^\d+$/.test(query.cursor) ? Number.parseInt(query.cursor, 10) : 0;
    const offset = Math.max(0, query.offset ?? parsedCursor);
    const opaqueCursor =
      query.offset === undefined && query.cursor && !/^\d+$/.test(query.cursor)
        ? query.cursor
        : null;

    let indexName = "by_site_triggered";
    const eq: IndexFilterSpec["eq"] = [{ field: "websiteId", value: query.websiteId }];
    if (query.alertId && query.status) {
      indexName = "by_site_alert_status";
      eq.push({ field: "alertId", value: query.alertId }, { field: "status", value: query.status });
    } else if (query.alertId) {
      indexName = "by_site_alert_triggered";
      eq.push({ field: "alertId", value: query.alertId });
    } else if (query.kind && query.status) {
      indexName = "by_site_kind_status";
      eq.push({ field: "kind", value: query.kind }, { field: "status", value: query.status });
    } else if (query.kind) {
      indexName = "by_site_kind_triggered";
      eq.push({ field: "kind", value: query.kind });
    } else if (query.status) {
      indexName = "by_site_status";
      eq.push({ field: "status", value: query.status });
    }

    const matching: any[] = [];
    let pageCursor: string | null = opaqueCursor;
    let lastIsDone = true;
    const pageSize = Math.min(200, Math.max(limit + 1, offset + limit + 1));
    while (true) {
      const page = await this.readPage(
        this.tables.deliveries,
        indexName,
        { eq, order: "desc" },
        pageCursor,
        pageSize,
      );
      for (const d of page.page) {
        if (query.kind && d.kind !== query.kind) continue;
        if (query.alertId && d.alertId !== query.alertId) continue;
        if (query.status && d.status !== query.status) continue;
        matching.push(d);
      }
      lastIsDone = page.isDone;
      if (page.isDone) break;
      if (!needsExactStatusCount && matching.length >= offset + limit + 1) {
        const boundaryItem = matching[offset + limit - 1];
        const lastFetched = page.page[page.page.length - 1];
        if (!lastFetched || lastFetched.triggeredAt < boundaryItem.triggeredAt) {
          break;
        }
      }
      pageCursor = page.continueCursor;
    }

    if (needsExactStatusCount) {
      counts = { sent: 0, failed: 0, total: matching.length };
    }

    matching.sort((a, b) => b.triggeredAt - a.triggeredAt || a.dedupKey.localeCompare(b.dedupKey));
    const slice = matching.slice(offset, offset + limit);
    return {
      rows: slice.map(mapDeliveryDoc),
      counts,
      hasMore: matching.length > offset + limit || !lastIsDone,
    };
  }

  async getIntegrationConnection(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<IntegrationConnectionRecord | null> {
    const doc = await this.getFirst(this.tables.integrationConnections, "by_site_provider", {
      eq: [
        { field: "websiteId", value: websiteId },
        { field: "provider", value: provider },
      ],
    });
    return doc ? mapIntegrationDoc(doc) : null;
  }

  async listIntegrationConnections(
    websiteId: string,
    filter?: { category?: "payment" | "source" },
  ): Promise<IntegrationConnectionRecord[]> {
    const docs = this.db
      ? await buildIndexedQuery(this.db, this.tables.integrationConnections, "by_site_provider", {
          eq: [{ field: "websiteId", value: websiteId }],
        }).collect()
      : await this.collectAllPages(this.tables.integrationConnections, "by_site_provider", {
          eq: [{ field: "websiteId", value: websiteId }],
        });
    return docs
      .filter((d) => filter?.category === undefined || d.category === filter.category)
      .map(mapIntegrationDoc)
      .sort((a, b) => a.provider.localeCompare(b.provider));
  }

  async upsertIntegrationConnection(
    input: UpsertIntegrationConnectionInput,
  ): Promise<IntegrationConnectionRecord> {
    return this.runWrite({ op: "upsertIntegrationConnection", input });
  }

  async deleteIntegrationConnection(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<{ deleted: boolean }> {
    return this.runWrite({ op: "deleteIntegrationConnection", websiteId, provider });
  }

  async getSearchConsoleRollups(
    websiteId: string,
    query: SearchConsoleQuery,
  ): Promise<SearchConsoleRollupResult> {
    const dateKeys = new Set(dateKeysBetween(query.startAt, query.endAtExclusive, query.timezone));
    const docs = await this.collectAllPages(this.tables.dailyRollups, "by_site_kind_end", {
      eq: [
        { field: "websiteId", value: websiteId },
        { field: "kind", value: "search_day" },
      ],
      gt: { field: "endAtExclusive", value: query.startAt - 2 * 86_400_000 },
      lt: { field: "endAtExclusive", value: query.endAtExclusive + 2 * 86_400_000 },
    });

    const kwMap = new Map<
      string,
      { clicks: number; impressions: number; positionSum: number; count: number; estimatedMinor: number }
    >();
    let estimatedThrough: string | undefined;

    for (const row of docs) {
      const overlaps = row.endAtExclusive > query.startAt && row.startAt < query.endAtExclusive;
      if (!overlaps && !dateKeys.has(row.dateKey)) continue;
      if (query.searchPath && row.dimensionKey !== query.searchPath) continue;
      const m = parseJsonObject(row.metricsJson);
      const am = parseJsonObject(row.archiveMetricsJson);
      const clicks = typeof m.clicks === "number" ? m.clicks : 0;
      const impressions = typeof m.impressions === "number" ? m.impressions : 0;
      const pos =
        typeof m.position === "number"
          ? m.position
          : typeof am.position === "number"
            ? am.position
            : 0;
      const est =
        typeof m.estimatedMinor === "number"
          ? m.estimatedMinor
          : typeof am.estimatedMinor === "number"
            ? am.estimatedMinor
            : 0;
      if (!estimatedThrough || row.dateKey > estimatedThrough) estimatedThrough = row.dateKey;
      const entry = kwMap.get(row.dimensionValue) ?? {
        clicks: 0,
        impressions: 0,
        positionSum: 0,
        count: 0,
        estimatedMinor: 0,
      };
      entry.clicks += clicks;
      entry.impressions += impressions;
      entry.positionSum += pos * Math.max(1, impressions);
      entry.count += Math.max(1, impressions);
      entry.estimatedMinor += est;
      kwMap.set(row.dimensionValue, entry);
    }

    const allRows: SearchConsoleKeywordRow[] = [...kwMap.entries()]
      .map(([value, agg]) => ({
        value,
        clicks: agg.clicks,
        impressions: agg.impressions,
        ctr: agg.impressions > 0 ? Number((agg.clicks / agg.impressions).toFixed(4)) : 0,
        position: agg.count > 0 ? Number((agg.positionSum / agg.count).toFixed(2)) : 0,
        ...(agg.estimatedMinor > 0 ? { estimatedMinor: agg.estimatedMinor } : {}),
      }))
      .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.value.localeCompare(b.value));

    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.max(1, Math.min(query.limit ?? 100, 1000));
    return {
      rows: allRows.slice(offset, offset + limit),
      status: allRows.length > 0 ? "ok" : "empty",
      ...(estimatedThrough ? { estimatedThrough } : {}),
    };
  }

  async getRoasRollups(websiteId: string, query: RoasQuery): Promise<RoasRollupResult> {
    const dateKeys = new Set(dateKeysBetween(query.startAt, query.endAtExclusive, query.timezone));
    const docs = await this.collectAllPages(this.tables.dailyRollups, "by_site_kind_end", {
      eq: [
        { field: "websiteId", value: websiteId },
        { field: "kind", value: "roas_day" },
      ],
      gt: { field: "endAtExclusive", value: query.startAt - 2 * 86_400_000 },
      lt: { field: "endAtExclusive", value: query.endAtExclusive + 2 * 86_400_000 },
    });

    const byDate = new Map<
      string,
      {
        date: string;
        amountMinor: number;
        currency: string;
        clicks: number;
        impressions: number;
        campaigns: NonNullable<RoasDayRow["campaigns"]>;
      }
    >();

    for (const row of docs) {
      const overlaps = row.endAtExclusive > query.startAt && row.startAt < query.endAtExclusive;
      if (!overlaps && !dateKeys.has(row.dateKey)) continue;
      if (query.campaignIds && query.campaignIds.length > 0 && row.dimensionKey === "campaign") {
        if (!query.campaignIds.includes(row.dimensionValue)) continue;
      }
      const m = parseJsonObject(row.metricsJson);
      const am = parseJsonObject(row.archiveMetricsJson);
      const spend = typeof m.adSpendMinor === "number" ? m.adSpendMinor : 0;
      const clicks = typeof m.clicks === "number" ? m.clicks : 0;
      const impressions = typeof m.impressions === "number" ? m.impressions : 0;
      const entry: {
        date: string;
        amountMinor: number;
        currency: string;
        clicks: number;
        impressions: number;
        campaigns: NonNullable<RoasDayRow["campaigns"]>;
      } = byDate.get(row.dateKey) ?? {
        date: row.dateKey,
        amountMinor: 0,
        currency: row.siteCurrency || query.currency,
        clicks: 0,
        impressions: 0,
        campaigns: [],
      };
      entry.amountMinor += spend;
      entry.clicks += clicks;
      entry.impressions += impressions;
      if (row.dimensionKey === "campaign" && row.dimensionValue) {
        entry.campaigns.push({
          id: row.dimensionValue,
          name: typeof am.campaignName === "string" ? am.campaignName : row.dimensionValue,
          amountMinor: spend,
          impressions,
          clicks,
          reach: typeof am.reach === "number" ? am.reach : 0,
          ...(typeof am.purchaseValueMinor === "number"
            ? { purchaseValueMinor: am.purchaseValueMinor }
            : {}),
        });
      }
      byDate.set(row.dateKey, entry);
    }

    const spend: RoasDayRow[] = [...byDate.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({
        date: d.date,
        amountMinor: d.amountMinor,
        currency: d.currency,
        clicks: d.clicks,
        impressions: d.impressions,
        ...(d.campaigns.length ? { campaigns: d.campaigns } : {}),
      }));

    return {
      spend,
      status: spend.length > 0 ? "ok" : "empty",
    };
  }

  async createImportRun(input: CreateImportRunInput): Promise<ImportRunRecord> {
    return this.runWrite({ op: "createImportRun", input });
  }

  async updateImportRun(
    importRunId: string,
    patch: UpdateImportRunPatch,
  ): Promise<ImportRunRecord> {
    return this.runWrite({ op: "updateImportRun", importRunId, patch });
  }

  async listImportRuns(websiteId: string): Promise<ImportRunRecord[]> {
    const docs = this.db
      ? await buildIndexedQuery(this.db, this.tables.importRuns, "by_site_started", {
          eq: [{ field: "websiteId", value: websiteId }],
          order: "desc",
        }).collect()
      : await this.collectAllPages(this.tables.importRuns, "by_site_started", {
          eq: [{ field: "websiteId", value: websiteId }],
          order: "desc",
        });
    return docs.map(mapImportRunDoc);
  }
}

export class ConvexAuthUserStore implements AuthUserStore {
  readonly tables: ConvexTableNames;
  private readonly ctx: ConvexStoreContext;
  private readonly internalFunctions?: ConvexStoreInternalRefs;

  constructor(ctx: ConvexStoreContext, options?: ConvexStoreOptions) {
    this.ctx = ctx;
    this.tables = resolveConvexTableNames({
      tablePrefix: options?.tablePrefix,
      includeAuthUsers: true,
    });
    this.internalFunctions = options?.internalFunctions;
  }

  private get authUsersTable(): string {
    if (!this.tables.authUsers) {
      throw new Error("ConvexAuthUserStore requires includeAuthUsers: true.");
    }
    return this.tables.authUsers;
  }

  async countAuthUsers(): Promise<number> {
    let total = 0;
    let cursor: string | null = null;
    while (true) {
      if ("db" in this.ctx && this.ctx.db) {
        const res = await buildIndexedQuery(this.ctx.db, this.authUsersTable, "by_email", {}).paginate({
          cursor,
          numItems: 500,
        });
        total += res.page.length;
        if (res.isDone) break;
        cursor = res.continueCursor ?? null;
      } else {
        if (!this.internalFunctions || !this.ctx.runQuery) {
          throw new Error("ConvexAuthUserStore requires db or internalFunctions.");
        }
        const page: PageResult<any> = await this.ctx.runQuery(
          this.internalFunctions.storeReadPage as any,
          {
            tableName: this.authUsersTable,
            indexName: "by_email",
            spec: {},
            cursor,
            numItems: 500,
          },
        );
        total += page.page.length;
        if (page.isDone) break;
        cursor = page.continueCursor;
      }
    }
    return total;
  }

  async createInitialAuthUser(input: UpsertAuthUserInput): Promise<AuthUserRecord> {
    if ("db" in this.ctx && this.ctx.db && "insert" in this.ctx.db) {
      return executeWriteActionDb(this.ctx.db as GenericDatabaseWriter<any>, this.tables, {
        op: "createInitialAuthUser",
        input,
      });
    }
    if (!this.internalFunctions || !this.ctx.runMutation) {
      throw new Error(
        "ConvexAuthUserStore.createInitialAuthUser requires MutationCtx or internalFunctions.",
      );
    }
    return this.ctx.runMutation(this.internalFunctions.storeMutate as any, {
      action: { op: "createInitialAuthUser", input },
    });
  }

  async upsertAuthUser(input: UpsertAuthUserInput): Promise<AuthUserRecord> {
    if ("db" in this.ctx && this.ctx.db && "insert" in this.ctx.db) {
      return executeWriteActionDb(this.ctx.db as GenericDatabaseWriter<any>, this.tables, {
        op: "upsertAuthUser",
        input,
      });
    }
    if (!this.internalFunctions || !this.ctx.runMutation) {
      throw new Error("ConvexAuthUserStore.upsertAuthUser requires MutationCtx or internalFunctions.");
    }
    return this.ctx.runMutation(this.internalFunctions.storeMutate as any, {
      action: { op: "upsertAuthUser", input },
    });
  }

  async getAuthUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const normalized = email.trim().toLowerCase();
    if ("db" in this.ctx && this.ctx.db) {
      const doc = await buildIndexedQuery(this.ctx.db, this.authUsersTable, "by_email", {
        eq: [{ field: "email", value: normalized }],
      }).first();
      return doc ? mapAuthUserDoc(doc) : null;
    }
    if (!this.internalFunctions || !this.ctx.runQuery) {
      throw new Error("ConvexAuthUserStore requires db or internalFunctions.");
    }
    const page: PageResult<any> = await this.ctx.runQuery(
      this.internalFunctions.storeReadPage as any,
      {
        tableName: this.authUsersTable,
        indexName: "by_email",
        spec: { eq: [{ field: "email", value: normalized }] },
        cursor: null,
        numItems: 1,
      },
    );
    return page.page[0] ? mapAuthUserDoc(page.page[0]) : null;
  }

  async getAuthUserById(userId: string): Promise<AuthUserRecord | null> {
    if ("db" in this.ctx && this.ctx.db) {
      const nid = this.ctx.db.normalizeId(this.authUsersTable, userId);
      const doc = nid ? await this.ctx.db.get(this.authUsersTable, nid) : null;
      return doc ? mapAuthUserDoc(doc) : null;
    }
    if (!this.internalFunctions || !this.ctx.runQuery) {
      throw new Error("ConvexAuthUserStore requires db or internalFunctions.");
    }
    const doc = await this.ctx.runQuery(this.internalFunctions.storeGetById as any, {
      tableName: this.authUsersTable,
      id: userId,
    });
    return doc ? mapAuthUserDoc(doc) : null;
  }

  async updateAuthUser(
    userId: string,
    patch: { name?: string | null; imageUrl?: string | null; passwordHash?: string },
  ): Promise<AuthUserRecord | null> {
    if ("db" in this.ctx && this.ctx.db && "patch" in this.ctx.db) {
      return executeWriteActionDb(this.ctx.db as GenericDatabaseWriter<any>, this.tables, {
        op: "updateAuthUser",
        userId,
        patch,
      });
    }
    if (!this.internalFunctions || !this.ctx.runMutation) {
      throw new Error("ConvexAuthUserStore.updateAuthUser requires MutationCtx or internalFunctions.");
    }
    return this.ctx.runMutation(this.internalFunctions.storeMutate as any, {
      action: { op: "updateAuthUser", userId, patch },
    });
  }
}

export function createConvexAnalyticsStore(
  ctx: ConvexStoreContext,
  options?: ConvexStoreOptions,
): ConvexAnalyticsStore {
  return new ConvexAnalyticsStore(ctx, options);
}

export function createConvexAuthUserStore(
  ctx: ConvexStoreContext,
  options?: ConvexStoreOptions,
): ConvexAuthUserStore {
  return new ConvexAuthUserStore(ctx, options);
}

export type ConvexQueryOrMutationOrActionCtx =
  | GenericQueryCtx<any>
  | GenericMutationCtx<any>
  | GenericActionCtx<any>;
