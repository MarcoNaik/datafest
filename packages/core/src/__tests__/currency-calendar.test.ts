import { describe, expect, test } from "bun:test";
import {
  availableIntervalsForWindow,
  calendarRange,
  convertMinorWithRate,
  currencyFractionDigits,
  currencyScale,
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  formatDateInZone,
  formatMinorCurrency,
  majorToMinor,
  minorToMajor,
  parseBound,
  PERIODS,
  reportCalendar,
  resolvePeriodWindow,
  shiftWindow,
  type BreakdownItem,
  type ReportWindowSummary,
} from "../index";

describe("currency scaling & FX", () => {
  test("defaults to USD and scales 0, 2, and 3 decimal ISO 4217 currencies accurately", () => {
    expect(DEFAULT_CURRENCY).toBe("USD");
    expect(currencyScale("JPY")).toBe(1);
    expect(currencyScale("KRW")).toBe(1);
    expect(currencyScale("VND")).toBe(1);
    expect(currencyFractionDigits("JPY")).toBe(0);

    expect(currencyScale("USD")).toBe(100);
    expect(currencyScale("EUR")).toBe(100);
    expect(currencyScale("AUD")).toBe(100);
    expect(currencyFractionDigits("USD")).toBe(2);

    expect(currencyScale("BHD")).toBe(1000);
    expect(currencyScale("KWD")).toBe(1000);
    expect(currencyScale("TND")).toBe(1000);
    expect(currencyFractionDigits("BHD")).toBe(3);

    expect(majorToMinor(1500, "JPY")).toBe(1500);
    expect(minorToMajor(1500, "JPY")).toBe(1500);
    expect(majorToMinor(49.95, "USD")).toBe(4995);
    expect(minorToMajor(4995, "USD")).toBe(49.95);
    expect(majorToMinor(12.345, "KWD")).toBe(12345);
    expect(minorToMajor(12345, "KWD")).toBe(12.345);
  });

  test("converts cross-scale minor units using rateMicros and formats dynamically", () => {
    expect(convertMinorWithRate(4995, "USD", "USD", 1_000_000)).toBe(4995);
    expect(convertMinorWithRate(15_000, "JPY", "USD", 6_667)).toBe(10_001);
    expect(convertMinorWithRate(10_000, "USD", "JPY", 150_000_000)).toBe(15_000);
    expect(convertMinorWithRate(1000, "BHD", "USD", 2_650_000)).toBe(265);

    const formattedUsd = formatMinorCurrency(4900, "USD", { locale: "en-US" });
    const formattedEur = formatMinorCurrency(4950, "EUR", { locale: "en-US" });
    const formattedJpy = formatMinorCurrency(1500, "JPY", { locale: "en-US" });
    expect(formattedUsd).toBe("$49");
    expect(formattedEur).toContain("€49.50");
    expect(formattedJpy).toBe("¥1,500");
  });
});

describe("DST-safe reportCalendar & period presets", () => {
  test("defaults timezone to UTC and verifies DST transitions across multiple timezones", () => {
    expect(DEFAULT_TIMEZONE).toBe("UTC");

    const nySpring = calendarRange("2026-03-08", "2026-03-08", "America/New_York");
    expect(Date.parse(nySpring.endAt) - Date.parse(nySpring.startAt)).toBe(23 * 3_600_000);

    const nyAutumn = calendarRange("2026-11-01", "2026-11-01", "America/New_York");
    expect(Date.parse(nyAutumn.endAt) - Date.parse(nyAutumn.startAt)).toBe(25 * 3_600_000);

    const londonSpring = calendarRange("2026-03-29", "2026-03-29", "Europe/London");
    expect(Date.parse(londonSpring.endAt) - Date.parse(londonSpring.startAt)).toBe(23 * 3_600_000);

    const londonAutumn = calendarRange("2026-10-25", "2026-10-25", "Europe/London");
    expect(Date.parse(londonAutumn.endAt) - Date.parse(londonAutumn.startAt)).toBe(25 * 3_600_000);

    for (const tz of ["UTC", "Australia/Brisbane", "Asia/Tokyo"]) {
      const span = calendarRange("2026-06-15", "2026-06-15", tz);
      expect(Date.parse(span.endAt) - Date.parse(span.startAt)).toBe(24 * 3_600_000);
    }

    expect(() => calendarRange("2026-02-30", "2026-03-01", "UTC")).toThrow();
    expect(() => calendarRange("2026-03-05", "2026-03-01", "UTC")).toThrow();
    expect(() => calendarRange("2026-03-01", "2026-03-01", "Invalid/Zone")).toThrow();
  });

  test("reportCalendar builds distinct hourly slots on autumn fallback and enforces MAX_BUCKETS", () => {
    const nyAutumn = calendarRange("2026-11-01", "2026-11-01", "America/New_York");
    const start = Date.parse(nyAutumn.startAt);
    const end = Date.parse(nyAutumn.endAt);
    const cal = reportCalendar({ interval: "hour", timezone: "America/New_York" }, start, end);
    expect(cal.slots).toHaveLength(25);
    expect(new Set(cal.slots).size).toBe(25);
    expect(cal.index(start)).toBe(0);
    expect(cal.index(start + 5 * 3_600_000)).toBe(5);
    expect(cal.index(end - 1)).toBe(24);

    expect(() =>
      reportCalendar(
        { interval: "minute", timezone: "UTC" },
        Date.UTC(2026, 0, 1),
        Date.UTC(2026, 0, 20),
      ),
    ).toThrow(/20,000/);
  });

  test("resolves all 14 DataFest period presets cleanly without hardcoded zones", () => {
    expect(PERIODS).toHaveLength(14);
    const nowMs = Date.UTC(2026, 6, 15, 14, 30, 0);
    const firstObservedAt = Date.UTC(2026, 0, 10, 0, 0, 0);

    for (const period of PERIODS) {
      const win = resolvePeriodWindow(period, "America/New_York", {
        nowMs,
        firstObservedAt,
        from: "2026-07-01",
        through: "2026-07-07",
      });
      expect(Date.parse(win.endAt)).toBeGreaterThan(Date.parse(win.startAt));
      expect(win.timezone).toBe("America/New_York");
      expect(availableIntervalsForWindow(win).length).toBeGreaterThan(0);
    }

    const yesterday = resolvePeriodWindow("Yesterday", "UTC", { nowMs });
    expect(yesterday.from).toBe("2026-07-14");
    expect(yesterday.through).toBe("2026-07-14");
    const shifted = shiftWindow(yesterday, -1);
    expect(shifted.from).toBe("2026-07-13");
    expect(parseBound("2026-07-14", "UTC", false)).toBe(Date.UTC(2026, 6, 14, 0, 0, 0));
    expect(parseBound("2026-07-14", "UTC", true)).toBe(Date.UTC(2026, 6, 15, 0, 0, 0));

    expect(formatDateInZone(Date.UTC(2026, 11, 15, 4, 30, 0), "America/New_York")).toBe(
      "2026-12-14",
    );
    expect(formatDateInZone(Date.UTC(2026, 11, 15, 5, 0, 0), "America/New_York")).toBe(
      "2026-12-15",
    );
    const nyDec15 = calendarRange("2026-12-15", "2026-12-15", "America/New_York");
    expect(nyDec15.startAt).toBe("2026-12-15T05:00:00.000Z");
    expect(nyDec15.endAt).toBe("2026-12-16T05:00:00.000Z");

    const summary: ReportWindowSummary = {
      visitors: 10,
      newVisitors: 8,
      returningVisitors: 2,
      unknownVisitors: 0,
      customers: 1,
      sessions: 12,
      pageviews: 25,
      bounces: 4,
      bounceRatePercent: 33.3,
      durationMsSum: 120_000,
      avgSessionDurationMs: 10_000,
      payments: 1,
      renewalPayments: 0,
      grossMinor: 4900,
      refundsMinor: 0,
      netFlowMinor: 4900,
      renewalMinor: 0,
      renewalRefundsMinor: 0,
      conversionRatePercent: 10,
      revenuePerVisitorMinor: 490,
      goalVisitors: 3,
      goalCompletions: 4,
      currency: "USD",
    };
    const breakdown: BreakdownItem = {
      value: "signup",
      visitors: 3,
      sessions: 4,
      pageviews: 10,
      events: 4,
      payments: 1,
      customers: 1,
      goalVisitors: 3,
      goalCompletions: 4,
      revenueMinor: 4900,
      bounceRatePercent: 25,
      avgSessionDurationMs: 12_000,
      conversionRatePercent: 33.3,
    };
    expect(summary.goalCompletions).toBe(4);
    expect(breakdown.goalVisitors).toBe(3);
  });
});
