import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type {
  BridgeContext,
  Period,
  WebsiteRole,
} from "@datafest/core";
import {
  CANONICAL_TOKEN_SCOPES,
  FUNNEL_URL_MATCH_TYPES,
  PERIODS,
  UUID_RE,
  assertValidTokenScopes,
  isValidGoalColor,
  resolvePeriodWindow,
} from "@datafest/core";
import { createHttpError, requireCurrencyCode } from "@datafest/engine";
import {
  type DataFestMcpToolContext,
  type DataFestToolExecutionExtra,
  type ResolvedMcpCaller,
  DEFAULT_MCP_ORIGIN,
  applyRealtimeMapPrivacyFilter,
  applyVisitorPrivacyFilter,
  assertCallerScopes,
  assertMcpInputSize,
  assertSiteMembershipForCaller,
  buildWwwAuthenticateHeader,
  callerHasScope,
  checkOrReplayOAuthWriteIdempotency,
  dispatchDataFestRest,
  enforceMcpOutputCap,
  extractRestErrorMessage,
  persistOAuthWriteIdempotency,
  resolveMcpCaller,
  resolveWebsiteIdForTool,
  sanitizeMcpOutput,
} from "./guardrails";

export type AnyStrictObjectSchema = z.ZodObject<z.core.$ZodLooseShape, z.core.$strict>;

export interface DataFestToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: AnyStrictObjectSchema;
  requiredScopes: readonly string[];
  annotations: ToolAnnotations;
  isWrite: boolean;
  confirmGated?: boolean;
  allowsOneTimeSecret?: boolean;
  execute: (
    args: Record<string, unknown>,
    helpers: ToolExecutionHelpers,
  ) => Promise<unknown>;
}

function defineTool<TSchema extends AnyStrictObjectSchema>(spec: {
  name: string;
  title: string;
  description: string;
  inputSchema: TSchema;
  requiredScopes: readonly string[];
  annotations: ToolAnnotations;
  isWrite: boolean;
  confirmGated?: boolean;
  allowsOneTimeSecret?: boolean;
  execute: (args: z.infer<TSchema>, helpers: ToolExecutionHelpers) => Promise<unknown>;
}): DataFestToolDefinition {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    inputSchema: spec.inputSchema,
    requiredScopes: spec.requiredScopes,
    annotations: spec.annotations,
    isWrite: spec.isWrite,
    confirmGated: spec.confirmGated,
    allowsOneTimeSecret: spec.allowsOneTimeSecret,
    execute: (args, helpers) => spec.execute(args as z.infer<TSchema>, helpers),
  };
}

export interface ToolExecutionHelpers {
  ctx: DataFestMcpToolContext;
  extra?: DataFestToolExecutionExtra;
  caller: ResolvedMcpCaller;
  origin: string;
}

export interface ExecutedToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

const PERIOD_ALIASES: Record<string, Period> = {
  now: "Now",
  today: "Today",
  yesterday: "Yesterday",
  "24h": "Last 24 hours",
  last24h: "Last 24 hours",
  last_24_hours: "Last 24 hours",
  "7d": "Last 7 days",
  last7d: "Last 7 days",
  last_7_days: "Last 7 days",
  "30d": "Last 30 days",
  last30d: "Last 30 days",
  last_30_days: "Last 30 days",
  last3m: "Last 3 months",
  last_3_months: "Last 3 months",
  last6m: "Last 6 months",
  last_6_months: "Last 6 months",
  "12m": "Last 12 months",
  last12m: "Last 12 months",
  last_12_months: "Last 12 months",
  weektodate: "Week to date",
  week_to_date: "Week to date",
  monthtodate: "Month to date",
  month_to_date: "Month to date",
  yeartodate: "Year to date",
  year_to_date: "Year to date",
  alltime: "All time",
  all_time: "All time",
};

const PERIOD_INPUT_VALUES = [
  ...PERIODS,
  "now",
  "today",
  "yesterday",
  "24h",
  "last24h",
  "last_24_hours",
  "7d",
  "last7d",
  "last_7_days",
  "30d",
  "last30d",
  "last_30_days",
  "last3m",
  "last_3_months",
  "last6m",
  "last_6_months",
  "12m",
  "last12m",
  "last_12_months",
  "weekToDate",
  "week_to_date",
  "monthToDate",
  "month_to_date",
  "yearToDate",
  "year_to_date",
  "allTime",
  "all_time",
] as const;

const periodSchema = z
  .enum(PERIOD_INPUT_VALUES)
  .optional()
  .describe("Preset reporting window such as 'Last 7 days', 'Last 30 days', 'Today', 'Month to date'. Mutually exclusive with startAt/endAt.");

const websiteIdOptionalSchema = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe("Target website ID (e.g. web_...). Omit to use defaultWebsiteId or the sole accessible website.");

const startAtOptionalSchema = z
  .union([z.string().min(1).max(64), z.number().finite()])
  .optional()
  .describe("Inclusive start bound as ISO-8601 date/datetime or epoch ms. Must be paired with endAt.");

const endAtOptionalSchema = z
  .union([z.string().min(1).max(64), z.number().finite()])
  .optional()
  .describe("Exclusive end bound as ISO-8601 date/datetime or epoch ms. Must be paired with startAt.");

const timezoneOptionalSchema = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe("IANA timezone override (defaults to website timezone).");

const currencyOptionalSchema = z
  .string()
  .length(3)
  .optional()
  .describe("3-letter ISO-4217 currency code (defaults to website currency).");

const confirmOptionalSchema = z
  .boolean()
  .optional()
  .describe("Must be true to execute destructive or credential-minting operations, and true for all OAuth-authenticated writes.");

const idempotencyKeyOptionalSchema = z
  .string()
  .min(8)
  .max(128)
  .optional()
  .describe("Caller-supplied 8..128 character retry key. Required for all OAuth-authenticated writes and cached for 24h.");

const filterValueSchema = z.union([
  z.string().min(1).max(500),
  z
    .object({
      operator: z.enum(["is", "is_not", "contains", "does_not_contain", "gte", "lte"]),
      value: z.string().min(1).max(500),
    })
    .strict(),
]);

const FULL_FILTER_SHAPE = {
  filter_page: filterValueSchema.optional(),
  filter_goal: filterValueSchema.optional(),
  filter_entry_page: filterValueSchema.optional(),
  filter_visit_count: filterValueSchema.optional(),
  filter_hostname: filterValueSchema.optional(),
  filter_country: filterValueSchema.optional(),
  filter_region: filterValueSchema.optional(),
  filter_city: filterValueSchema.optional(),
  filter_browser: filterValueSchema.optional(),
  filter_device: filterValueSchema.optional(),
  filter_os: filterValueSchema.optional(),
  filter_referrer: filterValueSchema.optional(),
  filter_channel: filterValueSchema.optional(),
  filter_utm_source: filterValueSchema.optional(),
  filter_utm_medium: filterValueSchema.optional(),
  filter_utm_campaign: filterValueSchema.optional(),
  filter_utm_content: filterValueSchema.optional(),
  filter_utm_term: filterValueSchema.optional(),
  filter_via: filterValueSchema.optional(),
  filter_ref: filterValueSchema.optional(),
  filter_source: filterValueSchema.optional(),
};

const GOAL_PROPERTY_FILTER_SHAPE = {
  filter_page: filterValueSchema.optional(),
  filter_country: filterValueSchema.optional(),
  filter_region: filterValueSchema.optional(),
  filter_city: filterValueSchema.optional(),
  filter_browser: filterValueSchema.optional(),
  filter_device: filterValueSchema.optional(),
  filter_os: filterValueSchema.optional(),
  filter_referrer: filterValueSchema.optional(),
  filter_utm_source: filterValueSchema.optional(),
  filter_utm_medium: filterValueSchema.optional(),
  filter_utm_campaign: filterValueSchema.optional(),
  filter_utm_content: filterValueSchema.optional(),
  filter_utm_term: filterValueSchema.optional(),
  filter_via: filterValueSchema.optional(),
  filter_ref: filterValueSchema.optional(),
  filter_source: filterValueSchema.optional(),
};

const analyticsFiltersSchema = z
  .object(FULL_FILTER_SHAPE)
  .strict()
  .optional()
  .describe("Dimension filters keyed by filter_<dimension>. Values accept plain strings or { operator, value }.");

const goalPropertyFiltersSchema = z
  .object(GOAL_PROPERTY_FILTER_SHAPE)
  .strict()
  .optional()
  .describe("Dimension filters supported by goal properties (excludes entry_page, visit_count, hostname, channel, goal).");

const alertFilterItemSchema = z
  .object({
    key: z.string().min(1).max(64),
    operator: z.enum(["is", "is_not", "contains", "does_not_contain", "gte", "lte"]),
    value: z.string().min(1).max(500),
  })
  .strict();

const alertThresholdSchema = z
  .object({
    metric: z.enum(["visitors", "pageviews", "payments", "revenue"]),
    operator: z.enum(["gte", "lte"]),
    value: z.number().finite(),
    windowMinutes: z.number().int().min(1).max(1440).optional(),
  })
  .strict();

const funnelStepSchema = z
  .object({
    id: z.string().min(1).max(100).optional(),
    name: z.string().min(1).max(120),
    kind: z.enum(["goal", "pageview"]),
    value: z.string().min(1).max(500),
    hostname: z.string().min(1).max(255).optional(),
    urlMatchType: z.enum(FUNNEL_URL_MATCH_TYPES as unknown as [
      typeof FUNNEL_URL_MATCH_TYPES[number],
      ...typeof FUNNEL_URL_MATCH_TYPES[number][],
    ]).optional(),
    goalCompletionType: z.enum(["completed", "not_completed"]).optional(),
  })
  .strict();

const READ_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const WRITE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const DESTRUCTIVE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

function normalizePeriod(raw?: string): Period | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const exact = PERIODS.find((p) => p.toLowerCase() === trimmed.toLowerCase());
  if (exact) return exact;
  return PERIOD_ALIASES[trimmed.toLowerCase()] ?? (trimmed as Period);
}

function validateAndBuildTimeQuery(input: {
  period?: string;
  startAt?: string | number;
  endAt?: string | number;
  timezone?: string;
}, options?: {
  convertPeriodToBounds?: boolean;
  nowMs?: number;
}): Record<string, string | number | undefined> {
  const hasStart = input.startAt !== undefined;
  const hasEnd = input.endAt !== undefined;
  if (hasStart !== hasEnd) {
    throw createHttpError(
      "Both startAt and endAt must be provided together (or omit both and pass period).",
      400,
      "invalid_time_range",
    );
  }
  if (input.period && hasStart) {
    throw createHttpError(
      "Provide either period or startAt/endAt, not both.",
      400,
      "ambiguous_time_range",
    );
  }

  const out: Record<string, string | number | undefined> = {};
  if (input.timezone) out.timezone = input.timezone;

  if (hasStart && hasEnd) {
    out.startAt = String(input.startAt);
    out.endAt = String(input.endAt);
    return out;
  }

  const normPeriod = normalizePeriod(input.period);
  if (normPeriod) {
    if (options?.convertPeriodToBounds) {
      const resolved = resolvePeriodWindow(normPeriod, input.timezone ?? "UTC", {
        nowMs: options.nowMs ?? Date.now(),
      });
      out.startAt = resolved.startAt;
      out.endAt = resolved.endAt;
    } else {
      out.period = normPeriod;
    }
  }
  return out;
}

const VALID_FILTER_OP_PREFIXES = [
  "is:",
  "is_not:",
  "contains:",
  "does_not_contain:",
  "gte:",
  "lte:",
];

function appendFiltersToQuery(
  query: Record<string, string | number | boolean | undefined>,
  filters?: Record<string, z.infer<typeof filterValueSchema> | undefined>,
): void {
  if (!filters) return;
  for (const [k, rawVal] of Object.entries(filters)) {
    if (rawVal === undefined) continue;
    if (typeof rawVal === "string") {
      const hasOpPrefix = VALID_FILTER_OP_PREFIXES.some((p) => rawVal.startsWith(p));
      query[k] = hasOpPrefix ? rawVal : `is:${rawVal}`;
    } else {
      query[k] = `${rawVal.operator}:${rawVal.value}`;
    }
  }
}

async function expectRestJson(
  helpers: ToolExecutionHelpers,
  options: Parameters<typeof dispatchDataFestRest>[2],
): Promise<unknown> {
  const res = await dispatchDataFestRest(helpers.ctx, helpers.extra, options);
  if (!res.ok) {
    const parsed = extractRestErrorMessage(res.status, res.payload);
    throw createHttpError(parsed.message, res.status, parsed.code ?? "rest_error");
  }
  return res.payload;
}

interface DimensionSpec {
  name: string;
  title: string;
  routeSegment: string;
  description: string;
}

const DIMENSION_SPECS: readonly DimensionSpec[] = [
  {
    name: "datafest_analytics_pages",
    title: "Pages Breakdown",
    routeSegment: "pages",
    description:
      "Use when ranking top URL paths by visitors, pageviews, or revenue for a website. Do not use for outbound link clicks (use datafest_analytics_exit_clicks) or individual visitor paths (use datafest_visitors_search). Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_exit_clicks",
    title: "Exit Clicks Breakdown",
    routeSegment: "exit-clicks",
    description:
      "Use when measuring outbound link clicks leaving the website grouped by destination URL. Do not use for internal pageviews (use datafest_analytics_pages). Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_referrers",
    title: "Referrers Breakdown",
    routeSegment: "referrers",
    description:
      "Use when inspecting traffic acquisition grouped by referring domain and channel. Do not use for UTM campaign breakdowns (use datafest_analytics_campaigns). Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_countries",
    title: "Countries Breakdown",
    routeSegment: "countries",
    description:
      "Use when breaking down website traffic and revenue by country. Do not use for state/province granularity (use datafest_analytics_regions) or realtime pins (use datafest_analytics_realtime_map). Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_regions",
    title: "Regions Breakdown",
    routeSegment: "regions",
    description:
      "Use when breaking down traffic and revenue by state, province, or region. Combine with filter_country for country drill-down. Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_cities",
    title: "Cities Breakdown",
    routeSegment: "cities",
    description:
      "Use when breaking down traffic and revenue by city. Combine with filter_country or filter_region for regional drill-down. Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_browsers",
    title: "Browsers Breakdown",
    routeSegment: "browsers",
    description:
      "Use when breaking down visitors and conversions by web browser family. Do not use for OS or device form-factor (use datafest_analytics_operating_systems or datafest_analytics_devices). Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_devices",
    title: "Devices Breakdown",
    routeSegment: "devices",
    description:
      "Use when breaking down traffic and revenue by device type (desktop, mobile, tablet). Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_operating_systems",
    title: "Operating Systems Breakdown",
    routeSegment: "operating-systems",
    description:
      "Use when breaking down visitors and conversions by client operating system. Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_campaigns",
    title: "Campaigns Breakdown",
    routeSegment: "campaigns",
    description:
      "Use when analyzing UTM campaigns, sources, mediums, content, or ref tags. Do not use for generic HTTP referrers (use datafest_analytics_referrers). Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_goals_breakdown",
    title: "Goals Breakdown",
    routeSegment: "goals",
    description:
      "Use when ranking tracked custom goal conversions and completions across a reporting window. To inspect custom properties inside one goal use datafest_analytics_goal_properties; to list goal configs use datafest_goals_list. Requires analytics:read scope.",
  },
  {
    name: "datafest_analytics_hostnames",
    title: "Hostnames Breakdown",
    routeSegment: "hostnames",
    description:
      "Use when breaking down traffic across subdomains or hostnames attached to a single website ID. Requires analytics:read scope.",
  },
];

function createDimensionTools(): DataFestToolDefinition[] {
  const dimensionInputSchema = z
    .object({
      websiteId: websiteIdOptionalSchema,
      period: periodSchema,
      startAt: startAtOptionalSchema,
      endAt: endAtOptionalSchema,
      timezone: timezoneOptionalSchema,
      currency: currencyOptionalSchema,
      fields: z
        .array(z.string().min(1).max(64))
        .min(1)
        .max(24)
        .optional()
        .describe("Optional metric column list such as ['visitors','revenue','conversion_rate']."),
      limit: z.number().int().min(1).max(1000).optional(),
      offset: z.number().int().min(0).max(100_000).optional(),
      filters: analyticsFiltersSchema,
    })
    .strict();

  return DIMENSION_SPECS.map((spec) => defineTool({
    name: spec.name,
    title: spec.title,
    description: spec.description,
    inputSchema: dimensionInputSchema,
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const query: Record<string, string | number | boolean | undefined> = {
        websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
        ...validateAndBuildTimeQuery(args),
        currency: args.currency,
        fields: args.fields ? args.fields.join(",") : undefined,
        limit: args.limit,
        offset: args.offset,
      };
      appendFiltersToQuery(query, args.filters);
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/analytics/${spec.routeSegment}`,
        query,
      });
    },
  }));
}

function createAnalyticsAndBotTools(): DataFestToolDefinition[] {
  const overviewTool = defineTool({
    name: "datafest_analytics_overview",
    title: "Analytics Overview",
    description:
      "Use when fetching aggregate KPI totals (visitors, sessions, pageviews, revenue, payments, conversion rate, bounce rate) for a website window, optionally compared to previous_period or previous_year. Do not use for time-series buckets (use datafest_analytics_timeseries) or per-page rows (use datafest_analytics_pages). Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
        currency: currencyOptionalSchema,
        fields: z
          .array(z.string().min(1).max(64))
          .min(1)
          .max(24)
          .optional()
          .describe("Subset of overview KPI fields to return."),
        comparison: z.enum(["previous_period", "previous_year"]).optional(),
        revenueMetric: z.enum(["net", "gross"]).optional(),
        includeRenewalRevenue: z.boolean().optional(),
        filters: analyticsFiltersSchema,
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const query: Record<string, string | number | boolean | undefined> = {
        websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
        ...validateAndBuildTimeQuery(args),
        currency: args.currency,
        fields: args.fields ? args.fields.join(",") : undefined,
        comparison: args.comparison,
        revenueMetric: args.revenueMetric,
        includeRenewalRevenue: args.includeRenewalRevenue,
      };
      appendFiltersToQuery(query, args.filters);
      return expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/analytics/overview",
        query,
      });
    },
  });

  const timeseriesTool = defineTool({
    name: "datafest_analytics_timeseries",
    title: "Analytics Timeseries",
    description:
      "Use when plotting or inspecting hour, day, week, or month time-series buckets of visitors, sessions, pageviews, revenue, and conversions. Do not use for single summary totals (use datafest_analytics_overview). Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
        currency: currencyOptionalSchema,
        interval: z
          .enum(["hour", "day", "week", "month"])
          .optional()
          .describe("Bucket interval; defaults to 'day' when omitted."),
        fields: z
          .array(z.string().min(1).max(64))
          .min(1)
          .max(24)
          .optional()
          .describe("Metric series fields; defaults to ['visitors','sessions','pageviews','revenue','payments','conversion_rate']."),
        revenueMetric: z.enum(["net", "gross"]).optional(),
        includeRenewalRevenue: z.boolean().optional(),
        filters: analyticsFiltersSchema,
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const defaultFields = [
        "visitors",
        "sessions",
        "pageviews",
        "revenue",
        "payments",
        "conversion_rate",
      ];
      const query: Record<string, string | number | boolean | undefined> = {
        websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
        ...validateAndBuildTimeQuery(args),
        currency: args.currency,
        interval: args.interval ?? "day",
        fields: (args.fields && args.fields.length > 0 ? args.fields : defaultFields).join(","),
        revenueMetric: args.revenueMetric,
        includeRenewalRevenue: args.includeRenewalRevenue,
      };
      appendFiltersToQuery(query, args.filters);
      return expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/analytics/timeseries",
        query,
      });
    },
  });

  const realtimeTool = defineTool({
    name: "datafest_analytics_realtime",
    title: "Realtime Analytics",
    description:
      "Use when reading current active visitor counts and recent activity summary over the last 1..60 minutes. Do not use for geographic map coordinates (use datafest_analytics_realtime_map). Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        minutes: z.number().int().min(1).max(60).optional(),
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) =>
      expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/analytics/realtime",
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
          minutes: args.minutes,
        },
      }),
  });

  const realtimeMapTool = defineTool({
    name: "datafest_analytics_realtime_map",
    title: "Realtime Visitor Map",
    description:
      "Use when rendering realtime visitor geography. Returns 0.1-degree and country aggregated buckets omitting visitorId, paths, predictions, and names when visitors:details is absent or widget is true; returns detailed visitor pins only with visitors:details when widget is false. Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        minutes: z.number().int().min(1).max(60).optional(),
        widget: z
          .boolean()
          .optional()
          .describe("Set true in chat widget contexts to force privacy-safe 0.1-degree + country aggregation."),
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const payload = await expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/analytics/realtime/map",
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
          minutes: args.minutes,
        },
      });
      const hasDetails = callerHasScope(helpers.caller, "visitors:details");
      const shouldAggregate = args.widget === true || !hasDetails;
      return applyRealtimeMapPrivacyFilter(payload, shouldAggregate);
    },
  });

  const metadataTool = defineTool({
    name: "datafest_analytics_metadata",
    title: "Analytics Metadata",
    description:
      "Use when discovering a website's domain, timezone, currency, default KPI, configured goals, and saved funnels before querying analytics. Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) =>
      expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/analytics/metadata",
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
        },
      }),
  });

  const goalPropertiesTool = defineTool({
    name: "datafest_analytics_goal_properties",
    title: "Goal Properties Breakdown",
    description:
      "Use when inspecting custom metadata keys or values attached to a specific goal eventName (or '@payment'/'payment'). Do not use for top-level goal ranking (use datafest_analytics_goals_breakdown). Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        eventName: z
          .string()
          .min(1)
          .max(64)
          .describe("Tracked goal name (e.g. 'signup_completed') or '@payment'."),
        propertyName: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Optional specific metadata key to break down by value."),
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
        limit: z.number().int().min(1).max(1000).optional(),
        offset: z.number().int().min(0).max(100_000).optional(),
        filters: goalPropertyFiltersSchema,
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const query: Record<string, string | number | boolean | undefined> = {
        websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
        eventName: args.eventName,
        propertyName: args.propertyName,
        ...validateAndBuildTimeQuery(args),
        limit: args.limit,
        offset: args.offset,
      };
      appendFiltersToQuery(query, args.filters);
      return expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/analytics/goals/properties",
        query,
      });
    },
  });

  const funnelQueryTool = defineTool({
    name: "datafest_analytics_funnel",
    title: "Evaluate Saved Funnel",
    description:
      "Use when evaluating step-by-step conversion rates and drop-offs for a saved funnelId. To list available funnelIds use datafest_funnels_list; to create or edit funnels use datafest_funnels_create or datafest_funnels_update. Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        funnelId: z.string().min(1).max(200).describe("Saved funnel ID or funnelId UUID."),
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
        currency: currencyOptionalSchema,
        filters: analyticsFiltersSchema,
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const query: Record<string, string | number | boolean | undefined> = {
        websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
        ...validateAndBuildTimeQuery(args, {
          convertPeriodToBounds: true,
          nowMs: helpers.ctx.nowMs ? helpers.ctx.nowMs() : Date.now(),
        }),
        currency: args.currency,
      };
      appendFiltersToQuery(query, args.filters);
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/analytics/funnels/${encodeURIComponent(args.funnelId)}`,
        query,
      });
    },
  });

  const botSummaryTool = defineTool({
    name: "datafest_bot_traffic_summary",
    title: "Bot Traffic Summary",
    description:
      "Use when inspecting AI crawler, answer-engine, search-index, and training bot requests, companies, and time series for a website. Do not use for top crawled URLs (use datafest_bot_traffic_pages) or cross-account quota usage (use datafest_bot_traffic_usage). Requires analytics:read scope and website owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
        interval: z.enum(["hour", "day", "week", "month"]).optional(),
        category: z
          .enum(["all", "answer_fetch", "search_index", "ai_crawler", "training"])
          .optional(),
        verification: z
          .enum(["all", "ip_verified", "unverified", "user_agent_only"])
          .optional(),
        company: z.string().min(1).max(120).optional(),
        crawlerId: z.string().min(1).max(120).optional(),
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) =>
      expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/analytics/bot-traffic",
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
          ...validateAndBuildTimeQuery(args),
          interval: args.interval,
          category: args.category,
          verification: args.verification,
          company: args.company,
          crawlerId: args.crawlerId,
        },
      }),
  });

  const botPagesTool = defineTool({
    name: "datafest_bot_traffic_pages",
    title: "Bot Traffic Pages",
    description:
      "Use when listing which website URLs are most requested by AI and search crawlers, with optional pageSearch filter and pagination. Requires analytics:read scope and website owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
        interval: z.enum(["hour", "day", "week", "month"]).optional(),
        category: z
          .enum(["all", "answer_fetch", "search_index", "ai_crawler", "training"])
          .optional(),
        verification: z
          .enum(["all", "ip_verified", "unverified", "user_agent_only"])
          .optional(),
        company: z.string().min(1).max(120).optional(),
        crawlerId: z.string().min(1).max(120).optional(),
        pageSearch: z.string().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).max(100_000).optional(),
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) =>
      expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/analytics/bot-traffic/pages",
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
          ...validateAndBuildTimeQuery(args),
          interval: args.interval,
          category: args.category,
          verification: args.verification,
          company: args.company,
          crawlerId: args.crawlerId,
          pageSearch: args.pageSearch,
          limit: args.limit,
          offset: args.offset,
        },
      }),
  });

  return [
    overviewTool,
    timeseriesTool,
    realtimeTool,
    realtimeMapTool,
    metadataTool,
    ...createDimensionTools(),
    goalPropertiesTool,
    funnelQueryTool,
    botSummaryTool,
    botPagesTool,
  ];
}

function createAdminAndPublicTools(): DataFestToolDefinition[] {
  const botUsageTool = defineTool({
    name: "datafest_bot_traffic_usage",
    title: "Account Bot Traffic Usage",
    description:
      "Use when checking account-wide bot-traffic metering across all owned websites. Requires full-account owner credentials and account-usage:read scope (rejected for site-restricted tokens).",
    inputSchema: z
      .object({
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
      })
      .strict(),
    requiredScopes: ["account-usage:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) =>
      expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/admin/bot-traffic/usage",
        query: validateAndBuildTimeQuery(args, {
          convertPeriodToBounds: true,
          nowMs: helpers.ctx.nowMs ? helpers.ctx.nowMs() : Date.now(),
        }),
      }),
  });

  const botSettingsGetTool = defineTool({
    name: "datafest_bot_traffic_settings_get",
    title: "Get Bot Traffic Settings",
    description:
      "Use when reading crawler tracking categories, requireAuthToken, showBotTraffic, and excludedCrawlerIds for a website. Requires settings:read scope and website owner credentials.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["settings:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/bot-traffic/settings`,
      });
    },
  });

  const botSettingsUpdateTool = defineTool({
    name: "datafest_bot_traffic_settings_update",
    title: "Update Bot Traffic Settings",
    description:
      "Use when enabling or disabling crawler tracking categories, requireAuthToken, showBotTraffic, or excludedCrawlerIds on a website. OAuth callers must supply confirm: true and idempotencyKey. Requires settings:write scope and website owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        trackBots: z.boolean().optional(),
        trackAiAnswers: z.boolean().optional(),
        trackSearchIndex: z.boolean().optional(),
        trackTraining: z.boolean().optional(),
        trackOtherCrawlers: z.boolean().optional(),
        requireAuthToken: z.boolean().optional(),
        showBotTraffic: z.boolean().optional(),
        excludedCrawlerIds: z.array(z.string().min(1).max(120)).max(200).optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["settings:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      const { websiteId: _w, confirm: _c, idempotencyKey: _i, ...body } = args;
      return expectRestJson(helpers, {
        method: "PATCH",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/bot-traffic/settings`,
        body,
      });
    },
  });

  const botTokenGetTool = defineTool({
    name: "datafest_bot_traffic_token_get",
    title: "Get Bot Traffic Token Metadata",
    description:
      "Use when checking whether a bot ingestion token is configured, its masked displayToken, and current revision (never returns plaintext token). Requires bot-credentials:read scope and website owner credentials.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["bot-credentials:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/bot-traffic/token`,
      });
    },
  });

  const botTokenCreateTool = defineTool({
    name: "datafest_bot_traffic_token_create",
    title: "Create Bot Traffic Token",
    description:
      "Use when minting a new one-time plaintext bot ingestion token (dfst_b_...). Requires confirm: true (returns dry-run preview otherwise), plus idempotencyKey under OAuth. Requires bot-credentials:write scope and website owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["bot-credentials:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    allowsOneTimeSecret: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "POST",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/bot-traffic/token`,
        body: {},
      });
    },
  });

  const botTokenRotateTool = defineTool({
    name: "datafest_bot_traffic_token_rotate",
    title: "Rotate Bot Traffic Token",
    description:
      "Use when rotating an existing bot ingestion token with optimistic revision/digest checks, invalidating the prior token and returning the new one-time plaintext token. Requires confirm: true (and idempotencyKey under OAuth). Requires bot-credentials:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        expectedRevision: z.number().int().min(0).optional(),
        previousDigest: z.string().min(1).max(256).optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["bot-credentials:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    allowsOneTimeSecret: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      const { websiteId: _w, confirm: _c, idempotencyKey: _i, ...body } = args;
      return expectRestJson(helpers, {
        method: "PUT",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/bot-traffic/token`,
        body,
      });
    },
  });

  const botTokenDeleteTool = defineTool({
    name: "datafest_bot_traffic_token_delete",
    title: "Revoke Bot Traffic Token",
    description:
      "Use when permanently revoking a website's bot ingestion token. Requires confirm: true (and idempotencyKey under OAuth). Requires bot-credentials:write scope and website owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["bot-credentials:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "DELETE",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/bot-traffic/token`,
      });
    },
  });

  const mentionsListTool = defineTool({
    name: "datafest_mentions_list",
    title: "List Social Mentions",
    description:
      "Use when searching social mentions (X / Reddit) correlated with website analytics over a date range. Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
        q: z.string().min(1).max(200).optional(),
        platform: z.enum(["x", "reddit"]).optional(),
        order: z.enum(["asc", "desc"]).optional(),
        limit: z.number().int().min(1).max(1000).optional(),
        offset: z.number().int().min(0).max(100_000).optional(),
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) =>
      expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/mentions",
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
          ...validateAndBuildTimeQuery(args, {
            convertPeriodToBounds: true,
            nowMs: helpers.ctx.nowMs ? helpers.ctx.nowMs() : Date.now(),
          }),
          q: args.q,
          platform: args.platform,
          order: args.order,
          limit: args.limit,
          offset: args.offset,
        },
      }),
  });

  const notesListTool = defineTool({
    name: "datafest_notes_list",
    title: "List Traffic Notes",
    description:
      "Use when listing manual or integration annotations attached to a website's traffic timeline. Requires notes:read scope.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["notes:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/notes`,
      });
    },
  });

  const notesCreateTool = defineTool({
    name: "datafest_notes_create",
    title: "Create Traffic Note",
    description:
      "Use when adding a manual launch/deploy note to a website timeline. OAuth callers must supply confirm: true and idempotencyKey. Requires notes:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        text: z.string().min(1).max(1000).describe("Annotation text (1..1000 characters)."),
        timestamp: z.number().finite().optional().describe("Epoch ms timestamp for the note (defaults to now)."),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["notes:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "POST",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/notes`,
        body: {
          text: args.text,
          ...(args.timestamp !== undefined ? { timestamp: args.timestamp } : {}),
          ...(args.idempotencyKey ? { idempotencyKey: args.idempotencyKey } : {}),
        },
        headers: args.idempotencyKey ? { "idempotency-key": args.idempotencyKey } : undefined,
      });
    },
  });

  const notesUpdateTool = defineTool({
    name: "datafest_notes_update",
    title: "Update Traffic Note",
    description:
      "Use when editing text or timestamp on an existing traffic note. OAuth callers must supply confirm: true and idempotencyKey. Requires notes:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        noteId: z.string().min(1).max(200),
        text: z.string().min(1).max(1000).optional(),
        timestamp: z.number().finite().optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["notes:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      if (args.text === undefined && args.timestamp === undefined) {
        throw createHttpError(
          "Provide at least one field to update: text or timestamp.",
          400,
          "empty_update",
        );
      }
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "PUT",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/notes/${encodeURIComponent(args.noteId)}`,
        body: {
          ...(args.text !== undefined ? { text: args.text } : {}),
          ...(args.timestamp !== undefined ? { timestamp: args.timestamp } : {}),
        },
      });
    },
  });

  const notesDeleteTool = defineTool({
    name: "datafest_notes_delete",
    title: "Delete Traffic Note",
    description:
      "Use when deleting a traffic note by noteId. Requires confirm: true (and idempotencyKey under OAuth). Requires notes:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        noteId: z.string().min(1).max(200),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["notes:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "DELETE",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/notes/${encodeURIComponent(args.noteId)}`,
      });
    },
  });

  const websitesListTool = defineTool({
    name: "datafest_websites_list",
    title: "List Websites",
    description:
      "Use when discovering all websites accessible to the current token along with their websiteId, domain, timezone, and currency. Requires websites:read scope.",
    inputSchema: z.object({}).strict(),
    requiredScopes: ["websites:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (_args, helpers) =>
      expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/admin/websites",
      }),
  });

  const websitesGetTool = defineTool({
    name: "datafest_websites_get",
    title: "Get Website Configuration",
    description:
      "Use when reading full settings, exclusions, mentionKeywords, and public sharing status for one website. Do not use for analytics KPIs (use datafest_analytics_overview or datafest_analytics_metadata). Requires websites:read scope.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["websites:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}`,
      });
    },
  });

  const websitesCreateTool = defineTool({
    name: "datafest_websites_create",
    title: "Create Website",
    description:
      "Use when provisioning a new tracked website property under the authenticated account. Requires full-account token (not site-restricted), confirm: true + idempotencyKey under OAuth, and websites:write scope.",
    inputSchema: z
      .object({
        domain: z.string().min(1).max(255).describe("Primary hostname or domain, e.g. 'example.com'."),
        name: z.string().min(1).max(120).optional(),
        timezone: timezoneOptionalSchema,
        currency: currencyOptionalSchema,
        isCookieless: z.boolean().optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["websites:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      const { confirm: _c, idempotencyKey: _i, ...body } = args;
      return expectRestJson(helpers, {
        method: "POST",
        path: "/api/v1/admin/websites",
        body,
      });
    },
  });

  const websitesUpdateTool = defineTool({
    name: "datafest_websites_update",
    title: "Update Website Settings",
    description:
      "Use when updating website domain, name, timezone, currency (rescales FX ledger), hostnames, attack mode, public dashboard settings, mention keywords, or exclusions. OAuth callers require confirm: true and idempotencyKey. Requires settings:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        expectedRevision: z.number().int().min(0).optional(),
        domain: z.string().min(1).max(255).optional(),
        name: z.string().min(1).max(120).nullable().optional(),
        logoUrl: z.string().min(1).max(500).nullable().optional(),
        timezone: timezoneOptionalSchema,
        currency: currencyOptionalSchema,
        isCookieless: z.boolean().optional(),
        isAllHostnamesAllowed: z.boolean().optional(),
        allowedHostnames: z.array(z.string().min(1).max(255)).max(100).optional(),
        revenueMetric: z.enum(["net", "gross"]).optional(),
        includeRenewalRevenue: z.boolean().optional(),
        isAttackModeEnabled: z.boolean().optional(),
        isPublicDashboardEnabled: z.boolean().optional(),
        publicShareSlug: z.string().min(1).max(120).nullable().optional(),
        mentionKeywords: z.array(z.string().min(1).max(120)).max(50).optional(),
        exclusions: z
          .object({
            paths: z.array(z.string().min(1).max(255)).max(200).optional(),
            ips: z.array(z.string().min(1).max(120)).max(200).optional(),
            countries: z.array(z.string().min(2).max(4)).max(200).optional(),
            hostnames: z.array(z.string().min(1).max(255)).max(200).optional(),
          })
          .strict()
          .optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["settings:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      const { websiteId: _w, confirm: _c, idempotencyKey: _i, ...body } = args;
      return expectRestJson(helpers, {
        method: "PUT",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}`,
        body,
      });
    },
  });

  const apiKeysListTool = defineTool({
    name: "datafest_apikeys_list",
    title: "List Website API Keys",
    description:
      "Use when inspecting site-scoped API keys (dfst_k_...) for a website. Returns masked displayKey metadata and never reveals plaintext keys. Requires api-keys:read scope and website owner credentials.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["api-keys:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/apikeys`,
      });
    },
  });

  const apiKeysCreateTool = defineTool({
    name: "datafest_apikeys_create",
    title: "Create Website API Key",
    description:
      "Use when minting a new site-scoped API key (dfst_k_...), returning the plaintext key strictly once. Requires confirm: true (dry-run preview otherwise) and idempotencyKey under OAuth. Requires api-keys:write scope and owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        name: z.string().min(1).max(120).optional(),
        permissions: z.array(z.string().min(1).max(64)).max(20).optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["api-keys:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    allowsOneTimeSecret: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "POST",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/apikeys`,
        body: {
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.permissions !== undefined ? { permissions: args.permissions } : {}),
        },
      });
    },
  });

  const apiKeysRollTool = defineTool({
    name: "datafest_apikeys_roll",
    title: "Roll Website API Key",
    description:
      "Use when rotating an existing site API key by apiKeyId, revoking the old secret and returning the new plaintext key once. Requires confirm: true (and idempotencyKey under OAuth). Requires api-keys:write scope and owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        apiKeyId: z.string().min(1).max(200),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["api-keys:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    allowsOneTimeSecret: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "PUT",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/apikeys/${encodeURIComponent(args.apiKeyId)}`,
        body: {},
      });
    },
  });

  const apiKeysDeleteTool = defineTool({
    name: "datafest_apikeys_delete",
    title: "Revoke Website API Key",
    description:
      "Use when permanently revoking a site API key by apiKeyId. Requires confirm: true (and idempotencyKey under OAuth). Requires api-keys:write scope and owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        apiKeyId: z.string().min(1).max(200),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["api-keys:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "DELETE",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/apikeys/${encodeURIComponent(args.apiKeyId)}`,
      });
    },
  });

  const teamListTool = defineTool({
    name: "datafest_team_list",
    title: "List Team Members",
    description:
      "Use when listing active and pending team members and roles (viewer or member) on a website. Requires team:read scope.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["team:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/team`,
      });
    },
  });

  const teamInviteTool = defineTool({
    name: "datafest_team_invite",
    title: "Invite Team Member",
    description:
      "Use when inviting a collaborator by email with role 'viewer' or 'member' in pending status (invitationToken is automatically redacted from tool output). OAuth callers require confirm: true and idempotencyKey. Requires team:write scope and owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        email: z.string().email().max(255),
        role: z.enum(["viewer", "member"]).optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["team:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "POST",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/team`,
        body: {
          email: args.email,
          ...(args.role !== undefined ? { role: args.role } : {}),
        },
      });
    },
  });

  const teamRemoveTool = defineTool({
    name: "datafest_team_remove",
    title: "Remove Team Member",
    description:
      "Use when removing a member or revoking a pending invite by userId and revoking their site tokens. Requires confirm: true (and idempotencyKey under OAuth). Requires team:write scope and owner credentials.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        userId: z.string().min(1).max(200),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["team:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "DELETE",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/team/${encodeURIComponent(args.userId)}`,
      });
    },
  });

  const goalsTrackTool = defineTool({
    name: "datafest_goals_track",
    title: "Track Server Goal Event",
    description:
      "Use when recording a conversion or custom goal event server-side for an existing visitorId UUID. OAuth callers require confirm: true and idempotencyKey. Requires goals:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        visitorId: z.string().min(1).max(100).describe("Existing visitor UUID."),
        name: z.string().min(1).max(64).describe("Goal event name (e.g. 'signup')."),
        description: z.string().max(255).optional(),
        metadata: z
          .record(z.string().min(1).max(64), z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe("Up to 10 scalar metadata key-value pairs."),
        timestamp: z.union([z.string().min(1).max(64), z.number().finite()]).optional(),
        eventId: z.string().min(1).max(128).optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["goals:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      if (!UUID_RE.test(args.visitorId.trim())) {
        throw createHttpError(
          "visitorId must be a valid UUID (lookup visitor IDs via datafest_visitors_search).",
          400,
          "invalid_visitor_id",
        );
      }
      return expectRestJson(helpers, {
        method: "POST",
        path: "/api/v1/goals",
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
        },
        body: {
          datafest_visitor_id: args.visitorId.trim(),
          name: args.name,
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
          ...(args.timestamp !== undefined ? { timestamp: args.timestamp } : {}),
          ...(args.eventId !== undefined ? { eventId: args.eventId } : {}),
        },
        headers: args.idempotencyKey ? { "idempotency-key": args.idempotencyKey } : undefined,
      });
    },
  });

  const goalsDeleteEventsTool = defineTool({
    name: "datafest_goals_delete_events",
    title: "Delete Goal Events",
    description:
      "Use when soft-deleting tracked goal events matching at least one filter (visitorId, name, or startAt+endAt). Requires confirm: true (and idempotencyKey under OAuth). Requires goals:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        visitorId: z.string().min(1).max(100).optional(),
        name: z.string().min(1).max(64).optional(),
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["goals:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    execute: async (args, helpers) => {
      if (args.visitorId && !UUID_RE.test(args.visitorId.trim())) {
        throw createHttpError("visitorId must be a valid UUID.", 400, "invalid_visitor_id");
      }
      if ((args.startAt !== undefined) !== (args.endAt !== undefined)) {
        throw createHttpError(
          "Provide both startAt and endAt together when deleting by time range.",
          400,
          "invalid_time_range",
        );
      }
      if (!args.visitorId && !args.name && args.startAt === undefined) {
        throw createHttpError(
          "At least one filter (visitorId, name, or startAt + endAt) is required before deleting goal events.",
          400,
          "missing_delete_filter",
        );
      }
      return expectRestJson(helpers, {
        method: "DELETE",
        path: "/api/v1/goals",
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
          datafest_visitor_id: args.visitorId?.trim(),
          name: args.name,
          startAt: args.startAt !== undefined ? String(args.startAt) : undefined,
          endAt: args.endAt !== undefined ? String(args.endAt) : undefined,
          timezone: args.timezone,
        },
      });
    },
  });

  const goalsListTool = defineTool({
    name: "datafest_goals_list",
    title: "List Configured Goals",
    description:
      "Use when retrieving observed goals and goal customization definitions together for a website. Do not use for metric breakdown sorting (use datafest_analytics_goals_breakdown). Requires goals:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
      })
      .strict(),
    requiredScopes: ["goals:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/goals`,
        query: validateAndBuildTimeQuery(args),
      });
    },
  });

  const goalsCustomizationsListTool = defineTool({
    name: "datafest_goals_customizations_list",
    title: "List Goal Customizations",
    description:
      "Use when reading saved goal display names, colors, descriptions, hidden flags, and sort order on a website. Requires goals:read scope.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["goals:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/goals/customizations`,
      });
    },
  });

  const goalsCustomizationsUpdateTool = defineTool({
    name: "datafest_goals_customizations_update",
    title: "Update Goal Customization",
    description:
      "Use when customizing a goal's displayName, palette/hex color, description, visibility, or sortOrder. OAuth callers require confirm: true and idempotencyKey. Requires goals:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        goalName: z.string().min(1).max(64),
        displayName: z.string().min(1).max(120).optional(),
        color: z.string().min(1).max(64).optional(),
        description: z.string().max(255).optional(),
        hidden: z.boolean().optional(),
        sortOrder: z.number().int().min(0).max(10_000).optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["goals:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      if (args.color !== undefined && !isValidGoalColor(args.color)) {
        throw createHttpError(
          `Invalid goal color "${args.color}". Provide a supported hex (#rrggbb) or DataFest color token.`,
          400,
          "invalid_goal_color",
        );
      }
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      const entry: Record<string, unknown> = {};
      if (args.displayName !== undefined) entry.displayName = args.displayName;
      if (args.color !== undefined) entry.color = args.color;
      if (args.description !== undefined) entry.description = args.description;
      if (args.hidden !== undefined) entry.hidden = args.hidden;
      if (args.sortOrder !== undefined) entry.sortOrder = args.sortOrder;
      return expectRestJson(helpers, {
        method: "PATCH",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/goals/customizations`,
        body: { [args.goalName]: entry },
      });
    },
  });

  const goalsCustomizationsResetTool = defineTool({
    name: "datafest_goals_customizations_reset",
    title: "Reset Goal Customizations",
    description:
      "Use when clearing customization metadata for one goalName (or all goals when goalName is omitted). Requires confirm: true (and idempotencyKey under OAuth). Requires goals:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        goalName: z.string().min(1).max(64).optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["goals:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "DELETE",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/goals/customizations`,
        query: args.goalName ? { name: args.goalName } : undefined,
      });
    },
  });

  const funnelsListTool = defineTool({
    name: "datafest_funnels_list",
    title: "List Saved Funnels",
    description:
      "Use when listing saved funnel definitions and steps for a website before querying conversion metrics via datafest_analytics_funnel. Requires funnels:read scope.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["funnels:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/funnels`,
      });
    },
  });

  const funnelsCreateTool = defineTool({
    name: "datafest_funnels_create",
    title: "Create Funnel",
    description:
      "Use when creating a 2..8 step goal/pageview conversion funnel on a website. OAuth callers require confirm: true and idempotencyKey. Requires funnels:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        funnelId: z.string().min(1).max(120).optional(),
        name: z.string().min(1).max(100),
        steps: z.array(funnelStepSchema).min(2).max(8),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["funnels:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      const { websiteId: _w, confirm: _c, idempotencyKey: _i, ...body } = args;
      return expectRestJson(helpers, {
        method: "POST",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/funnels`,
        body,
      });
    },
  });

  const funnelsUpdateTool = defineTool({
    name: "datafest_funnels_update",
    title: "Update Funnel",
    description:
      "Use when updating the name or 2..10 steps on an existing saved funnelId. OAuth callers require confirm: true and idempotencyKey. Requires funnels:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        funnelId: z.string().min(1).max(200),
        name: z.string().min(1).max(100).optional(),
        steps: z.array(funnelStepSchema).min(2).max(10).optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["funnels:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      if (args.name === undefined && args.steps === undefined) {
        throw createHttpError(
          "Provide name and/or steps to update the funnel.",
          400,
          "empty_update",
        );
      }
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      const { websiteId: _w, funnelId: _f, confirm: _c, idempotencyKey: _i, ...body } = args;
      return expectRestJson(helpers, {
        method: "PUT",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/funnels/${encodeURIComponent(args.funnelId)}`,
        body,
      });
    },
  });

  const funnelsDeleteTool = defineTool({
    name: "datafest_funnels_delete",
    title: "Delete Funnel",
    description:
      "Use when archiving or deleting a saved funnel by funnelId. Requires confirm: true (and idempotencyKey under OAuth). Requires funnels:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        funnelId: z.string().min(1).max(200),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["funnels:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "DELETE",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/funnels/${encodeURIComponent(args.funnelId)}`,
      });
    },
  });

  const visitorsSearchTool = defineTool({
    name: "datafest_visitors_search",
    title: "Search Visitors",
    description:
      "Use when searching individual visitors by visited page, goal completion, payment status, geo, device, or UTM attributes. Strips query strings/fragments and omits profiles/adClickIds/predictions unless token has visitors:details. Requires analytics:read and visitors:read scopes.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        period: periodSchema,
        startAt: startAtOptionalSchema,
        endAt: endAtOptionalSchema,
        timezone: timezoneOptionalSchema,
        currency: currencyOptionalSchema,
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).max(10_000).optional(),
        visitedPage: z.string().min(1).max(500).optional(),
        visitedPageContains: z.string().min(1).max(500).optional(),
        completedGoal: z.string().min(1).max(64).optional(),
        visitCount: z.union([z.number().int().min(1), z.string().min(1).max(32)]).optional(),
        country: z.string().min(1).max(64).optional(),
        region: z.string().min(1).max(120).optional(),
        city: z.string().min(1).max(120).optional(),
        browser: z.string().min(1).max(120).optional(),
        os: z.string().min(1).max(120).optional(),
        device: z.string().min(1).max(64).optional(),
        referrer: z.string().min(1).max(500).optional(),
        hostname: z.string().min(1).max(255).optional(),
        utm_source: z.string().min(1).max(200).optional(),
        utm_medium: z.string().min(1).max(200).optional(),
        utm_campaign: z.string().min(1).max(200).optional(),
        utm_content: z.string().min(1).max(200).optional(),
        utm_term: z.string().min(1).max(200).optional(),
        ref: z.string().min(1).max(200).optional(),
        source: z.string().min(1).max(200).optional(),
        via: z.string().min(1).max(200).optional(),
        isCustomer: z.boolean().optional(),
      })
      .strict(),
    requiredScopes: ["analytics:read", "visitors:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const timeQuery = validateAndBuildTimeQuery(args, {
        convertPeriodToBounds: true,
        nowMs: helpers.ctx.nowMs ? helpers.ctx.nowMs() : Date.now(),
      });
      const payload = await expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/visitors",
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
          ...timeQuery,
          currency: args.currency,
          limit: args.limit,
          offset: args.offset,
          visitedPage: args.visitedPage,
          visitedPageContains: args.visitedPageContains,
          completedGoal: args.completedGoal,
          visitCount: args.visitCount !== undefined ? String(args.visitCount) : undefined,
          country: args.country,
          region: args.region,
          city: args.city,
          browser: args.browser,
          os: args.os,
          device: args.device,
          referrer: args.referrer,
          hostname: args.hostname,
          utm_source: args.utm_source,
          utm_medium: args.utm_medium,
          utm_campaign: args.utm_campaign,
          utm_content: args.utm_content,
          utm_term: args.utm_term,
          ref: args.ref,
          source: args.source,
          via: args.via,
          isCustomer: args.isCustomer,
        },
      });
      const includeDetails = callerHasScope(helpers.caller, "visitors:details");
      return applyVisitorPrivacyFilter(payload, includeDetails);
    },
  });

  const visitorsGetTool = defineTool({
    name: "datafest_visitors_get",
    title: "Get Visitor Journey",
    description:
      "Use when reading one visitor's timeline, identity summary, and conversion metrics by visitorId UUID. Redacts query strings/fragments, profiles, adClickIds, rich context, and predictions unless token has visitors:details. Requires analytics:read and visitors:read scopes.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        visitorId: z.string().min(1).max(100).describe("Visitor UUID found via datafest_visitors_search."),
        currency: currencyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["analytics:read", "visitors:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      if (!UUID_RE.test(args.visitorId.trim())) {
        throw createHttpError(
          "visitorId must be a valid UUID. Look up visitor IDs via datafest_visitors_search.",
          400,
          "invalid_visitor_id",
        );
      }
      const payload = await expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/visitors/${encodeURIComponent(args.visitorId.trim())}`,
        query: {
          websiteId: args.websiteId ?? helpers.ctx.defaultWebsiteId,
          currency: args.currency,
        },
      });
      const includeDetails = callerHasScope(helpers.caller, "visitors:details");
      return applyVisitorPrivacyFilter(payload, includeDetails);
    },
  });

  const alertsListTool = defineTool({
    name: "datafest_alerts_list",
    title: "List Alerts",
    description:
      "Use when listing configured alerts and recent delivery logs for a website (secrets omitted). Requires alerts:read scope.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["alerts:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/alerts`,
      });
    },
  });

  const alertsCreateTool = defineTool({
    name: "datafest_alerts_create",
    title: "Create Alert",
    description:
      "Use when creating an email or webhook alert rule triggered on capture, goal, or threshold conditions. OAuth callers require confirm: true and idempotencyKey. Requires alerts:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        alertId: z.string().min(1).max(120).optional(),
        name: z.string().min(1).max(120),
        trigger: z.enum(["capture", "goal", "threshold"]),
        goalNames: z.array(z.string().min(1).max(64)).max(50).optional(),
        threshold: alertThresholdSchema.nullable().optional(),
        filters: z.array(alertFilterItemSchema).max(20).optional(),
        destinationType: z.enum(["email", "webhook"]),
        recipients: z.array(z.string().email().max(255)).max(25).optional(),
        webhookUrl: z.string().url().max(500).nullable().optional(),
        webhookSecret: z.string().min(8).max(256).nullable().optional(),
        subject: z.string().max(200).nullable().optional(),
        message: z.string().max(2000).optional(),
        isEnabled: z.boolean().optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["alerts:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      const { websiteId: _w, confirm: _c, idempotencyKey: _i, ...body } = args;
      return expectRestJson(helpers, {
        method: "POST",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/alerts`,
        body,
      });
    },
  });

  const alertsUpdateTool = defineTool({
    name: "datafest_alerts_update",
    title: "Update Alert",
    description:
      "Use when updating configuration, recipients, thresholds, or enabled state on an existing alertId. OAuth callers require confirm: true and idempotencyKey. Requires alerts:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        alertId: z.string().min(1).max(200),
        name: z.string().min(1).max(120).optional(),
        trigger: z.enum(["capture", "goal", "threshold"]).optional(),
        goalNames: z.array(z.string().min(1).max(64)).max(50).optional(),
        threshold: alertThresholdSchema.nullable().optional(),
        filters: z.array(alertFilterItemSchema).max(20).optional(),
        destinationType: z.enum(["email", "webhook"]).optional(),
        recipients: z.array(z.string().email().max(255)).max(25).optional(),
        webhookUrl: z.string().url().max(500).nullable().optional(),
        webhookSecret: z.string().min(8).max(256).nullable().optional(),
        subject: z.string().max(200).nullable().optional(),
        message: z.string().max(2000).optional(),
        isEnabled: z.boolean().optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["alerts:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      const { websiteId: _w, alertId: _a, confirm: _c, idempotencyKey: _i, ...body } = args;
      return expectRestJson(helpers, {
        method: "PUT",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/alerts/${encodeURIComponent(args.alertId)}`,
        body,
      });
    },
  });

  const alertsDeleteTool = defineTool({
    name: "datafest_alerts_delete",
    title: "Delete Alert",
    description:
      "Use when archiving or deleting an alert rule by alertId. Requires confirm: true (and idempotencyKey under OAuth). Requires alerts:write scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        alertId: z.string().min(1).max(200),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["alerts:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "DELETE",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/alerts/${encodeURIComponent(args.alertId)}`,
      });
    },
  });

  const alertsHistoryTool = defineTool({
    name: "datafest_alerts_history",
    title: "List Alert Delivery History",
    description:
      "Use when inspecting alert, weekly report, or spike delivery logs filtered by status, kind, or alertId. Requires alerts:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        alertId: z.string().min(1).max(200).optional(),
        kind: z.enum(["alert", "weekly_report", "spike_report"]).optional(),
        status: z.enum(["pending", "sending", "sent", "failed", "skipped"]).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).max(100_000).optional(),
      })
      .strict(),
    requiredScopes: ["alerts:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/alerts/history`,
        query: {
          alertId: args.alertId,
          kind: args.kind,
          status: args.status,
          limit: args.limit,
          offset: args.offset,
        },
      });
    },
  });

  const accountGetTool = defineTool({
    name: "datafest_account_get",
    title: "Get Operator Account",
    description:
      "Use when reading the authenticated operator's account profile (id, email, name, image, createdAt). Requires account:read scope.",
    inputSchema: z.object({}).strict(),
    requiredScopes: ["account:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (_args, helpers) =>
      expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/admin/account",
      }),
  });

  const accountUpdateTool = defineTool({
    name: "datafest_account_update",
    title: "Update Operator Account",
    description:
      "Use when updating the authenticated operator's display name or avatar image URL. OAuth callers require confirm: true and idempotencyKey. Requires account:write scope.",
    inputSchema: z
      .object({
        name: z.string().min(1).max(120).nullable().optional(),
        image: z.string().min(1).max(250).nullable().optional(),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["account:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    execute: async (args, helpers) => {
      if (args.name === undefined && args.image === undefined) {
        throw createHttpError(
          "Provide name and/or image to update the account.",
          400,
          "empty_update",
        );
      }
      return expectRestJson(helpers, {
        method: "PUT",
        path: "/api/v1/admin/account",
        body: {
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.image !== undefined ? { image: args.image } : {}),
        },
      });
    },
  });

  const accessTokensListTool = defineTool({
    name: "datafest_access_tokens_list",
    title: "List Account Access Tokens",
    description:
      "Use when listing account-level access tokens (dfst_t_...) scoped to the caller's ownership/OAuth consent. Never returns plaintext tokens. Requires access-tokens:read scope.",
    inputSchema: z.object({}).strict(),
    requiredScopes: ["access-tokens:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (_args, helpers) =>
      expectRestJson(helpers, {
        method: "GET",
        path: "/api/v1/admin/access-tokens",
      }),
  });

  const accessTokensCreateTool = defineTool({
    name: "datafest_access_tokens_create",
    title: "Create Account Access Token",
    description:
      "Use when minting a new account access token (dfst_t_...), returning the plaintext token strictly once. Enforces that requested permissions and websiteIds never exceed the caller's own granted ceiling. Requires confirm: true (and idempotencyKey under OAuth). Requires access-tokens:write scope.",
    inputSchema: z
      .object({
        name: z.string().min(1).max(120).optional(),
        permissions: z
          .array(z.string().min(1).max(64))
          .min(1)
          .max(CANONICAL_TOKEN_SCOPES.length + 5)
          .optional()
          .describe("Requested scopes; must be a subset of the caller's granted scopes."),
        websiteIds: z
          .array(z.string().min(1).max(200))
          .max(100)
          .optional()
          .describe("Website allowlist; required and bounded if the caller itself is website-restricted."),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["access-tokens:write"],
    annotations: WRITE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    allowsOneTimeSecret: true,
    execute: async (args, helpers) => {
      let requestedPerms: string[];
      try {
        requestedPerms = assertValidTokenScopes(
          args.permissions && args.permissions.length > 0 ? args.permissions : ["analytics:read"],
        );
      } catch (err) {
        throw createHttpError(
          err instanceof Error ? err.message : "Invalid token scope.",
          400,
          "invalid_scope",
        );
      }
      if (helpers.caller.tokenId !== null || helpers.caller.permissions.size > 0) {
        const disallowed = requestedPerms.filter((p) => !callerHasScope(helpers.caller, p));
        if (disallowed.length > 0) {
          throw createHttpError(
            `Cannot mint token with permissions exceeding caller ceiling: [${disallowed.join(", ")}].`,
            403,
            "insufficient_scope",
          );
        }
      }

      const callerAllowedSites = new Set(helpers.caller.websiteIds);
      if (helpers.caller.websiteId) callerAllowedSites.add(helpers.caller.websiteId);
      let effectiveWebsiteIds = args.websiteIds ? [...args.websiteIds] : undefined;
      if (callerAllowedSites.size > 0) {
        if (!effectiveWebsiteIds || effectiveWebsiteIds.length === 0) {
          effectiveWebsiteIds = [...callerAllowedSites];
        } else {
          const disallowedSites = effectiveWebsiteIds.filter((id) => !callerAllowedSites.has(id));
          if (disallowedSites.length > 0) {
            throw createHttpError(
              `Cannot mint token for unauthorized websiteIds: [${disallowedSites.join(", ")}].`,
              403,
              "forbidden",
            );
          }
        }
      }

      return expectRestJson(helpers, {
        method: "POST",
        path: "/api/v1/admin/access-tokens",
        body: {
          ...(args.name !== undefined ? { name: args.name } : {}),
          permissions: requestedPerms,
          ...(effectiveWebsiteIds !== undefined ? { websiteIds: effectiveWebsiteIds } : {}),
        },
      });
    },
  });

  const accessTokensDeleteTool = defineTool({
    name: "datafest_access_tokens_delete",
    title: "Revoke Account Access Token",
    description:
      "Use when revoking an account access token by tokenId (within the caller's consent boundary for OAuth tokens). Requires confirm: true (and idempotencyKey under OAuth). Requires access-tokens:write scope.",
    inputSchema: z
      .object({
        tokenId: z.string().min(1).max(200),
        confirm: confirmOptionalSchema,
        idempotencyKey: idempotencyKeyOptionalSchema,
      })
      .strict(),
    requiredScopes: ["access-tokens:write"],
    annotations: DESTRUCTIVE_ANNOTATIONS,
    isWrite: true,
    confirmGated: true,
    execute: async (args, helpers) =>
      expectRestJson(helpers, {
        method: "DELETE",
        path: `/api/v1/admin/access-tokens/${encodeURIComponent(args.tokenId)}`,
      }),
  });

  const integrationsStatusTool = defineTool({
    name: "datafest_integrations_status",
    title: "Get Payment & Social Integrations Status",
    description:
      "Use when checking which payment providers or social integrations are connected on a website and their non-secret sync/configuration metadata. Requires settings:read scope.",
    inputSchema: z.object({ websiteId: websiteIdOptionalSchema }).strict(),
    requiredScopes: ["settings:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );
      return expectRestJson(helpers, {
        method: "GET",
        path: `/api/v1/admin/websites/${encodeURIComponent(websiteId)}/integrations`,
      });
    },
  });

  return [
    botUsageTool,
    botSettingsGetTool,
    botSettingsUpdateTool,
    botTokenGetTool,
    botTokenCreateTool,
    botTokenRotateTool,
    botTokenDeleteTool,
    mentionsListTool,
    notesListTool,
    notesCreateTool,
    notesUpdateTool,
    notesDeleteTool,
    websitesListTool,
    websitesGetTool,
    websitesCreateTool,
    websitesUpdateTool,
    apiKeysListTool,
    apiKeysCreateTool,
    apiKeysRollTool,
    apiKeysDeleteTool,
    teamListTool,
    teamInviteTool,
    teamRemoveTool,
    goalsTrackTool,
    goalsDeleteEventsTool,
    goalsListTool,
    goalsCustomizationsListTool,
    goalsCustomizationsUpdateTool,
    goalsCustomizationsResetTool,
    funnelsListTool,
    funnelsCreateTool,
    funnelsUpdateTool,
    funnelsDeleteTool,
    visitorsSearchTool,
    visitorsGetTool,
    alertsListTool,
    alertsCreateTool,
    alertsUpdateTool,
    alertsDeleteTool,
    alertsHistoryTool,
    accountGetTool,
    accountUpdateTool,
    accessTokensListTool,
    accessTokensCreateTool,
    accessTokensDeleteTool,
    integrationsStatusTool,
  ];
}

async function resolveWebsiteRoleForAccountsAddon(
  helpers: ToolExecutionHelpers,
  websiteId: string,
): Promise<{
  role: WebsiteRole;
  timezone: string;
  currency: ReturnType<typeof requireCurrencyCode>;
}> {
  if (!helpers.ctx.store || !helpers.caller.ownerUserId) {
    throw createHttpError(
      "AccountsAddon tools require configured store and authenticated owner/member credentials.",
      403,
      "forbidden",
    );
  }
  if (helpers.caller.tokenType === "site") {
    throw createHttpError(
      "Site API keys cannot access AccountsAddon PII endpoints.",
      403,
      "forbidden",
    );
  }
  if (helpers.caller.websiteId && helpers.caller.websiteId !== websiteId) {
    throw createHttpError("Token is not authorized for this website.", 403, "forbidden");
  }
  if (
    helpers.caller.websiteIds.length > 0 &&
    !helpers.caller.websiteIds.includes(websiteId)
  ) {
    throw createHttpError("Token is not authorized for this website.", 403, "forbidden");
  }

  const website = await helpers.ctx.store.getWebsiteById(websiteId);
  if (!website) {
    throw createHttpError(`Website "${websiteId}" not found.`, 404, "not_found");
  }

  let role: WebsiteRole | null = null;
  if (website.ownerUserId === helpers.caller.ownerUserId) {
    role = "owner";
  } else {
    const members = await helpers.ctx.store.listWebsiteMembers(website.websiteId);
    const activeMember = members.find(
      (m) => m.userId === helpers.caller.ownerUserId && m.status === "active",
    );
    role = activeMember?.role ?? null;
  }

  if (!role) {
    throw createHttpError("Authenticated user lacks access to this website.", 403, "forbidden");
  }
  if (role === "viewer") {
    throw createHttpError(
      "AccountsAddon tools require at least member role on the target website (403 for viewer).",
      403,
      "forbidden",
    );
  }

  return {
    role,
    timezone: website.timezone,
    currency: requireCurrencyCode(website.currency, "USD"),
  };
}

function createAccountsAddonTools(): DataFestToolDefinition[] {
  const accountsListTool = defineTool({
    name: "datafest_accounts_list",
    title: "List Linked Accounts (Accounts Addon)",
    description:
      "Use when listing linked customer/member accounts for a website via UserBridgeAdapter (requires member or owner role on websiteId; 403 for viewer or site API key). Do not use for anonymous analytics visitors (use datafest_visitors_search). Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        segment: z.enum(["all", "paid", "active", "free"]).optional(),
        search: z.string().min(1).max(200).optional(),
        sortBy: z.enum(["registeredAt", "paidMinor", "secondaryCount", "lastSeen"]).optional(),
        sortDir: z.enum(["asc", "desc"]).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).max(100_000).optional(),
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      if (helpers.ctx.userBridge === null || helpers.ctx.enableAccountsAddon === false) {
        throw createHttpError("UserBridge addon is disabled.", 404, "accounts_addon_disabled");
      }
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );

      if (helpers.ctx.userBridge && helpers.ctx.store) {
        const access = await resolveWebsiteRoleForAccountsAddon(helpers, websiteId);
        const bridgeCtx: BridgeContext & { operatorRole?: WebsiteRole } = {
          websiteId,
          timezone: access.timezone,
          currency: access.currency,
          store: helpers.ctx.store,
          ...(helpers.ctx.convexActionCtx !== undefined
            ? { convexActionCtx: helpers.ctx.convexActionCtx }
            : {}),
          operatorRole: access.role,
        };
        const res = await helpers.ctx.userBridge.listAccounts(bridgeCtx, {
          websiteId,
          segment: args.segment,
          search: args.search,
          sortBy: args.sortBy,
          sortDir: args.sortDir,
          limit: args.limit ?? 50,
          offset: args.offset ?? 0,
        });
        return { status: "success", data: res };
      }

      if (helpers.ctx.handler || helpers.ctx.baseUrl) {
        return expectRestJson(helpers, {
          method: "GET",
          path: `/api/dashboard/websites/${encodeURIComponent(websiteId)}/accounts`,
          query: {
            segment: args.segment,
            search: args.search,
            sortBy: args.sortBy,
            sortDir: args.sortDir,
            limit: args.limit,
            offset: args.offset,
          },
        });
      }

      throw createHttpError("UserBridge addon is not configured.", 404, "accounts_addon_disabled");
    },
  });

  const person360GetTool = defineTool({
    name: "datafest_person360_get",
    title: "Get Person 360 Dossier (Accounts Addon)",
    description:
      "Use when retrieving a linked customer/account 360 dossier by accountId, email, or visitorId via UserBridgeAdapter (requires member or owner role on websiteId; 403 for viewer or site API key). Requires analytics:read scope.",
    inputSchema: z
      .object({
        websiteId: websiteIdOptionalSchema,
        accountId: z.string().min(1).max(200).optional(),
        email: z.string().email().max(255).optional(),
        visitorId: z.string().min(1).max(100).optional(),
      })
      .strict(),
    requiredScopes: ["analytics:read"],
    annotations: READ_ANNOTATIONS,
    isWrite: false,
    execute: async (args, helpers) => {
      if (helpers.ctx.userBridge === null || helpers.ctx.enableAccountsAddon === false) {
        throw createHttpError("UserBridge addon is disabled.", 404, "accounts_addon_disabled");
      }
      if (!args.accountId && !args.email && !args.visitorId) {
        throw createHttpError(
          "Provide at least one lookup identifier: accountId, email, or visitorId.",
          400,
          "missing_lookup_key",
        );
      }
      if (args.visitorId && !UUID_RE.test(args.visitorId.trim())) {
        throw createHttpError("visitorId must be a valid UUID.", 400, "invalid_visitor_id");
      }
      const websiteId = await resolveWebsiteIdForTool(
        helpers.ctx,
        helpers.extra,
        helpers.caller,
        args.websiteId,
      );

      if (helpers.ctx.userBridge && helpers.ctx.store) {
        const access = await resolveWebsiteRoleForAccountsAddon(helpers, websiteId);
        const bridgeCtx: BridgeContext & { operatorRole?: WebsiteRole } = {
          websiteId,
          timezone: access.timezone,
          currency: access.currency,
          store: helpers.ctx.store,
          ...(helpers.ctx.convexActionCtx !== undefined
            ? { convexActionCtx: helpers.ctx.convexActionCtx }
            : {}),
          operatorRole: access.role,
        };
        const person = await helpers.ctx.userBridge.getPerson360(bridgeCtx, {
          websiteId,
          accountId: args.accountId,
          email: args.email,
          visitorId: args.visitorId?.trim(),
        });
        if (!person) {
          throw createHttpError("Account person dossier not found.", 404, "not_found");
        }
        return { status: "success", data: { person } };
      }

      if (helpers.ctx.handler || helpers.ctx.baseUrl) {
        return expectRestJson(helpers, {
          method: "GET",
          path: `/api/dashboard/websites/${encodeURIComponent(websiteId)}/accounts/person`,
          query: {
            accountId: args.accountId,
            email: args.email,
            visitorId: args.visitorId?.trim(),
          },
        });
      }

      throw createHttpError("UserBridge addon is not configured.", 404, "accounts_addon_disabled");
    },
  });

  return [accountsListTool, person360GetTool];
}

export function buildDataFestTools(
  options: { includeAccountsAddon?: boolean } = {},
): DataFestToolDefinition[] {
  const base = [...createAnalyticsAndBotTools(), ...createAdminAndPublicTools()];
  if (options.includeAccountsAddon === false) {
    return base;
  }
  return [...base, ...createAccountsAddonTools()];
}

export const DATAFEST_TOOLS: readonly DataFestToolDefinition[] = buildDataFestTools({
  includeAccountsAddon: true,
});

export const DATAFEST_TOOL_NAMES: readonly string[] = DATAFEST_TOOLS.map((t) => t.name);

function formatToolError(
  message: string,
  meta?: Record<string, unknown>,
): ExecutedToolResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
    ...(meta ? { _meta: meta } : {}),
  };
}

function buildDryRunPreview(
  tool: DataFestToolDefinition,
  parsedArgs: Record<string, unknown>,
): Record<string, unknown> {
  const previewArgs = sanitizeMcpOutput(parsedArgs) as Record<string, unknown>;
  delete previewArgs.confirm;
  return {
    status: "preview",
    dryRun: true,
    confirmRequired: true,
    tool: tool.name,
    action: tool.title,
    destructive: tool.annotations.destructiveHint === true,
    requiredScopes: tool.requiredScopes,
    arguments: previewArgs,
    message: `Dry-run preview for ${tool.name}. No mutation executed. Pass confirm: true to apply.`,
  };
}

const inFlightOAuthWrites = new Map<string, Promise<void>>();

export async function executeDataFestTool(
  tool: DataFestToolDefinition,
  rawArgs: unknown,
  ctx: DataFestMcpToolContext,
  extra?: DataFestToolExecutionExtra,
): Promise<ExecutedToolResult> {
  const origin = (
    ctx.publicBaseUrl ??
    ctx.baseUrl ??
    extra?.requestOrigin ??
    DEFAULT_MCP_ORIGIN
  ).replace(/\/+$/, "");

  let releaseInFlight: (() => void) | null = null;
  let inFlightKey: string | null = null;

  try {
    assertMcpInputSize(rawArgs ?? {});
    const parsed = tool.inputSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      return formatToolError(
        `Invalid arguments for ${tool.name}: ${parsed.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ")}`,
      );
    }
    const args = parsed.data as Record<string, unknown>;

    const caller = await resolveMcpCaller(ctx, extra);
    const scopeCheck = assertCallerScopes(caller, tool.requiredScopes, origin);
    if (!scopeCheck.ok) {
      return formatToolError(scopeCheck.message, {
        "mcp/www_authenticate": [scopeCheck.wwwAuthenticate],
      });
    }

    let idempotencyCtx:
      | { userId: string; clientId: string; consentId: string; argsHash: string; key: string }
      | undefined;

    if (tool.isWrite && caller.tokenType === "oauth") {
      if (args.confirm !== true) {
        return formatToolError(
          `OAuth writes on ${tool.name} require confirm: true alongside an idempotencyKey (8..128 characters). No mutation was executed.`,
          {
            dryRunPreview: buildDryRunPreview(tool, args),
          },
        );
      }
      const idemRaw = typeof args.idempotencyKey === "string" ? args.idempotencyKey.trim() : "";
      if (idemRaw.length < 8 || idemRaw.length > 128) {
        return formatToolError(
          `OAuth writes on ${tool.name} require idempotencyKey (8..128 characters) to ensure safe retry semantics.`,
        );
      }

      const lockClientId = caller.oauthClientId ?? "oauth_client";
      const lockUserId = caller.ownerUserId ?? "oauth_user";
      const lockConsentId = caller.oauthConsentId ?? caller.tokenId ?? "oauth_consent";
      const lockKey = `${lockUserId}:${lockClientId}:${lockConsentId}:${idemRaw}`;
      while (inFlightOAuthWrites.has(lockKey)) {
        await inFlightOAuthWrites.get(lockKey);
      }
      let resolveLock!: () => void;
      const lockPromise = new Promise<void>((resolve) => {
        resolveLock = resolve;
      });
      inFlightKey = lockKey;
      releaseInFlight = resolveLock;
      inFlightOAuthWrites.set(lockKey, lockPromise);

      if (typeof args.websiteId === "string" && args.websiteId.trim()) {
        await assertSiteMembershipForCaller(ctx, caller, args.websiteId.trim());
      }

      const { confirm: _c, idempotencyKey: _i, ...argsWithoutControls } = args;
      const replayCheck = await checkOrReplayOAuthWriteIdempotency(
        ctx,
        caller,
        tool.name,
        argsWithoutControls,
        idemRaw,
      );
      if (replayCheck.hit) {
        if (replayCheck.conflict) {
          return formatToolError(replayCheck.message, { status: 409, code: "idempotency_conflict" });
        }
        const sanitizedReplay = sanitizeMcpOutput(replayCheck.cachedPayload, {
          allowOneTimeSecret: false,
          bearerToken: caller.token,
        });
        const wrappedReplay =
          sanitizedReplay &&
          typeof sanitizedReplay === "object" &&
          !Array.isArray(sanitizedReplay)
            ? { ...(sanitizedReplay as Record<string, unknown>), replayed: true }
            : { data: sanitizedReplay, replayed: true };
        const capped = enforceMcpOutputCap(wrappedReplay);
        return {
          content: [{ type: "text", text: capped.text }],
          ...(capped.data && typeof capped.data === "object" && !Array.isArray(capped.data)
            ? { structuredContent: capped.data as Record<string, unknown> }
            : {}),
        };
      }

      idempotencyCtx = {
        userId: replayCheck.userId,
        clientId: replayCheck.clientId,
        consentId: replayCheck.consentId,
        argsHash: replayCheck.argsHash,
        key: idemRaw,
      };
    } else if (tool.confirmGated && args.confirm !== true) {
      const preview = buildDryRunPreview(tool, args);
      const capped = enforceMcpOutputCap(preview);
      return {
        content: [{ type: "text", text: capped.text }],
        structuredContent: preview,
      };
    }

    const rawResult = await tool.execute(args, {
      ctx,
      extra,
      caller,
      origin,
    });

    if (idempotencyCtx) {
      const nonSecretCopy = sanitizeMcpOutput(rawResult, {
        allowOneTimeSecret: false,
        bearerToken: caller.token,
      });
      const persisted = await persistOAuthWriteIdempotency(ctx, {
        userId: idempotencyCtx.userId,
        clientId: idempotencyCtx.clientId,
        consentId: idempotencyCtx.consentId,
        idempotencyKey: idempotencyCtx.key,
        argsHash: idempotencyCtx.argsHash,
        safeNonSecretPayload: nonSecretCopy,
      });
      if (persisted.status === "conflict") {
        return formatToolError(
          `Conflict (409): idempotencyKey "${idempotencyCtx.key}" was already used with different arguments.`,
          { status: 409, code: "idempotency_conflict" },
        );
      }
      if (persisted.status === "replay") {
        const sanitizedReplay = sanitizeMcpOutput(persisted.cachedPayload, {
          allowOneTimeSecret: false,
          bearerToken: caller.token,
        });
        const wrapped =
          sanitizedReplay &&
          typeof sanitizedReplay === "object" &&
          !Array.isArray(sanitizedReplay)
            ? { ...(sanitizedReplay as Record<string, unknown>), replayed: true }
            : { data: sanitizedReplay, replayed: true };
        const capped = enforceMcpOutputCap(wrapped);
        return {
          content: [{ type: "text", text: capped.text }],
          ...(capped.data && typeof capped.data === "object" && !Array.isArray(capped.data)
            ? { structuredContent: capped.data as Record<string, unknown> }
            : {}),
        };
      }
    }

    const sanitized = sanitizeMcpOutput(rawResult, {
      allowOneTimeSecret: tool.allowsOneTimeSecret === true,
      bearerToken: caller.token,
    });
    const capped = enforceMcpOutputCap(sanitized);
    return {
      content: [{ type: "text", text: capped.text }],
      ...(capped.data && typeof capped.data === "object" && !Array.isArray(capped.data)
        ? { structuredContent: capped.data as Record<string, unknown> }
        : {}),
    };
  } catch (err) {
    const httpErr = err as { status?: number; code?: string; message?: string };
    if (httpErr.status === 403 && httpErr.code === "insufficient_scope") {
      return formatToolError(httpErr.message ?? "Insufficient scope.", {
        "mcp/www_authenticate": [
          buildWwwAuthenticateHeader(origin, {
            error: "insufficient_scope",
            errorDescription: httpErr.message,
            scope: tool.requiredScopes.join(" "),
          }),
        ],
      });
    }
    const msg =
      err instanceof Error
        ? err.message
        : typeof err === "string"
          ? err
          : "Unexpected MCP tool execution error.";
    return formatToolError(
      msg,
      httpErr.status || httpErr.code
        ? {
            ...(httpErr.status ? { status: httpErr.status } : {}),
            ...(httpErr.code ? { code: httpErr.code } : {}),
          }
        : undefined,
    );
  } finally {
    if (inFlightKey) {
      inFlightOAuthWrites.delete(inFlightKey);
    }
    if (releaseInFlight) {
      releaseInFlight();
    }
  }
}
