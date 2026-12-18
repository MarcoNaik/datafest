import {
  calendarRange,
  convertMinorWithRate,
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  emptyExclusions,
  evaluateFunnel,
  formatDateInZone,
  reportCalendar,
  SAFE_ATTRIBUTE_KEY_RE,
  stripReservedPublicTraits,
  VisitorOwnershipConflictError,
  type AlertRecord,
  type AnalyticsFilter,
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
  type BreakdownDimension,
  type BreakdownItem,
  type CaptureAttributionSnapshot,
  type CheckoutSnapshotRecord,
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
  type DeliveryListQuery,
  type DeliveryRecord,
  type DeliveryStatus,
  type EventKind,
  type FunnelEvaluatableEvent,
  type FunnelRecord,
  type FunnelWindowQuery,
  type FunnelWindowResult,
  type GoalPropertiesQuery,
  type GoalPropertiesWindowResult,
  type GoalPropertyRow,
  type ImportRunRecord,
  type IntegrationConnectionRecord,
  type IntegrationProviderId,
  type LinkVisitorInput,
  type LiveEvent,
  type LiveVisitor,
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
  type ReportInterval,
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
  type VisitorActivityHeatmapDay,
  type VisitorListQuery,
  type VisitorRecord,
  type VisitorSummaryRow,
  type VisitorTimelineEvent,
  type VisitorTimelineResult,
  type WebsiteMemberRecord,
  type WebsiteRecord,
  type WebsiteRole,
  type WebsiteWithRole,
} from "@datafest/core";
import { randomBytes } from "node:crypto";
import { SqlQueryBuilder, type SqlDialect, type SqlExecutor } from "./dialect";
import {
  asBool,
  asBytes,
  asJsonStr,
  asNullableBool,
  asNullableNum,
  asNullableStr,
  asNum,
  asStr,
  breakdownKeySql,
  buildAsOfFoldedEventsCte,
  buildCohortEventsCte,
  buildEmptySeries,
  buildGoalFilterCondition,
  buildSingleFilterCondition,
  buildSummaryTotals,
  chunkArray,
  convertRollupMetricsCurrency,
  dateKeysForRange,
  decodeDigestBlob,
  deriveEventChannel,
  elapsedSecondsToMsSqlExpr,
  jsonTextExpr,
  mergeArchiveAndLiveBreakdowns,
  normalizeMoneyRows,
  nextUtcDayResetMs,
  nextUtcMonthResetMs,
  parseJsonRecord,
  parseRollupMetrics,
  parseStringArray,
  parseStringRecord,
  sha256Hex,
  visitorAudienceDigestHex,
  type LiveBreakdownVisitorLayer,
  type RawMoneyRow,
} from "./sqlHelpers";

const SQL_BREAKDOWN_DIMENSIONS: readonly BreakdownDimension[] = [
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

function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  const valid = intervals.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of valid) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }
  return merged;
}

function hasSnapshotAttribution(
  attr: CaptureAttributionSnapshot & { externalUserId?: string | null },
): boolean {
  return (
    attr.visitorId != null ||
    attr.sessionId != null ||
    attr.externalUserId != null ||
    attr.entryContext != null ||
    attr.hostname != null ||
    attr.path != null ||
    attr.referrer != null ||
    attr.channel != null ||
    attr.attributionJson != null ||
    attr.dimensionsJson != null
  );
}

function newId(): string {
  return crypto.randomUUID();
}

function randomHex(byteCount: number): string {
  return randomBytes(byteCount).toString("hex");
}

function defaultDeliveryCounters(): DeliveryCounters {
  return {
    alert: { sent: 0, failed: 0, total: 0 },
    weekly_report: { sent: 0, failed: 0, total: 0 },
    spike_report: { sent: 0, failed: 0, total: 0 },
  };
}

function parseDeliveryCounters(raw: string | null | undefined): DeliveryCounters {
  const base = defaultDeliveryCounters();
  if (!raw) return base;
  const obj = parseJsonRecord(raw);
  for (const kind of ["alert", "weekly_report", "spike_report"] as const) {
    const entry = obj[kind];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      base[kind] = {
        sent: asNum(rec.sent, 0),
        failed: asNum(rec.failed, 0),
        total: asNum(rec.total, 0),
      };
    }
  }
  return base;
}

function mapWebsiteRow(row: Record<string, unknown>): WebsiteRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    ownerUserId: asStr(row.owner_user_id),
    domain: asStr(row.domain),
    name: asNullableStr(row.name),
    logoUrl: asNullableStr(row.logo_url),
    trackingId: asStr(row.tracking_id),
    timezone: asStr(row.timezone, DEFAULT_TIMEZONE),
    currency: asStr(row.currency, DEFAULT_CURRENCY),
    kpi: asNullableStr(row.kpi) as WebsiteRecord["kpi"],
    kpiColorScheme: asStr(row.kpi_color_scheme, "Ocean") as WebsiteRecord["kpiColorScheme"],
    revenueMetric: asStr(row.revenue_metric, "net") as WebsiteRecord["revenueMetric"],
    includeRenewalRevenue: asBool(row.include_renewal_revenue),
    isPublicDashboardEnabled: asBool(row.is_public_dashboard_enabled),
    publicShareSlug: asNullableStr(row.public_share_slug),
    publicPasswordHash: asNullableStr(row.public_password_hash),
    publicShareTokenHash: asNullableStr(row.public_share_token_hash),
    isPublicDataEnabled: asBool(row.is_public_data_enabled),
    isCookieless: asBool(row.is_cookieless),
    isAttackModeEnabled: asBool(row.is_attack_mode_enabled),
    allowedHostnamesJson: asStr(row.allowed_hostnames_json, "[]"),
    isAllHostnamesAllowed: asBool(row.is_all_hostnames_allowed),
    exclusionsJson: asStr(row.exclusions_json),
    botSettingsJson: asStr(row.bot_settings_json, "{}"),
    botTokenDigest: asNullableStr(row.bot_token_digest),
    botDisplayToken: asNullableStr(row.bot_display_token),
    botTokenCreatedAt: asNullableNum(row.bot_token_created_at),
    botTokenRevision: asNum(row.bot_token_revision, 0),
    showBotTraffic: asBool(row.show_bot_traffic),
    reportConfigJson: asStr(row.report_config_json),
    goalDefinitionsJson: asStr(row.goal_definitions_json, "{}"),
    mentionKeywordsJson: asStr(row.mention_keywords_json, "[]"),
    integrationPreferencesJson: asStr(row.integration_preferences_json, "{}"),
    deliveryCountersJson: asStr(row.delivery_counters_json),
    rollupCompactedBeforeAt: asNullableNum(row.rollup_compacted_before_at),
    preferencesJson: asStr(row.preferences_json, "{}"),
    preferencesRevision: asNum(row.preferences_revision, 0),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function mapWebsiteMemberRow(row: Record<string, unknown>): WebsiteMemberRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    userId: asNullableStr(row.user_id),
    email: asStr(row.email),
    memberName: asNullableStr(row.member_name),
    memberImageUrl: asNullableStr(row.member_image_url),
    role: asStr(row.role) as WebsiteRole,
    status: asStr(row.status) as WebsiteMemberRecord["status"],
    invitedByUserId: asStr(row.invited_by_user_id),
    invitationTokenHash: asNullableStr(row.invitation_token_hash),
    invitationExpiresAt: asNullableNum(row.invitation_expires_at),
    joinedAt: asNullableNum(row.joined_at),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function mapApiTokenRow(row: Record<string, unknown>): ApiTokenRecord {
  return {
    id: asStr(row.id),
    ownerUserId: asStr(row.owner_user_id),
    createdByUserId: asStr(row.created_by_user_id),
    oauthConsentId: asNullableStr(row.oauth_consent_id),
    scope: asStr(row.scope) as TokenScope,
    websiteId: asNullableStr(row.website_id),
    websiteIdsJson: asStr(row.website_ids_json, "[]"),
    permissionsJson: asStr(row.permissions_json, "[]"),
    name: asNullableStr(row.name),
    keyPrefix: asStr(row.key_prefix),
    displayKey: asStr(row.display_key),
    digest: asStr(row.digest),
    isMobile: asBool(row.is_mobile),
    integrationProvider: asNullableStr(row.integration_provider),
    active: asBool(row.active),
    rateMinute: asNum(row.rate_minute, 0),
    rateCount: asNum(row.rate_count, 0),
    usageCount: asNum(row.usage_count, 0),
    lastUsedAt: asNullableNum(row.last_used_at),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
    revokedAt: asNullableNum(row.revoked_at),
  };
}

function mapAuthSessionRow(row: Record<string, unknown>): AuthSessionRecord {
  return {
    id: asStr(row.id),
    userId: asNullableStr(row.user_id),
    kind: asStr(row.kind) as AuthSessionKind,
    tokenHash: asStr(row.token_hash),
    clientId: asNullableStr(row.client_id),
    clientName: asNullableStr(row.client_name),
    clientSecretHash: asNullableStr(row.client_secret_hash),
    consentId: asNullableStr(row.consent_id),
    tokenFamilyId: asNullableStr(row.token_family_id),
    consumedAt: asNullableNum(row.consumed_at),
    codeChallenge: asNullableStr(row.code_challenge),
    redirectUri: asNullableStr(row.redirect_uri),
    redirectUrisJson: asNullableStr(row.redirect_uris_json),
    resourceUri: asNullableStr(row.resource_uri),
    scopesJson: asNullableStr(row.scopes_json),
    websiteIdsJson: asNullableStr(row.website_ids_json),
    refreshTokenHash: asNullableStr(row.refresh_token_hash),
    consentExpiresAt: asNullableNum(row.consent_expires_at),
    clientRegistrationExpiresAt: asNullableNum(row.client_registration_expires_at),
    idempotencyKey: asNullableStr(row.idempotency_key),
    argsHash: asNullableStr(row.args_hash),
    cachedResultJson: asNullableStr(row.cached_result_json),
    rateCount: asNullableNum(row.rate_count),
    windowStartMs: asNullableNum(row.window_start_ms),
    revokedAt: asNullableNum(row.revoked_at),
    expiresAt: asNum(row.expires_at),
    createdAt: asNum(row.created_at),
  };
}

function mapVisitorRow(row: Record<string, unknown>): VisitorRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    visitorId: asStr(row.visitor_id),
    profileId: asNullableStr(row.profile_id),
    externalUserId: asNullableStr(row.external_user_id),
    identifiedAt: asNullableNum(row.identified_at),
    traitEmail: asNullableStr(row.trait_email),
    traitName: asNullableStr(row.trait_name),
    traitImage: asNullableStr(row.trait_image),
    traitsJson: asNullableStr(row.traits_json),
    firstSeenAt: asNum(row.first_seen_at),
    lastSeenAt: asNum(row.last_seen_at),
    visitCount: asNum(row.visit_count, 0),
    lastCountry: asNullableStr(row.last_country),
    lastRegion: asNullableStr(row.last_region),
    lastCity: asNullableStr(row.last_city),
    lastDevice: asNullableStr(row.last_device),
    lastBrowser: asNullableStr(row.last_browser),
    lastOs: asNullableStr(row.last_os),
    lastReferrer: asNullableStr(row.last_referrer),
    lastChannel: asNullableStr(row.last_channel),
    lastHostname: asNullableStr(row.last_hostname),
    lastPath: asNullableStr(row.last_path),
    adClickIdsJson: asNullableStr(row.ad_click_ids_json),
    richContextJson: asNullableStr(row.rich_context_json),
    importRunId: asNullableStr(row.import_run_id),
    updatedAt: asNum(row.updated_at),
  };
}

function mapCheckoutRow(row: Record<string, unknown>): CheckoutSnapshotRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    checkoutId: asStr(row.checkout_id),
    externalCheckoutRef: asNullableStr(row.external_checkout_ref),
    externalUserId: asNullableStr(row.external_user_id),
    visitorId: asNullableStr(row.visitor_id),
    sessionId: asNullableStr(row.session_id),
    entryContext: asNullableStr(row.entry_context) as CheckoutSnapshotRecord["entryContext"],
    hostname: asNullableStr(row.hostname),
    path: asNullableStr(row.path),
    referrer: asNullableStr(row.referrer),
    channel: asNullableStr(row.channel),
    attributionJson: asNullableStr(row.attribution_json),
    dimensionsJson: asNullableStr(row.dimensions_json),
    createdAt: asNum(row.created_at),
    expiresAt: asNum(row.expires_at),
  };
}

function mapFunnelRow(row: Record<string, unknown>): FunnelRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    funnelId: asStr(row.funnel_id),
    name: asStr(row.name),
    slug: asStr(row.slug),
    stepsJson: asStr(row.steps_json, "[]"),
    sortOrder: asNum(row.sort_order, 0),
    active: asBool(row.active),
    archivedAt: asNullableNum(row.archived_at),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function mapNoteRow(row: Record<string, unknown>): NoteRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    authorUserId: asStr(row.author_user_id),
    authorName: asNullableStr(row.author_name),
    source: asStr(row.source) as NoteRecord["source"],
    externalId: asNullableStr(row.external_id),
    externalUrl: asNullableStr(row.external_url),
    timestamp: asNum(row.timestamp),
    text: asStr(row.text),
    idempotencyKey: asNullableStr(row.idempotency_key),
    initialText: asNullableStr(row.initial_text),
    initialTimestamp: asNullableNum(row.initial_timestamp),
    metadataJson: asNullableStr(row.metadata_json),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function mapAlertRow(row: Record<string, unknown>, nowMs = Date.now()): AlertRecord {
  const dailyResetAt = asNum(row.daily_count_reset_at);
  const monthlyResetAt = asNum(row.monthly_count_reset_at);
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    alertId: asStr(row.alert_id),
    name: asStr(row.name),
    trigger: asStr(row.trigger) as AlertRecord["trigger"],
    goalNamesJson: asNullableStr(row.goal_names_json),
    thresholdJson: asNullableStr(row.threshold_json),
    filtersJson: asNullableStr(row.filters_json),
    destinationType: asStr(row.destination_type) as AlertRecord["destinationType"],
    recipientsJson: asNullableStr(row.recipients_json),
    webhookUrl: asNullableStr(row.webhook_url),
    webhookSecretEncrypted: asNullableStr(row.webhook_secret_encrypted),
    subject: asNullableStr(row.subject),
    message: asStr(row.message),
    enabled: asBool(row.enabled),
    archivedAt: asNullableNum(row.archived_at),
    definitionRevision: asNum(row.definition_revision, 1),
    triggerCount: asNum(row.trigger_count, 0),
    deliveryCount: asNum(row.delivery_count, 0),
    sentCount: asNum(row.sent_count, 0),
    failedCount: asNum(row.failed_count, 0),
    monthlyCount: nowMs >= monthlyResetAt ? 0 : asNum(row.monthly_count, 0),
    monthlyCountResetAt: monthlyResetAt,
    dailyCount: nowMs >= dailyResetAt ? 0 : asNum(row.daily_count, 0),
    dailyCountResetAt: dailyResetAt,
    enabledAt: asNullableNum(row.enabled_at),
    lastTriggeredAt: asNullableNum(row.last_triggered_at),
    lastError: asNullableStr(row.last_error),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function mapDeliveryRow(row: Record<string, unknown>): DeliveryRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    dedupKey: asStr(row.dedup_key),
    kind: asStr(row.kind) as DeliveryRecord["kind"],
    alertId: asNullableStr(row.alert_id),
    alertName: asNullableStr(row.alert_name),
    eventKey: asNullableStr(row.event_key),
    goalName: asNullableStr(row.goal_name),
    visitorId: asNullableStr(row.visitor_id),
    periodKey: asNullableStr(row.period_key),
    recipient: asStr(row.recipient),
    subject: asStr(row.subject),
    body: asStr(row.body),
    status: asStr(row.status) as DeliveryStatus,
    providerMessageId: asNullableStr(row.provider_message_id),
    error: asNullableStr(row.error),
    triggeredAt: asNum(row.triggered_at),
    completedAt: asNullableNum(row.completed_at),
  };
}

function mapIntegrationRow(row: Record<string, unknown>): IntegrationConnectionRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    provider: asStr(row.provider) as IntegrationProviderId,
    category: asStr(row.category) as IntegrationConnectionRecord["category"],
    connected: asBool(row.connected),
    credentialsEncryptedJson: asStr(row.credentials_encrypted_json),
    webhookSecretEncrypted: asNullableStr(row.webhook_secret_encrypted),
    configJson: asNullableStr(row.config_json),
    currency: asNullableStr(row.currency),
    keyExpiresAt: asNullableNum(row.key_expires_at),
    lastSyncedAt: asNullableNum(row.last_synced_at),
    lastSyncCursor: asNullableStr(row.last_sync_cursor),
    lastSyncStatus: asNullableStr(row.last_sync_status),
    lastSyncError: asNullableStr(row.last_sync_error),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function mapImportRunRow(row: Record<string, unknown>): ImportRunRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    source: asStr(row.source) as ImportRunRecord["source"],
    status: asStr(row.status) as ImportRunRecord["status"],
    startAt: asNum(row.start_at),
    endAtExclusive: asNum(row.end_at_exclusive),
    timezone: asStr(row.timezone),
    manifestJson: asStr(row.manifest_json),
    cursorJson: asStr(row.cursor_json),
    checksumSha256: asStr(row.checksum_sha256),
    statsJson: asStr(row.stats_json),
    startedAt: asNum(row.started_at),
    completedAt: asNullableNum(row.completed_at),
    error: asNullableStr(row.error),
  };
}

function mapDailyRollupRow(row: Record<string, unknown>): DailyRollupRecord {
  return {
    id: asStr(row.id),
    websiteId: asStr(row.website_id),
    kind: asStr(row.kind) as DailyRollupKind,
    dateKey: asStr(row.date_key),
    startDateKey: asNullableStr(row.start_date_key),
    endDateKey: asNullableStr(row.end_date_key),
    startAt: asNum(row.start_at),
    endAtExclusive: asNum(row.end_at_exclusive),
    timezone: asStr(row.timezone),
    siteCurrency: asStr(row.site_currency),
    archiveCurrency: asNullableStr(row.archive_currency),
    archiveMetricsJson: asNullableStr(row.archive_metrics_json),
    dimensionKey: asStr(row.dimension_key),
    dimensionValue: asStr(row.dimension_value),
    shardIndex: asNum(row.shard_index, 0),
    chunkIndex: asNum(row.chunk_index, 0),
    metricsJson: asStr(row.metrics_json),
    blobBytes: asBytes(row.blob_bytes),
    importRunId: asNullableStr(row.import_run_id),
    updatedAt: asNum(row.updated_at),
  };
}

function mapAuthUserRow(row: Record<string, unknown>): AuthUserRecord {
  return {
    id: asStr(row.id),
    email: asStr(row.email),
    name: asNullableStr(row.name),
    imageUrl: asNullableStr(row.image_url),
    passwordHash: asStr(row.password_hash),
    createdAt: asNum(row.created_at),
    updatedAt: asNum(row.updated_at),
  };
}

function isWildcardMatch(value: string, pattern: string): boolean {
  if (!pattern.includes("*")) return value.includes(pattern);
  const parts = pattern.split("*");
  let pos = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i === 0 && !pattern.startsWith("*")) {
      if (!value.startsWith(part)) return false;
      pos = part.length;
      continue;
    }
    if (i === parts.length - 1 && !pattern.endsWith("*")) {
      return value.indexOf(part, pos) !== -1 && value.endsWith(part);
    }
    const found = value.indexOf(part, pos);
    if (found < 0) return false;
    pos = found + part.length;
  }
  return true;
}

function createHttpError(message: string, status: number, code?: string): Error {
  const err = new Error(message) as Error & { status?: number; code?: string };
  err.status = status;
  if (code) err.code = code;
  return err;
}

export class SqlAnalyticsStore implements AnalyticsStore {
  constructor(private readonly dialect: SqlDialect) {}

  async ping(): Promise<{ ok: boolean; dialect: "sqlite" | "libsql" | "postgres" }> {
    const row = await this.dialect.queryOne("SELECT 1 AS ok");
    return {
      ok: asNum(row?.ok, 0) === 1,
      dialect: this.dialect.kind,
    };
  }

  private async getWebsiteRow(
    exec: SqlExecutor,
    websiteId: string,
  ): Promise<Record<string, unknown> | null> {
    return exec.queryOne("SELECT * FROM websites WHERE website_id = ?", [websiteId]);
  }

  async createWebsite(input: CreateWebsiteInput): Promise<WebsiteRecord> {
    const now = Date.now();
    const id = newId();
    const websiteId = input.websiteId ?? `dfid_${randomHex(10)}`;
    const trackingId = input.trackingId ?? `dft_${randomHex(10)}`;
    const row: Record<string, unknown> = {
      id,
      website_id: websiteId,
      owner_user_id: input.ownerUserId,
      domain: input.domain.trim().toLowerCase(),
      name: input.name ?? null,
      logo_url: input.logoUrl ?? null,
      tracking_id: trackingId,
      timezone: input.timezone ?? DEFAULT_TIMEZONE,
      currency: (input.currency ?? DEFAULT_CURRENCY).toUpperCase(),
      kpi: input.kpi ?? null,
      kpi_color_scheme: input.kpiColorScheme ?? "Ocean",
      revenue_metric: input.revenueMetric ?? "net",
      include_renewal_revenue: input.includeRenewalRevenue ?? false,
      is_public_dashboard_enabled: false,
      public_share_slug: null,
      public_password_hash: null,
      public_share_token_hash: null,
      is_public_data_enabled: false,
      is_cookieless: input.isCookieless ?? false,
      is_attack_mode_enabled: false,
      allowed_hostnames_json: JSON.stringify(input.allowedHostnames ?? []),
      is_all_hostnames_allowed: input.isAllHostnamesAllowed ?? false,
      exclusions_json: JSON.stringify(emptyExclusions()),
      bot_settings_json: JSON.stringify({}),
      bot_token_digest: null,
      bot_display_token: null,
      bot_token_created_at: null,
      bot_token_revision: 0,
      show_bot_traffic: false,
      report_config_json: JSON.stringify({
        weeklyEnabled: false,
        weeklyRecipients: [],
        spikeEnabled: false,
        spikeThreshold: 100,
        spikeRecipients: [],
      }),
      goal_definitions_json: JSON.stringify({}),
      mention_keywords_json: JSON.stringify([]),
      integration_preferences_json: JSON.stringify({}),
      delivery_counters_json: JSON.stringify(defaultDeliveryCounters()),
      rollup_compacted_before_at: null,
      preferences_json: JSON.stringify({}),
      preferences_revision: 0,
      created_at: now,
      updated_at: now,
    };

    const cols = Object.keys(row);
    const placeholders = cols.map(() => "?").join(", ");
    await this.dialect.execute(
      `INSERT INTO websites (${cols.join(", ")}) VALUES (${placeholders})`,
      cols.map((c) => row[c]),
    );
    return mapWebsiteRow(row);
  }

  async getWebsiteById(websiteId: string): Promise<WebsiteRecord | null> {
    const row = await this.getWebsiteRow(this.dialect, websiteId);
    return row ? mapWebsiteRow(row) : null;
  }

  async getWebsiteByTrackingId(trackingId: string): Promise<WebsiteRecord | null> {
    const row = await this.dialect.queryOne("SELECT * FROM websites WHERE tracking_id = ?", [
      trackingId,
    ]);
    return row ? mapWebsiteRow(row) : null;
  }

  async getWebsiteByDomain(domain: string): Promise<WebsiteRecord | null> {
    const row = await this.dialect.queryOne("SELECT * FROM websites WHERE LOWER(domain) = ?", [
      domain.trim().toLowerCase(),
    ]);
    return row ? mapWebsiteRow(row) : null;
  }

  async getWebsiteBySlug(slug: string): Promise<WebsiteRecord | null> {
    const row = await this.dialect.queryOne("SELECT * FROM websites WHERE public_share_slug = ?", [
      slug,
    ]);
    return row ? mapWebsiteRow(row) : null;
  }

  async listWebsitesForUser(userId: string): Promise<WebsiteWithRole[]> {
    const rows = await this.dialect.queryAll(
      `SELECT w.*,
              CASE
                WHEN w.owner_user_id = ? THEN 'owner'
                ELSE m.role
              END AS resolved_role
       FROM websites w
       LEFT JOIN website_members m
         ON m.website_id = w.website_id AND m.user_id = ? AND m.status = 'active'
       WHERE w.owner_user_id = ? OR (m.user_id = ? AND m.status = 'active')
       ORDER BY w.created_at ASC`,
      [userId, userId, userId, userId],
    );
    return rows.map((row) => ({
      ...mapWebsiteRow(row),
      role: asStr(row.resolved_role, "viewer") as WebsiteRole,
    }));
  }

  async updateWebsite(
    websiteId: string,
    patch: UpdateWebsitePatch,
    expectedRevision?: number,
  ): Promise<WebsiteRecord> {
    return this.dialect.withTransaction(async (tx) => {
      const existing = await this.getWebsiteRow(tx, websiteId);
      if (!existing) {
        throw createHttpError("Website not found.", 404, "not_found");
      }
      const currentRev = asNum(existing.preferences_revision, 0);
      if (expectedRevision !== undefined && currentRev !== expectedRevision) {
        throw createHttpError("Website revision conflict.", 409, "revision_conflict");
      }

      const now = Date.now();
      const sets: string[] = [];
      const params: unknown[] = [];
      const add = (col: string, val: unknown) => {
        sets.push(`${col} = ?`);
        params.push(val);
      };

      if (patch.domain !== undefined) add("domain", patch.domain.trim().toLowerCase());
      if (patch.name !== undefined) add("name", patch.name);
      if (patch.logoUrl !== undefined) add("logo_url", patch.logoUrl);
      if (patch.timezone !== undefined) add("timezone", patch.timezone);
      if (patch.currency !== undefined) add("currency", patch.currency.toUpperCase());
      if (patch.kpi !== undefined) add("kpi", patch.kpi);
      if (patch.kpiColorScheme !== undefined) add("kpi_color_scheme", patch.kpiColorScheme);
      if (patch.revenueMetric !== undefined) add("revenue_metric", patch.revenueMetric);
      if (patch.includeRenewalRevenue !== undefined)
        add("include_renewal_revenue", patch.includeRenewalRevenue);
      if (patch.isPublicDashboardEnabled !== undefined)
        add("is_public_dashboard_enabled", patch.isPublicDashboardEnabled);
      if (patch.publicShareSlug !== undefined)
        add("public_share_slug", patch.publicShareSlug || null);
      if (patch.publicPasswordHash !== undefined)
        add("public_password_hash", patch.publicPasswordHash);
      if (patch.publicShareTokenHash !== undefined)
        add("public_share_token_hash", patch.publicShareTokenHash);
      if (patch.isPublicDataEnabled !== undefined)
        add("is_public_data_enabled", patch.isPublicDataEnabled);
      if (patch.isCookieless !== undefined) add("is_cookieless", patch.isCookieless);
      if (patch.isAttackModeEnabled !== undefined)
        add("is_attack_mode_enabled", patch.isAttackModeEnabled);
      if (patch.allowedHostnamesJson !== undefined)
        add("allowed_hostnames_json", patch.allowedHostnamesJson);
      if (patch.isAllHostnamesAllowed !== undefined)
        add("is_all_hostnames_allowed", patch.isAllHostnamesAllowed);
      if (patch.exclusionsJson !== undefined) add("exclusions_json", patch.exclusionsJson);
      if (patch.botSettingsJson !== undefined) add("bot_settings_json", patch.botSettingsJson);
      if (patch.showBotTraffic !== undefined) add("show_bot_traffic", patch.showBotTraffic);
      if (patch.reportConfigJson !== undefined) add("report_config_json", patch.reportConfigJson);
      if (patch.goalDefinitionsJson !== undefined)
        add("goal_definitions_json", patch.goalDefinitionsJson);
      if (patch.mentionKeywordsJson !== undefined)
        add("mention_keywords_json", patch.mentionKeywordsJson);
      if (patch.integrationPreferencesJson !== undefined)
        add("integration_preferences_json", patch.integrationPreferencesJson);
      if (patch.rollupCompactedBeforeAt !== undefined)
        add("rollup_compacted_before_at", patch.rollupCompactedBeforeAt);
      if (patch.preferencesJson !== undefined) add("preferences_json", patch.preferencesJson);

      add("preferences_revision", currentRev + 1);
      add("updated_at", now);

      params.push(websiteId);
      if (expectedRevision !== undefined) {
        params.push(expectedRevision);
        const res = await tx.execute(
          `UPDATE websites SET ${sets.join(", ")} WHERE website_id = ? AND preferences_revision = ?`,
          params,
        );
        if (res.rowCount === 0) {
          throw createHttpError("Website revision conflict.", 409, "revision_conflict");
        }
      } else {
        await tx.execute(`UPDATE websites SET ${sets.join(", ")} WHERE website_id = ?`, params);
      }

      const updated = await this.getWebsiteRow(tx, websiteId);
      return mapWebsiteRow(updated!);
    });
  }

  async deleteWebsite(websiteId: string): Promise<{ deleted: boolean }> {
    return this.dialect.withTransaction(async (tx) => {
      const existing = await this.getWebsiteRow(tx, websiteId);
      if (!existing) return { deleted: false };
      for (const table of [
        "event_contexts",
        "events",
        "visitor_sessions",
        "visitors",
        "checkouts",
        "funnels",
        "notes",
        "deliveries",
        "alerts",
        "integration_connections",
        "import_runs",
        "daily_rollups",
        "website_members",
        "api_tokens",
      ]) {
        await tx.execute(`DELETE FROM ${table} WHERE website_id = ?`, [websiteId]);
      }
      const res = await tx.execute("DELETE FROM websites WHERE website_id = ?", [websiteId]);
      return { deleted: res.rowCount > 0 };
    });
  }

  async listWebsiteMembers(websiteId: string): Promise<WebsiteMemberRecord[]> {
    const rows = await this.dialect.queryAll(
      "SELECT * FROM website_members WHERE website_id = ? ORDER BY created_at ASC",
      [websiteId],
    );
    return rows.map(mapWebsiteMemberRow);
  }

  async upsertWebsiteMember(input: UpsertWebsiteMemberInput): Promise<WebsiteMemberRecord> {
    const email = input.email.trim().toLowerCase();
    const now = Date.now();
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT * FROM website_members WHERE website_id = ? AND email = ?",
        [input.websiteId, email],
      );
      if (existing) {
        await tx.execute(
          `UPDATE website_members
           SET user_id = ?, member_name = ?, member_image_url = ?, role = ?, status = ?,
               invited_by_user_id = ?, invitation_token_hash = ?, invitation_expires_at = ?,
               joined_at = ?, updated_at = ?
           WHERE id = ?`,
          [
            input.userId ?? asNullableStr(existing.user_id),
            input.memberName ?? asNullableStr(existing.member_name),
            input.memberImageUrl ?? asNullableStr(existing.member_image_url),
            input.role,
            input.status,
            input.invitedByUserId,
            input.invitationTokenHash ?? null,
            input.invitationExpiresAt ?? null,
            input.joinedAt ?? asNullableNum(existing.joined_at),
            now,
            existing.id,
          ],
        );
        const updated = await tx.queryOne("SELECT * FROM website_members WHERE id = ?", [
          existing.id,
        ]);
        return mapWebsiteMemberRow(updated!);
      }

      const id = newId();
      await tx.execute(
        `INSERT INTO website_members (
           id, website_id, user_id, email, member_name, member_image_url, role, status,
           invited_by_user_id, invitation_token_hash, invitation_expires_at, joined_at,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.websiteId,
          input.userId ?? null,
          email,
          input.memberName ?? null,
          input.memberImageUrl ?? null,
          input.role,
          input.status,
          input.invitedByUserId,
          input.invitationTokenHash ?? null,
          input.invitationExpiresAt ?? null,
          input.joinedAt ?? null,
          now,
          now,
        ],
      );
      const inserted = await tx.queryOne("SELECT * FROM website_members WHERE id = ?", [id]);
      return mapWebsiteMemberRow(inserted!);
    });
  }

  async findWebsiteInvitationByTokenHash(tokenHash: string): Promise<WebsiteMemberRecord | null> {
    const row = await this.dialect.queryOne(
      "SELECT * FROM website_members WHERE invitation_token_hash = ? AND status = 'pending'",
      [tokenHash],
    );
    return row ? mapWebsiteMemberRow(row) : null;
  }

  async activateWebsiteInvitation(input: {
    tokenHash: string;
    userId: string;
    nowMs: number;
  }): Promise<WebsiteMemberRecord | null> {
    return this.dialect.withTransaction(async (tx) => {
      const row = await tx.queryOne(
        "SELECT * FROM website_members WHERE invitation_token_hash = ? AND status = 'pending'",
        [input.tokenHash],
      );
      if (!row) return null;
      const exp = asNullableNum(row.invitation_expires_at);
      if (exp === null || exp <= 0 || exp <= input.nowMs) return null;

      await tx.execute(
        `UPDATE website_members
         SET status = 'active', user_id = ?, joined_at = ?, invitation_token_hash = NULL,
             invitation_expires_at = NULL, updated_at = ?
         WHERE id = ? AND status = 'pending'`,
        [input.userId, input.nowMs, input.nowMs, row.id],
      );
      const updated = await tx.queryOne("SELECT * FROM website_members WHERE id = ?", [row.id]);
      return updated ? mapWebsiteMemberRow(updated) : null;
    });
  }

  async removeWebsiteMember(
    websiteId: string,
    userIdOrEmail: string,
  ): Promise<{ removed: boolean }> {
    const normalized = userIdOrEmail.trim().toLowerCase();
    const res = await this.dialect.execute(
      "DELETE FROM website_members WHERE website_id = ? AND (user_id = ? OR LOWER(email) = ?)",
      [websiteId, userIdOrEmail, normalized],
    );
    return { removed: res.rowCount > 0 };
  }

  async createApiToken(input: CreateApiTokenInput): Promise<ApiTokenRecord> {
    const now = Date.now();
    const id = newId();
    const websiteIdsJson = JSON.stringify(input.websiteIds);
    const permissionsJson = JSON.stringify(input.permissions);
    await this.dialect.execute(
      `INSERT INTO api_tokens (
         id, owner_user_id, created_by_user_id, oauth_consent_id, scope, website_id,
         website_ids_json, permissions_json, name, key_prefix, display_key, digest,
         is_mobile, integration_provider, active, rate_minute, rate_count, usage_count,
         last_used_at, created_at, updated_at, revoked_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, ?, ?, NULL)`,
      [
        id,
        input.ownerUserId,
        input.createdByUserId,
        input.oauthConsentId ?? null,
        input.scope,
        input.websiteId ?? null,
        websiteIdsJson,
        permissionsJson,
        input.name ?? null,
        input.keyPrefix,
        input.displayKey,
        input.digest,
        input.isMobile ?? false,
        input.integrationProvider ?? null,
        true,
        now,
        now,
      ],
    );
    const created = await this.dialect.queryOne("SELECT * FROM api_tokens WHERE id = ?", [id]);
    return mapApiTokenRow(created!);
  }

  async findApiTokenByDigest(digest: string): Promise<ApiTokenRecord | null> {
    const row = await this.dialect.queryOne("SELECT * FROM api_tokens WHERE digest = ?", [digest]);
    return row ? mapApiTokenRow(row) : null;
  }

  async listApiTokens(filter: {
    ownerUserId: string;
    scope?: TokenScope;
    websiteId?: string;
    oauthConsentId?: string;
  }): Promise<ApiTokenRecord[]> {
    const qb = new SqlQueryBuilder();
    const trueLit = this.dialect.flavor === "postgres" ? "TRUE" : "1";
    qb.append(
      `SELECT * FROM api_tokens WHERE owner_user_id = ? AND active = ${trueLit}`,
      filter.ownerUserId,
    );
    if (filter.scope !== undefined) qb.append("AND scope = ?", filter.scope);
    if (filter.websiteId !== undefined) qb.append("AND website_id = ?", filter.websiteId);
    if (filter.oauthConsentId !== undefined) {
      qb.append("AND oauth_consent_id = ?", filter.oauthConsentId);
    }
    qb.append("ORDER BY created_at DESC");
    const built = qb.build();
    const rows = await this.dialect.queryAll(built.sql, built.params);
    return rows.map(mapApiTokenRow);
  }

  async rotateApiToken(
    websiteId: string,
    tokenId: string,
    ownerUserId: string,
    replacement: RotateApiTokenInput,
  ): Promise<ApiTokenRecord | null> {
    return this.dialect.withTransaction(async (tx) => {
      const trueLit = tx.flavor === "postgres" ? "TRUE" : "1";
      const existing = await tx.queryOne(
        `SELECT * FROM api_tokens WHERE id = ? AND owner_user_id = ? AND website_id = ? AND active = ${trueLit}`,
        [tokenId, ownerUserId, websiteId],
      );
      if (!existing) return null;
      await tx.execute(
        `UPDATE api_tokens
         SET key_prefix = ?, display_key = ?, digest = ?, updated_at = ?
         WHERE id = ? AND active = ${trueLit}`,
        [
          replacement.keyPrefix,
          replacement.displayKey,
          replacement.digest,
          replacement.nowMs,
          tokenId,
        ],
      );
      const updated = await tx.queryOne("SELECT * FROM api_tokens WHERE id = ?", [tokenId]);
      return updated ? mapApiTokenRow(updated) : null;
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
    return this.dialect.withTransaction(async (tx) => {
      const site = await this.getWebsiteRow(tx, websiteId);
      if (!site) {
        throw createHttpError("Website not found.", 404, "not_found");
      }
      const currentRev = asNum(site.bot_token_revision, 0);
      const currentDigest = asNullableStr(site.bot_token_digest);
      if (input.expectedRevision !== undefined && currentRev !== input.expectedRevision) {
        return { status: "conflict" };
      }
      if (input.previousDigest !== undefined && currentDigest !== input.previousDigest) {
        return { status: "conflict" };
      }
      const res = await tx.execute(
        `UPDATE websites
         SET bot_token_digest = ?, bot_display_token = ?, bot_token_created_at = ?,
             bot_token_revision = bot_token_revision + 1, updated_at = ?
         WHERE website_id = ? AND bot_token_revision = ?`,
        [
          input.digest,
          input.displayToken,
          input.digest === null ? null : input.createdAt,
          input.createdAt,
          websiteId,
          currentRev,
        ],
      );
      if (res.rowCount === 0) {
        return { status: "conflict" };
      }
      return { status: "rotated", revision: currentRev + 1 };
    });
  }

  async updateApiTokenPermissions(
    tokenId: string,
    ownerUserId: string,
    permissions: string[],
  ): Promise<ApiTokenRecord | null> {
    return this.dialect.withTransaction(async (tx) => {
      const trueLit = tx.flavor === "postgres" ? "TRUE" : "1";
      const now = Date.now();
      const res = await tx.execute(
        `UPDATE api_tokens SET permissions_json = ?, updated_at = ?
         WHERE id = ? AND owner_user_id = ? AND active = ${trueLit}`,
        [JSON.stringify(permissions), now, tokenId, ownerUserId],
      );
      if (res.rowCount === 0) return null;
      const updated = await tx.queryOne("SELECT * FROM api_tokens WHERE id = ?", [tokenId]);
      return updated ? mapApiTokenRow(updated) : null;
    });
  }

  async revokeApiToken(tokenId: string, ownerUserId: string): Promise<{ revoked: boolean }> {
    const now = Date.now();
    const trueLit = this.dialect.flavor === "postgres" ? "TRUE" : "1";
    const res = await this.dialect.execute(
      `UPDATE api_tokens SET active = ?, revoked_at = ?, updated_at = ?
       WHERE id = ? AND owner_user_id = ? AND active = ${trueLit}`,
      [false, now, now, tokenId, ownerUserId],
    );
    return { revoked: res.rowCount > 0 };
  }

  async revokeWebsiteTokensForUser(
    websiteId: string,
    userId: string,
  ): Promise<{ revokedCount: number }> {
    const now = Date.now();
    const trueLit = this.dialect.flavor === "postgres" ? "TRUE" : "1";
    const res = await this.dialect.execute(
      `UPDATE api_tokens SET active = ?, revoked_at = ?, updated_at = ?
       WHERE website_id = ? AND (owner_user_id = ? OR created_by_user_id = ?) AND active = ${trueLit}`,
      [false, now, now, websiteId, userId, userId],
    );
    return { revokedCount: res.rowCount };
  }

  async consumeTokenRateLimit(
    tokenId: string,
    limitPerMinute: number,
    nowMs: number,
  ): Promise<RateLimitDecision> {
    const minute = Math.floor(nowMs / 60_000);
    const resetAtMs = (minute + 1) * 60_000;
    return this.dialect.withTransaction(async (tx) => {
      const row = await tx.queryOne(
        "SELECT rate_minute, rate_count FROM api_tokens WHERE id = ?",
        [tokenId],
      );
      if (!row) {
        return {
          allowed: false,
          limit: limitPerMinute,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
        };
      }
      const prevMinute = asNum(row.rate_minute, 0);
      const prevCount = asNum(row.rate_count, 0);
      if (prevMinute !== minute) {
        await tx.execute(
          `UPDATE api_tokens
           SET rate_minute = ?, rate_count = 1, usage_count = usage_count + 1, last_used_at = ?, updated_at = ?
           WHERE id = ?`,
          [minute, nowMs, nowMs, tokenId],
        );
        return {
          allowed: limitPerMinute > 0,
          limit: limitPerMinute,
          remaining: Math.max(0, limitPerMinute - 1),
          resetAtMs,
          retryAfterSeconds: 0,
        };
      }
      if (prevCount >= limitPerMinute) {
        return {
          allowed: false,
          limit: limitPerMinute,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
        };
      }
      await tx.execute(
        `UPDATE api_tokens
         SET rate_count = rate_count + 1, usage_count = usage_count + 1, last_used_at = ?, updated_at = ?
         WHERE id = ?`,
        [nowMs, nowMs, tokenId],
      );
      return {
        allowed: true,
        limit: limitPerMinute,
        remaining: Math.max(0, limitPerMinute - (prevCount + 1)),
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
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT id, rate_count, window_start_ms FROM auth_sessions WHERE token_hash = ? AND kind = 'rate_limit'",
        [tokenHash],
      );
      if (!existing) {
        const resetAtMs = nowMs + windowMs;
        await tx.execute(
          `INSERT INTO auth_sessions (
             id, kind, token_hash, rate_count, window_start_ms, expires_at, created_at
           ) VALUES (?, 'rate_limit', ?, 1, ?, ?, ?)`,
          [newId(), tokenHash, nowMs, resetAtMs, nowMs],
        );
        return {
          allowed: limit > 0,
          limit,
          remaining: Math.max(0, limit - 1),
          resetAtMs,
          retryAfterSeconds: 0,
        };
      }
      const winStart = asNullableNum(existing.window_start_ms);
      const count = asNum(existing.rate_count, 0);
      if (winStart === null || nowMs >= winStart + windowMs) {
        const resetAtMs = nowMs + windowMs;
        await tx.execute(
          `UPDATE auth_sessions
           SET rate_count = 1, window_start_ms = ?, expires_at = ?, revoked_at = NULL
           WHERE id = ?`,
          [nowMs, resetAtMs, existing.id],
        );
        return {
          allowed: limit > 0,
          limit,
          remaining: Math.max(0, limit - 1),
          resetAtMs,
          retryAfterSeconds: 0,
        };
      }
      const resetAtMs = winStart + windowMs;
      if (count >= limit) {
        return {
          allowed: false,
          limit,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
        };
      }
      await tx.execute("UPDATE auth_sessions SET rate_count = rate_count + 1 WHERE id = ?", [
        existing.id,
      ]);
      return {
        allowed: true,
        limit,
        remaining: Math.max(0, limit - (count + 1)),
        resetAtMs,
        retryAfterSeconds: 0,
      };
    });
  }

  async saveAuthSession(input: SaveAuthSessionInput): Promise<AuthSessionRecord> {
    const id = newId();
    const createdAt = Date.now();
    await this.dialect.execute(
      `INSERT INTO auth_sessions (
         id, user_id, kind, token_hash, client_id, client_name, client_secret_hash,
         consent_id, token_family_id, consumed_at, code_challenge, redirect_uri,
         redirect_uris_json, resource_uri, scopes_json, website_ids_json,
         refresh_token_hash, consent_expires_at, client_registration_expires_at,
         idempotency_key, args_hash, cached_result_json, rate_count, window_start_ms,
         revoked_at, expires_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [
        id,
        input.userId ?? null,
        input.kind,
        input.tokenHash,
        input.clientId ?? null,
        input.clientName ?? null,
        input.clientSecretHash ?? null,
        input.consentId ?? null,
        input.tokenFamilyId ?? null,
        input.consumedAt ?? null,
        input.codeChallenge ?? null,
        input.redirectUri ?? null,
        input.redirectUrisJson ?? null,
        input.resourceUri ?? null,
        input.scopesJson ?? null,
        input.websiteIdsJson ?? null,
        input.refreshTokenHash ?? null,
        input.consentExpiresAt ?? null,
        input.clientRegistrationExpiresAt ?? null,
        input.idempotencyKey ?? null,
        input.argsHash ?? null,
        input.cachedResultJson ?? null,
        input.rateCount ?? null,
        input.windowStartMs ?? null,
        input.expiresAt,
        createdAt,
      ],
    );
    const saved = await this.dialect.queryOne("SELECT * FROM auth_sessions WHERE id = ?", [id]);
    return mapAuthSessionRow(saved!);
  }

  async findAuthSessionByTokenHash(
    tokenHash: string,
    kind?: AuthSessionKind,
  ): Promise<AuthSessionRecord | null> {
    const row = kind
      ? await this.dialect.queryOne(
          "SELECT * FROM auth_sessions WHERE token_hash = ? AND kind = ?",
          [tokenHash, kind],
        )
      : await this.dialect.queryOne("SELECT * FROM auth_sessions WHERE token_hash = ?", [
          tokenHash,
        ]);
    return row ? mapAuthSessionRow(row) : null;
  }

  async listAuthSessionsByUserOrClient(filter: {
    userId?: string;
    clientId?: string;
    kind?: AuthSessionKind;
  }): Promise<AuthSessionRecord[]> {
    const qb = new SqlQueryBuilder();
    qb.append("SELECT * FROM auth_sessions WHERE 1 = 1");
    if (filter.userId !== undefined) qb.append("AND user_id = ?", filter.userId);
    if (filter.clientId !== undefined) qb.append("AND client_id = ?", filter.clientId);
    if (filter.kind !== undefined) qb.append("AND kind = ?", filter.kind);
    qb.append("ORDER BY created_at DESC");
    const built = qb.build();
    const rows = await this.dialect.queryAll(built.sql, built.params);
    return rows.map(mapAuthSessionRow);
  }

  private async cascadeRevokeOAuth(
    tx: SqlExecutor,
    nowMs: number,
    consentId: string | null,
    tokenFamilyId: string | null,
  ): Promise<void> {
    if (tokenFamilyId) {
      await tx.execute(
        "UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE token_family_id = ?",
        [nowMs, tokenFamilyId],
      );
    }
    if (consentId) {
      await tx.execute(
        "UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE consent_id = ?",
        [nowMs, consentId],
      );
      await tx.execute(
        "UPDATE api_tokens SET active = ?, revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE oauth_consent_id = ?",
        [false, nowMs, nowMs, consentId],
      );
    }
  }

  async consumeOAuthCode(
    codeHash: string,
    nowMs: number,
  ): Promise<{
    status: "ok" | "consumed_reuse" | "expired" | "missing";
    session?: AuthSessionRecord;
  }> {
    return this.dialect.withTransaction(async (tx) => {
      const lockSuffix = this.dialect.flavor === "postgres" ? " FOR UPDATE" : "";
      const row = await tx.queryOne(
        `SELECT * FROM auth_sessions WHERE token_hash = ? AND kind = 'oauth_code'${lockSuffix}`,
        [codeHash],
      );
      if (!row) return { status: "missing" };
      const session = mapAuthSessionRow(row);
      if (session.revokedAt != null || session.consumedAt != null) {
        await this.cascadeRevokeOAuth(
          tx,
          nowMs,
          session.consentId ?? null,
          session.tokenFamilyId ?? null,
        );
        return { status: "consumed_reuse", session };
      }
      if (session.expiresAt <= nowMs) {
        return { status: "expired", session };
      }
      await tx.execute("UPDATE auth_sessions SET consumed_at = ? WHERE id = ?", [
        nowMs,
        session.id,
      ]);
      const updated = await tx.queryOne("SELECT * FROM auth_sessions WHERE id = ?", [session.id]);
      return { status: "ok", session: mapAuthSessionRow(updated!) };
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
    return this.dialect.withTransaction(async (tx) => {
      const lockSuffix = this.dialect.flavor === "postgres" ? " FOR UPDATE" : "";
      const row = await tx.queryOne(
        `SELECT * FROM auth_sessions WHERE token_hash = ? AND kind = 'oauth_refresh'${lockSuffix}`,
        [input.refreshTokenHash],
      );
      if (!row) return { status: "missing" };
      const current = mapAuthSessionRow(row);
      if (current.revokedAt != null || current.consumedAt != null) {
        await this.cascadeRevokeOAuth(
          tx,
          input.nowMs,
          current.consentId ?? null,
          current.tokenFamilyId ?? null,
        );
        return { status: "reused_revoked" };
      }
      if (
        current.expiresAt <= input.nowMs ||
        (current.consentExpiresAt != null && current.consentExpiresAt <= input.nowMs)
      ) {
        return { status: "expired" };
      }

      await tx.execute("UPDATE auth_sessions SET consumed_at = ? WHERE id = ?", [
        input.nowMs,
        current.id,
      ]);

      const accessId = newId();
      const refreshId = newId();
      const insertSql = `INSERT INTO auth_sessions (
         id, user_id, kind, token_hash, client_id, client_name, client_secret_hash,
         consent_id, token_family_id, consumed_at, code_challenge, redirect_uri,
         redirect_uris_json, resource_uri, scopes_json, website_ids_json,
         refresh_token_hash, consent_expires_at, client_registration_expires_at,
         idempotency_key, args_hash, cached_result_json, rate_count, window_start_ms,
         revoked_at, expires_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`;

      await tx.execute(insertSql, [
        accessId,
        current.userId ?? null,
        "oauth_token",
        input.newAccessTokenHash,
        current.clientId ?? null,
        current.clientName ?? null,
        current.consentId ?? null,
        current.tokenFamilyId ?? null,
        current.resourceUri ?? null,
        current.scopesJson ?? null,
        current.websiteIdsJson ?? null,
        input.newRefreshTokenHash,
        current.consentExpiresAt ?? null,
        input.accessExpiresAt,
        input.nowMs,
      ]);

      await tx.execute(insertSql, [
        refreshId,
        current.userId ?? null,
        "oauth_refresh",
        input.newRefreshTokenHash,
        current.clientId ?? null,
        current.clientName ?? null,
        current.consentId ?? null,
        current.tokenFamilyId ?? null,
        current.resourceUri ?? null,
        current.scopesJson ?? null,
        current.websiteIdsJson ?? null,
        null,
        current.consentExpiresAt ?? null,
        input.refreshExpiresAt,
        input.nowMs,
      ]);

      const accessRow = await tx.queryOne("SELECT * FROM auth_sessions WHERE id = ?", [accessId]);
      const refreshRow = await tx.queryOne("SELECT * FROM auth_sessions WHERE id = ?", [refreshId]);
      return {
        status: "ok",
        accessSession: mapAuthSessionRow(accessRow!),
        refreshSession: mapAuthSessionRow(refreshRow!),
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
    const qb = new SqlQueryBuilder();
    const now = Date.now();
    qb.append("UPDATE auth_sessions SET revoked_at = ? WHERE revoked_at IS NULL", now);
    let hasFilter = false;
    if (filter.sessionId !== undefined) {
      qb.append("AND id = ?", filter.sessionId);
      hasFilter = true;
    }
    if (filter.tokenHash !== undefined) {
      qb.append("AND token_hash = ?", filter.tokenHash);
      hasFilter = true;
    }
    if (filter.userId !== undefined) {
      qb.append("AND user_id = ?", filter.userId);
      hasFilter = true;
    }
    if (filter.clientId !== undefined) {
      qb.append("AND client_id = ?", filter.clientId);
      hasFilter = true;
    }
    if (filter.consentId !== undefined) {
      qb.append("AND consent_id = ?", filter.consentId);
      hasFilter = true;
    }
    if (filter.tokenFamilyId !== undefined) {
      qb.append("AND token_family_id = ?", filter.tokenFamilyId);
      hasFilter = true;
    }
    if (!hasFilter) return { revokedCount: 0 };

    return this.dialect.withTransaction(async (tx) => {
      const built = qb.build();
      const res = await tx.execute(built.sql, built.params);
      if (filter.consentId !== undefined) {
        await tx.execute(
          "UPDATE api_tokens SET active = ?, revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE oauth_consent_id = ?",
          [false, now, now, filter.consentId],
        );
      }
      return { revokedCount: res.rowCount };
    });
  }

  async recordOAuthWriteIdempotency(input: OAuthWriteIdempotencyInput): Promise<{
    status: "recorded" | "replay" | "conflict";
    cachedResultJson?: string;
  }> {
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        `SELECT * FROM auth_sessions
         WHERE kind = 'oauth_write_idempotency'
           AND user_id = ? AND client_id = ? AND consent_id = ? AND idempotency_key = ?`,
        [input.userId, input.clientId, input.consentId, input.idempotencyKey],
      );
      const tokenHash = `idem:${sha256Hex(`${input.userId}:${input.clientId}:${input.consentId}:${input.idempotencyKey}`)}`;
      if (existing) {
        if (asNum(existing.expires_at, 0) > input.nowMs) {
          if (asNullableStr(existing.args_hash) === input.argsHash) {
            return {
              status: "replay",
              cachedResultJson: asNullableStr(existing.cached_result_json) ?? undefined,
            };
          }
          return { status: "conflict" };
        }
        await tx.execute(
          `UPDATE auth_sessions
           SET token_hash = ?, args_hash = ?, cached_result_json = ?, expires_at = ?, created_at = ?
           WHERE id = ?`,
          [tokenHash, input.argsHash, input.cachedResultJson, input.expiresAt, input.nowMs, existing.id],
        );
        return { status: "recorded" };
      }

      await tx.execute(
        `INSERT INTO auth_sessions (
           id, user_id, kind, token_hash, client_id, consent_id, idempotency_key,
           args_hash, cached_result_json, expires_at, created_at
         ) VALUES (?, ?, 'oauth_write_idempotency', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newId(),
          input.userId,
          tokenHash,
          input.clientId,
          input.consentId,
          input.idempotencyKey,
          input.argsHash,
          input.cachedResultJson,
          input.expiresAt,
          input.nowMs,
        ],
      );
      return { status: "recorded" };
    });
  }

  async purgeExpiredAuthSessions(
    nowMs: number,
    opts?: { kinds?: AuthSessionKind[]; limit?: number },
  ): Promise<{ deletedCount: number }> {
    const qb = new SqlQueryBuilder();
    if (opts?.limit !== undefined && opts.limit > 0) {
      qb.append("DELETE FROM auth_sessions WHERE id IN (SELECT id FROM auth_sessions WHERE expires_at <= ?", nowMs);
      if (opts.kinds && opts.kinds.length > 0) {
        qb.append(`AND kind IN (${qb.pushParams(opts.kinds)})`);
      }
      qb.append("ORDER BY expires_at ASC LIMIT ?)", opts.limit);
    } else {
      qb.append("DELETE FROM auth_sessions WHERE expires_at <= ?", nowMs);
      if (opts?.kinds && opts.kinds.length > 0) {
        qb.append(`AND kind IN (${qb.pushParams(opts.kinds)})`);
      }
    }
    const built = qb.build();
    const res = await this.dialect.execute(built.sql, built.params);
    return { deletedCount: res.rowCount };
  }

  private async upsertDirtyDayMarker(
    tx: SqlExecutor,
    websiteId: string,
    dateKey: string,
    timezone: string,
    siteCurrency: string,
    nowMs: number,
  ): Promise<void> {
    const bounds = calendarRange(dateKey, dateKey, timezone);
    const startAt = Date.parse(bounds.startAt);
    const endAtExclusive = Date.parse(bounds.endAt);
    const existing = await tx.queryOne(
      `SELECT id FROM daily_rollups
       WHERE website_id = ? AND kind = 'dirty_day' AND start_at = ? AND end_at_exclusive = ?
         AND dimension_key = 'day' AND dimension_value = ? AND shard_index = 0 AND chunk_index = 0`,
      [websiteId, startAt, endAtExclusive, dateKey],
    );
    if (existing) {
      await tx.execute("UPDATE daily_rollups SET updated_at = ? WHERE id = ?", [
        nowMs,
        existing.id,
      ]);
      return;
    }
    await tx.execute(
      `INSERT INTO daily_rollups (
         id, website_id, kind, date_key, start_date_key, end_date_key,
         start_at, end_at_exclusive, timezone, site_currency, archive_currency,
         archive_metrics_json, dimension_key, dimension_value, shard_index, chunk_index,
         metrics_json, blob_bytes, import_run_id, updated_at
       ) VALUES (?, ?, 'dirty_day', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'day', ?, 0, 0, ?, NULL, NULL, ?)`,
      [
        newId(),
        websiteId,
        dateKey,
        dateKey,
        dateKey,
        startAt,
        endAtExclusive,
        timezone,
        siteCurrency,
        dateKey,
        JSON.stringify({ dirty: true }),
        nowMs,
      ],
    );
  }

  private async recomputeVisitorSessionStats(
    tx: SqlExecutor,
    websiteId: string,
    sessionIds: readonly string[],
  ): Promise<void> {
    const unique = [...new Set(sessionIds.filter(Boolean))];
    for (const sessionId of unique) {
      const session = await tx.queryOne(
        "SELECT id, started_at, last_seen_at, duration_ms FROM visitor_sessions WHERE website_id = ? AND session_id = ?",
        [websiteId, sessionId],
      );
      if (!session) continue;
      const stats = await tx.queryOne(
        `SELECT
           SUM(CASE WHEN kind = 'pageview' THEN 1 ELSE 0 END) AS pageviews,
           SUM(CASE WHEN kind = 'goal' THEN 1 ELSE 0 END) AS goals_count,
           SUM(CASE WHEN kind = 'capture' AND conversion_eligible = ${tx.flavor === "postgres" ? "TRUE" : "1"} THEN 1 ELSE 0 END) AS eligible_captures,
           MIN(occurred_at) AS min_occurred_at,
           MAX(occurred_at) AS max_occurred_at
         FROM events
         WHERE website_id = ? AND session_id = ? AND deleted_at IS NULL AND kind NOT IN ('crawler', 'identify')`,
        [websiteId, sessionId],
      );
      const pageviews = asNum(stats?.pageviews, 0);
      const goalsCount = asNum(stats?.goals_count, 0);
      const eligibleCaptures = asNum(stats?.eligible_captures, 0);
      const bounced = pageviews <= 1 && goalsCount === 0 && eligibleCaptures === 0;
      const minOcc = asNullableNum(stats?.min_occurred_at);
      const maxOcc = asNullableNum(stats?.max_occurred_at);
      const prevDur = asNum(session.duration_ms, 0);
      const spanDur = minOcc !== null && maxOcc !== null ? Math.max(0, maxOcc - minOcc) : 0;
      const nextDur = Math.max(prevDur, spanDur);
      await tx.execute(
        `UPDATE visitor_sessions
         SET pageviews = ?, goals_count = ?, bounced = ?, duration_ms = ?,
             last_seen_at = COALESCE(?, last_seen_at)
         WHERE id = ?`,
        [pageviews, goalsCount, bounced, nextDur, maxOcc, session.id],
      );
    }
  }

  private async appendEventContext(
    tx: SqlExecutor,
    input: {
      websiteId: string;
      eventKey: string;
      visitorId?: string | null;
      sessionId?: string | null;
      requestedSessionId?: string | null;
      visitOrdinal?: number | null;
      entryPath?: string | null;
      externalUserId?: string | null;
      hostname?: string | null;
      path?: string | null;
      referrer?: string | null;
      channel?: string | null;
      attributionJson?: string | null;
      dimensionsJson?: string | null;
      entryContext?: string | null;
      conversionEligible?: boolean | null;
      sourceKind: string;
      contextReceivedAt: number;
      sequenceOverride?: number;
      createdAt: number;
    },
  ): Promise<boolean> {
    let seq = input.sequenceOverride;
    if (seq === undefined) {
      const row = await tx.queryOne(
        "SELECT MAX(sequence) AS max_seq FROM event_contexts WHERE website_id = ? AND event_key = ?",
        [input.websiteId, input.eventKey],
      );
      const maxSeq = asNullableNum(row?.max_seq);
      if (maxSeq === null) {
        seq = 0;
      } else {
        if (maxSeq >= 32) return false;
        seq = maxSeq + 1;
      }
    }
    await tx.execute(
      `INSERT INTO event_contexts (
         id, website_id, event_key, visitor_id, session_id, requested_session_id,
         visit_ordinal, entry_path, external_user_id, hostname, path, referrer,
         channel, attribution_json, dimensions_json, entry_context, conversion_eligible,
         sequence, source_kind, context_received_at, applied_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId(),
        input.websiteId,
        input.eventKey,
        input.visitorId ?? null,
        input.sessionId ?? null,
        input.requestedSessionId ?? null,
        input.visitOrdinal ?? null,
        input.entryPath ?? null,
        input.externalUserId ?? null,
        input.hostname ?? null,
        input.path ?? null,
        input.referrer ?? null,
        input.channel ?? null,
        input.attributionJson ?? null,
        input.dimensionsJson ?? null,
        input.entryContext ?? null,
        input.conversionEligible ?? null,
        seq,
        input.sourceKind,
        input.contextReceivedAt,
        input.contextReceivedAt,
        input.createdAt,
      ],
    );
    return true;
  }

  async ingestBatch(batch: AnalyticsStore extends never ? never : Parameters<AnalyticsStore["ingestBatch"]>[0]) {
    return this.dialect.withTransaction(async (tx) => {
      const siteRow = await this.getWebsiteRow(tx, batch.websiteId);
      if (!siteRow) {
        throw createHttpError("Website not found.", 404, "not_found");
      }
      const site = mapWebsiteRow(siteRow);
      let accepted = 0;
      let duplicates = 0;
      let tombstonedSkipped = 0;
      const dirtyDates = new Set<string>();
      const touchedSessions = new Set<string>();

      for (const ev of batch.events) {
        const existingEvent = await tx.queryOne(
          "SELECT id, deleted_at FROM events WHERE website_id = ? AND event_key = ?",
          [batch.websiteId, ev.eventKey],
        );
        if (existingEvent) {
          if (asNullableNum(existingEvent.deleted_at) !== null) {
            tombstonedSkipped += 1;
          } else {
            duplicates += 1;
          }
          continue;
        }

        accepted += 1;
        const resolvedChannel = deriveEventChannel({
          channel: ev.channel,
          attributionJson: ev.attributionJson,
          referrer: ev.referrer,
          hostname: ev.hostname,
        });
        const dims = parseStringRecord(ev.dimensionsJson);
        const meta = parseStringRecord(ev.metadataJson);
        const conversionEligible = ev.conversionEligible ?? true;
        const entryContext = ev.entryContext ?? "complete";
        let resolvedVisitOrdinal = ev.visitOrdinal ?? null;
        let resolvedEntryPath = ev.entryPath ?? null;
        let resolvedSessionId = ev.sessionId ?? null;
        let resolvedHostname = ev.hostname ?? null;
        let resolvedReferrer = ev.referrer ?? null;
        let resolvedAttributionJson = ev.attributionJson ?? null;
        let resolvedDimensionsJson = ev.dimensionsJson ?? null;
        let resolvedChannelFinal = ev.channel ?? resolvedChannel;
        let resolvedEntryContext = ev.entryContext ?? entryContext;

        if (!resolvedSessionId && ev.requestedSessionId) {
          const reqSess = await tx.queryOne(
            "SELECT * FROM visitor_sessions WHERE website_id = ? AND session_id = ?",
            [batch.websiteId, ev.requestedSessionId],
          );
          if (reqSess) {
            resolvedSessionId = asStr(reqSess.session_id);
            resolvedVisitOrdinal = resolvedVisitOrdinal ?? asNum(reqSess.visit_ordinal);
            resolvedEntryPath = resolvedEntryPath ?? asStr(reqSess.entry_path);
            resolvedHostname = resolvedHostname ?? asNullableStr(reqSess.hostname);
            resolvedReferrer = resolvedReferrer ?? asNullableStr(reqSess.referrer);
            resolvedChannelFinal = ev.channel ?? asStr(reqSess.channel);
            resolvedAttributionJson =
              resolvedAttributionJson ?? asJsonStr(reqSess.attribution_json);
            resolvedDimensionsJson =
              resolvedDimensionsJson ?? asJsonStr(reqSess.dimensions_json);
            resolvedEntryContext = asStr(reqSess.entry_context) as typeof entryContext;
          }
        }

        if (ev.visitorId && ev.kind !== "crawler") {
          const existingVisitor = await tx.queryOne(
            "SELECT * FROM visitors WHERE website_id = ? AND visitor_id = ?",
            [batch.websiteId, ev.visitorId],
          );

          if (resolvedSessionId && ev.kind !== "identify") {
            const existingSession = await tx.queryOne(
              "SELECT * FROM visitor_sessions WHERE website_id = ? AND session_id = ?",
              [batch.websiteId, resolvedSessionId],
            );
            if (!existingSession) {
              if (resolvedVisitOrdinal === null) {
                const maxOrdRow = await tx.queryOne(
                  "SELECT MAX(visit_ordinal) AS max_ord FROM visitor_sessions WHERE website_id = ? AND visitor_id = ?",
                  [batch.websiteId, ev.visitorId],
                );
                resolvedVisitOrdinal = asNum(maxOrdRow?.max_ord, 0) + 1;
              }
              resolvedEntryPath = resolvedEntryPath ?? ev.path ?? "/";
              const initPageviews = ev.kind === "pageview" ? 1 : 0;
              const initGoals = ev.kind === "goal" ? 1 : 0;
              const initEligibleCap = ev.kind === "capture" && conversionEligible ? 1 : 0;
              const initBounced =
                initPageviews <= 1 && initGoals === 0 && initEligibleCap === 0;
              const elapsedSec = Number(meta.elapsed_seconds ?? "0");
              const initDurationMs = Number.isFinite(elapsedSec) && elapsedSec > 0
                ? Math.round(elapsedSec * 1000)
                : 0;
              await tx.execute(
                `INSERT INTO visitor_sessions (
                   id, website_id, session_id, visitor_id, visit_ordinal, started_at,
                   last_seen_at, duration_ms, pageviews, bounced, entry_context,
                   hostname, entry_path, exit_path, referrer, channel, attribution_json,
                   ad_click_ids_json, rich_context_json, dimensions_json, goals_count, import_run_id
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  newId(),
                  batch.websiteId,
                  resolvedSessionId,
                  ev.visitorId,
                  resolvedVisitOrdinal,
                  ev.occurredAt,
                  ev.occurredAt,
                  initDurationMs,
                  initPageviews,
                  initBounced,
                  resolvedEntryContext,
                  resolvedHostname ?? "",
                  resolvedEntryPath,
                  ev.path ?? null,
                  resolvedReferrer ?? null,
                  resolvedChannelFinal,
                  resolvedAttributionJson ?? "{}",
                  ev.adClickIdsJson ?? null,
                  ev.richContextJson ?? null,
                  resolvedDimensionsJson ?? "{}",
                  initGoals,
                  ev.importRunId ?? null,
                ],
              );
            } else {
              resolvedVisitOrdinal =
                resolvedVisitOrdinal ?? asNum(existingSession.visit_ordinal, 1);
              resolvedEntryPath =
                resolvedEntryPath ?? asStr(existingSession.entry_path, "/");
              const prevStarted = asNum(existingSession.started_at);
              const prevLastSeen = asNum(existingSession.last_seen_at);
              const nextStarted = Math.min(prevStarted, ev.occurredAt);
              const nextLastSeen = Math.max(prevLastSeen, ev.occurredAt);
              const elapsedSec = Number(meta.elapsed_seconds ?? "0");
              const elapsedMs = Number.isFinite(elapsedSec) && elapsedSec > 0
                ? Math.round(elapsedSec * 1000)
                : 0;
              const nextDurationMs = Math.max(
                asNum(existingSession.duration_ms, 0),
                Math.max(0, nextLastSeen - nextStarted),
                elapsedMs,
              );
              const nextPageviews =
                asNum(existingSession.pageviews, 0) + (ev.kind === "pageview" ? 1 : 0);
              const nextGoals =
                asNum(existingSession.goals_count, 0) + (ev.kind === "goal" ? 1 : 0);
              const nextBounced =
                asBool(existingSession.bounced) &&
                nextPageviews <= 1 &&
                nextGoals === 0 &&
                !(ev.kind === "capture" && conversionEligible);
              const shouldUpgradeContext =
                asStr(existingSession.entry_context) === "limited" &&
                resolvedEntryContext === "complete";
              await tx.execute(
                `UPDATE visitor_sessions
                 SET started_at = ?, last_seen_at = ?, duration_ms = ?, pageviews = ?,
                     goals_count = ?, bounced = ?, exit_path = COALESCE(?, exit_path),
                     entry_context = CASE WHEN ? THEN 'complete' ELSE entry_context END,
                     hostname = CASE WHEN ? THEN COALESCE(?, hostname) ELSE hostname END,
                     referrer = CASE WHEN ? THEN COALESCE(?, referrer) ELSE referrer END,
                     channel = CASE WHEN ? THEN COALESCE(?, channel) ELSE channel END,
                     attribution_json = CASE WHEN ? THEN COALESCE(?, attribution_json) ELSE attribution_json END,
                     dimensions_json = CASE WHEN ? THEN COALESCE(?, dimensions_json) ELSE dimensions_json END
                 WHERE id = ?`,
                [
                  nextStarted,
                  nextLastSeen,
                  nextDurationMs,
                  nextPageviews,
                  nextGoals,
                  nextBounced,
                  ev.path ?? null,
                  shouldUpgradeContext,
                  shouldUpgradeContext,
                  resolvedHostname,
                  shouldUpgradeContext,
                  resolvedReferrer,
                  shouldUpgradeContext,
                  resolvedChannelFinal,
                  shouldUpgradeContext,
                  resolvedAttributionJson,
                  shouldUpgradeContext,
                  resolvedDimensionsJson,
                  existingSession.id,
                ],
              );
            }
            touchedSessions.add(resolvedSessionId);
          }

          if (!existingVisitor) {
            const visitCount = resolvedSessionId ? 1 : 0;
            const profileId = ev.kind === "identify" ? (meta.profileId ?? null) : null;
            const identifiedAt = ev.kind === "identify" ? ev.receivedAt : null;
            const cleanedIdentifyTraits =
              ev.kind === "identify" ? stripReservedPublicTraits(meta) : {};
            await tx.execute(
              `INSERT INTO visitors (
                 id, website_id, visitor_id, profile_id, external_user_id, identified_at,
                 trait_email, trait_name, trait_image, traits_json, first_seen_at,
                 last_seen_at, visit_count, last_country, last_region, last_city,
                 last_device, last_browser, last_os, last_referrer, last_channel,
                 last_hostname, last_path, ad_click_ids_json, rich_context_json,
                 import_run_id, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                newId(),
                batch.websiteId,
                ev.visitorId,
                profileId,
                ev.externalUserId ?? null,
                identifiedAt,
                ev.kind === "identify" ? (meta.email ?? null) : null,
                ev.kind === "identify" ? (meta.name ?? null) : null,
                ev.kind === "identify" ? (meta.image ?? null) : null,
                ev.kind === "identify" && Object.keys(cleanedIdentifyTraits).length > 0
                  ? JSON.stringify(cleanedIdentifyTraits)
                  : null,
                ev.occurredAt,
                ev.occurredAt,
                visitCount,
                dims.country ?? null,
                dims.region ?? null,
                dims.city ?? null,
                dims.device ?? null,
                dims.browser ?? null,
                dims.os ?? null,
                resolvedReferrer ?? null,
                resolvedChannelFinal ?? null,
                resolvedHostname ?? null,
                ev.path ?? null,
                ev.adClickIdsJson ?? null,
                ev.richContextJson ?? null,
                ev.importRunId ?? null,
                ev.receivedAt,
              ],
            );
          } else {
            const countRow = await tx.queryOne(
              "SELECT COUNT(*) AS cnt FROM visitor_sessions WHERE website_id = ? AND visitor_id = ?",
              [batch.websiteId, ev.visitorId],
            );
            const visitCount = asNum(countRow?.cnt, asNum(existingVisitor.visit_count, 0));
            const nextFirst = Math.min(asNum(existingVisitor.first_seen_at), ev.occurredAt);
            const nextLast = Math.max(asNum(existingVisitor.last_seen_at), ev.occurredAt);
            const isNewer = ev.occurredAt >= asNum(existingVisitor.last_seen_at);
            const preserveExt = asNullableStr(existingVisitor.external_user_id);
            const nextExt =
              ev.kind === "identify"
                ? (preserveExt ?? ev.externalUserId ?? null)
                : preserveExt;
            const nextIdentifiedAt =
              asNullableNum(existingVisitor.identified_at) ??
              (ev.kind === "identify" && nextExt ? ev.receivedAt : null);
            const existingCleanedTraits = stripReservedPublicTraits(
              parseStringRecord(asNullableStr(existingVisitor.traits_json)),
            );
            const mergedIdentifyTraits =
              ev.kind === "identify"
                ? { ...existingCleanedTraits, ...stripReservedPublicTraits(meta) }
                : existingCleanedTraits;
            const nextTraitsJson =
              ev.kind === "identify"
                ? Object.keys(mergedIdentifyTraits).length > 0
                  ? JSON.stringify(mergedIdentifyTraits)
                  : null
                : asNullableStr(existingVisitor.traits_json);
            const nextTraitEmail =
              ev.kind === "identify" && meta.email
                ? meta.email
                : asNullableStr(existingVisitor.trait_email);
            const nextTraitName =
              ev.kind === "identify" && meta.name
                ? meta.name
                : asNullableStr(existingVisitor.trait_name);
            const nextTraitImage =
              ev.kind === "identify" && meta.image
                ? meta.image
                : asNullableStr(existingVisitor.trait_image);
            await tx.execute(
              `UPDATE visitors
               SET external_user_id = COALESCE(external_user_id, ?),
                   profile_id = COALESCE(profile_id, ?),
                   identified_at = ?,
                   trait_email = ?,
                   trait_name = ?,
                   trait_image = ?,
                   traits_json = ?,
                   first_seen_at = ?,
                   last_seen_at = ?,
                   visit_count = ?,
                   last_country = CASE WHEN ? THEN COALESCE(?, last_country) ELSE last_country END,
                   last_region = CASE WHEN ? THEN COALESCE(?, last_region) ELSE last_region END,
                   last_city = CASE WHEN ? THEN COALESCE(?, last_city) ELSE last_city END,
                   last_device = CASE WHEN ? THEN COALESCE(?, last_device) ELSE last_device END,
                   last_browser = CASE WHEN ? THEN COALESCE(?, last_browser) ELSE last_browser END,
                   last_os = CASE WHEN ? THEN COALESCE(?, last_os) ELSE last_os END,
                   last_referrer = CASE WHEN ? THEN COALESCE(?, last_referrer) ELSE last_referrer END,
                   last_channel = CASE WHEN ? THEN COALESCE(?, last_channel) ELSE last_channel END,
                   last_hostname = CASE WHEN ? THEN COALESCE(?, last_hostname) ELSE last_hostname END,
                   last_path = CASE WHEN ? THEN COALESCE(?, last_path) ELSE last_path END,
                   ad_click_ids_json = COALESCE(?, ad_click_ids_json),
                   rich_context_json = COALESCE(?, rich_context_json),
                   updated_at = ?
               WHERE id = ?`,
              [
                nextExt,
                ev.kind === "identify" ? (meta.profileId ?? null) : null,
                nextIdentifiedAt,
                nextTraitEmail,
                nextTraitName,
                nextTraitImage,
                nextTraitsJson,
                nextFirst,
                nextLast,
                visitCount,
                isNewer,
                dims.country ?? null,
                isNewer,
                dims.region ?? null,
                isNewer,
                dims.city ?? null,
                isNewer,
                dims.device ?? null,
                isNewer,
                dims.browser ?? null,
                isNewer,
                dims.os ?? null,
                isNewer,
                resolvedReferrer ?? null,
                isNewer,
                resolvedChannelFinal ?? null,
                isNewer,
                resolvedHostname ?? null,
                isNewer,
                ev.path ?? null,
                ev.adClickIdsJson ?? null,
                ev.richContextJson ?? null,
                ev.receivedAt,
                existingVisitor.id,
              ],
            );
          }
        }

        await tx.execute(
          `INSERT INTO events (
             id, website_id, event_key, kind, name, occurred_at, received_at,
             visitor_id, session_id, requested_session_id, visit_ordinal, entry_path,
             external_user_id, hostname, path, referrer, channel, attribution_json,
             ad_click_ids_json, rich_context_json, metadata_json, dimensions_json,
             entry_context, context_received_at, eligibility_received_at, source,
             payment_provider, payment_id, refund_id, checkout_id, amount_minor,
             currency, site_amount_minor, site_currency, fx_rate_micros, fx_at,
             is_renewal, is_free_trial, conversion_eligible, incomplete_reason,
             deleted_at, import_run_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
          [
            newId(),
            batch.websiteId,
            ev.eventKey,
            ev.kind,
            ev.name ?? null,
            ev.occurredAt,
            ev.receivedAt,
            ev.visitorId ?? null,
            resolvedSessionId,
            ev.requestedSessionId ?? null,
            resolvedVisitOrdinal,
            resolvedEntryPath,
            ev.externalUserId ?? null,
            resolvedHostname,
            ev.path ?? null,
            resolvedReferrer,
            resolvedChannelFinal,
            resolvedAttributionJson,
            ev.adClickIdsJson ?? null,
            ev.richContextJson ?? null,
            ev.metadataJson ?? null,
            resolvedDimensionsJson,
            resolvedEntryContext,
            ev.receivedAt,
            ev.kind === "capture" && conversionEligible ? ev.receivedAt : null,
            ev.source,
            ev.paymentProvider ?? null,
            ev.paymentId ?? null,
            ev.refundId ?? null,
            ev.checkoutId ?? null,
            ev.amountMinor ?? null,
            ev.currency ?? null,
            ev.siteAmountMinor ?? null,
            ev.siteCurrency ?? null,
            ev.fxRateMicros ?? null,
            ev.fxAt ?? null,
            ev.isRenewal ?? false,
            ev.isFreeTrial ?? false,
            conversionEligible,
            ev.incompleteReason ?? null,
            ev.importRunId ?? null,
          ],
        );

        await this.appendEventContext(tx, {
          websiteId: batch.websiteId,
          eventKey: ev.eventKey,
          visitorId: ev.visitorId ?? null,
          sessionId: resolvedSessionId,
          requestedSessionId: ev.requestedSessionId ?? null,
          visitOrdinal: resolvedVisitOrdinal,
          entryPath: resolvedEntryPath,
          externalUserId: ev.externalUserId ?? null,
          hostname: resolvedHostname,
          path: ev.path ?? null,
          referrer: resolvedReferrer,
          channel: resolvedChannelFinal,
          attributionJson: resolvedAttributionJson,
          dimensionsJson: resolvedDimensionsJson,
          entryContext: resolvedEntryContext,
          conversionEligible,
          sourceKind: "birth_snapshot",
          contextReceivedAt: ev.receivedAt,
          sequenceOverride: 0,
          createdAt: ev.receivedAt,
        });

        if (
          resolvedSessionId &&
          ev.kind === "pageview" &&
          resolvedEntryContext === "complete"
        ) {
          const waitingRows = await tx.queryAll(
            `SELECT event_key, occurred_at, session_id
             FROM events
             WHERE website_id = ? AND deleted_at IS NULL
               AND event_key != ?
               AND (requested_session_id = ? OR session_id = ?)
               AND entry_context = 'limited'`,
            [batch.websiteId, ev.eventKey, resolvedSessionId, resolvedSessionId],
          );
          for (const waiting of waitingRows) {
            const wKey = asStr(waiting.event_key);
            const appended = await this.appendEventContext(tx, {
              websiteId: batch.websiteId,
              eventKey: wKey,
              visitorId: ev.visitorId ?? null,
              sessionId: resolvedSessionId,
              visitOrdinal: resolvedVisitOrdinal,
              entryPath: resolvedEntryPath,
              hostname: resolvedHostname,
              referrer: resolvedReferrer,
              channel: resolvedChannelFinal,
              attributionJson: resolvedAttributionJson,
              dimensionsJson: resolvedDimensionsJson,
              entryContext: "complete",
              sourceKind: "browser_backfill",
              contextReceivedAt: ev.receivedAt,
              createdAt: ev.receivedAt,
            });
            if (appended) {
              await tx.execute(
                `UPDATE events
                 SET session_id = ?,
                     visit_ordinal = COALESCE(?, visit_ordinal),
                     entry_path = COALESCE(?, entry_path),
                     hostname = COALESCE(?, hostname),
                     referrer = COALESCE(?, referrer),
                     channel = COALESCE(?, channel),
                     attribution_json = COALESCE(?, attribution_json),
                     dimensions_json = COALESCE(?, dimensions_json),
                     entry_context = 'complete',
                     context_received_at = ?
                 WHERE website_id = ? AND event_key = ?`,
                [
                  resolvedSessionId,
                  resolvedVisitOrdinal,
                  resolvedEntryPath,
                  resolvedHostname,
                  resolvedReferrer,
                  resolvedChannelFinal,
                  resolvedAttributionJson,
                  resolvedDimensionsJson,
                  ev.receivedAt,
                  batch.websiteId,
                  wKey,
                ],
              );
              touchedSessions.add(resolvedSessionId);
              const wOcc = asNum(waiting.occurred_at);
              if (
                site.rollupCompactedBeforeAt !== null &&
                site.rollupCompactedBeforeAt !== undefined &&
                wOcc < site.rollupCompactedBeforeAt
              ) {
                dirtyDates.add(formatDateInZone(wOcc, site.timezone));
              }
            }
          }
        }

        if (
          site.rollupCompactedBeforeAt !== null &&
          site.rollupCompactedBeforeAt !== undefined &&
          ev.occurredAt < site.rollupCompactedBeforeAt
        ) {
          dirtyDates.add(formatDateInZone(ev.occurredAt, site.timezone));
        }
      }

      if (touchedSessions.size > 0) {
        await this.recomputeVisitorSessionStats(tx, batch.websiteId, [...touchedSessions]);
      }

      const nowMs = Date.now();
      for (const dateKey of dirtyDates) {
        await this.upsertDirtyDayMarker(
          tx,
          batch.websiteId,
          dateKey,
          site.timezone,
          site.currency,
          nowMs,
        );
      }

      return {
        accepted,
        duplicates,
        tombstonedSkipped,
        dirtyDateKeys: [...dirtyDates],
      };
    });
  }

  async scanDailyRollupsPage(
    websiteId: string,
    filter?: { kinds?: DailyRollupKind[]; startAt?: number; endAtExclusive?: number },
    cursor?: string | null,
    limit = 200,
  ): Promise<{ rows: DailyRollupRecord[]; nextCursor: string | null; isDone: boolean }> {
    const safeLimit = Math.max(1, Math.min(limit, 2000));
    const qb = new SqlQueryBuilder();
    qb.append("SELECT * FROM daily_rollups WHERE website_id = ?", websiteId);
    if (filter?.kinds && filter.kinds.length > 0) {
      qb.append(`AND kind IN (${qb.pushParams(filter.kinds)})`);
    }
    if (filter?.startAt !== undefined) {
      qb.append("AND end_at_exclusive > ?", filter.startAt);
    }
    if (filter?.endAtExclusive !== undefined) {
      qb.append("AND start_at < ?", filter.endAtExclusive);
    }
    if (cursor) {
      qb.append("AND id > ?", cursor);
    }
    qb.append("ORDER BY id ASC LIMIT ?", safeLimit + 1);
    const built = qb.build();
    const rawRows = await this.dialect.queryAll(built.sql, built.params);
    const hasMore = rawRows.length > safeLimit;
    const sliced = hasMore ? rawRows.slice(0, safeLimit) : rawRows;
    const rows = sliced.map(mapDailyRollupRow);
    const nextCursor = hasMore && rows.length > 0 ? rows[rows.length - 1].id : null;
    return {
      rows,
      nextCursor,
      isDone: !hasMore,
    };
  }

  async upsertDailyRollups(websiteId: string, rows: UpsertDailyRollupInput[]): Promise<void> {
    if (rows.length === 0) return;
    await this.dialect.withTransaction(async (tx) => {
      for (const row of rows) {
        const existing = await tx.queryOne(
          `SELECT id, archive_currency, archive_metrics_json
           FROM daily_rollups
           WHERE website_id = ? AND kind = ? AND start_at = ? AND end_at_exclusive = ?
             AND dimension_key = ? AND dimension_value = ? AND shard_index = ? AND chunk_index = ?`,
          [
            websiteId,
            row.kind,
            row.startAt,
            row.endAtExclusive,
            row.dimensionKey,
            row.dimensionValue,
            row.shardIndex,
            row.chunkIndex,
          ],
        );
        if (existing) {
          await tx.execute(
            `UPDATE daily_rollups
             SET date_key = ?,
                 start_date_key = ?,
                 end_date_key = ?,
                 timezone = ?,
                 site_currency = ?,
                 archive_currency = COALESCE(?, archive_currency),
                 archive_metrics_json = COALESCE(archive_metrics_json, ?),
                 metrics_json = ?,
                 blob_bytes = ?,
                 import_run_id = COALESCE(?, import_run_id),
                 updated_at = ?
             WHERE id = ?`,
            [
              row.dateKey,
              row.startDateKey ?? null,
              row.endDateKey ?? null,
              row.timezone,
              row.siteCurrency,
              row.archiveCurrency ?? null,
              row.archiveMetricsJson ?? null,
              row.metricsJson,
              row.blobBytes ?? null,
              row.importRunId ?? null,
              row.updatedAt,
              existing.id,
            ],
          );
        } else {
          await tx.execute(
            `INSERT INTO daily_rollups (
               id, website_id, kind, date_key, start_date_key, end_date_key,
               start_at, end_at_exclusive, timezone, site_currency, archive_currency,
               archive_metrics_json, dimension_key, dimension_value, shard_index, chunk_index,
               metrics_json, blob_bytes, import_run_id, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              newId(),
              websiteId,
              row.kind,
              row.dateKey,
              row.startDateKey ?? null,
              row.endDateKey ?? null,
              row.startAt,
              row.endAtExclusive,
              row.timezone,
              row.siteCurrency,
              row.archiveCurrency ?? null,
              row.archiveMetricsJson ?? null,
              row.dimensionKey,
              row.dimensionValue,
              row.shardIndex,
              row.chunkIndex,
              row.metricsJson,
              row.blobBytes ?? null,
              row.importRunId ?? null,
              row.updatedAt,
            ],
          );
        }
      }
    });
  }

  async invalidateSiteRollups(
    websiteId: string,
    filter?: { kinds?: DailyRollupKind[]; nativeOnly?: boolean },
  ): Promise<{ invalidatedCount: number }> {
    return this.dialect.withTransaction(async (tx) => {
      const qb = new SqlQueryBuilder();
      qb.append("DELETE FROM daily_rollups WHERE website_id = ?", websiteId);
      if (filter?.kinds && filter.kinds.length > 0) {
        qb.append(`AND kind IN (${qb.pushParams(filter.kinds)})`);
      }
      if (filter?.nativeOnly) {
        qb.append("AND import_run_id IS NULL");
      }
      const built = qb.build();
      const res = await tx.execute(built.sql, built.params);
      if (
        !filter?.kinds ||
        filter.kinds.includes("site_day") ||
        filter.kinds.includes("dirty_day")
      ) {
        await tx.execute(
          "UPDATE websites SET rollup_compacted_before_at = NULL WHERE website_id = ?",
          [websiteId],
        );
      }
      return { invalidatedCount: res.rowCount };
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
    return this.dialect.withTransaction(async (tx) => {
      await tx.execute(
        `DELETE FROM event_contexts
         WHERE website_id = ? AND event_key IN (
           SELECT event_key FROM events WHERE website_id = ? AND import_run_id = ?
         )`,
        [websiteId, websiteId, importRunId],
      );
      const evRes = await tx.execute(
        "DELETE FROM events WHERE website_id = ? AND import_run_id = ?",
        [websiteId, importRunId],
      );
      const sessRes = await tx.execute(
        "DELETE FROM visitor_sessions WHERE website_id = ? AND import_run_id = ?",
        [websiteId, importRunId],
      );
      const visRes = await tx.execute(
        `DELETE FROM visitors
         WHERE website_id = ? AND import_run_id = ?
           AND NOT EXISTS (
             SELECT 1 FROM events e WHERE e.website_id = visitors.website_id AND e.visitor_id = visitors.visitor_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM visitor_sessions s WHERE s.website_id = visitors.website_id AND s.visitor_id = visitors.visitor_id
           )`,
        [websiteId, importRunId],
      );
      const rollupRes = await tx.execute(
        "DELETE FROM daily_rollups WHERE website_id = ? AND import_run_id = ?",
        [websiteId, importRunId],
      );
      return {
        deletedEvents: evRes.rowCount,
        deletedSessions: sessRes.rowCount,
        deletedVisitors: visRes.rowCount,
        deletedRollups: rollupRes.rowCount,
      };
    });
  }

  async linkVisitorToExternalUser(
    input: LinkVisitorInput,
  ): Promise<{ visitor: VisitorRecord; action: "created" | "updated" | "unchanged" }> {
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT * FROM visitors WHERE website_id = ? AND visitor_id = ?",
        [input.websiteId, input.visitorId],
      );
      const parsedTraits = parseStringRecord(input.traitsJson);
      const identifyMetaJson = JSON.stringify({
        profileId: input.profileId,
        externalUserId: input.externalUserId,
        ...(input.traitName ? { name: input.traitName } : {}),
        ...(input.traitImage ? { image: input.traitImage } : {}),
        ...parsedTraits,
      });

      if (!existing) {
        const id = newId();
        await tx.execute(
          `INSERT INTO visitors (
             id, website_id, visitor_id, profile_id, external_user_id, identified_at,
             trait_email, trait_name, trait_image, traits_json, first_seen_at,
             last_seen_at, visit_count, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          [
            id,
            input.websiteId,
            input.visitorId,
            input.profileId,
            input.externalUserId,
            input.nowMs,
            input.traitEmail ?? null,
            input.traitName ?? null,
            input.traitImage ?? null,
            input.traitsJson ?? null,
            input.nowMs,
            input.nowMs,
            input.nowMs,
          ],
        );

        const identifyKey = `identify:${input.visitorId}:${input.nowMs}:${randomHex(4)}`;
        await tx.execute(
          `INSERT INTO events (
             id, website_id, event_key, kind, name, occurred_at, received_at,
             visitor_id, external_user_id, metadata_json, context_received_at,
             eligibility_received_at, source, is_renewal, is_free_trial,
             conversion_eligible
           ) VALUES (?, ?, ?, 'identify', NULL, ?, ?, ?, ?, ?, ?, ?, 'public_api', ?, ?, ?)`,
          [
            newId(),
            input.websiteId,
            identifyKey,
            input.nowMs,
            input.nowMs,
            input.visitorId,
            input.externalUserId,
            identifyMetaJson,
            input.nowMs,
            input.nowMs,
            false,
            false,
            true,
          ],
        );
        await this.appendEventContext(tx, {
          websiteId: input.websiteId,
          eventKey: identifyKey,
          visitorId: input.visitorId,
          externalUserId: input.externalUserId,
          sourceKind: "birth_snapshot",
          contextReceivedAt: input.nowMs,
          sequenceOverride: 0,
          createdAt: input.nowMs,
        });

        const inserted = await tx.queryOne("SELECT * FROM visitors WHERE id = ?", [id]);
        return { visitor: mapVisitorRow(inserted!), action: "created" };
      }

      const currentExt = asNullableStr(existing.external_user_id);
      if (currentExt !== null && currentExt !== input.externalUserId && !input.forceReassign) {
        throw new VisitorOwnershipConflictError();
      }

      const sameExt = currentExt === input.externalUserId;
      const sameProfile =
        sameExt &&
        asNullableStr(existing.profile_id) === input.profileId &&
        asNullableStr(existing.trait_email) === (input.traitEmail ?? null) &&
        asNullableStr(existing.trait_name) === (input.traitName ?? null) &&
        asNullableStr(existing.trait_image) === (input.traitImage ?? null) &&
        asNullableStr(existing.traits_json) === (input.traitsJson ?? null);

      if (sameProfile) {
        return { visitor: mapVisitorRow(existing), action: "unchanged" };
      }

      const identifiedAt =
        sameExt && asNullableNum(existing.identified_at) !== null
          ? asNullableNum(existing.identified_at)!
          : input.nowMs;

      await tx.execute(
        `UPDATE visitors
         SET profile_id = ?, external_user_id = ?, identified_at = ?,
             trait_email = ?, trait_name = ?, trait_image = ?, traits_json = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          input.profileId,
          input.externalUserId,
          identifiedAt,
          input.traitEmail ?? null,
          input.traitName ?? null,
          input.traitImage ?? null,
          input.traitsJson ?? null,
          input.nowMs,
          existing.id,
        ],
      );

      const identifyKey = `identify:${input.visitorId}:${input.nowMs}:${randomHex(4)}`;
      await tx.execute(
        `INSERT INTO events (
           id, website_id, event_key, kind, name, occurred_at, received_at,
           visitor_id, external_user_id, metadata_json, context_received_at,
           eligibility_received_at, source, is_renewal, is_free_trial,
           conversion_eligible
         ) VALUES (?, ?, ?, 'identify', NULL, ?, ?, ?, ?, ?, ?, ?, 'public_api', ?, ?, ?)`,
        [
          newId(),
          input.websiteId,
          identifyKey,
          input.nowMs,
          input.nowMs,
          input.visitorId,
          input.externalUserId,
          identifyMetaJson,
          input.nowMs,
          input.nowMs,
          false,
          false,
          true,
        ],
      );
      await this.appendEventContext(tx, {
        websiteId: input.websiteId,
        eventKey: identifyKey,
        visitorId: input.visitorId,
        externalUserId: input.externalUserId,
        sourceKind: "birth_snapshot",
        contextReceivedAt: input.nowMs,
        sequenceOverride: 0,
        createdAt: input.nowMs,
      });

      const updated = await tx.queryOne("SELECT * FROM visitors WHERE id = ?", [existing.id]);
      return { visitor: mapVisitorRow(updated!), action: "updated" };
    });
  }

  async getVisitor(websiteId: string, visitorId: string): Promise<VisitorRecord | null> {
    const row = await this.dialect.queryOne(
      "SELECT * FROM visitors WHERE website_id = ? AND visitor_id = ?",
      [websiteId, visitorId],
    );
    return row ? mapVisitorRow(row) : null;
  }

  async getVisitorsByIds(
    websiteId: string,
    visitorIds: string[],
  ): Promise<Record<string, VisitorRecord>> {
    const out: Record<string, VisitorRecord> = {};
    const unique = [...new Set(visitorIds.filter(Boolean))];
    for (const chunk of chunkArray(unique, 400)) {
      const qb = new SqlQueryBuilder();
      const siteParam = qb.pushParam(websiteId);
      const idsParams = qb.pushParams(chunk);
      qb.append(`SELECT * FROM visitors WHERE website_id = ${siteParam} AND visitor_id IN (${idsParams})`);
      const built = qb.build();
      const rows = await this.dialect.queryAll(built.sql, built.params);
      for (const row of rows) {
        const mapped = mapVisitorRow(row);
        out[mapped.visitorId] = mapped;
      }
    }
    return out;
  }

  async findVisitorsByExternalUserIds(
    websiteId: string,
    externalUserIds: string[],
    limitPerUser = 10,
  ): Promise<VisitorRecord[]> {
    const unique = [...new Set(externalUserIds.filter(Boolean))];
    const all: VisitorRecord[] = [];
    for (const chunk of chunkArray(unique, 400)) {
      const qb = new SqlQueryBuilder();
      const siteParam = qb.pushParam(websiteId);
      const extParams = qb.pushParams(chunk);
      qb.append(
        `SELECT * FROM visitors WHERE website_id = ${siteParam} AND external_user_id IN (${extParams}) ORDER BY last_seen_at DESC`,
      );
      const built = qb.build();
      const rows = await this.dialect.queryAll(built.sql, built.params);
      for (const row of rows) {
        all.push(mapVisitorRow(row));
      }
    }
    const counts = new Map<string, number>();
    const bounded: VisitorRecord[] = [];
    for (const visitor of all) {
      const ext = visitor.externalUserId ?? "";
      const c = counts.get(ext) ?? 0;
      if (c >= limitPerUser) continue;
      counts.set(ext, c + 1);
      bounded.push(visitor);
    }
    return bounded;
  }

  private async invalidateRollupsAfterSoftDelete(
    tx: SqlExecutor,
    website: WebsiteRecord,
    occurredTimestamps: readonly number[],
    nowMs: number,
  ): Promise<void> {
    if (occurredTimestamps.length === 0) return;
    const dates = new Set<string>();
    let minOccurred = Infinity;
    for (const ts of occurredTimestamps) {
      dates.add(formatDateInZone(ts, website.timezone));
      if (ts < minOccurred) minOccurred = ts;
    }
    for (const dateKey of dates) {
      await tx.execute(
        `DELETE FROM daily_rollups
         WHERE website_id = ? AND import_run_id IS NULL
           AND kind IN ('site_day', 'audience_hashes')
           AND date_key = ?`,
        [website.websiteId, dateKey],
      );
      if (
        website.rollupCompactedBeforeAt !== null &&
        website.rollupCompactedBeforeAt !== undefined &&
        minOccurred < website.rollupCompactedBeforeAt
      ) {
        await this.upsertDirtyDayMarker(
          tx,
          website.websiteId,
          dateKey,
          website.timezone,
          website.currency,
          nowMs,
        );
      }
    }
  }

  async softDeleteGoals(filter: DeleteGoalsFilter): Promise<{ deletedCount: number }> {
    return this.dialect.withTransaction(async (tx) => {
      const siteRow = await this.getWebsiteRow(tx, filter.websiteId);
      const qb = new SqlQueryBuilder();
      qb.append(
        "SELECT id, session_id, occurred_at FROM events WHERE website_id = ? AND kind = 'goal' AND source = 'public_api' AND deleted_at IS NULL",
        filter.websiteId,
      );
      if (filter.visitorId !== undefined) qb.append("AND visitor_id = ?", filter.visitorId);
      if (filter.name !== undefined) qb.append("AND name = ?", filter.name);
      if (filter.startAt !== undefined) qb.append("AND occurred_at >= ?", filter.startAt);
      if (filter.endAtExclusive !== undefined) {
        qb.append("AND occurred_at < ?", filter.endAtExclusive);
      }
      const built = qb.build();
      const targets = await tx.queryAll(built.sql, built.params);
      if (targets.length === 0) return { deletedCount: 0 };

      const targetIds = targets.map((r) => asStr(r.id));
      let deletedCount = 0;
      for (const chunk of chunkArray(targetIds, 400)) {
        const upQb = new SqlQueryBuilder();
        const delParam = upQb.pushParam(filter.deletedAt);
        const idsParams = upQb.pushParams(chunk);
        upQb.append(
          `UPDATE events SET deleted_at = ${delParam} WHERE id IN (${idsParams}) AND deleted_at IS NULL`,
        );
        const upBuilt = upQb.build();
        const res = await tx.execute(upBuilt.sql, upBuilt.params);
        deletedCount += res.rowCount;
      }

      const sessionIds = targets
        .map((r) => asNullableStr(r.session_id))
        .filter((s): s is string => s !== null);
      if (sessionIds.length > 0) {
        await this.recomputeVisitorSessionStats(tx, filter.websiteId, sessionIds);
      }
      if (siteRow) {
        await this.invalidateRollupsAfterSoftDelete(
          tx,
          mapWebsiteRow(siteRow),
          targets.map((r) => asNum(r.occurred_at)),
          filter.deletedAt,
        );
      }
      return { deletedCount };
    });
  }

  async softDeletePayments(filter: DeletePaymentsFilter): Promise<{ deletedCount: number }> {
    return this.dialect.withTransaction(async (tx) => {
      const siteRow = await this.getWebsiteRow(tx, filter.websiteId);
      const qb = new SqlQueryBuilder();
      qb.append(
        "SELECT id, session_id, occurred_at FROM events WHERE website_id = ? AND kind IN ('capture', 'refund') AND deleted_at IS NULL",
        filter.websiteId,
      );
      if (filter.paymentId !== undefined) qb.append("AND payment_id = ?", filter.paymentId);
      if (filter.visitorId !== undefined) qb.append("AND visitor_id = ?", filter.visitorId);
      if (filter.startAt !== undefined) qb.append("AND occurred_at >= ?", filter.startAt);
      if (filter.endAtExclusive !== undefined) {
        qb.append("AND occurred_at < ?", filter.endAtExclusive);
      }
      const built = qb.build();
      const targets = await tx.queryAll(built.sql, built.params);
      if (targets.length === 0) return { deletedCount: 0 };

      const targetIds = targets.map((r) => asStr(r.id));
      let deletedCount = 0;
      for (const chunk of chunkArray(targetIds, 400)) {
        const upQb = new SqlQueryBuilder();
        const delParam = upQb.pushParam(filter.deletedAt);
        const idsParams = upQb.pushParams(chunk);
        upQb.append(
          `UPDATE events SET deleted_at = ${delParam} WHERE id IN (${idsParams}) AND deleted_at IS NULL`,
        );
        const upBuilt = upQb.build();
        const res = await tx.execute(upBuilt.sql, upBuilt.params);
        deletedCount += res.rowCount;
      }

      const sessionIds = targets
        .map((r) => asNullableStr(r.session_id))
        .filter((s): s is string => s !== null);
      if (sessionIds.length > 0) {
        await this.recomputeVisitorSessionStats(tx, filter.websiteId, sessionIds);
      }
      if (siteRow) {
        await this.invalidateRollupsAfterSoftDelete(
          tx,
          mapWebsiteRow(siteRow),
          targets.map((r) => asNum(r.occurred_at)),
          filter.deletedAt,
        );
      }
      return { deletedCount };
    });
  }

  private async matchRefundsInTx(
    tx: SqlExecutor,
    website: WebsiteRecord,
    paymentId: string,
    attribution: CaptureAttributionSnapshot & { externalUserId?: string | null },
    nowMs: number,
  ): Promise<number> {
    const refunds = await tx.queryAll(
      "SELECT * FROM events WHERE website_id = ? AND payment_id = ? AND kind = 'refund' AND deleted_at IS NULL",
      [website.websiteId, paymentId],
    );
    let matched = 0;
    for (const r of refunds) {
      const eventKey = asStr(r.event_key);
      const effectiveAt = Math.max(nowMs, asNum(r.received_at));
      const appended = await this.appendEventContext(tx, {
        websiteId: website.websiteId,
        eventKey,
        visitorId: attribution.visitorId ?? null,
        sessionId: attribution.sessionId ?? null,
        externalUserId: attribution.externalUserId ?? null,
        entryContext: attribution.entryContext ?? null,
        hostname: attribution.hostname ?? null,
        path: attribution.path ?? null,
        referrer: attribution.referrer ?? null,
        channel: attribution.channel ?? null,
        attributionJson: attribution.attributionJson ?? null,
        dimensionsJson: attribution.dimensionsJson ?? null,
        sourceKind: "payment_reconcile",
        contextReceivedAt: effectiveAt,
        createdAt: effectiveAt,
      });
      await tx.execute(
        `UPDATE events
         SET visitor_id = COALESCE(?, visitor_id),
             session_id = COALESCE(?, session_id),
             external_user_id = COALESCE(?, external_user_id),
             entry_context = COALESCE(?, entry_context),
             hostname = COALESCE(?, hostname),
             path = COALESCE(?, path),
             referrer = COALESCE(?, referrer),
             channel = COALESCE(?, channel),
             attribution_json = COALESCE(?, attribution_json),
             dimensions_json = COALESCE(?, dimensions_json),
             context_received_at = ?
         WHERE id = ?`,
        [
          attribution.visitorId ?? null,
          attribution.sessionId ?? null,
          attribution.externalUserId ?? null,
          attribution.entryContext ?? null,
          attribution.hostname ?? null,
          attribution.path ?? null,
          attribution.referrer ?? null,
          attribution.channel ?? null,
          attribution.attributionJson ?? null,
          attribution.dimensionsJson ?? null,
          effectiveAt,
          r.id,
        ],
      );
      if (
        website.rollupCompactedBeforeAt !== null &&
        website.rollupCompactedBeforeAt !== undefined &&
        asNum(r.occurred_at) < website.rollupCompactedBeforeAt
      ) {
        await this.upsertDirtyDayMarker(
          tx,
          website.websiteId,
          formatDateInZone(asNum(r.occurred_at), website.timezone),
          website.timezone,
          website.currency,
          effectiveAt,
        );
      }
      if (appended || hasSnapshotAttribution(attribution)) {
        matched += 1;
      }
    }
    return matched;
  }

  async reconcileCapture(input: ReconcileCaptureInput): Promise<ReconcileCaptureResult> {
    return this.dialect.withTransaction(async (tx) => {
      const siteRow = await this.getWebsiteRow(tx, input.websiteId);
      if (!siteRow) {
        throw createHttpError("Website not found.", 404, "not_found");
      }
      const site = mapWebsiteRow(siteRow);
      const existing = await tx.queryOne(
        "SELECT * FROM events WHERE website_id = ? AND event_key = ?",
        [input.websiteId, input.eventKey],
      );

      if (existing && asNullableNum(existing.deleted_at) !== null) {
        return {
          inserted: false,
          updated: false,
          tombstoned: true,
          eventKey: input.eventKey,
          matchedRefunds: 0,
        };
      }

      let resolvedAttr: CaptureAttributionSnapshot = { ...(input.attribution ?? {}) };
      let usedCheckoutFreeze = false;
      if (
        input.checkoutId &&
        (!resolvedAttr.visitorId || !resolvedAttr.attributionJson)
      ) {
        const checkout = await tx.queryOne(
          "SELECT * FROM checkouts WHERE website_id = ? AND (checkout_id = ? OR external_checkout_ref = ?)",
          [input.websiteId, input.checkoutId, input.checkoutId],
        );
        if (checkout) {
          usedCheckoutFreeze = true;
          resolvedAttr = {
            visitorId: resolvedAttr.visitorId ?? asNullableStr(checkout.visitor_id),
            sessionId: resolvedAttr.sessionId ?? asNullableStr(checkout.session_id),
            entryContext:
              resolvedAttr.entryContext ??
              (asNullableStr(checkout.entry_context) as CaptureAttributionSnapshot["entryContext"]),
            hostname: resolvedAttr.hostname ?? asNullableStr(checkout.hostname),
            path: resolvedAttr.path ?? asNullableStr(checkout.path),
            referrer: resolvedAttr.referrer ?? asNullableStr(checkout.referrer),
            channel: resolvedAttr.channel ?? asNullableStr(checkout.channel),
            attributionJson:
              resolvedAttr.attributionJson ?? asNullableStr(checkout.attribution_json),
            dimensionsJson:
              resolvedAttr.dimensionsJson ?? asNullableStr(checkout.dimensions_json),
          };
        }
      }

      if (input.kind === "refund" && (!resolvedAttr.visitorId || !resolvedAttr.attributionJson)) {
        const capture = await tx.queryOne(
          "SELECT * FROM events WHERE website_id = ? AND payment_id = ? AND kind = 'capture' AND deleted_at IS NULL",
          [input.websiteId, input.paymentId],
        );
        if (capture) {
          resolvedAttr = {
            visitorId: resolvedAttr.visitorId ?? asNullableStr(capture.visitor_id),
            sessionId: resolvedAttr.sessionId ?? asNullableStr(capture.session_id),
            entryContext:
              resolvedAttr.entryContext ??
              (asNullableStr(capture.entry_context) as CaptureAttributionSnapshot["entryContext"]),
            hostname: resolvedAttr.hostname ?? asNullableStr(capture.hostname),
            path: resolvedAttr.path ?? asNullableStr(capture.path),
            referrer: resolvedAttr.referrer ?? asNullableStr(capture.referrer),
            channel: resolvedAttr.channel ?? asNullableStr(capture.channel),
            attributionJson:
              resolvedAttr.attributionJson ?? asJsonStr(capture.attribution_json),
            dimensionsJson:
              resolvedAttr.dimensionsJson ?? asJsonStr(capture.dimensions_json),
          };
        }
      }

      const resolvedChannel = deriveEventChannel({
        channel: resolvedAttr.channel,
        attributionJson: resolvedAttr.attributionJson,
        referrer: resolvedAttr.referrer,
        hostname: resolvedAttr.hostname,
      });

      if (!existing) {
        await tx.execute(
          `INSERT INTO events (
             id, website_id, event_key, kind, name, occurred_at, received_at,
             visitor_id, session_id, external_user_id, hostname, path, referrer,
             channel, attribution_json, metadata_json, dimensions_json, entry_context,
             context_received_at, eligibility_received_at, source, payment_provider,
             payment_id, refund_id, checkout_id, amount_minor, currency,
             site_amount_minor, site_currency, fx_rate_micros, fx_at,
             is_renewal, is_free_trial, conversion_eligible, deleted_at, import_run_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'payment_webhook', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
          [
            newId(),
            input.websiteId,
            input.eventKey,
            input.kind,
            null,
            input.occurredAt,
            input.receivedAt,
            resolvedAttr.visitorId ?? null,
            resolvedAttr.sessionId ?? null,
            input.externalUserId ?? null,
            resolvedAttr.hostname ?? null,
            resolvedAttr.path ?? null,
            resolvedAttr.referrer ?? null,
            resolvedAttr.channel ?? resolvedChannel,
            resolvedAttr.attributionJson ?? null,
            input.rawMetadataJson ?? null,
            resolvedAttr.dimensionsJson ?? null,
            resolvedAttr.entryContext ?? "complete",
            input.receivedAt,
            input.conversionEligible ? input.receivedAt : null,
            input.paymentProvider,
            input.paymentId,
            input.refundId ?? null,
            input.checkoutId ?? null,
            input.amountMinor,
            input.currency,
            input.siteAmountMinor,
            input.siteCurrency,
            input.fxRateMicros,
            input.fxAt,
            input.isRenewal,
            input.isFreeTrial,
            input.conversionEligible,
            input.importRunId ?? null,
          ],
        );

        await this.appendEventContext(tx, {
          websiteId: input.websiteId,
          eventKey: input.eventKey,
          visitorId: resolvedAttr.visitorId ?? null,
          sessionId: resolvedAttr.sessionId ?? null,
          externalUserId: input.externalUserId ?? null,
          hostname: resolvedAttr.hostname ?? null,
          path: resolvedAttr.path ?? null,
          referrer: resolvedAttr.referrer ?? null,
          channel: resolvedAttr.channel ?? resolvedChannel,
          attributionJson: resolvedAttr.attributionJson ?? null,
          dimensionsJson: resolvedAttr.dimensionsJson ?? null,
          entryContext: resolvedAttr.entryContext ?? "complete",
          conversionEligible: input.conversionEligible,
          sourceKind: "birth_snapshot",
          contextReceivedAt: input.receivedAt,
          sequenceOverride: 0,
          createdAt: input.receivedAt,
        });

        let matchedRefunds = 0;
        if (
          input.kind === "capture" &&
          hasSnapshotAttribution({
            ...resolvedAttr,
            ...(input.externalUserId !== undefined ? { externalUserId: input.externalUserId } : {}),
          })
        ) {
          matchedRefunds = await this.matchRefundsInTx(
            tx,
            site,
            input.paymentId,
            {
              ...resolvedAttr,
              ...(input.externalUserId !== undefined ? { externalUserId: input.externalUserId } : {}),
            },
            input.receivedAt,
          );
        }
        if (resolvedAttr.sessionId) {
          await this.recomputeVisitorSessionStats(tx, input.websiteId, [resolvedAttr.sessionId]);
        }
        if (
          site.rollupCompactedBeforeAt !== null &&
          site.rollupCompactedBeforeAt !== undefined &&
          input.occurredAt < site.rollupCompactedBeforeAt
        ) {
          await this.upsertDirtyDayMarker(
            tx,
            input.websiteId,
            formatDateInZone(input.occurredAt, site.timezone),
            site.timezone,
            site.currency,
            input.receivedAt,
          );
        }
        return {
          inserted: true,
          updated: false,
          tombstoned: false,
          eventKey: input.eventKey,
          matchedRefunds,
        };
      }

      const prevEligible = asBool(existing.conversion_eligible);
      const changed =
        prevEligible !== input.conversionEligible ||
        (resolvedAttr.visitorId != null &&
          asNullableStr(existing.visitor_id) !== resolvedAttr.visitorId) ||
        (resolvedAttr.sessionId != null &&
          asNullableStr(existing.session_id) !== resolvedAttr.sessionId) ||
        (resolvedAttr.hostname != null &&
          asNullableStr(existing.hostname) !== resolvedAttr.hostname) ||
        (resolvedAttr.path != null &&
          asNullableStr(existing.path) !== resolvedAttr.path) ||
        (resolvedAttr.referrer != null &&
          asNullableStr(existing.referrer) !== resolvedAttr.referrer) ||
        (resolvedAttr.channel != null &&
          asNullableStr(existing.channel) !== resolvedAttr.channel) ||
        (resolvedAttr.attributionJson != null &&
          asJsonStr(existing.attribution_json) !== resolvedAttr.attributionJson) ||
        (resolvedAttr.dimensionsJson != null &&
          asJsonStr(existing.dimensions_json) !== resolvedAttr.dimensionsJson) ||
        (resolvedAttr.entryContext != null &&
          asNullableStr(existing.entry_context) !== resolvedAttr.entryContext) ||
        (input.externalUserId != null &&
          asNullableStr(existing.external_user_id) !== input.externalUserId);

      if (changed) {
        await this.appendEventContext(tx, {
          websiteId: input.websiteId,
          eventKey: input.eventKey,
          visitorId: resolvedAttr.visitorId ?? null,
          sessionId: resolvedAttr.sessionId ?? null,
          externalUserId: input.externalUserId ?? null,
          hostname: resolvedAttr.hostname ?? null,
          path: resolvedAttr.path ?? null,
          referrer: resolvedAttr.referrer ?? null,
          channel: resolvedAttr.channel ?? null,
          attributionJson: resolvedAttr.attributionJson ?? null,
          dimensionsJson: resolvedAttr.dimensionsJson ?? null,
          entryContext: resolvedAttr.entryContext ?? null,
          conversionEligible: prevEligible !== input.conversionEligible ? input.conversionEligible : null,
          sourceKind: usedCheckoutFreeze ? "checkout_freeze" : "payment_reconcile",
          contextReceivedAt: input.receivedAt,
          createdAt: input.receivedAt,
        });

        const nextEligibilityReceivedAt =
          prevEligible !== input.conversionEligible
            ? input.conversionEligible
              ? input.receivedAt
              : null
            : asNullableNum(existing.eligibility_received_at);

        await tx.execute(
          `UPDATE events
           SET visitor_id = COALESCE(?, visitor_id),
               session_id = COALESCE(?, session_id),
               external_user_id = COALESCE(?, external_user_id),
               hostname = COALESCE(?, hostname),
               path = COALESCE(?, path),
               referrer = COALESCE(?, referrer),
               channel = COALESCE(?, channel),
               attribution_json = COALESCE(?, attribution_json),
               dimensions_json = COALESCE(?, dimensions_json),
               entry_context = COALESCE(?, entry_context),
               conversion_eligible = ?,
               context_received_at = ?,
               eligibility_received_at = ?,
               site_amount_minor = ?,
               site_currency = ?,
               fx_rate_micros = ?,
               fx_at = ?
           WHERE id = ?`,
          [
            resolvedAttr.visitorId ?? null,
            resolvedAttr.sessionId ?? null,
            input.externalUserId ?? null,
            resolvedAttr.hostname ?? null,
            resolvedAttr.path ?? null,
            resolvedAttr.referrer ?? null,
            resolvedAttr.channel ?? null,
            resolvedAttr.attributionJson ?? null,
            resolvedAttr.dimensionsJson ?? null,
            resolvedAttr.entryContext ?? null,
            input.conversionEligible,
            input.receivedAt,
            nextEligibilityReceivedAt,
            input.siteAmountMinor,
            input.siteCurrency,
            input.fxRateMicros,
            input.fxAt,
            existing.id,
          ],
        );
      }

      let matchedRefunds = 0;
      if (
        input.kind === "capture" &&
        hasSnapshotAttribution({
          ...resolvedAttr,
          ...(input.externalUserId !== undefined ? { externalUserId: input.externalUserId } : {}),
        })
      ) {
        matchedRefunds = await this.matchRefundsInTx(
          tx,
          site,
          input.paymentId,
          {
            ...resolvedAttr,
            ...(input.externalUserId !== undefined ? { externalUserId: input.externalUserId } : {}),
          },
          input.receivedAt,
        );
      }
      if (resolvedAttr.sessionId) {
        await this.recomputeVisitorSessionStats(tx, input.websiteId, [resolvedAttr.sessionId]);
      }
      if (
        changed &&
        site.rollupCompactedBeforeAt !== null &&
        site.rollupCompactedBeforeAt !== undefined &&
        asNum(existing.occurred_at) < site.rollupCompactedBeforeAt
      ) {
        await this.upsertDirtyDayMarker(
          tx,
          input.websiteId,
          formatDateInZone(asNum(existing.occurred_at), site.timezone),
          site.timezone,
          site.currency,
          input.receivedAt,
        );
      }

      return {
        inserted: false,
        updated: changed,
        tombstoned: false,
        eventKey: input.eventKey,
        matchedRefunds,
      };
    });
  }

  async matchRefundsToCapture(
    websiteId: string,
    paymentId: string,
    attribution: CaptureAttributionSnapshot,
  ): Promise<number> {
    return this.dialect.withTransaction(async (tx) => {
      const siteRow = await this.getWebsiteRow(tx, websiteId);
      if (!siteRow) return 0;
      return this.matchRefundsInTx(tx, mapWebsiteRow(siteRow), paymentId, attribution, Date.now());
    });
  }

  async createCheckoutSnapshot(input: CreateCheckoutInput): Promise<CheckoutSnapshotRecord> {
    const id = newId();
    await this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT id FROM checkouts WHERE website_id = ? AND checkout_id = ?",
        [input.websiteId, input.checkoutId],
      );
      if (existing) {
        await tx.execute(
          `UPDATE checkouts
           SET external_checkout_ref = COALESCE(?, external_checkout_ref),
               external_user_id = COALESCE(?, external_user_id),
               visitor_id = COALESCE(?, visitor_id),
               session_id = COALESCE(?, session_id),
               entry_context = COALESCE(?, entry_context),
               hostname = COALESCE(?, hostname),
               path = COALESCE(?, path),
               referrer = COALESCE(?, referrer),
               channel = COALESCE(?, channel),
               attribution_json = COALESCE(?, attribution_json),
               dimensions_json = COALESCE(?, dimensions_json),
               expires_at = ?
           WHERE id = ?`,
          [
            input.externalCheckoutRef ?? null,
            input.externalUserId ?? null,
            input.visitorId ?? null,
            input.sessionId ?? null,
            input.entryContext ?? null,
            input.hostname ?? null,
            input.path ?? null,
            input.referrer ?? null,
            input.channel ?? null,
            input.attributionJson ?? null,
            input.dimensionsJson ?? null,
            input.expiresAt,
            existing.id,
          ],
        );
      } else {
        await tx.execute(
          `INSERT INTO checkouts (
             id, website_id, checkout_id, external_checkout_ref, external_user_id,
             visitor_id, session_id, entry_context, hostname, path, referrer,
             channel, attribution_json, dimensions_json, created_at, expires_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            input.websiteId,
            input.checkoutId,
            input.externalCheckoutRef ?? null,
            input.externalUserId ?? null,
            input.visitorId ?? null,
            input.sessionId ?? null,
            input.entryContext ?? null,
            input.hostname ?? null,
            input.path ?? null,
            input.referrer ?? null,
            input.channel ?? null,
            input.attributionJson ?? null,
            input.dimensionsJson ?? null,
            input.createdAt,
            input.expiresAt,
          ],
        );
      }
    });
    const row = await this.dialect.queryOne(
      "SELECT * FROM checkouts WHERE website_id = ? AND checkout_id = ?",
      [input.websiteId, input.checkoutId],
    );
    return mapCheckoutRow(row!);
  }

  async findCheckoutSnapshot(
    websiteId: string,
    checkoutIdOrRef: string,
  ): Promise<CheckoutSnapshotRecord | null> {
    const row = await this.dialect.queryOne(
      "SELECT * FROM checkouts WHERE website_id = ? AND (checkout_id = ? OR external_checkout_ref = ?) ORDER BY created_at DESC LIMIT 1",
      [websiteId, checkoutIdOrRef, checkoutIdOrRef],
    );
    return row ? mapCheckoutRow(row) : null;
  }

  private async queryGoalSeriesForWindow(
    query: Omit<ReportWindowQuery, "comparison">,
    slots: readonly number[],
  ): Promise<Record<string, Array<{ at: number; visitors: number; completions: number }>>> {
    if (slots.length === 0) return {};
    const qb = new SqlQueryBuilder();
    const isPg = this.dialect.flavor === "postgres";
    const trueLit = isPg ? "TRUE" : "1";
    let sourceTable = "events";
    const ctes: string[] = [];

    if (query.asOf !== undefined) {
      ctes.push(
        buildAsOfFoldedEventsCte(this.dialect.flavor, qb, {
          websiteId: query.websiteId,
          asOf: query.asOf,
          startAt: query.startAt,
          endAtExclusive: query.endAtExclusive,
        }).replace(/^WITH\s+/i, ""),
      );
      sourceTable = "folded_events";
    }

    const cohort = buildCohortEventsCte(this.dialect.flavor, sourceTable, qb, {
      websiteId: query.asOf === undefined ? query.websiteId : undefined,
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      includeDeletedFilter: query.asOf === undefined,
      filters: query.filters,
    });
    ctes.push(cohort.cohortCteSql);

    const tuples = slots
      .map((s, idx) => {
        const e = idx + 1 < slots.length ? slots[idx + 1] : query.endAtExclusive;
        return `(${idx}, ${s}, ${e})`;
      })
      .join(", ");
    ctes.push(`slot_bounds(slot_index, slot_start, slot_end) AS (VALUES ${tuples})`);

    const sql = `WITH ${ctes.join(", ")}
      SELECT
        sb.slot_index,
        CASE WHEN ce.kind = 'capture' THEN '@payment' ELSE ce.name END AS goal_name,
        COUNT(DISTINCT ce.visitor_id) AS visitors,
        COUNT(*) AS completions
      FROM cohort_events ce
      INNER JOIN slot_bounds sb
        ON ce.occurred_at >= sb.slot_start AND ce.occurred_at < sb.slot_end
      WHERE (ce.kind = 'goal' AND ce.name IS NOT NULL AND ce.name != '')
         OR (ce.kind = 'capture' AND ce.conversion_eligible = ${trueLit})
      GROUP BY sb.slot_index, CASE WHEN ce.kind = 'capture' THEN '@payment' ELSE ce.name END`;

    const built = qb.build();
    const rows = await this.dialect.queryAll(sql, built.params);
    const goalSeries: Record<string, Array<{ at: number; visitors: number; completions: number }>> =
      {};
    for (const r of rows) {
      const goalName = asNullableStr(r.goal_name);
      const slotIdx = asNum(r.slot_index, -1);
      if (!goalName || slotIdx < 0 || slotIdx >= slots.length) continue;
      let arr = goalSeries[goalName];
      if (!arr) {
        arr = slots.map((at) => ({ at, visitors: 0, completions: 0 }));
        goalSeries[goalName] = arr;
      }
      arr[slotIdx] = {
        at: slots[slotIdx],
        visitors: asNum(r.visitors, 0),
        completions: asNum(r.completions, 0),
      };
    }
    return goalSeries;
  }

  private async resolveFirstObservedAt(websiteId: string, asOf?: number): Promise<number | null> {
    const evRow =
      asOf !== undefined
        ? await this.dialect.queryOne(
            `SELECT MIN(occurred_at) AS min_at
             FROM events
             WHERE website_id = ?
               AND kind NOT IN ('crawler', 'identify')
               AND received_at <= ?
               AND (deleted_at IS NULL OR deleted_at > ?)`,
            [websiteId, asOf, asOf],
          )
        : await this.dialect.queryOne(
            `SELECT MIN(occurred_at) AS min_at
             FROM events
             WHERE website_id = ?
               AND deleted_at IS NULL
               AND kind NOT IN ('crawler', 'identify')`,
            [websiteId],
          );

    const rollupRows =
      asOf !== undefined
        ? await this.dialect.queryAll(
            `SELECT start_at, metrics_json
             FROM daily_rollups
             WHERE website_id = ?
               AND kind IN ('site_day', 'archive_period')
               AND start_at <= ?
               AND updated_at <= ?
             ORDER BY start_at ASC`,
            [websiteId, asOf, asOf],
          )
        : await this.dialect.queryAll(
            `SELECT start_at, metrics_json
             FROM daily_rollups
             WHERE website_id = ?
               AND kind IN ('site_day', 'archive_period')
             ORDER BY start_at ASC`,
            [websiteId],
          );

    let minAt = asNullableNum(evRow?.min_at);
    for (const rr of rollupRows) {
      const m = parseRollupMetrics(rr.metrics_json ? String(rr.metrics_json) : null);
      if (
        m.visitors <= 0 &&
        m.sessions <= 0 &&
        m.pageviews <= 0 &&
        m.payments <= 0 &&
        (m.events ?? 0) <= 0
      ) {
        continue;
      }
      const startAt = asNullableNum(rr.start_at);
      if (startAt !== null && (minAt === null || startAt < minAt)) {
        minAt = startAt;
      }
      break;
    }
    return minAt;
  }

  private async runReportWindowSingle(
    query: Omit<ReportWindowQuery, "comparison"> & { skipBreakdowns?: boolean },
  ): Promise<{
    summary: ReportWindowResult["summary"];
    series: ReportWindowResult["series"];
    breakdowns: Record<string, BreakdownItem[]>;
    coverage: ReportWindowResult["coverage"];
    currencyBuckets: CurrencyDayBucket[];
    unmappedCurrencyDays: UnmappedCurrencyDay[];
    goalSeries: Record<string, Array<{ at: number; visitors: number; completions: number }>>;
  }> {
    const interval: ReportInterval = query.interval ?? "day";
    const seriesBuild = buildEmptySeries(
      query.startAt,
      query.endAtExclusive,
      query.timezone,
      interval,
      query.currency,
    );
    const { slots, index: slotIndexOf, points } = seriesBuild;

    const canCheckRollups =
      query.asOf === undefined && (!query.filters || query.filters.length === 0);
    let fallbackArchiveBreakdowns: DailyRollupRecord[] = [];

    if (canCheckRollups) {
      const dateKeys = dateKeysForRange(query.startAt, query.endAtExclusive, query.timezone);
      const rollupRows = await this.dialect.queryAll(
        `SELECT * FROM daily_rollups
         WHERE website_id = ?
           AND kind IN ('site_day', 'archive_period', 'archive_breakdown', 'audience_hashes', 'dirty_day')
           AND ((end_at_exclusive > ? AND start_at < ?) OR date_key IN (${dateKeys.length > 0 ? dateKeys.map(() => "?").join(", ") : "''"}))`,
        [query.websiteId, query.startAt, query.endAtExclusive, ...dateKeys],
      );

      if (rollupRows.length > 0) {
        const mappedRollups = rollupRows.map(mapDailyRollupRow);
        const dirtyDates = new Set(
          mappedRollups.filter((r) => r.kind === "dirty_day").map((r) => r.dateKey),
        );
        const matchesRollupWindow = (r: DailyRollupRecord): boolean => {
          if (r.timezone === query.timezone) {
            return r.endAtExclusive > query.startAt && r.startAt < query.endAtExclusive;
          }
          if (dateKeys.includes(r.dateKey)) return true;
          if (r.startDateKey && r.endDateKey) {
            return dateKeys.some((dk) => dk >= r.startDateKey! && dk < r.endDateKey!);
          }
          return false;
        };
        const archivePeriods = mappedRollups.filter(
          (r) => r.kind === "archive_period" && matchesRollupWindow(r),
        );
        const archiveBreakdowns = mappedRollups.filter(
          (r) => r.kind === "archive_breakdown" && matchesRollupWindow(r),
        );
        fallbackArchiveBreakdowns = archiveBreakdowns;
        const cleanSiteDays = mappedRollups.filter(
          (r) =>
            r.kind === "site_day" &&
            r.importRunId == null &&
            r.timezone === query.timezone &&
            !dirtyDates.has(r.dateKey) &&
            r.startAt >= query.startAt &&
            r.endAtExclusive <= query.endAtExclusive &&
            interval !== "hour",
        );

        if (archivePeriods.length > 0 || cleanSiteDays.length > 0) {
          const allRollupPeriods: DailyRollupRecord[] = [];
          const cleanSiteDateKeys = new Set(cleanSiteDays.map((r) => r.dateKey));
          const seenPeriodKeys = new Set<string>();
          for (const r of cleanSiteDays) {
            const pk = `${r.dateKey}:${r.dimensionKey}:${r.dimensionValue}`;
            if (!seenPeriodKeys.has(pk)) {
              seenPeriodKeys.add(pk);
              allRollupPeriods.push(r);
            }
          }
          for (const r of archivePeriods) {
            const pk = `${r.dateKey}:${r.dimensionKey}:${r.dimensionValue}`;
            if (!cleanSiteDateKeys.has(r.dateKey) && !seenPeriodKeys.has(pk)) {
              seenPeriodKeys.add(pk);
              allRollupPeriods.push(r);
            }
          }
          const coveredRanges: Array<[number, number]> = [];
          const currencyBuckets: CurrencyDayBucket[] = [];
          const unmappedMap = new Map<string, UnmappedCurrencyDay>();

          let aggSessions = 0;
          let aggPageviews = 0;
          let aggBounces = 0;
          let aggDuration = 0;
          let aggPayments = 0;
          let aggRenewalPayments = 0;
          let aggGross = 0;
          let aggRefunds = 0;
          let aggRenewalMinor = 0;
          let aggRenewalRefunds = 0;
          let sumPeriodVisitors = 0;
          let maxPeriodVisitors = 0;
          let sumPeriodCustomers = 0;

          for (const pr of allRollupPeriods) {
            const conv = convertRollupMetricsCurrency(pr, query.currency, query.fxRatesByCurrencyDay);
            if (conv.unmapped) {
              unmappedMap.set(`${conv.unmapped.currency}:${conv.unmapped.dateKey}`, conv.unmapped);
            }
            if (conv.currencyBucket) {
              currencyBuckets.push(conv.currencyBucket);
            }
            const m = conv.metrics;
            coveredRanges.push([pr.startAt, pr.endAtExclusive]);
            aggSessions += m.sessions;
            aggPageviews += m.pageviews;
            aggBounces += m.bounces;
            aggDuration += m.durationMsSum;
            aggPayments += m.payments;
            aggRenewalPayments += m.renewalPayments;
            aggGross += m.grossMinor;
            aggRefunds += m.refundsMinor;
            aggRenewalMinor += m.renewalMinor;
            aggRenewalRefunds += m.renewalRefundsMinor;
            sumPeriodVisitors += m.visitors;
            if (m.visitors > maxPeriodVisitors) maxPeriodVisitors = m.visitors;
            sumPeriodCustomers += m.customers ?? 0;

            const sIdx =
              pr.timezone === query.timezone
                ? slotIndexOf(Math.max(query.startAt, pr.startAt))
                : (() => {
                    const byKey = points.findIndex((pt) => pt.dateKey === pr.dateKey);
                    return byKey >= 0 ? byKey : slotIndexOf(Math.max(query.startAt, pr.startAt));
                  })();
            if (sIdx >= 0 && sIdx < points.length) {
              const pt = points[sIdx];
              pt.visitors += m.visitors;
              pt.newVisitors += m.newVisitors;
              pt.returningVisitors += m.returningVisitors;
              pt.customers += m.customers ?? 0;
              pt.sessions += m.sessions;
              pt.pageviews += m.pageviews;
              pt.bounces += m.bounces;
              pt.durationMsSum += m.durationMsSum;
              pt.payments += m.payments;
              pt.renewalPayments += m.renewalPayments;
              pt.grossMinor += m.grossMinor;
              pt.refundsMinor += m.refundsMinor;
              pt.netFlowMinor = pt.grossMinor - pt.refundsMinor;
              pt.renewalMinor += m.renewalMinor;
              pt.renewalRefundsMinor += m.renewalRefundsMinor;
            }
          }

          const hashRows = mappedRollups.filter((r) => {
            if (r.kind !== "audience_hashes") return false;
            if (r.importRunId == null) {
              return (
                r.timezone === query.timezone &&
                !dirtyDates.has(r.dateKey) &&
                r.startAt >= query.startAt &&
                r.endAtExclusive <= query.endAtExclusive
              );
            }
            return matchesRollupWindow(r);
          });

          const allHashes = new Set<string>();
          const customerHashes = new Set<string>();
          const newHashes = new Set<string>();
          const returningHashes = new Set<string>();
          const allHashRows: DailyRollupRecord[] = [];
          const customerHashRows: DailyRollupRecord[] = [];
          const newHashRows: DailyRollupRecord[] = [];
          const returningHashRows: DailyRollupRecord[] = [];

          for (const hr of hashRows) {
            const hashes = decodeDigestBlob(hr.blobBytes);
            if (hr.dimensionKey === "all") {
              allHashRows.push(hr);
              for (const h of hashes) allHashes.add(h);
            } else if (hr.dimensionKey === "customer") {
              customerHashRows.push(hr);
              for (const h of hashes) customerHashes.add(h);
            } else if (hr.dimensionKey === "new_visitor") {
              newHashRows.push(hr);
              for (const h of hashes) newHashes.add(h);
            } else if (hr.dimensionKey === "returning_visitor") {
              returningHashRows.push(hr);
              for (const h of hashes) returningHashes.add(h);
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
          const hasAllArchiveHashes =
            allHashRows.length > 0 &&
            allRollupPeriods.every(
              (pr) =>
                parseRollupMetrics(pr.metricsJson).visitors === 0 ||
                allHashRows.some((hr) => hashRowCoversPeriod(hr, pr)),
            );
          const hasCustomerArchiveHashes =
            (customerHashRows.length > 0 || hasAllArchiveHashes) &&
            allRollupPeriods.every(
              (pr) =>
                (parseRollupMetrics(pr.metricsJson).customers ?? 0) === 0 ||
                customerHashRows.some((hr) => hashRowCoversPeriod(hr, pr)),
            );
          const hasNewArchiveHashes =
            (newHashRows.length > 0 || hasAllArchiveHashes) &&
            allRollupPeriods.every(
              (pr) =>
                parseRollupMetrics(pr.metricsJson).newVisitors === 0 ||
                newHashRows.some((hr) => hashRowCoversPeriod(hr, pr)),
            );
          const hasReturningArchiveHashes =
            (returningHashRows.length > 0 || hasAllArchiveHashes) &&
            allRollupPeriods.every(
              (pr) =>
                parseRollupMetrics(pr.metricsJson).returningVisitors === 0 ||
                returningHashRows.some((hr) => hashRowCoversPeriod(hr, pr)),
            );

          coveredRanges.sort((a, b) => a[0] - b[0]);
          const uncoveredIntervals: Array<[number, number]> = [];
          let cursor = query.startAt;
          for (const [rStart, rEnd] of coveredRanges) {
            const clampedStart = Math.max(query.startAt, rStart);
            const clampedEnd = Math.min(query.endAtExclusive, rEnd);
            if (clampedEnd <= clampedStart) continue;
            if (clampedStart > cursor) {
              uncoveredIntervals.push([cursor, clampedStart]);
            }
            if (clampedEnd > cursor) cursor = clampedEnd;
          }
          if (cursor < query.endAtExclusive) {
            uncoveredIntervals.push([cursor, query.endAtExclusive]);
          }

          const liveVisitorDigests = new Set<string>();
          const liveCustomerDigests = new Set<string>();
          const liveNewDigests = new Set<string>();
          const liveRetDigests = new Set<string>();
          const liveBreakdownLayers: Array<Record<string, BreakdownItem[]>> = [];
          const liveVisitorLayers: LiveBreakdownVisitorLayer[] = [];
          const requestedBreakdownDims = query.skipBreakdowns
            ? []
            : query.fields && query.fields.length > 0
              ? query.fields.filter((f): f is BreakdownDimension =>
                  (SQL_BREAKDOWN_DIMENSIONS as readonly string[]).includes(f),
                )
              : [...SQL_BREAKDOWN_DIMENSIONS];
          const cleanSiteDaySpans =
            requestedBreakdownDims.length > 0
              ? mergeIntervals(
                  cleanSiteDays.map(
                    (r) =>
                      [
                        Math.max(query.startAt, r.startAt),
                        Math.min(query.endAtExclusive, r.endAtExclusive),
                      ] as [number, number],
                  ),
                )
              : [];
          const dedupLiveBreakdowns = uncoveredIntervals.length + cleanSiteDaySpans.length > 1;

          for (const [uStart, uEnd] of uncoveredIntervals) {
            const liveSub = await this.runRawSqlReport({
              ...query,
              startAt: uStart,
              endAtExclusive: uEnd,
              collectBreakdownVisitorSets: dedupLiveBreakdowns,
            });
            aggSessions += liveSub.summary.sessions;
            aggPageviews += liveSub.summary.pageviews;
            aggBounces += liveSub.summary.bounces;
            aggDuration += liveSub.summary.durationMsSum;
            aggPayments += liveSub.summary.payments;
            aggRenewalPayments += liveSub.summary.renewalPayments;
            aggGross += liveSub.summary.grossMinor;
            aggRefunds += liveSub.summary.refundsMinor;
            aggRenewalMinor += liveSub.summary.renewalMinor;
            aggRenewalRefunds += liveSub.summary.renewalRefundsMinor;
            liveBreakdownLayers.push(liveSub.breakdowns);
            if (liveSub.breakdownVisitorSets) {
              liveVisitorLayers.push(liveSub.breakdownVisitorSets);
            }
            for (const b of liveSub.currencyBuckets) currencyBuckets.push(b);
            for (const u of liveSub.unmappedCurrencyDays) {
              unmappedMap.set(`${u.currency}:${u.dateKey}`, u);
            }
            for (const lv of liveSub.visitorStats) {
              const digest = visitorAudienceDigestHex(query.websiteId, lv.visitorId);
              allHashes.add(digest);
              liveVisitorDigests.add(digest);
              if (lv.isCustomer) {
                customerHashes.add(digest);
                liveCustomerDigests.add(digest);
              }
              if (lv.minOrdinal === 1) {
                newHashes.add(digest);
                liveNewDigests.add(digest);
              } else if (lv.minOrdinal !== null && lv.minOrdinal >= 2) {
                returningHashes.add(digest);
                liveRetDigests.add(digest);
              }
            }
            for (const lpt of liveSub.series) {
              const sIdx = slotIndexOf(lpt.startAt);
              if (sIdx >= 0 && sIdx < points.length) {
                const pt = points[sIdx];
                pt.visitors += lpt.visitors;
                pt.newVisitors += lpt.newVisitors;
                pt.returningVisitors += lpt.returningVisitors;
                pt.unknownVisitors += lpt.unknownVisitors;
                pt.customers += lpt.customers;
                pt.sessions += lpt.sessions;
                pt.pageviews += lpt.pageviews;
                pt.bounces += lpt.bounces;
                pt.durationMsSum += lpt.durationMsSum;
                pt.payments += lpt.payments;
                pt.renewalPayments += lpt.renewalPayments;
                pt.grossMinor += lpt.grossMinor;
                pt.refundsMinor += lpt.refundsMinor;
                pt.netFlowMinor = pt.grossMinor - pt.refundsMinor;
                pt.renewalMinor += lpt.renewalMinor;
                pt.renewalRefundsMinor += lpt.renewalRefundsMinor;
              }
            }
          }

          for (const [cStart, cEnd] of cleanSiteDaySpans) {
            const cleanSub = await this.runRawSqlReport({
              ...query,
              fields: requestedBreakdownDims,
              startAt: cStart,
              endAtExclusive: cEnd,
              collectBreakdownVisitorSets: dedupLiveBreakdowns,
            });
            liveBreakdownLayers.push(cleanSub.breakdowns);
            if (cleanSub.breakdownVisitorSets) {
              liveVisitorLayers.push(cleanSub.breakdownVisitorSets);
            }
            for (const u of cleanSub.unmappedCurrencyDays) {
              unmappedMap.set(`${u.currency}:${u.dateKey}`, u);
            }
          }

          for (const pt of points) {
            const rebuilt = buildSummaryTotals({
              visitors: pt.visitors,
              newVisitors: pt.newVisitors,
              returningVisitors: pt.returningVisitors,
              unknownVisitors: pt.unknownVisitors,
              customers: pt.customers,
              sessions: pt.sessions,
              pageviews: pt.pageviews,
              bounces: pt.bounces,
              durationMsSum: pt.durationMsSum,
              payments: pt.payments,
              renewalPayments: pt.renewalPayments,
              grossMinor: pt.grossMinor,
              refundsMinor: pt.refundsMinor,
              renewalMinor: pt.renewalMinor,
              renewalRefundsMinor: pt.renewalRefundsMinor,
              currency: query.currency,
              includeRenewalRevenue: query.includeRenewalRevenue,
              revenueMetric: query.revenueMetric,
            });
            Object.assign(pt, rebuilt);
          }

          const hasExactHashes = hasAllArchiveHashes;
          const liveVisitorsTotal = liveVisitorDigests.size;
          const totalVisitors = hasExactHashes
            ? allHashes.size
            : maxPeriodVisitors + liveVisitorsTotal;
          const effectiveCustomers = hasCustomerArchiveHashes
            ? customerHashes.size
            : sumPeriodCustomers + liveCustomerDigests.size;
          const newCount = hasNewArchiveHashes ? newHashes.size : liveNewDigests.size;
          let retCount = 0;
          const activeNewSet = hasNewArchiveHashes ? newHashes : liveNewDigests;
          if (hasReturningArchiveHashes) {
            for (const h of returningHashes) {
              if (!activeNewSet.has(h)) retCount++;
            }
          } else {
            for (const h of liveRetDigests) {
              if (!activeNewSet.has(h)) retCount++;
            }
          }
          const unknownCount = Math.max(0, totalVisitors - newCount - retCount);

          const summary = buildSummaryTotals({
            visitors: totalVisitors,
            newVisitors: newCount,
            returningVisitors: retCount,
            unknownVisitors: unknownCount,
            customers: effectiveCustomers,
            sessions: aggSessions,
            pageviews: aggPageviews,
            bounces: aggBounces,
            durationMsSum: aggDuration,
            payments: aggPayments,
            renewalPayments: aggRenewalPayments,
            grossMinor: aggGross,
            refundsMinor: aggRefunds,
            renewalMinor: aggRenewalMinor,
            renewalRefundsMinor: aggRenewalRefunds,
            currency: query.currency,
            includeRenewalRevenue: query.includeRenewalRevenue,
            revenueMetric: query.revenueMetric,
          });

          const requestedMergeDims = query.skipBreakdowns
            ? []
            : query.fields && query.fields.length > 0
              ? query.fields.filter(
                  (f) =>
                    (SQL_BREAKDOWN_DIMENSIONS as readonly string[]).includes(f) ||
                    archiveBreakdowns.some((r) => r.dimensionKey === f),
                )
              : [
                  ...new Set([
                    ...SQL_BREAKDOWN_DIMENSIONS,
                    ...archiveBreakdowns.map((r) => r.dimensionKey),
                  ]),
                ];
          const breakdowns = mergeArchiveAndLiveBreakdowns({
            requestedDims: requestedMergeDims,
            archiveBreakdowns,
            liveBreakdownLayers,
            liveVisitorLayers: liveVisitorLayers.length > 0 ? liveVisitorLayers : undefined,
            currency: query.currency,
            revenueMetric: query.revenueMetric,
            includeRenewalRevenue: query.includeRenewalRevenue,
            fxRatesByCurrencyDay: query.fxRatesByCurrencyDay,
            unmappedMap,
          });

          const minRange = Math.max(maxPeriodVisitors, liveVisitorsTotal);
          const maxRange = sumPeriodVisitors + liveVisitorsTotal;
          const coverage: ReportWindowResult["coverage"] = hasExactHashes
            ? { complete: true, visitorDedup: "exact" }
            : {
                complete: false,
                visitorDedup: "approximate",
                visitorRange: [minRange, maxRange],
              };

          const goalSeries = await this.queryGoalSeriesForWindow(query, slots);

          return {
            summary,
            series: points,
            breakdowns,
            coverage,
            currencyBuckets,
            unmappedCurrencyDays: [...unmappedMap.values()],
            goalSeries,
          };
        }
      }
    }

    const rawRes = await this.runRawSqlReport(query);
    const goalSeries = await this.queryGoalSeriesForWindow(query, slots);
    if (fallbackArchiveBreakdowns.length > 0 && !query.skipBreakdowns) {
      const unmappedMap = new Map<string, UnmappedCurrencyDay>(
        rawRes.unmappedCurrencyDays.map((u) => [`${u.currency}:${u.dateKey}`, u]),
      );
      const requestedMergeDims =
        query.fields && query.fields.length > 0
          ? query.fields.filter(
              (f) =>
                (SQL_BREAKDOWN_DIMENSIONS as readonly string[]).includes(f) ||
                fallbackArchiveBreakdowns.some((r) => r.dimensionKey === f),
            )
          : [
              ...new Set([
                ...SQL_BREAKDOWN_DIMENSIONS,
                ...fallbackArchiveBreakdowns.map((r) => r.dimensionKey),
              ]),
            ];
      const breakdowns = mergeArchiveAndLiveBreakdowns({
        requestedDims: requestedMergeDims,
        archiveBreakdowns: fallbackArchiveBreakdowns,
        liveBreakdownLayers: [rawRes.breakdowns],
        currency: query.currency,
        revenueMetric: query.revenueMetric,
        includeRenewalRevenue: query.includeRenewalRevenue,
        fxRatesByCurrencyDay: query.fxRatesByCurrencyDay,
        unmappedMap,
      });
      return {
        summary: rawRes.summary,
        series: rawRes.series,
        breakdowns,
        coverage: { complete: true, visitorDedup: "exact" },
        currencyBuckets: rawRes.currencyBuckets,
        unmappedCurrencyDays: [...unmappedMap.values()],
        goalSeries,
      };
    }
    return {
      summary: rawRes.summary,
      series: rawRes.series,
      breakdowns: rawRes.breakdowns,
      coverage: { complete: true, visitorDedup: "exact" },
      currencyBuckets: rawRes.currencyBuckets,
      unmappedCurrencyDays: rawRes.unmappedCurrencyDays,
      goalSeries,
    };
  }

  private async runRawSqlReport(
    query: Omit<ReportWindowQuery, "comparison"> & {
      collectBreakdownVisitorSets?: boolean;
      skipBreakdowns?: boolean;
    },
  ): Promise<{
    summary: ReportWindowResult["summary"];
    series: ReportWindowResult["series"];
    breakdowns: Record<string, BreakdownItem[]>;
    breakdownVisitorSets?: LiveBreakdownVisitorLayer;
    currencyBuckets: CurrencyDayBucket[];
    unmappedCurrencyDays: UnmappedCurrencyDay[];
    visitorStats: Array<{ visitorId: string; minOrdinal: number | null; isCustomer: boolean }>;
  }> {
    const interval: ReportInterval = query.interval ?? "day";
    const seriesBuild = buildEmptySeries(
      query.startAt,
      query.endAtExclusive,
      query.timezone,
      interval,
      query.currency,
    );
    const { slots, points } = seriesBuild;
    const isPg = this.dialect.flavor === "postgres";
    const trueLit = isPg ? "TRUE" : "1";

    const buildSlotBoundsCte = () => {
      const tuples = slots
        .map((s, idx) => {
          const e = idx + 1 < slots.length ? slots[idx + 1] : query.endAtExclusive;
          if (!Number.isSafeInteger(idx) || !Number.isSafeInteger(s) || !Number.isSafeInteger(e)) {
            throw new Error("Invalid calendar slot bounds.");
          }
          return `(${idx}, ${s}, ${e})`;
        })
        .join(", ");
      return `slot_bounds(slot_index, slot_start, slot_end) AS (VALUES ${tuples})`;
    };

    const prepareCohortPrefix = (qb: SqlQueryBuilder) => {
      let sourceTable = "events";
      const prefixCtes: string[] = [];
      if (query.asOf !== undefined) {
        prefixCtes.push(
          buildAsOfFoldedEventsCte(this.dialect.flavor, qb, {
            websiteId: query.websiteId,
            asOf: query.asOf,
            startAt: query.startAt,
            endAtExclusive: query.endAtExclusive,
          }).replace(/^WITH\s+/i, ""),
        );
        sourceTable = "folded_events";
      }
      const cohort = buildCohortEventsCte(this.dialect.flavor, sourceTable, qb, {
        websiteId: query.asOf === undefined ? query.websiteId : undefined,
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
        includeDeletedFilter: query.asOf === undefined,
        filters: query.filters,
      });
      prefixCtes.push(cohort.cohortCteSql);
      prefixCtes.push(buildSlotBoundsCte());
      const elapsedMsExpr = elapsedSecondsToMsSqlExpr(this.dialect.flavor, "cohort_events", qb);
      prefixCtes.push(`
        cohort_session_raw AS (
          SELECT
            session_id,
            SUM(CASE WHEN kind = 'pageview' THEN 1 ELSE 0 END) AS pageviews,
            SUM(CASE WHEN kind = 'goal' THEN 1 ELSE 0 END) AS goals_count,
            SUM(CASE WHEN kind = 'capture' AND conversion_eligible = ${trueLit} THEN 1 ELSE 0 END) AS eligible_captures,
            MAX(occurred_at) - MIN(occurred_at) AS span_ms,
            COALESCE(MAX(${elapsedMsExpr}), 0) AS elapsed_ms
          FROM cohort_events
          WHERE session_id IS NOT NULL
          GROUP BY session_id
        ),
        session_stats AS (${
          query.asOf === undefined
            ? `
          SELECT
            cs.session_id,
            CASE
              WHEN vs.id IS NOT NULL THEN (CASE WHEN vs.bounced = ${trueLit} THEN 1 ELSE 0 END)
              ELSE (CASE WHEN cs.pageviews <= 1 AND cs.goals_count = 0 AND cs.eligible_captures = 0 THEN 1 ELSE 0 END)
            END AS is_bounced,
            CASE
              WHEN vs.id IS NOT NULL THEN
                CASE
                  WHEN COALESCE(vs.duration_ms, 0) >= cs.span_ms AND COALESCE(vs.duration_ms, 0) >= cs.elapsed_ms THEN COALESCE(vs.duration_ms, 0)
                  WHEN cs.elapsed_ms >= cs.span_ms THEN cs.elapsed_ms
                  ELSE cs.span_ms
                END
              ELSE
                CASE
                  WHEN cs.elapsed_ms >= cs.span_ms THEN cs.elapsed_ms
                  ELSE cs.span_ms
                END
            END AS duration_ms
          FROM cohort_session_raw cs
          LEFT JOIN visitor_sessions vs
            ON vs.website_id = ${qb.pushParam(query.websiteId)} AND vs.session_id = cs.session_id`
            : `
          SELECT
            cs.session_id,
            CASE WHEN cs.pageviews <= 1 AND cs.goals_count = 0 AND cs.eligible_captures = 0 THEN 1 ELSE 0 END AS is_bounced,
            CASE WHEN cs.elapsed_ms >= cs.span_ms THEN cs.elapsed_ms ELSE cs.span_ms END AS duration_ms
          FROM cohort_session_raw cs`
        }
        ),
        event_slotted AS (
          SELECT
            ce.*,
            sb.slot_index
          FROM cohort_events ce
          INNER JOIN slot_bounds sb
            ON ce.occurred_at >= sb.slot_start AND ce.occurred_at < sb.slot_end
        )`);
      return {
        cteSql: `WITH ${prefixCtes.join(", ")}`,
        positiveGoals: cohort.positiveGoals,
        allMetadata: cohort.allMetadata,
      };
    };

    const visitorQb = new SqlQueryBuilder();
    const { cteSql: visitorCteSql, positiveGoals, allMetadata } = prepareCohortPrefix(visitorQb);
    const goalFilterMatchExpr = buildGoalFilterCondition(
      this.dialect.flavor,
      "ce",
      positiveGoals,
      allMetadata,
      visitorQb,
    );

    const summaryTotalsRow = await (async () => {
      const hasGoalStats = Boolean(goalFilterMatchExpr);
      const fullCte = goalFilterMatchExpr
        ? `${visitorCteSql},
        goal_stats AS (
          SELECT
            COUNT(DISTINCT ce.visitor_id) AS goal_visitors,
            COUNT(*) AS goal_completions
          FROM cohort_events ce
          WHERE ${goalFilterMatchExpr}
        )`
        : visitorCteSql;

      const fixedSql = `${fullCte}
        SELECT
          (SELECT COUNT(DISTINCT visitor_id) FROM cohort_events WHERE visitor_id IS NOT NULL) AS visitors,
          (SELECT COUNT(*) FROM (SELECT visitor_id, MIN(visit_ordinal) AS min_ord FROM cohort_events WHERE visitor_id IS NOT NULL GROUP BY visitor_id) vt WHERE vt.min_ord = 1) AS new_visitors,
          (SELECT COUNT(*) FROM (SELECT visitor_id, MIN(visit_ordinal) AS min_ord FROM cohort_events WHERE visitor_id IS NOT NULL GROUP BY visitor_id) vt WHERE vt.min_ord >= 2) AS returning_visitors,
          (SELECT COUNT(*) FROM (SELECT visitor_id, MIN(visit_ordinal) AS min_ord FROM cohort_events WHERE visitor_id IS NOT NULL GROUP BY visitor_id) vt WHERE vt.min_ord IS NULL) AS unknown_visitors,
          (SELECT COUNT(DISTINCT visitor_id) FROM cohort_events WHERE visitor_id IS NOT NULL AND kind = 'capture' AND conversion_eligible = ${trueLit}) AS customers,
          (SELECT COUNT(*) FROM session_stats) AS sessions,
          (SELECT COALESCE(SUM(is_bounced), 0) FROM session_stats) AS bounces,
          (SELECT COALESCE(SUM(duration_ms), 0) FROM session_stats) AS duration_ms_sum,
          (SELECT COALESCE(SUM(CASE WHEN kind = 'pageview' THEN 1 ELSE 0 END), 0) FROM cohort_events) AS pageviews,
          ${hasGoalStats ? "(SELECT goal_visitors FROM goal_stats)" : "0"} AS goal_visitors,
          ${hasGoalStats ? "(SELECT goal_completions FROM goal_stats)" : "0"} AS goal_completions`;
      const built = visitorQb.build();
      return this.dialect.queryOne(fixedSql, built.params);
    })();

    const slotStatsQb = new SqlQueryBuilder();
    const { cteSql: slotCteSql } = prepareCohortPrefix(slotStatsQb);
    const slotSql = `${slotCteSql},
      slot_visitor_types AS (
        SELECT
          slot_index,
          visitor_id,
          MIN(visit_ordinal) AS min_ord,
          MAX(CASE WHEN kind = 'capture' AND conversion_eligible = ${trueLit} THEN 1 ELSE 0 END) AS is_cust
        FROM event_slotted
        WHERE visitor_id IS NOT NULL
        GROUP BY slot_index, visitor_id
      ),
      slot_sessions AS (
        SELECT
          es.slot_index,
          es.session_id,
          ss.is_bounced,
          ss.duration_ms
        FROM (SELECT DISTINCT slot_index, session_id FROM event_slotted WHERE session_id IS NOT NULL) es
        INNER JOIN session_stats ss ON ss.session_id = es.session_id
      )
      SELECT
        sb.slot_index,
        COALESCE(vagg.visitors, 0) AS visitors,
        COALESCE(vagg.new_visitors, 0) AS new_visitors,
        COALESCE(vagg.returning_visitors, 0) AS returning_visitors,
        COALESCE(vagg.unknown_visitors, 0) AS unknown_visitors,
        COALESCE(vagg.customers, 0) AS customers,
        COALESCE(sagg.sessions, 0) AS sessions,
        COALESCE(sagg.bounces, 0) AS bounces,
        COALESCE(sagg.duration_ms_sum, 0) AS duration_ms_sum,
        COALESCE(pagg.pageviews, 0) AS pageviews
      FROM slot_bounds sb
      LEFT JOIN (
        SELECT
          slot_index,
          COUNT(*) AS visitors,
          SUM(CASE WHEN min_ord = 1 THEN 1 ELSE 0 END) AS new_visitors,
          SUM(CASE WHEN min_ord >= 2 THEN 1 ELSE 0 END) AS returning_visitors,
          SUM(CASE WHEN min_ord IS NULL THEN 1 ELSE 0 END) AS unknown_visitors,
          SUM(is_cust) AS customers
        FROM slot_visitor_types
        GROUP BY slot_index
      ) vagg ON vagg.slot_index = sb.slot_index
      LEFT JOIN (
        SELECT
          slot_index,
          COUNT(*) AS sessions,
          SUM(is_bounced) AS bounces,
          SUM(duration_ms) AS duration_ms_sum
        FROM slot_sessions
        GROUP BY slot_index
      ) sagg ON sagg.slot_index = sb.slot_index
      LEFT JOIN (
        SELECT
          slot_index,
          SUM(CASE WHEN kind = 'pageview' THEN 1 ELSE 0 END) AS pageviews
        FROM event_slotted
        GROUP BY slot_index
      ) pagg ON pagg.slot_index = sb.slot_index
      ORDER BY sb.slot_index ASC`;
    const slotBuilt = slotStatsQb.build();
    const slotRows = await this.dialect.queryAll(slotSql, slotBuilt.params);

    const moneyQb = new SqlQueryBuilder();
    const { cteSql: moneyCteSql } = prepareCohortPrefix(moneyQb);
    const moneySql = `${moneyCteSql}
      SELECT
        slot_index,
        occurred_at,
        kind,
        is_renewal,
        currency AS source_currency,
        site_currency,
        amount_minor,
        site_amount_minor
      FROM event_slotted
      WHERE (kind = 'capture' AND conversion_eligible = ${trueLit}) OR kind = 'refund'`;
    const moneyBuilt = moneyQb.build();
    const rawMoneyEvents = await this.dialect.queryAll(moneySql, moneyBuilt.params);

    const moneyRows: RawMoneyRow[] = rawMoneyEvents.map((r) => ({
      slot_index: asNum(r.slot_index, 0),
      date_key: formatDateInZone(asNum(r.occurred_at), query.timezone),
      kind: asStr(r.kind),
      is_renewal: r.is_renewal,
      source_currency: asNullableStr(r.source_currency),
      site_currency: asNullableStr(r.site_currency),
      amount_minor: r.amount_minor,
      site_amount_minor: r.site_amount_minor,
    }));

    const moneyNormalized = normalizeMoneyRows(
      moneyRows,
      query.currency,
      query.fxRatesByCurrencyDay,
    );

    let totalPayments = 0;
    let totalRenewalPayments = 0;
    let totalGross = 0;
    let totalRefunds = 0;
    let totalRenewalMinor = 0;
    let totalRenewalRefunds = 0;

    for (const sRow of slotRows) {
      const idx = asNum(sRow.slot_index, 0);
      if (idx < 0 || idx >= points.length) continue;
      const mSlot = moneyNormalized.bucketsBySlot.get(idx);
      const payments = mSlot?.payments ?? 0;
      const renewalPayments = mSlot?.renewalPayments ?? 0;
      const grossMinor = mSlot?.grossMinor ?? 0;
      const refundsMinor = mSlot?.refundsMinor ?? 0;
      const renewalMinor = mSlot?.renewalMinor ?? 0;
      const renewalRefundsMinor = mSlot?.renewalRefundsMinor ?? 0;

      totalPayments += payments;
      totalRenewalPayments += renewalPayments;
      totalGross += grossMinor;
      totalRefunds += refundsMinor;
      totalRenewalMinor += renewalMinor;
      totalRenewalRefunds += renewalRefundsMinor;

      const builtPoint = buildSummaryTotals({
        visitors: asNum(sRow.visitors, 0),
        newVisitors: asNum(sRow.new_visitors, 0),
        returningVisitors: asNum(sRow.returning_visitors, 0),
        unknownVisitors: asNum(sRow.unknown_visitors, 0),
        customers: asNum(sRow.customers, 0),
        sessions: asNum(sRow.sessions, 0),
        pageviews: asNum(sRow.pageviews, 0),
        bounces: asNum(sRow.bounces, 0),
        durationMsSum: asNum(sRow.duration_ms_sum, 0),
        payments,
        renewalPayments,
        grossMinor,
        refundsMinor,
        renewalMinor,
        renewalRefundsMinor,
        currency: query.currency,
        includeRenewalRevenue: query.includeRenewalRevenue,
        revenueMetric: query.revenueMetric,
      });
      Object.assign(points[idx], builtPoint);
    }

    const summary = buildSummaryTotals({
      visitors: asNum(summaryTotalsRow?.visitors, 0),
      newVisitors: asNum(summaryTotalsRow?.new_visitors, 0),
      returningVisitors: asNum(summaryTotalsRow?.returning_visitors, 0),
      unknownVisitors: asNum(summaryTotalsRow?.unknown_visitors, 0),
      customers: asNum(summaryTotalsRow?.customers, 0),
      sessions: asNum(summaryTotalsRow?.sessions, 0),
      pageviews: asNum(summaryTotalsRow?.pageviews, 0),
      bounces: asNum(summaryTotalsRow?.bounces, 0),
      durationMsSum: asNum(summaryTotalsRow?.duration_ms_sum, 0),
      payments: totalPayments,
      renewalPayments: totalRenewalPayments,
      grossMinor: totalGross,
      refundsMinor: totalRefunds,
      renewalMinor: totalRenewalMinor,
      renewalRefundsMinor: totalRenewalRefunds,
      currency: query.currency,
      includeRenewalRevenue: query.includeRenewalRevenue,
      revenueMetric: query.revenueMetric,
      ...(goalFilterMatchExpr
        ? {
            goalVisitors: asNum(summaryTotalsRow?.goal_visitors, 0),
            goalCompletions: asNum(summaryTotalsRow?.goal_completions, 0),
          }
        : {}),
    });

    const breakdowns: Record<string, BreakdownItem[]> = {};
    const breakdownVisitorSets: LiveBreakdownVisitorLayer = {};
    const breakdownFields = query.skipBreakdowns
      ? []
      : query.fields && query.fields.length > 0
        ? query.fields.filter((f): f is BreakdownDimension =>
            (SQL_BREAKDOWN_DIMENSIONS as readonly string[]).includes(f),
          )
        : [...SQL_BREAKDOWN_DIMENSIONS];

    for (const dim of breakdownFields) {
      const bQb = new SqlQueryBuilder();
      const { cteSql: bCteSql, positiveGoals: bPosGoals, allMetadata: bMetaFilters } =
        prepareCohortPrefix(bQb);
      const keyInfo = breakdownKeySql(this.dialect.flavor, dim, "ce", bQb);
      if (!keyInfo) continue;

      const bHasNonPageGoalExpr = bPosGoals.length > 0 && dim !== "page";
      const bGoalMatchExpr = bHasNonPageGoalExpr
        ? buildGoalFilterCondition(this.dialect.flavor, "ce", bPosGoals, bMetaFilters, bQb)
        : null;
      const bSql = bGoalMatchExpr
        ? `${bCteSql},
          dim_events AS (
            SELECT ce.*, ${keyInfo.valueExpr} AS dim_value
            FROM cohort_events ce
            ${keyInfo.extraWhere ? `WHERE ${keyInfo.extraWhere}` : ""}
          ),
          dim_events_flagged AS (
            SELECT ce.*, CASE WHEN ${bGoalMatchExpr} THEN 1 ELSE 0 END AS is_goal_match
            FROM dim_events ce
          )
          SELECT
            dim_value,
            COUNT(DISTINCT visitor_id) AS visitors,
            COUNT(DISTINCT session_id) AS sessions,
            SUM(CASE WHEN kind = 'pageview' THEN 1 ELSE 0 END) AS pageviews,
            COUNT(*) AS events,
            SUM(CASE WHEN kind = 'capture' AND conversion_eligible = ${trueLit} THEN 1 ELSE 0 END) AS payments,
            COUNT(DISTINCT CASE WHEN kind = 'capture' AND conversion_eligible = ${trueLit} THEN visitor_id END) AS customers,
            COUNT(DISTINCT CASE WHEN is_goal_match = 1 THEN visitor_id END) AS goal_visitors,
            SUM(is_goal_match) AS goal_completions
          FROM dim_events_flagged
          WHERE dim_value IS NOT NULL
          GROUP BY dim_value
          ORDER BY visitors DESC, events DESC, dim_value ASC`
        : `${bCteSql},
          dim_events AS (
            SELECT ce.*, ${keyInfo.valueExpr} AS dim_value
            FROM cohort_events ce
            ${keyInfo.extraWhere ? `WHERE ${keyInfo.extraWhere}` : ""}
          )
          SELECT
            dim_value,
            COUNT(DISTINCT visitor_id) AS visitors,
            COUNT(DISTINCT session_id) AS sessions,
            SUM(CASE WHEN kind = 'pageview' THEN 1 ELSE 0 END) AS pageviews,
            COUNT(*) AS events,
            SUM(CASE WHEN kind = 'capture' AND conversion_eligible = ${trueLit} THEN 1 ELSE 0 END) AS payments,
            COUNT(DISTINCT CASE WHEN kind = 'capture' AND conversion_eligible = ${trueLit} THEN visitor_id END) AS customers
          FROM dim_events
          WHERE dim_value IS NOT NULL
          GROUP BY dim_value
          ORDER BY visitors DESC, events DESC, dim_value ASC`;
      const bBuilt = bQb.build();
      const bRows = await this.dialect.queryAll(bSql, bBuilt.params);

      const pageGoalMap = new Map<string, { goalVisitors: number; goalCompletions: number }>();
      if (dim === "page" && bPosGoals.length > 0) {
        const bgQb = new SqlQueryBuilder();
        const { cteSql: bgCteSql, positiveGoals: bgPos, allMetadata: bgMeta } =
          prepareCohortPrefix(bgQb);
        const bgGoalMatch = buildGoalFilterCondition(this.dialect.flavor, "ce", bgPos, bgMeta, bgQb);
        if (bgGoalMatch) {
          const bgSql = `${bgCteSql}
            SELECT
              ce.path AS dim_value,
              COUNT(DISTINCT ce.visitor_id) AS goal_visitors,
              COUNT(*) AS goal_completions
            FROM cohort_events ce
            WHERE ce.path IS NOT NULL AND ${bgGoalMatch}
            GROUP BY ce.path`;
          const bgBuilt = bgQb.build();
          const bgRows = await this.dialect.queryAll(bgSql, bgBuilt.params);
          for (const gr of bgRows) {
            pageGoalMap.set(asStr(gr.dim_value), {
              goalVisitors: asNum(gr.goal_visitors, 0),
              goalCompletions: asNum(gr.goal_completions, 0),
            });
          }
        }
      }

      const bsQb = new SqlQueryBuilder();
      const { cteSql: bsCteSql } = prepareCohortPrefix(bsQb);
      const bsKeyInfo = breakdownKeySql(this.dialect.flavor, dim, "ce", bsQb)!;
      const bsSql = `${bsCteSql},
        dim_events AS (
          SELECT ce.session_id, ${bsKeyInfo.valueExpr} AS dim_value
          FROM cohort_events ce
          WHERE ce.session_id IS NOT NULL ${bsKeyInfo.extraWhere ? `AND ${bsKeyInfo.extraWhere}` : ""}
        ),
        dim_sessions AS (
          SELECT DISTINCT dim_value, session_id
          FROM dim_events
          WHERE dim_value IS NOT NULL
        )
        SELECT
          ds.dim_value,
          COUNT(*) AS sess_count,
          SUM(ss.is_bounced) AS bounces,
          COALESCE(SUM(ss.duration_ms), 0) AS duration_ms_sum
        FROM session_stats ss
        INNER JOIN (SELECT dim_value, session_id FROM dim_sessions) ds ON ds.session_id = ss.session_id
        GROUP BY ds.dim_value`;
      const bsBuilt = bsQb.build();
      const bsRows = await this.dialect.queryAll(bsSql, bsBuilt.params);
      const bsMap = new Map<string, { sessCount: number; bounces: number; durationMsSum: number }>();
      for (const r of bsRows) {
        bsMap.set(asStr(r.dim_value), {
          sessCount: asNum(r.sess_count, 0),
          bounces: asNum(r.bounces, 0),
          durationMsSum: asNum(r.duration_ms_sum, 0),
        });
      }

      const bmQb = new SqlQueryBuilder();
      const { cteSql: bmCteSql } = prepareCohortPrefix(bmQb);
      const bmKeyInfo = breakdownKeySql(this.dialect.flavor, dim, "ce", bmQb)!;
      const bmSql = `${bmCteSql},
        dim_events AS (
          SELECT
            ${bmKeyInfo.valueExpr} AS dim_value,
            ce.occurred_at,
            ce.kind,
            ce.is_renewal,
            ce.currency AS source_currency,
            ce.site_currency,
            ce.amount_minor,
            ce.site_amount_minor
          FROM cohort_events ce
          WHERE ((ce.kind = 'capture' AND ce.conversion_eligible = ${trueLit}) OR ce.kind = 'refund')
            ${bmKeyInfo.extraWhere ? `AND ${bmKeyInfo.extraWhere}` : ""}
        )
        SELECT * FROM dim_events WHERE dim_value IS NOT NULL`;
      const bmBuilt = bmQb.build();
      const bmRows = await this.dialect.queryAll(bmSql, bmBuilt.params);
      const revByDim = new Map<string, number>();
      const includeRenewals = query.includeRenewalRevenue !== false;
      const isGrossMetric = query.revenueMetric === "gross";
      for (const mr of bmRows) {
        if (!includeRenewals && asBool(mr.is_renewal)) continue;
        const kind = asStr(mr.kind);
        if (isGrossMetric && kind === "refund") continue;
        const dv = asStr(mr.dim_value);
        const dateKey = formatDateInZone(asNum(mr.occurred_at), query.timezone);
        const srcCur = asNullableStr(mr.source_currency) ?? asNullableStr(mr.site_currency) ?? query.currency;
        const rawAmt = asNum(mr.amount_minor, asNum(mr.site_amount_minor, 0));
        let normAmt = 0;
        if (mr.site_currency === query.currency && mr.site_amount_minor != null) {
          normAmt = asNum(mr.site_amount_minor, 0);
        } else if (srcCur === query.currency) {
          normAmt = rawAmt;
        } else {
          const rate = query.fxRatesByCurrencyDay?.[`${srcCur}:${dateKey}`];
          if (rate !== undefined && rate > 0) {
            normAmt = convertMinorWithRate(rawAmt, srcCur, query.currency, rate);
          }
        }
        const delta = kind === "refund" ? -normAmt : normAmt;
        revByDim.set(dv, (revByDim.get(dv) ?? 0) + delta);
      }

      if (query.collectBreakdownVisitorSets) {
        const bvQb = new SqlQueryBuilder();
        const { cteSql: bvCteSql } = prepareCohortPrefix(bvQb);
        const bvKeyInfo = breakdownKeySql(this.dialect.flavor, dim, "ce", bvQb)!;
        const bvSql = `${bvCteSql},
          dim_events AS (
            SELECT
              ${bvKeyInfo.valueExpr} AS dim_value,
              ce.visitor_id,
              ce.kind,
              ce.conversion_eligible
            FROM cohort_events ce
            WHERE ce.visitor_id IS NOT NULL
              ${bvKeyInfo.extraWhere ? `AND ${bvKeyInfo.extraWhere}` : ""}
          )
          SELECT
            dim_value,
            visitor_id,
            MAX(CASE WHEN kind = 'capture' AND conversion_eligible = ${trueLit} THEN 1 ELSE 0 END) AS is_customer
          FROM dim_events
          WHERE dim_value IS NOT NULL
          GROUP BY dim_value, visitor_id`;
        const bvBuilt = bvQb.build();
        const bvRows = await this.dialect.queryAll(bvSql, bvBuilt.params);
        const dimSetMap = new Map<string, { visitors: Set<string>; customers: Set<string> }>();
        for (const br of bvRows) {
          const dv = asStr(br.dim_value);
          const vid = asStr(br.visitor_id);
          let setEntry = dimSetMap.get(dv);
          if (!setEntry) {
            setEntry = { visitors: new Set<string>(), customers: new Set<string>() };
            dimSetMap.set(dv, setEntry);
          }
          setEntry.visitors.add(vid);
          if (asBool(br.is_customer)) setEntry.customers.add(vid);
        }
        breakdownVisitorSets[dim] = dimSetMap;
      }

      breakdowns[dim] = bRows.map((r) => {
        const val = asStr(r.dim_value);
        const visitors = asNum(r.visitors, 0);
        const customers = asNum(r.customers, 0);
        const events = asNum(r.events, 0);
        const sessStat = bsMap.get(val);
        const goalFields =
          positiveGoals.length > 0
            ? dim === "page"
              ? {
                  goalVisitors: pageGoalMap.get(val)?.goalVisitors ?? 0,
                  goalCompletions: pageGoalMap.get(val)?.goalCompletions ?? 0,
                }
              : {
                  goalVisitors: asNum(r.goal_visitors, 0),
                  goalCompletions: asNum(r.goal_completions, 0),
                }
            : dim === "goal"
              ? { goalVisitors: visitors, goalCompletions: events }
              : {};
        return {
          value: val,
          visitors,
          sessions: asNum(r.sessions, 0),
          pageviews: asNum(r.pageviews, 0),
          events,
          payments: asNum(r.payments, 0),
          customers,
          revenueMinor: revByDim.get(val) ?? 0,
          bounceRatePercent:
            sessStat && sessStat.sessCount > 0
              ? Number(((sessStat.bounces / sessStat.sessCount) * 100).toFixed(2))
              : null,
          avgSessionDurationMs:
            sessStat && sessStat.sessCount > 0
              ? Math.round(sessStat.durationMsSum / sessStat.sessCount)
              : null,
          conversionRatePercent:
            visitors > 0 ? Number(((customers / visitors) * 100).toFixed(2)) : null,
          ...goalFields,
        };
      });
    }

    const vsQb = new SqlQueryBuilder();
    const { cteSql: vsCteSql } = prepareCohortPrefix(vsQb);
    const vsSql = `${vsCteSql}
      SELECT
        visitor_id,
        MIN(visit_ordinal) AS min_ord,
        MAX(CASE WHEN kind = 'capture' AND conversion_eligible = ${trueLit} THEN 1 ELSE 0 END) AS is_cust
      FROM cohort_events
      WHERE visitor_id IS NOT NULL
      GROUP BY visitor_id`;
    const vsBuilt = vsQb.build();
    const vsRows = await this.dialect.queryAll(vsSql, vsBuilt.params);

    return {
      summary,
      series: points,
      breakdowns,
      ...(query.collectBreakdownVisitorSets ? { breakdownVisitorSets } : {}),
      currencyBuckets: moneyNormalized.currencyBuckets,
      unmappedCurrencyDays: moneyNormalized.unmappedCurrencyDays,
      visitorStats: vsRows.map((r) => ({
        visitorId: asStr(r.visitor_id),
        minOrdinal: asNullableNum(r.min_ord),
        isCustomer: asBool(r.is_cust),
      })),
    };
  }

  async queryReportWindow(query: ReportWindowQuery): Promise<ReportWindowResult> {
    const [main, firstObservedAt] = await Promise.all([
      this.runReportWindowSingle({
        websiteId: query.websiteId,
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
        timezone: query.timezone,
        currency: query.currency,
        interval: query.interval,
        filters: query.filters,
        fields: query.fields,
        asOf: query.asOf,
        includeRenewalRevenue: query.includeRenewalRevenue,
        revenueMetric: query.revenueMetric,
        fxRatesByCurrencyDay: query.fxRatesByCurrencyDay,
      }),
      this.resolveFirstObservedAt(query.websiteId, query.asOf),
    ]);

    const result: ReportWindowResult = {
      summary: main.summary,
      series: main.series,
      breakdowns: main.breakdowns,
      coverage: main.coverage,
      goalSeries: main.goalSeries,
      firstObservedAt,
      ...(main.currencyBuckets.length > 0 ? { currencyBuckets: main.currencyBuckets } : {}),
      ...(main.unmappedCurrencyDays.length > 0
        ? { unmappedCurrencyDays: main.unmappedCurrencyDays }
        : {}),
    };

    if (query.comparison) {
      const comp = await this.runReportWindowSingle({
        websiteId: query.websiteId,
        startAt: query.comparison.startAt,
        endAtExclusive: query.comparison.endAtExclusive,
        timezone: query.timezone,
        currency: query.currency,
        interval: query.interval,
        filters: query.filters,
        asOf: query.asOf,
        includeRenewalRevenue: query.includeRenewalRevenue,
        revenueMetric: query.revenueMetric,
        fxRatesByCurrencyDay: query.fxRatesByCurrencyDay,
        skipBreakdowns: true,
      });
      result.comparison = {
        summary: comp.summary,
        series: comp.series,
      };
    }

    return result;
  }

  async queryFunnel(query: FunnelWindowQuery): Promise<FunnelWindowResult> {
    const qb = new SqlQueryBuilder();
    let sourceTable = "events";
    const ctes: string[] = [];

    if (query.asOf !== undefined) {
      ctes.push(
        buildAsOfFoldedEventsCte(this.dialect.flavor, qb, {
          websiteId: query.websiteId,
          asOf: query.asOf,
          startAt: query.startAt,
          endAtExclusive: query.endAtExclusive,
        }).replace(/^WITH\s+/i, ""),
      );
      sourceTable = "folded_events";
    }

    const cohort = buildCohortEventsCte(this.dialect.flavor, sourceTable, qb, {
      websiteId: query.asOf === undefined ? query.websiteId : undefined,
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      includeDeletedFilter: query.asOf === undefined,
      filters: query.filters,
    });
    ctes.push(cohort.cohortCteSql);

    const sql = `WITH ${ctes.join(", ")}
      SELECT
        event_key,
        kind,
        name,
        occurred_at,
        received_at,
        visitor_id,
        hostname,
        path,
        referrer,
        CAST(dimensions_json AS TEXT) AS dimensions_json,
        CAST(metadata_json AS TEXT) AS metadata_json,
        amount_minor,
        currency,
        site_amount_minor,
        site_currency,
        conversion_eligible,
        eligibility_received_at,
        deleted_at
      FROM cohort_events
      WHERE kind IN ('pageview', 'goal', 'outbound', 'capture', 'refund')
      ORDER BY occurred_at ASC, received_at ASC, event_key ASC`;

    const built = qb.build();
    const rows = await this.dialect.queryAll(sql, built.params);

    const currencyBucketsMap = new Map<string, CurrencyDayBucket>();
    const unmappedMap = new Map<string, UnmappedCurrencyDay>();

    const evaluatableEvents: FunnelEvaluatableEvent[] = rows.map((r) => {
      const kind = asStr(r.kind);
      const occurredAt = asNum(r.occurred_at);
      const dims = parseStringRecord(r.dimensions_json);
      const meta = parseStringRecord(r.metadata_json);
      let effectiveAmount = asNullableNum(r.site_amount_minor) ?? asNullableNum(r.amount_minor) ?? 0;

      if (kind === "capture" || kind === "refund") {
        const srcCur = asNullableStr(r.currency) ?? asNullableStr(r.site_currency) ?? query.currency;
        const rawAmt = asNullableNum(r.amount_minor) ?? asNullableNum(r.site_amount_minor) ?? 0;
        if (asNullableStr(r.site_currency) === query.currency && r.site_amount_minor != null) {
          effectiveAmount = asNum(r.site_amount_minor, 0);
        } else if (srcCur === query.currency) {
          effectiveAmount = rawAmt;
        } else {
          const dateKey = formatDateInZone(occurredAt, query.timezone);
          const rateKey = `${srcCur}:${dateKey}`;
          const rate = query.fxRatesByCurrencyDay?.[rateKey];
          if (rate !== undefined && rate > 0) {
            effectiveAmount = convertMinorWithRate(rawAmt, srcCur, query.currency, rate);
          } else {
            effectiveAmount = 0;
            unmappedMap.set(rateKey, { currency: srcCur, dateKey });
            let cb = currencyBucketsMap.get(rateKey);
            if (!cb) {
              cb = {
                bucketKey: rateKey,
                dateKey,
                currency: srcCur,
                grossMinor: 0,
                refundsMinor: 0,
                renewalMinor: 0,
                renewalRefundsMinor: 0,
              };
              currencyBucketsMap.set(rateKey, cb);
            }
            if (kind === "capture") cb.grossMinor += rawAmt;
            else cb.refundsMinor += rawAmt;
          }
        }
      }

      return {
        eventKey: asStr(r.event_key),
        kind,
        name: asNullableStr(r.name),
        occurredAt,
        receivedAt: asNum(r.received_at),
        visitorId: asNullableStr(r.visitor_id),
        hostname: asNullableStr(r.hostname),
        path: asNullableStr(r.path),
        referrer: asNullableStr(r.referrer),
        country: dims.country ?? null,
        metadata: meta,
        amountMinor: asNullableNum(r.amount_minor),
        siteAmountMinor: effectiveAmount,
        conversionEligible: asBool(r.conversion_eligible),
        eligibilityReceivedAt: asNullableNum(r.eligibility_received_at),
        deletedAt: asNullableNum(r.deleted_at),
      };
    });

    const evaluated = evaluateFunnel(query.steps, evaluatableEvents, {
      funnelId: query.funnelId,
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      asOf: query.asOf,
    });

    const currencyBuckets = [...currencyBucketsMap.values()];
    const unmappedCurrencyDays = [...unmappedMap.values()];
    return {
      ...evaluated,
      ...(currencyBuckets.length > 0 ? { currencyBuckets } : {}),
      ...(unmappedCurrencyDays.length > 0 ? { unmappedCurrencyDays } : {}),
    };
  }

  async queryGoalProperties(query: GoalPropertiesQuery): Promise<GoalPropertiesWindowResult> {
    const qb = new SqlQueryBuilder();
    const isPg = this.dialect.flavor === "postgres";
    const trueLit = isPg ? "TRUE" : "1";
    let sourceTable = "events";
    const ctes: string[] = [];

    if (query.asOf !== undefined) {
      ctes.push(
        buildAsOfFoldedEventsCte(this.dialect.flavor, qb, {
          websiteId: query.websiteId,
          asOf: query.asOf,
          startAt: query.startAt,
          endAtExclusive: query.endAtExclusive,
        }).replace(/^WITH\s+/i, ""),
      );
      sourceTable = "folded_events";
    }

    const cohort = buildCohortEventsCte(this.dialect.flavor, sourceTable, qb, {
      websiteId: query.asOf === undefined ? query.websiteId : undefined,
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      includeDeletedFilter: query.asOf === undefined,
      filters: query.filters,
    });
    ctes.push(cohort.cohortCteSql);

    const isPaymentGoal = query.eventName === "@payment" || query.eventName === "payment";
    const cteSql = `WITH ${ctes.join(", ")}`;

    if (query.propertyName) {
      if (!SAFE_ATTRIBUTE_KEY_RE.test(query.propertyName)) {
        return {
          eventName: query.eventName,
          propertyName: query.propertyName,
          rows: [],
          total: 0,
          hasMore: false,
        };
      }
      const propExpr = jsonTextExpr(this.dialect.flavor, "ce.metadata_json", query.propertyName, qb);
      const goalWhere = isPaymentGoal
        ? `ce.kind = 'capture' AND ce.conversion_eligible = ${trueLit}`
        : `ce.kind = 'goal' AND ce.name = ${qb.pushParam(query.eventName)}`;
      const sql = `${cteSql},
        extracted AS (
          SELECT
            ce.visitor_id,
            ${propExpr} AS prop_val
          FROM cohort_events ce
          WHERE ${goalWhere}
            AND ce.metadata_json IS NOT NULL
        ),
        grouped AS (
          SELECT
            prop_val,
            COUNT(*) AS completions,
            COUNT(DISTINCT visitor_id) AS visitors
          FROM extracted
          WHERE prop_val IS NOT NULL
          GROUP BY prop_val
        )
        SELECT
          prop_val AS key,
          completions,
          visitors,
          COUNT(*) OVER () AS total_count
        FROM grouped
        ORDER BY completions DESC, key ASC
        LIMIT ? OFFSET ?`;
      const built = qb.build();
      built.params.push(query.limit, query.offset);
      const rawRows = await this.dialect.queryAll(sql, built.params);
      const total = rawRows.length > 0 ? asNum(rawRows[0].total_count, 0) : 0;
      const rows: GoalPropertyRow[] = rawRows.map((r) => ({
        key: asStr(r.key),
        completions: asNum(r.completions, 0),
        visitors: asNum(r.visitors, 0),
      }));
      return {
        eventName: query.eventName,
        propertyName: query.propertyName,
        rows,
        total,
        hasMore: query.offset + rows.length < total,
      };
    }

    const goalWhere = isPaymentGoal
      ? `ce.kind = 'capture' AND ce.conversion_eligible = ${trueLit}`
      : `ce.kind = 'goal' AND ce.name = ${qb.pushParam(query.eventName)}`;
    const lateralSql = isPg
      ? `CROSS JOIN LATERAL jsonb_each_text(ce.metadata_json::jsonb) AS kv(prop_key, prop_val)`
      : `CROSS JOIN json_each(ce.metadata_json) AS kv`;
    const keyCol = isPg ? "kv.prop_key" : "kv.key";

    const sql = `${cteSql},
      grouped AS (
        SELECT
          ${keyCol} AS prop_key,
          COUNT(*) AS completions,
          COUNT(DISTINCT ce.visitor_id) AS visitors
        FROM cohort_events ce
        ${lateralSql}
        WHERE ${goalWhere}
          AND ce.metadata_json IS NOT NULL
        GROUP BY ${keyCol}
      )
      SELECT
        prop_key AS key,
        completions,
        visitors,
        COUNT(*) OVER () AS total_count
      FROM grouped
      ORDER BY completions DESC, key ASC
      LIMIT ? OFFSET ?`;
    const built = qb.build();
    built.params.push(query.limit, query.offset);
    const rawRows = await this.dialect.queryAll(sql, built.params);
    const total = rawRows.length > 0 ? asNum(rawRows[0].total_count, 0) : 0;
    const rows: GoalPropertyRow[] = rawRows.map((r) => ({
      key: asStr(r.key),
      completions: asNum(r.completions, 0),
      visitors: asNum(r.visitors, 0),
    }));
    return {
      eventName: query.eventName,
      propertyName: null,
      rows,
      total,
      hasMore: query.offset + rows.length < total,
    };
  }

  async queryBotTraffic(query: BotTrafficWindowQuery): Promise<BotTrafficWindowResult> {
    const qb = new SqlQueryBuilder();
    let sqlPrefix = "";
    let sourceTable = "events";
    if (query.asOf !== undefined) {
      sqlPrefix = buildAsOfFoldedEventsCte(this.dialect.flavor, qb, {
        websiteId: query.websiteId,
        asOf: query.asOf,
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
      });
      sourceTable = "folded_events";
    }
    const whereParts: string[] = [
      `website_id = ${qb.pushParam(query.websiteId)}`,
      `kind = 'crawler'`,
      `occurred_at >= ${qb.pushParam(query.startAt)}`,
      `occurred_at < ${qb.pushParam(query.endAtExclusive)}`,
    ];
    if (query.asOf === undefined) {
      whereParts.push("deleted_at IS NULL");
    }
    const sql = `${sqlPrefix} SELECT occurred_at, hostname, path, CAST(metadata_json AS TEXT) AS metadata_json FROM ${sourceTable} WHERE ${whereParts.join(" AND ")} ORDER BY occurred_at ASC`;
    const built = qb.build();
    const rawRows = await this.dialect.queryAll(sql, built.params);

    const cal = reportCalendar({ interval: query.interval, timezone: query.timezone }, query.startAt, query.endAtExclusive);
    const emptyBotMetrics = (): BotTrafficMetrics => ({
      requestCount: 0,
      aiAnswerRequests: 0,
      indexingRequests: 0,
      trainingRequests: 0,
      otherCrawlerRequests: 0,
      ipVerifiedRequests: 0,
      userAgentOnlyRequests: 0,
    });
    const bumpBotMetrics = (
      target: BotTrafficMetrics,
      cat: CrawlerCategory,
      ver: string,
    ) => {
      target.requestCount += 1;
      if (cat === "answer_fetch") target.aiAnswerRequests += 1;
      else if (cat === "search_index") target.indexingRequests += 1;
      else if (cat === "training") target.trainingRequests += 1;
      else target.otherCrawlerRequests += 1;
      if (ver === "ip_verified") target.ipVerifiedRequests += 1;
      else target.userAgentOnlyRequests += 1;
    };

    const summary = emptyBotMetrics();
    const series = cal.slots.map((slotStart) => ({
      ...emptyBotMetrics(),
      date: formatDateInZone(slotStart, query.timezone),
      startAt: slotStart,
    }));
    const companyMap = new Map<string, BotTrafficMetrics>();
    const crawlerMap = new Map<string, BotTrafficAgentRow>();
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

    for (const r of rawRows) {
      const meta = parseJsonRecord(r.metadata_json);
      const company = asStr(meta.company ?? meta.provider, "Unknown");
      const agent = asStr(meta.agent ?? meta.crawlerId ?? meta.userAgent, "Unknown");
      const crawlerId = asStr(meta.crawlerId ?? agent);
      const category = asStr(meta.category, "ai_crawler") as CrawlerCategory;
      const verification = asStr(meta.verification, "unverified");
      const statusCode = asNum(meta.statusCode, 200);
      const hostname = asStr(r.hostname, "");
      const path = asStr(r.path, "/");

      if (query.category && query.category !== "all" && category !== query.category) continue;
      if (query.verification && query.verification !== "all" && verification !== query.verification)
        continue;
      if (query.company && query.company !== "all" && company !== query.company) continue;
      if (query.crawlerId && crawlerId !== query.crawlerId) continue;

      bumpBotMetrics(summary, category, verification);

      const sIdx = cal.index(asNum(r.occurred_at));
      if (sIdx >= 0 && sIdx < series.length) {
        bumpBotMetrics(series[sIdx], category, verification);
      }

      let compMetrics = companyMap.get(company);
      if (!compMetrics) {
        compMetrics = emptyBotMetrics();
        companyMap.set(company, compMetrics);
      }
      bumpBotMetrics(compMetrics, category, verification);

      let agentRow = crawlerMap.get(crawlerId);
      if (!agentRow) {
        agentRow = {
          ...emptyBotMetrics(),
          id: crawlerId,
          company,
          userAgent: agent,
          category,
        };
        crawlerMap.set(crawlerId, agentRow);
      }
      bumpBotMetrics(agentRow, category, verification);

      if (query.pages !== false) {
        if (query.pageSearch && !isWildcardMatch(path, query.pageSearch)) continue;
        const pageKey = `${hostname}|${path}`;
        let pEntry = pageMap.get(pageKey);
        if (!pEntry) {
          pEntry = {
            hostname,
            path,
            requestCount: 0,
            ipVerifiedRequests: 0,
            userAgentOnlyRequests: 0,
            statusCodes: new Map<number, number>(),
            crawlers: new Map<string, BotTrafficAgentRow>(),
          };
          pageMap.set(pageKey, pEntry);
        }
        pEntry.requestCount += 1;
        if (verification === "ip_verified") pEntry.ipVerifiedRequests += 1;
        else pEntry.userAgentOnlyRequests += 1;
        pEntry.statusCodes.set(statusCode, (pEntry.statusCodes.get(statusCode) ?? 0) + 1);
        let pAgent = pEntry.crawlers.get(crawlerId);
        if (!pAgent) {
          pAgent = {
            ...emptyBotMetrics(),
            id: crawlerId,
            company,
            userAgent: agent,
            category,
          };
          pEntry.crawlers.set(crawlerId, pAgent);
        }
        bumpBotMetrics(pAgent, category, verification);
      }
    }

    const totalRequests = summary.requestCount;
    const companies = [...companyMap.entries()]
      .map(([company, metrics]) => ({
        ...metrics,
        company,
        percentage:
          totalRequests > 0 ? Number(((metrics.requestCount / totalRequests) * 100).toFixed(2)) : 0,
      }))
      .sort((a, b) => b.requestCount - a.requestCount);

    const crawlers = [...crawlerMap.values()]
      .map((c) => ({
        ...c,
        percentage:
          totalRequests > 0 ? Number(((c.requestCount / totalRequests) * 100).toFixed(2)) : 0,
      }))
      .sort((a, b) => b.requestCount - a.requestCount);

    const allPages: BotTrafficPageRow[] = [...pageMap.entries()]
      .map(([id, p]) => ({
        id,
        hostname: p.hostname,
        path: p.path,
        requestCount: p.requestCount,
        ipVerifiedRequests: p.ipVerifiedRequests,
        userAgentOnlyRequests: p.userAgentOnlyRequests,
        statusCodes: [...p.statusCodes.entries()]
          .map(([statusCode, requestCount]) => ({ statusCode, requestCount }))
          .sort((a, b) => b.requestCount - a.requestCount),
        crawlers: [...p.crawlers.values()].sort((a, b) => b.requestCount - a.requestCount),
      }))
      .sort((a, b) => b.requestCount - a.requestCount);

    const offset = query.offset ?? 0;
    const limit = query.limit ?? 50;
    const paged = allPages.slice(offset, offset + limit);

    return {
      summary,
      companies,
      crawlers,
      series,
      pages: paged,
      totalPages: allPages.length,
      hasMorePages: offset + paged.length < allPages.length,
    };
  }

  async queryMentions(query: MentionsQuery): Promise<{
    rows: MentionRecord[];
    total: number;
    relevantTotal: number;
    hasMore: boolean;
  }> {
    const qb = new SqlQueryBuilder();
    qb.append("SELECT * FROM notes WHERE website_id = ?", query.websiteId);
    if (query.platform) {
      qb.append("AND source = ?", query.platform);
    } else {
      qb.append("AND source IN ('x', 'reddit')");
    }
    if (query.startAt !== undefined) qb.append("AND timestamp >= ?", query.startAt);
    if (query.endAtExclusive !== undefined) {
      qb.append("AND timestamp < ?", query.endAtExclusive);
    }
    if (query.search) {
      qb.append("AND LOWER(text) LIKE ?", `%${query.search.toLowerCase()}%`);
    }
    const dir = query.order === "asc" ? "ASC" : "DESC";
    qb.append(`ORDER BY timestamp ${dir}, created_at ${dir}`);
    const built = qb.build();
    const rawRows = await this.dialect.queryAll(built.sql, built.params);

    const mapped: MentionRecord[] = rawRows.map((row) => {
      const meta = parseJsonRecord(row.metadata_json);
      return {
        id: asStr(row.id),
        platform: asStr(row.source) as "x" | "reddit",
        externalId: asStr(row.external_id, asStr(row.id)),
        externalUrl: asNullableStr(row.external_url),
        timestamp: asNum(row.timestamp),
        text: asStr(row.text),
        authorHandle: asNullableStr(meta.authorHandle),
        subreddit: asNullableStr(meta.subreddit),
        score: asNullableNum(meta.score),
        commentsCount: asNullableNum(meta.commentsCount),
        relevant: meta.relevant === undefined ? true : Boolean(meta.relevant),
      };
    });

    const relevantTotal = mapped.filter((m) => m.relevant).length;
    const total = mapped.length;
    const sliced = mapped.slice(query.offset, query.offset + query.limit);

    return {
      rows: sliced,
      total,
      relevantTotal,
      hasMore: query.offset + sliced.length < total,
    };
  }

  async queryVisitors(query: VisitorListQuery): Promise<{
    rows: VisitorSummaryRow[];
    total: number;
    hasMore: boolean;
    unmappedCurrencyDays?: UnmappedCurrencyDay[];
  }> {
    const combinedFilters: AnalyticsFilter[] = [...(query.filters ?? [])];
    if (query.completedGoal) {
      combinedFilters.push({
        key: "goal",
        operator: "is",
        value: query.completedGoal,
      });
    }

    const qb = new SqlQueryBuilder();
    const ctes: string[] = [];
    let sourceTable = "events";

    if (query.asOf !== undefined) {
      ctes.push(
        buildAsOfFoldedEventsCte(this.dialect.flavor, qb, {
          websiteId: query.websiteId,
          asOf: query.asOf,
          startAt: query.startAt,
          endAtExclusive: query.endAtExclusive,
          includeCandidateIdentityEvents: true,
        }).replace(/^WITH\s+/i, ""),
      );
      sourceTable = "folded_events";
    }

    const cohort = buildCohortEventsCte(this.dialect.flavor, sourceTable, qb, {
      websiteId: query.asOf === undefined ? query.websiteId : undefined,
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      includeDeletedFilter: query.asOf === undefined,
      filters: combinedFilters,
    });
    ctes.push(cohort.cohortCteSql);

    const eventsSql = `WITH ${ctes.join(", ")}
      SELECT
        ce.event_key,
        ce.kind,
        ce.name,
        ce.occurred_at,
        ce.received_at,
        ce.visitor_id,
        ce.session_id,
        ce.visit_ordinal,
        ce.entry_path,
        ce.external_user_id,
        ce.hostname,
        ce.path,
        ce.referrer,
        ce.channel,
        CAST(ce.attribution_json AS TEXT) AS attribution_json,
        CAST(ce.dimensions_json AS TEXT) AS dimensions_json,
        ce.ad_click_ids_json,
        ce.rich_context_json,
        CAST(ce.metadata_json AS TEXT) AS metadata_json,
        ce.amount_minor,
        ce.currency,
        ce.site_amount_minor,
        ce.site_currency,
        ce.conversion_eligible
      FROM cohort_events ce
      WHERE ce.visitor_id IS NOT NULL
      ORDER BY ce.occurred_at ASC, ce.received_at ASC, ce.event_key ASC`;

    const built = qb.build();
    const eventRows = await this.dialect.queryAll(eventsSql, built.params);

    const visitorMap = new Map<
      string,
      {
        visitorId: string;
        firstSeenAt: number;
        lastSeenAt: number;
        sessions: Set<string>;
        maxOrdinal: number;
        pageviews: number;
        goalsCount: number;
        paymentsCount: number;
        revenueMinor: number;
        country: string | null;
        region: string | null;
        city: string | null;
        device: string | null;
        browser: string | null;
        os: string | null;
        referrer: string | null;
        channel: string | null;
        hostname: string | null;
        entryPath: string | null;
        lastPath: string | null;
        attribution?: Record<string, string>;
        adClickIds?: Record<string, string>;
        richContext?: Record<string, unknown>;
        externalUserId: string | null;
        profileId: string | null;
        identifiedAt: number | null;
        traitName: string | null;
        traitImage: string | null;
        traits: Record<string, string>;
      }
    >();

    const unmappedMap = new Map<string, UnmappedCurrencyDay>();

    for (const r of eventRows) {
      const vid = asStr(r.visitor_id);
      const occurredAt = asNum(r.occurred_at);
      const kind = asStr(r.kind);
      let entry = visitorMap.get(vid);
      if (!entry) {
        entry = {
          visitorId: vid,
          firstSeenAt: occurredAt,
          lastSeenAt: occurredAt,
          sessions: new Set<string>(),
          maxOrdinal: 0,
          pageviews: 0,
          goalsCount: 0,
          paymentsCount: 0,
          revenueMinor: 0,
          country: null,
          region: null,
          city: null,
          device: null,
          browser: null,
          os: null,
          referrer: null,
          channel: null,
          hostname: null,
          entryPath: null,
          lastPath: null,
          externalUserId: null,
          profileId: null,
          identifiedAt: null,
          traitName: null,
          traitImage: null,
          traits: {},
        };
        visitorMap.set(vid, entry);
      }

      if (occurredAt < entry.firstSeenAt) entry.firstSeenAt = occurredAt;
      if (occurredAt >= entry.lastSeenAt) entry.lastSeenAt = occurredAt;
      const sid = asNullableStr(r.session_id);
      if (sid) entry.sessions.add(sid);
      const ord = asNullableNum(r.visit_ordinal);
      if (ord !== null && ord > entry.maxOrdinal) entry.maxOrdinal = ord;
      if (kind === "pageview") entry.pageviews += 1;
      if (kind === "goal") entry.goalsCount += 1;

      if (kind === "capture" && asBool(r.conversion_eligible)) {
        entry.paymentsCount += 1;
        const srcCur = asNullableStr(r.currency) ?? asNullableStr(r.site_currency) ?? query.currency;
        const rawAmt = asNullableNum(r.amount_minor) ?? asNullableNum(r.site_amount_minor) ?? 0;
        if (asNullableStr(r.site_currency) === query.currency && r.site_amount_minor != null) {
          entry.revenueMinor += asNum(r.site_amount_minor, 0);
        } else if (srcCur === query.currency) {
          entry.revenueMinor += rawAmt;
        } else {
          const dateKey = formatDateInZone(occurredAt, query.timezone);
          const rateKey = `${srcCur}:${dateKey}`;
          const rate = query.fxRatesByCurrencyDay?.[rateKey];
          if (rate !== undefined && rate > 0) {
            entry.revenueMinor += convertMinorWithRate(rawAmt, srcCur, query.currency, rate);
          } else {
            unmappedMap.set(rateKey, { currency: srcCur, dateKey });
          }
        }
      } else if (kind === "refund" && query.revenueMetric !== "gross") {
        const srcCur = asNullableStr(r.currency) ?? asNullableStr(r.site_currency) ?? query.currency;
        const rawAmt = asNullableNum(r.amount_minor) ?? asNullableNum(r.site_amount_minor) ?? 0;
        if (asNullableStr(r.site_currency) === query.currency && r.site_amount_minor != null) {
          entry.revenueMinor -= asNum(r.site_amount_minor, 0);
        } else if (srcCur === query.currency) {
          entry.revenueMinor -= rawAmt;
        } else {
          const dateKey = formatDateInZone(occurredAt, query.timezone);
          const rateKey = `${srcCur}:${dateKey}`;
          const rate = query.fxRatesByCurrencyDay?.[rateKey];
          if (rate !== undefined && rate > 0) {
            entry.revenueMinor -= convertMinorWithRate(rawAmt, srcCur, query.currency, rate);
          } else {
            unmappedMap.set(rateKey, { currency: srcCur, dateKey });
          }
        }
      }

      const dims = parseStringRecord(r.dimensions_json);
      if (dims.country) entry.country = dims.country;
      if (dims.region) entry.region = dims.region;
      if (dims.city) entry.city = dims.city;
      if (dims.device) entry.device = dims.device;
      if (dims.browser) entry.browser = dims.browser;
      if (dims.os) entry.os = dims.os;
      const ref = asNullableStr(r.referrer);
      if (ref) entry.referrer = ref;
      const ch = asNullableStr(r.channel);
      if (ch) entry.channel = ch;
      const host = asNullableStr(r.hostname);
      if (host) entry.hostname = host;
      const ep = asNullableStr(r.entry_path);
      if (ep) entry.entryPath = ep;
      const p = asNullableStr(r.path);
      if (p) entry.lastPath = p;
      const attr = parseStringRecord(r.attribution_json);
      if (Object.keys(attr).length > 0) entry.attribution = attr;
      const adClicks = parseStringRecord(r.ad_click_ids_json);
      if (Object.keys(adClicks).length > 0) entry.adClickIds = adClicks;
      const rich = parseJsonRecord(r.rich_context_json);
      if (Object.keys(rich).length > 0) entry.richContext = rich;
    }

    const visitorIds = [...visitorMap.keys()];
    if (query.asOf !== undefined) {
      if (visitorIds.length > 0) {
        for (const chunk of chunkArray(visitorIds, 400)) {
          const idQb = new SqlQueryBuilder();
          const idCte = buildAsOfFoldedEventsCte(this.dialect.flavor, idQb, {
            websiteId: query.websiteId,
            asOf: query.asOf,
            visitorIds: chunk,
          });
          const idSql = `${idCte}
            SELECT visitor_id, received_at, external_user_id, CAST(metadata_json AS TEXT) AS metadata_json
            FROM folded_events
            WHERE kind = 'identify' AND visitor_id IN (${idQb.pushParams(chunk)})
            ORDER BY received_at ASC, event_key ASC`;
          const idBuilt = idQb.build();
          const idRows = await this.dialect.queryAll(idSql, idBuilt.params);
          for (const ir of idRows) {
            const vid = asStr(ir.visitor_id);
            const target = visitorMap.get(vid);
            if (!target) continue;
            const meta = parseStringRecord(ir.metadata_json);
            const recAt = asNum(ir.received_at);
            if (target.identifiedAt === null) target.identifiedAt = recAt;
            target.externalUserId =
              asNullableStr(ir.external_user_id) ?? meta.externalUserId ?? target.externalUserId;
            target.profileId = meta.profileId ?? target.profileId;
            if (meta.name) target.traitName = meta.name;
            if (meta.image) target.traitImage = meta.image;
            Object.assign(target.traits, stripReservedPublicTraits(meta));
          }
        }
      }
    } else if (visitorIds.length > 0) {
      const persisted = await this.getVisitorsByIds(query.websiteId, visitorIds);
      for (const [vid, rec] of Object.entries(persisted)) {
        const target = visitorMap.get(vid);
        if (!target) continue;
        target.profileId = rec.profileId ?? null;
        target.externalUserId = rec.externalUserId ?? null;
        target.identifiedAt = rec.identifiedAt ?? null;
        target.traitName = rec.traitName ?? null;
        target.traitImage = rec.traitImage ?? null;
        target.traits = stripReservedPublicTraits(parseStringRecord(rec.traitsJson));
        if (rec.visitCount > target.maxOrdinal) target.maxOrdinal = rec.visitCount;
        if (rec.firstSeenAt < target.firstSeenAt) target.firstSeenAt = rec.firstSeenAt;
        if (rec.lastSeenAt > target.lastSeenAt) target.lastSeenAt = rec.lastSeenAt;
      }
    }

    let rows: VisitorSummaryRow[] = [...visitorMap.values()].map((v) => ({
      visitorId: v.visitorId,
      profileId: v.profileId,
      externalUserId: v.externalUserId,
      identifiedAt: v.identifiedAt,
      firstSeenAt: v.firstSeenAt,
      lastSeenAt: v.lastSeenAt,
      visitCount: Math.max(v.sessions.size, v.maxOrdinal),
      pageviews: v.pageviews,
      goalsCount: v.goalsCount,
      paymentsCount: v.paymentsCount,
      revenueMinor: v.revenueMinor,
      currency: query.currency,
      country: v.country,
      region: v.region,
      city: v.city,
      device: v.device,
      browser: v.browser,
      os: v.os,
      referrer: v.referrer,
      channel: v.channel,
      hostname: v.hostname,
      entryPath: v.entryPath,
      lastPath: v.lastPath,
      ...(v.attribution ? { attribution: v.attribution } : {}),
      ...(v.adClickIds ? { adClickIds: v.adClickIds } : {}),
      ...(v.richContext ? { richContext: v.richContext as VisitorSummaryRow["richContext"] } : {}),
      ...(Object.keys(v.traits).length > 0 ? { traits: v.traits } : {}),
      traitName: v.traitName,
      traitImage: v.traitImage,
    }));

    if (query.isCustomer === true) {
      rows = rows.filter((r) => r.paymentsCount > 0 && r.revenueMinor > 0);
    } else if (query.isCustomer === false) {
      rows = rows.filter((r) => r.paymentsCount === 0 || r.revenueMinor <= 0);
    }

    rows.sort((a, b) => b.lastSeenAt - a.lastSeenAt || a.visitorId.localeCompare(b.visitorId));
    const total = rows.length;
    const sliced = rows.slice(query.offset, query.offset + query.limit);
    const unmappedCurrencyDays = [...unmappedMap.values()];

    return {
      rows: sliced,
      total,
      hasMore: query.offset + sliced.length < total,
      ...(unmappedCurrencyDays.length > 0 ? { unmappedCurrencyDays } : {}),
    };
  }

  async queryVisitorTimelines(
    websiteId: string,
    visitorIds: string[],
    opts?: { limit?: number; includeTechnical?: boolean; asOf?: number },
  ): Promise<Record<string, VisitorTimelineResult>> {
    const out: Record<string, VisitorTimelineResult> = {};
    const unique = [...new Set(visitorIds.filter(Boolean))];
    for (const vid of unique) {
      out[vid] = { visitorId: vid, events: [], total: 0, hasMore: false };
    }
    if (unique.length === 0) return out;

    const includeTech = opts?.includeTechnical === true;
    const limit = opts?.limit ?? 200;

    for (const chunk of chunkArray(unique, 400)) {
      const qb = new SqlQueryBuilder();
      let sql = "";
      if (opts?.asOf !== undefined) {
        const cte = buildAsOfFoldedEventsCte(this.dialect.flavor, qb, {
          websiteId,
          asOf: opts.asOf,
          visitorIds: chunk,
        });
        sql = `${cte}
          SELECT
            event_key, kind, name, occurred_at, received_at, visitor_id,
            path, hostname, referrer, channel, amount_minor, currency,
            site_amount_minor, site_currency, is_renewal, is_free_trial,
            conversion_eligible, CAST(metadata_json AS TEXT) AS metadata_json
          FROM folded_events
          WHERE visitor_id IN (${qb.pushParams(chunk)})
            ${includeTech ? "" : "AND kind NOT IN ('heartbeat', 'exit', 'crawler')"}
          ORDER BY occurred_at ASC, received_at ASC, event_key ASC`;
      } else {
        sql = `SELECT
            event_key, kind, name, occurred_at, received_at, visitor_id,
            path, hostname, referrer, channel, amount_minor, currency,
            site_amount_minor, site_currency, is_renewal, is_free_trial,
            conversion_eligible, CAST(metadata_json AS TEXT) AS metadata_json
          FROM events
          WHERE website_id = ${qb.pushParam(websiteId)}
            AND visitor_id IN (${qb.pushParams(chunk)})
            AND deleted_at IS NULL
            ${includeTech ? "" : "AND kind NOT IN ('heartbeat', 'exit', 'crawler')"}
          ORDER BY occurred_at ASC, received_at ASC, event_key ASC`;
      }

      const built = qb.build();
      const rows = await this.dialect.queryAll(sql, built.params);
      const byVisitor = new Map<string, VisitorTimelineEvent[]>();
      for (const r of rows) {
        const vid = asStr(r.visitor_id);
        let list = byVisitor.get(vid);
        if (!list) {
          list = [];
          byVisitor.set(vid, list);
        }
        const meta = parseStringRecord(r.metadata_json);
        list.push({
          eventKey: asStr(r.event_key),
          kind: asStr(r.kind) as EventKind,
          ...(r.name != null ? { name: asStr(r.name) } : {}),
          occurredAt: asNum(r.occurred_at),
          receivedAt: asNum(r.received_at),
          ...(r.path != null ? { path: asStr(r.path) } : {}),
          ...(r.hostname != null ? { hostname: asStr(r.hostname) } : {}),
          ...(r.referrer != null ? { referrer: asStr(r.referrer) } : {}),
          ...(r.channel != null ? { channel: asStr(r.channel) } : {}),
          ...(r.amount_minor != null ? { amountMinor: asNum(r.amount_minor) } : {}),
          ...(r.currency != null ? { currency: asStr(r.currency) } : {}),
          ...(r.site_amount_minor != null
            ? { siteAmountMinor: asNum(r.site_amount_minor) }
            : {}),
          ...(r.site_currency != null ? { siteCurrency: asStr(r.site_currency) } : {}),
          isRenewal: asBool(r.is_renewal),
          isFreeTrial: asBool(r.is_free_trial),
          conversionEligible: asBool(r.conversion_eligible),
          ...(Object.keys(meta).length > 0 ? { metadata: meta } : {}),
        });
      }

      for (const vid of chunk) {
        const allEvents = byVisitor.get(vid) ?? [];
        const sliced = allEvents.slice(0, limit);
        out[vid] = {
          visitorId: vid,
          events: sliced,
          total: allEvents.length,
          hasMore: allEvents.length > sliced.length,
        };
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
    const qb = new SqlQueryBuilder();
    let sql = "";
    if (query.asOf !== undefined) {
      const cte = buildAsOfFoldedEventsCte(this.dialect.flavor, qb, {
        websiteId,
        asOf: query.asOf,
        visitorIds: [query.visitorId],
      });
      sql = `${cte}
        SELECT kind, occurred_at, conversion_eligible
        FROM folded_events
        WHERE visitor_id = ${qb.pushParam(query.visitorId)}
          AND occurred_at >= ${qb.pushParam(query.startAt)}
          AND occurred_at < ${qb.pushParam(query.endAtExclusive)}
          AND kind != 'crawler'
        ORDER BY occurred_at ASC`;
    } else {
      sql = `SELECT kind, occurred_at, conversion_eligible
        FROM events
        WHERE website_id = ${qb.pushParam(websiteId)}
          AND visitor_id = ${qb.pushParam(query.visitorId)}
          AND deleted_at IS NULL
          AND occurred_at >= ${qb.pushParam(query.startAt)}
          AND occurred_at < ${qb.pushParam(query.endAtExclusive)}
          AND kind != 'crawler'
        ORDER BY occurred_at ASC`;
    }

    const built = qb.build();
    const rows = await this.dialect.queryAll(sql, built.params);
    const byDate = new Map<string, VisitorActivityHeatmapDay>();
    for (const dk of dateKeysForRange(query.startAt, query.endAtExclusive, query.timezone)) {
      byDate.set(dk, { date: dk, events: 0, pageviews: 0, goals: 0, payments: 0 });
    }
    for (const r of rows) {
      const dk = formatDateInZone(asNum(r.occurred_at), query.timezone);
      let day = byDate.get(dk);
      if (!day) {
        day = { date: dk, events: 0, pageviews: 0, goals: 0, payments: 0 };
        byDate.set(dk, day);
      }
      const kind = asStr(r.kind);
      day.events += 1;
      if (kind === "pageview") day.pageviews += 1;
      else if (kind === "goal") day.goals += 1;
      else if (kind === "capture" && asBool(r.conversion_eligible)) day.payments += 1;
    }

    return {
      visitorId: query.visitorId,
      asOf: query.asOf ?? Date.now(),
      timezone: query.timezone,
      days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  async queryRealtimeSnapshot(
    websiteId: string,
    sinceMs: number,
    limit = 2000,
  ): Promise<RealtimeSnapshotData> {
    const rows = await this.dialect.queryAll(
      `SELECT
         event_key, kind, name, occurred_at, visitor_id, session_id, visit_ordinal,
         path, referrer, CAST(dimensions_json AS TEXT) AS dimensions_json,
         CAST(metadata_json AS TEXT) AS metadata_json, conversion_eligible
       FROM events
       WHERE website_id = ? AND deleted_at IS NULL AND occurred_at >= ?
         AND kind NOT IN ('crawler', 'identify')
       ORDER BY occurred_at DESC, received_at DESC`,
      [websiteId, sinceMs],
    );

    const visitorMap = new Map<string, LiveVisitor>();
    const liveEvents: LiveEvent[] = [];

    for (const r of rows) {
      const kind = asStr(r.kind);
      const vid = asNullableStr(r.visitor_id);
      const occurredAt = asNum(r.occurred_at);
      const dims = parseStringRecord(r.dimensions_json);

      if (
        liveEvents.length < 100 &&
        vid &&
        (kind === "pageview" || kind === "goal" || kind === "capture" || kind === "outbound")
      ) {
        const meta = parseStringRecord(r.metadata_json);
        liveEvents.push({
          id: asStr(r.event_key),
          visitorId: vid,
          at: occurredAt,
          kind: kind === "capture" ? "payment" : (kind as LiveEvent["kind"]),
          label:
            kind === "goal"
              ? asStr(r.name, "goal")
              : kind === "capture"
                ? "payment"
                : kind === "outbound"
                  ? asStr(meta.destination, "outbound")
                  : asStr(r.path, "/"),
        });
      }

      if (!vid) continue;
      let lv = visitorMap.get(vid);
      if (!lv) {
        if (visitorMap.size >= limit) continue;
        lv = {
          id: vid,
          active: true,
          at: occurredAt,
          country: dims.country ?? "",
          region: dims.region ?? "",
          city: dims.city ?? "",
          browser: dims.browser ?? "",
          device: dims.device ?? "",
          referrer: asStr(r.referrer),
          path: asStr(r.path, "/"),
          goals: [],
          paid: false,
          visitOrdinal: asNullableNum(r.visit_ordinal),
          sessionStartedAt: occurredAt,
        };
        visitorMap.set(vid, lv);
      }
      if (occurredAt < (lv.sessionStartedAt ?? occurredAt)) {
        lv.sessionStartedAt = occurredAt;
      }
      if (kind === "goal" && r.name) {
        const gName = asStr(r.name);
        if (!lv.goals.includes(gName)) lv.goals.push(gName);
      }
      if (kind === "capture" && asBool(r.conversion_eligible)) {
        lv.paid = true;
      }
    }

    return {
      at: Date.now(),
      visitors: [...visitorMap.values()],
      events: liveEvents,
      complete: visitorMap.size < limit,
    };
  }

  async listFunnels(websiteId: string): Promise<FunnelRecord[]> {
    const trueLit = this.dialect.flavor === "postgres" ? "TRUE" : "1";
    const rows = await this.dialect.queryAll(
      `SELECT * FROM funnels
       WHERE website_id = ? AND active = ${trueLit} AND archived_at IS NULL
       ORDER BY sort_order ASC, created_at ASC`,
      [websiteId],
    );
    return rows.map(mapFunnelRow);
  }

  async saveFunnel(input: SaveFunnelInput): Promise<FunnelRecord> {
    const now = Date.now();
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT * FROM funnels WHERE website_id = ? AND funnel_id = ?",
        [input.websiteId, input.funnelId],
      );
      if (existing) {
        await tx.execute(
          `UPDATE funnels
           SET name = ?, slug = ?, steps_json = ?, sort_order = ?, active = ?,
               archived_at = NULL, updated_at = ?
           WHERE id = ?`,
          [
            input.name,
            input.slug,
            input.stepsJson,
            input.sortOrder ?? asNum(existing.sort_order, 0),
            input.active ?? true,
            now,
            existing.id,
          ],
        );
      } else {
        await tx.execute(
          `INSERT INTO funnels (
             id, website_id, funnel_id, name, slug, steps_json, sort_order, active,
             archived_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          [
            newId(),
            input.websiteId,
            input.funnelId,
            input.name,
            input.slug,
            input.stepsJson,
            input.sortOrder ?? 0,
            input.active ?? true,
            now,
            now,
          ],
        );
      }
      await tx.execute(
        "UPDATE websites SET preferences_revision = preferences_revision + 1, updated_at = ? WHERE website_id = ?",
        [now, input.websiteId],
      );
      const saved = await tx.queryOne(
        "SELECT * FROM funnels WHERE website_id = ? AND funnel_id = ?",
        [input.websiteId, input.funnelId],
      );
      return mapFunnelRow(saved!);
    });
  }

  async deleteFunnel(websiteId: string, funnelId: string): Promise<{ deleted: boolean }> {
    const now = Date.now();
    return this.dialect.withTransaction(async (tx) => {
      const res = await tx.execute(
        "UPDATE funnels SET active = ?, archived_at = ?, updated_at = ? WHERE website_id = ? AND funnel_id = ? AND archived_at IS NULL",
        [false, now, now, websiteId, funnelId],
      );
      if (res.rowCount > 0) {
        await tx.execute(
          "UPDATE websites SET preferences_revision = preferences_revision + 1, updated_at = ? WHERE website_id = ?",
          [now, websiteId],
        );
      }
      return { deleted: res.rowCount > 0 };
    });
  }

  async listNotes(query: NoteListQuery): Promise<{
    rows: NoteRecord[];
    total: number;
    hasMore: boolean;
  }> {
    const qb = new SqlQueryBuilder();
    qb.append("SELECT * FROM notes WHERE website_id = ?", query.websiteId);
    if (query.source !== undefined) qb.append("AND source = ?", query.source);
    if (query.startAt !== undefined) qb.append("AND timestamp >= ?", query.startAt);
    if (query.endAtExclusive !== undefined) {
      qb.append("AND timestamp < ?", query.endAtExclusive);
    }
    const countBuilt = qb.build();
    const countSql = countBuilt.sql.replace("SELECT *", "SELECT COUNT(*) AS cnt");
    const countRow = await this.dialect.queryOne(countSql, countBuilt.params);
    const total = asNum(countRow?.cnt, 0);

    qb.append("ORDER BY timestamp DESC, created_at DESC LIMIT ? OFFSET ?", query.limit, query.offset);
    const built = qb.build();
    const rawRows = await this.dialect.queryAll(built.sql, built.params);
    const rows = rawRows.map(mapNoteRow);
    return {
      rows,
      total,
      hasMore: query.offset + rows.length < total,
    };
  }

  async upsertNoteIdempotent(
    input: UpsertNoteInput,
  ): Promise<{ note: NoteRecord; created: boolean }> {
    const now = Date.now();
    return this.dialect.withTransaction(async (tx) => {
      if (input.idempotencyKey) {
        const existingIdem = await tx.queryOne(
          "SELECT * FROM notes WHERE website_id = ? AND author_user_id = ? AND idempotency_key = ?",
          [input.websiteId, input.authorUserId, input.idempotencyKey],
        );
        if (existingIdem) {
          if (
            asStr(existingIdem.text) === input.text &&
            asNum(existingIdem.timestamp) === input.timestamp
          ) {
            return { note: mapNoteRow(existingIdem), created: false };
          }
          throw createHttpError("Note idempotency key conflict.", 409, "idempotency_conflict");
        }
      }

      if (input.externalId && input.source !== "manual") {
        const existingExt = await tx.queryOne(
          "SELECT * FROM notes WHERE website_id = ? AND source = ? AND external_id = ?",
          [input.websiteId, input.source, input.externalId],
        );
        if (existingExt) {
          await tx.execute(
            `UPDATE notes
             SET text = ?, timestamp = ?, external_url = COALESCE(?, external_url),
                 metadata_json = COALESCE(?, metadata_json), updated_at = ?
             WHERE id = ?`,
            [
              input.text,
              input.timestamp,
              input.externalUrl ?? null,
              input.metadataJson ?? null,
              now,
              existingExt.id,
            ],
          );
          const updated = await tx.queryOne("SELECT * FROM notes WHERE id = ?", [existingExt.id]);
          return { note: mapNoteRow(updated!), created: false };
        }
      }

      const id = newId();
      await tx.execute(
        `INSERT INTO notes (
           id, website_id, author_user_id, author_name, source, external_id,
           external_url, timestamp, text, idempotency_key, initial_text,
           initial_timestamp, metadata_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.websiteId,
          input.authorUserId,
          input.authorName ?? null,
          input.source,
          input.externalId ?? null,
          input.externalUrl ?? null,
          input.timestamp,
          input.text,
          input.idempotencyKey ?? null,
          input.text,
          input.timestamp,
          input.metadataJson ?? null,
          now,
          now,
        ],
      );
      const inserted = await tx.queryOne("SELECT * FROM notes WHERE id = ?", [id]);
      return { note: mapNoteRow(inserted!), created: true };
    });
  }

  async updateNote(
    websiteId: string,
    noteId: string,
    patch: { text?: string; timestamp?: number },
  ): Promise<NoteRecord | null> {
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne("SELECT * FROM notes WHERE website_id = ? AND id = ?", [
        websiteId,
        noteId,
      ]);
      if (!existing) return null;
      const now = Date.now();
      await tx.execute(
        `UPDATE notes
         SET text = COALESCE(?, text),
             timestamp = COALESCE(?, timestamp),
             updated_at = ?
         WHERE id = ? AND website_id = ?`,
        [patch.text ?? null, patch.timestamp ?? null, now, noteId, websiteId],
      );
      const updated = await tx.queryOne("SELECT * FROM notes WHERE id = ?", [noteId]);
      return updated ? mapNoteRow(updated) : null;
    });
  }

  async deleteNote(websiteId: string, noteId: string): Promise<{ deleted: boolean }> {
    const res = await this.dialect.execute("DELETE FROM notes WHERE website_id = ? AND id = ?", [
      websiteId,
      noteId,
    ]);
    return { deleted: res.rowCount > 0 };
  }

  async listAlerts(websiteId: string): Promise<AlertRecord[]> {
    const now = Date.now();
    const rows = await this.dialect.queryAll(
      "SELECT * FROM alerts WHERE website_id = ? AND archived_at IS NULL ORDER BY created_at ASC",
      [websiteId],
    );
    return rows.map((row) => mapAlertRow(row, now));
  }

  async saveAlert(input: SaveAlertInput, expectedRevision?: number): Promise<AlertRecord> {
    const now = Date.now();
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT * FROM alerts WHERE website_id = ? AND alert_id = ?",
        [input.websiteId, input.alertId],
      );
      if (existing) {
        const rev = asNum(existing.definition_revision, 1);
        if (expectedRevision !== undefined && rev !== expectedRevision) {
          throw createHttpError("Alert revision conflict.", 409, "revision_conflict");
        }
        await tx.execute(
          `UPDATE alerts
           SET name = ?, trigger = ?, goal_names_json = ?, threshold_json = ?,
               filters_json = ?, destination_type = ?, recipients_json = ?,
               webhook_url = ?, webhook_secret_encrypted = COALESCE(?, webhook_secret_encrypted),
               subject = ?, message = ?, enabled = ?, archived_at = NULL,
               definition_revision = definition_revision + 1,
               enabled_at = CASE WHEN ? AND enabled_at IS NULL THEN ? ELSE enabled_at END,
               updated_at = ?
           WHERE id = ?`,
          [
            input.name,
            input.trigger,
            input.goalNamesJson ?? null,
            input.thresholdJson ?? null,
            input.filtersJson ?? null,
            input.destinationType,
            input.recipientsJson ?? null,
            input.webhookUrl ?? null,
            input.webhookSecretEncrypted ?? null,
            input.subject ?? null,
            input.message,
            input.enabled,
            input.enabled,
            now,
            now,
            existing.id,
          ],
        );
        const updated = await tx.queryOne("SELECT * FROM alerts WHERE id = ?", [existing.id]);
        return mapAlertRow(updated!, now);
      }

      const activeCountRow = await tx.queryOne(
        "SELECT COUNT(*) AS cnt FROM alerts WHERE website_id = ? AND archived_at IS NULL",
        [input.websiteId],
      );
      if (asNum(activeCountRow?.cnt, 0) >= 25) {
        throw createHttpError("Maximum of 25 active alerts per website reached.", 400, "alert_limit");
      }

      const id = newId();
      await tx.execute(
        `INSERT INTO alerts (
           id, website_id, alert_id, name, trigger, goal_names_json, threshold_json,
           filters_json, destination_type, recipients_json, webhook_url,
           webhook_secret_encrypted, subject, message, enabled, archived_at,
           definition_revision, trigger_count, delivery_count, sent_count, failed_count,
           monthly_count, monthly_count_reset_at, daily_count, daily_count_reset_at,
           enabled_at, last_triggered_at, last_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 0, 0, 0, 0, 0, ?, 0, ?, ?, NULL, NULL, ?, ?)`,
        [
          id,
          input.websiteId,
          input.alertId,
          input.name,
          input.trigger,
          input.goalNamesJson ?? null,
          input.thresholdJson ?? null,
          input.filtersJson ?? null,
          input.destinationType,
          input.recipientsJson ?? null,
          input.webhookUrl ?? null,
          input.webhookSecretEncrypted ?? null,
          input.subject ?? null,
          input.message,
          input.enabled,
          nextUtcMonthResetMs(now),
          nextUtcDayResetMs(now),
          input.enabled ? now : null,
          now,
          now,
        ],
      );
      const inserted = await tx.queryOne("SELECT * FROM alerts WHERE id = ?", [id]);
      return mapAlertRow(inserted!, now);
    });
  }

  async deleteAlert(websiteId: string, alertId: string): Promise<{ deleted: boolean }> {
    const now = Date.now();
    const res = await this.dialect.execute(
      `UPDATE alerts SET archived_at = ?, enabled = ?, updated_at = ?
       WHERE website_id = ? AND alert_id = ? AND archived_at IS NULL`,
      [now, false, now, websiteId, alertId],
    );
    return { deleted: res.rowCount > 0 };
  }

  async recordDeliveryIdempotent(
    input: RecordDeliveryInput,
  ): Promise<{ inserted: boolean; delivery: DeliveryRecord }> {
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT * FROM deliveries WHERE website_id = ? AND dedup_key = ?",
        [input.websiteId, input.dedupKey],
      );
      if (existing) {
        return { inserted: false, delivery: mapDeliveryRow(existing) };
      }

      const id = newId();
      const completedAt =
        input.status === "sent" || input.status === "failed" ? input.triggeredAt : null;
      await tx.execute(
        `INSERT INTO deliveries (
           id, website_id, dedup_key, kind, alert_id, alert_name, event_key,
           goal_name, visitor_id, period_key, recipient, subject, body, status,
           provider_message_id, error, triggered_at, completed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
        [
          id,
          input.websiteId,
          input.dedupKey,
          input.kind,
          input.alertId ?? null,
          input.alertName ?? null,
          input.eventKey ?? null,
          input.goalName ?? null,
          input.visitorId ?? null,
          input.periodKey ?? null,
          input.recipient,
          input.subject,
          input.body,
          input.status,
          input.triggeredAt,
          completedAt,
        ],
      );

      const siteRow = await this.getWebsiteRow(tx, input.websiteId);
      if (siteRow) {
        const counters = parseDeliveryCounters(asNullableStr(siteRow.delivery_counters_json));
        counters[input.kind].total += 1;
        if (input.status === "sent") counters[input.kind].sent += 1;
        else if (input.status === "failed") counters[input.kind].failed += 1;
        await tx.execute(
          "UPDATE websites SET delivery_counters_json = ?, updated_at = ? WHERE website_id = ?",
          [JSON.stringify(counters), Date.now(), input.websiteId],
        );
      }

      if (input.alertId) {
        const alertRow = await tx.queryOne(
          "SELECT * FROM alerts WHERE website_id = ? AND alert_id = ?",
          [input.websiteId, input.alertId],
        );
        if (alertRow) {
          const prevDailyReset = asNum(alertRow.daily_count_reset_at, 0);
          const prevMonthlyReset = asNum(alertRow.monthly_count_reset_at, 0);
          const dailyCount =
            (input.triggeredAt >= prevDailyReset ? 0 : asNum(alertRow.daily_count, 0)) + 1;
          const monthlyCount =
            (input.triggeredAt >= prevMonthlyReset ? 0 : asNum(alertRow.monthly_count, 0)) + 1;
          const nextDailyReset =
            input.triggeredAt >= prevDailyReset
              ? nextUtcDayResetMs(input.triggeredAt)
              : prevDailyReset;
          const nextMonthlyReset =
            input.triggeredAt >= prevMonthlyReset
              ? nextUtcMonthResetMs(input.triggeredAt)
              : prevMonthlyReset;

          await tx.execute(
            `UPDATE alerts
             SET trigger_count = trigger_count + 1,
                 delivery_count = delivery_count + 1,
                 sent_count = sent_count + ?,
                 failed_count = failed_count + ?,
                 daily_count = ?,
                 daily_count_reset_at = ?,
                 monthly_count = ?,
                 monthly_count_reset_at = ?,
                 last_triggered_at = CASE WHEN last_triggered_at IS NULL OR ? > last_triggered_at THEN ? ELSE last_triggered_at END,
                 updated_at = ?
             WHERE id = ?`,
            [
              input.status === "sent" ? 1 : 0,
              input.status === "failed" ? 1 : 0,
              dailyCount,
              nextDailyReset,
              monthlyCount,
              nextMonthlyReset,
              input.triggeredAt,
              input.triggeredAt,
              Date.now(),
              alertRow.id,
            ],
          );
        }
      }

      const inserted = await tx.queryOne("SELECT * FROM deliveries WHERE id = ?", [id]);
      return { inserted: true, delivery: mapDeliveryRow(inserted!) };
    });
  }

  async updateDeliveryStatus(
    deliveryId: string,
    status: DeliveryStatus,
    receipt?: { providerMessageId?: string; error?: string },
  ): Promise<void> {
    await this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne("SELECT * FROM deliveries WHERE id = ?", [deliveryId]);
      if (!existing) return;
      const prevStatus = asStr(existing.status) as DeliveryStatus;
      const websiteId = asStr(existing.website_id);
      const kind = asStr(existing.kind) as DeliveryRecord["kind"];
      const alertId = asNullableStr(existing.alert_id);

      const sentDelta = (status === "sent" ? 1 : 0) - (prevStatus === "sent" ? 1 : 0);
      const failedDelta = (status === "failed" ? 1 : 0) - (prevStatus === "failed" ? 1 : 0);
      const now = Date.now();
      const completedAt =
        status === "sent" || status === "failed" || status === "skipped"
          ? now
          : asNullableNum(existing.completed_at);

      await tx.execute(
        `UPDATE deliveries
         SET status = ?,
             provider_message_id = COALESCE(?, provider_message_id),
             error = ?,
             completed_at = ?
         WHERE id = ?`,
        [
          status,
          receipt?.providerMessageId ?? null,
          receipt?.error ?? asNullableStr(existing.error),
          completedAt,
          deliveryId,
        ],
      );

      if (sentDelta !== 0 || failedDelta !== 0) {
        const siteRow = await this.getWebsiteRow(tx, websiteId);
        if (siteRow) {
          const counters = parseDeliveryCounters(asNullableStr(siteRow.delivery_counters_json));
          counters[kind].sent = Math.max(0, counters[kind].sent + sentDelta);
          counters[kind].failed = Math.max(0, counters[kind].failed + failedDelta);
          await tx.execute(
            "UPDATE websites SET delivery_counters_json = ?, updated_at = ? WHERE website_id = ?",
            [JSON.stringify(counters), now, websiteId],
          );
        }
        if (alertId) {
          await tx.execute(
            `UPDATE alerts
             SET sent_count = CASE WHEN sent_count + ? < 0 THEN 0 ELSE sent_count + ? END,
                 failed_count = CASE WHEN failed_count + ? < 0 THEN 0 ELSE failed_count + ? END,
                 last_error = COALESCE(?, last_error),
                 updated_at = ?
             WHERE website_id = ? AND alert_id = ?`,
            [
              sentDelta,
              sentDelta,
              failedDelta,
              failedDelta,
              receipt?.error ?? null,
              now,
              websiteId,
              alertId,
            ],
          );
        }
      } else if (receipt?.error && alertId) {
        await tx.execute(
          "UPDATE alerts SET last_error = ?, updated_at = ? WHERE website_id = ? AND alert_id = ?",
          [receipt.error, now, websiteId, alertId],
        );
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
        const alertRow = await this.dialect.queryOne(
          "SELECT delivery_count, sent_count, failed_count FROM alerts WHERE website_id = ? AND alert_id = ?",
          [query.websiteId, query.alertId],
        );
        if (alertRow) {
          counts = {
            sent: asNum(alertRow.sent_count, 0),
            failed: asNum(alertRow.failed_count, 0),
            total: asNum(alertRow.delivery_count, 0),
          };
        }
      }
    } else {
      const siteRow = await this.getWebsiteRow(this.dialect, query.websiteId);
      if (siteRow) {
        const counters = parseDeliveryCounters(asNullableStr(siteRow.delivery_counters_json));
        if (query.kind) {
          counts = { ...counters[query.kind] };
        } else {
          counts = {
            sent: counters.alert.sent + counters.weekly_report.sent + counters.spike_report.sent,
            failed:
              counters.alert.failed + counters.weekly_report.failed + counters.spike_report.failed,
            total:
              counters.alert.total + counters.weekly_report.total + counters.spike_report.total,
          };
        }
      }
    }

    if (query.status === "sent") {
      counts = { sent: counts.sent, failed: 0, total: counts.sent };
    } else if (query.status === "failed") {
      counts = { sent: 0, failed: counts.failed, total: counts.failed };
    } else if (query.status !== undefined) {
      const cntQb = new SqlQueryBuilder();
      cntQb.append("SELECT COUNT(*) AS cnt FROM deliveries WHERE website_id = ?", query.websiteId);
      if (query.kind !== undefined) cntQb.append("AND kind = ?", query.kind);
      if (query.alertId !== undefined) cntQb.append("AND alert_id = ?", query.alertId);
      cntQb.append("AND status = ?", query.status);
      const cntBuilt = cntQb.build();
      const cntRow = await this.dialect.queryOne(cntBuilt.sql, cntBuilt.params);
      counts = { sent: 0, failed: 0, total: asNum(cntRow?.cnt, 0) };
    }

    const qb = new SqlQueryBuilder();
    qb.append("SELECT * FROM deliveries WHERE website_id = ?", query.websiteId);
    if (query.kind !== undefined) qb.append("AND kind = ?", query.kind);
    if (query.alertId !== undefined) qb.append("AND alert_id = ?", query.alertId);
    if (query.status !== undefined) qb.append("AND status = ?", query.status);

    const limit = Math.max(1, Math.min(query.limit, 100));
    const parsedCursor =
      query.cursor && /^\d+$/.test(query.cursor) ? Number.parseInt(query.cursor, 10) : 0;
    const offset = Math.max(0, query.offset ?? parsedCursor);
    qb.append("ORDER BY triggered_at DESC, dedup_key ASC LIMIT ? OFFSET ?", limit + 1, offset);

    const built = qb.build();
    const rawRows = await this.dialect.queryAll(built.sql, built.params);
    const hasMore = rawRows.length > limit;
    const rows = (hasMore ? rawRows.slice(0, limit) : rawRows).map(mapDeliveryRow);

    return {
      rows,
      counts,
      hasMore,
    };
  }

  async getIntegrationConnection(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<IntegrationConnectionRecord | null> {
    const row = await this.dialect.queryOne(
      "SELECT * FROM integration_connections WHERE website_id = ? AND provider = ?",
      [websiteId, provider],
    );
    return row ? mapIntegrationRow(row) : null;
  }

  async listIntegrationConnections(
    websiteId: string,
    filter?: { category?: "payment" | "source" },
  ): Promise<IntegrationConnectionRecord[]> {
    const qb = new SqlQueryBuilder();
    qb.append("SELECT * FROM integration_connections WHERE website_id = ?", websiteId);
    if (filter?.category !== undefined) qb.append("AND category = ?", filter.category);
    qb.append("ORDER BY provider ASC");
    const built = qb.build();
    const rows = await this.dialect.queryAll(built.sql, built.params);
    return rows.map(mapIntegrationRow);
  }

  async upsertIntegrationConnection(
    input: UpsertIntegrationConnectionInput,
  ): Promise<IntegrationConnectionRecord> {
    const now = Date.now();
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT * FROM integration_connections WHERE website_id = ? AND provider = ?",
        [input.websiteId, input.provider],
      );
      if (existing) {
        await tx.execute(
          `UPDATE integration_connections
           SET category = ?, connected = ?, credentials_encrypted_json = ?,
               webhook_secret_encrypted = COALESCE(?, webhook_secret_encrypted),
               config_json = COALESCE(?, config_json),
               currency = COALESCE(?, currency),
               key_expires_at = ?,
               last_synced_at = COALESCE(?, last_synced_at),
               last_sync_cursor = COALESCE(?, last_sync_cursor),
               last_sync_status = COALESCE(?, last_sync_status),
               last_sync_error = ?,
               updated_at = ?
           WHERE id = ?`,
          [
            input.category,
            input.connected,
            input.credentialsEncryptedJson,
            input.webhookSecretEncrypted ?? null,
            input.configJson ?? null,
            input.currency ?? null,
            input.keyExpiresAt ?? null,
            input.lastSyncedAt ?? null,
            input.lastSyncCursor ?? null,
            input.lastSyncStatus ?? null,
            input.lastSyncError ?? null,
            now,
            existing.id,
          ],
        );
        const updated = await tx.queryOne("SELECT * FROM integration_connections WHERE id = ?", [
          existing.id,
        ]);
        return mapIntegrationRow(updated!);
      }

      const id = newId();
      await tx.execute(
        `INSERT INTO integration_connections (
           id, website_id, provider, category, connected, credentials_encrypted_json,
           webhook_secret_encrypted, config_json, currency, key_expires_at,
           last_synced_at, last_sync_cursor, last_sync_status, last_sync_error,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.websiteId,
          input.provider,
          input.category,
          input.connected,
          input.credentialsEncryptedJson,
          input.webhookSecretEncrypted ?? null,
          input.configJson ?? null,
          input.currency ?? null,
          input.keyExpiresAt ?? null,
          input.lastSyncedAt ?? null,
          input.lastSyncCursor ?? null,
          input.lastSyncStatus ?? null,
          input.lastSyncError ?? null,
          now,
          now,
        ],
      );
      const inserted = await tx.queryOne("SELECT * FROM integration_connections WHERE id = ?", [id]);
      return mapIntegrationRow(inserted!);
    });
  }

  async deleteIntegrationConnection(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<{ deleted: boolean }> {
    const res = await this.dialect.execute(
      "DELETE FROM integration_connections WHERE website_id = ? AND provider = ?",
      [websiteId, provider],
    );
    return { deleted: res.rowCount > 0 };
  }

  async getSearchConsoleRollups(
    websiteId: string,
    query: SearchConsoleQuery,
  ): Promise<SearchConsoleRollupResult> {
    const dateKeys = dateKeysForRange(query.startAt, query.endAtExclusive, query.timezone);
    const rows = await this.dialect.queryAll(
      `SELECT * FROM daily_rollups
       WHERE website_id = ? AND kind = 'search_day'
         AND ((end_at_exclusive > ? AND start_at < ?) OR date_key IN (${dateKeys.length > 0 ? dateKeys.map(() => "?").join(", ") : "''"}))`,
      [websiteId, query.startAt, query.endAtExclusive, ...dateKeys],
    );

    const byKeyword = new Map<
      string,
      { clicks: number; impressions: number; weightedPos: number; estimatedMinor: number }
    >();
    for (const raw of rows) {
      const r = mapDailyRollupRow(raw);
      if (query.searchPath && r.dimensionKey !== query.searchPath) continue;
      const m = parseRollupMetrics(r.metricsJson);
      const obj = parseJsonRecord(r.metricsJson);
      const pos = asNum(obj.position, 0);
      const est = asNum(obj.estimatedMinor, 0);
      const entry = byKeyword.get(r.dimensionValue) ?? {
        clicks: 0,
        impressions: 0,
        weightedPos: 0,
        estimatedMinor: 0,
      };
      entry.clicks += m.clicks;
      entry.impressions += m.impressions;
      entry.weightedPos += pos * Math.max(1, m.impressions);
      entry.estimatedMinor += est;
      byKeyword.set(r.dimensionValue, entry);
    }

    const mapped: SearchConsoleKeywordRow[] = [...byKeyword.entries()]
      .map(([value, agg]) => ({
        value,
        clicks: agg.clicks,
        impressions: agg.impressions,
        ctr: agg.impressions > 0 ? Number((agg.clicks / agg.impressions).toFixed(4)) : 0,
        position:
          agg.impressions > 0
            ? Number((agg.weightedPos / agg.impressions).toFixed(2))
            : Number(agg.weightedPos.toFixed(2)),
        ...(agg.estimatedMinor > 0 ? { estimatedMinor: agg.estimatedMinor } : {}),
      }))
      .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);

    const offset = query.offset ?? 0;
    const limit = query.limit ?? 100;
    return {
      rows: mapped.slice(offset, offset + limit),
      status: mapped.length > 0 ? "ok" : "empty",
    };
  }

  async getRoasRollups(websiteId: string, query: RoasQuery): Promise<RoasRollupResult> {
    const dateKeys = dateKeysForRange(query.startAt, query.endAtExclusive, query.timezone);
    const rows = await this.dialect.queryAll(
      `SELECT * FROM daily_rollups
       WHERE website_id = ? AND kind = 'roas_day'
         AND ((end_at_exclusive > ? AND start_at < ?) OR date_key IN (${dateKeys.length > 0 ? dateKeys.map(() => "?").join(", ") : "''"}))
       ORDER BY date_key ASC`,
      [websiteId, query.startAt, query.endAtExclusive, ...dateKeys],
    );

    const byDate = new Map<string, RoasDayRow>();
    for (const raw of rows) {
      const r = mapDailyRollupRow(raw);
      if (
        query.campaignIds &&
        query.campaignIds.length > 0 &&
        r.dimensionKey === "campaign" &&
        !query.campaignIds.includes(r.dimensionValue)
      ) {
        continue;
      }
      const m = parseRollupMetrics(r.metricsJson);
      const entry = byDate.get(r.dateKey) ?? {
        date: r.dateKey,
        amountMinor: 0,
        currency: r.siteCurrency,
        clicks: 0,
        impressions: 0,
      };
      entry.amountMinor += m.adSpendMinor;
      entry.clicks += m.clicks;
      entry.impressions += m.impressions;
      byDate.set(r.dateKey, entry);
    }

    const spend = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    return {
      spend,
      status: spend.length > 0 ? "ok" : "empty",
    };
  }

  async createImportRun(input: CreateImportRunInput): Promise<ImportRunRecord> {
    const id = newId();
    const now = Date.now();
    await this.dialect.execute(
      `INSERT INTO import_runs (
         id, website_id, source, status, start_at, end_at_exclusive, timezone,
         manifest_json, cursor_json, checksum_sha256, stats_json, started_at,
         completed_at, error
       ) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      [
        id,
        input.websiteId,
        input.source,
        input.startAt,
        input.endAtExclusive,
        input.timezone,
        input.manifestJson,
        input.cursorJson,
        input.checksumSha256,
        input.statsJson,
        now,
      ],
    );
    const created = await this.dialect.queryOne("SELECT * FROM import_runs WHERE id = ?", [id]);
    return mapImportRunRow(created!);
  }

  async updateImportRun(
    importRunId: string,
    patch: UpdateImportRunPatch,
  ): Promise<ImportRunRecord> {
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne("SELECT * FROM import_runs WHERE id = ?", [importRunId]);
      if (!existing) {
        throw createHttpError("Import run not found.", 404, "not_found");
      }
      await tx.execute(
        `UPDATE import_runs
         SET status = COALESCE(?, status),
             cursor_json = COALESCE(?, cursor_json),
             stats_json = COALESCE(?, stats_json),
             completed_at = COALESCE(?, completed_at),
             error = ?
         WHERE id = ?`,
        [
          patch.status ?? null,
          patch.cursorJson ?? null,
          patch.statsJson ?? null,
          patch.completedAt ?? null,
          patch.error !== undefined ? patch.error : asNullableStr(existing.error),
          importRunId,
        ],
      );
      const updated = await tx.queryOne("SELECT * FROM import_runs WHERE id = ?", [importRunId]);
      return mapImportRunRow(updated!);
    });
  }

  async listImportRuns(websiteId: string): Promise<ImportRunRecord[]> {
    const rows = await this.dialect.queryAll(
      "SELECT * FROM import_runs WHERE website_id = ? ORDER BY started_at DESC",
      [websiteId],
    );
    return rows.map(mapImportRunRow);
  }
}

export class SqlAuthUserStore implements AuthUserStore {
  constructor(private readonly dialect: SqlDialect) {}

  async countAuthUsers(): Promise<number> {
    const row = await this.dialect.queryOne("SELECT COUNT(*) AS cnt FROM auth_users", []);
    return asNum(row?.cnt, 0);
  }

  async createInitialAuthUser(input: UpsertAuthUserInput): Promise<AuthUserRecord> {
    const email = input.email.trim().toLowerCase();
    const now = Date.now();
    return this.dialect.withTransaction(async (tx) => {
      if (this.dialect.flavor === "postgres") {
        await tx.execute("LOCK TABLE auth_users IN EXCLUSIVE MODE", []);
      }
      const countRow = await tx.queryOne("SELECT COUNT(*) AS cnt FROM auth_users", []);
      if (asNum(countRow?.cnt, 0) > 0) {
        throw createHttpError(
          "Initial owner setup is already completed.",
          403,
          "initial_owner_already_exists",
        );
      }
      const id = newId();
      await tx.execute(
        `INSERT INTO auth_users (id, email, name, image_url, password_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, email, input.name ?? null, input.imageUrl ?? null, input.passwordHash, now, now],
      );
      const inserted = await tx.queryOne("SELECT * FROM auth_users WHERE id = ?", [id]);
      return mapAuthUserRow(inserted!);
    });
  }

  async upsertAuthUser(input: UpsertAuthUserInput): Promise<AuthUserRecord> {
    const email = input.email.trim().toLowerCase();
    const now = Date.now();
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne("SELECT * FROM auth_users WHERE email = ?", [email]);
      if (existing) {
        await tx.execute(
          `UPDATE auth_users
           SET name = COALESCE(?, name),
               image_url = COALESCE(?, image_url),
               password_hash = ?,
               updated_at = ?
           WHERE id = ?`,
          [
            input.name ?? null,
            input.imageUrl ?? null,
            input.passwordHash,
            now,
            existing.id,
          ],
        );
        const updated = await tx.queryOne("SELECT * FROM auth_users WHERE id = ?", [existing.id]);
        return mapAuthUserRow(updated!);
      }

      const id = newId();
      await tx.execute(
        `INSERT INTO auth_users (id, email, name, image_url, password_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, email, input.name ?? null, input.imageUrl ?? null, input.passwordHash, now, now],
      );
      const inserted = await tx.queryOne("SELECT * FROM auth_users WHERE id = ?", [id]);
      return mapAuthUserRow(inserted!);
    });
  }

  async getAuthUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const row = await this.dialect.queryOne("SELECT * FROM auth_users WHERE email = ?", [
      email.trim().toLowerCase(),
    ]);
    return row ? mapAuthUserRow(row) : null;
  }

  async getAuthUserById(userId: string): Promise<AuthUserRecord | null> {
    const row = await this.dialect.queryOne("SELECT * FROM auth_users WHERE id = ?", [userId]);
    return row ? mapAuthUserRow(row) : null;
  }

  async updateAuthUser(
    userId: string,
    patch: { name?: string | null; imageUrl?: string | null; passwordHash?: string },
  ): Promise<AuthUserRecord | null> {
    return this.dialect.withTransaction(async (tx) => {
      const existing = await tx.queryOne("SELECT * FROM auth_users WHERE id = ?", [userId]);
      if (!existing) return null;
      const now = Date.now();
      await tx.execute(
        `UPDATE auth_users
         SET name = ?,
             image_url = ?,
             password_hash = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          patch.name !== undefined ? patch.name : asNullableStr(existing.name),
          patch.imageUrl !== undefined ? patch.imageUrl : asNullableStr(existing.image_url),
          patch.passwordHash !== undefined ? patch.passwordHash : asStr(existing.password_hash),
          now,
          userId,
        ],
      );
      const updated = await tx.queryOne("SELECT * FROM auth_users WHERE id = ?", [userId]);
      return updated ? mapAuthUserRow(updated) : null;
    });
  }
}

export function createSqlAnalyticsStore(dialect: SqlDialect): {
  store: SqlAnalyticsStore;
  authUsers: SqlAuthUserStore;
} {
  return {
    store: new SqlAnalyticsStore(dialect),
    authUsers: new SqlAuthUserStore(dialect),
  };
}
