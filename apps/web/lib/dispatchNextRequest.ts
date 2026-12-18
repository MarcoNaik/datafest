import type { NextRequest } from "next/server";
import type { TransportMeta } from "@datafest/core";
import { dispatchDataFestApiRequest } from "./serverHandler";

function resolvePlatformIngress(): TransportMeta["trustedPlatformIngress"] | undefined {
  const explicit = process.env.DATAFEST_PLATFORM_INGRESS?.trim();
  if (explicit === "vercel" || explicit === "cloudflare" || explicit === "convex") {
    return explicit;
  }
  if (process.env.VERCEL === "1") return "vercel";
  if (process.env.CF_PAGES === "1") return "cloudflare";
  return undefined;
}

function buildEffectiveRequest(request: NextRequest, pathnameOverride?: string): Request {
  const url = new URL(request.url);
  if (url.hostname === "0.0.0.0") {
    const headerHost = request.headers.get("host")?.trim();
    if (headerHost) {
      url.host = headerHost;
    }
  }
  if (pathnameOverride) {
    url.pathname = pathnameOverride;
  }
  const resolved = url.toString();
  if (resolved === request.url) {
    return request;
  }
  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
  };
  if (hasBody && request.body) {
    init.body = request.body;
    init.duplex = "half";
  }
  return new Request(resolved, init);
}

export async function dispatchNextRequest(
  request: NextRequest,
  pathnameOverride?: string,
): Promise<Response> {
  const maybeWithIp = request as NextRequest & { ip?: string };
  const meta: TransportMeta = {
    remoteAddress: typeof maybeWithIp.ip === "string" ? maybeWithIp.ip : null,
    trustedPlatformIngress: resolvePlatformIngress(),
  };

  try {
    const effective = buildEffectiveRequest(request, pathnameOverride);
    return await dispatchDataFestApiRequest(effective, meta);
  } catch (err) {
    console.error("Unhandled DataFest API dispatch error:", err);
    return new Response(
      JSON.stringify({ status: "error", error: "Internal server error.", code: "internal_error" }),
      {
        status: 500,
        headers: { "content-type": "application/json; charset=utf-8" },
      },
    );
  }
}
