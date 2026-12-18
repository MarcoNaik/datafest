import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DemoUserBridge } from "../demoBridge";
import { StandaloneAuthAdapter, hashScryptPassword, verifyScryptPassword } from "../auth";
import { createSqliteStore } from "../sqlite";
import type { SqlDialect } from "../dialect";
import type { SqlAnalyticsStore, SqlAuthUserStore } from "../store";

describe("StandaloneAuthAdapter & DemoUserBridge", () => {
  let dialect!: SqlDialect;
  let store!: SqlAnalyticsStore;
  let authUsers!: SqlAuthUserStore;
  let auth!: StandaloneAuthAdapter;

  beforeAll(async () => {
    const opened = await createSqliteStore({ filename: ":memory:", includeAuthUsers: true });
    dialect = opened.dialect;
    store = opened.store;
    authUsers = opened.authUsers;
    auth = new StandaloneAuthAdapter({
      store,
      userStore: authUsers,
      sessionSecret: "test-session-secret-0123456789abcdef",
      cookieSecure: true,
    });
  });

  afterAll(async () => {
    await dialect.close();
  });

  test("hashes passwords with scrypt$salt$hash, signs HttpOnly HMAC cookies, and enforces RBAC", async () => {
    const hash = await hashScryptPassword("correct-horse-battery-staple");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(hash.split("$")).toHaveLength(3);
    expect(await verifyScryptPassword("correct-horse-battery-staple", hash)).toBe(true);
    expect(await verifyScryptPassword("wrong-pass", hash)).toBe(false);

    const signup = await auth.signUpInitialOwner({
      email: "Admin@Example.test",
      password: "super-secret-password",
      name: "Admin User",
    });
    expect(signup.operator.email).toBe("admin@example.test");
    expect(signup.setCookieHeader).toContain("HttpOnly");
    expect(signup.setCookieHeader).toContain("SameSite=Lax");
    expect(signup.setCookieHeader).toContain("Secure");

    await expect(
      auth.signUpInitialOwner({
        email: "admin@example.test",
        password: "other-password",
      }),
    ).rejects.toThrow();

    expect(await auth.signInWithPassword("admin@example.test", "wrong")).toBeNull();
    const signin = await auth.signInWithPassword("admin@example.test", "super-secret-password");
    expect(signin).not.toBeNull();

    const cookiePair = signin!.setCookieHeader.split(";", 1)[0];
    const req = new Request("https://app.example.test/api/dashboard/bootstrap", {
      headers: { cookie: cookiePair },
    });
    const resolved = await auth.resolveOperator(req);
    expect(resolved?.userId).toBe(signup.operator.userId);

    const tamperedReq = new Request("https://app.example.test/api/dashboard/bootstrap", {
      headers: { cookie: `${cookiePair.slice(0, -4)}ffff` },
    });
    expect(await auth.resolveOperator(tamperedReq)).toBeNull();

    const updatedProfile = await auth.updateOperatorProfile(signup.operator.userId, {
      name: "Updated Admin",
      imageUrl: "https://cdn.example.test/avatar.png",
    });
    expect(updatedProfile?.name).toBe("Updated Admin");
    expect((await auth.getOperatorsByIds([signup.operator.userId]))[signup.operator.userId]?.name).toBe(
      "Updated Admin",
    );

    const site = await store.createWebsite({
      ownerUserId: signup.operator.userId,
      domain: "auth.example.test",
    });
    expect(await auth.authorizeSiteAccess(signup.operator, site.websiteId, "owner")).toEqual({
      allowed: true,
      role: "owner",
    });

    const viewerHash = await hashScryptPassword("viewer-pass");
    const viewerUser = await authUsers.upsertAuthUser({
      email: "viewer@example.test",
      name: "Viewer User",
      passwordHash: viewerHash,
    });
    await store.upsertWebsiteMember({
      websiteId: site.websiteId,
      userId: viewerUser.id,
      email: viewerUser.email,
      role: "viewer",
      status: "active",
      invitedByUserId: signup.operator.userId,
      joinedAt: Date.now(),
    });
    const viewerOp = (await auth.getOperatorById(viewerUser.id))!;
    expect(await auth.authorizeSiteAccess(viewerOp, site.websiteId, "viewer")).toEqual({
      allowed: true,
      role: "viewer",
    });
    expect(await auth.authorizeSiteAccess(viewerOp, site.websiteId, "member")).toEqual({
      allowed: false,
      role: "viewer",
    });

    const signout = await auth.signOut(req);
    expect(signout.setCookieHeader).toContain("Max-Age=0");
    expect(await auth.resolveOperator(req)).toBeNull();
  });

  test("DemoUserBridge enforces ctx.websiteId isolation, lastSeenAt sorting, getPerson360, and viewer email redaction", async () => {
    const siteA = await store.createWebsite({
      ownerUserId: "u_bridge",
      domain: "bridge-a.example.test",
      currency: "USD",
    });
    const siteB = await store.createWebsite({
      ownerUserId: "u_bridge",
      domain: "bridge-b.example.test",
      currency: "USD",
    });

    const t0 = Date.UTC(2026, 8, 1, 10, 0, 0);
    await store.ingestBatch({
      websiteId: siteA.websiteId,
      events: [
        {
          eventKey: "ba_pv_1",
          kind: "pageview",
          occurredAt: t0,
          receivedAt: t0,
          visitorId: "vis_a1",
          sessionId: "sess_a1",
          path: "/start",
          channel: "Direct",
          dimensionsJson: JSON.stringify({ browser: "Chrome", country: "US" }),
          source: "browser",
        },
        {
          eventKey: "ba_pv_2",
          kind: "pageview",
          occurredAt: t0 + 5000,
          receivedAt: t0 + 5000,
          visitorId: "vis_a2",
          sessionId: "sess_a2",
          path: "/pricing",
          channel: "Organic search",
          dimensionsJson: JSON.stringify({ browser: "Firefox", country: "CA" }),
          source: "browser",
        },
      ],
    });

    await store.linkVisitorToExternalUser({
      websiteId: siteA.websiteId,
      visitorId: "vis_a1",
      externalUserId: "acct_alpha",
      profileId: "prof_alpha",
      traitName: "Alpha Account",
      traitEmail: "alpha@demo.example.test",
      nowMs: t0 + 1000,
    });
    await store.linkVisitorToExternalUser({
      websiteId: siteA.websiteId,
      visitorId: "vis_a2",
      externalUserId: "acct_beta",
      profileId: "prof_beta",
      traitName: "Beta Account",
      traitEmail: "beta@demo.example.test",
      nowMs: t0 + 6000,
    });

    await store.ingestBatch({
      websiteId: siteB.websiteId,
      events: [
        {
          eventKey: "bb_pv_1",
          kind: "pageview",
          occurredAt: t0 + 2000,
          receivedAt: t0 + 2000,
          visitorId: "vis_b1",
          sessionId: "sess_b1",
          path: "/",
          source: "browser",
        },
      ],
    });
    await store.linkVisitorToExternalUser({
      websiteId: siteB.websiteId,
      visitorId: "vis_b1",
      externalUserId: "acct_site_b",
      profileId: "prof_b",
      traitEmail: "b@demo.example.test",
      nowMs: t0 + 2100,
    });

    const bridge = new DemoUserBridge();
    const ctx = {
      websiteId: siteA.websiteId,
      timezone: "UTC",
      currency: "USD",
      store,
    };

    const listedDesc = await bridge.listAccounts(ctx, {
      websiteId: siteA.websiteId,
      sortBy: "lastSeen",
      sortDir: "desc",
      limit: 10,
      offset: 0,
    });
    expect(listedDesc.total).toBe(2);
    expect(listedDesc.rows.map((r) => r.accountId)).toEqual(["acct_beta", "acct_alpha"]);

    const byAcct = await bridge.getPerson360(ctx, {
      websiteId: siteA.websiteId,
      accountId: "acct_alpha",
    });
    expect(byAcct?.account.accountId).toBe("acct_alpha");
    expect(byAcct?.browsers).toEqual(["Chrome"]);

    const byEmail = await bridge.getPerson360(ctx, {
      websiteId: siteA.websiteId,
      email: "BETA@DEMO.EXAMPLE.TEST",
    });
    expect(byEmail?.account.accountId).toBe("acct_beta");

    const byVisitor = await bridge.getPerson360(ctx, {
      websiteId: siteA.websiteId,
      visitorId: "vis_a1",
    });
    expect(byVisitor?.account.accountId).toBe("acct_alpha");

    expect(
      await bridge.getPerson360(ctx, { websiteId: siteA.websiteId, visitorId: "vis_b1" }),
    ).toBeNull();

    await expect(
      bridge.lookupByVisitorIds(ctx, {
        websiteId: siteB.websiteId,
        visitorIds: ["vis_b1"],
      }),
    ).rejects.toThrow();

    const memberLookup = await bridge.lookupByVisitorIds(
      { ...ctx, operatorRole: "member" },
      { websiteId: siteA.websiteId, visitorIds: ["vis_a1", "vis_b1"] },
    );
    expect(memberLookup["vis_a1"]?.email).toBe("alpha@demo.example.test");
    expect(memberLookup["vis_b1"]).toBeUndefined();

    const viewerLookup = await bridge.lookupByVisitorIds(
      { ...ctx, operatorRole: "viewer" },
      { websiteId: siteA.websiteId, visitorIds: ["vis_a1", "vis_b1"] },
    );
    expect(viewerLookup["vis_a1"]).toBeDefined();
    expect(viewerLookup["vis_a1"]?.email).toBeUndefined();
    expect("email" in (viewerLookup["vis_a1"] ?? {})).toBe(false);

    const syntheticSite = await store.createWebsite({
      ownerUserId: "u_bridge_synth",
      domain: "bridge-synth.example.test",
      currency: "USD",
    });
    const synthCtx = {
      websiteId: syntheticSite.websiteId,
      timezone: "UTC",
      currency: "USD",
      store,
    };
    const nowOverview = await bridge.getOverview(synthCtx, {
      websiteId: syntheticSite.websiteId,
      startAt: Date.now() - 35 * 86_400_000,
      endAtExclusive: Date.now() + 86_400_000,
      timezone: "UTC",
    });
    expect(nowOverview.totals.registered).toBeGreaterThan(0);
    expect(nowOverview.totals.paid).toBeLessThanOrEqual(nowOverview.totals.registered);
    expect(
      nowOverview.totals.paid + nowOverview.totals.active + nowOverview.totals.free,
    ).toBe(nowOverview.totals.registered);

    const listedSynth = await bridge.listAccounts(synthCtx, {
      websiteId: syntheticSite.websiteId,
      limit: 20,
      offset: 0,
    });
    const demoPaidAcct = listedSynth.rows.find((r) => r.segment === "paid");
    expect(demoPaidAcct).toBeDefined();
    const narrowedStart = demoPaidAcct!.registeredAt - 1000;
    const narrowedEnd = demoPaidAcct!.registeredAt + 1000;
    const narrowedOverview = await bridge.getOverview(synthCtx, {
      websiteId: syntheticSite.websiteId,
      startAt: narrowedStart,
      endAtExclusive: narrowedEnd,
      timezone: "UTC",
    });
    expect(narrowedOverview.totals.registered).toBeGreaterThanOrEqual(1);
    expect(narrowedOverview.totals.paid).toBeLessThanOrEqual(narrowedOverview.totals.registered);
    expect(
      narrowedOverview.totals.paid +
        narrowedOverview.totals.active +
        narrowedOverview.totals.free,
    ).toBe(narrowedOverview.totals.registered);

    const synthPerson = await bridge.getPerson360(synthCtx, {
      websiteId: syntheticSite.websiteId,
      accountId: demoPaidAcct!.accountId,
    });
    expect(synthPerson).not.toBeNull();
    expect(synthPerson!.account.visitorIds.length).toBeGreaterThan(0);
    expect(synthPerson!.browsers.length).toBeGreaterThan(0);
    expect(synthPerson!.timelineEvents.length).toBeGreaterThan(0);
    expect(synthPerson!.payments.length).toBeGreaterThan(0);
    const paymentSum = synthPerson!.payments.reduce(
      (sum, p) => sum + (p.status === "refunded" ? -p.amountMinor : p.amountMinor),
      0,
    );
    expect(paymentSum).toBe(synthPerson!.account.paidMinor);
  });

  test("subpath exports work and Node runtime path avoids bun:sqlite", async () => {
    const sqliteMod = await import("@datafest/adapter-sql/sqlite");
    const pgMod = await import("@datafest/adapter-sql/postgres");
    const authMod = await import("@datafest/adapter-sql/auth");
    const demoMod = await import("@datafest/adapter-sql/demo");
    expect(typeof sqliteMod.createSqliteStore).toBe("function");
    expect(typeof pgMod.createPostgresStore).toBe("function");
    expect(typeof authMod.StandaloneAuthAdapter).toBe("function");
    expect(typeof demoMod.DemoUserBridge).toBe("function");
  });

  test("source tree satisfies zero top-level bun:sqlite/node:sqlite and zero legacy defaults", async () => {
    const srcDir = new URL("../", import.meta.url).pathname;
    const glob = new Bun.Glob("**/*.ts");
    for (const rel of glob.scanSync({ cwd: srcDir })) {
      const content = await Bun.file(new URL(rel, new URL("../", import.meta.url))).text();
      expect(content).not.toMatch(/^\s*import\s+[^;]*["'](?:bun|node):sqlite["']/m);
      if (!rel.startsWith("__tests__/")) {
        const lower = content.toLowerCase();
        const bannedBrandDigest =
          "1b7dc227a631499fc81c1e07ca9d24294ec0de7b5081284cbc138e52a7f641a0";
        const brandCandidates = new Set(lower.match(/[a-z]{3}\d{2}/g) ?? []);
        for (const candidate of brandCandidates) {
          const digest = new Bun.CryptoHasher("sha256").update(candidate).digest("hex");
          expect(digest).not.toBe(bannedBrandDigest);
        }
        expect(content).not.toContain("Asia/Tokyo");
        expect(content).not.toContain("Australia/Brisbane");
        expect(content).not.toMatch(/["']AUD["']/);
      }
    }
  });

  test("enforces atomic initial-owner signup guard and countAuthUsers parity", async () => {
    expect(await authUsers.countAuthUsers()).toBeGreaterThanOrEqual(1);
    const secondErr = await auth
      .signUpInitialOwner({
        email: "second@example.test",
        password: "another-secret-password",
      })
      .catch((e) => e);
    expect(secondErr).toBeInstanceOf(Error);
    expect((secondErr as { status?: number }).status).toBe(403);
    expect((secondErr as { code?: string }).code).toBe("initial_owner_already_exists");

    const opened = await createSqliteStore({ filename: ":memory:", includeAuthUsers: true });
    try {
      const freshAuth = new StandaloneAuthAdapter({
        store: opened.store,
        userStore: opened.authUsers,
        sessionSecret: "race-session-secret-0123456789abcdef",
        cookieSecure: false,
      });
      expect(await opened.authUsers.countAuthUsers()).toBe(0);
      const settled = await Promise.allSettled([
        freshAuth.signUpInitialOwner({
          email: "owner-a@example.test",
          password: "password-alpha-1234",
        }),
        freshAuth.signUpInitialOwner({
          email: "owner-b@example.test",
          password: "password-beta-1234",
        }),
      ]);
      const fulfilled = settled.filter((r) => r.status === "fulfilled");
      const rejected = settled.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const raceErr = (rejected[0] as PromiseRejectedResult).reason as {
        status?: number;
        code?: string;
      };
      expect(raceErr.status).toBe(403);
      expect(raceErr.code).toBe("initial_owner_already_exists");
      expect(await opened.authUsers.countAuthUsers()).toBe(1);
    } finally {
      await opened.dialect.close();
    }
  });

  test("first-touch identify persists traitEmail, negative dimension filters exclude multi-event visitors, and OAuth consent expiry is enforced", async () => {
    const now = Date.now();
    const site = await store.createWebsite({
      ownerUserId: "u_reg_owner",
      domain: "regressions.example",
      timezone: "UTC",
      currency: "USD",
    });

    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "ev_reg_first_id",
          kind: "identify",
          source: "browser",
          visitorId: "vis_first_id",
          sessionId: "ses_first_id",
          occurredAt: now - 30_000,
          receivedAt: now - 30_000,
          path: "/signup",
          metadataJson: JSON.stringify({
            user_id: "usr_first",
            email: "first@example.test",
            name: "First Touch",
          }),
        },
        {
          eventKey: "ev_reg_multi_1",
          kind: "pageview",
          source: "browser",
          visitorId: "vis_multi",
          sessionId: "ses_multi",
          occurredAt: now - 25_000,
          receivedAt: now - 25_000,
          path: "/",
        },
        {
          eventKey: "ev_reg_multi_2",
          kind: "pageview",
          source: "browser",
          visitorId: "vis_multi",
          sessionId: "ses_multi",
          occurredAt: now - 20_000,
          receivedAt: now - 20_000,
          path: "/checkout",
        },
        {
          eventKey: "ev_reg_clean_1",
          kind: "pageview",
          source: "browser",
          visitorId: "vis_clean",
          sessionId: "ses_clean",
          occurredAt: now - 15_000,
          receivedAt: now - 15_000,
          path: "/",
        },
      ],
    });

    const firstVisitor = await store.getVisitor(site.websiteId, "vis_first_id");
    expect(firstVisitor?.traitEmail).toBe("first@example.test");
    expect(firstVisitor?.traitName).toBe("First Touch");

    const filtered = await store.queryVisitors({
      websiteId: site.websiteId,
      startAt: now - 60_000,
      endAtExclusive: now + 60_000,
      timezone: "UTC",
      currency: "USD",
      filters: [{ key: "page", operator: "is_not", value: "/checkout" }],
      limit: 50,
      offset: 0,
    });
    const ids = filtered.rows.map((r) => r.visitorId);
    expect(ids).toContain("vis_clean");
    expect(ids).not.toContain("vis_multi");

    await store.saveAuthSession({
      kind: "oauth_refresh",
      userId: "u_reg_owner",
      tokenHash: "hash_reg_refresh_1",
      scopesJson: JSON.stringify(["analytics:read"]),
      websiteIdsJson: JSON.stringify([site.websiteId]),
      clientId: "cli_reg",
      tokenFamilyId: "fam_reg",
      expiresAt: now + 3_600_000,
      consentExpiresAt: now + 60_000,
    });

    const rotated = await store.rotateOAuthRefreshToken({
      refreshTokenHash: "hash_reg_refresh_1",
      newRefreshTokenHash: "hash_reg_refresh_2",
      newAccessTokenHash: "hash_reg_access_2",
      accessExpiresAt: now + 30_000,
      refreshExpiresAt: now + 3_600_000,
      nowMs: now + 10_000,
    });
    expect(rotated.status).toBe("ok");
    expect(rotated.refreshSession?.consentExpiresAt).toBe(now + 60_000);
    expect(rotated.accessSession?.consentExpiresAt).toBe(now + 60_000);

    const expiredConsent = await store.rotateOAuthRefreshToken({
      refreshTokenHash: "hash_reg_refresh_2",
      newRefreshTokenHash: "hash_reg_refresh_3",
      newAccessTokenHash: "hash_reg_access_3",
      accessExpiresAt: now + 120_000,
      refreshExpiresAt: now + 3_600_000,
      nowMs: now + 70_000,
    });
    expect(expiredConsent.status).toBe("expired");
  });
});
