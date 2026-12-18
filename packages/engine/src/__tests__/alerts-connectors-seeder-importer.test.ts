import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createSqliteStore } from "../../../adapter-sql/src/sqlite";
import type { SqlDialect } from "../../../adapter-sql/src/dialect";
import type { SqlAnalyticsStore } from "../../../adapter-sql/src/store";
import {
  assertSafeWebhookUrl,
  dispatchAlertNotification,
  evaluateAlertsForEvents,
  normalizeAlertCounters,
  runDigestReport,
  saveAlertWithGuard,
} from "../alerts";
import { connectSourceIntegration, syncSourceIntegration } from "../connectors";
import { bytesToBase64, parseEncryptionKeyRing, sha256Hex, toArrayBuffer, type FetchLike } from "../crypto";
import { StubFxRateProvider } from "../fx";
import {
  extractZipTextFiles,
  rollbackImportRun,
  runCsvImport,
  runJsonImport,
  runPlausibleZipImport,
} from "../importer";
import { seedSyntheticWorkspace } from "../seeder";

function buildStoredZip(files: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localChunks.push(localHeader, dataBytes);
    centralChunks.push(central);
    offset += localHeader.length + dataBytes.length;
  }

  let cdSize = 0;
  for (const c of centralChunks) cdSize += c.length;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const chunk of localChunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  for (const chunk of centralChunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  out.set(eocd, pos);
  return out;
}

describe("Alerts, Connectors, Seeder & Importer", () => {
  let dialect!: SqlDialect;
  let store!: SqlAnalyticsStore;
  const keyRing = parseEncryptionKeyRing(
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  );

  beforeAll(async () => {
    const opened = await createSqliteStore({ filename: ":memory:" });
    dialect = opened.dialect;
    store = opened.store;
  });

  afterAll(async () => {
    await dialect.close();
  });

  test("Alert SSRF guard, webhook signature, email-only mailer routing, 25-alert cap & weekly digest", async () => {
    const site = await store.createWebsite({
      ownerUserId: "alert_owner",
      domain: "alerts.example",
      timezone: "UTC",
      currency: "USD",
    });

    await expect(
      saveAlertWithGuard(
        store,
        {
          websiteId: site.websiteId,
          alertId: "a_ssrf_local",
          name: "Local SSRF",
          trigger: "capture",
          destinationType: "webhook",
          webhookUrl: "https://127.0.0.1/hook",
          webhookSecret: "sec",
          message: "hi",
        },
        { keyRing, webhookUrlVerifier: async () => ({ ok: true }) },
      ),
    ).rejects.toThrow(/disallowed/i);

    for (const badHostUrl of [
      "https://[::ffff:127.0.0.1]/hook",
      "https://2130706433/hook",
      "https://0x7f000001/hook",
      "https://100.64.0.1/hook",
      "https://224.0.0.1/hook",
    ]) {
      await expect(
        saveAlertWithGuard(
          store,
          {
            websiteId: site.websiteId,
            alertId: "a_ssrf_variant",
            name: "Variant SSRF",
            trigger: "capture",
            destinationType: "webhook",
            webhookUrl: badHostUrl,
            webhookSecret: "sec",
            message: "hi",
          },
          { keyRing, webhookUrlVerifier: async () => ({ ok: true }) },
        ),
      ).rejects.toThrow(/disallowed/i);
    }

    await expect(
      saveAlertWithGuard(
        store,
        {
          websiteId: site.websiteId,
          alertId: "a_ssrf_missing_guard",
          name: "Missing Guard",
          trigger: "capture",
          destinationType: "webhook",
          webhookUrl: "https://hooks.example.test/capture",
          webhookSecret: "sec",
          message: "hi",
        },
        { keyRing },
      ),
    ).rejects.toMatchObject({ status: 500, code: "ssrf_guard_unconfigured" });

    let verifierCalls = 0;
    await expect(
      saveAlertWithGuard(
        store,
        {
          websiteId: site.websiteId,
          alertId: "a_ssrf_verifier",
          name: "DNS SSRF",
          trigger: "capture",
          destinationType: "webhook",
          webhookUrl: "https://blocked.example.test/hook",
          webhookSecret: "sec",
          message: "hi",
        },
        {
          keyRing,
          webhookUrlVerifier: async () => {
            verifierCalls += 1;
            return { ok: false, error: "DNS resolved to private range." };
          },
        },
      ),
    ).rejects.toThrow();
    expect(verifierCalls).toBe(1);

    const savedWebhook = await saveAlertWithGuard(
      store,
      {
        websiteId: site.websiteId,
        alertId: "a_wh_ok",
        name: "Capture Webhook",
        trigger: "capture",
        destinationType: "webhook",
        webhookUrl: "https://hooks.example.test/capture",
        webhookSecret: "wh_secret_abc",
        message: "New sale!",
      },
      {
        keyRing,
        webhookUrlVerifier: async () => ({ ok: true }),
      },
    );
    expect(savedWebhook.webhookSecretEncrypted?.startsWith("v1:")).toBe(true);

    await expect(
      dispatchAlertNotification({
        store,
        website: site,
        alert: savedWebhook,
        dedupKey: "missing_dispatcher_probe",
        subject: "Test",
        bodyText: "Test",
        payload: {},
        keyRing,
      }),
    ).rejects.toMatchObject({ status: 500, code: "ssrf_guard_unconfigured" });

    await saveAlertWithGuard(
      store,
      {
        websiteId: site.websiteId,
        alertId: "a_email_ok",
        name: "Signup Email",
        trigger: "goal",
        goalNames: ["signup"],
        destinationType: "email",
        recipients: ["founder@alerts.example"],
        message: "New signup!",
      },
      { keyRing },
    );

    const sentEmails: Array<{ to: string | string[]; subject: string; text: string }> = [];
    const sentWebhooks: Array<{ url: string; headers: Record<string, string>; body: string }> = [];

    const now = Date.UTC(2026, 9, 15, 10, 0, 0);
    const evalRes = await evaluateAlertsForEvents({
      store,
      website: site,
      events: [
        { kind: "capture", eventKey: "ev_cap_1", amountMinor: 4900, currency: "USD", occurredAt: now },
        { kind: "goal", eventKey: "ev_goal_1", goalName: "signup", occurredAt: now },
      ],
      mailer: {
        sendEmail: async (input) => {
          sentEmails.push(input);
          return { providerMessageId: "msg_em_1" };
        },
      },
      webhookDispatcher: async (input) => {
        sentWebhooks.push(input);
        return { status: 200, ok: true };
      },
      keyRing,
      nowMs: now,
    });
    expect(evalRes).toEqual({ dispatched: 2, sent: 2, failed: 0 });
    expect(sentEmails).toHaveLength(1);
    expect(sentWebhooks).toHaveLength(1);
    expect(sentWebhooks[0]!.headers["x-datafest-signature"]).toContain("v1=");

    const evalReplay = await evaluateAlertsForEvents({
      store,
      website: site,
      events: [{ kind: "capture", eventKey: "ev_cap_1", amountMinor: 4900, currency: "USD", occurredAt: now }],
      mailer: { sendEmail: async () => ({ providerMessageId: "dup" }) },
      webhookDispatcher: async () => ({ status: 200, ok: true }),
      keyRing,
      nowMs: now,
    });
    expect(evalReplay.dispatched).toBe(0);

    const digest = await runDigestReport({
      store,
      website: site,
      kind: "weekly_report",
      recipients: ["owner@alerts.example"],
      mailer: {
        sendEmail: async (input) => {
          sentEmails.push(input);
          return { providerMessageId: "msg_digest" };
        },
      },
      nowMs: now,
    });
    expect(digest.status).toBe("sent");
    expect(sentEmails).toHaveLength(2);

    const norm = normalizeAlertCounters(savedWebhook, savedWebhook.dailyCountResetAt + 1);
    expect(norm.dailyCount).toBe(0);

    for (let i = 0; i < 23; i++) {
      await saveAlertWithGuard(store, {
        websiteId: site.websiteId,
        alertId: `cap_${i}`,
        name: `Alert ${i}`,
        trigger: "capture",
        destinationType: "email",
        recipients: ["ops@alerts.example"],
        message: "ping",
      });
    }
    await expect(
      saveAlertWithGuard(store, {
        websiteId: site.websiteId,
        alertId: "cap_overflow",
        name: "Overflow",
        trigger: "capture",
        destinationType: "email",
        recipients: ["ops@alerts.example"],
        message: "ping",
      }),
    ).rejects.toThrow();
  });

  test("External connectors (GSC RS256, Meta Ads FX, GitHub, X, Reddit)", async () => {
    const site = await store.createWebsite({
      ownerUserId: "conn_owner",
      domain: "connectors.example",
      timezone: "UTC",
      currency: "USD",
    });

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
    const b64 = bytesToBase64(new Uint8Array(pkcs8));
    const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----`;

    await connectSourceIntegration({
      store,
      websiteId: site.websiteId,
      provider: "gsc",
      credentials: {
        siteUrl: "https://connectors.example/",
        clientEmail: "gsc@connectors.iam.gserviceaccount.com",
        privateKey: pem,
      },
      keyRing,
    });
    await connectSourceIntegration({
      store,
      websiteId: site.websiteId,
      provider: "meta_ads",
      credentials: { accessToken: "meta_tok", adAccountId: "12345" },
      keyRing,
    });
    await connectSourceIntegration({
      store,
      websiteId: site.websiteId,
      provider: "github",
      credentials: { token: "gh_tok", repo: "acme/web" },
      keyRing,
    });
    await connectSourceIntegration({
      store,
      websiteId: site.websiteId,
      provider: "x",
      credentials: { bearerToken: "x_tok" },
      keyRing,
    });

    const now = Date.UTC(2026, 9, 20, 12, 0, 0);
    const seenRedirects: Array<RequestRedirect | undefined> = [];
    const stubFetch: FetchLike = async (input, init) => {
      seenRedirects.push(init?.redirect);
      const u = String(input);
      if (u.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "g_access_1" }), { status: 200 });
      }
      if (u.includes("webmasters/v3")) {
        return new Response(
          JSON.stringify({
            rows: [{ keys: ["2026-10-18", "/pricing", "datafest analytics"], clicks: 45, impressions: 900, position: 3.2 }],
          }),
          { status: 200 },
        );
      }
      if (u.includes("graph.facebook.com")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                campaign_id: "cmp_1",
                spend: "100.00",
                clicks: "55",
                impressions: "2200",
                account_currency: "EUR",
                date_start: "2026-10-18",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.includes("api.github.com")) {
        return new Response(
          JSON.stringify([
            {
              sha: "abc123def",
              html_url: "https://github.com/acme/web/commit/abc123def",
              commit: { message: "Ship faster funnel", author: { name: "Dev", date: "2026-10-18T10:00:00Z" } },
            },
          ]),
          { status: 200 },
        );
      }
      if (u.includes("api.twitter.com")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "tw_99",
                text: "Love connectors.example analytics!",
                created_at: "2026-10-19T08:00:00Z",
                author_id: "u_7",
                public_metrics: { like_count: 14, reply_count: 2 },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    };

    const gscRes = await syncSourceIntegration({
      store,
      website: site,
      provider: "gsc",
      keyRing,
      fetchFn: stubFetch,
      nowMs: now,
    });
    expect(gscRes.synced).toBe(1);

    const gscRollups = await store.getSearchConsoleRollups(site.websiteId, {
      startAt: Date.UTC(2026, 9, 1),
      endAtExclusive: Date.UTC(2026, 9, 25),
      timezone: "UTC",
    });
    expect(gscRollups.rows[0]!.value).toBe("datafest analytics");

    const metaRes = await syncSourceIntegration({
      store,
      website: site,
      provider: "meta_ads",
      keyRing,
      fxProvider: new StubFxRateProvider(),
      fetchFn: stubFetch,
      nowMs: now,
    });
    expect(metaRes.synced).toBe(1);
    const roas = await store.getRoasRollups(site.websiteId, {
      startAt: Date.UTC(2026, 9, 1),
      endAtExclusive: Date.UTC(2026, 9, 25),
      timezone: "UTC",
      currency: "USD",
    });
    expect(roas.spend[0]!.amountMinor).toBe(10_850);

    const ghRes = await syncSourceIntegration({
      store,
      website: site,
      provider: "github",
      keyRing,
      fetchFn: stubFetch,
      nowMs: now,
    });
    expect(ghRes.synced).toBe(1);

    const xRes = await syncSourceIntegration({
      store,
      website: site,
      provider: "x",
      keyRing,
      fetchFn: stubFetch,
      nowMs: now,
    });
    expect(xRes.synced).toBe(1);
    const mentions = await store.queryMentions({ websiteId: site.websiteId, limit: 10, offset: 0 });
    expect(mentions.total).toBe(1);
    expect(mentions.rows[0]!.platform).toBe("x");
    expect(seenRedirects.length).toBe(5);
    expect(seenRedirects.every((r) => r === "error")).toBe(true);
  });

  test("Deterministic seeder (~1200 visitors, 90 days) and resumable/dry-run/rollback importer", async () => {
    const anchor = Date.UTC(2026, 10, 1, 12, 0, 0);
    const s1 = await seedSyntheticWorkspace(store, {
      websiteId: "seed_site_a",
      ownerUserId: "seed_user",
      domain: "seed-a.example.test",
      seed: "fixed-seed",
      nowMs: anchor,
      visitorCount: 1200,
      days: 90,
    });
    const s2 = await seedSyntheticWorkspace(store, {
      websiteId: "seed_site_a",
      ownerUserId: "seed_user",
      domain: "seed-a.example.test",
      seed: "fixed-seed",
      nowMs: anchor,
      visitorCount: 1200,
      days: 90,
    });
    expect(s1.visitorCount).toBe(1200);
    expect(s1.funnelIds).toHaveLength(2);
    expect(s1.checksumSha256).toBe(s2.checksumSha256);

    const impSite = await store.createWebsite({
      ownerUserId: "imp_owner",
      domain: "import.example",
      timezone: "UTC",
      currency: "USD",
    });

    const p1 = JSON.stringify([
      {
        kind: "archive_period",
        dateKey: "2026-08-01",
        startAt: Date.UTC(2026, 7, 1),
        endAtExclusive: Date.UTC(2026, 7, 2),
        visitors: 100,
        pageviews: 250,
        grossMinor: 4900,
        currency: "EUR",
      },
    ]);
    const p2 = JSON.stringify([
      {
        kind: "archive_period",
        dateKey: "2026-08-02",
        startAt: Date.UTC(2026, 7, 2),
        endAtExclusive: Date.UTC(2026, 7, 3),
        visitors: 120,
        pageviews: 300,
        grossMinor: 9900,
        currency: "EUR",
      },
    ]);
    const manifest = {
      version: 1,
      domain: "import.example",
      timezone: "UTC",
      currency: "EUR",
      startAt: Date.UTC(2026, 7, 1),
      endAtExclusive: Date.UTC(2026, 7, 3),
      pages: [
        { path: "page-0.json", sha256: await sha256Hex(p1), kind: "rollups" as const, rows: 1 },
        { path: "page-1.json", sha256: await sha256Hex(p2), kind: "rollups" as const, rows: 1 },
      ],
    };

    const dry = await runJsonImport(store, {
      website: impSite,
      manifest,
      readPage: async (path) => (path === "page-0.json" ? p1 : p2),
      dryRun: true,
    });
    expect(dry.source).toBe("json");
    expect(dry.status).toBe("dry_run");
    expect(dry.stats.rows).toBe(2);
    expect((await store.scanDailyRollupsPage(impSite.websiteId)).rows).toHaveLength(0);

    const step1 = await runJsonImport(store, {
      website: impSite,
      manifest,
      readPage: async (path) => (path === "page-0.json" ? p1 : p2),
      maxPagesPerBatch: 1,
    });
    expect(step1.source).toBe("json");
    expect(step1.status).toBe("incomplete");
    expect(step1.stats.pages).toBe(1);

    const step2 = await runJsonImport(store, {
      website: impSite,
      manifest,
      readPage: async (path) => (path === "page-0.json" ? p1 : p2),
      resumeRunId: step1.importRunId!,
      maxPagesPerBatch: 1,
    });
    expect(step2.source).toBe("json");
    expect(step2.status).toBe("complete");
    expect(step2.stats.pages).toBe(2);
    expect((await store.scanDailyRollupsPage(impSite.websiteId)).rows).toHaveLength(2);

    const rolled = await rollbackImportRun(store, {
      websiteId: impSite.websiteId,
      importRunId: step2.importRunId!,
    });
    expect(rolled.deletedRollups).toBe(2);

    const zipBytes = buildStoredZip([
      {
        name: "visitors.csv",
        content: "date,visitors,visits,pageviews,bounces,visit_duration\n2026-08-10,55,70,180,20,45\n",
      },
      {
        name: "countries.csv",
        content: "date,country,visitors,visits,pageviews\n2026-08-10,US,30,40,100\n",
      },
    ]);
    const zipRes = await runPlausibleZipImport(store, {
      website: impSite,
      zipBytes,
      currency: "GBP",
    });
    expect(zipRes.status).toBe("complete");
    expect(zipRes.stats.visitors).toBe(55);

    const csvRes = await runCsvImport(store, {
      website: impSite,
      csvText: "date,visitors,sessions,pageviews,payments,revenue\n2026-08-11,80,100,240,3,149.00\n",
      currency: "USD",
    });
    expect(csvRes.status).toBe("complete");

    const exportJsonRes = await runJsonImport(store, {
      website: impSite,
      payloadJson: JSON.stringify({
        currency: "USD",
        timeseries: [
          {
            timestamp: "2026-08-12T00:00:00.000Z",
            visitors: 33,
            sessions: 40,
            pageviews: 99,
            bounce_rate: 25,
            avg_session_duration: 60,
            payments: 2,
            revenue: 49,
          },
        ],
      }),
    });
    expect(exportJsonRes.source).toBe("json");
    expect(exportJsonRes.status).toBe("complete");
    expect(exportJsonRes.stats.visitors).toBe(33);

    const directArrayRes = await runJsonImport(store, {
      website: impSite,
      payloadJson: JSON.stringify([
        {
          date: "2026-08-13",
          visitors: 18,
          sessions: 22,
          pageviews: 64,
          payments: 1,
          revenue: 19.5,
        },
      ]),
    });
    expect(directArrayRes.status).toBe("complete");

    const directMixedRes = await runJsonImport(store, {
      website: impSite,
      payloadJson: JSON.stringify({
        rollups: [{ dateKey: "2026-08-14", visitors: 12, pageviews: 24, grossMinor: 1200 }],
        events: [
          {
            eventKey: "json_ev_1",
            kind: "pageview",
            occurredAt: Date.UTC(2026, 7, 14, 9, 0, 0),
            visitorId: "55555555-5555-4555-8555-555555555555",
            path: "/imported-json",
          },
        ],
      }),
    });
    expect(directMixedRes.status).toBe("complete");
    expect(directMixedRes.stats.events).toBe(1);
    expect(toArrayBuffer(new Uint8Array([1, 2])).byteLength).toBe(2);

    for (const blockedBase of [
      "https://100.64.0.1/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://[0:0:0:0:0:ffff:10.0.0.1]/hook",
    ]) {
      await expect(assertSafeWebhookUrl(blockedBase)).rejects.toThrow(/ssrf|disallowed/i);
    }

    const manyFilesZip = buildStoredZip(
      Array.from({ length: 501 }, (_, idx) => ({
        name: `f${idx}.csv`,
        content: "date\n",
      })),
    );
    await expect(extractZipTextFiles(manyFilesZip)).rejects.toThrow(/limit|entries/i);

    const bombRaw = new Uint8Array(17 * 1024 * 1024);
    const compressedBomb = new Uint8Array(
      await new Response(
        new Blob([bombRaw]).stream().pipeThrough(new CompressionStream("deflate-raw")),
      ).arrayBuffer(),
    );
    const bombName = new TextEncoder().encode("bomb.csv");
    const bombLocal = new Uint8Array(30 + bombName.length);
    const blv = new DataView(bombLocal.buffer);
    blv.setUint32(0, 0x04034b50, true);
    blv.setUint16(4, 20, true);
    blv.setUint16(8, 8, true);
    blv.setUint32(18, compressedBomb.length, true);
    blv.setUint32(22, 100, true);
    blv.setUint16(26, bombName.length, true);
    bombLocal.set(bombName, 30);
    const bombCentral = new Uint8Array(46 + bombName.length);
    const bcv = new DataView(bombCentral.buffer);
    bcv.setUint32(0, 0x02014b50, true);
    bcv.setUint16(4, 20, true);
    bcv.setUint16(6, 20, true);
    bcv.setUint16(10, 8, true);
    bcv.setUint32(20, compressedBomb.length, true);
    bcv.setUint32(24, 100, true);
    bcv.setUint16(28, bombName.length, true);
    bcv.setUint32(42, 0, true);
    bombCentral.set(bombName, 46);
    const bombEocd = new Uint8Array(22);
    const bev = new DataView(bombEocd.buffer);
    bev.setUint32(0, 0x06054b50, true);
    bev.setUint16(8, 1, true);
    bev.setUint16(10, 1, true);
    bev.setUint32(12, bombCentral.length, true);
    bev.setUint32(16, bombLocal.length + compressedBomb.length, true);
    const bombZip = new Uint8Array(
      bombLocal.length + compressedBomb.length + bombCentral.length + bombEocd.length,
    );
    bombZip.set(bombLocal, 0);
    bombZip.set(compressedBomb, bombLocal.length);
    bombZip.set(bombCentral, bombLocal.length + compressedBomb.length);
    bombZip.set(bombEocd, bombLocal.length + compressedBomb.length + bombCentral.length);
    await expect(extractZipTextFiles(bombZip)).rejects.toThrow(/size limit/i);

    const nySite = await store.createWebsite({
      ownerUserId: "csv_tz_owner",
      domain: "ny-csv.example",
      timezone: "America/New_York",
      currency: "USD",
    });
    const nyCsvRes = await runCsvImport(store, {
      website: nySite,
      csvText: "date,visitors,sessions,pageviews\n2026-12-15,12,15,40\n",
    });
    expect(nyCsvRes.status).toBe("complete");
    const nyDec15 = await store.queryReportWindow({
      websiteId: nySite.websiteId,
      startAt: Date.parse("2026-12-15T05:00:00.000Z"),
      endAtExclusive: Date.parse("2026-12-16T05:00:00.000Z"),
      timezone: "America/New_York",
      currency: "USD",
      interval: "day",
    });
    const nyDec14 = await store.queryReportWindow({
      websiteId: nySite.websiteId,
      startAt: Date.parse("2026-12-14T05:00:00.000Z"),
      endAtExclusive: Date.parse("2026-12-15T05:00:00.000Z"),
      timezone: "America/New_York",
      currency: "USD",
      interval: "day",
    });
    expect(nyDec15.summary.visitors).toBe(12);
    expect(nyDec15.series[0]?.dateKey).toBe("2026-12-15");
    expect(nyDec14.summary.visitors).toBe(0);
  });
});
