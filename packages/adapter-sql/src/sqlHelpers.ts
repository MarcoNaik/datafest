import {
  ATTRIBUTION_KEYS,
  classifyChannel,
  convertMinorWithRate,
  formatDateInZone,
  outboundUrl,
  reportCalendar,
  SAFE_ATTRIBUTE_KEY_RE,
  type AnalyticsFilter,
  type BreakdownDimension,
  type BreakdownItem,
  type CurrencyDayBucket,
  type DailyRollupMetrics,
  type DailyRollupRecord,
  type FxDayRateMap,
  type ReportInterval,
  type ReportSeriesPoint,
  type ReportSummaryTotals,
  type RevenueMetric,
  type UnmappedCurrencyDay,
} from "@datafest/core";
import { createHash } from "node:crypto";
import { SqlQueryBuilder } from "./dialect";
import type { SqlEngineFlavor } from "./schema";

export function asNum(value: unknown, fallback = 0): number {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

export function asNullableNum(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function asStr(value: unknown, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  return String(value);
}

export function asNullableStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

export function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true" || value === "t";
}

export function asNullableBool(value: unknown): boolean | null {
  if (value === null || value === undefined) return null;
  return asBool(value);
}

export function asJsonStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

export function asBytes(value: unknown): Uint8Array | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return null;
}

export function parseJsonRecord(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

export function parseStringRecord(raw: unknown): Record<string, string> {
  const obj = parseJsonRecord(raw);
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "string") out[key] = val;
    else if (typeof val === "number" || typeof val === "boolean") out[key] = String(val);
  }
  return out;
}

export function parseStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === "string");
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function visitorAudienceDigestHex(websiteId: string, visitorId: string): string {
  return sha256Hex(`df:${websiteId}:${visitorId.toLowerCase()}`);
}

export function decodeDigestBlob(bytes: Uint8Array | null | undefined): string[] {
  if (!bytes || bytes.byteLength < 32) return [];
  const hashes: string[] = [];
  for (let offset = 0; offset + 32 <= bytes.byteLength; offset += 32) {
    hashes.push(Buffer.from(bytes.subarray(offset, offset + 32)).toString("hex"));
  }
  return hashes;
}

export function chunkArray<T>(items: readonly T[], size = 400): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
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

export function parseRollupMetrics(raw: string | null | undefined): DailyRollupMetrics {
  const base = emptyRollupMetrics();
  if (!raw) return base;
  const obj = parseJsonRecord(raw);
  return {
    visitors: asNum(obj.visitors, 0),
    newVisitors: asNum(obj.newVisitors, 0),
    returningVisitors: asNum(obj.returningVisitors, 0),
    ...(obj.customers !== undefined ? { customers: asNum(obj.customers, 0) } : {}),
    sessions: asNum(obj.sessions, 0),
    pageviews: asNum(obj.pageviews, 0),
    ...(obj.events !== undefined ? { events: asNum(obj.events, 0) } : {}),
    bounces: asNum(obj.bounces, 0),
    durationMsSum: asNum(obj.durationMsSum, 0),
    payments: asNum(obj.payments, 0),
    renewalPayments: asNum(obj.renewalPayments, 0),
    grossMinor: asNum(obj.grossMinor, 0),
    refundsMinor: asNum(obj.refundsMinor, 0),
    renewalMinor: asNum(obj.renewalMinor, 0),
    renewalRefundsMinor: asNum(obj.renewalRefundsMinor, 0),
    adSpendMinor: asNum(obj.adSpendMinor, 0),
    clicks: asNum(obj.clicks, 0),
    impressions: asNum(obj.impressions, 0),
    crawlerCount: asNum(obj.crawlerCount, 0),
  };
}

export function nextUtcDayResetMs(nowMs: number): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

export function nextUtcMonthResetMs(nowMs: number): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0);
}

export function jsonTextExpr(
  flavor: SqlEngineFlavor,
  column: string,
  key: string,
  qb: SqlQueryBuilder,
): string {
  if (!SAFE_ATTRIBUTE_KEY_RE.test(key)) {
    throw new Error(`Invalid JSON attribute key: ${key}`);
  }
  if (flavor === "postgres") {
    return `(${column}::jsonb ->> ${qb.pushParam(key)})`;
  }
  return `CAST(json_extract(${column}, ${qb.pushParam(`$."${key}"`)}) AS TEXT)`;
}

export function substrMatchExpr(
  flavor: SqlEngineFlavor,
  expr: string,
  needle: string,
  qb: SqlQueryBuilder,
  negate = false,
): string {
  const fn = flavor === "postgres" ? "STRPOS" : "INSTR";
  if (negate) {
    return `(${expr} IS NULL OR ${fn}(${expr}, ${qb.pushParam(needle)}) = 0)`;
  }
  return `(${expr} IS NOT NULL AND ${fn}(${expr}, ${qb.pushParam(needle)}) > 0)`;
}

export function buildAsOfFoldedEventsCte(
  flavor: SqlEngineFlavor,
  qb: SqlQueryBuilder,
  opts: {
    websiteId: string;
    asOf: number;
    startAt?: number | null;
    endAtExclusive?: number | null;
    visitorIds?: readonly string[];
    includeCandidateIdentityEvents?: boolean;
  },
): string {
  const isPg = flavor === "postgres";
  const candidateParts: string[] = [];

  if (opts.visitorIds && opts.visitorIds.length > 0) {
    const p1 = qb.pushParam(opts.websiteId);
    const v1 = qb.pushParams(opts.visitorIds);
    const pAsOf1 = qb.pushParam(opts.asOf);
    const pAsOf2 = qb.pushParam(opts.asOf);
    const p2 = qb.pushParam(opts.websiteId);
    const v2 = qb.pushParams(opts.visitorIds);
    const pAsOf3 = qb.pushParam(opts.asOf);
    candidateParts.push(
      `SELECT event_key FROM events WHERE website_id = ${p1} AND visitor_id IN (${v1}) AND received_at <= ${pAsOf1} AND (deleted_at IS NULL OR deleted_at > ${pAsOf2})`,
      `UNION`,
      `SELECT event_key FROM event_contexts WHERE website_id = ${p2} AND visitor_id IN (${v2}) AND context_received_at <= ${pAsOf3}`,
    );
  } else {
    const pSite = qb.pushParam(opts.websiteId);
    const pAsOf1 = qb.pushParam(opts.asOf);
    const pAsOf2 = qb.pushParam(opts.asOf);
    let boundsSql = "";
    if (opts.startAt !== undefined && opts.startAt !== null && opts.endAtExclusive !== undefined && opts.endAtExclusive !== null) {
      if (opts.includeCandidateIdentityEvents) {
        boundsSql = ` AND (kind = 'identify' OR (occurred_at >= ${qb.pushParam(opts.startAt)} AND occurred_at < ${qb.pushParam(opts.endAtExclusive)}))`;
      } else {
        boundsSql = ` AND occurred_at >= ${qb.pushParam(opts.startAt)} AND occurred_at < ${qb.pushParam(opts.endAtExclusive)}`;
      }
    } else {
      if (opts.startAt !== undefined && opts.startAt !== null) {
        boundsSql += ` AND occurred_at >= ${qb.pushParam(opts.startAt)}`;
      }
      if (opts.endAtExclusive !== undefined && opts.endAtExclusive !== null) {
        boundsSql += ` AND occurred_at < ${qb.pushParam(opts.endAtExclusive)}`;
      }
    }
    candidateParts.push(
      `SELECT event_key FROM events WHERE website_id = ${pSite} AND received_at <= ${pAsOf1} AND (deleted_at IS NULL OR deleted_at > ${pAsOf2})${boundsSql}`,
    );
  }

  const pCtxSite = qb.pushParam(opts.websiteId);
  const pCtxAsOf = qb.pushParam(opts.asOf);
  const pEvtSite = qb.pushParam(opts.websiteId);
  const pEvtAsOf1 = qb.pushParam(opts.asOf);
  const pEvtAsOf2 = qb.pushParam(opts.asOf);

  const trueLit = isPg ? "TRUE" : "1";
  const falseLit = isPg ? "FALSE" : "0";

  return `WITH candidate_keys AS (
    ${candidateParts.join(" ")}
  ),
  ctx_filtered AS (
    SELECT
      ec.event_key,
      ec.visitor_id,
      ec.session_id,
      ec.requested_session_id,
      ec.visit_ordinal,
      ec.entry_path,
      ec.external_user_id,
      ec.hostname,
      ec.path,
      ec.referrer,
      ec.channel,
      CAST(ec.attribution_json AS TEXT) AS attribution_json,
      CAST(ec.dimensions_json AS TEXT) AS dimensions_json,
      ec.entry_context,
      CASE WHEN ec.conversion_eligible IS NULL THEN NULL WHEN ec.conversion_eligible THEN 1 ELSE 0 END AS conversion_eligible_int,
      ec.context_received_at,
      ec.sequence
    FROM event_contexts ec
    INNER JOIN candidate_keys ck ON ck.event_key = ec.event_key
    WHERE ec.website_id = ${pCtxSite} AND ec.context_received_at <= ${pCtxAsOf}
  ),
  ctx_ranked AS (
    SELECT
      *,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN visitor_id IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_visitor_id,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN session_id IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_session_id,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN requested_session_id IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_requested_session_id,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN visit_ordinal IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_visit_ordinal,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN entry_path IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_entry_path,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN external_user_id IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_external_user_id,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN hostname IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_hostname,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN path IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_path,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN referrer IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_referrer,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN channel IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_channel,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN attribution_json IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_attribution_json,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN dimensions_json IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_dimensions_json,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN entry_context IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_entry_context,
      ROW_NUMBER() OVER (PARTITION BY event_key ORDER BY CASE WHEN conversion_eligible_int IS NOT NULL THEN 0 ELSE 1 END, context_received_at DESC, sequence DESC) AS rn_conversion_eligible
    FROM ctx_filtered
  ),
  folded_ctx AS (
    SELECT
      event_key,
      MAX(CASE WHEN rn_visitor_id = 1 THEN visitor_id END) AS visitor_id,
      MAX(CASE WHEN rn_session_id = 1 THEN session_id END) AS session_id,
      MAX(CASE WHEN rn_requested_session_id = 1 THEN requested_session_id END) AS requested_session_id,
      MAX(CASE WHEN rn_visit_ordinal = 1 THEN visit_ordinal END) AS visit_ordinal,
      MAX(CASE WHEN rn_entry_path = 1 THEN entry_path END) AS entry_path,
      MAX(CASE WHEN rn_external_user_id = 1 THEN external_user_id END) AS external_user_id,
      MAX(CASE WHEN rn_hostname = 1 THEN hostname END) AS hostname,
      MAX(CASE WHEN rn_path = 1 THEN path END) AS path,
      MAX(CASE WHEN rn_referrer = 1 THEN referrer END) AS referrer,
      MAX(CASE WHEN rn_channel = 1 THEN channel END) AS channel,
      MAX(CASE WHEN rn_attribution_json = 1 THEN attribution_json END) AS attribution_json,
      MAX(CASE WHEN rn_dimensions_json = 1 THEN dimensions_json END) AS dimensions_json,
      MAX(CASE WHEN rn_entry_context = 1 THEN entry_context END) AS entry_context,
      MAX(CASE WHEN rn_conversion_eligible = 1 THEN conversion_eligible_int END) AS conversion_eligible_int,
      MAX(CASE WHEN rn_conversion_eligible = 1 AND conversion_eligible_int = 1 THEN context_received_at END) AS eligibility_received_at,
      MAX(context_received_at) AS context_received_at
    FROM ctx_ranked
    GROUP BY event_key
  ),
  folded_events AS (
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
      CAST(e.metadata_json AS TEXT) AS metadata_json,
      fc.dimensions_json,
      fc.entry_context,
      fc.context_received_at,
      fc.eligibility_received_at,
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
      CASE WHEN fc.conversion_eligible_int = 1 THEN ${trueLit} ELSE ${falseLit} END AS conversion_eligible,
      e.incomplete_reason,
      e.deleted_at,
      e.import_run_id
    FROM events e
    INNER JOIN folded_ctx fc ON fc.event_key = e.event_key
    WHERE e.website_id = ${pEvtSite}
      AND e.received_at <= ${pEvtAsOf1}
      AND (e.deleted_at IS NULL OR e.deleted_at > ${pEvtAsOf2})
  )`;
}

export function normalizeFilterKey(rawKey: string): string {
  const key = rawKey.trim();
  if (key.startsWith("filter_")) return key.slice(7);
  return key;
}

function resolveColumnExpr(
  flavor: SqlEngineFlavor,
  alias: string,
  key: string,
  qb: SqlQueryBuilder,
): { kind: "column" | "numeric" | "json"; expr: string } | null {
  switch (key) {
    case "visitorId":
    case "visitor_id":
      return { kind: "column", expr: `${alias}.visitor_id` };
    case "hostname":
      return { kind: "column", expr: `${alias}.hostname` };
    case "referrer":
      return { kind: "column", expr: `${alias}.referrer` };
    case "channel":
      return { kind: "column", expr: `${alias}.channel` };
    case "entry_page":
    case "entryPage":
      return { kind: "column", expr: `${alias}.entry_path` };
    case "visit_count":
    case "visitCount":
      return { kind: "numeric", expr: `${alias}.visit_ordinal` };
    case "country":
    case "region":
    case "city":
    case "browser":
    case "device":
    case "os":
      return { kind: "json", expr: jsonTextExpr(flavor, `${alias}.dimensions_json`, key, qb) };
    case "campaign":
      return {
        kind: "json",
        expr: jsonTextExpr(flavor, `${alias}.attribution_json`, "utm_campaign", qb),
      };
    case "utm_source":
    case "utm_medium":
    case "utm_campaign":
    case "utm_content":
    case "utm_term":
    case "via":
    case "ref":
    case "source":
      return { kind: "json", expr: jsonTextExpr(flavor, `${alias}.attribution_json`, key, qb) };
    default:
      return null;
  }
}

function createNumericGuardAndCastSql(
  flavor: SqlEngineFlavor,
  makeExpr: () => string,
  jsonColAndKey?: { column: string; propKey: string; qb: SqlQueryBuilder },
): { buildValidSql: () => string; buildCastSql: () => string } {
  if (flavor === "postgres") {
    return {
      buildValidSql: () => {
        const e1 = makeExpr();
        const e2 = makeExpr();
        return `(${e1} IS NOT NULL AND BTRIM(${e2}) ~ '^-?(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)$')`;
      },
      buildCastSql: () => `CAST(BTRIM(${makeExpr()}) AS DOUBLE PRECISION)`,
    };
  }
  const makeUnsigned = (): string => {
    const t1 = `TRIM(${makeExpr()})`;
    const t2 = `TRIM(${makeExpr()})`;
    const t3 = `TRIM(${makeExpr()})`;
    return `(CASE WHEN SUBSTR(${t1}, 1, 1) = '-' THEN SUBSTR(${t2}, 2) ELSE ${t3} END)`;
  };
  return {
    buildValidSql: () => {
      const eNull = makeExpr();
      const jsonTypeGuard = jsonColAndKey
        ? `json_type(${jsonColAndKey.column}, ${jsonColAndKey.qb.pushParam(`$."${jsonColAndKey.propKey}"`)}) IN ('integer', 'real', 'text') AND `
        : "";
      const eTypeNum = makeExpr();
      const eTypeTxt = makeExpr();
      const uLen = makeUnsigned();
      const uDigits = makeUnsigned();
      const uDot = makeUnsigned();
      const uBefore = makeUnsigned();
      const uBeforeDot = makeUnsigned();
      const uAfterLen = makeUnsigned();
      const uAfterLenDot = makeUnsigned();
      const uAfter = makeUnsigned();
      const uAfterDot = makeUnsigned();
      const validTextNumeric =
        `((LENGTH(${uLen}) > 0 AND ${uDigits} NOT GLOB '*[^0-9]*') OR ` +
        `(INSTR(${uDot}, '.') > 0 AND ` +
        `SUBSTR(${uBefore}, 1, INSTR(${uBeforeDot}, '.') - 1) NOT GLOB '*[^0-9]*' AND ` +
        `LENGTH(SUBSTR(${uAfterLen}, INSTR(${uAfterLenDot}, '.') + 1)) > 0 AND ` +
        `SUBSTR(${uAfter}, INSTR(${uAfterDot}, '.') + 1) NOT GLOB '*[^0-9]*'))`;
      return (
        `(${eNull} IS NOT NULL AND ${jsonTypeGuard}` +
        `(typeof(${eTypeNum}) IN ('integer', 'real') OR (typeof(${eTypeTxt}) = 'text' AND ${validTextNumeric})))`
      );
    },
    buildCastSql: () => `CAST(TRIM(${makeExpr()}) AS REAL)`,
  };
}

export function elapsedSecondsToMsSqlExpr(
  flavor: SqlEngineFlavor,
  alias: string,
  qb: SqlQueryBuilder,
): string {
  const { buildValidSql, buildCastSql } = createNumericGuardAndCastSql(
    flavor,
    () => jsonTextExpr(flavor, `${alias}.metadata_json`, "elapsed_seconds", qb),
    { column: `${alias}.metadata_json`, propKey: "elapsed_seconds", qb },
  );
  const valid = buildValidSql();
  const castCmp = buildCastSql();
  const castMul = buildCastSql();
  const intType = flavor === "postgres" ? "BIGINT" : "INTEGER";
  return `(CASE WHEN ${valid} AND ${castCmp} > 0 THEN CAST(ROUND(${castMul} * 1000.0) AS ${intType}) ELSE 0 END)`;
}

export function buildSingleFilterCondition(
  flavor: SqlEngineFlavor,
  alias: string,
  filter: AnalyticsFilter,
  qb: SqlQueryBuilder,
  overridePositiveOperator = false,
): string {
  const key = normalizeFilterKey(filter.key);
  const values = filter.values && filter.values.length > 0 ? filter.values : [filter.value];
  const op = overridePositiveOperator
    ? filter.operator === "is_not"
      ? "is"
      : filter.operator === "does_not_contain"
        ? "contains"
        : filter.operator
    : filter.operator;

  if (key === "goal" || key === "completedGoal") {
    const isPg = flavor === "postgres";
    const trueLit = isPg ? "TRUE" : "1";
    const parts = values.map((val) => {
      if (val === "@payment" || val === "payment") {
        return `(${alias}.kind = 'capture' AND ${alias}.conversion_eligible = ${trueLit})`;
      }
      if (op === "contains" || op === "does_not_contain") {
        return `(${alias}.kind = 'goal' AND ${substrMatchExpr(flavor, `${alias}.name`, val, qb, false)})`;
      }
      return `(${alias}.kind = 'goal' AND ${alias}.name = ${qb.pushParam(val)})`;
    });
    const positive = `(${parts.join(" OR ")})`;
    if (op === "is_not" || op === "does_not_contain") {
      return `NOT ${positive}`;
    }
    return positive;
  }

  if (key === "page" || key === "visitedPage") {
    if (op === "is") {
      return `(${alias}.kind = 'pageview' AND ${alias}.path IN (${qb.pushParams(values)}))`;
    }
    if (op === "is_not") {
      return `(${alias}.path IS NULL OR ${alias}.path NOT IN (${qb.pushParams(values)}))`;
    }
    if (op === "contains") {
      const orParts = values.map((v) => substrMatchExpr(flavor, `${alias}.path`, v, qb, false));
      return `(${alias}.kind = 'pageview' AND (${orParts.join(" OR ")}))`;
    }
    if (op === "does_not_contain") {
      const andParts = values.map((v) => substrMatchExpr(flavor, `${alias}.path`, v, qb, true));
      return `(${andParts.join(" AND ")})`;
    }
  }

  if (key === "exitLink" || key === "exit_link" || key === "outbound") {
    const proto = jsonTextExpr(flavor, `${alias}.metadata_json`, "protocol", qb);
    const dest = jsonTextExpr(flavor, `${alias}.metadata_json`, "destination", qb);
    const fullUrl = `(${proto} || '://' || ${dest})`;
    if (op === "is") {
      return `(${alias}.kind = 'outbound' AND (${fullUrl} IN (${qb.pushParams(values)}) OR ${dest} IN (${qb.pushParams(values)})))`;
    }
    if (op === "is_not") {
      return `(${alias}.kind != 'outbound' OR (${fullUrl} NOT IN (${qb.pushParams(values)}) AND ${dest} NOT IN (${qb.pushParams(values)})))`;
    }
    if (op === "contains") {
      const orParts = values.map((v) => substrMatchExpr(flavor, fullUrl, v, qb, false));
      return `(${alias}.kind = 'outbound' AND (${orParts.join(" OR ")}))`;
    }
    if (op === "does_not_contain") {
      const andParts = values.map((v) => substrMatchExpr(flavor, fullUrl, v, qb, true));
      return `(${alias}.kind != 'outbound' OR (${andParts.join(" AND ")}))`;
    }
  }

  const buildTargetExpr = (): string => {
    if (key.startsWith("metadata.")) {
      const propKey = key.slice("metadata.".length);
      return jsonTextExpr(flavor, `${alias}.metadata_json`, propKey, qb);
    }
    const resolved = resolveColumnExpr(flavor, alias, key, qb);
    if (!resolved) {
      return "1 = 0";
    }
    return resolved.expr;
  };

  let isNumeric = false;
  let jsonPropKey: string | null = null;
  if (key.startsWith("metadata.")) {
    jsonPropKey = key.slice("metadata.".length);
  } else {
    const checkQb = new SqlQueryBuilder();
    const resolved = resolveColumnExpr(flavor, alias, key, checkQb);
    if (!resolved) {
      return "1 = 0";
    }
    isNumeric = resolved.kind === "numeric";
  }

  if (op === "gte" || op === "lte") {
    const rawNum = values[0]?.trim() ?? "";
    const numVal = Number(rawNum);
    if (rawNum.length === 0 || !Number.isFinite(numVal)) return "1 = 0";
    const cmpOp = op === "gte" ? ">=" : "<=";
    if (isNumeric) {
      const eNull = buildTargetExpr();
      const eVal = buildTargetExpr();
      return `(${eNull} IS NOT NULL AND ${eVal} ${cmpOp} ${qb.pushParam(Math.trunc(numVal))})`;
    }
    const { buildValidSql, buildCastSql } = createNumericGuardAndCastSql(
      flavor,
      buildTargetExpr,
      jsonPropKey
        ? { column: `${alias}.metadata_json`, propKey: jsonPropKey, qb }
        : undefined,
    );
    const valid = buildValidSql();
    const cast = buildCastSql();
    return `(${valid} AND ${cast} ${cmpOp} ${qb.pushParam(numVal)})`;
  }

  const expr = buildTargetExpr();

  if (isNumeric) {
    const nums = values.map((v) => Number(v)).filter((n) => Number.isFinite(n));
    if (nums.length === 0) return "1 = 0";
    if (op === "is") return `(${expr} IN (${qb.pushParams(nums)}))`;
    if (op === "is_not") return `(${expr} IS NULL OR ${expr} NOT IN (${qb.pushParams(nums)}))`;
    if (op === "contains") {
      const castExpr = `CAST(${expr} AS TEXT)`;
      const orParts = values.map((v) => substrMatchExpr(flavor, castExpr, v, qb, false));
      return `(${orParts.join(" OR ")})`;
    }
    const castExpr = `CAST(${expr} AS TEXT)`;
    const andParts = values.map((v) => substrMatchExpr(flavor, castExpr, v, qb, true));
    return `(${andParts.join(" AND ")})`;
  }

  if (op === "is") {
    return `(${expr} IN (${qb.pushParams(values)}))`;
  }
  if (op === "is_not") {
    return `(${expr} IS NULL OR ${expr} NOT IN (${qb.pushParams(values)}))`;
  }
  if (op === "contains") {
    const orParts = values.map((v) => substrMatchExpr(flavor, expr, v, qb, false));
    return `(${orParts.join(" OR ")})`;
  }
  const andParts = values.map((v) => substrMatchExpr(flavor, expr, v, qb, true));
  return `(${andParts.join(" AND ")})`;
}

export function buildGoalFilterCondition(
  flavor: SqlEngineFlavor,
  alias: string,
  positiveGoals: readonly AnalyticsFilter[],
  allMetadata: readonly AnalyticsFilter[],
  qb: SqlQueryBuilder,
): string | null {
  if (positiveGoals.length === 0) return null;
  const goalParts = positiveGoals.map((gf) => buildSingleFilterCondition(flavor, alias, gf, qb));
  const parts: string[] = [
    goalParts.length === 1 ? goalParts[0]! : `(${goalParts.join(" OR ")})`,
  ];
  for (const mf of allMetadata) {
    parts.push(buildSingleFilterCondition(flavor, alias, mf, qb));
  }
  return parts.join(" AND ");
}

export function buildCohortEventsCte(
  flavor: SqlEngineFlavor,
  sourceTable: string,
  qb: SqlQueryBuilder,
  opts: {
    websiteId?: string;
    startAt?: number | null;
    endAtExclusive?: number | null;
    includeDeletedFilter: boolean;
    filters?: AnalyticsFilter[];
    extraVisitorCondition?: string;
    includeIdentifyEvents?: boolean;
  },
): {
  baseWhereSql: string;
  cohortCteSql: string;
  positiveGoals: AnalyticsFilter[];
  allMetadata: AnalyticsFilter[];
} {
  const filters = opts.filters ?? [];
  const positiveGoals: AnalyticsFilter[] = [];
  const negativeGoals: AnalyticsFilter[] = [];
  const positiveMetadata: AnalyticsFilter[] = [];
  const negativeMetadata: AnalyticsFilter[] = [];
  const positivePages: AnalyticsFilter[] = [];
  const negativePages: AnalyticsFilter[] = [];
  const positiveDimensions: AnalyticsFilter[] = [];
  const negativeDimensions: AnalyticsFilter[] = [];

  for (const f of filters) {
    const key = normalizeFilterKey(f.key);
    if (key === "goal" || key === "completedGoal") {
      if (f.operator === "is_not" || f.operator === "does_not_contain") negativeGoals.push(f);
      else positiveGoals.push(f);
    } else if (key.startsWith("metadata.")) {
      if (f.operator === "is_not" || f.operator === "does_not_contain") negativeMetadata.push(f);
      else positiveMetadata.push(f);
    } else if (key === "page" || key === "visitedPage") {
      if (f.operator === "is_not" || f.operator === "does_not_contain") negativePages.push(f);
      else positivePages.push(f);
    } else if (f.operator === "is_not" || f.operator === "does_not_contain") {
      negativeDimensions.push(f);
    } else {
      positiveDimensions.push(f);
    }
  }

  const baseConds: string[] = [];
  if (opts.websiteId) {
    baseConds.push(`e.website_id = ${qb.pushParam(opts.websiteId)}`);
  }
  if (opts.includeDeletedFilter) {
    baseConds.push(`e.deleted_at IS NULL`);
  }
  if (opts.includeIdentifyEvents) {
    baseConds.push(`e.kind != 'crawler'`);
  } else {
    baseConds.push(`e.kind NOT IN ('crawler', 'identify')`);
  }
  if (opts.startAt !== undefined && opts.startAt !== null) {
    baseConds.push(`e.occurred_at >= ${qb.pushParam(opts.startAt)}`);
  }
  if (opts.endAtExclusive !== undefined && opts.endAtExclusive !== null) {
    baseConds.push(`e.occurred_at < ${qb.pushParam(opts.endAtExclusive)}`);
  }

  const baseWhereSql = baseConds.length > 0 ? baseConds.join(" AND ") : "1 = 1";
  const allMetadata = [...positiveMetadata, ...negativeMetadata];

  const cohortConds: string[] = [`v.visitor_id IS NOT NULL`];

  if (positiveDimensions.length > 0) {
    cohortConds.push(
      `EXISTS (SELECT 1 FROM base_events de WHERE de.visitor_id = v.visitor_id AND ${positiveDimensions.map((f) => buildSingleFilterCondition(flavor, "de", f, qb)).join(" AND ")})`,
    );
  }
  for (const ndf of negativeDimensions) {
    cohortConds.push(
      `NOT EXISTS (SELECT 1 FROM base_events nde WHERE nde.visitor_id = v.visitor_id AND ${buildSingleFilterCondition(flavor, "nde", ndf, qb, true)})`,
    );
  }

  for (const pf of positivePages) {
    cohortConds.push(
      `EXISTS (SELECT 1 FROM base_events pe WHERE pe.visitor_id = v.visitor_id AND ${buildSingleFilterCondition(flavor, "pe", pf, qb)})`,
    );
  }
  for (const npf of negativePages) {
    cohortConds.push(
      `NOT EXISTS (SELECT 1 FROM base_events npe WHERE npe.visitor_id = v.visitor_id AND ${buildSingleFilterCondition(flavor, "npe", npf, qb, true)})`,
    );
  }

  if (positiveGoals.length > 0) {
    for (const gf of positiveGoals) {
      const sameRowParts = [buildSingleFilterCondition(flavor, "ge", gf, qb)];
      for (const mf of allMetadata) {
        sameRowParts.push(buildSingleFilterCondition(flavor, "ge", mf, qb));
      }
      cohortConds.push(
        `EXISTS (SELECT 1 FROM base_events ge WHERE ge.visitor_id = v.visitor_id AND ${sameRowParts.join(" AND ")})`,
      );
    }
  } else if (allMetadata.length > 0) {
    const metaParts = allMetadata.map((mf) => buildSingleFilterCondition(flavor, "me", mf, qb));
    cohortConds.push(
      `EXISTS (SELECT 1 FROM base_events me WHERE me.visitor_id = v.visitor_id AND ${metaParts.join(" AND ")})`,
    );
  }

  for (const ngf of negativeGoals) {
    cohortConds.push(
      `NOT EXISTS (SELECT 1 FROM base_events nge WHERE nge.visitor_id = v.visitor_id AND ${buildSingleFilterCondition(flavor, "nge", ngf, qb, true)})`,
    );
  }

  if (opts.extraVisitorCondition) {
    cohortConds.push(opts.extraVisitorCondition);
  }

  const dimConds = [
    ...positiveDimensions.map((f) => buildSingleFilterCondition(flavor, "be2", f, qb)),
    ...negativeDimensions.map((f) => buildSingleFilterCondition(flavor, "be2", f, qb)),
  ];
  const cohortDimFilterSql = dimConds.length > 0 ? `WHERE ${dimConds.join(" AND ")}` : "";

  const cohortCteSql = `
  base_events AS (
    SELECT e.* FROM ${sourceTable} e WHERE ${baseWhereSql}
  ),
  cohort_visitors AS (
    SELECT DISTINCT v.visitor_id
    FROM base_events v
    WHERE ${cohortConds.join(" AND ")}
  ),
  cohort_events AS (
    SELECT be2.*
    FROM base_events be2
    INNER JOIN cohort_visitors cv ON cv.visitor_id = be2.visitor_id
    ${cohortDimFilterSql}
  )`;

  return {
    baseWhereSql,
    cohortCteSql,
    positiveGoals,
    allMetadata,
  };
}

export type RawMoneyRow = {
  slot_index: number;
  date_key: string;
  kind: string;
  is_renewal: unknown;
  source_currency: string | null;
  site_currency: string | null;
  amount_minor: unknown;
  site_amount_minor: unknown;
};

export function normalizeMoneyRows(
  rows: readonly RawMoneyRow[],
  targetCurrency: string,
  fxRatesByCurrencyDay?: FxDayRateMap,
): {
  bucketsBySlot: Map<
    number,
    {
      payments: number;
      renewalPayments: number;
      grossMinor: number;
      refundsMinor: number;
      renewalMinor: number;
      renewalRefundsMinor: number;
    }
  >;
  currencyBuckets: CurrencyDayBucket[];
  unmappedCurrencyDays: UnmappedCurrencyDay[];
} {
  const bucketsBySlot = new Map<
    number,
    {
      payments: number;
      renewalPayments: number;
      grossMinor: number;
      refundsMinor: number;
      renewalMinor: number;
      renewalRefundsMinor: number;
    }
  >();
  const currencyMap = new Map<string, CurrencyDayBucket>();
  const unmappedSet = new Map<string, UnmappedCurrencyDay>();

  for (const row of rows) {
    const slotIndex = asNum(row.slot_index, 0);
    let slotTotals = bucketsBySlot.get(slotIndex);
    if (!slotTotals) {
      slotTotals = {
        payments: 0,
        renewalPayments: 0,
        grossMinor: 0,
        refundsMinor: 0,
        renewalMinor: 0,
        renewalRefundsMinor: 0,
      };
      bucketsBySlot.set(slotIndex, slotTotals);
    }

    const isRenewal = asBool(row.is_renewal);
    const kind = asStr(row.kind);
    const dateKey = asStr(row.date_key);
    const srcCurrency = row.source_currency ?? row.site_currency ?? targetCurrency;
    const rawAmount = asNum(row.amount_minor, asNum(row.site_amount_minor, 0));

    let normalizedMinor = 0;
    if (row.site_currency === targetCurrency && row.site_amount_minor !== null && row.site_amount_minor !== undefined) {
      normalizedMinor = asNum(row.site_amount_minor, 0);
    } else if (srcCurrency === targetCurrency) {
      normalizedMinor = rawAmount;
    } else {
      const rateKey = `${srcCurrency}:${dateKey}`;
      const rateMicros = fxRatesByCurrencyDay?.[rateKey];
      if (rateMicros !== undefined && Number.isFinite(rateMicros) && rateMicros > 0) {
        normalizedMinor = convertMinorWithRate(rawAmount, srcCurrency, targetCurrency, rateMicros);
      } else {
        unmappedSet.set(rateKey, { currency: srcCurrency, dateKey });
        const bKey = rateKey;
        let cBucket = currencyMap.get(bKey);
        if (!cBucket) {
          cBucket = {
            bucketKey: bKey,
            dateKey,
            currency: srcCurrency,
            grossMinor: 0,
            refundsMinor: 0,
            renewalMinor: 0,
            renewalRefundsMinor: 0,
          };
          currencyMap.set(bKey, cBucket);
        }
        if (kind === "capture") {
          cBucket.grossMinor += rawAmount;
          if (isRenewal) cBucket.renewalMinor += rawAmount;
        } else if (kind === "refund") {
          cBucket.refundsMinor += rawAmount;
          if (isRenewal) cBucket.renewalRefundsMinor += rawAmount;
        }
        normalizedMinor = 0;
      }
    }

    if (kind === "capture") {
      slotTotals.payments += 1;
      slotTotals.grossMinor += normalizedMinor;
      if (isRenewal) {
        slotTotals.renewalPayments += 1;
        slotTotals.renewalMinor += normalizedMinor;
      }
    } else if (kind === "refund") {
      slotTotals.refundsMinor += normalizedMinor;
      if (isRenewal) {
        slotTotals.renewalRefundsMinor += normalizedMinor;
      }
    }
  }

  return {
    bucketsBySlot,
    currencyBuckets: [...currencyMap.values()],
    unmappedCurrencyDays: [...unmappedSet.values()],
  };
}

export function buildSummaryTotals(opts: {
  visitors: number;
  newVisitors: number;
  returningVisitors: number;
  unknownVisitors: number;
  customers: number;
  sessions: number;
  pageviews: number;
  bounces: number;
  durationMsSum: number;
  payments: number;
  renewalPayments: number;
  grossMinor: number;
  refundsMinor: number;
  renewalMinor: number;
  renewalRefundsMinor: number;
  currency: string;
  includeRenewalRevenue?: boolean;
  revenueMetric?: RevenueMetric;
  goalVisitors?: number;
  goalCompletions?: number;
}): ReportSummaryTotals {
  const netFlowMinor = opts.grossMinor - opts.refundsMinor;
  const includeRenewals = opts.includeRenewalRevenue !== false;
  const metric = opts.revenueMetric ?? "net";
  const effectiveGross = includeRenewals ? opts.grossMinor : opts.grossMinor - opts.renewalMinor;
  const effectiveRefunds = includeRenewals
    ? opts.refundsMinor
    : opts.refundsMinor - opts.renewalRefundsMinor;
  const headlineRevenueMinor = metric === "gross" ? effectiveGross : effectiveGross - effectiveRefunds;

  return {
    visitors: opts.visitors,
    newVisitors: opts.newVisitors,
    returningVisitors: opts.returningVisitors,
    unknownVisitors: opts.unknownVisitors,
    customers: opts.customers,
    sessions: opts.sessions,
    pageviews: opts.pageviews,
    bounces: opts.bounces,
    bounceRatePercent:
      opts.sessions > 0 ? Number(((opts.bounces / opts.sessions) * 100).toFixed(2)) : null,
    durationMsSum: opts.durationMsSum,
    avgSessionDurationMs:
      opts.sessions > 0 ? Math.round(opts.durationMsSum / opts.sessions) : null,
    payments: opts.payments,
    renewalPayments: opts.renewalPayments,
    grossMinor: opts.grossMinor,
    refundsMinor: opts.refundsMinor,
    netFlowMinor,
    renewalMinor: opts.renewalMinor,
    renewalRefundsMinor: opts.renewalRefundsMinor,
    conversionRatePercent:
      opts.visitors > 0 ? Number(((opts.customers / opts.visitors) * 100).toFixed(2)) : null,
    revenuePerVisitorMinor:
      opts.visitors > 0 ? Math.round(headlineRevenueMinor / opts.visitors) : null,
    ...(opts.goalVisitors !== undefined ? { goalVisitors: opts.goalVisitors } : {}),
    ...(opts.goalCompletions !== undefined ? { goalCompletions: opts.goalCompletions } : {}),
    currency: opts.currency,
  };
}

export function buildEmptySeries(
  startAt: number,
  endAtExclusive: number,
  timezone: string,
  interval: ReportInterval,
  currency: string,
): { slots: number[]; index: (t: number) => number; points: ReportSeriesPoint[] } {
  const cal = reportCalendar({ interval, timezone }, startAt, endAtExclusive);
  const points: ReportSeriesPoint[] = cal.slots.map((slotStart, idx) => {
    const slotEnd = idx + 1 < cal.slots.length ? cal.slots[idx + 1] : endAtExclusive;
    const base = buildSummaryTotals({
      visitors: 0,
      newVisitors: 0,
      returningVisitors: 0,
      unknownVisitors: 0,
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
      currency,
    });
    return {
      ...base,
      startAt: slotStart,
      endAtExclusive: slotEnd,
      dateKey: formatDateInZone(slotStart, timezone),
    };
  });
  return { slots: cal.slots, index: cal.index, points };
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

export function deriveEventChannel(input: {
  channel?: string | null;
  attributionJson?: string | null;
  referrer?: string | null;
  hostname?: string | null;
}): string {
  if (input.channel && input.channel.trim()) return input.channel.trim();
  const attr = parseStringRecord(input.attributionJson);
  return classifyChannel({
    utm_medium: attr.utm_medium,
    utm_source: attr.utm_source,
    referrer: input.referrer,
    hostname: input.hostname,
  });
}

export function breakdownKeySql(
  flavor: SqlEngineFlavor,
  dimension: BreakdownDimension,
  alias: string,
  qb: SqlQueryBuilder,
): { valueExpr: string; extraWhere?: string } | null {
  switch (dimension) {
    case "channel":
      return { valueExpr: `COALESCE(NULLIF(${alias}.channel, ''), 'Direct')` };
    case "referrer":
      return { valueExpr: `COALESCE(NULLIF(${alias}.referrer, ''), 'Direct')` };
    case "hostname":
      return { valueExpr: `${alias}.hostname`, extraWhere: `${alias}.hostname IS NOT NULL` };
    case "page":
      return {
        valueExpr: `COALESCE(${alias}.path, '/')`,
        extraWhere: `${alias}.kind = 'pageview'`,
      };
    case "entryPage":
      return {
        valueExpr: `${alias}.entry_path`,
        extraWhere: `${alias}.entry_path IS NOT NULL`,
      };
    case "goal":
      return {
        valueExpr: `CASE WHEN ${alias}.kind = 'capture' THEN '@payment' ELSE ${alias}.name END`,
        extraWhere: `((${alias}.kind = 'goal' AND ${alias}.name IS NOT NULL) OR (${alias}.kind = 'capture' AND ${alias}.conversion_eligible = ${flavor === "postgres" ? "TRUE" : "1"}))`,
      };
    case "exitLink": {
      const proto = jsonTextExpr(flavor, `${alias}.metadata_json`, "protocol", qb);
      const dest = jsonTextExpr(flavor, `${alias}.metadata_json`, "destination", qb);
      return {
        valueExpr: `CASE WHEN ${alias}.kind = 'outbound' THEN (${proto} || '://' || ${dest}) ELSE NULL END`,
        extraWhere: `${alias}.kind = 'outbound'`,
      };
    }
    case "campaign":
      return {
        valueExpr: jsonTextExpr(flavor, `${alias}.attribution_json`, "utm_campaign", qb),
      };
    case "utm_source":
    case "utm_medium":
    case "utm_campaign":
    case "utm_content":
    case "utm_term":
    case "via":
    case "ref":
    case "source": {
      if ((ATTRIBUTION_KEYS as readonly string[]).includes(dimension)) {
        return { valueExpr: jsonTextExpr(flavor, `${alias}.attribution_json`, dimension, qb) };
      }
      return null;
    }
    case "country":
    case "region":
    case "city":
    case "browser":
    case "device":
    case "os":
      return { valueExpr: jsonTextExpr(flavor, `${alias}.dimensions_json`, dimension, qb) };
    default:
      return null;
  }
}

export function buildBreakdownItemsFromEvents(
  events: ReadonlyArray<{
    kind: string;
    name: string | null;
    visitorId: string | null;
    sessionId: string | null;
    hostname: string | null;
    path: string | null;
    entryPath: string | null;
    referrer: string | null;
    channel: string | null;
    attributionJson: string | null;
    dimensionsJson: string | null;
    metadataJson: string | null;
    conversionEligible: boolean;
    normalizedAmountMinor: number;
  }>,
  dimension: BreakdownDimension,
  sessionStatsById: ReadonlyMap<string, { bounced: boolean; durationMs: number }>,
): BreakdownItem[] {
  const groups = new Map<
    string,
    {
      visitors: Set<string>;
      sessions: Set<string>;
      pageviews: number;
      events: number;
      payments: number;
      customers: Set<string>;
      revenueMinor: number;
      hostname?: string;
    }
  >();

  for (const ev of events) {
    let key: string | null = null;
    if (dimension === "channel") {
      key = ev.channel || "Direct";
    } else if (dimension === "referrer") {
      key = ev.referrer || "Direct";
    } else if (dimension === "hostname") {
      key = ev.hostname;
    } else if (dimension === "page") {
      if (ev.kind !== "pageview") continue;
      key = ev.path ?? "/";
    } else if (dimension === "entryPage") {
      key = ev.entryPath;
    } else if (dimension === "goal") {
      if (ev.kind === "goal" && ev.name) {
        key = ev.name;
      } else if (ev.kind === "capture" && ev.conversionEligible) {
        key = "@payment";
      } else {
        continue;
      }
    } else if (dimension === "exitLink") {
      if (ev.kind !== "outbound") continue;
      const meta = parseStringRecord(ev.metadataJson);
      key = outboundUrl(meta) ?? null;
    } else if (dimension === "campaign") {
      const attr = parseStringRecord(ev.attributionJson);
      key = attr.utm_campaign ?? null;
    } else if ((ATTRIBUTION_KEYS as readonly string[]).includes(dimension)) {
      const attr = parseStringRecord(ev.attributionJson);
      key = attr[dimension] ?? null;
    } else {
      const dims = parseStringRecord(ev.dimensionsJson);
      key = dims[dimension] ?? null;
    }

    if (!key) continue;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = {
        visitors: new Set<string>(),
        sessions: new Set<string>(),
        pageviews: 0,
        events: 0,
        payments: 0,
        customers: new Set<string>(),
        revenueMinor: 0,
        ...(ev.hostname && dimension === "page" ? { hostname: ev.hostname } : {}),
      };
      groups.set(key, bucket);
    }
    if (ev.visitorId) bucket.visitors.add(ev.visitorId);
    if (ev.sessionId) bucket.sessions.add(ev.sessionId);
    if (ev.kind === "pageview") bucket.pageviews += 1;
    bucket.events += 1;
    if (ev.kind === "capture" && ev.conversionEligible) {
      bucket.payments += 1;
      bucket.revenueMinor += ev.normalizedAmountMinor;
      if (ev.visitorId) bucket.customers.add(ev.visitorId);
    } else if (ev.kind === "refund") {
      bucket.revenueMinor -= ev.normalizedAmountMinor;
    }
  }

  const items: BreakdownItem[] = [];
  for (const [value, bucket] of groups) {
    let bounces = 0;
    let durationSum = 0;
    let sessionCount = 0;
    for (const sid of bucket.sessions) {
      const st = sessionStatsById.get(sid);
      if (st) {
        sessionCount++;
        if (st.bounced) bounces++;
        durationSum += st.durationMs;
      }
    }
    const visitorsCount = bucket.visitors.size;
    const customersCount = bucket.customers.size;
    const sessionsTotal = bucket.sessions.size;
    items.push({
      value,
      visitors: visitorsCount,
      sessions: sessionsTotal,
      pageviews: bucket.pageviews,
      events: bucket.events,
      payments: bucket.payments,
      customers: customersCount,
      revenueMinor: bucket.revenueMinor,
      bounceRatePercent:
        sessionCount > 0 ? Number(((bounces / sessionCount) * 100).toFixed(2)) : null,
      avgSessionDurationMs: sessionCount > 0 ? Math.round(durationSum / sessionCount) : null,
      conversionRatePercent:
        visitorsCount > 0 ? Number(((customersCount / visitorsCount) * 100).toFixed(2)) : null,
      ...(dimension === "goal"
        ? { goalVisitors: visitorsCount, goalCompletions: bucket.events }
        : {}),
      ...(bucket.hostname ? { hostname: bucket.hostname } : {}),
    });
  }

  items.sort((a, b) => b.visitors - a.visitors || b.events - a.events || a.value.localeCompare(b.value));
  return items;
}

export function dateKeysForRange(startAt: number, endAtExclusive: number, timezone: string): string[] {
  if (startAt >= endAtExclusive) return [];
  const first = formatDateInZone(startAt, timezone);
  const last = formatDateInZone(endAtExclusive - 1, timezone);
  const keys: string[] = [];
  let cursor = Date.parse(`${first}T00:00:00Z`);
  const endCursor = Date.parse(`${last}T00:00:00Z`);
  while (cursor <= endCursor) {
    keys.push(new Date(cursor).toISOString().slice(0, 10));
    cursor += 86_400_000;
  }
  return keys;
}

export type LiveBreakdownVisitorLayer = Record<
  string,
  ReadonlyMap<string, { visitors: ReadonlySet<string>; customers: ReadonlySet<string> }>
>;

export function mergeArchiveAndLiveBreakdowns(opts: {
  requestedDims: readonly string[];
  archiveBreakdowns: readonly DailyRollupRecord[];
  liveBreakdownLayers: ReadonlyArray<Record<string, BreakdownItem[]>>;
  liveVisitorLayers?: ReadonlyArray<LiveBreakdownVisitorLayer>;
  currency: string;
  revenueMetric?: RevenueMetric;
  includeRenewalRevenue?: boolean;
  fxRatesByCurrencyDay?: FxDayRateMap;
  unmappedMap: Map<string, UnmappedCurrencyDay>;
}): Record<string, BreakdownItem[]> {
  const breakdowns: Record<string, BreakdownItem[]> = {};
  const revenueMetric = opts.revenueMetric ?? "net";
  const includeRenewals = opts.includeRenewalRevenue !== false;
  if (opts.requestedDims.length === 0) return breakdowns;

  type MergedEntry = {
    item: BreakdownItem;
    archiveVisitors: number;
    archiveCustomers: number;
    liveVisitorsSum: number;
    liveCustomersSum: number;
    liveVisitorsSet: Set<string>;
    liveCustomersSet: Set<string>;
    hasLiveVisitorSet: boolean;
    goalVisitorsSum: number;
    goalCompletionsSum: number;
    hasGoalStats: boolean;
    hasFilteredGoalStats: boolean;
    bounces: number;
    durationMsSum: number;
    sessionWeight: number;
    hasRateSample: boolean;
    archiveContributions: number;
    liveContributions: number;
    singleLiveBounceRate: number | null;
    singleLiveDurationMs: number | null;
  };

  for (const dim of opts.requestedDims) {
    const byVal = new Map<string, MergedEntry>();
    const matchingArchive = opts.archiveBreakdowns.filter((r) => r.dimensionKey === dim);

    for (const ab of matchingArchive) {
      const conv = convertRollupMetricsCurrency(ab, opts.currency, opts.fxRatesByCurrencyDay);
      if (conv.unmapped) {
        opts.unmappedMap.set(`${conv.unmapped.currency}:${conv.unmapped.dateKey}`, conv.unmapped);
      }
      const m = conv.metrics;
      const effGross = includeRenewals ? m.grossMinor : m.grossMinor - m.renewalMinor;
      const effRefunds = includeRenewals ? m.refundsMinor : m.refundsMinor - m.renewalRefundsMinor;
      const rev = revenueMetric === "gross" ? effGross : effGross - effRefunds;
      const evCount = m.events ?? (m.pageviews > 0 ? m.pageviews : m.payments);
      const cust = m.customers ?? 0;
      const existing = byVal.get(ab.dimensionValue);
      if (!existing) {
        byVal.set(ab.dimensionValue, {
          item: {
            value: ab.dimensionValue,
            visitors: m.visitors,
            sessions: m.sessions,
            pageviews: m.pageviews,
            events: evCount,
            payments: m.payments,
            customers: cust,
            revenueMinor: rev,
            bounceRatePercent: null,
            avgSessionDurationMs: null,
            conversionRatePercent: null,
          },
          archiveVisitors: m.visitors,
          archiveCustomers: cust,
          liveVisitorsSum: 0,
          liveCustomersSum: 0,
          liveVisitorsSet: new Set<string>(),
          liveCustomersSet: new Set<string>(),
          hasLiveVisitorSet: false,
          goalVisitorsSum: dim === "goal" ? m.visitors : 0,
          goalCompletionsSum: dim === "goal" ? evCount : 0,
          hasGoalStats: dim === "goal",
          hasFilteredGoalStats: false,
          bounces: m.bounces,
          durationMsSum: m.durationMsSum,
          sessionWeight: m.sessions,
          hasRateSample: m.sessions > 0,
          archiveContributions: 1,
          liveContributions: 0,
          singleLiveBounceRate: null,
          singleLiveDurationMs: null,
        });
      } else {
        existing.archiveVisitors += m.visitors;
        existing.archiveCustomers += cust;
        existing.item.sessions += m.sessions;
        existing.item.pageviews += m.pageviews;
        existing.item.events += evCount;
        existing.item.payments += m.payments;
        existing.item.revenueMinor += rev;
        if (dim === "goal") {
          existing.goalVisitorsSum += m.visitors;
          existing.goalCompletionsSum += evCount;
          existing.hasGoalStats = true;
        }
        existing.bounces += m.bounces;
        existing.durationMsSum += m.durationMsSum;
        existing.sessionWeight += m.sessions;
        if (m.sessions > 0) existing.hasRateSample = true;
        existing.archiveContributions += 1;
      }
    }

    for (let layerIdx = 0; layerIdx < opts.liveBreakdownLayers.length; layerIdx++) {
      const layer = opts.liveBreakdownLayers[layerIdx];
      const visitorLayer = opts.liveVisitorLayers?.[layerIdx]?.[dim];
      const hasLayerVisitorMap = Boolean(opts.liveVisitorLayers?.[layerIdx]);
      const items = layer[dim];
      if (!items || items.length === 0) continue;
      for (const live of items) {
        const visitorSetEntry = visitorLayer?.get(live.value);
        const existing = byVal.get(live.value);
        const liveBounces =
          live.bounceRatePercent !== null && live.sessions > 0
            ? (live.bounceRatePercent / 100) * live.sessions
            : 0;
        const liveDurationSum =
          live.avgSessionDurationMs !== null && live.sessions > 0
            ? live.avgSessionDurationMs * live.sessions
            : 0;
        const liveHasRate =
          live.sessions > 0 &&
          (live.bounceRatePercent !== null || live.avgSessionDurationMs !== null);
        const liveHasGoal =
          live.goalVisitors !== undefined || live.goalCompletions !== undefined;
        const liveFilteredGoal =
          dim === "goal" &&
          live.goalVisitors !== undefined &&
          live.goalVisitors !== live.visitors;
        if (!existing) {
          const liveVisitorsSet = new Set<string>();
          const liveCustomersSet = new Set<string>();
          if (visitorSetEntry) {
            for (const v of visitorSetEntry.visitors) liveVisitorsSet.add(v);
            for (const c of visitorSetEntry.customers) liveCustomersSet.add(c);
          }
          byVal.set(live.value, {
            item: {
              ...live,
            },
            archiveVisitors: 0,
            archiveCustomers: 0,
            liveVisitorsSum: hasLayerVisitorMap ? 0 : live.visitors,
            liveCustomersSum: hasLayerVisitorMap ? 0 : live.customers,
            liveVisitorsSet,
            liveCustomersSet,
            hasLiveVisitorSet: hasLayerVisitorMap,
            goalVisitorsSum:
              liveHasGoal ? (live.goalVisitors ?? 0) : dim === "goal" ? live.visitors : 0,
            goalCompletionsSum:
              liveHasGoal ? (live.goalCompletions ?? 0) : dim === "goal" ? live.events : 0,
            hasGoalStats: liveHasGoal || dim === "goal",
            hasFilteredGoalStats: liveFilteredGoal,
            bounces: liveBounces,
            durationMsSum: liveDurationSum,
            sessionWeight: live.sessions,
            hasRateSample: liveHasRate,
            archiveContributions: 0,
            liveContributions: 1,
            singleLiveBounceRate: live.bounceRatePercent,
            singleLiveDurationMs: live.avgSessionDurationMs,
          });
        } else {
          if (hasLayerVisitorMap) {
            existing.hasLiveVisitorSet = true;
            if (visitorSetEntry) {
              for (const v of visitorSetEntry.visitors) existing.liveVisitorsSet.add(v);
              for (const c of visitorSetEntry.customers) existing.liveCustomersSet.add(c);
            }
          } else {
            existing.liveVisitorsSum += live.visitors;
            existing.liveCustomersSum += live.customers;
          }
          existing.item.sessions += live.sessions;
          existing.item.pageviews += live.pageviews;
          existing.item.events += live.events;
          existing.item.payments += live.payments;
          existing.item.revenueMinor += live.revenueMinor;
          if (liveHasGoal || dim === "goal") {
            existing.hasGoalStats = true;
            if (liveFilteredGoal) existing.hasFilteredGoalStats = true;
            existing.goalVisitorsSum += live.goalVisitors ?? (dim === "goal" ? live.visitors : 0);
            existing.goalCompletionsSum += live.goalCompletions ?? (dim === "goal" ? live.events : 0);
          }
          if (!existing.item.hostname && live.hostname) existing.item.hostname = live.hostname;
          if (!existing.item.image && live.image) existing.item.image = live.image;
          if (!existing.item.metadata && live.metadata) existing.item.metadata = live.metadata;
          existing.bounces += liveBounces;
          existing.durationMsSum += liveDurationSum;
          existing.sessionWeight += live.sessions;
          if (liveHasRate) existing.hasRateSample = true;
          existing.liveContributions += 1;
        }
      }
    }

    breakdowns[dim] = [...byVal.values()]
      .map((entry) => {
        const { item } = entry;
        const visitors =
          entry.archiveVisitors +
          (entry.hasLiveVisitorSet ? entry.liveVisitorsSet.size : entry.liveVisitorsSum) +
          (entry.hasLiveVisitorSet ? entry.liveVisitorsSum : 0);
        const customers =
          entry.archiveCustomers +
          (entry.hasLiveVisitorSet ? entry.liveCustomersSet.size : entry.liveCustomersSum) +
          (entry.hasLiveVisitorSet ? entry.liveCustomersSum : 0);
        const preserveSingleLive =
          entry.archiveContributions === 0 && entry.liveContributions === 1;
        return {
          ...item,
          visitors,
          customers,
          bounceRatePercent: preserveSingleLive
            ? entry.singleLiveBounceRate
            : entry.sessionWeight > 0 && entry.hasRateSample
              ? Number(((entry.bounces / entry.sessionWeight) * 100).toFixed(2))
              : null,
          avgSessionDurationMs: preserveSingleLive
            ? entry.singleLiveDurationMs
            : entry.sessionWeight > 0 && entry.hasRateSample
              ? Math.round(entry.durationMsSum / entry.sessionWeight)
              : null,
          conversionRatePercent:
            visitors > 0 ? Number(((customers / visitors) * 100).toFixed(2)) : null,
          ...(entry.hasGoalStats || dim === "goal"
            ? {
                goalVisitors:
                  dim === "goal" && !entry.hasFilteredGoalStats
                    ? visitors
                    : entry.goalVisitorsSum,
                goalCompletions:
                  dim === "goal" && !entry.hasFilteredGoalStats
                    ? item.events
                    : entry.goalCompletionsSum,
              }
            : {}),
        };
      })
      .sort(
        (a, b) =>
          b.visitors - a.visitors || b.events - a.events || a.value.localeCompare(b.value),
      );
  }

  return breakdowns;
}
