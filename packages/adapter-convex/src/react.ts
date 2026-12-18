import type { ConvexReactClient } from "convex/react";
import type { FunctionReference } from "convex/server";
import type {
  AccountsListQuery,
  AccountsListResult,
  AccountsOverviewQuery,
  AccountsOverviewResult,
  AlertHistoryView,
  AlertView,
  ApiTokenSummary,
  ApiTokensBundle,
  BotTokenStatus,
  BotTrafficQuery,
  BotTrafficResult,
  BotTrafficSettingsPatch,
  BotTrafficSettingsView,
  BotTrafficWindowResult,
  BreakdownDimension,
  BreakdownPage,
  CreateApiTokenUiInput,
  CreateWebsiteInput,
  DailySummary,
  DashboardClient,
  DashboardResult,
  ExploreFunnel,
  ExploreRequest,
  FunnelRecord,
  FunnelResult,
  FunnelWindowResult,
  GoalDefinitionPatch,
  GoalPropertiesQuery,
  GoalPropertiesResult,
  HistoricalSeriesQuery,
  HistoricalSeriesResult,
  ImportRunRecord,
  ImportStartInput,
  IntegrationConnectionStatus,
  IntegrationProviderId,
  LiveResult,
  MentionRecord,
  NoteRecord,
  OAuthAuthorizeApprovalInput,
  OAuthAuthorizeApprovalResult,
  OAuthConnectionSummary,
  OAuthConsentPreview,
  OnboardingSetupInput,
  OperatorIdentity,
  OperatorPreferences,
  OperatorPreferencesPatch,
  Person360Dossier,
  PublicDashboardResult,
  ReportWindowResult,
  RoasQuery,
  RoasReport,
  SaveAlertInput,
  SearchConsoleQuery,
  SearchConsoleReport,
  SessionBootstrapStatus,
  UpdateWebsitePatch,
  VisitorAccountSummary,
  VisitorActivityHeatmap,
  VisitorDirectoryPage,
  VisitorJourneyDossier,
  VisitorListQuery,
  WebsiteMemberRecord,
  WebsiteRecord,
  WebsiteWithRole,
} from "@datafest/core";
import { createHttpError } from "@datafest/engine";

type AnyArgs = Record<string, unknown>;
type QueryRef<R> = FunctionReference<"query", "public", AnyArgs, R>;
type MutationRef<R> = FunctionReference<"mutation", "public", AnyArgs, R>;
type ActionRef<R> = FunctionReference<"action", "public", AnyArgs, R>;

type AlertsBundleResult = { alerts: AlertView[]; history: AlertHistoryView[] };
type MentionsPageResult = { rows: MentionRecord[]; total: number; hasMore: boolean };
type PlaintextResult = { plaintext: string };
type FunnelsRevisionResult = { revision: number };
type ApiTokenCreatedResult = { token: ApiTokenSummary; plaintext: string };
type BotTokenCreatedResult = { status: BotTokenStatus; plaintext: string };
type AcceptTeamInviteResult = { websiteId: string; role: "member" | "viewer" };
type SeedDemoResult = { seeded: true; events: number; visitors: number };
type SyncIntegrationResult = { syncedCount: number; status: string };

export interface ConvexDataFestFunctionRefs {
  liveRealtime: QueryRef<LiveResult>;
  listNotes: QueryRef<NoteRecord[]>;
  listAlerts: QueryRef<AlertsBundleResult>;
  listWebsites: QueryRef<WebsiteWithRole[]>;
  getSessionStatus: QueryRef<SessionBootstrapStatus>;
  listTeamMembers: QueryRef<WebsiteMemberRecord[]>;
  listApiTokens: QueryRef<ApiTokensBundle>;
  listOAuthConnections: QueryRef<OAuthConnectionSummary[]>;
  listFunnels: QueryRef<FunnelRecord[]>;
  listIntegrations: QueryRef<IntegrationConnectionStatus[]>;
  listPaymentIntegrations: QueryRef<IntegrationConnectionStatus[]>;
  getBotTrafficSettings: QueryRef<BotTrafficSettingsView>;
  getBotTrafficToken: QueryRef<BotTokenStatus>;
  listImports: QueryRef<ImportRunRecord[]>;
  queryReportWindow: ActionRef<ReportWindowResult>;
  queryFunnel: ActionRef<FunnelWindowResult>;
  queryBotTraffic: ActionRef<BotTrafficWindowResult>;
  queryMentions: ActionRef<MentionsPageResult>;
  queryVisitors: ActionRef<VisitorDirectoryPage>;
  queryVisitorTimelines: ActionRef<Record<string, unknown>>;
  queryVisitorActivity: ActionRef<VisitorActivityHeatmap>;
  queryGoalProperties: ActionRef<GoalPropertiesResult>;
  getDailySummary: ActionRef<DailySummary>;
  getSearchConsoleData: ActionRef<SearchConsoleReport>;
  getRoasData: ActionRef<RoasReport>;
  getDashboardReport: ActionRef<DashboardResult>;
  getPublicDashboard: ActionRef<PublicDashboardResult>;
  getVisitorJourney: ActionRef<VisitorJourneyDossier>;
  getAccountsOverview: ActionRef<AccountsOverviewResult | null>;
  listAccounts: ActionRef<AccountsListResult | null>;
  getPerson360: ActionRef<Person360Dossier | null>;
  lookupVisitorAccounts: ActionRef<Record<string, VisitorAccountSummary> | null>;
  createWebsite: MutationRef<WebsiteRecord>;
  updatePreferences: MutationRef<OperatorPreferences>;
  rotatePublicShareToken: MutationRef<PlaintextResult>;
  saveGoalDefinitions: MutationRef<WebsiteRecord>;
  resetGoalDefinition: MutationRef<WebsiteRecord>;
  saveFunnels: MutationRef<FunnelsRevisionResult>;
  createNote: MutationRef<NoteRecord>;
  updateNote: MutationRef<NoteRecord>;
  deleteNote: MutationRef<void>;
  deleteAlert: MutationRef<void>;
  createApiToken: MutationRef<ApiTokenCreatedResult>;
  rotateSiteApiKey: MutationRef<ApiTokenCreatedResult>;
  updateApiTokenPermissions: MutationRef<ApiTokenSummary>;
  revokeApiToken: MutationRef<void>;
  revokeOAuthConnection: MutationRef<void>;
  saveBotTrafficSettings: MutationRef<BotTrafficSettingsView>;
  createBotTrafficToken: MutationRef<BotTokenCreatedResult>;
  rotateBotTrafficToken: MutationRef<BotTokenCreatedResult>;
  deleteBotTrafficToken: MutationRef<void>;
  acceptTeamInvitation: MutationRef<AcceptTeamInviteResult>;
  removeTeamMember: MutationRef<void>;
  disconnectIntegration: MutationRef<void>;
  updateWebsite: ActionRef<WebsiteRecord>;
  deleteWebsite: ActionRef<void>;
  seedDemoDataset: ActionRef<SeedDemoResult>;
  startImport: ActionRef<ImportRunRecord>;
  deleteImportRunData: ActionRef<unknown>;
  inviteTeamMember: ActionRef<WebsiteMemberRecord>;
  updateAccountProfile: ActionRef<OperatorIdentity>;
  connectIntegration: ActionRef<IntegrationConnectionStatus>;
  syncIntegration: ActionRef<SyncIntegrationResult>;
  softDeleteGoals: ActionRef<unknown>;
  softDeletePayments: ActionRef<unknown>;
}

export interface ConvexDataFestNodeFunctionRefs {
  saveAlert: ActionRef<AlertView>;
}

export interface CreateConvexDashboardClientOptions {
  client: Pick<ConvexReactClient, "query" | "mutation" | "action" | "watchQuery">;
  functions: ConvexDataFestFunctionRefs;
  nodeFunctions: ConvexDataFestNodeFunctionRefs;
  httpBaseUrl?: string;
}

export class ConvexDashboardClient implements DashboardClient {
  private readonly client: CreateConvexDashboardClientOptions["client"];
  private readonly functions: ConvexDataFestFunctionRefs;
  private readonly nodeFunctions: ConvexDataFestNodeFunctionRefs;
  private readonly httpBaseUrl?: string;

  constructor(options: CreateConvexDashboardClientOptions) {
    this.client = options.client;
    this.functions = options.functions;
    this.nodeFunctions = options.nodeFunctions;
    this.httpBaseUrl = options.httpBaseUrl?.replace(/\/+$/, "");
  }

  private async requestHttpAuth<T>(path: string, init: RequestInit): Promise<T> {
    if (!this.httpBaseUrl) {
      throw createHttpError(
        "Session mutations require host authentication or httpBaseUrl configuration.",
        501,
        "auth_delegated_to_host",
      );
    }
    const res = await fetch(`${this.httpBaseUrl}${path}`, {
      credentials: "include",
      ...init,
      headers: {
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      throw createHttpError(
        errBody?.error || `Auth HTTP request failed (${res.status}).`,
        res.status,
        errBody?.code || "http_auth_failed",
      );
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  getSessionStatus(): Promise<SessionBootstrapStatus> {
    return this.client.query(this.functions.getSessionStatus, {});
  }

  signIn(input: { email: string; password: string }): Promise<SessionBootstrapStatus> {
    return this.requestHttpAuth<SessionBootstrapStatus>("/api/dashboard/auth/sign-in", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async signOut(): Promise<void> {
    await this.requestHttpAuth<void>("/api/dashboard/auth/sign-out", {
      method: "POST",
      body: "{}",
    });
  }

  setupInitialWorkspace(input: OnboardingSetupInput): Promise<{ website: WebsiteRecord }> {
    return this.requestHttpAuth<{ website: WebsiteRecord }>("/api/dashboard/onboarding", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  seedDemoDataset(websiteId?: string): Promise<{ seeded: true; events: number; visitors: number }> {
    return this.client.action(this.functions.seedDemoDataset, { websiteId });
  }

  listWebsites(): Promise<WebsiteWithRole[]> {
    return this.client.query(this.functions.listWebsites, {});
  }

  createWebsite(input: CreateWebsiteInput): Promise<WebsiteRecord> {
    return this.client.mutation(this.functions.createWebsite, { ...input });
  }

  updateWebsite(
    websiteId: string,
    patch: UpdateWebsitePatch,
    expectedRevision?: number,
  ): Promise<WebsiteRecord> {
    return this.client.action(this.functions.updateWebsite, { websiteId, patch, expectedRevision });
  }

  rotatePublicShareToken(websiteId: string): Promise<{ plaintext: string }> {
    return this.client.mutation(this.functions.rotatePublicShareToken, { websiteId });
  }

  async deleteWebsite(websiteId: string): Promise<void> {
    await this.client.action(this.functions.deleteWebsite, { websiteId });
  }

  updatePreferences(
    websiteId: string,
    patch: OperatorPreferencesPatch,
    expectedRevision?: number,
  ): Promise<OperatorPreferences> {
    return this.client.mutation(this.functions.updatePreferences, {
      websiteId,
      patch,
      expectedRevision,
    });
  }

  getDashboardReport(query: ExploreRequest): Promise<DashboardResult> {
    return this.client.action(this.functions.getDashboardReport, { query });
  }

  getPublicDashboard(
    slug: string,
    query: ExploreRequest,
    auth?: { password?: string; shareToken?: string },
  ): Promise<PublicDashboardResult> {
    return this.client.action(this.functions.getPublicDashboard, { slug, query, auth });
  }

  getRealtimeSnapshot(websiteId: string, minutesAgo?: number): Promise<LiveResult> {
    return this.client.query(this.functions.liveRealtime, { websiteId, minutesAgo });
  }

  subscribeRealtimeSnapshot(
    websiteId: string,
    minutesAgo: number,
    onSnapshot: (snapshot: LiveResult) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const watch = this.client.watchQuery(this.functions.liveRealtime, { websiteId, minutesAgo });
    const deliver = () => {
      try {
        const result = watch.localQueryResult();
        if (result !== undefined) {
          onSnapshot(result);
        }
      } catch (err) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    };
    const unsubscribe = watch.onUpdate(deliver);
    deliver();
    return unsubscribe;
  }

  subscribeLiveUpdates(
    websiteId: string,
    kind: "notes" | "alerts" | "websites",
    onChange: () => void,
  ): () => void {
    const watch =
      kind === "notes"
        ? this.client.watchQuery(this.functions.listNotes, { websiteId })
        : kind === "alerts"
          ? this.client.watchQuery(this.functions.listAlerts, { websiteId })
          : this.client.watchQuery(this.functions.listWebsites, {});
    return watch.onUpdate(() => {
      onChange();
    });
  }

  getDailySummary(websiteId: string, from: string, through: string): Promise<DailySummary> {
    return this.client.action(this.functions.getDailySummary, { websiteId, from, through });
  }

  async getHistoricalSeries(
    websiteId: string,
    query: HistoricalSeriesQuery,
  ): Promise<HistoricalSeriesResult> {
    const sites = await this.listWebsites();
    const site = sites.find((s) => s.websiteId === websiteId);
    const timezone = query.timezone || site?.timezone || "UTC";
    const currency = site?.currency || "USD";
    const report = await this.client.action(this.functions.queryReportWindow, {
      websiteId,
      query: {
        websiteId,
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
        timezone,
        currency,
        interval: query.interval,
        filters: query.filters,
      },
    });
    return {
      websiteId,
      timezone,
      currency,
      interval: query.interval,
      series: report.series,
      totals: report.summary,
    };
  }

  async getBreakdowns(
    websiteId: string,
    dimension: BreakdownDimension,
    query: ExploreRequest,
  ): Promise<BreakdownPage> {
    const sites = await this.listWebsites();
    const site = sites.find((s) => s.websiteId === websiteId);
    const report = await this.client.action(this.functions.queryReportWindow, {
      websiteId,
      query: {
        websiteId,
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
        timezone: query.timezone || site?.timezone || "UTC",
        currency: site?.currency || "USD",
        interval: query.interval,
        filters: query.filters,
        fields: [dimension],
        asOf: query.asOf,
      },
    });
    const rows = report.breakdowns?.[dimension] ?? [];
    return {
      dimension,
      rows,
      total: rows.length,
      hasMore: false,
    };
  }

  getGoalProperties(
    websiteId: string,
    eventName: string,
    query: GoalPropertiesQuery,
  ): Promise<GoalPropertiesResult> {
    return this.client.action(this.functions.queryGoalProperties, {
      websiteId,
      query: { ...query, websiteId, eventName },
    });
  }

  saveGoalDefinitions(
    websiteId: string,
    definitions: GoalDefinitionPatch[],
  ): Promise<WebsiteRecord> {
    return this.client.mutation(this.functions.saveGoalDefinitions, { websiteId, definitions });
  }

  resetGoalDefinition(websiteId: string, eventName: string): Promise<WebsiteRecord> {
    return this.client.mutation(this.functions.resetGoalDefinition, { websiteId, eventName });
  }

  async getFunnelResults(
    websiteId: string,
    funnelId: string,
    query: ExploreRequest,
  ): Promise<FunnelResult> {
    const [funnels, sites] = await Promise.all([
      this.client.query(this.functions.listFunnels, { websiteId }),
      this.listWebsites(),
    ]);
    const funnel = funnels.find((f) => f.funnelId === funnelId);
    if (!funnel) {
      throw createHttpError("Funnel not found.", 404, "not_found");
    }
    const site = sites.find((s) => s.websiteId === websiteId);
    const timezone = query.timezone || site?.timezone || "UTC";
    const currency = site?.currency || "USD";
    const steps = JSON.parse(funnel.stepsJson || "[]");
    const result = await this.client.action(this.functions.queryFunnel, {
      websiteId,
      query: {
        websiteId,
        funnelId,
        steps,
        startAt: query.startAt,
        endAtExclusive: query.endAtExclusive,
        timezone,
        currency,
        filters: query.filters,
        asOf: query.asOf,
      },
    });
    return {
      ...result,
      funnel,
      startAt: query.startAt,
      endAtExclusive: query.endAtExclusive,
      timezone,
      currency,
    };
  }

  saveFunnels(
    websiteId: string,
    funnels: ExploreFunnel[],
    expectedRevision: number,
  ): Promise<{ revision: number }> {
    return this.client.mutation(this.functions.saveFunnels, {
      websiteId,
      funnels,
      expectedRevision,
    });
  }

  listVisitors(websiteId: string, query: VisitorListQuery): Promise<VisitorDirectoryPage> {
    return this.client.action(this.functions.queryVisitors, {
      websiteId,
      query: { ...query, websiteId },
    });
  }

  getVisitorJourney(websiteId: string, visitorId: string): Promise<VisitorJourneyDossier> {
    return this.client.action(this.functions.getVisitorJourney, { websiteId, visitorId });
  }

  getVisitorActivity(
    websiteId: string,
    query: {
      visitorId: string;
      startAt: number;
      endAtExclusive: number;
      timezone: string;
      asOf?: number;
    },
  ): Promise<VisitorActivityHeatmap> {
    return this.client.action(this.functions.queryVisitorActivity, { websiteId, query });
  }

  async getBotTraffic(websiteId: string, query: BotTrafficQuery): Promise<BotTrafficResult> {
    const sites = await this.listWebsites();
    const site = sites.find((s) => s.websiteId === websiteId);
    const result = await this.client.action(this.functions.queryBotTraffic, {
      websiteId,
      query: { ...query, websiteId },
    });
    return {
      ...result,
      websiteId,
      domain: site?.domain ?? "",
      timezone: query.timezone || site?.timezone || "UTC",
      interval: query.interval,
    };
  }

  listNotes(websiteId: string, startAt: number, endAt: number): Promise<NoteRecord[]> {
    return this.client.query(this.functions.listNotes, { websiteId, startAt, endAt });
  }

  listMentions(
    websiteId: string,
    opts?: {
      startAt?: number;
      endAtExclusive?: number;
      platform?: "x" | "reddit";
      limit?: number;
      offset?: number;
    },
  ): Promise<{ rows: MentionRecord[]; total: number; hasMore: boolean }> {
    return this.client.action(this.functions.queryMentions, {
      websiteId,
      query: {
        websiteId,
        ...(opts ?? {}),
      },
    });
  }

  createNote(websiteId: string, input: { text: string; timestamp: number }): Promise<NoteRecord> {
    return this.client.mutation(this.functions.createNote, { websiteId, ...input });
  }

  updateNote(
    websiteId: string,
    noteId: string,
    patch: { text?: string; timestamp?: number },
  ): Promise<NoteRecord> {
    return this.client.mutation(this.functions.updateNote, { websiteId, noteId, ...patch });
  }

  async deleteNote(websiteId: string, noteId: string): Promise<void> {
    await this.client.mutation(this.functions.deleteNote, { websiteId, noteId });
  }

  listAlerts(
    websiteId: string,
  ): Promise<{ alerts: AlertView[]; history: AlertHistoryView[] }> {
    return this.client.query(this.functions.listAlerts, { websiteId });
  }

  saveAlert(websiteId: string, input: SaveAlertInput): Promise<AlertView> {
    return this.client.action(this.nodeFunctions.saveAlert, { websiteId, input });
  }

  async deleteAlert(websiteId: string, alertId: string): Promise<void> {
    await this.client.mutation(this.functions.deleteAlert, { websiteId, alertId });
  }

  listApiTokens(websiteId: string): Promise<ApiTokensBundle> {
    return this.client.query(this.functions.listApiTokens, { websiteId });
  }

  createApiToken(
    websiteId: string,
    input: CreateApiTokenUiInput,
  ): Promise<{ token: ApiTokenSummary; plaintext: string }> {
    return this.client.mutation(this.functions.createApiToken, { websiteId, ...input });
  }

  rotateSiteApiKey(
    websiteId: string,
    tokenId: string,
  ): Promise<{ token: ApiTokenSummary; plaintext: string }> {
    return this.client.mutation(this.functions.rotateSiteApiKey, { websiteId, tokenId });
  }

  updateApiTokenPermissions(tokenId: string, permissions: string[]): Promise<ApiTokenSummary> {
    return this.client.mutation(this.functions.updateApiTokenPermissions, {
      tokenId,
      permissions,
    });
  }

  async revokeApiToken(websiteId: string, tokenId: string): Promise<void> {
    await this.client.mutation(this.functions.revokeApiToken, { websiteId, tokenId });
  }

  listOAuthConnections(): Promise<OAuthConnectionSummary[]> {
    return this.client.query(this.functions.listOAuthConnections, {});
  }

  async revokeOAuthConnection(connectionId: string): Promise<void> {
    await this.client.mutation(this.functions.revokeOAuthConnection, { connectionId });
  }

  getOAuthConsentPreview(params: {
    clientId: string;
    redirectUri?: string;
  }): Promise<OAuthConsentPreview> {
    const search = new URLSearchParams({ client_id: params.clientId });
    if (params.redirectUri) {
      search.set("redirect_uri", params.redirectUri);
    }
    return this.requestHttpAuth<OAuthConsentPreview>(
      `/api/dashboard/oauth/preview?${search.toString()}`,
      {
        method: "GET",
        cache: "no-store",
      },
    );
  }

  approveOAuthConsent(
    input: OAuthAuthorizeApprovalInput,
  ): Promise<OAuthAuthorizeApprovalResult> {
    return this.requestHttpAuth<OAuthAuthorizeApprovalResult>("/api/oauth/authorize", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  getBotTrafficSettings(websiteId: string): Promise<BotTrafficSettingsView> {
    return this.client.query(this.functions.getBotTrafficSettings, { websiteId });
  }

  saveBotTrafficSettings(
    websiteId: string,
    patch: BotTrafficSettingsPatch,
  ): Promise<BotTrafficSettingsView> {
    return this.client.mutation(this.functions.saveBotTrafficSettings, { websiteId, patch });
  }

  getBotTrafficToken(websiteId: string): Promise<BotTokenStatus> {
    return this.client.query(this.functions.getBotTrafficToken, { websiteId });
  }

  createBotTrafficToken(
    websiteId: string,
  ): Promise<{ status: BotTokenStatus; plaintext: string }> {
    return this.client.mutation(this.functions.createBotTrafficToken, { websiteId });
  }

  rotateBotTrafficToken(
    websiteId: string,
  ): Promise<{ status: BotTokenStatus; plaintext: string }> {
    return this.client.mutation(this.functions.rotateBotTrafficToken, { websiteId });
  }

  async deleteBotTrafficToken(websiteId: string): Promise<void> {
    await this.client.mutation(this.functions.deleteBotTrafficToken, { websiteId });
  }

  updateAccountProfile(patch: {
    name?: string | null;
    imageUrl?: string | null;
  }): Promise<OperatorIdentity> {
    return this.client.action(this.functions.updateAccountProfile, patch);
  }

  listTeamMembers(websiteId: string): Promise<WebsiteMemberRecord[]> {
    return this.client.query(this.functions.listTeamMembers, { websiteId });
  }

  inviteTeamMember(
    websiteId: string,
    input: { email: string; role?: "member" | "viewer" },
  ): Promise<WebsiteMemberRecord> {
    return this.client.action(this.functions.inviteTeamMember, { websiteId, ...input });
  }

  acceptTeamInvitation(
    token: string,
  ): Promise<{ websiteId: string; role: "member" | "viewer" }> {
    return this.client.mutation(this.functions.acceptTeamInvitation, { token });
  }

  async removeTeamMember(websiteId: string, userIdOrEmail: string): Promise<void> {
    await this.client.mutation(this.functions.removeTeamMember, { websiteId, userIdOrEmail });
  }

  listIntegrations(
    websiteId: string,
    filter?: { category?: "payment" | "source" },
  ): Promise<IntegrationConnectionStatus[]> {
    return this.client.query(this.functions.listIntegrations, {
      websiteId,
      category: filter?.category,
    });
  }

  listPaymentIntegrations(websiteId: string): Promise<IntegrationConnectionStatus[]> {
    return this.client.query(this.functions.listPaymentIntegrations, { websiteId });
  }

  connectIntegration(
    websiteId: string,
    provider: IntegrationProviderId,
    payload: Record<string, string>,
  ): Promise<IntegrationConnectionStatus> {
    return this.client.action(this.functions.connectIntegration, {
      websiteId,
      provider,
      credentials: payload,
    });
  }

  async disconnectIntegration(websiteId: string, provider: IntegrationProviderId): Promise<void> {
    await this.client.mutation(this.functions.disconnectIntegration, { websiteId, provider });
  }

  syncIntegration(
    websiteId: string,
    provider: IntegrationProviderId,
    opts?: { sinceMs?: number; from?: string; through?: string },
  ): Promise<{ syncedCount: number; status: string }> {
    return this.client.action(this.functions.syncIntegration, {
      websiteId,
      provider,
      ...(opts ?? {}),
    });
  }

  getSearchConsoleData(
    websiteId: string,
    query: SearchConsoleQuery,
  ): Promise<SearchConsoleReport> {
    return this.client.action(this.functions.getSearchConsoleData, { websiteId, query });
  }

  getRoasData(websiteId: string, query: RoasQuery): Promise<RoasReport> {
    return this.client.action(this.functions.getRoasData, { websiteId, query });
  }

  startImport(websiteId: string, input: ImportStartInput): Promise<ImportRunRecord> {
    return this.client.action(this.functions.startImport, {
      websiteId,
      source: input.source,
      payloadJson: input.payloadJson,
      csvText: input.csvText,
      zipBase64: input.zipBase64,
      currency: input.currency,
      resumeRunId: input.resumeRunId,
      dryRun: input.dryRun,
    });
  }

  listImports(websiteId: string): Promise<ImportRunRecord[]> {
    return this.client.query(this.functions.listImports, { websiteId });
  }

  async rollbackImport(websiteId: string, runId: string): Promise<void> {
    await this.client.action(this.functions.deleteImportRunData, {
      websiteId,
      importRunId: runId,
    });
  }

  getAccountsOverview(
    websiteId: string,
    query: AccountsOverviewQuery,
  ): Promise<AccountsOverviewResult | null> {
    return this.client.action(this.functions.getAccountsOverview, { websiteId, query });
  }

  listAccounts(
    websiteId: string,
    query: AccountsListQuery,
  ): Promise<AccountsListResult | null> {
    return this.client.action(this.functions.listAccounts, { websiteId, query });
  }

  getPerson360(
    websiteId: string,
    query: { accountId?: string; email?: string; visitorId?: string },
  ): Promise<Person360Dossier | null> {
    return this.client.action(this.functions.getPerson360, { websiteId, query });
  }

  lookupVisitorAccounts(
    websiteId: string,
    visitorIds: string[],
  ): Promise<Record<string, VisitorAccountSummary> | null> {
    return this.client.action(this.functions.lookupVisitorAccounts, { websiteId, visitorIds });
  }
}

export function createConvexDashboardClient(
  options: CreateConvexDashboardClientOptions,
): ConvexDashboardClient {
  return new ConvexDashboardClient(options);
}
