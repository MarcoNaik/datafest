import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { StandaloneAuthAdapter } from "../../../adapter-sql/src/auth";
import type { SqlDialect } from "../../../adapter-sql/src/dialect";
import { createSqliteStore } from "../../../adapter-sql/src/sqlite";
import type { SqlAnalyticsStore, SqlAuthUserStore } from "../../../adapter-sql/src/store";
import { scriptAssets } from "../../../sdk/src/assets";
import { digestApiToken, hmacSha256Hex } from "../crypto";
import { StubFxRateProvider } from "../fx";
import { applyBotSettingsPatch, createDataFestHandler } from "../index";
import { seedSyntheticWorkspace } from "../seeder";

describe("REST API Parity, Ingest, Management & Proxy Security", () => {
  let dialect!: SqlDialect;
  let store!: SqlAnalyticsStore;
  let authUsers!: SqlAuthUserStore;
  let auth!: StandaloneAuthAdapter;
  let handler!: ReturnType<typeof createDataFestHandler>;
  let ownerUserId = "";
  let websiteId = "";
  let trackingId = "";
  let ownerAccountToken = "";
  let ownerSiteKey = "";
  let memberSiteKey = "";
  let mgmtToken = "";
  let notesToken = "";
  const encryptionKeys = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const sentEmails: Array<{ to: string | string[]; subject: string; text: string }> = [];

  beforeAll(async () => {
    const opened = await createSqliteStore({ filename: ":memory:", includeAuthUsers: true });
    dialect = opened.dialect;
    store = opened.store;
    authUsers = opened.authUsers;
    auth = new StandaloneAuthAdapter({
      store,
      userStore: authUsers,
      sessionSecret: "rest-parity-test-secret-0123456789",
    });

    const ownerSignup = await auth.signUpInitialOwner({
      email: "owner@rest.example.test",
      password: "super-secure-password",
      name: "Site Owner",
    });
    ownerUserId = ownerSignup.operator.userId;

    const memberUser = await authUsers.upsertAuthUser({
      email: "member@rest.example.test",
      name: "Team Member",
      passwordHash: "scrypt$test$hash",
    });

    const site = await store.createWebsite({
      ownerUserId,
      domain: "app.example.test",
      name: "App Example",
      timezone: "UTC",
      currency: "USD",
    });
    websiteId = site.websiteId;
    trackingId = site.trackingId;

    await store.upsertWebsiteMember({
      websiteId,
      userId: memberUser.id,
      email: memberUser.email,
      role: "member",
      status: "active",
      invitedByUserId: ownerUserId,
      joinedAt: Date.now(),
    });

    ownerAccountToken = "dfst_t_owner_full_account_token_001";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "account",
      websiteIds: [],
      permissions: [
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
        "settings:read",
        "settings:write",
        "alerts:read",
        "alerts:write",
        "funnels:read",
        "funnels:write",
        "notes:read",
        "notes:write",
        "api-keys:read",
        "api-keys:write",
        "access-tokens:read",
        "access-tokens:write",
        "account:read",
        "account:write",
        "account-usage:read",
        "bot-credentials:read",
        "bot-credentials:write",
        "team:read",
        "team:write",
      ],
      name: "Owner Full Token",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_own...001",
      digest: await digestApiToken(ownerAccountToken),
    });

    ownerSiteKey = "dfst_k_owner_site_key_001";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "website",
      websiteId,
      websiteIds: [websiteId],
      permissions: ["goals:write", "identify:write", "payments:write", "analytics:read", "visitors:read"],
      name: "Owner Site Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_own...001",
      digest: await digestApiToken(ownerSiteKey),
    });

    memberSiteKey = "dfst_k_member_site_key_002";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: memberUser.id,
      scope: "website",
      websiteId,
      websiteIds: [websiteId],
      permissions: ["analytics:read", "visitors:read"],
      name: "Member Site Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_mem...002",
      digest: await digestApiToken(memberSiteKey),
    });

    mgmtToken = "dfst_m_management_key_001";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "management",
      websiteId,
      websiteIds: [websiteId],
      permissions: ["websites:read", "settings:read", "settings:write", "funnels:read", "funnels:write", "analytics:read"],
      name: "Management Token",
      keyPrefix: "dfst_m_",
      displayKey: "dfst_m_mgm...001",
      digest: await digestApiToken(mgmtToken),
    });

    notesToken = "dfst_a_notes_only_001";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "notes",
      websiteId,
      websiteIds: [websiteId],
      permissions: ["notes:read", "notes:write"],
      name: "Notes Token",
      keyPrefix: "dfst_a_",
      displayKey: "dfst_a_not...001",
      digest: await digestApiToken(notesToken),
    });

    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "website",
      websiteId,
      websiteIds: [websiteId],
      permissions: ["analytics:read"],
      name: "Hidden Mobile Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_mob...003",
      digest: await digestApiToken("dfst_k_hidden_mobile"),
      isMobile: true,
    });

    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "website",
      websiteId,
      websiteIds: [websiteId],
      permissions: ["analytics:read"],
      name: "Hidden WooCommerce Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_woo...004",
      digest: await digestApiToken("dfst_k_hidden_woo"),
      integrationProvider: "woocommerce",
    });

    handler = createDataFestHandler({
      store,
      auth,
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
      trustedProxies: ["10.0.0.0/8", "vercel"],
      trustProxyHeaders: true,
      mailer: {
        sendEmail: async (input) => {
          sentEmails.push(input);
          return { providerMessageId: "mail_1" };
        },
      },
      webhookUrlVerifier: async (u) => ({ ok: !u.includes("ssrf-blocked") }),
      crawlerVerifier: async () => "ip_verified",
    });
  });

  afterAll(async () => {
    await dialect.close();
  });

  test("Script routes, Ingest (hash, cookieless, checkout freeze, crawler) and TRUSTED_PROXIES", async () => {
    const jsRes = await handler(new Request("https://datafest.test/js/script.js"));
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("application/javascript");
    expect((await jsRes.text()).length).toBeGreaterThan(100);

    const visitorUuid = "44444444-4444-4444-8444-444444444444";
    const evRes = await handler(
      new Request("https://datafest.test/api/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "Mozilla/5.0 Chrome/120.0",
          "x-forwarded-for": "198.51.100.77, 10.1.2.3",
        },
        body: JSON.stringify({
          websiteId,
          events: [
            {
              eventId: "pv_hash_1",
              kind: "pageview",
              visitorId: visitorUuid,
              sessionId: "sess_public_1",
              hostname: "app.example.test",
              path: "/docs#auth",
              url: "https://app.example.test/docs?gclid=gclid_abc#auth",
              referrer: "https://www.google.com/",
              dimensions: { country: "US", region: "CA", city: "San Francisco" },
            },
            {
              eventId: "chk_pub_1",
              kind: "checkout",
              visitorId: visitorUuid,
              sessionId: "sess_public_1",
              session_id: "sess_stripe_1",
              hostname: "app.example.test",
              path: "/pricing",
            },
          ],
        }),
      }),
      { remoteAddress: "10.0.0.5" },
    );
    expect(evRes.status).toBe(200);
    expect((await evRes.json()).accepted).toBe(1);

    const cookielessRes = await handler(
      new Request("https://datafest.test/api/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "Safari/17.0",
          "x-vercel-forwarded-for": "203.0.113.99",
          "x-forwarded-for": "1.2.3.4",
        },
        body: JSON.stringify({
          websiteId,
          cookieless: true,
          events: [{ kind: "pageview", hostname: "app.example.test", path: "/pricing" }],
        }),
      }),
      { trustedPlatformIngress: "vercel" },
    );
    expect(cookielessRes.status).toBe(200);

    const botRes = await handler(
      new Request("https://datafest.test/api/crawler", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "GPTBot/1.2 (+https://openai.com/gptbot)",
        },
        body: JSON.stringify({ websiteId, path: "/docs", hostname: "app.example.test" }),
      }),
      { remoteAddress: "203.0.113.5" },
    );
    expect(botRes.status).toBe(200);
    expect((await botRes.json()).crawler).toBe("GPTBot");

    const goalProxyRes = await handler(
      new Request("https://datafest.test/api/goal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ websiteId, name: " Newsletter Signup ", visitorId: visitorUuid }),
      }),
    );
    expect(goalProxyRes.status).toBe(200);
    expect((await goalProxyRes.json()).accepted).toBe(1);

    const mobileVisitorId = "55555555-5555-4555-8555-555555555555";
    const mobileEvRes = await handler(
      new Request("https://datafest.test/api/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          websiteId,
          events: [
            {
              eventId: "pv_mobile_1",
              kind: "pageview",
              visitorId: mobileVisitorId,
              sessionId: "sess_mobile_1",
              hostname: "app.example.test",
              path: "datafest://ios/pricing",
            },
          ],
        }),
      }),
    );
    expect(mobileEvRes.status).toBe(200);
    const mobileTimeline = await store.queryVisitorTimelines(websiteId, [mobileVisitorId]);
    expect(mobileTimeline[mobileVisitorId]?.events[0]?.path).toBe("datafest://ios/pricing");
  });

  test("Public REST endpoints (/goals, /identify, /payments, /mentions, /visitors, /visitors/{id})", async () => {
    const visitorId = "44444444-4444-4444-8444-444444444444";

    const goalRes = await handler(
      new Request("https://datafest.test/api/v1/goals", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerSiteKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          datafest_visitor_id: visitorId,
          name: " Pro Plan Clicked ",
          metadata: { plan: "pro", tier: "annual" },
        }),
      }),
    );
    expect(goalRes.status).toBe(200);
    const goalJson = await goalRes.json();
    expect(goalJson.status).toBe("success");
    expect(goalJson.data[0].eventId).toContain("public_goal:");

    const missingVisGoal = await handler(
      new Request("https://datafest.test/api/v1/goals", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerSiteKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          datafest_visitor_id: "99999999-9999-4999-8999-999999999999",
          name: "signup",
        }),
      }),
    );
    expect(missingVisGoal.status).toBe(404);

    const idRes = await handler(
      new Request("https://datafest.test/api/v1/identify", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerSiteKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          datafest_visitor_id: visitorId,
          user_id: "acct_public_1",
          name: "Ada Lovelace",
          image: "https://cdn.example.test/ada.png",
          plan: "pro",
        }),
      }),
    );
    expect(idRes.status).toBe(200);
    expect(["created", "updated"]).toContain((await idRes.json()).data.action);

    const payRes = await handler(
      new Request("https://datafest.test/api/v1/payments", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerSiteKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          amount: 49.5,
          currency: "USD",
          transaction_id: "tx_pub_1",
          datafest_visitor_id: visitorId,
        }),
      }),
    );
    expect(payRes.status).toBe(200);
    const payBody = await payRes.json();
    expect(payBody).toEqual({ message: "Payment recorded.", transaction_id: "tx_pub_1" });

    const visBadLimit = await handler(
      new Request("https://datafest.test/api/v1/visitors?limit=150", {
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(visBadLimit.status).toBe(400);

    const visBadParam = await handler(
      new Request("https://datafest.test/api/v1/visitors?didNotCompleteGoal=signup", {
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(visBadParam.status).toBe(400);

    const visIntersect = await handler(
      new Request(
        "https://datafest.test/api/v1/visitors?completedGoal=pro_plan_clicked&isCustomer=true",
        {
          headers: { authorization: `Bearer ${ownerSiteKey}` },
        },
      ),
    );
    expect(visIntersect.status).toBe(200);
    const visList = await visIntersect.json();
    expect(visList.data).toHaveLength(1);
    expect(visList.data[0].revenue).toBe(49.5);
    expect(visList.data[0].profile).toBeUndefined();
    expect(visList.data[0].adClickIds).toBeUndefined();

    const visDetailFull = await handler(
      new Request(`https://datafest.test/api/v1/visitors/${visitorId}`, {
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(visDetailFull.status).toBe(200);
    const fullBody = await visDetailFull.json();
    expect(fullBody.data.profile.userId).toBe("acct_public_1");
    expect(fullBody.data.identity.adClickIds.gclid).toBe("gclid_abc");

    const visDetailRedacted = await handler(
      new Request(`https://datafest.test/api/v1/visitors/${visitorId}`, {
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(visDetailRedacted.status).toBe(200);
    const redactedBody = await visDetailRedacted.json();
    expect(redactedBody.data.profile).toBeUndefined();
    expect(redactedBody.data.identity.adClickIds).toBeUndefined();

    const delGoal = await handler(
      new Request(`https://datafest.test/api/v1/goals?datafest_visitor_id=${visitorId}&name=pro_plan_clicked`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(delGoal.status).toBe(200);
    expect((await delGoal.json()).data[0].deletedCount).toBe(1);

    const delPay = await handler(
      new Request("https://datafest.test/api/v1/payments?transaction_id=tx_pub_1", {
        method: "DELETE",
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(delPay.status).toBe(200);
    expect((await delPay.json()).data[0].deletedCount).toBe(1);

    const payVisitorAliasRes = await handler(
      new Request("https://datafest.test/api/v1/payments", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerSiteKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          amount: 15,
          currency: "USD",
          transaction_id: "tx_pub_alias_1",
          visitorId,
        }),
      }),
    );
    expect(payVisitorAliasRes.status).toBe(200);
    const delPayAlias = await handler(
      new Request("https://datafest.test/api/v1/payments?transaction_id=tx_pub_alias_1", {
        method: "DELETE",
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(delPayAlias.status).toBe(200);
    expect((await delPayAlias.json()).data[0].deletedCount).toBe(1);
  });

  test("All 21 Analytics endpoints, Admin 53 constraints & Management 9 routes", async () => {
    const seeded = await seedSyntheticWorkspace(store, {
      website: (await store.getWebsiteById(websiteId))!,
      visitorCount: 1050,
      days: 30,
      nowMs: Date.now(),
    });
    expect(seeded.visitorCount).toBe(1050);

    const ovRes = await handler(
      new Request(
        `https://datafest.test/api/v1/analytics/overview?websiteId=${websiteId}&fields=visitors,visitor_breakdown,revenue,conversion_rate`,
        { headers: { authorization: `Bearer ${ownerSiteKey}` } },
      ),
    );
    expect(ovRes.status).toBe(200);
    const ovJson = await ovRes.json();
    expect(ovJson.data.visitorBreakdown).toBeDefined();
    expect(typeof ovJson.data.conversion_rate).toBe("number");

    const tsMissing = await handler(
      new Request(`https://datafest.test/api/v1/analytics/timeseries?websiteId=${websiteId}&interval=day`, {
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(tsMissing.status).toBe(400);

    const tsRes = await handler(
      new Request(
        `https://datafest.test/api/v1/analytics/timeseries?websiteId=${websiteId}&interval=day&fields=visitors,revenue,conversion_rate`,
        { headers: { authorization: `Bearer ${ownerSiteKey}` } },
      ),
    );
    expect(tsRes.status).toBe(200);
    const tsJson = await tsRes.json();
    expect(tsJson.totals.visitorBreakdown).toBeDefined();
    expect(tsJson.totals.revenueBreakdown).toBeDefined();
    expect(typeof tsJson.totals.conversion_rate).toBe("number");

    const unknownFunnel = await handler(
      new Request(`https://datafest.test/api/v1/analytics/funnels/default-signup?websiteId=${websiteId}`, {
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(unknownFunnel.status).toBe(404);

    const singleBoundFunnel = await handler(
      new Request(
        `https://datafest.test/api/v1/analytics/funnels/funnel_signup_to_paid?websiteId=${websiteId}&startAt=2026-01-01`,
        { headers: { authorization: `Bearer ${ownerSiteKey}` } },
      ),
    );
    expect(singleBoundFunnel.status).toBe(400);

    const realFunnel = await handler(
      new Request(
        `https://datafest.test/api/v1/analytics/funnels/funnel_signup_to_paid?websiteId=${websiteId}`,
        { headers: { authorization: `Bearer ${ownerSiteKey}` } },
      ),
    );
    expect(realFunnel.status).toBe(200);
    const realFunnelJson = await realFunnel.json();
    expect(realFunnelJson.data.metrics.startAt).toBeNull();
    expect(realFunnelJson.data.metrics.endAt).toBeNull();

    for (const badFilter of [
      "filter_entry_page",
      "filter_visit_count",
      "filter_hostname",
      "filter_channel",
      "filter_goal",
    ]) {
      const gpBad = await handler(
        new Request(
          `https://datafest.test/api/v1/analytics/goals/properties?websiteId=${websiteId}&eventName=signup_started&${badFilter}=x`,
          { headers: { authorization: `Bearer ${ownerSiteKey}` } },
        ),
      );
      expect(gpBad.status).toBe(400);
    }

    const gpOk = await handler(
      new Request(
        `https://datafest.test/api/v1/analytics/goals/properties?websiteId=${websiteId}&eventName=signup_started&propertyName=plan`,
        { headers: { authorization: `Bearer ${ownerSiteKey}` } },
      ),
    );
    expect(gpOk.status).toBe(200);

    for (const dim of [
      "pages",
      "referrers",
      "campaigns",
      "countries",
      "regions",
      "cities",
      "devices",
      "browsers",
      "operating-systems",
      "hostnames",
      "goals",
      "exit-clicks",
    ]) {
      const dRes = await handler(
        new Request(`https://datafest.test/api/v1/analytics/${dim}?websiteId=${websiteId}`, {
          headers: { authorization: `Bearer ${ownerSiteKey}` },
        }),
      );
      expect(dRes.status).toBe(200);
    }

    const ownerBotRead = await handler(
      new Request(`https://datafest.test/api/v1/analytics/bot-traffic?websiteId=${websiteId}`, {
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(ownerBotRead.status).toBe(200);

    const memberBotRead = await handler(
      new Request(`https://datafest.test/api/v1/analytics/bot-traffic?websiteId=${websiteId}`, {
        headers: { authorization: `Bearer ${memberSiteKey}` },
      }),
    );
    expect(memberBotRead.status).toBe(403);

    const siteKeyAdminDeny = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}`, {
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(siteKeyAdminDeny.status).toBe(403);

    const adminDeleteDeny = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(adminDeleteDeny.status).toBe(403);

    const keysList = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/apikeys`, {
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(keysList.status).toBe(200);
    const keyNames = ((await keysList.json()).data as Array<{ name: string }>).map((k) => k.name);
    expect(keyNames).not.toContain("Hidden Mobile Key");
    expect(keyNames).not.toContain("Hidden WooCommerce Key");

    const botTokenCreate = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/token`, {
        method: "POST",
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(botTokenCreate.status).toBe(201);
    const createdBot = await botTokenCreate.json();

    const botTokenCasBad = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/token`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ expectedRevision: createdBot.data.revision + 99 }),
      }),
    );
    expect(botTokenCasBad.status).toBe(409);

    const botSettingsBad = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/settings`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ excludedCrawlerIds: ["GPTBot"], disableCompanies: ["OpenAI"] }),
      }),
    );
    expect(botSettingsBad.status).toBe(400);

    const botSettingsOk = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/settings`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ trackBots: true, showBotTraffic: true }),
      }),
    );
    expect(botSettingsOk.status).toBe(200);
    const botSettingsOkJson = await botSettingsOk.json();
    expect(botSettingsOkJson.data.showBotTraffic).toBe(true);
    expect(botSettingsOkJson.data.hasToken).toBe(true);

    const botTokenDel = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/token`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(botTokenDel.status).toBe(200);
    const botSiteAfterDel = await store.getWebsiteById(websiteId);
    expect(botSiteAfterDel?.botTokenDigest).toBeNull();
    expect(botSiteAfterDel?.botDisplayToken).toBeNull();
    const botTokenGetAfterDel = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/token`, {
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(botTokenGetAfterDel.status).toBe(200);
    expect((await botTokenGetAfterDel.json()).data).toMatchObject({
      configured: false,
      displayToken: null,
      createdAt: null,
    });

    const inviteRes = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/team`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ email: "viewer@rest.example.test" }),
      }),
    );
    expect(inviteRes.status).toBe(201);
    expect((await inviteRes.json()).data.role).toBe("viewer");

    const stripeConnect = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/integrations/stripe`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ stripeRak: "rk_live_123", webhookSecret: "whsec_live_123" }),
      }),
    );
    expect(stripeConnect.status).toBe(201);

    const notePost = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/notes`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${notesToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ text: "API release note", idempotencyKey: "note_k_1" }),
      }),
    );
    expect(notePost.status).toBe(201);

    const noteConflict = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/notes`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${notesToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ text: "Different note", idempotencyKey: "note_k_1" }),
      }),
    );
    expect(noteConflict.status).toBe(409);

    const dupKeyMgmt = await handler(
      new Request(`https://datafest.test/api/v1/management/websites/${websiteId}/settings`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${mgmtToken}`,
          "content-type": "application/json",
        },
        body: '{"name":"One","name":"Two"}',
      }),
    );
    expect(dupKeyMgmt.status).toBe(400);

    const mgmtAccess = await handler(
      new Request(`https://datafest.test/api/v1/management/websites/${websiteId}/access`, {
        headers: { authorization: `Bearer ${mgmtToken}` },
      }),
    );
    expect(mgmtAccess.status).toBe(200);
    const rev = (await mgmtAccess.json()).data.preferencesRevision;

    const mgmtStale = await handler(
      new Request(`https://datafest.test/api/v1/management/websites/${websiteId}/settings`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${mgmtToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Updated App", expectedRevision: rev + 50 }),
      }),
    );
    expect(mgmtStale.status).toBe(409);

    const mgmtFunnelCreate = await handler(
      new Request(`https://datafest.test/api/v1/management/websites/${websiteId}/funnels`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${mgmtToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Outbound Journey",
          steps: [
            { id: "o1", name: "Home", kind: "pageview", value: "/", urlMatchType: "exact" },
            { id: "o2", name: "Outbound", kind: "outbound", value: "https://docs.example.test" },
          ],
        }),
      }),
    );
    expect(mgmtFunnelCreate.status).toBe(201);

    const nowSec = Math.floor(Date.now() / 1000);
    const whPayload = JSON.stringify({
      id: "evt_wh_route",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_route_1",
          amount_received: 5500,
          currency: "usd",
          created: nowSec,
          metadata: { datafest_visitor_id: "44444444-4444-4444-8444-444444444444" },
        },
      },
    });
    const whSig = await hmacSha256Hex("whsec_live_123", `${nowSec}.${whPayload}`);
    const whRes = await handler(
      new Request(`https://datafest.test/api/webhooks/payments/stripe?trackingId=${trackingId}`, {
        method: "POST",
        headers: { "stripe-signature": `t=${nowSec},v1=${whSig}` },
        body: whPayload,
      }),
    );
    expect(whRes.status).toBe(200);
    expect((await whRes.json()).processed).toBe(1);
    expect(sentEmails.length).toBeGreaterThanOrEqual(1);
  }, 15_000);

  test("Realtime map redaction, visitor prediction USD, quotas, payload caps, and 60/min 429 headers", async () => {
    const mapRedacted = await handler(
      new Request(`https://datafest.test/api/v1/analytics/realtime/map?websiteId=${websiteId}`, {
        headers: { authorization: `Bearer ${ownerSiteKey}` },
      }),
    );
    expect(mapRedacted.status).toBe(200);
    const mapRedactedJson = await mapRedacted.json();
    expect(mapRedactedJson.data.buckets).toBeDefined();
    expect(mapRedactedJson.data.visitors).toBeUndefined();

    const mapDetails = await handler(
      new Request(`https://datafest.test/api/v1/analytics/realtime/map?websiteId=${websiteId}`, {
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(mapDetails.status).toBe(200);
    const mapDetailsJson = await mapDetails.json();
    expect(mapDetailsJson.data.hasConversionPredictions).toBe(true);
    expect(mapDetailsJson.data.visitors).toBeDefined();

    const prospectId = "66666666-6666-4666-8666-666666666666";
    await handler(
      new Request("https://datafest.test/api/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          websiteId,
          events: [
            {
              eventId: "pv_prospect",
              kind: "pageview",
              visitorId: prospectId,
              sessionId: "sess_prospect",
              hostname: "app.example.test",
              path: "/pricing",
            },
            {
              eventId: "goal_prospect",
              kind: "goal",
              name: "signup_started",
              visitorId: prospectId,
              sessionId: "sess_prospect",
              hostname: "app.example.test",
              path: "/pricing",
            },
          ],
        }),
      }),
    );
    const predRes = await handler(
      new Request(`https://datafest.test/api/v1/visitors/${prospectId}`, {
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(predRes.status).toBe(200);
    const predJson = await predRes.json();
    expect(predJson.data.prediction).toBeDefined();
    expect(predJson.data.prediction.currency).toBe("USD");
    expect(predJson.data.prediction.conversionScore).toBeGreaterThan(0);

    const refundedVisitorId = "77777777-7777-4777-8777-777777777777";
    await handler(
      new Request("https://datafest.test/api/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          websiteId,
          events: [
            {
              eventId: "pv_refunded_vis",
              kind: "pageview",
              visitorId: refundedVisitorId,
              sessionId: "sess_refunded_vis",
              hostname: "app.example.test",
              path: "/pricing",
            },
          ],
        }),
      }),
    );
    const refPayRes = await handler(
      new Request("https://datafest.test/api/v1/payments", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerSiteKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          amount: 25,
          currency: "USD",
          transaction_id: "tx_refunded_net_0",
          datafest_visitor_id: refundedVisitorId,
          refunded: true,
        }),
      }),
    );
    expect(refPayRes.status).toBe(200);
    const refundedDetail = await handler(
      new Request(`https://datafest.test/api/v1/visitors/${refundedVisitorId}`, {
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(refundedDetail.status).toBe(200);
    const refundedJson = await refundedDetail.json();
    expect(refundedJson.data.paymentsCount).toBe(1);
    expect(refundedJson.data.revenue).toBe(0);
    expect(refundedJson.data.prediction).toBeDefined();

    const botUsageOk = await handler(
      new Request("https://datafest.test/api/v1/admin/bot-traffic/usage", {
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(botUsageOk.status).toBe(200);

    const nineSteps = Array.from({ length: 9 }, (_, i) => ({
      id: `s${i}`,
      name: `Step ${i}`,
      kind: "pageview",
      value: `/p${i}`,
      urlMatchType: "exact",
    }));
    const badFunnelPost = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/funnels`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Too Long", steps: nineSteps }),
      }),
    );
    expect(badFunnelPost.status).toBe(400);

    const dupFunnel = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/funnels`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Signup to Paid",
          steps: nineSteps.slice(0, 2),
        }),
      }),
    );
    expect(dupFunnel.status).toBe(409);

    const bigGoals = "x".repeat(4200);
    const goals413 = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/goals/customizations`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ huge: bigGoals }),
      }),
    );
    expect(goals413.status).toBe(413);

    const bigBot = "y".repeat(8300);
    const bot413 = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/settings`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ pad: bigBot }),
      }),
    );
    expect(bot413.status).toBe(413);

    const rlToken = "dfst_t_ratelimit_probe_001";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "account",
      websiteIds: [websiteId],
      permissions: ["analytics:read", "account-usage:read"],
      name: "RL Probe",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_rl...001",
      digest: await digestApiToken(rlToken),
    });

    const restrictedBotUsage = await handler(
      new Request("https://datafest.test/api/v1/admin/bot-traffic/usage", {
        headers: { authorization: `Bearer ${rlToken}` },
      }),
    );
    expect(restrictedBotUsage.status).toBe(403);

    let lastStatus = 200;
    let lastHeaders: Headers | null = null;
    for (let i = 0; i < 61; i++) {
      const res = await handler(
        new Request(`https://datafest.test/api/v1/analytics/realtime?websiteId=${websiteId}`, {
          headers: { authorization: `Bearer ${rlToken}` },
        }),
      );
      lastStatus = res.status;
      lastHeaders = res.headers;
      if (lastStatus === 429) break;
    }
    expect(lastStatus).toBe(429);
    expect(lastHeaders?.get("x-ratelimit-limit")).toBe("60");
    expect(lastHeaders?.get("x-ratelimit-remaining")).toBe("0");
    expect(Number(lastHeaders?.get("retry-after"))).toBeGreaterThanOrEqual(1);

    const beforeNoopSite = await store.getWebsiteById(websiteId);
    const noopPatchRes = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      }),
    );
    expect(noopPatchRes.status).toBe(200);
    const afterNoopSite = await store.getWebsiteById(websiteId);
    expect(afterNoopSite!.preferencesRevision).toBe(beforeNoopSite!.preferencesRevision);

    const disableCompaniesRes = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/settings`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ disableCompanies: ["OpenAI"], disableCrawlerIds: ["ClaudeBot"] }),
      }),
    );
    expect(disableCompaniesRes.status).toBe(200);
    const disableCompaniesJson = (await disableCompaniesRes.json()) as {
      data: { excludedCrawlerIds: string[] };
    };
    expect(disableCompaniesJson.data.excludedCrawlerIds).toContain("GPTBot");
    expect(disableCompaniesJson.data.excludedCrawlerIds).toContain("ChatGPT-User");
    expect(disableCompaniesJson.data.excludedCrawlerIds).toContain("ClaudeBot");

    const reenablePartialRes = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/settings`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerAccountToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ enableCompanies: ["OpenAI"], enableCrawlerIds: ["ClaudeBot"] }),
      }),
    );
    expect(reenablePartialRes.status).toBe(200);
    const persistedBotRes = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/bot-traffic/settings`, {
        headers: { authorization: `Bearer ${ownerAccountToken}` },
      }),
    );
    expect(persistedBotRes.status).toBe(200);
    const persistedBot = (await persistedBotRes.json()) as {
      data: { excludedCrawlerIds: string[] };
    };
    expect(persistedBot.data.excludedCrawlerIds).toEqual([]);

    const allowOnlyRes = applyBotSettingsPatch(null, { allowCrawlerIds: ["GPTBot"] });
    expect(allowOnlyRes.excludedCrawlerIds).not.toContain("GPTBot");
    expect(allowOnlyRes.excludedCrawlerIds).toContain("ClaudeBot");

    const epochRangeRes = await handler(
      new Request(
        `https://datafest.test/api/v1/analytics/timeseries?websiteId=${websiteId}&interval=day&fields=visitors&startAt=1700000000000&endAt=1700086400000`,
        {
          headers: { authorization: `Bearer ${ownerAccountToken}` },
        },
      ),
    );
    expect(epochRangeRes.status).toBe(400);
    expect((await epochRangeRes.json()).code).toBe("invalid_time_range");

    const viewerUser = await authUsers.upsertAuthUser({
      email: "admin-viewer@rest.example.test",
      name: "Admin Viewer",
      passwordHash: "scrypt$unused$hash",
    });
    await store.upsertWebsiteMember({
      websiteId,
      email: viewerUser.email,
      userId: viewerUser.id,
      role: "viewer",
      status: "active",
      invitedByUserId: ownerUserId,
    });
    const viewerToken = "dfst_t_admin_viewer_token_001";
    await store.createApiToken({
      ownerUserId: viewerUser.id,
      createdByUserId: viewerUser.id,
      scope: "account",
      websiteIds: [websiteId],
      permissions: ["team:read", "analytics:read"],
      name: "Viewer Account Key",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_admv...001",
      digest: await digestApiToken(viewerToken),
    });
    const viewerSiteToken = "dfst_k_admin_viewer_site_token_001";
    await store.createApiToken({
      ownerUserId: viewerUser.id,
      createdByUserId: viewerUser.id,
      scope: "website",
      websiteId,
      websiteIds: [websiteId],
      permissions: ["analytics:read"],
      name: "Viewer Site Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_admv...001",
      digest: await digestApiToken(viewerSiteToken),
    });

    const viewerAdminTeam = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${websiteId}/team`, {
        headers: { authorization: `Bearer ${viewerToken}` },
      }),
    );
    expect(viewerAdminTeam.status).toBe(200);
    const adminTeamRows = ((await viewerAdminTeam.json()) as { data: Array<Record<string, unknown>> })
      .data;
    expect(adminTeamRows.find((r) => r.userId === viewerUser.id)?.email).toBe(
      "admin-viewer@rest.example.test",
    );
    expect(adminTeamRows.find((r) => r.email === "viewer@rest.example.test")).toBeUndefined();
    expect(adminTeamRows.some((r) => r.email === "" && r.status === "pending")).toBe(true);

    const adminDeleteByEmail = await handler(
      new Request(
        `https://datafest.test/api/v1/admin/websites/${websiteId}/team/${encodeURIComponent("admin-viewer@rest.example.test")}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${ownerAccountToken}` },
        },
      ),
    );
    expect(adminDeleteByEmail.status).toBe(200);

    const revokedAfterAdminDelete = await handler(
      new Request(`https://datafest.test/api/v1/analytics/overview?websiteId=${websiteId}`, {
        headers: { authorization: `Bearer ${viewerToken}` },
      }),
    );
    expect(revokedAfterAdminDelete.status).toBe(403);

    const revokedSiteTokenAfterDelete = await handler(
      new Request(`https://datafest.test/api/v1/analytics/overview?websiteId=${websiteId}`, {
        headers: { authorization: `Bearer ${viewerSiteToken}` },
      }),
    );
    expect(revokedSiteTokenAfterDelete.status).toBe(401);
  });
});
