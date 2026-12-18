import { convertMinorWithRate, formatDateInZone } from "@datafest/core";
import { createHttpError, requireCurrencyCode, type FetchLike } from "./crypto";
import type {
  AnalyticsStore,
  DailyRollupMetrics,
  FunnelWindowQuery,
  FunnelWindowResult,
  FxDayRateMap,
  FxRateProvider,
  ReportWindowQuery,
  ReportWindowResult,
  UnmappedCurrencyDay,
  UpsertDailyRollupInput,
  VisitorListQuery,
  VisitorSummaryRow,
  WebsiteRecord,
} from "@datafest/core";

export function decimalRateToMicros(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) {
    throw createHttpError("FX rate must be a positive finite number.", 400, "invalid_fx_rate");
  }
  return Math.max(1, Math.round(rate * 1_000_000));
}

export function rateMicrosToDecimal(rateMicros: number): number {
  return rateMicros / 1_000_000;
}

function invertRateMicros(rateMicros: number): number {
  return Math.max(1, Math.round(1_000_000_000_000 / rateMicros));
}

function dateKeyToMiddayMs(dateKey: string): number {
  const parsed = Date.parse(`${dateKey}T12:00:00.000Z`);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export type StaticFxRateProviderOptions = {
  rates?: Record<string, number>;
  baseCurrency?: string;
  unit?: "micros" | "decimal";
  source?: string;
};

export class StaticFxRateProvider implements FxRateProvider {
  private readonly rates = new Map<string, number>();
  private readonly baseCurrency: string;
  private readonly source: string;

  constructor(options: StaticFxRateProviderOptions = {}) {
    this.baseCurrency = requireCurrencyCode(options.baseCurrency ?? "USD");
    this.source = options.source ?? "static";
    const unit = options.unit ?? "micros";
    for (const [rawKey, rawVal] of Object.entries(options.rates ?? {})) {
      if (!Number.isFinite(rawVal) || rawVal <= 0) continue;
      const micros = unit === "decimal" ? decimalRateToMicros(rawVal) : Math.max(1, Math.round(rawVal));
      const parts = rawKey.trim().toUpperCase().split(":");
      if (parts.length === 1 && parts[0]) {
        this.rates.set(`${parts[0]}:${this.baseCurrency}`, micros);
      } else if (parts.length === 2 && parts[0] && parts[1]) {
        this.rates.set(`${parts[0]}:${parts[1]}`, micros);
      } else if (parts.length >= 3 && parts[0] && parts[1] && parts[2]) {
        this.rates.set(`${parts[0]}:${parts[1]}:${parts[2]}`, micros);
      }
    }
  }

  private lookupDirectOrInverse(from: string, to: string, dateKey: string): number | null {
    const dated = this.rates.get(`${from}:${to}:${dateKey}`);
    if (dated !== undefined) return dated;
    const flat = this.rates.get(`${from}:${to}`);
    if (flat !== undefined) return flat;
    const invDated = this.rates.get(`${to}:${from}:${dateKey}`);
    if (invDated !== undefined) return invertRateMicros(invDated);
    const invFlat = this.rates.get(`${to}:${from}`);
    if (invFlat !== undefined) return invertRateMicros(invFlat);
    return null;
  }

  async getRate(input: {
    fromCurrency: string;
    toCurrency: string;
    atMs: number;
  }): Promise<{ rateMicros: number; fetchedAt: number; source: string }> {
    const from = requireCurrencyCode(input.fromCurrency);
    const to = requireCurrencyCode(input.toCurrency);
    if (from === to) {
      return { rateMicros: 1_000_000, fetchedAt: input.atMs, source: this.source };
    }
    const dateKey = formatDateInZone(input.atMs, "UTC");
    const direct = this.lookupDirectOrInverse(from, to, dateKey);
    if (direct !== null) {
      return { rateMicros: direct, fetchedAt: input.atMs, source: this.source };
    }
    if (from !== this.baseCurrency && to !== this.baseCurrency) {
      const fromBase = this.lookupDirectOrInverse(from, this.baseCurrency, dateKey);
      const toBase = this.lookupDirectOrInverse(to, this.baseCurrency, dateKey);
      if (fromBase !== null && toBase !== null) {
        const rateMicros = Math.max(1, Math.round((fromBase * 1_000_000) / toBase));
        return { rateMicros, fetchedAt: input.atMs, source: this.source };
      }
    }
    throw createHttpError(
      `FX rate unavailable for ${from}->${to} on ${dateKey}.`,
      502,
      "fx_rate_unavailable",
    );
  }
}

const DEFAULT_STUB_USD_MICROS: Record<string, number> = {
  USD: 1_000_000,
  EUR: 1_085_000,
  GBP: 1_270_000,
  AUD: 660_000,
  CAD: 730_000,
  NZD: 610_000,
  CHF: 1_130_000,
  JPY: 6_500,
  SGD: 745_000,
  HKD: 128_000,
  SEK: 95_000,
  NOK: 94_000,
  DKK: 145_000,
  INR: 12_000,
  BRL: 185_000,
  MXN: 58_000,
  KWD: 3_250_000,
  BHD: 2_650_000,
  OMR: 2_600_000,
};

export class StubFxRateProvider extends StaticFxRateProvider {
  constructor(overrides: Record<string, number> = {}) {
    super({
      rates: { ...DEFAULT_STUB_USD_MICROS, ...overrides },
      baseCurrency: "USD",
      unit: "micros",
      source: "stub",
    });
  }
}

export type CachedHttpFxRateProviderOptions = {
  fetchFn?: FetchLike;
  endpointBase?: string;
  ttlMs?: number;
  staticFallback?: FxRateProvider;
};

type CachedRateEntry = {
  rateMicros: number;
  fetchedAt: number;
  expiresAt: number;
  source: string;
};

export class CachedHttpFxRateProvider implements FxRateProvider {
  private readonly fetchFn: FetchLike;
  private readonly endpointBase: string;
  private readonly ttlMs: number;
  private readonly staticFallback?: FxRateProvider;
  private readonly cache = new Map<string, CachedRateEntry>();
  private readonly inflight = new Map<string, Promise<CachedRateEntry>>();

  constructor(options: CachedHttpFxRateProviderOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.endpointBase = (options.endpointBase ?? "https://api.frankfurter.app").replace(/\/+$/, "");
    this.ttlMs = options.ttlMs ?? 3_600_000;
    this.staticFallback = options.staticFallback;
  }

  async getRate(input: {
    fromCurrency: string;
    toCurrency: string;
    atMs: number;
  }): Promise<{ rateMicros: number; fetchedAt: number; source: string }> {
    const from = requireCurrencyCode(input.fromCurrency);
    const to = requireCurrencyCode(input.toCurrency);
    if (from === to) {
      return { rateMicros: 1_000_000, fetchedAt: input.atMs, source: "identity" };
    }
    const dateKey = formatDateInZone(input.atMs, "UTC");
    const cacheKey = `${from}:${to}:${dateKey}`;
    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return {
        rateMicros: cached.rateMicros,
        fetchedAt: cached.fetchedAt,
        source: cached.source,
      };
    }

    const pending = this.inflight.get(cacheKey);
    if (pending) {
      const res = await pending;
      return { rateMicros: res.rateMicros, fetchedAt: res.fetchedAt, source: res.source };
    }

    const loadPromise = this.loadRate(from, to, dateKey, input.atMs);
    this.inflight.set(cacheKey, loadPromise);
    try {
      const entry = await loadPromise;
      if (this.cache.size >= 4096) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey) this.cache.delete(oldestKey);
      }
      this.cache.set(cacheKey, entry);
      return { rateMicros: entry.rateMicros, fetchedAt: entry.fetchedAt, source: entry.source };
    } finally {
      this.inflight.delete(cacheKey);
    }
  }

  private async loadRate(
    from: string,
    to: string,
    dateKey: string,
    atMs: number,
  ): Promise<CachedRateEntry> {
    const now = Date.now();
    const url = `${this.endpointBase}/${encodeURIComponent(dateKey)}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    try {
      const res = await this.fetchFn(url, {
        headers: { accept: "application/json" },
        redirect: "error",
      });
      if (res.ok) {
        const payload = (await res.json()) as { rates?: Record<string, unknown> };
        const rawRate = payload?.rates?.[to];
        if (typeof rawRate === "number" && Number.isFinite(rawRate) && rawRate > 0) {
          return {
            rateMicros: decimalRateToMicros(rawRate),
            fetchedAt: now,
            expiresAt: now + this.ttlMs,
            source: "frankfurter",
          };
        }
      }
    } catch {
    }

    if (this.staticFallback) {
      const fallback = await this.staticFallback.getRate({ fromCurrency: from, toCurrency: to, atMs });
      return {
        rateMicros: fallback.rateMicros,
        fetchedAt: fallback.fetchedAt,
        expiresAt: now + this.ttlMs,
        source: fallback.source,
      };
    }

    throw createHttpError(
      `FX rate unavailable for ${from}->${to} on ${dateKey}.`,
      502,
      "fx_rate_unavailable",
    );
  }
}

export async function resolveFxRatesForUnmapped(
  unmapped: readonly UnmappedCurrencyDay[],
  targetCurrency: string,
  fxProvider: FxRateProvider,
): Promise<{
  resolved: FxDayRateMap;
  stillUnmapped: UnmappedCurrencyDay[];
}> {
  const target = requireCurrencyCode(targetCurrency);
  const unique = new Map<string, UnmappedCurrencyDay>();
  for (const item of unmapped) {
    const cur = requireCurrencyCode(item.currency);
    const key = `${cur}:${item.dateKey}`;
    if (!unique.has(key)) {
      unique.set(key, { currency: cur, dateKey: item.dateKey });
    }
  }
  const entries = [...unique.entries()];
  const results = await Promise.allSettled(
    entries.map(async ([key, item]) => {
      const res = await fxProvider.getRate({
        fromCurrency: item.currency,
        toCurrency: target,
        atMs: dateKeyToMiddayMs(item.dateKey),
      });
      return [key, res.rateMicros] as const;
    }),
  );

  const resolved: FxDayRateMap = {};
  const stillUnmapped: UnmappedCurrencyDay[] = [];
  for (let i = 0; i < results.length; i++) {
    const outcome = results[i]!;
    if (outcome.status === "fulfilled") {
      resolved[outcome.value[0]] = outcome.value[1];
    } else {
      stillUnmapped.push(entries[i]![1]);
    }
  }
  return { resolved, stillUnmapped };
}

export async function queryReportWindowWithFx(
  store: AnalyticsStore,
  query: ReportWindowQuery,
  fxProvider?: FxRateProvider,
): Promise<ReportWindowResult> {
  const first = await store.queryReportWindow(query);
  if (!fxProvider || !first.unmappedCurrencyDays || first.unmappedCurrencyDays.length === 0) {
    return first;
  }
  const { resolved } = await resolveFxRatesForUnmapped(
    first.unmappedCurrencyDays,
    query.currency,
    fxProvider,
  );
  if (Object.keys(resolved).length === 0) {
    return first;
  }
  return store.queryReportWindow({
    ...query,
    fxRatesByCurrencyDay: { ...(query.fxRatesByCurrencyDay ?? {}), ...resolved },
  });
}

export async function queryFunnelWithFx(
  store: AnalyticsStore,
  query: FunnelWindowQuery,
  fxProvider?: FxRateProvider,
): Promise<FunnelWindowResult> {
  const first = await store.queryFunnel(query);
  if (!fxProvider || !first.unmappedCurrencyDays || first.unmappedCurrencyDays.length === 0) {
    return first;
  }
  const { resolved } = await resolveFxRatesForUnmapped(
    first.unmappedCurrencyDays,
    query.currency,
    fxProvider,
  );
  if (Object.keys(resolved).length === 0) {
    return first;
  }
  return store.queryFunnel({
    ...query,
    fxRatesByCurrencyDay: { ...(query.fxRatesByCurrencyDay ?? {}), ...resolved },
  });
}

export async function queryVisitorsWithFx(
  store: AnalyticsStore,
  query: VisitorListQuery,
  fxProvider?: FxRateProvider,
): Promise<{
  rows: VisitorSummaryRow[];
  total: number;
  hasMore: boolean;
  unmappedCurrencyDays?: UnmappedCurrencyDay[];
}> {
  const first = await store.queryVisitors(query);
  if (!fxProvider || !first.unmappedCurrencyDays || first.unmappedCurrencyDays.length === 0) {
    return first;
  }
  const { resolved } = await resolveFxRatesForUnmapped(
    first.unmappedCurrencyDays,
    query.currency,
    fxProvider,
  );
  if (Object.keys(resolved).length === 0) {
    return first;
  }
  return store.queryVisitors({
    ...query,
    fxRatesByCurrencyDay: { ...(query.fxRatesByCurrencyDay ?? {}), ...resolved },
  });
}

function emptyRollupMetrics(): DailyRollupMetrics {
  return {
    visitors: 0,
    newVisitors: 0,
    returningVisitors: 0,
    sessions: 0,
    pageviews: 0,
    bounces: 0,
    durationMsSum: 0,
    payments: 0,
    renewalPayments: 0,
    grossMinor: 0,
    refundsMinor: 0,
    renewalMinor: 0,
    renewalRefundsMinor: 0,
    adSpendMinor: 0,
    clicks: 0,
    impressions: 0,
    crawlerCount: 0,
  };
}

function parseRollupMetricsSafe(jsonStr: string): DailyRollupMetrics {
  const base = emptyRollupMetrics();
  try {
    const raw = JSON.parse(jsonStr) as Partial<DailyRollupMetrics>;
    if (!raw || typeof raw !== "object") return base;
    return {
      ...base,
      visitors: typeof raw.visitors === "number" ? raw.visitors : 0,
      newVisitors: typeof raw.newVisitors === "number" ? raw.newVisitors : 0,
      returningVisitors: typeof raw.returningVisitors === "number" ? raw.returningVisitors : 0,
      ...(typeof raw.customers === "number" ? { customers: raw.customers } : {}),
      sessions: typeof raw.sessions === "number" ? raw.sessions : 0,
      pageviews: typeof raw.pageviews === "number" ? raw.pageviews : 0,
      ...(typeof raw.events === "number" ? { events: raw.events } : {}),
      bounces: typeof raw.bounces === "number" ? raw.bounces : 0,
      durationMsSum: typeof raw.durationMsSum === "number" ? raw.durationMsSum : 0,
      payments: typeof raw.payments === "number" ? raw.payments : 0,
      renewalPayments: typeof raw.renewalPayments === "number" ? raw.renewalPayments : 0,
      grossMinor: typeof raw.grossMinor === "number" ? raw.grossMinor : 0,
      refundsMinor: typeof raw.refundsMinor === "number" ? raw.refundsMinor : 0,
      renewalMinor: typeof raw.renewalMinor === "number" ? raw.renewalMinor : 0,
      renewalRefundsMinor: typeof raw.renewalRefundsMinor === "number" ? raw.renewalRefundsMinor : 0,
      adSpendMinor: typeof raw.adSpendMinor === "number" ? raw.adSpendMinor : 0,
      clicks: typeof raw.clicks === "number" ? raw.clicks : 0,
      impressions: typeof raw.impressions === "number" ? raw.impressions : 0,
      crawlerCount: typeof raw.crawlerCount === "number" ? raw.crawlerCount : 0,
    };
  } catch {
    return base;
  }
}

export async function rescaleWebsiteCurrency(
  store: AnalyticsStore,
  input: {
    websiteId: string;
    nextCurrency: string;
    expectedRevision?: number;
    fxProvider?: FxRateProvider;
    nowMs?: number;
  },
): Promise<{
  website: WebsiteRecord;
  updatedRollups: number;
  unmappedCurrencyDays: UnmappedCurrencyDay[];
}> {
  const existing = await store.getWebsiteById(input.websiteId);
  if (!existing) {
    throw createHttpError("Website not found.", 404, "website_not_found");
  }
  const targetCurrency = requireCurrencyCode(input.nextCurrency);
  const now = input.nowMs ?? Date.now();
  if (input.expectedRevision !== undefined && existing.preferencesRevision !== input.expectedRevision) {
    throw createHttpError("Website preferences revision conflict.", 409, "revision_conflict");
  }

  const rateCache = new Map<string, number>();
  const pendingRollups: UpsertDailyRollupInput[] = [];
  let cursor: string | null = null;
  let isDone = false;

  while (!isDone) {
    const page = await store.scanDailyRollupsPage(input.websiteId, undefined, cursor, 100);
    for (const row of page.rows) {
      if (row.kind === "site_day") continue;
      if (
        row.kind !== "archive_period" &&
        row.kind !== "archive_breakdown" &&
        row.kind !== "archive_funnel" &&
        row.kind !== "roas_day"
      ) {
        continue;
      }

      const sourceCurrency = requireCurrencyCode(row.archiveCurrency ?? row.siteCurrency, "USD");
      const immutableArchiveJson = row.archiveMetricsJson ?? row.metricsJson;
      const sourceMetrics = parseRollupMetricsSafe(immutableArchiveJson);
      let nextMetricsJson = immutableArchiveJson;

      if (sourceCurrency !== targetCurrency) {
        if (!input.fxProvider) {
          throw createHttpError(
            `FX rate provider unavailable for ${sourceCurrency}->${targetCurrency} on ${row.dateKey}.`,
            502,
            "fx_rate_unavailable",
          );
        }
        const cacheKey = `${sourceCurrency}:${targetCurrency}:${row.dateKey}`;
        let rateMicros = rateCache.get(cacheKey);
        if (rateMicros === undefined) {
          try {
            const fx = await input.fxProvider.getRate({
              fromCurrency: sourceCurrency,
              toCurrency: targetCurrency,
              atMs: dateKeyToMiddayMs(row.dateKey),
            });
            rateMicros = fx.rateMicros;
            rateCache.set(cacheKey, rateMicros);
          } catch (err) {
            throw createHttpError(
              err instanceof Error
                ? err.message
                : `FX rate lookup failed for ${sourceCurrency}->${targetCurrency} on ${row.dateKey}.`,
              502,
              "fx_rate_unavailable",
            );
          }
        }
        const scaled: DailyRollupMetrics = {
          ...sourceMetrics,
          grossMinor: convertMinorWithRate(sourceMetrics.grossMinor, sourceCurrency, targetCurrency, rateMicros),
          refundsMinor: convertMinorWithRate(sourceMetrics.refundsMinor, sourceCurrency, targetCurrency, rateMicros),
          renewalMinor: convertMinorWithRate(sourceMetrics.renewalMinor, sourceCurrency, targetCurrency, rateMicros),
          renewalRefundsMinor: convertMinorWithRate(
            sourceMetrics.renewalRefundsMinor,
            sourceCurrency,
            targetCurrency,
            rateMicros,
          ),
          adSpendMinor: convertMinorWithRate(sourceMetrics.adSpendMinor, sourceCurrency, targetCurrency, rateMicros),
        };
        nextMetricsJson = JSON.stringify(scaled);
      }

      pendingRollups.push({
        kind: row.kind,
        dateKey: row.dateKey,
        startDateKey: row.startDateKey ?? null,
        endDateKey: row.endDateKey ?? null,
        startAt: row.startAt,
        endAtExclusive: row.endAtExclusive,
        timezone: row.timezone,
        siteCurrency: targetCurrency,
        archiveCurrency: sourceCurrency,
        archiveMetricsJson: immutableArchiveJson,
        dimensionKey: row.dimensionKey,
        dimensionValue: row.dimensionValue,
        shardIndex: row.shardIndex,
        chunkIndex: row.chunkIndex,
        metricsJson: nextMetricsJson,
        blobBytes: row.blobBytes ?? null,
        importRunId: row.importRunId ?? null,
        updatedAt: now,
      });
    }
    cursor = page.nextCursor;
    isDone = page.isDone || page.nextCursor === null;
  }

  const latest = await store.getWebsiteById(input.websiteId);
  if (!latest) {
    throw createHttpError("Website not found.", 404, "website_not_found");
  }
  if (input.expectedRevision !== undefined && latest.preferencesRevision !== input.expectedRevision) {
    throw createHttpError("Website preferences revision conflict.", 409, "revision_conflict");
  }

  let updatedRollups = 0;
  for (let i = 0; i < pendingRollups.length; i += 100) {
    const batch = pendingRollups.slice(i, i + 100);
    await store.upsertDailyRollups(input.websiteId, batch);
    updatedRollups += batch.length;
  }

  const website = await store.updateWebsite(
    input.websiteId,
    { currency: targetCurrency },
    input.expectedRevision,
  );
  await store.invalidateSiteRollups(input.websiteId, { kinds: ["site_day"] });

  return {
    website,
    updatedRollups,
    unmappedCurrencyDays: [],
  };
}
