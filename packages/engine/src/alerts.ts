import { formatDateInZone, formatMinorCurrency } from "@datafest/core";
import type {
  AlertDestinationType,
  AlertRecord,
  AlertTrigger,
  AnalyticsFilter,
  AnalyticsStore,
  DeliveryRecord,
  FxRateProvider,
  MailerAdapter,
  WebsiteRecord,
  WebhookDispatcher,
  WebhookUrlVerifier,
} from "@datafest/core";
import {
  alertWebhookAad,
  createHttpError,
  decryptSecretWithAad,
  encryptSecretWithAad,
  hmacSha256Hex,
  isPrivateOrReservedHost,
  requireCurrencyCode,
  type EncryptionKeyRing,
} from "./crypto";
import { queryReportWindowWithFx } from "./fx";

export const MAX_ACTIVE_ALERTS_PER_SITE = 25;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function assertSafeWebhookUrl(
  rawUrl: string,
  verifier?: WebhookUrlVerifier,
): Promise<string> {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createHttpError("Webhook URL is invalid.", 400, "invalid_webhook_url");
  }
  if (parsed.protocol !== "https:") {
    throw createHttpError("Webhook URL must use https:.", 400, "invalid_webhook_url");
  }
  if (parsed.username || parsed.password) {
    throw createHttpError("Webhook URL cannot embed credentials.", 400, "invalid_webhook_url");
  }
  if (isPrivateOrReservedHost(parsed.hostname)) {
    throw createHttpError(
      "Webhook URL points to a disallowed internal or loopback host.",
      400,
      "ssrf_blocked",
    );
  }
  if (verifier) {
    const result = await verifier(parsed.toString());
    if (!result.ok) {
      throw createHttpError(
        result.error ?? "Webhook URL failed SSRF verification.",
        400,
        "ssrf_blocked",
      );
    }
  }
  return parsed.toString();
}

export type SaveAlertCommand = {
  websiteId: string;
  alertId: string;
  name: string;
  trigger: AlertTrigger;
  goalNames?: string[];
  threshold?: {
    metric: "visitors" | "pageviews" | "payments" | "revenue";
    operator: "gte" | "lte";
    value: number;
    windowMinutes?: number;
  } | null;
  filters?: AnalyticsFilter[];
  destinationType: AlertDestinationType;
  recipients?: string[];
  webhookUrl?: string | null;
  webhookSecret?: string | null;
  subject?: string | null;
  message: string;
  enabled?: boolean;
  expectedRevision?: number;
};

export async function saveAlertWithGuard(
  store: AnalyticsStore,
  cmd: SaveAlertCommand,
  deps: {
    keyRing?: EncryptionKeyRing;
    webhookUrlVerifier?: WebhookUrlVerifier;
  } = {},
): Promise<AlertRecord> {
  const name = cmd.name.trim();
  if (name.length === 0 || name.length > 120) {
    throw createHttpError("Alert name must be 1..120 characters.", 400, "invalid_alert_name");
  }
  const message = cmd.message.trim();
  if (message.length === 0 || message.length > 2000) {
    throw createHttpError("Alert message must be 1..2000 characters.", 400, "invalid_alert_message");
  }

  const existingAll = await store.listAlerts(cmd.websiteId);
  const existing = existingAll.find((a) => a.alertId === cmd.alertId && !a.archivedAt);
  const activeCount = existingAll.filter((a) => !a.archivedAt).length;
  if (!existing && activeCount >= MAX_ACTIVE_ALERTS_PER_SITE) {
    throw createHttpError(
      `Maximum of ${MAX_ACTIVE_ALERTS_PER_SITE} active alerts reached for this website.`,
      400,
      "alert_limit_reached",
    );
  }

  let recipientsJson: string | null = null;
  let webhookUrl: string | null = null;
  let webhookSecretEncrypted: string | null = existing?.webhookSecretEncrypted ?? null;

  if (cmd.destinationType === "email") {
    const cleaned = (cmd.recipients ?? [])
      .map((r) => r.trim().toLowerCase())
      .filter((r) => EMAIL_RE.test(r));
    const unique = [...new Set(cleaned)];
    if (unique.length === 0 || unique.length > 20) {
      throw createHttpError(
        "Email alerts require 1..20 valid recipient addresses.",
        400,
        "invalid_alert_recipients",
      );
    }
    recipientsJson = JSON.stringify(unique);
    webhookUrl = null;
    webhookSecretEncrypted = null;
  } else if (cmd.destinationType === "webhook") {
    if (!cmd.webhookUrl) {
      throw createHttpError("Webhook URL is required.", 400, "invalid_webhook_url");
    }
    if (!deps.webhookUrlVerifier) {
      throw createHttpError(
        "Webhook URL verifier (SSRF guard) is not configured.",
        500,
        "ssrf_guard_unconfigured",
      );
    }
    webhookUrl = await assertSafeWebhookUrl(cmd.webhookUrl, deps.webhookUrlVerifier);
    if (cmd.webhookSecret && cmd.webhookSecret.trim().length > 0) {
      if (!deps.keyRing) {
        throw createHttpError(
          "Encryption keys required to store webhook alert secret.",
          500,
          "encryption_config_error",
        );
      }
      webhookSecretEncrypted = await encryptSecretWithAad(
        cmd.webhookSecret.trim(),
        alertWebhookAad(cmd.websiteId, cmd.alertId),
        deps.keyRing,
      );
    }
  }

  return store.saveAlert(
    {
      websiteId: cmd.websiteId,
      alertId: cmd.alertId,
      name,
      trigger: cmd.trigger,
      goalNamesJson: cmd.goalNames ? JSON.stringify(cmd.goalNames) : null,
      thresholdJson: cmd.threshold ? JSON.stringify(cmd.threshold) : null,
      filtersJson: cmd.filters && cmd.filters.length > 0 ? JSON.stringify(cmd.filters) : null,
      destinationType: cmd.destinationType,
      recipientsJson,
      webhookUrl,
      webhookSecretEncrypted,
      subject: cmd.subject ? cmd.subject.trim().slice(0, 200) : null,
      message,
      enabled: cmd.enabled ?? true,
    },
    cmd.expectedRevision,
  );
}

export function normalizeAlertCounters(alert: AlertRecord, nowMs = Date.now()): AlertRecord {
  return {
    ...alert,
    dailyCount: nowMs >= alert.dailyCountResetAt ? 0 : alert.dailyCount,
    monthlyCount: nowMs >= alert.monthlyCountResetAt ? 0 : alert.monthlyCount,
  };
}

export type AlertCandidateEvent = {
  kind: "capture" | "goal";
  eventKey: string;
  goalName?: string;
  visitorId?: string | null;
  country?: string | null;
  channel?: string | null;
  hostname?: string | null;
  path?: string | null;
  referrer?: string | null;
  amountMinor?: number;
  currency?: string;
  occurredAt: number;
};

function matchesAlertFilters(event: AlertCandidateEvent, filtersJson?: string | null): boolean {
  if (!filtersJson) return true;
  let filters: AnalyticsFilter[];
  try {
    const parsed = JSON.parse(filtersJson);
    if (!Array.isArray(parsed)) return true;
    filters = parsed as AnalyticsFilter[];
  } catch {
    return true;
  }
  for (const f of filters) {
    let actual: string | null | undefined;
    if (f.key === "country") actual = event.country;
    else if (f.key === "channel") actual = event.channel;
    else if (f.key === "hostname") actual = event.hostname;
    else if (f.key === "path") actual = event.path;
    else if (f.key === "referrer") actual = event.referrer;
    else if (f.key === "goal") actual = event.goalName;
    const expected = f.value ?? "";
    const matched = (actual ?? "").toLowerCase() === expected.toLowerCase();
    if (f.operator === "is" && !matched) return false;
    if (f.operator === "is_not" && matched) return false;
  }
  return true;
}

export async function dispatchAlertNotification(input: {
  store: AnalyticsStore;
  website: WebsiteRecord;
  alert: AlertRecord;
  dedupKey: string;
  subject: string;
  bodyText: string;
  payload: Record<string, unknown>;
  eventKey?: string | null;
  goalName?: string | null;
  visitorId?: string | null;
  periodKey?: string | null;
  mailer?: MailerAdapter;
  webhookDispatcher?: WebhookDispatcher;
  webhookUrlVerifier?: WebhookUrlVerifier;
  keyRing?: EncryptionKeyRing;
  nowMs?: number;
}): Promise<{ recorded: boolean; status: DeliveryRecord["status"] }> {
  if (input.alert.destinationType === "webhook" && !input.webhookDispatcher) {
    throw createHttpError(
      "Webhook dispatcher (SSRF guard) is not configured.",
      500,
      "ssrf_guard_unconfigured",
    );
  }

  const recipientSummary =
    input.alert.destinationType === "webhook"
      ? (input.alert.webhookUrl ?? "webhook")
      : (input.alert.recipientsJson ?? "email");

  const { inserted, delivery } = await input.store.recordDeliveryIdempotent({
    websiteId: input.website.websiteId,
    dedupKey: input.dedupKey,
    kind: "alert",
    alertId: input.alert.alertId,
    alertName: input.alert.name,
    eventKey: input.eventKey ?? null,
    goalName: input.goalName ?? null,
    visitorId: input.visitorId ?? null,
    periodKey: input.periodKey ?? null,
    recipient: recipientSummary,
    subject: input.subject,
    body: input.bodyText,
    status: "pending",
    triggeredAt: input.nowMs ?? Date.now(),
  });

  if (!inserted) {
    return { recorded: false, status: delivery.status };
  }

  if (input.alert.destinationType === "email") {
    let recipients: string[] = [];
    try {
      const parsed = input.alert.recipientsJson ? JSON.parse(input.alert.recipientsJson) : [];
      if (Array.isArray(parsed)) recipients = parsed.filter((v): v is string => typeof v === "string");
    } catch {
      recipients = [];
    }
    if (!input.mailer || recipients.length === 0) {
      await input.store.updateDeliveryStatus(delivery.id, "skipped", {
        error: !input.mailer ? "Mailer adapter not configured." : "No recipients configured.",
      });
      return { recorded: true, status: "skipped" };
    }
    try {
      const sent = await input.mailer.sendEmail({
        to: recipients,
        subject: input.subject,
        text: input.bodyText,
        idempotencyKey: input.dedupKey,
      });
      await input.store.updateDeliveryStatus(delivery.id, "sent", {
        providerMessageId: sent.providerMessageId,
      });
      return { recorded: true, status: "sent" };
    } catch (err) {
      await input.store.updateDeliveryStatus(delivery.id, "failed", {
        error: err instanceof Error ? err.message : "Email dispatch failed.",
      });
      return { recorded: true, status: "failed" };
    }
  }

  if (!input.alert.webhookUrl) {
    await input.store.updateDeliveryStatus(delivery.id, "failed", {
      error: "Missing webhook URL.",
    });
    return { recorded: true, status: "failed" };
  }

  try {
    const safeUrl = await assertSafeWebhookUrl(input.alert.webhookUrl, input.webhookUrlVerifier);
    const bodyStr = JSON.stringify(input.payload);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": "DataFest-Alerts/1.0",
    };
    if (input.alert.webhookSecretEncrypted && input.keyRing) {
      const secret = await decryptSecretWithAad(
        input.alert.webhookSecretEncrypted,
        alertWebhookAad(input.website.websiteId, input.alert.alertId),
        input.keyRing,
      );
      const tsSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
      const sig = await hmacSha256Hex(secret, `${tsSec}.${bodyStr}`);
      headers["x-datafest-signature"] = `t=${tsSec},v1=${sig}`;
    }
    const dispatcher = input.webhookDispatcher;
    if (!dispatcher) {
      throw createHttpError(
        "Webhook dispatcher (SSRF guard) is not configured.",
        500,
        "ssrf_guard_unconfigured",
      );
    }
    const res = await dispatcher({
      url: safeUrl,
      headers,
      body: bodyStr,
      timeoutMs: 8000,
    });
    if (res.ok) {
      await input.store.updateDeliveryStatus(delivery.id, "sent");
      return { recorded: true, status: "sent" };
    }
    await input.store.updateDeliveryStatus(delivery.id, "failed", {
      error: res.error ?? `HTTP ${res.status}`,
    });
    return { recorded: true, status: "failed" };
  } catch (err) {
    await input.store.updateDeliveryStatus(delivery.id, "failed", {
      error: err instanceof Error ? err.message : "Webhook blocked or failed.",
    });
    return { recorded: true, status: "failed" };
  }
}

export async function evaluateAlertsForEvents(input: {
  store: AnalyticsStore;
  website: WebsiteRecord;
  events: readonly AlertCandidateEvent[];
  mailer?: MailerAdapter;
  webhookDispatcher?: WebhookDispatcher;
  webhookUrlVerifier?: WebhookUrlVerifier;
  keyRing?: EncryptionKeyRing;
  fxProvider?: FxRateProvider;
  nowMs?: number;
}): Promise<{ dispatched: number; sent: number; failed: number }> {
  if (input.events.length === 0) return { dispatched: 0, sent: 0, failed: 0 };
  const alerts = (await input.store.listAlerts(input.website.websiteId)).filter(
    (a) => !a.archivedAt && a.enabled,
  );
  if (alerts.length === 0) return { dispatched: 0, sent: 0, failed: 0 };

  let dispatched = 0;
  let sent = 0;
  let failed = 0;
  const now = input.nowMs ?? Date.now();

  for (const alert of alerts) {
    if (alert.trigger === "capture" || alert.trigger === "goal") {
      let targetGoals: string[] = [];
      if (alert.goalNamesJson) {
        try {
          const parsed = JSON.parse(alert.goalNamesJson);
          if (Array.isArray(parsed)) {
            targetGoals = parsed.filter((g): g is string => typeof g === "string");
          }
        } catch {
          targetGoals = [];
        }
      }
      for (const ev of input.events) {
        if (alert.trigger === "capture" && ev.kind !== "capture") continue;
        if (alert.trigger === "goal") {
          if (ev.kind !== "goal") continue;
          if (targetGoals.length > 0 && (!ev.goalName || !targetGoals.includes(ev.goalName))) {
            continue;
          }
        }
        if (!matchesAlertFilters(ev, alert.filtersJson)) continue;
        const subject = alert.subject ?? `[${input.website.domain}] ${alert.name}`;
        const formattedAmount =
          ev.kind === "capture" && ev.amountMinor !== undefined
            ? formatMinorCurrency(ev.amountMinor, ev.currency ?? input.website.currency)
            : "";
        const bodyText = `${alert.message}\nWebsite: ${input.website.domain}\nEvent: ${ev.goalName ?? ev.kind}${formattedAmount ? ` (${formattedAmount})` : ""}`;
        const res = await dispatchAlertNotification({
          store: input.store,
          website: input.website,
          alert,
          dedupKey: `alert:${alert.alertId}:${ev.eventKey}`,
          subject,
          bodyText,
          payload: {
            alertId: alert.alertId,
            alertName: alert.name,
            trigger: alert.trigger,
            websiteId: input.website.websiteId,
            domain: input.website.domain,
            event: ev,
          },
          eventKey: ev.eventKey,
          goalName: ev.goalName ?? null,
          visitorId: ev.visitorId ?? null,
          mailer: input.mailer,
          webhookDispatcher: input.webhookDispatcher,
          webhookUrlVerifier: input.webhookUrlVerifier,
          keyRing: input.keyRing,
          nowMs: now,
        });
        if (res.recorded) {
          dispatched += 1;
          if (res.status === "sent") sent += 1;
          else if (res.status === "failed") failed += 1;
        }
      }
    } else if (alert.trigger === "threshold" && alert.thresholdJson) {
      let cfg: { metric?: string; operator?: string; value?: number; windowMinutes?: number } = {};
      try {
        cfg = JSON.parse(alert.thresholdJson) as typeof cfg;
      } catch {
        continue;
      }
      const thresholdVal = typeof cfg.value === "number" ? cfg.value : NaN;
      if (!Number.isFinite(thresholdVal)) continue;
      const winMs = Math.max(5, Math.min(1440, cfg.windowMinutes ?? 60)) * 60_000;
      const report = await queryReportWindowWithFx(
        input.store,
        {
          websiteId: input.website.websiteId,
          startAt: now - winMs,
          endAtExclusive: now + 1,
          timezone: input.website.timezone,
          currency: requireCurrencyCode(input.website.currency, "USD"),
          interval: "hour",
        },
        input.fxProvider,
      );
      let currentVal = report.summary.visitors;
      if (cfg.metric === "pageviews") currentVal = report.summary.pageviews;
      else if (cfg.metric === "payments") currentVal = report.summary.payments;
      else if (cfg.metric === "revenue") currentVal = report.summary.netFlowMinor;
      const triggered =
        cfg.operator === "lte" ? currentVal <= thresholdVal : currentVal >= thresholdVal;
      if (!triggered) continue;
      const periodKey = formatDateInZone(now, input.website.timezone);
      const subject = alert.subject ?? `[${input.website.domain}] Threshold alert: ${alert.name}`;
      const res = await dispatchAlertNotification({
        store: input.store,
        website: input.website,
        alert,
        dedupKey: `threshold:${alert.alertId}:${periodKey}`,
        subject,
        bodyText: `${alert.message}\nWebsite: ${input.website.domain}\nMetric ${cfg.metric ?? "visitors"}: ${currentVal}`,
        payload: {
          alertId: alert.alertId,
          alertName: alert.name,
          trigger: "threshold",
          websiteId: input.website.websiteId,
          domain: input.website.domain,
          metric: cfg.metric ?? "visitors",
          value: currentVal,
          periodKey,
        },
        periodKey,
        mailer: input.mailer,
        webhookDispatcher: input.webhookDispatcher,
        webhookUrlVerifier: input.webhookUrlVerifier,
        keyRing: input.keyRing,
        nowMs: now,
      });
      if (res.recorded) {
        dispatched += 1;
        if (res.status === "sent") sent += 1;
        else if (res.status === "failed") failed += 1;
      }
    }
  }
  return { dispatched, sent, failed };
}

export async function runDigestReport(input: {
  store: AnalyticsStore;
  website: WebsiteRecord;
  kind: "weekly_report" | "spike_report";
  recipients: string[];
  mailer?: MailerAdapter;
  fxProvider?: FxRateProvider;
  nowMs?: number;
}): Promise<{ recorded: boolean; status: DeliveryRecord["status"] }> {
  const now = input.nowMs ?? Date.now();
  const cleanRecipients = [...new Set(input.recipients.map((r) => r.trim().toLowerCase()).filter((r) => EMAIL_RE.test(r)))];
  if (cleanRecipients.length === 0) {
    return { recorded: false, status: "skipped" };
  }
  const periodDays = input.kind === "weekly_report" ? 7 : 1;
  const startAt = now - periodDays * 86_400_000;
  const periodKey = `${input.kind}:${formatDateInZone(now, input.website.timezone)}`;
  const dedupKey = `${input.kind}:${input.website.websiteId}:${formatDateInZone(now, input.website.timezone)}`;
  const report = await queryReportWindowWithFx(
    input.store,
    {
      websiteId: input.website.websiteId,
      startAt,
      endAtExclusive: now,
      timezone: input.website.timezone,
      currency: requireCurrencyCode(input.website.currency, "USD"),
      interval: input.kind === "weekly_report" ? "day" : "hour",
    },
    input.fxProvider,
  );

  const revenueText = formatMinorCurrency(report.summary.netFlowMinor, input.website.currency);
  const subject =
    input.kind === "weekly_report"
      ? `[${input.website.domain}] Weekly analytics summary`
      : `[${input.website.domain}] Traffic spike detected`;
  const body = [
    `Website: ${input.website.domain}`,
    `Visitors: ${report.summary.visitors}`,
    `Pageviews: ${report.summary.pageviews}`,
    `Payments: ${report.summary.payments}`,
    `Revenue: ${revenueText}`,
  ].join("\n");

  const { inserted, delivery } = await input.store.recordDeliveryIdempotent({
    websiteId: input.website.websiteId,
    dedupKey,
    kind: input.kind,
    periodKey,
    recipient: cleanRecipients.join(", "),
    subject,
    body,
    status: "pending",
    triggeredAt: now,
  });
  if (!inserted) {
    return { recorded: false, status: delivery.status };
  }
  if (!input.mailer) {
    await input.store.updateDeliveryStatus(delivery.id, "skipped", {
      error: "Mailer adapter not configured.",
    });
    return { recorded: true, status: "skipped" };
  }
  try {
    const sent = await input.mailer.sendEmail({
      to: cleanRecipients,
      subject,
      text: body,
      idempotencyKey: dedupKey,
    });
    await input.store.updateDeliveryStatus(delivery.id, "sent", {
      providerMessageId: sent.providerMessageId,
    });
    return { recorded: true, status: "sent" };
  } catch (err) {
    await input.store.updateDeliveryStatus(delivery.id, "failed", {
      error: err instanceof Error ? err.message : "Digest delivery failed.",
    });
    return { recorded: true, status: "failed" };
  }
}
