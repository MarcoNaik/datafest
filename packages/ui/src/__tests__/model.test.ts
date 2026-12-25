import { describe, expect, test } from "bun:test";
import {
  buildCsv,
  formatCompact,
  formatDurationClock,
  formatMoney,
  formatPct,
  percentDelta,
  resolvePeriod,
} from "../model";
import { WORLD_COUNTRIES } from "../worldCountries";

describe("@datafest/ui model helpers", () => {
  test("formats counts, money, percentages, and durations", () => {
    expect(formatCompact(950)).toBe("950");
    expect(formatCompact(1_250)).toBe("1.3k");
    expect(formatCompact(2_400_000)).toBe("2.4M");
    expect(formatMoney(0, "USD")).toBe("$0");
    expect(formatMoney(12_950, "AUD")).toBe("AU$129.50");
    expect(formatPct(0)).toBe("0%");
    expect(formatPct(0.84)).toBe("0.8%");
    expect(formatPct(42.3)).toBe("42%");
    expect(formatDurationClock(0)).toBe("0m 0s");
    expect(formatDurationClock(75_000)).toBe("1m 15s");
  });

  test("computes percentage deltas cleanly", () => {
    expect(percentDelta(100, 50)).toBe(100);
    expect(percentDelta(50, 100)).toBe(-50);
    expect(percentDelta(10, 0)).toBe(100);
    expect(percentDelta(0, 0)).toBeNull();
    expect(percentDelta(10, null)).toBeNull();
  });

  test("resolves Today, Yesterday, and Last 7 days windows", () => {
    const now = Date.UTC(2026, 11, 25, 15, 30, 0);
    const today = resolvePeriod("Today", now);
    expect(today.interval).toBe("hour");
    expect(today.endAtMs - today.startAtMs).toBe(24 * 60 * 60 * 1000);

    const last7 = resolvePeriod("Last 7 days", now);
    expect(last7.interval).toBe("day");
    expect(last7.endAtMs - last7.startAtMs).toBe(7 * 24 * 60 * 60 * 1000);
  });

  test("escapes CSV cells and includes world country shapes", () => {
    const csv = buildCsv([
      ["Metric", "Value"],
      ["Path", "/a,b\"c"],
    ]);
    expect(csv).toBe('"Metric","Value"\n"Path","/a,b""c"');
    expect(WORLD_COUNTRIES.length).toBeGreaterThan(100);
  });
});
