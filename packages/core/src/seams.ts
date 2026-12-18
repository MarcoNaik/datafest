import type {
  AccountColumnMeta,
  AccountRecord,
  AccountSegment,
  AccountsListQuery,
  AccountsListResult,
  AccountsOverviewQuery,
  AccountsOverviewResult,
  AlertRecord,
  AlertView,
  AlertHistoryView,
  ApiTokenRecord,
  ApiTokenSummary,
  ApiTokensBundle,
  AuthSessionKind,
  AuthSessionRecord,
  AuthUserRecord,
  BotTokenStatus,
  BotTrafficQuery,
  BotTrafficResult,
  BotTrafficSettingsPatch,
  BotTrafficSettingsView,
  BotTrafficWindowQuery,
  BotTrafficWindowResult,
  BreakdownDimension,
  BreakdownPage,
  CaptureAttributionSnapshot,
  CheckoutSnapshotRecord,
  ConsumeOAuthCodeResult,
  CreateApiTokenInput,
  CreateApiTokenUiInput,
  CreateCheckoutInput,
  CreateImportRunInput,
  CreateWebsiteInput,
  DailyRollupKind,
  DailyRollupRecord,
  DailySummary,
  DashboardResult,
  DeleteGoalsFilter,
  DeletePaymentsFilter,
  DeliveryListQuery,
  DeliveryRecord,
  DeliveryStatus,
  ExploreFunnel,
  ExploreRequest,
  FunnelRecord,
  FunnelResult,
  FunnelWindowQuery,
  FunnelWindowResult,
  GoalDefinitionPatch,
  GoalPropertiesQuery,
  GoalPropertiesResult,
  GoalPropertiesWindowResult,
  HistoricalSeriesQuery,
  HistoricalSeriesResult,
  ImportRunRecord,
  ImportStartInput,
  IngestBatchInput,
  IngestBatchResult,
  IntegrationConnectionRecord,
  IntegrationConnectionStatus,
  IntegrationProviderId,
  LinkVisitorInput,
  LiveResult,
  MentionRecord,
  MentionsQuery,
  NormalizedPaymentEvent,
  NoteListQuery,
  NoteRecord,
  OAuthAuthorizeApprovalInput,
  OAuthAuthorizeApprovalResult,
  OAuthConnectionSummary,
  OAuthConsentPreview,
  OAuthWriteIdempotencyInput,
  OnboardingSetupInput,
  OperatorIdentity,
  OperatorPreferences,
  OperatorPreferencesPatch,
  PaymentProviderId,
  Person360Dossier,
  PublicDashboardResult,
  RateLimitDecision,
  RealtimeSnapshotData,
  ReconcileCaptureInput,
  ReconcileCaptureResult,
  RecordDeliveryInput,
  ReportWindowQuery,
  ReportWindowResult,
  RoasQuery,
  RoasReport,
  RoasRollupResult,
  RotateApiTokenInput,
  SaveAlertInput,
  SaveAuthSessionInput,
  SaveFunnelInput,
  SearchConsoleQuery,
  SearchConsoleReport,
  SearchConsoleRollupResult,
  SessionBootstrapStatus,
  TokenScope,
  TransportMeta,
  UnmappedCurrencyDay,
  UpdateImportRunPatch,
  UpdateWebsitePatch,
  UpsertAuthUserInput,
  UpsertDailyRollupInput,
  UpsertIntegrationConnectionInput,
  UpsertNoteInput,
  UpsertWebsiteMemberInput,
  VisitorAccountSummary,
  VisitorActivityHeatmap,
  VisitorDirectoryPage,
  VisitorJourneyDossier,
  VisitorListQuery,
  VisitorRecord,
  VisitorSummaryRow,
  VisitorTimelineResult,
  WebsiteMemberRecord,
  WebsiteRecord,
  WebsiteRole,
  WebsiteWithRole,
} from "./types";

export interface AnalyticsStore {
  ping(): Promise<{
    ok: boolean;
    dialect: "sqlite" | "libsql" | "postgres" | "drizzle" | "convex";
  }>;

  createWebsite(input: CreateWebsiteInput): Promise<WebsiteRecord>;
  getWebsiteById(websiteId: string): Promise<WebsiteRecord | null>;
  getWebsiteByTrackingId(trackingId: string): Promise<WebsiteRecord | null>;
  getWebsiteByDomain(domain: string): Promise<WebsiteRecord | null>;
  listWebsitesForUser(userId: string): Promise<WebsiteWithRole[]>;
  updateWebsite(
    websiteId: string,
    patch: UpdateWebsitePatch,
    expectedRevision?: number,
  ): Promise<WebsiteRecord>;
  deleteWebsite(websiteId: string): Promise<{ deleted: boolean }>;
  getWebsiteBySlug(slug: string): Promise<WebsiteRecord | null>;

  listWebsiteMembers(websiteId: string): Promise<WebsiteMemberRecord[]>;
  upsertWebsiteMember(input: UpsertWebsiteMemberInput): Promise<WebsiteMemberRecord>;
  findWebsiteInvitationByTokenHash(tokenHash: string): Promise<WebsiteMemberRecord | null>;
  activateWebsiteInvitation(input: {
    tokenHash: string;
    userId: string;
    nowMs: number;
  }): Promise<WebsiteMemberRecord | null>;
  removeWebsiteMember(
    websiteId: string,
    userIdOrEmail: string,
  ): Promise<{ removed: boolean }>;

  createApiToken(input: CreateApiTokenInput): Promise<ApiTokenRecord>;
  findApiTokenByDigest(digest: string): Promise<ApiTokenRecord | null>;
  listApiTokens(filter: {
    ownerUserId: string;
    scope?: TokenScope;
    websiteId?: string;
    oauthConsentId?: string;
  }): Promise<ApiTokenRecord[]>;
  rotateApiToken(
    websiteId: string,
    tokenId: string,
    ownerUserId: string,
    replacement: RotateApiTokenInput,
  ): Promise<ApiTokenRecord | null>;
  rotateBotTrafficToken(
    websiteId: string,
    input: {
      previousDigest?: string | null;
      expectedRevision?: number;
      digest: string | null;
      displayToken: string | null;
      createdAt: number;
      createdByUserId: string;
    },
  ): Promise<{ status: "rotated"; revision: number } | { status: "conflict" }>;
  updateApiTokenPermissions(
    tokenId: string,
    ownerUserId: string,
    permissions: string[],
  ): Promise<ApiTokenRecord | null>;
  revokeApiToken(tokenId: string, ownerUserId: string): Promise<{ revoked: boolean }>;
  revokeWebsiteTokensForUser(
    websiteId: string,
    userId: string,
  ): Promise<{ revokedCount: number }>;
  consumeTokenRateLimit(
    tokenId: string,
    limitPerMinute: number,
    nowMs: number,
  ): Promise<RateLimitDecision>;
  consumeRateLimitBucket(
    bucketKey: string,
    limit: number,
    windowMs: number,
    nowMs: number,
  ): Promise<RateLimitDecision>;

  saveAuthSession(input: SaveAuthSessionInput): Promise<AuthSessionRecord>;
  findAuthSessionByTokenHash(
    tokenHash: string,
    kind?: AuthSessionKind,
  ): Promise<AuthSessionRecord | null>;
  listAuthSessionsByUserOrClient(filter: {
    userId?: string;
    clientId?: string;
    kind?: AuthSessionKind;
  }): Promise<AuthSessionRecord[]>;
  consumeOAuthCode(
    codeHash: string,
    nowMs: number,
  ): Promise<ConsumeOAuthCodeResult>;
  rotateOAuthRefreshToken(input: {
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
  }>;
  revokeAuthSession(filter: {
    sessionId?: string;
    tokenHash?: string;
    userId?: string;
    clientId?: string;
    consentId?: string;
    tokenFamilyId?: string;
  }): Promise<{ revokedCount: number }>;
  recordOAuthWriteIdempotency(
    input: OAuthWriteIdempotencyInput,
  ): Promise<{
    status: "recorded" | "replay" | "conflict";
    cachedResultJson?: string;
  }>;
  purgeExpiredAuthSessions(
    nowMs: number,
    opts?: { kinds?: AuthSessionKind[]; limit?: number },
  ): Promise<{ deletedCount: number }>;

  ingestBatch(batch: IngestBatchInput): Promise<IngestBatchResult>;
  scanDailyRollupsPage(
    websiteId: string,
    filter?: { kinds?: DailyRollupKind[]; startAt?: number; endAtExclusive?: number },
    cursor?: string | null,
    limit?: number,
  ): Promise<{ rows: DailyRollupRecord[]; nextCursor: string | null; isDone: boolean }>;
  upsertDailyRollups(websiteId: string, rows: UpsertDailyRollupInput[]): Promise<void>;
  invalidateSiteRollups(
    websiteId: string,
    filter?: { kinds?: DailyRollupKind[]; nativeOnly?: boolean },
  ): Promise<{ invalidatedCount: number }>;
  deleteImportRunData(
    websiteId: string,
    importRunId: string,
  ): Promise<{
    deletedEvents: number;
    deletedSessions: number;
    deletedVisitors: number;
    deletedRollups: number;
  }>;
  linkVisitorToExternalUser(
    input: LinkVisitorInput,
  ): Promise<{ visitor: VisitorRecord; action: "created" | "updated" | "unchanged" }>;
  getVisitor(websiteId: string, visitorId: string): Promise<VisitorRecord | null>;
  getVisitorsByIds(
    websiteId: string,
    visitorIds: string[],
  ): Promise<Record<string, VisitorRecord>>;
  findVisitorsByExternalUserIds(
    websiteId: string,
    externalUserIds: string[],
    limitPerUser?: number,
  ): Promise<VisitorRecord[]>;
  softDeleteGoals(filter: DeleteGoalsFilter): Promise<{ deletedCount: number }>;
  softDeletePayments(filter: DeletePaymentsFilter): Promise<{ deletedCount: number }>;
  reconcileCapture(input: ReconcileCaptureInput): Promise<ReconcileCaptureResult>;
  matchRefundsToCapture(
    websiteId: string,
    paymentId: string,
    attribution: CaptureAttributionSnapshot,
  ): Promise<number>;

  createCheckoutSnapshot(input: CreateCheckoutInput): Promise<CheckoutSnapshotRecord>;
  findCheckoutSnapshot(
    websiteId: string,
    checkoutIdOrRef: string,
  ): Promise<CheckoutSnapshotRecord | null>;

  queryReportWindow(query: ReportWindowQuery): Promise<ReportWindowResult>;
  queryFunnel(query: FunnelWindowQuery): Promise<FunnelWindowResult>;
  queryGoalProperties(query: GoalPropertiesQuery): Promise<GoalPropertiesWindowResult>;
  queryBotTraffic(query: BotTrafficWindowQuery): Promise<BotTrafficWindowResult>;
  queryMentions(query: MentionsQuery): Promise<{
    rows: MentionRecord[];
    total: number;
    relevantTotal: number;
    hasMore: boolean;
  }>;
  queryVisitors(query: VisitorListQuery): Promise<{
    rows: VisitorSummaryRow[];
    total: number;
    hasMore: boolean;
    unmappedCurrencyDays?: UnmappedCurrencyDay[];
  }>;
  queryVisitorTimelines(
    websiteId: string,
    visitorIds: string[],
    opts?: { limit?: number; includeTechnical?: boolean; asOf?: number },
  ): Promise<Record<string, VisitorTimelineResult>>;
  queryVisitorActivity(
    websiteId: string,
    query: {
      visitorId: string;
      startAt: number;
      endAtExclusive: number;
      timezone: string;
      asOf?: number;
    },
  ): Promise<VisitorActivityHeatmap>;
  queryRealtimeSnapshot(
    websiteId: string,
    sinceMs: number,
    limit?: number,
  ): Promise<RealtimeSnapshotData>;

  listFunnels(websiteId: string): Promise<FunnelRecord[]>;
  saveFunnel(input: SaveFunnelInput): Promise<FunnelRecord>;
  deleteFunnel(websiteId: string, funnelId: string): Promise<{ deleted: boolean }>;

  listNotes(query: NoteListQuery): Promise<{
    rows: NoteRecord[];
    total: number;
    hasMore: boolean;
  }>;
  upsertNoteIdempotent(
    input: UpsertNoteInput,
  ): Promise<{ note: NoteRecord; created: boolean }>;
  updateNote(
    websiteId: string,
    noteId: string,
    patch: { text?: string; timestamp?: number },
  ): Promise<NoteRecord | null>;
  deleteNote(websiteId: string, noteId: string): Promise<{ deleted: boolean }>;

  listAlerts(websiteId: string): Promise<AlertRecord[]>;
  saveAlert(input: SaveAlertInput, expectedRevision?: number): Promise<AlertRecord>;
  deleteAlert(websiteId: string, alertId: string): Promise<{ deleted: boolean }>;
  recordDeliveryIdempotent(
    input: RecordDeliveryInput,
  ): Promise<{ inserted: boolean; delivery: DeliveryRecord }>;
  updateDeliveryStatus(
    deliveryId: string,
    status: DeliveryStatus,
    receipt?: { providerMessageId?: string; error?: string },
  ): Promise<void>;
  listDeliveries(query: DeliveryListQuery): Promise<{
    rows: DeliveryRecord[];
    counts: { sent: number; failed: number; total: number };
    hasMore: boolean;
  }>;

  getIntegrationConnection(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<IntegrationConnectionRecord | null>;
  listIntegrationConnections(
    websiteId: string,
    filter?: { category?: "payment" | "source" },
  ): Promise<IntegrationConnectionRecord[]>;
  upsertIntegrationConnection(
    input: UpsertIntegrationConnectionInput,
  ): Promise<IntegrationConnectionRecord>;
  deleteIntegrationConnection(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<{ deleted: boolean }>;
  getSearchConsoleRollups(
    websiteId: string,
    query: SearchConsoleQuery,
  ): Promise<SearchConsoleRollupResult>;
  getRoasRollups(websiteId: string, query: RoasQuery): Promise<RoasRollupResult>;

  createImportRun(input: CreateImportRunInput): Promise<ImportRunRecord>;
  updateImportRun(
    importRunId: string,
    patch: UpdateImportRunPatch,
  ): Promise<ImportRunRecord>;
  listImportRuns(websiteId: string): Promise<ImportRunRecord[]>;
}

export interface AuthUserStore {
  countAuthUsers(): Promise<number>;
  upsertAuthUser(input: UpsertAuthUserInput): Promise<AuthUserRecord>;
  getAuthUserByEmail(email: string): Promise<AuthUserRecord | null>;
  getAuthUserById(userId: string): Promise<AuthUserRecord | null>;
  updateAuthUser(
    userId: string,
    patch: { name?: string | null; imageUrl?: string | null; passwordHash?: string },
  ): Promise<AuthUserRecord | null>;
}

export type BridgeContext = {
  websiteId: string;
  timezone: string;
  currency: string;
  store: AnalyticsStore;
  convexActionCtx?: {
    runQuery<Result = unknown>(query: unknown, args: Record<string, unknown>): Promise<Result>;
  };
};

export interface UserBridgeAdapter {
  readonly capabilities: {
    secondarySeriesLabel: string;
    columns: AccountColumnMeta[];
  };
  getOverview(
    ctx: BridgeContext,
    query: { websiteId: string; startAt: number; endAtExclusive: number; timezone: string },
  ): Promise<{
    totals: {
      registered: number;
      paid: number;
      active: number;
      free: number;
      secondaryCount: number;
    };
    series: Array<{ date: string; newAccounts: number; secondaryCount: number }>;
  }>;
  listAccounts(
    ctx: BridgeContext,
    query: {
      websiteId: string;
      segment?: AccountSegment;
      search?: string;
      sortBy?: "registeredAt" | "paidMinor" | "secondaryCount" | "lastSeen";
      sortDir?: "asc" | "desc";
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: AccountRecord[]; total: number; hasMore: boolean }>;
  getPerson360(
    ctx: BridgeContext,
    query: { websiteId: string; accountId?: string; email?: string; visitorId?: string },
  ): Promise<Person360Dossier | null>;
  lookupByVisitorIds(
    ctx: BridgeContext,
    query: { websiteId: string; visitorIds: string[] },
  ): Promise<
    Record<
      string,
      {
        accountId: string;
        displayName: string | null;
        email?: string | null;
        segment: AccountRecord["segment"];
      }
    >
  >;
}

export interface PaymentAdapter {
  readonly provider: PaymentProviderId;
  verifyAndParseWebhook(input: {
    headers: Headers;
    rawBody: string;
    webhookSecret: string;
    requestUrl: string;
    config?: Record<string, string>;
    nowMs?: number;
  }): Promise<NormalizedPaymentEvent[]>;
  validateCredentials?(credentials: Record<string, string>): Promise<{
    ok: boolean;
    currency?: string;
    keyExpiresAt?: string | null;
    error?: string;
  }>;
  resyncHistory?(input: {
    credentials: Record<string, string>;
    sinceMs?: number;
    cursor?: string;
  }): Promise<{ events: NormalizedPaymentEvent[]; nextCursor: string | null }>;
}

export interface FxRateProvider {
  getRate(input: {
    fromCurrency: string;
    toCurrency: string;
    atMs: number;
  }): Promise<{
    rateMicros: number;
    fetchedAt: number;
    source: string;
  }>;
}

export interface AuthAdapter {
  readonly mode: "standalone" | "embedded";
  resolveOperator(request: Request): Promise<OperatorIdentity | null>;
  authorizeSiteAccess(
    operator: OperatorIdentity,
    websiteId: string,
    minRole: WebsiteRole,
  ): Promise<{ allowed: boolean; role: WebsiteRole | null }>;
  getOperatorById(userId: string): Promise<OperatorIdentity | null>;
  getOperatorsByIds(userIds: string[]): Promise<Record<string, OperatorIdentity>>;
  updateOperatorProfile(
    userId: string,
    patch: { name?: string | null; imageUrl?: string | null },
  ): Promise<OperatorIdentity | null>;
  signInWithPassword?(
    email: string,
    password: string,
  ): Promise<{ operator: OperatorIdentity; setCookieHeader: string } | null>;
  signUpInitialOwner?(input: {
    email: string;
    password: string;
    name?: string;
  }): Promise<{ operator: OperatorIdentity; setCookieHeader: string }>;
  signOut?(request: Request): Promise<{ setCookieHeader: string }>;
}

export type ConvexAuthReader = {
  getUserIdentity(): Promise<{ subject: string; email?: string; name?: string; pictureUrl?: string } | null>;
};

export type ConvexRunQuery = <Result = unknown>(
  queryRef: unknown,
  args: Record<string, unknown>,
) => Promise<Result>;

export type ConvexRunMutation = <Result = unknown>(
  mutationRef: unknown,
  args: Record<string, unknown>,
) => Promise<Result>;

export type GenericDatabaseReader = {
  get(id: unknown): Promise<unknown>;
  query(tableName: string): unknown;
};

export type GenericDatabaseWriter = GenericDatabaseReader & {
  insert(tableName: string, value: Record<string, unknown>): Promise<unknown>;
  patch(id: unknown, value: Record<string, unknown>): Promise<void>;
  replace(id: unknown, value: Record<string, unknown>): Promise<void>;
  delete(id: unknown): Promise<void>;
};

export type AuthContext =
  | {
      kind: "query";
      convexAuth: ConvexAuthReader;
      db: GenericDatabaseReader;
    }
  | {
      kind: "mutation";
      convexAuth: ConvexAuthReader;
      db: GenericDatabaseWriter;
    }
  | {
      kind: "action";
      convexAuth: ConvexAuthReader;
      runQuery: ConvexRunQuery;
      runMutation: ConvexRunMutation;
    }
  | {
      kind: "http";
      request: Request;
      convexAuth?: ConvexAuthReader;
      runQuery: ConvexRunQuery;
      runMutation: ConvexRunMutation;
    };

export interface ConvexAuthHost {
  resolveOperator(ctx: AuthContext): Promise<OperatorIdentity | null>;
  readOperatorsFromDb?(
    db: GenericDatabaseReader,
    userIds: string[],
  ): Promise<Record<string, OperatorIdentity>>;
  getOperatorsByIds?(
    ctx: Extract<AuthContext, { kind: "action" | "http" }>,
    userIds: string[],
  ): Promise<Record<string, OperatorIdentity>>;
  updateOperatorProfile?(
    ctx: Extract<AuthContext, { kind: "action" | "http" }>,
    userId: string,
    patch: { name?: string | null; imageUrl?: string | null },
  ): Promise<OperatorIdentity | null>;
  signInWithPassword?(
    ctx: Extract<AuthContext, { kind: "http" }>,
    email: string,
    password: string,
  ): Promise<{ operator: OperatorIdentity; setCookieHeader: string } | null>;
  signUpInitialOwner?(
    ctx: Extract<AuthContext, { kind: "http" }>,
    input: { email: string; password: string; name?: string },
  ): Promise<{ operator: OperatorIdentity; setCookieHeader: string }>;
  signOut?(ctx: Extract<AuthContext, { kind: "http" }>): Promise<{ setCookieHeader: string }>;
}

export interface MailerAdapter {
  sendEmail(input: {
    to: string | string[];
    subject: string;
    text: string;
    html?: string;
    replyTo?: string;
    idempotencyKey?: string;
  }): Promise<{ providerMessageId?: string }>;
  readonly supportsIsolate?: boolean;
}

export type PasswordHasher = {
  hash(password: string): Promise<string>;
  verify(password: string, storedHash: string): Promise<boolean>;
};

export type WebhookUrlVerifier = (url: string) => Promise<{ ok: boolean; error?: string }>;

export type WebhookDispatcher = (input: {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs?: number;
}) => Promise<{ status: number; ok: boolean; error?: string }>;

export type SafeUrlFetcher = (input: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}) => Promise<{ status: number; ok: boolean; text: string }>;

export type CrawlerVerifier = (input: {
  clientIp: string | null;
  agent: string;
}) => Promise<"ip_verified" | "unverified" | "user_agent_only">;

export type DataFestScriptAssets = Record<
  "script.js" | "script.hash.js" | "script.cookieless.js",
  string
>;

export type DataFestConvexPublicRefs = Record<string, unknown>;
export type DataFestConvexInternalRefs = Record<string, unknown>;
export type DataFestConvexNodeInternalRefs = Record<string, unknown>;
export type ConvexUserBridge = UserBridgeAdapter;

export type ConvexFunctionsFactoryOptions = {
  authHost: ConvexAuthHost;
  userBridge?: ConvexUserBridge;
  passwordHasher?: PasswordHasher;
  mailer?: MailerAdapter;
  internalFunctions: DataFestConvexInternalRefs;
  nodeInternalFunctions: DataFestConvexNodeInternalRefs;
  tablePrefix?: string;
  encryptionKeys?: string;
  fxRates?: FxRateProvider;
  payments?: PaymentAdapter[];
};

export type ConvexNodeActionsFactoryOptions = {
  internalFunctions: DataFestConvexInternalRefs;
  authHost: ConvexAuthHost;
  encryptionKeys?: string;
  mailer?: MailerAdapter;
};

export type ConvexHttpHandlersOptions = {
  functions: DataFestConvexPublicRefs;
  internalFunctions: DataFestConvexInternalRefs;
  nodeInternalFunctions: DataFestConvexNodeInternalRefs;
  authHost: ConvexAuthHost;
  userBridge?: ConvexUserBridge;
  scriptAssets: DataFestScriptAssets;
  passwordHasher?: PasswordHasher;
  fxRates?: FxRateProvider;
  payments?: PaymentAdapter[];
  mailer?: MailerAdapter;
  crawlerVerifier?: CrawlerVerifier;
  trustedPlatformIngress?: "vercel" | "cloudflare" | "convex";
  trustedProxies?: string | string[];
  tablePrefix?: string;
  encryptionKeys?: string;
  cookielessSalt?: string;
  fxEndpointBase?: string;
};

export type {
  OAuthAuthorizeApprovalInput,
  OAuthAuthorizeApprovalResult,
  OAuthConsentPreview,
} from "./types";

export interface DashboardClient {
  getSessionStatus(): Promise<SessionBootstrapStatus>;
  signIn(input: { email: string; password: string }): Promise<SessionBootstrapStatus>;
  signUpInitialOwner?(input: {
    email: string;
    password: string;
    name?: string;
  }): Promise<SessionBootstrapStatus>;
  signOut(): Promise<void>;
  setupInitialWorkspace(input: OnboardingSetupInput): Promise<{ website: WebsiteRecord }>;
  seedDemoDataset(
    websiteId?: string,
  ): Promise<{ seeded: true; events: number; visitors: number }>;

  listWebsites(): Promise<WebsiteWithRole[]>;
  createWebsite(input: CreateWebsiteInput): Promise<WebsiteRecord>;
  updateWebsite(
    websiteId: string,
    patch: UpdateWebsitePatch,
    expectedRevision?: number,
  ): Promise<WebsiteRecord>;
  rotatePublicShareToken(websiteId: string): Promise<{ plaintext: string }>;
  deleteWebsite(websiteId: string): Promise<void>;
  updatePreferences(
    websiteId: string,
    patch: OperatorPreferencesPatch,
    expectedRevision?: number,
  ): Promise<OperatorPreferences>;

  getDashboardReport(query: ExploreRequest): Promise<DashboardResult>;
  getPublicDashboard(
    slug: string,
    query: ExploreRequest,
    auth?: { password?: string; shareToken?: string },
  ): Promise<PublicDashboardResult>;
  getRealtimeSnapshot(websiteId: string, minutesAgo?: number): Promise<LiveResult>;
  subscribeRealtimeSnapshot(
    websiteId: string,
    minutesAgo: number,
    onSnapshot: (snapshot: LiveResult) => void,
    onError?: (error: Error) => void,
  ): () => void;
  subscribeLiveUpdates?(
    websiteId: string,
    kind: "notes" | "alerts" | "websites",
    onChange: () => void,
  ): () => void;
  getDailySummary(websiteId: string, from: string, through: string): Promise<DailySummary>;
  getHistoricalSeries(
    websiteId: string,
    query: HistoricalSeriesQuery,
  ): Promise<HistoricalSeriesResult>;
  getBreakdowns(
    websiteId: string,
    dimension: BreakdownDimension,
    query: ExploreRequest,
  ): Promise<BreakdownPage>;
  getGoalProperties(
    websiteId: string,
    eventName: string,
    query: GoalPropertiesQuery,
  ): Promise<GoalPropertiesResult>;
  saveGoalDefinitions(
    websiteId: string,
    definitions: GoalDefinitionPatch[],
  ): Promise<WebsiteRecord>;
  resetGoalDefinition(websiteId: string, eventName: string): Promise<WebsiteRecord>;
  getFunnelResults(
    websiteId: string,
    funnelId: string,
    query: ExploreRequest,
  ): Promise<FunnelResult>;
  saveFunnels(
    websiteId: string,
    funnels: ExploreFunnel[],
    expectedRevision: number,
  ): Promise<{ revision: number }>;
  listVisitors(websiteId: string, query: VisitorListQuery): Promise<VisitorDirectoryPage>;
  getVisitorJourney(websiteId: string, visitorId: string): Promise<VisitorJourneyDossier>;
  getVisitorActivity(
    websiteId: string,
    query: {
      visitorId: string;
      startAt: number;
      endAtExclusive: number;
      timezone: string;
      asOf?: number;
    },
  ): Promise<VisitorActivityHeatmap>;
  getBotTraffic(websiteId: string, query: BotTrafficQuery): Promise<BotTrafficResult>;

  listNotes(websiteId: string, startAt: number, endAt: number): Promise<NoteRecord[]>;
  listMentions?(
    websiteId: string,
    opts?: {
      startAt?: number;
      endAtExclusive?: number;
      platform?: "x" | "reddit";
      limit?: number;
      offset?: number;
    },
  ): Promise<{ rows: MentionRecord[]; total: number; hasMore: boolean } | MentionRecord[]>;
  createNote(
    websiteId: string,
    input: { text: string; timestamp: number },
  ): Promise<NoteRecord>;
  updateNote(
    websiteId: string,
    noteId: string,
    patch: { text?: string; timestamp?: number },
  ): Promise<NoteRecord>;
  deleteNote(websiteId: string, noteId: string): Promise<void>;

  listAlerts(
    websiteId: string,
  ): Promise<{ alerts: AlertView[]; history: AlertHistoryView[] }>;
  saveAlert(websiteId: string, input: SaveAlertInput): Promise<AlertView>;
  deleteAlert(websiteId: string, alertId: string): Promise<void>;

  listApiTokens(websiteId: string): Promise<ApiTokensBundle>;
  createApiToken(
    websiteId: string,
    input: CreateApiTokenUiInput,
  ): Promise<{ token: ApiTokenSummary; plaintext: string }>;
  rotateSiteApiKey(
    websiteId: string,
    tokenId: string,
  ): Promise<{ token: ApiTokenSummary; plaintext: string }>;
  updateApiTokenPermissions(
    tokenId: string,
    permissions: string[],
  ): Promise<ApiTokenSummary>;
  revokeApiToken(websiteId: string, tokenId: string): Promise<void>;

  listOAuthConnections(): Promise<OAuthConnectionSummary[]>;
  revokeOAuthConnection(connectionId: string): Promise<void>;
  getOAuthConsentPreview(params: {
    clientId: string;
    redirectUri?: string;
  }): Promise<OAuthConsentPreview>;
  approveOAuthConsent(
    input: OAuthAuthorizeApprovalInput,
  ): Promise<OAuthAuthorizeApprovalResult>;

  getBotTrafficSettings(websiteId: string): Promise<BotTrafficSettingsView>;
  saveBotTrafficSettings(
    websiteId: string,
    patch: BotTrafficSettingsPatch,
  ): Promise<BotTrafficSettingsView>;
  getBotTrafficToken(websiteId: string): Promise<BotTokenStatus>;
  createBotTrafficToken(
    websiteId: string,
  ): Promise<{ status: BotTokenStatus; plaintext: string }>;
  rotateBotTrafficToken(
    websiteId: string,
  ): Promise<{ status: BotTokenStatus; plaintext: string }>;
  deleteBotTrafficToken(websiteId: string): Promise<void>;

  updateAccountProfile(patch: {
    name?: string | null;
    imageUrl?: string | null;
  }): Promise<OperatorIdentity>;
  listTeamMembers(websiteId: string): Promise<WebsiteMemberRecord[]>;
  inviteTeamMember(
    websiteId: string,
    input: { email: string; role?: "member" | "viewer" },
  ): Promise<WebsiteMemberRecord>;
  acceptTeamInvitation(
    token: string,
  ): Promise<{ websiteId: string; role: "member" | "viewer" }>;
  removeTeamMember(websiteId: string, userIdOrEmail: string): Promise<void>;

  listIntegrations(
    websiteId: string,
    filter?: { category?: "payment" | "source" },
  ): Promise<IntegrationConnectionStatus[]>;
  connectIntegration(
    websiteId: string,
    provider: IntegrationProviderId,
    payload: Record<string, string>,
  ): Promise<IntegrationConnectionStatus>;
  disconnectIntegration(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<void>;
  syncIntegration(
    websiteId: string,
    provider: IntegrationProviderId,
    opts?: { sinceMs?: number; from?: string; through?: string },
  ): Promise<{ syncedCount: number; status: string }>;
  getSearchConsoleData(
    websiteId: string,
    query: SearchConsoleQuery,
  ): Promise<SearchConsoleReport>;
  getRoasData(websiteId: string, query: RoasQuery): Promise<RoasReport>;

  startImport(websiteId: string, input: ImportStartInput): Promise<ImportRunRecord>;
  listImports(websiteId: string): Promise<ImportRunRecord[]>;
  rollbackImport?(websiteId: string, runId: string): Promise<void | { rolledBack: boolean }>;

  getAccountsOverview?(
    websiteId: string,
    query: AccountsOverviewQuery,
  ): Promise<AccountsOverviewResult | null>;
  listAccounts?(
    websiteId: string,
    query: AccountsListQuery,
  ): Promise<AccountsListResult | null>;
  getPerson360?(
    websiteId: string,
    query: { accountId?: string; email?: string; visitorId?: string },
  ): Promise<Person360Dossier | null>;
  lookupVisitorAccounts?(
    websiteId: string,
    visitorIds: string[],
  ): Promise<Record<string, VisitorAccountSummary> | null>;
}
