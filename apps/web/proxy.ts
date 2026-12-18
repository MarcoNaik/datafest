import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import type { TransportMeta } from "@datafest/core";
import { detectCrawler, trackAICrawlerRequest } from "@datafest/sdk/crawler";

function resolvePlatformIngress(): TransportMeta["trustedPlatformIngress"] | undefined {
  const explicit = process.env.DATAFEST_PLATFORM_INGRESS;
  if (explicit === "vercel" || explicit === "cloudflare" || explicit === "convex") {
    return explicit;
  }
  if (process.env.VERCEL === "1") return "vercel";
  if (process.env.CF_PAGES === "1") return "cloudflare";
  return undefined;
}

function buildCrawlerTargetUrl(request: NextRequest): string {
  const internalBase = process.env.DATAFEST_INTERNAL_URL?.trim();
  if (internalBase) {
    return `${internalBase.replace(/\/+$/, "")}/api/crawler`;
  }
  return new URL("/api/crawler", request.url).toString();
}

export function proxy(request: NextRequest, event?: NextFetchEvent) {
  const detected = detectCrawler(request, { allowAllHostnames: true });
  if (detected) {
    const trustedPlatformIngress = resolvePlatformIngress();
    const transportMeta: TransportMeta | undefined = trustedPlatformIngress
      ? { remoteAddress: null, trustedPlatformIngress }
      : undefined;
    const websiteId = process.env.DATAFEST_WEBSITE_ID?.trim() || undefined;
    const authToken = process.env.DATAFEST_BOT_TOKEN?.trim() || undefined;
    const work = trackAICrawlerRequest(request, event ?? {}, {
      allowAllHostnames: true,
      apiUrl: buildCrawlerTargetUrl(request),
      websiteId,
      authToken,
      trustProxyHeaders: process.env.DATAFEST_TRUST_PROXY_HEADERS === "true",
      trustedProxies: process.env.DATAFEST_TRUSTED_PROXIES,
      transportMeta,
      timeoutMs: 1200,
    });
    if (event?.waitUntil) {
      event.waitUntil(work);
    } else {
      void work;
    }
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api/webhooks|api/dashboard/imports|_next/static|_next/image|favicon.ico).*)"],
};
