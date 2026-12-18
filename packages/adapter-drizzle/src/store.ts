import { and, asc, desc, eq, gte, inArray, isNull, lte, lt, ne, or, sql, type SQL } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import {
  calendarRange,
  classifyChannel,
  classifyCrawler,
  convertMinorWithRate,
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  emptyExclusions,
  formatDateInZone,
  isSafeFunnelRegex,
  matchesWildcardPath,
  normalizeCurrencyCode,
  normalizeTokenScopes,
  reportCalendar,
  stripReservedPublicTraits,
  VisitorOwnershipConflictError,
  type AnalyticsStore,
  type ApiTokenRecord,
  type AuthSessionKind,
  type AuthSessionRecord,
  type AuthUserRecord,
  type AuthUserStore,
  type AlertRecord,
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
  type EventContextSourceKind,
  type EventRecord,
  type FunnelRecord,
  type FunnelStepResult,
  type FunnelWindowQuery,
  type FunnelWindowResult,
  type GoalPropertiesQuery,
  type GoalPropertiesWindowResult,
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
  areJsonPayloadsEqual,
  buildCohortFilterCte,
  buildEffectiveEventsCtes,
  buildFunnelStepSql,
  buildFxEventsCte,
  buildFxRatesCte,
  buildGoalFilterConditionSql,
  buildWindowCondition,
  convertRollupMetricsCurrency,
  dateKeysBetween,
  decodeBlobDigests,
  elapsedSecondsToMsSql,
  emptyRollupMetrics,
  emptySummaryTotals,
  extractQueryRows,
  finalizeSummaryRates,
  fromJsonb,
  fromNullableJsonb,
  parseElapsedMs,
  parseJsonObject,
  parseRollupMetrics,
  parseStringArray,
  parseStringRecord,
  quoteIdent,
  randomHex,
  sha256Hex,
  toJsonb,
  toNullableNumber,
  toNumber,
  visitorAudienceDigestHex,
  wildcardToLikePattern,
} from "./helpers";

function createBreakdownMerger(opts: {
  fields?: readonly string[];
  currency: string;
  fxRatesByCurrencyDay?: ReportWindowQuery["fxRatesByCurrencyDay"];
  includeRenewalRevenue: boolean;
  revenueMetric: "net" | "gross";
  unmappedMap: Map<string, UnmappedCurrencyDay>;
}) {
  type MergedBreakdownEntry = {
    item: BreakdownItem;
    archiveVisitors: number;
    archiveCustomers: number;
    liveVisitorsSum: number;
    liveCustomersSum: number;
    liveVisitorsSet: Set<string>;
    liveCustomersSet: Set<string>;
    hasLiveVisitorSet: boolean;
    goalVisitorsSum: number;
    goalCompletionsSum: number;
    hasGoalStats: boolean;
    hasFilteredGoalStats: boolean;
    sessCount: number;
    bounces: number;
    durationMsSum: number;
  };

  const mergedBreakdowns: Record<string, Map<string, MergedBreakdownEntry>> = {};

  const addArchiveBreakdowns = (rows: readonly DailyRollupRecord[]) => {
    for (const ar of rows) {
      const dim = ar.dimensionKey;
      if (opts.fields?.length && !opts.fields.includes(dim)) continue;
      if (!mergedBreakdowns[dim]) mergedBreakdowns[dim] = new Map();
      const conv = convertRollupMetricsCurrency(ar, opts.currency, opts.fxRatesByCurrencyDay);
      if (conv.unmapped) {
        opts.unmappedMap.set(`${conv.unmapped.currency}:${conv.unmapped.dateKey}`, conv.unmapped);
      }
      const m = conv.metrics;
      const val = ar.dimensionValue;
      const evCount = m.events ?? (m.pageviews > 0 ? m.pageviews : m.payments);
      const cust = m.customers ?? 0;
      const effGross = opts.includeRenewalRevenue ? m.grossMinor : m.grossMinor - m.renewalMinor;
      const effRefunds = opts.includeRenewalRevenue
        ? m.refundsMinor
        : m.refundsMinor - m.renewalRefundsMinor;
      const rev = opts.revenueMetric === "gross" ? effGross : effGross - effRefunds;

      const existing = mergedBreakdowns[dim].get(val) ?? {
        item: {
          value: val,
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
        },
        archiveVisitors: 0,
        archiveCustomers: 0,
        liveVisitorsSum: 0,
        liveCustomersSum: 0,
        liveVisitorsSet: new Set<string>(),
        liveCustomersSet: new Set<string>(),
        hasLiveVisitorSet: false,
        goalVisitorsSum: 0,
        goalCompletionsSum: 0,
        hasGoalStats: dim === "goal",
        hasFilteredGoalStats: false,
        sessCount: 0,
        bounces: 0,
        durationMsSum: 0,
      };
      existing.archiveVisitors += m.visitors;
      existing.archiveCustomers += cust;
      existing.item.sessions += m.sessions;
      existing.item.pageviews += m.pageviews;
      existing.item.events += evCount;
      existing.item.payments += m.payments;
      existing.item.revenueMinor += rev;
      if (dim === "goal") {
        existing.goalVisitorsSum += m.visitors;
        existing.goalCompletionsSum += evCount;
        existing.hasGoalStats = true;
      }
      existing.sessCount += m.sessions;
      existing.bounces += m.bounces;
      existing.durationMsSum += m.durationMsSum;
      mergedBreakdowns[dim].set(val, existing);
    }
  };

  const mergeLiveBreakdowns = (
    liveBreakdowns: Record<string, BreakdownItem[]>,
    liveSessionAggs: Record<
      string,
      Map<string, { sessions: number; bounces: number; durationMsSum: number }>
    >,
    liveVisitorSets?: Record<string, Map<string, { visitors: Set<string>; customers: Set<string> }>>,
  ) => {
    for (const [dim, items] of Object.entries(liveBreakdowns)) {
      if (!mergedBreakdowns[dim]) mergedBreakdowns[dim] = new Map();
      const visitorSetMap = liveVisitorSets?.[dim];
      const sessionAggMap = liveSessionAggs[dim];
      const hasLayerVisitorMap = Boolean(liveVisitorSets);
      for (const item of items) {
        const visitorSetEntry = visitorSetMap?.get(item.value);
        const sessionAgg = sessionAggMap?.get(item.value);
        const prev = mergedBreakdowns[dim].get(item.value);
        const liveHasGoal =
          item.goalVisitors !== undefined || item.goalCompletions !== undefined;
        const liveFilteredGoal =
          dim === "goal" &&
          item.goalVisitors !== undefined &&
          item.goalVisitors !== item.visitors;
        if (!prev) {
          const liveVisitorsSet = new Set<string>();
          const liveCustomersSet = new Set<string>();
          if (visitorSetEntry) {
            for (const v of visitorSetEntry.visitors) liveVisitorsSet.add(v);
            for (const c of visitorSetEntry.customers) liveCustomersSet.add(c);
          }
          mergedBreakdowns[dim].set(item.value, {
            item: { ...item },
            archiveVisitors: 0,
            archiveCustomers: 0,
            liveVisitorsSum: hasLayerVisitorMap ? 0 : item.visitors,
            liveCustomersSum: hasLayerVisitorMap ? 0 : item.customers,
            liveVisitorsSet,
            liveCustomersSet,
            hasLiveVisitorSet: hasLayerVisitorMap,
            goalVisitorsSum:
              liveHasGoal ? (item.goalVisitors ?? 0) : dim === "goal" ? item.visitors : 0,
            goalCompletionsSum:
              liveHasGoal ? (item.goalCompletions ?? 0) : dim === "goal" ? item.events : 0,
            hasGoalStats: liveHasGoal || dim === "goal",
            hasFilteredGoalStats: liveFilteredGoal,
            sessCount: sessionAgg?.sessions ?? 0,
            bounces: sessionAgg?.bounces ?? 0,
            durationMsSum: sessionAgg?.durationMsSum ?? 0,
          });
        } else {
          if (hasLayerVisitorMap) {
            prev.hasLiveVisitorSet = true;
            if (visitorSetEntry) {
              for (const v of visitorSetEntry.visitors) prev.liveVisitorsSet.add(v);
              for (const c of visitorSetEntry.customers) prev.liveCustomersSet.add(c);
            }
          } else {
            prev.liveVisitorsSum += item.visitors;
            prev.liveCustomersSum += item.customers;
          }
          prev.item.sessions += item.sessions;
          prev.item.pageviews += item.pageviews;
          prev.item.events += item.events;
          prev.item.payments += item.payments;
          prev.item.revenueMinor += item.revenueMinor;
          if (liveHasGoal || dim === "goal") {
            prev.hasGoalStats = true;
            if (liveFilteredGoal) prev.hasFilteredGoalStats = true;
            prev.goalVisitorsSum += item.goalVisitors ?? (dim === "goal" ? item.visitors : 0);
            prev.goalCompletionsSum += item.goalCompletions ?? (dim === "goal" ? item.events : 0);
          }
          prev.sessCount += sessionAgg?.sessions ?? 0;
          prev.bounces += sessionAgg?.bounces ?? 0;
          prev.durationMsSum += sessionAgg?.durationMsSum ?? 0;
        }
      }
    }
  };

  const finalize = (): Record<string, BreakdownItem[]> => {
    const breakdownsOut: Record<string, BreakdownItem[]> = {};
    for (const [dim, map] of Object.entries(mergedBreakdowns)) {
      breakdownsOut[dim] = [...map.values()]
        .map((entry) => {
          const visitors =
            entry.archiveVisitors +
            (entry.hasLiveVisitorSet ? entry.liveVisitorsSet.size : entry.liveVisitorsSum) +
            (entry.hasLiveVisitorSet ? entry.liveVisitorsSum : 0);
          const customers =
            entry.archiveCustomers +
            (entry.hasLiveVisitorSet ? entry.liveCustomersSet.size : entry.liveCustomersSum) +
            (entry.hasLiveVisitorSet ? entry.liveCustomersSum : 0);
          return {
            ...entry.item,
            visitors,
            customers,
            bounceRatePercent:
              entry.sessCount > 0
                ? Number(((entry.bounces / entry.sessCount) * 100).toFixed(2))
                : null,
            avgSessionDurationMs:
              entry.sessCount > 0 ? Math.round(entry.durationMsSum / entry.sessCount) : null,
            conversionRatePercent:
              visitors > 0 ? Number(((customers / visitors) * 100).toFixed(2)) : null,
            ...(entry.hasGoalStats || dim === "goal"
              ? {
                  goalVisitors:
                    dim === "goal" && !entry.hasFilteredGoalStats
                      ? visitors
                      : entry.goalVisitorsSum,
                  goalCompletions:
                    dim === "goal" && !entry.hasFilteredGoalStats
                      ? entry.item.events
                      : entry.goalCompletionsSum,
                }
              : {}),
          };
        })
        .sort((a, b) => b.visitors - a.visitors || b.events - a.events || a.value.localeCompare(b.value));
    }
    return breakdownsOut;
  };

  return { addArchiveBreakdowns, mergeLiveBreakdowns, finalize };
}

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
import {
  defineDataFestPgSchema,
  type DataFestPgSchema,
  type DefineDataFestPgSchemaOptions,
} from "./schema";

export type DrizzlePgDatabase = PgDatabase<any, any, any>;

export type DrizzleStoreOptions = DefineDataFestPgSchemaOptions & {
  schema?: DataFestPgSchema;
};

function defaultDeliveryCounters(): DeliveryCounters {
  return {
    alert: { sent: 0, failed: 0, total: 0 },
    weekly_report: { sent: 0, failed: 0, total: 0 },
    spike_report: { sent: 0, failed: 0, total: 0 },
  };
}

function parseDeliveryCounters(raw: unknown): DeliveryCounters {
  const obj = parseJsonObject(raw);
  const readKind = (k: DeliveryKind) => {
    const entry = parseJsonObject(obj[k]);
    return {
      sent: toNumber(entry.sent, 0),
      failed: toNumber(entry.failed, 0),
      total: toNumber(entry.total, 0),
    };
  };
  return {
    alert: readKind("alert"),
    weekly_report: readKind("weekly_report"),
    spike_report: readKind("spike_report"),
  };
}

function computeBounced(pageviews: number, goalsCount: number, eligibleCaptures = 0): boolean {
  return pageviews <= 1 && goalsCount === 0 && eligibleCaptures === 0;
}

function createConflictError(message: string): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = 409;
  return err;
}

function emptyBotMetrics(): BotTrafficMetrics {
  return {
    requestCount: 0,
    aiAnswerRequests: 0,
    indexingRequests: 0,
    trainingRequests: 0,
    otherCrawlerRequests: 0,
    ipVerifiedRequests: 0,
    userAgentOnlyRequests: 0,
  };
}

function addBotMetrics(target: BotTrafficMetrics, category: CrawlerCategory, verification: string, count = 1): void {
  target.requestCount += count;
  if (category === "answer_fetch") target.aiAnswerRequests += count;
  else if (category === "search_index") target.indexingRequests += count;
  else if (category === "training") target.trainingRequests += count;
  else target.otherCrawlerRequests += count;
  if (verification === "ip_verified") target.ipVerifiedRequests += count;
  else if (verification === "user_agent_only") target.userAgentOnlyRequests += count;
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

export class DrizzleAnalyticsStore implements AnalyticsStore {
  readonly db: DrizzlePgDatabase;
  readonly schema: DataFestPgSchema;
  readonly prefix: string;

  constructor(db: DrizzlePgDatabase, options?: DrizzleStoreOptions) {
    this.db = db;
    this.prefix = options?.tablePrefix ?? "df_";
    this.schema = options?.schema ?? defineDataFestPgSchema(options);
  }

  private tableName(suffix: string): string {
    return `${this.prefix}${suffix}`;
  }

  private mapWebsiteRow(row: typeof this.schema.websites.$inferSelect): WebsiteRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      ownerUserId: row.ownerUserId,
      domain: row.domain,
      name: row.name ?? null,
      logoUrl: row.logoUrl ?? null,
      trackingId: row.trackingId,
      timezone: row.timezone,
      currency: row.currency,
      kpi: (row.kpi as WebsiteRecord["kpi"]) ?? null,
      kpiColorScheme: row.kpiColorScheme as WebsiteRecord["kpiColorScheme"],
      revenueMetric: row.revenueMetric as WebsiteRecord["revenueMetric"],
      includeRenewalRevenue: row.includeRenewalRevenue,
      isPublicDashboardEnabled: row.isPublicDashboardEnabled,
      publicShareSlug: row.publicShareSlug ?? null,
      publicPasswordHash: row.publicPasswordHash ?? null,
      publicShareTokenHash: row.publicShareTokenHash ?? null,
      isPublicDataEnabled: row.isPublicDataEnabled,
      isCookieless: row.isCookieless,
      isAttackModeEnabled: row.isAttackModeEnabled,
      allowedHostnamesJson: fromJsonb(row.allowedHostnamesJson, "[]"),
      isAllHostnamesAllowed: row.isAllHostnamesAllowed,
      exclusionsJson: fromJsonb(row.exclusionsJson, "{}"),
      botSettingsJson: fromJsonb(row.botSettingsJson, "{}"),
      botTokenDigest: row.botTokenDigest ?? null,
      botDisplayToken: row.botDisplayToken ?? null,
      botTokenCreatedAt: row.botTokenCreatedAt ?? null,
      botTokenRevision: row.botTokenRevision,
      showBotTraffic: row.showBotTraffic,
      reportConfigJson: fromJsonb(row.reportConfigJson, "{}"),
      goalDefinitionsJson: fromJsonb(row.goalDefinitionsJson, "{}"),
      mentionKeywordsJson: fromJsonb(row.mentionKeywordsJson, "[]"),
      integrationPreferencesJson: fromJsonb(row.integrationPreferencesJson, "{}"),
      deliveryCountersJson: fromJsonb(row.deliveryCountersJson, "{}"),
      rollupCompactedBeforeAt: row.rollupCompactedBeforeAt ?? null,
      preferencesJson: fromJsonb(row.preferencesJson, "{}"),
      preferencesRevision: row.preferencesRevision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapMemberRow(row: typeof this.schema.websiteMembers.$inferSelect): WebsiteMemberRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      userId: row.userId ?? null,
      email: row.email,
      memberName: row.memberName ?? null,
      memberImageUrl: row.memberImageUrl ?? null,
      role: row.role as WebsiteRole,
      status: row.status as WebsiteMemberRecord["status"],
      invitedByUserId: row.invitedByUserId,
      invitationTokenHash: row.invitationTokenHash ?? null,
      invitationExpiresAt: row.invitationExpiresAt ?? null,
      joinedAt: row.joinedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapApiTokenRow(row: typeof this.schema.apiTokens.$inferSelect): ApiTokenRecord {
    return {
      id: row.id,
      ownerUserId: row.ownerUserId,
      createdByUserId: row.createdByUserId,
      oauthConsentId: row.oauthConsentId ?? null,
      scope: row.scope as TokenScope,
      websiteId: row.websiteId ?? null,
      websiteIdsJson: fromJsonb(row.websiteIdsJson, "[]"),
      permissionsJson: fromJsonb(row.permissionsJson, "[]"),
      name: row.name ?? null,
      keyPrefix: row.keyPrefix,
      displayKey: row.displayKey,
      digest: row.digest,
      isMobile: row.isMobile,
      integrationProvider: row.integrationProvider ?? null,
      active: row.active,
      rateMinute: row.rateMinute,
      rateCount: row.rateCount,
      usageCount: row.usageCount,
      lastUsedAt: row.lastUsedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      revokedAt: row.revokedAt ?? null,
    };
  }

  private mapAuthSessionRow(row: typeof this.schema.authSessions.$inferSelect): AuthSessionRecord {
    return {
      id: row.id,
      userId: row.userId ?? null,
      kind: row.kind as AuthSessionKind,
      tokenHash: row.tokenHash,
      clientId: row.clientId ?? null,
      clientName: row.clientName ?? null,
      clientSecretHash: row.clientSecretHash ?? null,
      consentId: row.consentId ?? null,
      tokenFamilyId: row.tokenFamilyId ?? null,
      consumedAt: row.consumedAt ?? null,
      codeChallenge: row.codeChallenge ?? null,
      redirectUri: row.redirectUri ?? null,
      redirectUrisJson: fromNullableJsonb(row.redirectUrisJson),
      resourceUri: row.resourceUri ?? null,
      scopesJson: fromNullableJsonb(row.scopesJson),
      websiteIdsJson: fromNullableJsonb(row.websiteIdsJson),
      refreshTokenHash: row.refreshTokenHash ?? null,
      consentExpiresAt: row.consentExpiresAt ?? null,
      clientRegistrationExpiresAt: row.clientRegistrationExpiresAt ?? null,
      idempotencyKey: row.idempotencyKey ?? null,
      argsHash: row.argsHash ?? null,
      cachedResultJson: fromNullableJsonb(row.cachedResultJson),
      rateCount: row.rateCount ?? null,
      windowStartMs: row.windowStartMs ?? null,
      revokedAt: row.revokedAt ?? null,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    };
  }

  private mapVisitorRow(row: typeof this.schema.visitors.$inferSelect): VisitorRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      visitorId: row.visitorId,
      profileId: row.profileId ?? null,
      externalUserId: row.externalUserId ?? null,
      identifiedAt: row.identifiedAt ?? null,
      traitEmail: row.traitEmail ?? null,
      traitName: row.traitName ?? null,
      traitImage: row.traitImage ?? null,
      traitsJson: fromNullableJsonb(row.traitsJson),
      firstSeenAt: row.firstSeenAt,
      lastSeenAt: row.lastSeenAt,
      visitCount: row.visitCount,
      lastCountry: row.lastCountry ?? null,
      lastRegion: row.lastRegion ?? null,
      lastCity: row.lastCity ?? null,
      lastDevice: row.lastDevice ?? null,
      lastBrowser: row.lastBrowser ?? null,
      lastOs: row.lastOs ?? null,
      lastReferrer: row.lastReferrer ?? null,
      lastChannel: row.lastChannel ?? null,
      lastHostname: row.lastHostname ?? null,
      lastPath: row.lastPath ?? null,
      adClickIdsJson: fromNullableJsonb(row.adClickIdsJson),
      richContextJson: fromNullableJsonb(row.richContextJson),
      importRunId: row.importRunId ?? null,
      updatedAt: row.updatedAt,
    };
  }

  private mapCheckoutRow(row: typeof this.schema.checkouts.$inferSelect): CheckoutSnapshotRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      checkoutId: row.checkoutId,
      externalCheckoutRef: row.externalCheckoutRef ?? null,
      externalUserId: row.externalUserId ?? null,
      visitorId: row.visitorId ?? null,
      sessionId: row.sessionId ?? null,
      entryContext: (row.entryContext as CheckoutSnapshotRecord["entryContext"]) ?? null,
      hostname: row.hostname ?? null,
      path: row.path ?? null,
      referrer: row.referrer ?? null,
      channel: row.channel ?? null,
      attributionJson: fromNullableJsonb(row.attributionJson),
      dimensionsJson: fromNullableJsonb(row.dimensionsJson),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    };
  }

  private mapFunnelRow(row: typeof this.schema.funnels.$inferSelect): FunnelRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      funnelId: row.funnelId,
      name: row.name,
      slug: row.slug,
      stepsJson: fromJsonb(row.stepsJson, "[]"),
      sortOrder: row.sortOrder,
      active: row.active,
      archivedAt: row.archivedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapNoteRow(row: typeof this.schema.notes.$inferSelect): NoteRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      authorUserId: row.authorUserId,
      authorName: row.authorName ?? null,
      source: row.source as NoteRecord["source"],
      externalId: row.externalId ?? null,
      externalUrl: row.externalUrl ?? null,
      timestamp: row.timestamp,
      text: row.text,
      idempotencyKey: row.idempotencyKey ?? null,
      initialText: row.initialText ?? null,
      initialTimestamp: row.initialTimestamp ?? null,
      metadataJson: fromNullableJsonb(row.metadataJson),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapAlertRow(row: typeof this.schema.alerts.$inferSelect, nowMs?: number): AlertRecord {
    const checkNow = nowMs ?? Date.now();
    return {
      id: row.id,
      websiteId: row.websiteId,
      alertId: row.alertId,
      name: row.name,
      trigger: row.trigger as AlertRecord["trigger"],
      goalNamesJson: fromNullableJsonb(row.goalNamesJson),
      thresholdJson: fromNullableJsonb(row.thresholdJson),
      filtersJson: fromNullableJsonb(row.filtersJson),
      destinationType: row.destinationType as AlertRecord["destinationType"],
      recipientsJson: fromNullableJsonb(row.recipientsJson),
      webhookUrl: row.webhookUrl ?? null,
      webhookSecretEncrypted: row.webhookSecretEncrypted ?? null,
      subject: row.subject ?? null,
      message: row.message,
      enabled: row.enabled,
      archivedAt: row.archivedAt ?? null,
      definitionRevision: row.definitionRevision,
      triggerCount: row.triggerCount,
      deliveryCount: row.deliveryCount,
      sentCount: row.sentCount,
      failedCount: row.failedCount,
      monthlyCount: checkNow >= row.monthlyCountResetAt ? 0 : row.monthlyCount,
      monthlyCountResetAt: row.monthlyCountResetAt,
      dailyCount: checkNow >= row.dailyCountResetAt ? 0 : row.dailyCount,
      dailyCountResetAt: row.dailyCountResetAt,
      enabledAt: row.enabledAt ?? null,
      lastTriggeredAt: row.lastTriggeredAt ?? null,
      lastError: row.lastError ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapDeliveryRow(row: typeof this.schema.deliveries.$inferSelect): DeliveryRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      dedupKey: row.dedupKey,
      kind: row.kind as DeliveryKind,
      alertId: row.alertId ?? null,
      alertName: row.alertName ?? null,
      eventKey: row.eventKey ?? null,
      goalName: row.goalName ?? null,
      visitorId: row.visitorId ?? null,
      periodKey: row.periodKey ?? null,
      recipient: row.recipient,
      subject: row.subject,
      body: row.body,
      status: row.status as DeliveryStatus,
      providerMessageId: row.providerMessageId ?? null,
      error: row.error ?? null,
      triggeredAt: row.triggeredAt,
      completedAt: row.completedAt ?? null,
    };
  }

  private mapIntegrationRow(
    row: typeof this.schema.integrationConnections.$inferSelect,
  ): IntegrationConnectionRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      provider: row.provider as IntegrationProviderId,
      category: row.category as IntegrationConnectionRecord["category"],
      connected: row.connected,
      credentialsEncryptedJson: row.credentialsEncryptedJson,
      webhookSecretEncrypted: row.webhookSecretEncrypted ?? null,
      configJson: fromNullableJsonb(row.configJson),
      currency: row.currency ?? null,
      keyExpiresAt: row.keyExpiresAt ?? null,
      lastSyncedAt: row.lastSyncedAt ?? null,
      lastSyncCursor: row.lastSyncCursor ?? null,
      lastSyncStatus: row.lastSyncStatus ?? null,
      lastSyncError: row.lastSyncError ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapImportRunRow(row: typeof this.schema.importRuns.$inferSelect): ImportRunRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      source: row.source as ImportRunRecord["source"],
      status: row.status as ImportRunRecord["status"],
      startAt: row.startAt,
      endAtExclusive: row.endAtExclusive,
      timezone: row.timezone,
      manifestJson: fromJsonb(row.manifestJson, "{}"),
      cursorJson: fromJsonb(row.cursorJson, "{}"),
      checksumSha256: row.checksumSha256,
      statsJson: fromJsonb(row.statsJson, "{}"),
      startedAt: row.startedAt,
      completedAt: row.completedAt ?? null,
      error: row.error ?? null,
    };
  }

  private mapDailyRollupRow(row: typeof this.schema.dailyRollups.$inferSelect): DailyRollupRecord {
    return {
      id: row.id,
      websiteId: row.websiteId,
      kind: row.kind as DailyRollupKind,
      dateKey: row.dateKey,
      startDateKey: row.startDateKey ?? null,
      endDateKey: row.endDateKey ?? null,
      startAt: row.startAt,
      endAtExclusive: row.endAtExclusive,
      timezone: row.timezone,
      siteCurrency: row.siteCurrency,
      archiveCurrency: row.archiveCurrency ?? null,
      archiveMetricsJson: fromNullableJsonb(row.archiveMetricsJson),
      dimensionKey: row.dimensionKey,
      dimensionValue: row.dimensionValue,
      shardIndex: row.shardIndex,
      chunkIndex: row.chunkIndex,
      metricsJson: fromJsonb(row.metricsJson, "{}"),
      blobBytes: row.blobBytes ?? null,
      importRunId: row.importRunId ?? null,
      updatedAt: row.updatedAt,
    };
  }

  async ping(): Promise<{
    ok: boolean;
    dialect: "sqlite" | "libsql" | "postgres" | "drizzle" | "convex";
  }> {
    await this.db.execute(sql`SELECT 1`);
    return { ok: true, dialect: "drizzle" };
  }

  async createWebsite(input: CreateWebsiteInput): Promise<WebsiteRecord> {
    const now = Date.now();
    const websiteId = input.websiteId ?? `dfid_${randomHex(10)}`;
    const trackingId = input.trackingId ?? `df_${randomHex(8)}`;
    const timezone = input.timezone ?? DEFAULT_TIMEZONE;
    const currency = normalizeCurrencyCode(input.currency ?? DEFAULT_CURRENCY) ?? DEFAULT_CURRENCY;
    const id = crypto.randomUUID();
    const [inserted] = await this.db
      .insert(this.schema.websites)
      .values({
        id,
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
        allowedHostnamesJson: input.allowedHostnames ?? [],
        isAllHostnamesAllowed: input.isAllHostnamesAllowed ?? false,
        exclusionsJson: emptyExclusions(),
        botSettingsJson: {
          trackBots: true,
          trackAiAnswers: true,
          trackSearchIndex: true,
          trackTraining: true,
          trackOtherCrawlers: true,
          excludedCrawlerIds: [],
        },
        botTokenDigest: null,
        botDisplayToken: null,
        botTokenCreatedAt: null,
        botTokenRevision: 0,
        showBotTraffic: true,
        reportConfigJson: {
          weeklyEnabled: false,
          weeklyRecipients: [],
          spikeEnabled: false,
          spikeThreshold: 0,
          spikeRecipients: [],
        },
        goalDefinitionsJson: {},
        mentionKeywordsJson: [],
        integrationPreferencesJson: {},
        deliveryCountersJson: defaultDeliveryCounters(),
        rollupCompactedBeforeAt: null,
        preferencesJson: {},
        preferencesRevision: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return this.mapWebsiteRow(inserted);
  }

  async getWebsiteById(websiteId: string): Promise<WebsiteRecord | null> {
    const [row] = await this.db
      .select()
      .from(this.schema.websites)
      .where(eq(this.schema.websites.websiteId, websiteId))
      .limit(1);
    return row ? this.mapWebsiteRow(row) : null;
  }

  async getWebsiteByTrackingId(trackingId: string): Promise<WebsiteRecord | null> {
    const [row] = await this.db
      .select()
      .from(this.schema.websites)
      .where(eq(this.schema.websites.trackingId, trackingId))
      .limit(1);
    return row ? this.mapWebsiteRow(row) : null;
  }

  async getWebsiteByDomain(domain: string): Promise<WebsiteRecord | null> {
    const normalized = domain.trim().toLowerCase();
    const [row] = await this.db
      .select()
      .from(this.schema.websites)
      .where(eq(this.schema.websites.domain, normalized))
      .limit(1);
    return row ? this.mapWebsiteRow(row) : null;
  }

  async getWebsiteBySlug(slug: string): Promise<WebsiteRecord | null> {
    const [row] = await this.db
      .select()
      .from(this.schema.websites)
      .where(eq(this.schema.websites.publicShareSlug, slug))
      .limit(1);
    return row ? this.mapWebsiteRow(row) : null;
  }

  async listWebsitesForUser(userId: string): Promise<WebsiteWithRole[]> {
    const ownedRows = await this.db
      .select()
      .from(this.schema.websites)
      .where(eq(this.schema.websites.ownerUserId, userId));
    const memberRows = await this.db
      .select()
      .from(this.schema.websiteMembers)
      .where(
        and(
          eq(this.schema.websiteMembers.userId, userId),
          eq(this.schema.websiteMembers.status, "active"),
        ),
      );

    const bySite = new Map<string, WebsiteWithRole>();
    for (const row of ownedRows) {
      bySite.set(row.websiteId, { ...this.mapWebsiteRow(row), role: "owner" });
    }
    const missingIds = memberRows
      .map((m) => m.websiteId)
      .filter((id) => !bySite.has(id));
    if (missingIds.length > 0) {
      const siteRows = await this.db
        .select()
        .from(this.schema.websites)
        .where(inArray(this.schema.websites.websiteId, missingIds));
      const roleBySite = new Map<string, WebsiteRole>();
      for (const m of memberRows) {
        if (!roleBySite.has(m.websiteId)) {
          roleBySite.set(m.websiteId, m.role as WebsiteRole);
        }
      }
      for (const site of siteRows) {
        const role = roleBySite.get(site.websiteId);
        if (role) {
          bySite.set(site.websiteId, { ...this.mapWebsiteRow(site), role });
        }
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
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, websiteId))
        .for("update")
        .limit(1);
      if (!existing) {
        throw new Error(`Website not found: ${websiteId}`);
      }
      if (expectedRevision !== undefined && existing.preferencesRevision !== expectedRevision) {
        throw createConflictError("Website preferences revision conflict.");
      }
      const now = Date.now();
      const [updated] = await tx
        .update(this.schema.websites)
        .set({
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
            ? { allowedHostnamesJson: toJsonb(patch.allowedHostnamesJson) }
            : {}),
          ...(patch.isAllHostnamesAllowed !== undefined
            ? { isAllHostnamesAllowed: patch.isAllHostnamesAllowed }
            : {}),
          ...(patch.exclusionsJson !== undefined
            ? { exclusionsJson: toJsonb(patch.exclusionsJson) }
            : {}),
          ...(patch.botSettingsJson !== undefined
            ? { botSettingsJson: toJsonb(patch.botSettingsJson) }
            : {}),
          ...(patch.showBotTraffic !== undefined ? { showBotTraffic: patch.showBotTraffic } : {}),
          ...(patch.reportConfigJson !== undefined
            ? { reportConfigJson: toJsonb(patch.reportConfigJson) }
            : {}),
          ...(patch.goalDefinitionsJson !== undefined
            ? { goalDefinitionsJson: toJsonb(patch.goalDefinitionsJson) }
            : {}),
          ...(patch.mentionKeywordsJson !== undefined
            ? { mentionKeywordsJson: toJsonb(patch.mentionKeywordsJson) }
            : {}),
          ...(patch.integrationPreferencesJson !== undefined
            ? { integrationPreferencesJson: toJsonb(patch.integrationPreferencesJson) }
            : {}),
          ...(patch.rollupCompactedBeforeAt !== undefined
            ? { rollupCompactedBeforeAt: patch.rollupCompactedBeforeAt }
            : {}),
          ...(patch.preferencesJson !== undefined
            ? { preferencesJson: toJsonb(patch.preferencesJson) }
            : {}),
          preferencesRevision: existing.preferencesRevision + 1,
          updatedAt: now,
        })
        .where(eq(this.schema.websites.websiteId, websiteId))
        .returning();
      return this.mapWebsiteRow(updated);
    });
  }

  async deleteWebsite(websiteId: string): Promise<{ deleted: boolean }> {
    return this.db.transaction(async (tx) => {
      const deletedSites = await tx
        .delete(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, websiteId))
        .returning({ websiteId: this.schema.websites.websiteId });
      if (deletedSites.length === 0) {
        return { deleted: false };
      }
      await tx.delete(this.schema.websiteMembers).where(eq(this.schema.websiteMembers.websiteId, websiteId));
      await tx.delete(this.schema.apiTokens).where(eq(this.schema.apiTokens.websiteId, websiteId));
      await tx.delete(this.schema.eventContexts).where(eq(this.schema.eventContexts.websiteId, websiteId));
      await tx.delete(this.schema.events).where(eq(this.schema.events.websiteId, websiteId));
      await tx.delete(this.schema.visitorSessions).where(eq(this.schema.visitorSessions.websiteId, websiteId));
      await tx.delete(this.schema.visitors).where(eq(this.schema.visitors.websiteId, websiteId));
      await tx.delete(this.schema.checkouts).where(eq(this.schema.checkouts.websiteId, websiteId));
      await tx.delete(this.schema.funnels).where(eq(this.schema.funnels.websiteId, websiteId));
      await tx.delete(this.schema.notes).where(eq(this.schema.notes.websiteId, websiteId));
      await tx.delete(this.schema.deliveries).where(eq(this.schema.deliveries.websiteId, websiteId));
      await tx.delete(this.schema.alerts).where(eq(this.schema.alerts.websiteId, websiteId));
      await tx
        .delete(this.schema.integrationConnections)
        .where(eq(this.schema.integrationConnections.websiteId, websiteId));
      await tx.delete(this.schema.importRuns).where(eq(this.schema.importRuns.websiteId, websiteId));
      await tx.delete(this.schema.dailyRollups).where(eq(this.schema.dailyRollups.websiteId, websiteId));
      return { deleted: true };
    });
  }

  async listWebsiteMembers(websiteId: string): Promise<WebsiteMemberRecord[]> {
    const rows = await this.db
      .select()
      .from(this.schema.websiteMembers)
      .where(eq(this.schema.websiteMembers.websiteId, websiteId))
      .orderBy(asc(this.schema.websiteMembers.createdAt));
    return rows.map((r) => this.mapMemberRow(r));
  }

  async upsertWebsiteMember(input: UpsertWebsiteMemberInput): Promise<WebsiteMemberRecord> {
    const email = input.email.trim().toLowerCase();
    const now = Date.now();
    const [row] = await this.db
      .insert(this.schema.websiteMembers)
      .values({
        id: crypto.randomUUID(),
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
      })
      .onConflictDoUpdate({
        target: [this.schema.websiteMembers.websiteId, this.schema.websiteMembers.email],
        set: {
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
        },
      })
      .returning();
    return this.mapMemberRow(row);
  }

  async findWebsiteInvitationByTokenHash(tokenHash: string): Promise<WebsiteMemberRecord | null> {
    const [row] = await this.db
      .select()
      .from(this.schema.websiteMembers)
      .where(eq(this.schema.websiteMembers.invitationTokenHash, tokenHash))
      .limit(1);
    return row ? this.mapMemberRow(row) : null;
  }

  async activateWebsiteInvitation(input: {
    tokenHash: string;
    userId: string;
    nowMs: number;
  }): Promise<WebsiteMemberRecord | null> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.websiteMembers)
        .where(
          and(
            eq(this.schema.websiteMembers.invitationTokenHash, input.tokenHash),
            eq(this.schema.websiteMembers.status, "pending"),
          ),
        )
        .for("update")
        .limit(1);
      if (!existing) return null;
      if (!existing.invitationExpiresAt || existing.invitationExpiresAt <= input.nowMs) {
        return null;
      }
      const [updated] = await tx
        .update(this.schema.websiteMembers)
        .set({
          userId: input.userId,
          status: "active",
          joinedAt: input.nowMs,
          invitationTokenHash: null,
          invitationExpiresAt: null,
          updatedAt: input.nowMs,
        })
        .where(eq(this.schema.websiteMembers.id, existing.id))
        .returning();
      return this.mapMemberRow(updated);
    });
  }

  async removeWebsiteMember(websiteId: string, userIdOrEmail: string): Promise<{ removed: boolean }> {
    const normalizedEmail = userIdOrEmail.trim().toLowerCase();
    const deleted = await this.db
      .delete(this.schema.websiteMembers)
      .where(
        and(
          eq(this.schema.websiteMembers.websiteId, websiteId),
          or(
            eq(this.schema.websiteMembers.userId, userIdOrEmail),
            eq(this.schema.websiteMembers.email, normalizedEmail),
          ),
        ),
      )
      .returning({ id: this.schema.websiteMembers.id });
    return { removed: deleted.length > 0 };
  }

  async createApiToken(input: CreateApiTokenInput): Promise<ApiTokenRecord> {
    const now = Date.now();
    const [row] = await this.db
      .insert(this.schema.apiTokens)
      .values({
        id: crypto.randomUUID(),
        ownerUserId: input.ownerUserId,
        createdByUserId: input.createdByUserId,
        oauthConsentId: input.oauthConsentId ?? null,
        scope: input.scope,
        websiteId: input.websiteId ?? null,
        websiteIdsJson: input.websiteIds,
        permissionsJson: normalizeTokenScopes(input.permissions),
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
      })
      .returning();
    return this.mapApiTokenRow(row);
  }

  async findApiTokenByDigest(digest: string): Promise<ApiTokenRecord | null> {
    const [row] = await this.db
      .select()
      .from(this.schema.apiTokens)
      .where(eq(this.schema.apiTokens.digest, digest))
      .limit(1);
    return row ? this.mapApiTokenRow(row) : null;
  }

  async listApiTokens(filter: {
    ownerUserId: string;
    scope?: TokenScope;
    websiteId?: string;
    oauthConsentId?: string;
  }): Promise<ApiTokenRecord[]> {
    const conds: SQL[] = [
      eq(this.schema.apiTokens.ownerUserId, filter.ownerUserId),
      eq(this.schema.apiTokens.active, true),
    ];
    if (filter.scope !== undefined) {
      conds.push(eq(this.schema.apiTokens.scope, filter.scope));
    }
    if (filter.websiteId !== undefined) {
      conds.push(eq(this.schema.apiTokens.websiteId, filter.websiteId));
    }
    if (filter.oauthConsentId !== undefined) {
      conds.push(eq(this.schema.apiTokens.oauthConsentId, filter.oauthConsentId));
    }
    const rows = await this.db
      .select()
      .from(this.schema.apiTokens)
      .where(and(...conds))
      .orderBy(desc(this.schema.apiTokens.createdAt));
    return rows.map((r) => this.mapApiTokenRow(r));
  }

  async rotateApiToken(
    websiteId: string,
    tokenId: string,
    ownerUserId: string,
    replacement: RotateApiTokenInput,
  ): Promise<ApiTokenRecord | null> {
    const [updated] = await this.db
      .update(this.schema.apiTokens)
      .set({
        keyPrefix: replacement.keyPrefix,
        displayKey: replacement.displayKey,
        digest: replacement.digest,
        updatedAt: replacement.nowMs,
      })
      .where(
        and(
          eq(this.schema.apiTokens.id, tokenId),
          eq(this.schema.apiTokens.websiteId, websiteId),
          eq(this.schema.apiTokens.ownerUserId, ownerUserId),
          eq(this.schema.apiTokens.active, true),
        ),
      )
      .returning();
    return updated ? this.mapApiTokenRow(updated) : null;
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
    return this.db.transaction(async (tx) => {
      const [site] = await tx
        .select()
        .from(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, websiteId))
        .for("update")
        .limit(1);
      if (!site) {
        return { status: "conflict" };
      }
      if (input.previousDigest !== undefined && (site.botTokenDigest ?? null) !== input.previousDigest) {
        return { status: "conflict" };
      }
      if (input.expectedRevision !== undefined && site.botTokenRevision !== input.expectedRevision) {
        return { status: "conflict" };
      }
      const nextRevision = site.botTokenRevision + 1;
      await tx
        .update(this.schema.websites)
        .set({
          botTokenDigest: input.digest,
          botDisplayToken: input.displayToken,
          botTokenCreatedAt: input.digest === null ? null : input.createdAt,
          botTokenRevision: nextRevision,
          updatedAt: input.createdAt,
        })
        .where(eq(this.schema.websites.websiteId, websiteId));
      return { status: "rotated", revision: nextRevision };
    });
  }

  async updateApiTokenPermissions(
    tokenId: string,
    ownerUserId: string,
    permissions: string[],
  ): Promise<ApiTokenRecord | null> {
    const [updated] = await this.db
      .update(this.schema.apiTokens)
      .set({
        permissionsJson: normalizeTokenScopes(permissions),
        updatedAt: Date.now(),
      })
      .where(
        and(
          eq(this.schema.apiTokens.id, tokenId),
          eq(this.schema.apiTokens.ownerUserId, ownerUserId),
          eq(this.schema.apiTokens.active, true),
        ),
      )
      .returning();
    return updated ? this.mapApiTokenRow(updated) : null;
  }

  async revokeApiToken(tokenId: string, ownerUserId: string): Promise<{ revoked: boolean }> {
    const now = Date.now();
    const updated = await this.db
      .update(this.schema.apiTokens)
      .set({ active: false, revokedAt: now, updatedAt: now })
      .where(
        and(
          eq(this.schema.apiTokens.id, tokenId),
          eq(this.schema.apiTokens.ownerUserId, ownerUserId),
          eq(this.schema.apiTokens.active, true),
        ),
      )
      .returning({ id: this.schema.apiTokens.id });
    return { revoked: updated.length > 0 };
  }

  async revokeWebsiteTokensForUser(
    websiteId: string,
    userId: string,
  ): Promise<{ revokedCount: number }> {
    const now = Date.now();
    const updated = await this.db
      .update(this.schema.apiTokens)
      .set({ active: false, revokedAt: now, updatedAt: now })
      .where(
        and(
          eq(this.schema.apiTokens.websiteId, websiteId),
          eq(this.schema.apiTokens.active, true),
          or(
            eq(this.schema.apiTokens.ownerUserId, userId),
            eq(this.schema.apiTokens.createdByUserId, userId),
          ),
        ),
      )
      .returning({ id: this.schema.apiTokens.id });
    return { revokedCount: updated.length };
  }

  async consumeTokenRateLimit(
    tokenId: string,
    limitPerMinute: number,
    nowMs: number,
  ): Promise<RateLimitDecision> {
    const minute = Math.floor(nowMs / 60_000);
    const resetAtMs = (minute + 1) * 60_000;
    return this.db.transaction(async (tx) => {
      const [token] = await tx
        .select()
        .from(this.schema.apiTokens)
        .where(eq(this.schema.apiTokens.id, tokenId))
        .for("update")
        .limit(1);
      if (!token || !token.active) {
        return {
          allowed: false,
          limit: limitPerMinute,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
        };
      }
      const currentCount = token.rateMinute === minute ? token.rateCount : 0;
      if (currentCount >= limitPerMinute) {
        return {
          allowed: false,
          limit: limitPerMinute,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
        };
      }
      const nextCount = currentCount + 1;
      await tx
        .update(this.schema.apiTokens)
        .set({
          rateMinute: minute,
          rateCount: nextCount,
          usageCount: token.usageCount + 1,
          lastUsedAt: nowMs,
          updatedAt: nowMs,
        })
        .where(eq(this.schema.apiTokens.id, tokenId));
      return {
        allowed: true,
        limit: limitPerMinute,
        remaining: Math.max(0, limitPerMinute - nextCount),
        resetAtMs,
        retryAfterSeconds: 0,
      };
    });
  }

  async consumeRateLimitBucket(
    bucketKey: string,
    limit: number,
    windowMs: number,
    nowMs: number,
  ): Promise<RateLimitDecision> {
    const tokenHash = `rl:${bucketKey}`;
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.authSessions)
        .where(eq(this.schema.authSessions.tokenHash, tokenHash))
        .for("update")
        .limit(1);

      const windowStart =
        existing &&
        existing.windowStartMs !== null &&
        existing.expiresAt > nowMs &&
        existing.windowStartMs + windowMs > nowMs
          ? existing.windowStartMs
          : nowMs;
      const resetAtMs = windowStart + windowMs;
      const currentCount =
        existing &&
        existing.windowStartMs === windowStart &&
        existing.expiresAt > nowMs
          ? (existing.rateCount ?? 0)
          : 0;

      if (currentCount >= limit) {
        return {
          allowed: false,
          limit,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
        };
      }

      const nextCount = currentCount + 1;
      await tx
        .insert(this.schema.authSessions)
        .values({
          id: crypto.randomUUID(),
          userId: null,
          kind: "rate_limit",
          tokenHash,
          rateCount: nextCount,
          windowStartMs: windowStart,
          expiresAt: resetAtMs,
          createdAt: nowMs,
        })
        .onConflictDoUpdate({
          target: [this.schema.authSessions.tokenHash],
          set: {
            kind: "rate_limit",
            rateCount: nextCount,
            windowStartMs: windowStart,
            expiresAt: resetAtMs,
          },
        });

      return {
        allowed: true,
        limit,
        remaining: Math.max(0, limit - nextCount),
        resetAtMs,
        retryAfterSeconds: 0,
      };
    });
  }

  async saveAuthSession(input: SaveAuthSessionInput): Promise<AuthSessionRecord> {
    const now = Date.now();
    const [row] = await this.db
      .insert(this.schema.authSessions)
      .values({
        id: crypto.randomUUID(),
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
        redirectUrisJson: toJsonb(input.redirectUrisJson),
        resourceUri: input.resourceUri ?? null,
        scopesJson: toJsonb(input.scopesJson),
        websiteIdsJson: toJsonb(input.websiteIdsJson),
        refreshTokenHash: input.refreshTokenHash ?? null,
        consentExpiresAt: input.consentExpiresAt ?? null,
        clientRegistrationExpiresAt: input.clientRegistrationExpiresAt ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        argsHash: input.argsHash ?? null,
        cachedResultJson: toJsonb(input.cachedResultJson),
        rateCount: input.rateCount ?? null,
        windowStartMs: input.windowStartMs ?? null,
        revokedAt: null,
        expiresAt: input.expiresAt,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [this.schema.authSessions.tokenHash],
        set: {
          userId: input.userId ?? null,
          kind: input.kind,
          clientId: input.clientId ?? null,
          clientName: input.clientName ?? null,
          clientSecretHash: input.clientSecretHash ?? null,
          consentId: input.consentId ?? null,
          tokenFamilyId: input.tokenFamilyId ?? null,
          consumedAt: input.consumedAt ?? null,
          codeChallenge: input.codeChallenge ?? null,
          redirectUri: input.redirectUri ?? null,
          redirectUrisJson: toJsonb(input.redirectUrisJson),
          resourceUri: input.resourceUri ?? null,
          scopesJson: toJsonb(input.scopesJson),
          websiteIdsJson: toJsonb(input.websiteIdsJson),
          refreshTokenHash: input.refreshTokenHash ?? null,
          consentExpiresAt: input.consentExpiresAt ?? null,
          clientRegistrationExpiresAt: input.clientRegistrationExpiresAt ?? null,
          idempotencyKey: input.idempotencyKey ?? null,
          argsHash: input.argsHash ?? null,
          cachedResultJson: toJsonb(input.cachedResultJson),
          rateCount: input.rateCount ?? null,
          windowStartMs: input.windowStartMs ?? null,
          revokedAt: null,
          expiresAt: input.expiresAt,
        },
      })
      .returning();
    return this.mapAuthSessionRow(row);
  }

  async findAuthSessionByTokenHash(
    tokenHash: string,
    kind?: AuthSessionKind,
  ): Promise<AuthSessionRecord | null> {
    const conds: SQL[] = [eq(this.schema.authSessions.tokenHash, tokenHash)];
    if (kind !== undefined) {
      conds.push(eq(this.schema.authSessions.kind, kind));
    }
    const [row] = await this.db
      .select()
      .from(this.schema.authSessions)
      .where(and(...conds))
      .limit(1);
    return row ? this.mapAuthSessionRow(row) : null;
  }

  async listAuthSessionsByUserOrClient(filter: {
    userId?: string;
    clientId?: string;
    kind?: AuthSessionKind;
  }): Promise<AuthSessionRecord[]> {
    const conds: SQL[] = [];
    if (filter.userId !== undefined) conds.push(eq(this.schema.authSessions.userId, filter.userId));
    if (filter.clientId !== undefined) conds.push(eq(this.schema.authSessions.clientId, filter.clientId));
    if (filter.kind !== undefined) conds.push(eq(this.schema.authSessions.kind, filter.kind));
    if (conds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(this.schema.authSessions)
      .where(and(...conds))
      .orderBy(desc(this.schema.authSessions.createdAt));
    return rows.map((r) => this.mapAuthSessionRow(r));
  }

  private async cascadeRevokeOAuthTx(
    tx: DrizzlePgDatabase,
    existing: { tokenFamilyId: string | null; consentId: string | null },
    nowMs: number,
  ): Promise<void> {
    const familyOrConsent: SQL[] = [];
    if (existing.tokenFamilyId) {
      familyOrConsent.push(eq(this.schema.authSessions.tokenFamilyId, existing.tokenFamilyId));
    }
    if (existing.consentId) {
      familyOrConsent.push(eq(this.schema.authSessions.consentId, existing.consentId));
    }
    if (familyOrConsent.length > 0) {
      await tx
        .update(this.schema.authSessions)
        .set({ revokedAt: nowMs })
        .where(or(...familyOrConsent));
    }
    if (existing.consentId) {
      await tx
        .update(this.schema.apiTokens)
        .set({ active: false, revokedAt: nowMs, updatedAt: nowMs })
        .where(eq(this.schema.apiTokens.oauthConsentId, existing.consentId));
    }
  }

  async consumeOAuthCode(
    codeHash: string,
    nowMs: number,
  ): Promise<ConsumeOAuthCodeResult> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.authSessions)
        .where(
          and(
            eq(this.schema.authSessions.tokenHash, codeHash),
            eq(this.schema.authSessions.kind, "oauth_code"),
          ),
        )
        .for("update")
        .limit(1);
      if (!existing) return { status: "missing" };
      if (existing.consumedAt !== null || existing.revokedAt !== null) {
        await this.cascadeRevokeOAuthTx(tx, existing, nowMs);
        return {
          status: "consumed_reuse",
          session: this.mapAuthSessionRow(existing),
          consentId: existing.consentId,
          tokenFamilyId: existing.tokenFamilyId,
        };
      }
      if (existing.expiresAt <= nowMs) {
        return {
          status: "expired",
          session: this.mapAuthSessionRow(existing),
          consentId: existing.consentId,
          tokenFamilyId: existing.tokenFamilyId,
        };
      }
      const [updated] = await tx
        .update(this.schema.authSessions)
        .set({ consumedAt: nowMs })
        .where(eq(this.schema.authSessions.id, existing.id))
        .returning();
      return {
        status: "ok",
        session: this.mapAuthSessionRow(updated),
        consentId: updated.consentId,
        tokenFamilyId: updated.tokenFamilyId,
      };
    });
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
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.authSessions)
        .where(
          and(
            eq(this.schema.authSessions.tokenHash, input.refreshTokenHash),
            eq(this.schema.authSessions.kind, "oauth_refresh"),
          ),
        )
        .for("update")
        .limit(1);
      if (!existing) return { status: "missing" };
      if (existing.consumedAt !== null || existing.revokedAt !== null) {
        await this.cascadeRevokeOAuthTx(tx, existing, input.nowMs);
        return { status: "reused_revoked" };
      }
      if (
        existing.expiresAt <= input.nowMs ||
        (existing.consentExpiresAt !== null && existing.consentExpiresAt <= input.nowMs)
      ) {
        return { status: "expired" };
      }

      await tx
        .update(this.schema.authSessions)
        .set({ consumedAt: input.nowMs })
        .where(eq(this.schema.authSessions.id, existing.id));

      const [accessRow] = await tx
        .insert(this.schema.authSessions)
        .values({
          id: crypto.randomUUID(),
          userId: existing.userId,
          kind: "oauth_token",
          tokenHash: input.newAccessTokenHash,
          clientId: existing.clientId,
          clientName: existing.clientName,
          consentId: existing.consentId,
          tokenFamilyId: existing.tokenFamilyId,
          resourceUri: existing.resourceUri,
          scopesJson: existing.scopesJson,
          websiteIdsJson: existing.websiteIdsJson,
          consentExpiresAt: existing.consentExpiresAt,
          expiresAt: input.accessExpiresAt,
          createdAt: input.nowMs,
        })
        .returning();

      const [refreshRow] = await tx
        .insert(this.schema.authSessions)
        .values({
          id: crypto.randomUUID(),
          userId: existing.userId,
          kind: "oauth_refresh",
          tokenHash: input.newRefreshTokenHash,
          clientId: existing.clientId,
          clientName: existing.clientName,
          consentId: existing.consentId,
          tokenFamilyId: existing.tokenFamilyId,
          resourceUri: existing.resourceUri,
          scopesJson: existing.scopesJson,
          websiteIdsJson: existing.websiteIdsJson,
          consentExpiresAt: existing.consentExpiresAt,
          expiresAt: input.refreshExpiresAt,
          createdAt: input.nowMs,
        })
        .returning();

      return {
        status: "ok",
        accessSession: this.mapAuthSessionRow(accessRow),
        refreshSession: this.mapAuthSessionRow(refreshRow),
      };
    });
  }

  async revokeAuthSession(filter: {
    sessionId?: string;
    tokenHash?: string;
    userId?: string;
    clientId?: string;
    consentId?: string;
    tokenFamilyId?: string;
  }): Promise<{ revokedCount: number }> {
    const conds: SQL[] = [isNull(this.schema.authSessions.revokedAt)];
    if (filter.sessionId !== undefined) conds.push(eq(this.schema.authSessions.id, filter.sessionId));
    if (filter.tokenHash !== undefined) conds.push(eq(this.schema.authSessions.tokenHash, filter.tokenHash));
    if (filter.userId !== undefined) conds.push(eq(this.schema.authSessions.userId, filter.userId));
    if (filter.clientId !== undefined) conds.push(eq(this.schema.authSessions.clientId, filter.clientId));
    if (filter.consentId !== undefined) conds.push(eq(this.schema.authSessions.consentId, filter.consentId));
    if (filter.tokenFamilyId !== undefined) {
      conds.push(eq(this.schema.authSessions.tokenFamilyId, filter.tokenFamilyId));
    }
    if (conds.length === 1) return { revokedCount: 0 };

    const now = Date.now();
    return this.db.transaction(async (tx) => {
      const revoked = await tx
        .update(this.schema.authSessions)
        .set({ revokedAt: now })
        .where(and(...conds))
        .returning({ id: this.schema.authSessions.id });

      if (filter.consentId !== undefined) {
        await tx
          .update(this.schema.apiTokens)
          .set({ active: false, revokedAt: now, updatedAt: now })
          .where(eq(this.schema.apiTokens.oauthConsentId, filter.consentId));
      }
      return { revokedCount: revoked.length };
    });
  }

  async recordOAuthWriteIdempotency(
    input: OAuthWriteIdempotencyInput,
  ): Promise<{
    status: "recorded" | "replay" | "conflict";
    cachedResultJson?: string;
  }> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.authSessions)
        .where(
          and(
            eq(this.schema.authSessions.userId, input.userId),
            eq(this.schema.authSessions.clientId, input.clientId),
            eq(this.schema.authSessions.consentId, input.consentId),
            eq(this.schema.authSessions.idempotencyKey, input.idempotencyKey),
            eq(this.schema.authSessions.kind, "oauth_write_idempotency"),
          ),
        )
        .for("update")
        .limit(1);

      if (existing && existing.expiresAt > input.nowMs) {
        if (existing.argsHash === input.argsHash) {
          return {
            status: "replay",
            cachedResultJson: fromNullableJsonb(existing.cachedResultJson) ?? undefined,
          };
        }
        return { status: "conflict" };
      }

      const tokenHash = `idem:${await sha256Hex(
        `${input.userId}:${input.clientId}:${input.consentId}:${input.idempotencyKey}`,
      )}`;

      if (existing) {
        await tx
          .update(this.schema.authSessions)
          .set({
            tokenHash,
            argsHash: input.argsHash,
            cachedResultJson: toJsonb(input.cachedResultJson),
            expiresAt: input.expiresAt,
            createdAt: input.nowMs,
          })
          .where(eq(this.schema.authSessions.id, existing.id));
        return { status: "recorded" };
      }

      await tx.insert(this.schema.authSessions).values({
        id: crypto.randomUUID(),
        userId: input.userId,
        kind: "oauth_write_idempotency",
        tokenHash,
        clientId: input.clientId,
        consentId: input.consentId,
        idempotencyKey: input.idempotencyKey,
        argsHash: input.argsHash,
        cachedResultJson: toJsonb(input.cachedResultJson),
        expiresAt: input.expiresAt,
        createdAt: input.nowMs,
      });
      return { status: "recorded" };
    });
  }

  async purgeExpiredAuthSessions(
    nowMs: number,
    opts?: { kinds?: AuthSessionKind[]; limit?: number },
  ): Promise<{ deletedCount: number }> {
    const conds: SQL[] = [lte(this.schema.authSessions.expiresAt, nowMs)];
    if (opts?.kinds && opts.kinds.length > 0) {
      conds.push(inArray(this.schema.authSessions.kind, opts.kinds));
    }
    const candidates = await this.db
      .select({ id: this.schema.authSessions.id })
      .from(this.schema.authSessions)
      .where(and(...conds))
      .orderBy(asc(this.schema.authSessions.expiresAt))
      .limit(opts?.limit ?? 1000);
    if (candidates.length === 0) return { deletedCount: 0 };
    const deleted = await this.db
      .delete(this.schema.authSessions)
      .where(
        inArray(
          this.schema.authSessions.id,
          candidates.map((c) => c.id),
        ),
      )
      .returning({ id: this.schema.authSessions.id });
    return { deletedCount: deleted.length };
  }

  private async upsertDirtyDayMarkerTx(
    tx: DrizzlePgDatabase,
    website: typeof this.schema.websites.$inferSelect,
    occurredAt: number,
  ): Promise<string | null> {
    if (website.rollupCompactedBeforeAt === null || occurredAt >= website.rollupCompactedBeforeAt) {
      return null;
    }
    const dateKey = formatDateInZone(occurredAt, website.timezone);
    const bounds = calendarRange(dateKey, dateKey, website.timezone);
    const now = Date.now();
    await tx
      .insert(this.schema.dailyRollups)
      .values({
        id: crypto.randomUUID(),
        websiteId: website.websiteId,
        kind: "dirty_day",
        dateKey,
        startDateKey: dateKey,
        endDateKey: dateKey,
        startAt: Date.parse(bounds.startAt),
        endAtExclusive: Date.parse(bounds.endAt),
        timezone: website.timezone,
        siteCurrency: website.currency,
        archiveCurrency: null,
        archiveMetricsJson: null,
        dimensionKey: "dirty_day",
        dimensionValue: dateKey,
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: emptyRollupMetrics(),
        blobBytes: null,
        importRunId: null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          this.schema.dailyRollups.websiteId,
          this.schema.dailyRollups.kind,
          this.schema.dailyRollups.startAt,
          this.schema.dailyRollups.endAtExclusive,
          this.schema.dailyRollups.dimensionKey,
          this.schema.dailyRollups.dimensionValue,
          this.schema.dailyRollups.shardIndex,
          this.schema.dailyRollups.chunkIndex,
        ],
        set: { updatedAt: now },
      });
    return dateKey;
  }

  private async recomputeSessionsTx(
    tx: DrizzlePgDatabase,
    websiteId: string,
    sessionIds: string[],
  ): Promise<void> {
    const uniqueIds = [...new Set(sessionIds.filter(Boolean))];
    for (const sessionId of uniqueIds) {
      const [existingSession] = await tx
        .select({
          id: this.schema.visitorSessions.id,
          durationMs: this.schema.visitorSessions.durationMs,
        })
        .from(this.schema.visitorSessions)
        .where(
          and(
            eq(this.schema.visitorSessions.websiteId, websiteId),
            eq(this.schema.visitorSessions.sessionId, sessionId),
          ),
        )
        .limit(1);
      if (!existingSession) continue;

      const activeEvents = await tx
        .select({
          kind: this.schema.events.kind,
          conversionEligible: this.schema.events.conversionEligible,
          occurredAt: this.schema.events.occurredAt,
          metadataJson: this.schema.events.metadataJson,
        })
        .from(this.schema.events)
        .where(
          and(
            eq(this.schema.events.websiteId, websiteId),
            eq(this.schema.events.sessionId, sessionId),
            isNull(this.schema.events.deletedAt),
          ),
        );
      let pageviews = 0;
      let goalsCount = 0;
      let eligibleCaptures = 0;
      let minOcc: number | null = null;
      let maxOcc: number | null = null;
      let maxElapsedMs = 0;
      for (const ev of activeEvents) {
        if (ev.kind === "crawler" || ev.kind === "identify") continue;
        if (ev.kind === "pageview") pageviews++;
        else if (ev.kind === "goal") goalsCount++;
        else if (ev.kind === "capture" && ev.conversionEligible) eligibleCaptures++;
        if (minOcc === null || ev.occurredAt < minOcc) minOcc = ev.occurredAt;
        if (maxOcc === null || ev.occurredAt > maxOcc) maxOcc = ev.occurredAt;
        const elapsedMs = parseElapsedMs(parseJsonObject(ev.metadataJson));
        if (elapsedMs > maxElapsedMs) maxElapsedMs = elapsedMs;
      }
      const bounced = computeBounced(pageviews, goalsCount, eligibleCaptures);
      const spanDur = minOcc !== null && maxOcc !== null ? Math.max(0, maxOcc - minOcc) : 0;
      const durationMs = Math.max(existingSession.durationMs, spanDur, maxElapsedMs);
      await tx
        .update(this.schema.visitorSessions)
        .set({
          pageviews,
          goalsCount,
          bounced,
          durationMs,
          ...(maxOcc !== null ? { lastSeenAt: maxOcc } : {}),
        })
        .where(eq(this.schema.visitorSessions.id, existingSession.id));
    }
  }

  async ingestBatch(batch: IngestBatchInput): Promise<IngestBatchResult> {
    if (batch.events.length === 0) {
      return { accepted: 0, duplicates: 0, tombstonedSkipped: 0, dirtyDateKeys: [] };
    }
    return this.db.transaction(async (tx) => {
      const [website] = await tx
        .select()
        .from(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, batch.websiteId))
        .limit(1);
      if (!website) {
        throw new Error(`Website not found: ${batch.websiteId}`);
      }

      const eventKeys = [...new Set(batch.events.map((e) => e.eventKey))];
      const existingRows = await tx
        .select({
          eventKey: this.schema.events.eventKey,
          deletedAt: this.schema.events.deletedAt,
        })
        .from(this.schema.events)
        .where(
          and(
            eq(this.schema.events.websiteId, batch.websiteId),
            inArray(this.schema.events.eventKey, eventKeys),
          ),
        );

      const existingMap = new Map<string, number | null>();
      for (const row of existingRows) {
        existingMap.set(row.eventKey, row.deletedAt ?? null);
      }

      let accepted = 0;
      let duplicates = 0;
      let tombstonedSkipped = 0;
      const dirtyDateKeys = new Set<string>();
      const seenInBatch = new Set<string>();

      for (const ev of batch.events) {
        if (existingMap.has(ev.eventKey)) {
          const deletedAt = existingMap.get(ev.eventKey);
          if (deletedAt !== null && deletedAt !== undefined) {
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
          const [existingVisitor] = await tx
            .select()
            .from(this.schema.visitors)
            .where(
              and(
                eq(this.schema.visitors.websiteId, batch.websiteId),
                eq(this.schema.visitors.visitorId, ev.visitorId),
              ),
            )
            .for("update")
            .limit(1);

          let sessionRow: typeof this.schema.visitorSessions.$inferSelect | undefined;
          if (resolvedSessionId) {
            const [found] = await tx
              .select()
              .from(this.schema.visitorSessions)
              .where(
                and(
                  eq(this.schema.visitorSessions.websiteId, batch.websiteId),
                  eq(this.schema.visitorSessions.sessionId, resolvedSessionId),
                ),
              )
              .for("update")
              .limit(1);
            sessionRow = found;
          } else {
            const [recent] = await tx
              .select()
              .from(this.schema.visitorSessions)
              .where(
                and(
                  eq(this.schema.visitorSessions.websiteId, batch.websiteId),
                  eq(this.schema.visitorSessions.visitorId, ev.visitorId),
                  lte(this.schema.visitorSessions.startedAt, ev.occurredAt),
                  gte(this.schema.visitorSessions.lastSeenAt, ev.occurredAt - 30 * 60_000),
                ),
              )
              .orderBy(desc(this.schema.visitorSessions.lastSeenAt))
              .for("update")
              .limit(1);
            if (recent) {
              sessionRow = recent;
              resolvedSessionId = recent.sessionId;
            } else if (ev.kind === "pageview") {
              resolvedSessionId = crypto.randomUUID();
            }
          }

          let createdNewSession = false;
          if (resolvedSessionId) {
            const elapsedMs = parseElapsedMs(parseJsonObject(ev.metadataJson));
            if (!sessionRow) {
              createdNewSession = true;
              const visitOrdinal =
                ev.visitOrdinal ?? (existingVisitor ? existingVisitor.visitCount + 1 : 1);
              const entryPath = ev.entryPath ?? ev.path ?? "/";
              const isPv = ev.kind === "pageview" ? 1 : 0;
              const isGoal = ev.kind === "goal" ? 1 : 0;
              const eligibleCap = ev.kind === "capture" && resolvedConversionEligible ? 1 : 0;
              await tx.insert(this.schema.visitorSessions).values({
                id: crypto.randomUUID(),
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
                attributionJson: toJsonb(ev.attributionJson) ?? {},
                adClickIdsJson: toJsonb(ev.adClickIdsJson),
                richContextJson: toJsonb(ev.richContextJson),
                dimensionsJson: toJsonb(ev.dimensionsJson) ?? {},
                goalsCount: isGoal,
                importRunId: ev.importRunId ?? null,
              });
              resolvedVisitOrdinal = visitOrdinal;
              resolvedEntryPath = entryPath;
            } else {
              const nextStartedAt = Math.min(sessionRow.startedAt, ev.occurredAt);
              const nextLastSeenAt = Math.max(sessionRow.lastSeenAt, ev.occurredAt);
              const nextDuration = Math.max(
                sessionRow.durationMs,
                Math.max(0, nextLastSeenAt - nextStartedAt),
                elapsedMs,
              );
              const nextPageviews = sessionRow.pageviews + (ev.kind === "pageview" ? 1 : 0);
              const nextGoals = sessionRow.goalsCount + (ev.kind === "goal" ? 1 : 0);
              const eligibleCap = ev.kind === "capture" && resolvedConversionEligible ? 1 : 0;
              const nextBounced =
                sessionRow.bounced && computeBounced(nextPageviews, nextGoals, eligibleCap);
              const shouldUpgradeContext =
                sessionRow.entryContext === "limited" && resolvedEntryContext === "complete";
              const nextAttrJsonb = ev.attributionJson ? toJsonb(ev.attributionJson) : null;
              const nextDimJsonb = ev.dimensionsJson ? toJsonb(ev.dimensionsJson) : null;

              await tx
                .update(this.schema.visitorSessions)
                .set({
                  startedAt: nextStartedAt,
                  lastSeenAt: nextLastSeenAt,
                  durationMs: nextDuration,
                  pageviews: nextPageviews,
                  goalsCount: nextGoals,
                  bounced: nextBounced,
                  ...(shouldUpgradeContext
                    ? {
                        entryContext: "complete",
                        hostname: ev.hostname ?? sessionRow.hostname,
                        entryPath: ev.entryPath ?? ev.path ?? sessionRow.entryPath,
                        referrer: ev.referrer ?? sessionRow.referrer,
                        channel: resolvedChannel ?? sessionRow.channel,
                        ...(nextAttrJsonb !== null ? { attributionJson: nextAttrJsonb } : {}),
                        ...(nextDimJsonb !== null ? { dimensionsJson: nextDimJsonb } : {}),
                      }
                    : {}),
                  ...(ev.occurredAt >= sessionRow.lastSeenAt && ev.path
                    ? { exitPath: ev.path }
                    : {}),
                })
                .where(eq(this.schema.visitorSessions.id, sessionRow.id));

              resolvedVisitOrdinal = ev.visitOrdinal ?? sessionRow.visitOrdinal;
              resolvedEntryPath = shouldUpgradeContext
                ? (ev.entryPath ?? ev.path ?? sessionRow.entryPath)
                : (ev.entryPath ?? sessionRow.entryPath);
            }
          }

          if (!existingVisitor) {
            await tx.insert(this.schema.visitors).values({
              id: crypto.randomUUID(),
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
              adClickIdsJson: toJsonb(ev.adClickIdsJson),
              richContextJson: toJsonb(ev.richContextJson),
              importRunId: ev.importRunId ?? null,
              updatedAt: ev.receivedAt,
            });
          } else {
            const isLatest = ev.occurredAt >= existingVisitor.lastSeenAt;
            const nextVisitCount = createdNewSession
              ? Math.max(existingVisitor.visitCount + 1, resolvedVisitOrdinal ?? 0)
              : Math.max(existingVisitor.visitCount, resolvedVisitOrdinal ?? 0);
            await tx
              .update(this.schema.visitors)
              .set({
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
                ...(isLatest && ev.adClickIdsJson ? { adClickIdsJson: toJsonb(ev.adClickIdsJson) } : {}),
                ...(isLatest && ev.richContextJson
                  ? { richContextJson: toJsonb(ev.richContextJson) }
                  : {}),
                updatedAt: ev.receivedAt,
              })
              .where(eq(this.schema.visitors.id, existingVisitor.id));
          }
        } else if (ev.kind === "identify" && ev.visitorId && ev.externalUserId) {
          const [existingVisitor] = await tx
            .select()
            .from(this.schema.visitors)
            .where(
              and(
                eq(this.schema.visitors.websiteId, batch.websiteId),
                eq(this.schema.visitors.visitorId, ev.visitorId),
              ),
            )
            .for("update")
            .limit(1);
          const profileId = metaObj.profileId ?? null;
          const cleanedBatchTraits = stripReservedPublicTraits(metaObj);
          const cleanedBatchTraitsJson = Object.keys(cleanedBatchTraits).length
            ? JSON.stringify(cleanedBatchTraits)
            : null;
          if (!existingVisitor) {
            await tx.insert(this.schema.visitors).values({
              id: crypto.randomUUID(),
              websiteId: batch.websiteId,
              visitorId: ev.visitorId,
              profileId,
              externalUserId: ev.externalUserId,
              identifiedAt: ev.receivedAt,
              traitEmail: metaObj.email ?? null,
              traitName: metaObj.name ?? null,
              traitImage: metaObj.image ?? null,
              traitsJson: toJsonb(cleanedBatchTraitsJson),
              firstSeenAt: ev.occurredAt,
              lastSeenAt: ev.occurredAt,
              visitCount: 0,
              importRunId: ev.importRunId ?? null,
              updatedAt: ev.receivedAt,
            });
          } else {
            const mergedTraits = {
              ...stripReservedPublicTraits(parseStringRecord(fromNullableJsonb(existingVisitor.traitsJson))),
              ...cleanedBatchTraits,
            };
            await tx
              .update(this.schema.visitors)
              .set({
                externalUserId: ev.externalUserId,
                identifiedAt: existingVisitor.identifiedAt ?? ev.receivedAt,
                ...(profileId ? { profileId } : {}),
                ...(metaObj.email ? { traitEmail: metaObj.email } : {}),
                ...(metaObj.name ? { traitName: metaObj.name } : {}),
                ...(metaObj.image ? { traitImage: metaObj.image } : {}),
                ...(Object.keys(mergedTraits).length > 0
                  ? { traitsJson: toJsonb(JSON.stringify(mergedTraits)) }
                  : {}),
                updatedAt: ev.receivedAt,
              })
              .where(eq(this.schema.visitors.id, existingVisitor.id));
          }
        }

        await tx.insert(this.schema.events).values({
          id: crypto.randomUUID(),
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
          channel: ev.kind === "crawler" || ev.kind === "identify" ? (ev.channel ?? null) : resolvedChannel,
          attributionJson: toJsonb(ev.attributionJson),
          adClickIdsJson: toJsonb(ev.adClickIdsJson),
          richContextJson: toJsonb(ev.richContextJson),
          metadataJson: toJsonb(ev.metadataJson),
          dimensionsJson: toJsonb(ev.dimensionsJson),
          entryContext: ev.entryContext ?? (ev.kind === "crawler" || ev.kind === "identify" ? null : resolvedEntryContext),
          contextReceivedAt: ev.receivedAt,
          eligibilityReceivedAt: ev.kind === "capture" && resolvedConversionEligible ? ev.receivedAt : null,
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

        await tx.insert(this.schema.eventContexts).values({
          id: crypto.randomUUID(),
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
          channel: ev.kind === "crawler" || ev.kind === "identify" ? (ev.channel ?? null) : resolvedChannel,
          attributionJson: toJsonb(ev.attributionJson),
          dimensionsJson: toJsonb(ev.dimensionsJson),
          entryContext: ev.entryContext ?? (ev.kind === "crawler" || ev.kind === "identify" ? null : resolvedEntryContext),
          conversionEligible: resolvedConversionEligible,
          sequence: 0,
          sourceKind: "birth_snapshot",
          contextReceivedAt: ev.receivedAt,
          appliedAt: ev.receivedAt,
          createdAt: ev.receivedAt,
        });

        if (resolvedSessionId && ev.kind === "pageview" && resolvedEntryContext === "complete") {
          const waitingRows = await tx
            .select()
            .from(this.schema.events)
            .where(
              and(
                eq(this.schema.events.websiteId, batch.websiteId),
                isNull(this.schema.events.deletedAt),
                ne(this.schema.events.eventKey, ev.eventKey),
                or(
                  eq(this.schema.events.requestedSessionId, resolvedSessionId),
                  eq(this.schema.events.sessionId, resolvedSessionId),
                ),
                eq(this.schema.events.entryContext, "limited"),
              ),
            );
          const evAttrJsonb = toJsonb(ev.attributionJson);
          const evDimJsonb = toJsonb(ev.dimensionsJson);
          for (const waiting of waitingRows) {
            const [seqAgg] = await tx
              .select({ maxSeq: sql<number>`COALESCE(MAX(${this.schema.eventContexts.sequence}), 0)` })
              .from(this.schema.eventContexts)
              .where(
                and(
                  eq(this.schema.eventContexts.websiteId, batch.websiteId),
                  eq(this.schema.eventContexts.eventKey, waiting.eventKey),
                ),
              );
            const nextSeq = toNumber(seqAgg?.maxSeq, 0) + 1;
            const nextVisitorId = waiting.visitorId ?? ev.visitorId ?? null;
            const nextVisitOrd = resolvedVisitOrdinal ?? waiting.visitOrdinal ?? null;
            const nextEntry = resolvedEntryPath ?? waiting.entryPath ?? null;
            const nextHost = ev.hostname ?? waiting.hostname ?? null;
            const nextRef = ev.referrer ?? waiting.referrer ?? null;
            const nextChan = resolvedChannel ?? waiting.channel ?? null;
            const nextAttr = evAttrJsonb ?? waiting.attributionJson ?? null;
            const nextDim = evDimJsonb ?? waiting.dimensionsJson ?? null;
            if (nextSeq <= 32) {
              await tx.insert(this.schema.eventContexts).values({
                id: crypto.randomUUID(),
                websiteId: batch.websiteId,
                eventKey: waiting.eventKey,
                visitorId: nextVisitorId,
                sessionId: resolvedSessionId,
                visitOrdinal: nextVisitOrd,
                entryPath: nextEntry,
                hostname: nextHost,
                referrer: nextRef,
                channel: nextChan,
                attributionJson: nextAttr,
                dimensionsJson: nextDim,
                entryContext: "complete",
                sequence: nextSeq,
                sourceKind: "browser_backfill",
                contextReceivedAt: ev.receivedAt,
                appliedAt: ev.receivedAt,
                createdAt: ev.receivedAt,
              });
            }
            await tx
              .update(this.schema.events)
              .set({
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
              })
              .where(eq(this.schema.events.id, waiting.id));
            const wDirty = await this.upsertDirtyDayMarkerTx(tx, website, waiting.occurredAt);
            if (wDirty) dirtyDateKeys.add(wDirty);
          }
          if (waitingRows.length > 0) {
            await this.recomputeSessionsTx(tx, batch.websiteId, [resolvedSessionId]);
          }
        }

        const dirtyKey = await this.upsertDirtyDayMarkerTx(tx, website, ev.occurredAt);
        if (dirtyKey) dirtyDateKeys.add(dirtyKey);
        accepted++;
      }

      return {
        accepted,
        duplicates,
        tombstonedSkipped,
        dirtyDateKeys: [...dirtyDateKeys].sort(),
      };
    });
  }

  async scanDailyRollupsPage(
    websiteId: string,
    filter?: { kinds?: DailyRollupKind[]; startAt?: number; endAtExclusive?: number },
    cursor?: string | null,
    limit = 100,
  ): Promise<{ rows: DailyRollupRecord[]; nextCursor: string | null; isDone: boolean }> {
    const safeLimit = Math.max(1, Math.min(limit, 500));
    const offset = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
    const conds: SQL[] = [eq(this.schema.dailyRollups.websiteId, websiteId)];
    if (filter?.kinds && filter.kinds.length > 0) {
      conds.push(inArray(this.schema.dailyRollups.kind, filter.kinds));
    }
    if (filter?.startAt !== undefined) {
      conds.push(sql`${this.schema.dailyRollups.endAtExclusive} > ${filter.startAt}`);
    }
    if (filter?.endAtExclusive !== undefined) {
      conds.push(sql`${this.schema.dailyRollups.startAt} < ${filter.endAtExclusive}`);
    }

    const rows = await this.db
      .select()
      .from(this.schema.dailyRollups)
      .where(and(...conds))
      .orderBy(
        asc(this.schema.dailyRollups.kind),
        asc(this.schema.dailyRollups.startAt),
        asc(this.schema.dailyRollups.dimensionKey),
        asc(this.schema.dailyRollups.dimensionValue),
        asc(this.schema.dailyRollups.shardIndex),
        asc(this.schema.dailyRollups.chunkIndex),
      )
      .limit(safeLimit + 1)
      .offset(offset);

    const hasMore = rows.length > safeLimit;
    const slice = hasMore ? rows.slice(0, safeLimit) : rows;
    return {
      rows: slice.map((r) => this.mapDailyRollupRow(r)),
      nextCursor: hasMore ? String(offset + safeLimit) : null,
      isDone: !hasMore,
    };
  }

  async upsertDailyRollups(websiteId: string, rows: UpsertDailyRollupInput[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.transaction(async (tx) => {
      for (const row of rows) {
        await tx
          .insert(this.schema.dailyRollups)
          .values({
            id: crypto.randomUUID(),
            websiteId,
            kind: row.kind,
            dateKey: row.dateKey,
            startDateKey: row.startDateKey ?? null,
            endDateKey: row.endDateKey ?? null,
            startAt: row.startAt,
            endAtExclusive: row.endAtExclusive,
            timezone: row.timezone,
            siteCurrency: row.siteCurrency,
            archiveCurrency: row.archiveCurrency ?? null,
            archiveMetricsJson: toJsonb(row.archiveMetricsJson),
            dimensionKey: row.dimensionKey,
            dimensionValue: row.dimensionValue,
            shardIndex: row.shardIndex,
            chunkIndex: row.chunkIndex,
            metricsJson: toJsonb(row.metricsJson) ?? emptyRollupMetrics(),
            blobBytes: row.blobBytes ?? null,
            importRunId: row.importRunId ?? null,
            updatedAt: row.updatedAt,
          })
          .onConflictDoUpdate({
            target: [
              this.schema.dailyRollups.websiteId,
              this.schema.dailyRollups.kind,
              this.schema.dailyRollups.startAt,
              this.schema.dailyRollups.endAtExclusive,
              this.schema.dailyRollups.dimensionKey,
              this.schema.dailyRollups.dimensionValue,
              this.schema.dailyRollups.shardIndex,
              this.schema.dailyRollups.chunkIndex,
            ],
            set: {
              dateKey: row.dateKey,
              startDateKey: row.startDateKey ?? null,
              endDateKey: row.endDateKey ?? null,
              timezone: row.timezone,
              siteCurrency: row.siteCurrency,
              archiveCurrency: row.archiveCurrency ?? null,
              archiveMetricsJson: toJsonb(row.archiveMetricsJson),
              metricsJson: toJsonb(row.metricsJson) ?? emptyRollupMetrics(),
              blobBytes: row.blobBytes ?? null,
              importRunId: row.importRunId ?? null,
              updatedAt: row.updatedAt,
            },
          });
      }
    });
  }

  async invalidateSiteRollups(
    websiteId: string,
    filter?: { kinds?: DailyRollupKind[]; nativeOnly?: boolean },
  ): Promise<{ invalidatedCount: number }> {
    return this.db.transaction(async (tx) => {
      const conds: SQL[] = [eq(this.schema.dailyRollups.websiteId, websiteId)];
      if (filter?.kinds && filter.kinds.length > 0) {
        conds.push(inArray(this.schema.dailyRollups.kind, filter.kinds));
      }
      if (filter?.nativeOnly) {
        conds.push(isNull(this.schema.dailyRollups.importRunId));
      }
      const deleted = await tx
        .delete(this.schema.dailyRollups)
        .where(and(...conds))
        .returning({ id: this.schema.dailyRollups.id });
      const resetWatermark =
        !filter?.kinds ||
        filter.kinds.length === 0 ||
        filter.kinds.includes("site_day") ||
        filter.kinds.includes("dirty_day");
      if (resetWatermark) {
        await tx
          .update(this.schema.websites)
          .set({ rollupCompactedBeforeAt: null })
          .where(eq(this.schema.websites.websiteId, websiteId));
      }
      return { invalidatedCount: deleted.length };
    });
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
    return this.db.transaction(async (tx) => {
      const candidateVisitorIds = new Set<string>();

      const deletedEventRows = await tx
        .delete(this.schema.events)
        .where(
          and(
            eq(this.schema.events.websiteId, websiteId),
            eq(this.schema.events.importRunId, importRunId),
          ),
        )
        .returning({
          eventKey: this.schema.events.eventKey,
          visitorId: this.schema.events.visitorId,
        });

      if (deletedEventRows.length > 0) {
        const deletedKeys = deletedEventRows.map((r) => r.eventKey);
        for (let i = 0; i < deletedKeys.length; i += 500) {
          await tx
            .delete(this.schema.eventContexts)
            .where(
              and(
                eq(this.schema.eventContexts.websiteId, websiteId),
                inArray(this.schema.eventContexts.eventKey, deletedKeys.slice(i, i + 500)),
              ),
            );
        }
        for (const r of deletedEventRows) {
          if (r.visitorId) candidateVisitorIds.add(r.visitorId);
        }
      }

      const deletedSessionRows = await tx
        .delete(this.schema.visitorSessions)
        .where(
          and(
            eq(this.schema.visitorSessions.websiteId, websiteId),
            eq(this.schema.visitorSessions.importRunId, importRunId),
          ),
        )
        .returning({ visitorId: this.schema.visitorSessions.visitorId });
      for (const r of deletedSessionRows) {
        if (r.visitorId) candidateVisitorIds.add(r.visitorId);
      }

      const importedVisitors = await tx
        .select({ visitorId: this.schema.visitors.visitorId })
        .from(this.schema.visitors)
        .where(
          and(
            eq(this.schema.visitors.websiteId, websiteId),
            eq(this.schema.visitors.importRunId, importRunId),
          ),
        );
      for (const v of importedVisitors) {
        candidateVisitorIds.add(v.visitorId);
      }

      let deletedVisitors = 0;
      const candidateList = [...candidateVisitorIds];
      for (let i = 0; i < candidateList.length; i += 250) {
        const chunk = candidateList.slice(i, i + 250);
        const remainingEventVisitors = new Set(
          (
            await tx
              .select({ visitorId: this.schema.events.visitorId })
              .from(this.schema.events)
              .where(
                and(
                  eq(this.schema.events.websiteId, websiteId),
                  inArray(this.schema.events.visitorId, chunk),
                ),
              )
          )
            .map((r) => r.visitorId)
            .filter((v): v is string => Boolean(v)),
        );
        const remainingSessionVisitors = new Set(
          (
            await tx
              .select({ visitorId: this.schema.visitorSessions.visitorId })
              .from(this.schema.visitorSessions)
              .where(
                and(
                  eq(this.schema.visitorSessions.websiteId, websiteId),
                  inArray(this.schema.visitorSessions.visitorId, chunk),
                ),
              )
          ).map((r) => r.visitorId),
        );
        const orphanVisitorIds = chunk.filter(
          (vid) => !remainingEventVisitors.has(vid) && !remainingSessionVisitors.has(vid),
        );
        if (orphanVisitorIds.length > 0) {
          const delV = await tx
            .delete(this.schema.visitors)
            .where(
              and(
                eq(this.schema.visitors.websiteId, websiteId),
                eq(this.schema.visitors.importRunId, importRunId),
                inArray(this.schema.visitors.visitorId, orphanVisitorIds),
              ),
            )
            .returning({ id: this.schema.visitors.id });
          deletedVisitors += delV.length;
        }
      }

      const deletedRollupRows = await tx
        .delete(this.schema.dailyRollups)
        .where(
          and(
            eq(this.schema.dailyRollups.websiteId, websiteId),
            eq(this.schema.dailyRollups.importRunId, importRunId),
          ),
        )
        .returning({ id: this.schema.dailyRollups.id });

      return {
        deletedEvents: deletedEventRows.length,
        deletedSessions: deletedSessionRows.length,
        deletedVisitors,
        deletedRollups: deletedRollupRows.length,
      };
    });
  }

  async linkVisitorToExternalUser(
    input: LinkVisitorInput,
  ): Promise<{ visitor: VisitorRecord; action: "created" | "updated" | "unchanged" }> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.visitors)
        .where(
          and(
            eq(this.schema.visitors.websiteId, input.websiteId),
            eq(this.schema.visitors.visitorId, input.visitorId),
          ),
        )
        .for("update")
        .limit(1);

      if (
        existing &&
        existing.externalUserId !== null &&
        existing.externalUserId !== input.externalUserId &&
        !input.forceReassign
      ) {
        throw new VisitorOwnershipConflictError();
      }

      const existingTraitsJson = existing ? fromNullableJsonb(existing.traitsJson) : null;
      const nextTraitsJson = input.traitsJson ?? null;
      const isUnchanged =
        existing !== undefined &&
        existing.externalUserId === input.externalUserId &&
        existing.profileId === input.profileId &&
        (existing.traitEmail ?? null) === (input.traitEmail ?? null) &&
        (existing.traitName ?? null) === (input.traitName ?? null) &&
        (existing.traitImage ?? null) === (input.traitImage ?? null) &&
        existingTraitsJson === nextTraitsJson;

      if (isUnchanged && existing) {
        return { visitor: this.mapVisitorRow(existing), action: "unchanged" };
      }

      let savedVisitor: VisitorRecord;
      let action: "created" | "updated";

      if (!existing) {
        action = "created";
        const [inserted] = await tx
          .insert(this.schema.visitors)
          .values({
            id: crypto.randomUUID(),
            websiteId: input.websiteId,
            visitorId: input.visitorId,
            profileId: input.profileId,
            externalUserId: input.externalUserId,
            identifiedAt: input.nowMs,
            traitEmail: input.traitEmail ?? null,
            traitName: input.traitName ?? null,
            traitImage: input.traitImage ?? null,
            traitsJson: toJsonb(input.traitsJson),
            firstSeenAt: input.nowMs,
            lastSeenAt: input.nowMs,
            visitCount: 0,
            importRunId: null,
            updatedAt: input.nowMs,
          })
          .returning();
        savedVisitor = this.mapVisitorRow(inserted);
      } else {
        action = "updated";
        const [updated] = await tx
          .update(this.schema.visitors)
          .set({
            profileId: input.profileId,
            externalUserId: input.externalUserId,
            identifiedAt: existing.identifiedAt ?? input.nowMs,
            traitEmail: input.traitEmail ?? existing.traitEmail,
            traitName: input.traitName ?? existing.traitName,
            traitImage: input.traitImage ?? existing.traitImage,
            ...(input.traitsJson !== undefined ? { traitsJson: toJsonb(input.traitsJson) } : {}),
            updatedAt: input.nowMs,
          })
          .where(eq(this.schema.visitors.id, existing.id))
          .returning();
        savedVisitor = this.mapVisitorRow(updated);
      }

      const identifyMeta: Record<string, unknown> = {
        ...parseStringRecord(input.traitsJson),
        externalUserId: input.externalUserId,
        profileId: input.profileId,
        ...(input.traitName ? { name: input.traitName } : {}),
        ...(input.traitImage ? { image: input.traitImage } : {}),
        ...(input.traitEmail ? { email: input.traitEmail } : {}),
      };
      const identifyEventKey = `identify:${input.visitorId}:${input.nowMs}:${randomHex(4)}`;
      await tx.insert(this.schema.events).values({
        id: crypto.randomUUID(),
        websiteId: input.websiteId,
        eventKey: identifyEventKey,
        kind: "identify",
        name: "identify",
        occurredAt: input.nowMs,
        receivedAt: input.nowMs,
        visitorId: input.visitorId,
        externalUserId: input.externalUserId,
        metadataJson: identifyMeta,
        contextReceivedAt: input.nowMs,
        source: "public_api",
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
        deletedAt: null,
      });
      await tx.insert(this.schema.eventContexts).values({
        id: crypto.randomUUID(),
        websiteId: input.websiteId,
        eventKey: identifyEventKey,
        visitorId: input.visitorId,
        externalUserId: input.externalUserId,
        conversionEligible: false,
        sequence: 0,
        sourceKind: "birth_snapshot",
        contextReceivedAt: input.nowMs,
        appliedAt: input.nowMs,
        createdAt: input.nowMs,
      });

      return { visitor: savedVisitor, action };
    });
  }

  async getVisitor(websiteId: string, visitorId: string): Promise<VisitorRecord | null> {
    const [row] = await this.db
      .select()
      .from(this.schema.visitors)
      .where(
        and(
          eq(this.schema.visitors.websiteId, websiteId),
          eq(this.schema.visitors.visitorId, visitorId),
        ),
      )
      .limit(1);
    return row ? this.mapVisitorRow(row) : null;
  }

  async getVisitorsByIds(
    websiteId: string,
    visitorIds: string[],
  ): Promise<Record<string, VisitorRecord>> {
    const uniqueIds = [...new Set(visitorIds.filter(Boolean))];
    if (uniqueIds.length === 0) return {};
    const rows = await this.db
      .select()
      .from(this.schema.visitors)
      .where(
        and(
          eq(this.schema.visitors.websiteId, websiteId),
          inArray(this.schema.visitors.visitorId, uniqueIds),
        ),
      );
    const out: Record<string, VisitorRecord> = {};
    for (const row of rows) {
      out[row.visitorId] = this.mapVisitorRow(row);
    }
    return out;
  }

  async findVisitorsByExternalUserIds(
    websiteId: string,
    externalUserIds: string[],
    limitPerUser = 10,
  ): Promise<VisitorRecord[]> {
    const uniqueIds = [...new Set(externalUserIds.filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(this.schema.visitors)
      .where(
        and(
          eq(this.schema.visitors.websiteId, websiteId),
          inArray(this.schema.visitors.externalUserId, uniqueIds),
        ),
      )
      .orderBy(desc(this.schema.visitors.lastSeenAt));
    const counts = new Map<string, number>();
    const out: VisitorRecord[] = [];
    for (const row of rows) {
      const extId = row.externalUserId;
      if (!extId) continue;
      const seen = counts.get(extId) ?? 0;
      if (seen >= limitPerUser) continue;
      counts.set(extId, seen + 1);
      out.push(this.mapVisitorRow(row));
    }
    return out;
  }

  async softDeleteGoals(filter: DeleteGoalsFilter): Promise<{ deletedCount: number }> {
    return this.db.transaction(async (tx) => {
      const [website] = await tx
        .select()
        .from(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, filter.websiteId))
        .limit(1);
      const conds: SQL[] = [
        eq(this.schema.events.websiteId, filter.websiteId),
        eq(this.schema.events.kind, "goal"),
        eq(this.schema.events.source, "public_api"),
        isNull(this.schema.events.deletedAt),
      ];
      if (filter.visitorId !== undefined) {
        conds.push(eq(this.schema.events.visitorId, filter.visitorId));
      }
      if (filter.name !== undefined) {
        conds.push(eq(this.schema.events.name, filter.name));
      }
      if (filter.startAt !== undefined) {
        conds.push(gte(this.schema.events.occurredAt, filter.startAt));
      }
      if (filter.endAtExclusive !== undefined) {
        conds.push(lt(this.schema.events.occurredAt, filter.endAtExclusive));
      }
      const deletedRows = await tx
        .update(this.schema.events)
        .set({ deletedAt: filter.deletedAt })
        .where(and(...conds))
        .returning({
          sessionId: this.schema.events.sessionId,
          occurredAt: this.schema.events.occurredAt,
        });
      if (deletedRows.length === 0) return { deletedCount: 0 };

      await this.recomputeSessionsTx(
        tx,
        filter.websiteId,
        deletedRows.map((r) => r.sessionId).filter((s): s is string => Boolean(s)),
      );

      if (website) {
        const affectedDates = new Set<string>();
        for (const r of deletedRows) {
          affectedDates.add(formatDateInZone(r.occurredAt, website.timezone));
          await this.upsertDirtyDayMarkerTx(tx, website, r.occurredAt);
        }
        await tx
          .delete(this.schema.dailyRollups)
          .where(
            and(
              eq(this.schema.dailyRollups.websiteId, filter.websiteId),
              isNull(this.schema.dailyRollups.importRunId),
              inArray(this.schema.dailyRollups.kind, ["site_day", "audience_hashes"]),
              inArray(this.schema.dailyRollups.dateKey, [...affectedDates]),
            ),
          );
      }

      return { deletedCount: deletedRows.length };
    });
  }

  async softDeletePayments(filter: DeletePaymentsFilter): Promise<{ deletedCount: number }> {
    return this.db.transaction(async (tx) => {
      const [website] = await tx
        .select()
        .from(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, filter.websiteId))
        .limit(1);
      const conds: SQL[] = [
        eq(this.schema.events.websiteId, filter.websiteId),
        inArray(this.schema.events.kind, ["capture", "refund"]),
        isNull(this.schema.events.deletedAt),
      ];
      if (filter.paymentId !== undefined) {
        conds.push(eq(this.schema.events.paymentId, filter.paymentId));
      }
      if (filter.visitorId !== undefined) {
        conds.push(eq(this.schema.events.visitorId, filter.visitorId));
      }
      if (filter.startAt !== undefined) {
        conds.push(gte(this.schema.events.occurredAt, filter.startAt));
      }
      if (filter.endAtExclusive !== undefined) {
        conds.push(lt(this.schema.events.occurredAt, filter.endAtExclusive));
      }
      const deletedRows = await tx
        .update(this.schema.events)
        .set({ deletedAt: filter.deletedAt })
        .where(and(...conds))
        .returning({
          sessionId: this.schema.events.sessionId,
          occurredAt: this.schema.events.occurredAt,
        });
      if (deletedRows.length === 0) return { deletedCount: 0 };

      await this.recomputeSessionsTx(
        tx,
        filter.websiteId,
        deletedRows.map((r) => r.sessionId).filter((s): s is string => Boolean(s)),
      );

      if (website) {
        const affectedDates = new Set<string>();
        for (const r of deletedRows) {
          affectedDates.add(formatDateInZone(r.occurredAt, website.timezone));
          await this.upsertDirtyDayMarkerTx(tx, website, r.occurredAt);
        }
        await tx
          .delete(this.schema.dailyRollups)
          .where(
            and(
              eq(this.schema.dailyRollups.websiteId, filter.websiteId),
              isNull(this.schema.dailyRollups.importRunId),
              inArray(this.schema.dailyRollups.kind, ["site_day", "audience_hashes"]),
              inArray(this.schema.dailyRollups.dateKey, [...affectedDates]),
            ),
          );
      }

      return { deletedCount: deletedRows.length };
    });
  }

  async reconcileCapture(input: ReconcileCaptureInput): Promise<ReconcileCaptureResult> {
    return this.db.transaction(async (tx) => {
      const [website] = await tx
        .select()
        .from(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, input.websiteId))
        .limit(1);
      if (!website) {
        throw new Error(`Website not found: ${input.websiteId}`);
      }

      const [existing] = await tx
        .select()
        .from(this.schema.events)
        .where(
          and(
            eq(this.schema.events.websiteId, input.websiteId),
            eq(this.schema.events.eventKey, input.eventKey),
          ),
        )
        .for("update")
        .limit(1);

      if (existing && existing.deletedAt !== null) {
        return {
          inserted: false,
          updated: false,
          tombstoned: true,
          eventKey: input.eventKey,
          matchedRefunds: 0,
        };
      }

      let checkout: CheckoutSnapshotRecord | null = null;
      if (input.checkoutId) {
        const [co] = await tx
          .select()
          .from(this.schema.checkouts)
          .where(
            and(
              eq(this.schema.checkouts.websiteId, input.websiteId),
              or(
                eq(this.schema.checkouts.checkoutId, input.checkoutId),
                eq(this.schema.checkouts.externalCheckoutRef, input.checkoutId),
              ),
            ),
          )
          .limit(1);
        if (co) checkout = this.mapCheckoutRow(co);
      }

      let captureRow: typeof this.schema.events.$inferSelect | undefined;
      if (
        input.kind === "refund" &&
        ((!input.attribution?.visitorId && !checkout?.visitorId) ||
          (!input.attribution?.attributionJson && !checkout?.attributionJson))
      ) {
        const [foundCapture] = await tx
          .select()
          .from(this.schema.events)
          .where(
            and(
              eq(this.schema.events.websiteId, input.websiteId),
              eq(this.schema.events.paymentId, input.paymentId),
              eq(this.schema.events.kind, "capture"),
              isNull(this.schema.events.deletedAt),
            ),
          )
          .limit(1);
        captureRow = foundCapture;
      }

      let resolvedVisitorId =
        input.attribution?.visitorId ?? checkout?.visitorId ?? captureRow?.visitorId ?? null;
      const resolvedExternalUserId = input.externalUserId ?? captureRow?.externalUserId ?? null;
      if (!resolvedVisitorId && resolvedExternalUserId) {
        const [byUser] = await tx
          .select({ visitorId: this.schema.visitors.visitorId })
          .from(this.schema.visitors)
          .where(
            and(
              eq(this.schema.visitors.websiteId, input.websiteId),
              eq(this.schema.visitors.externalUserId, resolvedExternalUserId),
            ),
          )
          .orderBy(desc(this.schema.visitors.lastSeenAt))
          .limit(1);
        if (byUser) resolvedVisitorId = byUser.visitorId;
      }

      const resolvedSessionId =
        input.attribution?.sessionId ?? checkout?.sessionId ?? captureRow?.sessionId ?? null;
      const resolvedEntryContext =
        input.attribution?.entryContext ??
        checkout?.entryContext ??
        (captureRow?.entryContext as CaptureAttributionSnapshot["entryContext"] | null) ??
        null;
      const resolvedHostname =
        input.attribution?.hostname ?? checkout?.hostname ?? captureRow?.hostname ?? null;
      const resolvedPath = input.attribution?.path ?? checkout?.path ?? captureRow?.path ?? null;
      const resolvedReferrer =
        input.attribution?.referrer ?? checkout?.referrer ?? captureRow?.referrer ?? null;
      const resolvedAttributionJson =
        input.attribution?.attributionJson ??
        checkout?.attributionJson ??
        fromNullableJsonb(captureRow?.attributionJson) ??
        null;
      const resolvedDimensionsJson =
        input.attribution?.dimensionsJson ??
        checkout?.dimensionsJson ??
        fromNullableJsonb(captureRow?.dimensionsJson) ??
        null;
      const attrParsed = parseStringRecord(resolvedAttributionJson);
      const resolvedChannel =
        input.attribution?.channel ??
        checkout?.channel ??
        captureRow?.channel ??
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
        await tx.insert(this.schema.events).values({
          id: crypto.randomUUID(),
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
          attributionJson: toJsonb(resolvedAttributionJson),
          metadataJson: toJsonb(input.rawMetadataJson),
          dimensionsJson: toJsonb(resolvedDimensionsJson),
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

        await tx.insert(this.schema.eventContexts).values({
          id: crypto.randomUUID(),
          websiteId: input.websiteId,
          eventKey: input.eventKey,
          visitorId: resolvedVisitorId,
          sessionId: resolvedSessionId,
          externalUserId: resolvedExternalUserId,
          hostname: resolvedHostname,
          path: resolvedPath,
          referrer: resolvedReferrer,
          channel: resolvedChannel,
          attributionJson: toJsonb(resolvedAttributionJson),
          dimensionsJson: toJsonb(resolvedDimensionsJson),
          entryContext: resolvedEntryContext,
          conversionEligible: input.conversionEligible,
          sequence: 0,
          sourceKind: "birth_snapshot",
          contextReceivedAt: input.receivedAt,
          appliedAt: input.receivedAt,
          createdAt: input.receivedAt,
        });

        if (resolvedSessionId) {
          await this.recomputeSessionsTx(tx, input.websiteId, [resolvedSessionId]);
        }
        await this.upsertDirtyDayMarkerTx(tx, website, input.occurredAt);
        const matchedRefunds =
          input.kind === "capture"
            ? await this.matchRefundsToCaptureTx(
                tx,
                website,
                input.paymentId,
                {
                  ...snapshot,
                  ...(resolvedExternalUserId != null ? { externalUserId: resolvedExternalUserId } : {}),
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

      const [seqAgg] = await tx
        .select({ maxSeq: sql<number>`COALESCE(MAX(${this.schema.eventContexts.sequence}), 0)` })
        .from(this.schema.eventContexts)
        .where(
          and(
            eq(this.schema.eventContexts.websiteId, input.websiteId),
            eq(this.schema.eventContexts.eventKey, input.eventKey),
          ),
        );
      const nextSeq = toNumber(seqAgg?.maxSeq, 0) + 1;

      const prevEligible = existing.conversionEligible;
      const hasChanges =
        prevEligible !== input.conversionEligible ||
        (resolvedVisitorId !== null && existing.visitorId !== resolvedVisitorId) ||
        (resolvedSessionId !== null && existing.sessionId !== resolvedSessionId) ||
        (resolvedChannel !== null && existing.channel !== resolvedChannel) ||
        (resolvedHostname !== null && existing.hostname !== resolvedHostname) ||
        (resolvedPath !== null && existing.path !== resolvedPath) ||
        (resolvedReferrer !== null && existing.referrer !== resolvedReferrer) ||
        (resolvedEntryContext !== null && existing.entryContext !== resolvedEntryContext) ||
        (resolvedExternalUserId != null && existing.externalUserId !== resolvedExternalUserId) ||
        (resolvedAttributionJson !== null &&
          !areJsonPayloadsEqual(existing.attributionJson, resolvedAttributionJson)) ||
        (resolvedDimensionsJson !== null &&
          !areJsonPayloadsEqual(existing.dimensionsJson, resolvedDimensionsJson));

      let updated = false;
      if (hasChanges && nextSeq <= 32) {
        await tx.insert(this.schema.eventContexts).values({
          id: crypto.randomUUID(),
          websiteId: input.websiteId,
          eventKey: input.eventKey,
          visitorId: resolvedVisitorId,
          sessionId: resolvedSessionId,
          externalUserId: resolvedExternalUserId,
          hostname: resolvedHostname,
          path: resolvedPath,
          referrer: resolvedReferrer,
          channel: resolvedChannel,
          attributionJson: toJsonb(resolvedAttributionJson),
          dimensionsJson: toJsonb(resolvedDimensionsJson),
          entryContext: resolvedEntryContext,
          conversionEligible: prevEligible !== input.conversionEligible ? input.conversionEligible : null,
          sequence: nextSeq,
          sourceKind: "payment_reconcile",
          contextReceivedAt: input.receivedAt,
          appliedAt: input.receivedAt,
          createdAt: input.receivedAt,
        });

        const nextEligibilityReceivedAt =
          prevEligible !== input.conversionEligible
            ? input.conversionEligible
              ? input.receivedAt
              : null
            : existing.eligibilityReceivedAt;

        await tx
          .update(this.schema.events)
          .set({
            ...(resolvedVisitorId !== null ? { visitorId: resolvedVisitorId } : {}),
            ...(resolvedSessionId !== null ? { sessionId: resolvedSessionId } : {}),
            ...(resolvedExternalUserId != null ? { externalUserId: resolvedExternalUserId } : {}),
            ...(resolvedHostname !== null ? { hostname: resolvedHostname } : {}),
            ...(resolvedPath !== null ? { path: resolvedPath } : {}),
            ...(resolvedReferrer !== null ? { referrer: resolvedReferrer } : {}),
            ...(resolvedChannel !== null ? { channel: resolvedChannel } : {}),
            ...(resolvedAttributionJson !== null
              ? { attributionJson: toJsonb(resolvedAttributionJson) }
              : {}),
            ...(resolvedDimensionsJson !== null
              ? { dimensionsJson: toJsonb(resolvedDimensionsJson) }
              : {}),
            ...(resolvedEntryContext !== null ? { entryContext: resolvedEntryContext } : {}),
            conversionEligible: input.conversionEligible,
            contextReceivedAt: input.receivedAt,
            eligibilityReceivedAt: nextEligibilityReceivedAt,
          })
          .where(eq(this.schema.events.id, existing.id));

        if (resolvedSessionId) {
          await this.recomputeSessionsTx(tx, input.websiteId, [resolvedSessionId]);
        }
        await this.upsertDirtyDayMarkerTx(tx, website, existing.occurredAt);
        updated = true;
      }

      const matchedRefunds =
        input.kind === "capture"
          ? await this.matchRefundsToCaptureTx(
              tx,
              website,
              input.paymentId,
              {
                ...snapshot,
                ...(resolvedExternalUserId != null ? { externalUserId: resolvedExternalUserId } : {}),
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
    });
  }

  private async matchRefundsToCaptureTx(
    tx: DrizzlePgDatabase,
    website: typeof this.schema.websites.$inferSelect,
    paymentId: string,
    attribution: CaptureAttributionSnapshot & { externalUserId?: string | null },
    nowMs = Date.now(),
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

    const refunds = await tx
      .select()
      .from(this.schema.events)
      .where(
        and(
          eq(this.schema.events.websiteId, website.websiteId),
          eq(this.schema.events.paymentId, paymentId),
          eq(this.schema.events.kind, "refund"),
          isNull(this.schema.events.deletedAt),
        ),
      )
      .for("update");
    if (refunds.length === 0) return 0;

    let matched = 0;
    for (const refund of refunds) {
      const effectiveAt = Math.max(nowMs, refund.receivedAt);
      const [seqAgg] = await tx
        .select({ maxSeq: sql<number>`COALESCE(MAX(${this.schema.eventContexts.sequence}), 0)` })
        .from(this.schema.eventContexts)
        .where(
          and(
            eq(this.schema.eventContexts.websiteId, website.websiteId),
            eq(this.schema.eventContexts.eventKey, refund.eventKey),
          ),
        );
      const nextSeq = toNumber(seqAgg?.maxSeq, 0) + 1;
      if (nextSeq <= 32) {
        await tx.insert(this.schema.eventContexts).values({
          id: crypto.randomUUID(),
          websiteId: website.websiteId,
          eventKey: refund.eventKey,
          visitorId: attribution.visitorId ?? null,
          sessionId: attribution.sessionId ?? null,
          externalUserId: attribution.externalUserId ?? null,
          hostname: attribution.hostname ?? null,
          path: attribution.path ?? null,
          referrer: attribution.referrer ?? null,
          channel: attribution.channel ?? null,
          attributionJson: toJsonb(attribution.attributionJson),
          dimensionsJson: toJsonb(attribution.dimensionsJson),
          entryContext: attribution.entryContext ?? null,
          sequence: nextSeq,
          sourceKind: "payment_reconcile",
          contextReceivedAt: effectiveAt,
          appliedAt: effectiveAt,
          createdAt: effectiveAt,
        });
      }

      await tx
        .update(this.schema.events)
        .set({
          ...(attribution.visitorId != null ? { visitorId: attribution.visitorId } : {}),
          ...(attribution.sessionId != null ? { sessionId: attribution.sessionId } : {}),
          ...(attribution.externalUserId != null
            ? { externalUserId: attribution.externalUserId }
            : {}),
          ...(attribution.entryContext != null
            ? { entryContext: attribution.entryContext }
            : {}),
          ...(attribution.hostname != null ? { hostname: attribution.hostname } : {}),
          ...(attribution.path != null ? { path: attribution.path } : {}),
          ...(attribution.referrer != null ? { referrer: attribution.referrer } : {}),
          ...(attribution.channel != null ? { channel: attribution.channel } : {}),
          ...(attribution.attributionJson != null
            ? { attributionJson: toJsonb(attribution.attributionJson) }
            : {}),
          ...(attribution.dimensionsJson != null
            ? { dimensionsJson: toJsonb(attribution.dimensionsJson) }
            : {}),
          contextReceivedAt: effectiveAt,
        })
        .where(eq(this.schema.events.id, refund.id));

      await this.upsertDirtyDayMarkerTx(tx, website, refund.occurredAt);
      matched++;
    }
    return matched;
  }

  async matchRefundsToCapture(
    websiteId: string,
    paymentId: string,
    attribution: CaptureAttributionSnapshot,
  ): Promise<number> {
    return this.db.transaction(async (tx) => {
      const [website] = await tx
        .select()
        .from(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, websiteId))
        .limit(1);
      if (!website) return 0;
      return this.matchRefundsToCaptureTx(tx, website, paymentId, attribution, Date.now());
    });
  }

  async createCheckoutSnapshot(input: CreateCheckoutInput): Promise<CheckoutSnapshotRecord> {
    const [row] = await this.db
      .insert(this.schema.checkouts)
      .values({
        id: crypto.randomUUID(),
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
        attributionJson: toJsonb(input.attributionJson),
        dimensionsJson: toJsonb(input.dimensionsJson),
        createdAt: input.createdAt,
        expiresAt: input.expiresAt,
      })
      .onConflictDoUpdate({
        target: [this.schema.checkouts.websiteId, this.schema.checkouts.checkoutId],
        set: {
          externalCheckoutRef: input.externalCheckoutRef ?? null,
          externalUserId: input.externalUserId ?? null,
          visitorId: input.visitorId ?? null,
          sessionId: input.sessionId ?? null,
          entryContext: input.entryContext ?? null,
          hostname: input.hostname ?? null,
          path: input.path ?? null,
          referrer: input.referrer ?? null,
          channel: input.channel ?? null,
          attributionJson: toJsonb(input.attributionJson),
          dimensionsJson: toJsonb(input.dimensionsJson),
          createdAt: input.createdAt,
          expiresAt: input.expiresAt,
        },
      })
      .returning();
    return this.mapCheckoutRow(row);
  }

  async findCheckoutSnapshot(
    websiteId: string,
    checkoutIdOrRef: string,
  ): Promise<CheckoutSnapshotRecord | null> {
    const [row] = await this.db
      .select()
      .from(this.schema.checkouts)
      .where(
        and(
          eq(this.schema.checkouts.websiteId, websiteId),
          or(
            eq(this.schema.checkouts.checkoutId, checkoutIdOrRef),
            eq(this.schema.checkouts.externalCheckoutRef, checkoutIdOrRef),
          ),
        ),
      )
      .orderBy(desc(this.schema.checkouts.createdAt))
      .limit(1);
    return row ? this.mapCheckoutRow(row) : null;
  }

  private async queryGoalSeriesForWindow(
    query: ReportWindowQuery,
    slots: readonly number[],
  ): Promise<Record<string, Array<{ at: number; visitors: number; completions: number }>>> {
    if (slots.length === 0) return {};
    const eventsTable = this.tableName("events");
    const ecTable = this.tableName("event_contexts");
    const hasCohortFilters = (query.filters ?? []).length > 0;
    const effectiveCte = buildEffectiveEventsCtes(eventsTable, ecTable, query.websiteId, query.asOf, {
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
    });
    const cohortCte = buildCohortFilterCte(query.filters, query.startAt, query.endAtExclusive);
    const slotValues = slots.map((s, idx) => {
      const e = idx + 1 < slots.length ? slots[idx + 1] : query.endAtExclusive;
      return sql`(${idx}::int, ${s}::bigint, ${e}::bigint)`;
    });
    const cohortJoin = hasCohortFilters
      ? sql`INNER JOIN cohort_visitors cv ON cv.visitor_id = ev.visitor_id`
      : sql``;

    const res = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        buckets(bucket_idx, start_at, end_at) AS (
          VALUES ${sql.join(slotValues, sql`, `)}
        )
      SELECT
        b.bucket_idx,
        CASE WHEN ev.kind = 'capture' THEN '@payment' ELSE ev.name END AS goal_name,
        COUNT(DISTINCT ev.visitor_id)::int AS visitors,
        COUNT(*)::int AS completions
      FROM effective_events ev
      ${cohortJoin}
      INNER JOIN buckets b
        ON ev.occurred_at >= b.start_at AND ev.occurred_at < b.end_at
      WHERE ev.kind NOT IN ('crawler', 'identify')
        AND ((ev.kind = 'goal' AND ev.name IS NOT NULL AND ev.name <> '') OR (ev.kind = 'capture' AND ev.conversion_eligible = true))
      GROUP BY b.bucket_idx, CASE WHEN ev.kind = 'capture' THEN '@payment' ELSE ev.name END
    `);

    const goalSeries: Record<string, Array<{ at: number; visitors: number; completions: number }>> =
      {};
    for (const row of extractQueryRows(res)) {
      const goalName = row.goal_name ? String(row.goal_name) : "";
      const idx = toNumber(row.bucket_idx, -1);
      if (!goalName || idx < 0 || idx >= slots.length) continue;
      let arr = goalSeries[goalName];
      if (!arr) {
        arr = slots.map((at) => ({ at, visitors: 0, completions: 0 }));
        goalSeries[goalName] = arr;
      }
      arr[idx] = {
        at: slots[idx],
        visitors: toNumber(row.visitors),
        completions: toNumber(row.completions),
      };
    }
    return goalSeries;
  }

  private async resolveFirstObservedAt(websiteId: string, asOf?: number): Promise<number | null> {
    const eventsIdent = quoteIdent(this.tableName("events"));
    const rollupsIdent = quoteIdent(this.tableName("daily_rollups"));
    const evRes =
      asOf !== undefined
        ? await this.db.execute(sql`
            SELECT MIN(occurred_at)::bigint AS min_at
            FROM ${eventsIdent}
            WHERE website_id = ${websiteId}
              AND kind NOT IN ('crawler', 'identify')
              AND received_at <= ${asOf}
              AND (deleted_at IS NULL OR deleted_at > ${asOf})
          `)
        : await this.db.execute(sql`
            SELECT MIN(occurred_at)::bigint AS min_at
            FROM ${eventsIdent}
            WHERE website_id = ${websiteId}
              AND deleted_at IS NULL
              AND kind NOT IN ('crawler', 'identify')
          `);
    const evRows = extractQueryRows(evRes);
    let minAt = toNullableNumber(evRows[0]?.min_at);

    const rollupRes =
      asOf !== undefined
        ? await this.db.execute(sql`
            SELECT start_at, metrics_json
            FROM ${rollupsIdent}
            WHERE website_id = ${websiteId}
              AND kind IN ('site_day', 'archive_period')
              AND start_at <= ${asOf}
              AND updated_at <= ${asOf}
            ORDER BY start_at ASC
          `)
        : await this.db.execute(sql`
            SELECT start_at, metrics_json
            FROM ${rollupsIdent}
            WHERE website_id = ${websiteId}
              AND kind IN ('site_day', 'archive_period')
            ORDER BY start_at ASC
          `);

    for (const r of extractQueryRows(rollupRes)) {
      const m = parseRollupMetrics(fromJsonb(r.metrics_json, "{}"));
      if (
        m.visitors <= 0 &&
        m.sessions <= 0 &&
        m.pageviews <= 0 &&
        m.payments <= 0 &&
        (m.events ?? 0) <= 0
      ) {
        continue;
      }
      const sAt = toNullableNumber(r.start_at);
      if (sAt !== null && (minAt === null || sAt < minAt)) {
        minAt = sAt;
      }
      break;
    }
    return minAt;
  }

  private async evaluateWindowSql(
    query: ReportWindowQuery & { collectBreakdownVisitorSets?: boolean },
  ): Promise<{
    summary: ReportSummaryTotals;
    series: ReportSeriesPoint[];
    breakdowns: Record<string, BreakdownItem[]>;
    breakdownSessionAggs: Record<
      string,
      Map<string, { sessions: number; bounces: number; durationMsSum: number }>
    >;
    breakdownVisitorSets?: Record<
      string,
      Map<string, { visitors: Set<string>; customers: Set<string> }>
    >;
    currencyBuckets: CurrencyDayBucket[];
    unmappedCurrencyDays: UnmappedCurrencyDay[];
    visitorHashes: {
      all: Set<string>;
      customer: Set<string>;
      newVisitor: Set<string>;
      returningVisitor: Set<string>;
    };
  }> {
    const interval = query.interval ?? "day";
    const calendar = reportCalendar(
      { interval, timezone: query.timezone },
      query.startAt,
      query.endAtExclusive,
    );
    const slotCount = calendar.slots.length;
    const slotStarts = calendar.slots;
    const slotEnds = calendar.slots.map((s, idx) =>
      idx + 1 < slotCount ? calendar.slots[idx + 1] : query.endAtExclusive,
    );
    const slotDateKeys = slotStarts.map((s) => formatDateInZone(s, query.timezone));
    const slotIndices = slotStarts.map((_, idx) => idx);

    const eventsTable = this.tableName("events");
    const ecTable = this.tableName("event_contexts");
    const vsTable = this.tableName("visitor_sessions");
    const hasCohortFilters = (query.filters ?? []).length > 0;

    const effectiveCte = buildEffectiveEventsCtes(eventsTable, ecTable, query.websiteId, query.asOf, {
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
    });
    const cohortCte = buildCohortFilterCte(query.filters, query.startAt, query.endAtExclusive);
    const fxRatesCte = buildFxRatesCte(query.currency, query.fxRatesByCurrencyDay);
    const fxEventsCte = buildFxEventsCte(
      query.startAt,
      query.endAtExclusive,
      query.timezone,
      query.currency,
      hasCohortFilters,
    );

    const includeRenewalRevenue = query.includeRenewalRevenue ?? true;
    const revenueMetric = query.revenueMetric ?? "net";

    const bucketValues = slotIndices.map(
      (idx) =>
        sql`(${idx}::int, ${slotStarts[idx]}::bigint, ${slotEnds[idx]}::bigint, ${slotDateKeys[idx]}::text)`,
    );

    const goalMatchSql = buildGoalFilterConditionSql("we", query.filters);
    const hasGoalFilter = goalMatchSql !== null;
    const elapsedMsSql = elapsedSecondsToMsSql("we");

    const seriesSessionCte =
      query.asOf !== undefined
        ? sql`
          session_rows AS (
            SELECT
              we.session_id,
              MIN(we.occurred_at) AS started_at,
              GREATEST(0, MAX(we.occurred_at) - MIN(we.occurred_at), COALESCE(MAX(${elapsedMsSql}), 0))::bigint AS duration_ms,
              (
                COUNT(*) FILTER (WHERE we.kind = 'pageview') <= 1
                AND COUNT(*) FILTER (WHERE we.kind = 'goal') = 0
                AND COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible) = 0
              ) AS bounced
            FROM windowed_events we
            WHERE we.session_id IS NOT NULL
            GROUP BY we.session_id
          )
        `
        : sql`
          active_session_stats AS (
            SELECT
              we.session_id,
              MIN(we.occurred_at) AS started_at,
              GREATEST(0, MAX(we.occurred_at) - MIN(we.occurred_at))::bigint AS span_ms,
              COALESCE(MAX(${elapsedMsSql}), 0)::bigint AS elapsed_ms,
              COUNT(*) FILTER (WHERE we.kind = 'pageview')::int AS pageviews,
              COUNT(*) FILTER (WHERE we.kind = 'goal')::int AS goals_count,
              COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible)::int AS eligible_captures
            FROM windowed_events we
            WHERE we.session_id IS NOT NULL
            GROUP BY we.session_id
          ),
          session_rows AS (
            SELECT
              asi.session_id,
              COALESCE(vs.started_at, asi.started_at) AS started_at,
              GREATEST(COALESCE(vs.duration_ms, 0), asi.span_ms, asi.elapsed_ms)::bigint AS duration_ms,
              COALESCE(
                vs.bounced,
                (asi.pageviews <= 1 AND asi.goals_count = 0 AND asi.eligible_captures = 0)
              ) AS bounced
            FROM active_session_stats asi
            LEFT JOIN ${quoteIdent(vsTable)} vs
              ON vs.website_id = ${query.websiteId} AND vs.session_id = asi.session_id
          )
        `;

    const seriesRes = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        ${fxRatesCte},
        ${fxEventsCte},
        ${seriesSessionCte},
        buckets(bucket_idx, start_at, end_at, date_key) AS (
          VALUES ${sql.join(bucketValues, sql`, `)}
        ),
        bucket_visitor_flags AS (
          SELECT
            b.bucket_idx,
            we.visitor_id,
            MIN(we.visit_ordinal) AS min_ord,
            BOOL_OR(we.kind = 'capture' AND we.conversion_eligible) AS is_customer
          FROM buckets b
          INNER JOIN windowed_events we
            ON we.occurred_at >= b.start_at AND we.occurred_at < b.end_at
          WHERE we.visitor_id IS NOT NULL
          GROUP BY b.bucket_idx, we.visitor_id
        ),
        bucket_visitors AS (
          SELECT
            bucket_idx,
            COUNT(*)::int AS visitors,
            COUNT(*) FILTER (WHERE min_ord = 1)::int AS new_visitors,
            COUNT(*) FILTER (WHERE min_ord > 1)::int AS returning_visitors,
            COUNT(*) FILTER (WHERE min_ord IS NULL)::int AS unknown_visitors,
            COUNT(*) FILTER (WHERE is_customer)::int AS customers
          FROM bucket_visitor_flags
          GROUP BY bucket_idx
        ),
        slot_sessions AS (
          SELECT DISTINCT
            b.bucket_idx,
            we.session_id
          FROM buckets b
          INNER JOIN windowed_events we
            ON we.occurred_at >= b.start_at AND we.occurred_at < b.end_at
          WHERE we.session_id IS NOT NULL
        ),
        bucket_sessions AS (
          SELECT
            ss.bucket_idx,
            COUNT(*)::int AS sessions,
            COUNT(*) FILTER (WHERE sr.bounced)::int AS bounces,
            COALESCE(SUM(sr.duration_ms), 0)::bigint AS duration_ms_sum
          FROM slot_sessions ss
          INNER JOIN session_rows sr ON sr.session_id = ss.session_id
          GROUP BY ss.bucket_idx
        ),
        bucket_events AS (
          SELECT
            b.bucket_idx,
            COUNT(*) FILTER (WHERE we.kind = 'pageview')::int AS pageviews,
            COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible)::int AS payments,
            COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible AND we.is_renewal)::int AS renewal_payments,
            COALESCE(SUM(we.resolved_minor) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible), 0)::bigint AS gross_minor,
            COALESCE(SUM(we.resolved_minor) FILTER (WHERE we.kind = 'refund'), 0)::bigint AS refunds_minor,
            COALESCE(SUM(we.resolved_minor) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible AND we.is_renewal), 0)::bigint AS renewal_minor,
            COALESCE(SUM(we.resolved_minor) FILTER (WHERE we.kind = 'refund' AND we.is_renewal), 0)::bigint AS renewal_refunds_minor
          FROM buckets b
          INNER JOIN windowed_events we
            ON we.occurred_at >= b.start_at AND we.occurred_at < b.end_at
          GROUP BY b.bucket_idx
        )
      SELECT
        b.bucket_idx,
        b.start_at,
        b.end_at,
        b.date_key,
        COALESCE(bv.visitors, 0) AS visitors,
        COALESCE(bv.new_visitors, 0) AS new_visitors,
        COALESCE(bv.returning_visitors, 0) AS returning_visitors,
        COALESCE(bv.unknown_visitors, 0) AS unknown_visitors,
        COALESCE(bv.customers, 0) AS customers,
        COALESCE(bs.sessions, 0) AS sessions,
        COALESCE(bs.bounces, 0) AS bounces,
        COALESCE(bs.duration_ms_sum, 0) AS duration_ms_sum,
        COALESCE(be.pageviews, 0) AS pageviews,
        COALESCE(be.payments, 0) AS payments,
        COALESCE(be.renewal_payments, 0) AS renewal_payments,
        COALESCE(be.gross_minor, 0) AS gross_minor,
        COALESCE(be.refunds_minor, 0) AS refunds_minor,
        COALESCE(be.renewal_minor, 0) AS renewal_minor,
        COALESCE(be.renewal_refunds_minor, 0) AS renewal_refunds_minor
      FROM buckets b
      LEFT JOIN bucket_visitors bv ON bv.bucket_idx = b.bucket_idx
      LEFT JOIN bucket_sessions bs ON bs.bucket_idx = b.bucket_idx
      LEFT JOIN bucket_events be ON be.bucket_idx = b.bucket_idx
      ORDER BY b.bucket_idx ASC
    `);

    const series: ReportSeriesPoint[] = extractQueryRows(seriesRes).map((row) => {
      const pointBase: ReportSummaryTotals = {
        ...emptySummaryTotals(query.currency),
        visitors: toNumber(row.visitors),
        newVisitors: toNumber(row.new_visitors),
        returningVisitors: toNumber(row.returning_visitors),
        unknownVisitors: toNumber(row.unknown_visitors),
        customers: toNumber(row.customers),
        sessions: toNumber(row.sessions),
        pageviews: toNumber(row.pageviews),
        bounces: toNumber(row.bounces),
        durationMsSum: toNumber(row.duration_ms_sum),
        payments: toNumber(row.payments),
        renewalPayments: toNumber(row.renewal_payments),
        grossMinor: toNumber(row.gross_minor),
        refundsMinor: toNumber(row.refunds_minor),
        renewalMinor: toNumber(row.renewal_minor),
        renewalRefundsMinor: toNumber(row.renewal_refunds_minor),
      };
      return {
        ...finalizeSummaryRates(pointBase, { includeRenewalRevenue, revenueMetric }),
        startAt: toNumber(row.start_at),
        endAtExclusive: toNumber(row.end_at),
        dateKey: String(row.date_key),
      };
    });

    const summaryRes = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        ${fxRatesCte},
        ${fxEventsCte},
        ${seriesSessionCte},
        win_visitor_flags AS (
          SELECT
            we.visitor_id,
            MIN(we.visit_ordinal) AS min_ord,
            BOOL_OR(we.kind = 'capture' AND we.conversion_eligible) AS is_customer
          FROM windowed_events we
          WHERE we.visitor_id IS NOT NULL
          GROUP BY we.visitor_id
        ),
        win_visitors AS (
          SELECT
            COUNT(*)::int AS visitors,
            COUNT(*) FILTER (WHERE min_ord = 1)::int AS new_visitors,
            COUNT(*) FILTER (WHERE min_ord > 1)::int AS returning_visitors,
            COUNT(*) FILTER (WHERE min_ord IS NULL)::int AS unknown_visitors,
            COUNT(*) FILTER (WHERE is_customer)::int AS customers
          FROM win_visitor_flags
        ),
        win_sessions AS (
          SELECT
            COUNT(*)::int AS sessions,
            COUNT(*) FILTER (WHERE bounced)::int AS bounces,
            COALESCE(SUM(duration_ms), 0)::bigint AS duration_ms_sum
          FROM session_rows
        ),
        win_events AS (
          SELECT
            COUNT(*) FILTER (WHERE kind = 'pageview')::int AS pageviews,
            COUNT(*) FILTER (WHERE kind = 'capture' AND conversion_eligible)::int AS payments,
            COUNT(*) FILTER (WHERE kind = 'capture' AND conversion_eligible AND is_renewal)::int AS renewal_payments,
            COALESCE(SUM(resolved_minor) FILTER (WHERE kind = 'capture' AND conversion_eligible), 0)::bigint AS gross_minor,
            COALESCE(SUM(resolved_minor) FILTER (WHERE kind = 'refund'), 0)::bigint AS refunds_minor,
            COALESCE(SUM(resolved_minor) FILTER (WHERE kind = 'capture' AND conversion_eligible AND is_renewal), 0)::bigint AS renewal_minor,
            COALESCE(SUM(resolved_minor) FILTER (WHERE kind = 'refund' AND is_renewal), 0)::bigint AS renewal_refunds_minor
          FROM windowed_events
        ),
        goal_stats AS (
          SELECT
            ${
              goalMatchSql
                ? sql`COUNT(DISTINCT we.visitor_id) FILTER (WHERE we.visitor_id IS NOT NULL AND ${goalMatchSql})::int`
                : sql`0::int`
            } AS goal_visitors,
            ${
              goalMatchSql
                ? sql`COUNT(*) FILTER (WHERE ${goalMatchSql})::int`
                : sql`0::int`
            } AS goal_completions
          FROM windowed_events we
        )
      SELECT
        wv.*,
        ws.*,
        wev.*,
        gs.goal_visitors,
        gs.goal_completions
      FROM win_visitors wv, win_sessions ws, win_events wev, goal_stats gs
    `);

    const sumRow = extractQueryRows(summaryRes)[0] ?? {};
    const summary = finalizeSummaryRates(
      {
        ...emptySummaryTotals(query.currency),
        visitors: toNumber(sumRow.visitors),
        newVisitors: toNumber(sumRow.new_visitors),
        returningVisitors: toNumber(sumRow.returning_visitors),
        unknownVisitors: toNumber(sumRow.unknown_visitors),
        customers: toNumber(sumRow.customers),
        sessions: toNumber(sumRow.sessions),
        pageviews: toNumber(sumRow.pageviews),
        bounces: toNumber(sumRow.bounces),
        durationMsSum: toNumber(sumRow.duration_ms_sum),
        payments: toNumber(sumRow.payments),
        renewalPayments: toNumber(sumRow.renewal_payments),
        grossMinor: toNumber(sumRow.gross_minor),
        refundsMinor: toNumber(sumRow.refunds_minor),
        renewalMinor: toNumber(sumRow.renewal_minor),
        renewalRefundsMinor: toNumber(sumRow.renewal_refunds_minor),
        ...(hasGoalFilter
          ? {
              goalVisitors: toNumber(sumRow.goal_visitors),
              goalCompletions: toNumber(sumRow.goal_completions),
            }
          : {}),
      },
      { includeRenewalRevenue, revenueMetric },
    );

    const fxBucketRes = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        ${fxRatesCte},
        ${fxEventsCte}
      SELECT
        tx_date_key AS date_key,
        UPPER(src_currency) AS currency,
        COALESCE(SUM(src_amount_minor) FILTER (WHERE kind = 'capture' AND conversion_eligible), 0)::bigint AS gross_minor,
        COALESCE(SUM(src_amount_minor) FILTER (WHERE kind = 'refund'), 0)::bigint AS refunds_minor,
        COALESCE(SUM(src_amount_minor) FILTER (WHERE kind = 'capture' AND conversion_eligible AND is_renewal), 0)::bigint AS renewal_minor,
        COALESCE(SUM(src_amount_minor) FILTER (WHERE kind = 'refund' AND is_renewal), 0)::bigint AS renewal_refunds_minor
      FROM windowed_events
      WHERE is_unmapped_fx = true
      GROUP BY tx_date_key, UPPER(src_currency)
      ORDER BY tx_date_key ASC, UPPER(src_currency) ASC
    `);

    const currencyBuckets: CurrencyDayBucket[] = [];
    const unmappedCurrencyDays: UnmappedCurrencyDay[] = [];
    for (const r of extractQueryRows(fxBucketRes)) {
      const currency = String(r.currency);
      const dateKey = String(r.date_key);
      currencyBuckets.push({
        bucketKey: `${currency}:${dateKey}`,
        dateKey,
        currency,
        grossMinor: toNumber(r.gross_minor),
        refundsMinor: toNumber(r.refunds_minor),
        renewalMinor: toNumber(r.renewal_minor),
        renewalRefundsMinor: toNumber(r.renewal_refunds_minor),
      });
      unmappedCurrencyDays.push({ currency, dateKey });
    }

    const requestedDimensions =
      query.fields && query.fields.length > 0
        ? query.fields.filter((f) => (DEFAULT_BREAKDOWN_DIMENSIONS as readonly string[]).includes(f))
        : [...DEFAULT_BREAKDOWN_DIMENSIONS];

    const breakdowns: Record<string, BreakdownItem[]> = {};
    const breakdownSessionAggs: Record<
      string,
      Map<string, { sessions: number; bounces: number; durationMsSum: number }>
    > = {};
    const breakdownVisitorSets: Record<
      string,
      Map<string, { visitors: Set<string>; customers: Set<string> }>
    > = {};
    if (requestedDimensions.length > 0) {
      const dimSelects: SQL[] = [];
      for (const dim of requestedDimensions) {
        if (dim === "goal") {
          dimSelects.push(sql`
            SELECT
              'goal'::text AS dim_name,
              (CASE WHEN kind = 'capture' AND conversion_eligible THEN '@payment' ELSE name END) AS dim_val,
              visitor_id,
              session_id,
              kind,
              name,
              metadata_json,
              is_renewal,
              conversion_eligible,
              resolved_minor
            FROM windowed_events
            WHERE (kind = 'goal' AND name IS NOT NULL)
               OR (kind = 'capture' AND conversion_eligible)
          `);
        } else if (dim === "exitLink") {
          dimSelects.push(sql`
            SELECT
              'exitLink'::text AS dim_name,
              ((metadata_json->>'protocol') || '://' || (metadata_json->>'destination')) AS dim_val,
              visitor_id,
              session_id,
              kind,
              name,
              metadata_json,
              is_renewal,
              conversion_eligible,
              resolved_minor
            FROM windowed_events
            WHERE kind = 'outbound'
              AND (metadata_json->>'protocol') IS NOT NULL
              AND (metadata_json->>'destination') IS NOT NULL
          `);
        } else {
          const valExpr =
            dim === "channel"
              ? sql`channel`
              : dim === "referrer"
                ? sql`referrer`
                : dim === "page"
                  ? sql`CASE WHEN kind = 'pageview' THEN path ELSE NULL END`
                  : dim === "entryPage"
                    ? sql`entry_path`
                    : dim === "hostname"
                      ? sql`hostname`
                      : dim === "country"
                        ? sql`dimensions_json->>'country'`
                        : dim === "region"
                          ? sql`dimensions_json->>'region'`
                          : dim === "city"
                            ? sql`dimensions_json->>'city'`
                            : dim === "browser"
                              ? sql`dimensions_json->>'browser'`
                              : dim === "device"
                                ? sql`dimensions_json->>'device'`
                                : dim === "os"
                                  ? sql`dimensions_json->>'os'`
                                  : dim === "campaign"
                                    ? sql`attribution_json->>'utm_campaign'`
                                    : sql`attribution_json->>${sql.raw(`'${dim}'`)}`;
          dimSelects.push(sql`
            SELECT
              ${dim}::text AS dim_name,
              ${valExpr} AS dim_val,
              visitor_id,
              session_id,
              kind,
              name,
              metadata_json,
              is_renewal,
              conversion_eligible,
              resolved_minor
            FROM windowed_events
            WHERE ${valExpr} IS NOT NULL
          `);
        }
      }

      const renewalGuard = includeRenewalRevenue ? sql`` : sql`AND NOT de.is_renewal`;
      const dimGoalMatchSql = hasGoalFilter
        ? buildGoalFilterConditionSql("de", query.filters)
        : null;
      const bdRes = await this.db.execute(sql`
        WITH
          ${effectiveCte},
          ${cohortCte},
          ${fxRatesCte},
          ${fxEventsCte},
          ${seriesSessionCte},
          dim_events AS (
            ${sql.join(dimSelects, sql` UNION ALL `)}
          ),
          dim_agg AS (
            SELECT
              de.dim_name,
              de.dim_val,
              COUNT(DISTINCT de.visitor_id)::int AS visitors,
              COUNT(DISTINCT de.session_id)::int AS sessions,
              COUNT(*) FILTER (WHERE de.kind = 'pageview')::int AS pageviews,
              COUNT(*)::int AS events,
              COUNT(*) FILTER (WHERE de.kind = 'capture' AND de.conversion_eligible)::int AS payments,
              COUNT(DISTINCT de.visitor_id) FILTER (WHERE de.kind = 'capture' AND de.conversion_eligible)::int AS customers,
              ${
                dimGoalMatchSql
                  ? sql`COUNT(DISTINCT de.visitor_id) FILTER (WHERE de.visitor_id IS NOT NULL AND ${dimGoalMatchSql})::int`
                  : sql`0::int`
              } AS goal_visitors,
              ${
                dimGoalMatchSql
                  ? sql`COUNT(*) FILTER (WHERE ${dimGoalMatchSql})::int`
                  : sql`0::int`
              } AS goal_completions,
              COALESCE(SUM(de.resolved_minor) FILTER (WHERE de.kind = 'capture' AND de.conversion_eligible ${renewalGuard}), 0)::bigint AS gross_minor,
              COALESCE(SUM(de.resolved_minor) FILTER (WHERE de.kind = 'refund' ${renewalGuard}), 0)::bigint AS refunds_minor
            FROM dim_events de
            GROUP BY de.dim_name, de.dim_val
          ),
          dim_sessions AS (
            SELECT DISTINCT dim_name, dim_val, session_id
            FROM dim_events
            WHERE session_id IS NOT NULL
          ),
          dim_session_stats AS (
            SELECT
              ds.dim_name,
              ds.dim_val,
              COUNT(*)::int AS sess_count,
              COUNT(*) FILTER (WHERE sr.bounced)::int AS bounces,
              COALESCE(SUM(sr.duration_ms), 0)::bigint AS duration_ms_sum
            FROM dim_sessions ds
            INNER JOIN session_rows sr ON sr.session_id = ds.session_id
            GROUP BY ds.dim_name, ds.dim_val
          )
        SELECT
          da.*,
          COALESCE(dss.sess_count, 0)::int AS sess_count,
          COALESCE(dss.bounces, 0)::int AS bounces,
          COALESCE(dss.duration_ms_sum, 0)::bigint AS duration_ms_sum
        FROM dim_agg da
        LEFT JOIN dim_session_stats dss
          ON dss.dim_name = da.dim_name AND dss.dim_val = da.dim_val
        ORDER BY da.dim_name ASC, da.visitors DESC, da.events DESC, da.dim_val ASC
      `);

      const pageGoalMap = new Map<string, { goalVisitors: number; goalCompletions: number }>();
      if (hasGoalFilter && goalMatchSql && requestedDimensions.includes("page")) {
        const pgRes = await this.db.execute(sql`
          WITH
            ${effectiveCte},
            ${cohortCte},
            ${fxRatesCte},
            ${fxEventsCte}
          SELECT
            we.path AS dim_val,
            COUNT(DISTINCT we.visitor_id) FILTER (WHERE we.visitor_id IS NOT NULL)::int AS goal_visitors,
            COUNT(*)::int AS goal_completions
          FROM windowed_events we
          WHERE we.path IS NOT NULL AND ${goalMatchSql}
          GROUP BY we.path
        `);
        for (const r of extractQueryRows(pgRes)) {
          pageGoalMap.set(String(r.dim_val), {
            goalVisitors: toNumber(r.goal_visitors),
            goalCompletions: toNumber(r.goal_completions),
          });
        }
      }

      for (const dim of requestedDimensions) {
        breakdowns[dim] = [];
        breakdownSessionAggs[dim] = new Map();
      }
      for (const row of extractQueryRows(bdRes)) {
        const dim = String(row.dim_name);
        const val = String(row.dim_val);
        const visitors = toNumber(row.visitors);
        const customers = toNumber(row.customers);
        const events = toNumber(row.events);
        const grossMinor = toNumber(row.gross_minor);
        const refundsMinor = toNumber(row.refunds_minor);
        const rev = revenueMetric === "gross" ? grossMinor : grossMinor - refundsMinor;
        const sessCount = toNumber(row.sess_count);
        const bounces = toNumber(row.bounces);
        const durationMsSum = toNumber(row.duration_ms_sum);
        const goalFields = hasGoalFilter
          ? dim === "page"
            ? {
                goalVisitors: pageGoalMap.get(val)?.goalVisitors ?? 0,
                goalCompletions: pageGoalMap.get(val)?.goalCompletions ?? 0,
              }
            : {
                goalVisitors: toNumber(row.goal_visitors),
                goalCompletions: toNumber(row.goal_completions),
              }
          : dim === "goal"
            ? { goalVisitors: visitors, goalCompletions: events }
            : {};
        breakdownSessionAggs[dim]?.set(val, { sessions: sessCount, bounces, durationMsSum });
        breakdowns[dim]?.push({
          value: val,
          visitors,
          sessions: toNumber(row.sessions),
          pageviews: toNumber(row.pageviews),
          events,
          payments: toNumber(row.payments),
          customers,
          revenueMinor: rev,
          bounceRatePercent:
            sessCount > 0 ? Number(((bounces / sessCount) * 100).toFixed(2)) : null,
          avgSessionDurationMs: sessCount > 0 ? Math.round(durationMsSum / sessCount) : null,
          conversionRatePercent:
            visitors > 0 ? Number(((customers / visitors) * 100).toFixed(2)) : null,
          ...goalFields,
        });
      }

      if (query.collectBreakdownVisitorSets) {
        const bvRes = await this.db.execute(sql`
          WITH
            ${effectiveCte},
            ${cohortCte},
            ${fxRatesCte},
            ${fxEventsCte},
            dim_events AS (
              ${sql.join(dimSelects, sql` UNION ALL `)}
            )
          SELECT
            dim_name,
            dim_val,
            visitor_id,
            BOOL_OR(kind = 'capture' AND conversion_eligible) AS is_customer
          FROM dim_events
          WHERE visitor_id IS NOT NULL
          GROUP BY dim_name, dim_val, visitor_id
        `);
        for (const row of extractQueryRows(bvRes)) {
          const dim = String(row.dim_name);
          const val = String(row.dim_val);
          const vid = String(row.visitor_id);
          if (!breakdownVisitorSets[dim]) breakdownVisitorSets[dim] = new Map();
          let setEntry = breakdownVisitorSets[dim].get(val);
          if (!setEntry) {
            setEntry = { visitors: new Set<string>(), customers: new Set<string>() };
            breakdownVisitorSets[dim].set(val, setEntry);
          }
          setEntry.visitors.add(vid);
          if (row.is_customer) setEntry.customers.add(vid);
        }
      }
    }

    const visitorFlagRes = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        ${fxRatesCte},
        ${fxEventsCte}
      SELECT
        visitor_id,
        MIN(visit_ordinal) AS min_ord,
        BOOL_OR(kind = 'capture' AND conversion_eligible) AS is_customer
      FROM windowed_events
      WHERE visitor_id IS NOT NULL
      GROUP BY visitor_id
    `);

    const visitorHashes = {
      all: new Set<string>(),
      customer: new Set<string>(),
      newVisitor: new Set<string>(),
      returningVisitor: new Set<string>(),
    };
    for (const r of extractQueryRows(visitorFlagRes)) {
      const vid = String(r.visitor_id);
      const digest = await visitorAudienceDigestHex(query.websiteId, vid);
      visitorHashes.all.add(digest);
      if (r.is_customer) visitorHashes.customer.add(digest);
      const minOrd = toNullableNumber(r.min_ord);
      if (minOrd === 1) visitorHashes.newVisitor.add(digest);
      else if (minOrd !== null && minOrd > 1) visitorHashes.returningVisitor.add(digest);
    }

    return {
      summary,
      series,
      breakdowns,
      breakdownSessionAggs,
      ...(query.collectBreakdownVisitorSets ? { breakdownVisitorSets } : {}),
      currencyBuckets,
      unmappedCurrencyDays,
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
    const dateKeys = dateKeysBetween(startAt, endAtExclusive, timezone);
    const overlapRows = await this.db
      .select()
      .from(this.schema.dailyRollups)
      .where(
        and(
          eq(this.schema.dailyRollups.websiteId, website.websiteId),
          sql`${this.schema.dailyRollups.endAtExclusive} > ${startAt}`,
          sql`${this.schema.dailyRollups.startAt} < ${endAtExclusive}`,
        ),
      );

    const byId = new Map<string, DailyRollupRecord>();
    for (const row of overlapRows) {
      byId.set(row.id, this.mapDailyRollupRow(row));
    }

    if (timezone !== website.timezone && dateKeys.length > 0) {
      const dateAligned = await this.db
        .select()
        .from(this.schema.dailyRollups)
        .where(
          and(
            eq(this.schema.dailyRollups.websiteId, website.websiteId),
            inArray(this.schema.dailyRollups.dateKey, dateKeys),
          ),
        );
      for (const row of dateAligned) {
        if (row.importRunId !== null) {
          byId.set(row.id, this.mapDailyRollupRow(row));
        }
      }
    }

    const nativeSiteDays: DailyRollupRecord[] = [];
    const archivePeriods: DailyRollupRecord[] = [];
    const archiveBreakdowns: DailyRollupRecord[] = [];
    const audienceHashes: DailyRollupRecord[] = [];
    const dirtyDateKeys = new Set<string>();

    for (const r of byId.values()) {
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

  private async executeReportWindow(query: ReportWindowQuery): Promise<Omit<ReportWindowResult, "comparison">> {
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
      const live = await this.evaluateWindowSql(query);
      return {
        summary: live.summary,
        series: live.series,
        breakdowns: live.breakdowns,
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
    const hasRollupData =
      cleanNativeDays.length > 0 ||
      rollups.archivePeriods.length > 0;
    if (!hasRollupData) {
      const live = await this.evaluateWindowSql(query);
      if (rollups.archiveBreakdowns.length > 0) {
        const unmappedMap = new Map<string, UnmappedCurrencyDay>(
          live.unmappedCurrencyDays.map((u) => [`${u.currency}:${u.dateKey}`, u]),
        );
        const merger = createBreakdownMerger({
          fields: query.fields,
          currency: query.currency,
          fxRatesByCurrencyDay: query.fxRatesByCurrencyDay,
          includeRenewalRevenue,
          revenueMetric,
          unmappedMap,
        });
        merger.addArchiveBreakdowns(rollups.archiveBreakdowns);
        merger.mergeLiveBreakdowns(
          live.breakdowns,
          live.breakdownSessionAggs,
          live.breakdownVisitorSets,
        );
        const combinedUnmapped = [...unmappedMap.values()];
        return {
          summary: live.summary,
          series: live.series,
          breakdowns: merger.finalize(),
          coverage: { complete: true, visitorDedup: "exact" },
          ...(live.currencyBuckets.length ? { currencyBuckets: live.currencyBuckets } : {}),
          ...(combinedUnmapped.length ? { unmappedCurrencyDays: combinedUnmapped } : {}),
        };
      }
      return {
        summary: live.summary,
        series: live.series,
        breakdowns: live.breakdowns,
        coverage: { complete: true, visitorDedup: "exact" },
        ...(live.currencyBuckets.length ? { currencyBuckets: live.currencyBuckets } : {}),
        ...(live.unmappedCurrencyDays.length ? { unmappedCurrencyDays: live.unmappedCurrencyDays } : {}),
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
      endAtExclusive: idx + 1 < calendar.slots.length ? calendar.slots[idx + 1] : query.endAtExclusive,
      dateKey: formatDateInZone(slotStart, query.timezone),
    }));

    const hashSets = {
      all: new Set<string>(),
      customer: new Set<string>(),
      newVisitor: new Set<string>(),
      returningVisitor: new Set<string>(),
    };

    const allCurrencyBuckets: CurrencyDayBucket[] = [];
    const unmappedMap = new Map<string, UnmappedCurrencyDay>();

    const usedRollupDate = new Set<string>();
    const appliedPeriodRows: DailyRollupRecord[] = [];
    const rollupTotals = emptySummaryTotals(query.currency);
    let archiveFallbackCustomers = 0;
    let maxRollupVisitors = 0;
    let sumRollupVisitors = 0;

    const applyRollupRow = (r: DailyRollupRecord) => {
      if (usedRollupDate.has(`${r.dateKey}:${r.dimensionKey}:${r.dimensionValue}`)) return;
      usedRollupDate.add(`${r.dateKey}:${r.dimensionKey}:${r.dimensionValue}`);
      appliedPeriodRows.push(r);
      const conv = convertRollupMetricsCurrency(r, query.currency, query.fxRatesByCurrencyDay);
      if (conv.unmapped) {
        unmappedMap.set(`${conv.unmapped.currency}:${conv.unmapped.dateKey}`, conv.unmapped);
      }
      if (conv.currencyBucket) {
        allCurrencyBuckets.push(conv.currencyBucket);
      }
      const m = conv.metrics;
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

    for (const r of cleanNativeDays) applyRollupRow(r);
    for (const r of rollups.archivePeriods) {
      if (!cleanNativeDays.some((n) => n.dateKey === r.dateKey)) {
        applyRollupRow(r);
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
    const uncoveredRanges: Array<{ startAt: number; endAtExclusive: number }> = [];
    let cursorMs = query.startAt;
    for (const span of sortedSpans) {
      const clampedStart = Math.max(query.startAt, span.startAt);
      const clampedEnd = Math.min(query.endAtExclusive, span.endAtExclusive);
      if (clampedEnd <= clampedStart) continue;
      if (clampedStart > cursorMs) {
        uncoveredRanges.push({ startAt: cursorMs, endAtExclusive: clampedStart });
      }
      cursorMs = Math.max(cursorMs, clampedEnd);
    }
    if (cursorMs < query.endAtExclusive) {
      uncoveredRanges.push({ startAt: cursorMs, endAtExclusive: query.endAtExclusive });
    }

    const breakdownMerger = createBreakdownMerger({
      fields: query.fields,
      currency: query.currency,
      fxRatesByCurrencyDay: query.fxRatesByCurrencyDay,
      includeRenewalRevenue,
      revenueMetric,
      unmappedMap,
    });
    breakdownMerger.addArchiveBreakdowns(rollups.archiveBreakdowns);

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
    const activeBreakdownSpans =
      (requestedBreakdownDims.length > 0 ? cleanSiteDaySpans.length : 0) + uncoveredRanges.length;
    const dedupLiveBreakdowns = activeBreakdownSpans > 1;

    let liveUncoveredVisitors = 0;
    let liveUncoveredCustomers = 0;
    const liveNewSet = new Set<string>();
    const liveReturningSet = new Set<string>();

    for (const sub of uncoveredRanges) {
      const live = await this.evaluateWindowSql({
        ...query,
        startAt: sub.startAt,
        endAtExclusive: sub.endAtExclusive,
        collectBreakdownVisitorSets: dedupLiveBreakdowns,
      });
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

      liveUncoveredVisitors += live.summary.visitors;
      liveUncoveredCustomers += live.summary.customers;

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

      breakdownMerger.mergeLiveBreakdowns(
        live.breakdowns,
        live.breakdownSessionAggs,
        live.breakdownVisitorSets,
      );
      allCurrencyBuckets.push(...live.currencyBuckets);
      for (const u of live.unmappedCurrencyDays) {
        unmappedMap.set(`${u.currency}:${u.dateKey}`, u);
      }
    }

    if (requestedBreakdownDims.length > 0 && cleanSiteDaySpans.length > 0) {
      for (const sub of cleanSiteDaySpans) {
        const nativeLive = await this.evaluateWindowSql({
          ...query,
          startAt: sub.startAt,
          endAtExclusive: sub.endAtExclusive,
          fields: requestedBreakdownDims,
          collectBreakdownVisitorSets: dedupLiveBreakdowns,
        });
        breakdownMerger.mergeLiveBreakdowns(
          nativeLive.breakdowns,
          nativeLive.breakdownSessionAggs,
          nativeLive.breakdownVisitorSets,
        );
      }
    }

    const totalRollupsCount = appliedPeriodRows.length;
    const exactHashesAvailable = totalRollupsCount === 0 || hasAllHashes;
    rollupTotals.visitors = exactHashesAvailable
      ? hashSets.all.size
      : maxRollupVisitors + liveUncoveredVisitors;
    rollupTotals.customers = hasCustomerHashes
      ? hashSets.customer.size
      : archiveFallbackCustomers + liveUncoveredCustomers;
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

    const finalizedSeries = series.map((pt) => ({
      ...finalizeSummaryRates(pt, { includeRenewalRevenue, revenueMetric }),
      startAt: pt.startAt,
      endAtExclusive: pt.endAtExclusive,
      dateKey: pt.dateKey,
    }));

    const breakdownsOut = breakdownMerger.finalize();

    const allUnmappedDays = [...unmappedMap.values()];

    const summary = finalizeSummaryRates(rollupTotals, { includeRenewalRevenue, revenueMetric });
    const coverage: ReportWindowResult["coverage"] = exactHashesAvailable
      ? { complete: true, visitorDedup: "exact" }
      : {
          complete: false,
          visitorDedup: "approximate",
          visitorRange: [
            Math.max(maxRollupVisitors, liveUncoveredVisitors),
            sumRollupVisitors + liveUncoveredVisitors,
          ],
        };

    return {
      summary,
      series: finalizedSeries,
      breakdowns: breakdownsOut,
      coverage,
      ...(allCurrencyBuckets.length ? { currencyBuckets: allCurrencyBuckets } : {}),
      ...(allUnmappedDays.length ? { unmappedCurrencyDays: allUnmappedDays } : {}),
    };
  }

  async queryReportWindow(query: ReportWindowQuery): Promise<ReportWindowResult> {
    const compCalendar = reportCalendar(
      { interval: query.interval ?? "day", timezone: query.timezone },
      query.startAt,
      query.endAtExclusive,
    );
    const [primary, goalSeries, firstObservedAt] = await Promise.all([
      this.executeReportWindow(query),
      this.queryGoalSeriesForWindow(query, compCalendar.slots),
      this.resolveFirstObservedAt(query.websiteId, query.asOf),
    ]);
    const baseResult: ReportWindowResult = {
      ...primary,
      goalSeries,
      firstObservedAt,
    };
    if (!query.comparison) {
      return baseResult;
    }
    const comp = await this.executeReportWindow({
      ...query,
      startAt: query.comparison.startAt,
      endAtExclusive: query.comparison.endAtExclusive,
      comparison: undefined,
    });
    const combinedUnmapped = [
      ...(baseResult.unmappedCurrencyDays ?? []),
      ...(comp.unmappedCurrencyDays ?? []),
    ];
    const dedupUnmapped = [...new Map(combinedUnmapped.map((u) => [`${u.currency}:${u.dateKey}`, u])).values()];
    return {
      ...baseResult,
      comparison: { summary: comp.summary, series: comp.series },
      ...(dedupUnmapped.length ? { unmappedCurrencyDays: dedupUnmapped } : {}),
    };
  }

  async queryFunnel(query: FunnelWindowQuery): Promise<FunnelWindowResult> {
    if (query.steps.length === 0) {
      return { ...(query.funnelId ? { funnelId: query.funnelId } : {}), steps: [] };
    }
    for (const step of query.steps) {
      if (step.kind === "pageview" && step.urlMatchType === "regex" && !isSafeFunnelRegex(step.value)) {
        return { ...(query.funnelId ? { funnelId: query.funnelId } : {}), steps: [] };
      }
    }

    const eventsTable = this.tableName("events");
    const ecTable = this.tableName("event_contexts");
    const hasCohortFilters = (query.filters ?? []).length > 0;
    const effectiveCte = buildEffectiveEventsCtes(eventsTable, ecTable, query.websiteId, query.asOf, {
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
    });
    const cohortCte = buildCohortFilterCte(query.filters, query.startAt, query.endAtExclusive);
    const fxRatesCte = buildFxRatesCte(query.currency, query.fxRatesByCurrencyDay);
    const fxEventsCte = buildFxEventsCte(
      query.startAt,
      query.endAtExclusive,
      query.timezone,
      query.currency,
      hasCohortFilters,
    );

    const stepMatchCols = query.steps.map(
      (step, idx) => sql`${buildFunnelStepSql("we", step)} AS step_${sql.raw(String(idx))}_match`,
    );

    const stepCtes: SQL[] = [];
    for (let i = 0; i < query.steps.length; i++) {
      const step = query.steps[i];
      const isNegativeGoal = step.kind === "goal" && step.goalCompletionType === "not_completed";
      const matchCol = sql.raw(`step_${i}_match`);

      if (i === 0) {
        if (isNegativeGoal) {
          stepCtes.push(sql`
            step_0 AS (
              SELECT
                ne.visitor_id,
                0::bigint AS cursor_rn,
                (ARRAY_AGG(ne.country ORDER BY ne.rn ASC))[1] AS origin_country,
                (ARRAY_AGG(ne.referrer ORDER BY ne.rn ASC))[1] AS origin_referrer
              FROM numbered_events ne
              GROUP BY ne.visitor_id
              HAVING BOOL_AND(NOT ne.${matchCol})
            )
          `);
        } else {
          stepCtes.push(sql`
            step_0 AS (
              SELECT DISTINCT ON (ne.visitor_id)
                ne.visitor_id,
                ne.rn AS cursor_rn,
                ne.country AS origin_country,
                ne.referrer AS origin_referrer
              FROM numbered_events ne
              WHERE ne.${matchCol} = true
              ORDER BY ne.visitor_id, ne.rn ASC
            )
          `);
        }
      } else {
        const prevCte = sql.raw(`step_${i - 1}`);
        if (isNegativeGoal) {
          stepCtes.push(sql`
            ${sql.raw(`step_${i}`)} AS (
              SELECT
                prev.visitor_id,
                prev.cursor_rn,
                prev.origin_country,
                prev.origin_referrer
              FROM ${prevCte} prev
              WHERE NOT EXISTS (
                SELECT 1 FROM numbered_events ne
                WHERE ne.visitor_id = prev.visitor_id
                  AND ne.rn > prev.cursor_rn
                  AND ne.${matchCol} = true
              )
            )
          `);
        } else {
          stepCtes.push(sql`
            ${sql.raw(`step_${i}`)} AS (
              SELECT DISTINCT ON (ne.visitor_id)
                ne.visitor_id,
                ne.rn AS cursor_rn,
                prev.origin_country,
                prev.origin_referrer
              FROM ${prevCte} prev
              INNER JOIN numbered_events ne
                ON ne.visitor_id = prev.visitor_id
                AND ne.rn > prev.cursor_rn
                AND ne.${matchCol} = true
              ORDER BY ne.visitor_id, ne.rn ASC
            )
          `);
        }
      }
    }

    const reachedUnions = query.steps.map(
      (_, idx) => sql`
        SELECT
          ${idx}::int AS step_idx,
          visitor_id,
          origin_country,
          origin_referrer
        FROM ${sql.raw(`step_${idx}`)}
      `,
    );

    const revenueAsOfGuard =
      query.asOf !== undefined
        ? sql`AND COALESCE(we.eligibility_received_at, we.received_at) <= ${query.asOf}`
        : sql``;
    const rowsRes = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        ${fxRatesCte},
        ${fxEventsCte},
        numbered_events AS (
          SELECT
            we.visitor_id,
            we.occurred_at,
            we.received_at,
            we.event_key,
            we.dimensions_json->>'country' AS country,
            NULLIF(REGEXP_REPLACE(LOWER(COALESCE(we.referrer, '')), ${"^https?://(?:www\\.)?([^/:?#]+).*$"}, ${"\\1"}), '') AS referrer,
            ROW_NUMBER() OVER (
              PARTITION BY we.visitor_id
              ORDER BY we.occurred_at ASC, we.received_at ASC, we.event_key ASC
            ) AS rn,
            ${sql.join(stepMatchCols, sql`, `)}
          FROM windowed_events we
          WHERE we.visitor_id IS NOT NULL
        ),
        visitor_revenue AS (
          SELECT
            we.visitor_id,
            (
              COALESCE(SUM(we.resolved_minor) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible ${revenueAsOfGuard}), 0)
              - COALESCE(SUM(we.resolved_minor) FILTER (WHERE we.kind = 'refund'), 0)
            )::bigint AS net_minor
          FROM windowed_events we
          WHERE we.visitor_id IS NOT NULL
          GROUP BY we.visitor_id
        ),
        ${sql.join(stepCtes, sql`, `)},
        reached AS (
          ${sql.join(reachedUnions, sql` UNION ALL `)}
        )
      SELECT
        r.step_idx,
        r.visitor_id,
        r.origin_country,
        r.origin_referrer,
        COALESCE(vr.net_minor, 0)::bigint AS net_minor
      FROM reached r
      LEFT JOIN visitor_revenue vr ON vr.visitor_id = r.visitor_id
      ORDER BY r.step_idx ASC, r.visitor_id ASC
    `);

    const fxBucketRes = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        ${fxRatesCte},
        ${fxEventsCte}
      SELECT
        tx_date_key AS date_key,
        UPPER(src_currency) AS currency,
        COALESCE(SUM(src_amount_minor) FILTER (WHERE kind = 'capture' AND conversion_eligible), 0)::bigint AS gross_minor,
        COALESCE(SUM(src_amount_minor) FILTER (WHERE kind = 'refund'), 0)::bigint AS refunds_minor,
        COALESCE(SUM(src_amount_minor) FILTER (WHERE kind = 'capture' AND conversion_eligible AND is_renewal), 0)::bigint AS renewal_minor,
        COALESCE(SUM(src_amount_minor) FILTER (WHERE kind = 'refund' AND is_renewal), 0)::bigint AS renewal_refunds_minor
      FROM windowed_events
      WHERE is_unmapped_fx = true
      GROUP BY tx_date_key, UPPER(src_currency)
      ORDER BY tx_date_key ASC, UPPER(src_currency) ASC
    `);

    const byStep = query.steps.map(() => [] as Array<{
      visitorId: string;
      country: string | null;
      referrer: string | null;
      netMinor: number;
    }>);

    for (const r of extractQueryRows(rowsRes)) {
      const idx = toNumber(r.step_idx);
      if (byStep[idx]) {
        byStep[idx].push({
          visitorId: String(r.visitor_id),
          country: r.origin_country ? String(r.origin_country) : null,
          referrer: r.origin_referrer ? String(r.origin_referrer) : null,
          netMinor: toNumber(r.net_minor),
        });
      }
    }

    const bestOrigin = (totals: Map<string, number>): string | null => {
      let best: string | null = null;
      let bestVal = 0;
      for (const [k, v] of totals) {
        if (v <= 0) continue;
        if (best === null || v > bestVal || (v === bestVal && k.localeCompare(best) < 0)) {
          best = k;
          bestVal = v;
        }
      }
      return best;
    };

    const firstCount = byStep[0]?.length ?? 0;
    const stepResults: FunnelStepResult[] = query.steps.map((step, index) => {
      const list = byStep[index];
      const visitors = list.length;
      const prevVisitors = index > 0 ? byStep[index - 1].length : visitors;
      const dropoff = index > 0 ? Math.max(0, prevVisitors - visitors) : 0;
      const dropoffPercent =
        index > 0 && prevVisitors > 0 ? Number(((dropoff / prevVisitors) * 100).toFixed(2)) : 0;
      const ratePercent = firstCount > 0 ? Number(((visitors / firstCount) * 100).toFixed(2)) : null;

      let revenueMinor = 0;
      const countryTotals = new Map<string, number>();
      const refTotals = new Map<string, number>();
      let completeCountry = true;
      let completeRef = true;

      for (const entry of list) {
        if (entry.netMinor === 0) continue;
        revenueMinor += entry.netMinor;
        if (entry.country) {
          countryTotals.set(entry.country, (countryTotals.get(entry.country) ?? 0) + entry.netMinor);
        } else {
          completeCountry = false;
        }
        if (entry.referrer) {
          refTotals.set(entry.referrer, (refTotals.get(entry.referrer) ?? 0) + entry.netMinor);
        } else {
          completeRef = false;
        }
      }

      return {
        ...(step.id ? { id: step.id } : {}),
        name: step.name,
        kind: step.kind,
        visitors,
        ratePercent,
        dropoff,
        dropoffPercent,
        revenueMinor,
        bestCountry: completeCountry ? bestOrigin(countryTotals) : null,
        bestReferrer: completeRef ? bestOrigin(refTotals) : null,
      };
    });

    const currencyBuckets: CurrencyDayBucket[] = [];
    const unmappedCurrencyDays: UnmappedCurrencyDay[] = [];
    for (const r of extractQueryRows(fxBucketRes)) {
      const currency = String(r.currency);
      const dateKey = String(r.date_key);
      currencyBuckets.push({
        bucketKey: `${currency}:${dateKey}`,
        dateKey,
        currency,
        grossMinor: toNumber(r.gross_minor),
        refundsMinor: toNumber(r.refunds_minor),
        renewalMinor: toNumber(r.renewal_minor),
        renewalRefundsMinor: toNumber(r.renewal_refunds_minor),
      });
      unmappedCurrencyDays.push({ currency, dateKey });
    }

    return {
      ...(query.funnelId ? { funnelId: query.funnelId } : {}),
      steps: stepResults,
      ...(currencyBuckets.length ? { currencyBuckets } : {}),
      ...(unmappedCurrencyDays.length ? { unmappedCurrencyDays } : {}),
    };
  }

  async queryGoalProperties(query: GoalPropertiesQuery): Promise<GoalPropertiesWindowResult> {
    const eventsTable = this.tableName("events");
    const ecTable = this.tableName("event_contexts");
    const effectiveCte = buildEffectiveEventsCtes(eventsTable, ecTable, query.websiteId, query.asOf, {
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
    });
    const cohortCte = buildCohortFilterCte(query.filters, query.startAt, query.endAtExclusive);
    const hasFilters = (query.filters ?? []).length > 0;
    const cohortJoin = hasFilters
      ? sql`INNER JOIN cohort_visitors cv ON cv.visitor_id = ev.visitor_id`
      : sql``;

    const goalMatch =
      query.eventName === "@payment" || query.eventName === "payment"
        ? sql`ev.kind = 'capture' AND ev.conversion_eligible = true`
        : sql`ev.kind = 'goal' AND ev.name = ${query.eventName}`;

    const limit = Math.max(1, Math.min(query.limit, 1000));
    const offset = Math.max(0, query.offset);

    if (query.propertyName) {
      const propName = query.propertyName;
      const res = await this.db.execute(sql`
        WITH
          ${effectiveCte},
          ${cohortCte}
        SELECT
          ev.metadata_json->>${propName} AS prop_key,
          COUNT(*)::int AS completions,
          COUNT(DISTINCT ev.visitor_id)::int AS visitors,
          COUNT(*) OVER()::int AS total_count
        FROM effective_events ev
        ${cohortJoin}
        WHERE ${goalMatch}
          AND ${buildWindowCondition("ev", query.startAt, query.endAtExclusive)}
          AND ev.metadata_json IS NOT NULL
          AND ev.metadata_json ? ${propName}
        GROUP BY ev.metadata_json->>${propName}
        ORDER BY completions DESC, visitors DESC, prop_key ASC
        LIMIT ${limit} OFFSET ${offset}
      `);
      const rows = extractQueryRows(res);
      const total = rows.length > 0 ? toNumber(rows[0].total_count) : 0;
      return {
        eventName: query.eventName,
        propertyName: propName,
        rows: rows.map((r) => ({
          key: String(r.prop_key),
          completions: toNumber(r.completions),
          visitors: toNumber(r.visitors),
        })),
        total,
        hasMore: offset + rows.length < total,
      };
    }

    const res = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        kv AS (
          SELECT
            kv_entry.key AS prop_key,
            ev.visitor_id
          FROM effective_events ev
          ${cohortJoin}
          CROSS JOIN LATERAL jsonb_each_text(ev.metadata_json) AS kv_entry(key, val)
          WHERE ${goalMatch}
            AND ${buildWindowCondition("ev", query.startAt, query.endAtExclusive)}
            AND ev.metadata_json IS NOT NULL
        )
      SELECT
        prop_key,
        COUNT(*)::int AS completions,
        COUNT(DISTINCT visitor_id)::int AS visitors,
        COUNT(*) OVER()::int AS total_count
      FROM kv
      GROUP BY prop_key
      ORDER BY completions DESC, visitors DESC, prop_key ASC
      LIMIT ${limit} OFFSET ${offset}
    `);
    const rows = extractQueryRows(res);
    const total = rows.length > 0 ? toNumber(rows[0].total_count) : 0;
    return {
      eventName: query.eventName,
      propertyName: null,
      rows: rows.map((r) => ({
        key: String(r.prop_key),
        completions: toNumber(r.completions),
        visitors: toNumber(r.visitors),
      })),
      total,
      hasMore: offset + rows.length < total,
    };
  }

  async queryBotTraffic(query: BotTrafficWindowQuery): Promise<BotTrafficWindowResult> {
    const calendar = reportCalendar(
      { interval: query.interval, timezone: query.timezone },
      query.startAt,
      query.endAtExclusive,
    );
    const slotCount = calendar.slots.length;
    const slotStarts = calendar.slots;
    const slotEnds = calendar.slots.map((s, idx) =>
      idx + 1 < slotCount ? calendar.slots[idx + 1] : query.endAtExclusive,
    );
    const slotDateKeys = slotStarts.map((s) => formatDateInZone(s, query.timezone));
    const bucketValues = slotStarts.map(
      (s, idx) => sql`(${idx}::int, ${s}::bigint, ${slotEnds[idx]}::bigint, ${slotDateKeys[idx]}::text)`,
    );

    const eventsTable = this.tableName("events");
    const ecTable = this.tableName("event_contexts");
    const effectiveCte = buildEffectiveEventsCtes(eventsTable, ecTable, query.websiteId, query.asOf, {
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
    });

    const agentAggRes = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        crawler_events AS (
          SELECT
            ev.occurred_at,
            ev.hostname,
            ev.path,
            COALESCE(ev.metadata_json->>'crawlerId', ev.metadata_json->>'agent', ev.name, 'unknown') AS crawler_id,
            COALESCE(ev.metadata_json->>'company', ev.metadata_json->>'provider', 'Other') AS company,
            COALESCE(ev.metadata_json->>'userAgent', ev.name, 'unknown') AS user_agent,
            COALESCE(ev.metadata_json->>'category', 'ai_crawler') AS category,
            COALESCE(ev.metadata_json->>'verification', 'unverified') AS verification,
            CASE WHEN (ev.metadata_json->>'statusCode') ~ '^[0-9]+$' THEN (ev.metadata_json->>'statusCode')::int ELSE 200 END AS status_code
          FROM effective_events ev
          WHERE ev.kind = 'crawler'
            AND ${buildWindowCondition("ev", query.startAt, query.endAtExclusive)}
        ),
        filtered_crawlers AS (
          SELECT * FROM crawler_events
          WHERE (${query.category && query.category !== "all" ? sql`category = ${query.category}` : sql`true`})
            AND (${query.verification && query.verification !== "all" ? sql`verification = ${query.verification}` : sql`true`})
            AND (${query.company && query.company !== "all" ? sql`company = ${query.company}` : sql`true`})
            AND (${query.crawlerId ? sql`crawler_id = ${query.crawlerId}` : sql`true`})
        ),
        buckets(bucket_idx, start_at, end_at, date_key) AS (
          VALUES ${sql.join(bucketValues, sql`, `)}
        )
      SELECT
        b.bucket_idx,
        b.start_at,
        b.date_key,
        fc.crawler_id,
        fc.company,
        fc.user_agent,
        fc.category,
        fc.verification,
        COUNT(*)::int AS cnt
      FROM buckets b
      LEFT JOIN filtered_crawlers fc
        ON fc.occurred_at >= b.start_at AND fc.occurred_at < b.end_at
      GROUP BY b.bucket_idx, b.start_at, b.date_key, fc.crawler_id, fc.company, fc.user_agent, fc.category, fc.verification
      ORDER BY b.bucket_idx ASC
    `);

    const summary = emptyBotMetrics();
    const series = slotStarts.map((s, idx) => ({
      ...emptyBotMetrics(),
      date: slotDateKeys[idx],
      startAt: s,
    }));
    const companyMap = new Map<string, BotTrafficMetrics>();
    const agentMap = new Map<string, BotTrafficAgentRow>();

    for (const r of extractQueryRows(agentAggRes)) {
      const bucketIdx = toNumber(r.bucket_idx);
      const cnt = toNumber(r.cnt);
      if (!r.crawler_id || cnt === 0) continue;

      const rawId = String(r.crawler_id);
      const rawUa = String(r.user_agent);
      const classified = classifyCrawler(rawUa) ?? classifyCrawler(rawId);
      const category = (r.category ? String(r.category) : classified?.category ?? "ai_crawler") as CrawlerCategory;
      const company = r.company && r.company !== "Other" ? String(r.company) : (classified?.provider ?? "Other");
      const verification = String(r.verification ?? "unverified");

      addBotMetrics(summary, category, verification, cnt);
      if (series[bucketIdx]) {
        addBotMetrics(series[bucketIdx], category, verification, cnt);
      }

      let compEntry = companyMap.get(company);
      if (!compEntry) {
        compEntry = emptyBotMetrics();
        companyMap.set(company, compEntry);
      }
      addBotMetrics(compEntry, category, verification, cnt);

      const agentKey = `${rawId}::${company}`;
      let agentEntry = agentMap.get(agentKey);
      if (!agentEntry) {
        agentEntry = {
          id: rawId,
          company,
          userAgent: rawUa,
          category,
          ...emptyBotMetrics(),
        };
        agentMap.set(agentKey, agentEntry);
      }
      addBotMetrics(agentEntry, category, verification, cnt);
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
      const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
      const offset = Math.max(0, query.offset ?? 0);
      const searchCond = query.pageSearch
        ? sql`COALESCE(ev.path, '/') LIKE ${wildcardToLikePattern(query.pageSearch)} ESCAPE '\\'`
        : sql`true`;

      const pageRes = await this.db.execute(sql`
        WITH
          ${effectiveCte},
          crawler_events AS (
            SELECT
              COALESCE(ev.hostname, '') AS hostname,
              COALESCE(ev.path, '/') AS path,
              COALESCE(ev.metadata_json->>'crawlerId', ev.metadata_json->>'agent', ev.name, 'unknown') AS crawler_id,
              COALESCE(ev.metadata_json->>'company', ev.metadata_json->>'provider', 'Other') AS company,
              COALESCE(ev.metadata_json->>'userAgent', ev.name, 'unknown') AS user_agent,
              COALESCE(ev.metadata_json->>'category', 'ai_crawler') AS category,
              COALESCE(ev.metadata_json->>'verification', 'unverified') AS verification,
              CASE WHEN (ev.metadata_json->>'statusCode') ~ '^[0-9]+$' THEN (ev.metadata_json->>'statusCode')::int ELSE 200 END AS status_code
            FROM effective_events ev
            WHERE ev.kind = 'crawler'
              AND ${buildWindowCondition("ev", query.startAt, query.endAtExclusive)}
              AND ${searchCond}
          ),
          filtered_crawlers AS (
            SELECT * FROM crawler_events
            WHERE (${query.category && query.category !== "all" ? sql`category = ${query.category}` : sql`true`})
              AND (${query.verification && query.verification !== "all" ? sql`verification = ${query.verification}` : sql`true`})
              AND (${query.company && query.company !== "all" ? sql`company = ${query.company}` : sql`true`})
              AND (${query.crawlerId ? sql`crawler_id = ${query.crawlerId}` : sql`true`})
          ),
          paged_paths AS (
            SELECT
              hostname,
              path,
              COUNT(*)::int AS request_count,
              COUNT(*) FILTER (WHERE verification = 'ip_verified')::int AS ip_verified_requests,
              COUNT(*) FILTER (WHERE verification = 'user_agent_only')::int AS user_agent_only_requests,
              COUNT(*) OVER()::int AS total_pages
            FROM filtered_crawlers
            GROUP BY hostname, path
            ORDER BY request_count DESC, hostname ASC, path ASC
            LIMIT ${limit} OFFSET ${offset}
          )
        SELECT
          pp.hostname,
          pp.path,
          pp.request_count,
          pp.ip_verified_requests,
          pp.user_agent_only_requests,
          pp.total_pages,
          fc.crawler_id,
          fc.company,
          fc.user_agent,
          fc.category,
          fc.verification,
          fc.status_code,
          COUNT(*)::int AS detail_count
        FROM paged_paths pp
        INNER JOIN filtered_crawlers fc ON fc.hostname = pp.hostname AND fc.path = pp.path
        GROUP BY
          pp.hostname,
          pp.path,
          pp.request_count,
          pp.ip_verified_requests,
          pp.user_agent_only_requests,
          pp.total_pages,
          fc.crawler_id,
          fc.company,
          fc.user_agent,
          fc.category,
          fc.verification,
          fc.status_code
        ORDER BY pp.request_count DESC, pp.hostname ASC, pp.path ASC
      `);

      const pageMap = new Map<
        string,
        {
          row: BotTrafficPageRow;
          statusMap: Map<number, number>;
          crawlerMap: Map<string, BotTrafficAgentRow>;
        }
      >();

      for (const r of extractQueryRows(pageRes)) {
        totalPages = toNumber(r.total_pages);
        const hostname = String(r.hostname);
        const path = String(r.path);
        const key = `${hostname}\u0000${path}`;
        let entry = pageMap.get(key);
        if (!entry) {
          entry = {
            row: {
              id: `${hostname}${path}`,
              hostname,
              path,
              requestCount: toNumber(r.request_count),
              ipVerifiedRequests: toNumber(r.ip_verified_requests),
              userAgentOnlyRequests: toNumber(r.user_agent_only_requests),
              statusCodes: [],
              crawlers: [],
            },
            statusMap: new Map(),
            crawlerMap: new Map(),
          };
          pageMap.set(key, entry);
        }
        const statusCode = toNumber(r.status_code, 200);
        const detailCount = toNumber(r.detail_count);
        entry.statusMap.set(statusCode, (entry.statusMap.get(statusCode) ?? 0) + detailCount);

        const crawlerId = String(r.crawler_id);
        const category = String(r.category) as CrawlerCategory;
        const verification = String(r.verification);
        let agent = entry.crawlerMap.get(crawlerId);
        if (!agent) {
          agent = {
            id: crawlerId,
            company: String(r.company),
            userAgent: String(r.user_agent),
            category,
            ...emptyBotMetrics(),
          };
          entry.crawlerMap.set(crawlerId, agent);
        }
        addBotMetrics(agent, category, verification, detailCount);
      }

      pages = [...pageMap.values()].map((item) => ({
        ...item.row,
        statusCodes: [...item.statusMap.entries()]
          .map(([statusCode, requestCount]) => ({ statusCode, requestCount }))
          .sort((a, b) => b.requestCount - a.requestCount || a.statusCode - b.statusCode),
        crawlers: [...item.crawlerMap.values()].sort((a, b) => b.requestCount - a.requestCount),
      }));
      hasMorePages = offset + pages.length < totalPages;
    }

    return {
      summary,
      companies,
      crawlers,
      series,
      pages,
      totalPages,
      hasMorePages,
    };
  }

  async queryMentions(query: MentionsQuery): Promise<{
    rows: MentionRecord[];
    total: number;
    relevantTotal: number;
    hasMore: boolean;
  }> {
    const conds: SQL[] = [
      eq(this.schema.notes.websiteId, query.websiteId),
      query.platform
        ? eq(this.schema.notes.source, query.platform)
        : inArray(this.schema.notes.source, ["x", "reddit"]),
    ];
    if (query.startAt !== undefined) {
      conds.push(gte(this.schema.notes.timestamp, query.startAt));
    }
    if (query.endAtExclusive !== undefined) {
      conds.push(lt(this.schema.notes.timestamp, query.endAtExclusive));
    }
    if (query.search) {
      const search = query.search.trim();
      if (search) {
        conds.push(sql`POSITION(LOWER(${search}) IN LOWER(${this.schema.notes.text})) > 0`);
      }
    }

    const orderDir = query.order === "asc" ? asc(this.schema.notes.timestamp) : desc(this.schema.notes.timestamp);
    const limit = Math.max(1, Math.min(query.limit, 1000));
    const offset = Math.max(0, query.offset);

    const allRows = await this.db
      .select()
      .from(this.schema.notes)
      .where(and(...conds))
      .orderBy(orderDir, asc(this.schema.notes.createdAt));

    let relevantTotal = 0;
    const mapped: MentionRecord[] = allRows.map((row) => {
      const meta = parseJsonObject(row.metadataJson);
      const relevant = meta.relevant !== false;
      if (relevant) relevantTotal++;
      return {
        id: row.id,
        platform: (row.source === "reddit" ? "reddit" : "x") as "x" | "reddit",
        externalId: row.externalId ?? row.id,
        externalUrl: row.externalUrl ?? null,
        timestamp: row.timestamp,
        text: row.text,
        authorHandle: typeof meta.authorHandle === "string" ? meta.authorHandle : null,
        subreddit: typeof meta.subreddit === "string" ? meta.subreddit : null,
        score: toNullableNumber(meta.score),
        commentsCount: toNullableNumber(meta.commentsCount),
        relevant,
      };
    });

    const slice = mapped.slice(offset, offset + limit);
    return {
      rows: slice,
      total: mapped.length,
      relevantTotal,
      hasMore: offset + slice.length < mapped.length,
    };
  }

  async queryVisitors(query: VisitorListQuery): Promise<{
    rows: VisitorSummaryRow[];
    total: number;
    hasMore: boolean;
    unmappedCurrencyDays?: UnmappedCurrencyDay[];
  }> {
    const eventsTable = this.tableName("events");
    const ecTable = this.tableName("event_contexts");
    const visitorsTable = this.tableName("visitors");

    const effectiveFilters = [...(query.filters ?? [])];
    if (query.completedGoal) {
      effectiveFilters.push({
        key: "goal",
        operator: "is",
        value: query.completedGoal,
      });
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
    const effectiveCte = buildEffectiveEventsCtes(eventsTable, ecTable, query.websiteId, query.asOf, {
      ...(scopedVisitorIds && scopedVisitorIds.length > 0 ? { visitorIds: scopedVisitorIds } : {}),
    });
    const cohortCte = buildCohortFilterCte(effectiveFilters, query.startAt, query.endAtExclusive);
    const fxRatesCte = buildFxRatesCte(query.currency, query.fxRatesByCurrencyDay);
    const fxEventsCte = buildFxEventsCte(
      query.startAt,
      query.endAtExclusive,
      query.timezone,
      query.currency,
      true,
    );

    const limit = Math.max(1, Math.min(query.limit, 100));
    const offset = Math.max(0, query.offset);
    const visitorRevenueExpr =
      query.revenueMetric === "gross"
        ? sql`COALESCE(SUM(we.resolved_minor) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible), 0)::bigint`
        : sql`(
            COALESCE(SUM(we.resolved_minor) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible), 0)
            - COALESCE(SUM(we.resolved_minor) FILTER (WHERE we.kind = 'refund'), 0)
          )::bigint`;

    if (query.asOf !== undefined) {
      const customerHaving =
        query.isCustomer === true
          ? sql`HAVING COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible) > 0 AND (${visitorRevenueExpr}) > 0`
          : query.isCustomer === false
            ? sql`HAVING (COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible) = 0 OR (${visitorRevenueExpr}) <= 0)`
            : sql``;

      const res = await this.db.execute(sql`
        WITH
          ${effectiveCte},
          ${cohortCte},
          ${fxRatesCte},
          ${fxEventsCte},
          all_asof_events AS (
            SELECT
              ee.*
            FROM effective_events ee
            INNER JOIN cohort_visitors cv ON cv.visitor_id = ee.visitor_id
            WHERE ee.kind <> 'crawler'
          ),
          identify_folded AS (
            SELECT
              ae.visitor_id,
              MIN(ae.received_at) AS identified_at,
              (ARRAY_AGG(ae.external_user_id ORDER BY ae.received_at DESC, ae.occurred_at DESC) FILTER (WHERE ae.external_user_id IS NOT NULL))[1] AS external_user_id,
              (ARRAY_AGG(ae.metadata_json->>'profileId' ORDER BY ae.received_at DESC, ae.occurred_at DESC) FILTER (WHERE ae.metadata_json->>'profileId' IS NOT NULL))[1] AS profile_id,
              (ARRAY_AGG(ae.metadata_json->>'name' ORDER BY ae.received_at DESC, ae.occurred_at DESC) FILTER (WHERE ae.metadata_json->>'name' IS NOT NULL))[1] AS trait_name,
              (ARRAY_AGG(ae.metadata_json->>'image' ORDER BY ae.received_at DESC, ae.occurred_at DESC) FILTER (WHERE ae.metadata_json->>'image' IS NOT NULL))[1] AS trait_image,
              (ARRAY_AGG(ae.metadata_json ORDER BY ae.received_at DESC, ae.occurred_at DESC) FILTER (WHERE ae.metadata_json IS NOT NULL))[1] AS traits_json
            FROM all_asof_events ae
            WHERE ae.kind = 'identify'
            GROUP BY ae.visitor_id
          ),
          lifetime_stats AS (
            SELECT
              ae.visitor_id,
              MIN(ae.occurred_at)::bigint AS first_seen_at,
              MAX(ae.occurred_at)::bigint AS last_seen_at,
              GREATEST(COUNT(DISTINCT ae.session_id) FILTER (WHERE ae.session_id IS NOT NULL), COALESCE(MAX(ae.visit_ordinal), 0))::int AS visit_count,
              (ARRAY_AGG(ae.dimensions_json->>'country' ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.dimensions_json->>'country' IS NOT NULL))[1] AS country,
              (ARRAY_AGG(ae.dimensions_json->>'region' ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.dimensions_json->>'region' IS NOT NULL))[1] AS region,
              (ARRAY_AGG(ae.dimensions_json->>'city' ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.dimensions_json->>'city' IS NOT NULL))[1] AS city,
              (ARRAY_AGG(ae.dimensions_json->>'device' ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.dimensions_json->>'device' IS NOT NULL))[1] AS device,
              (ARRAY_AGG(ae.dimensions_json->>'browser' ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.dimensions_json->>'browser' IS NOT NULL))[1] AS browser,
              (ARRAY_AGG(ae.dimensions_json->>'os' ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.dimensions_json->>'os' IS NOT NULL))[1] AS os,
              (ARRAY_AGG(ae.referrer ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.referrer IS NOT NULL))[1] AS referrer,
              (ARRAY_AGG(ae.channel ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.channel IS NOT NULL))[1] AS channel,
              (ARRAY_AGG(ae.hostname ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.hostname IS NOT NULL))[1] AS hostname,
              (ARRAY_AGG(ae.entry_path ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.entry_path IS NOT NULL))[1] AS entry_path,
              (ARRAY_AGG(ae.path ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.path IS NOT NULL))[1] AS last_path,
              (ARRAY_AGG(ae.attribution_json ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.attribution_json IS NOT NULL))[1] AS attribution_json,
              (ARRAY_AGG(ae.ad_click_ids_json ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.ad_click_ids_json IS NOT NULL))[1] AS ad_click_ids_json,
              (ARRAY_AGG(ae.rich_context_json ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.rich_context_json IS NOT NULL))[1] AS rich_context_json,
              (ARRAY_AGG(ae.external_user_id ORDER BY ae.occurred_at DESC, ae.received_at DESC) FILTER (WHERE ae.external_user_id IS NOT NULL))[1] AS event_ext_user_id
            FROM all_asof_events ae
            GROUP BY ae.visitor_id
          ),
          window_stats AS (
            SELECT
              we.visitor_id,
              COUNT(*) FILTER (WHERE we.kind = 'pageview')::int AS pageviews,
              COUNT(*) FILTER (WHERE we.kind = 'goal')::int AS goals_count,
              COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible)::int AS payments_count,
              ${visitorRevenueExpr} AS revenue_minor
            FROM windowed_events we
            GROUP BY we.visitor_id
            ${customerHaving}
          )
        SELECT
          ws.visitor_id,
          ws.pageviews,
          ws.goals_count,
          ws.payments_count,
          ws.revenue_minor,
          ls.first_seen_at,
          ls.last_seen_at,
          ls.visit_count,
          ls.country,
          ls.region,
          ls.city,
          ls.device,
          ls.browser,
          ls.os,
          ls.referrer,
          ls.channel,
          ls.hostname,
          ls.entry_path,
          ls.last_path,
          ls.attribution_json,
          ls.ad_click_ids_json,
          ls.rich_context_json,
          idf.profile_id,
          COALESCE(idf.external_user_id, ls.event_ext_user_id) AS external_user_id,
          idf.identified_at,
          idf.trait_name,
          idf.trait_image,
          idf.traits_json,
          COUNT(*) OVER()::int AS total_count
        FROM window_stats ws
        INNER JOIN lifetime_stats ls ON ls.visitor_id = ws.visitor_id
        LEFT JOIN identify_folded idf ON idf.visitor_id = ws.visitor_id
        ORDER BY ls.last_seen_at DESC, ws.visitor_id ASC
        LIMIT ${limit} OFFSET ${offset}
      `);

      const fxRes = await this.db.execute(sql`
        WITH
          ${effectiveCte},
          ${cohortCte},
          ${fxRatesCte},
          ${fxEventsCte}
        SELECT DISTINCT
          UPPER(src_currency) AS currency,
          tx_date_key AS date_key
        FROM windowed_events
        WHERE is_unmapped_fx = true
        ORDER BY date_key ASC, currency ASC
      `);

      const rows = extractQueryRows(res);
      const total = rows.length > 0 ? toNumber(rows[0].total_count) : 0;
      const unmappedCurrencyDays: UnmappedCurrencyDay[] = extractQueryRows(fxRes).map((r) => ({
        currency: String(r.currency),
        dateKey: String(r.date_key),
      }));

      return {
        rows: rows.map((r) => this.mapVisitorSummaryRow(r, query.currency)),
        total,
        hasMore: offset + rows.length < total,
        ...(unmappedCurrencyDays.length ? { unmappedCurrencyDays } : {}),
      };
    }

    const customerHaving =
      query.isCustomer === true
        ? sql`HAVING COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible) > 0 AND (${visitorRevenueExpr}) > 0`
        : query.isCustomer === false
          ? sql`HAVING (COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible) = 0 OR (${visitorRevenueExpr}) <= 0)`
          : sql``;

    const res = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        ${fxRatesCte},
        ${fxEventsCte},
        window_stats AS (
          SELECT
            we.visitor_id,
            COUNT(*) FILTER (WHERE we.kind = 'pageview')::int AS pageviews,
            COUNT(*) FILTER (WHERE we.kind = 'goal')::int AS goals_count,
            COUNT(*) FILTER (WHERE we.kind = 'capture' AND we.conversion_eligible)::int AS payments_count,
            ${visitorRevenueExpr} AS revenue_minor,
            (ARRAY_AGG(we.entry_path ORDER BY we.occurred_at DESC) FILTER (WHERE we.entry_path IS NOT NULL))[1] AS entry_path,
            (ARRAY_AGG(we.attribution_json ORDER BY we.occurred_at DESC) FILTER (WHERE we.attribution_json IS NOT NULL))[1] AS attribution_json
          FROM windowed_events we
          GROUP BY we.visitor_id
          ${customerHaving}
        )
      SELECT
        ws.visitor_id,
        ws.pageviews,
        ws.goals_count,
        ws.payments_count,
        ws.revenue_minor,
        ws.entry_path,
        ws.attribution_json,
        v.profile_id,
        v.external_user_id,
        v.identified_at,
        v.first_seen_at,
        v.last_seen_at,
        v.visit_count,
        v.last_country AS country,
        v.last_region AS region,
        v.last_city AS city,
        v.last_device AS device,
        v.last_browser AS browser,
        v.last_os AS os,
        v.last_referrer AS referrer,
        v.last_channel AS channel,
        v.last_hostname AS hostname,
        v.last_path AS last_path,
        v.ad_click_ids_json,
        v.rich_context_json,
        v.traits_json,
        v.trait_name,
        v.trait_image,
        COUNT(*) OVER()::int AS total_count
      FROM window_stats ws
      INNER JOIN ${quoteIdent(visitorsTable)} v
        ON v.website_id = ${query.websiteId}
        AND v.visitor_id = ws.visitor_id
      ORDER BY v.last_seen_at DESC, ws.visitor_id ASC
      LIMIT ${limit} OFFSET ${offset}
    `);

    const fxRes = await this.db.execute(sql`
      WITH
        ${effectiveCte},
        ${cohortCte},
        ${fxRatesCte},
        ${fxEventsCte}
      SELECT DISTINCT
        UPPER(src_currency) AS currency,
        tx_date_key AS date_key
      FROM windowed_events
      WHERE is_unmapped_fx = true
      ORDER BY date_key ASC, currency ASC
    `);

    const rows = extractQueryRows(res);
    const total = rows.length > 0 ? toNumber(rows[0].total_count) : 0;
    const unmappedCurrencyDays: UnmappedCurrencyDay[] = extractQueryRows(fxRes).map((r) => ({
      currency: String(r.currency),
      dateKey: String(r.date_key),
    }));

    return {
      rows: rows.map((r) => this.mapVisitorSummaryRow(r, query.currency)),
      total,
      hasMore: offset + rows.length < total,
      ...(unmappedCurrencyDays.length ? { unmappedCurrencyDays } : {}),
    };
  }

  private mapVisitorSummaryRow(row: Record<string, unknown>, currency: string): VisitorSummaryRow {
    const rawTraits = stripReservedPublicTraits(parseStringRecord(row.traits_json));
    const attr = parseStringRecord(row.attribution_json);
    const adClickIds = parseStringRecord(row.ad_click_ids_json);
    const richCtx = parseJsonObject(row.rich_context_json);

    return {
      visitorId: String(row.visitor_id),
      profileId: row.profile_id ? String(row.profile_id) : null,
      externalUserId: row.external_user_id ? String(row.external_user_id) : null,
      identifiedAt: toNullableNumber(row.identified_at),
      firstSeenAt: toNumber(row.first_seen_at),
      lastSeenAt: toNumber(row.last_seen_at),
      visitCount: toNumber(row.visit_count),
      pageviews: toNumber(row.pageviews),
      goalsCount: toNumber(row.goals_count),
      paymentsCount: toNumber(row.payments_count),
      revenueMinor: toNumber(row.revenue_minor),
      currency,
      country: row.country ? String(row.country) : null,
      region: row.region ? String(row.region) : null,
      city: row.city ? String(row.city) : null,
      device: row.device ? String(row.device) : null,
      browser: row.browser ? String(row.browser) : null,
      os: row.os ? String(row.os) : null,
      referrer: row.referrer ? String(row.referrer) : null,
      channel: row.channel ? String(row.channel) : null,
      hostname: row.hostname ? String(row.hostname) : null,
      entryPath: row.entry_path ? String(row.entry_path) : null,
      lastPath: row.last_path ? String(row.last_path) : null,
      ...(Object.keys(attr).length ? { attribution: attr } : {}),
      ...(Object.keys(adClickIds).length ? { adClickIds } : {}),
      ...(Object.keys(richCtx).length ? { richContext: richCtx as VisitorSummaryRow["richContext"] } : {}),
      ...(Object.keys(rawTraits).length ? { traits: rawTraits } : {}),
      traitName: row.trait_name ? String(row.trait_name) : null,
      traitImage: row.trait_image ? String(row.trait_image) : null,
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

    const eventsTable = this.tableName("events");
    const ecTable = this.tableName("event_contexts");
    const includeTechnical = opts?.includeTechnical ?? false;
    const kindCond = includeTechnical
      ? sql`kind <> 'crawler'`
      : sql`kind NOT IN ('crawler', 'heartbeat', 'exit')`;

    let rows: Record<string, unknown>[];
    if (opts?.asOf !== undefined) {
      const asOf = opts.asOf;
      const vidParams = uniqueIds.map((v) => sql`${v}`);
      const res = await this.db.execute(sql`
        WITH
          candidate_keys AS (
            SELECT DISTINCT e.event_key
            FROM ${quoteIdent(eventsTable)} e
            WHERE e.website_id = ${websiteId}
              AND e.visitor_id IN (${sql.join(vidParams, sql`, `)})
              AND e.received_at <= ${asOf}
              AND (e.deleted_at IS NULL OR e.deleted_at > ${asOf})
            UNION
            SELECT DISTINCT ec.event_key
            FROM ${quoteIdent(ecTable)} ec
            WHERE ec.website_id = ${websiteId}
              AND ec.visitor_id IN (${sql.join(vidParams, sql`, `)})
              AND ec.context_received_at <= ${asOf}
          ),
          folded_contexts AS (
            SELECT
              ec.website_id,
              ec.event_key,
              (ARRAY_AGG(ec.visitor_id ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.visitor_id IS NOT NULL))[1] AS visitor_id,
              (ARRAY_AGG(ec.hostname ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.hostname IS NOT NULL))[1] AS hostname,
              (ARRAY_AGG(ec.path ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.path IS NOT NULL))[1] AS path,
              (ARRAY_AGG(ec.referrer ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.referrer IS NOT NULL))[1] AS referrer,
              (ARRAY_AGG(ec.channel ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.channel IS NOT NULL))[1] AS channel,
              (ARRAY_AGG(ec.conversion_eligible ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.conversion_eligible IS NOT NULL))[1] AS conversion_eligible
            FROM ${quoteIdent(ecTable)} ec
            INNER JOIN candidate_keys ck ON ck.event_key = ec.event_key
            WHERE ec.website_id = ${websiteId}
              AND ec.context_received_at <= ${asOf}
            GROUP BY ec.website_id, ec.event_key
          )
        SELECT
          e.event_key,
          e.kind,
          e.name,
          e.occurred_at,
          e.received_at,
          fc.visitor_id,
          fc.path,
          fc.hostname,
          fc.referrer,
          fc.channel,
          e.amount_minor,
          e.currency,
          e.site_amount_minor,
          e.site_currency,
          e.is_renewal,
          e.is_free_trial,
          COALESCE(fc.conversion_eligible, false) AS conversion_eligible,
          e.metadata_json
        FROM ${quoteIdent(eventsTable)} e
        INNER JOIN candidate_keys ck ON ck.event_key = e.event_key
        LEFT JOIN folded_contexts fc
          ON fc.website_id = e.website_id
          AND fc.event_key = e.event_key
        WHERE e.website_id = ${websiteId}
          AND e.received_at <= ${asOf}
          AND (e.deleted_at IS NULL OR e.deleted_at > ${asOf})
          AND fc.visitor_id IN (${sql.join(vidParams, sql`, `)})
          AND ${kindCond}
        ORDER BY e.occurred_at ASC, e.received_at ASC, e.event_key ASC
      `);
      rows = extractQueryRows(res);
    } else {
      const vidParams = uniqueIds.map((v) => sql`${v}`);
      const res = await this.db.execute(sql`
        SELECT
          event_key,
          kind,
          name,
          occurred_at,
          received_at,
          visitor_id,
          path,
          hostname,
          referrer,
          channel,
          amount_minor,
          currency,
          site_amount_minor,
          site_currency,
          is_renewal,
          is_free_trial,
          conversion_eligible,
          metadata_json
        FROM ${quoteIdent(eventsTable)}
        WHERE website_id = ${websiteId}
          AND deleted_at IS NULL
          AND visitor_id IN (${sql.join(vidParams, sql`, `)})
          AND ${kindCond}
        ORDER BY occurred_at ASC, received_at ASC, event_key ASC
      `);
      rows = extractQueryRows(res);
    }

    for (const r of rows) {
      const vid = String(r.visitor_id);
      const bucket = out[vid];
      if (!bucket) continue;
      const meta = parseStringRecord(r.metadata_json);
      const ev: VisitorTimelineEvent = {
        eventKey: String(r.event_key),
        kind: String(r.kind) as VisitorTimelineEvent["kind"],
        ...(r.name ? { name: String(r.name) } : {}),
        occurredAt: toNumber(r.occurred_at),
        receivedAt: toNumber(r.received_at),
        ...(r.path ? { path: String(r.path) } : {}),
        ...(r.hostname ? { hostname: String(r.hostname) } : {}),
        ...(r.referrer ? { referrer: String(r.referrer) } : {}),
        ...(r.channel ? { channel: String(r.channel) } : {}),
        ...(r.amount_minor !== null && r.amount_minor !== undefined
          ? { amountMinor: toNumber(r.amount_minor) }
          : {}),
        ...(r.currency ? { currency: String(r.currency) } : {}),
        ...(r.site_amount_minor !== null && r.site_amount_minor !== undefined
          ? { siteAmountMinor: toNumber(r.site_amount_minor) }
          : {}),
        ...(r.site_currency ? { siteCurrency: String(r.site_currency) } : {}),
        ...(typeof r.is_renewal === "boolean" ? { isRenewal: r.is_renewal } : {}),
        ...(typeof r.is_free_trial === "boolean" ? { isFreeTrial: r.is_free_trial } : {}),
        ...(typeof r.conversion_eligible === "boolean"
          ? { conversionEligible: r.conversion_eligible }
          : {}),
        ...(Object.keys(meta).length ? { metadata: meta } : {}),
      };
      bucket.events.push(ev);
    }

    const limit = opts?.limit;
    for (const vid of uniqueIds) {
      const bucket = out[vid];
      bucket.total = bucket.events.length;
      if (limit !== undefined && bucket.events.length > limit) {
        bucket.events = bucket.events.slice(0, limit);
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
    const eventsTable = this.tableName("events");
    const ecTable = this.tableName("event_contexts");

    let rows: Record<string, unknown>[];
    if (query.asOf !== undefined) {
      const asOf = query.asOf;
      const res = await this.db.execute(sql`
        WITH
          candidate_keys AS (
            SELECT DISTINCT e.event_key
            FROM ${quoteIdent(eventsTable)} e
            WHERE e.website_id = ${websiteId}
              AND e.visitor_id = ${query.visitorId}
              AND e.received_at <= ${asOf}
              AND (e.deleted_at IS NULL OR e.deleted_at > ${asOf})
            UNION
            SELECT DISTINCT ec.event_key
            FROM ${quoteIdent(ecTable)} ec
            WHERE ec.website_id = ${websiteId}
              AND ec.visitor_id = ${query.visitorId}
              AND ec.context_received_at <= ${asOf}
          ),
          folded_contexts AS (
            SELECT
              ec.website_id,
              ec.event_key,
              (ARRAY_AGG(ec.visitor_id ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.visitor_id IS NOT NULL))[1] AS visitor_id,
              (ARRAY_AGG(ec.conversion_eligible ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.conversion_eligible IS NOT NULL))[1] AS conversion_eligible
            FROM ${quoteIdent(ecTable)} ec
            INNER JOIN candidate_keys ck ON ck.event_key = ec.event_key
            WHERE ec.website_id = ${websiteId}
              AND ec.context_received_at <= ${asOf}
            GROUP BY ec.website_id, ec.event_key
          )
        SELECT
          to_char((to_timestamp(e.occurred_at / 1000.0) AT TIME ZONE ${query.timezone}), 'YYYY-MM-DD') AS date_key,
          COUNT(*)::int AS events,
          COUNT(*) FILTER (WHERE e.kind = 'pageview')::int AS pageviews,
          COUNT(*) FILTER (WHERE e.kind = 'goal')::int AS goals,
          COUNT(*) FILTER (WHERE e.kind = 'capture' AND COALESCE(fc.conversion_eligible, false))::int AS payments
        FROM ${quoteIdent(eventsTable)} e
        INNER JOIN candidate_keys ck ON ck.event_key = e.event_key
        LEFT JOIN folded_contexts fc
          ON fc.website_id = e.website_id
          AND fc.event_key = e.event_key
        WHERE e.website_id = ${websiteId}
          AND e.received_at <= ${asOf}
          AND (e.deleted_at IS NULL OR e.deleted_at > ${asOf})
          AND e.occurred_at >= ${query.startAt}
          AND e.occurred_at < ${query.endAtExclusive}
          AND e.kind <> 'crawler'
          AND fc.visitor_id = ${query.visitorId}
        GROUP BY date_key
        ORDER BY date_key ASC
      `);
      rows = extractQueryRows(res);
    } else {
      const res = await this.db.execute(sql`
        SELECT
          to_char((to_timestamp(occurred_at / 1000.0) AT TIME ZONE ${query.timezone}), 'YYYY-MM-DD') AS date_key,
          COUNT(*)::int AS events,
          COUNT(*) FILTER (WHERE kind = 'pageview')::int AS pageviews,
          COUNT(*) FILTER (WHERE kind = 'goal')::int AS goals,
          COUNT(*) FILTER (WHERE kind = 'capture' AND conversion_eligible)::int AS payments
        FROM ${quoteIdent(eventsTable)}
        WHERE website_id = ${websiteId}
          AND deleted_at IS NULL
          AND visitor_id = ${query.visitorId}
          AND occurred_at >= ${query.startAt}
          AND occurred_at < ${query.endAtExclusive}
          AND kind <> 'crawler'
        GROUP BY date_key
        ORDER BY date_key ASC
      `);
      rows = extractQueryRows(res);
    }

    return {
      visitorId: query.visitorId,
      asOf: query.asOf ?? Date.now(),
      timezone: query.timezone,
      days: rows.map((r) => ({
        date: String(r.date_key),
        events: toNumber(r.events),
        pageviews: toNumber(r.pageviews),
        goals: toNumber(r.goals),
        payments: toNumber(r.payments),
      })),
    };
  }

  async queryRealtimeSnapshot(
    websiteId: string,
    sinceMs: number,
    limit = 2000,
  ): Promise<RealtimeSnapshotData> {
    const now = Date.now();
    const safeLimit = Math.max(1, Math.min(limit, 2000));
    const recentRows = await this.db
      .select()
      .from(this.schema.events)
      .where(
        and(
          eq(this.schema.events.websiteId, websiteId),
          isNull(this.schema.events.deletedAt),
          gte(this.schema.events.occurredAt, sinceMs),
          sql`${this.schema.events.kind} <> 'crawler'`,
        ),
      )
      .orderBy(desc(this.schema.events.occurredAt))
      .limit(Math.max(safeLimit * 4, 200));

    const visitorIds = [...new Set(recentRows.map((r) => r.visitorId).filter((v): v is string => Boolean(v)))];
    const paidVisitorIds = new Set<string>();
    const sessionStartMap = new Map<string, number>();

    if (visitorIds.length > 0) {
      const paidRows = await this.db
        .select({ visitorId: this.schema.events.visitorId })
        .from(this.schema.events)
        .where(
          and(
            eq(this.schema.events.websiteId, websiteId),
            eq(this.schema.events.kind, "capture"),
            eq(this.schema.events.conversionEligible, true),
            isNull(this.schema.events.deletedAt),
            inArray(this.schema.events.visitorId, visitorIds),
          ),
        );
      for (const pr of paidRows) {
        if (pr.visitorId) paidVisitorIds.add(pr.visitorId);
      }
      const sessIds = [...new Set(recentRows.map((r) => r.sessionId).filter((s): s is string => Boolean(s)))];
      if (sessIds.length > 0) {
        const sessRows = await this.db
          .select({
            sessionId: this.schema.visitorSessions.sessionId,
            startedAt: this.schema.visitorSessions.startedAt,
          })
          .from(this.schema.visitorSessions)
          .where(
            and(
              eq(this.schema.visitorSessions.websiteId, websiteId),
              inArray(this.schema.visitorSessions.sessionId, sessIds),
            ),
          );
        for (const sr of sessRows) {
          sessionStartMap.set(sr.sessionId, sr.startedAt);
        }
      }
    }

    const visitorMap = new Map<string, RealtimeSnapshotData["visitors"][number]>();
    const liveEvents: RealtimeSnapshotData["events"] = [];

    for (const ev of recentRows) {
      if (ev.visitorId && (ev.kind === "pageview" || ev.kind === "goal" || ev.kind === "capture" || ev.kind === "outbound")) {
        if (liveEvents.length < Math.min(safeLimit, 100)) {
          liveEvents.push({
            id: ev.eventKey,
            visitorId: ev.visitorId,
            at: ev.occurredAt,
            kind: ev.kind === "capture" ? "payment" : ev.kind,
            label: ev.name ?? ev.path ?? ev.kind,
          });
        }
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
          paid: paidVisitorIds.has(ev.visitorId),
          visitOrdinal: ev.visitOrdinal ?? null,
          sessionStartedAt: ev.sessionId ? (sessionStartMap.get(ev.sessionId) ?? null) : null,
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
      complete: true,
    };
  }

  async listFunnels(websiteId: string): Promise<FunnelRecord[]> {
    const rows = await this.db
      .select()
      .from(this.schema.funnels)
      .where(
        and(
          eq(this.schema.funnels.websiteId, websiteId),
          eq(this.schema.funnels.active, true),
          isNull(this.schema.funnels.archivedAt),
        ),
      )
      .orderBy(asc(this.schema.funnels.sortOrder), asc(this.schema.funnels.createdAt));
    return rows.map((r) => this.mapFunnelRow(r));
  }

  async saveFunnel(input: SaveFunnelInput): Promise<FunnelRecord> {
    const now = Date.now();
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(this.schema.funnels)
        .values({
          id: crypto.randomUUID(),
          websiteId: input.websiteId,
          funnelId: input.funnelId,
          name: input.name,
          slug: input.slug,
          stepsJson: toJsonb(input.stepsJson) ?? [],
          sortOrder: input.sortOrder ?? 0,
          active: input.active ?? true,
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [this.schema.funnels.websiteId, this.schema.funnels.funnelId],
          set: {
            name: input.name,
            slug: input.slug,
            stepsJson: toJsonb(input.stepsJson) ?? [],
            ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
            active: input.active ?? true,
            archivedAt: null,
            updatedAt: now,
          },
        })
        .returning();

      await tx
        .update(this.schema.websites)
        .set({
          preferencesRevision: sql`${this.schema.websites.preferencesRevision} + 1`,
          updatedAt: now,
        })
        .where(eq(this.schema.websites.websiteId, input.websiteId));

      return this.mapFunnelRow(row);
    });
  }

  async deleteFunnel(websiteId: string, funnelId: string): Promise<{ deleted: boolean }> {
    const now = Date.now();
    return this.db.transaction(async (tx) => {
      const updated = await tx
        .update(this.schema.funnels)
        .set({ active: false, archivedAt: now, updatedAt: now })
        .where(
          and(
            eq(this.schema.funnels.websiteId, websiteId),
            eq(this.schema.funnels.funnelId, funnelId),
            isNull(this.schema.funnels.archivedAt),
          ),
        )
        .returning({ id: this.schema.funnels.id });
      if (updated.length === 0) return { deleted: false };

      await tx
        .update(this.schema.websites)
        .set({
          preferencesRevision: sql`${this.schema.websites.preferencesRevision} + 1`,
          updatedAt: now,
        })
        .where(eq(this.schema.websites.websiteId, websiteId));

      return { deleted: true };
    });
  }

  async listNotes(query: NoteListQuery): Promise<{
    rows: NoteRecord[];
    total: number;
    hasMore: boolean;
  }> {
    const conds: SQL[] = [eq(this.schema.notes.websiteId, query.websiteId)];
    if (query.startAt !== undefined) conds.push(gte(this.schema.notes.timestamp, query.startAt));
    if (query.endAtExclusive !== undefined) {
      conds.push(lt(this.schema.notes.timestamp, query.endAtExclusive));
    }
    if (query.source !== undefined) conds.push(eq(this.schema.notes.source, query.source));

    const limit = Math.max(1, Math.min(query.limit, 1000));
    const offset = Math.max(0, query.offset);

    const rows = await this.db
      .select({
        row: this.schema.notes,
        total: sql<number>`COUNT(*) OVER()::int`,
      })
      .from(this.schema.notes)
      .where(and(...conds))
      .orderBy(desc(this.schema.notes.timestamp), desc(this.schema.notes.createdAt))
      .limit(limit)
      .offset(offset);

    const total = rows.length > 0 ? toNumber(rows[0].total) : 0;
    return {
      rows: rows.map((r) => this.mapNoteRow(r.row)),
      total,
      hasMore: offset + rows.length < total,
    };
  }

  async upsertNoteIdempotent(
    input: UpsertNoteInput,
  ): Promise<{ note: NoteRecord; created: boolean }> {
    const now = Date.now();
    return this.db.transaction(async (tx) => {
      if (input.idempotencyKey) {
        const [existing] = await tx
          .select()
          .from(this.schema.notes)
          .where(
            and(
              eq(this.schema.notes.websiteId, input.websiteId),
              eq(this.schema.notes.authorUserId, input.authorUserId),
              eq(this.schema.notes.idempotencyKey, input.idempotencyKey),
            ),
          )
          .for("update")
          .limit(1);
        if (existing) {
          if (existing.text === input.text && existing.timestamp === input.timestamp) {
            return { note: this.mapNoteRow(existing), created: false };
          }
          throw createConflictError("Note idempotency key conflict.");
        }
      }

      if (input.externalId) {
        const [existingExt] = await tx
          .select()
          .from(this.schema.notes)
          .where(
            and(
              eq(this.schema.notes.websiteId, input.websiteId),
              eq(this.schema.notes.source, input.source),
              eq(this.schema.notes.externalId, input.externalId),
            ),
          )
          .for("update")
          .limit(1);
        if (existingExt) {
          const [updated] = await tx
            .update(this.schema.notes)
            .set({
              text: input.text,
              timestamp: input.timestamp,
              externalUrl: input.externalUrl ?? existingExt.externalUrl,
              ...(input.metadataJson !== undefined
                ? { metadataJson: toJsonb(input.metadataJson) }
                : {}),
              updatedAt: now,
            })
            .where(eq(this.schema.notes.id, existingExt.id))
            .returning();
          return { note: this.mapNoteRow(updated), created: false };
        }
      }

      const [inserted] = await tx
        .insert(this.schema.notes)
        .values({
          id: crypto.randomUUID(),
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
          metadataJson: toJsonb(input.metadataJson),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return { note: this.mapNoteRow(inserted), created: true };
    });
  }

  async updateNote(
    websiteId: string,
    noteId: string,
    patch: { text?: string; timestamp?: number },
  ): Promise<NoteRecord | null> {
    const [updated] = await this.db
      .update(this.schema.notes)
      .set({
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.timestamp !== undefined ? { timestamp: patch.timestamp } : {}),
        updatedAt: Date.now(),
      })
      .where(
        and(eq(this.schema.notes.websiteId, websiteId), eq(this.schema.notes.id, noteId)),
      )
      .returning();
    return updated ? this.mapNoteRow(updated) : null;
  }

  async deleteNote(websiteId: string, noteId: string): Promise<{ deleted: boolean }> {
    const deleted = await this.db
      .delete(this.schema.notes)
      .where(
        and(eq(this.schema.notes.websiteId, websiteId), eq(this.schema.notes.id, noteId)),
      )
      .returning({ id: this.schema.notes.id });
    return { deleted: deleted.length > 0 };
  }

  async listAlerts(websiteId: string): Promise<AlertRecord[]> {
    const now = Date.now();
    const rows = await this.db
      .select()
      .from(this.schema.alerts)
      .where(
        and(
          eq(this.schema.alerts.websiteId, websiteId),
          isNull(this.schema.alerts.archivedAt),
        ),
      )
      .orderBy(asc(this.schema.alerts.createdAt), asc(this.schema.alerts.alertId));
    return rows.map((r) => this.mapAlertRow(r, now));
  }

  async saveAlert(input: SaveAlertInput, expectedRevision?: number): Promise<AlertRecord> {
    const now = Date.now();
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.alerts)
        .where(
          and(
            eq(this.schema.alerts.websiteId, input.websiteId),
            eq(this.schema.alerts.alertId, input.alertId),
          ),
        )
        .for("update")
        .limit(1);

      if (existing && existing.archivedAt === null) {
        if (expectedRevision !== undefined && existing.definitionRevision !== expectedRevision) {
          throw createConflictError("Alert definition revision conflict.");
        }
        const [updated] = await tx
          .update(this.schema.alerts)
          .set({
            name: input.name,
            trigger: input.trigger,
            goalNamesJson: toJsonb(input.goalNamesJson),
            thresholdJson: toJsonb(input.thresholdJson),
            filtersJson: toJsonb(input.filtersJson),
            destinationType: input.destinationType,
            recipientsJson: toJsonb(input.recipientsJson),
            webhookUrl: input.webhookUrl ?? null,
            webhookSecretEncrypted: input.webhookSecretEncrypted ?? existing.webhookSecretEncrypted,
            subject: input.subject ?? null,
            message: input.message,
            enabled: input.enabled,
            definitionRevision: existing.definitionRevision + 1,
            enabledAt: input.enabled && !existing.enabled ? now : existing.enabledAt,
            updatedAt: now,
          })
          .where(eq(this.schema.alerts.id, existing.id))
          .returning();
        return this.mapAlertRow(updated, now);
      }

      const activeCountRows = await tx
        .select({ id: this.schema.alerts.id })
        .from(this.schema.alerts)
        .where(
          and(
            eq(this.schema.alerts.websiteId, input.websiteId),
            isNull(this.schema.alerts.archivedAt),
          ),
        );
      if (activeCountRows.length >= 25) {
        throw new Error("Maximum of 25 active alerts per website exceeded.");
      }

      const nextDayReset = now + 86_400_000;
      const nextMonthReset = now + 30 * 86_400_000;

      if (existing) {
        const [revived] = await tx
          .update(this.schema.alerts)
          .set({
            name: input.name,
            trigger: input.trigger,
            goalNamesJson: toJsonb(input.goalNamesJson),
            thresholdJson: toJsonb(input.thresholdJson),
            filtersJson: toJsonb(input.filtersJson),
            destinationType: input.destinationType,
            recipientsJson: toJsonb(input.recipientsJson),
            webhookUrl: input.webhookUrl ?? null,
            webhookSecretEncrypted: input.webhookSecretEncrypted ?? null,
            subject: input.subject ?? null,
            message: input.message,
            enabled: input.enabled,
            archivedAt: null,
            definitionRevision: existing.definitionRevision + 1,
            enabledAt: input.enabled ? now : null,
            updatedAt: now,
          })
          .where(eq(this.schema.alerts.id, existing.id))
          .returning();
        return this.mapAlertRow(revived, now);
      }

      const [inserted] = await tx
        .insert(this.schema.alerts)
        .values({
          id: crypto.randomUUID(),
          websiteId: input.websiteId,
          alertId: input.alertId,
          name: input.name,
          trigger: input.trigger,
          goalNamesJson: toJsonb(input.goalNamesJson),
          thresholdJson: toJsonb(input.thresholdJson),
          filtersJson: toJsonb(input.filtersJson),
          destinationType: input.destinationType,
          recipientsJson: toJsonb(input.recipientsJson),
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
          monthlyCountResetAt: nextMonthReset,
          dailyCount: 0,
          dailyCountResetAt: nextDayReset,
          enabledAt: input.enabled ? now : null,
          lastTriggeredAt: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return this.mapAlertRow(inserted, now);
    });
  }

  async deleteAlert(websiteId: string, alertId: string): Promise<{ deleted: boolean }> {
    const now = Date.now();
    const updated = await this.db
      .update(this.schema.alerts)
      .set({ archivedAt: now, enabled: false, updatedAt: now })
      .where(
        and(
          eq(this.schema.alerts.websiteId, websiteId),
          eq(this.schema.alerts.alertId, alertId),
          isNull(this.schema.alerts.archivedAt),
        ),
      )
      .returning({ id: this.schema.alerts.id });
    return { deleted: updated.length > 0 };
  }

  async recordDeliveryIdempotent(
    input: RecordDeliveryInput,
  ): Promise<{ inserted: boolean; delivery: DeliveryRecord }> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.deliveries)
        .where(
          and(
            eq(this.schema.deliveries.websiteId, input.websiteId),
            eq(this.schema.deliveries.dedupKey, input.dedupKey),
          ),
        )
        .for("update")
        .limit(1);
      if (existing) {
        return { inserted: false, delivery: this.mapDeliveryRow(existing) };
      }

      const [inserted] = await tx
        .insert(this.schema.deliveries)
        .values({
          id: crypto.randomUUID(),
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
        })
        .returning();

      const [site] = await tx
        .select()
        .from(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, input.websiteId))
        .for("update")
        .limit(1);

      if (site) {
        const counters = parseDeliveryCounters(site.deliveryCountersJson);
        counters[input.kind].total += 1;
        if (input.status === "sent") counters[input.kind].sent += 1;
        if (input.status === "failed") counters[input.kind].failed += 1;
        await tx
          .update(this.schema.websites)
          .set({ deliveryCountersJson: counters, updatedAt: Date.now() })
          .where(eq(this.schema.websites.websiteId, input.websiteId));
      }

      if (input.alertId) {
        const [alert] = await tx
          .select()
          .from(this.schema.alerts)
          .where(
            and(
              eq(this.schema.alerts.websiteId, input.websiteId),
              eq(this.schema.alerts.alertId, input.alertId),
            ),
          )
          .for("update")
          .limit(1);
        if (alert) {
          const dayReset = input.triggeredAt >= alert.dailyCountResetAt;
          const monthReset = input.triggeredAt >= alert.monthlyCountResetAt;
          await tx
            .update(this.schema.alerts)
            .set({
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
            })
            .where(eq(this.schema.alerts.id, alert.id));
        }
      }

      return { inserted: true, delivery: this.mapDeliveryRow(inserted) };
    });
  }

  async updateDeliveryStatus(
    deliveryId: string,
    status: DeliveryStatus,
    receipt?: { providerMessageId?: string; error?: string },
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(this.schema.deliveries)
        .where(eq(this.schema.deliveries.id, deliveryId))
        .for("update")
        .limit(1);
      if (!existing) return;

      const prevStatus = existing.status as DeliveryStatus;
      const sentDelta = (status === "sent" ? 1 : 0) - (prevStatus === "sent" ? 1 : 0);
      const failedDelta = (status === "failed" ? 1 : 0) - (prevStatus === "failed" ? 1 : 0);
      const now = Date.now();

      await tx
        .update(this.schema.deliveries)
        .set({
          status,
          ...(receipt?.providerMessageId !== undefined
            ? { providerMessageId: receipt.providerMessageId }
            : {}),
          ...(receipt?.error !== undefined ? { error: receipt.error } : {}),
          completedAt:
            status === "sent" || status === "failed" || status === "skipped" ? now : null,
        })
        .where(eq(this.schema.deliveries.id, deliveryId));

      if (sentDelta !== 0 || failedDelta !== 0) {
        const [site] = await tx
          .select()
          .from(this.schema.websites)
          .where(eq(this.schema.websites.websiteId, existing.websiteId))
          .for("update")
          .limit(1);
        if (site) {
          const counters = parseDeliveryCounters(site.deliveryCountersJson);
          const kind = existing.kind as DeliveryKind;
          counters[kind].sent = Math.max(0, counters[kind].sent + sentDelta);
          counters[kind].failed = Math.max(0, counters[kind].failed + failedDelta);
          await tx
            .update(this.schema.websites)
            .set({ deliveryCountersJson: counters, updatedAt: now })
            .where(eq(this.schema.websites.websiteId, existing.websiteId));
        }

        if (existing.alertId) {
          const [alert] = await tx
            .select()
            .from(this.schema.alerts)
            .where(
              and(
                eq(this.schema.alerts.websiteId, existing.websiteId),
                eq(this.schema.alerts.alertId, existing.alertId),
              ),
            )
            .for("update")
            .limit(1);
          if (alert) {
            await tx
              .update(this.schema.alerts)
              .set({
                sentCount: Math.max(0, alert.sentCount + sentDelta),
                failedCount: Math.max(0, alert.failedCount + failedDelta),
                ...(receipt?.error !== undefined ? { lastError: receipt.error } : {}),
                updatedAt: now,
              })
              .where(eq(this.schema.alerts.id, alert.id));
          }
        }
      }
    });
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
        const [alert] = await this.db
          .select({
            sentCount: this.schema.alerts.sentCount,
            failedCount: this.schema.alerts.failedCount,
            deliveryCount: this.schema.alerts.deliveryCount,
          })
          .from(this.schema.alerts)
          .where(
            and(
              eq(this.schema.alerts.websiteId, query.websiteId),
              eq(this.schema.alerts.alertId, query.alertId),
            ),
          )
          .limit(1);
        if (alert) {
          counts = {
            sent: alert.sentCount,
            failed: alert.failedCount,
            total: alert.deliveryCount,
          };
        }
      }
    } else {
      const [site] = await this.db
        .select({ deliveryCountersJson: this.schema.websites.deliveryCountersJson })
        .from(this.schema.websites)
        .where(eq(this.schema.websites.websiteId, query.websiteId))
        .limit(1);
      if (site) {
        const all = parseDeliveryCounters(site.deliveryCountersJson);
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

    const conds: SQL[] = [eq(this.schema.deliveries.websiteId, query.websiteId)];
    if (query.kind !== undefined) conds.push(eq(this.schema.deliveries.kind, query.kind));
    if (query.alertId !== undefined) conds.push(eq(this.schema.deliveries.alertId, query.alertId));
    if (query.status !== undefined) conds.push(eq(this.schema.deliveries.status, query.status));

    if (query.status === "sent") {
      counts = { sent: counts.sent, failed: 0, total: counts.sent };
    } else if (query.status === "failed") {
      counts = { sent: 0, failed: counts.failed, total: counts.failed };
    } else if (query.status !== undefined) {
      const [cntRow] = await this.db
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(this.schema.deliveries)
        .where(and(...conds));
      counts = { sent: 0, failed: 0, total: toNumber(cntRow?.cnt, 0) };
    }

    const limit = Math.max(1, Math.min(query.limit, 100));
    const parsedCursor =
      query.cursor && /^\d+$/.test(query.cursor) ? Number.parseInt(query.cursor, 10) : 0;
    const offset = Math.max(0, query.offset ?? parsedCursor);

    const rows = await this.db
      .select()
      .from(this.schema.deliveries)
      .where(and(...conds))
      .orderBy(desc(this.schema.deliveries.triggeredAt), asc(this.schema.deliveries.dedupKey))
      .limit(limit + 1)
      .offset(offset);

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    return {
      rows: slice.map((r) => this.mapDeliveryRow(r)),
      counts,
      hasMore,
    };
  }

  async getIntegrationConnection(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<IntegrationConnectionRecord | null> {
    const [row] = await this.db
      .select()
      .from(this.schema.integrationConnections)
      .where(
        and(
          eq(this.schema.integrationConnections.websiteId, websiteId),
          eq(this.schema.integrationConnections.provider, provider),
        ),
      )
      .limit(1);
    return row ? this.mapIntegrationRow(row) : null;
  }

  async listIntegrationConnections(
    websiteId: string,
    filter?: { category?: "payment" | "source" },
  ): Promise<IntegrationConnectionRecord[]> {
    const conds: SQL[] = [eq(this.schema.integrationConnections.websiteId, websiteId)];
    if (filter?.category !== undefined) {
      conds.push(eq(this.schema.integrationConnections.category, filter.category));
    }
    const rows = await this.db
      .select()
      .from(this.schema.integrationConnections)
      .where(and(...conds))
      .orderBy(asc(this.schema.integrationConnections.provider));
    return rows.map((r) => this.mapIntegrationRow(r));
  }

  async upsertIntegrationConnection(
    input: UpsertIntegrationConnectionInput,
  ): Promise<IntegrationConnectionRecord> {
    const now = Date.now();
    const [row] = await this.db
      .insert(this.schema.integrationConnections)
      .values({
        id: crypto.randomUUID(),
        websiteId: input.websiteId,
        provider: input.provider,
        category: input.category,
        connected: input.connected,
        credentialsEncryptedJson: input.credentialsEncryptedJson,
        webhookSecretEncrypted: input.webhookSecretEncrypted ?? null,
        configJson: toJsonb(input.configJson),
        currency: input.currency ?? null,
        keyExpiresAt: input.keyExpiresAt ?? null,
        lastSyncedAt: input.lastSyncedAt ?? null,
        lastSyncCursor: input.lastSyncCursor ?? null,
        lastSyncStatus: input.lastSyncStatus ?? null,
        lastSyncError: input.lastSyncError ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          this.schema.integrationConnections.websiteId,
          this.schema.integrationConnections.provider,
        ],
        set: {
          category: input.category,
          connected: input.connected,
          credentialsEncryptedJson: input.credentialsEncryptedJson,
          webhookSecretEncrypted: input.webhookSecretEncrypted ?? null,
          configJson: toJsonb(input.configJson),
          currency: input.currency ?? null,
          keyExpiresAt: input.keyExpiresAt ?? null,
          lastSyncedAt: input.lastSyncedAt ?? null,
          lastSyncCursor: input.lastSyncCursor ?? null,
          lastSyncStatus: input.lastSyncStatus ?? null,
          lastSyncError: input.lastSyncError ?? null,
          updatedAt: now,
        },
      })
      .returning();
    return this.mapIntegrationRow(row);
  }

  async deleteIntegrationConnection(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<{ deleted: boolean }> {
    const deleted = await this.db
      .delete(this.schema.integrationConnections)
      .where(
        and(
          eq(this.schema.integrationConnections.websiteId, websiteId),
          eq(this.schema.integrationConnections.provider, provider),
        ),
      )
      .returning({ id: this.schema.integrationConnections.id });
    return { deleted: deleted.length > 0 };
  }

  async getSearchConsoleRollups(
    websiteId: string,
    query: SearchConsoleQuery,
  ): Promise<SearchConsoleRollupResult> {
    const dateKeys = dateKeysBetween(query.startAt, query.endAtExclusive, query.timezone);
    const windowCond =
      dateKeys.length > 0
        ? or(
            and(
              sql`${this.schema.dailyRollups.endAtExclusive} > ${query.startAt}`,
              sql`${this.schema.dailyRollups.startAt} < ${query.endAtExclusive}`,
            ),
            inArray(this.schema.dailyRollups.dateKey, dateKeys),
          )
        : and(
            sql`${this.schema.dailyRollups.endAtExclusive} > ${query.startAt}`,
            sql`${this.schema.dailyRollups.startAt} < ${query.endAtExclusive}`,
          );
    const rows = await this.db
      .select()
      .from(this.schema.dailyRollups)
      .where(
        and(
          eq(this.schema.dailyRollups.websiteId, websiteId),
          eq(this.schema.dailyRollups.kind, "search_day"),
          windowCond,
        ),
      );

    const kwMap = new Map<
      string,
      { clicks: number; impressions: number; positionSum: number; count: number; estimatedMinor: number }
    >();
    let estimatedThrough: string | undefined;

    for (const row of rows) {
      if (query.searchPath && row.dimensionKey !== query.searchPath) continue;
      const m = parseJsonObject(row.metricsJson);
      const am = parseJsonObject(row.archiveMetricsJson);
      const clicks = toNumber(m.clicks);
      const impressions = toNumber(m.impressions);
      const pos = toNumber(m.position ?? am.position, 0);
      const est = toNumber(m.estimatedMinor ?? am.estimatedMinor, 0);
      if (!estimatedThrough || row.dateKey > estimatedThrough) {
        estimatedThrough = row.dateKey;
      }
      const existing = kwMap.get(row.dimensionValue) ?? {
        clicks: 0,
        impressions: 0,
        positionSum: 0,
        count: 0,
        estimatedMinor: 0,
      };
      existing.clicks += clicks;
      existing.impressions += impressions;
      existing.positionSum += pos * Math.max(1, impressions);
      existing.count += Math.max(1, impressions);
      existing.estimatedMinor += est;
      kwMap.set(row.dimensionValue, existing);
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
    const dateKeys = dateKeysBetween(query.startAt, query.endAtExclusive, query.timezone);
    const rows = await this.db
      .select()
      .from(this.schema.dailyRollups)
      .where(
        and(
          eq(this.schema.dailyRollups.websiteId, websiteId),
          eq(this.schema.dailyRollups.kind, "roas_day"),
          or(
            and(
              sql`${this.schema.dailyRollups.endAtExclusive} > ${query.startAt}`,
              sql`${this.schema.dailyRollups.startAt} < ${query.endAtExclusive}`,
            ),
            dateKeys.length > 0
              ? inArray(this.schema.dailyRollups.dateKey, dateKeys)
              : sql`false`,
          ),
        ),
      );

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

    for (const row of rows) {
      if (query.campaignIds && query.campaignIds.length > 0 && row.dimensionKey === "campaign") {
        if (!query.campaignIds.includes(row.dimensionValue)) continue;
      }
      const m = parseJsonObject(row.metricsJson);
      const am = parseJsonObject(row.archiveMetricsJson);
      const spend = toNumber(m.adSpendMinor);
      const clicks = toNumber(m.clicks);
      const impressions = toNumber(m.impressions);
      const entry = byDate.get(row.dateKey) ?? {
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
          reach: toNumber(am.reach, 0),
          ...(am.purchaseValueMinor !== undefined
            ? { purchaseValueMinor: toNumber(am.purchaseValueMinor) }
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
    const now = Date.now();
    const [row] = await this.db
      .insert(this.schema.importRuns)
      .values({
        id: crypto.randomUUID(),
        websiteId: input.websiteId,
        source: input.source,
        status: "pending",
        startAt: input.startAt,
        endAtExclusive: input.endAtExclusive,
        timezone: input.timezone,
        manifestJson: toJsonb(input.manifestJson) ?? {},
        cursorJson: toJsonb(input.cursorJson) ?? {},
        checksumSha256: input.checksumSha256,
        statsJson: toJsonb(input.statsJson) ?? {},
        startedAt: now,
        completedAt: null,
        error: null,
      })
      .returning();
    return this.mapImportRunRow(row);
  }

  async updateImportRun(
    importRunId: string,
    patch: UpdateImportRunPatch,
  ): Promise<ImportRunRecord> {
    const [updated] = await this.db
      .update(this.schema.importRuns)
      .set({
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.cursorJson !== undefined ? { cursorJson: toJsonb(patch.cursorJson) ?? {} } : {}),
        ...(patch.statsJson !== undefined ? { statsJson: toJsonb(patch.statsJson) ?? {} } : {}),
        ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
      })
      .where(eq(this.schema.importRuns.id, importRunId))
      .returning();
    if (!updated) {
      throw new Error(`Import run not found: ${importRunId}`);
    }
    return this.mapImportRunRow(updated);
  }

  async listImportRuns(websiteId: string): Promise<ImportRunRecord[]> {
    const rows = await this.db
      .select()
      .from(this.schema.importRuns)
      .where(eq(this.schema.importRuns.websiteId, websiteId))
      .orderBy(desc(this.schema.importRuns.startedAt));
    return rows.map((r) => this.mapImportRunRow(r));
  }
}

export class DrizzleAuthUserStore implements AuthUserStore {
  readonly db: DrizzlePgDatabase;
  readonly schema: DataFestPgSchema;

  constructor(db: DrizzlePgDatabase, options?: DrizzleStoreOptions) {
    this.db = db;
    this.schema =
      options?.schema ??
      defineDataFestPgSchema({
        tablePrefix: options?.tablePrefix,
        includeAuthUsers: true,
      });
    if (!this.schema.authUsers) {
      throw new Error("DrizzleAuthUserStore requires schema.authUsers (includeAuthUsers: true).");
    }
  }

  private get table() {
    return this.schema.authUsers!;
  }

  async countAuthUsers(): Promise<number> {
    const [row] = await this.db
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(this.table);
    return toNumber(row?.cnt, 0);
  }

  async createInitialAuthUser(input: UpsertAuthUserInput): Promise<AuthUserRecord> {
    const email = input.email.trim().toLowerCase();
    const now = Date.now();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE ${this.table} IN EXCLUSIVE MODE`);
      const [countRow] = await tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(this.table);
      if (toNumber(countRow?.cnt, 0) > 0) {
        const err = new Error("Initial owner setup is already completed.") as Error & {
          status?: number;
          code?: string;
        };
        err.status = 403;
        err.code = "initial_owner_already_exists";
        throw err;
      }
      const [row] = await tx
        .insert(this.table)
        .values({
          id: crypto.randomUUID(),
          email,
          name: input.name ?? null,
          imageUrl: input.imageUrl ?? null,
          passwordHash: input.passwordHash,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return this.mapRow(row);
    });
  }

  private mapRow(row: NonNullable<typeof this.schema.authUsers>["$inferSelect"]): AuthUserRecord {
    return {
      id: row.id,
      email: row.email,
      name: row.name ?? null,
      imageUrl: row.imageUrl ?? null,
      passwordHash: row.passwordHash,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async upsertAuthUser(input: UpsertAuthUserInput): Promise<AuthUserRecord> {
    const email = input.email.trim().toLowerCase();
    const now = Date.now();
    const [row] = await this.db
      .insert(this.table)
      .values({
        id: crypto.randomUUID(),
        email,
        name: input.name ?? null,
        imageUrl: input.imageUrl ?? null,
        passwordHash: input.passwordHash,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [this.table.email],
        set: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl } : {}),
          passwordHash: input.passwordHash,
          updatedAt: now,
        },
      })
      .returning();
    return this.mapRow(row);
  }

  async getAuthUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const normalized = email.trim().toLowerCase();
    const [row] = await this.db
      .select()
      .from(this.table)
      .where(eq(this.table.email, normalized))
      .limit(1);
    return row ? this.mapRow(row) : null;
  }

  async getAuthUserById(userId: string): Promise<AuthUserRecord | null> {
    const [row] = await this.db
      .select()
      .from(this.table)
      .where(eq(this.table.id, userId))
      .limit(1);
    return row ? this.mapRow(row) : null;
  }

  async updateAuthUser(
    userId: string,
    patch: { name?: string | null; imageUrl?: string | null; passwordHash?: string },
  ): Promise<AuthUserRecord | null> {
    const [row] = await this.db
      .update(this.table)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.imageUrl !== undefined ? { imageUrl: patch.imageUrl } : {}),
        ...(patch.passwordHash !== undefined ? { passwordHash: patch.passwordHash } : {}),
        updatedAt: Date.now(),
      })
      .where(eq(this.table.id, userId))
      .returning();
    return row ? this.mapRow(row) : null;
  }
}

export function createDrizzleAnalyticsStore(
  db: DrizzlePgDatabase,
  options?: DrizzleStoreOptions,
): DrizzleAnalyticsStore {
  return new DrizzleAnalyticsStore(db, options);
}

export function createDrizzleAuthUserStore(
  db: DrizzlePgDatabase,
  options?: DrizzleStoreOptions,
): DrizzleAuthUserStore {
  return new DrizzleAuthUserStore(db, options);
}
