import { sanitizePath } from "./contracts";
import { canonicalizeIp, ipMatchesCidr, parseCidr } from "./crawler";
import type { ExclusionKind, ExclusionsConfig, KpiColorScheme } from "./types";

export const CHART_PALETTES: Readonly<Record<KpiColorScheme, readonly [string, string]>> = {
  Ocean: ["#8dcdff", "#e78468"],
  Lagoon: ["#5ad8c3", "#f4b391"],
  Lavender: ["#b7a1ff", "#53d5b6"],
  Sunset: ["#fd9d73", "#a491ed"],
};

export function getChartPalette(scheme: KpiColorScheme = "Ocean"): readonly [string, string] {
  return CHART_PALETTES[scheme] ?? CHART_PALETTES.Ocean;
}

export const goalEditorPalette = [
  { color: "#ef4444", family: "red", label: "Red" },
  { color: "#e11d48", family: "rose", label: "Rose" },
  { color: "#ec4899", family: "pink", label: "Pink" },
  { color: "#f97316", family: "orange", label: "Orange" },
  { color: "#f59e0b", family: "amber", label: "Amber" },
  { color: "#eab308", family: "yellow", label: "Yellow" },
  { color: "#84cc16", family: "lime", label: "Lime" },
  { color: "#22c55e", family: "green", label: "Green" },
  { color: "#10b981", family: "green", label: "Emerald" },
  { color: "#2dd4bf", family: "teal", label: "Mint" },
  { color: "#14b8a6", family: "teal", label: "Teal" },
  { color: "#06b6d4", family: "cyan", label: "Cyan" },
  { color: "#8dcdff", family: "blue", label: "Sky" },
  { color: "#0ea5e9", family: "blue", label: "Blue" },
  { color: "#6366f1", family: "indigo", label: "Indigo" },
  { color: "#8b5cf6", family: "violet", label: "Violet" },
  { color: "#a855f7", family: "purple", label: "Purple" },
  { color: "#64748b", family: "slate", label: "Slate" },
] as const;

export const goalAutomaticTokens = [
  "#8dcdff",
  "#ef4444",
  "#22c55e",
  "#8b5cf6",
  "#f59e0b",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
  "#64748b",
  "#f97316",
  "#6366f1",
  "#14b8a6",
  "#e11d48",
  "#eab308",
  "#a855f7",
  "#0ea5e9",
  "#10b981",
  "#2dd4bf",
] as const;

export const goalThemePairs: Readonly<Record<string, { stroke: string; fill: string }>> = {
  "#8dcdff": {
    stroke: "light-dark(#8dcdff, #8ebce0)",
    fill: "light-dark(rgba(141, 205, 255, 0.19), rgba(142, 188, 224, 0.19))",
  },
  "#ef4444": {
    stroke: "light-dark(#ef4444, #d45959)",
    fill: "light-dark(rgba(239, 68, 68, 0.19), rgba(212, 89, 89, 0.19))",
  },
  "#22c55e": {
    stroke: "light-dark(#22c55e, #41b66c)",
    fill: "light-dark(rgba(34, 197, 94, 0.19), rgba(65, 182, 108, 0.19))",
  },
  "#8b5cf6": {
    stroke: "light-dark(#8b5cf6, #8c6ad9)",
    fill: "light-dark(rgba(139, 92, 246, 0.19), rgba(140, 106, 217, 0.19))",
  },
  "#f59e0b": {
    stroke: "light-dark(#f59e0b, #d89a30)",
    fill: "light-dark(rgba(245, 158, 11, 0.19), rgba(216, 154, 48, 0.19))",
  },
  "#06b6d4": {
    stroke: "light-dark(#06b6d4, #2cabc1)",
    fill: "light-dark(rgba(6, 182, 212, 0.19), rgba(44, 171, 193, 0.19))",
  },
  "#ec4899": {
    stroke: "light-dark(#ec4899, #d25c96)",
    fill: "light-dark(rgba(236, 72, 153, 0.19), rgba(210, 92, 150, 0.19))",
  },
  "#84cc16": {
    stroke: "light-dark(#84cc16, #87bb38)",
    fill: "light-dark(rgba(132, 204, 22, 0.19), rgba(135, 187, 56, 0.19))",
  },
  "#64748b": {
    stroke: "light-dark(#64748b, #707c8c)",
    fill: "light-dark(rgba(100, 116, 139, 0.19), rgba(112, 124, 140, 0.19))",
  },
  "#f97316": {
    stroke: "light-dark(#f97316, #db7b38)",
    fill: "light-dark(rgba(249, 115, 22, 0.19), rgba(219, 123, 56, 0.19))",
  },
  "#6366f1": {
    stroke: "light-dark(#6366f1, #6f71d6)",
    fill: "light-dark(rgba(99, 102, 241, 0.19), rgba(111, 113, 214, 0.19))",
  },
  "#14b8a6": {
    stroke: "light-dark(#14b8a6, #36ada0)",
    fill: "light-dark(rgba(20, 184, 166, 0.19), rgba(54, 173, 160, 0.19))",
  },
  "#e11d48": {
    stroke: "light-dark(#e11d48, #ca3d5c)",
    fill: "light-dark(rgba(225, 29, 72, 0.19), rgba(202, 61, 92, 0.19))",
  },
  "#eab308": {
    stroke: "light-dark(#eab308, #d1a92e)",
    fill: "light-dark(rgba(234, 179, 8, 0.19), rgba(209, 169, 46, 0.19))",
  },
  "#a855f7": {
    stroke: "light-dark(#a855f7, #a165da)",
    fill: "light-dark(rgba(168, 85, 247, 0.19), rgba(161, 101, 218, 0.19))",
  },
  "#0ea5e9": {
    stroke: "light-dark(#0ea5e9, #329fd0)",
    fill: "light-dark(rgba(14, 165, 233, 0.19), rgba(50, 159, 208, 0.19))",
  },
  "#10b981": {
    stroke: "light-dark(#10b981, #34ad85)",
    fill: "light-dark(rgba(16, 185, 129, 0.19), rgba(52, 173, 133, 0.19))",
  },
  "#2dd4bf": {
    stroke: "light-dark(#2dd4bf, #48c1b2)",
    fill: "light-dark(rgba(45, 212, 191, 0.19), rgba(72, 193, 178, 0.19))",
  },
};

export function isValidGoalColor(color: string): boolean {
  return goalEditorPalette.some((item) => item.color === color);
}

export function goalThemePairForColor(
  color: string | undefined,
  fallbackIndex = 0,
): { stroke: string; fill: string } {
  const token =
    color && goalThemePairs[color]
      ? color
      : goalAutomaticTokens[Math.abs(fallbackIndex) % goalAutomaticTokens.length];
  return goalThemePairs[token];
}

export function goalDisplayColors(
  names: readonly string[],
  saved: ReadonlyMap<string, { color?: string }>,
): Map<string, { stroke: string; fill: string }> {
  return new Map(
    names.map((name, index) => [name, goalThemePairForColor(saved.get(name)?.color, index)]),
  );
}

export const COUNTRY_CODES = new Set(
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
    " ",
  ),
);

export const EXCLUSION_KINDS: readonly ExclusionKind[] = [
  "paths",
  "ips",
  "countries",
  "hostnames",
] as const;

export function emptyExclusions(): ExclusionsConfig {
  return { paths: [], ips: [], countries: [], hostnames: [] };
}

export function normalizeExclusion(kind: ExclusionKind, input: string): string | null {
  const value = input.trim();
  if (!value || value.length > 1024) return null;
  if (kind === "ips") {
    if (value.includes("/")) {
      const cidr = parseCidr(value, false);
      if (!cidr) return null;
      const addr = value.slice(0, value.indexOf("/"));
      const canonical = canonicalizeIp(addr);
      return canonical ? `${canonical}/${cidr.prefix}` : null;
    }
    return canonicalizeIp(value);
  }
  if (kind === "countries") {
    const code = value.toUpperCase();
    return COUNTRY_CODES.has(code) ? code : null;
  }
  if (kind === "hostnames") {
    const host = value.toLowerCase().replace(/\.$/, "");
    if (host.length > 253) return null;
    return host
      .split(".")
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
      ? host
      : null;
  }
  const path = value.endsWith("/*") ? value.slice(0, -1) : value;
  if (
    !path.startsWith("/") ||
    /[?#*\\\s\u0000-\u001f\u007f]/.test(path) ||
    path.includes("//") ||
    sanitizePath(path) !== path
  ) {
    return null;
  }
  if (/%(?![0-9a-f]{2})|%(?:2f|5c|25)/i.test(path)) return null;
  try {
    const canonical = new URL(path, "https://example.invalid").pathname;
    if (canonical !== path) return null;
  } catch {
    return null;
  }
  return value;
}

export function excludedPath(paths: readonly string[], path: string): boolean {
  return paths.some((rule) =>
    rule.endsWith("/*") ? path.startsWith(rule.slice(0, -1)) : path === rule,
  );
}

export function excludedHostname(hostnames: readonly string[], hostname?: string | null): boolean {
  if (!hostname || !hostnames.length) return false;
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  return hostnames.some((rule) => rule.toLowerCase().replace(/\.$/, "") === normalized);
}

export function excludedCountry(countries: readonly string[], country?: string | null): boolean {
  if (!country || !countries.length) return false;
  const normalized = country.trim().toUpperCase();
  return countries.some((rule) => rule.toUpperCase() === normalized);
}

export function excludedIp(ips: readonly string[], ip?: string | null): boolean {
  if (!ip || !ips.length) return false;
  const canonical = canonicalizeIp(ip);
  if (!canonical) return false;
  return ips.some((rule) => {
    if (rule.includes("/")) {
      return ipMatchesCidr(canonical, rule, { unwrapMappedIpv4: true });
    }
    return canonicalizeIp(rule) === canonical;
  });
}

export function isExcludedEvent(
  rules: ExclusionsConfig,
  input: {
    path?: string | null;
    ip?: string | null;
    country?: string | null;
    hostname?: string | null;
  },
): boolean {
  if (excludedHostname(rules.hostnames, input.hostname)) return true;
  if (excludedCountry(rules.countries, input.country)) return true;
  if (input.path && excludedPath(rules.paths, input.path)) return true;
  if (excludedIp(rules.ips, input.ip)) return true;
  return false;
}
