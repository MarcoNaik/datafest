export type AnalyticsInterval = "minute" | "hour" | "day" | "week" | "month";

export type BreakdownDimension =
  | "channel"
  | "referrer"
  | "utmSource"
  | "utmMedium"
  | "utmCampaign"
  | "utmContent"
  | "utmTerm"
  | "hostname"
  | "path"
  | "entryPage"
  | "exitLink"
  | "country"
  | "region"
  | "city"
  | "browser"
  | "os"
  | "device";

export interface DashboardMetrics {
  visitors: number;
  sessions: number;
  pageviews: number;
  revenueCents: number;
  upsellRevenueCents: number;
  estimatedCogsCents: number;
  grossProfitCents: number;
  payments: number;
  customers: number;
  aovCents: number;
  conversionRate: number;
  revenuePerVisitorCents: number;
  bounceRate: number;
  avgSessionDurationMs: number;
  upsellTakeRate: number;
}

export interface DashboardSeriesPoint {
  at: number;
  visitors: number;
  sessions: number;
  pageviews: number;
  revenueCents: number;
  payments: number;
  customers: number;
  conversionRate: number;
  rpvCents: number;
  bounceRate: number;
  avgSessionDurationMs: number;
  goals?: Record<string, number>;
}

export interface BreakdownRow {
  value: string;
  visitors: number;
  sessions: number;
  pageviews: number;
  events: number;
  revenueCents: number;
  payments: number;
  customers: number;
  conversionRate: number;
  bounceRate: number;
  avgSessionDurationMs: number;
  previousVisitors?: number;
  previousRevenueCents?: number;
}

export interface GoalSummaryRow {
  name: string;
  visitors: number;
  completions: number;
  conversionRate: number;
  revenueCents: number;
}

export interface FunnelStepRow {
  key: string;
  label: string;
  visitors: number;
  events: number;
  stepRate: number;
  overallRate: number;
}

export interface VisitorDirectoryRow {
  visitorId: string;
  firstSeenAt: number;
  lastSeenAt: number;
  pageviews: number;
  sessions: number;
  goalsCount: number;
  goalNames: string[];
  durationMs: number;
  maxScrollDepth: number;
  revenueCents: number;
  ordersCount: number;
  country?: string;
  region?: string;
  city?: string;
  browser?: string;
  os?: string;
  device?: string;
  channel: string;
  referrer?: string;
  utmSource?: string;
  utmCampaign?: string;
  utmContent?: string;
  entryPage: string;
  lastPage: string;
}

export interface LiveVisitorRow {
  visitorId: string;
  lastSeenAt: number;
  currentPath: string;
  country?: string;
  region?: string;
  city?: string;
  device?: string;
  browser?: string;
  channel: string;
  utmCampaign?: string;
  utmContent?: string;
  pageviews: number;
  revenueCents: number;
}

export type CrawlerGroup = "answer_fetch" | "search_index" | "training" | "ai_crawler";

export interface CrawlerProviderRow {
  name: string;
  group: CrawlerGroup;
  events: number;
  paths: number;
  series: number[];
  topPaths: Array<{ path: string; events: number }>;
}

export interface BotSummary {
  totalEvents: number;
  slots: number[];
  groupTotals: Record<CrawlerGroup, number>;
  bots: CrawlerProviderRow[];
}

export interface AnalyticsDashboardQuery {
  startAtMs?: number;
  endAtMs?: number;
  interval?: AnalyticsInterval;
  timezone?: string;
  compare?: boolean;
  includeBots?: boolean;
  includeTestOrders?: boolean;
  filters?: Record<string, string>;
}

export interface AnalyticsDashboardReport {
  startAtMs: number;
  endAtMs: number;
  interval: AnalyticsInterval;
  timezone: string;
  asOf: number;
  firstObservedAt: number | null;
  onlineVisitors: number;
  totals: DashboardMetrics;
  previousTotals: DashboardMetrics | null;
  series: DashboardSeriesPoint[];
  previousSeries: DashboardSeriesPoint[] | null;
  breakdowns: Record<BreakdownDimension, BreakdownRow[]>;
  goals: GoalSummaryRow[];
  funnel: FunnelStepRow[];
  visitors: VisitorDirectoryRow[];
  liveVisitors: LiveVisitorRow[];
  botSummary: BotSummary;
}

export interface VisitorJourneyEvent {
  id: string;
  eventId: string;
  eventName: string;
  sessionId: string;
  path: string;
  url: string;
  createdAt: number;
  valueCents?: number;
  durationMs?: number;
  scrollDepth?: number;
  outboundUrl?: string;
  orderId?: string;
  country?: string;
  city?: string;
  browser?: string;
  os?: string;
  device?: string;
  channel?: string;
  utmSource?: string;
  utmCampaign?: string;
  utmContent?: string;
}

export interface VisitorJourneyResult {
  visitor: VisitorDirectoryRow | null;
  events: VisitorJourneyEvent[];
  orders: Array<{
    id: string;
    orderNumber: string;
    status: string;
    totalCents: number;
    createdAt: number;
    utmCampaign?: string;
  }>;
}

export type VisitorJourneyResponse = VisitorJourneyResult;
