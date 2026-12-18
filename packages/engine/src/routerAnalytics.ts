import { minorToMajor } from "@datafest/core";
import type {
  BreakdownDimension,
  BreakdownItem,
  CrawlerCategory,
  CrawlerVerificationStatus,
  FunnelStep,
  ReportInterval,
  ReportSeriesPoint,
  ReportSummaryTotals,
} from "@datafest/core";
import { createHttpError, requireCurrencyCode, requireGoalName } from "./crypto";
import { queryFunnelWithFx, queryReportWindowWithFx } from "./fx";
import {
  ALL_FILTER_QUERY_PARAMS,
  assertPermission,
  authenticateBearerToken,
  handleAuthorizedError,
  jsonByteLength,
  parseAnalyticsFiltersFromUrl,
  parseBoundedInt,
  parseCsvFields,
  parseCurrencyParam,
  parseJsonRecord,
  parseRestWindow,
  parseTimezoneParam,
  rejectDuplicateOrUnknownParams,
  resolveAuthorizedWebsiteForToken,
  withRateLimit,
  type EngineContext,
} from "./routerShared";

const MAX_ANALYTICS_RESPONSE_BYTES = 2 * 1024 * 1024;

const DIMENSION_ROUTE_TO_KEY: Record<string, BreakdownDimension> = {
  pages: "page",
  referrers: "referrer",
  campaigns: "campaign",
  countries: "country",
  regions: "region",
  cities: "city",
  devices: "device",
  browsers: "browser",
  "operating-systems": "os",
  hostnames: "hostname",
  goals: "goal",
  "exit-clicks": "exitLink",
};

const DISALLOWED_GOAL_PROPERTY_FILTERS = new Set([
  "filter_entry_page",
  "filter_visit_count",
  "filter_hostname",
  "filter_channel",
  "filter_goal",
]);

const COUNTRY_CENTROIDS: Record<string, [number, number]> = {
  US: [37.09, -95.71],
  GB: [55.38, -3.44],
  CA: [56.13, -106.35],
  AU: [-25.27, 133.78],
  DE: [51.17, 10.45],
  FR: [46.23, 2.21],
  JP: [36.2, 138.25],
  IN: [20.59, 78.96],
  BR: [-14.24, -51.93],
  NL: [52.13, 5.29],
  SG: [1.35, 103.82],
  SE: [60.13, 18.64],
  NO: [60.47, 8.47],
  DK: [56.26, 9.5],
  NZ: [-40.9, 174.89],
  ES: [40.46, -3.75],
  IT: [41.87, 12.57],
  CH: [46.82, 8.23],
  IE: [53.41, -8.24],
  MX: [23.63, -102.55],
  KR: [35.91, 127.77],
};

function enforceBudget(payload: unknown): void {
  if (jsonByteLength(payload) > MAX_ANALYTICS_RESPONSE_BYTES) {
    throw createHttpError("Analytics response exceeds 2 MB limit.", 413, "response_too_large");
  }
}

function projectSummaryFields(
  totals: ReportSummaryTotals,
  fields: readonly string[],
  currency: string,
  revenueMetric: "gross" | "net",
  includeVisitorBreakdown: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const fieldSet = new Set(fields);
  const netRevMinor = revenueMetric === "gross" ? totals.grossMinor : totals.netFlowMinor;
  const newGrossMinor = totals.grossMinor - totals.renewalMinor;
  const newRefundsMinor = totals.refundsMinor - totals.renewalRefundsMinor;
  const newNetMinor = newGrossMinor - newRefundsMinor;
  const renewalNetMinor = totals.renewalMinor - totals.renewalRefundsMinor;

  if (fieldSet.has("visitors")) out.visitors = totals.visitors;
  if (fieldSet.has("new_visitors")) out.new_visitors = totals.newVisitors;
  if (fieldSet.has("returning_visitors")) out.returning_visitors = totals.returningVisitors;
  if (includeVisitorBreakdown || fieldSet.has("visitor_breakdown") || fieldSet.has("visitorBreakdown")) {
    out.visitorBreakdown = {
      new: totals.newVisitors,
      returning: totals.returningVisitors,
      unknown: totals.unknownVisitors,
    };
  }
  if (fieldSet.has("customers")) out.customers = totals.customers;
  if (fieldSet.has("sessions")) out.sessions = totals.sessions;
  if (fieldSet.has("pageviews")) out.pageviews = totals.pageviews;
  if (fieldSet.has("payments")) out.payments = totals.payments;
  if (fieldSet.has("revenue")) out.revenue = minorToMajor(netRevMinor, currency);
  if (fieldSet.has("gross_revenue")) out.gross_revenue = minorToMajor(totals.grossMinor, currency);
  if (fieldSet.has("refunds")) out.refunds = minorToMajor(totals.refundsMinor, currency);
  if (fieldSet.has("conversion_rate")) out.conversion_rate = totals.conversionRatePercent ?? 0;
  if (fieldSet.has("revenue_per_visitor")) {
    out.revenue_per_visitor =
      totals.revenuePerVisitorMinor !== null ? minorToMajor(totals.revenuePerVisitorMinor, currency) : 0;
  }
  if (fieldSet.has("avg_session_duration")) {
    out.avg_session_duration =
      totals.avgSessionDurationMs !== null ? Math.round(totals.avgSessionDurationMs / 1000) : 0;
  }
  if (fieldSet.has("bounce_rate")) out.bounce_rate = totals.bounceRatePercent ?? 0;
  if (fieldSet.has("revenueBreakdown") || fieldSet.has("revenue_breakdown") || fieldSet.has("revenue")) {
    out.revenueBreakdown = {
      new: minorToMajor(newNetMinor, currency),
      renewal: minorToMajor(renewalNetMinor, currency),
      refund: minorToMajor(totals.refundsMinor, currency),
    };
  }
  if (fieldSet.has("currency")) out.currency = currency;
  return out;
}

function projectSeriesPoint(
  point: ReportSeriesPoint,
  fields: readonly string[],
  currency: string,
  revenueMetric: "gross" | "net",
): Record<string, unknown> {
  const fieldSet = new Set(fields);
  const base = projectSummaryFields(
    point,
    fields,
    currency,
    revenueMetric,
    fieldSet.has("visitors") || fieldSet.has("visitor_breakdown") || fieldSet.has("visitorBreakdown"),
  );
  return {
    timestamp: new Date(point.startAt).toISOString(),
    date: point.dateKey,
    ...base,
    conversion_rate: point.conversionRatePercent ?? 0,
    revenueBreakdown: {
      new: minorToMajor(
        point.grossMinor - point.renewalMinor - (point.refundsMinor - point.renewalRefundsMinor),
        currency,
      ),
      renewal: minorToMajor(point.renewalMinor - point.renewalRefundsMinor, currency),
      refund: minorToMajor(point.refundsMinor, currency),
    },
  };
}

function formatBreakdownRow(
  item: BreakdownItem,
  currency: string,
  fields: string[],
): Record<string, unknown> {
  const full: Record<string, unknown> = {
    value: item.value,
    visitors: item.visitors,
    sessions: item.sessions,
    pageviews: item.pageviews,
    events: item.events,
    payments: item.payments,
    customers: item.customers,
    revenue: minorToMajor(item.revenueMinor, currency),
    conversion_rate: item.conversionRatePercent ?? 0,
    bounce_rate: item.bounceRatePercent ?? 0,
    avg_session_duration:
      item.avgSessionDurationMs !== null ? Math.round(item.avgSessionDurationMs / 1000) : 0,
    currency,
    ...(item.hostname ? { hostname: item.hostname } : {}),
    ...(item.image ? { image: item.image } : {}),
  };
  if (fields.length === 0) return full;
  const out: Record<string, unknown> = { value: item.value };
  for (const f of fields) {
    if (f in full) out[f] = full[f];
  }
  return out;
}

export async function handleAnalyticsRestApi(
  ctx: EngineContext,
  req: Request,
  url: URL,
): Promise<Response | null> {
  if (req.method !== "GET" || !url.pathname.startsWith("/api/v1/analytics/")) {
    return null;
  }
  const subPath = url.pathname.slice("/api/v1/analytics/".length);

  if (subPath === "metadata") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      rejectDuplicateOrUnknownParams(url, new Set(["websiteId"]));
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const funnels = await ctx.store.listFunnels(website.websiteId);
      const goalDefs = parseJsonRecord(website.goalDefinitionsJson);
      return withRateLimit(auth, {
        status: "success",
        data: {
          websiteId: website.websiteId,
          domain: website.domain,
          timezone: website.timezone,
          name: website.name ?? website.domain,
          logo: website.logoUrl ?? null,
          kpiColorScheme: website.kpiColorScheme,
          kpi: website.kpi ?? "visitors",
          currency: requireCurrencyCode(website.currency, "USD"),
          goals: Object.keys(goalDefs),
          funnels: funnels
            .filter((f) => f.active)
            .map((f) => ({ id: f.funnelId, name: f.name, slug: f.slug })),
        },
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath === "overview") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      const allowed = new Set([
        "websiteId",
        "startAt",
        "endAt",
        "start",
        "end",
        "period",
        "timezone",
        "currency",
        "fields",
        "comparison",
        "revenueMetric",
        "includeRenewalRevenue",
        ...ALL_FILTER_QUERY_PARAMS,
      ]);
      rejectDuplicateOrUnknownParams(url, allowed);

      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const currency = parseCurrencyParam(url.searchParams.get("currency"), website.currency);
      const win = parseRestWindow(url, tz, ctx.nowMs(), { maxDays: 366, defaultDays: 30 });
      const filters = parseAnalyticsFiltersFromUrl(url);
      const requestedFields = parseCsvFields(url.searchParams.get("fields"));
      const fields =
        requestedFields.length > 0
          ? requestedFields
          : [
              "visitors",
              "new_visitors",
              "returning_visitors",
              "visitor_breakdown",
              "sessions",
              "pageviews",
              "revenue",
              "payments",
              "conversion_rate",
              "revenue_per_visitor",
              "avg_session_duration",
              "bounce_rate",
              "currency",
            ];
      const revMetricParam = url.searchParams.get("revenueMetric");
      const revenueMetric =
        revMetricParam === "gross" || revMetricParam === "net"
          ? revMetricParam
          : website.revenueMetric;
      const includeRenewal =
        url.searchParams.get("includeRenewalRevenue") !== null
          ? url.searchParams.get("includeRenewalRevenue") === "true"
          : website.includeRenewalRevenue;
      const compParam = url.searchParams.get("comparison");
      let comparisonRange: { startAt: number; endAtExclusive: number } | undefined;
      if (compParam === "previous_period") {
        const span = win.endAtExclusive! - win.startAt!;
        comparisonRange = { startAt: win.startAt! - span, endAtExclusive: win.startAt! };
      } else if (compParam === "previous_year") {
        const fromD = new Date(win.startAt!);
        const toD = new Date(win.endAtExclusive!);
        fromD.setUTCFullYear(fromD.getUTCFullYear() - 1);
        toD.setUTCFullYear(toD.getUTCFullYear() - 1);
        comparisonRange = { startAt: fromD.getTime(), endAtExclusive: toD.getTime() };
      }

      const report = await queryReportWindowWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          startAt: win.startAt!,
          endAtExclusive: win.endAtExclusive!,
          timezone: tz,
          currency,
          interval: "day",
          filters: filters.length > 0 ? filters : undefined,
          revenueMetric,
          includeRenewalRevenue: includeRenewal,
          comparison: comparisonRange,
        },
        ctx.deps.fxRates,
      );

      const data = projectSummaryFields(
        report.summary,
        fields,
        currency,
        revenueMetric,
        fields.includes("visitor_breakdown") || fields.includes("visitorBreakdown"),
      );
      if (!data.currency) data.currency = currency;

      const payload: Record<string, unknown> = {
        status: "success",
        data,
        currency,
      };
      if (report.comparison) {
        payload.comparison = projectSummaryFields(
          report.comparison.summary,
          fields,
          currency,
          revenueMetric,
          fields.includes("visitor_breakdown") || fields.includes("visitorBreakdown"),
        );
      }
      enforceBudget(payload);
      return withRateLimit(auth, payload);
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath === "timeseries") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      const allowed = new Set([
        "websiteId",
        "startAt",
        "endAt",
        "start",
        "end",
        "period",
        "timezone",
        "currency",
        "interval",
        "fields",
        "revenueMetric",
        "includeRenewalRevenue",
        ...ALL_FILTER_QUERY_PARAMS,
      ]);
      rejectDuplicateOrUnknownParams(url, allowed);

      const intervalRaw = url.searchParams.get("interval")?.trim();
      const fieldsRaw = url.searchParams.get("fields")?.trim();
      if (!intervalRaw || !fieldsRaw) {
        throw createHttpError(
          "Both fields and interval query parameters are required.",
          400,
          "missing_required_params",
        );
      }
      if (!["hour", "day", "week", "month"].includes(intervalRaw)) {
        throw createHttpError(
          "interval must be one of hour, day, week, month.",
          400,
          "invalid_interval",
        );
      }
      const fields = parseCsvFields(fieldsRaw);
      if (fields.length === 0) {
        throw createHttpError("fields must contain at least one metric.", 400, "missing_required_params");
      }

      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const currency = parseCurrencyParam(url.searchParams.get("currency"), website.currency);
      const win = parseRestWindow(url, tz, ctx.nowMs(), { maxDays: 366, defaultDays: 30 });
      const filters = parseAnalyticsFiltersFromUrl(url);
      const revParam = url.searchParams.get("revenueMetric");
      const revenueMetric =
        revParam === "gross" || revParam === "net" ? revParam : website.revenueMetric;
      const includeRenewal =
        url.searchParams.get("includeRenewalRevenue") !== null
          ? url.searchParams.get("includeRenewalRevenue") === "true"
          : website.includeRenewalRevenue;

      const report = await queryReportWindowWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          startAt: win.startAt!,
          endAtExclusive: win.endAtExclusive!,
          timezone: tz,
          currency,
          interval: intervalRaw as ReportInterval,
          filters: filters.length > 0 ? filters : undefined,
          revenueMetric,
          includeRenewalRevenue: includeRenewal,
        },
        ctx.deps.fxRates,
      );

      const data = report.series.map((pt) => projectSeriesPoint(pt, fields, currency, revenueMetric));
      const totals = {
        ...projectSummaryFields(
          report.summary,
          fields,
          currency,
          revenueMetric,
          fields.includes("visitors") ||
            fields.includes("visitor_breakdown") ||
            fields.includes("visitorBreakdown"),
        ),
        conversion_rate: report.summary.conversionRatePercent ?? 0,
        revenueBreakdown: {
          new: minorToMajor(
            report.summary.grossMinor -
              report.summary.renewalMinor -
              (report.summary.refundsMinor - report.summary.renewalRefundsMinor),
            currency,
          ),
          renewal: minorToMajor(
            report.summary.renewalMinor - report.summary.renewalRefundsMinor,
            currency,
          ),
          refund: minorToMajor(report.summary.refundsMinor, currency),
        },
        currency,
      };

      const payload = {
        status: "success",
        interval: intervalRaw,
        currency,
        data,
        totals,
      };
      enforceBudget(payload);
      return withRateLimit(auth, payload);
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath === "realtime") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      rejectDuplicateOrUnknownParams(url, new Set(["websiteId", "minutes"]));
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const minutes = parseBoundedInt(url.searchParams.get("minutes"), "minutes", 1, 60, 10);
      const now = ctx.nowMs();
      const snap = await ctx.store.queryRealtimeSnapshot(website.websiteId, now - minutes * 60_000, 2000);
      return withRateLimit(auth, {
        status: "success",
        data: {
          visitors: snap.visitors.length,
          at: snap.at,
        },
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath === "realtime/map") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      assertPermission(auth, "visitors:read");
      rejectDuplicateOrUnknownParams(url, new Set(["websiteId", "minutes"]));
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const minutes = parseBoundedInt(url.searchParams.get("minutes"), "minutes", 1, 60, 10);
      const now = ctx.nowMs();
      const includeDetails = auth.permissions.has("visitors:details");

      const [snap, overview] = await Promise.all([
        ctx.store.queryRealtimeSnapshot(website.websiteId, now - minutes * 60_000, 2000),
        ctx.store.queryReportWindow({
          websiteId: website.websiteId,
          startAt: Math.max(0, now - 365 * 86_400_000),
          endAtExclusive: now + 1,
          timezone: website.timezone,
          currency: requireCurrencyCode(website.currency, "USD"),
          interval: "month",
        }),
      ]);

      const hasConversionPredictions =
        overview.summary.visitors >= 1000 && overview.summary.payments >= 10;

      if (includeDetails) {
        const pins = snap.visitors.slice(0, 2000).map((v) => {
          const coords = COUNTRY_CENTROIDS[v.country.toUpperCase()] ?? [0, 0];
          const predictionScore = v.paid
            ? 100
            : hasConversionPredictions
              ? Math.min(95, 20 + v.goals.length * 25 + (v.visitOrdinal ?? 1) * 5)
              : null;
          return {
            visitorId: v.id,
            country: v.country,
            region: v.region,
            city: v.city,
            latitude: coords[0],
            longitude: coords[1],
            browser: v.browser,
            device: v.device,
            referrer: v.referrer,
            path: v.path,
            goals: v.goals,
            paid: v.paid,
            active: v.active,
            ...(predictionScore !== null ? { prediction: { score: predictionScore } } : {}),
          };
        });
        const recentPayments = snap.events.filter((e) => e.kind === "payment").slice(0, 25);
        return withRateLimit(auth, {
          status: "success",
          data: {
            count: snap.visitors.length,
            hasConversionPredictions,
            visitors: pins,
            recentEvents: snap.events.slice(0, 100),
            recentPayments,
            at: snap.at,
          },
        });
      }

      const bucketMap = new Map<
        string,
        { latitude: number; longitude: number; country: string; visitors: number }
      >();
      const countryCounts = new Map<string, number>();
      for (const v of snap.visitors.slice(0, 2000)) {
        const cc = (v.country || "XX").toUpperCase();
        countryCounts.set(cc, (countryCounts.get(cc) ?? 0) + 1);
        const coords = COUNTRY_CENTROIDS[cc] ?? [0, 0];
        const lat = Math.round(coords[0] * 10) / 10;
        const lng = Math.round(coords[1] * 10) / 10;
        const bKey = `${cc}:${lat}:${lng}`;
        const existing = bucketMap.get(bKey);
        if (existing) existing.visitors += 1;
        else bucketMap.set(bKey, { latitude: lat, longitude: lng, country: cc, visitors: 1 });
      }
      return withRateLimit(auth, {
        status: "success",
        data: {
          count: snap.visitors.length,
          buckets: [...bucketMap.values()],
          countries: [...countryCounts.entries()].map(([country, visitors]) => ({
            country,
            visitors,
          })),
          at: snap.at,
        },
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath.startsWith("funnels/")) {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      const allowed = new Set([
        "websiteId",
        "startAt",
        "endAt",
        "start",
        "end",
        "timezone",
        "currency",
        ...ALL_FILTER_QUERY_PARAMS,
      ]);
      rejectDuplicateOrUnknownParams(url, allowed);

      const funnelId = decodeURIComponent(subPath.slice("funnels/".length)).trim();
      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const funnels = await ctx.store.listFunnels(website.websiteId);
      const funnel = funnels.find(
        (f) => f.active && (f.funnelId === funnelId || f.id === funnelId),
      );
      if (!funnel) {
        throw createHttpError("Funnel not found or inactive.", 404, "funnel_not_found");
      }

      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const currency = parseCurrencyParam(url.searchParams.get("currency"), website.currency);
      const win = parseRestWindow(url, tz, ctx.nowMs(), {
        maxDays: 3660,
        allowOmittedBoth: true,
      });
      const filters = parseAnalyticsFiltersFromUrl(url);
      let steps: FunnelStep[] = [];
      try {
        const parsed = JSON.parse(funnel.stepsJson);
        if (Array.isArray(parsed)) steps = parsed as FunnelStep[];
      } catch {
        steps = [];
      }

      const result = await queryFunnelWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          funnelId: funnel.funnelId,
          steps,
          startAt: win.startAt,
          endAtExclusive: win.endAtExclusive,
          timezone: tz,
          currency,
          filters: filters.length > 0 ? filters : undefined,
        },
        ctx.deps.fxRates,
      );

      const firstVis = result.steps[0]?.visitors ?? 0;
      const lastVis = result.steps[result.steps.length - 1]?.visitors ?? 0;
      const overallConversionRatePercent =
        firstVis > 0 ? Number(((lastVis / firstVis) * 100).toFixed(2)) : 0;

      return withRateLimit(auth, {
        status: "success",
        data: {
          funnel: {
            id: funnel.funnelId,
            name: funnel.name,
            slug: funnel.slug,
            steps,
          },
          metrics: {
            startAt: win.startAt,
            endAt: win.endAtExclusive,
            steps: result.steps,
            overallConversionRatePercent,
            currency,
          },
        },
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath === "goals/properties") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      for (const disallowed of DISALLOWED_GOAL_PROPERTY_FILTERS) {
        if (url.searchParams.has(disallowed)) {
          throw createHttpError(
            `Filter "${disallowed}" is not supported on goal properties.`,
            400,
            "unsupported_filter",
          );
        }
      }
      const allowed = new Set([
        "websiteId",
        "eventName",
        "propertyName",
        "startAt",
        "endAt",
        "start",
        "end",
        "period",
        "timezone",
        "limit",
        "offset",
        ...ALL_FILTER_QUERY_PARAMS.filter((p) => !DISALLOWED_GOAL_PROPERTY_FILTERS.has(p)),
      ]);
      rejectDuplicateOrUnknownParams(url, allowed);

      const rawEventName = url.searchParams.get("eventName")?.trim() ?? "";
      if (!rawEventName) {
        throw createHttpError("eventName query parameter is required.", 400, "missing_event_name");
      }
      const eventName =
        rawEventName === "@payment" || rawEventName === "payment"
          ? rawEventName
          : requireGoalName(rawEventName);

      const propertyNameRaw = url.searchParams.get("propertyName");
      let propertyName: string | undefined;
      if (propertyNameRaw !== null) {
        const trimmed = propertyNameRaw.trim();
        if (!trimmed || trimmed.length > 200) {
          throw createHttpError(
            "propertyName must be 1..200 characters.",
            400,
            "invalid_property_name",
          );
        }
        propertyName = trimmed;
      }

      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const win = parseRestWindow(url, tz, ctx.nowMs(), { maxDays: 366, defaultDays: 30 });
      const limit = parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 1000, 100);
      const offset = parseBoundedInt(
        url.searchParams.get("offset"),
        "offset",
        0,
        4_294_967_295,
        0,
      );
      const filters = parseAnalyticsFiltersFromUrl(url);

      const res = await ctx.store.queryGoalProperties({
        websiteId: website.websiteId,
        eventName,
        propertyName,
        startAt: win.startAt!,
        endAtExclusive: win.endAtExclusive!,
        timezone: tz,
        filters: filters.length > 0 ? filters : undefined,
        limit,
        offset,
      });

      return withRateLimit(auth, {
        status: "success",
        data: res.rows,
        eventName: res.eventName,
        propertyName: res.propertyName,
        pagination: {
          limit,
          offset,
          total: res.total,
          hasMore: res.hasMore,
        },
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  if (subPath === "bot-traffic" || subPath === "bot-traffic/pages") {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      const allowed = new Set([
        "websiteId",
        "startAt",
        "endAt",
        "start",
        "end",
        "period",
        "timezone",
        "interval",
        "category",
        "verification",
        "company",
        "crawlerId",
        ...(subPath === "bot-traffic/pages" ? ["pageSearch", "limit", "offset"] : []),
      ]);
      rejectDuplicateOrUnknownParams(url, allowed);

      const { website, role } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
        { allowSiteKey: true },
      );

      const isOwnerSiteKey =
        auth.tokenType === "site" && auth.createdByUserId === website.ownerUserId;
      const isOwnerToken =
        (auth.tokenType === "account" || auth.tokenType === "oauth") && role === "owner";
      if (!isOwnerSiteKey && !isOwnerToken) {
        throw Object.assign(
          createHttpError(
            "Bot traffic endpoints require website owner token or owner-created site API key.",
            403,
            "forbidden",
          ),
          { rateLimit: auth.rateLimit },
        );
      }

      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const win = parseRestWindow(url, tz, ctx.nowMs(), { maxDays: 366, defaultDays: 30 });
      const intervalRaw = url.searchParams.get("interval")?.trim() ?? "day";
      if (!["hour", "day", "week", "month"].includes(intervalRaw)) {
        throw createHttpError("Invalid interval parameter.", 400, "invalid_interval");
      }

      const limit =
        subPath === "bot-traffic/pages"
          ? parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 100, 50)
          : undefined;
      const offset =
        subPath === "bot-traffic/pages"
          ? parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0)
          : undefined;

      const botRes = await ctx.store.queryBotTraffic({
        websiteId: website.websiteId,
        startAt: win.startAt!,
        endAtExclusive: win.endAtExclusive!,
        timezone: tz,
        interval: intervalRaw as ReportInterval,
        category: (url.searchParams.get("category") ?? "all") as CrawlerCategory | "all",
        verification: (url.searchParams.get("verification") ?? "all") as
          | CrawlerVerificationStatus
          | "all",
        company: url.searchParams.get("company") ?? "all",
        crawlerId: url.searchParams.get("crawlerId") ?? null,
        pages: subPath === "bot-traffic/pages",
        pageSearch: url.searchParams.get("pageSearch") ?? undefined,
        limit,
        offset,
      });

      if (subPath === "bot-traffic/pages") {
        return withRateLimit(auth, {
          status: "success",
          data: botRes.pages,
          pagination: {
            limit: limit!,
            offset: offset!,
            total: botRes.totalPages,
            hasMore: botRes.hasMorePages,
          },
        });
      }

      return withRateLimit(auth, {
        status: "success",
        data: {
          websiteId: website.websiteId,
          domain: website.domain,
          timezone: tz,
          interval: intervalRaw,
          summary: botRes.summary,
          companies: botRes.companies,
          crawlers: botRes.crawlers,
          series: botRes.series,
        },
      });
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  const dimKey = DIMENSION_ROUTE_TO_KEY[subPath];
  if (dimKey) {
    try {
      const auth = await authenticateBearerToken(ctx, req);
      assertPermission(auth, "analytics:read");
      const allowed = new Set([
        "websiteId",
        "startAt",
        "endAt",
        "start",
        "end",
        "period",
        "timezone",
        "currency",
        "fields",
        "limit",
        "offset",
        ...ALL_FILTER_QUERY_PARAMS,
      ]);
      rejectDuplicateOrUnknownParams(url, allowed);

      const { website } = await resolveAuthorizedWebsiteForToken(
        ctx,
        auth,
        url.searchParams.get("websiteId"),
      );
      const tz = parseTimezoneParam(url.searchParams.get("timezone"), website.timezone);
      const currency = parseCurrencyParam(url.searchParams.get("currency"), website.currency);
      const win = parseRestWindow(url, tz, ctx.nowMs(), { maxDays: 366, defaultDays: 30 });
      const limit = parseBoundedInt(url.searchParams.get("limit"), "limit", 1, 1000, 100);
      const offset = parseBoundedInt(url.searchParams.get("offset"), "offset", 0, 100_000, 0);
      const fields = parseCsvFields(url.searchParams.get("fields"));
      const filters = parseAnalyticsFiltersFromUrl(url);

      const report = await queryReportWindowWithFx(
        ctx.store,
        {
          websiteId: website.websiteId,
          startAt: win.startAt!,
          endAtExclusive: win.endAtExclusive!,
          timezone: tz,
          currency,
          fields: [dimKey],
          filters: filters.length > 0 ? filters : undefined,
          revenueMetric: website.revenueMetric,
          includeRenewalRevenue: website.includeRenewalRevenue,
        },
        ctx.deps.fxRates,
      );

      const rows = report.breakdowns[dimKey] ?? [];
      const sliced = rows.slice(offset, offset + limit).map((item) =>
        formatBreakdownRow(item, currency, fields),
      );
      const payload = {
        status: "success",
        dimension: subPath,
        currency,
        data: sliced,
        pagination: {
          limit,
          offset,
          total: rows.length,
          hasMore: offset + sliced.length < rows.length,
        },
      };
      enforceBudget(payload);
      return withRateLimit(auth, payload);
    } catch (err) {
      return handleAuthorizedError(err);
    }
  }

  return null;
}
