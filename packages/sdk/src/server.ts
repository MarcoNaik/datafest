import {
  normalizeGoalName,
  sanitizeGoalMetadata,
  sanitizeIdentifyPayload,
} from "@datafest/core/contracts";
import type { FetchLike } from "@datafest/core/crawler";
import { detectCrawler } from "./crawler";

export type ServerTrackerConfig = {
  apiKey?: string;
  botToken?: string;
  websiteId?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  fetcher?: FetchLike;
};

export type ServerGoalInput = {
  visitorId?: string;
  datafest_visitor_id?: string;
  name: string;
  description?: string;
  metadata?: Record<string, string | number | boolean>;
  timestamp?: string | number;
  eventId?: string;
  websiteId?: string;
  idempotencyKey?: string;
};

export type ServerIdentifyInput = {
  userId?: string;
  user_id?: string;
  visitorId?: string;
  datafest_visitor_id?: string;
  name?: string;
  image?: string;
  traits?: Record<string, string | number | boolean>;
  metadata?: Record<string, string | number | boolean>;
  websiteId?: string;
  idempotencyKey?: string;
};

export type ServerPaymentInput = {
  amount: number;
  currency: string;
  transactionId?: string;
  transaction_id?: string;
  visitorId?: string;
  datafest_visitor_id?: string;
  customerId?: string;
  customer_id?: string;
  email?: string;
  customer_email?: string;
  name?: string;
  customer_name?: string;
  renewal?: boolean;
  refunded?: boolean;
  isFreeTrial?: boolean;
  is_free_trial?: boolean;
  timestamp?: string | number;
  websiteId?: string;
  idempotencyKey?: string;
};

export type ServerCrawlerInput = {
  request?: Request;
  statusCode?: number;
  clientIp?: string | null;
  publicOrigin?: string;
  websiteId?: string;
  domain?: string;
  hostname?: string;
  path?: string;
  href?: string;
  userAgent?: string;
  occurredAt?: string;
  eventId?: string;
  idempotencyKey?: string;
};

export type ServerTrackerResult<T = unknown> = {
  ok: true;
  status: number;
  data: T;
  idempotencyKey: string;
  attempts: number;
};

export class DataFestServerError extends Error {
  readonly status: number;
  readonly data: unknown;
  readonly idempotencyKey: string;

  constructor(message: string, status: number, data: unknown, idempotencyKey: string) {
    super(message);
    this.name = "DataFestServerError";
    this.status = status;
    this.data = data;
    this.idempotencyKey = idempotencyKey;
  }
}

function readEnvSafe(name: string): string | undefined {
  try {
    return typeof process !== "undefined" && process.env ? process.env[name] : undefined;
  } catch {
    return undefined;
  }
}

function normalizeBaseUrl(raw?: string): string {
  const value = (
    raw ??
    readEnvSafe("DATAFEST_API_BASE") ??
    readEnvSafe("DATAFEST_API_URL") ??
    "http://localhost:3000"
  ).trim();
  return value.replace(/\/+$/, "");
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(60_000, Math.round(seconds * 1000));
  }
  return null;
}

export function createServerTracker(config: ServerTrackerConfig = {}) {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const timeoutMs = Math.max(100, config.timeoutMs ?? 5_000);
  const maxRetries = Math.max(0, config.maxRetries ?? 3);
  const retryDelayMs = Math.max(0, config.retryDelayMs ?? 200);
  const fetcher: FetchLike =
    config.fetcher ??
    ((input, init) => fetch(input, init));

  async function dispatchWithRetry<T>(opts: {
    path: string;
    body: unknown;
    authToken?: string;
    websiteId?: string;
    idempotencyKey?: string;
  }): Promise<ServerTrackerResult<T>> {
    const idempotencyKey = opts.idempotencyKey?.trim() || crypto.randomUUID();
    const url = new URL(`${baseUrl}${opts.path}`);
    if (opts.websiteId && !url.searchParams.has("websiteId")) {
      url.searchParams.set("websiteId", opts.websiteId);
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    };
    if (opts.authToken) {
      headers.Authorization = `Bearer ${opts.authToken}`;
    }

    const serializedBody = JSON.stringify(opts.body);
    let lastError: unknown;
    let lastStatus = 0;
    let lastData: unknown = null;

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      try {
        const signal =
          typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? AbortSignal.timeout(timeoutMs)
            : undefined;
        const response = await fetcher(url.toString(), {
          method: "POST",
          headers,
          body: serializedBody,
          redirect: "error",
          ...(signal ? { signal } : {}),
        });

        const parsed = await response
          .json()
          .catch(() => null);

        if (response.ok) {
          return {
            ok: true,
            status: response.status,
            data: parsed as T,
            idempotencyKey,
            attempts: attempt,
          };
        }

        lastStatus = response.status;
        lastData = parsed;
        const retryable = response.status === 429 || response.status >= 500;
        if (!retryable || attempt > maxRetries) {
          const msg =
            (parsed && typeof parsed === "object" && "error" in parsed
              ? String((parsed as { error: unknown }).error)
              : null) ?? `Request failed with status ${response.status}`;
          throw new DataFestServerError(msg, response.status, parsed, idempotencyKey);
        }

        const retryAfter = parseRetryAfterMs(response.headers.get("retry-after"));
        const backoff = retryAfter ?? Math.min(30_000, retryDelayMs * 2 ** (attempt - 1));
        await sleep(backoff);
      } catch (err) {
        if (err instanceof DataFestServerError) {
          throw err;
        }
        lastError = err;
        if (attempt > maxRetries) {
          const msg = err instanceof Error ? err.message : "Network request failed";
          throw new DataFestServerError(msg, lastStatus || 503, lastData, idempotencyKey);
        }
        const backoff = Math.min(30_000, retryDelayMs * 2 ** (attempt - 1));
        await sleep(backoff);
      }
    }

    throw new DataFestServerError(
      lastError instanceof Error ? lastError.message : "Request failed",
      lastStatus || 503,
      lastData,
      idempotencyKey,
    );
  }

  function requireApiKey(): string {
    const token = config.apiKey?.trim();
    if (!token) {
      throw new DataFestServerError("API key is required.", 401, null, "");
    }
    return token;
  }

  return {
    async trackGoal(input: ServerGoalInput) {
      const apiKey = requireApiKey();
      const visitorId = (input.datafest_visitor_id ?? input.visitorId)?.trim();
      if (!visitorId) {
        throw new DataFestServerError("visitorId is required.", 400, null, "");
      }
      const normalizedName = normalizeGoalName(input.name);
      if (!normalizedName) {
        throw new DataFestServerError("Invalid goal name.", 400, null, "");
      }
      let cleanMetadata: Record<string, string> | undefined;
      if (input.metadata !== undefined) {
        const sanitized = sanitizeGoalMetadata(input.metadata);
        if (!sanitized) {
          throw new DataFestServerError("Invalid goal metadata.", 400, null, "");
        }
        cleanMetadata = sanitized;
      }

      return dispatchWithRetry({
        path: "/api/v1/goals",
        authToken: apiKey,
        websiteId: input.websiteId ?? config.websiteId,
        idempotencyKey: input.idempotencyKey,
        body: {
          datafest_visitor_id: visitorId,
          name: normalizedName,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(cleanMetadata !== undefined ? { metadata: cleanMetadata } : {}),
          ...(input.timestamp !== undefined ? { timestamp: input.timestamp } : {}),
          ...(input.eventId !== undefined ? { eventId: input.eventId } : {}),
        },
      });
    },

    async identify(input: ServerIdentifyInput) {
      const apiKey = requireApiKey();
      const rawUserId = input.user_id ?? input.userId;
      const rawVisitorId = input.datafest_visitor_id ?? input.visitorId;
      const rawAttrs = input.traits ?? input.metadata ?? {};
      const parsed = sanitizeIdentifyPayload({
        ...rawAttrs,
        user_id: rawUserId,
        datafest_visitor_id: rawVisitorId,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.image !== undefined ? { image: input.image } : {}),
      });
      if (!parsed) {
        throw new DataFestServerError("Invalid identify payload.", 400, null, "");
      }

      return dispatchWithRetry({
        path: "/api/v1/identify",
        authToken: apiKey,
        websiteId: input.websiteId ?? config.websiteId,
        idempotencyKey: input.idempotencyKey,
        body: {
          user_id: parsed.userId,
          datafest_visitor_id: parsed.visitorId,
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.image !== undefined ? { image: parsed.image } : {}),
          ...parsed.traits,
        },
      });
    },

    async trackPayment(input: ServerPaymentInput) {
      const apiKey = requireApiKey();
      const transactionId = (input.transaction_id ?? input.transactionId)?.trim();
      const currency = input.currency?.trim().toUpperCase();
      if (
        !transactionId ||
        !currency ||
        !/^[A-Z]{3}$/.test(currency) ||
        typeof input.amount !== "number" ||
        !Number.isFinite(input.amount) ||
        input.amount < 0
      ) {
        throw new DataFestServerError("Invalid payment payload.", 400, null, "");
      }
      const visitorId = (input.datafest_visitor_id ?? input.visitorId)?.trim();
      const customerId = (input.customer_id ?? input.customerId)?.trim();
      const email = (input.customer_email ?? input.email)?.trim();
      const name = (input.customer_name ?? input.name)?.trim();
      const isFreeTrial = input.is_free_trial ?? input.isFreeTrial;

      return dispatchWithRetry({
        path: "/api/v1/payments",
        authToken: apiKey,
        websiteId: input.websiteId ?? config.websiteId,
        idempotencyKey: input.idempotencyKey,
        body: {
          amount: input.amount,
          currency,
          transaction_id: transactionId,
          ...(visitorId ? { datafest_visitor_id: visitorId } : {}),
          ...(customerId ? { customer_id: customerId } : {}),
          ...(email ? { email } : {}),
          ...(name ? { name } : {}),
          ...(input.renewal !== undefined ? { renewal: input.renewal } : {}),
          ...(input.refunded !== undefined ? { refunded: input.refunded } : {}),
          ...(isFreeTrial !== undefined ? { is_free_trial: isFreeTrial } : {}),
          ...(input.timestamp !== undefined ? { timestamp: input.timestamp } : {}),
        },
      });
    },

    async trackCrawler(input: ServerCrawlerInput) {
      let detected = input.request
        ? detectCrawler(input.request, {
            publicOrigin: input.publicOrigin,
            allowAllHostnames: true,
          })
        : null;
      if (input.request && !detected) {
        return null;
      }

      const websiteId = input.websiteId ?? config.websiteId;
      const hostname = (input.hostname ?? input.domain ?? detected?.hostname)?.toLowerCase();
      const path = input.path ?? detected?.path;
      const userAgent = input.userAgent ?? detected?.userAgent;
      const href =
        input.href ??
        detected?.href ??
        (hostname && path ? `https://${hostname}${path}` : undefined);

      if (!hostname || !path || !userAgent) {
        throw new DataFestServerError("Invalid crawler payload.", 400, null, "");
      }

      const authToken =
        config.botToken?.trim() ||
        (config.apiKey?.startsWith("dfst_b_") ? config.apiKey : undefined);

      return dispatchWithRetry({
        path: "/api/crawler",
        authToken,
        idempotencyKey: input.idempotencyKey,
        body: {
          eventId: input.eventId ?? detected?.eventId ?? crypto.randomUUID(),
          occurredAt: input.occurredAt ?? detected?.occurredAt ?? new Date().toISOString(),
          ...(websiteId ? { websiteId } : {}),
          domain: input.domain ?? hostname,
          hostname,
          path,
          ...(href ? { href } : {}),
          userAgent,
          ...(input.clientIp ? { clientIp: input.clientIp } : {}),
          ...(input.statusCode !== undefined ? { statusCode: input.statusCode } : {}),
          ai: {
            userAgent,
            ...(input.clientIp ? { ip: input.clientIp } : {}),
            ...(input.statusCode !== undefined ? { statusCode: input.statusCode } : {}),
            source: "server_middleware",
          },
        },
      });
    },
  };
}
