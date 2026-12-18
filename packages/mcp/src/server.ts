import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { RateLimitDecision, TransportMeta } from "@datafest/core";
import { sha256Hex } from "@datafest/engine";
import {
  type DataFestMcpToolContext,
  type DataFestToolExecutionExtra,
  DEFAULT_MCP_ORIGIN,
  MCP_MAX_INPUT_BYTES,
  buildWwwAuthenticateHeader,
  normalizeBearerToken,
  resolveMcpCaller,
  utf8ByteLength,
} from "./guardrails";
import { buildDataFestTools, executeDataFestTool } from "./tools";

export interface CreateDataFestMcpServerOptions extends DataFestMcpToolContext {
  serverName?: string;
  serverVersion?: string;
}

export interface CreateMcpHttpExecutorOptions extends CreateDataFestMcpServerOptions {
  rateLimitPerMinute?: number;
  maxBodyBytes?: number;
  maxSessions?: number;
  enableStatefulSessions?: boolean;
  preferSseForPost?: boolean;
}

export type McpHttpExecutor = ((
  req: Request,
  transportMeta?: TransportMeta,
) => Promise<Response>) & {
  close: () => Promise<void>;
  activeSessionCount: () => number;
};

interface ActiveMcpSession {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  ownerHash: string;
  lastUsedAt: number;
}

export function createDataFestMcpServer(
  options: CreateDataFestMcpServerOptions = {},
): McpServer {
  const server = new McpServer(
    {
      name: options.serverName ?? "datafest-mcp",
      version: options.serverVersion ?? "1.0.0",
    },
    {
      capabilities: {
        tools: { listChanged: true },
      },
    },
  );

  const includeAccountsAddon =
    options.enableAccountsAddon !== false && options.userBridge !== null;
  const tools = buildDataFestTools({ includeAccountsAddon });

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
        _meta: {
          requiredScopes: [...tool.requiredScopes],
          "security/schemes": [{ type: "oauth2", scopes: [...tool.requiredScopes] }],
        },
      },
      async (args, sdkExtra) => {
        const rawUrl = sdkExtra.requestInfo?.url;
        let requestOrigin: string | undefined;
        if (rawUrl) {
          try {
            requestOrigin = new URL(String(rawUrl)).origin;
          } catch {
            requestOrigin = undefined;
          }
        }
        const rawExtra = sdkExtra.authInfo?.extra;
        const execExtra: DataFestToolExecutionExtra = {
          bearerToken: sdkExtra.authInfo?.token,
          cookie:
            rawExtra && typeof rawExtra.cookie === "string"
              ? rawExtra.cookie
              : undefined,
          requestOrigin:
            (rawExtra && typeof rawExtra.requestOrigin === "string"
              ? rawExtra.requestOrigin
              : undefined) ?? requestOrigin,
          isHttpRequest:
            rawExtra?.isHttpRequest === true || Boolean(sdkExtra.requestInfo),
          httpMethod:
            rawExtra && typeof rawExtra.httpMethod === "string"
              ? rawExtra.httpMethod
              : undefined,
          httpOriginHeader:
            rawExtra && typeof rawExtra.httpOriginHeader === "string"
              ? rawExtra.httpOriginHeader
              : null,
          secFetchSite:
            rawExtra && typeof rawExtra.secFetchSite === "string"
              ? rawExtra.secFetchSite
              : null,
          contentType:
            rawExtra && typeof rawExtra.contentType === "string"
              ? rawExtra.contentType
              : undefined,
        };
        return executeDataFestTool(tool, args, options, execExtra);
      },
    );
  }

  return server;
}

function buildCorsHeaders(originHeader?: string | null): Record<string, string> {
  return {
    "access-control-allow-origin": originHeader || "*",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers":
      "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
    "access-control-expose-headers":
      "mcp-session-id, x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset, retry-after",
  };
}

function applyResponseHeaders(
  response: Response,
  rateLimit: RateLimitDecision | null,
  originHeader?: string | null,
): Response {
  const headers = new Headers(response.headers);
  const cors = buildCorsHeaders(originHeader);
  for (const [k, v] of Object.entries(cors)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  if (rateLimit) {
    headers.set("x-ratelimit-limit", String(rateLimit.limit));
    headers.set("x-ratelimit-remaining", String(Math.max(0, rateLimit.remaining)));
    headers.set("x-ratelimit-reset", String(Math.ceil(rateLimit.resetAtMs / 1000)));
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonRpcHttpError(
  status: number,
  code: number,
  message: string,
  extraHeaders?: Record<string, string>,
  id: string | number | null = null,
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    }),
    {
      status,
      headers: {
        "content-type": "application/json",
        ...extraHeaders,
      },
    },
  );
}

function extractHttpBearerToken(req: Request): string | null {
  const rawAuth = req.headers.get("authorization");
  if (rawAuth) {
    const parsed = normalizeBearerToken(rawAuth);
    if (parsed) return parsed;
  }
  const alt = req.headers.get("x-api-key") ?? req.headers.get("x-datafest-token");
  return alt && alt.trim() ? alt.trim() : null;
}

function normalizePostRequestHeaders(
  req: Request,
  options: { allowDefaultContentType?: boolean } = {},
): Request {
  const accept = req.headers.get("accept") ?? "";
  const ct = req.headers.get("content-type") ?? "";
  const needsAccept =
    !accept.includes("application/json") || !accept.includes("text/event-stream");
  const needsContentType =
    options.allowDefaultContentType !== false && !ct.toLowerCase().includes("application/json");
  if (!needsAccept && !needsContentType) {
    return req;
  }
  const headers = new Headers(req.headers);
  if (needsAccept) {
    headers.set("accept", "application/json, text/event-stream");
  }
  if (needsContentType) {
    headers.set("content-type", "application/json");
  }
  return new Request(req.url, {
    method: req.method,
    headers,
  });
}

function findOversizedToolCall(
  parsedBody: unknown,
): { id: string | number | null; bytes: number } | null {
  const items = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const msg = item as Record<string, unknown>;
    if (msg.method !== "tools/call") continue;
    const params =
      msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : null;
    if (params && params.arguments !== undefined) {
      const bytes = utf8ByteLength(JSON.stringify(params.arguments));
      if (bytes > MCP_MAX_INPUT_BYTES) {
        const msgId =
          typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
        return { id: msgId, bytes };
      }
    }
  }
  return null;
}

function isSingleInitializeBody(parsedBody: unknown): boolean {
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
    return false;
  }
  return (parsedBody as Record<string, unknown>).method === "initialize";
}

export function createMcpHttpExecutor(
  options: CreateMcpHttpExecutorOptions,
): McpHttpExecutor {
  const sessions = new Map<string, ActiveMcpSession>();
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 60;
  const maxBodyBytes = options.maxBodyBytes ?? 131_072;
  const maxSessions = options.maxSessions ?? 256;

  const evictIfFull = (): void => {
    if (sessions.size < maxSessions) return;
    let oldestId: string | null = null;
    let oldestTs = Infinity;
    for (const [sid, sess] of sessions.entries()) {
      if (sess.lastUsedAt < oldestTs) {
        oldestTs = sess.lastUsedAt;
        oldestId = sid;
      }
    }
    if (oldestId) {
      const evicted = sessions.get(oldestId);
      sessions.delete(oldestId);
      void evicted?.server.close().catch(() => undefined);
    }
  };

  const handler = async (
    req: Request,
    transportMeta?: TransportMeta,
  ): Promise<Response> => {
    const reqOriginHeader = req.headers.get("origin");
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(reqOriginHeader),
      });
    }

    if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
      return applyResponseHeaders(
        jsonRpcHttpError(405, -32000, "Method not allowed.", {
          allow: "GET, POST, DELETE",
        }),
        null,
        reqOriginHeader,
      );
    }

    let requestOrigin = DEFAULT_MCP_ORIGIN;
    try {
      requestOrigin = new URL(req.url).origin;
    } catch {
      requestOrigin = DEFAULT_MCP_ORIGIN;
    }
    const origin = (options.publicBaseUrl ?? options.baseUrl ?? requestOrigin).replace(
      /\/+$/,
      "",
    );

    const rawBearer = extractHttpBearerToken(req);
    const rawCookie = req.headers.get("cookie");
    const secFetchSiteHeader = req.headers.get("sec-fetch-site");
    const rawContentType = req.headers.get("content-type");
    const caller = await resolveMcpCaller(options, {
      bearerToken: rawBearer ?? undefined,
      cookie: rawCookie ?? undefined,
      requestOrigin: origin,
      isHttpRequest: true,
      httpMethod: req.method,
      httpOriginHeader: reqOriginHeader,
      secFetchSite: secFetchSiteHeader,
      contentType: rawContentType ?? "",
    });

    if (!caller.authenticated) {
      return applyResponseHeaders(
        jsonRpcHttpError(401, -32001, caller.authError ?? "Unauthorized", {
          "www-authenticate": buildWwwAuthenticateHeader(origin, {
            error: caller.authErrorCode === "invalid_token" ? "invalid_token" : undefined,
            errorDescription: caller.authError,
          }),
        }),
        null,
        reqOriginHeader,
      );
    }

    const now = options.nowMs ? options.nowMs() : Date.now();
    let rateLimit: RateLimitDecision | null = null;
    if (options.store) {
      const bucketKey = caller.tokenId
        ? `mcp:${caller.tokenId}`
        : caller.ownerUserId
          ? `mcp:user:${caller.ownerUserId}`
          : caller.token
            ? `mcp:tok:${await sha256Hex(caller.token)}`
            : `mcp:ip:${transportMeta?.remoteAddress ?? "unknown"}`;
      rateLimit = await options.store.consumeRateLimitBucket(
        bucketKey,
        rateLimitPerMinute,
        60_000,
        now,
      );
      if (!rateLimit.allowed) {
        return applyResponseHeaders(
          jsonRpcHttpError(429, -32000, "MCP rate limit exceeded.", {
            "retry-after": String(Math.max(1, rateLimit.retryAfterSeconds)),
          }),
          rateLimit,
          reqOriginHeader,
        );
      }
    }

    const authInfo: AuthInfo = {
      token: caller.token ?? "",
      clientId: caller.oauthClientId ?? caller.tokenId ?? "datafest-mcp",
      scopes: [...caller.permissions],
      extra: {
        ...(rawCookie ? { cookie: rawCookie } : {}),
        requestOrigin: origin,
        isHttpRequest: true,
        httpMethod: req.method,
        ...(reqOriginHeader !== null ? { httpOriginHeader: reqOriginHeader } : {}),
        ...(secFetchSiteHeader !== null ? { secFetchSite: secFetchSiteHeader } : {}),
        ...(rawContentType !== null ? { contentType: rawContentType } : {}),
      },
    };
    const ownerHash = await sha256Hex(
      caller.token ?? (caller.ownerUserId ? `user:${caller.ownerUserId}` : rawCookie ?? "anonymous"),
    );
    const sessionId = req.headers.get("mcp-session-id")?.trim();

    if (req.method === "GET" || req.method === "DELETE") {
      if (sessionId) {
        const existing = sessions.get(sessionId);
        if (!existing || existing.ownerHash !== ownerHash) {
          return applyResponseHeaders(
            jsonRpcHttpError(404, -32001, "Session not found."),
            rateLimit,
            reqOriginHeader,
          );
        }
        existing.lastUsedAt = now;
        const res = await existing.transport.handleRequest(req, { authInfo });
        if (req.method === "DELETE") {
          sessions.delete(sessionId);
          await existing.server.close().catch(() => undefined);
        }
        return applyResponseHeaders(res, rateLimit, reqOriginHeader);
      }

      const statelessServer = createDataFestMcpServer(options);
      const statelessTransport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await statelessServer.connect(statelessTransport);
      try {
        const res = await statelessTransport.handleRequest(req, { authInfo });
        return applyResponseHeaders(res, rateLimit, reqOriginHeader);
      } finally {
        await statelessServer.close().catch(() => undefined);
      }
    }

    const contentLenRaw = req.headers.get("content-length");
    if (contentLenRaw) {
      const len = Number.parseInt(contentLenRaw, 10);
      if (Number.isFinite(len) && len > maxBodyBytes) {
        return applyResponseHeaders(
          jsonRpcHttpError(413, -32000, `Request body exceeds ${maxBodyBytes} byte limit.`),
          rateLimit,
          reqOriginHeader,
        );
      }
    }

    const rawBytes = new Uint8Array(await req.arrayBuffer());
    if (rawBytes.byteLength > maxBodyBytes) {
      return applyResponseHeaders(
        jsonRpcHttpError(413, -32000, `Request body exceeds ${maxBodyBytes} byte limit.`),
        rateLimit,
        reqOriginHeader,
      );
    }

    const bodyText = new TextDecoder().decode(rawBytes);
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(bodyText);
    } catch {
      return applyResponseHeaders(
        jsonRpcHttpError(400, -32700, "Parse error: Invalid JSON."),
        rateLimit,
        reqOriginHeader,
      );
    }

    const oversizedToolCall = findOversizedToolCall(parsedBody);
    if (oversizedToolCall) {
      return applyResponseHeaders(
        jsonRpcHttpError(
          400,
          -32602,
          `Tool input payload (${oversizedToolCall.bytes} bytes) exceeds ${MCP_MAX_INPUT_BYTES} byte (64 KiB) MCP limit.`,
          undefined,
          oversizedToolCall.id,
        ),
        rateLimit,
        reqOriginHeader,
      );
    }

    const normalizedReq = normalizePostRequestHeaders(req, {
      allowDefaultContentType: !(rawCookie && !rawBearer),
    });

    if (sessionId) {
      const existing = sessions.get(sessionId);
      if (!existing || existing.ownerHash !== ownerHash) {
        return applyResponseHeaders(
          jsonRpcHttpError(404, -32001, "Session not found."),
          rateLimit,
          reqOriginHeader,
        );
      }
      existing.lastUsedAt = now;
      const res = await existing.transport.handleRequest(normalizedReq, {
        authInfo,
        parsedBody,
      });
      return applyResponseHeaders(res, rateLimit, reqOriginHeader);
    }

    if (isSingleInitializeBody(parsedBody) && options.enableStatefulSessions !== false) {
      evictIfFull();
      const server = createDataFestMcpServer(options);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        enableJsonResponse: options.preferSseForPost ? false : true,
        onsessioninitialized: (sid) => {
          sessions.set(sid, {
            server,
            transport,
            ownerHash,
            lastUsedAt: now,
          });
        },
        onsessionclosed: (sid) => {
          sessions.delete(sid);
        },
      });
      await server.connect(transport);
      const res = await transport.handleRequest(normalizedReq, {
        authInfo,
        parsedBody,
      });
      return applyResponseHeaders(res, rateLimit, reqOriginHeader);
    }

    const statelessServer = createDataFestMcpServer(options);
    const statelessTransport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await statelessServer.connect(statelessTransport);
    try {
      const res = await statelessTransport.handleRequest(normalizedReq, {
        authInfo,
        parsedBody,
      });
      return applyResponseHeaders(res, rateLimit, reqOriginHeader);
    } finally {
      await statelessServer.close().catch(() => undefined);
    }
  };

  const executor: McpHttpExecutor = Object.assign(handler, {
    close: async () => {
      const toClose = [...sessions.values()];
      sessions.clear();
      await Promise.all(toClose.map((s) => s.server.close().catch(() => undefined)));
    },
    activeSessionCount: () => sessions.size,
  });

  return executor;
}
