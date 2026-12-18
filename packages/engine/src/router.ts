import type { TransportMeta } from "@datafest/core";
import { createHttpError } from "./crypto";
import { handleAdminRestApi } from "./routerAdmin";
import { handleAnalyticsRestApi } from "./routerAnalytics";
import { handleDashboardBff } from "./routerDashboard";
import { handleManagementRestApi } from "./routerManagement";
import { handleOAuthAndMcpRoutes } from "./routerOAuth";
import {
  handleIngestCrawler,
  handleIngestEvents,
  handleIngestGoal,
  handlePaymentWebhook,
  handlePublicRestApi,
  handleScriptAssetRoute,
} from "./routerPublic";
import {
  corsHeaders,
  createEngineContext,
  handleErrorResponse,
  jsonResponse,
  type DataFestHandlerDeps,
} from "./routerShared";

export type { DataFestHandlerDeps } from "./routerShared";

export type DataFestFetchHandler = (
  req: Request,
  transportMeta?: TransportMeta,
) => Promise<Response>;

export function createDataFestHandler(deps: DataFestHandlerDeps): DataFestFetchHandler {
  const ctx = createEngineContext(deps);

  return async (req: Request, transportMeta?: TransportMeta): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(req.headers.get("origin")),
      });
    }

    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      return handleErrorResponse(createHttpError("Malformed request URL.", 400, "invalid_url"));
    }

    const pathname = url.pathname;

    if (req.method === "GET") {
      const scriptRes = await handleScriptAssetRoute(ctx, pathname);
      if (scriptRes) return scriptRes;
    }

    if (pathname === "/api/events" && req.method === "POST") {
      return handleIngestEvents(ctx, req, transportMeta);
    }

    if (pathname === "/api/goal" && req.method === "POST") {
      return handleIngestGoal(ctx, req, transportMeta);
    }

    if ((pathname === "/api/crawler" || pathname === "/api/ai-crawls") && req.method === "POST") {
      return handleIngestCrawler(ctx, req, transportMeta);
    }

    if (pathname.startsWith("/api/webhooks/payments/") && req.method === "POST") {
      const provider = decodeURIComponent(
        pathname.slice("/api/webhooks/payments/".length),
      ).trim();
      return handlePaymentWebhook(ctx, req, provider);
    }

    const oauthOrMcpRes = await handleOAuthAndMcpRoutes(ctx, req, url, transportMeta);
    if (oauthOrMcpRes) return oauthOrMcpRes;

    const dashboardRes = await handleDashboardBff(ctx, req, url);
    if (dashboardRes) return dashboardRes;

    const managementRes = await handleManagementRestApi(ctx, req, url);
    if (managementRes) return managementRes;

    const adminRes = await handleAdminRestApi(ctx, req, url);
    if (adminRes) return adminRes;

    const analyticsRes = await handleAnalyticsRestApi(ctx, req, url);
    if (analyticsRes) return analyticsRes;

    const publicRestRes = await handlePublicRestApi(ctx, req, url);
    if (publicRestRes) return publicRestRes;

    if (pathname === "/api/health" && req.method === "GET") {
      const ping = await ctx.store.ping();
      return jsonResponse({ ok: ping.ok, dialect: ping.dialect });
    }

    return jsonResponse(
      {
        status: "error",
        error: `Route not found: ${req.method} ${pathname}`,
        code: "not_found",
      },
      404,
    );
  };
}
