import type {
  AccountsListQuery,
  AccountsListResult,
  AccountsOverviewQuery,
  AccountsOverviewResult,
  AlertHistoryView,
  AlertView,
  ApiTokenRecord,
  ApiTokenSummary,
  ApiTokensBundle,
  BotTokenStatus,
  BotTrafficQuery,
  BotTrafficResult,
  BotTrafficSettingsPatch,
  BotTrafficSettingsView,
  BreakdownDimension,
  BreakdownItem,
  BreakdownPage,
  CreateApiTokenUiInput,
  CreateWebsiteInput,
  DailySummary,
  DashboardClient,
  DashboardResult,
  ExploreFunnel,
  ExploreRequest,
  FunnelResult,
  GoalDefinitionPatch,
  GoalPropertiesQuery,
  GoalPropertiesResult,
  HistoricalSeriesQuery,
  HistoricalSeriesResult,
  ImportRunRecord,
  ImportStartInput,
  IntegrationConnectionRecord,
  IntegrationConnectionStatus,
  IntegrationProviderId,
  LiveResult,
  MentionRecord,
  NoteRecord,
  NoteSource,
  OAuthConnectionSummary,
  OnboardingSetupInput,
  OperatorIdentity,
  OperatorPreferences,
  OperatorPreferencesPatch,
  Person360Dossier,
  PublicDashboardResult,
  RoasQuery,
  RoasReport,
  SaveAlertInput,
  SearchConsoleQuery,
  SearchConsoleReport,
  SessionBootstrapStatus,
  ThresholdCondition,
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

export type WebSessionBootstrapStatus = SessionBootstrapStatus & {
  needsInitialOwnerSetup?: boolean;
};

export type OAuthConsentPreview = {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  allowedScopes: string[];
};

export type DashboardHttpError = Error & {
  status?: number;
  code?: string;
  requiresPassword?: boolean;
};

function createClientError(
  message: string,
  status: number,
  code?: string,
  requiresPassword?: boolean,
): DashboardHttpError {
  return Object.assign(new Error(message), {
    status,
    ...(code ? { code } : {}),
    ...(requiresPassword ? { requiresPassword: true } : {}),
  });
}

function parseJsonStringArray(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw?: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function normalizeTokenSummary(raw: ApiTokenRecord | ApiTokenSummary): ApiTokenSummary {
  const rec = raw as ApiTokenRecord & Partial<ApiTokenSummary>;
  return {
    id: rec.id,
    scope: rec.scope,
    websiteId: rec.websiteId ?? null,
    websiteIds: Array.isArray(rec.websiteIds)
      ? rec.websiteIds
      : parseJsonStringArray(rec.websiteIdsJson),
    permissions: Array.isArray(rec.permissions)
      ? rec.permissions
      : parseJsonStringArray(rec.permissionsJson),
    name: rec.name ?? null,
    keyPrefix: rec.keyPrefix,
    displayKey: rec.displayKey,
    createdByUserId: rec.createdByUserId,
    createdAt: rec.createdAt,
    lastUsedAt: rec.lastUsedAt ?? null,
    usageCount: rec.usageCount ?? 0,
  };
}

function normalizeAlertFilters(raw: unknown): Record<string, string> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      return normalizeAlertFilters(JSON.parse(raw));
    } catch {
      return {};
    }
  }
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const item of raw) {
      if (item && typeof item === "object") {
        const entry = item as Record<string, unknown>;
        if (typeof entry.dimension === "string" && typeof entry.value === "string") {
          out[entry.dimension] = entry.value;
        }
      }
    }
    return out;
  }
  if (typeof raw === "object") {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  }
  return {};
}

function parseThresholdCondition(raw: unknown): ThresholdCondition | null {
  const obj =
    raw && typeof raw === "object"
      ? (raw as Record<string, unknown>)
      : typeof raw === "string" && raw
        ? parseJsonObject(raw)
        : null;
  if (!obj) return null;
  const metric = obj.metric;
  const operator = obj.operator;
  const value = obj.value;
  const windowMinutes = obj.windowMinutes;
  if (
    (metric !== "visitors" &&
      metric !== "pageviews" &&
      metric !== "revenue" &&
      metric !== "payments" &&
      metric !== "goals") ||
    (operator !== "gt" && operator !== "gte" && operator !== "lt" && operator !== "lte") ||
    typeof value !== "number" ||
    typeof windowMinutes !== "number"
  ) {
    return null;
  }
  return {
    metric,
    operator,
    value,
    windowMinutes,
  };
}

function normalizeAlertView(raw: Record<string, unknown>): AlertView {
  const goalNames = Array.isArray(raw.goalNames)
    ? (raw.goalNames as string[])
    : parseJsonStringArray(typeof raw.goalNamesJson === "string" ? raw.goalNamesJson : null);
  const recipients = Array.isArray(raw.recipients)
    ? (raw.recipients as string[])
    : parseJsonStringArray(typeof raw.recipientsJson === "string" ? raw.recipientsJson : null);
  const threshold = parseThresholdCondition(raw.threshold ?? raw.thresholdJson);
  return {
    alertId: String(raw.alertId ?? ""),
    name: String(raw.name ?? ""),
    trigger: raw.trigger as AlertView["trigger"],
    goalNames,
    threshold,
    filters: normalizeAlertFilters(raw.filters ?? raw.filtersJson),
    destinationType: raw.destinationType as AlertView["destinationType"],
    recipients,
    webhookUrl: typeof raw.webhookUrl === "string" ? raw.webhookUrl : null,
    subject: typeof raw.subject === "string" ? raw.subject : null,
    message: String(raw.message ?? ""),
    enabled: raw.enabled !== false,
    revision: Number(raw.revision ?? 0),
    triggerCount: Number(raw.triggerCount ?? 0),
    deliveryCount: Number(raw.deliveryCount ?? 0),
    sentCount: Number(raw.sentCount ?? 0),
    failedCount: Number(raw.failedCount ?? 0),
    monthlyCount: Number(raw.monthlyCount ?? 0),
    dailyCount: Number(raw.dailyCount ?? 0),
    lastTriggeredAt: typeof raw.lastTriggeredAt === "number" ? raw.lastTriggeredAt : null,
    lastError: typeof raw.lastError === "string" ? raw.lastError : null,
    createdAt: Number(raw.createdAt ?? 0),
    updatedAt: Number(raw.updatedAt ?? 0),
  };
}

function normalizeIntegrationStatus(
  raw: IntegrationConnectionRecord & Partial<IntegrationConnectionStatus>,
): IntegrationConnectionStatus {
  const cfgObj = raw.config ?? parseJsonObject(raw.configJson);
  const config: Record<string, string> = {};
  for (const [k, v] of Object.entries(cfgObj)) {
    if (typeof v === "string") config[k] = v;
  }
  return {
    provider: raw.provider,
    category: raw.category,
    connected: Boolean(raw.connected),
    currency: raw.currency ?? null,
    keyExpiresAt: raw.keyExpiresAt ?? null,
    lastSyncedAt: raw.lastSyncedAt ?? null,
    lastSyncStatus: raw.lastSyncStatus ?? null,
    lastSyncError: raw.lastSyncError ?? null,
    config,
  };
}

function isoRangeParams(startAt: number, endAtExclusive: number): {
  startAt: string;
  endAt: string;
} {
  const safeEnd = Math.max(startAt, endAtExclusive - 1);
  return {
    startAt: new Date(startAt).toISOString(),
    endAt: new Date(safeEnd).toISOString(),
  };
}

export class FetchDashboardClient implements DashboardClient {
  private readonly baseUrl: string;

  constructor(baseUrl = "") {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers = new Headers(init.headers);
    if (init.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const res = await fetch(url, {
      ...init,
      headers,
      credentials: "include",
    });
    const text = await res.text();
    let parsed: unknown = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { error: text };
      }
    }
    const errRecord =
      parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    if (!res.ok) {
      const msg =
        typeof errRecord.error === "string"
          ? errRecord.error
          : typeof errRecord.error_description === "string"
            ? errRecord.error_description
            : `Request failed with status ${res.status}.`;
      const code = typeof errRecord.code === "string" ? errRecord.code : undefined;
      const requiresPassword =
        errRecord.requiresPassword === true || code === "password_required";
      throw createClientError(msg, res.status, code, requiresPassword);
    }
    return parsed as T;
  }

  async getSessionStatus(): Promise<WebSessionBootstrapStatus> {
    return this.requestJson<WebSessionBootstrapStatus>("/api/dashboard/bootstrap", {
      method: "GET",
      cache: "no-store",
    });
  }

  async signIn(input: {
    email: string;
    password: string;
  }): Promise<WebSessionBootstrapStatus> {
    return this.requestJson<WebSessionBootstrapStatus>("/api/dashboard/auth/sign-in", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async signUpInitialOwner(input: {
    email: string;
    password: string;
    name?: string;
  }): Promise<WebSessionBootstrapStatus> {
    return this.requestJson<WebSessionBootstrapStatus>("/api/dashboard/auth/sign-up", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async signOut(): Promise<void> {
    await this.requestJson<{ ok: boolean }>("/api/dashboard/auth/sign-out", {
      method: "POST",
    });
  }

  async setupInitialWorkspace(
    input: OnboardingSetupInput,
  ): Promise<{ website: WebsiteRecord }> {
    return this.requestJson<{ website: WebsiteRecord }>("/api/dashboard/onboarding", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async seedDemoDataset(
    websiteId?: string,
  ): Promise<{ seeded: true; events: number; visitors: number }> {
    const raw = await this.requestJson<{
      seeded: true;
      eventCount?: number;
      visitorCount?: number;
      events?: number;
      visitors?: number;
    }>("/api/dashboard/seed", {
      method: "POST",
      body: JSON.stringify(websiteId ? { websiteId } : {}),
    });
    return {
      seeded: true,
      events: raw.events ?? raw.eventCount ?? 0,
      visitors: raw.visitors ?? raw.visitorCount ?? 0,
    };
  }

  async listWebsites(): Promise<WebsiteWithRole[]> {
    const res = await this.requestJson<{ websites: WebsiteWithRole[] }>(
      "/api/dashboard/websites",
      { method: "GET", cache: "no-store" },
    );
    return res.websites;
  }

  async createWebsite(input: CreateWebsiteInput): Promise<WebsiteRecord> {
    const res = await this.requestJson<{ website: WebsiteRecord }>(
      "/api/dashboard/websites",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.website;
  }

  async updateWebsite(
    websiteId: string,
    patch: UpdateWebsitePatch,
    expectedRevision?: number,
  ): Promise<WebsiteRecord> {
    const body: Record<string, unknown> = { ...patch };
    if (expectedRevision !== undefined) {
      body.expectedRevision = expectedRevision;
    }
    if (typeof patch.allowedHostnamesJson === "string") {
      body.allowedHostnames = parseJsonStringArray(patch.allowedHostnamesJson);
    }
    if (typeof patch.exclusionsJson === "string") {
      body.exclusions = parseJsonObject(patch.exclusionsJson);
    }
    const res = await this.requestJson<{ website: WebsiteRecord }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
    );
    return res.website;
  }

  async rotatePublicShareToken(websiteId: string): Promise<{ plaintext: string }> {
    return this.requestJson<{ plaintext: string }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/share-token`,
      { method: "POST" },
    );
  }

  async deleteWebsite(websiteId: string): Promise<void> {
    await this.requestJson<{ deleted: boolean }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}`,
      { method: "DELETE" },
    );
  }

  async updatePreferences(
    websiteId: string,
    patch: OperatorPreferencesPatch,
    expectedRevision?: number,
  ): Promise<OperatorPreferences> {
    const res = await this.requestJson<{ preferences: OperatorPreferences }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/preferences`,
      {
        method: "PATCH",
        body: JSON.stringify({
          preferences: patch,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        }),
      },
    );
    return res.preferences;
  }

  async getDashboardReport(query: ExploreRequest): Promise<DashboardResult> {
    return this.requestJson<DashboardResult>(
      `/api/dashboard/websites/${encodeURIComponent(query.websiteId)}/report`,
      {
        method: "POST",
        body: JSON.stringify(query),
      },
    );
  }

  async getPublicDashboard(
    slug: string,
    query: ExploreRequest,
    auth?: { password?: string; shareToken?: string },
  ): Promise<PublicDashboardResult> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      startAt: range.startAt,
      endAt: range.endAt,
      timezone: query.timezone,
      interval: query.interval,
    });
    if (query.comparison) {
      const comp = isoRangeParams(query.comparison.startAt, query.comparison.endAtExclusive);
      params.set("comparisonStartAt", comp.startAt);
      params.set("comparisonEndAt", comp.endAt);
    }
    if (query.filters && query.filters.length > 0) {
      params.set("filters", JSON.stringify(query.filters));
    }
    if (query.asOf !== undefined) {
      params.set("asOf", String(query.asOf));
    }
    const headers: Record<string, string> = {};
    if (auth?.password) {
      headers["x-public-password"] = auth.password;
    }
    if (auth?.shareToken) {
      headers["x-share-token"] = auth.shareToken;
    }
    return this.requestJson<PublicDashboardResult>(
      `/api/dashboard/public/${encodeURIComponent(slug)}?${params.toString()}`,
      { method: "GET", headers, cache: "no-store" },
    );
  }

  async getRealtimeSnapshot(
    websiteId: string,
    minutesAgo = 10,
  ): Promise<LiveResult> {
    return this.requestJson<LiveResult>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/realtime?minutes=${encodeURIComponent(String(minutesAgo))}`,
      { method: "GET", cache: "no-store" },
    );
  }

  subscribeRealtimeSnapshot(
    websiteId: string,
    minutesAgo: number,
    onSnapshot: (snapshot: LiveResult) => void,
    onError?: (error: Error) => void,
  ): () => void {
    let closed = false;
    let source: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let errorCount = 0;

    const startPollingFallback = () => {
      if (closed || pollTimer !== null) return;
      if (source) {
        source.close();
        source = null;
      }
      const tick = () => {
        if (closed) return;
        this.getRealtimeSnapshot(websiteId, minutesAgo)
          .then((snap) => {
            if (!closed) onSnapshot(snap);
          })
          .catch((err) => {
            if (!closed && onError) {
              onError(err instanceof Error ? err : new Error("Realtime snapshot failed."));
            }
          });
      };
      tick();
      pollTimer = setInterval(tick, 15_000);
    };

    if (typeof EventSource === "undefined") {
      startPollingFallback();
    } else {
      const streamUrl = `${this.baseUrl}/api/dashboard/websites/${encodeURIComponent(websiteId)}/realtime/stream?minutes=${encodeURIComponent(String(minutesAgo))}`;
      source = new EventSource(streamUrl, { withCredentials: true });
      source.addEventListener("snapshot", (ev) => {
        if (closed) return;
        errorCount = 0;
        try {
          const parsed = JSON.parse((ev as MessageEvent<string>).data) as LiveResult;
          onSnapshot(parsed);
        } catch (err) {
          if (onError) {
            onError(err instanceof Error ? err : new Error("Malformed realtime event."));
          }
        }
      });
      source.onerror = () => {
        if (closed) return;
        errorCount += 1;
        if (errorCount >= 3) {
          startPollingFallback();
        }
      };
    }

    return () => {
      closed = true;
      if (source) {
        source.close();
        source = null;
      }
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };
  }

  subscribeLiveUpdates(
    _websiteId: string,
    _kind: "notes" | "alerts" | "websites",
    onChange: () => void,
  ): () => void {
    const timer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        onChange();
      }
    }, 20_000);
    return () => clearInterval(timer);
  }

  async getDailySummary(
    websiteId: string,
    from: string,
    through: string,
  ): Promise<DailySummary> {
    const params = new URLSearchParams({ start: from, end: through });
    const raw = await this.requestJson<DailySummary>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/daily?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
    const days = raw.days.map((d) => ({
      ...d,
      grossMinor: d.grossMinor ?? d.netFlowMinor,
      refundsMinor: d.refundsMinor ?? 0,
    }));
    const totals = raw.totals ?? {
      visitors: days.reduce((s, d) => s + d.visitors, 0),
      sessions: days.reduce((s, d) => s + d.sessions, 0),
      pageviews: days.reduce((s, d) => s + d.pageviews, 0),
      payments: days.reduce((s, d) => s + d.payments, 0),
      grossMinor: days.reduce((s, d) => s + d.grossMinor, 0),
      refundsMinor: days.reduce((s, d) => s + d.refundsMinor, 0),
      netFlowMinor: days.reduce((s, d) => s + d.netFlowMinor, 0),
    };
    return {
      websiteId: raw.websiteId,
      timezone: raw.timezone,
      currency: raw.currency,
      days,
      totals,
    };
  }

  async getHistoricalSeries(
    websiteId: string,
    query: HistoricalSeriesQuery,
  ): Promise<HistoricalSeriesResult> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      startAt: range.startAt,
      endAt: range.endAt,
      timezone: query.timezone,
      interval: query.interval,
    });
    if (query.filters && query.filters.length > 0) {
      params.set("filters", JSON.stringify(query.filters));
    }
    const raw = await this.requestJson<{
      summary: HistoricalSeriesResult["totals"];
      series: HistoricalSeriesResult["series"];
      totals?: HistoricalSeriesResult["totals"];
      currency?: string;
    }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/history?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
    return {
      websiteId,
      timezone: query.timezone,
      currency: raw.currency ?? "USD",
      interval: query.interval,
      series: raw.series ?? [],
      totals: raw.totals ?? raw.summary,
    };
  }

  async getBreakdowns(
    websiteId: string,
    dimension: BreakdownDimension,
    query: ExploreRequest,
  ): Promise<BreakdownPage> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      dimension,
      startAt: range.startAt,
      endAt: range.endAt,
      timezone: query.timezone,
    });
    if (query.filters && query.filters.length > 0) {
      params.set("filters", JSON.stringify(query.filters));
    }
    if (query.asOf !== undefined) {
      params.set("asOf", String(query.asOf));
    }
    const raw = await this.requestJson<{
      dimension: BreakdownDimension;
      items?: BreakdownItem[];
      rows?: BreakdownItem[];
      total?: number;
      hasMore?: boolean;
    }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/breakdowns?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
    const rows = raw.rows ?? raw.items ?? [];
    return {
      dimension: raw.dimension ?? dimension,
      rows,
      total: raw.total ?? rows.length,
      hasMore: raw.hasMore ?? false,
    };
  }

  async getGoalProperties(
    websiteId: string,
    eventName: string,
    query: GoalPropertiesQuery,
  ): Promise<GoalPropertiesResult> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      eventName,
      startAt: range.startAt,
      endAt: range.endAt,
      timezone: query.timezone,
      limit: String(query.limit),
      offset: String(query.offset),
    });
    if (query.propertyName) {
      params.set("propertyName", query.propertyName);
    }
    if (query.filters && query.filters.length > 0) {
      params.set("filters", JSON.stringify(query.filters));
    }
    return this.requestJson<GoalPropertiesResult>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/goals/properties?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
  }

  async saveGoalDefinitions(
    websiteId: string,
    definitions: GoalDefinitionPatch[],
  ): Promise<WebsiteRecord> {
    const res = await this.requestJson<{ website: WebsiteRecord }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/goals/definitions`,
      {
        method: "PATCH",
        body: JSON.stringify({ definitions }),
      },
    );
    return res.website;
  }

  async resetGoalDefinition(
    websiteId: string,
    eventName: string,
  ): Promise<WebsiteRecord> {
    const res = await this.requestJson<{ website: WebsiteRecord }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/goals/definitions?eventName=${encodeURIComponent(eventName)}`,
      { method: "DELETE" },
    );
    return res.website;
  }

  async getFunnelResults(
    websiteId: string,
    funnelId: string,
    query: ExploreRequest,
  ): Promise<FunnelResult> {
    return this.requestJson<FunnelResult>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/funnels/${encodeURIComponent(funnelId)}/results`,
      {
        method: "POST",
        body: JSON.stringify(query),
      },
    );
  }

  async saveFunnels(
    websiteId: string,
    funnels: ExploreFunnel[],
    expectedRevision: number,
  ): Promise<{ revision: number }> {
    return this.requestJson<{ revision: number }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/funnels`,
      {
        method: "PUT",
        body: JSON.stringify({ funnels, expectedRevision }),
      },
    );
  }

  async listVisitors(
    websiteId: string,
    query: VisitorListQuery,
  ): Promise<VisitorDirectoryPage> {
    return this.requestJson<VisitorDirectoryPage>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/visitors/query`,
      {
        method: "POST",
        body: JSON.stringify(query),
      },
    );
  }

  async getVisitorJourney(
    websiteId: string,
    visitorId: string,
  ): Promise<VisitorJourneyDossier> {
    return this.requestJson<VisitorJourneyDossier>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/visitors/${encodeURIComponent(visitorId)}/journey`,
      { method: "GET", cache: "no-store" },
    );
  }

  async getVisitorActivity(
    websiteId: string,
    query: {
      visitorId: string;
      startAt: number;
      endAtExclusive: number;
      timezone: string;
      asOf?: number;
    },
  ): Promise<VisitorActivityHeatmap> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      startAt: range.startAt,
      endAt: range.endAt,
      timezone: query.timezone,
    });
    return this.requestJson<VisitorActivityHeatmap>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/visitors/${encodeURIComponent(query.visitorId)}/activity?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
  }

  async getBotTraffic(
    websiteId: string,
    query: BotTrafficQuery,
  ): Promise<BotTrafficResult> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      startAt: range.startAt,
      endAt: range.endAt,
      timezone: query.timezone,
      interval: query.interval,
    });
    if (query.category) params.set("category", query.category);
    if (query.verification) params.set("verification", query.verification);
    if (query.company) params.set("company", query.company);
    if (query.crawlerId) params.set("crawlerId", query.crawlerId);
    if (query.pages) params.set("pages", "true");
    if (query.pageSearch) params.set("pageSearch", query.pageSearch);
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    if (query.offset !== undefined) params.set("offset", String(query.offset));
    return this.requestJson<BotTrafficResult>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/bot-traffic?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
  }

  async listNotes(
    websiteId: string,
    startAt: number,
    endAt: number,
    source?: NoteSource,
  ): Promise<NoteRecord[]> {
    const range = isoRangeParams(startAt, endAt);
    const params = new URLSearchParams({
      startAt: range.startAt,
      endAt: range.endAt,
    });
    if (source) params.set("source", source);
    const res = await this.requestJson<{ notes: NoteRecord[] }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/notes?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
    return res.notes;
  }

  async listMentions(
    websiteId: string,
    query: {
      startAt: number;
      endAtExclusive: number;
      platform?: "x" | "reddit";
      search?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<{ rows: MentionRecord[]; total: number; hasMore: boolean }> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      startAt: range.startAt,
      endAt: range.endAt,
      limit: String(query.limit ?? 100),
      offset: String(query.offset ?? 0),
    });
    if (query.platform) params.set("platform", query.platform);
    if (query.search) params.set("search", query.search);
    return this.requestJson<{ rows: MentionRecord[]; total: number; hasMore: boolean }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/mentions?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
  }

  async createNote(
    websiteId: string,
    input: { text: string; timestamp: number },
  ): Promise<NoteRecord> {
    const res = await this.requestJson<{ note: NoteRecord }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/notes`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.note;
  }

  async updateNote(
    websiteId: string,
    noteId: string,
    patch: { text?: string; timestamp?: number },
  ): Promise<NoteRecord> {
    const res = await this.requestJson<{ note: NoteRecord }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/notes/${encodeURIComponent(noteId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
    return res.note;
  }

  async deleteNote(websiteId: string, noteId: string): Promise<void> {
    await this.requestJson<{ deleted: boolean }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/notes/${encodeURIComponent(noteId)}`,
      { method: "DELETE" },
    );
  }

  async listAlerts(
    websiteId: string,
  ): Promise<{ alerts: AlertView[]; history: AlertHistoryView[] }> {
    const raw = await this.requestJson<{
      alerts: Array<Record<string, unknown>>;
      history: AlertHistoryView[];
    }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/alerts`,
      { method: "GET", cache: "no-store" },
    );
    return {
      alerts: (raw.alerts ?? []).map(normalizeAlertView),
      history: raw.history ?? [],
    };
  }

  async saveAlert(websiteId: string, input: SaveAlertInput): Promise<AlertView> {
    const body = {
      alertId: input.alertId,
      name: input.name,
      trigger: input.trigger,
      goalNames: parseJsonStringArray(input.goalNamesJson),
      threshold: input.thresholdJson ? parseJsonObject(input.thresholdJson) : null,
      filters: normalizeAlertFilters(input.filtersJson),
      destinationType: input.destinationType,
      recipients: parseJsonStringArray(input.recipientsJson),
      webhookUrl: input.webhookUrl ?? null,
      webhookSecret: input.webhookSecretEncrypted ?? null,
      subject: input.subject ?? null,
      message: input.message,
      enabled: input.enabled,
    };
    const res = await this.requestJson<{ alert: Record<string, unknown> }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/alerts`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
    return normalizeAlertView(res.alert);
  }

  async deleteAlert(websiteId: string, alertId: string): Promise<void> {
    await this.requestJson<{ deleted: boolean }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/alerts/${encodeURIComponent(alertId)}`,
      { method: "DELETE" },
    );
  }

  async listApiTokens(websiteId: string): Promise<ApiTokensBundle> {
    const raw = await this.requestJson<{
      accountTokens: ApiTokenRecord[];
      siteKeys: ApiTokenRecord[];
    }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/tokens`,
      { method: "GET", cache: "no-store" },
    );
    return {
      accountTokens: (raw.accountTokens ?? []).map(normalizeTokenSummary),
      siteKeys: (raw.siteKeys ?? []).map(normalizeTokenSummary),
    };
  }

  async createApiToken(
    websiteId: string,
    input: CreateApiTokenUiInput,
  ): Promise<{ token: ApiTokenSummary; plaintext: string }> {
    const res = await this.requestJson<{
      token: ApiTokenRecord;
      plaintext: string;
    }>(`/api/dashboard/websites/${encodeURIComponent(websiteId)}/tokens`, {
      method: "POST",
      body: JSON.stringify(input),
    });
    return {
      token: normalizeTokenSummary(res.token),
      plaintext: res.plaintext,
    };
  }

  async rotateSiteApiKey(
    websiteId: string,
    tokenId: string,
  ): Promise<{ token: ApiTokenSummary; plaintext: string }> {
    const res = await this.requestJson<{
      token: ApiTokenRecord;
      plaintext: string;
    }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/tokens/${encodeURIComponent(tokenId)}/rotate`,
      { method: "POST" },
    );
    return {
      token: normalizeTokenSummary(res.token),
      plaintext: res.plaintext,
    };
  }

  async updateApiTokenPermissions(
    tokenId: string,
    permissions: string[],
  ): Promise<ApiTokenSummary> {
    const res = await this.requestJson<{ token: ApiTokenRecord }>(
      `/api/dashboard/tokens/${encodeURIComponent(tokenId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ permissions }),
      },
    );
    return normalizeTokenSummary(res.token);
  }

  async revokeApiToken(websiteId: string, tokenId: string): Promise<void> {
    await this.requestJson<{ revoked: boolean }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/tokens/${encodeURIComponent(tokenId)}`,
      { method: "DELETE" },
    );
  }

  async listOAuthConnections(): Promise<OAuthConnectionSummary[]> {
    const res = await this.requestJson<{ connections: OAuthConnectionSummary[] }>(
      "/api/dashboard/oauth",
      { method: "GET", cache: "no-store" },
    );
    return res.connections;
  }

  async revokeOAuthConnection(connectionId: string): Promise<void> {
    await this.requestJson<{ revoked: boolean }>(
      `/api/dashboard/oauth/${encodeURIComponent(connectionId)}`,
      { method: "DELETE" },
    );
  }

  async getOAuthConsentPreview(params: {
    clientId: string;
    redirectUri?: string;
  }): Promise<OAuthConsentPreview> {
    const search = new URLSearchParams({ client_id: params.clientId });
    if (params.redirectUri) {
      search.set("redirect_uri", params.redirectUri);
    }
    return this.requestJson<OAuthConsentPreview>(
      `/api/dashboard/oauth/preview?${search.toString()}`,
      { method: "GET", cache: "no-store" },
    );
  }

  async approveOAuthConsent(input: {
    client_id: string;
    redirect_uri: string;
    response_type: string;
    code_challenge: string;
    code_challenge_method: string;
    state?: string;
    scope?: string;
    resource?: string;
    websiteIds?: string[];
  }): Promise<{ code: string; state: string | null; redirect_to: string; consentId: string }> {
    return this.requestJson<{
      code: string;
      state: string | null;
      redirect_to: string;
      consentId: string;
    }>("/api/oauth/authorize", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async getBotTrafficSettings(websiteId: string): Promise<BotTrafficSettingsView> {
    return this.requestJson<BotTrafficSettingsView>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/bot-traffic/settings`,
      { method: "GET", cache: "no-store" },
    );
  }

  async saveBotTrafficSettings(
    websiteId: string,
    patch: BotTrafficSettingsPatch,
  ): Promise<BotTrafficSettingsView> {
    const saved = await this.requestJson<BotTrafficSettingsView>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/bot-traffic/settings`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
    return {
      ...saved,
      showBotTraffic:
        typeof saved.showBotTraffic === "boolean"
          ? saved.showBotTraffic
          : Boolean(patch.showBotTraffic),
    };
  }

  async getBotTrafficToken(websiteId: string): Promise<BotTokenStatus> {
    return this.requestJson<BotTokenStatus>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/bot-traffic/token`,
      { method: "GET", cache: "no-store" },
    );
  }

  async createBotTrafficToken(
    websiteId: string,
  ): Promise<{ status: BotTokenStatus; plaintext: string }> {
    return this.requestJson<{
      status: BotTokenStatus;
      plaintext: string;
    }>(`/api/dashboard/websites/${encodeURIComponent(websiteId)}/bot-traffic/token`, {
      method: "POST",
    });
  }

  async rotateBotTrafficToken(
    websiteId: string,
  ): Promise<{ status: BotTokenStatus; plaintext: string }> {
    return this.requestJson<{
      status: BotTokenStatus;
      plaintext: string;
    }>(`/api/dashboard/websites/${encodeURIComponent(websiteId)}/bot-traffic/token`, {
      method: "PUT",
    });
  }

  async deleteBotTrafficToken(websiteId: string): Promise<void> {
    await this.requestJson<{ revoked: boolean }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/bot-traffic/token`,
      { method: "DELETE" },
    );
  }

  async updateAccountProfile(patch: {
    name?: string | null;
    imageUrl?: string | null;
  }): Promise<OperatorIdentity> {
    const res = await this.requestJson<{ operator: OperatorIdentity }>(
      "/api/dashboard/account",
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
    return res.operator;
  }

  async listTeamMembers(websiteId: string): Promise<WebsiteMemberRecord[]> {
    const res = await this.requestJson<{ members: WebsiteMemberRecord[] }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/team`,
      { method: "GET", cache: "no-store" },
    );
    return res.members;
  }

  async inviteTeamMember(
    websiteId: string,
    input: { email: string; role?: "member" | "viewer" },
  ): Promise<WebsiteMemberRecord> {
    const res = await this.requestJson<{ member: WebsiteMemberRecord }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/team`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return res.member;
  }

  async acceptTeamInvitation(
    token: string,
  ): Promise<{ websiteId: string; role: "member" | "viewer" }> {
    return this.requestJson<{ websiteId: string; role: "member" | "viewer" }>(
      "/api/dashboard/team/accept",
      {
        method: "POST",
        body: JSON.stringify({ token }),
      },
    );
  }

  async removeTeamMember(
    websiteId: string,
    userIdOrEmail: string,
  ): Promise<void> {
    await this.requestJson<{ removed: boolean }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/team/${encodeURIComponent(userIdOrEmail)}`,
      { method: "DELETE" },
    );
  }

  async listIntegrations(
    websiteId: string,
    filter?: { category?: "payment" | "source" },
  ): Promise<IntegrationConnectionStatus[]> {
    const res = await this.requestJson<{
      integrations: Array<IntegrationConnectionRecord & Partial<IntegrationConnectionStatus>>;
    }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/integrations`,
      { method: "GET", cache: "no-store" },
    );
    const all = (res.integrations ?? []).map(normalizeIntegrationStatus);
    if (filter?.category) {
      return all.filter((item) => item.category === filter.category);
    }
    return all;
  }

  async connectIntegration(
    websiteId: string,
    provider: IntegrationProviderId,
    payload: Record<string, string>,
  ): Promise<IntegrationConnectionStatus> {
    const res = await this.requestJson<{
      integration: IntegrationConnectionRecord & Partial<IntegrationConnectionStatus>;
    }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/integrations/${encodeURIComponent(provider)}`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return normalizeIntegrationStatus(res.integration);
  }

  async disconnectIntegration(
    websiteId: string,
    provider: IntegrationProviderId,
  ): Promise<void> {
    await this.requestJson<{ deleted: boolean }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/integrations/${encodeURIComponent(provider)}`,
      { method: "DELETE" },
    );
  }

  async syncIntegration(
    websiteId: string,
    provider: IntegrationProviderId,
    opts?: { sinceMs?: number; from?: string; through?: string },
  ): Promise<{ syncedCount: number; status: string }> {
    const raw = await this.requestJson<{
      syncedCount?: number;
      synced?: number;
      status?: string;
    }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/integrations/${encodeURIComponent(provider)}/sync`,
      {
        method: "POST",
        body: JSON.stringify(opts ?? {}),
      },
    );
    return {
      syncedCount: raw.syncedCount ?? raw.synced ?? 0,
      status: raw.status ?? "ok",
    };
  }

  async getSearchConsoleData(
    websiteId: string,
    query: SearchConsoleQuery,
  ): Promise<SearchConsoleReport> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      startAt: range.startAt,
      endAt: range.endAt,
      timezone: query.timezone,
    });
    if (query.searchPath) params.set("searchPath", query.searchPath);
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    if (query.offset !== undefined) params.set("offset", String(query.offset));
    return this.requestJson<SearchConsoleReport>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/integrations/search-console?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
  }

  async getRoasData(websiteId: string, query: RoasQuery): Promise<RoasReport> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      startAt: range.startAt,
      endAt: range.endAt,
      timezone: query.timezone,
    });
    return this.requestJson<RoasReport>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/integrations/roas?${params.toString()}`,
      { method: "GET", cache: "no-store" },
    );
  }

  async startImport(
    websiteId: string,
    input: ImportStartInput,
  ): Promise<ImportRunRecord> {
    const raw = await this.requestJson<{
      importRunId?: string;
      status?: ImportRunRecord["status"];
      stats?: Record<string, unknown>;
    }>(`/api/dashboard/websites/${encodeURIComponent(websiteId)}/imports`, {
      method: "POST",
      body: JSON.stringify(input),
    });
    const runs = await this.listImports(websiteId);
    const match = raw.importRunId ? runs.find((r) => r.id === raw.importRunId) : runs[0];
    if (match) return match;
    const now = Date.now();
    return {
      id: raw.importRunId ?? `imp_${now}`,
      websiteId,
      source: input.source,
      status: raw.status ?? "complete",
      startAt: now,
      endAtExclusive: now,
      timezone: "UTC",
      manifestJson: "{}",
      cursorJson: "{}",
      checksumSha256: "",
      statsJson: JSON.stringify(raw.stats ?? {}),
      startedAt: now,
      completedAt: now,
      error: null,
    };
  }

  async listImports(websiteId: string): Promise<ImportRunRecord[]> {
    const res = await this.requestJson<{ imports: ImportRunRecord[] }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/imports`,
      { method: "GET", cache: "no-store" },
    );
    return res.imports;
  }

  async rollbackImport(
    websiteId: string,
    importRunId: string,
  ): Promise<{ rolledBack: boolean }> {
    return this.requestJson<{ rolledBack: boolean }>(
      `/api/dashboard/websites/${encodeURIComponent(websiteId)}/imports/${encodeURIComponent(importRunId)}`,
      { method: "DELETE" },
    );
  }

  async getAccountsOverview(
    websiteId: string,
    query: AccountsOverviewQuery,
  ): Promise<AccountsOverviewResult | null> {
    const range = isoRangeParams(query.startAt, query.endAtExclusive);
    const params = new URLSearchParams({
      startAt: range.startAt,
      endAt: range.endAt,
      timezone: query.timezone,
    });
    try {
      return await this.requestJson<AccountsOverviewResult>(
        `/api/dashboard/websites/${encodeURIComponent(websiteId)}/accounts/overview?${params.toString()}`,
        { method: "GET", cache: "no-store" },
      );
    } catch (err) {
      const e = err as DashboardHttpError;
      if (e.status === 404 || e.code === "accounts_addon_disabled") return null;
      throw err;
    }
  }

  async listAccounts(
    websiteId: string,
    query: AccountsListQuery,
  ): Promise<AccountsListResult | null> {
    const params = new URLSearchParams({
      limit: String(query.limit),
      offset: String(query.offset),
    });
    if (query.segment) params.set("segment", query.segment);
    if (query.search) params.set("search", query.search);
    if (query.sortBy) params.set("sortBy", query.sortBy);
    if (query.sortDir) params.set("sortDir", query.sortDir);
    try {
      return await this.requestJson<AccountsListResult>(
        `/api/dashboard/websites/${encodeURIComponent(websiteId)}/accounts?${params.toString()}`,
        { method: "GET", cache: "no-store" },
      );
    } catch (err) {
      const e = err as DashboardHttpError;
      if (e.status === 404 || e.code === "accounts_addon_disabled") return null;
      throw err;
    }
  }

  async getPerson360(
    websiteId: string,
    query: { accountId?: string; email?: string; visitorId?: string },
  ): Promise<Person360Dossier | null> {
    const params = new URLSearchParams();
    if (query.accountId) params.set("accountId", query.accountId);
    if (query.email) params.set("email", query.email);
    if (query.visitorId) params.set("visitorId", query.visitorId);
    try {
      const res = await this.requestJson<{ person: Person360Dossier | null }>(
        `/api/dashboard/websites/${encodeURIComponent(websiteId)}/accounts/person?${params.toString()}`,
        { method: "GET", cache: "no-store" },
      );
      return res.person ?? null;
    } catch (err) {
      const e = err as DashboardHttpError;
      if (e.status === 404 || e.code === "accounts_addon_disabled") return null;
      throw err;
    }
  }

  async lookupVisitorAccounts(
    websiteId: string,
    visitorIds: string[],
  ): Promise<Record<string, VisitorAccountSummary> | null> {
    if (visitorIds.length === 0) return {};
    try {
      const res = await this.requestJson<{
        accounts: Record<string, VisitorAccountSummary>;
      }>(`/api/dashboard/websites/${encodeURIComponent(websiteId)}/accounts/visitors`, {
        method: "POST",
        body: JSON.stringify({ visitorIds }),
      });
      return res.accounts ?? {};
    } catch (err) {
      const e = err as DashboardHttpError;
      if (e.status === 404 || e.code === "accounts_addon_disabled") return null;
      throw err;
    }
  }
}

export const defaultDashboardClient = new FetchDashboardClient();
