import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { StandaloneAuthAdapter, hashScryptPassword } from "../../../adapter-sql/src/auth";
import type { SqlDialect } from "../../../adapter-sql/src/dialect";
import { createSqliteStore } from "../../../adapter-sql/src/sqlite";
import type { SqlAnalyticsStore, SqlAuthUserStore } from "../../../adapter-sql/src/store";
import type { FxRateProvider, PaymentAdapter } from "@datafest/core";
import { scriptAssets } from "../../../sdk/src/assets";
import { connectSourceIntegration, syncSourceIntegration } from "../connectors";
import { digestApiToken, parseEncryptionKeyRing } from "../crypto";
import { StubFxRateProvider, rescaleWebsiteCurrency } from "../fx";
import { createDataFestHandler } from "../router";

function extractCookie(setCookie: string | null): string {
  if (!setCookie) return "";
  return setCookie.split(";")[0] ?? "";
}

describe("Security Hardening & BFF Extension Absorption", () => {
  let dialect!: SqlDialect;
  let store!: SqlAnalyticsStore;
  let authUsers!: SqlAuthUserStore;
  let auth!: StandaloneAuthAdapter;
  const encryptionKeys = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  beforeAll(async () => {
    const opened = await createSqliteStore({ filename: ":memory:", includeAuthUsers: true });
    dialect = opened.dialect;
    store = opened.store;
    authUsers = opened.authUsers;
    auth = new StandaloneAuthAdapter({
      store,
      userStore: authUsers,
      sessionSecret: "sec-absorption-test-secret-012345",
      cookieSecure: false,
    });
  });

  afterAll(async () => {
    await dialect.close();
  });

  test("Auth single-owner guard, bootstrap needsInitialOwnerSetup, OAuth CSRF/scope safety, and error 500 masking", async () => {
    let throwUnhandled = false;
    const handler = createDataFestHandler({
      store,
      auth,
      authUserStore: authUsers,
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
      publicBaseUrl: "https://datafest.test",
      userBridge: {
        capabilities: { secondarySeriesLabel: "Accounts", columns: [] },
        async getOverview() {
          if (throwUnhandled) {
            throw new Error("SECRET_INTERNAL_SQL_STACK_TRACE");
          }
          return {
            totals: { registered: 0, paid: 0, active: 0, free: 0, secondaryCount: 0 },
            series: [],
          };
        },
        async listAccounts() {
          return { rows: [], total: 0, hasMore: false };
        },
        async getPerson360() {
          return null;
        },
        async lookupByVisitorIds() {
          return {};
        },
      },
    });

    expect(await authUsers.countAuthUsers()).toBe(0);
    const bootBefore = await handler(new Request("https://datafest.test/api/dashboard/bootstrap"));
    expect(bootBefore.status).toBe(200);
    const bootBeforeJson = await bootBefore.json();
    expect(bootBeforeJson.needsInitialOwnerSetup).toBe(true);
    expect(bootBeforeJson.accountsAddonEnabled).toBe(true);

    const signup1 = await handler(
      new Request("https://datafest.test/api/dashboard/auth/sign-up", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "owner1@example.test",
          password: "owner1-password",
          name: "Owner One",
        }),
      }),
    );
    expect(signup1.status).toBe(201);
    const ownerCookie = extractCookie(signup1.headers.get("set-cookie"));
    expect(await authUsers.countAuthUsers()).toBe(1);

    const bootAfter = await handler(new Request("https://datafest.test/api/dashboard/bootstrap"));
    expect((await bootAfter.json()).needsInitialOwnerSetup).toBe(false);

    const signup2 = await handler(
      new Request("https://datafest.test/api/dashboard/auth/sign-up", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "attacker@example.test",
          password: "attacker-password",
          name: "Attacker",
        }),
      }),
    );
    expect(signup2.status).toBe(403);
    expect((await signup2.json()).code).toBe("initial_owner_already_exists");

    const anonOnboard = await handler(
      new Request("https://datafest.test/api/dashboard/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ownerEmail: "attacker2@example.test",
          ownerPassword: "attacker-password",
          domain: "hijack.example.test",
        }),
      }),
    );
    expect(anonOnboard.status).toBe(403);
    expect((await anonOnboard.json()).code).toBe("initial_owner_already_exists");

    const authedOnboard = await handler(
      new Request("https://datafest.test/api/dashboard/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          domain: "primary.example.test",
          name: "Primary",
          timezone: "UTC",
          currency: "USD",
        }),
      }),
    );
    expect(authedOnboard.status).toBe(201);
    const websiteId = (await authedOnboard.json()).website.websiteId as string;

    throwUnhandled = true;
    const masked500 = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}/accounts/overview`, {
        headers: { cookie: ownerCookie },
      }),
    );
    expect(masked500.status).toBe(500);
    const err500Json = await masked500.json();
    expect(err500Json.error).toBe("Internal server error.");
    expect(err500Json.error).not.toContain("SECRET_INTERNAL_SQL_STACK_TRACE");
    throwUnhandled = false;

    const badRegStar = await handler(
      new Request("https://datafest.test/api/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Wildcard Client",
          redirect_uris: ["https://client.example.test/cb"],
          scope: "* analytics:read",
        }),
      }),
    );
    expect(badRegStar.status).toBe(400);
    expect((await badRegStar.json()).code).toBe("invalid_scope");

    const regOk = await handler(
      new Request("https://datafest.test/api/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Good Client",
          redirect_uris: ["https://client.example.test/cb"],
          scope: "analytics:read offline_access",
        }),
      }),
    );
    expect(regOk.status).toBe(201);
    const oauthClient = await regOk.json();

    const previewRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/oauth/preview?client_id=${oauthClient.client_id}&redirect_uri=${encodeURIComponent("https://client.example.test/cb")}`,
        { headers: { cookie: ownerCookie } },
      ),
    );
    expect(previewRes.status).toBe(200);
    expect((await previewRes.json()).allowedScopes).toContain("analytics:read");

    const getApproveBlocked = await handler(
      new Request(
        `https://datafest.test/api/oauth/authorize?client_id=${oauthClient.client_id}&redirect_uri=${encodeURIComponent("https://client.example.test/cb")}&code_challenge=abc&code_challenge_method=S256&approve=1`,
        { headers: { cookie: ownerCookie } },
      ),
    );
    expect(getApproveBlocked.status).toBe(400);

    const getMetaOnly = await handler(
      new Request(
        `https://datafest.test/api/oauth/authorize?client_id=${oauthClient.client_id}&redirect_uri=${encodeURIComponent("https://client.example.test/cb")}&code_challenge=abc&code_challenge_method=S256&scope=analytics:read`,
        { headers: { cookie: ownerCookie } },
      ),
    );
    expect(getMetaOnly.status).toBe(200);
    const getMetaJson = await getMetaOnly.json();
    expect(getMetaJson.requiresConsent).toBe(true);
    expect(getMetaJson.code).toBeUndefined();

    const csrfBadOrigin = await handler(
      new Request("https://datafest.test/api/oauth/authorize", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example.test",
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          client_id: oauthClient.client_id,
          redirect_uri: "https://client.example.test/cb",
          code_challenge: "abc",
          code_challenge_method: "S256",
          scope: "analytics:read",
        }),
      }),
    );
    expect(csrfBadOrigin.status).toBe(403);
    expect((await csrfBadOrigin.json()).code).toBe("csrf_failed");

    const csrfBadFetchSite = await handler(
      new Request("https://datafest.test/api/oauth/authorize", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "cross-site",
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          client_id: oauthClient.client_id,
          redirect_uri: "https://client.example.test/cb",
          code_challenge: "abc",
          code_challenge_method: "S256",
          scope: "analytics:read",
        }),
      }),
    );
    expect(csrfBadFetchSite.status).toBe(403);

    const csrfMissingOriginAndReferer = await handler(
      new Request("https://datafest.test/api/oauth/authorize", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          client_id: oauthClient.client_id,
          redirect_uri: "https://client.example.test/cb",
          code_challenge: "abc",
          code_challenge_method: "S256",
          scope: "analytics:read",
        }),
      }),
    );
    expect(csrfMissingOriginAndReferer.status).toBe(403);
    expect((await csrfMissingOriginAndReferer.json()).code).toBe("csrf_failed");

    const postBadScope = await handler(
      new Request("https://datafest.test/api/oauth/authorize", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://datafest.test",
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          client_id: oauthClient.client_id,
          redirect_uri: "https://client.example.test/cb",
          code_challenge: "abc",
          code_challenge_method: "S256",
          scope: "* analytics:read",
        }),
      }),
    );
    expect(postBadScope.status).toBe(400);
    expect((await postBadScope.json()).code).toBe("invalid_scope");

    const postOk = await handler(
      new Request("https://datafest.test/api/oauth/authorize", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://datafest.test",
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          client_id: oauthClient.client_id,
          redirect_uri: "https://client.example.test/cb",
          code_challenge: "abc",
          code_challenge_method: "S256",
          scope: "analytics:read",
          websiteIds: [websiteId],
        }),
      }),
    );
    expect(postOk.status).toBe(200);
    expect((await postOk.json()).code).toContain("df_code_");
  });

  test("Token permission ceilings, websiteIds bounds, Dashboard token parity & prefix-preserving rotation", async () => {
    const owner = await authUsers.getAuthUserByEmail("owner1@example.test");
    const ownerUserId = owner!.id;
    const site1 = await store.createWebsite({
      ownerUserId,
      domain: "tok1.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    const site2 = await store.createWebsite({
      ownerUserId,
      domain: "tok2.example.test",
      timezone: "UTC",
      currency: "USD",
    });

    const restrictedTok = "dfst_t_restricted_caller_001";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "account",
      websiteIds: [site1.websiteId],
      permissions: ["access-tokens:read", "access-tokens:write", "analytics:read", "api-keys:write"],
      name: "Restricted Token",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_res...001",
      digest: await digestApiToken(restrictedTok),
    });

    const handler = createDataFestHandler({
      store,
      auth,
      authUserStore: authUsers,
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
    });

    const starMint = await handler(
      new Request("https://datafest.test/api/v1/admin/access-tokens", {
        method: "POST",
        headers: {
          authorization: `Bearer ${restrictedTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ permissions: ["*"], websiteIds: [site1.websiteId] }),
      }),
    );
    expect(starMint.status).toBe(400);
    expect((await starMint.json()).code).toBe("invalid_scope");

    const escalatePerm = await handler(
      new Request("https://datafest.test/api/v1/admin/access-tokens", {
        method: "POST",
        headers: {
          authorization: `Bearer ${restrictedTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ permissions: ["settings:write"], websiteIds: [site1.websiteId] }),
      }),
    );
    expect(escalatePerm.status).toBe(403);
    expect((await escalatePerm.json()).code).toBe("insufficient_scope");

    const escalateAllSites = await handler(
      new Request("https://datafest.test/api/v1/admin/access-tokens", {
        method: "POST",
        headers: {
          authorization: `Bearer ${restrictedTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ permissions: ["analytics:read"], websiteIds: [] }),
      }),
    );
    expect(escalateAllSites.status).toBe(403);

    const crossSiteMint = await handler(
      new Request("https://datafest.test/api/v1/admin/access-tokens", {
        method: "POST",
        headers: {
          authorization: `Bearer ${restrictedTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ permissions: ["analytics:read"], websiteIds: [site2.websiteId] }),
      }),
    );
    expect(crossSiteMint.status).toBe(403);

    const badSiteKeyAdmin = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${site1.websiteId}/apikeys`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${restrictedTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ permissions: ["settings:write"] }),
      }),
    );
    expect(badSiteKeyAdmin.status).toBe(400);
    expect((await badSiteKeyAdmin.json()).code).toBe("invalid_scope");

    const escalateSiteKeyPayments = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${site1.websiteId}/apikeys`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${restrictedTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ permissions: ["payments:write"] }),
      }),
    );
    expect(escalateSiteKeyPayments.status).toBe(403);
    expect((await escalateSiteKeyPayments.json()).code).toBe("insufficient_scope");

    const escalateSiteKeyDetails = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${site1.websiteId}/apikeys`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${restrictedTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ permissions: ["visitors:details"] }),
      }),
    );
    expect(escalateSiteKeyDetails.status).toBe(403);
    expect((await escalateSiteKeyDetails.json()).code).toBe("insufficient_scope");

    const escalateSiteKeyDefault = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${site1.websiteId}/apikeys`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${restrictedTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Default Ceiling Check" }),
      }),
    );
    expect(escalateSiteKeyDefault.status).toBe(403);
    expect((await escalateSiteKeyDefault.json()).code).toBe("insufficient_scope");

    const okSiteKeyScoped = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${site1.websiteId}/apikeys`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${restrictedTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Scoped Site Key", permissions: ["analytics:read"] }),
      }),
    );
    expect(okSiteKeyScoped.status).toBe(201);
    const okSiteKeyJson = await okSiteKeyScoped.json();
    expect(okSiteKeyJson.data.permissions).toEqual(["analytics:read"]);
    await store.revokeApiToken(okSiteKeyJson.data.id, ownerUserId);

    const signed = await auth.signInWithPassword("owner1@example.test", "owner1-password");
    const cookie = extractCookie(signed!.setCookieHeader);

    const badScopeType = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ scope: "superadmin", name: "Bogus" }),
      }),
    );
    expect(badScopeType.status).toBe(400);
    expect((await badScopeType.json()).code).toBe("invalid_scope");

    const badSiteScopeDash = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ scope: "website", permissions: ["settings:write"] }),
      }),
    );
    expect(badSiteScopeDash.status).toBe(400);

    const mgmtTokRes = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          scope: "management",
          name: "Mgmt Key",
          permissions: ["websites:read", "settings:write"],
        }),
      }),
    );
    expect(mgmtTokRes.status).toBe(201);
    const mgmtTokJson = await mgmtTokRes.json();
    expect(mgmtTokJson.plaintext).toStartWith("dfst_m_");

    const rotatedMgmt = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens/${mgmtTokJson.token.id}/rotate`,
        { method: "POST", headers: { cookie } },
      ),
    );
    expect(rotatedMgmt.status).toBe(200);
    const rotatedMgmtJson = await rotatedMgmt.json();
    expect(rotatedMgmtJson.plaintext).toStartWith("dfst_m_");
    expect(rotatedMgmtJson.token.keyPrefix).toBe("dfst_m_");

    const siteKeyRes = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          scope: "website",
          name: "Site Key",
          permissions: ["analytics:read", "visitors:details"],
        }),
      }),
    );
    expect(siteKeyRes.status).toBe(201);
    const siteKeyId = (await siteKeyRes.json()).token.id as string;

    const patchBadStar = await handler(
      new Request(`https://datafest.test/api/dashboard/tokens/${siteKeyId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ permissions: ["*"] }),
      }),
    );
    expect(patchBadStar.status).toBe(400);

    const patchEscalatedSite = await handler(
      new Request(`https://datafest.test/api/dashboard/tokens/${siteKeyId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ permissions: ["settings:write"] }),
      }),
    );
    expect(patchEscalatedSite.status).toBe(400);

    const patchGlobalOk = await handler(
      new Request(`https://datafest.test/api/dashboard/tokens/${siteKeyId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ permissions: ["analytics:read", "visitors:read"] }),
      }),
    );
    expect(patchGlobalOk.status).toBe(200);
    expect((await patchGlobalOk.json()).token.permissionsJson).toContain("visitors:read");

    for (let i = 1; i < 10; i++) {
      const kRes = await handler(
        new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ scope: "website", name: `K${i}` }),
        }),
      );
      expect(kRes.status).toBe(201);
    }
    const overCapSite = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ scope: "website", name: "K11" }),
      }),
    );
    expect(overCapSite.status).toBe(400);
    expect((await overCapSite.json()).code).toBe("api_key_limit_reached");

    for (let i = 0; i < 19; i++) {
      const aRes = await handler(
        new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ scope: "account", name: `Acc${i}`, permissions: ["analytics:read"] }),
        }),
      );
      expect(aRes.status).toBe(201);
    }
    const overCapAccount = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ scope: "account", name: "Acc21", permissions: ["analytics:read"] }),
      }),
    );
    expect(overCapAccount.status).toBe(400);
    expect((await overCapAccount.json()).code).toBe("token_limit_reached");
  });

  test("Cross-site/cross-scope apikeys IDORs, OAuth consent bounds, Dashboard token DELETE scoping, and site-restricted access-tokens list/delete", async () => {
    const revUser = await authUsers.upsertAuthUser({
      email: "revguard@example.test",
      name: "Rev Guard",
      passwordHash: await hashScryptPassword("revguard-password"),
    });
    const signed = await auth.signInWithPassword("revguard@example.test", "revguard-password");
    const cookie = extractCookie(signed!.setCookieHeader);

    const s1 = await store.createWebsite({
      ownerUserId: revUser.id,
      domain: "rev1.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    const s2 = await store.createWebsite({
      ownerUserId: revUser.id,
      domain: "rev2.example.test",
      timezone: "UTC",
      currency: "USD",
    });

    const handler = createDataFestHandler({
      store,
      auth,
      authUserStore: authUsers,
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
    });

    const fullAdminTok = "dfst_t_rev_full_admin_001";
    await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      scope: "account",
      websiteIds: [],
      permissions: ["access-tokens:read", "access-tokens:write", "api-keys:read", "api-keys:write"],
      name: "Full Admin",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_rev...001",
      digest: await digestApiToken(fullAdminTok),
    });

    const site1AdminTok = "dfst_t_rev_site1_only_001";
    const site1AdminRec = await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      scope: "account",
      websiteIds: [s1.websiteId],
      permissions: ["access-tokens:read", "access-tokens:write", "api-keys:read", "api-keys:write"],
      name: "Site1 Restricted Caller",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_s1o...001",
      digest: await digestApiToken(site1AdminTok),
    });

    const allSitesTarget = await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      scope: "account",
      websiteIds: [],
      permissions: ["analytics:read"],
      name: "All Sites Target",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_all...002",
      digest: await digestApiToken("dfst_t_all_sites_target_002"),
    });
    const site2Target = await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      scope: "account",
      websiteIds: [s2.websiteId],
      permissions: ["analytics:read"],
      name: "Site2 Target",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_s2t...003",
      digest: await digestApiToken("dfst_t_site2_target_003"),
    });
    const multiSiteTarget = await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      scope: "account",
      websiteIds: [s1.websiteId, s2.websiteId],
      permissions: ["analytics:read"],
      name: "Multi Site Target",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_mst...004",
      digest: await digestApiToken("dfst_t_multi_site_target_004"),
    });
    const site1Deletable = await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      scope: "account",
      websiteIds: [s1.websiteId],
      permissions: ["analytics:read"],
      name: "Site1 Deletable",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_s1d...005",
      digest: await digestApiToken("dfst_t_site1_deletable_005"),
    });

    const restrictedListRes = await handler(
      new Request("https://datafest.test/api/v1/admin/access-tokens", {
        headers: { authorization: `Bearer ${site1AdminTok}` },
      }),
    );
    expect(restrictedListRes.status).toBe(200);
    const listedIds = ((await restrictedListRes.json()).data as Array<{ id: string }>).map(
      (t) => t.id,
    );
    expect(listedIds).toContain(site1AdminRec.id);
    expect(listedIds).toContain(site1Deletable.id);
    expect(listedIds).not.toContain(allSitesTarget.id);
    expect(listedIds).not.toContain(site2Target.id);
    expect(listedIds).not.toContain(multiSiteTarget.id);

    for (const forbiddenTargetId of [allSitesTarget.id, site2Target.id, multiSiteTarget.id]) {
      const delForbidden = await handler(
        new Request(`https://datafest.test/api/v1/admin/access-tokens/${forbiddenTargetId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${site1AdminTok}` },
        }),
      );
      expect(delForbidden.status).toBe(403);
    }

    const delAllowed = await handler(
      new Request(`https://datafest.test/api/v1/admin/access-tokens/${site1Deletable.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${site1AdminTok}` },
      }),
    );
    expect(delAllowed.status).toBe(200);

    const s2Key = await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      scope: "website",
      websiteId: s2.websiteId,
      websiteIds: [s2.websiteId],
      permissions: ["analytics:read"],
      name: "Site2 Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_s2k...001",
      digest: await digestApiToken("dfst_k_site2_key_001"),
    });
    const s1MgmtKey = await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      scope: "management",
      websiteId: s1.websiteId,
      websiteIds: [s1.websiteId],
      permissions: ["websites:read"],
      name: "Site1 Mgmt",
      keyPrefix: "dfst_m_",
      displayKey: "dfst_m_s1m...001",
      digest: await digestApiToken("dfst_m_site1_mgmt_001"),
    });

    for (const badKeyId of [s2Key.id, s1MgmtKey.id, allSitesTarget.id]) {
      const crossPut = await handler(
        new Request(`https://datafest.test/api/v1/admin/websites/${s1.websiteId}/apikeys/${badKeyId}`, {
          method: "PUT",
          headers: { authorization: `Bearer ${fullAdminTok}` },
        }),
      );
      expect(crossPut.status).toBe(404);

      const crossDel = await handler(
        new Request(`https://datafest.test/api/v1/admin/websites/${s1.websiteId}/apikeys/${badKeyId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${fullAdminTok}` },
        }),
      );
      expect(crossDel.status).toBe(404);
    }

    const oauthTokConsentA = "dfst_t_oauth_consent_a";
    await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      oauthConsentId: "consent_a",
      scope: "account",
      websiteIds: [s1.websiteId],
      permissions: ["api-keys:read", "api-keys:write", "analytics:read"],
      name: "OAuth Consent A",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_oa...a",
      digest: await digestApiToken(oauthTokConsentA),
    });
    const s1OwnerKey = await store.createApiToken({
      ownerUserId: revUser.id,
      createdByUserId: revUser.id,
      scope: "website",
      websiteId: s1.websiteId,
      websiteIds: [s1.websiteId],
      permissions: ["analytics:read"],
      name: "Owner Site1 Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_own...1",
      digest: await digestApiToken("dfst_k_owner_site1_key_1"),
    });
    const s1ConsentAKeyRes = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${s1.websiteId}/apikeys`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${oauthTokConsentA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "ConsentA Site1 Key", permissions: ["analytics:read"] }),
      }),
    );
    expect(s1ConsentAKeyRes.status).toBe(201);
    const s1ConsentAKeyId = (await s1ConsentAKeyRes.json()).data.id as string;

    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/v1/admin/websites/${s1.websiteId}/apikeys/${s1OwnerKey.id}`,
            {
              method: "DELETE",
              headers: { authorization: `Bearer ${oauthTokConsentA}` },
            },
          ),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/v1/admin/websites/${s1.websiteId}/apikeys/${s1OwnerKey.id}`,
            {
              method: "PUT",
              headers: { authorization: `Bearer ${oauthTokConsentA}` },
            },
          ),
        )
      ).status,
    ).toBe(403);
    const consentARotate = await handler(
      new Request(
        `https://datafest.test/api/v1/admin/websites/${s1.websiteId}/apikeys/${s1ConsentAKeyId}`,
        {
          method: "PUT",
          headers: { authorization: `Bearer ${oauthTokConsentA}` },
        },
      ),
    );
    expect(consentARotate.status).toBe(200);
    expect((await consentARotate.json()).data.key).toStartWith("dfst_k_");
    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/v1/admin/websites/${s1.websiteId}/apikeys/${s1ConsentAKeyId}`,
            {
              method: "DELETE",
              headers: { authorization: `Bearer ${oauthTokConsentA}` },
            },
          ),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/dashboard/websites/${s1.websiteId}/tokens/${s2Key.id}`,
            { method: "DELETE", headers: { cookie } },
          ),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/dashboard/websites/${s1.websiteId}/tokens/${site2Target.id}`,
            { method: "DELETE", headers: { cookie } },
          ),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/dashboard/websites/${s1.websiteId}/tokens/${allSitesTarget.id}`,
            { method: "DELETE", headers: { cookie } },
          ),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/dashboard/tokens/${site2Target.id}?websiteId=${s1.websiteId}`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ permissions: ["analytics:read"] }),
            },
          ),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/dashboard/tokens/${site1AdminRec.id}?websiteId=${s2.websiteId}`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ permissions: ["analytics:read"] }),
            },
          ),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/dashboard/tokens/${site1AdminRec.id}?websiteId=${s1.websiteId}`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ permissions: ["analytics:read"] }),
            },
          ),
        )
      ).status,
    ).toBe(200);

    const activeAfterAll = await store.listApiTokens({ ownerUserId: revUser.id });
    expect(activeAfterAll.find((t) => t.id === s2Key.id)?.active).toBe(true);
    expect(activeAfterAll.find((t) => t.id === site2Target.id)?.active).toBe(true);
    expect(activeAfterAll.find((t) => t.id === allSitesTarget.id)).toBeUndefined();
  });

  test("FX atomic rescale (no half-switched currency), revision 409 parity, botSettings, revenueMetric, crawler spoofing/RL, importer SSRF, and connectors", async () => {
    const owner = await authUsers.getAuthUserByEmail("owner1@example.test");
    const ownerUserId = owner!.id;
    const site = await store.createWebsite({
      ownerUserId,
      domain: "atomic.example.test",
      timezone: "UTC",
      currency: "USD",
      revenueMetric: "gross",
      includeRenewalRevenue: false,
    });

    await store.upsertDailyRollups(site.websiteId, [
      {
        kind: "archive_period",
        dateKey: "2026-09-01",
        startAt: Date.UTC(2026, 8, 1),
        endAtExclusive: Date.UTC(2026, 8, 2),
        timezone: "UTC",
        siteCurrency: "USD",
        archiveCurrency: "JPY",
        archiveMetricsJson: JSON.stringify({
          visitors: 10,
          newVisitors: 10,
          returningVisitors: 0,
          sessions: 10,
          pageviews: 20,
          bounces: 2,
          durationMsSum: 10_000,
          payments: 1,
          renewalPayments: 0,
          grossMinor: 5000,
          refundsMinor: 0,
          renewalMinor: 0,
          renewalRefundsMinor: 0,
          adSpendMinor: 0,
          clicks: 0,
          impressions: 0,
          crawlerCount: 0,
        }),
        dimensionKey: "all",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({ visitors: 10, grossMinor: 3500 }),
        updatedAt: Date.now(),
      },
    ]);

    const partialFailingFx: FxRateProvider = {
      async getRate({ fromCurrency, toCurrency }) {
        if (fromCurrency === "JPY" || toCurrency === "JPY") {
          throw new Error("JPY feed down");
        }
        return { rateMicros: 1_000_000, fetchedAt: Date.now(), source: "mock" };
      },
    };

    await expect(
      rescaleWebsiteCurrency(store, {
        websiteId: site.websiteId,
        nextCurrency: "EUR",
        fxProvider: partialFailingFx,
      }),
    ).rejects.toThrow();

    const afterFailSite = await store.getWebsiteById(site.websiteId);
    expect(afterFailSite!.currency).toBe("USD");
    const afterFailRollups = await store.scanDailyRollupsPage(site.websiteId);
    expect(afterFailRollups.rows[0]!.siteCurrency).toBe("USD");

    const signed = await auth.signInWithPassword("owner1@example.test", "owner1-password");
    const cookie = extractCookie(signed!.setCookieHeader);
    const fxStub = new StubFxRateProvider();
    let seenCrawlerIp: string | null = "unset";
    const mockPaddleAdapter: PaymentAdapter = {
      provider: "paddle",
      async verifyAndParseWebhook() {
        return [];
      },
      async validateCredentials() {
        return { ok: true };
      },
      async resyncHistory() {
        return {
          events: [
            {
              eventId: "pad_sync_1",
              provider: "paddle",
              kind: "capture",
              paymentId: "pay_pad_1",
              externalOrderId: "pad_ord_1",
              occurredAt: Date.UTC(2026, 9, 10, 12, 0, 0),
              amountMinor: 4900,
              currency: "USD",
              isRenewal: false,
              isFreeTrial: false,
            },
            {
              eventId: "pad_ref_1",
              provider: "paddle",
              kind: "refund",
              paymentId: "pay_pad_1",
              externalOrderId: "pad_ord_1",
              occurredAt: Date.UTC(2026, 9, 10, 13, 0, 0),
              amountMinor: 1000,
              currency: "USD",
              isRenewal: false,
              isFreeTrial: false,
            },
            {
              eventId: "pad_ren_1",
              provider: "paddle",
              kind: "capture",
              paymentId: "pay_pad_2",
              externalOrderId: "pad_ord_ren",
              occurredAt: Date.UTC(2026, 9, 10, 14, 0, 0),
              amountMinor: 1900,
              currency: "USD",
              isRenewal: true,
              isFreeTrial: false,
            },
          ],
          nextCursor: null,
        };
      },
    };

    const dispatchedWebhooks: Array<{ url: string; body: string }> = [];
    const handler = createDataFestHandler({
      store,
      auth,
      authUserStore: authUsers,
      scriptAssets,
      fxRates: fxStub,
      payments: [mockPaddleAdapter],
      encryptionKeys,
      crawlerVerifier: async (input) => {
        seenCrawlerIp = input.clientIp;
        return input.clientIp === "66.249.66.1" ? "ip_verified" : "unverified";
      },
      webhookUrlVerifier: async (url) =>
        url.includes("blocked.example") ? { ok: false, error: "blocked by policy" } : { ok: true },
      webhookDispatcher: async (input) => {
        dispatchedWebhooks.push({ url: input.url, body: input.body });
        return { status: 200, ok: true };
      },
    });

    const staleDashPatch = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          currency: "EUR",
          name: "Concurrent",
          expectedRevision: site.preferencesRevision + 50,
        }),
      }),
    );
    expect(staleDashPatch.status).toBe(409);

    const botMissingTok = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/bot-traffic/settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ requireAuthToken: true }),
      }),
    );
    expect(botMissingTok.status).toBe(400);
    expect((await botMissingTok.json()).code).toBe("missing_bot_token");

    const botMutualExcl = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          botSettings: { excludedCrawlerIds: ["gptbot"], disableCompanies: ["OpenAI"] },
        }),
      }),
    );
    expect(botMutualExcl.status).toBe(400);
    expect((await botMutualExcl.json()).code).toBe("invalid_bot_settings");

    const spoofedCrawler = await handler(
      new Request("https://datafest.test/api/crawler", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          trackingId: site.trackingId,
          userAgent: "Googlebot/2.1 (+http://www.google.com/bot.html)",
          path: "/docs",
          clientIp: "66.249.66.1",
          verification: "ip_verified",
        }),
      }),
    );
    expect(spoofedCrawler.status).toBe(200);
    const spoofedJson = await spoofedCrawler.json();
    expect(seenCrawlerIp).toBeNull();
    expect(spoofedJson.verification).toBe("unverified");

    const botTokenCreate = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/bot-traffic/token`, {
        method: "POST",
        headers: { cookie },
      }),
    );
    const botRawToken = (await botTokenCreate.json()).plaintext as string;

    const authedCrawler = await handler(
      new Request("https://datafest.test/api/crawler", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${botRawToken}`,
        },
        body: JSON.stringify({
          trackingId: site.trackingId,
          userAgent: "Googlebot/2.1 (+http://www.google.com/bot.html)",
          path: "/docs-auth",
          clientIp: "66.249.66.1",
        }),
      }),
    );
    expect(authedCrawler.status).toBe(200);
    expect(seenCrawlerIp).toBe("66.249.66.1");
    expect((await authedCrawler.json()).verification).toBe("ip_verified");

    const nowBucketMs = Date.now();
    const rlHandler = createDataFestHandler({
      store,
      auth,
      authUserStore: authUsers,
      scriptAssets,
      fxRates: fxStub,
      encryptionKeys,
      nowMs: () => nowBucketMs,
    });
    for (let i = 0; i < 600; i++) {
      await store.consumeRateLimitBucket(`bot:${site.websiteId}:anon`, 600, 60_000, nowBucketMs);
    }
    const crawlerRateLimited = await rlHandler(
      new Request("https://datafest.test/api/crawler", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          trackingId: site.trackingId,
          userAgent: "Googlebot/2.1 (+http://www.google.com/bot.html)",
          path: "/docs-rl",
        }),
      }),
    );
    expect(crawlerRateLimited.status).toBe(429);
    expect(crawlerRateLimited.headers.get("retry-after")).toBeTruthy();

    for (const badWebhookUrl of [
      "http://127.0.0.1:8080/hook",
      "https://100.64.0.1/hook",
      "https://blocked.example/hook",
    ]) {
      const blockedAlertRes = await handler(
        new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/alerts`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            name: "Blocked Hook",
            trigger: "goal",
            goalNames: ["ssrf_test"],
            destinationType: "webhook",
            webhookUrl: badWebhookUrl,
            message: "blocked",
          }),
        }),
      );
      expect(blockedAlertRes.status).toBe(400);
    }

    const okAlertRes = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/alerts`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          name: "Allowed Goal Hook",
          trigger: "goal",
          goalNames: ["ssrf_safe_goal"],
          destinationType: "webhook",
          webhookUrl: "https://hooks.example.test/goal",
          webhookSecret: "wh_alert_sec",
          message: "Goal hit",
        }),
      }),
    );
    expect(okAlertRes.status).toBe(200);

    const goalAlertTrigger = await handler(
      new Request("https://datafest.test/api/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          websiteId: site.websiteId,
          events: [
            {
              eventId: "goal_wh_trigger_1",
              kind: "goal",
              name: "ssrf_safe_goal",
              visitorId: "88888888-8888-4888-8888-888888888888",
              hostname: site.domain,
              path: "/pricing",
            },
          ],
        }),
      }),
    );
    expect(goalAlertTrigger.status).toBe(200);
    expect(dispatchedWebhooks.some((w) => w.url === "https://hooks.example.test/goal")).toBe(true);

    const importJsonRes = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/imports`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          source: "json",
          payloadJson: JSON.stringify({
            currency: "USD",
            timeseries: [
              { timestamp: "2026-10-09T00:00:00.000Z", visitors: 15, pageviews: 30, revenue: 12 },
            ],
          }),
        }),
      }),
    );
    expect(importJsonRes.status).toBe(201);
    expect((await importJsonRes.json()).source).toBe("json");

    const invalidImportSourceRes = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/imports`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ source: "invalid_source" }),
      }),
    );
    expect(invalidImportSourceRes.status).toBe(400);

    const keyRing = parseEncryptionKeyRing(encryptionKeys);
    await expect(
      connectSourceIntegration({
        store,
        websiteId: site.websiteId,
        provider: "meta_ads",
        credentials: { accessToken: "tok", adAccountId: "123/../../hack" },
        keyRing,
      }),
    ).rejects.toThrow();
    await expect(
      connectSourceIntegration({
        store,
        websiteId: site.websiteId,
        provider: "github",
        credentials: { token: "tok", repo: "org/repo/../../users" },
        keyRing,
      }),
    ).rejects.toThrow();
    const okMeta = await connectSourceIntegration({
      store,
      websiteId: site.websiteId,
      provider: "meta_ads",
      credentials: { accessToken: "tok", adAccountId: "act_123456" },
      keyRing,
    });
    expect(okMeta.connected).toBe(true);
    await expect(
      syncSourceIntegration({
        store,
        website: site,
        provider: "meta_ads",
        keyRing,
        fetchFn: async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
      }),
    ).resolves.toMatchObject({ provider: "meta_ads" });

    const connectPaddle = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/integrations/paddle`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ apiKey: "pad_key_123" }),
      }),
    );
    expect(connectPaddle.status).toBe(201);

    const syncPaddle = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/integrations/paddle/sync`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({}),
      }),
    );
    expect(syncPaddle.status).toBe(200);
    expect((await syncPaddle.json()).syncedCount).toBe(3);

    const analyticsSite = await store.createWebsite({
      ownerUserId,
      domain: "rev-metric.example.test",
      timezone: "UTC",
      currency: "USD",
      revenueMetric: "gross",
      includeRenewalRevenue: false,
    });
    const payDay = Date.UTC(2026, 9, 10, 12, 0, 0);
    await store.ingestBatch({
      websiteId: analyticsSite.websiteId,
      events: [
        {
          eventKey: "pv_rm_1",
          kind: "pageview",
          occurredAt: payDay - 1000,
          receivedAt: payDay,
          visitorId: "66666666-6666-4666-8666-666666666666",
          sessionId: "sess_rm_1",
          path: "/",
          hostname: "rev-metric.example.test",
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "cap_rm_1",
          kind: "capture",
          occurredAt: payDay,
          receivedAt: payDay,
          visitorId: "66666666-6666-4666-8666-666666666666",
          path: "/",
          dimensionsJson: JSON.stringify({ country: "US" }),
          amountMinor: 5000,
          currency: "USD",
          siteAmountMinor: 5000,
          siteCurrency: "USD",
          isRenewal: false,
          conversionEligible: true,
          source: "payment_webhook",
        },
        {
          eventKey: "ref_rm_1",
          kind: "refund",
          occurredAt: payDay + 1000,
          receivedAt: payDay + 1000,
          visitorId: "66666666-6666-4666-8666-666666666666",
          path: "/",
          dimensionsJson: JSON.stringify({ country: "US" }),
          amountMinor: 1000,
          currency: "USD",
          siteAmountMinor: 1000,
          siteCurrency: "USD",
          isRenewal: false,
          source: "payment_webhook",
        },
      ],
    });
    const adminSite = await store.updateWebsite(analyticsSite.websiteId, { revenueMetric: "net" });
    expect(adminSite.revenueMetric).toBe("net");
    const adminSiteGross = await store.updateWebsite(analyticsSite.websiteId, { revenueMetric: "gross" });
    expect(adminSiteGross.revenueMetric).toBe("gross");

    const analyticsTok = "dfst_t_analytics_rm_001";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "account",
      websiteIds: [analyticsSite.websiteId],
      permissions: ["analytics:read", "settings:write", "websites:read"],
      name: "RM Token",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_rm...001",
      digest: await digestApiToken(analyticsTok),
    });

    const tsNetOk = await handler(
      new Request(
        `https://datafest.test/api/v1/analytics/timeseries?websiteId=${analyticsSite.websiteId}&interval=day&fields=revenue&startAt=2026-10-10&endAt=2026-10-10&revenueMetric=net`,
        { headers: { authorization: `Bearer ${analyticsTok}` } },
      ),
    );
    expect(tsNetOk.status).toBe(200);
    const tsNetJson = await tsNetOk.json();
    expect(tsNetJson.data[0]!.revenue).toBe(40);

    const adminUpdateRevAndCur = await handler(
      new Request(`https://datafest.test/api/v1/admin/websites/${analyticsSite.websiteId}`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${analyticsTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          currency: "EUR",
          name: "Renamed Site",
          expectedRevision: adminSiteGross.preferencesRevision,
        }),
      }),
    );
    expect(adminUpdateRevAndCur.status).toBe(200);
    const updatedAdminJson = await adminUpdateRevAndCur.json();
    expect(updatedAdminJson.data.currency).toBe("EUR");
    expect(updatedAdminJson.data.name).toBe("Renamed Site");

    await store.updateWebsite(analyticsSite.websiteId, { revenueMetric: "net" });
    const countryRes = await handler(
      new Request(
        `https://datafest.test/api/v1/analytics/countries?websiteId=${analyticsSite.websiteId}&startAt=2026-10-10&endAt=2026-10-10`,
        { headers: { authorization: `Bearer ${analyticsTok}` } },
      ),
    );
    expect(countryRes.status).toBe(200);
    const countryRows = (await countryRes.json()).data as Array<{ country: string; revenue: number }>;
    expect(countryRows[0]!.revenue).toBe(36.86);
  });

  test("Full absorbed BFF routes: daily, history, breakdowns pagination, mentions, goals/properties, funnels, visitors/journey (>100), alerts, notes", async () => {
    const owner = await authUsers.getAuthUserByEmail("owner1@example.test");
    const signed = await auth.signInWithPassword("owner1@example.test", "owner1-password");
    const cookie = extractCookie(signed!.setCookieHeader);
    const site = await store.createWebsite({
      ownerUserId: owner!.id,
      domain: "bff-parity.example.test",
      timezone: "UTC",
      currency: "USD",
      revenueMetric: "net",
      includeRenewalRevenue: false,
    });

    const now = Date.UTC(2026, 9, 15, 12, 0, 0);
    const targetVisitorId = "99999999-9999-4999-8999-999999999105";
    const batchEvents = [];
    for (let i = 0; i < 105; i++) {
      const vid =
        i === 0
          ? targetVisitorId
          : `88888888-8888-4888-8888-${String(i).padStart(12, "0")}`;
      const ts = i === 0 ? now - 10_000_000 : now - i * 1000;
      batchEvents.push({
        eventKey: `bff_ev_${i}`,
        kind: "pageview" as const,
        occurredAt: ts,
        receivedAt: ts,
        visitorId: vid,
        sessionId: `sess_${i}`,
        dimensionsJson: JSON.stringify({ country: i < 3 ? "US" : i < 5 ? "AU" : "CA" }),
        path: i === 0 ? "/pricing" : `/page-${i}`,
        hostname: "bff-parity.example.test",
        source: "browser" as const,
      });
    }
    batchEvents.push({
      eventKey: "bff_goal_1",
      kind: "goal" as const,
      name: "signup",
      occurredAt: now - 9_999_000,
      receivedAt: now - 9_999_000,
      visitorId: targetVisitorId,
      sessionId: "sess_0",
      dimensionsJson: JSON.stringify({ country: "US" }),
      path: "/pricing",
      metadataJson: JSON.stringify({ plan: "pro" }),
      hostname: "bff-parity.example.test",
      source: "browser" as const,
    });
    batchEvents.push({
      eventKey: "bff_cap_1",
      kind: "capture" as const,
      occurredAt: now - 9_998_000,
      receivedAt: now - 9_998_000,
      visitorId: targetVisitorId,
      dimensionsJson: JSON.stringify({ country: "US" }),
      amountMinor: 5000,
      currency: "USD",
      siteAmountMinor: 5000,
      siteCurrency: "USD",
      isRenewal: false,
      conversionEligible: true,
      hostname: "bff-parity.example.test",
      source: "payment_webhook" as const,
    });
    batchEvents.push({
      eventKey: "bff_ref_1",
      kind: "refund" as const,
      occurredAt: now - 9_997_000,
      receivedAt: now - 9_997_000,
      visitorId: targetVisitorId,
      dimensionsJson: JSON.stringify({ country: "US" }),
      amountMinor: 1000,
      currency: "USD",
      siteAmountMinor: 1000,
      siteCurrency: "USD",
      isRenewal: false,
      hostname: "bff-parity.example.test",
      source: "payment_webhook" as const,
    });
    batchEvents.push({
      eventKey: "bff_bot_1",
      kind: "crawler" as const,
      name: "googlebot",
      occurredAt: now - 5000,
      receivedAt: now - 5000,
      path: "/sitemap.xml",
      hostname: "bff-parity.example.test",
      metadataJson: JSON.stringify({
        crawler: "googlebot",
        category: "search_index",
        company: "Google",
        verification: "ip_verified",
        statusCode: "200",
        userAgent: "Googlebot/2.1",
      }),
      source: "server" as const,
    });
    await store.ingestBatch({ websiteId: site.websiteId, events: batchEvents });
    await store.upsertNoteIdempotent({
      websiteId: site.websiteId,
      authorUserId: owner!.id,
      source: "manual",
      timestamp: now - 10_000,
      text: "Launch day note",
      idempotencyKey: "note_launch_1",
    });
    const keyRing = parseEncryptionKeyRing(encryptionKeys);
    await connectSourceIntegration({
      store,
      websiteId: site.websiteId,
      provider: "x",
      credentials: { bearerToken: "x_bearer" },
      keyRing,
    });
    await syncSourceIntegration({
      store,
      website: site,
      provider: "x",
      keyRing,
      nowMs: now,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: "tweet_bff_1",
                text: "Loving BFF Parity analytics",
                created_at: new Date(now - 1000).toISOString(),
                author_id: "u1",
                public_metrics: { like_count: 3, reply_count: 1 },
              },
            ],
            includes: { users: [{ id: "u1", username: "bff_dev" }] },
          }),
          { status: 200 },
        ),
    });

    const handler = createDataFestHandler({
      store,
      auth,
      authUserStore: authUsers,
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
      nowMs: () => now,
    });

    const dailyRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/daily?start=2026-10-14&end=2026-10-16`,
        { headers: { cookie } },
      ),
    );
    expect(dailyRes.status).toBe(200);
    const dailyJson = await dailyRes.json();
    expect(dailyJson.totals.grossMinor).toBe(5000);
    expect(dailyJson.totals.refundsMinor).toBe(1000);
    expect(dailyJson.totals.netFlowMinor).toBe(4000);

    const histRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/history?startAt=2026-10-14&endAt=2026-10-16&interval=day`,
        { headers: { cookie } },
      ),
    );
    expect(histRes.status).toBe(200);
    const histJson = await histRes.json();
    expect(histJson.websiteId).toBe(site.websiteId);
    expect(histJson.totals.visitors).toBe(105);

    const bdPage = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/breakdowns?dimension=country&startAt=2026-10-14&endAt=2026-10-16&sort=visitors&limit=1&offset=0`,
        { headers: { cookie } },
      ),
    );
    expect(bdPage.status).toBe(200);
    const bdJson = await bdPage.json();
    expect(bdJson.rows).toHaveLength(1);
    expect(bdJson.rows[0].value).toBe("CA");
    expect(bdJson.total).toBe(3);
    expect(bdJson.hasMore).toBe(true);

    const bdSearch = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/breakdowns`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          dimension: "country",
          startAt: now - 86_400_000,
          endAtExclusive: now + 86_400_000,
          search: "us",
          limit: 5,
        }),
      }),
    );
    expect(bdSearch.status).toBe(200);
    const bdSearchJson = await bdSearch.json();
    expect(bdSearchJson.rows.map((r: { value: string }) => r.value)).toEqual(["US"]);
    expect(bdSearchJson.hasMore).toBe(false);

    const mentionsRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/mentions?platform=x&search=Parity`,
        { headers: { cookie } },
      ),
    );
    expect(mentionsRes.status).toBe(200);
    expect((await mentionsRes.json()).rows).toHaveLength(1);

    const gpRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/goals/properties?eventName=signup&propertyName=plan&startAt=2026-10-14&endAt=2026-10-16`,
        { headers: { cookie } },
      ),
    );
    expect(gpRes.status).toBe(200);
    expect((await gpRes.json()).rows[0]!.key).toBe("pro");

    await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/goals/definitions`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ eventName: "signup", color: "#3b82f6" }),
      }),
    );
    const delGoalDef = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/goals/definitions?eventName=signup`,
        { method: "DELETE", headers: { cookie } },
      ),
    );
    expect(delGoalDef.status).toBe(200);
    const afterDelSite = (await delGoalDef.json()).website as {
      goalDefinitionsJson: string;
      preferencesRevision: number;
    };
    expect(JSON.parse(afterDelSite.goalDefinitionsJson).signup).toBeUndefined();

    const putFunnel1 = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/funnels`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          expectedRevision: afterDelSite.preferencesRevision,
          funnels: [
            {
              funnelId: "fn_1",
              name: "Pricing to Signup",
              steps: [
                { id: "s1", name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
                { id: "s2", name: "Signup", kind: "goal", value: "signup" },
              ],
            },
            {
              funnelId: "fn_remove",
              name: "Temporary",
              steps: [
                { id: "t1", name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
                { id: "t2", name: "Pay", kind: "goal", value: "signup" },
              ],
            },
          ],
        }),
      }),
    );
    expect(putFunnel1.status).toBe(200);
    const revAfterPut1 = (await putFunnel1.json()).revision as number;

    const putFunnel2 = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/funnels`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          expectedRevision: revAfterPut1,
          funnels: [
            {
              id: "fn_1",
              name: "Pricing to Signup",
              steps: [
                { id: "s1", name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
                { id: "s2", name: "Signup", kind: "goal", value: "signup" },
              ],
            },
          ],
        }),
      }),
    );
    expect(putFunnel2.status).toBe(200);
    const funnelsList = await (
      await handler(
        new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/funnels`, {
          headers: { cookie },
        }),
      )
    ).json();
    expect(funnelsList.funnels).toHaveLength(1);
    expect(funnelsList.funnels[0].funnelId).toBe("fn_1");

    const funnelRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/funnels/fn_1/results`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            startAt: null,
            endAtExclusive: null,
            asOf: now - 5_000_000,
          }),
        },
      ),
    );
    expect(funnelRes.status).toBe(200);
    expect((await funnelRes.json()).steps[1]!.visitors).toBe(1);

    const vQuery = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/visitors/query`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ isCustomer: true, limit: 10, offset: 0 }),
      }),
    );
    expect(vQuery.status).toBe(200);
    expect((await vQuery.json()).rows[0]!.visitorId).toBe(targetVisitorId);

    const journeyRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/visitors/${targetVisitorId}/journey`,
        { headers: { cookie } },
      ),
    );
    expect(journeyRes.status).toBe(200);
    const journeyJson = await journeyRes.json();
    expect(journeyJson.visitor.visitorId).toBe(targetVisitorId);
    expect(journeyJson.visitor.revenueMinor).toBe(4000);

    const alertCreate = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/alerts`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          name: "High Traffic",
          trigger: "threshold",
          threshold: { metric: "visitors", operator: "gte", value: 100 },
          filters: { country: "US" },
          destinationType: "email",
          recipients: ["alerts@example.test"],
          message: "Spike!",
        }),
      }),
    );
    expect(alertCreate.status).toBe(200);
    const createdAlert = (await alertCreate.json()).alert;
    expect(JSON.parse(createdAlert.thresholdJson).value).toBe(100);
    expect(JSON.parse(createdAlert.filtersJson)[0]!.value).toBe("US");

    const alertStale = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/alerts/${createdAlert.alertId}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            name: "High Traffic Updated",
            trigger: "threshold",
            threshold: { metric: "visitors", operator: "gte", value: 200 },
            destinationType: "email",
            recipients: ["alerts@example.test"],
            message: "Spike!",
            expectedRevision: createdAlert.definitionRevision + 10,
          }),
        },
      ),
    );
    expect(alertStale.status).toBe(409);

    const alertOk = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/alerts/${createdAlert.alertId}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            name: "High Traffic Updated",
            trigger: "threshold",
            threshold: { metric: "visitors", operator: "gte", value: 200 },
            destinationType: "email",
            recipients: ["alerts@example.test"],
            message: "Spike!",
            expectedRevision: createdAlert.definitionRevision,
          }),
        },
      ),
    );
    expect(alertOk.status).toBe(200);
    expect((await alertOk.json()).alert.definitionRevision).toBe(createdAlert.definitionRevision + 1);

    const reportRes = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/report`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          startAt: now - 12_000_000,
          endAtExclusive: now + 1000,
          interval: "day",
          allTime: true,
        }),
      }),
    );
    expect(reportRes.status).toBe(200);
    const reportJson = await reportRes.json();
    expect(Object.keys(reportJson.report.breakdowns)).toContain("utm_campaign");

    const notesRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/notes?source=manual&limit=10&offset=0`,
        { headers: { cookie } },
      ),
    );
    expect(notesRes.status).toBe(200);
    expect((await notesRes.json()).notes[0]!.text).toBe("Launch day note");

    const botTrafficRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/bot-traffic?startAt=2026-10-14&endAt=2026-10-16&category=search_index&verification=ip_verified&pages=true&limit=10&offset=0`,
        { headers: { cookie } },
      ),
    );
    expect(botTrafficRes.status).toBe(200);
    const botTrafficJson = await botTrafficRes.json();
    expect(botTrafficJson.summary.requestCount).toBe(1);
    expect(botTrafficJson.pages[0]!.path).toBe("/sitemap.xml");
  });

  test("Multi-site RBAC (member vs owner), rescale mid-batch safety, management settings parity, crawler metadata, and visitor revenueMetric", async () => {
    const owner = await authUsers.getAuthUserByEmail("owner1@example.test");
    const ownerUserId = owner!.id;
    const site = await store.createWebsite({
      ownerUserId,
      domain: "rbac-parity.example.test",
      timezone: "UTC",
      currency: "EUR",
      revenueMetric: "net",
      includeRenewalRevenue: false,
    });

    const memberUser = await authUsers.upsertAuthUser({
      email: "rbac-member@example.test",
      name: "RBAC Member",
      passwordHash: await hashScryptPassword("member-password-123"),
    });
    await store.upsertWebsiteMember({
      websiteId: site.websiteId,
      userId: memberUser.id,
      email: memberUser.email,
      role: "member",
      status: "active",
      invitedByUserId: ownerUserId,
      joinedAt: Date.now(),
    });
    const memberSigned = await auth.signInWithPassword("rbac-member@example.test", "member-password-123");
    const memberCookie = extractCookie(memberSigned!.setCookieHeader);
    const ownerSigned = await auth.signInWithPassword("owner1@example.test", "owner1-password");
    const ownerCookie = extractCookie(ownerSigned!.setCookieHeader);

    const memberAccountToken = "dfst_t_rbac_member_001";
    await store.createApiToken({
      ownerUserId: memberUser.id,
      createdByUserId: memberUser.id,
      scope: "account",
      websiteIds: [site.websiteId],
      permissions: [
        "analytics:read",
        "websites:read",
        "settings:write",
        "api-keys:read",
        "alerts:write",
        "funnels:write",
        "goals:write",
        "notes:write",
      ],
      name: "Member Account Token",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_mem...001",
      digest: await digestApiToken(memberAccountToken),
    });

    const memberMgmtToken = "dfst_m_rbac_member_001";
    await store.createApiToken({
      ownerUserId: memberUser.id,
      createdByUserId: memberUser.id,
      scope: "management",
      websiteId: site.websiteId,
      websiteIds: [site.websiteId],
      permissions: ["websites:read", "settings:read", "settings:write", "funnels:write"],
      name: "Member Mgmt Token",
      keyPrefix: "dfst_m_",
      displayKey: "dfst_m_mem...001",
      digest: await digestApiToken(memberMgmtToken),
    });

    const ownerMgmtToken = "dfst_m_rbac_owner_001";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "management",
      websiteId: site.websiteId,
      websiteIds: [site.websiteId],
      permissions: ["websites:read", "settings:read", "settings:write", "funnels:write"],
      name: "Owner Mgmt Token",
      keyPrefix: "dfst_m_",
      displayKey: "dfst_m_own...001",
      digest: await digestApiToken(ownerMgmtToken),
    });

    const handler = createDataFestHandler({
      store,
      auth,
      authUserStore: authUsers,
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
    });

    expect(
      (
        await handler(
          new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}`, {
            method: "PATCH",
            headers: { "content-type": "application/json", cookie: memberCookie },
            body: JSON.stringify({ isAttackModeEnabled: true }),
          }),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await handler(
          new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/alerts`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: memberCookie },
            body: JSON.stringify({
              name: "Member Alert",
              trigger: "capture",
              destinationType: "email",
              recipients: ["a@example.test"],
              message: "nope",
            }),
          }),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await handler(
          new Request(`https://datafest.test/api/v1/admin/websites/${site.websiteId}`, {
            method: "PUT",
            headers: {
              authorization: `Bearer ${memberAccountToken}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ domain: "hijacked.example.test" }),
          }),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await handler(
          new Request(`https://datafest.test/api/v1/admin/websites/${site.websiteId}/apikeys`, {
            headers: { authorization: `Bearer ${memberAccountToken}` },
          }),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await handler(
          new Request(`https://datafest.test/api/v1/admin/websites/${site.websiteId}/alerts`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${memberAccountToken}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              name: "Member Admin Alert",
              trigger: "capture",
              destinationType: "email",
              recipients: ["a@example.test"],
              message: "nope",
            }),
          }),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await handler(
          new Request(`https://datafest.test/api/v1/management/websites/${site.websiteId}/settings`, {
            method: "PUT",
            headers: {
              authorization: `Bearer ${memberMgmtToken}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ isAttackModeEnabled: true }),
          }),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await handler(
          new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/funnels`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: memberCookie },
            body: JSON.stringify({
              name: "Member Funnel",
              steps: [
                { id: "s1", name: "Home", kind: "pageview", value: "/", urlMatchType: "exact" },
                { id: "s2", name: "Signup", kind: "goal", value: "signup" },
              ],
            }),
          }),
        )
      ).status,
    ).toBe(201);

    expect(
      (
        await handler(
          new Request(
            `https://datafest.test/api/dashboard/websites/${site.websiteId}/goals/definitions`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json", cookie: memberCookie },
              body: JSON.stringify({ eventName: "signup", color: "#0ea5e9" }),
            },
          ),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await handler(
          new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/notes`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: memberCookie },
            body: JSON.stringify({ text: "Member note allowed" }),
          }),
        )
      ).status,
    ).toBe(201);

    const badRevMetric = await handler(
      new Request(`https://datafest.test/api/v1/management/websites/${site.websiteId}/settings`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${ownerMgmtToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ revenueMetric: "bogus" }),
      }),
    );
    expect(badRevMetric.status).toBe(400);

    const revBeforeEmpty = (await store.getWebsiteById(site.websiteId))!.preferencesRevision;
    const sameCurLower = await handler(
      new Request(`https://datafest.test/api/v1/management/websites/${site.websiteId}/settings`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${ownerMgmtToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ currency: "eur", expectedRevision: revBeforeEmpty }),
      }),
    );
    expect(sameCurLower.status).toBe(200);
    expect((await sameCurLower.json()).data.preferencesRevision).toBe(revBeforeEmpty);

    const crawlRes = await handler(
      new Request("https://datafest.test/api/crawler", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          trackingId: site.trackingId,
          userAgent: "GPTBot/1.2 (+https://openai.com/gptbot)",
          path: "/llms.txt",
        }),
      }),
    );
    expect(crawlRes.status).toBe(200);
    const botRows = await dialect.queryAll<{ metadata_json: string }>(
      "SELECT metadata_json FROM events WHERE website_id = ? AND kind = 'crawler'",
      [site.websiteId],
    );
    const botMeta = JSON.parse(String(botRows[0]!.metadata_json));
    expect(botMeta.crawler).toBe("GPTBot");
    expect(botMeta.crawlerId).toBe("GPTBot");
    expect(botMeta.agent).toBe("GPTBot");

    const vId = "77777777-7777-4777-8777-777777777771";
    const now = Date.UTC(2026, 9, 20, 12, 0, 0);
    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "rm_vis_pv",
          kind: "pageview",
          occurredAt: now - 2000,
          receivedAt: now - 2000,
          visitorId: vId,
          sessionId: "sess_rm_vis",
          path: "/",
          hostname: site.domain,
          source: "browser",
        },
        {
          eventKey: "rm_vis_cap",
          kind: "capture",
          occurredAt: now - 1000,
          receivedAt: now - 1000,
          visitorId: vId,
          amountMinor: 5000,
          currency: "EUR",
          siteAmountMinor: 5000,
          siteCurrency: "EUR",
          isRenewal: false,
          conversionEligible: true,
          source: "payment_webhook",
        },
        {
          eventKey: "rm_vis_ref",
          kind: "refund",
          occurredAt: now,
          receivedAt: now,
          visitorId: vId,
          amountMinor: 1200,
          currency: "EUR",
          siteAmountMinor: 1200,
          siteCurrency: "EUR",
          isRenewal: false,
          source: "payment_webhook",
        },
      ],
    });

    const netVisitorsRes = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/visitors`, {
        headers: { cookie: ownerCookie },
      }),
    );
    expect(netVisitorsRes.status).toBe(200);
    expect((await netVisitorsRes.json()).rows[0]!.revenueMinor).toBe(3800);

    await store.updateWebsite(site.websiteId, { revenueMetric: "gross" });
    const seenVisitorQueries: Array<{ revenueMetric?: "gross" | "net" }> = [];
    const spyStore = Object.assign(Object.create(Object.getPrototypeOf(store)), store, {
      async queryVisitors(q: Parameters<typeof store.queryVisitors>[0]) {
        seenVisitorQueries.push({ revenueMetric: q.revenueMetric });
        return store.queryVisitors(q);
      },
    }) as SqlAnalyticsStore;
    const spyHandler = createDataFestHandler({
      store: spyStore,
      auth,
      authUserStore: authUsers,
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
    });
    const grossVisitorsRes = await spyHandler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/visitors`, {
        headers: { cookie: ownerCookie },
      }),
    );
    expect(grossVisitorsRes.status).toBe(200);
    await spyHandler(
      new Request(`https://datafest.test/api/dashboard/websites/${site.websiteId}/visitors/query`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ limit: 10, offset: 0 }),
      }),
    );
    await spyHandler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site.websiteId}/visitors/${vId}/journey`,
        { headers: { cookie: ownerCookie } },
      ),
    );
    const ownerAccountTok = "dfst_t_rbac_owner_vis_001";
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "account",
      websiteIds: [site.websiteId],
      permissions: ["analytics:read", "visitors:read", "visitors:details"],
      name: "Owner Vis Token",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_vis...001",
      digest: await digestApiToken(ownerAccountTok),
    });
    await spyHandler(
      new Request(`https://datafest.test/api/v1/visitors?websiteId=${site.websiteId}`, {
        headers: { authorization: `Bearer ${ownerAccountTok}` },
      }),
    );
    await spyHandler(
      new Request(`https://datafest.test/api/v1/visitors/${vId}?websiteId=${site.websiteId}`, {
        headers: { authorization: `Bearer ${ownerAccountTok}` },
      }),
    );
    expect(seenVisitorQueries).toHaveLength(5);
    expect(seenVisitorQueries.every((q) => q.revenueMetric === "gross")).toBe(true);

    const atomicSite = await store.createWebsite({
      ownerUserId,
      domain: "mid-batch-fail.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    const rollupsToInsert = Array.from({ length: 120 }, (_, i) => ({
      kind: "archive_period" as const,
      dateKey: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      startAt: Date.UTC(2026, 0, (i % 28) + 1),
      endAtExclusive: Date.UTC(2026, 0, (i % 28) + 2),
      timezone: "UTC",
      siteCurrency: "USD",
      archiveCurrency: "EUR",
      archiveMetricsJson: JSON.stringify({
        visitors: 1,
        newVisitors: 1,
        returningVisitors: 0,
        sessions: 1,
        pageviews: 1,
        bounces: 0,
        durationMsSum: 1000,
        payments: 1,
        renewalPayments: 0,
        grossMinor: 1000,
        refundsMinor: 0,
        renewalMinor: 0,
        renewalRefundsMinor: 0,
        adSpendMinor: 0,
        clicks: 0,
        impressions: 0,
        crawlerCount: 0,
        events: 3,
      }),
      dimensionKey: "all",
      dimensionValue: `d${i}`,
      shardIndex: 0,
      chunkIndex: i,
      metricsJson: JSON.stringify({ visitors: 1, grossMinor: 1000, events: 3 }),
      updatedAt: Date.now(),
    }));
    await store.upsertDailyRollups(atomicSite.websiteId, rollupsToInsert.slice(0, 100));
    await store.upsertDailyRollups(atomicSite.websiteId, rollupsToInsert.slice(100));

    let upsertBatchNum = 0;
    const failingBatchStore = Object.assign(Object.create(Object.getPrototypeOf(store)), store, {
      async upsertDailyRollups(wid: string, rows: Parameters<typeof store.upsertDailyRollups>[1]) {
        upsertBatchNum += 1;
        if (upsertBatchNum === 2) {
          throw new Error("Simulated mid-batch write error");
        }
        return store.upsertDailyRollups(wid, rows);
      },
    }) as SqlAnalyticsStore;

    await expect(
      rescaleWebsiteCurrency(failingBatchStore, {
        websiteId: atomicSite.websiteId,
        nextCurrency: "GBP",
        fxProvider: new StubFxRateProvider(),
      }),
    ).rejects.toThrow("Simulated mid-batch write error");
    const afterMidFail = await store.getWebsiteById(atomicSite.websiteId);
    expect(afterMidFail!.currency).toBe("USD");

    const raceSite = await store.createWebsite({
      ownerUserId,
      domain: "race-rescale.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    await store.upsertDailyRollups(raceSite.websiteId, [
      {
        kind: "archive_period",
        dateKey: "2026-02-01",
        startAt: Date.UTC(2026, 1, 1),
        endAtExclusive: Date.UTC(2026, 1, 2),
        timezone: "UTC",
        siteCurrency: "USD",
        archiveCurrency: "EUR",
        archiveMetricsJson: JSON.stringify({ visitors: 5, grossMinor: 1000 }),
        dimensionKey: "all",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({ visitors: 5, grossMinor: 1000 }),
        updatedAt: Date.now(),
      },
    ]);
    const revBeforeRace = raceSite.preferencesRevision;
    let racedOnce = false;
    const racingFx: FxRateProvider = {
      async getRate(input) {
        if (!racedOnce) {
          racedOnce = true;
          await store.updateWebsite(raceSite.websiteId, { name: "Concurrent Update" }, revBeforeRace);
        }
        return new StubFxRateProvider().getRate(input);
      },
    };
    await expect(
      rescaleWebsiteCurrency(store, {
        websiteId: raceSite.websiteId,
        nextCurrency: "GBP",
        expectedRevision: revBeforeRace,
        fxProvider: racingFx,
      }),
    ).rejects.toMatchObject({ status: 409, code: "revision_conflict" });
    const afterRacePage = await store.scanDailyRollupsPage(raceSite.websiteId, undefined, null, 10);
    expect(afterRacePage.rows[0]?.siteCurrency).toBe("USD");

    const cookielessSite = await store.createWebsite({
      ownerUserId: "fx_race_owner",
      domain: "salt.example.test",
      timezone: "UTC",
      currency: "USD",
      isCookieless: true,
    });
    const handlerSaltA = createDataFestHandler({
      store,
      auth,
      scriptAssets,
      cookielessSalt: "salt_alpha",
      trustedProxies: "cloudflare",
      trustProxyHeaders: true,
    });
    const handlerSaltB = createDataFestHandler({
      store,
      auth,
      scriptAssets,
      cookielessSalt: "salt_beta",
      trustedProxies: "cloudflare",
      trustProxyHeaders: true,
    });
    await handlerSaltA(
      new Request("https://datafest.test/api/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "198.51.100.10",
          "user-agent": "SaltAgent/1.0",
        },
        body: JSON.stringify({ trackingId: cookielessSite.trackingId, path: "/salt-a" }),
      }),
      { remoteAddress: null, trustedPlatformIngress: "cloudflare" },
    );
    await handlerSaltB(
      new Request("https://datafest.test/api/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "198.51.100.10",
          "user-agent": "SaltAgent/1.0",
        },
        body: JSON.stringify({ trackingId: cookielessSite.trackingId, path: "/salt-b" }),
      }),
      { remoteAddress: null, trustedPlatformIngress: "cloudflare" },
    );
    const saltedVisitors = await store.queryVisitors({
      websiteId: cookielessSite.websiteId,
      timezone: "UTC",
      currency: "USD",
      revenueMetric: "net",
      limit: 10,
      offset: 0,
    });
    expect(saltedVisitors.rows).toHaveLength(2);
    expect(new Set(saltedVisitors.rows.map((r) => r.visitorId)).size).toBe(2);
  });

  test("Delegated site owner token isolation (PATCH without websiteId, GET/POST/PATCH/DELETE scoping) and public visitor traits scrubbing", async () => {
    const primaryOwner = await authUsers.upsertAuthUser({
      email: "primary-deleg-owner@example.test",
      name: "Primary Owner",
      passwordHash: await hashScryptPassword("primary-password-1"),
    });
    const delegatedOwner = await authUsers.upsertAuthUser({
      email: "delegated-owner@example.test",
      name: "Delegated Owner",
      passwordHash: await hashScryptPassword("delegated-password-1"),
    });
    const delegSignIn = await auth.signInWithPassword(
      "delegated-owner@example.test",
      "delegated-password-1",
    );
    const delegCookie = extractCookie(delegSignIn!.setCookieHeader);

    const site1 = await store.createWebsite({
      ownerUserId: primaryOwner.id,
      domain: "deleg-site1.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    const site2 = await store.createWebsite({
      ownerUserId: primaryOwner.id,
      domain: "deleg-site2.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    await store.upsertWebsiteMember({
      websiteId: site1.websiteId,
      userId: delegatedOwner.id,
      email: delegatedOwner.email,
      role: "owner",
      status: "active",
      invitedByUserId: primaryOwner.id,
      joinedAt: Date.now(),
    });

    const primaryAllSitesTok = await store.createApiToken({
      ownerUserId: primaryOwner.id,
      createdByUserId: primaryOwner.id,
      scope: "account",
      websiteIds: [],
      permissions: ["analytics:read"],
      name: "Primary All Sites",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_pri...all",
      digest: await digestApiToken("dfst_t_pri_all_secret_001"),
    });
    const primaryCrossSiteTok = await store.createApiToken({
      ownerUserId: primaryOwner.id,
      createdByUserId: primaryOwner.id,
      scope: "account",
      websiteIds: [site1.websiteId, site2.websiteId],
      permissions: ["analytics:read"],
      name: "Primary Cross Site",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_pri...crs",
      digest: await digestApiToken("dfst_t_pri_crs_secret_001"),
    });
    const primarySite1AcctTok = await store.createApiToken({
      ownerUserId: primaryOwner.id,
      createdByUserId: primaryOwner.id,
      scope: "account",
      websiteIds: [site1.websiteId],
      permissions: ["analytics:read"],
      name: "Primary Site1 Acct",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_pri...s1a",
      digest: await digestApiToken("dfst_t_pri_s1a_secret_001"),
    });
    const primarySite2AcctTok = await store.createApiToken({
      ownerUserId: primaryOwner.id,
      createdByUserId: primaryOwner.id,
      scope: "account",
      websiteIds: [site2.websiteId],
      permissions: ["analytics:read"],
      name: "Primary Site2 Acct",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_pri...s2a",
      digest: await digestApiToken("dfst_t_pri_s2a_secret_001"),
    });
    const primarySite2Key = await store.createApiToken({
      ownerUserId: primaryOwner.id,
      createdByUserId: primaryOwner.id,
      scope: "website",
      websiteId: site2.websiteId,
      websiteIds: [site2.websiteId],
      permissions: ["analytics:read"],
      name: "Primary Site2 Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_pri...s2k",
      digest: await digestApiToken("dfst_k_pri_s2k_secret_001"),
    });
    const primarySite1Key = await store.createApiToken({
      ownerUserId: primaryOwner.id,
      createdByUserId: primaryOwner.id,
      scope: "website",
      websiteId: site1.websiteId,
      websiteIds: [site1.websiteId],
      permissions: ["analytics:read"],
      name: "Primary Site1 Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_pri...s1k",
      digest: await digestApiToken("dfst_k_pri_s1k_secret_001"),
    });

    const handler = createDataFestHandler({
      store,
      auth,
      authUserStore: authUsers,
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
    });

    for (const forbiddenId of [
      primaryAllSitesTok.id,
      primaryCrossSiteTok.id,
      primarySite1AcctTok.id,
      primarySite2AcctTok.id,
      primarySite2Key.id,
    ]) {
      const patchNoSite = await handler(
        new Request(`https://datafest.test/api/dashboard/tokens/${forbiddenId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie: delegCookie },
          body: JSON.stringify({ permissions: ["analytics:read", "visitors:read"] }),
        }),
      );
      expect([403, 404]).toContain(patchNoSite.status);
    }

    const patchSite1Key = await handler(
      new Request(`https://datafest.test/api/dashboard/tokens/${primarySite1Key.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: delegCookie },
        body: JSON.stringify({ permissions: ["analytics:read", "visitors:read"] }),
      }),
    );
    expect(patchSite1Key.status).toBe(200);

    const createEmptySiteList = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: delegCookie },
        body: JSON.stringify({
          scope: "account",
          name: "Deleg All Sites Esc",
          permissions: ["analytics:read"],
          websiteIds: [],
        }),
      }),
    );
    expect(createEmptySiteList.status).toBe(403);

    const createCrossSite = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: delegCookie },
        body: JSON.stringify({
          scope: "account",
          name: "Deleg Cross Esc",
          permissions: ["analytics:read"],
          websiteIds: [site1.websiteId, site2.websiteId],
        }),
      }),
    );
    expect(createCrossSite.status).toBe(403);

    const createDelegAcct = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: delegCookie },
        body: JSON.stringify({
          scope: "account",
          name: "Deleg Scoped",
          permissions: ["analytics:read"],
        }),
      }),
    );
    expect(createDelegAcct.status).toBe(201);
    const delegAcctJson = await createDelegAcct.json();
    expect(delegAcctJson.token.ownerUserId).toBe(delegatedOwner.id);
    expect(JSON.parse(delegAcctJson.token.websiteIdsJson)).toEqual([site1.websiteId]);

    const delegSite1Res = await handler(
      new Request(`https://datafest.test/api/v1/analytics/overview?websiteId=${site1.websiteId}`, {
        headers: { authorization: `Bearer ${delegAcctJson.plaintext}` },
      }),
    );
    expect(delegSite1Res.status).toBe(200);
    const delegSite2Res = await handler(
      new Request(`https://datafest.test/api/v1/analytics/overview?websiteId=${site2.websiteId}`, {
        headers: { authorization: `Bearer ${delegAcctJson.plaintext}` },
      }),
    );
    expect(delegSite2Res.status).toBe(403);

    const delegListRes = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens`, {
        headers: { cookie: delegCookie },
      }),
    );
    expect(delegListRes.status).toBe(200);
    const delegBundle = await delegListRes.json();
    const acctIds = (delegBundle.accountTokens as Array<{ id: string }>).map((t) => t.id);
    expect(new Set(acctIds).size).toBe(acctIds.length);
    expect(acctIds).toContain(delegAcctJson.token.id);
    expect(acctIds).toContain(primarySite1AcctTok.id);
    expect(acctIds).not.toContain(primaryAllSitesTok.id);
    expect(acctIds).not.toContain(primaryCrossSiteTok.id);
    expect(acctIds).not.toContain(primarySite2AcctTok.id);

    const delegMutatePrimaryAcct = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site1.websiteId}/tokens/${primarySite1AcctTok.id}`,
        {
          method: "DELETE",
          headers: { cookie: delegCookie },
        },
      ),
    );
    expect(delegMutatePrimaryAcct.status).toBe(403);

    const visId = crypto.randomUUID();
    await store.linkVisitorToExternalUser({
      websiteId: site1.websiteId,
      visitorId: visId,
      externalUserId: "ext_scrub_1",
      profileId: "prof_scrub_1",
      traitName: "Ada",
      traitEmail: "ada@example.test",
      traitImage: "https://example.test/ada.png",
      traitsJson: JSON.stringify({
        externalUserId: "ext_leak",
        profileId: "prof_leak",
        email: "leak@example.test",
        name: "Leak",
        image: "https://leak.test/a.png",
        plan: "pro",
      }),
      nowMs: Date.now(),
    });
    const publicDetailToken = "dfst_t_public_visitor_scrub_001";
    await store.createApiToken({
      ownerUserId: primaryOwner.id,
      createdByUserId: primaryOwner.id,
      scope: "account",
      websiteIds: [site1.websiteId],
      permissions: ["analytics:read", "visitors:read", "visitors:details"],
      name: "Visitor Reader",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_vis...001",
      digest: await digestApiToken(publicDetailToken),
    });
    const visitorDetailRes = await handler(
      new Request(`https://datafest.test/api/v1/visitors/${visId}?websiteId=${site1.websiteId}`, {
        headers: { authorization: `Bearer ${publicDetailToken}` },
      }),
    );
    expect(visitorDetailRes.status).toBe(200);
    const visitorDetailJson = await visitorDetailRes.json();
    expect(visitorDetailJson.data.profile.traits).toEqual({ plan: "pro" });

    const viewerPass = await hashScryptPassword("viewer-secret-01");
    const viewerUser = await authUsers.upsertAuthUser({
      email: "viewer-r7@example.test",
      name: "Viewer R7",
      passwordHash: viewerPass,
    });
    await store.upsertWebsiteMember({
      websiteId: site1.websiteId,
      userId: viewerUser.id,
      email: viewerUser.email,
      role: "viewer",
      status: "active",
      invitedByUserId: primaryOwner.id,
      joinedAt: Date.now(),
    });
    const viewerSignIn = await auth.signInWithPassword("viewer-r7@example.test", "viewer-secret-01");
    const viewerCookie = extractCookie(viewerSignIn!.setCookieHeader);

    const bffVisitorAsViewer = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site1.websiteId}/visitors/${visId}`,
        { headers: { cookie: viewerCookie } },
      ),
    );
    expect(bffVisitorAsViewer.status).toBe(200);
    const bffVisitorJson = await bffVisitorAsViewer.json();
    expect(bffVisitorJson.visitor.traitEmail).toBeNull();
    expect(bffVisitorJson.visitor.traits).toEqual({ plan: "pro" });
    expect(bffVisitorJson.visitor.traitsJson).toBeUndefined();

    const badExcl = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${site1.websiteId}`, {
        method: "PATCH",
        headers: { cookie: delegCookie, "content-type": "application/json" },
        body: JSON.stringify({ exclusions: { ips: ["not-an-ip-address"] } }),
      }),
    );
    expect(badExcl.status).toBe(400);

    const botCreate = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site1.websiteId}/bot-traffic/token`,
        { method: "POST", headers: { cookie: delegCookie } },
      ),
    );
    expect(botCreate.status).toBe(200);
    const botCreateJson = await botCreate.json();
    expect(botCreateJson.status.configured).toBe(true);
    expect(typeof botCreateJson.status.displayToken).toBe("string");
    expect(typeof botCreateJson.status.createdAt).toBe("number");
    expect(typeof botCreateJson.status.revision).toBe("number");
    expect(typeof botCreateJson.plaintext).toBe("string");

    const botRotate = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${site1.websiteId}/bot-traffic/token`,
        { method: "PUT", headers: { cookie: delegCookie } },
      ),
    );
    expect(botRotate.status).toBe(200);
    const botRotateJson = await botRotate.json();
    expect(botRotateJson.status.configured).toBe(true);
    expect(botRotateJson.status.revision).toBe(botCreateJson.status.revision + 1);
  });
});
