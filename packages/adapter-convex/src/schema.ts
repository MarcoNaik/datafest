import { defineTable, type TableDefinition } from "convex/server";
import { v } from "convex/values";

export type DefineDataFestTablesOptions = {
  tablePrefix?: string;
  includeAuthUsers?: boolean;
  hostUserTable?: string;
};

export type ConvexTableNames = {
  authSessions: string;
  websites: string;
  websiteMembers: string;
  apiTokens: string;
  visitors: string;
  visitorSessions: string;
  events: string;
  eventContexts: string;
  checkouts: string;
  funnels: string;
  notes: string;
  alerts: string;
  deliveries: string;
  integrationConnections: string;
  importRuns: string;
  dailyRollups: string;
  authUsers?: string;
};

function prefixConvexTableName(prefix: string, baseCamel: string): string {
  if (!prefix) return baseCamel;
  const cleaned = prefix.replace(/[_-]+$/g, "");
  if (!cleaned) return baseCamel;
  const parts = cleaned.split(/[_-]+/).filter(Boolean);
  const camelPrefix = parts
    .map((part, idx) =>
      idx === 0
        ? part.charAt(0).toLowerCase() + part.slice(1)
        : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join("");
  return `${camelPrefix}${baseCamel.charAt(0).toUpperCase()}${baseCamel.slice(1)}`;
}

export function resolveConvexTableNames(
  options?: Pick<DefineDataFestTablesOptions, "tablePrefix" | "includeAuthUsers">,
): ConvexTableNames {
  const prefix = options?.tablePrefix ?? "df_";
  return {
    authSessions: prefixConvexTableName(prefix, "authSessions"),
    websites: prefixConvexTableName(prefix, "websites"),
    websiteMembers: prefixConvexTableName(prefix, "websiteMembers"),
    apiTokens: prefixConvexTableName(prefix, "apiTokens"),
    visitors: prefixConvexTableName(prefix, "visitors"),
    visitorSessions: prefixConvexTableName(prefix, "visitorSessions"),
    events: prefixConvexTableName(prefix, "events"),
    eventContexts: prefixConvexTableName(prefix, "eventContexts"),
    checkouts: prefixConvexTableName(prefix, "checkouts"),
    funnels: prefixConvexTableName(prefix, "funnels"),
    notes: prefixConvexTableName(prefix, "notes"),
    alerts: prefixConvexTableName(prefix, "alerts"),
    deliveries: prefixConvexTableName(prefix, "deliveries"),
    integrationConnections: prefixConvexTableName(prefix, "integrationConnections"),
    importRuns: prefixConvexTableName(prefix, "importRuns"),
    dailyRollups: prefixConvexTableName(prefix, "dailyRollups"),
    ...(options?.includeAuthUsers
      ? { authUsers: prefixConvexTableName(prefix, "authUsers") }
      : {}),
  };
}

const optStr = v.optional(v.union(v.string(), v.null()));
const optNum = v.optional(v.union(v.number(), v.null()));
const optBool = v.optional(v.union(v.boolean(), v.null()));

export function defineDataFestTables(
  options?: DefineDataFestTablesOptions,
): Record<string, TableDefinition<any, any, any, any>> {
  const names = resolveConvexTableNames(options);
  const tables: Record<string, TableDefinition<any, any, any, any>> = {};

  tables[names.authSessions] = defineTable({
    userId: optStr,
    kind: v.string(),
    tokenHash: v.string(),
    clientId: optStr,
    clientName: optStr,
    clientSecretHash: optStr,
    consentId: optStr,
    tokenFamilyId: optStr,
    consumedAt: optNum,
    codeChallenge: optStr,
    redirectUri: optStr,
    redirectUrisJson: optStr,
    resourceUri: optStr,
    scopesJson: optStr,
    websiteIdsJson: optStr,
    refreshTokenHash: optStr,
    consentExpiresAt: optNum,
    clientRegistrationExpiresAt: optNum,
    idempotencyKey: optStr,
    argsHash: optStr,
    cachedResultJson: optStr,
    rateCount: optNum,
    windowStartMs: optNum,
    revokedAt: optNum,
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_token_hash", ["tokenHash"])
    .index("by_user_kind", ["userId", "kind"])
    .index("by_client_kind", ["clientId", "kind"])
    .index("by_consent_kind", ["consentId", "kind"])
    .index("by_token_family_kind", ["tokenFamilyId", "kind"])
    .index("by_user_client_consent_idem", ["userId", "clientId", "consentId", "idempotencyKey"])
    .index("by_expires", ["expiresAt"]);

  tables[names.websites] = defineTable({
    websiteId: v.string(),
    ownerUserId: v.string(),
    domain: v.string(),
    name: optStr,
    logoUrl: optStr,
    trackingId: v.string(),
    timezone: v.string(),
    currency: v.string(),
    kpi: optStr,
    kpiColorScheme: v.string(),
    revenueMetric: v.string(),
    includeRenewalRevenue: v.boolean(),
    isPublicDashboardEnabled: v.boolean(),
    publicShareSlug: optStr,
    publicPasswordHash: optStr,
    publicShareTokenHash: optStr,
    isPublicDataEnabled: v.boolean(),
    isCookieless: v.boolean(),
    isAttackModeEnabled: v.boolean(),
    allowedHostnamesJson: v.string(),
    isAllHostnamesAllowed: v.boolean(),
    exclusionsJson: v.string(),
    botSettingsJson: v.string(),
    botTokenDigest: optStr,
    botDisplayToken: optStr,
    botTokenCreatedAt: optNum,
    botTokenRevision: v.number(),
    showBotTraffic: v.boolean(),
    reportConfigJson: v.string(),
    goalDefinitionsJson: v.string(),
    mentionKeywordsJson: v.string(),
    integrationPreferencesJson: v.string(),
    deliveryCountersJson: v.string(),
    rollupCompactedBeforeAt: optNum,
    preferencesJson: v.string(),
    preferencesRevision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_website_id", ["websiteId"])
    .index("by_tracking_id", ["trackingId"])
    .index("by_owner_domain", ["ownerUserId", "domain"])
    .index("by_public_slug", ["publicShareSlug"])
    .index("by_domain", ["domain"]);

  tables[names.websiteMembers] = defineTable({
    websiteId: v.string(),
    userId: optStr,
    email: v.string(),
    memberName: optStr,
    memberImageUrl: optStr,
    role: v.string(),
    status: v.string(),
    invitedByUserId: v.string(),
    invitationTokenHash: optStr,
    invitationExpiresAt: optNum,
    joinedAt: optNum,
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_site_email", ["websiteId", "email"])
    .index("by_site_user", ["websiteId", "userId", "status"])
    .index("by_user_status", ["userId", "status"])
    .index("by_invitation_token", ["invitationTokenHash"]);

  tables[names.apiTokens] = defineTable({
    ownerUserId: v.string(),
    createdByUserId: v.string(),
    oauthConsentId: optStr,
    scope: v.string(),
    websiteId: optStr,
    websiteIdsJson: v.string(),
    permissionsJson: v.string(),
    name: optStr,
    keyPrefix: v.string(),
    displayKey: v.string(),
    digest: v.string(),
    isMobile: v.boolean(),
    integrationProvider: optStr,
    active: v.boolean(),
    rateMinute: v.number(),
    rateCount: v.number(),
    usageCount: v.number(),
    lastUsedAt: optNum,
    createdAt: v.number(),
    updatedAt: v.number(),
    revokedAt: optNum,
  })
    .index("by_digest", ["digest"])
    .index("by_owner_scope", ["ownerUserId", "scope", "active"])
    .index("by_site_scope", ["websiteId", "scope", "active"])
    .index("by_oauth_consent", ["oauthConsentId", "active"]);

  tables[names.visitors] = defineTable({
    websiteId: v.string(),
    visitorId: v.string(),
    profileId: optStr,
    externalUserId: optStr,
    identifiedAt: optNum,
    traitEmail: optStr,
    traitName: optStr,
    traitImage: optStr,
    traitsJson: optStr,
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    visitCount: v.number(),
    lastCountry: optStr,
    lastRegion: optStr,
    lastCity: optStr,
    lastDevice: optStr,
    lastBrowser: optStr,
    lastOs: optStr,
    lastReferrer: optStr,
    lastChannel: optStr,
    lastHostname: optStr,
    lastPath: optStr,
    adClickIdsJson: optStr,
    richContextJson: optStr,
    importRunId: optStr,
    updatedAt: v.number(),
  })
    .index("by_site_visitor", ["websiteId", "visitorId"])
    .index("by_site_external_user", ["websiteId", "externalUserId"])
    .index("by_site_last_seen", ["websiteId", "lastSeenAt"])
    .index("by_site_import_run", ["websiteId", "importRunId"]);

  tables[names.visitorSessions] = defineTable({
    websiteId: v.string(),
    sessionId: v.string(),
    visitorId: v.string(),
    visitOrdinal: v.number(),
    startedAt: v.number(),
    lastSeenAt: v.number(),
    durationMs: v.number(),
    pageviews: v.number(),
    bounced: v.boolean(),
    entryContext: v.string(),
    hostname: v.string(),
    entryPath: v.string(),
    exitPath: optStr,
    referrer: optStr,
    channel: v.string(),
    attributionJson: v.string(),
    adClickIdsJson: optStr,
    richContextJson: optStr,
    dimensionsJson: v.string(),
    goalsCount: v.number(),
    importRunId: optStr,
  })
    .index("by_site_session", ["websiteId", "sessionId"])
    .index("by_site_visitor_start", ["websiteId", "visitorId", "startedAt"])
    .index("by_site_started", ["websiteId", "startedAt"])
    .index("by_site_import_run", ["websiteId", "importRunId"]);

  tables[names.events] = defineTable({
    websiteId: v.string(),
    eventKey: v.string(),
    kind: v.string(),
    name: optStr,
    occurredAt: v.number(),
    receivedAt: v.number(),
    visitorId: optStr,
    sessionId: optStr,
    requestedSessionId: optStr,
    visitOrdinal: optNum,
    entryPath: optStr,
    externalUserId: optStr,
    hostname: optStr,
    path: optStr,
    referrer: optStr,
    channel: optStr,
    attributionJson: optStr,
    adClickIdsJson: optStr,
    richContextJson: optStr,
    metadataJson: optStr,
    dimensionsJson: optStr,
    entryContext: optStr,
    contextReceivedAt: optNum,
    eligibilityReceivedAt: optNum,
    source: v.string(),
    paymentProvider: optStr,
    paymentId: optStr,
    refundId: optStr,
    checkoutId: optStr,
    amountMinor: optNum,
    currency: optStr,
    siteAmountMinor: optNum,
    siteCurrency: optStr,
    fxRateMicros: optNum,
    fxAt: optNum,
    isRenewal: v.boolean(),
    isFreeTrial: v.boolean(),
    conversionEligible: v.boolean(),
    incompleteReason: optStr,
    deletedAt: v.union(v.number(), v.null()),
    importRunId: optStr,
  })
    .index("by_site_key", ["websiteId", "eventKey"])
    .index("by_site_occurred", ["websiteId", "occurredAt"])
    .index("by_site_kind_occurred", ["websiteId", "kind", "occurredAt"])
    .index("by_site_kind_name_occurred", ["websiteId", "kind", "name", "occurredAt"])
    .index("by_site_visitor_occurred", ["websiteId", "visitorId", "occurredAt"])
    .index("by_site_session_occurred", ["websiteId", "sessionId", "occurredAt"])
    .index("by_site_payment", ["websiteId", "paymentId"])
    .index("by_site_user_occurred", ["websiteId", "externalUserId", "occurredAt"])
    .index("by_site_received", ["websiteId", "receivedAt"])
    .index("by_site_import_run", ["websiteId", "importRunId"])
    .index("by_site_visitor_kind", ["websiteId", "visitorId", "kind"])
    .index("by_site_entry_req_session", ["websiteId", "entryContext", "requestedSessionId"])
    .index("by_site_entry_session", ["websiteId", "entryContext", "sessionId"]);

  tables[names.eventContexts] = defineTable({
    websiteId: v.string(),
    eventKey: v.string(),
    visitorId: optStr,
    sessionId: optStr,
    requestedSessionId: optStr,
    visitOrdinal: optNum,
    entryPath: optStr,
    externalUserId: optStr,
    hostname: optStr,
    path: optStr,
    referrer: optStr,
    channel: optStr,
    attributionJson: optStr,
    dimensionsJson: optStr,
    entryContext: optStr,
    conversionEligible: optBool,
    sequence: v.number(),
    sourceKind: v.string(),
    contextReceivedAt: v.number(),
    appliedAt: optNum,
    createdAt: v.number(),
  })
    .index("by_site_event_seq", ["websiteId", "eventKey", "sequence"])
    .index("by_site_event_received", ["websiteId", "eventKey", "contextReceivedAt"])
    .index("by_site_visitor_received", ["websiteId", "visitorId", "contextReceivedAt"])
    .index("by_site_session_received", ["websiteId", "sessionId", "contextReceivedAt"]);

  tables[names.checkouts] = defineTable({
    websiteId: v.string(),
    checkoutId: v.string(),
    externalCheckoutRef: optStr,
    externalUserId: optStr,
    visitorId: optStr,
    sessionId: optStr,
    entryContext: optStr,
    hostname: optStr,
    path: optStr,
    referrer: optStr,
    channel: optStr,
    attributionJson: optStr,
    dimensionsJson: optStr,
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_site_checkout", ["websiteId", "checkoutId"])
    .index("by_site_ext_ref", ["websiteId", "externalCheckoutRef"]);

  tables[names.funnels] = defineTable({
    websiteId: v.string(),
    funnelId: v.string(),
    name: v.string(),
    slug: v.string(),
    stepsJson: v.string(),
    sortOrder: v.number(),
    active: v.boolean(),
    archivedAt: v.union(v.number(), v.null()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_site_funnel", ["websiteId", "funnelId"])
    .index("by_site_active_order", ["websiteId", "active", "sortOrder"]);

  tables[names.notes] = defineTable({
    websiteId: v.string(),
    authorUserId: v.string(),
    authorName: optStr,
    source: v.string(),
    externalId: optStr,
    externalUrl: optStr,
    timestamp: v.number(),
    text: v.string(),
    idempotencyKey: optStr,
    initialText: optStr,
    initialTimestamp: optNum,
    metadataJson: optStr,
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_site_timestamp", ["websiteId", "timestamp"])
    .index("by_site_author_idem", ["websiteId", "authorUserId", "idempotencyKey"])
    .index("by_site_source_ext", ["websiteId", "source", "externalId"]);

  tables[names.alerts] = defineTable({
    websiteId: v.string(),
    alertId: v.string(),
    name: v.string(),
    trigger: v.string(),
    goalNamesJson: optStr,
    thresholdJson: optStr,
    filtersJson: optStr,
    destinationType: v.string(),
    recipientsJson: optStr,
    webhookUrl: optStr,
    webhookSecretEncrypted: optStr,
    subject: optStr,
    message: v.string(),
    enabled: v.boolean(),
    archivedAt: v.union(v.number(), v.null()),
    definitionRevision: v.number(),
    triggerCount: v.number(),
    deliveryCount: v.number(),
    sentCount: v.number(),
    failedCount: v.number(),
    monthlyCount: v.number(),
    monthlyCountResetAt: v.number(),
    dailyCount: v.number(),
    dailyCountResetAt: v.number(),
    enabledAt: optNum,
    lastTriggeredAt: optNum,
    lastError: optStr,
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_site_alert", ["websiteId", "alertId"])
    .index("by_site_enabled", ["websiteId", "enabled"])
    .index("by_site_archived", ["websiteId", "archivedAt"]);

  tables[names.deliveries] = defineTable({
    websiteId: v.string(),
    dedupKey: v.string(),
    kind: v.string(),
    alertId: optStr,
    alertName: optStr,
    eventKey: optStr,
    goalName: optStr,
    visitorId: optStr,
    periodKey: optStr,
    recipient: v.string(),
    subject: v.string(),
    body: v.string(),
    status: v.string(),
    providerMessageId: optStr,
    error: optStr,
    triggeredAt: v.number(),
    completedAt: optNum,
  })
    .index("by_site_dedup", ["websiteId", "dedupKey"])
    .index("by_site_alert_triggered", ["websiteId", "alertId", "triggeredAt"])
    .index("by_site_alert_status", ["websiteId", "alertId", "status", "triggeredAt"])
    .index("by_site_kind_triggered", ["websiteId", "kind", "triggeredAt"])
    .index("by_site_kind_status", ["websiteId", "kind", "status", "triggeredAt"])
    .index("by_site_kind_period", ["websiteId", "kind", "periodKey"])
    .index("by_site_triggered", ["websiteId", "triggeredAt"])
    .index("by_site_status", ["websiteId", "status", "triggeredAt"]);

  tables[names.integrationConnections] = defineTable({
    websiteId: v.string(),
    provider: v.string(),
    category: v.string(),
    connected: v.boolean(),
    credentialsEncryptedJson: v.string(),
    webhookSecretEncrypted: optStr,
    configJson: optStr,
    currency: optStr,
    keyExpiresAt: optNum,
    lastSyncedAt: optNum,
    lastSyncCursor: optStr,
    lastSyncStatus: optStr,
    lastSyncError: optStr,
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_site_provider", ["websiteId", "provider"]);

  tables[names.importRuns] = defineTable({
    websiteId: v.string(),
    source: v.string(),
    status: v.string(),
    startAt: v.number(),
    endAtExclusive: v.number(),
    timezone: v.string(),
    manifestJson: v.string(),
    cursorJson: v.string(),
    checksumSha256: v.string(),
    statsJson: v.string(),
    startedAt: v.number(),
    completedAt: optNum,
    error: optStr,
  })
    .index("by_site_status", ["websiteId", "status", "startedAt"])
    .index("by_site_started", ["websiteId", "startedAt"]);

  tables[names.dailyRollups] = defineTable({
    websiteId: v.string(),
    kind: v.string(),
    dateKey: v.string(),
    startDateKey: optStr,
    endDateKey: optStr,
    startAt: v.number(),
    endAtExclusive: v.number(),
    timezone: v.string(),
    siteCurrency: v.string(),
    archiveCurrency: optStr,
    archiveMetricsJson: optStr,
    dimensionKey: v.string(),
    dimensionValue: v.string(),
    shardIndex: v.number(),
    chunkIndex: v.number(),
    metricsJson: v.string(),
    blobBytes: v.optional(v.union(v.bytes(), v.null())),
    importRunId: optStr,
    updatedAt: v.number(),
  })
    .index("by_site_rollup_key", [
      "websiteId",
      "kind",
      "startAt",
      "endAtExclusive",
      "dimensionKey",
      "dimensionValue",
      "shardIndex",
      "chunkIndex",
    ])
    .index("by_site_kind_date", ["websiteId", "kind", "dateKey"])
    .index("by_site_import_run", ["websiteId", "importRunId"])
    .index("by_site_kind_end", ["websiteId", "kind", "endAtExclusive"]);

  if (names.authUsers) {
    tables[names.authUsers] = defineTable({
      email: v.string(),
      name: optStr,
      imageUrl: optStr,
      passwordHash: v.string(),
      createdAt: v.number(),
      updatedAt: v.number(),
    }).index("by_email", ["email"]);
  }

  return tables;
}
