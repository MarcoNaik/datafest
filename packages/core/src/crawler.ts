import { sanitizePath } from "./contracts";
import type { CrawlerCategory, CrawlerVerificationStatus, TransportMeta } from "./types";

export const CRAWLERS = [
  ["OpenAI", "ChatGPT-User", "answer_fetch"],
  ["OpenAI", "OAI-SearchBot", "search_index"],
  ["OpenAI", "OAI-AdsBot", "ai_crawler"],
  ["OpenAI", "GPTBot", "training"],
  ["Anthropic", "Claude-User", "answer_fetch"],
  ["Anthropic", "Claude-SearchBot", "search_index"],
  ["Anthropic", "ClaudeBot", "training"],
  ["Perplexity", "Perplexity-User", "answer_fetch"],
  ["Perplexity", "PerplexityBot", "search_index"],
  ["Google", "Google-InspectionTool", "search_index"],
  ["Google", "GoogleOther", "training"],
  ["Google", "Google-Extended", "training"],
  ["Google", "Google-CloudVertexBot", "training"],
  ["Google", "Google-Agent", "answer_fetch"],
  ["Google", "Google-NotebookLM", "answer_fetch"],
  ["Google", "Google-Read-Aloud", "answer_fetch"],
  ["Google", "Googlebot", "search_index"],
  ["Google", "GoogleAgent", "answer_fetch"],
  ["Mistral", "MistralAI-User", "answer_fetch"],
  ["Mistral", "MistralAI-Index", "search_index"],
  ["Microsoft", "Bingbot", "search_index"],
  ["Microsoft", "msnbot", "search_index"],
  ["Microsoft", "Copilot", "answer_fetch"],
  ["Apple", "Applebot-Extended", "training"],
  ["Apple", "Applebot", "training"],
  ["Amazon", "Amazonbot", "training"],
  ["Amazon", "Amzn-SearchBot", "search_index"],
  ["Amazon", "Amzn-User", "answer_fetch"],
  ["DuckDuckGo", "DuckAssistBot", "answer_fetch"],
  ["xAI", "xAI-SearchBot", "answer_fetch"],
  ["xAI", "Grok-DeepSearch", "answer_fetch"],
  ["xAI", "GrokBot", "ai_crawler"],
  ["xAI", "xAI-Bot", "ai_crawler"],
  ["xAI", "xAI-Grok", "ai_crawler"],
  ["xAI", "xAI-Web-Crawler", "ai_crawler"],
  ["xAI", "Grok", "ai_crawler"],
  ["Meta", "meta-externalagent", "training"],
  ["Meta", "meta-externalfetcher", "answer_fetch"],
  ["Meta", "meta-webindexer", "search_index"],
  ["Meta", "meta-externalads", "ai_crawler"],
  ["Meta", "facebookexternalhit", "ai_crawler"],
  ["Meta", "FacebookBot", "ai_crawler"],
  ["Moonshot AI", "Kimi-User", "answer_fetch"],
  ["Moonshot AI", "Kimi-SearchBot", "search_index"],
  ["Moonshot AI", "KimiBot", "training"],
  ["ByteDance", "Doubaobot", "ai_crawler"],
  ["ByteDance", "Bytespider", "training"],
  ["ByteDance", "TikTokSpider", "search_index"],
  ["Baidu", "ERNIEBot", "training"],
  ["Baidu", "YiyanBot", "ai_crawler"],
  ["Baidu", "Baiduspider", "search_index"],
  ["Alibaba", "Qwen-User", "answer_fetch"],
  ["Alibaba", "QwenBot", "training"],
  ["Alibaba", "TongyiBot", "ai_crawler"],
  ["Alibaba", "AliyunBot", "ai_crawler"],
  ["Zhipu AI", "ChatGLM-Spider", "training"],
  ["DeepSeek", "DeepSeekBot", "training"],
  ["Cohere", "cohere-ai", "training"],
  ["Cohere", "cohere-training-data-crawler", "training"],
  ["Allen AI", "AI2Bot", "training"],
  ["You.com", "YouBot", "search_index"],
  ["Common Crawl", "CCBot", "training"],
] as const satisfies ReadonlyArray<readonly [string, string, CrawlerCategory]>;

export type CrawlerClassification = {
  provider: string;
  agent: string;
  category: CrawlerCategory;
};

const SORTED_CRAWLERS = [...CRAWLERS]
  .sort((a, b) => b[1].length - a[1].length)
  .map(([provider, agent, category]) => {
    const escaped = agent.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return {
      provider,
      agent,
      category,
      pattern: new RegExp(`(?:^|[^a-z0-9_-])${escaped}(?=$|[^a-z0-9_-])`, "i"),
    };
  });

export function classifyCrawler(userAgent: string): CrawlerClassification | null {
  if (!userAgent) return null;
  for (const entry of SORTED_CRAWLERS) {
    if (entry.pattern.test(userAgent)) {
      return {
        provider: entry.provider,
        agent: entry.agent,
        category: entry.category,
      };
    }
  }
  return null;
}

const SKIPPED_FETCH_DESTINATIONS = new Set([
  "audio",
  "embed",
  "font",
  "image",
  "manifest",
  "object",
  "script",
  "style",
  "track",
  "video",
  "worker",
]);

const SKIPPED_PATH_PREFIX_RE =
  /^\/(api|_next|_nuxt|_astro|static|assets|public|images|img|fonts|favicon|build|dist|admin|webhooks?|cdn-cgi|\.well-known)(\/|$)/;

const SKIPPED_EXTENSION_RE =
  /\.(avif|bmp|br|cjs|css|csv|eot|gif|gz|ico|jpe?g|js|json|map|mjs|mov|mp3|mp4|otf|pdf|png|svg|ttf|txt|wasm|wav|webm|webmanifest|webp|woff2?|xml|zip)$/;

export function isCrawlerDiscoveryPath(pathname: string): boolean {
  const path = pathname.toLowerCase();
  return (
    ["/robots.txt", "/llms.txt", "/llms-full.txt"].includes(path) ||
    /(?:^|\/)sitemap[^/]*\.xml$/.test(path) ||
    /^\/sitemaps?\/.*\.xml$/.test(path)
  );
}

export function isTrackableCrawlerPath(pathname: string, secFetchDest?: string | null): boolean {
  if (secFetchDest && SKIPPED_FETCH_DESTINATIONS.has(secFetchDest.toLowerCase())) {
    return false;
  }
  const path = pathname.toLowerCase();
  if (isCrawlerDiscoveryPath(path)) return true;
  if (SKIPPED_PATH_PREFIX_RE.test(path) || SKIPPED_EXTENSION_RE.test(path)) {
    return false;
  }
  return true;
}

export function parseCrawlerRequest(
  request: Request,
  opts?: {
    allowedHostnames?: readonly string[];
    allowAllHostnames?: boolean;
  },
): {
  eventId: string;
  occurredAt: string;
  hostname: string;
  path: string;
  crawler: CrawlerClassification;
  verification: "unverified";
} | null {
  if (!["GET", "HEAD"].includes(request.method)) return null;
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  const hostname = url.hostname.toLowerCase();
  if (!opts?.allowAllHostnames && opts?.allowedHostnames) {
    const allowed = opts.allowedHostnames.map((h) => h.trim().toLowerCase());
    if (!allowed.includes(hostname)) return null;
  }
  if (!isTrackableCrawlerPath(url.pathname, request.headers.get("sec-fetch-dest"))) {
    return null;
  }
  const crawler = classifyCrawler(request.headers.get("user-agent") ?? "");
  if (!crawler) return null;
  return {
    eventId: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
    hostname,
    path: sanitizePath(url.pathname),
    crawler,
    verification: "unverified",
  };
}

export function parseIpv4(raw: string): number | null {
  if (!raw || typeof raw !== "string") return null;
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value << 8) | octet;
  }
  return value >>> 0;
}

export function formatIpv4(value: number): string {
  return [
    (value >>> 24) & 255,
    (value >>> 16) & 255,
    (value >>> 8) & 255,
    value & 255,
  ].join(".");
}

export function parseIpv6(raw: string): bigint | null {
  if (!raw || typeof raw !== "string" || raw.includes("%") || raw.includes(":::")) return null;
  if (raw.startsWith(":") && !raw.startsWith("::")) return null;
  if (raw.endsWith(":") && !raw.endsWith("::")) return null;

  const doubleColonParts = raw.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (segment: string, allowTrailingIpv4: boolean): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token) return null;
      if (token.includes(".")) {
        if (!allowTrailingIpv4 || i !== tokens.length - 1) return null;
        const ipv4 = parseIpv4(token);
        if (ipv4 === null) return null;
        out.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  let hextets: number[];
  if (doubleColonParts.length === 1) {
    const groups = parseSegmentList(doubleColonParts[0], true);
    if (!groups || groups.length !== 8) return null;
    hextets = groups;
  } else {
    const left = parseSegmentList(doubleColonParts[0], false);
    const right = parseSegmentList(doubleColonParts[1], true);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    hextets = [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  let acc = 0n;
  for (const group of hextets) {
    acc = (acc << 16n) | BigInt(group);
  }
  return acc;
}

export function formatIpv6(value: bigint): string {
  const groups: number[] = [];
  let cursor = value;
  for (let i = 0; i < 8; i++) {
    groups.unshift(Number(cursor & 0xffffn));
    cursor >>= 16n;
  }

  let bestStart = -1;
  let bestLen = 0;
  let runStart = -1;
  let runLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (runStart === -1) {
        runStart = i;
        runLen = 1;
      } else {
        runLen++;
      }
      if (runLen > bestLen) {
        bestStart = runStart;
        bestLen = runLen;
      }
    } else {
      runStart = -1;
      runLen = 0;
    }
  }

  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(":");
  }
  const before = groups.slice(0, bestStart).map((g) => g.toString(16)).join(":");
  const after = groups.slice(bestStart + bestLen).map((g) => g.toString(16)).join(":");
  return `${before}::${after}`;
}

export function detectIpFamily(ip: string): 4 | 6 | 0 {
  if (parseIpv4(ip) !== null) return 4;
  if (parseIpv6(ip) !== null) return 6;
  return 0;
}

export function canonicalizeIp(raw: string): string | null {
  const trimmed = raw.trim();
  const v4 = parseIpv4(trimmed);
  if (v4 !== null) return formatIpv4(v4);
  const v6 = parseIpv6(trimmed);
  if (v6 !== null) return formatIpv6(v6);
  return null;
}

export function unwrapMappedIpv4(ip: string): string {
  const v6 = parseIpv6(ip.trim());
  if (v6 === null) return ip;
  if ((v6 >> 32n) === 0xffffn) {
    return formatIpv4(Number(v6 & 0xffffffffn));
  }
  return formatIpv6(v6);
}

export type ParsedCidr =
  | {
      family: 4;
      network: number;
      mask: number;
      prefix: number;
    }
  | {
      family: 6;
      network: bigint;
      mask: bigint;
      prefix: number;
    };

export function parseCidr(raw: string, allowBareIp = false): ParsedCidr | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const slashIndex = trimmed.indexOf("/");
  if (slashIndex === -1) {
    if (!allowBareIp) return null;
    const v4 = parseIpv4(trimmed);
    if (v4 !== null) {
      return { family: 4, network: v4, mask: 0xffffffff, prefix: 32 };
    }
    const v6 = parseIpv6(trimmed);
    if (v6 !== null) {
      return {
        family: 6,
        network: v6,
        mask: (1n << 128n) - 1n,
        prefix: 128,
      };
    }
    return null;
  }

  const addressPart = trimmed.slice(0, slashIndex);
  const prefixPart = trimmed.slice(slashIndex + 1);
  if (!/^(0|[1-9]\d{0,2})$/.test(prefixPart)) return null;
  const prefix = Number(prefixPart);

  const v4 = parseIpv4(addressPart);
  if (v4 !== null) {
    if (prefix > 32) return null;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return { family: 4, network: (v4 & mask) >>> 0, mask, prefix };
  }

  const v6 = parseIpv6(addressPart);
  if (v6 !== null) {
    if (prefix > 128) return null;
    const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(128 - prefix);
    return { family: 6, network: v6 & mask, mask, prefix };
  }

  return null;
}

export function ipMatchesCidr(
  rawIp: string,
  cidrOrRaw: string | ParsedCidr,
  opts?: { unwrapMappedIpv4?: boolean },
): boolean {
  const cidr = typeof cidrOrRaw === "string" ? parseCidr(cidrOrRaw, true) : cidrOrRaw;
  if (!cidr) return false;
  const normalizedIp = opts?.unwrapMappedIpv4 ? unwrapMappedIpv4(rawIp) : rawIp.trim();

  if (cidr.family === 4) {
    const v4 = parseIpv4(normalizedIp);
    if (v4 !== null) {
      return ((v4 & cidr.mask) >>> 0) === cidr.network;
    }
    if (opts?.unwrapMappedIpv4 !== false) {
      const unwrapped = unwrapMappedIpv4(normalizedIp);
      if (unwrapped !== normalizedIp) {
        const mappedV4 = parseIpv4(unwrapped);
        if (mappedV4 !== null) {
          return ((mappedV4 & cidr.mask) >>> 0) === cidr.network;
        }
      }
    }
    return false;
  }

  const v6 = parseIpv6(rawIp.trim());
  if (v6 !== null) {
    return (v6 & cidr.mask) === cidr.network;
  }
  return false;
}

export function isIpInCidrs(
  ip: string,
  cidrs: readonly ParsedCidr[],
  opts?: { unwrapMappedIpv4?: boolean },
): boolean {
  return cidrs.some((cidr) => ipMatchesCidr(ip, cidr, opts));
}

export type TrustedProxyConfig = {
  cidrs: ParsedCidr[];
  platforms: Set<"vercel" | "cloudflare">;
};

export function parseTrustedProxies(
  input?: string | readonly string[] | null,
): TrustedProxyConfig {
  const cidrs: ParsedCidr[] = [];
  const platforms = new Set<"vercel" | "cloudflare">();
  if (!input) return { cidrs, platforms };

  const rawEntries = Array.isArray(input) ? input : String(input).split(/[\s,]+/);
  for (const raw of rawEntries) {
    const entry = raw.trim();
    if (!entry) continue;
    const lower = entry.toLowerCase();
    if (lower === "vercel" || lower === "cloudflare") {
      platforms.add(lower);
      continue;
    }
    const parsed = parseCidr(entry, true);
    if (parsed) {
      cidrs.push(parsed);
    }
  }
  return { cidrs, platforms };
}

function normalizeRemoteAddress(remoteAddress?: string | null): string | null {
  if (!remoteAddress) return null;
  let value = remoteAddress.trim();
  if (value.startsWith("[") && value.endsWith("]")) {
    value = value.slice(1, -1);
  }
  const canonical = canonicalizeIp(value);
  if (!canonical) return null;
  return unwrapMappedIpv4(canonical);
}

function singleHeaderIp(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed || trimmed.includes(",")) return null;
  const canonical = canonicalizeIp(trimmed);
  return canonical ? unwrapMappedIpv4(canonical) : null;
}

export function extractClientIp(
  request: { headers: Headers },
  options?: {
    trustProxyHeaders?: boolean;
    trustedProxies?: string | readonly string[] | TrustedProxyConfig | null;
    transportMeta?: TransportMeta;
  },
): string | null {
  const remoteIp = normalizeRemoteAddress(options?.transportMeta?.remoteAddress);
  if (!options?.trustProxyHeaders) {
    return remoteIp;
  }

  const parsedConfig =
    options.trustedProxies &&
    typeof options.trustedProxies === "object" &&
    "cidrs" in options.trustedProxies
      ? options.trustedProxies
      : parseTrustedProxies(options.trustedProxies as string | readonly string[] | null | undefined);

  if (remoteIp !== null) {
    if (!isIpInCidrs(remoteIp, parsedConfig.cidrs, { unwrapMappedIpv4: true })) {
      return remoteIp;
    }
    const forwardedFor = request.headers.get("x-forwarded-for");
    if (!forwardedFor) return remoteIp;
    const rawHops = forwardedFor
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (!rawHops.length) return remoteIp;

    const validHops: string[] = [];
    for (let i = rawHops.length - 1; i >= 0; i--) {
      const hopIp = canonicalizeIp(rawHops[i]);
      if (!hopIp) {
        return remoteIp;
      }
      const unwrapped = unwrapMappedIpv4(hopIp);
      validHops.push(unwrapped);
      if (!isIpInCidrs(unwrapped, parsedConfig.cidrs, { unwrapMappedIpv4: true })) {
        return unwrapped;
      }
    }
    return validHops[validHops.length - 1] ?? remoteIp;
  }

  const platform = options.transportMeta?.trustedPlatformIngress;
  if (platform === "vercel" && parsedConfig.platforms.has("vercel")) {
    return singleHeaderIp(request.headers.get("x-vercel-forwarded-for"));
  }
  if (platform === "cloudflare" && parsedConfig.platforms.has("cloudflare")) {
    return singleHeaderIp(request.headers.get("cf-connecting-ip"));
  }
  return null;
}

export const CRAWLER_VERIFICATION_FEEDS: ReadonlyMap<string, string> = new Map([
  ["Googlebot", "https://developers.google.com/static/crawling/ipranges/common-crawlers.json"],
  ["Bingbot", "https://www.bing.com/toolbox/bingbot.json"],
  ["ChatGPT-User", "https://openai.com/chatgpt-user.json"],
  ["OAI-SearchBot", "https://openai.com/searchbot.json"],
  ["GPTBot", "https://openai.com/gptbot.json"],
  ["OAI-AdsBot", "https://openai.com/adsbot.json"],
]);

const MAX_FEED_BYTES = 256 * 1024;
const FEED_CACHE_TTL_MS = 3_600_000;
const FEED_ERROR_RETRY_MS = 60_000;

export function parseCrawlerIpFeed(payload: unknown): ParsedCidr[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const prefixes = (payload as { prefixes?: unknown }).prefixes;
  if (!Array.isArray(prefixes) || prefixes.length === 0 || prefixes.length > 4096) return null;

  const ranges: ParsedCidr[] = [];
  for (const item of prefixes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    const hasV4 = typeof record.ipv4Prefix === "string";
    const hasV6 = typeof record.ipv6Prefix === "string";
    if (hasV4 === hasV6) return null;
    const cidrRaw = hasV4 ? (record.ipv4Prefix as string) : (record.ipv6Prefix as string);
    const parsed = parseCidr(cidrRaw, false);
    if (!parsed) return null;
    if ((hasV4 && parsed.family !== 4) || (hasV6 && parsed.family !== 6)) return null;
    ranges.push(parsed);
  }
  return ranges;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

async function fetchCrawlerRanges(
  url: string,
  fetcher: FetchLike,
): Promise<ParsedCidr[] | null> {
  const response = await fetcher(url, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_FEED_BYTES) {
    await response.body.cancel();
    return null;
  }

  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_FEED_BYTES);
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (chunk.value.byteLength > MAX_FEED_BYTES - size) {
      await reader.cancel();
      return null;
    }
    bytes.set(chunk.value, size);
    size += chunk.value.byteLength;
  }
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size))) as unknown;
  return parseCrawlerIpFeed(json);
}

export function createCrawlerIpVerifier(opts?: {
  fetcher?: FetchLike;
  now?: () => number;
}) {
  const fetcher = opts?.fetcher ?? fetch;
  const now = opts?.now ?? Date.now;
  const cache = new Map<string, { until: number; ranges: Promise<ParsedCidr[] | null> }>();

  return async (input: {
    clientIp: string | null;
    agent: string;
  }): Promise<CrawlerVerificationStatus> => {
    const url = CRAWLER_VERIFICATION_FEEDS.get(input.agent);
    if (!url || !input.clientIp) return "unverified";
    const ip = canonicalizeIp(input.clientIp);
    if (!ip || ip.includes("%")) return "unverified";

    const currentMs = now();
    let entry = cache.get(url);
    if (!entry || entry.until <= currentMs) {
      const rangesPromise = fetchCrawlerRanges(url, fetcher).catch(() => null);
      const nextEntry = { until: currentMs + FEED_CACHE_TTL_MS, ranges: rangesPromise };
      cache.set(url, nextEntry);
      entry = nextEntry;
      const loaded = await rangesPromise;
      if (!loaded) {
        nextEntry.until = now() + FEED_ERROR_RETRY_MS;
      }
    }

    const ranges = await entry.ranges;
    if (!ranges) return "unverified";
    return isIpInCidrs(ip, ranges, { unwrapMappedIpv4: false }) ? "ip_verified" : "unverified";
  };
}
