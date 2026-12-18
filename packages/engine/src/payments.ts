import { UUID_RE, convertMinorWithRate, majorToMinor } from "@datafest/core";
import type {
  AnalyticsStore,
  CaptureAttributionSnapshot,
  FxRateProvider,
  NormalizedPaymentEvent,
  PaymentAdapter,
  PaymentProviderId,
  ReconcileCaptureResult,
  WebsiteRecord,
} from "@datafest/core";
import {
  base64ToBytes,
  createHttpError,
  hmacSha256Base64,
  hmacSha256Hex,
  requireCurrencyCode,
  timingSafeEqualStrings,
  type FetchLike,
} from "./crypto";

const DEFAULT_TIMESTAMP_TOLERANCE_SEC = 300;
const CHECKOUT_FREEZE_MS = 30 * 60_000;

function getHeader(headers: Headers, name: string): string | null {
  return headers.get(name) ?? headers.get(name.toLowerCase());
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function parseTimestampMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 10_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) {
        return n < 10_000_000_000 ? Math.round(n * 1000) : Math.round(n);
      }
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return fallbackMs;
}

function parseMinorNumber(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.round(Math.abs(raw));
  }
  if (typeof raw === "string") {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      return Math.round(Math.abs(parsed));
    }
  }
  return 0;
}

function parseMajorNumber(raw: unknown, currency: string): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return majorToMinor(Math.abs(raw), currency);
  }
  if (typeof raw === "string") {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      return majorToMinor(Math.abs(parsed), currency);
    }
  }
  return 0;
}

function parseJsonBody(rawBody: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw createHttpError("Invalid webhook JSON payload.", 400, "invalid_webhook_payload");
  }
  const obj = asRecord(parsed);
  if (!obj) {
    throw createHttpError("Webhook payload must be a JSON object.", 400, "invalid_webhook_payload");
  }
  return obj;
}

function extractRawMetadata(raw: unknown): Record<string, string> | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    const str = typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : undefined;
    if (str !== undefined && str.length > 0 && Object.keys(out).length < 25) {
      out[k] = str.slice(0, 500);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractVisitorHint(meta?: Record<string, string>): string | undefined {
  if (!meta) return undefined;
  const candidate =
    meta.datafest_visitor_id ??
    meta.visitorId ??
    meta.visitor_id ??
    meta._datafest_visitor_id;
  if (candidate && UUID_RE.test(candidate)) return candidate;
  return candidate;
}

function extractCheckoutHint(meta?: Record<string, string>): string | undefined {
  if (!meta) return undefined;
  return (
    meta.datafest_checkout_id ??
    meta.checkoutId ??
    meta.checkout_id ??
    meta._datafest_checkout_id ??
    meta.session_id
  );
}

function extractExternalUserHint(meta?: Record<string, string>): string | undefined {
  if (!meta) return undefined;
  return meta.user_id ?? meta.userId ?? meta.external_user_id ?? meta.externalUserId;
}

export class StripePaymentAdapter implements PaymentAdapter {
  readonly provider = "stripe" as const;

  async verifyAndParseWebhook(input: {
    headers: Headers;
    rawBody: string;
    webhookSecret: string;
    requestUrl: string;
    config?: Record<string, string>;
    nowMs?: number;
  }): Promise<NormalizedPaymentEvent[]> {
    const sigHeader = getHeader(input.headers, "stripe-signature");
    if (!sigHeader || !input.webhookSecret) {
      throw createHttpError("Missing Stripe signature.", 401, "invalid_webhook_signature");
    }
    let timestampStr = "";
    const v1Sigs: string[] = [];
    for (const part of sigHeader.split(",")) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (k === "t") timestampStr = v;
      else if (k === "v1" && v) v1Sigs.push(v);
    }
    const tsSec = Number.parseInt(timestampStr, 10);
    if (!Number.isFinite(tsSec) || v1Sigs.length === 0) {
      throw createHttpError("Malformed Stripe signature header.", 401, "invalid_webhook_signature");
    }
    const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
    if (Math.abs(nowSec - tsSec) > DEFAULT_TIMESTAMP_TOLERANCE_SEC) {
      throw createHttpError("Stripe webhook timestamp outside tolerance.", 401, "webhook_timestamp_expired");
    }
    const expected = await hmacSha256Hex(input.webhookSecret, `${timestampStr}.${input.rawBody}`);
    const matched = v1Sigs.some((sig) => timingSafeEqualStrings(sig.toLowerCase(), expected.toLowerCase()));
    if (!matched) {
      throw createHttpError("Invalid Stripe signature.", 401, "invalid_webhook_signature");
    }

    const payload = parseJsonBody(input.rawBody);
    const eventType = asString(payload.type) ?? "";
    const dataWrap = asRecord(payload.data);
    const obj = asRecord(dataWrap?.object);
    if (!obj) return [];

    const now = input.nowMs ?? Date.now();
    const occurredAt = parseTimestampMs(obj.created ?? payload.created, now);
    const meta = extractRawMetadata(obj.metadata);

    if (
      eventType === "checkout.session.completed" ||
      eventType === "checkout.session.async_payment_succeeded"
    ) {
      const paymentStatus = asString(obj.payment_status);
      if (paymentStatus === "unpaid") return [];
      const currency = requireCurrencyCode(asString(obj.currency) ?? "USD", "USD");
      const amountMinor = parseMinorNumber(obj.amount_total ?? obj.amount_subtotal ?? 0);
      const paymentId = asString(obj.payment_intent) ?? asString(obj.id) ?? asString(payload.id);
      if (!paymentId) return [];
      const clientRef = asString(obj.client_reference_id);
      const visitorId =
        extractVisitorHint(meta) ?? (clientRef && UUID_RE.test(clientRef) ? clientRef : undefined);
      const checkoutId = extractCheckoutHint(meta) ?? asString(obj.id);
      const externalUserId =
        extractExternalUserHint(meta) ??
        (clientRef && !UUID_RE.test(clientRef) ? clientRef : undefined);
      const isFreeTrial = amountMinor === 0 || obj.mode === "setup" || meta?.is_free_trial === "true";
      return [
        {
          kind: "capture",
          provider: "stripe",
          paymentId,
          amountMinor,
          currency,
          occurredAt,
          visitorId,
          checkoutId,
          externalUserId,
          customerId: asString(obj.customer),
          isRenewal: meta?.is_renewal === "true" || meta?.isRenewal === "true",
          isFreeTrial,
          rawMetadata: meta,
        },
      ];
    }

    if (
      eventType === "payment_intent.succeeded" ||
      eventType === "charge.succeeded" ||
      eventType === "invoice.payment_succeeded" ||
      eventType === "invoice.paid"
    ) {
      const currency = requireCurrencyCode(asString(obj.currency) ?? "USD", "USD");
      const amountMinor = parseMinorNumber(
        obj.amount_received ?? obj.amount_paid ?? obj.amount ?? 0,
      );
      const paymentId =
        asString(obj.payment_intent) ?? asString(obj.charge) ?? asString(obj.id) ?? asString(payload.id);
      if (!paymentId) return [];
      const billingReason = asString(obj.billing_reason);
      const isRenewal =
        billingReason === "subscription_cycle" ||
        meta?.is_renewal === "true" ||
        meta?.isRenewal === "true";
      const isFreeTrial = amountMinor === 0 || meta?.is_free_trial === "true";
      return [
        {
          kind: "capture",
          provider: "stripe",
          paymentId,
          amountMinor,
          currency,
          occurredAt,
          visitorId: extractVisitorHint(meta),
          checkoutId: extractCheckoutHint(meta),
          externalUserId: extractExternalUserHint(meta),
          customerId: asString(obj.customer),
          isRenewal,
          isFreeTrial,
          rawMetadata: meta,
        },
      ];
    }

    if (eventType === "charge.refunded") {
      const currency = requireCurrencyCode(asString(obj.currency) ?? "USD", "USD");
      const paymentId = asString(obj.payment_intent) ?? asString(obj.id);
      if (!paymentId) return [];
      const refundsObj = asRecord(obj.refunds);
      const refundRows = Array.isArray(refundsObj?.data) ? refundsObj.data : [];
      if (refundRows.length > 0) {
        const events: NormalizedPaymentEvent[] = [];
        for (const rRaw of refundRows) {
          const r = asRecord(rRaw);
          if (!r) continue;
          const rId = asString(r.id);
          if (!rId) continue;
          events.push({
            kind: "refund",
            provider: "stripe",
            paymentId,
            refundId: rId,
            amountMinor: parseMinorNumber(r.amount),
            currency: requireCurrencyCode(asString(r.currency) ?? currency, currency),
            occurredAt: parseTimestampMs(r.created, occurredAt),
            visitorId: extractVisitorHint(meta),
            externalUserId: extractExternalUserHint(meta),
            customerId: asString(obj.customer),
            isRenewal: false,
            isFreeTrial: false,
            rawMetadata: meta,
          });
        }
        if (events.length > 0) return events;
      }
      return [
        {
          kind: "refund",
          provider: "stripe",
          paymentId,
          refundId: asString(payload.id) ?? `${paymentId}:refund`,
          amountMinor: parseMinorNumber(obj.amount_refunded ?? obj.amount),
          currency,
          occurredAt,
          visitorId: extractVisitorHint(meta),
          externalUserId: extractExternalUserHint(meta),
          customerId: asString(obj.customer),
          isRenewal: false,
          isFreeTrial: false,
          rawMetadata: meta,
        },
      ];
    }

    if (eventType === "refund.created" || eventType === "refund.updated") {
      const paymentId = asString(obj.payment_intent) ?? asString(obj.charge);
      const refundId = asString(obj.id);
      if (!paymentId || !refundId) return [];
      return [
        {
          kind: "refund",
          provider: "stripe",
          paymentId,
          refundId,
          amountMinor: parseMinorNumber(obj.amount),
          currency: requireCurrencyCode(asString(obj.currency) ?? "USD", "USD"),
          occurredAt,
          visitorId: extractVisitorHint(meta),
          externalUserId: extractExternalUserHint(meta),
          isRenewal: false,
          isFreeTrial: false,
          rawMetadata: meta,
        },
      ];
    }

    return [];
  }
}

export class LemonSqueezyPaymentAdapter implements PaymentAdapter {
  readonly provider = "lemonsqueezy" as const;

  async verifyAndParseWebhook(input: {
    headers: Headers;
    rawBody: string;
    webhookSecret: string;
    requestUrl: string;
    config?: Record<string, string>;
    nowMs?: number;
  }): Promise<NormalizedPaymentEvent[]> {
    const sig = getHeader(input.headers, "x-signature");
    if (!sig || !input.webhookSecret) {
      throw createHttpError("Missing Lemon Squeezy signature.", 401, "invalid_webhook_signature");
    }
    const expected = await hmacSha256Hex(input.webhookSecret, input.rawBody);
    if (!timingSafeEqualStrings(sig.trim().toLowerCase(), expected.toLowerCase())) {
      throw createHttpError("Invalid Lemon Squeezy signature.", 401, "invalid_webhook_signature");
    }

    const payload = parseJsonBody(input.rawBody);
    const metaObj = asRecord(payload.meta);
    const dataObj = asRecord(payload.data);
    const attrs = asRecord(dataObj?.attributes);
    if (!metaObj || !dataObj || !attrs) return [];

    const eventName = asString(metaObj.event_name) ?? "";
    const customData = extractRawMetadata(metaObj.custom_data);
    const now = input.nowMs ?? Date.now();
    const occurredAt = parseTimestampMs(attrs.created_at ?? attrs.updated_at, now);
    const currency = requireCurrencyCode(asString(attrs.currency) ?? "USD", "USD");
    const dataId = asString(dataObj.id);
    if (!dataId) return [];

    if (eventName === "order_created" || eventName === "subscription_payment_success") {
      const paymentId = asString(attrs.order_id) ?? dataId;
      const amountMinor = parseMinorNumber(attrs.total ?? attrs.subtotal ?? 0);
      const billingReason = asString(attrs.billing_reason);
      const isRenewal =
        eventName === "subscription_payment_success" &&
        (billingReason === "renewal" || attrs.renewal === true);
      const isFreeTrial =
        amountMinor === 0 || attrs.status === "free" || attrs.trial === true;
      return [
        {
          kind: "capture",
          provider: "lemonsqueezy",
          paymentId,
          amountMinor,
          currency,
          occurredAt,
          visitorId: extractVisitorHint(customData),
          checkoutId: extractCheckoutHint(customData),
          externalUserId: extractExternalUserHint(customData),
          customerId: asString(attrs.customer_id),
          isRenewal,
          isFreeTrial,
          rawMetadata: customData,
        },
      ];
    }

    if (eventName === "order_refunded" || eventName === "subscription_payment_refunded") {
      const paymentId = asString(attrs.order_id) ?? dataId;
      const refundAmount = parseMinorNumber(attrs.refunded_amount ?? attrs.total ?? 0);
      return [
        {
          kind: "refund",
          provider: "lemonsqueezy",
          paymentId,
          refundId: asString(attrs.refund_id) ?? `ls_ref_${dataId}`,
          amountMinor: refundAmount,
          currency,
          occurredAt: parseTimestampMs(attrs.refunded_at ?? attrs.updated_at, occurredAt),
          visitorId: extractVisitorHint(customData),
          externalUserId: extractExternalUserHint(customData),
          customerId: asString(attrs.customer_id),
          isRenewal: false,
          isFreeTrial: false,
          rawMetadata: customData,
        },
      ];
    }

    return [];
  }
}

export class PolarPaymentAdapter implements PaymentAdapter {
  readonly provider = "polar" as const;

  async verifyAndParseWebhook(input: {
    headers: Headers;
    rawBody: string;
    webhookSecret: string;
    requestUrl: string;
    config?: Record<string, string>;
    nowMs?: number;
  }): Promise<NormalizedPaymentEvent[]> {
    const webhookId = getHeader(input.headers, "webhook-id");
    const webhookTimestamp = getHeader(input.headers, "webhook-timestamp");
    const webhookSignature = getHeader(input.headers, "webhook-signature");
    if (!webhookId || !webhookTimestamp || !webhookSignature || !input.webhookSecret) {
      throw createHttpError("Missing Polar Standard Webhooks headers.", 401, "invalid_webhook_signature");
    }

    const tsSec = Number.parseInt(webhookTimestamp.trim(), 10);
    if (!Number.isFinite(tsSec)) {
      throw createHttpError("Malformed Polar webhook-timestamp.", 401, "invalid_webhook_signature");
    }
    const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
    if (Math.abs(nowSec - tsSec) > DEFAULT_TIMESTAMP_TOLERANCE_SEC) {
      throw createHttpError("Polar webhook timestamp outside tolerance.", 401, "webhook_timestamp_expired");
    }

    let keyBytes: string | Uint8Array = input.webhookSecret;
    if (input.webhookSecret.startsWith("whsec_")) {
      keyBytes = base64ToBytes(input.webhookSecret.slice(6));
    } else if (input.config?.secretEncoding === "base64") {
      keyBytes = base64ToBytes(input.webhookSecret);
    }

    const signedContent = `${webhookId.trim()}.${webhookTimestamp.trim()}.${input.rawBody}`;
    const expectedB64 = await hmacSha256Base64(keyBytes, signedContent);
    const sigTokens = webhookSignature
      .trim()
      .split(/\s+/)
      .filter((t) => t.startsWith("v1,"))
      .map((t) => t.slice(3));
    if (sigTokens.length === 0 || !sigTokens.some((tok) => timingSafeEqualStrings(tok, expectedB64))) {
      throw createHttpError("Invalid Polar webhook signature.", 401, "invalid_webhook_signature");
    }

    const payload = parseJsonBody(input.rawBody);
    const eventType = asString(payload.type) ?? "";
    const data = asRecord(payload.data);
    if (!data) return [];

    const meta = extractRawMetadata(data.metadata);
    const now = input.nowMs ?? Date.now();
    const occurredAt = parseTimestampMs(data.created_at ?? payload.timestamp, now);
    const currency = requireCurrencyCode(asString(data.currency) ?? "USD", "USD");

    if (eventType === "order.created" || eventType === "order.paid") {
      const paymentId = asString(data.id);
      if (!paymentId) return [];
      const amountMinor = parseMinorNumber(data.total_amount ?? data.net_amount ?? data.amount ?? 0);
      const billingReason = asString(data.billing_reason);
      const isRenewal =
        billingReason === "subscription_cycle" ||
        billingReason === "subscription_update" ||
        meta?.is_renewal === "true";
      const isFreeTrial = amountMinor === 0 || meta?.is_free_trial === "true";
      return [
        {
          kind: "capture",
          provider: "polar",
          paymentId,
          amountMinor,
          currency,
          occurredAt,
          visitorId: extractVisitorHint(meta),
          checkoutId: extractCheckoutHint(meta) ?? asString(data.checkout_id),
          externalUserId: extractExternalUserHint(meta),
          customerId: asString(data.customer_id),
          isRenewal,
          isFreeTrial,
          rawMetadata: meta,
        },
      ];
    }

    if (eventType === "order.refunded" || eventType === "refund.created") {
      const isRefundObj = eventType === "refund.created";
      const paymentId = isRefundObj ? asString(data.order_id) : asString(data.id);
      if (!paymentId) return [];
      const refundId = isRefundObj
        ? asString(data.id)
        : asString(data.refund_id) ?? `polar_ref_${paymentId}`;
      const amountMinor = parseMinorNumber(
        data.refunded_amount ?? data.amount ?? data.total_amount ?? 0,
      );
      return [
        {
          kind: "refund",
          provider: "polar",
          paymentId,
          refundId,
          amountMinor,
          currency,
          occurredAt: parseTimestampMs(data.modified_at ?? data.created_at, occurredAt),
          visitorId: extractVisitorHint(meta),
          externalUserId: extractExternalUserHint(meta),
          customerId: asString(data.customer_id),
          isRenewal: false,
          isFreeTrial: false,
          rawMetadata: meta,
        },
      ];
    }

    return [];
  }
}

export class PaddlePaymentAdapter implements PaymentAdapter {
  readonly provider = "paddle" as const;
  private readonly fetchFn: FetchLike;

  constructor(options: { fetchFn?: FetchLike } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async verifyAndParseWebhook(input: {
    headers: Headers;
    rawBody: string;
    webhookSecret: string;
    requestUrl: string;
    config?: Record<string, string>;
    nowMs?: number;
  }): Promise<NormalizedPaymentEvent[]> {
    const sigHeader = getHeader(input.headers, "paddle-signature");
    if (!sigHeader || !input.webhookSecret) {
      throw createHttpError("Missing Paddle signature.", 401, "invalid_webhook_signature");
    }
    let ts = "";
    const h1Sigs: string[] = [];
    for (const part of sigHeader.split(";")) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (k === "ts") ts = v;
      else if (k === "h1" && v) h1Sigs.push(v);
    }
    const tsSec = Number.parseInt(ts, 10);
    if (!Number.isFinite(tsSec) || h1Sigs.length === 0) {
      throw createHttpError("Malformed Paddle signature header.", 401, "invalid_webhook_signature");
    }
    const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
    if (Math.abs(nowSec - tsSec) > DEFAULT_TIMESTAMP_TOLERANCE_SEC) {
      throw createHttpError("Paddle webhook timestamp outside tolerance.", 401, "webhook_timestamp_expired");
    }

    const expected = await hmacSha256Hex(input.webhookSecret, `${ts}:${input.rawBody}`);
    const matched = h1Sigs.some((sig) => timingSafeEqualStrings(sig.toLowerCase(), expected.toLowerCase()));
    if (!matched) {
      throw createHttpError("Invalid Paddle signature.", 401, "invalid_webhook_signature");
    }

    const payload = parseJsonBody(input.rawBody);
    return this.normalizeWebhookPayload(payload, input.nowMs ?? Date.now());
  }

  private normalizeWebhookPayload(
    payload: Record<string, unknown>,
    fallbackMs: number,
  ): NormalizedPaymentEvent[] {
    const eventType = asString(payload.event_type) ?? "";
    const data = asRecord(payload.data);
    if (!data) return [];

    const customData = extractRawMetadata(data.custom_data);
    const occurredAt = parseTimestampMs(payload.occurred_at ?? data.created_at, fallbackMs);

    if (eventType === "transaction.completed" || eventType === "transaction.paid") {
      const ev = this.normalizeTransactionRecord(data, occurredAt, customData);
      return ev ? [ev] : [];
    }

    if (eventType === "adjustment.created" || eventType === "adjustment.updated") {
      const action = asString(data.action);
      if (action && action !== "refund" && action !== "chargeback") return [];
      const paymentId = asString(data.transaction_id);
      const refundId = asString(data.id);
      if (!paymentId || !refundId) return [];
      const totals = asRecord(data.totals);
      const currency = requireCurrencyCode(
        asString(data.currency_code) ?? asString(totals?.currency_code) ?? "USD",
        "USD",
      );
      const amountMinor = parseMinorNumber(totals?.total ?? totals?.subtotal ?? 0);
      return [
        {
          kind: "refund",
          provider: "paddle",
          paymentId,
          refundId,
          amountMinor,
          currency,
          occurredAt,
          visitorId: extractVisitorHint(customData),
          externalUserId: extractExternalUserHint(customData),
          customerId: asString(data.customer_id),
          isRenewal: false,
          isFreeTrial: false,
          rawMetadata: customData,
        },
      ];
    }

    return [];
  }

  private normalizeTransactionRecord(
    data: Record<string, unknown>,
    fallbackMs: number,
    customData?: Record<string, string>,
  ): NormalizedPaymentEvent | null {
    const meta = customData ?? extractRawMetadata(data.custom_data);
    const paymentId = asString(data.id);
    if (!paymentId) return null;
    const details = asRecord(data.details);
    const totals = asRecord(details?.totals);
    const checkout = asRecord(data.checkout);
    const currency = requireCurrencyCode(
      asString(data.currency_code) ?? asString(totals?.currency_code) ?? "USD",
      "USD",
    );
    const amountRaw = totals?.grand_total ?? totals?.total ?? totals?.subtotal ?? 0;
    const amountMinor =
      typeof amountRaw === "string" && amountRaw.includes(".")
        ? parseMajorNumber(amountRaw, currency)
        : parseMinorNumber(amountRaw);
    const origin = asString(data.origin);
    const isRenewal =
      origin === "subscription_recurring" ||
      origin === "subscription_charge" ||
      meta?.is_renewal === "true";
    const isFreeTrial = amountMinor === 0 || meta?.is_free_trial === "true";
    return {
      kind: "capture",
      provider: "paddle",
      paymentId,
      amountMinor,
      currency,
      occurredAt: parseTimestampMs(data.billed_at ?? data.created_at, fallbackMs),
      visitorId: extractVisitorHint(meta),
      checkoutId: extractCheckoutHint(meta) ?? asString(checkout?.transaction_id) ?? asString(checkout?.id),
      externalUserId: extractExternalUserHint(meta),
      customerId: asString(data.customer_id),
      isRenewal,
      isFreeTrial,
      rawMetadata: meta,
    };
  }

  async validateCredentials(credentials: Record<string, string>): Promise<{
    ok: boolean;
    currency?: string;
    keyExpiresAt?: string | null;
    error?: string;
  }> {
    const apiKey = credentials.apiKey?.trim();
    if (!apiKey) {
      return { ok: false, error: "Paddle API key is required." };
    }
    const baseUrl =
      credentials.environment === "sandbox"
        ? "https://sandbox-api.paddle.com"
        : "https://api.paddle.com";
    try {
      const res = await this.fetchFn(`${baseUrl}/businesses?per_page=1`, {
        headers: { authorization: `Bearer ${apiKey}` },
        redirect: "error",
      });
      if (!res.ok) {
        return { ok: false, error: `Paddle validation failed (${res.status}).` };
      }
      const body = (await res.json()) as { data?: Array<{ default_currency_code?: string }> };
      return {
        ok: true,
        currency: body.data?.[0]?.default_currency_code,
        keyExpiresAt: null,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Paddle request failed.",
      };
    }
  }

  async resyncHistory(input: {
    credentials: Record<string, string>;
    sinceMs?: number;
    cursor?: string;
  }): Promise<{ events: NormalizedPaymentEvent[]; nextCursor: string | null }> {
    const apiKey = input.credentials.apiKey?.trim();
    if (!apiKey) {
      throw createHttpError("Paddle API key is required for resync.", 400, "missing_credentials");
    }
    const baseUrl =
      input.credentials.environment === "sandbox"
        ? "https://sandbox-api.paddle.com"
        : "https://api.paddle.com";
    const url = new URL(`${baseUrl}/transactions`);
    url.searchParams.set("status", "completed,paid");
    url.searchParams.set("per_page", "50");
    if (input.cursor) {
      url.searchParams.set("after", input.cursor);
    }
    const res = await this.fetchFn(url.toString(), {
      headers: { authorization: `Bearer ${apiKey}` },
      redirect: "error",
    });
    if (!res.ok) {
      throw createHttpError(`Paddle history resync failed (${res.status}).`, 502, "paddle_sync_error");
    }
    const json = (await res.json()) as {
      data?: Array<Record<string, unknown>>;
      meta?: { pagination?: { has_more?: boolean; next?: string } };
    };
    const events: NormalizedPaymentEvent[] = [];
    const now = Date.now();
    for (const tx of json.data ?? []) {
      const ev = this.normalizeTransactionRecord(tx, now);
      if (!ev) continue;
      if (input.sinceMs && ev.occurredAt < input.sinceMs) continue;
      events.push(ev);
    }
    let nextCursor: string | null = null;
    const nextUrl = json.meta?.pagination?.next;
    if (json.meta?.pagination?.has_more && nextUrl) {
      try {
        nextCursor = new URL(nextUrl).searchParams.get("after");
      } catch {
        nextCursor = nextUrl;
      }
    }
    return { events, nextCursor };
  }
}

export class SquarePaymentAdapter implements PaymentAdapter {
  readonly provider = "square" as const;

  async verifyAndParseWebhook(input: {
    headers: Headers;
    rawBody: string;
    webhookSecret: string;
    requestUrl: string;
    config?: Record<string, string>;
    nowMs?: number;
  }): Promise<NormalizedPaymentEvent[]> {
    const sig = getHeader(input.headers, "x-square-hmacsha256-signature");
    if (!sig || !input.webhookSecret) {
      throw createHttpError("Missing Square webhook signature.", 401, "invalid_webhook_signature");
    }
    const notificationUrl = input.config?.notificationUrl ?? input.requestUrl;
    const expected = await hmacSha256Base64(input.webhookSecret, `${notificationUrl}${input.rawBody}`);
    if (!timingSafeEqualStrings(sig.trim(), expected)) {
      throw createHttpError("Invalid Square webhook signature.", 401, "invalid_webhook_signature");
    }

    const payload = parseJsonBody(input.rawBody);
    const eventType = asString(payload.type) ?? "";
    const dataWrap = asRecord(payload.data);
    const obj = asRecord(dataWrap?.object);
    if (!obj) return [];

    const now = input.nowMs ?? Date.now();
    const occurredAt = parseTimestampMs(payload.created_at, now);

    const payment = asRecord(obj.payment);
    if (
      payment &&
      (eventType === "payment.updated" ||
        eventType === "payment.created" ||
        eventType === "payment.completed")
    ) {
      if (asString(payment.status) !== "COMPLETED") return [];
      const amountMoney = asRecord(payment.amount_money ?? payment.total_money);
      const currency = requireCurrencyCode(asString(amountMoney?.currency) ?? "USD", "USD");
      const amountMinor = parseMinorNumber(amountMoney?.amount ?? 0);
      const paymentId = asString(payment.id);
      if (!paymentId) return [];
      const note = asString(payment.note) ?? "";
      const dfvMatch = /\bdfv:([A-Za-z0-9-]{8,64})/.exec(note);
      const chkMatch = /\bcheckout:([A-Za-z0-9_-]{4,100})/.exec(note);
      const meta = extractRawMetadata(payment.metadata);
      return [
        {
          kind: "capture",
          provider: "square",
          paymentId,
          amountMinor,
          currency,
          occurredAt: parseTimestampMs(payment.created_at ?? payment.updated_at, occurredAt),
          visitorId: extractVisitorHint(meta) ?? dfvMatch?.[1],
          checkoutId: extractCheckoutHint(meta) ?? chkMatch?.[1] ?? asString(payment.order_id),
          externalUserId: extractExternalUserHint(meta),
          customerId: asString(payment.customer_id),
          isRenewal: meta?.is_renewal === "true",
          isFreeTrial: amountMinor === 0,
          rawMetadata: meta,
        },
      ];
    }

    const refund = asRecord(obj.refund);
    if (refund && (eventType === "refund.created" || eventType === "refund.updated")) {
      const status = asString(refund.status);
      if (status && status !== "COMPLETED" && status !== "PENDING") return [];
      const paymentId = asString(refund.payment_id);
      const refundId = asString(refund.id);
      if (!paymentId || !refundId) return [];
      const amountMoney = asRecord(refund.amount_money);
      const currency = requireCurrencyCode(asString(amountMoney?.currency) ?? "USD", "USD");
      const amountMinor = parseMinorNumber(amountMoney?.amount ?? 0);
      return [
        {
          kind: "refund",
          provider: "square",
          paymentId,
          refundId,
          amountMinor,
          currency,
          occurredAt: parseTimestampMs(refund.created_at ?? refund.updated_at, occurredAt),
          isRenewal: false,
          isFreeTrial: false,
        },
      ];
    }

    return [];
  }
}

export class ShopifyPaymentAdapter implements PaymentAdapter {
  readonly provider = "shopify" as const;

  async verifyAndParseWebhook(input: {
    headers: Headers;
    rawBody: string;
    webhookSecret: string;
    requestUrl: string;
    config?: Record<string, string>;
    nowMs?: number;
  }): Promise<NormalizedPaymentEvent[]> {
    const sig = getHeader(input.headers, "x-shopify-hmac-sha256");
    if (!sig || !input.webhookSecret) {
      throw createHttpError("Missing Shopify webhook signature.", 401, "invalid_webhook_signature");
    }
    const expected = await hmacSha256Base64(input.webhookSecret, input.rawBody);
    if (!timingSafeEqualStrings(sig.trim(), expected)) {
      throw createHttpError("Invalid Shopify webhook signature.", 401, "invalid_webhook_signature");
    }

    const payload = parseJsonBody(input.rawBody);
    const topic = (getHeader(input.headers, "x-shopify-topic") ?? asString(payload.topic) ?? "").toLowerCase();
    const now = input.nowMs ?? Date.now();
    const noteAttrs: Record<string, string> = {};
    if (Array.isArray(payload.note_attributes)) {
      for (const item of payload.note_attributes) {
        const rec = asRecord(item);
        const name = asString(rec?.name);
        const val = asString(rec?.value);
        if (name && val) noteAttrs[name] = val;
      }
    }

    if (topic === "refunds/create" || (asString(payload.order_id) && Array.isArray(payload.transactions))) {
      const paymentId = asString(payload.order_id);
      const refundId = asString(payload.id);
      if (!paymentId || !refundId) return [];
      const txs = Array.isArray(payload.transactions) ? payload.transactions : [];
      let currency = requireCurrencyCode(asString(payload.currency) ?? "USD", "USD");
      let totalMinor = 0;
      for (const rawTx of txs) {
        const tx = asRecord(rawTx);
        if (!tx) continue;
        const txCur = requireCurrencyCode(asString(tx.currency) ?? currency, currency);
        currency = txCur;
        totalMinor += parseMajorNumber(tx.amount ?? 0, txCur);
      }
      if (totalMinor === 0 && payload.amount !== undefined) {
        totalMinor = parseMajorNumber(payload.amount, currency);
      }
      return [
        {
          kind: "refund",
          provider: "shopify",
          paymentId,
          refundId,
          amountMinor: totalMinor,
          currency,
          occurredAt: parseTimestampMs(payload.created_at ?? payload.processed_at, now),
          isRenewal: false,
          isFreeTrial: false,
          rawMetadata: Object.keys(noteAttrs).length > 0 ? noteAttrs : undefined,
        },
      ];
    }

    const paymentId = asString(payload.id) ?? asString(payload.order_number);
    if (!paymentId) return [];
    const currency = requireCurrencyCode(asString(payload.currency) ?? "USD", "USD");
    const amountMinor = parseMajorNumber(payload.total_price ?? payload.subtotal_price ?? 0, currency);
    const customer = asRecord(payload.customer);
    return [
      {
        kind: "capture",
        provider: "shopify",
        paymentId,
        amountMinor,
        currency,
        occurredAt: parseTimestampMs(payload.processed_at ?? payload.created_at, now),
        visitorId: extractVisitorHint(noteAttrs),
        checkoutId:
          extractCheckoutHint(noteAttrs) ??
          asString(payload.checkout_token) ??
          asString(payload.cart_token),
        externalUserId: extractExternalUserHint(noteAttrs) ?? asString(customer?.id),
        customerId: asString(customer?.id),
        isRenewal: noteAttrs.is_renewal === "true",
        isFreeTrial: amountMinor === 0,
        rawMetadata: Object.keys(noteAttrs).length > 0 ? noteAttrs : undefined,
      },
    ];
  }
}

export class WooCommercePaymentAdapter implements PaymentAdapter {
  readonly provider = "woocommerce" as const;

  async verifyAndParseWebhook(input: {
    headers: Headers;
    rawBody: string;
    webhookSecret: string;
    requestUrl: string;
    config?: Record<string, string>;
    nowMs?: number;
  }): Promise<NormalizedPaymentEvent[]> {
    const sig = getHeader(input.headers, "x-wc-webhook-signature");
    if (!sig || !input.webhookSecret) {
      throw createHttpError("Missing WooCommerce signature.", 401, "invalid_webhook_signature");
    }
    const expected = await hmacSha256Base64(input.webhookSecret, input.rawBody);
    if (!timingSafeEqualStrings(sig.trim(), expected)) {
      throw createHttpError("Invalid WooCommerce signature.", 401, "invalid_webhook_signature");
    }

    const payload = parseJsonBody(input.rawBody);
    const topic = (getHeader(input.headers, "x-wc-webhook-topic") ?? "").toLowerCase();
    const meta: Record<string, string> = {};
    if (Array.isArray(payload.meta_data)) {
      for (const item of payload.meta_data) {
        const rec = asRecord(item);
        const key = asString(rec?.key);
        const val = asString(rec?.value);
        if (key && val) meta[key] = val;
      }
    }
    const now = input.nowMs ?? Date.now();
    const currency = requireCurrencyCode(asString(payload.currency) ?? "USD", "USD");

    if (topic === "order.refunded" || asString(payload.status) === "refunded") {
      const paymentId = asString(payload.parent_id) ?? asString(payload.id);
      if (!paymentId) return [];
      const refundsList = Array.isArray(payload.refunds) ? payload.refunds : [];
      if (refundsList.length > 0) {
        return refundsList
          .map((rawRef) => {
            const ref = asRecord(rawRef);
            const refundId = asString(ref?.id);
            if (!refundId) return null;
            return {
              kind: "refund" as const,
              provider: "woocommerce" as const,
              paymentId,
              refundId,
              amountMinor: parseMajorNumber(ref?.total ?? ref?.amount ?? payload.total ?? 0, currency),
              currency,
              occurredAt: parseTimestampMs(payload.date_modified_gmt ?? payload.date_created_gmt, now),
              visitorId: extractVisitorHint(meta),
              isRenewal: false,
              isFreeTrial: false,
              rawMetadata: Object.keys(meta).length > 0 ? meta : undefined,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
      }
      return [
        {
          kind: "refund",
          provider: "woocommerce",
          paymentId,
          refundId: asString(payload.refund_id) ?? `wc_ref_${paymentId}`,
          amountMinor: parseMajorNumber(payload.amount ?? payload.total ?? 0, currency),
          currency,
          occurredAt: parseTimestampMs(payload.date_modified_gmt ?? payload.date_created_gmt, now),
          visitorId: extractVisitorHint(meta),
          isRenewal: false,
          isFreeTrial: false,
          rawMetadata: Object.keys(meta).length > 0 ? meta : undefined,
        },
      ];
    }

    const status = (asString(payload.status) ?? "").toLowerCase();
    if (status && status !== "completed" && status !== "processing" && !payload.date_paid_gmt) {
      return [];
    }
    const paymentId = asString(payload.id);
    if (!paymentId) return [];
    const amountMinor = parseMajorNumber(payload.total ?? 0, currency);
    return [
      {
        kind: "capture",
        provider: "woocommerce",
        paymentId,
        amountMinor,
        currency,
        occurredAt: parseTimestampMs(payload.date_paid_gmt ?? payload.date_created_gmt, now),
        visitorId: extractVisitorHint(meta),
        checkoutId: extractCheckoutHint(meta) ?? asString(payload.order_key),
        externalUserId: extractExternalUserHint(meta) ?? asString(payload.customer_id),
        customerId: asString(payload.customer_id),
        isRenewal: meta._subscription_renewal !== undefined || meta.is_renewal === "true",
        isFreeTrial: amountMinor === 0,
        rawMetadata: Object.keys(meta).length > 0 ? meta : undefined,
      },
    ];
  }
}

export class GenericWebhookPaymentAdapter implements PaymentAdapter {
  readonly provider = "generic" as const;

  async verifyAndParseWebhook(input: {
    headers: Headers;
    rawBody: string;
    webhookSecret: string;
    requestUrl: string;
    config?: Record<string, string>;
    nowMs?: number;
  }): Promise<NormalizedPaymentEvent[]> {
    if (!input.webhookSecret) {
      throw createHttpError("Webhook secret is not configured.", 401, "invalid_webhook_signature");
    }
    const sigHeader =
      getHeader(input.headers, "x-datafest-signature") ??
      getHeader(input.headers, "x-webhook-signature");
    if (sigHeader) {
      let authorized = false;
      if (sigHeader.includes("t=") && sigHeader.includes("v1=")) {
        let t = "";
        let v1 = "";
        for (const p of sigHeader.split(",")) {
          const [k, v] = p.trim().split("=");
          if (k === "t") t = v ?? "";
          if (k === "v1") v1 = v ?? "";
        }
        const tsSec = Number.parseInt(t, 10);
        const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
        if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > DEFAULT_TIMESTAMP_TOLERANCE_SEC) {
          throw createHttpError("Generic webhook timestamp expired.", 401, "webhook_timestamp_expired");
        }
        const expected = await hmacSha256Hex(input.webhookSecret, `${t}.${input.rawBody}`);
        authorized = timingSafeEqualStrings(v1.toLowerCase(), expected.toLowerCase());
      } else {
        const expected = await hmacSha256Hex(input.webhookSecret, input.rawBody);
        authorized = timingSafeEqualStrings(sigHeader.trim().toLowerCase(), expected.toLowerCase());
      }
      if (!authorized) {
        throw createHttpError("Invalid webhook signature.", 401, "invalid_webhook_signature");
      }
    } else {
      const auth = getHeader(input.headers, "authorization");
      const token = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!token || !timingSafeEqualStrings(token, input.webhookSecret)) {
        throw createHttpError("Missing or invalid generic webhook authentication.", 401, "invalid_webhook_signature");
      }
    }

    const payload = parseJsonBody(input.rawBody);
    const meta = extractRawMetadata(payload.metadata);
    const currency = requireCurrencyCode(asString(payload.currency) ?? "USD", "USD");
    const kindRaw = (asString(payload.kind) ?? asString(payload.event) ?? "capture").toLowerCase();
    const isRefund = kindRaw === "refund" || kindRaw === "payment.refunded";
    const paymentId =
      asString(payload.paymentId) ?? asString(payload.transaction_id) ?? asString(payload.id);
    if (!paymentId) return [];
    const amountMinor =
      payload.amountMinor !== undefined
        ? parseMinorNumber(payload.amountMinor)
        : parseMajorNumber(payload.amount ?? 0, currency);
    const now = input.nowMs ?? Date.now();
    const occurredAt = parseTimestampMs(payload.occurredAt ?? payload.timestamp, now);

    return [
      {
        kind: isRefund ? "refund" : "capture",
        provider: "generic",
        paymentId,
        ...(isRefund
          ? { refundId: asString(payload.refundId) ?? asString(payload.refund_id) ?? `${paymentId}:refund` }
          : {}),
        amountMinor,
        currency,
        occurredAt,
        visitorId: asString(payload.visitorId) ?? asString(payload.datafest_visitor_id) ?? extractVisitorHint(meta),
        checkoutId: asString(payload.checkoutId) ?? extractCheckoutHint(meta),
        externalUserId: asString(payload.externalUserId) ?? asString(payload.userId) ?? extractExternalUserHint(meta),
        customerId: asString(payload.customerId),
        isRenewal: payload.isRenewal === true || payload.is_renewal === true,
        isFreeTrial: payload.isFreeTrial === true || payload.is_free_trial === true || (!isRefund && amountMinor === 0),
        rawMetadata: meta,
      },
    ];
  }
}

export function createDefaultPaymentAdapters(options: { fetchFn?: FetchLike } = {}): PaymentAdapter[] {
  return [
    new StripePaymentAdapter(),
    new LemonSqueezyPaymentAdapter(),
    new PolarPaymentAdapter(),
    new PaddlePaymentAdapter({ fetchFn: options.fetchFn }),
    new SquarePaymentAdapter(),
    new ShopifyPaymentAdapter(),
    new WooCommercePaymentAdapter(),
    new GenericWebhookPaymentAdapter(),
  ];
}

export function getPaymentAdapter(
  provider: PaymentProviderId,
  adapters?: readonly PaymentAdapter[],
): PaymentAdapter | undefined {
  const list = adapters && adapters.length > 0 ? adapters : createDefaultPaymentAdapters();
  return list.find((a) => a.provider === provider);
}

export type ProcessedPaymentOutcome = {
  event: NormalizedPaymentEvent;
  eventKey: string;
  reconcile: ReconcileCaptureResult;
  siteAmountMinor: number;
  siteCurrency: string;
  conversionEligible: boolean;
  attribution: CaptureAttributionSnapshot;
};

export async function processPaymentEvents(input: {
  store: AnalyticsStore;
  website: WebsiteRecord;
  events: readonly NormalizedPaymentEvent[];
  fxProvider?: FxRateProvider;
  nowMs?: number;
}): Promise<ProcessedPaymentOutcome[]> {
  const { store, website, fxProvider } = input;
  const now = input.nowMs ?? Date.now();
  const siteCurrency = requireCurrencyCode(website.currency, "USD");
  const sorted = [...input.events].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "capture" ? -1 : 1;
    return a.occurredAt - b.occurredAt;
  });

  const outcomes: ProcessedPaymentOutcome[] = [];
  for (const ev of sorted) {
    const srcCurrency = requireCurrencyCode(ev.currency, siteCurrency);
    const eventKey =
      ev.kind === "capture"
        ? `capture:${ev.provider}:${ev.paymentId}`
        : `refund:${ev.provider}:${ev.refundId ?? `${ev.paymentId}:refund`}`;

    let resolvedCheckoutId: string | null = ev.checkoutId ?? null;
    const attribution: CaptureAttributionSnapshot = {};

    if (ev.kind === "capture" && ev.checkoutId) {
      const checkout = await store.findCheckoutSnapshot(website.websiteId, ev.checkoutId);
      if (checkout) {
        const withinFreeze =
          ev.occurredAt <= checkout.expiresAt &&
          ev.occurredAt - checkout.createdAt <= CHECKOUT_FREEZE_MS;
        if (withinFreeze) {
          attribution.visitorId = checkout.visitorId ?? undefined;
          attribution.sessionId = checkout.sessionId ?? undefined;
          attribution.entryContext = checkout.entryContext ?? undefined;
          attribution.hostname = checkout.hostname ?? undefined;
          attribution.path = checkout.path ?? undefined;
          attribution.referrer = checkout.referrer ?? undefined;
          attribution.channel = checkout.channel ?? undefined;
          attribution.attributionJson = checkout.attributionJson ?? undefined;
          attribution.dimensionsJson = checkout.dimensionsJson ?? undefined;
        } else {
          resolvedCheckoutId = null;
        }
      }
    }

    if (!attribution.visitorId && ev.visitorId) {
      attribution.visitorId = ev.visitorId;
    }
    if (!attribution.visitorId && ev.externalUserId) {
      const linked = await store.findVisitorsByExternalUserIds(website.websiteId, [ev.externalUserId]);
      if (linked.length > 0) {
        linked.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
        attribution.visitorId = linked[0]!.visitorId;
      }
    }

    let rateMicros = 1_000_000;
    let resolvedSiteCurrency = siteCurrency;
    let siteAmountMinor = ev.amountMinor;
    if (srcCurrency !== siteCurrency) {
      if (fxProvider) {
        try {
          const fx = await fxProvider.getRate({
            fromCurrency: srcCurrency,
            toCurrency: siteCurrency,
            atMs: ev.occurredAt,
          });
          rateMicros = fx.rateMicros;
          siteAmountMinor = convertMinorWithRate(ev.amountMinor, srcCurrency, siteCurrency, rateMicros);
        } catch {
          resolvedSiteCurrency = srcCurrency;
          rateMicros = 1_000_000;
          siteAmountMinor = ev.amountMinor;
        }
      } else {
        resolvedSiteCurrency = srcCurrency;
        rateMicros = 1_000_000;
        siteAmountMinor = ev.amountMinor;
      }
    }

    const conversionEligible = ev.kind === "capture" && !ev.isFreeTrial && ev.amountMinor > 0;
    const reconcile = await store.reconcileCapture({
      websiteId: website.websiteId,
      eventKey,
      paymentProvider: ev.provider,
      paymentId: ev.paymentId,
      kind: ev.kind,
      refundId: ev.kind === "refund" ? (ev.refundId ?? `${ev.paymentId}:refund`) : null,
      checkoutId: resolvedCheckoutId,
      externalUserId: ev.externalUserId ?? null,
      occurredAt: ev.occurredAt,
      receivedAt: now,
      amountMinor: ev.amountMinor,
      currency: srcCurrency,
      siteAmountMinor,
      siteCurrency: resolvedSiteCurrency,
      fxRateMicros: rateMicros,
      fxAt: now,
      isRenewal: ev.isRenewal,
      isFreeTrial: ev.isFreeTrial,
      conversionEligible,
      attribution,
      rawMetadataJson: ev.rawMetadata ? JSON.stringify(ev.rawMetadata) : null,
    });

    outcomes.push({
      event: ev,
      eventKey,
      reconcile,
      siteAmountMinor,
      siteCurrency: resolvedSiteCurrency,
      conversionEligible,
      attribution,
    });
  }

  return outcomes;
}
