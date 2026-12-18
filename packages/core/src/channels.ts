export const CHANNEL_NAMES = [
  "Newsletter",
  "Email",
  "Affiliate",
  "Display",
  "Paid social",
  "Paid search",
  "Organic social",
  "AI",
  "Organic search",
  "Direct",
  "Referral",
] as const;

export type ChannelName = (typeof CHANNEL_NAMES)[number];

const SOCIAL_SOURCES = new Set(["reddit", "twitter", "x", "t.co"]);
const SOCIAL_HOSTS = ["reddit.com", "redd.it", "twitter.com", "x.com"];
const SOCIAL_DOMAIN_RE =
  /(^|[.])(?:facebook|fb|instagram|ig|tiktok|linkedin|pinterest|youtube)(?:[.]|$)/;
const AI_SOURCE_RE = /chatgpt|perplexity|claude[.]ai|gemini[.]google/;
const SEARCH_DOMAIN_RE =
  /(^|[.])(google(?:[.][a-z.]+)?|bing(?:[.]com)?|duckduckgo(?:[.]com)?|search[.]yahoo[.]com|ecosia[.]org)$/;

export function isSocialReferrerSource(source: string): boolean {
  const normalized = source.trim().toLowerCase();
  return (
    SOCIAL_SOURCES.has(normalized) ||
    SOCIAL_HOSTS.some((host) => normalized === host || normalized.endsWith("." + host)) ||
    SOCIAL_DOMAIN_RE.test(normalized)
  );
}

export function extractReferrerHost(
  referrer?: string | null,
  hostname?: string | null,
): string | undefined {
  if (!referrer) return undefined;
  let host: string;
  try {
    host = new URL(referrer).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    host = referrer.trim().replace(/^www\./, "").toLowerCase();
  }
  if (!host) return undefined;
  const siteHost = hostname?.trim().replace(/^www\./, "").toLowerCase();
  if (siteHost && host === siteHost) return undefined;
  return host;
}

export function classifyChannel(input: {
  utm_medium?: string | null;
  utm_source?: string | null;
  referrer?: string | null;
  hostname?: string | null;
}): ChannelName {
  const medium = input.utm_medium?.trim().toLowerCase() ?? "";
  const utmSource = input.utm_source?.trim().toLowerCase() ?? "";
  const referrerHost = extractReferrerHost(input.referrer, input.hostname) ?? "";
  const source = utmSource || referrerHost;
  const social = source ? isSocialReferrerSource(source) : false;

  if (medium === "newsletter") return "Newsletter";
  if (/^(email|e-mail)$/.test(medium)) return "Email";
  if (/^(affiliate|affiliates)$/.test(medium)) return "Affiliate";
  if (/^(display|cpm|banner)$/.test(medium)) return "Display";
  if (/^(cpc|ppc|paidsearch|paid_search|paid-social|paid_social|paid)$/.test(medium)) {
    return social || /social/.test(medium) ? "Paid social" : "Paid search";
  }
  if (/^(social|social-media|social_media)$/.test(medium) || social) {
    return "Organic social";
  }
  if (source && AI_SOURCE_RE.test(source)) return "AI";
  if (/^(organic|seo)$/.test(medium) || (source ? SEARCH_DOMAIN_RE.test(source) : false)) {
    return "Organic search";
  }
  if ((!source || source === "direct/none") && !utmSource) {
    return "Direct";
  }
  return "Referral";
}
