import {
  DEFAULT_CURRENCY,
  formatMinorCurrency,
  type AccountRecord,
  type AccountSegment,
} from "@datafest/core";
import { toCSV } from "./dashboardModel";

export type AccountSort = "registeredAt" | "secondaryCount" | "paidMinor" | "lastSeen";
export type AccountPeriodMode = "sync" | "custom";

export type AccountChartPoint = {
  day: string;
  label: string;
  registered: number;
  secondaryCount: number;
};

export const SEGMENT_LABELS: Record<AccountSegment, string> = {
  all: "All",
  paid: "Paid",
  active: "Active",
  free: "Free",
};

export function formatMoneyMinor(minor: number, currency = DEFAULT_CURRENCY): string {
  return formatMinorCurrency(minor, currency);
}

export function formatCount(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

const compactNumber = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatCompact(value: number): string {
  return Math.abs(value) >= 1000 ? compactNumber.format(value) : formatCount(value);
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  for (const [unit, size] of [
    ["mo", 2_592_000_000],
    ["d", 86_400_000],
    ["h", 3_600_000],
    ["m", 60_000],
    ["s", 1000],
  ] as const) {
    const count = Math.floor(ms / size);
    if (count > 0) return `${count}${unit}`;
  }
  return "<1s";
}

export function formatDateTimeInZone(at: number, timezone: string): string {
  return new Date(at).toLocaleString("en-US", {
    timeZone: timezone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatDateInZoneShort(at: number, timezone: string): string {
  return new Date(at).toLocaleDateString("en-US", {
    timeZone: timezone,
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function formatDayShort(day: string, timezone = "UTC"): string {
  const parsed = Date.parse(`${day}T12:00:00Z`);
  if (!Number.isFinite(parsed)) return day;
  return new Date(parsed).toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    timeZone: timezone,
  });
}

export function buildAccountChartRows(
  series: Array<{ date: string; newAccounts: number; secondaryCount: number }>,
  cumulative: boolean,
  timezone = "UTC",
): AccountChartPoint[] {
  let accRegistered = 0;
  let accSecondary = 0;
  return series.map((item) => {
    accRegistered += item.newAccounts;
    accSecondary += item.secondaryCount;
    return {
      day: item.date,
      label: formatDayShort(item.date, timezone),
      registered: cumulative ? accRegistered : item.newAccounts,
      secondaryCount: cumulative ? accSecondary : item.secondaryCount,
    };
  });
}

export function buildAccountsCsv(
  accounts: AccountRecord[],
  secondaryLabel: string,
): string {
  return toCSV([
    [
      "Account ID",
      "Email",
      "Display Name",
      "Segment",
      "Status",
      "Paid",
      "Currency",
      "Payments",
      secondaryLabel,
      "Linked Browsers",
      "Registered (UTC)",
    ],
    ...accounts.map((acct) => [
      acct.accountId,
      acct.email ?? null,
      acct.displayName ?? null,
      acct.segment,
      acct.statusLabel,
      acct.paidMinor,
      acct.currency,
      acct.paymentCount,
      acct.customFields.secondaryCount ?? null,
      acct.visitorIds.length,
      new Date(acct.registeredAt).toISOString(),
    ]),
  ]);
}
