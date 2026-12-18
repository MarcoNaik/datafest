export type KpiColorScheme = "Ocean" | "Lagoon" | "Lavender" | "Sunset";

export type Metric =
  | "goal"
  | "visitors"
  | "revenue"
  | "conversion"
  | "rpv"
  | "roas"
  | "bounce"
  | "duration"
  | "online"
  | "sessions"
  | "pageviews"
  | "payments"
  | "customers";

export type Period =
  | "Now"
  | "Today"
  | "Yesterday"
  | "Last 7 days"
  | "Last 30 days"
  | "Last 24 hours"
  | "Last 3 months"
  | "Last 6 months"
  | "Last 12 months"
  | "Week to date"
  | "Month to date"
  | "Year to date"
  | "All time"
  | "Custom";

export type RevenueMetric = "net" | "gross";
export type WebsiteRole = "owner" | "member" | "viewer";
export type MemberStatus = "active" | "pending";
export type TokenScope = "account" | "website" | "management" | "notes" | "bot";

export type AuthSessionKind =
  | "web"
  | "oauth_client"
  | "oauth_consent"
  | "oauth_code"
  | "oauth_token"
  | "oauth_refresh"
  | "oauth_write_idempotency"
  | "rate_limit";

export type EventKind =
  | "pageview"
  | "heartbeat"
  | "exit"
  | "outbound"
  | "goal"
  | "capture"
  | "refund"
  | "crawler"
  | "identify";

export type EventSource =
  | "browser"
  | "sdk"
  | "server"
  | "public_api"
  | "payment_webhook"
  | "crawler"
  | "import";

export type EventContextSourceKind =
  | "birth_snapshot"
  | "browser_backfill"
  | "checkout_freeze"
  | "server_goal"
  | "payment_reconcile";

export type EntryContextKind = "complete" | "limited";
export type NoteSource = "manual" | "github" | "x" | "reddit";
export type AlertTrigger = "capture" | "goal" | "threshold";
export type AlertDestinationType = "email" | "webhook";
export type DeliveryKind = "alert" | "weekly_report" | "spike_report";
export type DeliveryStatus =
  | "pending"
  | "sending"
  | "sent"
  | "failed"
  | "skipped"
  | "uncertain";

export type PaymentProviderId =
  | "stripe"
  | "lemonsqueezy"
  | "polar"
  | "paddle"
  | "square"
  | "shopify"
  | "woocommerce"
  | "generic";

export type ExternalSourceProviderId = "gsc" | "meta_ads" | "github" | "x" | "reddit";
export type IntegrationProviderId = PaymentProviderId | ExternalSourceProviderId;
export type IntegrationCategory = "payment" | "source";
export type ImportSource = "json" | "plausible_zip" | "csv";
export type ImportStatus = "pending" | "running" | "complete" | "incomplete" | "failed";

export type DailyRollupKind =
  | "site_day"
  | "archive_period"
  | "archive_breakdown"
  | "archive_funnel"
  | "roas_day"
  | "search_day"
  | "crawler_day"
  | "audience_hashes"
  | "dirty_day";

export type AnalyticsInterval = "minute" | "hour" | "day" | "week" | "month";
export type ReportInterval = "hour" | "day" | "week" | "month";

export type ExclusionKind = "paths" | "ips" | "countries" | "hostnames";
export type ExclusionsConfig = Record<ExclusionKind, string[]>;

export type BotSettingsConfig = {
  trackBots?: boolean;
  trackAiAnswers?: boolean;
  trackSearchIndex?: boolean;
  trackTraining?: boolean;
  trackOtherCrawlers?: boolean;
  excludedCrawlerIds?: string[];
};

export type ReportConfig = {
  weeklyEnabled: boolean;
  weeklyRecipients: string[];
  spikeEnabled: boolean;
  spikeThreshold: number;
  spikeRecipients: string[];
};

export type GoalDefinitionEntry = {
  displayName?: string;
  color?: string;
  description?: string;
  hidden?: boolean;
  sortOrder?: number;
};

export type GoalDefinitionPatch = GoalDefinitionEntry & {
  eventName: string;
};

export type IntegrationPreferences = {
  gscProperty?: string;
  metaAdAccountId?: string;
  githubRepository?: string;
  githubEnvironment?: string;
  showGithubAnnotations?: boolean;
  showSocialMentions?: boolean;
  showAdSpendOverlay?: boolean;
};

export type DeliveryKindCounter = {
  sent: number;
  failed: number;
  total: number;
};

export type DeliveryCounters = {
  alert: DeliveryKindCounter;
  weekly_report: DeliveryKindCounter;
  spike_report: DeliveryKindCounter;
};

export type OperatorPreferences = {
  palette?: KpiColorScheme;
  theme?: "dark" | "light" | "system";
  primary?: Metric | null;
  primaryGoal?: string | null;
  pinnedPeriods?: Period[];
  segments?: string[];
};

export type OperatorPreferencesPatch = Partial<OperatorPreferences>;

export type AttributionContext = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  via?: string;
  ref?: string;
  source?: string;
};

export type AdClickIds = {
  gclid?: string;
  fbclid?: string;
  msclkid?: string;
  ttclid?: string;
  li_fat_id?: string;
  wbraid?: string;
  gbraid?: string;
  twclid?: string;
};

export type Viewport = {
  width: number;
  height: number;
};

export type ClientContext = {
  version: 1;
  viewport: Viewport;
};

export type RequestTechnology = {
  version: 1;
  browserVersion?: string;
  osVersion?: string;
  deviceVendor?: string;
  deviceModel?: string;
};

export type RichContext = {
  version?: 1;
  browserVersion?: string;
  osVersion?: string;
  deviceVendor?: string;
  deviceModel?: string;
  viewport?: Viewport;
};

export type EventDimensions = {
  country?: string;
  region?: string;
  city?: string;
  browser?: string;
  os?: string;
  device?: string;
  entryPage?: string;
};

export type ThresholdCondition = {
  metric: "visitors" | "pageviews" | "revenue" | "payments" | "goals";
  operator: "gt" | "gte" | "lt" | "lte";
  value: number;
  windowMinutes: number;
};

export type DailyRollupMetrics = {
  visitors: number;
  newVisitors: number;
  returningVisitors: number;
  customers?: number;
  sessions: number;
  pageviews: number;
  events?: number;
  bounces: number;
  durationMsSum: number;
  payments: number;
  renewalPayments: number;
  grossMinor: number;
  refundsMinor: number;
  renewalMinor: number;
  renewalRefundsMinor: number;
  adSpendMinor: number;
  clicks: number;
  impressions: number;
  crawlerCount: number;
};

export type ImportRunStats = {
  pages: number;
  rows: number;
  events: number;
  visitors: number;
  duplicates: number;
};

export type AuthUserRecord = {
  id: string;
  email: string;
  name: string | null;
  imageUrl?: string | null;
  passwordHash: string;
  createdAt: number;
  updatedAt: number;
};

export type AuthSessionRecord = {
  id: string;
  userId?: string | null;
  kind: AuthSessionKind;
  tokenHash: string;
  clientId?: string | null;
  clientName?: string | null;
  clientSecretHash?: string | null;
  consentId?: string | null;
  tokenFamilyId?: string | null;
  consumedAt?: number | null;
  codeChallenge?: string | null;
  redirectUri?: string | null;
  redirectUrisJson?: string | null;
  resourceUri?: string | null;
  scopesJson?: string | null;
  websiteIdsJson?: string | null;
  refreshTokenHash?: string | null;
  consentExpiresAt?: number | null;
  clientRegistrationExpiresAt?: number | null;
  idempotencyKey?: string | null;
  argsHash?: string | null;
  cachedResultJson?: string | null;
  rateCount?: number | null;
  windowStartMs?: number | null;
  revokedAt?: number | null;
  expiresAt: number;
  createdAt: number;
};

export type WebsiteRecord = {
  id: string;
  websiteId: string;
  ownerUserId: string;
  domain: string;
  name?: string | null;
  logoUrl?: string | null;
  trackingId: string;
  timezone: string;
  currency: string;
  kpi?: Metric | null;
  kpiColorScheme: KpiColorScheme;
  revenueMetric: RevenueMetric;
  includeRenewalRevenue: boolean;
  isPublicDashboardEnabled: boolean;
  publicShareSlug?: string | null;
  publicPasswordHash?: string | null;
  publicShareTokenHash?: string | null;
  isPublicDataEnabled: boolean;
  isCookieless: boolean;
  isAttackModeEnabled: boolean;
  allowedHostnamesJson: string;
  isAllHostnamesAllowed: boolean;
  exclusionsJson: string;
  botSettingsJson: string;
  botTokenDigest?: string | null;
  botDisplayToken?: string | null;
  botTokenCreatedAt?: number | null;
  botTokenRevision: number;
  showBotTraffic: boolean;
  reportConfigJson: string;
  goalDefinitionsJson: string;
  mentionKeywordsJson: string;
  integrationPreferencesJson: string;
  deliveryCountersJson: string;
  rollupCompactedBeforeAt?: number | null;
  preferencesJson: string;
  preferencesRevision: number;
  createdAt: number;
  updatedAt: number;
};

export type WebsiteWithRole = WebsiteRecord & {
  role: WebsiteRole;
};

export type WebsiteMemberRecord = {
  id: string;
  websiteId: string;
  userId?: string | null;
  email: string;
  memberName?: string | null;
  memberImageUrl?: string | null;
  role: WebsiteRole;
  status: MemberStatus;
  invitedByUserId: string;
  invitationTokenHash?: string | null;
  invitationExpiresAt?: number | null;
  joinedAt?: number | null;
  createdAt: number;
  updatedAt: number;
};

export type ApiTokenRecord = {
  id: string;
  ownerUserId: string;
  createdByUserId: string;
  oauthConsentId?: string | null;
  scope: TokenScope;
  websiteId?: string | null;
  websiteIdsJson: string;
  permissionsJson: string;
  name?: string | null;
  keyPrefix: string;
  displayKey: string;
  digest: string;
  isMobile: boolean;
  integrationProvider?: string | null;
  active: boolean;
  rateMinute: number;
  rateCount: number;
  usageCount: number;
  lastUsedAt?: number | null;
  createdAt: number;
  updatedAt: number;
  revokedAt?: number | null;
};

export type VisitorRecord = {
  id: string;
  websiteId: string;
  visitorId: string;
  profileId?: string | null;
  externalUserId?: string | null;
  identifiedAt?: number | null;
  traitEmail?: string | null;
  traitName?: string | null;
  traitImage?: string | null;
  traitsJson?: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  visitCount: number;
  lastCountry?: string | null;
  lastRegion?: string | null;
  lastCity?: string | null;
  lastDevice?: string | null;
  lastBrowser?: string | null;
  lastOs?: string | null;
  lastReferrer?: string | null;
  lastChannel?: string | null;
  lastHostname?: string | null;
  lastPath?: string | null;
  adClickIdsJson?: string | null;
  richContextJson?: string | null;
  importRunId?: string | null;
  updatedAt: number;
};

export type VisitorSessionRecord = {
  id: string;
  websiteId: string;
  sessionId: string;
  visitorId: string;
  visitOrdinal: number;
  startedAt: number;
  lastSeenAt: number;
  durationMs: number;
  pageviews: number;
  bounced: boolean;
  entryContext: EntryContextKind;
  hostname: string;
  entryPath: string;
  exitPath?: string | null;
  referrer?: string | null;
  channel: string;
  attributionJson: string;
  adClickIdsJson?: string | null;
  richContextJson?: string | null;
  dimensionsJson: string;
  goalsCount: number;
  importRunId?: string | null;
};

export type EventRecord = {
  id: string;
  websiteId: string;
  eventKey: string;
  kind: EventKind;
  name?: string | null;
  occurredAt: number;
  receivedAt: number;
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
  adClickIdsJson?: string | null;
  richContextJson?: string | null;
  metadataJson?: string | null;
  dimensionsJson?: string | null;
  entryContext?: EntryContextKind | null;
  contextReceivedAt?: number | null;
  eligibilityReceivedAt?: number | null;
  source: EventSource;
  paymentProvider?: PaymentProviderId | null;
  paymentId?: string | null;
  refundId?: string | null;
  checkoutId?: string | null;
  amountMinor?: number | null;
  currency?: string | null;
  siteAmountMinor?: number | null;
  siteCurrency?: string | null;
  fxRateMicros?: number | null;
  fxAt?: number | null;
  isRenewal: boolean;
  isFreeTrial: boolean;
  conversionEligible: boolean;
  incompleteReason?: string | null;
  deletedAt?: number | null;
  importRunId?: string | null;
};

export type EventContextRecord = {
  id: string;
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
  entryContext?: EntryContextKind | null;
  conversionEligible?: boolean | null;
  sequence: number;
  sourceKind: EventContextSourceKind;
  contextReceivedAt: number;
  appliedAt?: number | null;
  createdAt: number;
};

export type CheckoutSnapshotRecord = {
  id: string;
  websiteId: string;
  checkoutId: string;
  externalCheckoutRef?: string | null;
  externalUserId?: string | null;
  visitorId?: string | null;
  sessionId?: string | null;
  entryContext?: EntryContextKind | null;
  hostname?: string | null;
  path?: string | null;
  referrer?: string | null;
  channel?: string | null;
  attributionJson?: string | null;
  dimensionsJson?: string | null;
  createdAt: number;
  expiresAt: number;
};

export type FunnelUrlMatchType =
  | "equals"
  | "exact"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "not_equals"
  | "not_contains"
  | "wildcard"
  | "regex";

export type FunnelStep = {
  id?: string;
  name: string;
  kind: "goal" | "pageview" | "outbound";
  value: string;
  hostname?: string;
  urlMatchType?: FunnelUrlMatchType;
  goalCompletionType?: "completed" | "not_completed";
};

export type FunnelRecord = {
  id: string;
  websiteId: string;
  funnelId: string;
  name: string;
  slug: string;
  stepsJson: string;
  sortOrder: number;
  active: boolean;
  archivedAt?: number | null;
  createdAt: number;
  updatedAt: number;
};

export type NoteRecord = {
  id: string;
  websiteId: string;
  authorUserId: string;
  authorName?: string | null;
  source: NoteSource;
  externalId?: string | null;
  externalUrl?: string | null;
  timestamp: number;
  text: string;
  idempotencyKey?: string | null;
  initialText?: string | null;
  initialTimestamp?: number | null;
  metadataJson?: string | null;
  createdAt: number;
  updatedAt: number;
};

export type AlertRecord = {
  id: string;
  websiteId: string;
  alertId: string;
  name: string;
  trigger: AlertTrigger;
  goalNamesJson?: string | null;
  thresholdJson?: string | null;
  filtersJson?: string | null;
  destinationType: AlertDestinationType;
  recipientsJson?: string | null;
  webhookUrl?: string | null;
  webhookSecretEncrypted?: string | null;
  subject?: string | null;
  message: string;
  enabled: boolean;
  archivedAt?: number | null;
  definitionRevision: number;
  triggerCount: number;
  deliveryCount: number;
  sentCount: number;
  failedCount: number;
  monthlyCount: number;
  monthlyCountResetAt: number;
  dailyCount: number;
  dailyCountResetAt: number;
  enabledAt?: number | null;
  lastTriggeredAt?: number | null;
  lastError?: string | null;
  createdAt: number;
  updatedAt: number;
};

export type DeliveryRecord = {
  id: string;
  websiteId: string;
  dedupKey: string;
  kind: DeliveryKind;
  alertId?: string | null;
  alertName?: string | null;
  eventKey?: string | null;
  goalName?: string | null;
  visitorId?: string | null;
  periodKey?: string | null;
  recipient: string;
  subject: string;
  body: string;
  status: DeliveryStatus;
  providerMessageId?: string | null;
  error?: string | null;
  triggeredAt: number;
  completedAt?: number | null;
};

export type IntegrationConnectionRecord = {
  id: string;
  websiteId: string;
  provider: IntegrationProviderId;
  category: IntegrationCategory;
  connected: boolean;
  credentialsEncryptedJson: string;
  webhookSecretEncrypted?: string | null;
  configJson?: string | null;
  currency?: string | null;
  keyExpiresAt?: number | null;
  lastSyncedAt?: number | null;
  lastSyncCursor?: string | null;
  lastSyncStatus?: string | null;
  lastSyncError?: string | null;
  createdAt: number;
  updatedAt: number;
};

export type ImportRunRecord = {
  id: string;
  websiteId: string;
  source: ImportSource;
  status: ImportStatus;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  manifestJson: string;
  cursorJson: string;
  checksumSha256: string;
  statsJson: string;
  startedAt: number;
  completedAt?: number | null;
  error?: string | null;
};

export type DailyRollupRecord = {
  id: string;
  websiteId: string;
  kind: DailyRollupKind;
  dateKey: string;
  startDateKey?: string | null;
  endDateKey?: string | null;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  siteCurrency: string;
  archiveCurrency?: string | null;
  archiveMetricsJson?: string | null;
  dimensionKey: string;
  dimensionValue: string;
  shardIndex: number;
  chunkIndex: number;
  metricsJson: string;
  blobBytes?: Uint8Array | null;
  importRunId?: string | null;
  updatedAt: number;
};

export type FxDayRateMap = Record<string, number>;

export type CurrencyDayBucket = {
  bucketKey?: string;
  dateKey: string;
  currency: string;
  grossMinor: number;
  refundsMinor: number;
  renewalMinor: number;
  renewalRefundsMinor: number;
};

export type UnmappedCurrencyDay = {
  currency: string;
  dateKey: string;
};

export type AnalyticsFilterOperator =
  | "is"
  | "is_not"
  | "contains"
  | "does_not_contain"
  | "gte"
  | "lte";

export type AnalyticsFilter = {
  key: string;
  operator: AnalyticsFilterOperator;
  value: string;
  values?: string[];
};

export type ReportSummaryTotals = {
  visitors: number;
  newVisitors: number;
  returningVisitors: number;
  unknownVisitors: number;
  customers: number;
  sessions: number;
  pageviews: number;
  events?: number;
  bounces: number;
  bounceRatePercent: number | null;
  durationMsSum: number;
  avgSessionDurationMs: number | null;
  payments: number;
  renewalPayments: number;
  grossMinor: number;
  refundsMinor: number;
  netFlowMinor: number;
  renewalMinor: number;
  renewalRefundsMinor: number;
  conversionRatePercent: number | null;
  revenuePerVisitorMinor: number | null;
  goalVisitors?: number;
  goalCompletions?: number;
  currency: string;
};

export type ReportWindowSummary = ReportSummaryTotals;

export type ReportSeriesPoint = ReportSummaryTotals & {
  startAt: number;
  endAtExclusive: number;
  dateKey: string;
};

export type BreakdownItem = {
  value: string;
  visitors: number;
  sessions: number;
  pageviews: number;
  events: number;
  payments: number;
  customers: number;
  goalVisitors?: number;
  goalCompletions?: number;
  revenueMinor: number;
  bounceRatePercent: number | null;
  avgSessionDurationMs: number | null;
  conversionRatePercent: number | null;
  hostname?: string;
  image?: string;
  metadata?: Record<string, string>;
};

export type ReportWindowQuery = {
  websiteId: string;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  currency: string;
  interval?: ReportInterval;
  filters?: AnalyticsFilter[];
  comparison?: { startAt: number; endAtExclusive: number };
  fields?: string[];
  asOf?: number;
  includeRenewalRevenue?: boolean;
  revenueMetric?: RevenueMetric;
  fxRatesByCurrencyDay?: FxDayRateMap;
};

export type ReportWindowResult = {
  summary: ReportSummaryTotals;
  series: ReportSeriesPoint[];
  breakdowns: Record<string, BreakdownItem[]>;
  comparison?: { summary: ReportSummaryTotals; series: ReportSeriesPoint[] };
  coverage: {
    complete: boolean;
    visitorDedup: "exact" | "approximate";
    visitorRange?: [number, number];
  };
  currencyBuckets?: CurrencyDayBucket[];
  unmappedCurrencyDays?: UnmappedCurrencyDay[];
  goalSeries?: Record<string, Array<{ at: number; visitors: number; completions: number }>>;
  firstObservedAt?: number | null;
};

export type FunnelWindowQuery = {
  websiteId: string;
  funnelId?: string;
  steps: FunnelStep[];
  startAt: number | null;
  endAtExclusive: number | null;
  timezone: string;
  currency: string;
  filters?: AnalyticsFilter[];
  asOf?: number;
  fxRatesByCurrencyDay?: FxDayRateMap;
};

export type FunnelStepResult = {
  id?: string;
  name: string;
  kind: FunnelStep["kind"];
  visitors: number;
  ratePercent: number | null;
  dropoff: number;
  dropoffPercent: number;
  revenueMinor: number;
  bestCountry: string | null;
  bestReferrer: string | null;
};

export type FunnelWindowResult = {
  funnelId?: string;
  steps: FunnelStepResult[];
  currencyBuckets?: CurrencyDayBucket[];
  unmappedCurrencyDays?: UnmappedCurrencyDay[];
};

export type VisitorTimelineEvent = {
  eventKey: string;
  kind: EventKind;
  name?: string;
  occurredAt: number;
  receivedAt: number;
  path?: string;
  hostname?: string;
  referrer?: string;
  channel?: string;
  amountMinor?: number;
  currency?: string;
  siteAmountMinor?: number;
  siteCurrency?: string;
  isRenewal?: boolean;
  isFreeTrial?: boolean;
  conversionEligible?: boolean;
  metadata?: Record<string, string>;
};

export type VisitorTimelineResult = {
  visitorId: string;
  events: VisitorTimelineEvent[];
  total: number;
  hasMore: boolean;
};

export type VisitorListQuery = {
  websiteId: string;
  startAt?: number;
  endAtExclusive?: number;
  timezone: string;
  currency: string;
  revenueMetric?: RevenueMetric;
  filters?: AnalyticsFilter[];
  completedGoal?: string;
  isCustomer?: boolean;
  limit: number;
  offset: number;
  asOf?: number;
  fxRatesByCurrencyDay?: FxDayRateMap;
};

export type VisitorSummaryRow = {
  visitorId: string;
  profileId?: string | null;
  externalUserId?: string | null;
  identifiedAt?: number | null;
  firstSeenAt: number;
  lastSeenAt: number;
  visitCount: number;
  pageviews: number;
  goalsCount: number;
  paymentsCount: number;
  revenueMinor: number;
  currency: string;
  country?: string | null;
  region?: string | null;
  city?: string | null;
  device?: string | null;
  browser?: string | null;
  os?: string | null;
  referrer?: string | null;
  channel?: string | null;
  hostname?: string | null;
  entryPath?: string | null;
  lastPath?: string | null;
  attribution?: AttributionContext;
  adClickIds?: AdClickIds;
  richContext?: RichContext;
  traits?: Record<string, string>;
  traitName?: string | null;
  traitImage?: string | null;
};

export type VisitorActivityHeatmapDay = {
  date: string;
  events: number;
  pageviews: number;
  goals: number;
  payments: number;
};

export type VisitorActivityHeatmap = {
  visitorId: string;
  asOf: number;
  timezone: string;
  days: VisitorActivityHeatmapDay[];
};

export type GoalPropertiesQuery = {
  websiteId: string;
  eventName: string;
  propertyName?: string | null;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  filters?: AnalyticsFilter[];
  limit: number;
  offset: number;
  asOf?: number;
};

export type GoalPropertyRow = {
  key: string;
  completions: number;
  visitors: number;
};

export type GoalPropertiesWindowResult = {
  eventName: string;
  propertyName: string | null;
  rows: GoalPropertyRow[];
  total: number;
  hasMore: boolean;
};

export type GoalPropertiesResult = GoalPropertiesWindowResult & {
  startAt: string | null;
  endAt: string | null;
  timezone: string;
};

export type CrawlerCategory = "answer_fetch" | "search_index" | "ai_crawler" | "training";
export type CrawlerVerificationStatus = "ip_verified" | "unverified" | "user_agent_only";

export type TransportMeta = {
  remoteAddress?: string | null;
  trustedPlatformIngress?: "vercel" | "cloudflare" | "convex";
};

export type BotTrafficWindowQuery = {
  websiteId: string;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  interval: ReportInterval;
  category?: CrawlerCategory | "all";
  verification?: CrawlerVerificationStatus | "all";
  company?: string | "all";
  crawlerId?: string | null;
  pages?: boolean;
  pageSearch?: string;
  limit?: number;
  offset?: number;
  asOf?: number;
};

export type BotTrafficMetrics = {
  requestCount: number;
  aiAnswerRequests: number;
  indexingRequests: number;
  trainingRequests: number;
  otherCrawlerRequests: number;
  ipVerifiedRequests: number;
  userAgentOnlyRequests: number;
};

export type BotTrafficAgentRow = BotTrafficMetrics & {
  id: string;
  company: string;
  userAgent: string;
  category: CrawlerCategory;
  percentage?: number;
};

export type BotTrafficPageRow = {
  id: string;
  hostname: string;
  path: string;
  requestCount: number;
  ipVerifiedRequests: number;
  userAgentOnlyRequests: number;
  statusCodes: Array<{ statusCode: number; requestCount: number }>;
  crawlers: BotTrafficAgentRow[];
};

export type BotTrafficWindowResult = {
  summary: BotTrafficMetrics;
  companies: Array<BotTrafficMetrics & { company: string; percentage: number }>;
  crawlers: BotTrafficAgentRow[];
  series: Array<BotTrafficMetrics & { date: string; startAt: number }>;
  pages: BotTrafficPageRow[];
  totalPages: number;
  hasMorePages: boolean;
};

export type BotTrafficQuery = Omit<BotTrafficWindowQuery, "websiteId">;
export type BotTrafficResult = BotTrafficWindowResult & {
  websiteId: string;
  domain: string;
  timezone: string;
  interval: ReportInterval;
};

export type MentionsQuery = {
  websiteId: string;
  startAt?: number;
  endAtExclusive?: number;
  platform?: "x" | "reddit";
  search?: string;
  order?: "asc" | "desc";
  limit: number;
  offset: number;
};

export type MentionRecord = {
  id: string;
  platform: "x" | "reddit";
  externalId: string;
  externalUrl?: string | null;
  timestamp: number;
  text: string;
  authorHandle?: string | null;
  subreddit?: string | null;
  score?: number | null;
  commentsCount?: number | null;
  relevant: boolean;
};

export type DeliveryListQuery = {
  websiteId: string;
  kind?: DeliveryKind;
  alertId?: string;
  status?: DeliveryStatus;
  limit: number;
  offset?: number;
  cursor?: string | null;
};

export type LiveEvent = {
  id: string;
  visitorId: string;
  at: number;
  kind: "pageview" | "goal" | "payment" | "outbound";
  label: string;
};

export type LiveVisitor = {
  id: string;
  active: boolean;
  at: number;
  country: string;
  region: string;
  city: string;
  browser: string;
  device: string;
  referrer: string;
  path: string;
  goals: string[];
  paid: boolean;
  visitOrdinal: number | null;
  sessionStartedAt: number | null;
};

export type RealtimeSnapshotData = {
  at: number;
  visitors: LiveVisitor[];
  events: LiveEvent[];
  complete: boolean;
};

export type LiveResult = RealtimeSnapshotData;

export type AccountColumnMeta = {
  key: string;
  label: string;
  kind: "text" | "number" | "badge" | "boolean" | "date";
  sortable?: boolean;
};

export type AccountSegment = "all" | "paid" | "active" | "free";

export type AccountRecord = {
  accountId: string;
  email?: string | null;
  displayName: string | null;
  avatarUrl?: string | null;
  registeredAt: number;
  lastSeenAt?: number | null;
  segment: Exclude<AccountSegment, "all">;
  statusLabel: string;
  statusTone: "success" | "info" | "warning" | "muted";
  paidMinor: number;
  currency: string;
  paymentCount: number;
  visitorIds: string[];
  customFields: Record<string, string | number | boolean | null>;
};

export type Person360Dossier = {
  account: AccountRecord;
  browsers: string[];
  acquisition: {
    firstTouchAttribution: Record<string, string | null>;
    firstSeenAt: number;
    timeToRegisterMs?: number;
    timeToPurchaseMs?: number;
  };
  timelineEvents: VisitorTimelineResult["events"];
  customSections: Array<{
    title: string;
    fields: Array<{
      label: string;
      value: string | number | boolean | null;
      badgeTone?: "success" | "info" | "warning" | "muted";
    }>;
  }>;
  activityTabs: Array<{
    id: string;
    label: string;
    rows: Array<{
      id: string;
      timestamp: number;
      title: string;
      subtitle?: string;
      status?: string;
      meta?: Record<string, string>;
    }>;
  }>;
  payments: Array<{
    id: string;
    provider: string;
    amountMinor: number;
    currency: string;
    status: "paid" | "refunded" | "trial" | "cancelled";
    occurredAt: number;
  }>;
};

export type AccountsOverviewQuery = {
  startAt: number;
  endAtExclusive: number;
  timezone: string;
};

export type AccountsOverviewResult = {
  capabilities: {
    secondarySeriesLabel: string;
    columns: AccountColumnMeta[];
  };
  totals: {
    registered: number;
    paid: number;
    active: number;
    free: number;
    secondaryCount: number;
  };
  series: Array<{
    date: string;
    newAccounts: number;
    secondaryCount: number;
  }>;
};

export type AccountsListQuery = {
  segment?: AccountSegment;
  search?: string;
  sortBy?: "registeredAt" | "paidMinor" | "secondaryCount" | "lastSeen";
  sortDir?: "asc" | "desc";
  limit: number;
  offset: number;
};

export type AccountsListResult = {
  rows: AccountRecord[];
  total: number;
  hasMore: boolean;
};

export type VisitorAccountSummary = {
  accountId: string;
  displayName: string | null;
  email?: string | null;
  segment: AccountRecord["segment"];
};

export type OperatorIdentity = {
  userId: string;
  email: string;
  name: string | null;
  imageUrl?: string | null;
  createdAt: number;
};

export type NormalizedPaymentEvent = {
  kind: "capture" | "refund";
  provider: PaymentProviderId;
  paymentId: string;
  refundId?: string;
  amountMinor: number;
  currency: string;
  occurredAt: number;
  visitorId?: string;
  checkoutId?: string;
  externalUserId?: string;
  customerId?: string;
  isRenewal: boolean;
  isFreeTrial: boolean;
  rawMetadata?: Record<string, string>;
};

export type ExploreFunnel = {
  id: string;
  name: string;
  steps: FunnelStep[];
};

export type ExploreRequest = {
  websiteId: string;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  interval: ReportInterval;
  filters?: AnalyticsFilter[];
  comparison?: { startAt: number; endAtExclusive: number };
  asOf?: number;
  primaryGoal?: string;
  dimensions?: string[];
  allTime?: boolean;
};

export type DashboardResult = {
  website: {
    websiteId: string;
    domain: string;
    name?: string | null;
    timezone: string;
    currency: string;
    kpi?: Metric | null;
    kpiColorScheme: KpiColorScheme;
    revenueMetric: RevenueMetric;
    includeRenewalRevenue: boolean;
    showBotTraffic: boolean;
  };
  asOf: number;
  status: "complete" | "unavailable";
  report: ReportWindowResult | null;
  goalDefinitions: Record<string, GoalDefinitionEntry>;
  notes: NoteRecord[];
  funnels: FunnelRecord[];
  funnelResults: FunnelWindowResult[];
  preferences: OperatorPreferences;
  preferencesRevision: number;
  firstObservedAt?: number | null;
  coverage: {
    complete: boolean;
    visitorDedup: "exact" | "approximate";
    visitorRange?: [number, number];
    reasons: string[];
  };
};

export type PublicDashboardResult = Omit<DashboardResult, "notes" | "preferences" | "preferencesRevision">;

export type DailySummary = {
  websiteId: string;
  timezone: string;
  currency: string;
  days: Array<{
    dateKey: string;
    visitors: number;
    sessions: number;
    pageviews: number;
    payments: number;
    grossMinor: number;
    refundsMinor: number;
    netFlowMinor: number;
  }>;
  totals: {
    visitors: number;
    sessions: number;
    pageviews: number;
    payments: number;
    grossMinor: number;
    refundsMinor: number;
    netFlowMinor: number;
  };
};

export type HistoricalSeriesQuery = {
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  interval: ReportInterval;
  filters?: AnalyticsFilter[];
};

export type HistoricalSeriesResult = {
  websiteId: string;
  timezone: string;
  currency: string;
  interval: ReportInterval;
  series: ReportSeriesPoint[];
  totals: ReportSummaryTotals;
};

export type BreakdownDimension =
  | "channel"
  | "referrer"
  | "campaign"
  | "utm_source"
  | "utm_medium"
  | "utm_campaign"
  | "utm_content"
  | "utm_term"
  | "via"
  | "ref"
  | "source"
  | "hostname"
  | "page"
  | "entryPage"
  | "exitLink"
  | "country"
  | "region"
  | "city"
  | "browser"
  | "device"
  | "os"
  | "goal";

export type BreakdownPage = {
  dimension: BreakdownDimension;
  rows: BreakdownItem[];
  total: number;
  hasMore: boolean;
};

export type FunnelResult = FunnelWindowResult & {
  funnel: FunnelRecord;
  startAt: number | null;
  endAtExclusive: number | null;
  timezone: string;
  currency: string;
};

export type VisitorDirectoryPage = {
  rows: VisitorSummaryRow[];
  total: number;
  hasMore: boolean;
};

export type VisitorJourneyDossier = {
  visitor: VisitorSummaryRow;
  timeline: VisitorTimelineResult;
  account?: VisitorAccountSummary | null;
};

export type CreateWebsiteInput = {
  websiteId?: string;
  ownerUserId: string;
  domain: string;
  name?: string | null;
  logoUrl?: string | null;
  trackingId?: string;
  timezone?: string;
  currency?: string;
  kpi?: Metric | null;
  kpiColorScheme?: KpiColorScheme;
  revenueMetric?: RevenueMetric;
  includeRenewalRevenue?: boolean;
  isCookieless?: boolean;
  allowedHostnames?: string[];
  isAllHostnamesAllowed?: boolean;
};

export type UpdateWebsitePatch = {
  domain?: string;
  name?: string | null;
  logoUrl?: string | null;
  timezone?: string;
  currency?: string;
  kpi?: Metric | null;
  kpiColorScheme?: KpiColorScheme;
  revenueMetric?: RevenueMetric;
  includeRenewalRevenue?: boolean;
  isPublicDashboardEnabled?: boolean;
  publicShareSlug?: string | null;
  publicPasswordHash?: string | null;
  publicShareTokenHash?: string | null;
  isPublicDataEnabled?: boolean;
  isCookieless?: boolean;
  isAttackModeEnabled?: boolean;
  allowedHostnamesJson?: string;
  isAllHostnamesAllowed?: boolean;
  exclusionsJson?: string;
  botSettingsJson?: string;
  showBotTraffic?: boolean;
  reportConfigJson?: string;
  goalDefinitionsJson?: string;
  mentionKeywordsJson?: string;
  integrationPreferencesJson?: string;
  rollupCompactedBeforeAt?: number | null;
  preferencesJson?: string;
};

export type UpsertWebsiteMemberInput = {
  websiteId: string;
  userId?: string | null;
  email: string;
  memberName?: string | null;
  memberImageUrl?: string | null;
  role: WebsiteRole;
  status: MemberStatus;
  invitedByUserId: string;
  invitationTokenHash?: string | null;
  invitationExpiresAt?: number | null;
  joinedAt?: number | null;
};

export type CreateApiTokenInput = {
  ownerUserId: string;
  createdByUserId: string;
  oauthConsentId?: string | null;
  scope: TokenScope;
  websiteId?: string | null;
  websiteIds: string[];
  permissions: string[];
  name?: string | null;
  keyPrefix: string;
  displayKey: string;
  digest: string;
  isMobile?: boolean;
  integrationProvider?: string | null;
};

export type RotateApiTokenInput = {
  keyPrefix: string;
  displayKey: string;
  digest: string;
  rotatedByUserId: string;
  nowMs: number;
};

export type RateLimitDecision = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
};

export type SaveAuthSessionInput = {
  userId?: string | null;
  kind: AuthSessionKind;
  tokenHash: string;
  clientId?: string | null;
  clientName?: string | null;
  clientSecretHash?: string | null;
  consentId?: string | null;
  tokenFamilyId?: string | null;
  consumedAt?: number | null;
  codeChallenge?: string | null;
  redirectUri?: string | null;
  redirectUrisJson?: string | null;
  resourceUri?: string | null;
  scopesJson?: string | null;
  websiteIdsJson?: string | null;
  refreshTokenHash?: string | null;
  consentExpiresAt?: number | null;
  clientRegistrationExpiresAt?: number | null;
  idempotencyKey?: string | null;
  argsHash?: string | null;
  cachedResultJson?: string | null;
  rateCount?: number | null;
  windowStartMs?: number | null;
  expiresAt: number;
};

export type ConsumeOAuthCodeResult = {
  status: "ok" | "consumed_reuse" | "expired" | "missing";
  session?: AuthSessionRecord;
  consentId?: string | null;
  tokenFamilyId?: string | null;
};

export type OAuthWriteIdempotencyInput = {
  userId: string;
  clientId: string;
  consentId: string;
  idempotencyKey: string;
  argsHash: string;
  cachedResultJson: string;
  expiresAt: number;
  nowMs: number;
};

export type IngestEventInput = {
  eventKey: string;
  kind: EventKind;
  name?: string | null;
  occurredAt: number;
  receivedAt: number;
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
  adClickIdsJson?: string | null;
  richContextJson?: string | null;
  metadataJson?: string | null;
  dimensionsJson?: string | null;
  entryContext?: EntryContextKind | null;
  source: EventSource;
  paymentProvider?: PaymentProviderId | null;
  paymentId?: string | null;
  refundId?: string | null;
  checkoutId?: string | null;
  amountMinor?: number | null;
  currency?: string | null;
  siteAmountMinor?: number | null;
  siteCurrency?: string | null;
  fxRateMicros?: number | null;
  fxAt?: number | null;
  isRenewal?: boolean;
  isFreeTrial?: boolean;
  conversionEligible?: boolean;
  incompleteReason?: string | null;
  importRunId?: string | null;
};

export type IngestBatchInput = {
  websiteId: string;
  events: IngestEventInput[];
};

export type IngestBatchResult = {
  accepted: number;
  duplicates: number;
  tombstonedSkipped: number;
  dirtyDateKeys: string[];
};

export type UpsertDailyRollupInput = {
  kind: DailyRollupKind;
  dateKey: string;
  startDateKey?: string | null;
  endDateKey?: string | null;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  siteCurrency: string;
  archiveCurrency?: string | null;
  archiveMetricsJson?: string | null;
  dimensionKey: string;
  dimensionValue: string;
  shardIndex: number;
  chunkIndex: number;
  metricsJson: string;
  blobBytes?: Uint8Array | null;
  importRunId?: string | null;
  updatedAt: number;
};

export type LinkVisitorInput = {
  websiteId: string;
  visitorId: string;
  externalUserId: string;
  profileId: string;
  traitEmail?: string | null;
  traitName?: string | null;
  traitImage?: string | null;
  traitsJson?: string | null;
  forceReassign?: boolean;
  nowMs: number;
};

export type DeleteGoalsFilter = {
  websiteId: string;
  visitorId?: string;
  name?: string;
  startAt?: number;
  endAtExclusive?: number;
  deletedAt: number;
};

export type DeletePaymentsFilter = {
  websiteId: string;
  paymentId?: string;
  visitorId?: string;
  startAt?: number;
  endAtExclusive?: number;
  deletedAt: number;
};

export type CaptureAttributionSnapshot = {
  visitorId?: string | null;
  sessionId?: string | null;
  entryContext?: EntryContextKind | null;
  hostname?: string | null;
  path?: string | null;
  referrer?: string | null;
  channel?: string | null;
  attributionJson?: string | null;
  dimensionsJson?: string | null;
};

export type ReconcileCaptureInput = {
  websiteId: string;
  eventKey: string;
  paymentProvider: PaymentProviderId;
  paymentId: string;
  kind: "capture" | "refund";
  refundId?: string | null;
  checkoutId?: string | null;
  externalUserId?: string | null;
  occurredAt: number;
  receivedAt: number;
  amountMinor: number;
  currency: string;
  siteAmountMinor: number;
  siteCurrency: string;
  fxRateMicros: number;
  fxAt: number;
  isRenewal: boolean;
  isFreeTrial: boolean;
  conversionEligible: boolean;
  attribution?: CaptureAttributionSnapshot;
  rawMetadataJson?: string | null;
  importRunId?: string | null;
};

export type ReconcileCaptureResult = {
  inserted: boolean;
  updated: boolean;
  tombstoned: boolean;
  eventKey: string;
  matchedRefunds: number;
};

export type CreateCheckoutInput = {
  websiteId: string;
  checkoutId: string;
  externalCheckoutRef?: string | null;
  externalUserId?: string | null;
  visitorId?: string | null;
  sessionId?: string | null;
  entryContext?: EntryContextKind | null;
  hostname?: string | null;
  path?: string | null;
  referrer?: string | null;
  channel?: string | null;
  attributionJson?: string | null;
  dimensionsJson?: string | null;
  createdAt: number;
  expiresAt: number;
};

export type SaveFunnelInput = {
  websiteId: string;
  funnelId: string;
  name: string;
  slug: string;
  stepsJson: string;
  sortOrder?: number;
  active?: boolean;
};

export type NoteListQuery = {
  websiteId: string;
  startAt?: number;
  endAtExclusive?: number;
  source?: NoteSource;
  limit: number;
  offset: number;
};

export type UpsertNoteInput = {
  websiteId: string;
  authorUserId: string;
  authorName?: string | null;
  source: NoteSource;
  externalId?: string | null;
  externalUrl?: string | null;
  timestamp: number;
  text: string;
  idempotencyKey?: string | null;
  metadataJson?: string | null;
};

export type SaveAlertInput = {
  websiteId: string;
  alertId: string;
  name: string;
  trigger: AlertTrigger;
  goalNamesJson?: string | null;
  thresholdJson?: string | null;
  filtersJson?: string | null;
  destinationType: AlertDestinationType;
  recipientsJson?: string | null;
  webhookUrl?: string | null;
  webhookSecretEncrypted?: string | null;
  subject?: string | null;
  message: string;
  enabled: boolean;
};

export type RecordDeliveryInput = {
  websiteId: string;
  dedupKey: string;
  kind: DeliveryKind;
  alertId?: string | null;
  alertName?: string | null;
  eventKey?: string | null;
  goalName?: string | null;
  visitorId?: string | null;
  periodKey?: string | null;
  recipient: string;
  subject: string;
  body: string;
  status: DeliveryStatus;
  triggeredAt: number;
};

export type UpsertIntegrationConnectionInput = {
  websiteId: string;
  provider: IntegrationProviderId;
  category: IntegrationCategory;
  connected: boolean;
  credentialsEncryptedJson: string;
  webhookSecretEncrypted?: string | null;
  configJson?: string | null;
  currency?: string | null;
  keyExpiresAt?: number | null;
  lastSyncedAt?: number | null;
  lastSyncCursor?: string | null;
  lastSyncStatus?: string | null;
  lastSyncError?: string | null;
};

export type SearchConsoleQuery = {
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  searchPath?: string;
  limit?: number;
  offset?: number;
};

export type SearchConsoleKeywordRow = {
  value: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  estimatedMinor?: number;
};

export type SearchConsoleRollupResult = {
  rows: SearchConsoleKeywordRow[];
  status: string;
  estimatedThrough?: string;
};

export type SearchConsoleReport = SearchConsoleRollupResult;

export type RoasQuery = {
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  currency: string;
  campaignIds?: string[];
};

export type RoasDayRow = {
  date: string;
  amountMinor: number;
  currency: string;
  clicks: number;
  impressions: number;
  campaigns?: Array<{
    id: string;
    name: string;
    amountMinor: number;
    impressions: number;
    clicks: number;
    reach: number;
    purchaseValueMinor?: number;
  }>;
};

export type RoasRollupResult = {
  spend: RoasDayRow[];
  status: string;
};

export type RoasReport = RoasRollupResult;

export type CreateImportRunInput = {
  websiteId: string;
  source: ImportSource;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  manifestJson: string;
  cursorJson: string;
  checksumSha256: string;
  statsJson: string;
};

export type UpdateImportRunPatch = {
  status?: ImportStatus;
  cursorJson?: string;
  statsJson?: string;
  completedAt?: number | null;
  error?: string | null;
};

export type UpsertAuthUserInput = {
  email: string;
  name?: string | null;
  imageUrl?: string | null;
  passwordHash: string;
};

export type SessionBootstrapStatus = {
  authenticated: boolean;
  mode: "standalone" | "embedded";
  needsOnboarding: boolean;
  operator: OperatorIdentity | null;
  websites: WebsiteWithRole[];
  accountsAddonEnabled: boolean;
};

export type OnboardingSetupInput = {
  domain: string;
  name?: string;
  timezone?: string;
  currency?: string;
  ownerEmail?: string;
  ownerPassword?: string;
  ownerName?: string;
};

export type ApiTokenSummary = {
  id: string;
  scope: TokenScope;
  websiteId?: string | null;
  websiteIds: string[];
  permissions: string[];
  name?: string | null;
  keyPrefix: string;
  displayKey: string;
  createdByUserId: string;
  createdAt: number;
  lastUsedAt?: number | null;
  usageCount: number;
};

export type ApiTokensBundle = {
  accountTokens: ApiTokenSummary[];
  siteKeys: ApiTokenSummary[];
};

export type CreateApiTokenUiInput = {
  scope: TokenScope;
  name?: string;
  permissions: string[];
  websiteIds?: string[];
};

export type OAuthConnectionSummary = {
  consentId: string;
  clientId: string;
  clientName: string | null;
  scopes: string[];
  websiteIds: string[];
  createdAt: number;
  expiresAt: number | null;
};

export type OAuthConsentPreview = {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  allowedScopes: string[];
};

export type OAuthAuthorizeApprovalInput = {
  client_id: string;
  redirect_uri: string;
  response_type: string;
  code_challenge: string;
  code_challenge_method: string;
  state?: string;
  scope?: string;
  resource?: string;
  websiteIds?: string[];
};

export type OAuthAuthorizeApprovalResult = {
  code: string;
  state: string | null;
  redirect_to: string;
  consentId: string;
};

export type BotTrafficSettingsView = BotSettingsConfig & {
  showBotTraffic: boolean;
};

export type BotTrafficSettingsPatch = Partial<BotTrafficSettingsView>;

export type BotTokenStatus = {
  configured: boolean;
  displayToken: string | null;
  createdAt: number | null;
  revision: number;
};

export type AlertView = {
  alertId: string;
  name: string;
  trigger: AlertTrigger;
  goalNames: string[];
  threshold?: ThresholdCondition | null;
  filters: Record<string, string>;
  destinationType: AlertDestinationType;
  recipients: string[];
  webhookUrl?: string | null;
  subject?: string | null;
  message: string;
  enabled: boolean;
  revision: number;
  triggerCount: number;
  deliveryCount: number;
  sentCount: number;
  failedCount: number;
  monthlyCount: number;
  dailyCount: number;
  lastTriggeredAt?: number | null;
  lastError?: string | null;
  createdAt: number;
  updatedAt: number;
};

export type AlertHistoryView = {
  id: string;
  alertId?: string | null;
  alertName?: string | null;
  kind: DeliveryKind;
  goalName?: string | null;
  visitorId?: string | null;
  recipient: string;
  status: DeliveryStatus;
  error?: string | null;
  triggeredAt: number;
  completedAt?: number | null;
};

export type IntegrationConnectionStatus = {
  provider: IntegrationProviderId;
  category: IntegrationCategory;
  connected: boolean;
  currency?: string | null;
  keyExpiresAt?: number | null;
  lastSyncedAt?: number | null;
  lastSyncStatus?: string | null;
  lastSyncError?: string | null;
  config?: Record<string, string>;
};

export type ImportStartInput = {
  source: ImportSource;
  payloadJson?: string;
  csvText?: string;
  zipBase64?: string;
  currency?: string;
  resumeRunId?: string;
  dryRun?: boolean;
};

export class VisitorOwnershipConflictError extends Error {
  readonly status = 409;
  readonly code = "visitor_ownership_conflict";

  constructor(message = "Visitor is already linked to a different external user.") {
    super(message);
    this.name = "VisitorOwnershipConflictError";
  }
}
