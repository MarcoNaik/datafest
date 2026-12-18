import { sql, type SQL } from "drizzle-orm";
import {
  convertMinorWithRate,
  currencyScale,
  formatDateInZone,
  SAFE_ATTRIBUTE_KEY_RE,
  type AnalyticsFilter,
  type CurrencyDayBucket,
  type DailyRollupMetrics,
  type DailyRollupRecord,
  type FunnelStep,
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

export async function sha256Bytes(input: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = await sha256Bytes(input);
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

export function visitorAudienceDigestHex(websiteId: string, visitorId: string): Promise<string> {
  return sha256Hex(`df:${websiteId}:${visitorId.toLowerCase()}`);
}

export function decodeBlobDigests(blob: Uint8Array | null | undefined): string[] {
  if (!blob || blob.byteLength === 0) return [];
  const count = Math.floor(blob.byteLength / 32);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    let hex = "";
    const offset = i * 32;
    for (let j = 0; j < 32; j++) {
      hex += blob[offset + j].toString(16).padStart(2, "0");
    }
    out.push(hex);
  }
  return out;
}

export function toJsonb(raw: string | null | undefined): unknown {
  if (raw === null || raw === undefined) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function fromJsonb(value: unknown, fallback = "{}"): string {
  if (value === null || value === undefined) return fallback;
  return JSON.stringify(value);
}

export function fromNullableJsonb(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return JSON.stringify(value);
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

export function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      return [];
    }
  }
  return [];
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

export function extractQueryRows<T = Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}

export function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function parseRollupMetrics(raw: string | null | undefined): DailyRollupMetrics {
  const base = emptyRollupMetrics();
  if (!raw) return base;
  const obj = parseJsonObject(raw);
  return {
    visitors: toNumber(obj.visitors),
    newVisitors: toNumber(obj.newVisitors),
    returningVisitors: toNumber(obj.returningVisitors),
    customers: toNumber(obj.customers),
    sessions: toNumber(obj.sessions),
    pageviews: toNumber(obj.pageviews),
    bounces: toNumber(obj.bounces),
    durationMsSum: toNumber(obj.durationMsSum),
    payments: toNumber(obj.payments),
    renewalPayments: toNumber(obj.renewalPayments),
    grossMinor: toNumber(obj.grossMinor),
    refundsMinor: toNumber(obj.refundsMinor),
    renewalMinor: toNumber(obj.renewalMinor),
    renewalRefundsMinor: toNumber(obj.renewalRefundsMinor),
    adSpendMinor: toNumber(obj.adSpendMinor),
    clicks: toNumber(obj.clicks),
    impressions: toNumber(obj.impressions),
    crawlerCount: toNumber(obj.crawlerCount),
    ...(obj.events !== undefined && obj.events !== null ? { events: toNumber(obj.events) } : {}),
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

export function quoteIdent(identifier: string): SQL {
  return sql.raw(`"${identifier.replaceAll('"', '""')}"`);
}

export function buildEffectiveEventsCtes(
  eventsTableName: string,
  eventContextsTableName: string,
  websiteId: string,
  asOf?: number,
  opts?: {
    startAt?: number | null;
    endAtExclusive?: number | null;
    visitorIds?: readonly string[];
    includeCandidateIdentityEvents?: boolean;
  },
): SQL {
  const eventsIdent = quoteIdent(eventsTableName);
  const ecIdent = quoteIdent(eventContextsTableName);

  if (asOf !== undefined) {
    let candidateQuery: SQL;
    if (opts?.visitorIds && opts.visitorIds.length > 0) {
      const vidSql = sql.join(
        opts.visitorIds.map((vid) => sql`${vid}`),
        sql`, `,
      );
      candidateQuery = sql`
        SELECT event_key
        FROM ${eventsIdent}
        WHERE website_id = ${websiteId}
          AND visitor_id IN (${vidSql})
          AND received_at <= ${asOf}
          AND (deleted_at IS NULL OR deleted_at > ${asOf})
        UNION
        SELECT event_key
        FROM ${ecIdent}
        WHERE website_id = ${websiteId}
          AND visitor_id IN (${vidSql})
          AND context_received_at <= ${asOf}
      `;
    } else {
      const boundParts: SQL[] = [];
      if (
        opts?.startAt !== undefined &&
        opts?.startAt !== null &&
        opts?.endAtExclusive !== undefined &&
        opts?.endAtExclusive !== null
      ) {
        if (opts.includeCandidateIdentityEvents) {
          boundParts.push(
            sql`(kind = 'identify' OR (occurred_at >= ${opts.startAt} AND occurred_at < ${opts.endAtExclusive}))`,
          );
        } else {
          boundParts.push(
            sql`occurred_at >= ${opts.startAt} AND occurred_at < ${opts.endAtExclusive}`,
          );
        }
      } else {
        if (opts?.startAt !== undefined && opts?.startAt !== null) {
          boundParts.push(sql`occurred_at >= ${opts.startAt}`);
        }
        if (opts?.endAtExclusive !== undefined && opts?.endAtExclusive !== null) {
          boundParts.push(sql`occurred_at < ${opts.endAtExclusive}`);
        }
      }
      const boundClause =
        boundParts.length > 0 ? sql` AND ${sql.join(boundParts, sql` AND `)}` : sql``;
      candidateQuery = sql`
        SELECT event_key
        FROM ${eventsIdent}
        WHERE website_id = ${websiteId}
          AND received_at <= ${asOf}
          AND (deleted_at IS NULL OR deleted_at > ${asOf})
          ${boundClause}
      `;
    }

    return sql`
      candidate_keys AS (
        ${candidateQuery}
      ),
      folded_contexts AS (
        SELECT
          ec.website_id,
          ec.event_key,
          (ARRAY_AGG(ec.visitor_id ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.visitor_id IS NOT NULL))[1] AS visitor_id,
          (ARRAY_AGG(ec.session_id ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.session_id IS NOT NULL))[1] AS session_id,
          (ARRAY_AGG(ec.requested_session_id ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.requested_session_id IS NOT NULL))[1] AS requested_session_id,
          (ARRAY_AGG(ec.visit_ordinal ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.visit_ordinal IS NOT NULL))[1] AS visit_ordinal,
          (ARRAY_AGG(ec.entry_path ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.entry_path IS NOT NULL))[1] AS entry_path,
          (ARRAY_AGG(ec.external_user_id ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.external_user_id IS NOT NULL))[1] AS external_user_id,
          (ARRAY_AGG(ec.hostname ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.hostname IS NOT NULL))[1] AS hostname,
          (ARRAY_AGG(ec.path ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.path IS NOT NULL))[1] AS path,
          (ARRAY_AGG(ec.referrer ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.referrer IS NOT NULL))[1] AS referrer,
          (ARRAY_AGG(ec.channel ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.channel IS NOT NULL))[1] AS channel,
          (ARRAY_AGG(ec.attribution_json ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.attribution_json IS NOT NULL))[1] AS attribution_json,
          (ARRAY_AGG(ec.dimensions_json ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.dimensions_json IS NOT NULL))[1] AS dimensions_json,
          (ARRAY_AGG(ec.entry_context ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.entry_context IS NOT NULL))[1] AS entry_context,
          (ARRAY_AGG(ec.conversion_eligible ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.conversion_eligible IS NOT NULL))[1] AS conversion_eligible,
          (ARRAY_AGG(ec.context_received_at ORDER BY ec.context_received_at DESC, ec.sequence DESC) FILTER (WHERE ec.conversion_eligible IS NOT NULL))[1] AS eligibility_received_at
        FROM ${ecIdent} ec
        INNER JOIN candidate_keys ck ON ck.event_key = ec.event_key
        WHERE ec.website_id = ${websiteId}
          AND ec.context_received_at <= ${asOf}
        GROUP BY ec.website_id, ec.event_key
      ),
      effective_events AS (
        SELECT
          e.id,
          e.website_id,
          e.event_key,
          e.kind,
          e.name,
          e.occurred_at,
          e.received_at,
          fc.visitor_id,
          fc.session_id,
          fc.requested_session_id,
          fc.visit_ordinal,
          fc.entry_path,
          fc.external_user_id,
          fc.hostname,
          fc.path,
          fc.referrer,
          fc.channel,
          fc.attribution_json,
          e.ad_click_ids_json,
          e.rich_context_json,
          e.metadata_json,
          fc.dimensions_json,
          fc.entry_context,
          e.source,
          e.payment_provider,
          e.payment_id,
          e.refund_id,
          e.checkout_id,
          e.amount_minor,
          e.currency,
          e.site_amount_minor,
          e.site_currency,
          e.fx_rate_micros,
          e.fx_at,
          e.is_renewal,
          e.is_free_trial,
          COALESCE(fc.conversion_eligible, false) AS conversion_eligible,
          CASE WHEN COALESCE(fc.conversion_eligible, false) THEN fc.eligibility_received_at ELSE NULL END AS eligibility_received_at,
          e.deleted_at,
          e.import_run_id
        FROM ${eventsIdent} e
        INNER JOIN candidate_keys ck ON ck.event_key = e.event_key
        LEFT JOIN folded_contexts fc
          ON fc.website_id = e.website_id
          AND fc.event_key = e.event_key
        WHERE e.website_id = ${websiteId}
          AND e.received_at <= ${asOf}
          AND (e.deleted_at IS NULL OR e.deleted_at > ${asOf})
      )
    `;
  }

  return sql`
    effective_events AS (
      SELECT
        e.id,
        e.website_id,
        e.event_key,
        e.kind,
        e.name,
        e.occurred_at,
        e.received_at,
        e.visitor_id,
        e.session_id,
        e.requested_session_id,
        e.visit_ordinal,
        e.entry_path,
        e.external_user_id,
        e.hostname,
        e.path,
        e.referrer,
        e.channel,
        e.attribution_json,
        e.ad_click_ids_json,
        e.rich_context_json,
        e.metadata_json,
        e.dimensions_json,
        e.entry_context,
        e.source,
        e.payment_provider,
        e.payment_id,
        e.refund_id,
        e.checkout_id,
        e.amount_minor,
        e.currency,
        e.site_amount_minor,
        e.site_currency,
        e.fx_rate_micros,
        e.fx_at,
        e.is_renewal,
        e.is_free_trial,
        e.conversion_eligible,
        e.eligibility_received_at,
        e.deleted_at,
        e.import_run_id
      FROM ${eventsIdent} e
      WHERE e.website_id = ${websiteId}
        AND e.deleted_at IS NULL
    )
  `;
}

function filterValues(filter: AnalyticsFilter): string[] {
  if (filter.values && filter.values.length > 0) {
    return filter.values;
  }
  return [filter.value];
}

export function normalizeFilterKey(rawKey: string): string {
  const key = rawKey.trim();
  if (key.startsWith("filter_")) return key.slice(7);
  return key;
}

export const NUMERIC_LITERAL_PATTERN = "^-?(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)$";

export function parseElapsedMs(metaObj: Record<string, unknown>): number {
  const raw = metaObj.elapsed_seconds;
  if (raw === undefined || raw === null) return 0;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 1000);
}

export function elapsedSecondsToMsSql(alias: string): SQL {
  const a = sql.raw(alias);
  const txt = sql`(${a}.metadata_json->>'elapsed_seconds')`;
  const trimmed = sql`BTRIM(${txt})`;
  return sql`(CASE WHEN ${txt} IS NOT NULL AND ${trimmed} ~ ${NUMERIC_LITERAL_PATTERN} AND CAST(${trimmed} AS DOUBLE PRECISION) > 0 THEN ROUND(CAST(${trimmed} AS DOUBLE PRECISION) * 1000.0)::bigint ELSE 0::bigint END)`;
}

function textExprForFilterKey(alias: string, rawKey: string): SQL | null {
  const a = sql.raw(alias);
  const key = normalizeFilterKey(rawKey);
  switch (key) {
    case "visitor_id":
    case "visitorId":
      return sql`${a}.visitor_id`;
    case "page":
    case "visitedPage":
      return sql`${a}.path`;
    case "entry_page":
    case "entryPage":
      return sql`${a}.entry_path`;
    case "hostname":
      return sql`${a}.hostname`;
    case "referrer":
      return sql`${a}.referrer`;
    case "channel":
      return sql`${a}.channel`;
    case "country":
      return sql`${a}.dimensions_json->>'country'`;
    case "region":
      return sql`${a}.dimensions_json->>'region'`;
    case "city":
      return sql`${a}.dimensions_json->>'city'`;
    case "browser":
      return sql`${a}.dimensions_json->>'browser'`;
    case "device":
      return sql`${a}.dimensions_json->>'device'`;
    case "os":
      return sql`${a}.dimensions_json->>'os'`;
    case "utm_source":
    case "utm_medium":
    case "utm_campaign":
    case "utm_content":
    case "utm_term":
    case "via":
    case "ref":
    case "source": {
      const literal = `'${key}'`;
      return sql`${a}.attribution_json->>${sql.raw(literal)}`;
    }
    case "campaign":
      return sql`${a}.attribution_json->>'utm_campaign'`;
    case "exit_link":
    case "exitLink":
    case "outbound":
      return sql`(CASE WHEN ${a}.kind = 'outbound' AND (${a}.metadata_json->>'protocol') IS NOT NULL AND (${a}.metadata_json->>'destination') IS NOT NULL THEN (${a}.metadata_json->>'protocol') || '://' || (${a}.metadata_json->>'destination') ELSE NULL END)`;
    default:
      if (key.startsWith("metadata.")) {
        const prop = key.slice(9).trim().toLowerCase();
        if (!SAFE_ATTRIBUTE_KEY_RE.test(prop)) return null;
        return sql`${a}.metadata_json->>${prop}`;
      }
      return null;
  }
}

function buildTextOpSql(expr: SQL, operator: AnalyticsFilter["operator"], values: string[]): SQL {
  if (values.length === 0) return sql`false`;
  const parts: SQL[] = [];
  for (const val of values) {
    if (operator === "is") {
      parts.push(sql`${expr} = ${val}`);
    } else if (operator === "is_not") {
      parts.push(sql`COALESCE(${expr}, '') <> ${val}`);
    } else if (operator === "contains") {
      parts.push(sql`POSITION(LOWER(${val}) IN LOWER(COALESCE(${expr}, ''))) > 0`);
    } else if (operator === "does_not_contain") {
      parts.push(sql`POSITION(LOWER(${val}) IN LOWER(COALESCE(${expr}, ''))) = 0`);
    } else if (operator === "gte" || operator === "lte") {
      const trimmed = val.trim();
      const numVal = trimmed !== "" ? Number(trimmed) : Number.NaN;
      if (!Number.isFinite(numVal)) {
        parts.push(sql`false`);
      } else if (operator === "gte") {
        parts.push(
          sql`(${expr} IS NOT NULL AND BTRIM(${expr}) ~ ${NUMERIC_LITERAL_PATTERN} AND CAST(BTRIM(${expr}) AS DOUBLE PRECISION) >= ${numVal})`,
        );
      } else {
        parts.push(
          sql`(${expr} IS NOT NULL AND BTRIM(${expr}) ~ ${NUMERIC_LITERAL_PATTERN} AND CAST(BTRIM(${expr}) AS DOUBLE PRECISION) <= ${numVal})`,
        );
      }
    }
  }
  if (operator === "is_not" || operator === "does_not_contain") {
    return sql`(${sql.join(parts, sql` AND `)})`;
  }
  return sql`(${sql.join(parts, sql` OR `)})`;
}

function buildGoalEventSql(alias: string, filter: AnalyticsFilter, positive: boolean): SQL {
  const a = sql.raw(alias);
  const values = filterValues(filter);
  const matches: SQL[] = [];
  for (const rawVal of values) {
    const val = rawVal.trim().toLowerCase();
    if (val === "@payment" || val === "payment") {
      matches.push(sql`(${a}.kind = 'capture' AND ${a}.conversion_eligible = true)`);
    } else if (filter.operator === "contains" || filter.operator === "does_not_contain") {
      matches.push(
        sql`(${a}.kind = 'goal' AND POSITION(LOWER(${val}) IN LOWER(COALESCE(${a}.name, ''))) > 0)`,
      );
    } else {
      matches.push(sql`(${a}.kind = 'goal' AND ${a}.name = ${val})`);
    }
  }
  const combined = matches.length ? sql`(${sql.join(matches, sql` OR `)})` : sql`false`;
  return positive ? combined : sql`NOT ${combined}`;
}

export function buildWindowCondition(
  alias: string,
  startAt: number | null | undefined,
  endAtExclusive: number | null | undefined,
): SQL {
  const a = sql.raw(alias);
  const conds: SQL[] = [];
  if (startAt !== null && startAt !== undefined) {
    conds.push(sql`${a}.occurred_at >= ${startAt}`);
  }
  if (endAtExclusive !== null && endAtExclusive !== undefined) {
    conds.push(sql`${a}.occurred_at < ${endAtExclusive}`);
  }
  return conds.length ? sql`(${sql.join(conds, sql` AND `)})` : sql`true`;
}

export function buildCohortFilterCte(
  filters: readonly AnalyticsFilter[] | undefined,
  startAt: number | null | undefined,
  endAtExclusive: number | null | undefined,
): SQL {
  const activeFilters = (filters ?? []).filter((f) => filterValues(f).length > 0);
  const baseWin = buildWindowCondition("base", startAt, endAtExclusive);
  if (activeFilters.length === 0) {
    return sql`
      cohort_visitors AS (
        SELECT DISTINCT base.visitor_id
        FROM effective_events base
        WHERE base.visitor_id IS NOT NULL
          AND base.kind <> 'crawler'
          AND ${baseWin}
      )
    `;
  }

  const posGoals: AnalyticsFilter[] = [];
  const negGoals: AnalyticsFilter[] = [];
  const metaFilters: AnalyticsFilter[] = [];
  const otherFilters: AnalyticsFilter[] = [];

  for (const filter of activeFilters) {
    const key = normalizeFilterKey(filter.key);
    const isNeg = filter.operator === "is_not" || filter.operator === "does_not_contain";
    if (key === "goal" || key === "completedGoal") {
      if (isNeg) negGoals.push(filter);
      else posGoals.push(filter);
    } else if (key.startsWith("metadata.")) {
      metaFilters.push(filter);
    } else {
      otherFilters.push(filter);
    }
  }

  const predicates: SQL[] = [];

  if (posGoals.length > 0 && metaFilters.length > 0) {
    const metaConds: SQL[] = [];
    for (const mf of metaFilters) {
      const expr = textExprForFilterKey("e_row", mf.key);
      if (!expr) {
        metaConds.push(sql`false`);
      } else {
        metaConds.push(buildTextOpSql(expr, mf.operator, filterValues(mf)));
      }
    }
    for (const gf of posGoals) {
      const sameRowConds: SQL[] = [buildGoalEventSql("e_row", gf, true), ...metaConds];
      predicates.push(sql`
        EXISTS (
          SELECT 1 FROM effective_events e_row
          WHERE e_row.visitor_id = base.visitor_id
            AND e_row.kind <> 'crawler'
            AND ${buildWindowCondition("e_row", startAt, endAtExclusive)}
            AND ${sql.join(sameRowConds, sql` AND `)}
        )
      `);
    }
  } else {
    for (const gf of posGoals) {
      const cond = buildGoalEventSql("e_g", gf, true);
      predicates.push(sql`
        EXISTS (
          SELECT 1 FROM effective_events e_g
          WHERE e_g.visitor_id = base.visitor_id
            AND e_g.kind <> 'crawler'
            AND ${buildWindowCondition("e_g", startAt, endAtExclusive)}
            AND ${cond}
        )
      `);
    }
    for (const mf of metaFilters) {
      const expr = textExprForFilterKey("e_m", mf.key);
      if (!expr) {
        predicates.push(sql`false`);
        continue;
      }
      const isNeg = mf.operator === "is_not" || mf.operator === "does_not_contain";
      if (isNeg) {
        const posOp = mf.operator === "is_not" ? "is" : "contains";
        predicates.push(sql`
          NOT EXISTS (
            SELECT 1 FROM effective_events e_m
            WHERE e_m.visitor_id = base.visitor_id
              AND e_m.kind <> 'crawler'
              AND ${buildWindowCondition("e_m", startAt, endAtExclusive)}
              AND ${buildTextOpSql(expr, posOp, filterValues(mf))}
          )
        `);
      } else {
        predicates.push(sql`
          EXISTS (
            SELECT 1 FROM effective_events e_m
            WHERE e_m.visitor_id = base.visitor_id
              AND e_m.kind <> 'crawler'
              AND ${buildWindowCondition("e_m", startAt, endAtExclusive)}
              AND ${buildTextOpSql(expr, mf.operator, filterValues(mf))}
          )
        `);
      }
    }
  }

  for (const ng of negGoals) {
    const cond = buildGoalEventSql("e_ng", ng, true);
    predicates.push(sql`
      NOT EXISTS (
        SELECT 1 FROM effective_events e_ng
        WHERE e_ng.visitor_id = base.visitor_id
          AND e_ng.kind <> 'crawler'
          AND ${buildWindowCondition("e_ng", startAt, endAtExclusive)}
          AND ${cond}
      )
    `);
  }

  for (const f of otherFilters) {
    const key = normalizeFilterKey(f.key);
    const values = filterValues(f);
    if (key === "visit_count" || key === "visitCount") {
      if (f.operator === "gte" || f.operator === "lte") {
        const rawVisit = (values[0] ?? "").trim();
        const numVal = rawVisit !== "" ? Number(rawVisit) : Number.NaN;
        if (!Number.isFinite(numVal)) {
          predicates.push(sql`false`);
          continue;
        }
        const truncVal = Math.trunc(numVal);
        const cmpSql =
          f.operator === "gte"
            ? sql`e_o.visit_ordinal >= ${truncVal}`
            : sql`e_o.visit_ordinal <= ${truncVal}`;
        predicates.push(
          sql`EXISTS (SELECT 1 FROM effective_events e_o WHERE e_o.visitor_id = base.visitor_id AND e_o.kind <> 'crawler' AND ${buildWindowCondition("e_o", startAt, endAtExclusive)} AND ${cmpSql})`,
        );
        continue;
      }
      if (f.operator === "contains" || f.operator === "does_not_contain") {
        const expr = sql`CAST(e_o.visit_ordinal AS TEXT)`;
        const posOp = "contains";
        if (f.operator === "does_not_contain") {
          predicates.push(
            sql`NOT EXISTS (SELECT 1 FROM effective_events e_o WHERE e_o.visitor_id = base.visitor_id AND e_o.kind <> 'crawler' AND ${buildWindowCondition("e_o", startAt, endAtExclusive)} AND ${buildTextOpSql(expr, posOp, values)})`,
          );
        } else {
          predicates.push(
            sql`EXISTS (SELECT 1 FROM effective_events e_o WHERE e_o.visitor_id = base.visitor_id AND e_o.kind <> 'crawler' AND ${buildWindowCondition("e_o", startAt, endAtExclusive)} AND ${buildTextOpSql(expr, posOp, values)})`,
          );
        }
        continue;
      }
      const nums = values
        .map((v) => v.trim())
        .filter((v) => v.length > 0)
        .map((v) => Number(v))
        .filter((n) => Number.isFinite(n));
      if (nums.length === 0) {
        predicates.push(sql`false`);
        continue;
      }
      const numList = sql.join(nums.map((n) => sql`${n}`), sql`, `);
      if (f.operator === "is_not") {
        predicates.push(
          sql`NOT EXISTS (SELECT 1 FROM effective_events e_o WHERE e_o.visitor_id = base.visitor_id AND e_o.kind <> 'crawler' AND ${buildWindowCondition("e_o", startAt, endAtExclusive)} AND e_o.visit_ordinal IN (${numList}))`,
        );
      } else if (f.operator === "is") {
        predicates.push(
          sql`EXISTS (SELECT 1 FROM effective_events e_o WHERE e_o.visitor_id = base.visitor_id AND e_o.kind <> 'crawler' AND ${buildWindowCondition("e_o", startAt, endAtExclusive)} AND e_o.visit_ordinal IN (${numList}))`,
        );
      } else {
        predicates.push(sql`false`);
      }
      continue;
    }

    const expr = textExprForFilterKey("e_o", f.key);
    if (!expr) {
      predicates.push(sql`false`);
      continue;
    }
    const isNeg = f.operator === "is_not" || f.operator === "does_not_contain";
    if (isNeg) {
      const posOp = f.operator === "is_not" ? "is" : "contains";
      predicates.push(sql`
        NOT EXISTS (
          SELECT 1 FROM effective_events e_o
          WHERE e_o.visitor_id = base.visitor_id
            AND e_o.kind <> 'crawler'
            AND ${buildWindowCondition("e_o", startAt, endAtExclusive)}
            AND ${buildTextOpSql(expr, posOp, values)}
        )
      `);
    } else {
      predicates.push(sql`
        EXISTS (
          SELECT 1 FROM effective_events e_o
          WHERE e_o.visitor_id = base.visitor_id
            AND e_o.kind <> 'crawler'
            AND ${buildWindowCondition("e_o", startAt, endAtExclusive)}
            AND ${buildTextOpSql(expr, f.operator, values)}
        )
      `);
    }
  }

  return sql`
    cohort_visitors AS (
      SELECT DISTINCT base.visitor_id
      FROM effective_events base
      WHERE base.visitor_id IS NOT NULL
        AND base.kind <> 'crawler'
        AND ${baseWin}
        AND ${predicates.length ? sql.join(predicates, sql` AND `) : sql`true`}
    )
  `;
}

export function buildGoalFilterConditionSql(
  alias: string,
  filters: readonly AnalyticsFilter[] | undefined,
): SQL | null {
  const activeFilters = (filters ?? []).filter((f) => filterValues(f).length > 0);
  const posGoals: AnalyticsFilter[] = [];
  const metaFilters: AnalyticsFilter[] = [];
  for (const filter of activeFilters) {
    const key = normalizeFilterKey(filter.key);
    const isNeg = filter.operator === "is_not" || filter.operator === "does_not_contain";
    if ((key === "goal" || key === "completedGoal") && !isNeg) {
      posGoals.push(filter);
    } else if (key.startsWith("metadata.")) {
      metaFilters.push(filter);
    }
  }
  if (posGoals.length === 0) return null;
  const goalConds = posGoals.map((gf) => buildGoalEventSql(alias, gf, true));
  const parts: SQL[] = [
    goalConds.length === 1 ? goalConds[0]! : sql`(${sql.join(goalConds, sql` OR `)})`,
  ];
  for (const mf of metaFilters) {
    const expr = textExprForFilterKey(alias, mf.key);
    if (!expr) {
      parts.push(sql`false`);
    } else {
      parts.push(buildTextOpSql(expr, mf.operator, filterValues(mf)));
    }
  }
  return parts.length === 1 ? parts[0]! : sql`(${sql.join(parts, sql` AND `)})`;
}

export function buildFxRatesCte(
  targetCurrency: string,
  fxRatesByCurrencyDay?: Record<string, number>,
): SQL {
  const toScale = currencyScale(targetCurrency);
  const entries: Array<{ currency: string; dateKey: string; rateMicros: number; fromScale: number }> = [];
  if (fxRatesByCurrencyDay) {
    for (const [k, rateMicros] of Object.entries(fxRatesByCurrencyDay)) {
      const sep = k.indexOf(":");
      if (sep <= 0 || !Number.isFinite(rateMicros) || rateMicros <= 0) continue;
      const currency = k.slice(0, sep).trim().toUpperCase();
      const dateKey = k.slice(sep + 1).trim();
      if (!currency || !dateKey) continue;
      entries.push({
        currency,
        dateKey,
        rateMicros,
        fromScale: currencyScale(currency),
      });
    }
  }
  if (entries.length === 0) {
    return sql`
      fx_rates AS (
        SELECT NULL::text AS currency, NULL::text AS date_key, 0::bigint AS rate_micros, 100::bigint AS from_scale, ${toScale}::bigint AS to_scale
        WHERE false
      )
    `;
  }
  const valueRows = entries.map(
    (item) =>
      sql`(${item.currency}::text, ${item.dateKey}::text, ${Math.round(item.rateMicros)}::bigint, ${item.fromScale}::bigint, ${toScale}::bigint)`,
  );
  return sql`
    fx_rates(currency, date_key, rate_micros, from_scale, to_scale) AS (
      VALUES ${sql.join(valueRows, sql`, `)}
    )
  `;
}

export function buildFxEventsCte(
  startAt: number | null | undefined,
  endAtExclusive: number | null | undefined,
  timezone: string,
  targetCurrency: string,
  hasCohortFilters: boolean,
): SQL {
  const cohortJoin = hasCohortFilters
    ? sql`INNER JOIN cohort_visitors cv ON cv.visitor_id = ev.visitor_id`
    : sql``;
  return sql`
    windowed_events AS (
      SELECT
        ev.*,
        to_char((to_timestamp(ev.occurred_at / 1000.0) AT TIME ZONE ${timezone}), 'YYYY-MM-DD') AS tx_date_key,
        CASE
          WHEN ev.kind NOT IN ('capture', 'refund') THEN 0::bigint
          WHEN ev.site_currency = ${targetCurrency} AND ev.site_amount_minor IS NOT NULL THEN ev.site_amount_minor
          WHEN ev.currency = ${targetCurrency} AND ev.amount_minor IS NOT NULL THEN ev.amount_minor
          WHEN fx.rate_micros IS NOT NULL THEN
            ROUND((COALESCE(ev.amount_minor, ev.site_amount_minor, 0)::numeric * fx.rate_micros * fx.to_scale) / (fx.from_scale * 1000000.0))::bigint
          ELSE 0::bigint
        END AS resolved_minor,
        CASE
          WHEN ev.kind NOT IN ('capture', 'refund') THEN false
          WHEN ev.kind = 'capture' AND NOT ev.conversion_eligible THEN false
          WHEN ev.site_currency = ${targetCurrency} AND ev.site_amount_minor IS NOT NULL THEN false
          WHEN ev.currency = ${targetCurrency} AND ev.amount_minor IS NOT NULL THEN false
          WHEN fx.rate_micros IS NOT NULL THEN false
          WHEN COALESCE(ev.currency, ev.site_currency) IS NOT NULL AND COALESCE(ev.amount_minor, ev.site_amount_minor) IS NOT NULL THEN true
          ELSE false
        END AS is_unmapped_fx,
        COALESCE(ev.currency, ev.site_currency) AS src_currency,
        COALESCE(ev.amount_minor, ev.site_amount_minor, 0) AS src_amount_minor
      FROM effective_events ev
      ${cohortJoin}
      LEFT JOIN fx_rates fx
        ON fx.currency = UPPER(COALESCE(ev.currency, ev.site_currency, ''))
        AND fx.date_key = to_char((to_timestamp(ev.occurred_at / 1000.0) AT TIME ZONE ${timezone}), 'YYYY-MM-DD')
      WHERE ev.kind <> 'crawler'
        AND ${buildWindowCondition("ev", startAt, endAtExclusive)}
    )
  `;
}

export function wildcardToLikePattern(pattern: string): string {
  let out = "";
  for (const ch of pattern) {
    if (ch === "*") out += "%";
    else if (ch === "%" || ch === "_" || ch === "\\") out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

export function buildFunnelStepSql(alias: string, step: FunnelStep): SQL {
  const a = sql.raw(alias);
  const hostCond = step.hostname
    ? sql`LOWER(COALESCE(${a}.hostname, '')) = ${step.hostname.toLowerCase()}`
    : sql`true`;

  if (step.kind === "pageview") {
    const target = step.value;
    const matchType = step.urlMatchType ?? "exact";
    let urlCond: SQL;
    if (matchType === "exact" || matchType === "equals") {
      urlCond = sql`${a}.path = ${target}`;
    } else if (matchType === "contains") {
      urlCond = sql`POSITION(${target} IN COALESCE(${a}.path, '')) > 0`;
    } else if (matchType === "starts_with") {
      urlCond = sql`COALESCE(${a}.path, '') LIKE ${`${wildcardToLikePattern(target.replaceAll("*", "\\*"))}%`} ESCAPE '\\'`;
    } else if (matchType === "ends_with") {
      urlCond = sql`COALESCE(${a}.path, '') LIKE ${`%${wildcardToLikePattern(target.replaceAll("*", "\\*"))}`} ESCAPE '\\'`;
    } else if (matchType === "not_equals") {
      urlCond = sql`${a}.path IS NOT NULL AND ${a}.path <> ${target}`;
    } else if (matchType === "not_contains") {
      urlCond = sql`${a}.path IS NOT NULL AND POSITION(${target} IN ${a}.path) = 0`;
    } else if (matchType === "wildcard") {
      urlCond = sql`${a}.path IS NOT NULL AND ${a}.path LIKE ${wildcardToLikePattern(target)} ESCAPE '\\'`;
    } else {
      urlCond = sql`${a}.path IS NOT NULL AND ${a}.path ~ ${target}`;
    }
    return sql`(${a}.kind = 'pageview' AND ${hostCond} AND ${urlCond})`;
  }

  if (step.kind === "outbound") {
    return sql`(${a}.kind = 'outbound' AND ${hostCond} AND ((${a}.metadata_json->>'protocol') || '://' || (${a}.metadata_json->>'destination')) = ${step.value})`;
  }

  if (step.value === "@payment" || step.value === "payment") {
    return sql`(${a}.kind = 'capture' AND ${a}.conversion_eligible = true AND ${hostCond})`;
  }

  return sql`(${a}.kind = 'goal' AND ${a}.name = ${step.value} AND ${hostCond})`;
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
