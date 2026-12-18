import { formatDateInZone, goalEditorPalette } from "@datafest/core";
import type {
  AnalyticsStore,
  IngestEventInput,
  WebsiteRecord,
} from "@datafest/core";
import { requireCurrencyCode, sha256Hex } from "./crypto";

function fnv1a32(seedStr: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function createMulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function pickWeighted<T>(rng: () => number, items: readonly { value: T; weight: number }[]): T {
  let total = 0;
  for (const item of items) total += item.weight;
  let r = rng() * total;
  for (const item of items) {
    r -= item.weight;
    if (r <= 0) return item.value;
  }
  return items[items.length - 1]!.value;
}

function deterministicUuid(rng: () => number): string {
  const hex = (n: number) => Math.floor(rng() * (1 << (n * 4)))
    .toString(16)
    .padStart(n, "0");
  const variant = ((Math.floor(rng() * 4) + 8) & 0xf).toString(16);
  return `${hex(4)}${hex(4)}-${hex(4)}-4${hex(3)}-${variant}${hex(3)}-${hex(4)}${hex(4)}${hex(4)}`;
}

export type SeedSyntheticOptions = {
  website?: WebsiteRecord;
  websiteId?: string;
  ownerUserId?: string;
  domain?: string;
  timezone?: string;
  currency?: string;
  visitorCount?: number;
  days?: number;
  seed?: string;
  nowMs?: number;
};

export type SeedSyntheticResult = {
  websiteId: string;
  domain: string;
  visitorCount: number;
  eventCount: number;
  paymentCount: number;
  refundCount: number;
  crawlerCount: number;
  funnelIds: string[];
  alertIds: string[];
  noteCount: number;
  checksumSha256: string;
};

export async function seedSyntheticWorkspace(
  store: AnalyticsStore,
  options: SeedSyntheticOptions = {},
): Promise<SeedSyntheticResult> {
  const now = options.nowMs ?? Date.now();
  const domain = options.domain ?? "demo.datafest.example.test";
  const timezone = options.timezone ?? "UTC";
  const currency = requireCurrencyCode(options.currency ?? "USD", "USD");

  let website = options.website ?? null;
  if (!website && options.websiteId) {
    website = await store.getWebsiteById(options.websiteId);
  }
  if (!website) {
    website = await store.createWebsite({
      websiteId: options.websiteId,
      ownerUserId: options.ownerUserId ?? "seed_owner",
      domain,
      name: "Synthetic Demo Workspace",
      timezone,
      currency,
    });
  }

  const visitorCount = options.visitorCount ?? 1200;
  const days = Math.max(7, options.days ?? 90);
  const seedKey = `${options.seed ?? "datafest-synthetic-v1"}:${website.websiteId}`;
  const rng = createMulberry32(fnv1a32(seedKey));

  const channels = [
    { value: { ch: "Direct", ref: "", utmSource: "", utmMedium: "", utmCampaign: "" }, weight: 28 },
    { value: { ch: "Organic Search", ref: "https://www.google.com/", utmSource: "google", utmMedium: "organic", utmCampaign: "" }, weight: 30 },
    { value: { ch: "Paid Search", ref: "https://www.google.com/", utmSource: "google", utmMedium: "cpc", utmCampaign: "brand_search" }, weight: 16 },
    { value: { ch: "Social", ref: "https://x.com/", utmSource: "x", utmMedium: "social", utmCampaign: "launch_thread" }, weight: 14 },
    { value: { ch: "Referral", ref: "https://news.ycombinator.com/", utmSource: "hn", utmMedium: "referral", utmCampaign: "show_hn" }, weight: 8 },
    { value: { ch: "Email", ref: "", utmSource: "newsletter", utmMedium: "email", utmCampaign: "weekly_digest" }, weight: 4 },
  ];

  const geos = [
    { value: { country: "US", region: "CA", city: "San Francisco" }, weight: 36 },
    { value: { country: "GB", region: "ENG", city: "London" }, weight: 18 },
    { value: { country: "DE", region: "BE", city: "Berlin" }, weight: 14 },
    { value: { country: "CA", region: "ON", city: "Toronto" }, weight: 12 },
    { value: { country: "AU", region: "NSW", city: "Sydney" }, weight: 10 },
    { value: { country: "JP", region: "13", city: "Tokyo" }, weight: 10 },
  ];

  const devices = [
    { value: { device: "desktop", browser: "Chrome", os: "macOS" }, weight: 48 },
    { value: { device: "desktop", browser: "Safari", os: "macOS" }, weight: 16 },
    { value: { device: "desktop", browser: "Firefox", os: "Windows" }, weight: 12 },
    { value: { device: "mobile", browser: "Mobile Safari", os: "iOS" }, weight: 16 },
    { value: { device: "mobile", browser: "Chrome Mobile", os: "Android" }, weight: 8 },
  ];

  const entryPages = ["/", "/pricing", "/docs", "/blog/analytics-guide", "/compare"];
  const signatureTokens: string[] = [];
  const allEvents: IngestEventInput[] = [];
  let paymentCount = 0;
  let refundCount = 0;

  const endWindowMs = now - 60_000;
  const startWindowMs = endWindowMs - days * 86_400_000;
  const spanMs = endWindowMs - startWindowMs;

  const paymentsToReconcile: Array<{
    paymentId: string;
    visitorId: string;
    sessionId: string;
    occurredAt: number;
    amountMinor: number;
    currency: string;
    channel: string;
    referrer: string | null;
    entryPath: string;
    attributionJson: string;
    dimensionsJson: string;
    isRenewal: boolean;
    isFreeTrial: boolean;
    refunded: boolean;
  }> = [];

  for (let i = 0; i < visitorCount; i++) {
    const visitorId = deterministicUuid(rng);
    const channelSpec = pickWeighted(rng, channels);
    const geo = pickWeighted(rng, geos);
    const dev = pickWeighted(rng, devices);
    const entryPath = entryPages[Math.floor(rng() * entryPages.length)]!;
    const baseAt = startWindowMs + Math.floor(rng() * (spanMs - 3_600_000));
    const sessions = rng() < 0.25 ? 2 : 1;

    const attr: Record<string, string> = {};
    if (channelSpec.utmSource) attr.utm_source = channelSpec.utmSource;
    if (channelSpec.utmMedium) attr.utm_medium = channelSpec.utmMedium;
    if (channelSpec.utmCampaign) attr.utm_campaign = channelSpec.utmCampaign;
    const attributionJson = Object.keys(attr).length > 0 ? JSON.stringify(attr) : null;
    const dimensionsJson = JSON.stringify({
      country: geo.country,
      region: geo.region,
      city: geo.city,
      device: dev.device,
      browser: dev.browser,
      os: dev.os,
    });

    for (let s = 0; s < sessions; s++) {
      const sessionId = deterministicUuid(rng);
      const sessionStart = baseAt + s * 3 * 3_600_000;
      const ev1Key = `seed:${seedKey}:v${i}:s${s}:pv1`;
      signatureTokens.push(ev1Key);
      allEvents.push({
        eventKey: ev1Key,
        kind: "pageview",
        occurredAt: sessionStart,
        receivedAt: sessionStart + 100,
        visitorId,
        sessionId,
        visitOrdinal: s + 1,
        entryPath,
        hostname: website.domain,
        path: entryPath,
        referrer: channelSpec.ref || null,
        channel: channelSpec.ch,
        attributionJson,
        dimensionsJson,
        entryContext: "complete",
        source: "sdk",
      });

      if (rng() < 0.62) {
        const pv2Key = `seed:${seedKey}:v${i}:s${s}:pv2`;
        signatureTokens.push(pv2Key);
        const path2 = entryPath === "/pricing" ? "/signup" : "/pricing";
        allEvents.push({
          eventKey: pv2Key,
          kind: "pageview",
          occurredAt: sessionStart + 25_000,
          receivedAt: sessionStart + 25_100,
          visitorId,
          sessionId,
          visitOrdinal: s + 1,
          entryPath,
          hostname: website.domain,
          path: path2,
          referrer: channelSpec.ref || null,
          channel: channelSpec.ch,
          attributionJson,
          dimensionsJson,
          entryContext: "complete",
          source: "sdk",
        });

        const hbKey = `seed:${seedKey}:v${i}:s${s}:hb`;
        allEvents.push({
          eventKey: hbKey,
          kind: "heartbeat",
          occurredAt: sessionStart + 55_000,
          receivedAt: sessionStart + 55_100,
          visitorId,
          sessionId,
          visitOrdinal: s + 1,
          entryPath,
          hostname: website.domain,
          path: path2,
          channel: channelSpec.ch,
          dimensionsJson,
          metadataJson: JSON.stringify({ engagedMs: "30000" }),
          source: "sdk",
        });

        if (rng() < 0.35) {
          const g1Key = `seed:${seedKey}:v${i}:s${s}:g_start`;
          signatureTokens.push(g1Key);
          allEvents.push({
            eventKey: g1Key,
            kind: "goal",
            name: "signup_started",
            occurredAt: sessionStart + 70_000,
            receivedAt: sessionStart + 70_100,
            visitorId,
            sessionId,
            visitOrdinal: s + 1,
            entryPath,
            hostname: website.domain,
            path: "/signup",
            channel: channelSpec.ch,
            attributionJson,
            dimensionsJson,
            metadataJson: JSON.stringify({ plan: rng() < 0.5 ? "pro" : "starter" }),
            source: "sdk",
          });

          if (rng() < 0.48) {
            const g2Key = `seed:${seedKey}:v${i}:s${s}:g_ws`;
            signatureTokens.push(g2Key);
            const extUid = `acct_${String(i).padStart(4, "0")}`;
            allEvents.push({
              eventKey: g2Key,
              kind: "goal",
              name: "workspace_created",
              occurredAt: sessionStart + 120_000,
              receivedAt: sessionStart + 120_100,
              visitorId,
              sessionId,
              visitOrdinal: s + 1,
              entryPath,
              externalUserId: extUid,
              hostname: website.domain,
              path: "/onboarding",
              channel: channelSpec.ch,
              attributionJson,
              dimensionsJson,
              metadataJson: JSON.stringify({ plan: "pro", team_size: String(1 + (i % 8)) }),
              source: "sdk",
            });

            if (s === 0 && paymentsToReconcile.length < 48 && rng() < 0.45) {
              const amountChoices = [2900, 4900, 9900, 19900];
              const isTrial = paymentCount % 15 === 14;
              const isRenewal = paymentCount % 7 === 6;
              const amountMinor = isTrial ? 0 : amountChoices[paymentCount % amountChoices.length]!;
              const paymentId = `pay_seed_${String(paymentCount + 1).padStart(4, "0")}`;
              signatureTokens.push(paymentId);
              paymentsToReconcile.push({
                paymentId,
                visitorId,
                sessionId,
                occurredAt: sessionStart + 180_000,
                amountMinor,
                currency,
                channel: channelSpec.ch,
                referrer: channelSpec.ref || null,
                entryPath,
                attributionJson: attributionJson ?? "{}",
                dimensionsJson,
                isRenewal,
                isFreeTrial: isTrial,
                refunded: !isTrial && paymentCount % 12 === 11,
              });
              paymentCount += 1;
            }
          }
        }
      }
    }
  }

  const crawlers = [
    { name: "GPTBot", category: "training", company: "OpenAI", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2" },
    { name: "OAI-SearchBot", category: "answer_fetch", company: "OpenAI", ua: "OAI-SearchBot/1.0; +https://openai.com/searchbot" },
    { name: "ClaudeBot", category: "training", company: "Anthropic", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ClaudeBot/1.0" },
    { name: "PerplexityBot", category: "answer_fetch", company: "Perplexity", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; PerplexityBot/1.0" },
    { name: "Googlebot", category: "search_index", company: "Google", ua: "Googlebot/2.1 (+http://www.google.com/bot.html)" },
  ];
  const crawlerPaths = ["/", "/docs", "/pricing", "/blog/analytics-guide"];
  const crawlerCount = 60;
  for (let c = 0; c < crawlerCount; c++) {
    const bot = crawlers[c % crawlers.length]!;
    const cPath = crawlerPaths[c % crawlerPaths.length]!;
    const occurredAt = startWindowMs + Math.floor((c / crawlerCount) * spanMs);
    const evKey = `seed:${seedKey}:crawler:${c}`;
    signatureTokens.push(evKey);
    allEvents.push({
      eventKey: evKey,
      kind: "crawler",
      name: bot.name,
      occurredAt,
      receivedAt: occurredAt + 20,
      hostname: website.domain,
      path: cPath,
      source: "crawler",
      metadataJson: JSON.stringify({
        crawler: bot.name,
        category: bot.category,
        company: bot.company,
        verification: c % 3 === 0 ? "ip_verified" : "user_agent_only",
        statusCode: "200",
        userAgent: bot.ua,
      }),
    });
  }

  for (let i = 0; i < allEvents.length; i += 150) {
    await store.ingestBatch({
      websiteId: website.websiteId,
      events: allEvents.slice(i, i + 150),
    });
  }

  for (const pay of paymentsToReconcile) {
    await store.reconcileCapture({
      websiteId: website.websiteId,
      eventKey: `capture:stripe:${pay.paymentId}`,
      paymentProvider: "stripe",
      paymentId: pay.paymentId,
      kind: "capture",
      occurredAt: pay.occurredAt,
      receivedAt: pay.occurredAt + 50,
      amountMinor: pay.amountMinor,
      currency: pay.currency,
      siteAmountMinor: pay.amountMinor,
      siteCurrency: currency,
      fxRateMicros: 1_000_000,
      fxAt: pay.occurredAt,
      isRenewal: pay.isRenewal,
      isFreeTrial: pay.isFreeTrial,
      conversionEligible: !pay.isFreeTrial && pay.amountMinor > 0,
      attribution: {
        visitorId: pay.visitorId,
        sessionId: pay.sessionId,
        hostname: website.domain,
        path: pay.entryPath,
        referrer: pay.referrer,
        channel: pay.channel,
        attributionJson: pay.attributionJson,
        dimensionsJson: pay.dimensionsJson,
      },
    });
    if (pay.refunded) {
      refundCount += 1;
      await store.reconcileCapture({
        websiteId: website.websiteId,
        eventKey: `refund:stripe:${pay.paymentId}:r1`,
        paymentProvider: "stripe",
        paymentId: pay.paymentId,
        refundId: `${pay.paymentId}_r1`,
        kind: "refund",
        occurredAt: pay.occurredAt + 7_200_000,
        receivedAt: pay.occurredAt + 7_200_050,
        amountMinor: Math.round(pay.amountMinor / 2),
        currency: pay.currency,
        siteAmountMinor: Math.round(pay.amountMinor / 2),
        siteCurrency: currency,
        fxRateMicros: 1_000_000,
        fxAt: pay.occurredAt + 7_200_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
      });
    }
  }

  const f1 = await store.saveFunnel({
    websiteId: website.websiteId,
    funnelId: "funnel_signup_to_paid",
    name: "Signup to Paid",
    slug: "signup-to-paid",
    stepsJson: JSON.stringify([
      { id: "s1", name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "starts_with" },
      { id: "s2", name: "Signup Started", kind: "goal", value: "signup_started" },
      { id: "s3", name: "Workspace Created", kind: "goal", value: "workspace_created" },
      { id: "s4", name: "Paid", kind: "goal", value: "@payment" },
    ]),
    sortOrder: 0,
    active: true,
  });
  const f2 = await store.saveFunnel({
    websiteId: website.websiteId,
    funnelId: "funnel_docs_activation",
    name: "Docs Activation",
    slug: "docs-activation",
    stepsJson: JSON.stringify([
      { id: "d1", name: "Docs Landing", kind: "pageview", value: "/docs", urlMatchType: "starts_with" },
      { id: "d2", name: "Signup Started", kind: "goal", value: "signup_started" },
    ]),
    sortOrder: 1,
    active: true,
  });
  const funnelIds = [f1.funnelId, f2.funnelId];
  signatureTokens.push(...funnelIds);

  await store.updateWebsite(website.websiteId, {
    goalDefinitionsJson: JSON.stringify({
      signup_started: { label: "Signup Started", color: goalEditorPalette[0]!.color },
      workspace_created: { label: "Workspace Created", color: goalEditorPalette[1]!.color },
    }),
  });

  await store.upsertNoteIdempotent({
    websiteId: website.websiteId,
    authorUserId: website.ownerUserId,
    authorName: "Growth Team",
    source: "manual",
    timestamp: startWindowMs + Math.floor(spanMs * 0.4),
    text: "Launched self-serve pricing tier comparison page.",
    idempotencyKey: `seed:${seedKey}:note:1`,
  });
  await store.upsertNoteIdempotent({
    websiteId: website.websiteId,
    authorUserId: website.ownerUserId,
    authorName: "Release Bot",
    source: "github",
    externalId: "seed-release-v12",
    timestamp: startWindowMs + Math.floor(spanMs * 0.75),
    text: "Shipped faster onboarding checklist and instant tracker verify.",
    idempotencyKey: `seed:${seedKey}:note:2`,
  });

  const a1 = await store.saveAlert({
    websiteId: website.websiteId,
    alertId: "alert_seed_capture",
    name: "New Paid Conversion",
    trigger: "capture",
    destinationType: "email",
    recipientsJson: JSON.stringify(["alerts@synthetic.example.test"]),
    subject: `[${website.domain}] New conversion`,
    message: "A customer completed a qualifying payment.",
    enabled: true,
  });
  const a2 = await store.saveAlert({
    websiteId: website.websiteId,
    alertId: "alert_seed_signup",
    name: "Workspace Created",
    trigger: "goal",
    goalNamesJson: JSON.stringify(["workspace_created"]),
    destinationType: "email",
    recipientsJson: JSON.stringify(["alerts@synthetic.example.test"]),
    subject: `[${website.domain}] Workspace created`,
    message: "A visitor created their first workspace.",
    enabled: true,
  });
  const alertIds = [a1.alertId, a2.alertId];

  const firstDayDateKey = formatDateInZone(startWindowMs, timezone);
  await store.upsertDailyRollups(website.websiteId, [
    {
      kind: "audience_hashes",
      dateKey: firstDayDateKey,
      startAt: startWindowMs,
      endAtExclusive: startWindowMs + 86_400_000,
      timezone,
      siteCurrency: currency,
      dimensionKey: "seed_checksum",
      dimensionValue: "v1",
      shardIndex: 0,
      chunkIndex: 0,
      metricsJson: JSON.stringify({
        visitors: visitorCount,
        newVisitors: Math.round(visitorCount * 0.75),
        returningVisitors: Math.round(visitorCount * 0.25),
        sessions: allEvents.filter((e) => e.kind === "pageview").length,
        pageviews: allEvents.filter((e) => e.kind === "pageview").length,
        bounces: 0,
        durationMsSum: 0,
        payments: paymentCount,
        renewalPayments: 0,
        grossMinor: 0,
        refundsMinor: 0,
        renewalMinor: 0,
        renewalRefundsMinor: 0,
        adSpendMinor: 0,
        clicks: 0,
        impressions: 0,
        crawlerCount,
      }),
      updatedAt: now,
    },
  ]);

  signatureTokens.sort();
  const checksumSha256 = await sha256Hex(signatureTokens.join("\n"));

  return {
    websiteId: website.websiteId,
    domain: website.domain,
    visitorCount,
    eventCount: allEvents.length,
    paymentCount,
    refundCount,
    crawlerCount,
    funnelIds,
    alertIds,
    noteCount: 2,
    checksumSha256,
  };
}
