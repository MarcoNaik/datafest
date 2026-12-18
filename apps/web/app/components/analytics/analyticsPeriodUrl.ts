import { PERIODS, type Period } from "@datafest/core";
import type { SettingsSection } from "./SiteSettings";

const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  "general",
  "dashboard",
  "revenue",
  "team",
  "import",
  "reports",
  "alerts",
  "widgets",
  "integrations",
  "api",
  "exclusions",
  "security",
];

export type AnalyticsUrlPeriod = {
  period?: Period;
  from?: string;
  through?: string;
};

const VALID_PERIODS = new Set<string>(PERIODS);

export function readPeriodUrl(url: URL): AnalyticsUrlPeriod {
  const rawPeriod = url.searchParams.get("period");
  const from = url.searchParams.get("from") ?? undefined;
  const through = url.searchParams.get("through") ?? undefined;
  const period = rawPeriod && VALID_PERIODS.has(rawPeriod) ? (rawPeriod as Period) : undefined;
  return { period, from, through };
}

export function writePeriodUrl(url: URL, period: Period, from?: string, through?: string): void {
  url.searchParams.set("period", period);
  if (period === "Custom" && from && through) {
    url.searchParams.set("from", from);
    url.searchParams.set("through", through);
  } else {
    url.searchParams.delete("from");
    url.searchParams.delete("through");
  }
}

export function readFiltersUrl(url: URL): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of url.searchParams.entries()) {
    if (k.startsWith("f_") && k.length > 2 && v) {
      out[k.slice(2)] = v;
    }
  }
  return out;
}

export function writeFiltersUrl(url: URL, filters: Record<string, string>): void {
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith("f_")) {
      url.searchParams.delete(key);
    }
  }
  for (const [key, value] of Object.entries(filters)) {
    if (value) {
      url.searchParams.set(`f_${key}`, value);
    }
  }
}

export function readSettingsSection(url: URL): SettingsSection | null {
  const raw = url.searchParams.get("settings");
  return SETTINGS_SECTIONS.find((item) => item === raw) ?? null;
}

export function writeSettingsSection(url: URL, section: SettingsSection | null): void {
  if (section) {
    url.searchParams.set("settings", section);
  } else {
    url.searchParams.delete("settings");
  }
}
