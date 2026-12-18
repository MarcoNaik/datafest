"use node";

import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import { actionGeneric, internalActionGeneric } from "convex/server";
import type { FunctionReference } from "convex/server";
import { v } from "convex/values";
import type {
  AlertRecord,
  ConvexAuthHost,
  ConvexNodeActionsFactoryOptions,
  MailerAdapter,
  OperatorIdentity,
  SafeUrlFetcher,
  WebhookUrlVerifier,
  WebsiteRecord,
  WebsiteRole,
} from "@datafest/core";
import { parseIpv4, parseIpv6, unwrapMappedIpv4 } from "@datafest/core";
import type { SaveAlertCommand } from "@datafest/engine";
import {
  createHttpError,
  normalizeAlertCounters,
  parseEncryptionKeyRing,
  saveAlertWithGuard,
} from "@datafest/engine";
import { ConvexAnalyticsStore } from "./store";

type DnsRecord = { address: string; family: 4 | 6 };

export type ConvexNodeActionsExtraOptions = ConvexNodeActionsFactoryOptions & {
  dnsLookup?: (hostname: string) => Promise<DnsRecord[]>;
  nowMs?: () => number;
};

const ROLE_ORDER: Record<WebsiteRole, number> = {
  viewer: 1,
  member: 2,
  owner: 3,
};

function isPublicIpv4Number(num: number): boolean {
  const a = (num >>> 24) & 0xff;
  const b = (num >>> 16) & 0xff;
  if (a === 0) return false;
  if (a === 10) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a >= 224) return false;
  return true;
}

export function isPublicRoutableIp(rawIp: string): boolean {
  const ip = rawIp.trim().split("%")[0] ?? "";
  if (!ip) return false;
  const family = net.isIP(ip);
  if (family === 4) {
    const parsed = parseIpv4(ip);
    return parsed !== null && isPublicIpv4Number(parsed);
  }
  if (family === 6) {
    const parsed = parseIpv6(ip);
    if (parsed === null) return false;
    if (parsed === 0n || parsed === 1n) return false;
    const unwrapped = unwrapMappedIpv4(ip);
    if (net.isIP(unwrapped) === 4) {
      const v4 = parseIpv4(unwrapped);
      return v4 !== null && isPublicIpv4Number(v4);
    }
    if ((parsed >> 96n) === 0n) {
      return isPublicIpv4Number(Number(parsed & 0xffffffffn));
    }
    const firstByte = Number((parsed >> 120n) & 0xffn);
    const firstTenBits = Number((parsed >> 118n) & 0x3ffn);
    if ((firstByte & 0xfe) === 0xfc) return false;
    if (firstTenBits === 0x3fa) return false;
    if (firstByte === 0xff) return false;
    return true;
  }
  return false;
}

async function resolveAndVerifyPublicTarget(
  rawUrl: string,
  lookupFn: (hostname: string) => Promise<DnsRecord[]>,
): Promise<{ url: URL; addresses: DnsRecord[] }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw createHttpError("Invalid webhook URL.", 400, "invalid_webhook_url");
  }
  if (parsed.protocol !== "https:") {
    throw createHttpError("Webhook URL must use HTTPS.", 400, "invalid_webhook_protocol");
  }
  if (parsed.username || parsed.password) {
    throw createHttpError("Webhook URL must not include credentials.", 400, "invalid_webhook_credentials");
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").trim().toLowerCase();
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    /^\d+$/.test(hostname) ||
    /^0x[0-9a-f]+$/i.test(hostname)
  ) {
    throw createHttpError("Webhook target resolves to a blocked host.", 400, "blocked_webhook_host");
  }
  const ipFamily = net.isIP(hostname);
  if (ipFamily !== 0) {
    if (!isPublicRoutableIp(hostname)) {
      throw createHttpError("Webhook target IP address is not publicly routable.", 400, "blocked_webhook_ip");
    }
    return {
      url: parsed,
      addresses: [{ address: hostname, family: ipFamily as 4 | 6 }],
    };
  }
  let resolved: DnsRecord[];
  try {
    resolved = await lookupFn(hostname);
  } catch {
    throw createHttpError("Unable to resolve webhook hostname.", 400, "webhook_dns_failed");
  }
  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw createHttpError("Webhook hostname returned no DNS records.", 400, "webhook_dns_empty");
  }
  for (const entry of resolved) {
    if (!isPublicRoutableIp(entry.address)) {
      throw createHttpError(
        `Webhook target resolved to disallowed non-public IP (${entry.address}).`,
        400,
        "blocked_webhook_ip",
      );
    }
  }
  return { url: parsed, addresses: resolved };
}

async function defaultDnsLookup(hostname: string): Promise<DnsRecord[]> {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({
    address: r.address,
    family: r.family === 6 ? 6 : 4,
  }));
}

async function sendPinnedHttpsRequest(input: {
  url: URL;
  pinned: DnsRecord;
  method?: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}): Promise<{ status: number; ok: boolean; error?: string; text: string }> {
  return await new Promise((resolve) => {
    const port = input.url.port ? Number.parseInt(input.url.port, 10) : 443;
    const method = (input.method ?? "POST").toUpperCase();
    const maxBytes = 10 * 1024 * 1024;
    let settled = false;
    const finish = (outcome: { status: number; ok: boolean; error?: string; text: string }) => {
      if (!settled) {
        settled = true;
        resolve(outcome);
      }
    };

    const headers: Record<string, string> = { ...input.headers };
    if (input.body !== undefined) {
      if (!headers["content-type"] && !headers["Content-Type"]) {
        headers["content-type"] = "application/json";
      }
      headers["content-length"] = String(Buffer.byteLength(input.body));
    }

    const req = https.request(
      {
        protocol: "https:",
        hostname: input.url.hostname,
        port,
        path: `${input.url.pathname}${input.url.search}`,
        method,
        headers,
        servername: input.url.hostname,
        timeout: input.timeoutMs,
        lookup: (_hostname, opts: any, cb: any) => {
          if (opts && opts.all) {
            cb(null, [{ address: input.pinned.address, family: input.pinned.family }]);
          } else {
            cb(null, input.pinned.address, input.pinned.family);
          }
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          req.destroy();
          finish({ status, ok: false, error: "HTTP redirects are blocked.", text: "" });
          return;
        }
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on("data", (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes > maxBytes) {
            req.destroy(new Error("Upstream response exceeded 10 MB limit."));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          finish({
            status,
            ok: status >= 200 && status < 300,
            error: status >= 200 && status < 300 ? undefined : `Upstream returned HTTP ${status}.`,
            text,
          });
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error("Request timed out."));
    });
    req.on("error", (err) => {
      finish({
        status: 0,
        ok: false,
        error: err instanceof Error ? err.message : "Request failed.",
        text: "",
      });
    });
    if (input.body !== undefined) {
      req.write(input.body);
    }
    req.end();
  });
}

export function createConvexNodeWebhookUrlVerifier(
  dnsLookup?: (hostname: string) => Promise<DnsRecord[]>,
): WebhookUrlVerifier {
  const lookupFn = dnsLookup ?? defaultDnsLookup;
  return async (url: string) => {
    try {
      await resolveAndVerifyPublicTarget(url, lookupFn);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "URL verification failed.",
      };
    }
  };
}

export function createConvexNodeSafeFetch(
  dnsLookup?: (hostname: string) => Promise<DnsRecord[]>,
): SafeUrlFetcher {
  const lookupFn = dnsLookup ?? defaultDnsLookup;
  return async (input) => {
    const verified = await resolveAndVerifyPublicTarget(input.url, lookupFn);
    const outcome = await sendPinnedHttpsRequest({
      url: verified.url,
      pinned: verified.addresses[0],
      method: input.method ?? "GET",
      headers: input.headers ?? {},
      body: input.body,
      timeoutMs: Math.max(500, Math.min(30_000, input.timeoutMs ?? 15_000)),
    });
    if (outcome.error && outcome.status === 0) {
      throw createHttpError(outcome.error, 502, "upstream_fetch_failed");
    }
    if (outcome.status >= 300 && outcome.status < 400) {
      throw createHttpError("HTTP redirects are blocked.", 400, "ssrf_redirect_blocked");
    }
    return {
      status: outcome.status,
      ok: outcome.ok,
      text: outcome.text,
    };
  };
}

function getEnvEncryptionKeys(explicit?: string): string | undefined {
  if (explicit !== undefined) return explicit;
  if (typeof process !== "undefined" && process.env && typeof process.env.DATAFEST_ENCRYPTION_KEYS === "string") {
    return process.env.DATAFEST_ENCRYPTION_KEYS;
  }
  return undefined;
}

async function authorizeMember(
  authHost: ConvexAuthHost,
  ctx: {
    auth: any;
    runQuery: (ref: any, args: any) => Promise<any>;
    runMutation: (ref: any, args: any) => Promise<any>;
  },
  store: ConvexAnalyticsStore,
  websiteId: string,
): Promise<{ operator: OperatorIdentity; website: WebsiteRecord }> {
  const operator = await authHost.resolveOperator({
    kind: "action",
    convexAuth: ctx.auth,
    runQuery: (ref, args) => ctx.runQuery(ref, args),
    runMutation: (ref, args) => ctx.runMutation(ref, args),
  });
  if (!operator) {
    throw createHttpError("Authentication required.", 401, "unauthorized");
  }
  const website = await store.getWebsiteById(websiteId);
  if (!website) {
    throw createHttpError("Website not found.", 404, "not_found");
  }
  let role: WebsiteRole | null = website.ownerUserId === operator.userId ? "owner" : null;
  if (!role) {
    const members = await store.listWebsiteMembers(websiteId);
    const active = members.find((m) => m.userId === operator.userId && m.status === "active");
    role = active ? active.role : null;
  }
  if (!role || ROLE_ORDER[role] < ROLE_ORDER.owner) {
    throw createHttpError("Insufficient permissions to manage alerts.", 403, "forbidden");
  }
  return { operator, website };
}

function sanitizeAlertView(rule: AlertRecord, nowMs: number) {
  const c = normalizeAlertCounters(rule, nowMs);
  const parseList = (raw?: string | null): string[] => {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  const parseObj = <T>(raw?: string | null): T | null => {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  };
  return {
    alertId: rule.alertId,
    name: rule.name,
    trigger: rule.trigger,
    goalNames: parseList(rule.goalNamesJson),
    threshold: parseObj(rule.thresholdJson),
    filters: parseObj<Record<string, string>>(rule.filtersJson) ?? {},
    destinationType: rule.destinationType,
    recipients: parseList(rule.recipientsJson),
    webhookUrl: rule.webhookUrl ?? null,
    hasWebhookSecret: Boolean(rule.webhookSecretEncrypted),
    subject: rule.subject ?? null,
    message: rule.message,
    enabled: rule.enabled,
    revision: rule.definitionRevision,
    triggerCount: c.triggerCount,
    deliveryCount: c.deliveryCount,
    sentCount: c.sentCount,
    failedCount: c.failedCount,
    monthlyCount: c.monthlyCount,
    dailyCount: c.dailyCount,
    lastTriggeredAt: rule.lastTriggeredAt ?? null,
    lastError: rule.lastError ?? null,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt,
  };
}

export function defineDataFestConvexNodeActions(options: ConvexNodeActionsExtraOptions) {
  const { authHost, internalFunctions } = options;
  const lookupFn = options.dnsLookup ?? defaultDnsLookup;

  const storeInternals = {
    storeReadPage: internalFunctions.storeReadPage,
    storeGetById: internalFunctions.storeGetById,
    storeMutate: internalFunctions.storeMutate,
    storeReadBatch: (internalFunctions as Record<string, unknown>).storeReadBatch,
  };

  const verifyWebhookUrl = internalActionGeneric({
    args: {
      url: v.string(),
    },
    handler: async (_ctx, args) => {
      try {
        const verified = await resolveAndVerifyPublicTarget(args.url, lookupFn);
        return {
          ok: true,
          addresses: verified.addresses.map((a) => a.address),
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Webhook URL verification failed.",
        };
      }
    },
  });

  const safeFetch = internalActionGeneric({
    args: {
      url: v.string(),
      method: v.optional(v.string()),
      headers: v.optional(v.any()),
      body: v.optional(v.string()),
      timeoutMs: v.optional(v.number()),
    },
    handler: async (_ctx, args) => {
      const headers: Record<string, string> = {};
      if (args.headers && typeof args.headers === "object") {
        for (const [k, val] of Object.entries(args.headers)) {
          if (typeof val === "string") {
            headers[k] = val;
          }
        }
      }
      const fetcher = createConvexNodeSafeFetch(lookupFn);
      return await fetcher({
        url: args.url,
        method: args.method,
        headers,
        body: args.body,
        timeoutMs: args.timeoutMs,
      });
    },
  });

  const dispatchWebhook = internalActionGeneric({
    args: {
      url: v.string(),
      headers: v.any(),
      body: v.string(),
      timeoutMs: v.optional(v.number()),
      deliveryId: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
      let outcome: { status: number; ok: boolean; error?: string };
      try {
        const verified = await resolveAndVerifyPublicTarget(args.url, lookupFn);
        const headers: Record<string, string> = {};
        if (args.headers && typeof args.headers === "object") {
          for (const [k, val] of Object.entries(args.headers)) {
            if (typeof val === "string") {
              headers[k] = val;
            }
          }
        }
        outcome = await sendPinnedHttpsRequest({
          url: verified.url,
          pinned: verified.addresses[0],
          headers,
          body: args.body,
          timeoutMs: Math.max(500, Math.min(30_000, args.timeoutMs ?? 10_000)),
        });
      } catch (err) {
        outcome = {
          status: 0,
          ok: false,
          error: err instanceof Error ? err.message : "Webhook SSRF check failed.",
        };
      }
      if (args.deliveryId && internalFunctions.updateDeliveryStatusInternal) {
        await ctx.runMutation(
          internalFunctions.updateDeliveryStatusInternal as FunctionReference<"mutation", "internal">,
          {
            deliveryId: args.deliveryId,
            status: outcome.ok ? "sent" : "failed",
            patch: outcome.ok ? undefined : { error: outcome.error ?? "Webhook delivery failed." },
          },
        );
      }
      return outcome;
    },
  });

  const dispatchEmail = internalActionGeneric({
    args: {
      to: v.union(v.string(), v.array(v.string())),
      subject: v.string(),
      text: v.string(),
      html: v.optional(v.string()),
      replyTo: v.optional(v.string()),
      idempotencyKey: v.optional(v.string()),
      deliveryId: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
      if (!options.mailer) {
        if (args.deliveryId && internalFunctions.updateDeliveryStatusInternal) {
          await ctx.runMutation(
            internalFunctions.updateDeliveryStatusInternal as FunctionReference<"mutation", "internal">,
            {
              deliveryId: args.deliveryId,
              status: "skipped",
              patch: { error: "Mailer adapter not configured." },
            },
          );
        }
        return { skipped: true };
      }
      try {
        const sent = await options.mailer.sendEmail({
          to: args.to,
          subject: args.subject,
          text: args.text,
          html: args.html,
          replyTo: args.replyTo,
          idempotencyKey: args.idempotencyKey,
        });
        if (args.deliveryId && internalFunctions.updateDeliveryStatusInternal) {
          await ctx.runMutation(
            internalFunctions.updateDeliveryStatusInternal as FunctionReference<"mutation", "internal">,
            {
              deliveryId: args.deliveryId,
              status: "sent",
              patch: {
                providerMessageId: sent.providerMessageId ?? undefined,
              },
            },
          );
        }
        return {
          skipped: false,
          providerMessageId: sent.providerMessageId,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : "Email dispatch failed.";
        if (args.deliveryId && internalFunctions.updateDeliveryStatusInternal) {
          await ctx.runMutation(
            internalFunctions.updateDeliveryStatusInternal as FunctionReference<"mutation", "internal">,
            {
              deliveryId: args.deliveryId,
              status: "failed",
              patch: { error: message },
            },
          );
        }
        throw err;
      }
    },
  });

  const saveAlert = actionGeneric({
    args: {
      websiteId: v.string(),
      input: v.optional(v.any()),
      alert: v.optional(v.any()),
      expectedRevision: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
      const { alert: rawAlert, input: rawInput, expectedRevision, ...topLevel } = args as Record<string, unknown>;
      const payload = (rawInput ?? rawAlert ?? topLevel) as Partial<SaveAlertCommand> & Record<string, unknown>;
      const websiteId = String(payload.websiteId ?? args.websiteId);
      const baseStore = new ConvexAnalyticsStore(
        {
          runQuery: (ref, a) => ctx.runQuery(ref as FunctionReference<"query", "public" | "internal">, a),
          runMutation: (ref, a) => ctx.runMutation(ref as FunctionReference<"mutation", "public" | "internal">, a),
        },
        { internalFunctions: storeInternals },
      );
      await authorizeMember(authHost, ctx, baseStore, websiteId);

      const storeProxy = new Proxy(baseStore, {
        get(target, prop, receiver) {
          if (prop === "saveAlert" && internalFunctions.saveAlertInternal) {
            return async (input: any, expRev?: number) =>
              await ctx.runMutation(
                internalFunctions.saveAlertInternal as FunctionReference<"mutation", "internal">,
                {
                  input,
                  expectedRevision: expRev,
                },
              );
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const rawKeys = getEnvEncryptionKeys(options.encryptionKeys);
      const keyRing = rawKeys ? parseEncryptionKeyRing(rawKeys) : undefined;
      const now = typeof options.nowMs === "function" ? options.nowMs() : Date.now();
      const cmd: SaveAlertCommand = {
        ...(payload as SaveAlertCommand),
        websiteId,
        expectedRevision:
          (typeof expectedRevision === "number" ? expectedRevision : undefined) ?? payload.expectedRevision,
      };
      const saved = await saveAlertWithGuard(storeProxy, cmd, {
        keyRing,
        webhookUrlVerifier: async (url: string) => {
          try {
            await resolveAndVerifyPublicTarget(url, lookupFn);
            return { ok: true };
          } catch (err) {
            return {
              ok: false,
              error: err instanceof Error ? err.message : "Webhook URL verification failed.",
            };
          }
        },
      });
      return sanitizeAlertView(saved, now);
    },
  });

  return {
    verifyWebhookUrl,
    safeFetch,
    dispatchWebhook,
    dispatchEmail,
    saveAlert,
  };
}
