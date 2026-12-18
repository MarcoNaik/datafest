import {
  convertMinorWithRate,
  formatDateInZone,
  SAFE_ATTRIBUTE_KEY_RE,
  type AnalyticsFilter,
  type BotTrafficMetrics,
  type CrawlerCategory,
  type CurrencyDayBucket,
  type DailyRollupMetrics,
  type DailyRollupRecord,
  type DeliveryCounters,
  type DeliveryKind,
  type EntryContextKind,
  type EventContextRecord,
  type EventRecord,
  type FxDayRateMap,
  type ReportSummaryTotals,
  type UnmappedCurrencyDay,
} from "@datafest/core";

export function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const bytes = new Uint8Array(digest);
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

export function visitorAudienceDigestHex(websiteId: string, visitorId: string): Promise<string> {
  return sha256Hex(`df:${websiteId}:${visitorId.toLowerCase()}`);
}

export function toArrayBuffer(bytes: Uint8Array | null | undefined): ArrayBuffer | null {
  if (!bytes) return null;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function fromArrayBuffer(buf: ArrayBuffer | Uint8Array | null | undefined): Uint8Array | null {
  if (!buf) return null;
  if (buf instanceof Uint8Array) return new Uint8Array(buf);
  return new Uint8Array(buf);
}

export function decodeBlobDigests(blob: Uint8Array | ArrayBuffer | null | undefined): string[] {
  const bytes = fromArrayBuffer(blob);
  if (!bytes || bytes.byteLength === 0) return [];
  const count = Math.floor(bytes.byteLength / 32);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    let hex = "";
    const offset = i * 32;
    for (let j = 0; j < 32; j++) {
      hex += bytes[offset + j].toString(16).padStart(2, "0");
    }
    out.push(hex);
  }
  return out;
}

export function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function parseStringRecord(value: unknown): Record<string, string> {
  const obj = parseJsonObject(value);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") out[k] = v;
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
  }
  return out;
}

export function defaultDeliveryCounters(): DeliveryCounters {
  return {
    alert: { sent: 0, failed: 0, total: 0 },
    weekly_report: { sent: 0, failed: 0, total: 0 },
    spike_report: { sent: 0, failed: 0, total: 0 },
  };
}

export function parseDeliveryCounters(raw: unknown): DeliveryCounters {
  const obj = parseJsonObject(raw);
  const readKind = (k: DeliveryKind) => {
    const entry = parseJsonObject(obj[k]);
    return {
      sent: typeof entry.sent === "number" ? entry.sent : 0,
      failed: typeof entry.failed === "number" ? entry.failed : 0,
      total: typeof entry.total === "number" ? entry.total : 0,
    };
  };
  return {
    alert: readKind("alert"),
    weekly_report: readKind("weekly_report"),
    spike_report: readKind("spike_report"),
  };
}

export function emptyRollupMetrics(): DailyRollupMetrics {
  return {
    visitors: 0,
    newVisitors: 0,
    returningVisitors: 0,
    customers: 0,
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

export function emptySummaryTotals(currency: string): ReportSummaryTotals {
  return {
    visitors: 0,
    newVisitors: 0,
    returningVisitors: 0,
    unknownVisitors: 0,
    customers: 0,
    sessions: 0,
    pageviews: 0,
    bounces: 0,
    bounceRatePercent: null,
    durationMsSum: 0,
    avgSessionDurationMs: null,
    payments: 0,
    renewalPayments: 0,
    grossMinor: 0,
    refundsMinor: 0,
    netFlowMinor: 0,
    renewalMinor: 0,
    renewalRefundsMinor: 0,
    conversionRatePercent: null,
    revenuePerVisitorMinor: null,
    currency,
  };
}

export function finalizeSummaryRates(
  totals: ReportSummaryTotals,
  opts: { includeRenewalRevenue: boolean; revenueMetric: "net" | "gross" },
): ReportSummaryTotals {
  const headlineGross = opts.includeRenewalRevenue
    ? totals.grossMinor
    : totals.grossMinor - totals.renewalMinor;
  const headlineRefunds = opts.includeRenewalRevenue
    ? totals.refundsMinor
    : totals.refundsMinor - totals.renewalRefundsMinor;
  const headlineRevenue =
    opts.revenueMetric === "gross" ? headlineGross : headlineGross - headlineRefunds;

  return {
    ...totals,
    netFlowMinor: totals.grossMinor - totals.refundsMinor,
    bounceRatePercent:
      totals.sessions > 0
        ? Number(((totals.bounces / totals.sessions) * 100).toFixed(2))
        : null,
    avgSessionDurationMs:
      totals.sessions > 0 ? Math.round(totals.durationMsSum / totals.sessions) : null,
    conversionRatePercent:
      totals.visitors > 0
        ? Number(((totals.customers / totals.visitors) * 100).toFixed(2))
        : null,
    revenuePerVisitorMinor:
      totals.visitors > 0 ? Math.round(headlineRevenue / totals.visitors) : null,
  };
}

export function emptyBotMetrics(): BotTrafficMetrics {
  return {
    requestCount: 0,
    aiAnswerRequests: 0,
    indexingRequests: 0,
    trainingRequests: 0,
    otherCrawlerRequests: 0,
    ipVerifiedRequests: 0,
    userAgentOnlyRequests: 0,
  };
}

export function addBotMetrics(
  target: BotTrafficMetrics,
  category: CrawlerCategory,
  verification: string,
  count = 1,
): void {
  target.requestCount += count;
  if (category === "answer_fetch") target.aiAnswerRequests += count;
  else if (category === "search_index") target.indexingRequests += count;
  else if (category === "training") target.trainingRequests += count;
  else target.otherCrawlerRequests += count;
  if (verification === "ip_verified") target.ipVerifiedRequests += count;
  else if (verification === "user_agent_only") target.userAgentOnlyRequests += count;
}

export function computeBounced(pageviews: number, goalsCount: number, eligibleCaptures = 0): boolean {
  return pageviews <= 1 && goalsCount === 0 && eligibleCaptures === 0;
}

export function parseElapsedMs(metaObj: Record<string, unknown>): number {
  const raw = metaObj.elapsed_seconds;
  if (raw === undefined || raw === null) return 0;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 1000);
}

export function dateKeysBetween(
  startAt: number,
  endAtExclusive: number,
  timezone: string,
): string[] {
  const keys = new Set<string>();
  const stepMs = 12 * 3_600_000;
  for (let t = startAt; t < endAtExclusive; t += stepMs) {
    keys.add(formatDateInZone(t, timezone));
  }
  if (endAtExclusive > startAt) {
    keys.add(formatDateInZone(endAtExclusive - 1, timezone));
  }
  return [...keys].sort();
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function parseRollupMetrics(raw: string | null | undefined): DailyRollupMetrics {
  const base = emptyRollupMetrics();
  if (!raw) return base;
  const obj = parseJsonObject(raw);
  return {
    visitors: toFiniteNumber(obj.visitors),
    newVisitors: toFiniteNumber(obj.newVisitors),
    returningVisitors: toFiniteNumber(obj.returningVisitors),
    customers: toFiniteNumber(obj.customers),
    sessions: toFiniteNumber(obj.sessions),
    pageviews: toFiniteNumber(obj.pageviews),
    bounces: toFiniteNumber(obj.bounces),
    durationMsSum: toFiniteNumber(obj.durationMsSum),
    payments: toFiniteNumber(obj.payments),
    renewalPayments: toFiniteNumber(obj.renewalPayments),
    grossMinor: toFiniteNumber(obj.grossMinor),
    refundsMinor: toFiniteNumber(obj.refundsMinor),
    renewalMinor: toFiniteNumber(obj.renewalMinor),
    renewalRefundsMinor: toFiniteNumber(obj.renewalRefundsMinor),
    adSpendMinor: toFiniteNumber(obj.adSpendMinor),
    clicks: toFiniteNumber(obj.clicks),
    impressions: toFiniteNumber(obj.impressions),
    crawlerCount: toFiniteNumber(obj.crawlerCount),
    ...(obj.events !== undefined && obj.events !== null ? { events: toFiniteNumber(obj.events) } : {}),
  };
}

export function convertRollupMetricsCurrency(
  row: DailyRollupRecord,
  targetCurrency: string,
  fxRatesByCurrencyDay?: FxDayRateMap,
): {
  metrics: DailyRollupMetrics;
  unmapped: UnmappedCurrencyDay | null;
  currencyBucket: CurrencyDayBucket | null;
} {
  const currentMetrics = parseRollupMetrics(row.metricsJson);
  const sourceCurrency = row.archiveCurrency ?? row.siteCurrency;
  const sourceMetrics = row.archiveMetricsJson
    ? parseRollupMetrics(row.archiveMetricsJson)
    : currentMetrics;
  if (sourceCurrency === targetCurrency) {
    return { metrics: sourceMetrics, unmapped: null, currencyBucket: null };
  }
  const rateKey = `${sourceCurrency}:${row.dateKey}`;
  const rateMicros = fxRatesByCurrencyDay?.[rateKey];
  if (rateMicros !== undefined && Number.isFinite(rateMicros) && rateMicros > 0) {
    return {
      metrics: {
        ...sourceMetrics,
        grossMinor: convertMinorWithRate(
          sourceMetrics.grossMinor,
          sourceCurrency,
          targetCurrency,
          rateMicros,
        ),
        refundsMinor: convertMinorWithRate(
          sourceMetrics.refundsMinor,
          sourceCurrency,
          targetCurrency,
          rateMicros,
        ),
        renewalMinor: convertMinorWithRate(
          sourceMetrics.renewalMinor,
          sourceCurrency,
          targetCurrency,
          rateMicros,
        ),
        renewalRefundsMinor: convertMinorWithRate(
          sourceMetrics.renewalRefundsMinor,
          sourceCurrency,
          targetCurrency,
          rateMicros,
        ),
        adSpendMinor: convertMinorWithRate(
          sourceMetrics.adSpendMinor,
          sourceCurrency,
          targetCurrency,
          rateMicros,
        ),
      },
      unmapped: null,
      currencyBucket: null,
    };
  }
  return {
    metrics: {
      ...sourceMetrics,
      grossMinor: 0,
      refundsMinor: 0,
      renewalMinor: 0,
      renewalRefundsMinor: 0,
      adSpendMinor: 0,
    },
    unmapped: { currency: sourceCurrency, dateKey: row.dateKey },
    currencyBucket: {
      bucketKey: rateKey,
      dateKey: row.dateKey,
      currency: sourceCurrency,
      grossMinor: sourceMetrics.grossMinor,
      refundsMinor: sourceMetrics.refundsMinor,
      renewalMinor: sourceMetrics.renewalMinor,
      renewalRefundsMinor: sourceMetrics.renewalRefundsMinor,
    },
  };
}

function stableJsonString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return stableJsonString(parsed);
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJsonString(v) ?? "null").join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJsonString(obj[k]) ?? "null"}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function areJsonPayloadsEqual(a: unknown, b: unknown): boolean {
  return stableJsonString(a) === stableJsonString(b);
}

export function foldEventContextsAtAsOf(
  event: EventRecord,
  contexts: readonly EventContextRecord[],
  asOf: number,
): EventRecord {
  const eligibleContexts = contexts
    .filter((c) => c.contextReceivedAt <= asOf)
    .sort((a, b) => a.contextReceivedAt - b.contextReceivedAt || a.sequence - b.sequence);

  let visitorId: string | null = null;
  let sessionId: string | null = null;
  let requestedSessionId: string | null = null;
  let visitOrdinal: number | null = null;
  let entryPath: string | null = null;
  let externalUserId: string | null = null;
  let hostname: string | null = null;
  let path: string | null = null;
  let referrer: string | null = null;
  let channel: string | null = null;
  let attributionJson: string | null = null;
  let dimensionsJson: string | null = null;
  let entryContext: EntryContextKind | null = null;
  let conversionEligible = false;
  let eligibilityReceivedAt: number | null = null;

  for (const ctx of eligibleContexts) {
    if (ctx.visitorId !== undefined && ctx.visitorId !== null) visitorId = ctx.visitorId;
    if (ctx.sessionId !== undefined && ctx.sessionId !== null) sessionId = ctx.sessionId;
    if (ctx.requestedSessionId !== undefined && ctx.requestedSessionId !== null) {
      requestedSessionId = ctx.requestedSessionId;
    }
    if (ctx.visitOrdinal !== undefined && ctx.visitOrdinal !== null) {
      visitOrdinal = ctx.visitOrdinal;
    }
    if (ctx.entryPath !== undefined && ctx.entryPath !== null) entryPath = ctx.entryPath;
    if (ctx.externalUserId !== undefined && ctx.externalUserId !== null) {
      externalUserId = ctx.externalUserId;
    }
    if (ctx.hostname !== undefined && ctx.hostname !== null) hostname = ctx.hostname;
    if (ctx.path !== undefined && ctx.path !== null) path = ctx.path;
    if (ctx.referrer !== undefined && ctx.referrer !== null) referrer = ctx.referrer;
    if (ctx.channel !== undefined && ctx.channel !== null) channel = ctx.channel;
    if (ctx.attributionJson !== undefined && ctx.attributionJson !== null) {
      attributionJson = ctx.attributionJson;
    }
    if (ctx.dimensionsJson !== undefined && ctx.dimensionsJson !== null) {
      dimensionsJson = ctx.dimensionsJson;
    }
    if (ctx.entryContext !== undefined && ctx.entryContext !== null) {
      entryContext = ctx.entryContext;
    }
    if (ctx.conversionEligible !== undefined && ctx.conversionEligible !== null) {
      conversionEligible = ctx.conversionEligible;
      eligibilityReceivedAt = ctx.conversionEligible ? ctx.contextReceivedAt : null;
    }
  }

  return {
    ...event,
    visitorId,
    sessionId,
    requestedSessionId,
    visitOrdinal,
    entryPath,
    externalUserId,
    hostname,
    path,
    referrer,
    channel,
    attributionJson,
    dimensionsJson,
    entryContext,
    conversionEligible,
    eligibilityReceivedAt,
  };
}

function filterValues(filter: AnalyticsFilter): string[] {
  if (filter.values && filter.values.length > 0) return filter.values;
  return [filter.value];
}

export function normalizeFilterKey(rawKey: string): string {
  const key = rawKey.trim();
  return key.startsWith("filter_") ? key.slice(7) : key;
}

function extractFieldValueForFilter(ev: EventRecord, rawKey: string): string | null {
  const key = normalizeFilterKey(rawKey);
  switch (key) {
    case "visitor_id":
    case "visitorId":
      return ev.visitorId ?? null;
    case "page":
    case "visitedPage":
      return ev.path ?? null;
    case "entry_page":
    case "entryPage":
      return ev.entryPath ?? null;
    case "hostname":
      return ev.hostname ?? null;
    case "referrer":
      return ev.referrer ?? null;
    case "channel":
      return ev.channel ?? null;
    case "country":
    case "region":
    case "city":
    case "browser":
    case "device":
    case "os": {
      const dims = parseStringRecord(ev.dimensionsJson);
      return dims[key] ?? null;
    }
    case "utm_source":
    case "utm_medium":
    case "utm_campaign":
    case "utm_content":
    case "utm_term":
    case "via":
    case "ref":
    case "source": {
      const attr = parseStringRecord(ev.attributionJson);
      return attr[key] ?? null;
    }
    case "campaign": {
      const attr = parseStringRecord(ev.attributionJson);
      return attr.utm_campaign ?? null;
    }
    case "exit_link":
    case "exitLink":
    case "outbound": {
      if (ev.kind !== "outbound") return null;
      const meta = parseStringRecord(ev.metadataJson);
      return meta.protocol && meta.destination ? `${meta.protocol}://${meta.destination}` : null;
    }
    default: {
      if (key.startsWith("metadata.")) {
        const prop = key.slice(9).trim().toLowerCase();
        if (!SAFE_ATTRIBUTE_KEY_RE.test(prop)) return null;
        const meta = parseStringRecord(ev.metadataJson);
        return meta[prop] ?? null;
      }
      return null;
    }
  }
}

function matchesTextOp(
  actual: string | null,
  operator: AnalyticsFilter["operator"],
  values: string[],
): boolean {
  if (values.length === 0) return false;
  if (operator === "is_not") {
    return values.every((v) => (actual ?? "") !== v);
  }
  if (operator === "does_not_contain") {
    const low = (actual ?? "").toLowerCase();
    return values.every((v) => !low.includes(v.toLowerCase()));
  }
  if (operator === "is") {
    return actual !== null && values.some((v) => actual === v);
  }
  if (operator === "contains") {
    const low = (actual ?? "").toLowerCase();
    return values.some((v) => low.includes(v.toLowerCase()));
  }
  if (operator === "gte" || operator === "lte") {
    if (actual === null) return false;
    const trimmedActual = actual.trim();
    if (!/^-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/.test(trimmedActual)) return false;
    const actualNum = Number(trimmedActual);
    if (!Number.isFinite(actualNum)) return false;
    return values.some((v) => {
      const tv = v.trim();
      if (tv === "") return false;
      const targetNum = Number(tv);
      if (!Number.isFinite(targetNum)) return false;
      return operator === "gte" ? actualNum >= targetNum : actualNum <= targetNum;
    });
  }
  return false;
}

function eventMatchesGoalFilter(ev: EventRecord, filter: AnalyticsFilter): boolean {
  const values = filterValues(filter);
  const posOp =
    filter.operator === "contains" || filter.operator === "does_not_contain"
      ? "contains"
      : "is";
  for (const rawVal of values) {
    const val = rawVal.trim().toLowerCase();
    if (val === "@payment" || val === "payment") {
      if (ev.kind === "capture" && ev.conversionEligible) return true;
    } else if (ev.kind === "goal") {
      if (posOp === "contains" && (ev.name ?? "").toLowerCase().includes(val)) return true;
      if (posOp === "is" && ev.name === val) return true;
    }
  }
  return false;
}

export function evaluateCohortVisitors(
  events: readonly EventRecord[],
  filters: readonly AnalyticsFilter[] | undefined,
  startAt: number | null | undefined,
  endAtExclusive: number | null | undefined,
): Set<string> | null {
  const activeFilters = (filters ?? []).filter((f) => filterValues(f).length > 0);
  if (activeFilters.length === 0) return null;

  const byVisitor = new Map<string, EventRecord[]>();
  for (const ev of events) {
    if (ev.kind === "crawler" || !ev.visitorId) continue;
    if (startAt !== null && startAt !== undefined && ev.occurredAt < startAt) continue;
    if (endAtExclusive !== null && endAtExclusive !== undefined && ev.occurredAt >= endAtExclusive) {
      continue;
    }
    let list = byVisitor.get(ev.visitorId);
    if (!list) {
      list = [];
      byVisitor.set(ev.visitorId, list);
    }
    list.push(ev);
  }

  const posGoals: AnalyticsFilter[] = [];
  const negGoals: AnalyticsFilter[] = [];
  const metaFilters: AnalyticsFilter[] = [];
  const otherFilters: AnalyticsFilter[] = [];

  for (const f of activeFilters) {
    const key = normalizeFilterKey(f.key);
    const isNeg = f.operator === "is_not" || f.operator === "does_not_contain";
    if (key === "goal" || key === "completedGoal") {
      if (isNeg) negGoals.push(f);
      else posGoals.push(f);
    } else if (key.startsWith("metadata.")) {
      metaFilters.push(f);
    } else {
      otherFilters.push(f);
    }
  }

  const matched = new Set<string>();
  for (const [visitorId, vEvents] of byVisitor) {
    let ok = true;

    if (posGoals.length > 0 && metaFilters.length > 0) {
      for (const gf of posGoals) {
        const sameRowOk = vEvents.some((ev) => {
          if (!eventMatchesGoalFilter(ev, gf)) return false;
          return metaFilters.every((mf) => {
            const val = extractFieldValueForFilter(ev, mf.key);
            return matchesTextOp(val, mf.operator, filterValues(mf));
          });
        });
        if (!sameRowOk) {
          ok = false;
          break;
        }
      }
    } else {
      for (const gf of posGoals) {
        if (!vEvents.some((ev) => eventMatchesGoalFilter(ev, gf))) {
          ok = false;
          break;
        }
      }
      if (ok) {
        for (const mf of metaFilters) {
          const isNeg = mf.operator === "is_not" || mf.operator === "does_not_contain";
          if (isNeg) {
            const posOp = mf.operator === "is_not" ? "is" : "contains";
            if (vEvents.some((ev) => matchesTextOp(extractFieldValueForFilter(ev, mf.key), posOp, filterValues(mf)))) {
              ok = false;
              break;
            }
          } else {
            if (!vEvents.some((ev) => matchesTextOp(extractFieldValueForFilter(ev, mf.key), mf.operator, filterValues(mf)))) {
              ok = false;
              break;
            }
          }
        }
      }
    }

    if (ok) {
      for (const ng of negGoals) {
        if (vEvents.some((ev) => eventMatchesGoalFilter(ev, ng))) {
          ok = false;
          break;
        }
      }
    }

    if (ok) {
      for (const f of otherFilters) {
        const key = normalizeFilterKey(f.key);
        const vals = filterValues(f);
        if (key === "visit_count" || key === "visitCount") {
          if (f.operator === "gte" || f.operator === "lte") {
            const rawVisit = (vals[0] ?? "").trim();
            const numVal = rawVisit !== "" ? Number(rawVisit) : Number.NaN;
            if (!Number.isFinite(numVal)) {
              ok = false;
              break;
            }
            const truncVal = Math.trunc(numVal);
            const matchBound = (ev: EventRecord) => {
              if (ev.visitOrdinal === null || ev.visitOrdinal === undefined) return false;
              return f.operator === "gte" ? ev.visitOrdinal >= truncVal : ev.visitOrdinal <= truncVal;
            };
            if (!vEvents.some(matchBound)) {
              ok = false;
              break;
            }
            continue;
          }
          if (f.operator === "contains" || f.operator === "does_not_contain") {
            const isNegOp = f.operator === "does_not_contain";
            if (isNegOp) {
              if (
                vEvents.some((ev) =>
                  matchesTextOp(
                    ev.visitOrdinal !== null && ev.visitOrdinal !== undefined
                      ? String(ev.visitOrdinal)
                      : null,
                    "contains",
                    vals,
                  ),
                )
              ) {
                ok = false;
                break;
              }
            } else if (
              !vEvents.some((ev) =>
                matchesTextOp(
                  ev.visitOrdinal !== null && ev.visitOrdinal !== undefined
                    ? String(ev.visitOrdinal)
                    : null,
                  "contains",
                  vals,
                ),
              )
            ) {
              ok = false;
              break;
            }
            continue;
          }
          const nums = vals
            .map((v) => v.trim())
            .filter((v) => v.length > 0)
            .map((v) => Number(v))
            .filter((n) => Number.isFinite(n));
          if (nums.length === 0) {
            ok = false;
            break;
          }
          const matchNum = (ev: EventRecord) =>
            ev.visitOrdinal !== null &&
            ev.visitOrdinal !== undefined &&
            nums.includes(ev.visitOrdinal);
          if (f.operator === "is_not") {
            if (vEvents.some(matchNum)) {
              ok = false;
              break;
            }
          } else if (f.operator === "is") {
            if (!vEvents.some(matchNum)) {
              ok = false;
              break;
            }
          } else {
            ok = false;
            break;
          }
          continue;
        }

        const isNeg = f.operator === "is_not" || f.operator === "does_not_contain";
        if (isNeg) {
          const posOp = f.operator === "is_not" ? "is" : "contains";
          if (vEvents.some((ev) => matchesTextOp(extractFieldValueForFilter(ev, f.key), posOp, vals))) {
            ok = false;
            break;
          }
        } else {
          if (!vEvents.some((ev) => matchesTextOp(extractFieldValueForFilter(ev, f.key), f.operator, vals))) {
            ok = false;
            break;
          }
        }
      }
    }

    if (ok) matched.add(visitorId);
  }

  return matched;
}

export function buildGoalFilterMatcher(
  filters: readonly AnalyticsFilter[] | undefined,
): ((ev: EventRecord) => boolean) | null {
  const activeFilters = (filters ?? []).filter((f) => filterValues(f).length > 0);
  const posGoals: AnalyticsFilter[] = [];
  const metaFilters: AnalyticsFilter[] = [];
  for (const f of activeFilters) {
    const key = normalizeFilterKey(f.key);
    const isNeg = f.operator === "is_not" || f.operator === "does_not_contain";
    if ((key === "goal" || key === "completedGoal") && !isNeg) {
      posGoals.push(f);
    } else if (key.startsWith("metadata.")) {
      metaFilters.push(f);
    }
  }
  if (posGoals.length === 0) return null;
  return (ev: EventRecord) =>
    posGoals.some((gf) => eventMatchesGoalFilter(ev, gf)) &&
    metaFilters.every((mf) =>
      matchesTextOp(extractFieldValueForFilter(ev, mf.key), mf.operator, filterValues(mf)),
    );
}

export type ResolvedEventFx =
  | { mapped: true; amountMinor: number }
  | { mapped: false; currency: string; dateKey: string; rawAmountMinor: number };

export function resolveEventMinorAmount(
  ev: EventRecord,
  targetCurrency: string,
  timezone: string,
  fxRatesByCurrencyDay?: FxDayRateMap,
): ResolvedEventFx {
  if (ev.kind !== "capture" && ev.kind !== "refund") {
    return { mapped: true, amountMinor: 0 };
  }
  if (ev.kind === "capture" && !ev.conversionEligible) {
    return { mapped: true, amountMinor: 0 };
  }
  if (ev.siteCurrency === targetCurrency && ev.siteAmountMinor !== null && ev.siteAmountMinor !== undefined) {
    return { mapped: true, amountMinor: ev.siteAmountMinor };
  }
  if (ev.currency === targetCurrency && ev.amountMinor !== null && ev.amountMinor !== undefined) {
    return { mapped: true, amountMinor: ev.amountMinor };
  }
  const srcCurrency = (ev.currency ?? ev.siteCurrency ?? "").trim().toUpperCase();
  const srcAmount = ev.amountMinor ?? ev.siteAmountMinor ?? 0;
  if (!srcCurrency) {
    return { mapped: true, amountMinor: srcAmount };
  }
  const dateKey = formatDateInZone(ev.occurredAt, timezone);
  const rateMicros = fxRatesByCurrencyDay?.[`${srcCurrency}:${dateKey}`];
  if (rateMicros !== undefined && Number.isFinite(rateMicros) && rateMicros > 0) {
    return {
      mapped: true,
      amountMinor: convertMinorWithRate(srcAmount, srcCurrency, targetCurrency, rateMicros),
    };
  }
  return {
    mapped: false,
    currency: srcCurrency,
    dateKey,
    rawAmountMinor: srcAmount,
  };
}
