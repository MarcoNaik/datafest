import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import {
  parseIpv4,
  parseIpv6,
  unwrapMappedIpv4,
  type SafeUrlFetcher,
  type WebhookDispatcher,
  type WebhookUrlVerifier,
} from "@datafest/core";

export type { SafeUrlFetcher, WebhookDispatcher, WebhookUrlVerifier };

export type DnsRecord = {
  address: string;
  family: 4 | 6;
};

export type NodeDnsLookup = (hostname: string) => Promise<DnsRecord[]>;

export type NodeSsrfGuardOptions = {
  dnsLookup?: NodeDnsLookup;
  maxResponseBytes?: number;
};

export type NodeSsrfGuards = {
  webhookUrlVerifier: WebhookUrlVerifier;
  webhookDispatcher: WebhookDispatcher;
  safeFetch: SafeUrlFetcher;
};

type SsrfGuardError = Error & {
  statusCode: number;
  code: string;
};

const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

function createSsrfError(message: string, statusCode: number, code: string): SsrfGuardError {
  const err = new Error(message) as SsrfGuardError;
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function normalizeOptions(
  optionsOrLookup?: NodeDnsLookup | NodeSsrfGuardOptions,
): NodeSsrfGuardOptions {
  if (typeof optionsOrLookup === "function") {
    return { dnsLookup: optionsOrLookup };
  }
  return optionsOrLookup ?? {};
}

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

function isBlockedNumericOrReservedHostname(hostname: string): boolean {
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return true;
  }
  if (/^\d+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
    return true;
  }
  const parts = hostname.split(".");
  if (
    parts.length >= 2 &&
    parts.length <= 4 &&
    parts.every((part) => /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(part))
  ) {
    return net.isIP(hostname) !== 4;
  }
  return false;
}

async function resolveAndVerifyPublicTarget(
  rawUrl: string,
  lookupFn: NodeDnsLookup,
): Promise<{ url: URL; addresses: DnsRecord[] }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw createSsrfError("Invalid webhook URL.", 400, "invalid_webhook_url");
  }
  if (parsed.protocol !== "https:") {
    throw createSsrfError("Webhook URL must use HTTPS.", 400, "invalid_webhook_protocol");
  }
  if (parsed.username || parsed.password) {
    throw createSsrfError(
      "Webhook URL must not include credentials.",
      400,
      "invalid_webhook_credentials",
    );
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").trim().toLowerCase();
  if (isBlockedNumericOrReservedHostname(hostname)) {
    throw createSsrfError("Webhook target resolves to a blocked host.", 400, "blocked_webhook_host");
  }
  const ipFamily = net.isIP(hostname);
  if (ipFamily !== 0) {
    if (!isPublicRoutableIp(hostname)) {
      throw createSsrfError(
        "Webhook target IP address is not publicly routable.",
        400,
        "blocked_webhook_ip",
      );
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
    throw createSsrfError("Unable to resolve webhook hostname.", 400, "webhook_dns_failed");
  }
  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw createSsrfError("Webhook hostname returned no DNS records.", 400, "webhook_dns_empty");
  }
  for (const entry of resolved) {
    if (!isPublicRoutableIp(entry.address)) {
      throw createSsrfError(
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
  maxResponseBytes: number;
}): Promise<{ status: number; ok: boolean; error?: string; text: string }> {
  return await new Promise((resolve) => {
    const port = input.url.port ? Number.parseInt(input.url.port, 10) : 443;
    const method = (input.method ?? "POST").toUpperCase();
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
        lookup: (_hostname, opts, cb) => {
          const lookupAll = Boolean(
            opts && typeof opts === "object" && (opts as { all?: boolean }).all,
          );
          if (lookupAll) {
            (cb as unknown as (err: null, addresses: DnsRecord[]) => void)(null, [
              { address: input.pinned.address, family: input.pinned.family },
            ]);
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
          if (totalBytes > input.maxResponseBytes) {
            req.destroy(new Error(`Upstream response exceeded ${input.maxResponseBytes} byte limit.`));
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

export function createNodeWebhookUrlVerifier(
  optionsOrLookup?: NodeDnsLookup | NodeSsrfGuardOptions,
): WebhookUrlVerifier {
  const opts = normalizeOptions(optionsOrLookup);
  const lookupFn = opts.dnsLookup ?? defaultDnsLookup;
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

export function createNodePinnedWebhookDispatcher(
  optionsOrLookup?: NodeDnsLookup | NodeSsrfGuardOptions,
): WebhookDispatcher {
  const opts = normalizeOptions(optionsOrLookup);
  const lookupFn = opts.dnsLookup ?? defaultDnsLookup;
  const maxResponseBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  return async (input) => {
    let verified: { url: URL; addresses: DnsRecord[] };
    try {
      verified = await resolveAndVerifyPublicTarget(input.url, lookupFn);
    } catch (err) {
      return {
        status: 0,
        ok: false,
        error: err instanceof Error ? err.message : "Webhook SSRF check failed.",
      };
    }
    const pinned = verified.addresses[0];
    if (!pinned) {
      return {
        status: 0,
        ok: false,
        error: "Webhook hostname returned no DNS records.",
      };
    }
    const outcome = await sendPinnedHttpsRequest({
      url: verified.url,
      pinned,
      method: "POST",
      headers: input.headers,
      body: input.body,
      timeoutMs: Math.max(500, Math.min(30_000, input.timeoutMs ?? 5_000)),
      maxResponseBytes,
    });
    return {
      status: outcome.status,
      ok: outcome.ok,
      error: outcome.error,
    };
  };
}

export function createNodeSafeUrlFetcher(
  optionsOrLookup?: NodeDnsLookup | NodeSsrfGuardOptions,
): SafeUrlFetcher {
  const opts = normalizeOptions(optionsOrLookup);
  const lookupFn = opts.dnsLookup ?? defaultDnsLookup;
  const maxResponseBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  return async (input) => {
    const verified = await resolveAndVerifyPublicTarget(input.url, lookupFn);
    const pinned = verified.addresses[0];
    if (!pinned) {
      throw createSsrfError("Webhook hostname returned no DNS records.", 400, "webhook_dns_empty");
    }
    const outcome = await sendPinnedHttpsRequest({
      url: verified.url,
      pinned,
      method: input.method ?? "GET",
      headers: input.headers ?? {},
      body: input.body,
      timeoutMs: Math.max(500, Math.min(30_000, input.timeoutMs ?? 15_000)),
      maxResponseBytes,
    });
    if (outcome.error && outcome.status === 0) {
      throw createSsrfError(outcome.error, 502, "upstream_fetch_failed");
    }
    if (outcome.status >= 300 && outcome.status < 400) {
      throw createSsrfError("HTTP redirects are blocked.", 400, "ssrf_redirect_blocked");
    }
    return {
      status: outcome.status,
      ok: outcome.ok,
      text: outcome.text,
    };
  };
}

export function createNodeSsrfGuards(
  optionsOrLookup?: NodeDnsLookup | NodeSsrfGuardOptions,
): NodeSsrfGuards {
  const opts = normalizeOptions(optionsOrLookup);
  return {
    webhookUrlVerifier: createNodeWebhookUrlVerifier(opts),
    webhookDispatcher: createNodePinnedWebhookDispatcher(opts),
    safeFetch: createNodeSafeUrlFetcher(opts),
  };
}
