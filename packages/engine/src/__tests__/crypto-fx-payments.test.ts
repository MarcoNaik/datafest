import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createSqliteStore } from "../../../adapter-sql/src/sqlite";
import type { SqlDialect } from "../../../adapter-sql/src/dialect";
import type { SqlAnalyticsStore } from "../../../adapter-sql/src/store";
import {
  alertWebhookAad,
  bytesToBase64,
  createPbkdf2PasswordHasher,
  decryptSecretWithAad,
  encryptSecretWithAad,
  hmacSha256Base64,
  hmacSha256Hex,
  integrationAad,
  parseEncryptionKeyRing,
  rotateEncryptedSecret,
  signRs256Jwt,
  timingSafeEqualStrings,
  type FetchLike,
} from "../crypto";
import {
  CachedHttpFxRateProvider,
  StaticFxRateProvider,
  StubFxRateProvider,
  queryFunnelWithFx,
  queryReportWindowWithFx,
  queryVisitorsWithFx,
  rescaleWebsiteCurrency,
} from "../fx";
import {
  GenericWebhookPaymentAdapter,
  LemonSqueezyPaymentAdapter,
  PaddlePaymentAdapter,
  PolarPaymentAdapter,
  ShopifyPaymentAdapter,
  SquarePaymentAdapter,
  StripePaymentAdapter,
  WooCommercePaymentAdapter,
  processPaymentEvents,
} from "../payments";

function arrayBufferToPem(spkiOrPkcs8: ArrayBuffer, label: string): string {
  const bytes = new Uint8Array(spkiOrPkcs8);
  const b64 = bytesToBase64(bytes);
  const lines = b64.match(/.{1,64}/g)?.join("\n") ?? b64;
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----`;
}

describe("Crypto, FX & Payment Webhooks", () => {
  let dialect!: SqlDialect;
  let store!: SqlAnalyticsStore;

  beforeAll(async () => {
    const opened = await createSqliteStore({ filename: ":memory:" });
    dialect = opened.dialect;
    store = opened.store;
  });

  afterAll(async () => {
    await dialect.close();
  });

  test("AES-256-GCM AAD binding, fail-closed key parsing, key rotation, PBKDF2, and RS256 JWT", async () => {
    expect(() => parseEncryptionKeyRing("")).toThrow();
    expect(() => parseEncryptionKeyRing("short-key")).toThrow();

    const k1Hex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const k2Hex = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    const ringV1 = parseEncryptionKeyRing(`k1=${k1Hex}`);
    const aad = integrationAad("site_1", "stripe");
    const env = await encryptSecretWithAad("whsec_secret_123", aad, ringV1);
    expect(env.startsWith("v1:k1:")).toBe(true);
    expect(await decryptSecretWithAad(env, aad, ringV1)).toBe("whsec_secret_123");

    await expect(
      decryptSecretWithAad(env, integrationAad("site_2", "stripe"), ringV1),
    ).rejects.toThrow();
    await expect(
      decryptSecretWithAad(env, alertWebhookAad("site_1", "alert_1"), ringV1),
    ).rejects.toThrow();

    const ringRotated = parseEncryptionKeyRing(JSON.stringify({ k2: k2Hex, k1: k1Hex }));
    expect(await decryptSecretWithAad(env, aad, ringRotated)).toBe("whsec_secret_123");
    const reencrypted = await rotateEncryptedSecret(env, aad, ringRotated, "k2");
    expect(reencrypted.startsWith("v1:k2:")).toBe(true);
    expect(await decryptSecretWithAad(reencrypted, aad, ringRotated)).toBe("whsec_secret_123");

    const hasher = createPbkdf2PasswordHasher(10_000);
    const pwHash = await hasher.hash("correct-horse-battery");
    expect(await hasher.verify("correct-horse-battery", pwHash)).toBe(true);
    expect(await hasher.verify("wrong-password", pwHash)).toBe(false);
    expect(timingSafeEqualStrings("abc", "abc")).toBe(true);
    expect(timingSafeEqualStrings("abc", "abd")).toBe(false);

    const kp = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const pkcs8 = await crypto.subtle.exportKey("pkcs8", kp.privateKey);
    const pem = arrayBufferToPem(pkcs8, "PRIVATE KEY");
    const jwt = await signRs256Jwt(
      { iss: "svc@example.iam.gserviceaccount.com", iat: 1000, exp: 4600 },
      pem,
      "kid1",
    );
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);
    const sigRaw = Uint8Array.from(
      atob(parts[2]!.replace(/-/g, "+").replace(/_/g, "/")),
      (c) => c.charCodeAt(0),
    );
    const ok = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      kp.publicKey,
      sigRaw,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    expect(ok).toBe(true);
  });

  test("FX cached HTTP fetch dedup, two-pass FX report/funnel/visitors, and AUD->USD->EUR->AUD zero drift", async () => {
    let fetchCalls = 0;
    const fxRedirects: Array<RequestInit["redirect"] | undefined> = [];
    const fx = new CachedHttpFxRateProvider({
      fetchFn: (async (_input, init) => {
        fetchCalls += 1;
        fxRedirects.push(init?.redirect);
        return new Response(JSON.stringify({ rates: { USD: 1.1 } }), { status: 200 });
      }) as FetchLike,
    });
    const [r1, r2] = await Promise.all([
      fx.getRate({ fromCurrency: "EUR", toCurrency: "USD", atMs: Date.UTC(2026, 6, 1, 12) }),
      fx.getRate({ fromCurrency: "EUR", toCurrency: "USD", atMs: Date.UTC(2026, 6, 1, 12) }),
    ]);
    expect(r1.rateMicros).toBe(1_100_000);
    expect(r2.rateMicros).toBe(1_100_000);
    expect(fetchCalls).toBe(1);
    expect(fxRedirects).toEqual(["error"]);

    const staticFx = new StaticFxRateProvider({
      rates: {
        "AUD:USD": 650_000,
        "AUD:EUR": 600_000,
        "EUR:USD": 1_100_000,
      },
    });
    const site = await store.createWebsite({
      ownerUserId: "fx_owner",
      domain: "fx-test.example",
      timezone: "UTC",
      currency: "USD",
    });

    const dayStart = Date.UTC(2026, 6, 1, 0, 0, 0);
    const dayEnd = dayStart + 86_400_000;
    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "fx_pv_1",
          kind: "pageview",
          occurredAt: dayStart + 1000,
          receivedAt: dayStart + 1000,
          visitorId: "11111111-1111-4111-8111-111111111111",
          sessionId: "sess_fx_1",
          path: "/pricing",
          hostname: "fx-test.example",
          source: "browser",
        },
      ],
    });
    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "capture:stripe:fx_eur_1",
      paymentProvider: "stripe",
      paymentId: "fx_eur_1",
      kind: "capture",
      occurredAt: dayStart + 2000,
      receivedAt: dayStart + 2000,
      amountMinor: 10_000,
      currency: "EUR",
      siteAmountMinor: 10_000,
      siteCurrency: "EUR",
      fxRateMicros: 1_000_000,
      fxAt: dayStart + 2000,
      isRenewal: false,
      isFreeTrial: false,
      conversionEligible: true,
      attribution: { visitorId: "11111111-1111-4111-8111-111111111111", path: "/pricing" },
    });

    const rep = await queryReportWindowWithFx(
      store,
      {
        websiteId: site.websiteId,
        startAt: dayStart,
        endAtExclusive: dayEnd,
        timezone: "UTC",
        currency: "USD",
      },
      staticFx,
    );
    expect(rep.summary.grossMinor).toBe(11_000);
    expect(rep.unmappedCurrencyDays).toBeUndefined();

    const funnel = await queryFunnelWithFx(
      store,
      {
        websiteId: site.websiteId,
        steps: [
          { id: "p", name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "equals" },
          { id: "pay", name: "Paid", kind: "goal", value: "@payment" },
        ],
        startAt: dayStart,
        endAtExclusive: dayEnd,
        timezone: "UTC",
        currency: "USD",
      },
      staticFx,
    );
    expect(funnel.steps[1]!.visitors).toBe(1);

    const vis = await queryVisitorsWithFx(
      store,
      {
        websiteId: site.websiteId,
        startAt: dayStart,
        endAtExclusive: dayEnd,
        timezone: "UTC",
        currency: "USD",
        isCustomer: true,
        limit: 10,
        offset: 0,
      },
      staticFx,
    );
    expect(vis.rows[0]!.revenueMinor).toBe(11_000);

    const archiveSite = await store.createWebsite({
      ownerUserId: "fx_owner",
      domain: "archive-drift.example",
      timezone: "UTC",
      currency: "AUD",
    });
    const originalAudMetrics = {
      visitors: 42,
      newVisitors: 40,
      returningVisitors: 2,
      sessions: 50,
      pageviews: 120,
      bounces: 10,
      durationMsSum: 60_000,
      payments: 5,
      renewalPayments: 1,
      grossMinor: 49_37,
      refundsMinor: 3_13,
      renewalMinor: 1_99,
      renewalRefundsMinor: 0,
      adSpendMinor: 1_234,
      clicks: 80,
      impressions: 2000,
      crawlerCount: 0,
    };
    const origJson = JSON.stringify(originalAudMetrics);
    await store.upsertDailyRollups(archiveSite.websiteId, [
      {
        kind: "archive_period",
        dateKey: "2026-07-02",
        startAt: Date.UTC(2026, 6, 2),
        endAtExclusive: Date.UTC(2026, 6, 3),
        timezone: "UTC",
        siteCurrency: "AUD",
        archiveCurrency: "AUD",
        archiveMetricsJson: origJson,
        dimensionKey: "all",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: origJson,
        updatedAt: Date.now(),
      },
    ]);

    const stubFx = new StubFxRateProvider();
    await rescaleWebsiteCurrency(store, {
      websiteId: archiveSite.websiteId,
      nextCurrency: "USD",
      fxProvider: stubFx,
    });
    await rescaleWebsiteCurrency(store, {
      websiteId: archiveSite.websiteId,
      nextCurrency: "EUR",
      fxProvider: stubFx,
    });
    await rescaleWebsiteCurrency(store, {
      websiteId: archiveSite.websiteId,
      nextCurrency: "AUD",
      fxProvider: stubFx,
    });

    const scanned = await store.scanDailyRollupsPage(archiveSite.websiteId, undefined, null, 20);
    expect(scanned.rows).toHaveLength(1);
    expect(JSON.parse(scanned.rows[0]!.metricsJson)).toEqual(originalAudMetrics);
    expect(scanned.rows[0]!.archiveMetricsJson).toBe(origJson);
  });

  test("All 8 payment adapters, signatures, checkout freeze <30m, refunds & Paddle resync", async () => {
    const now = Date.UTC(2026, 8, 10, 12, 0, 0);
    const nowSec = Math.floor(now / 1000);

    const stripe = new StripePaymentAdapter();
    const stripeBody = JSON.stringify({
      id: "evt_st_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_1",
          payment_intent: "pi_test_1",
          payment_status: "paid",
          currency: "usd",
          amount_total: 4900,
          created: nowSec,
          metadata: {
            datafest_visitor_id: "22222222-2222-4222-8222-222222222222",
            datafest_checkout_id: "cs_test_1",
          },
        },
      },
    });
    const stripeSig = await hmacSha256Hex("whsec_stripe", `${nowSec}.${stripeBody}`);
    const stripeEvents = await stripe.verifyAndParseWebhook({
      headers: new Headers({ "stripe-signature": `t=${nowSec},v1=${stripeSig}` }),
      rawBody: stripeBody,
      webhookSecret: "whsec_stripe",
      requestUrl: "https://example.test/api/webhooks/payments/stripe",
      nowMs: now,
    });
    expect(stripeEvents).toHaveLength(1);
    expect(stripeEvents[0]!.amountMinor).toBe(4900);
    await expect(
      stripe.verifyAndParseWebhook({
        headers: new Headers({ "stripe-signature": `t=${nowSec},v1=deadbeef` }),
        rawBody: stripeBody,
        webhookSecret: "whsec_stripe",
        requestUrl: "https://example.test/api/webhooks/payments/stripe",
        nowMs: now,
      }),
    ).rejects.toThrow();

    const ls = new LemonSqueezyPaymentAdapter();
    const lsBody = JSON.stringify({
      meta: { event_name: "subscription_payment_success", custom_data: { visitorId: "22222222-2222-4222-8222-222222222222" } },
      data: { id: "ls_1", attributes: { order_id: 901, total: 2900, currency: "USD", billing_reason: "renewal" } },
    });
    const lsSig = await hmacSha256Hex("sec_ls", lsBody);
    const lsEvents = await ls.verifyAndParseWebhook({
      headers: new Headers({ "x-signature": lsSig }),
      rawBody: lsBody,
      webhookSecret: "sec_ls",
      requestUrl: "https://example.test/api/webhooks/payments/lemonsqueezy",
      nowMs: now,
    });
    expect(lsEvents[0]!.isRenewal).toBe(true);
    expect(lsEvents[0]!.paymentId).toBe("901");

    const polar = new PolarPaymentAdapter();
    const whSecretRaw = new Uint8Array(32).fill(7);
    const polarSecret = `whsec_${bytesToBase64(whSecretRaw)}`;
    const polarBody = JSON.stringify({
      type: "order.paid",
      data: { id: "ord_pol_1", total_amount: 5900, currency: "usd" },
    });
    const polarExpected = await hmacSha256Base64(whSecretRaw, `msg_1.${nowSec}.${polarBody}`);
    const polarEvents = await polar.verifyAndParseWebhook({
      headers: new Headers({
        "webhook-id": "msg_1",
        "webhook-timestamp": String(nowSec),
        "webhook-signature": `v1,${polarExpected}`,
      }),
      rawBody: polarBody,
      webhookSecret: polarSecret,
      requestUrl: "https://example.test/api/webhooks/payments/polar",
      nowMs: now,
    });
    expect(polarEvents[0]!.amountMinor).toBe(5900);

    const paddleRedirects: Array<RequestInit["redirect"] | undefined> = [];
    const paddle = new PaddlePaymentAdapter({
      fetchFn: (async (input, init) => {
        paddleRedirects.push(init?.redirect);
        const u = String(input);
        if (u.includes("/businesses")) {
          return new Response(JSON.stringify({ data: [{ default_currency_code: "GBP" }] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "txn_pad_1",
                currency_code: "GBP",
                origin: "web",
                billed_at: new Date(now).toISOString(),
                details: { totals: { grand_total: "7900" } },
              },
            ],
            meta: { pagination: { has_more: false } },
          }),
          { status: 200 },
        );
      }) as FetchLike,
    });
    const val = await paddle.validateCredentials({ apiKey: "pad_key" });
    expect(val.ok).toBe(true);
    expect(val.currency).toBe("GBP");
    const resynced = await paddle.resyncHistory({ credentials: { apiKey: "pad_key" } });
    expect(resynced.events[0]!.paymentId).toBe("txn_pad_1");
    expect(paddleRedirects).toEqual(["error", "error"]);

    const padBody = JSON.stringify({
      event_type: "transaction.completed",
      occurred_at: nowSec,
      data: { id: "txn_pad_wh", currency_code: "USD", details: { totals: { total: "4500" } } },
    });
    const padSig = await hmacSha256Hex("sec_pad", `${nowSec}:${padBody}`);
    const padEvents = await paddle.verifyAndParseWebhook({
      headers: new Headers({ "paddle-signature": `ts=${nowSec};h1=${padSig}` }),
      rawBody: padBody,
      webhookSecret: "sec_pad",
      requestUrl: "https://example.test/api/webhooks/payments/paddle",
      nowMs: now,
    });
    expect(padEvents[0]!.amountMinor).toBe(4500);

    const sq = new SquarePaymentAdapter();
    const sqUrl = "https://example.test/api/webhooks/payments/square";
    const sqBody = JSON.stringify({
      type: "payment.updated",
      created_at: nowSec,
      data: {
        object: {
          payment: {
            id: "sq_pay_1",
            status: "COMPLETED",
            amount_money: { amount: 3500, currency: "AUD" },
            note: "dfv:22222222-2222-4222-8222-222222222222 checkout:chk_sq_1",
          },
        },
      },
    });
    const sqSig = await hmacSha256Base64("sec_sq", `${sqUrl}${sqBody}`);
    const sqEvents = await sq.verifyAndParseWebhook({
      headers: new Headers({ "x-square-hmacsha256-signature": sqSig }),
      rawBody: sqBody,
      webhookSecret: "sec_sq",
      requestUrl: sqUrl,
      nowMs: now,
    });
    expect(sqEvents[0]!.checkoutId).toBe("chk_sq_1");

    const shopify = new ShopifyPaymentAdapter();
    const shopBody = JSON.stringify({
      id: 777,
      currency: "USD",
      total_price: "49.95",
      checkout_token: "chk_shop",
    });
    const shopSig = await hmacSha256Base64("sec_shop", shopBody);
    const shopEvents = await shopify.verifyAndParseWebhook({
      headers: new Headers({
        "x-shopify-hmac-sha256": shopSig,
        "x-shopify-topic": "orders/paid",
      }),
      rawBody: shopBody,
      webhookSecret: "sec_shop",
      requestUrl: "https://example.test/api/webhooks/payments/shopify",
      nowMs: now,
    });
    expect(shopEvents[0]!.amountMinor).toBe(4995);

    const woo = new WooCommercePaymentAdapter();
    const wooBody = JSON.stringify({
      id: 888,
      status: "completed",
      currency: "EUR",
      total: "19.50",
      meta_data: [{ key: "datafest_visitor_id", value: "22222222-2222-4222-8222-222222222222" }],
    });
    const wooSig = await hmacSha256Base64("sec_woo", wooBody);
    const wooEvents = await woo.verifyAndParseWebhook({
      headers: new Headers({
        "x-wc-webhook-signature": wooSig,
        "x-wc-webhook-topic": "order.completed",
      }),
      rawBody: wooBody,
      webhookSecret: "sec_woo",
      requestUrl: "https://example.test/api/webhooks/payments/woocommerce",
      nowMs: now,
    });
    expect(wooEvents[0]!.amountMinor).toBe(1950);

    const gen = new GenericWebhookPaymentAdapter();
    const genBody = JSON.stringify({
      kind: "capture",
      transaction_id: "gen_1",
      amount: 0,
      currency: "USD",
      is_free_trial: true,
    });
    const genSig = await hmacSha256Hex("sec_gen", `${nowSec}.${genBody}`);
    const genEvents = await gen.verifyAndParseWebhook({
      headers: new Headers({ "x-datafest-signature": `t=${nowSec},v1=${genSig}` }),
      rawBody: genBody,
      webhookSecret: "sec_gen",
      requestUrl: "https://example.test/api/webhooks/payments/generic",
      nowMs: now,
    });
    expect(genEvents[0]!.isFreeTrial).toBe(true);

    const paySite = await store.createWebsite({
      ownerUserId: "pay_owner",
      domain: "payments-freeze.example",
      timezone: "UTC",
      currency: "USD",
    });
    await store.createCheckoutSnapshot({
      websiteId: paySite.websiteId,
      checkoutId: "chk_valid",
      visitorId: "22222222-2222-4222-8222-222222222222",
      channel: "Paid Search",
      path: "/pricing",
      createdAt: now - 600_000,
      expiresAt: now + 1_200_000,
    });
    await store.createCheckoutSnapshot({
      websiteId: paySite.websiteId,
      checkoutId: "chk_expired",
      visitorId: "33333333-3333-4333-8333-333333333333",
      channel: "Social",
      path: "/old",
      createdAt: now - 3_600_000,
      expiresAt: now - 1_800_000,
    });

    const outValid = await processPaymentEvents({
      store,
      website: paySite,
      events: [
        {
          kind: "capture",
          provider: "stripe",
          paymentId: "pi_frozen_1",
          amountMinor: 5000,
          currency: "USD",
          occurredAt: now,
          checkoutId: "chk_valid",
          isRenewal: false,
          isFreeTrial: false,
        },
        {
          kind: "refund",
          provider: "stripe",
          paymentId: "pi_frozen_1",
          refundId: "re_frozen_1",
          amountMinor: 2000,
          currency: "USD",
          occurredAt: now + 86_400_000,
          isRenewal: false,
          isFreeTrial: false,
        },
      ],
      nowMs: now,
    });
    expect(outValid[0]!.attribution.visitorId).toBe("22222222-2222-4222-8222-222222222222");
    expect(outValid[0]!.attribution.channel).toBe("Paid Search");

    const outDup = await processPaymentEvents({
      store,
      website: paySite,
      events: [
        {
          kind: "capture",
          provider: "stripe",
          paymentId: "pi_frozen_1",
          amountMinor: 5000,
          currency: "USD",
          occurredAt: now,
          checkoutId: "chk_valid",
          isRenewal: false,
          isFreeTrial: false,
        },
      ],
      nowMs: now,
    });
    expect(outDup[0]!.reconcile.inserted).toBe(false);

    const outExpired = await processPaymentEvents({
      store,
      website: paySite,
      events: [
        {
          kind: "capture",
          provider: "stripe",
          paymentId: "pi_expired_1",
          amountMinor: 3000,
          currency: "USD",
          occurredAt: now,
          checkoutId: "chk_expired",
          isRenewal: false,
          isFreeTrial: false,
        },
      ],
      nowMs: now,
    });
    expect(outExpired[0]!.attribution.visitorId).toBeUndefined();
  });
});
