import type { AnalyticsFilter } from "@datafest/core";

export function recordToAnalyticsFilters(filters: Record<string, string>): AnalyticsFilter[] {
  const out: AnalyticsFilter[] = [];
  for (const [key, raw] of Object.entries(filters)) {
    const val = raw.trim();
    if (!key || !val) continue;
    if (key === "goal" && val === "@payment") {
      out.push({ key: "goal", operator: "is", value: "@payment" });
    } else if (val.startsWith("!contains:")) {
      out.push({ key, operator: "does_not_contain", value: val.slice(10) });
    } else if (val.startsWith("contains:")) {
      out.push({ key, operator: "contains", value: val.slice(9) });
    } else if (val.startsWith("!")) {
      out.push({ key, operator: "is_not", value: val.slice(1) });
    } else {
      out.push({ key, operator: "is", value: val });
    }
  }
  return out;
}

export function formatFilterChipValue(raw: string): { negated: boolean; operatorLabel: string; display: string } {
  if (raw.startsWith("!contains:")) {
    return { negated: true, operatorLabel: "does not contain", display: raw.slice(10) };
  }
  if (raw.startsWith("contains:")) {
    return { negated: false, operatorLabel: "contains", display: raw.slice(9) };
  }
  if (raw.startsWith("!")) {
    return { negated: true, operatorLabel: "is not", display: raw.slice(1) };
  }
  return { negated: false, operatorLabel: "is", display: raw };
}
