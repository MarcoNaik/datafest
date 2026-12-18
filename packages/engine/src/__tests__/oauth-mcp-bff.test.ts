import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { StandaloneAuthAdapter, hashScryptPassword } from "../../../adapter-sql/src/auth";
import { DemoUserBridge } from "../../../adapter-sql/src/demoBridge";
import type { SqlDialect } from "../../../adapter-sql/src/dialect";
import { createSqliteStore } from "../../../adapter-sql/src/sqlite";
import type { SqlAnalyticsStore, SqlAuthUserStore } from "../../../adapter-sql/src/store";
import { scriptAssets } from "../../../sdk/src/assets";
import { sha256Base64Url, sha256Hex } from "../crypto";
import { StubFxRateProvider } from "../fx";
import { createDataFestHandler } from "../router";

function extractCookie(setCookie: string | null): string {
  if (!setCookie) return "";
  return setCookie.split(";")[0] ?? "";
}

describe("OAuth 2.1 DCR/PKCE/Reuse Revocation, MCP & Dashboard BFF", () => {
  let dialect!: SqlDialect;
  let store!: SqlAnalyticsStore;
  let authUsers!: SqlAuthUserStore;
  let auth!: StandaloneAuthAdapter;
  let handler!: ReturnType<typeof createDataFestHandler>;
  const encryptionKeys = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  async function seedUserCookie(input: {
    email: string;
    password: string;
    name: string;
  }): Promise<string> {
    const passwordHash = await hashScryptPassword(input.password);
    await authUsers.upsertAuthUser({
      email: input.email,
      name: input.name,
      passwordHash,
    });
    const signedIn = await auth.signInWithPassword(input.email, input.password);
    expect(signedIn).not.toBeNull();
    return extractCookie(signedIn!.setCookieHeader);
  }

  beforeAll(async () => {
    const opened = await createSqliteStore({ filename: ":memory:", includeAuthUsers: true });
    dialect = opened.dialect;
    store = opened.store;
    authUsers = opened.authUsers;
    auth = new StandaloneAuthAdapter({
      store,
      userStore: authUsers,
      sessionSecret: "oauth-bff-secret-0123456789abcdef",
      cookieSecure: false,
    });
    handler = createDataFestHandler({
      store,
      auth,
      userBridge: new DemoUserBridge(),
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
      publicBaseUrl: "https://datafest.test",
      sseHeartbeatMs: 50,
      sseMaxDurationMs: 120,
    });
  });

  afterAll(async () => {
    await dialect.close();
  });

  test("OAuth 2.1 DCR, PKCE S256, code/refresh reuse cascade revocation & MCP tools", async () => {
    const signup = await handler(
      new Request("https://datafest.test/api/dashboard/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ownerEmail: "oauth@example.test",
          ownerPassword: "password1234",
          ownerName: "OAuth Owner",
          domain: "oauth-site.example.test",
          timezone: "UTC",
          currency: "USD",
        }),
      }),
    );
    expect(signup.status).toBe(201);
    const cookie = extractCookie(signup.headers.get("set-cookie"));
    const onboardJson = await signup.json();
    const websiteId = onboardJson.website.websiteId as string;

    const wellKnown = await handler(
      new Request("https://datafest.test/.well-known/oauth-authorization-server"),
    );
    expect(wellKnown.status).toBe(200);
    expect((await wellKnown.json()).code_challenge_methods_supported).toEqual(["S256"]);

    const dcr = await handler(
      new Request("https://datafest.test/api/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Claude Desktop",
          redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
          scope: "analytics:read offline_access",
        }),
      }),
    );
    expect(dcr.status).toBe(201);
    const client = await dcr.json();
    expect(client.client_id).toContain("df_oauth_");

    const missingOriginAuth = await handler(
      new Request("https://datafest.test/api/oauth/authorize", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          client_id: client.client_id,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          code_challenge: "plain-challenge",
          code_challenge_method: "S256",
        }),
      }),
    );
    expect(missingOriginAuth.status).toBe(403);
    expect((await missingOriginAuth.json()).code).toBe("csrf_failed");

    const badPlainAuth = await handler(
      new Request("https://datafest.test/api/oauth/authorize", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://datafest.test",
          cookie,
        },
        body: JSON.stringify({
          client_id: client.client_id,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          code_challenge: "plain-challenge",
          code_challenge_method: "plain",
        }),
      }),
    );
    expect(badPlainAuth.status).toBe(400);

    const codeVerifier = "verifier-0123456789abcdef0123456789abcdef";
    const codeChallenge = await sha256Base64Url(codeVerifier);
    const authRes = await handler(
      new Request("https://datafest.test/api/oauth/authorize", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://datafest.test",
          cookie,
        },
        body: JSON.stringify({
          client_id: client.client_id,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
          scope: "analytics:read offline_access",
          websiteIds: [websiteId],
        }),
      }),
    );
    expect(authRes.status).toBe(200);
    const authJson = await authRes.json();

    const tokRes = await handler(
      new Request("https://datafest.test/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: authJson.code,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          client_id: client.client_id,
          code_verifier: codeVerifier,
        }),
      }),
    );
    expect(tokRes.status).toBe(200);
    const tokJson = await tokRes.json();
    expect(tokJson.access_token).toContain("dfst_o_");
    expect(tokJson.refresh_token).toContain("dfst_r_");

    const mcpRes = await handler(
      new Request("https://datafest.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokJson.access_token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_websites", arguments: {} },
        }),
      }),
    );
    expect(mcpRes.status).toBe(200);
    const mcpData = await mcpRes.json();
    expect(mcpData.result.structuredContent).toHaveLength(1);

    const ref1 = await handler(
      new Request("https://datafest.test/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokJson.refresh_token,
        }),
      }),
    );
    expect(ref1.status).toBe(200);
    const ref1Json = await ref1.json();

    const reuseRes = await handler(
      new Request("https://datafest.test/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokJson.refresh_token,
        }),
      }),
    );
    expect(reuseRes.status).toBe(400);
    expect((await reuseRes.json()).error_description).toContain("reuse");

    const revokedMcp = await handler(
      new Request("https://datafest.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ref1Json.access_token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      }),
    );
    expect(revokedMcp.status).toBe(401);

    const replayCodeAuth = await handler(
      new Request("https://datafest.test/api/oauth/authorize", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://datafest.test",
          cookie,
        },
        body: JSON.stringify({
          client_id: client.client_id,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
          scope: "analytics:read offline_access",
          websiteIds: [websiteId],
        }),
      }),
    );
    expect(replayCodeAuth.status).toBe(200);
    const replayCodeJson = await replayCodeAuth.json();
    const firstExchange = await handler(
      new Request("https://datafest.test/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: replayCodeJson.code,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          client_id: client.client_id,
          code_verifier: codeVerifier,
        }),
      }),
    );
    expect(firstExchange.status).toBe(200);
    const firstExchTok = (await firstExchange.json()).access_token as string;
    const secondCodeReplay = await handler(
      new Request("https://datafest.test/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: replayCodeJson.code,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          client_id: client.client_id,
          code_verifier: codeVerifier,
        }),
      }),
    );
    expect(secondCodeReplay.status).toBe(400);
    const revokedAfterCodeReplay = await handler(
      new Request("https://datafest.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${firstExchTok}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      }),
    );
    expect(revokedAfterCodeReplay.status).toBe(401);
  });

  test("Dashboard BFF Public share, SSE, Team invite checks & Accounts RBAC email redaction", async () => {
    const ownerSignIn = await handler(
      new Request("https://datafest.test/api/dashboard/auth/sign-in", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "oauth@example.test", password: "password1234" }),
      }),
    );
    const ownerCookie = extractCookie(ownerSignIn.headers.get("set-cookie"));
    const sites = (await (await ownerSignIn.json()).websites) as Array<{ websiteId: string }>;
    const websiteId = sites[0]!.websiteId;

    await store.ingestBatch({
      websiteId,
      events: [
        {
          eventKey: "bff_pv_1",
          kind: "pageview",
          occurredAt: Date.now() - 5000,
          receivedAt: Date.now(),
          visitorId: "55555555-5555-4555-8555-555555555555",
          sessionId: "sess_bff_1",
          externalUserId: "demo_usr_1",
          path: "/",
          hostname: "oauth-site.example.test",
          source: "browser",
        },
      ],
    });
    await store.linkVisitorToExternalUser({
      websiteId,
      visitorId: "55555555-5555-4555-8555-555555555555",
      externalUserId: "demo_usr_1",
      profileId: "prof_1",
      traitEmail: "alice@demo.example.test",
      traitName: "Alice Demo",
      nowMs: Date.now(),
    });

    await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          isPublicDashboardEnabled: true,
          publicShareSlug: "oauth-public",
          publicPassword: "dash-password",
        }),
      }),
    );

    const pubBlocked = await handler(
      new Request("https://datafest.test/api/dashboard/public/oauth-public"),
    );
    expect(pubBlocked.status).toBe(401);

    const pubAuthed = await handler(
      new Request("https://datafest.test/api/dashboard/public/oauth-public", {
        headers: { "x-public-password": "dash-password" },
      }),
    );
    expect(pubAuthed.status).toBe(200);
    const pubJson = await pubAuthed.json();
    expect(pubJson.notes).toBeUndefined();

    const rotateShare = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}/share-token`, {
        method: "POST",
        headers: { cookie: ownerCookie },
      }),
    );
    expect(rotateShare.status).toBe(200);
    const shareTok = ((await rotateShare.json()) as { plaintext: string }).plaintext;

    const shareWithoutPw = await handler(
      new Request("https://datafest.test/api/dashboard/public/oauth-public", {
        headers: { "x-share-token": shareTok },
      }),
    );
    expect(shareWithoutPw.status).toBe(401);
    expect((await shareWithoutPw.json()).requiresPassword).toBe(true);

    const wrongShareWithPw = await handler(
      new Request("https://datafest.test/api/dashboard/public/oauth-public", {
        headers: {
          "x-share-token": "wrong-share-token",
          "x-public-password": "dash-password",
        },
      }),
    );
    expect(wrongShareWithPw.status).toBe(403);

    const bothShareAndPw = await handler(
      new Request("https://datafest.test/api/dashboard/public/oauth-public", {
        headers: {
          "x-share-token": shareTok,
          "x-public-password": "dash-password",
        },
      }),
    );
    expect(bothShareAndPw.status).toBe(200);

    await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ publicPassword: null }),
      }),
    );
    const shareOnlyAfterClear = await handler(
      new Request("https://datafest.test/api/dashboard/public/oauth-public", {
        headers: { "x-share-token": shareTok },
      }),
    );
    expect(shareOnlyAfterClear.status).toBe(200);

    const sseRes = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}/realtime/stream`, {
        headers: { cookie: ownerCookie },
      }),
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: snapshot");

    const secondOwnerErr = await auth
      .signUpInitialOwner({
        email: "viewer-bff@example.test",
        password: "viewer-password",
        name: "Viewer",
      })
      .catch((err) => err);
    expect(secondOwnerErr).toBeInstanceOf(Error);
    expect((secondOwnerErr as { status?: number }).status).toBe(403);
    expect((secondOwnerErr as { code?: string }).code).toBe("initial_owner_already_exists");

    const viewerCookie = await seedUserCookie({
      email: "viewer-bff@example.test",
      password: "viewer-password",
      name: "Viewer",
    });

    const wrongCookie = await seedUserCookie({
      email: "intruder@example.test",
      password: "intruder-password",
      name: "Intruder",
    });

    const inviteCreate = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}/team`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ email: "viewer-bff@example.test", role: "viewer" }),
      }),
    );
    expect(inviteCreate.status).toBe(201);
    const inviteToken = (await inviteCreate.json()).invitationToken as string;

    const wrongAccept = await handler(
      new Request("https://datafest.test/api/dashboard/team/accept", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: wrongCookie },
        body: JSON.stringify({ token: inviteToken }),
      }),
    );
    expect(wrongAccept.status).toBe(403);

    const rightAccept = await handler(
      new Request("https://datafest.test/api/dashboard/team/accept", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: viewerCookie },
        body: JSON.stringify({ token: inviteToken }),
      }),
    );
    expect(rightAccept.status).toBe(200);
    expect((await rightAccept.json()).role).toBe("viewer");

    const expiredHash = await sha256Hex("expired-invite-tok");
    await store.upsertWebsiteMember({
      websiteId,
      email: "expired@example.test",
      role: "viewer",
      status: "pending",
      invitedByUserId: "oauth_owner",
      invitationTokenHash: expiredHash,
      invitationExpiresAt: Date.now() - 10_000,
    });
    const expiredRes = await handler(
      new Request("https://datafest.test/api/dashboard/team/accept", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: viewerCookie },
        body: JSON.stringify({ token: "expired-invite-tok" }),
      }),
    );
    expect(expiredRes.status).toBe(410);

    const nullExpHash = await sha256Hex("null-exp-invite-tok");
    await store.upsertWebsiteMember({
      websiteId,
      email: "nullexp@example.test",
      role: "viewer",
      status: "pending",
      invitedByUserId: "oauth_owner",
      invitationTokenHash: nullExpHash,
      invitationExpiresAt: null,
    });
    const nullExpRes = await handler(
      new Request("https://datafest.test/api/dashboard/team/accept", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: viewerCookie },
        body: JSON.stringify({ token: "null-exp-invite-tok" }),
      }),
    );
    expect(nullExpRes.status).toBe(410);

    const zeroExpHash = await sha256Hex("zero-exp-invite-tok");
    await store.upsertWebsiteMember({
      websiteId,
      email: "zeroexp@example.test",
      role: "viewer",
      status: "pending",
      invitedByUserId: "oauth_owner",
      invitationTokenHash: zeroExpHash,
      invitationExpiresAt: 0,
    });
    const zeroExpRes = await handler(
      new Request("https://datafest.test/api/dashboard/team/accept", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: viewerCookie },
        body: JSON.stringify({ token: "zero-exp-invite-tok" }),
      }),
    );
    expect(zeroExpRes.status).toBe(410);

    const blankInviteEmailHash = await sha256Hex("blank-email-invite-tok");
    await store.upsertWebsiteMember({
      websiteId,
      email: "   ",
      role: "viewer",
      status: "pending",
      invitedByUserId: "oauth_owner",
      invitationTokenHash: blankInviteEmailHash,
      invitationExpiresAt: Date.now() + 60_000,
    });
    const blankInviteRes = await handler(
      new Request("https://datafest.test/api/dashboard/team/accept", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: viewerCookie },
        body: JSON.stringify({ token: "blank-email-invite-tok" }),
      }),
    );
    expect(blankInviteRes.status).toBe(403);

    const emptyOpHandler = createDataFestHandler({
      store,
      auth: {
        mode: "embedded",
        async resolveOperator() {
          return {
            userId: "empty_op_user",
            email: "   ",
            name: "Empty Email",
            imageUrl: null,
            createdAt: 1,
          };
        },
        async authorizeSiteAccess() {
          return { allowed: false, role: null };
        },
        async getOperatorById() {
          return null;
        },
        async getOperatorsByIds() {
          return {};
        },
        async updateOperatorProfile() {
          return {
            userId: "empty_op_user",
            email: "   ",
            name: "Empty Email",
            imageUrl: null,
            createdAt: 1,
          };
        },
      },
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
    });
    const emptyOpBlankInviteRes = await emptyOpHandler(
      new Request("https://datafest.test/api/dashboard/team/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "blank-email-invite-tok" }),
      }),
    );
    expect(emptyOpBlankInviteRes.status).toBe(403);

    const viewerAccountsDeny = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}/accounts`, {
        headers: { cookie: viewerCookie },
      }),
    );
    expect(viewerAccountsDeny.status).toBe(403);

    const viewerTeamList = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}/team`, {
        headers: { cookie: viewerCookie },
      }),
    );
    expect(viewerTeamList.status).toBe(200);
    const viewerTeamJson = (await viewerTeamList.json()) as {
      members: Array<Record<string, unknown>>;
    };
    const selfEntry = viewerTeamJson.members.find((m) => m.email === "viewer-bff@example.test");
    const pendingOtherEntry = viewerTeamJson.members.find((m) => m.status === "pending");
    expect(selfEntry).toBeDefined();
    expect(pendingOtherEntry?.email).toBe("");
    for (const memberRow of viewerTeamJson.members) {
      expect(memberRow.invitationTokenHash).toBeUndefined();
    }

    const ownerSelfInvite = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}/team`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ email: "oauth@example.test", role: "viewer" }),
      }),
    );
    expect(ownerSelfInvite.status).toBe(400);

    const ownerSelfDeleteByEmail = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${websiteId}/team/${encodeURIComponent("oauth@example.test")}`,
        {
          method: "DELETE",
          headers: { cookie: ownerCookie },
        },
      ),
    );
    expect(ownerSelfDeleteByEmail.status).toBe(400);

    const viewerMembersAfterAccept = await store.listWebsiteMembers(websiteId);
    const activeViewerMember = viewerMembersAfterAccept.find(
      (m) => m.email === "viewer-bff@example.test",
    );
    expect(activeViewerMember?.userId).toBeTruthy();
    const viewerUserId = activeViewerMember!.userId!;

    const rawViewerApiKey = "dfst_k_viewer_revocation_check_1234";
    await store.createApiToken({
      ownerUserId: viewerUserId,
      createdByUserId: viewerUserId,
      scope: "website",
      websiteId,
      websiteIds: [websiteId],
      permissions: ["analytics:read"],
      name: "Viewer Site Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_view...1234",
      digest: await sha256Hex(rawViewerApiKey),
    });

    const beforeRemoveAnalytic = await handler(
      new Request(`https://datafest.test/api/v1/analytics/overview?websiteId=${websiteId}`, {
        headers: { authorization: `Bearer ${rawViewerApiKey}` },
      }),
    );
    expect(beforeRemoveAnalytic.status).toBe(200);

    const viewerLookup = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}/accounts/visitors`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: viewerCookie },
        body: JSON.stringify({ visitorIds: ["55555555-5555-4555-8555-555555555555"] }),
      }),
    );
    expect(viewerLookup.status).toBe(200);
    const viewerLookupJson = await viewerLookup.json();
    expect(viewerLookupJson.accounts["55555555-5555-4555-8555-555555555555"]!.email).toBeNull();

    const ownerLookup = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}/accounts/visitors`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ visitorIds: ["55555555-5555-4555-8555-555555555555"] }),
      }),
    );
    expect(ownerLookup.status).toBe(200);
    const ownerLookupJson = await ownerLookup.json();
    expect(ownerLookupJson.accounts["55555555-5555-4555-8555-555555555555"]!.email).toBe(
      "alice@demo.example.test",
    );

    const removeByEmailRes = await handler(
      new Request(
        `https://datafest.test/api/dashboard/websites/${websiteId}/team/${encodeURIComponent("viewer-bff@example.test")}`,
        {
          method: "DELETE",
          headers: { cookie: ownerCookie },
        },
      ),
    );
    expect(removeByEmailRes.status).toBe(200);

    const afterRemoveAnalytic = await handler(
      new Request(`https://datafest.test/api/v1/analytics/overview?websiteId=${websiteId}`, {
        headers: { authorization: `Bearer ${rawViewerApiKey}` },
      }),
    );
    expect(afterRemoveAnalytic.status).toBe(401);

    const delSite = await handler(
      new Request(`https://datafest.test/api/dashboard/websites/${websiteId}`, {
        method: "DELETE",
        headers: { cookie: ownerCookie },
      }),
    );
    expect(delSite.status).toBe(200);
    expect((await delSite.json()).deleted).toBe(true);
  });
});
