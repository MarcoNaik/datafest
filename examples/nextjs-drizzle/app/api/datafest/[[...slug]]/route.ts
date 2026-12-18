import type { NextRequest } from "next/server";
import type { TransportMeta } from "@datafest/core";
import { datafestHandler } from "../../../../lib/datafest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ slug?: string[] }>;
};

function resolvePlatformIngress(): TransportMeta["trustedPlatformIngress"] | undefined {
  const explicit = process.env.DATAFEST_PLATFORM_INGRESS?.trim();
  if (explicit === "vercel" || explicit === "cloudflare" || explicit === "convex") {
    return explicit;
  }
  if (process.env.VERCEL === "1") return "vercel";
  if (process.env.CF_PAGES === "1") return "cloudflare";
  return undefined;
}

async function handle(request: NextRequest, context: RouteContext): Promise<Response> {
  const { slug } = await context.params;
  const url = new URL(request.url);
  if (!slug || slug.length === 0) {
    url.pathname = "/api/health";
  } else if (slug[0] === "js") {
    url.pathname = `/${slug.join("/")}`;
  } else {
    url.pathname = `/api/${slug.join("/")}`;
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  const forwarded = new Request(url.toString(), {
    method,
    headers: request.headers,
    body,
  });

  const maybeIp = (request as NextRequest & { ip?: string }).ip ?? null;
  return await datafestHandler(forwarded, {
    remoteAddress: maybeIp,
    trustedPlatformIngress: resolvePlatformIngress(),
  });
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
