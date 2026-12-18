import {
  assertValidTokenScopes,
  minorToMajor,
  type TransportMeta,
} from "@datafest/core";
import { queryFunnelWithFx, queryReportWindowWithFx } from "./fx";
import {
  createHttpError,
  randomBase64Url,
  randomUuid,
  requireCurrencyCode,
  sha256Base64Url,
  sha256Hex,
  timingSafeEqualStrings,
} from "./crypto";
import {
  assertPermission,
  authenticateBearerToken,
  generateOpaqueApiKey,
  handleAuthorizedError,
  handleErrorResponse,
  jsonResponse,
  parseJsonRecord,
  readBodyTextLimited,
  readJsonBody,
  requireDashboardOperator,
  resolveAuthorizedWebsiteForToken,
  resolvePeriodWindowMs,
  type EngineContext,
} from "./routerShared";

const ALL_OAUTH_SCOPES = [
  "analytics:read",
  "visitors:read",
  "visitors:details",
  "goals:read",
  "goals:write",
  "identify:write",
  "payments:read",
  "payments:write",
  "websites:read",
  "websites:write",
  "funnels:read",
  "funnels:write",
  "notes:read",
  "notes:write",
  "alerts:read",
  "alerts:write",
  "access-tokens:read",
  "access-tokens:write",
  "account:read",
  "account:write",
  "offline_access",
];

function isValidOAuthRedirectUri(rawUri: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    return false;
  }
  if (parsed.hash) return false;
  if (parsed.protocol === "https:") return true;
  if (
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]")
  ) {
    return true;
  }
  return false;
}

function getBaseOrigin(ctx: EngineContext, req: Request, url: URL): string {
  return (ctx.deps.publicBaseUrl ?? url.origin).replace(/\/+$/, "");
}

function validateOAuthRequestedScopes(rawScopes: readonly string[]): string[] {
  if (rawScopes.length === 0) {
    throw createHttpError("At least one valid OAuth scope is required.", 400, "invalid_scope");
  }
  try {
    return assertValidTokenScopes(rawScopes, { allowlist: ALL_OAUTH_SCOPES });
  } catch (err) {
    throw createHttpError(
      err instanceof Error ? err.message : "Invalid OAuth scope.",
      400,
      "invalid_scope",
    );
  }
}

function assertOAuthAuthorizeCsrf(ctx: EngineContext, req: Request, url: URL): void {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!ct.includes("application/json")) {
    throw createHttpError(
      "OAuth consent submission requires application/json.",
      403,
      "csrf_failed",
    );
  }
  const fetchSite = (req.headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw createHttpError("Cross-site OAuth authorization is forbidden.", 403, "csrf_failed");
  }
  const expectedOrigin = new URL(getBaseOrigin(ctx, req, url)).origin;
  const originHeader = req.headers.get("origin");
  const refererHeader = req.headers.get("referer");
  if (originHeader === null && refererHeader === null) {
    throw createHttpError(
      "Missing Origin or Referer header on OAuth authorization.",
      403,
      "csrf_failed",
    );
  }
  if (originHeader !== null) {
    let parsedOrigin: string;
    try {
      parsedOrigin = new URL(originHeader).origin;
    } catch {
      throw createHttpError("Invalid Origin header.", 403, "csrf_failed");
    }
    if (parsedOrigin !== expectedOrigin) {
      throw createHttpError("Origin mismatch on OAuth authorization.", 403, "csrf_failed");
    }
  }
  if (refererHeader !== null) {
    let parsedRefererOrigin: string;
    try {
      parsedRefererOrigin = new URL(refererHeader).origin;
    } catch {
      throw createHttpError("Invalid Referer header.", 403, "csrf_failed");
    }
    if (parsedRefererOrigin !== expectedOrigin) {
      throw createHttpError("Referer mismatch on OAuth authorization.", 403, "csrf_failed");
    }
  }
}

function parseJsonStringList(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

async function parseTokenFormOrJson(req: Request): Promise<Record<string, string>> {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  const raw = await readBodyTextLimited(req, 16_384);
  if (ct.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(raw);
    const out: Record<string, string> = {};
    for (const [k, v] of params.entries()) out[k] = v;
    return out;
  }
  const json = JSON.parse(raw || "{}") as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(json)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

export async function handleOAuthAndMcpRoutes(
  ctx: EngineContext,
  req: Request,
  url: URL,
  transportMeta?: TransportMeta,
): Promise<Response | null> {
  const path = url.pathname;
  const method = req.method;

  if (
    method === "GET" &&
    (path === "/.well-known/oauth-protected-resource" ||
      path.startsWith("/.well-known/oauth-protected-resource/"))
  ) {
    const origin = getBaseOrigin(ctx, req, url);
    return jsonResponse({
      resource: `${origin}/api/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      scopes_supported: ALL_OAUTH_SCOPES,
    });
  }

  if (
    method === "GET" &&
    (path === "/.well-known/oauth-authorization-server" ||
      path === "/.well-known/openid-configuration")
  ) {
    const origin = getBaseOrigin(ctx, req, url);
    return jsonResponse({
      issuer: origin,
      authorization_endpoint: `${origin}/api/oauth/authorize`,
      token_endpoint: `${origin}/api/oauth/token`,
      registration_endpoint: `${origin}/api/oauth/register`,
      scopes_supported: ALL_OAUTH_SCOPES,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    });
  }

  if (path === "/api/oauth/register" && method === "POST") {
    try {
      const now = ctx.nowMs();
      const body = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
      const rawUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      const redirectUris = rawUris.filter(
        (u): u is string => typeof u === "string" && isValidOAuthRedirectUri(u),
      );
      if (redirectUris.length === 0 || redirectUris.length !== rawUris.length) {
        throw createHttpError(
          "redirect_uris must contain one or more valid HTTPS or localhost redirect URIs.",
          400,
          "invalid_redirect_uri",
        );
      }
      const clientName =
        typeof body.client_name === "string" && body.client_name.trim()
          ? body.client_name.trim().slice(0, 120)
          : "MCP Client";
      const tokenEndpointAuthMethod =
        typeof body.token_endpoint_auth_method === "string"
          ? body.token_endpoint_auth_method
          : "none";
      const clientId = `df_oauth_${randomBase64Url(16)}`;
      const clientSecret =
        tokenEndpointAuthMethod === "none" ? undefined : `df_sec_${randomBase64Url(24)}`;
      const clientSecretHash = clientSecret ? await sha256Hex(clientSecret) : null;
      let requestedScopes: string[];
      if (body.scope === undefined) {
        requestedScopes = ["analytics:read"];
      } else if (typeof body.scope !== "string") {
        throw createHttpError("OAuth scope must be a string.", 400, "invalid_scope");
      } else {
        requestedScopes = validateOAuthRequestedScopes(body.scope.split(/\s+/).filter(Boolean));
      }
      const regTtl = 30 * 86_400_000;

      await ctx.store.saveAuthSession({
        kind: "oauth_client",
        tokenHash: await sha256Hex(`client:${clientId}`),
        clientId,
        clientName,
        clientSecretHash,
        redirectUrisJson: JSON.stringify(redirectUris),
        scopesJson: JSON.stringify(requestedScopes),
        clientRegistrationExpiresAt: now + regTtl,
        expiresAt: now + regTtl,
      });

      return jsonResponse(
        {
          client_id: clientId,
          ...(clientSecret ? { client_secret: clientSecret } : {}),
          client_name: clientName,
          redirect_uris: redirectUris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: tokenEndpointAuthMethod,
          scope: requestedScopes.join(" "),
          client_id_issued_at: Math.floor(now / 1000),
          client_secret_expires_at: 0,
        },
        201,
      );
    } catch (err) {
      return handleErrorResponse(err);
    }
  }

  if (path === "/api/oauth/authorize" && (method === "GET" || method === "POST")) {
    try {
      const now = ctx.nowMs();
      if (method === "POST") {
        assertOAuthAuthorizeCsrf(ctx, req, url);
      }
      const operator = await requireDashboardOperator(ctx, req);

      let params: Record<string, unknown>;
      if (method === "GET") {
        params = Object.fromEntries(url.searchParams.entries());
      } else {
        params = await readJsonBody<Record<string, unknown>>(req, { maxBytes: 16_384 });
      }

      const clientId = typeof params.client_id === "string" ? params.client_id.trim() : "";
      const redirectUri =
        typeof params.redirect_uri === "string" ? params.redirect_uri.trim() : "";
      const responseType =
        typeof params.response_type === "string" ? params.response_type : "code";
      const codeChallenge =
        typeof params.code_challenge === "string" ? params.code_challenge.trim() : "";
      const codeChallengeMethod =
        typeof params.code_challenge_method === "string"
          ? params.code_challenge_method.trim()
          : "";
      const state = typeof params.state === "string" ? params.state : undefined;
      const scopeRaw =
        params.scope === undefined
          ? "analytics:read offline_access"
          : typeof params.scope === "string"
            ? params.scope.trim()
            : "";
      const resource =
        typeof params.resource === "string" ? params.resource.trim() : null;

      if (responseType !== "code") {
        throw createHttpError("Only response_type=code is supported.", 400, "unsupported_response_type");
      }
      if (!codeChallenge || codeChallengeMethod !== "S256") {
        throw createHttpError(
          "PKCE S256 code_challenge and code_challenge_method=S256 are required.",
          400,
          "invalid_request",
        );
      }

      const clientRec = await ctx.store.findAuthSessionByTokenHash(
        await sha256Hex(`client:${clientId}`),
      );
      if (!clientRec || clientRec.kind !== "oauth_client" || clientRec.revokedAt) {
        throw createHttpError("Unknown OAuth client_id.", 400, "invalid_client");
      }
      const allowedUris = parseJsonStringList(clientRec.redirectUrisJson);
      if (!redirectUri || !allowedUris.includes(redirectUri)) {
        throw createHttpError("redirect_uri is not registered for this client.", 400, "invalid_redirect_uri");
      }

      const grantedScopes = validateOAuthRequestedScopes(scopeRaw.split(/\s+/).filter(Boolean));

      if (method === "GET") {
        if (params.approve !== undefined) {
          throw createHttpError(
            "OAuth consent auto-approval via GET is forbidden; submit consent via POST.",
            400,
            "invalid_request",
          );
        }
        return jsonResponse({
          requiresConsent: true,
          client_id: clientId,
          client_name: clientRec.clientName ?? "MCP Client",
          redirect_uri: redirectUri,
          scopes: grantedScopes,
          state: state ?? null,
          resource,
        });
      }

      const websiteIds = Array.isArray(params.websiteIds)
        ? params.websiteIds.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
        : [];
      if (params.allWebsites === false && websiteIds.length === 0) {
        throw createHttpError(
          "Select at least one website or grant access to all websites.",
          400,
          "missing_websites",
        );
      }
      for (const wid of websiteIds) {
        const site = await ctx.store.getWebsiteById(wid);
        if (!site) {
          throw createHttpError(`Website "${wid}" not found.`, 404, "website_not_found");
        }
        if (site.ownerUserId !== operator.userId) {
          const members = await ctx.store.listWebsiteMembers(site.websiteId);
          const member = members.find((m) => m.userId === operator.userId && m.status === "active");
          if (!member) {
            throw createHttpError("Not authorized for requested website.", 403, "forbidden");
          }
        }
      }
      const consentId = `consent_${randomUuid()}`;
      const consentExpiresAt = now + 90 * 86_400_000;

      await ctx.store.saveAuthSession({
        userId: operator.userId,
        kind: "oauth_consent",
        tokenHash: await sha256Hex(`consent:${consentId}`),
        clientId,
        clientName: clientRec.clientName ?? null,
        consentId,
        scopesJson: JSON.stringify(grantedScopes),
        websiteIdsJson: JSON.stringify(websiteIds),
        resourceUri: resource,
        consentExpiresAt,
        expiresAt: consentExpiresAt,
      });

      const rawCode = `df_code_${randomBase64Url(24)}`;
      await ctx.store.saveAuthSession({
        userId: operator.userId,
        kind: "oauth_code",
        tokenHash: await sha256Hex(rawCode),
        clientId,
        clientName: clientRec.clientName ?? null,
        consentId,
        codeChallenge,
        redirectUri,
        resourceUri: resource,
        scopesJson: JSON.stringify(grantedScopes),
        websiteIdsJson: JSON.stringify(websiteIds),
        consentExpiresAt,
        expiresAt: now + 300_000,
      });

      const callbackUrl = new URL(redirectUri);
      callbackUrl.searchParams.set("code", rawCode);
      if (state) callbackUrl.searchParams.set("state", state);

      return jsonResponse({
        code: rawCode,
        state: state ?? null,
        redirect_to: callbackUrl.toString(),
        consentId,
      });
    } catch (err) {
      return handleErrorResponse(err);
    }
  }

  if (path === "/api/oauth/token" && method === "POST") {
    try {
      const now = ctx.nowMs();
      const form = await parseTokenFormOrJson(req);
      const grantType = form.grant_type;

      if (grantType === "authorization_code") {
        const code = form.code ?? "";
        const redirectUri = form.redirect_uri ?? "";
        const clientId = form.client_id ?? "";
        const codeVerifier = form.code_verifier ?? "";
        if (!code || !redirectUri || !codeVerifier) {
          return jsonResponse({ error: "invalid_request" }, 400);
        }

        const codeHash = await sha256Hex(code);
        const consumed = await ctx.store.consumeOAuthCode(codeHash, now);
        if (consumed.status === "consumed_reuse") {
          const consentId = consumed.consentId ?? consumed.session?.consentId ?? null;
          const tokenFamilyId = consumed.tokenFamilyId ?? consumed.session?.tokenFamilyId ?? null;
          if (consentId) {
            await ctx.store.revokeAuthSession({ consentId });
            if (consumed.session?.userId) {
              const derived = await ctx.store.listApiTokens({
                ownerUserId: consumed.session.userId,
                oauthConsentId: consentId,
              });
              for (const tok of derived) {
                await ctx.store.revokeApiToken(tok.id, tok.ownerUserId);
              }
            }
          }
          if (tokenFamilyId) {
            await ctx.store.revokeAuthSession({ tokenFamilyId });
          }
          return jsonResponse({ error: "invalid_grant", error_description: "Code replay detected." }, 400);
        }
        if (consumed.status !== "ok" || !consumed.session) {
          return jsonResponse({ error: "invalid_grant" }, 400);
        }

        const sess = consumed.session;
        if (clientId && sess.clientId && sess.clientId !== clientId) {
          return jsonResponse({ error: "invalid_grant" }, 400);
        }
        if (sess.redirectUri && sess.redirectUri !== redirectUri) {
          return jsonResponse({ error: "invalid_grant" }, 400);
        }

        const clientRec = sess.clientId
          ? await ctx.store.findAuthSessionByTokenHash(await sha256Hex(`client:${sess.clientId}`))
          : null;
        if (clientRec?.clientSecretHash) {
          const providedSecret = form.client_secret ?? "";
          const providedHash = await sha256Hex(providedSecret);
          if (!providedSecret || !timingSafeEqualStrings(providedHash, clientRec.clientSecretHash)) {
            return jsonResponse({ error: "invalid_client" }, 401);
          }
        }

        const computedChallenge = await sha256Base64Url(codeVerifier);
        if (!sess.codeChallenge || !timingSafeEqualStrings(computedChallenge, sess.codeChallenge)) {
          return jsonResponse({ error: "invalid_grant", error_description: "PKCE verification failed." }, 400);
        }

        const accessToken = generateOpaqueApiKey("dfst_o_");
        const refreshToken = generateOpaqueApiKey("dfst_r_");
        const accessHash = await sha256Hex(accessToken);
        const refreshHash = await sha256Hex(refreshToken);
        const familyId = `fam_${randomUuid()}`;
        const accessExpiresAt = now + 3_600_000;
        const refreshExpiresAt = now + 30 * 86_400_000;

        await ctx.store.saveAuthSession({
          userId: sess.userId ?? null,
          kind: "oauth_token",
          tokenHash: accessHash,
          clientId: sess.clientId ?? null,
          clientName: sess.clientName ?? null,
          consentId: sess.consentId ?? null,
          tokenFamilyId: familyId,
          resourceUri: sess.resourceUri ?? null,
          scopesJson: sess.scopesJson ?? null,
          websiteIdsJson: sess.websiteIdsJson ?? null,
          consentExpiresAt: sess.consentExpiresAt ?? null,
          expiresAt: accessExpiresAt,
        });

        await ctx.store.saveAuthSession({
          userId: sess.userId ?? null,
          kind: "oauth_refresh",
          tokenHash: refreshHash,
          clientId: sess.clientId ?? null,
          clientName: sess.clientName ?? null,
          consentId: sess.consentId ?? null,
          tokenFamilyId: familyId,
          resourceUri: sess.resourceUri ?? null,
          scopesJson: sess.scopesJson ?? null,
          websiteIdsJson: sess.websiteIdsJson ?? null,
          consentExpiresAt: sess.consentExpiresAt ?? null,
          expiresAt: refreshExpiresAt,
        });

        const scopes = parseJsonStringList(sess.scopesJson);
        return jsonResponse({
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: refreshToken,
          scope: scopes.join(" "),
        });
      }

      if (grantType === "refresh_token") {
        const refreshToken = form.refresh_token ?? "";
        if (!refreshToken) {
          return jsonResponse({ error: "invalid_request" }, 400);
        }
        const refreshHash = await sha256Hex(refreshToken);
        const newAccessToken = generateOpaqueApiKey("dfst_o_");
        const newRefreshToken = generateOpaqueApiKey("dfst_r_");
        const newAccessHash = await sha256Hex(newAccessToken);
        const newRefreshHash = await sha256Hex(newRefreshToken);
        const rotated = await ctx.store.rotateOAuthRefreshToken({
          refreshTokenHash: refreshHash,
          newAccessTokenHash: newAccessHash,
          newRefreshTokenHash: newRefreshHash,
          accessExpiresAt: now + 3_600_000,
          refreshExpiresAt: now + 30 * 86_400_000,
          nowMs: now,
        });

        if (rotated.status === "reused_revoked") {
          const familySession = rotated.refreshSession ?? rotated.accessSession;
          if (familySession?.consentId) {
            await ctx.store.revokeAuthSession({ consentId: familySession.consentId });
            const derived = await ctx.store.listApiTokens({
              ownerUserId: familySession.userId ?? "",
              oauthConsentId: familySession.consentId,
            });
            for (const tok of derived) {
              await ctx.store.revokeApiToken(tok.id, tok.ownerUserId);
            }
          }
          return jsonResponse(
            { error: "invalid_grant", error_description: "Refresh token reuse detected." },
            400,
          );
        }

        if (rotated.status !== "ok" || !rotated.accessSession) {
          return jsonResponse({ error: "invalid_grant" }, 400);
        }

        const scopes = parseJsonStringList(rotated.accessSession.scopesJson);
        return jsonResponse({
          access_token: newAccessToken,
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: newRefreshToken,
          scope: scopes.join(" "),
        });
      }

      return jsonResponse({ error: "unsupported_grant_type" }, 400);
    } catch (err) {
      return handleErrorResponse(err);
    }
  }

  if (path === "/api/mcp" || path === "/api/chatgpt/mcp") {
    if (ctx.deps.mcpHandler && (method === "GET" || method === "POST" || method === "DELETE")) {
      return ctx.deps.mcpHandler(req, transportMeta);
    }
    if (method === "DELETE") {
      return jsonResponse({ ok: true });
    }
    if (method === "GET") {
      return jsonResponse({
        name: "datafest-mcp",
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
      });
    }
    if (method === "POST") {
      try {
        const auth = await authenticateBearerToken(ctx, req);
        const rpc = await readJsonBody<{
          jsonrpc?: string;
          id?: unknown;
          method?: string;
          params?: Record<string, unknown>;
        }>(req, { maxBytes: 65_536 });

        const rpcId = rpc.id ?? null;
        if (rpc.method === "initialize") {
          return jsonResponse(
            {
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                protocolVersion: "2025-11-25",
                serverInfo: { name: "datafest", version: "1.0.0" },
                capabilities: { tools: {} },
              },
            },
            200,
            { rateLimit: auth.rateLimit },
          );
        }

        if (rpc.method === "tools/list") {
          return jsonResponse(
            {
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                tools: [
                  {
                    name: "list_websites",
                    description: "List websites accessible to the authenticated operator.",
                    inputSchema: { type: "object", properties: {} },
                  },
                  {
                    name: "get_overview",
                    description: "Fetch analytics overview metrics for a website.",
                    inputSchema: {
                      type: "object",
                      properties: {
                        websiteId: { type: "string" },
                        period: { type: "string" },
                      },
                    },
                  },
                  {
                    name: "get_realtime",
                    description: "Fetch privacy-safe realtime visitor summary.",
                    inputSchema: {
                      type: "object",
                      properties: { websiteId: { type: "string" } },
                    },
                  },
                  {
                    name: "query_funnel",
                    description: "Evaluate a saved funnel for a website.",
                    inputSchema: {
                      type: "object",
                      properties: {
                        websiteId: { type: "string" },
                        funnelId: { type: "string" },
                      },
                      required: ["funnelId"],
                    },
                  },
                ],
              },
            },
            200,
            { rateLimit: auth.rateLimit },
          );
        }

        if (rpc.method === "tools/call") {
          const params = parseJsonRecord(JSON.stringify(rpc.params ?? {}));
          const toolName = typeof params.name === "string" ? params.name : "";
          const args =
            params.arguments && typeof params.arguments === "object"
              ? (params.arguments as Record<string, unknown>)
              : {};

          let toolResult: unknown;
          if (toolName === "list_websites") {
            assertPermission(auth, "analytics:read");
            const sites = await ctx.store.listWebsitesForUser(auth.ownerUserId);
            toolResult = sites
              .filter((s) => auth.websiteIds.length === 0 || auth.websiteIds.includes(s.websiteId))
              .map((s) => ({
                websiteId: s.websiteId,
                domain: s.domain,
                timezone: s.timezone,
                currency: s.currency,
              }));
          } else if (toolName === "get_overview") {
            assertPermission(auth, "analytics:read");
            const { website } = await resolveAuthorizedWebsiteForToken(
              ctx,
              auth,
              typeof args.websiteId === "string" ? args.websiteId : undefined,
            );
            const win = resolvePeriodWindowMs(
              typeof args.period === "string" ? args.period : "last_30_days",
              website.timezone,
              ctx.nowMs(),
            );
            const cur = requireCurrencyCode(website.currency, "USD");
            const report = await queryReportWindowWithFx(
              ctx.store,
              {
                websiteId: website.websiteId,
                startAt: win.startAt,
                endAtExclusive: win.endAtExclusive,
                timezone: website.timezone,
                currency: cur,
              },
              ctx.deps.fxRates,
            );
            toolResult = {
              websiteId: website.websiteId,
              visitors: report.summary.visitors,
              sessions: report.summary.sessions,
              pageviews: report.summary.pageviews,
              payments: report.summary.payments,
              revenue: minorToMajor(report.summary.netFlowMinor, cur),
              currency: cur,
            };
          } else if (toolName === "get_realtime") {
            assertPermission(auth, "analytics:read");
            const { website } = await resolveAuthorizedWebsiteForToken(
              ctx,
              auth,
              typeof args.websiteId === "string" ? args.websiteId : undefined,
            );
            const snap = await ctx.store.queryRealtimeSnapshot(
              website.websiteId,
              ctx.nowMs() - 600_000,
              2000,
            );
            toolResult = {
              websiteId: website.websiteId,
              activeVisitors: snap.visitors.length,
              at: snap.at,
            };
          } else if (toolName === "query_funnel") {
            assertPermission(auth, "analytics:read");
            const { website } = await resolveAuthorizedWebsiteForToken(
              ctx,
              auth,
              typeof args.websiteId === "string" ? args.websiteId : undefined,
            );
            const funnelId = typeof args.funnelId === "string" ? args.funnelId : "";
            const funnel = (await ctx.store.listFunnels(website.websiteId)).find(
              (f) => f.active && f.funnelId === funnelId,
            );
            if (!funnel) {
              throw createHttpError("Funnel not found.", 404, "funnel_not_found");
            }
            toolResult = await queryFunnelWithFx(
              ctx.store,
              {
                websiteId: website.websiteId,
                funnelId: funnel.funnelId,
                steps: JSON.parse(funnel.stepsJson || "[]"),
                startAt: null,
                endAtExclusive: null,
                timezone: website.timezone,
                currency: requireCurrencyCode(website.currency, "USD"),
              },
              ctx.deps.fxRates,
            );
          } else {
            throw createHttpError(`Unknown MCP tool "${toolName}".`, 400, "unknown_tool");
          }

          return jsonResponse(
            {
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                content: [{ type: "text", text: JSON.stringify(toolResult) }],
                structuredContent: toolResult,
              },
            },
            200,
            { rateLimit: auth.rateLimit },
          );
        }

        return jsonResponse(
          {
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32601, message: `Method not found: ${rpc.method ?? ""}` },
          },
          404,
          { rateLimit: auth.rateLimit },
        );
      } catch (err) {
        return handleAuthorizedError(err);
      }
    }
  }

  return null;
}
