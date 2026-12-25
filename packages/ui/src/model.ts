import type { AnalyticsDashboardReport, AnalyticsInterval } from "./types";

export type PeriodPreset =
  | "Now"
  | "Today"
  | "Yesterday"
  | "Last 24 hours"
  | "Last 7 days"
  | "Last 30 days"
  | "Last 90 days"
  | "All time"
  | "Custom";

export const PERIOD_PRESETS: Array<{ id: PeriodPreset; label: string; shortcut?: string }> = [
  { id: "Now", label: "Now", shortcut: "N" },
  { id: "Today", label: "Today", shortcut: "T" },
  { id: "Yesterday", label: "Yesterday", shortcut: "Y" },
  { id: "Last 24 hours", label: "Last 24 hours", shortcut: "D" },
  { id: "Last 7 days", label: "Last 7 days", shortcut: "W" },
  { id: "Last 30 days", label: "Last 30 days", shortcut: "3" },
  { id: "Last 90 days", label: "Last 90 days" },
  { id: "All time", label: "All time" },
];

export const INTERVAL_LABELS: Record<AnalyticsInterval, string> = {
  minute: "Minutely",
  hour: "Hourly",
  day: "Daily",
  week: "Weekly",
  month: "Monthly",
};

export const FILTER_LABELS: Record<string, string> = {
  channel: "Channel",
  referrer: "Referrer",
  utmSource: "UTM source",
  utmMedium: "UTM medium",
  utmCampaign: "Campaign",
  utmContent: "Ad / content",
  utmTerm: "UTM term",
  hostname: "Hostname",
  path: "Page",
  entryPage: "Entry page",
  exitLink: "Exit link",
  country: "Country",
  region: "Region",
  city: "City",
  browser: "Browser",
  os: "OS",
  device: "Device",
  goal: "Goal",
};

export function formatCount(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function formatCompact(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return Math.round(n).toLocaleString("en-US");
}

export function formatMoney(cents: number, currency = "USD", compact = false): string {
  const dollars = cents / 100;
  const symbol = currency === "AUD" ? "AU$" : "$";
  if (compact && Math.abs(dollars) >= 1000) {
    return `${symbol}${formatCompact(dollars)}`;
  }
  const formatted = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: dollars % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(dollars);
  return `${symbol}${formatted}`;
}

export function formatDurationClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m 0s";
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return `${mins}m ${secs}s`;
}

export function formatPct(value: number): string {
  if (!Number.isFinite(value)) return "0%";
  if (value === 0) return "0%";
  return `${value.toFixed(value >= 10 ? 0 : 1).replace(/\.0$/, "")}%`;
}

export function percentDelta(current: number, previous: number | null | undefined): number | null {
  if (previous === null || previous === undefined) return null;
  if (previous === 0) return current > 0 ? 100 : null;
  return Math.round(((current - previous) / previous) * 100);
}

export function resolvePeriod(
  period: PeriodPreset,
  nowMs: number,
  firstObservedAt?: number | null,
  customStart?: string,
  customEnd?: string,
): { startAtMs: number; endAtMs: number; interval: AnalyticsInterval } {
  const dayMs = 24 * 60 * 60 * 1000;
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();

  switch (period) {
    case "Now":
      return { startAtMs: nowMs - 30 * 60 * 1000, endAtMs: nowMs, interval: "minute" };
    case "Today":
      return { startAtMs: todayMs, endAtMs: todayMs + dayMs, interval: "hour" };
    case "Yesterday":
      return { startAtMs: todayMs - dayMs, endAtMs: todayMs, interval: "hour" };
    case "Last 24 hours":
      return { startAtMs: nowMs - dayMs, endAtMs: nowMs, interval: "hour" };
    case "Last 7 days":
      return { startAtMs: todayMs - 6 * dayMs, endAtMs: todayMs + dayMs, interval: "day" };
    case "Last 30 days":
      return { startAtMs: todayMs - 29 * dayMs, endAtMs: todayMs + dayMs, interval: "day" };
    case "Last 90 days":
      return { startAtMs: todayMs - 89 * dayMs, endAtMs: todayMs + dayMs, interval: "day" };
    case "All time": {
      const start = firstObservedAt ? Math.min(firstObservedAt, todayMs) : todayMs - 6 * dayMs;
      const span = nowMs - start;
      return {
        startAtMs: start,
        endAtMs: todayMs + dayMs,
        interval: span <= 48 * 3_600_000 ? "hour" : span <= 90 * dayMs ? "day" : "week",
      };
    }
    case "Custom": {
      const s = customStart ? Date.parse(`${customStart}T00:00:00`) : todayMs;
      const e = customEnd ? Date.parse(`${customEnd}T23:59:59.999`) + 1 : todayMs + dayMs;
      const safeS = Number.isFinite(s) ? s : todayMs;
      const safeE = Number.isFinite(e) && e > safeS ? e : safeS + dayMs;
      const span = safeE - safeS;
      return {
        startAtMs: safeS,
        endAtMs: safeE,
        interval: span <= 48 * 3_600_000 ? "hour" : span <= 90 * dayMs ? "day" : "week",
      };
    }
  }
}

export function toInputDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function buildCsv(rows: Array<Array<string | number | null | undefined>>): string {
  return rows
    .map((line) =>
      line
        .map((cell) => {
          const raw = cell === null || cell === undefined ? "" : String(cell);
          const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
          return `"${safe.replaceAll('"', '""')}"`;
        })
        .join(","),
    )
    .join("\n");
}

export function downloadCsv(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function reportToCsv(report: AnalyticsDashboardReport): string {
  return buildCsv([
    [
      "Timestamp UTC",
      "Visitors",
      "Sessions",
      "Pageviews",
      "Revenue",
      "Payments",
      "Customers",
      "Conversion %",
      "Bounce %",
      "Avg Duration (s)",
    ],
    ...report.series.map((p) => [
      new Date(p.at).toISOString(),
      p.visitors,
      p.sessions,
      p.pageviews,
      (p.revenueCents / 100).toFixed(2),
      p.payments,
      p.customers,
      p.conversionRate.toFixed(1),
      p.bounceRate.toFixed(1),
      Math.round(p.avgSessionDurationMs / 1000),
    ]),
  ]);
}
