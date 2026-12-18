import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CANONICAL_TOKEN_SCOPES } from "@datafest/core";
import {
  StubFxRateProvider,
  createDataFestHandler,
  digestApiToken,
  maskApiToken,
  randomHex,
  seedSyntheticWorkspace,
  sha256Base64Url,
} from "@datafest/engine";
import { StandaloneAuthAdapter, hashScryptPassword } from "../../../adapter-sql/src/auth";
import { DemoUserBridge } from "../../../adapter-sql/src/demoBridge";
import type { SqlDialect } from "../../../adapter-sql/src/dialect";
import { createSqliteStore } from "../../../adapter-sql/src/sqlite";
import type { SqlAnalyticsStore, SqlAuthUserStore } from "../../../adapter-sql/src/store";
import { scriptAssets } from "../../../sdk/src/assets";
import { parseMcpCliArgs } from "../cli";
import {
  DATAFEST_TOOL_NAMES,
  MCP_MAX_INPUT_BYTES,
  MCP_MAX_OUTPUT_BYTES,
  assertCallerScopes,
  callerHasScope,
  createDataFestMcpServer,
  createMcpHttpExecutor,
  enforceMcpOutputCap,
  inferTokenTypeFromPrefix,
  resolveMcpCaller,
  type McpHttpExecutor,
  type ResolvedMcpCaller,
} from "../index";

function extractCookie(setCookie: string | null): string {
  if (!setCookie) return "";
  return setCookie.split(";")[0] ?? "";
}

function parseToolTextJson<T = Record<string, unknown>>(
  res: { content?: unknown; isError?: boolean; [key: string]: unknown },
): T {
  const content = Array.isArray(res.content) ? res.content : [];
  const first = content[0] as { type?: string; text?: string } | undefined;
  if (!first || first.type !== "text" || typeof first.text !== "string") {
    throw new Error("Expected text content in MCP tool result.");
  }
  return JSON.parse(first.text) as T;
}

describe("@datafest/mcp Server, Streamable HTTP & Complete 69-Tool Catalog", () => {
  let dialect!: SqlDialect;
  let store!: SqlAnalyticsStore;
  let authUsers!: SqlAuthUserStore;
  let auth!: StandaloneAuthAdapter;
  let userBridge!: DemoUserBridge;
  let handler!: ReturnType<typeof createDataFestHandler>;
  let ownerUserId!: string;
  let ownerCookie!: string;
  let websiteId!: string;
  let ownerToken!: string;
  let analyticsReadToken!: string;
  let noDetailsVisitorToken!: string;
  let fullVisitorToken!: string;
  let siteKeyToken!: string;
  let viewerUserId!: string;
  let viewerToken!: string;
  let memberUserId!: string;
  let memberToken!: string;
  let oauthAccessToken!: string;
  let oauthLimitedToken!: string;
  let seededFunnelId!: string;
  let seededAlertId!: string;
  let seededVisitorId!: string;
  let baseTime = Date.now();
  const encryptionKeys = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  beforeAll(async () => {
    const opened = await createSqliteStore({ filename: ":memory:", includeAuthUsers: true });
    dialect = opened.dialect;
    store = opened.store;
    authUsers = opened.authUsers;
    auth = new StandaloneAuthAdapter({
      store,
      userStore: authUsers,
      sessionSecret: "mcp-test-session-secret-0123456789",
      cookieSecure: false,
    });
    userBridge = new DemoUserBridge();
    handler = createDataFestHandler({
      store,
      auth,
      userBridge,
      scriptAssets,
      fxRates: new StubFxRateProvider(),
      encryptionKeys,
      publicBaseUrl: "https://mcp.datafest.test",
      nowMs: () => baseTime,
    });

    const signupRes = await handler(
      new Request("https://mcp.datafest.test/api/dashboard/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ownerEmail: "owner@datafest.example.test",
          ownerPassword: "password1234",
          ownerName: "Workspace Owner",
          domain: "app.example.test",
          timezone: "UTC",
          currency: "USD",
        }),
      }),
    );
    expect(signupRes.status).toBe(201);
    ownerCookie = extractCookie(signupRes.headers.get("set-cookie"));
    const signupJson = (await signupRes.json()) as {
      operator: { userId: string };
      website: { websiteId: string };
    };
    ownerUserId = signupJson.operator.userId;
    websiteId = signupJson.website.websiteId;

    const website = await store.getWebsiteById(websiteId);
    expect(website).not.toBeNull();

    const seeded = await seedSyntheticWorkspace(store, {
      website: website!,
      ownerUserId,
      visitorCount: 25,
      days: 7,
      seed: "mcp-suite-seed",
      nowMs: baseTime,
    });
    seededFunnelId = seeded.funnelIds[0]!;
    seededAlertId = seeded.alertIds[0]!;

    seededVisitorId = "11111111-2222-4333-8444-555555555555";
    await store.ingestBatch({
      websiteId,
      events: [
        {
          eventKey: "mcp-realtime-pv-1",
          kind: "pageview",
          source: "browser",
          occurredAt: baseTime - 30_000,
          receivedAt: baseTime - 29_000,
          visitorId: seededVisitorId,
          sessionId: "sess-realtime-1",
          hostname: "app.example.test",
          path: "/pricing?token=secret_query_param#frag-secret",
          referrer: "https://ref.example.test/landing?ref=secret#hash",
          channel: "Referral",
          dimensionsJson: JSON.stringify({
            country: "US",
            region: "California",
            city: "San Francisco",
            browser: "Chrome",
            os: "macOS",
            device: "desktop",
          }),
          richContextJson: JSON.stringify({
            browserVersion: "132.0",
            osVersion: "15.1",
            deviceVendor: "Apple",
            deviceModel: "MacBookPro",
            viewport: { width: 1440, height: 900 },
          }),
          adClickIdsJson: JSON.stringify({ gclid: "test-gclid-123" }),
        },
        {
          eventKey: "mcp-realtime-goal-1",
          kind: "goal",
          source: "browser",
          name: "signup",
          occurredAt: baseTime - 10_000,
          receivedAt: baseTime - 9_000,
          visitorId: seededVisitorId,
          hostname: "app.example.test",
          path: "/pricing?token=secret_query_param#frag-secret",
          metadataJson: JSON.stringify({ tier: "annual", source: "mcp_test" }),
        },
      ],
    });

    await store.linkVisitorToExternalUser({
      websiteId,
      visitorId: seededVisitorId,
      externalUserId: "usr_demo_001",
      profileId: "prof_demo_001",
      traitEmail: "demo.visitor@example.test",
      traitName: "Demo Identified User",
      traitsJson: JSON.stringify({ plan: "pro" }),
      nowMs: baseTime - 20_000,
    });

    await store.upsertNoteIdempotent({
      websiteId,
      authorUserId: ownerUserId,
      authorName: "Builder",
      source: "x",
      externalId: "post-1",
      externalUrl: "https://x.com/builder/status/1",
      timestamp: baseTime - 3_600_000,
      text: "Trying out DataFest analytics today",
      idempotencyKey: "mention-1",
      metadataJson: JSON.stringify({ authorHandle: "builder", relevant: true }),
    });

    const createAccountToken = async (
      userId: string,
      name: string,
      permissions: string[],
      restrictedSites: string[] = [],
    ): Promise<string> => {
      const raw = `dfst_t_${randomHex(16)}`;
      await store.createApiToken({
        ownerUserId: userId,
        createdByUserId: userId,
        scope: "account",
        websiteIds: restrictedSites,
        permissions,
        name,
        keyPrefix: "dfst_t_",
        displayKey: maskApiToken(raw),
        digest: await digestApiToken(raw),
      });
      return raw;
    };

    ownerToken = await createAccountToken(ownerUserId, "Owner All Scopes", [
      ...CANONICAL_TOKEN_SCOPES,
    ]);
    analyticsReadToken = await createAccountToken(ownerUserId, "Analytics Only", [
      "analytics:read",
    ]);
    noDetailsVisitorToken = await createAccountToken(ownerUserId, "Visitors Without Details", [
      "analytics:read",
      "visitors:read",
    ]);
    fullVisitorToken = await createAccountToken(ownerUserId, "Visitors With Details", [
      "analytics:read",
      "visitors:read",
      "visitors:details",
    ]);

    const rawSiteKey = `dfst_k_${randomHex(16)}`;
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "website",
      websiteId,
      websiteIds: [websiteId],
      permissions: ["analytics:read", "visitors:read", "goals:write", "payments:write"],
      name: "Site Key",
      keyPrefix: "dfst_k_",
      displayKey: maskApiToken(rawSiteKey),
      digest: await digestApiToken(rawSiteKey),
    });
    siteKeyToken = rawSiteKey;

    const viewerOp = await authUsers.upsertAuthUser({
      email: "viewer@datafest.example.test",
      passwordHash: await hashScryptPassword("password1234"),
      name: "Viewer User",
    });
    viewerUserId = viewerOp.id;
    await store.upsertWebsiteMember({
      websiteId,
      userId: viewerUserId,
      email: "viewer@datafest.example.test",
      role: "viewer",
      status: "active",
      invitedByUserId: ownerUserId,
    });
    viewerToken = await createAccountToken(
      viewerUserId,
      "Viewer Token",
      ["analytics:read", "websites:read"],
      [websiteId],
    );

    const memberOp = await authUsers.upsertAuthUser({
      email: "member@datafest.example.test",
      passwordHash: await hashScryptPassword("password1234"),
      name: "Member User",
    });
    memberUserId = memberOp.id;
    await store.upsertWebsiteMember({
      websiteId,
      userId: memberUserId,
      email: "member@datafest.example.test",
      role: "member",
      status: "active",
      invitedByUserId: ownerUserId,
    });
    memberToken = await createAccountToken(
      memberUserId,
      "Member Token",
      ["analytics:read", "websites:read", "notes:write"],
      [websiteId],
    );

    const mintOAuthToken = async (scopes: string[]): Promise<string> => {
      const dcrRes = await handler(
        new Request("https://mcp.datafest.test/api/oauth/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_name: "MCP Suite Client",
            redirect_uris: ["http://127.0.0.1:4100/callback"],
            scope: `${scopes.join(" ")} offline_access`,
          }),
        }),
      );
      expect(dcrRes.status).toBe(201);
      const client = (await dcrRes.json()) as { client_id: string };
      const verifier = "verifier-mcp-test-0123456789abcdef0123456789";
      const challenge = await sha256Base64Url(verifier);
      const authRes = await handler(
        new Request("https://mcp.datafest.test/api/oauth/authorize", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://mcp.datafest.test",
            cookie: ownerCookie,
          },
          body: JSON.stringify({
            client_id: client.client_id,
            redirect_uri: "http://127.0.0.1:4100/callback",
            code_challenge: challenge,
            code_challenge_method: "S256",
            scope: `${scopes.join(" ")} offline_access`,
            resource: "https://mcp.datafest.test/api/mcp",
            websiteIds: [websiteId],
          }),
        }),
      );
      expect(authRes.status).toBe(200);
      const authJson = (await authRes.json()) as { code: string };
      const tokenRes = await handler(
        new Request("https://mcp.datafest.test/api/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code: authJson.code,
            redirect_uri: "http://127.0.0.1:4100/callback",
            code_verifier: verifier,
            resource: "https://mcp.datafest.test/api/mcp",
          }),
        }),
      );
      expect(tokenRes.status).toBe(200);
      const tokJson = (await tokenRes.json()) as { access_token: string };
      return tokJson.access_token;
    };

    oauthAccessToken = await mintOAuthToken([
      "analytics:read",
      "websites:read",
      "notes:read",
      "notes:write",
      "access-tokens:read",
      "access-tokens:write",
      "goals:read",
      "goals:write",
    ]);
    oauthLimitedToken = await mintOAuthToken(["analytics:read"]);
  });

  afterAll(async () => {
    await dialect.close();
  });

  test("registers all 69 unique ACI-compliant strict tools (or 67 when AccountsAddon is disabled)", async () => {
    expect(DATAFEST_TOOL_NAMES.length).toBe(69);
    expect(new Set(DATAFEST_TOOL_NAMES).size).toBe(69);

    const serverAll = createDataFestMcpServer({
      handler,
      store,
      userBridge,
      token: ownerToken,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await Promise.all([client.connect(clientTransport), serverAll.connect(serverTransport)]);

    const listRes = await client.listTools();
    expect(listRes.tools.length).toBe(69);

    for (const tool of listRes.tools) {
      expect(tool.description?.startsWith("Use when")).toBe(true);
      expect(tool.inputSchema.type).toBe("object");
      expect((tool.inputSchema as { additionalProperties?: unknown }).additionalProperties).toBe(
        false,
      );
      const meta = tool._meta as { requiredScopes?: unknown } | undefined;
      expect(Array.isArray(meta?.requiredScopes)).toBe(true);
    }

    const invalidKeyRes = await client.callTool({
      name: "datafest_analytics_overview",
      arguments: { websiteId, unexpectedUnknownKey: true },
    });
    expect(invalidKeyRes.isError).toBe(true);

    await client.close();
    await serverAll.close();

    const serverNoAddon = createDataFestMcpServer({
      handler,
      store,
      userBridge: null,
      token: ownerToken,
    });
    const [ct2, st2] = InMemoryTransport.createLinkedPair();
    const c2 = new Client({ name: "no-addon-client", version: "1.0.0" });
    await Promise.all([c2.connect(ct2), serverNoAddon.connect(st2)]);
    const listNoAddon = await c2.listTools();
    expect(listNoAddon.tools.length).toBe(67);
    expect(listNoAddon.tools.some((t) => t.name === "datafest_accounts_list")).toBe(false);
    expect(listNoAddon.tools.some((t) => t.name === "datafest_person360_get")).toBe(false);
    await c2.close();
    await serverNoAddon.close();
  });

  test("CLI parser reads flags and DATAFEST_* environment defaults", () => {
    const fromFlags = parseMcpCliArgs(
      ["--url", "https://api.example.test", "--token", "dfst_t_abc", "--website-id", "web_1"],
      {},
    );
    expect(fromFlags).toEqual({
      url: "https://api.example.test",
      token: "dfst_t_abc",
      websiteId: "web_1",
      help: false,
    });

    const fromEnv = parseMcpCliArgs([], {
      DATAFEST_API_BASE: "https://compat.example.test",
      DATAFEST_TOKEN: "dfst_t_env",
      DATAFEST_WEBSITE_ID: "web_env",
    });
    expect(fromEnv).toEqual({
      url: "https://compat.example.test",
      token: "dfst_t_env",
      websiteId: "web_env",
      help: false,
    });

    const fromSiteEnv = parseMcpCliArgs([], {
      DATAFEST_API_URL: "https://site.example.test",
      DATAFEST_SITE_KEY: "dfst_k_env",
      DATAFEST_WEBSITE_ID: "web_site",
    });
    expect(fromSiteEnv).toEqual({
      url: "https://site.example.test",
      token: "dfst_k_env",
      websiteId: "web_site",
      help: false,
    });

    expect(inferTokenTypeFromPrefix("dfst_o_123")).toBe("oauth");
    expect(inferTokenTypeFromPrefix("dfst_k_123")).toBe("site");
    expect(inferTokenTypeFromPrefix("dfst_m_123")).toBe("management");
    expect(inferTokenTypeFromPrefix("dfst_a_123")).toBe("notes");
    expect(inferTokenTypeFromPrefix("dfst_b_123")).toBe("bot");
    expect(inferTokenTypeFromPrefix("dfst_t_123")).toBe("account");
    expect(inferTokenTypeFromPrefix("df_site_123")).toBe("unknown");
    expect(inferTokenTypeFromPrefix("unknown_123")).toBe("unknown");
  });

  test("Streamable HTTP executor handles 401 auth, stateful StreamableHTTPClientTransport, stateless JSON-RPC POST, and 429 rate limits", async () => {
    const httpExec: McpHttpExecutor = createMcpHttpExecutor({
      handler,
      store,
      userBridge,
      publicBaseUrl: "https://mcp.datafest.test",
      nowMs: () => baseTime,
    });

    const unauthRes = await httpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("www-authenticate")).toContain(
      "https://mcp.datafest.test/.well-known/oauth-protected-resource",
    );

    const transport = new StreamableHTTPClientTransport(
      new URL("https://mcp.datafest.test/api/mcp"),
      {
        fetch: (input, init) => {
          const req = input instanceof Request ? input : new Request(String(input), init);
          return httpExec(req, { remoteAddress: "127.0.0.1" });
        },
        requestInit: {
          headers: {
            authorization: `Bearer ${ownerToken}`,
          },
        },
      },
    );
    const httpClient = new Client({ name: "streamable-http-client", version: "1.0.0" });
    await httpClient.connect(transport);
    expect(httpExec.activeSessionCount()).toBe(1);

    const listed = await httpClient.listTools();
    expect(listed.tools.length).toBe(69);

    const overviewRes = await httpClient.callTool({
      name: "datafest_analytics_overview",
      arguments: { websiteId, period: "last7d", comparison: "previous_period" },
    });
    expect(overviewRes.isError).not.toBe(true);
    const overviewJson = parseToolTextJson<{
      status: string;
      data: { visitors: number; pageviews: number };
    }>(overviewRes);
    expect(overviewJson.status).toBe("success");
    expect(overviewJson.data.visitors).toBeGreaterThan(0);

    await transport.terminateSession();
    await httpClient.close();
    expect(httpExec.activeSessionCount()).toBe(0);

    const statelessInit = await httpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "raw-stateless", version: "1.0" },
          },
        }),
      }),
    );
    expect(statelessInit.status).toBe(200);
    const initJson = (await statelessInit.json()) as {
      result: { protocolVersion: string };
    };
    expect(initJson.result.protocolVersion).toBe("2025-11-25");

    const statelessCall = await httpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: {
            name: "datafest_analytics_metadata",
            arguments: { websiteId },
          },
        }),
      }),
    );
    expect(statelessCall.status).toBe(200);
    expect(Number(statelessCall.headers.get("x-ratelimit-limit"))).toBe(60);

    const strictRateExec = createMcpHttpExecutor({
      handler,
      store,
      userBridge,
      rateLimitPerMinute: 2,
      nowMs: () => baseTime,
    });
    const makeStatelessPing = () =>
      strictRateExec(
        new Request("https://mcp.datafest.test/api/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${analyticsReadToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
      );
    expect((await makeStatelessPing()).status).toBe(200);
    expect((await makeStatelessPing()).status).toBe(200);
    const limited = await makeStatelessPing();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    await strictRateExec.close();
    await httpExec.close();
  });

  test("executes analytics, dimensions, bot traffic, mentions, admin CRUD, and AccountsAddon end-to-end", async () => {
    const server = createDataFestMcpServer({
      handler,
      store,
      userBridge,
      token: ownerToken,
      defaultWebsiteId: websiteId,
      nowMs: () => baseTime,
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "e2e-owner-client", version: "1.0.0" });
    await Promise.all([client.connect(ct), server.connect(st)]);

    const callJson = async <T = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown> = {},
    ): Promise<T> => {
      const res = await client.callTool({ name, arguments: args });
      if (res.isError) {
        throw new Error(`Unexpected error from ${name}: ${JSON.stringify(res.content)}`);
      }
      return parseToolTextJson<T>(res);
    };

    const tsRes = await callJson<{ status: string; data: unknown[] }>(
      "datafest_analytics_timeseries",
      { period: "Last 7 days", interval: "day" },
    );
    expect(tsRes.status).toBe("success");
    expect(Array.isArray(tsRes.data)).toBe(true);

    const rtRes = await callJson<{ status: string }>("datafest_analytics_realtime", { minutes: 10 });
    expect(rtRes.status).toBe("success");

    for (const dimTool of [
      "datafest_analytics_pages",
      "datafest_analytics_exit_clicks",
      "datafest_analytics_referrers",
      "datafest_analytics_countries",
      "datafest_analytics_regions",
      "datafest_analytics_cities",
      "datafest_analytics_browsers",
      "datafest_analytics_devices",
      "datafest_analytics_operating_systems",
      "datafest_analytics_campaigns",
      "datafest_analytics_goals_breakdown",
      "datafest_analytics_hostnames",
    ]) {
      const dim = await callJson<{ status: string; data: unknown[] }>(dimTool, {
        period: "last7d",
        limit: 5,
      });
      expect(dim.status).toBe("success");
      expect(Array.isArray(dim.data)).toBe(true);
    }

    const goalProps = await callJson<{ status: string }>("datafest_analytics_goal_properties", {
      eventName: "signup",
      period: "last7d",
      filters: { filter_country: "US" },
    });
    expect(goalProps.status).toBe("success");

    const funnelMetrics = await callJson<{ status: string }>("datafest_analytics_funnel", {
      funnelId: seededFunnelId,
      period: "last7d",
    });
    expect(funnelMetrics.status).toBe("success");

    const botSummary = await callJson<{ status: string }>("datafest_bot_traffic_summary", {
      period: "last7d",
    });
    expect(botSummary.status).toBe("success");
    const botPages = await callJson<{ status: string }>("datafest_bot_traffic_pages", {
      period: "last7d",
      limit: 5,
    });
    expect(botPages.status).toBe("success");
    const botUsage = await callJson<{ status: string }>("datafest_bot_traffic_usage", {
      period: "last7d",
    });
    expect(botUsage.status).toBe("success");

    const mentions = await callJson<{ status: string; data: Array<{ text: string }> }>(
      "datafest_mentions_list",
      { period: "last7d", q: "DataFest" },
    );
    expect(mentions.data.length).toBe(1);

    const createdNote = await callJson<{ status: string; data: { id: string; text: string } }>(
      "datafest_notes_create",
      { text: "Released v2 pricing page" },
    );
    expect(createdNote.data.text).toBe("Released v2 pricing page");
    const notesList = await callJson<{ data: Array<{ id: string }> }>("datafest_notes_list");
    expect(notesList.data.some((n) => n.id === createdNote.data.id)).toBe(true);
    await callJson("datafest_notes_update", {
      noteId: createdNote.data.id,
      text: "Released v2.1 pricing",
    });
    await callJson("datafest_notes_delete", {
      noteId: createdNote.data.id,
      confirm: true,
    });

    const websitesList = await callJson<{ data: Array<{ websiteId: string }> }>(
      "datafest_websites_list",
    );
    expect(websitesList.data.length).toBeGreaterThanOrEqual(1);
    const websiteGet = await callJson<{ data: { websiteId: string; domain: string } }>(
      "datafest_websites_get",
    );
    expect(websiteGet.data.domain).toBe("app.example.test");
    await callJson("datafest_websites_update", { name: "Updated Demo App" });

    const createdSite = await callJson<{ data: { websiteId: string; domain: string } }>(
      "datafest_websites_create",
      { domain: "second.example.test", name: "Second Site" },
    );
    expect(createdSite.data.domain).toBe("second.example.test");

    await callJson("datafest_goals_track", {
      visitorId: seededVisitorId,
      name: "demo_requested",
      metadata: { plan: "team" },
    });
    await callJson("datafest_goals_customizations_update", {
      goalName: "demo_requested",
      displayName: "Demo Requested",
      color: "#8dcdff",
    });
    const custList = await callJson<{ data: Record<string, { displayName: string }> }>(
      "datafest_goals_customizations_list",
    );
    expect(custList.data.demo_requested?.displayName).toBe("Demo Requested");
    await callJson("datafest_goals_list", { period: "last7d" });
    await callJson("datafest_goals_customizations_reset", {
      goalName: "demo_requested",
      confirm: true,
    });
    await callJson("datafest_goals_delete_events", {
      name: "demo_requested",
      confirm: true,
    });

    const funnelCreated = await callJson<{ data: { id: string; name: string } }>(
      "datafest_funnels_create",
      {
        name: "MCP Test Funnel",
        steps: [
          { name: "Pricing", kind: "pageview", value: "/pricing" },
          { name: "Signup", kind: "goal", value: "signup" },
        ],
      },
    );
    await callJson("datafest_funnels_list");
    await callJson("datafest_funnels_update", {
      funnelId: funnelCreated.data.id,
      name: "MCP Test Funnel Renamed",
    });
    await callJson("datafest_funnels_delete", {
      funnelId: funnelCreated.data.id,
      confirm: true,
    });

    const alertCreated = await callJson<{ data: { alertId: string } }>("datafest_alerts_create", {
      name: "MCP Spike Alert",
      trigger: "threshold",
      threshold: { metric: "visitors", operator: "gte", value: 100, windowMinutes: 60 },
      destinationType: "email",
      recipients: ["alerts@example.test"],
      message: "Traffic spike",
    });
    await callJson("datafest_alerts_list");
    await callJson("datafest_alerts_update", {
      alertId: alertCreated.data.alertId,
      isEnabled: false,
    });
    await callJson("datafest_alerts_history", { alertId: seededAlertId });
    await callJson("datafest_alerts_delete", {
      alertId: alertCreated.data.alertId,
      confirm: true,
    });

    await callJson("datafest_account_get");
    await callJson("datafest_account_update", { name: "Owner Renamed" });
    await callJson("datafest_integrations_status");

    await callJson("datafest_bot_traffic_settings_get");
    await callJson("datafest_bot_traffic_settings_update", { trackBots: true });

    const accountsRes = await callJson<{
      status: string;
      data: { rows: Array<{ accountId: string }> };
    }>("datafest_accounts_list", { segment: "all", limit: 10 });
    expect(accountsRes.data.rows.length).toBeGreaterThan(0);
    const firstAccountId = accountsRes.data.rows[0]!.accountId;
    const personRes = await callJson<{
      status: string;
      data: { person: { account: { accountId: string } } };
    }>("datafest_person360_get", { accountId: firstAccountId });
    expect(personRes.data.person.account.accountId).toBe(firstAccountId);

    await client.close();
    await server.close();
  });

  test("enforces scopes, mcp/www_authenticate metadata, site-key blocks, AccountsAddon member-vs-viewer role, and privilege-escalation prevention", async () => {
    const httpExec = createMcpHttpExecutor({
      handler,
      store,
      userBridge,
      publicBaseUrl: "https://mcp.datafest.test",
      nowMs: () => baseTime,
    });

    const callAs = async (
      token: string,
      name: string,
      args: Record<string, unknown>,
    ): Promise<{
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
      _meta?: Record<string, unknown>;
    }> => {
      const res = await httpExec(
        new Request("https://mcp.datafest.test/api/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
      );
      expect(res.status).toBe(200);
      const rpc = (await res.json()) as {
        result: {
          isError?: boolean;
          content: Array<{ type: string; text: string }>;
          _meta?: Record<string, unknown>;
        };
      };
      return rpc.result;
    };

    const unpermitted = await callAs(oauthLimitedToken, "datafest_notes_create", {
      websiteId,
      text: "Should fail",
      confirm: true,
      idempotencyKey: "idem-key-12345678",
    });
    expect(unpermitted.isError).toBe(true);
    expect(
      (unpermitted._meta?.["mcp/www_authenticate"] as string[] | undefined)?.[0],
    ).toContain('error="insufficient_scope"');

    const siteKeyAdminRes = await callAs(siteKeyToken, "datafest_notes_list", { websiteId });
    expect(siteKeyAdminRes.isError).toBe(true);
    const siteKeyAccountsRes = await callAs(siteKeyToken, "datafest_accounts_list", { websiteId });
    expect(siteKeyAccountsRes.isError).toBe(true);

    const viewerAccountsRes = await callAs(viewerToken, "datafest_accounts_list", { websiteId });
    expect(viewerAccountsRes.isError).toBe(true);
    expect(viewerAccountsRes.content[0]?.text).toContain("member");

    const memberAccountsRes = await callAs(memberToken, "datafest_accounts_list", { websiteId });
    expect(memberAccountsRes.isError).not.toBe(true);

    const limitedWriteCreator = await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "account",
      websiteIds: [websiteId],
      permissions: ["access-tokens:write", "analytics:read"],
      name: "Escalation Test Creator",
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_...test",
      digest: await digestApiToken("dfst_t_escalation_creator_token_001"),
    });
    expect(limitedWriteCreator.id).toBeTruthy();

    const escalateScope = await callAs(
      "dfst_t_escalation_creator_token_001",
      "datafest_access_tokens_create",
      {
        name: "Escalated",
        permissions: ["websites:write"],
        websiteIds: [websiteId],
        confirm: true,
      },
    );
    expect(escalateScope.isError).toBe(true);
    expect(escalateScope.content[0]?.text).toContain("ceiling");

    const escalateWildcard = await callAs(
      "dfst_t_escalation_creator_token_001",
      "datafest_access_tokens_create",
      {
        name: "Wildcard",
        permissions: ["*"],
        websiteIds: [websiteId],
        confirm: true,
      },
    );
    expect(escalateWildcard.isError).toBe(true);
    expect(escalateWildcard._meta?.code).toBe("invalid_scope");

    const escalateMixedWildcard = await callAs(
      ownerToken,
      "datafest_access_tokens_create",
      {
        name: "Mixed Wildcard",
        permissions: ["analytics:read", "*"],
        websiteIds: [websiteId],
        confirm: true,
      },
    );
    expect(escalateMixedWildcard.isError).toBe(true);
    expect(escalateMixedWildcard._meta?.code).toBe("invalid_scope");
    expect(escalateMixedWildcard.content[0]?.text).toContain("wildcard scope");

    const escalateUnknownScope = await callAs(
      ownerToken,
      "datafest_access_tokens_create",
      {
        name: "Unknown Scope",
        permissions: ["nonexistent:scope"],
        websiteIds: [websiteId],
        confirm: true,
      },
    );
    expect(escalateUnknownScope.isError).toBe(true);
    expect(escalateUnknownScope._meta?.code).toBe("invalid_scope");
    expect(escalateUnknownScope.content[0]?.text).toContain("Unknown or disallowed scope");

    const legacyWildcardToken = `dfst_t_${randomHex(16)}`;
    await store.createApiToken({
      ownerUserId,
      createdByUserId: ownerUserId,
      scope: "account",
      websiteIds: [],
      permissions: ["*"],
      name: "Legacy Wildcard",
      keyPrefix: "dfst_t_",
      displayKey: maskApiToken(legacyWildcardToken),
      digest: await digestApiToken(legacyWildcardToken),
    });
    const legacyWildcardRes = await callAs(legacyWildcardToken, "datafest_analytics_overview", {
      websiteId,
      period: "last7d",
    });
    expect(legacyWildcardRes.isError).toBe(true);
    expect(
      (legacyWildcardRes._meta?.["mcp/www_authenticate"] as string[] | undefined)?.[0],
    ).toContain('error="insufficient_scope"');

    const nonCookieWildcardCaller: ResolvedMcpCaller = {
      token: "dfst_t_synthetic",
      tokenType: "account",
      tokenId: "tok_synthetic",
      ownerUserId,
      createdByUserId: ownerUserId,
      oauthClientId: null,
      oauthConsentId: null,
      websiteId: null,
      websiteIds: [],
      permissions: new Set(["*"]),
      authenticated: true,
    };
    expect(callerHasScope(nonCookieWildcardCaller, "analytics:read")).toBe(false);
    expect(callerHasScope(nonCookieWildcardCaller, "visitors:details")).toBe(false);
    expect(
      assertCallerScopes(nonCookieWildcardCaller, ["analytics:read"], "https://mcp.datafest.test")
        .ok,
    ).toBe(false);

    const cookieWildcardCaller: ResolvedMcpCaller = {
      ...nonCookieWildcardCaller,
      token: null,
      tokenType: "cookie",
      tokenId: null,
    };
    expect(callerHasScope(cookieWildcardCaller, "visitors:details")).toBe(false);
    expect(
      assertCallerScopes(cookieWildcardCaller, ["analytics:read"], "https://mcp.datafest.test").ok,
    ).toBe(false);

    const resolvedCookieCaller = await resolveMcpCaller(
      {
        store,
        auth,
        publicBaseUrl: "https://mcp.datafest.test",
      },
      {
        cookie: ownerCookie,
        requestOrigin: "https://mcp.datafest.test",
        isHttpRequest: true,
        httpMethod: "POST",
        httpOriginHeader: "https://mcp.datafest.test",
      },
    );
    expect(resolvedCookieCaller.authenticated).toBe(true);
    expect(resolvedCookieCaller.tokenType).toBe("cookie");
    expect(resolvedCookieCaller.ownerUserId).toBe(ownerUserId);
    expect(resolvedCookieCaller.permissions.has("*")).toBe(false);
    expect(callerHasScope(resolvedCookieCaller, "analytics:read")).toBe(true);
    expect(callerHasScope(resolvedCookieCaller, "visitors:details")).toBe(true);
    expect(
      assertCallerScopes(resolvedCookieCaller, ["analytics:read"], "https://mcp.datafest.test").ok,
    ).toBe(true);

    const cookieHttpExec = createMcpHttpExecutor({
      handler,
      store,
      auth,
      userBridge,
      defaultWebsiteId: websiteId,
      publicBaseUrl: "https://mcp.datafest.test",
      nowMs: () => baseTime,
    });

    const arbitraryCookieRes = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: "a=1",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(arbitraryCookieRes.status).toBe(401);
    expect(cookieHttpExec.activeSessionCount()).toBe(0);

    const forgedCookieInit = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: "df_session=forged.signature",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "attacker", version: "1.0" },
          },
        }),
      }),
    );
    expect(forgedCookieInit.status).toBe(401);
    expect(cookieHttpExec.activeSessionCount()).toBe(0);

    const noAuthWithDefaultSite = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      }),
    );
    expect(noAuthWithDefaultSite.status).toBe(401);

    const crossOriginCookieRes = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example.test",
          cookie: ownerCookie,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
      }),
    );
    expect(crossOriginCookieRes.status).toBe(401);

    const missingOriginAndFetchSiteCookieRes = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: ownerCookie,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 401, method: "tools/list" }),
      }),
    );
    expect(missingOriginAndFetchSiteCookieRes.status).toBe(401);

    const nullOriginCookieRes = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "null",
          cookie: ownerCookie,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 402, method: "tools/list" }),
      }),
    );
    expect(nullOriginCookieRes.status).toBe(401);

    const crossFetchSiteCookieRes = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "cross-site",
          cookie: ownerCookie,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 403, method: "tools/list" }),
      }),
    );
    expect(crossFetchSiteCookieRes.status).toBe(401);

    const nonJsonCookiePostRes = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "text/plain",
          origin: "https://mcp.datafest.test",
          cookie: ownerCookie,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 404, method: "tools/list" }),
      }),
    );
    expect(nonJsonCookiePostRes.status).toBe(401);

    const sameOriginHeaderOnlyCookieRes = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
          cookie: ownerCookie,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 405, method: "tools/list" }),
      }),
    );
    expect(sameOriginHeaderOnlyCookieRes.status).toBe(200);

    const validCookieListRes = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://mcp.datafest.test",
          cookie: ownerCookie,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list" }),
      }),
    );
    expect(validCookieListRes.status).toBe(200);
    const validCookieListJson = (await validCookieListRes.json()) as {
      result?: { tools?: unknown[] };
    };
    expect(validCookieListJson.result?.tools?.length).toBe(69);

    const validCookieAccountsRes = await cookieHttpExec(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://mcp.datafest.test",
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "datafest_accounts_list", arguments: { websiteId } },
        }),
      }),
    );
    expect(validCookieAccountsRes.status).toBe(200);
    const validCookieAccountsJson = (await validCookieAccountsRes.json()) as {
      result?: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    expect(validCookieAccountsJson.result?.isError).not.toBe(true);
    await cookieHttpExec.close();

    const localStdioServer = createDataFestMcpServer({
      store,
      userBridge,
      defaultWebsiteId: websiteId,
      stdioMode: true,
      nowMs: () => baseTime,
    });
    const [stdioCt, stdioSt] = InMemoryTransport.createLinkedPair();
    const stdioClient = new Client({ name: "local-stdio-client", version: "1.0.0" });
    await Promise.all([stdioClient.connect(stdioCt), localStdioServer.connect(stdioSt)]);
    const stdioTools = await stdioClient.listTools();
    expect(stdioTools.tools.length).toBe(69);
    const stdioCaller = await resolveMcpCaller({ defaultWebsiteId: websiteId, stdioMode: true });
    expect(stdioCaller.authenticated).toBe(true);
    expect(stdioCaller.permissions.has("*")).toBe(false);
    expect(stdioCaller.permissions.has("analytics:read")).toBe(true);
    const httpSpoofStdioCaller = await resolveMcpCaller(
      { defaultWebsiteId: websiteId, stdioMode: true },
      { isHttpRequest: true },
    );
    expect(httpSpoofStdioCaller.authenticated).toBe(false);

    const httpMissingStoreCaller = await resolveMcpCaller(
      { defaultWebsiteId: websiteId },
      { bearerToken: "dfst_t_arbitrary_unverified_1234", isHttpRequest: true },
    );
    expect(httpMissingStoreCaller.authenticated).toBe(false);

    const stdioRemoteCaller = await resolveMcpCaller(
      { defaultWebsiteId: websiteId },
      { bearerToken: "dfst_t_remote_stdio_1234" },
    );
    expect(stdioRemoteCaller.authenticated).toBe(true);
    await stdioClient.close();
    await localStdioServer.close();

    const escalateSite = await callAs(
      "dfst_t_escalation_creator_token_001",
      "datafest_access_tokens_create",
      {
        name: "Cross-Site",
        permissions: ["analytics:read"],
        websiteIds: ["web_unauthorized_999"],
        confirm: true,
      },
    );
    expect(escalateSite.isError).toBe(true);

    await httpExec.close();
  });

  test("redacts visitor PII/URLs when visitors:details is missing and aggregates realtime map to 0.1-deg + country buckets", async () => {
    const httpExec = createMcpHttpExecutor({
      handler,
      store,
      userBridge,
      nowMs: () => baseTime,
    });

    const rpcCall = async (token: string, name: string, args: Record<string, unknown>) => {
      const res = await httpExec(
        new Request("https://mcp.datafest.test/api/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
      );
      const body = (await res.json()) as {
        result: { content: Array<{ type: string; text: string }>; isError?: boolean };
      };
      return parseToolTextJson<Record<string, unknown>>(body.result);
    };

    const searchNoDetails = await rpcCall(noDetailsVisitorToken, "datafest_visitors_search", {
      websiteId,
    });
    const rows = searchNoDetails.data as Array<Record<string, unknown>>;
    const targetRow = rows.find((r) => r.visitorId === seededVisitorId);
    expect(targetRow).toBeDefined();
    expect(targetRow!.lastPath).toBe("/pricing");
    expect(targetRow!.referrer).toBe("https://ref.example.test/landing");
    expect(targetRow!.profile).toBeUndefined();
    expect(targetRow!.adClickIds).toBeUndefined();
    expect(targetRow!.richContext).toBeUndefined();

    const getNoDetails = await rpcCall(noDetailsVisitorToken, "datafest_visitors_get", {
      websiteId,
      visitorId: seededVisitorId,
    });
    const noDetData = getNoDetails.data as Record<string, unknown>;
    expect(noDetData.profile).toBeUndefined();
    expect(noDetData.prediction).toBeUndefined();
    const idObj = noDetData.identity as Record<string, unknown>;
    expect(idObj.lastPath).toBe("/pricing");
    expect(idObj.adClickIds).toBeUndefined();
    expect(typeof idObj.browser).toBe("string");

    const getWithDetails = await rpcCall(fullVisitorToken, "datafest_visitors_get", {
      websiteId,
      visitorId: seededVisitorId,
    });
    const detData = getWithDetails.data as Record<string, unknown>;
    expect((detData.profile as { userId?: string })?.userId).toBe("usr_demo_001");
    expect((detData.identity as { lastPath?: string }).lastPath).toContain("token=secret_query_param");

    const mapNoDetails = await rpcCall(noDetailsVisitorToken, "datafest_analytics_realtime_map", {
      websiteId,
      minutes: 10,
    });
    const noDetMapData = mapNoDetails.data as Record<string, unknown>;
    expect(Array.isArray(noDetMapData.buckets)).toBe(true);
    expect(Array.isArray(noDetMapData.countries)).toBe(true);
    expect(noDetMapData.visitors).toBeUndefined();
    expect(noDetMapData.recentEvents).toBeUndefined();
    const firstBucket = (noDetMapData.buckets as Array<{ latitude: number; longitude: number }>)[0]!;
    expect(Math.round(firstBucket.latitude * 10) / 10).toBe(firstBucket.latitude);
    expect(Math.round(firstBucket.longitude * 10) / 10).toBe(firstBucket.longitude);

    const mapWithDetailsRaw = await rpcCall(fullVisitorToken, "datafest_analytics_realtime_map", {
      websiteId,
      minutes: 10,
      widget: false,
    });
    expect(Array.isArray((mapWithDetailsRaw.data as { visitors?: unknown }).visitors)).toBe(true);

    const mapWithDetailsWidget = await rpcCall(fullVisitorToken, "datafest_analytics_realtime_map", {
      websiteId,
      minutes: 10,
      widget: true,
    });
    const widgetData = mapWithDetailsWidget.data as Record<string, unknown>;
    expect(widgetData.visitors).toBeUndefined();
    expect(widgetData.recentPayments).toBeUndefined();
    expect(Array.isArray(widgetData.buckets)).toBe(true);
    expect(Array.isArray(widgetData.countries)).toBe(true);

    await httpExec.close();
  });

  test("enforces confirm dry-run preview, secret redaction, OAuth confirm + idempotency replay/conflict/secret stripping, and 64 KiB / 1 MiB caps", async () => {
    baseTime += 65_000;
    const server = createDataFestMcpServer({
      handler,
      store,
      userBridge,
      token: ownerToken,
      defaultWebsiteId: websiteId,
      nowMs: () => baseTime,
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "guardrail-owner-client", version: "1.0.0" });
    await Promise.all([client.connect(ct), server.connect(st)]);

    const previewRes = await client.callTool({
      name: "datafest_apikeys_create",
      arguments: { websiteId, name: "Dry Run Key" },
    });
    const previewJson = parseToolTextJson<{
      dryRun: boolean;
      confirmRequired: boolean;
    }>(previewRes);
    expect(previewJson.dryRun).toBe(true);
    expect(previewJson.confirmRequired).toBe(true);
    const keysBefore = parseToolTextJson<{ data: unknown[] }>(
      await client.callTool({ name: "datafest_apikeys_list", arguments: { websiteId } }),
    );
    const countBefore = keysBefore.data.length;

    const mintedKeyRes = await client.callTool({
      name: "datafest_apikeys_create",
      arguments: { websiteId, name: "Live Key", confirm: true },
    });
    const mintedKey = parseToolTextJson<{
      data: { id: string; key: string; displayKey: string };
    }>(mintedKeyRes);
    expect(mintedKey.data.key.startsWith("dfst_k_")).toBe(true);

    const rolledKeyRes = await client.callTool({
      name: "datafest_apikeys_roll",
      arguments: { websiteId, apiKeyId: mintedKey.data.id, confirm: true },
    });
    const rolledKey = parseToolTextJson<{ data: { key: string } }>(rolledKeyRes);
    expect(rolledKey.data.key.startsWith("dfst_k_")).toBe(true);
    expect(rolledKey.data.key).not.toBe(mintedKey.data.key);

    const listedKeys = parseToolTextJson<{
      data: Array<{ id: string; key?: string; displayKey: string }>;
    }>(await client.callTool({ name: "datafest_apikeys_list", arguments: { websiteId } }));
    expect(listedKeys.data.length).toBe(countBefore + 1);
    for (const k of listedKeys.data) {
      expect(k.key).toBeUndefined();
      expect(k.displayKey).toContain("...");
    }

    await client.callTool({
      name: "datafest_apikeys_delete",
      arguments: { websiteId, apiKeyId: mintedKey.data.id, confirm: true },
    });

    const botTokenCreated = parseToolTextJson<{ data: { token: string; displayToken: string } }>(
      await client.callTool({
        name: "datafest_bot_traffic_token_create",
        arguments: { websiteId, confirm: true },
      }),
    );
    expect(botTokenCreated.data.token.startsWith("dfst_b_")).toBe(true);
    const botTokenMeta = parseToolTextJson<{
      data: { configured: boolean; token?: string; displayToken: string };
    }>(await client.callTool({ name: "datafest_bot_traffic_token_get", arguments: { websiteId } }));
    expect(botTokenMeta.data.configured).toBe(true);
    expect(botTokenMeta.data.token).toBeUndefined();

    const botTokenRotated = parseToolTextJson<{ data: { token: string } }>(
      await client.callTool({
        name: "datafest_bot_traffic_token_rotate",
        arguments: { websiteId, confirm: true },
      }),
    );
    expect(botTokenRotated.data.token.startsWith("dfst_b_")).toBe(true);
    expect(botTokenRotated.data.token).not.toBe(botTokenCreated.data.token);
    await client.callTool({
      name: "datafest_bot_traffic_token_delete",
      arguments: { websiteId, confirm: true },
    });

    const inviteRes = parseToolTextJson<{
      data: { id: string; email: string; status: string; invitationToken?: string };
    }>(
      await client.callTool({
        name: "datafest_team_invite",
        arguments: { websiteId, email: "invitee@example.test", role: "viewer" },
      }),
    );
    expect(inviteRes.data.status).toBe("pending");
    expect(inviteRes.data.invitationToken).toBe("[REDACTED]");
    await client.callTool({ name: "datafest_team_list", arguments: { websiteId } });
    const removedInvite = await client.callTool({
      name: "datafest_team_remove",
      arguments: { websiteId, userId: "invitee@example.test", confirm: true },
    });
    expect(removedInvite.isError).not.toBe(true);

    await client.close();
    await server.close();

    const oauthHttp = createMcpHttpExecutor({
      handler,
      store,
      userBridge,
      publicBaseUrl: "https://mcp.datafest.test",
      nowMs: () => baseTime,
    });

    const callOAuth = async (name: string, args: Record<string, unknown>) => {
      const res = await oauthHttp(
        new Request("https://mcp.datafest.test/api/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${oauthAccessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
      );
      return {
        httpStatus: res.status,
        body: (await res.json()) as {
          result?: { isError?: boolean; content: Array<{ type: string; text: string }> };
          error?: { code: number; message: string };
        },
      };
    };

    const missingConfirm = await callOAuth("datafest_notes_create", {
      websiteId,
      text: "OAuth missing confirm",
      idempotencyKey: "oauth-idem-missing-confirm",
    });
    expect(missingConfirm.body.result?.isError).toBe(true);

    const shortIdem = await callOAuth("datafest_notes_create", {
      websiteId,
      text: "OAuth short idem",
      confirm: true,
      idempotencyKey: "short",
    });
    expect(shortIdem.body.result?.isError).toBe(true);

    const firstMint = await callOAuth("datafest_access_tokens_create", {
      name: "OAuth Minted Child",
      permissions: ["analytics:read"],
      websiteIds: [websiteId],
      confirm: true,
      idempotencyKey: "oauth-idem-mint-token-001",
    });
    expect(firstMint.body.result?.isError).not.toBe(true);
    const firstMintJson = parseToolTextJson<{
      data: { id: string; token: string; displayKey: string };
      replayed?: boolean;
    }>(firstMint.body.result!);
    expect(firstMintJson.data.token.startsWith("dfst_t_")).toBe(true);
    expect(firstMintJson.replayed).toBeUndefined();

    const replayMint = await callOAuth("datafest_access_tokens_create", {
      name: "OAuth Minted Child",
      permissions: ["analytics:read"],
      websiteIds: [websiteId],
      confirm: true,
      idempotencyKey: "oauth-idem-mint-token-001",
    });
    expect(replayMint.body.result?.isError).not.toBe(true);
    const replayMintJson = parseToolTextJson<{
      data: { id: string; token: string; displayKey: string };
      replayed?: boolean;
    }>(replayMint.body.result!);
    expect(replayMintJson.replayed).toBe(true);
    expect(replayMintJson.data.id).toBe(firstMintJson.data.id);
    expect(replayMintJson.data.token).toBe("[REDACTED]");

    const listedTokens = parseToolTextJson<{
      data: Array<{ id: string; token?: string; displayKey: string }>;
    }>((await callOAuth("datafest_access_tokens_list", {})).body.result!);
    expect(listedTokens.data.some((t) => t.id === firstMintJson.data.id)).toBe(true);
    for (const tok of listedTokens.data) {
      expect(tok.token).toBeUndefined();
    }

    const conflictMint = await callOAuth("datafest_access_tokens_create", {
      name: "Different Arguments Same Idem Key",
      permissions: ["analytics:read"],
      websiteIds: [websiteId],
      confirm: true,
      idempotencyKey: "oauth-idem-mint-token-001",
    });
    expect(conflictMint.body.result?.isError).toBe(true);
    expect(conflictMint.body.result?.content[0]?.text).toContain("409");

    await callOAuth("datafest_access_tokens_delete", {
      tokenId: firstMintJson.data.id,
      confirm: true,
      idempotencyKey: "oauth-idem-delete-token-001",
    });

    let concurrentHandlerWrites = 0;
    const countingHandler: typeof handler = async (req, meta) => {
      if (new URL(req.url).pathname === "/api/v1/admin/access-tokens" && req.method === "POST") {
        concurrentHandlerWrites += 1;
        await new Promise((r) => setTimeout(r, 20));
      }
      return handler(req, meta);
    };
    const concurrentOAuthHttp = createMcpHttpExecutor({
      handler: countingHandler,
      store,
      userBridge,
      publicBaseUrl: "https://mcp.datafest.test",
      nowMs: () => baseTime,
    });
    const callConcurrentMint = () =>
      concurrentOAuthHttp(
        new Request("https://mcp.datafest.test/api/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${oauthAccessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 99,
            method: "tools/call",
            params: {
              name: "datafest_access_tokens_create",
              arguments: {
                name: "Concurrent OAuth Child",
                permissions: ["analytics:read"],
                websiteIds: [websiteId],
                confirm: true,
                idempotencyKey: "oauth-idem-concurrent-001",
              },
            },
          }),
        }),
      );
    const [concRes1, concRes2] = await Promise.all([callConcurrentMint(), callConcurrentMint()]);
    expect(concRes1.status).toBe(200);
    expect(concRes2.status).toBe(200);
    expect(concurrentHandlerWrites).toBe(1);
    const concBody1 = (await concRes1.json()) as {
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    const concBody2 = (await concRes2.json()) as {
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    const concJson1 = parseToolTextJson<{ data: { id: string; token: string }; replayed?: boolean }>(
      concBody1.result,
    );
    const concJson2 = parseToolTextJson<{ data: { id: string; token: string }; replayed?: boolean }>(
      concBody2.result,
    );
    expect(concJson1.data.id).toBe(concJson2.data.id);
    expect([concJson1.replayed, concJson2.replayed].filter(Boolean)).toHaveLength(1);
    const livePayload = concJson1.replayed ? concJson2 : concJson1;
    const replayedPayload = concJson1.replayed ? concJson1 : concJson2;
    expect(livePayload.data.token.startsWith("dfst_t_")).toBe(true);
    expect(replayedPayload.data.token).toBe("[REDACTED]");
    await callOAuth("datafest_access_tokens_delete", {
      tokenId: concJson1.data.id,
      confirm: true,
      idempotencyKey: "oauth-idem-delete-concurrent-001",
    });

    const crossToolA = concurrentOAuthHttp(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${oauthAccessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 199,
          method: "tools/call",
          params: {
            name: "datafest_access_tokens_create",
            arguments: {
              name: "Cross Tool OAuth Child",
              permissions: ["analytics:read"],
              websiteIds: [websiteId],
              confirm: true,
              idempotencyKey: "oauth-idem-crosstool-001",
            },
          },
        }),
      }),
    );
    const crossToolB = concurrentOAuthHttp(
      new Request("https://mcp.datafest.test/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${oauthAccessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 200,
          method: "tools/call",
          params: {
            name: "datafest_notes_create",
            arguments: {
              websiteId,
              text: "Cross Tool OAuth Race Note",
              confirm: true,
              idempotencyKey: "oauth-idem-crosstool-001",
            },
          },
        }),
      }),
    );
    const [ctResA, ctResB] = await Promise.all([crossToolA, crossToolB]);
    expect(ctResA.status).toBe(200);
    expect(ctResB.status).toBe(200);
    const ctBodyA = (await ctResA.json()) as {
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    const ctBodyB = (await ctResB.json()) as {
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    const crossErrors = [ctBodyA.result, ctBodyB.result].filter((r) => r.isError === true);
    const crossSuccesses = [ctBodyA.result, ctBodyB.result].filter((r) => !r.isError);
    expect(crossErrors).toHaveLength(1);
    expect(crossSuccesses).toHaveLength(1);
    expect(crossErrors[0]!.content[0]!.text).toContain("409");
    await concurrentOAuthHttp.close();

    const oversizedPayload = {
      websiteId,
      exclusions: {
        paths: Array.from({ length: 200 }, (_, i) => `/excluded-long-path-${i}-${"x".repeat(220)}`),
        ips: Array.from({ length: 200 }, (_, i) => `10.0.${i % 250}.${i % 200}`),
        hostnames: Array.from({ length: 200 }, (_, i) => `sub-${i}-${"a".repeat(200)}.example.test`),
      },
    };
    expect(JSON.stringify(oversizedPayload).length).toBeGreaterThan(MCP_MAX_INPUT_BYTES);
    const oversizedHttpRes = await callOAuth("datafest_websites_update", oversizedPayload);
    expect(oversizedHttpRes.httpStatus).toBe(400);
    expect(oversizedHttpRes.body.error?.message).toContain("64 KiB");

    const hugeArray = Array.from({ length: 20_000 }, (_, i) => ({
      index: i,
      payload: "x".repeat(120),
    }));
    const capped = enforceMcpOutputCap({ status: "success", data: hugeArray });
    expect(Buffer.byteLength(capped.text, "utf8")).toBeLessThanOrEqual(MCP_MAX_OUTPUT_BYTES);
    expect((capped.data as { truncated?: boolean }).truncated).toBe(true);

    await oauthHttp.close();
  });
});
