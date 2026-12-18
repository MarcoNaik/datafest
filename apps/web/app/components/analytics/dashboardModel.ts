import {
  CHART_PALETTES,
  DEFAULT_CURRENCY,
  availableIntervalsForWindow,
  calendarRange,
  formatDateInZone,
  formatMajorCurrency,
  formatMinorCurrency,
  resolvePeriodWindow,
  sanitizeCsvCell,
  shiftWindow as coreShiftWindow,
  type AnalyticsInterval,
  type KpiColorScheme,
  type Metric as CoreMetric,
  type Period,
  type ReportWindowResult,
  type RoasReport,
} from "@datafest/core";

export type ExploreInterval = AnalyticsInterval;
export type Metric = CoreMetric | "online";
export type ThemeMode = "dark" | "light" | "system";

export type WindowSpec = {
  period: Period;
  from: string;
  through: string;
  startAt: string;
  endAt: string;
  timezone: string;
};

export type CompareKind =
  | "none"
  | "previous"
  | "year"
  | "custom";

export type GoalSeriesPoint = {
  at: number;
  visitors: number;
  completions: number;
};

export type NoteMarker = {
  at: number;
  label: string;
  id?: string;
  url?: string;
  commitSha?: string;
  source?: string;
};

export type ExploreRow = {
  value: string;
  visitors: number;
  sessions: number;
  pageviews: number;
  events: number;
  payments: number;
  customers: number;
  revenueMinor: number;
  bounceRatePercent: number | null;
  avgSessionDurationMs: number | null;
  conversionRatePercent: number | null;
  hostname?: string;
  image?: string;
  metadata?: Record<string, string>;
};

export const palettes = CHART_PALETTES;

export const metrics: Record<Metric, string> = {
  online: "Visitors now",
  visitors: "Visitors",
  sessions: "Sessions",
  pageviews: "Pageviews",
  bounce: "Bounce rate",
  duration: "Session duration",
  revenue: "Revenue",
  rpv: "Revenue / visitor",
  conversion: "Conversion rate",
  roas: "Meta ROAS",
  payments: "Payments",
  customers: "Customers",
  goal: "Goal",
};

export function isSafeHttpUrl(raw?: string | null): raw is string {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function goalTitle(name?: string | null): string {
  if (!name) return "Goal";
  return name === "@payment" ? "Payment" : name;
}

export function formatDate(atMs: number, timezone = "UTC"): string {
  return formatDateInZone(atMs, timezone);
}

export function dateSpan(
  from: string,
  through: string,
  timezone = "UTC",
): { startAt: string; endAt: string; timezone: string } {
  return calendarRange(from, through, timezone);
}

export function windowRange(
  period: Period,
  timezone = "UTC",
  opts?: {
    nowMs?: number;
    firstObservedAt?: number | null;
    from?: string;
    through?: string;
  },
): WindowSpec {
  const safeFirstObserved =
    period === "All time" && opts?.firstObservedAt == null
      ? (opts?.nowMs ?? Date.now()) - 365 * 86_400_000
      : opts?.firstObservedAt;
  return resolvePeriodWindow(period, timezone, {
    nowMs: opts?.nowMs,
    firstObservedAt: safeFirstObserved,
    from: opts?.from,
    through: opts?.through,
    maxDays: 730,
  });
}

export function clampWindow(
  from: string,
  through: string,
  timezone = "UTC",
): WindowSpec {
  return resolvePeriodWindow("Custom", timezone, {
    from: from <= through ? from : through,
    through: through >= from ? through : from,
    maxDays: 730,
  });
}

export function shiftWindow(span: WindowSpec, direction: -1 | 1): WindowSpec {
  return coreShiftWindow(span, direction);
}

export function windowIntervals(span: WindowSpec): ExploreInterval[] {
  return availableIntervalsForWindow(span);
}

export function wholeDays(span: WindowSpec): boolean {
  if (span.period === "Now" || span.period === "Last 24 hours") return false;
  try {
    const exact = calendarRange(span.from, span.through, span.timezone);
    return exact.startAt === span.startAt && exact.endAt === span.endAt;
  } catch {
    return false;
  }
}

export function comparePeriod(
  span: WindowSpec,
  kind: CompareKind,
): { startAt: number; endAtExclusive: number } | undefined {
  if (kind === "none") return undefined;
  const startMs = Date.parse(span.startAt);
  const endMs = Date.parse(span.endAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    return undefined;
  }
  const duration = endMs - startMs;
  if (kind === "year") {
    const oneYear = 365 * 86_400_000;
    return { startAt: startMs - oneYear, endAtExclusive: endMs - oneYear };
  }
  return { startAt: startMs - duration, endAtExclusive: startMs };
}

export function count(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

export function compact(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return Math.round(value).toLocaleString("en-US");
}

export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "0%";
  return `${Math.round(value)}%`;
}

export function formatDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  const rounded = Math.round(seconds);
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatMetric(
  value: number | null | undefined,
  kind:
    | Metric
    | "percent"
    | "duration"
    | "roas"
    | "count"
    | "clicks"
    | "impressions",
  currency = DEFAULT_CURRENCY,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return kind === "roas" ? "—" : kind === "percent" ? "0%" : "0";
  }
  switch (kind) {
    case "revenue":
    case "rpv":
      return formatMajorCurrency(value, currency);
    case "bounce":
    case "conversion":
    case "percent":
      return `${value.toFixed(1).replace(/\.0$/, "")}%`;
    case "duration":
      return formatDurationSeconds(value / 1000);
    case "roas":
      return `${value.toFixed(2).replace(/\.?0+$/, "")}x`;
    default:
      return count(value);
  }
}

export function formatMinorMoney(
  minor: number | null | undefined,
  currency = DEFAULT_CURRENCY,
  opts?: { compact?: boolean },
): string {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) {
    return "—";
  }
  return formatMinorCurrency(minor, currency, opts);
}

export function toCSV(
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
): string {
  return rows
    .map((row) =>
      row
        .map((cell) => `"${sanitizeCsvCell(cell).replaceAll('"', '""')}"`)
        .join(","),
    )
    .join("\r\n");
}

export function downloadText(content: string, filename: string): void {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export type MetaCampaignSummary = {
  id: string;
  names: string[];
};

export function metaCatalog(sources: RoasReport | null | undefined): MetaCampaignSummary[] {
  if (!sources?.spend) return [];
  const map = new Map<string, Set<string>>();
  for (const day of sources.spend) {
    for (const c of day.campaigns ?? []) {
      const set = map.get(c.id) ?? new Set<string>();
      if (c.name) set.add(c.name);
      map.set(c.id, set);
    }
  }
  return [...map.entries()].map(([id, names]) => ({ id, names: [...names] }));
}

export function paletteColors(scheme?: KpiColorScheme): readonly [string, string] {
  return CHART_PALETTES[scheme ?? "Ocean"] ?? CHART_PALETTES.Ocean;
}

export function getGoalSeriesFromReport(
  report: ReportWindowResult | null | undefined,
): Record<string, GoalSeriesPoint[]> {
  if (!report) return {};
  const maybe = report as ReportWindowResult & {
    goalSeries?: Record<string, GoalSeriesPoint[]>;
  };
  return maybe.goalSeries ?? {};
}

export function breakdownCsv<K extends string>(
  dimension: string,
  columns: ReadonlyArray<{ key: K; label: string }>,
  rows: ReadonlyArray<Record<string, unknown> & { value: string }>,
  coverage?: string,
): string {
  const header = [dimension, ...columns.map((column) => column.label)];
  const body = rows.map((row) => [
    row.value,
    ...columns.map((column) => {
      const value = row[column.key];
      if (value === null || value === undefined) return "";
      if (
        typeof value === "number" ||
        typeof value === "string" ||
        typeof value === "boolean"
      ) {
        return value;
      }
      return String(value);
    }),
  ]);
  const table = coverage ? [[coverage], header, ...body] : [header, ...body];
  return toCSV(table);
}
