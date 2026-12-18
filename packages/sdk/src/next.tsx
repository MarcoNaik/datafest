import Script, { type ScriptProps } from "next/script";
import { scriptAssets, type ScriptAssetName } from "./assets";
import {
  trackAICrawlerRequest,
  type CrawlerTrackerOptions,
  type ExecutionContextLike,
} from "./crawler";
import { NextPageviewTracker, type NextPageviewTrackerProps } from "./nextClient";

export { NextPageviewTracker, type NextPageviewTrackerProps };

export type DataFestScriptProps = {
  websiteId: string;
  domain?: string;
  allowedHostnames?: string | readonly string[];
  apiUrl?: string;
  allowLocalhost?: boolean;
  allowFileProtocol?: boolean;
  debug?: boolean;
  disableConsole?: boolean;
  disablePayments?: boolean;
  hash?: boolean;
  cookieless?: boolean;
  src?: string;
  baseUrl?: string;
  strategy?: ScriptProps["strategy"];
  id?: string;
  nonce?: string;
  includeQueueSnippet?: boolean;
  onLoad?: ScriptProps["onLoad"];
  onReady?: ScriptProps["onReady"];
  onError?: ScriptProps["onError"];
};

export function DataFestScript({
  websiteId,
  domain,
  allowedHostnames,
  apiUrl,
  allowLocalhost,
  allowFileProtocol,
  debug,
  disableConsole,
  disablePayments,
  hash,
  cookieless,
  src,
  baseUrl,
  strategy = "afterInteractive",
  id = "datafest-tracker",
  nonce,
  includeQueueSnippet = true,
  onLoad,
  onReady,
  onError,
}: DataFestScriptProps) {
  const variant: ScriptAssetName = cookieless
    ? "script.cookieless.js"
    : hash
      ? "script.hash.js"
      : "script.js";
  const trimmedBase = baseUrl?.trim();
  const prefix = trimmedBase ? trimmedBase.replace(/\/+$/, "") : "";
  const resolvedSrc = src ?? `${prefix}/js/${variant}`;
  const resolvedApiUrl = apiUrl ?? (prefix ? `${prefix}/events` : undefined);
  const allowedList = Array.isArray(allowedHostnames)
    ? allowedHostnames.join(",")
    : allowedHostnames;

  return (
    <>
      {includeQueueSnippet ? (
        <Script
          id="datafest-queue"
          strategy="beforeInteractive"
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html:
              "window.datafest=window.datafest||function(){(window.datafest.q=window.datafest.q||[]).push(arguments)};",
          }}
        />
      ) : null}
      <Script
        id={id}
        src={resolvedSrc}
        strategy={strategy}
        defer
        nonce={nonce}
        data-website-id={websiteId}
        {...(domain ? { "data-domain": domain } : {})}
        {...(allowedList ? { "data-allowed-hostnames": allowedList } : {})}
        {...(resolvedApiUrl ? { "data-api-url": resolvedApiUrl } : {})}
        {...(allowLocalhost ? { "data-allow-localhost": "true" } : {})}
        {...(allowFileProtocol ? { "data-allow-file-protocol": "true" } : {})}
        {...(debug ? { "data-debug": "true" } : {})}
        {...(disableConsole ? { "data-disable-console": "true" } : {})}
        {...(disablePayments ? { "data-disable-payments": "true" } : {})}
        onLoad={onLoad}
        onReady={onReady}
        onError={onError}
      />
    </>
  );
}

export type DataFestProxyOptions = {
  targetOrigin?: string;
  upstreamUrl?: string;
  scriptAssets?: Record<ScriptAssetName, string>;
  serveLocalAssets?: boolean;
  stripPrefix?: string;
  botToken?: string;
  apiKey?: string;
  authorizeRequest?: (request: Request, upstreamPath: string) => boolean | Promise<boolean>;
  crawlerTracking?: CrawlerTrackerOptions;
  fetcher?: typeof fetch;
  timeoutMs?: number;
};

const FORWARDED_REQUEST_HEADERS = [
  "x-vercel-forwarded-for",
  "cf-connecting-ip",
  "x-forwarded-for",
  "x-real-ip",
  "user-agent",
  "accept",
  "accept-language",
  "referer",
  "origin",
  "sec-fetch-site",
  "sec-fetch-dest",
  "cookie",
  "content-type",
  "authorization",
  "idempotency-key",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
  "x-api-key",
  "x-datafest-token",
  "x-public-password",
  "x-share-token",
  "stripe-signature",
  "polar-signature",
  "paddle-signature",
  "webhook-id",
  "webhook-timestamp",
  "webhook-signature",
  "x-webhook-signature",
  "x-webhook-timestamp",
  "x-webhook-id",
  "x-datafest-signature",
  "x-signature",
  "x-square-hmacsha256-signature",
  "x-shopify-hmac-sha256",
  "x-shopify-topic",
  "x-wc-webhook-signature",
  "x-wc-webhook-topic",
] as const;

const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "www-authenticate",
  "mcp-session-id",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "retry-after",
  "location",
] as const;

function resolveScriptAssetName(pathname: string): ScriptAssetName | null {
  if (pathname.endsWith("/script.hash.js")) return "script.hash.js";
  if (pathname.endsWith("/script.cookieless.js")) return "script.cookieless.js";
  if (pathname.endsWith("/script.js")) return "script.js";
  return null;
}

function normalizeUpstreamPath(pathname: string, stripPrefix?: string): string {
  const cleanPrefix = stripPrefix?.trim().replace(/\/+$/, "");
  const stripped =
    cleanPrefix && (pathname === cleanPrefix || pathname.startsWith(`${cleanPrefix}/`))
      ? pathname.slice(cleanPrefix.length) || "/"
      : pathname;
  const normalized = stripped.startsWith("/") ? stripped : `/${stripped}`;
  if (normalized.startsWith("/.well-known/")) return normalized;
  if (normalized.startsWith("/api/")) return normalized;
  if (
    normalized === "/health" ||
    normalized === "/mcp" ||
    normalized.startsWith("/mcp/") ||
    normalized === "/v1" ||
    normalized.startsWith("/v1/") ||
    normalized === "/webhooks" ||
    normalized.startsWith("/webhooks/") ||
    normalized === "/dashboard" ||
    normalized.startsWith("/dashboard/") ||
    normalized === "/oauth" ||
    normalized.startsWith("/oauth/")
  ) {
    return `/api${normalized}`;
  }
  const asset = resolveScriptAssetName(normalized);
  if (asset) return `/js/${asset}`;
  if (normalized.startsWith("/js/")) return normalized;
  if (normalized.endsWith("/events")) return "/api/events";
  if (normalized.endsWith("/goal")) return "/api/goal";
  if (normalized.endsWith("/ai-crawls")) return "/api/ai-crawls";
  if (normalized.endsWith("/crawler")) return "/api/crawler";
  return normalized;
}

export type DataFestProxyHandler = ((
  request: Request,
  context?: ExecutionContextLike,
) => Promise<Response>) & {
  GET: (request: Request, context?: ExecutionContextLike) => Promise<Response>;
  POST: (request: Request, context?: ExecutionContextLike) => Promise<Response>;
  PUT: (request: Request, context?: ExecutionContextLike) => Promise<Response>;
  PATCH: (request: Request, context?: ExecutionContextLike) => Promise<Response>;
  DELETE: (request: Request, context?: ExecutionContextLike) => Promise<Response>;
  OPTIONS: (request: Request) => Promise<Response>;
  handle: (request: Request, context?: ExecutionContextLike) => Promise<Response>;
};

export function createDataFestProxy(options: DataFestProxyOptions = {}): DataFestProxyHandler {
  const rawTarget = options.targetOrigin ?? options.upstreamUrl;
  const targetOrigin = rawTarget?.trim().replace(/\/+$/, "");
  const assets = options.scriptAssets ?? scriptAssets;
  const fetcher =
    options.fetcher ?? (typeof fetch !== "undefined" ? fetch.bind(globalThis) : undefined);
  const timeoutMs = Math.max(500, options.timeoutMs ?? 5_000);

  const handle = async (
    request: Request,
    context?: ExecutionContextLike,
  ): Promise<Response> => {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": request.headers.get("origin") ?? "*",
          "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, Idempotency-Key",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    if (options.crawlerTracking && (method === "GET" || method === "HEAD")) {
      void trackAICrawlerRequest(request, context ?? {}, options.crawlerTracking);
    }

    if (method === "GET") {
      const assetName = resolveScriptAssetName(url.pathname);
      if (assetName && (options.serveLocalAssets || !targetOrigin)) {
        const body = assets[assetName];
        if (!body) {
          return new Response("Script asset not built", { status: 404 });
        }
        return new Response(body, {
          status: 200,
          headers: {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
    }

    if (!targetOrigin || !fetcher) {
      return Response.json(
        { error: "DataFest proxy targetOrigin is not configured." },
        { status: 400 },
      );
    }

    if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return Response.json({ error: "Method not allowed." }, { status: 405 });
    }

    const upstreamPath = normalizeUpstreamPath(url.pathname, options.stripPrefix);
    const upstreamUrl = `${targetOrigin}${upstreamPath}${url.search}`;
    const headers = new Headers();
    for (const key of FORWARDED_REQUEST_HEADERS) {
      const val = request.headers.get(key);
      if (val) headers.set(key, val);
    }
    if (url.host) headers.set("x-forwarded-host", url.host);
    if (url.protocol) headers.set("x-forwarded-proto", url.protocol.slice(0, -1));

    const wantsBotToken =
      (upstreamPath === "/api/crawler" || upstreamPath === "/api/ai-crawls") &&
      Boolean(options.botToken) &&
      !headers.has("authorization");
    const wantsApiKey =
      upstreamPath.startsWith("/api/v1/") &&
      Boolean(options.apiKey) &&
      !headers.has("authorization");

    if (wantsBotToken || wantsApiKey) {
      if (options.authorizeRequest) {
        const authorized = await options.authorizeRequest(request, upstreamPath);
        if (!authorized) {
          return Response.json({ error: "Unauthorized." }, { status: 401 });
        }
        if (wantsBotToken && options.botToken) {
          headers.set("authorization", `Bearer ${options.botToken}`);
        } else if (wantsApiKey && options.apiKey) {
          headers.set("authorization", `Bearer ${options.apiKey}`);
        }
      }
    }

    const body =
      method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined;

    const upstreamResponse = await fetcher(upstreamUrl, {
      method,
      headers,
      body,
      redirect: "error",
      ...(signal ? { signal } : {}),
    });

    const responseHeaders = new Headers();
    for (const key of FORWARDED_RESPONSE_HEADERS) {
      const value = upstreamResponse.headers.get(key);
      if (value) responseHeaders.set(key, value);
    }
    const headersWithCookies = upstreamResponse.headers as Headers & {
      getSetCookie?: () => string[];
    };
    const setCookies =
      typeof headersWithCookies.getSetCookie === "function"
        ? headersWithCookies.getSetCookie()
        : [];
    if (setCookies.length > 0) {
      for (const cookie of setCookies) {
        responseHeaders.append("set-cookie", cookie);
      }
    } else {
      const setCookie = upstreamResponse.headers.get("set-cookie");
      if (setCookie) responseHeaders.set("set-cookie", setCookie);
    }

    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: responseHeaders,
    });
  };

  return Object.assign(handle, {
    GET: handle,
    POST: handle,
    PUT: handle,
    PATCH: handle,
    DELETE: handle,
    OPTIONS: (request: Request) => handle(request),
    handle,
  });
}
