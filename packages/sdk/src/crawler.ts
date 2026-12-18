import { sanitizePath } from "@datafest/core/contracts";
import {
  CRAWLERS,
  CRAWLER_VERIFICATION_FEEDS,
  canonicalizeIp,
  classifyCrawler,
  createCrawlerIpVerifier,
  detectIpFamily,
  extractClientIp,
  formatIpv4,
  formatIpv6,
  ipMatchesCidr,
  isCrawlerDiscoveryPath,
  isIpInCidrs,
  isTrackableCrawlerPath,
  parseCidr,
  parseCrawlerIpFeed,
  parseCrawlerRequest,
  parseIpv4,
  parseIpv6,
  parseTrustedProxies,
  unwrapMappedIpv4,
  type CrawlerClassification,
  type FetchLike,
  type ParsedCidr,
  type TrustedProxyConfig,
} from "@datafest/core/crawler";
import type { CrawlerVerifier } from "@datafest/core/seams";
import type { CrawlerVerificationStatus, TransportMeta } from "@datafest/core/types";

export {
  CRAWLERS,
  CRAWLER_VERIFICATION_FEEDS,
  canonicalizeIp,
  classifyCrawler,
  createCrawlerIpVerifier,
  detectIpFamily,
  extractClientIp,
  formatIpv4,
  formatIpv6,
  ipMatchesCidr,
  isCrawlerDiscoveryPath,
  isIpInCidrs,
  isTrackableCrawlerPath,
  parseCidr,
  parseCrawlerIpFeed,
  parseCrawlerRequest,
  parseIpv4,
  parseIpv6,
  parseTrustedProxies,
  unwrapMappedIpv4,
  type CrawlerClassification,
  type FetchLike,
  type ParsedCidr,
  type TrustedProxyConfig,
};

export type DetectCrawlerOptions = {
  allowedHostnames?: readonly string[];
  allowAllHostnames?: boolean;
  publicOrigin?: string;
  disableAnswerFetch?: boolean;
  disableSearchCrawlers?: boolean;
  disableTrainingCrawlers?: boolean;
  disableOtherCrawlers?: boolean;
};

export type DetectedCrawlerRequest = {
  eventId: string;
  occurredAt: string;
  hostname: string;
  path: string;
  href: string;
  userAgent: string;
  crawler: CrawlerClassification;
  verification: "unverified";
};

export type VerifyCrawlerRequestOptions = {
  agent?: string;
  trustProxyHeaders?: boolean;
  trustedProxies?: string | readonly string[] | TrustedProxyConfig | null;
  transportMeta?: TransportMeta;
  fetcher?: FetchLike;
  now?: () => number;
  verifier?: CrawlerVerifier;
};

export type VerifyCrawlerRequestResult = {
  detected: CrawlerClassification | null;
  clientIp: string | null;
  verification: CrawlerVerificationStatus;
};

export type CrawlerTrackerOptions = DetectCrawlerOptions & {
  websiteId?: string;
  apiUrl?: string;
  authToken?: string;
  trustProxyHeaders?: boolean;
  trustedProxies?: string | readonly string[] | TrustedProxyConfig | null;
  transportMeta?: TransportMeta;
  timeoutMs?: number;
  fetcher?: FetchLike;
};

export type ExecutionContextLike = {
  waitUntil?(promise: Promise<unknown>): void;
};

const KNOWN_CRAWLER_AGENTS = new Set<string>(CRAWLERS.map((entry) => entry[1]));

function resolveRequestUrl(requestUrl: string, publicOrigin?: string): URL | null {
  try {
    const parsed = new URL(requestUrl);
    if (!publicOrigin) return parsed;
    const originUrl = new URL(publicOrigin);
    return new URL(`${parsed.pathname}${parsed.search}`, originUrl.origin);
  } catch {
    return null;
  }
}

function isCategoryDisabled(
  category: CrawlerClassification["category"],
  opts?: DetectCrawlerOptions,
): boolean {
  if (!opts) return false;
  if (category === "answer_fetch" && opts.disableAnswerFetch) return true;
  if (category === "search_index" && opts.disableSearchCrawlers) return true;
  if (category === "training" && opts.disableTrainingCrawlers) return true;
  if (category === "ai_crawler" && opts.disableOtherCrawlers) return true;
  return false;
}

export function detectCrawler(userAgent: string): CrawlerClassification | null;
export function detectCrawler(
  request: Request,
  opts?: DetectCrawlerOptions,
): DetectedCrawlerRequest | null;
export function detectCrawler(
  input: string | Request,
  opts?: DetectCrawlerOptions,
): CrawlerClassification | DetectedCrawlerRequest | null {
  if (typeof input === "string") {
    return classifyCrawler(input);
  }
  if (!["GET", "HEAD"].includes(input.method)) return null;
  const resolved = resolveRequestUrl(input.url, opts?.publicOrigin);
  if (!resolved) return null;
  const hostname = resolved.hostname.toLowerCase();
  if (!opts?.allowAllHostnames && opts?.allowedHostnames) {
    const allowed = opts.allowedHostnames.map((h) => h.trim().toLowerCase());
    if (!allowed.includes(hostname)) return null;
  }
  if (!isTrackableCrawlerPath(resolved.pathname, input.headers.get("sec-fetch-dest"))) {
    return null;
  }
  const userAgent = input.headers.get("user-agent") ?? "";
  const crawler = classifyCrawler(userAgent);
  if (!crawler || isCategoryDisabled(crawler.category, opts)) return null;
  const cleanPath = sanitizePath(resolved.pathname);
  return {
    eventId: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
    hostname,
    path: cleanPath,
    href: `${resolved.origin}${cleanPath}`,
    userAgent,
    crawler,
    verification: "unverified",
  };
}

export function createCrawlerVerifier(opts?: {
  fetcher?: FetchLike;
  now?: () => number;
}): CrawlerVerifier {
  const ipVerifier = createCrawlerIpVerifier(opts);
  return async (input: {
    clientIp: string | null;
    agent: string;
  }): Promise<CrawlerVerificationStatus> => {
    if (!CRAWLER_VERIFICATION_FEEDS.has(input.agent)) {
      return KNOWN_CRAWLER_AGENTS.has(input.agent) ? "user_agent_only" : "unverified";
    }
    return ipVerifier(input);
  };
}

const defaultCrawlerVerifier = createCrawlerVerifier();

export async function verifyCrawlerRequest(
  request: Request,
  opts?: VerifyCrawlerRequestOptions,
): Promise<VerifyCrawlerRequestResult> {
  const clientIp = extractClientIp(request, {
    trustProxyHeaders: opts?.trustProxyHeaders ?? false,
    trustedProxies: opts?.trustedProxies,
    transportMeta: opts?.transportMeta,
  });
  const detected = opts?.agent
    ? classifyCrawler(opts.agent)
    : classifyCrawler(request.headers.get("user-agent") ?? "");
  if (!detected) {
    return { detected: null, clientIp, verification: "unverified" };
  }
  const verifier =
    opts?.verifier ??
    (opts?.fetcher || opts?.now
      ? createCrawlerVerifier({ fetcher: opts.fetcher, now: opts.now })
      : defaultCrawlerVerifier);
  const verification = await verifier({ clientIp, agent: detected.agent });
  return { detected, clientIp, verification };
}

function isExecutionContext(value: unknown): value is ExecutionContextLike {
  return (
    value !== null &&
    typeof value === "object" &&
    "waitUntil" in value &&
    typeof (value as ExecutionContextLike).waitUntil === "function"
  );
}

async function dispatchCrawlerTelemetry(
  request: Request,
  statusCode: number | undefined,
  opts: CrawlerTrackerOptions,
): Promise<boolean> {
  const detected = detectCrawler(request, opts);
  if (!detected) return false;

  const clientIp = extractClientIp(request, {
    trustProxyHeaders: opts.trustProxyHeaders ?? false,
    trustedProxies: opts.trustedProxies,
    transportMeta: opts.transportMeta,
  });
  const fetcher =
    opts.fetcher ?? (typeof fetch !== "undefined" ? fetch.bind(globalThis) : undefined);
  if (!fetcher) return false;

  const targetUrl = opts.apiUrl ?? "/api/crawler";
  const payload = {
    eventId: detected.eventId,
    occurredAt: detected.occurredAt,
    ...(opts.websiteId ? { websiteId: opts.websiteId } : {}),
    domain: detected.hostname,
    hostname: detected.hostname,
    path: detected.path,
    href: detected.href,
    userAgent: detected.userAgent,
    ...(clientIp ? { clientIp } : {}),
    ...(statusCode !== undefined ? { statusCode } : {}),
    ai: {
      userAgent: detected.userAgent,
      ...(clientIp ? { ip: clientIp } : {}),
      ...(statusCode !== undefined ? { statusCode } : {}),
      source: "server_middleware",
    },
  };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts.authToken) {
    headers.Authorization = `Bearer ${opts.authToken}`;
  }

  try {
    const timeout = Math.max(100, opts.timeoutMs ?? 1000);
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeout)
        : undefined;
    const response = await fetcher(targetUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      redirect: "error",
      ...(signal ? { signal } : {}),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function trackAICrawlerRequest(
  request: Request,
  ctxOrOpts: ExecutionContextLike | CrawlerTrackerOptions,
  maybeOpts?: CrawlerTrackerOptions,
): Promise<boolean> {
  const ctx = isExecutionContext(ctxOrOpts) ? ctxOrOpts : undefined;
  const opts = isExecutionContext(ctxOrOpts) ? (maybeOpts ?? {}) : ctxOrOpts;
  const work = dispatchCrawlerTelemetry(request, undefined, opts);
  if (ctx?.waitUntil) {
    ctx.waitUntil(work);
  }
  return work;
}

export function trackAICrawlerResponse(
  request: Request,
  response: Response,
  ctxOrOpts: ExecutionContextLike | CrawlerTrackerOptions,
  maybeOpts?: CrawlerTrackerOptions,
): Promise<boolean> {
  const ctx = isExecutionContext(ctxOrOpts) ? ctxOrOpts : undefined;
  const opts = isExecutionContext(ctxOrOpts) ? (maybeOpts ?? {}) : ctxOrOpts;
  const work = dispatchCrawlerTelemetry(request, response.status, opts);
  if (ctx?.waitUntil) {
    ctx.waitUntil(work);
  }
  return work;
}

export function withAICrawlerTracking<Env = unknown>(
  handler: (
    request: Request,
    env: Env,
    ctx: ExecutionContextLike,
  ) => Promise<Response> | Response,
  opts: CrawlerTrackerOptions,
): (request: Request, env: Env, ctx: ExecutionContextLike) => Promise<Response> {
  return async (request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> => {
    const response = await handler(request, env, ctx);
    void trackAICrawlerResponse(request, response, ctx, opts);
    return response;
  };
}

export type ExpressLikeRequest = {
  method?: string;
  originalUrl?: string;
  url?: string;
  protocol?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
};

export type ExpressLikeResponse = {
  statusCode?: number;
  on(event: "finish", listener: () => void): void;
};

export function createExpressAICrawlerMiddleware(opts: CrawlerTrackerOptions) {
  return (
    req: ExpressLikeRequest,
    res: ExpressLikeResponse,
    next: () => void,
  ): void => {
    res.on("finish", () => {
      const headers = new Headers();
      for (const [key, val] of Object.entries(req.headers)) {
        if (typeof val === "string") headers.set(key, val);
        else if (Array.isArray(val)) headers.set(key, val.join(", "));
      }
      const host = headers.get("host") ?? "localhost";
      const protocol = req.protocol || "https";
      const rawPath = req.originalUrl || req.url || "/";
      let webRequest: Request;
      try {
        webRequest = new Request(`${protocol}://${host}${rawPath}`, {
          method: req.method || "GET",
          headers,
        });
      } catch {
        return;
      }
      const mergedOpts: CrawlerTrackerOptions = {
        ...opts,
        transportMeta: opts.transportMeta ?? {
          remoteAddress: req.socket?.remoteAddress ?? null,
        },
      };
      void dispatchCrawlerTelemetry(webRequest, res.statusCode, mergedOpts);
    });
    next();
  };
}

export function createCrawlerTracker(baseOpts: CrawlerTrackerOptions = {}) {
  return {
    detect: (input: string | Request, overrides?: DetectCrawlerOptions) =>
      typeof input === "string"
        ? detectCrawler(input)
        : detectCrawler(input, { ...baseOpts, ...overrides }),
    verify: (request: Request, overrides?: VerifyCrawlerRequestOptions) =>
      verifyCrawlerRequest(request, {
        trustProxyHeaders: baseOpts.trustProxyHeaders,
        trustedProxies: baseOpts.trustedProxies,
        transportMeta: baseOpts.transportMeta,
        fetcher: baseOpts.fetcher,
        ...overrides,
      }),
    trackRequest: (request: Request, ctx?: ExecutionContextLike) =>
      trackAICrawlerRequest(request, ctx ?? {}, baseOpts),
    trackResponse: (request: Request, response: Response, ctx?: ExecutionContextLike) =>
      trackAICrawlerResponse(request, response, ctx ?? {}, baseOpts),
  };
}
