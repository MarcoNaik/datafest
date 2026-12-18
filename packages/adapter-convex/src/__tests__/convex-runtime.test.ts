import { describe, expect, test } from "bun:test";
import { defineSchema, defineTable, httpRouter, anyApi, internalMutationGeneric, internalQueryGeneric } from "convex/server";
import { v } from "convex/values";
import { convexTest } from "convex-test";
import type { ConvexAuthHost, MailerAdapter, OperatorIdentity, UserBridgeAdapter } from "@datafest/core";
import {
  createConvexAnalyticsStore,
  createConvexAuthUserStore,
  createConvexDashboardClient,
  createConvexHttpHandlers,
  createConvexUserBridge,
  defineDataFestConvexFunctions,
  defineDataFestTables,
  resolveConvexTableNames,
} from "../index";
import { createConvexNodeSafeFetch, defineDataFestConvexNodeActions, isPublicRoutableIp } from "../node";

const TEST_ENCRYPTION_KEY = JSON.stringify({
  k1: Buffer.alloc(32, 7).toString("base64"),
});

function makeTestSchema() {
  return defineSchema({
    ...defineDataFestTables({ includeAuthUsers: true }),
    hostUsers: defineTable({
      userId: v.string(),
      email: v.string(),
      name: v.optional(v.union(v.string(), v.null())),
      imageUrl: v.optional(v.union(v.string(), v.null())),
      role: v.string(),
    })
      .index("by_user_id", ["userId"])
      .index("by_email", ["email"]),
    hostAccounts: defineTable({
      accountId: v.string(),
      websiteId: v.string(),
      externalUserId: v.string(),
      displayName: v.string(),
      email: v.string(),
      segment: v.string(),
      paidMinor: v.number(),
      secondaryCount: v.number(),
      registeredAt: v.number(),
    }).index("by_site", ["websiteId"]),
  });
}

function createRuntimeHarness(opts?: {
  nowMs?: () => number;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;
  mailer?: MailerAdapter;
  createMcpHandler?: (ctx: any) => (req: Request, meta?: any) => Promise<Response>;
  userBridge?: UserBridgeAdapter;
  cookielessSalt?: string;
  fxEndpointBase?: string;
}) {
  const schema = makeTestSchema();
  const datafestApi = anyApi.datafest as Record<string, any>;
  const datafestNodeApi = anyApi.datafestNode as Record<string, any>;
  const hostHelpersApi = anyApi.hostHelpers as Record<string, any>;

  const lookupOperatorInternal = internalQueryGeneric({
    args: { userId: v.string() },
    handler: async (ctx, args) => {
      const row = await ctx.db
        .query("hostUsers")
        .withIndex("by_user_id", (q: any) => q.eq("userId", args.userId))
        .first();
      if (!row) return null;
      return {
        userId: row.userId,
        email: row.email,
        name: row.name ?? null,
        imageUrl: row.imageUrl ?? null,
        createdAt: row._creationTime ?? 1,
      } satisfies OperatorIdentity;
    },
  });

  const lookupOperatorsManyInternal = internalQueryGeneric({
    args: { userIds: v.array(v.string()) },
    handler: async (ctx, args) => {
      const out: Record<string, OperatorIdentity> = {};
      for (const userId of args.userIds) {
        const row = await ctx.db
          .query("hostUsers")
          .withIndex("by_user_id", (q: any) => q.eq("userId", userId))
          .first();
        if (row) {
          out[userId] = {
            userId: row.userId,
            email: row.email,
            name: row.name ?? null,
            imageUrl: row.imageUrl ?? null,
            createdAt: row._creationTime ?? 1,
          };
        }
      }
      return out;
    },
  });

  const updateOperatorProfileInternal = internalMutationGeneric({
    args: {
      userId: v.string(),
      name: v.optional(v.union(v.string(), v.null())),
      imageUrl: v.optional(v.union(v.string(), v.null())),
    },
    handler: async (ctx, args) => {
      const row = await ctx.db
        .query("hostUsers")
        .withIndex("by_user_id", (q: any) => q.eq("userId", args.userId))
        .first();
      if (!row) return null;
      const nextName = args.name !== undefined ? args.name : (row.name ?? null);
      const nextImage = args.imageUrl !== undefined ? args.imageUrl : (row.imageUrl ?? null);
      await ctx.db.patch(row._id, { name: nextName, imageUrl: nextImage });
      return {
        userId: row.userId,
        email: row.email,
        name: nextName,
        imageUrl: nextImage,
        createdAt: row._creationTime ?? 1,
      } satisfies OperatorIdentity;
    },
  });

  const listHostAccountsInternal = internalQueryGeneric({
    args: { websiteId: v.string() },
    handler: async (ctx, args) => {
      return await ctx.db
        .query("hostAccounts")
        .withIndex("by_site", (q: any) => q.eq("websiteId", args.websiteId))
        .collect();
    },
  });

  const authHost: ConvexAuthHost = {
    async resolveOperator(ctx) {
      if (ctx.kind === "http") {
        const headerUser = ctx.request.headers.get("x-test-user");
        if (headerUser) {
          return await ctx.runQuery(hostHelpersApi.lookupOperatorInternal, { userId: headerUser });
        }
      }
      const identity = await ctx.convexAuth?.getUserIdentity();
      if (!identity?.subject) {
        return null;
      }
      if (ctx.kind === "query" || ctx.kind === "mutation") {
        const row = await (ctx.db as any)
          .query("hostUsers")
          .withIndex("by_user_id", (q: any) => q.eq("userId", identity.subject))
          .first();
        if (!row) return null;
        return {
          userId: row.userId,
          email: row.email,
          name: row.name ?? null,
          imageUrl: row.imageUrl ?? null,
          createdAt: row._creationTime ?? 1,
        };
      }
      return await ctx.runQuery(hostHelpersApi.lookupOperatorInternal, { userId: identity.subject });
    },
    async readOperatorsFromDb(db, userIds) {
      const out: Record<string, OperatorIdentity> = {};
      for (const userId of userIds) {
        const row = await (db as any)
          .query("hostUsers")
          .withIndex("by_user_id", (q: any) => q.eq("userId", userId))
          .first();
        if (row) {
          out[userId] = {
            userId: row.userId,
            email: row.email,
            name: row.name ?? null,
            imageUrl: row.imageUrl ?? null,
            createdAt: row._creationTime ?? 1,
          };
        }
      }
      return out;
    },
    async getOperatorsByIds(ctx, userIds) {
      return await ctx.runQuery(hostHelpersApi.lookupOperatorsManyInternal, { userIds });
    },
    async updateOperatorProfile(ctx, userId, patch) {
      return await ctx.runMutation(hostHelpersApi.updateOperatorProfileInternal, {
        userId,
        name: patch.name,
        imageUrl: patch.imageUrl,
      });
    },
  };

  const userBridge =
    opts?.userBridge ??
    createConvexUserBridge({
    scopeToWebsite: () => true,
    async resolveOverview({ actionCtx, query }) {
      const rows = (await actionCtx.runQuery(hostHelpersApi.listHostAccountsInternal, {
        websiteId: query.websiteId,
      })) as any[];
      const paid = rows.filter((r) => r.segment === "paid").length;
      const free = rows.length - paid;
      return {
        totals: {
          registered: rows.length,
          paid,
          active: rows.length,
          free,
          secondaryCount: rows.reduce((s, r) => s + Number(r.secondaryCount ?? 0), 0),
        },
        series: [],
      };
    },
    async resolveAccounts({ actionCtx, query }) {
      const rows = (await actionCtx.runQuery(hostHelpersApi.listHostAccountsInternal, {
        websiteId: query.websiteId,
      })) as any[];
      return rows.map((r) => ({
        accountId: r.accountId,
        websiteId: r.websiteId,
        externalUserId: r.externalUserId,
        displayName: r.displayName,
        email: r.email,
        segment: r.segment,
        statusLabel: r.segment === "paid" ? "Paid" : "Free",
        statusTone: r.segment === "paid" ? ("success" as const) : ("muted" as const),
        paidMinor: r.paidMinor,
        currency: "USD",
        paymentCount: r.segment === "paid" ? 1 : 0,
        secondaryCount: r.secondaryCount,
        registeredAt: r.registeredAt,
        lastSeenAt: r.registeredAt,
        visitorIds: [],
        customFields: {},
      }));
    },
    async resolvePerson360({ actionCtx, query }) {
      const rows = (await actionCtx.runQuery(hostHelpersApi.listHostAccountsInternal, {
        websiteId: query.websiteId,
      })) as any[];
      const found = rows.find((r) => r.accountId === query.accountId || r.email === query.email);
      if (!found) return null;
      return {
        account: {
          accountId: found.accountId,
          websiteId: found.websiteId,
          externalUserId: found.externalUserId,
          displayName: found.displayName,
          email: found.email,
          segment: found.segment,
          statusLabel: found.segment === "paid" ? "Paid" : "Free",
          statusTone: found.segment === "paid" ? ("success" as const) : ("muted" as const),
          paidMinor: found.paidMinor,
          currency: "USD",
          paymentCount: found.segment === "paid" ? 1 : 0,
          registeredAt: found.registeredAt,
          lastSeenAt: found.registeredAt,
          visitorIds: [],
          customFields: {},
        },
      };
    },
    async resolveVisitorAccounts({ actionCtx, query }) {
      const rows = (await actionCtx.runQuery(hostHelpersApi.listHostAccountsInternal, {
        websiteId: query.websiteId,
      })) as any[];
      const out: Record<string, any> = {};
      if (rows[0]) {
        for (const vid of query.visitorIds) {
          out[vid] = {
            accountId: rows[0].accountId,
            displayName: rows[0].displayName,
            email: rows[0].email,
            segment: rows[0].segment,
          };
        }
      }
      return out;
    },
  });

  const funcs = defineDataFestConvexFunctions({
    authHost,
    userBridge,
    includeAuthUsers: true,
    encryptionKeys: TEST_ENCRYPTION_KEY,
    mailer: opts?.mailer,
    nowMs: opts?.nowMs,
    internalFunctions: {
      storeReadPage: datafestApi.storeReadPage,
      storeGetById: datafestApi.storeGetById,
      storeMutate: datafestApi.storeMutate,
      storeReadBatch: datafestApi.storeReadBatch,
      saveAlertInternal: datafestApi.saveAlertInternal,
      updateDeliveryStatusInternal: datafestApi.updateDeliveryStatusInternal,
      recordDeliveryIdempotentInternal: datafestApi.recordDeliveryIdempotentInternal,
      upsertDailyRollupsInternal: datafestApi.upsertDailyRollupsInternal,
      ingestBatchInternal: datafestApi.ingestBatchInternal,
      deleteWebsiteChunkInternal: datafestApi.deleteWebsiteChunkInternal,
      updateMemberSnapshotsInternal: datafestApi.updateMemberSnapshotsInternal,
      purgeExpiredAuthSessionsInternal: datafestApi.purgeExpiredAuthSessionsInternal,
      listWebsitesInternal: datafestApi.listWebsitesInternal,
      listDirtyRollupDaysInternal: datafestApi.listDirtyRollupDaysInternal,
      compactDirtyRollupDayInternal: datafestApi.compactDirtyRollupDayInternal,
      advanceRollupWatermarkInternal: datafestApi.advanceRollupWatermarkInternal,
      evaluateAlertsForWebsiteInternal: datafestApi.evaluateAlertsForWebsiteInternal,
    },
    nodeInternalFunctions: {
      verifyWebhookUrl: datafestNodeApi.verifyWebhookUrl,
      safeFetch: datafestNodeApi.safeFetch,
      dispatchWebhook: datafestNodeApi.dispatchWebhook,
      dispatchEmail: datafestNodeApi.dispatchEmail,
    },
  });

  const nodeFuncs = defineDataFestConvexNodeActions({
    authHost,
    encryptionKeys: TEST_ENCRYPTION_KEY,
    mailer: opts?.mailer,
    dnsLookup: opts?.dnsLookup,
    nowMs: opts?.nowMs,
    internalFunctions: {
      storeReadPage: datafestApi.storeReadPage,
      storeGetById: datafestApi.storeGetById,
      storeMutate: datafestApi.storeMutate,
      storeReadBatch: datafestApi.storeReadBatch,
      saveAlertInternal: datafestApi.saveAlertInternal,
      updateDeliveryStatusInternal: datafestApi.updateDeliveryStatusInternal,
    },
  });

  const http = httpRouter();
  const httpHandlers = createConvexHttpHandlers({
    functions: {
      liveRealtime: datafestApi.liveRealtime,
      listNotes: datafestApi.listNotes,
      listAlerts: datafestApi.listAlerts,
      listWebsites: datafestApi.listWebsites,
    },
    authHost,
    userBridge,
    includeAuthUsers: true,
    encryptionKeys: TEST_ENCRYPTION_KEY,
    cookielessSalt: opts?.cookielessSalt,
    fxEndpointBase: opts?.fxEndpointBase,
    mailer: opts?.mailer,
    nowMs: opts?.nowMs,
    internalFunctions: {
      storeReadPage: datafestApi.storeReadPage,
      storeGetById: datafestApi.storeGetById,
      storeMutate: datafestApi.storeMutate,
      storeReadBatch: datafestApi.storeReadBatch,
      updateMemberSnapshotsInternal: datafestApi.updateMemberSnapshotsInternal,
    },
    ...(opts?.createMcpHandler ? { createMcpHandler: opts.createMcpHandler } : {}),
    nodeInternalFunctions: {
      verifyWebhookUrl: datafestNodeApi.verifyWebhookUrl,
      safeFetch: datafestNodeApi.safeFetch,
      dispatchWebhook: datafestNodeApi.dispatchWebhook,
      dispatchEmail: datafestNodeApi.dispatchEmail,
    },
    scriptAssets: {
      "script.js": "console.log('datafest-mock-script-asset');".repeat(8),
      "script.hash.js": "console.log('datafest-mock-hash-script-asset');".repeat(8),
      "script.cookieless.js": "console.log('datafest-mock-cookieless-script-asset');".repeat(8),
    },
  });
  httpHandlers.registerRoutes(http);

  const t = convexTest(schema, {
    "./_generated/server.js": async () => ({}),
    "./datafest.ts": async () => funcs,
    "./datafestNode.ts": async () => nodeFuncs,
    "./hostHelpers.ts": async () => ({
      lookupOperatorInternal,
      lookupOperatorsManyInternal,
      updateOperatorProfileInternal,
      listHostAccountsInternal,
    }),
    "./http.ts": async () => ({ default: http }),
  });

  return { t, datafestApi, datafestNodeApi };
}

describe("@datafest/adapter-convex runtime", () => {
  test("executes partitioned QueryCtx/MutationCtx/ActionCtx, notes snapshot hydration, team redaction, tokens, integrations, and rollups compaction", async () => {
    let fakeNow = Date.UTC(2025, 4, 15, 12, 0, 0);
    const sentEmails: Array<{ to: string | string[]; subject: string; text: string }> = [];
    const { t, datafestApi } = createRuntimeHarness({
      nowMs: () => fakeNow,
      mailer: {
        supportsIsolate: false,
        async sendEmail(input) {
          sentEmails.push({ to: input.to, subject: input.subject, text: input.text });
          return { providerMessageId: "msg_test_1" };
        },
      },
    });

    await t.run(async (ctx) => {
      await ctx.db.insert("hostUsers", {
        userId: "user_owner",
        email: "owner@example.test",
        name: "Owner Initial",
        imageUrl: null,
        role: "owner",
      });
      await ctx.db.insert("hostUsers", {
        userId: "user_viewer",
        email: "viewer@example.test",
        name: "Viewer Person",
        imageUrl: null,
        role: "viewer",
      });
    });

    const ownerCtx = t.withIdentity({ subject: "user_owner" });
    const viewerCtx = t.withIdentity({ subject: "user_viewer" });

    const unauthSession = await t.query(datafestApi.getSessionStatus, {});
    expect(unauthSession.authenticated).toBe(false);

    const created = await ownerCtx.mutation(datafestApi.createWebsite, {
      domain: "example.test",
      name: "Example Site",
      timezone: "UTC",
      currency: "USD",
    });
    expect(created.domain).toBe("example.test");
    const websiteId = created.websiteId as string;

    await ownerCtx.mutation(datafestApi.updatePreferences, {
      websiteId,
      patch: { theme: "dark", primaryGoal: "signup" },
    });
    const shareRes = await ownerCtx.mutation(datafestApi.rotatePublicShareToken, { websiteId });
    expect(typeof shareRes.plaintext).toBe("string");

    await ownerCtx.mutation(datafestApi.saveGoalDefinitions, {
      websiteId,
      definitions: [{ eventName: "signup", displayName: "Signup", color: "#10b981" }],
    });
    const afterReset = await ownerCtx.mutation(datafestApi.resetGoalDefinition, {
      websiteId,
      eventName: "signup",
    });
    expect(JSON.parse(afterReset.goalDefinitionsJson)).toEqual({});

    await ownerCtx.mutation(datafestApi.saveFunnels, {
      websiteId,
      funnels: [
        {
          id: "f1",
          name: "Signup Funnel",
          steps: [
            { name: "Landing", kind: "pageview", value: "/" },
            { name: "Signup", kind: "goal", value: "signup" },
          ],
        },
      ],
    });
    const funnels = await ownerCtx.query(datafestApi.listFunnels, { websiteId });
    expect(funnels).toHaveLength(1);

    const noteTimestamp = Date.UTC(2025, 4, 15, 9, 0, 0);
    await ownerCtx.mutation(datafestApi.createNote, {
      websiteId,
      text: "Launch release",
      timestamp: noteTimestamp,
    });

    await ownerCtx.action(datafestApi.inviteTeamMember, {
      websiteId,
      email: "viewer@example.test",
      role: "viewer",
    });
    expect(sentEmails.length).toBe(1);
    const inviteTokenMatch = sentEmails[0]!.text.match(/token:\s*([^\s]+)/i);
    expect(inviteTokenMatch?.[1]).toBeTruthy();

    const accepted = await viewerCtx.mutation(datafestApi.acceptTeamInvitation, {
      token: inviteTokenMatch![1]!,
    });
    expect(accepted.role).toBe("viewer");

    const membersAsViewer = await viewerCtx.query(datafestApi.listTeamMembers, { websiteId });
    const ownerEntryAsViewer = membersAsViewer.find((m: any) => m.userId === "user_owner");
    expect(ownerEntryAsViewer?.email).toBe("");
    const viewerEntryAsViewer = membersAsViewer.find((m: any) => m.userId === "user_viewer");
    expect(viewerEntryAsViewer?.email).toBe("viewer@example.test");

    await ownerCtx.action(datafestApi.updateAccountProfile, {
      name: "Owner Updated",
      imageUrl: "https://example.test/avatar.png",
    });
    const notesAfterProfile = await ownerCtx.query(datafestApi.listNotes, { websiteId });
    expect(notesAfterProfile[0]?.authorName).toBe("Owner Updated");

    const tokCreated = await ownerCtx.mutation(datafestApi.createApiToken, {
      websiteId,
      scope: "website",
      name: "CI Reader",
      permissions: ["analytics:read"],
    });
    expect(tokCreated.plaintext.startsWith("dfst_k_")).toBe(true);
    const tokenBundle = await ownerCtx.query(datafestApi.listApiTokens, { websiteId });
    expect(tokenBundle.siteKeys).toHaveLength(1);
    expect(tokenBundle.siteKeys[0]?.id).toBe(tokCreated.token.id);
    expect(tokenBundle.siteKeys.some((k: any) => k.name === "CI Reader")).toBe(true);
    expect((tokenBundle.siteKeys[0] as any).digest).toBeUndefined();

    await ownerCtx.mutation(datafestApi.rotateSiteApiKey, {
      websiteId,
      tokenId: tokCreated.token.id,
    });
    await ownerCtx.mutation(datafestApi.updateApiTokenPermissions, {
      websiteId,
      tokenId: tokCreated.token.id,
      permissions: ["analytics:read", "goals:write"],
    });
    await ownerCtx.mutation(datafestApi.revokeApiToken, {
      websiteId,
      tokenId: tokCreated.token.id,
    });

    await ownerCtx.mutation(datafestApi.saveBotTrafficSettings, {
      websiteId,
      patch: { trackBots: true, showBotTraffic: true },
    });
    const botSettings = await ownerCtx.query(datafestApi.getBotTrafficSettings, { websiteId });
    expect(botSettings.showBotTraffic).toBe(true);
    const botTok = await ownerCtx.mutation(datafestApi.createBotTrafficToken, { websiteId });
    expect(botTok.plaintext.startsWith("dfst_b_")).toBe(true);
    await ownerCtx.mutation(datafestApi.rotateBotTrafficToken, { websiteId });
    const botStatus = await ownerCtx.query(datafestApi.getBotTrafficToken, { websiteId });
    expect(botStatus.configured).toBe(true);
    await ownerCtx.mutation(datafestApi.deleteBotTrafficToken, { websiteId });

    await ownerCtx.action(datafestApi.connectIntegration, {
      websiteId,
      provider: "plausible",
      credentials: { apiKey: "secret_key_123" },
    });
    const integrations = await ownerCtx.query(datafestApi.listIntegrations, { websiteId });
    expect(integrations).toHaveLength(1);
    expect((integrations[0] as any).credentialsEncryptedJson).toBeUndefined();
    const payments = await ownerCtx.query(datafestApi.listPaymentIntegrations, { websiteId });
    expect(payments).toHaveLength(0);
    await ownerCtx.mutation(datafestApi.disconnectIntegration, { websiteId, provider: "plausible" });

    const yesterdayMs = Date.UTC(2025, 4, 14, 10, 0, 0);
    await t.mutation(datafestApi.ingestBatchInternal, {
      batch: {
        websiteId,
        events: [
          {
            eventKey: "ev_pv_1",
            kind: "pageview",
            name: "pageview",
            source: "browser",
            occurredAt: yesterdayMs,
            receivedAt: yesterdayMs,
            visitorId: "vis_1",
            sessionId: "sess_1",
            visitOrdinal: 1,
            hostname: "example.test",
            path: "/",
            channel: "direct",
          },
          {
            eventKey: "ev_goal_1",
            kind: "goal",
            name: "signup",
            source: "public_api",
            occurredAt: yesterdayMs + 1000,
            receivedAt: yesterdayMs + 1000,
            visitorId: "vis_1",
            sessionId: "sess_1",
            visitOrdinal: 1,
            hostname: "example.test",
            path: "/",
            channel: "direct",
          },
          {
            eventKey: "ev_pv_now",
            kind: "pageview",
            name: "pageview",
            source: "browser",
            occurredAt: fakeNow - 45_000,
            receivedAt: fakeNow - 45_000,
            visitorId: "vis_1",
            sessionId: "sess_2",
            visitOrdinal: 2,
            hostname: "example.test",
            path: "/checkout",
            channel: "direct",
          },
          {
            eventKey: "ev_pay_1",
            kind: "capture",
            name: "payment",
            source: "payment_webhook",
            occurredAt: yesterdayMs + 2000,
            receivedAt: yesterdayMs + 2000,
            visitorId: "vis_1",
            sessionId: "sess_1",
            visitOrdinal: 1,
            hostname: "example.test",
            path: "/checkout",
            channel: "direct",
            paymentProvider: "stripe",
            paymentId: "pay_1",
            amountMinor: 2500,
            currency: "USD",
            siteAmountMinor: 2500,
            siteCurrency: "USD",
            conversionEligible: true,
          },
        ],
      },
    });

    const realtime = await ownerCtx.query(datafestApi.liveRealtime, {
      websiteId,
      minutesAgo: 60,
      nowMs: fakeNow,
    });
    expect(realtime.visitors.length).toBeGreaterThanOrEqual(1);
    expect(realtime.events.length).toBeGreaterThanOrEqual(1);

    const report = await ownerCtx.action(datafestApi.queryReportWindow, {
      websiteId,
      query: {
        websiteId,
        startAt: yesterdayMs - 86_400_000,
        endAtExclusive: fakeNow + 60_000,
        timezone: "UTC",
        currency: "USD",
        interval: "day",
      },
    });
    expect(report.summary.visitors).toBe(1);
    expect(report.summary.grossMinor).toBe(2500);

    const summary = await ownerCtx.action(datafestApi.getDailySummary, {
      websiteId,
      from: "2025-05-14",
      through: "2025-05-15",
    });
    expect(summary.totals.visitors).toBe(1);

    const visitors = await ownerCtx.action(datafestApi.queryVisitors, {
      websiteId,
      query: {
        websiteId,
        timezone: "UTC",
        currency: "USD",
        limit: 10,
        offset: 0,
      },
    });
    expect(visitors.total).toBe(1);

    const journey = await ownerCtx.action(datafestApi.getVisitorJourney, {
      websiteId,
      visitorId: "vis_1",
    });
    expect(journey.visitor.visitorId).toBe("vis_1");

    const activity = await ownerCtx.action(datafestApi.queryVisitorActivity, {
      websiteId,
      query: {
        visitorId: "vis_1",
        startAt: yesterdayMs - 86_400_000,
        endAtExclusive: fakeNow + 60_000,
        timezone: "UTC",
      },
    });
    expect(activity.visitorId).toBe("vis_1");

    const timelines = await ownerCtx.action(datafestApi.queryVisitorTimelines, {
      websiteId,
      visitorIds: ["vis_1"],
    });
    expect(timelines.vis_1).toBeTruthy();

    await t.action(datafestApi.compactDirtyRollups, { websiteId, nowMs: fakeNow });

    await ownerCtx.action(datafestApi.softDeleteGoals, {
      websiteId,
      name: "signup",
    });
    const dirtyBefore = await t.query(datafestApi.listDirtyRollupDaysInternal, { websiteId });
    expect(dirtyBefore).toContain("2025-05-14");

    await t.action(datafestApi.compactDirtyRollups, { websiteId, nowMs: fakeNow });
    const dirtyAfter = await t.query(datafestApi.listDirtyRollupDaysInternal, { websiteId });
    expect(dirtyAfter).toHaveLength(0);

    const websitesAfterCompact = await ownerCtx.query(datafestApi.listWebsites, {});
    expect(websitesAfterCompact[0]?.rollupCompactedBeforeAt).toBe(Date.UTC(2025, 4, 15, 0, 0, 0));

    const postCompactReport = await ownerCtx.action(datafestApi.queryReportWindow, {
      websiteId,
      query: {
        websiteId,
        startAt: yesterdayMs - 86_400_000,
        endAtExclusive: fakeNow + 60_000,
        timezone: "UTC",
        currency: "USD",
        interval: "day",
      },
    });
    expect(postCompactReport.summary.visitors).toBe(1);
    expect(postCompactReport.summary.grossMinor).toBe(2500);

    await t.run(async (ctx) => {
      await ctx.db.insert("hostAccounts", {
        accountId: "acc_1",
        websiteId,
        externalUserId: "ext_1",
        displayName: "Acme Corp",
        email: "founder@acme.test",
        segment: "paid",
        paidMinor: 2500,
        secondaryCount: 3,
        registeredAt: yesterdayMs,
      });
    });

    await expect(
      viewerCtx.action(datafestApi.getAccountsOverview, {
        websiteId,
        query: {
          websiteId,
          startAt: yesterdayMs - 86_400_000,
          endAtExclusive: fakeNow + 60_000,
          timezone: "UTC",
        },
      }),
    ).rejects.toThrow();
    await expect(
      viewerCtx.action(datafestApi.listAccounts, {
        websiteId,
        query: { websiteId, limit: 10, offset: 0 },
      }),
    ).rejects.toThrow();

    const accountsOverview = await ownerCtx.action(datafestApi.getAccountsOverview, {
      websiteId,
      query: {
        websiteId,
        startAt: yesterdayMs - 86_400_000,
        endAtExclusive: fakeNow + 60_000,
        timezone: "UTC",
      },
    });
    expect(accountsOverview.totals.registered).toBe(1);

    const accountsList = await ownerCtx.action(datafestApi.listAccounts, {
      websiteId,
      query: { websiteId, limit: 10, offset: 0 },
    });
    expect(accountsList.rows[0]?.accountId).toBe("acc_1");

    await t.run(async (ctx) => {
      const visitorDoc = await (ctx.db as any)
        .query("dfVisitors")
        .withIndex("by_site_visitor", (q: any) => q.eq("websiteId", websiteId).eq("visitorId", "vis_1"))
        .first();
      if (visitorDoc) {
        await (ctx.db as any).patch(visitorDoc._id, {
          externalUserId: "ext_1",
          identifiedAt: yesterdayMs,
        });
      }
    });

    const lookupViewer = await viewerCtx.action(datafestApi.lookupVisitorAccounts, {
      websiteId,
      visitorIds: ["vis_1"],
    });
    expect(lookupViewer.vis_1?.accountId).toBe("acc_1");
    expect(lookupViewer.vis_1?.email).toBeNull();

    const lookupOwner = await ownerCtx.action(datafestApi.lookupVisitorAccounts, {
      websiteId,
      visitorIds: ["vis_1"],
    });
    expect(lookupOwner.vis_1?.email).toBe("founder@acme.test");

    const imported = await ownerCtx.action(datafestApi.startImport, {
      websiteId,
      source: "csv",
      payloadJson: "timestamp,path,visitor_id\n2025-05-13T10:00:00Z,/imported,vis_csv_1\n",
    });
    expect(imported).toBeTruthy();
    const imports = await ownerCtx.query(datafestApi.listImports, { websiteId });
    expect(imports.length).toBeGreaterThanOrEqual(1);
    if (imports[0]?.id) {
      await ownerCtx.action(datafestApi.deleteImportRunData, {
        websiteId,
        importRunId: imports[0].id,
      });
    }

    const rescaled = await ownerCtx.action(datafestApi.updateWebsite, {
      websiteId,
      patch: { name: "Renamed Site" },
    });
    expect(rescaled.name).toBe("Renamed Site");

    await t.mutation(datafestApi.purgeExpiredAuthSessions, { nowMs: fakeNow + 10_000 });
    const digestRes = await t.action(datafestApi.runScheduledReports, {
      websiteId,
      kind: "weekly_report",
      recipients: ["digest@example.test"],
      nowMs: fakeNow,
    });
    expect(digestRes.results[0]?.status).toBe("sent");
    expect(
      sentEmails.some((e) => (Array.isArray(e.to) ? e.to : [e.to]).includes("digest@example.test")),
    ).toBe(true);

    await ownerCtx.mutation(datafestApi.removeTeamMember, {
      websiteId,
      userIdOrEmail: "viewer@example.test",
    });
    await ownerCtx.action(datafestApi.deleteWebsite, { websiteId });
    const websitesAfterDelete = await ownerCtx.query(datafestApi.listWebsites, {});
    expect(websitesAfterDelete).toHaveLength(0);
  }, 15_000);

  test("enforces Node SSRF protections, saveAlert encryption, dispatchWebhook/dispatchEmail status updates", async () => {
    const sentEmails: Array<{ to: string | string[]; subject: string }> = [];
    const { t, datafestApi, datafestNodeApi } = createRuntimeHarness({
      dnsLookup: async (hostname) => {
        if (hostname === "rebind.example.test") {
          return [{ address: "10.20.30.40", family: 4 }];
        }
        return [{ address: "93.184.216.34", family: 4 }];
      },
      mailer: {
        supportsIsolate: false,
        async sendEmail(input) {
          sentEmails.push({ to: input.to, subject: input.subject });
          return { providerMessageId: "email_ok_99" };
        },
      },
    });

    expect(isPublicRoutableIp("93.184.216.34")).toBe(true);
    expect(isPublicRoutableIp("127.0.0.1")).toBe(false);
    expect(isPublicRoutableIp("10.0.0.1")).toBe(false);
    expect(isPublicRoutableIp("172.16.0.5")).toBe(false);
    expect(isPublicRoutableIp("192.168.1.10")).toBe(false);
    expect(isPublicRoutableIp("169.254.169.254")).toBe(false);
    expect(isPublicRoutableIp("100.64.0.1")).toBe(false);
    expect(isPublicRoutableIp("::1")).toBe(false);
    expect(isPublicRoutableIp("fc00::1")).toBe(false);
    expect(isPublicRoutableIp("fe80::1")).toBe(false);
    expect(isPublicRoutableIp("::ffff:127.0.0.1")).toBe(false);

    for (const badUrl of [
      "http://hooks.example.test/webhook",
      "https://localhost/webhook",
      "https://127.0.0.1/webhook",
      "https://10.0.0.5/webhook",
      "https://169.254.169.254/latest",
      "https://172.16.1.2/webhook",
      "https://192.168.0.1/webhook",
      "https://100.64.1.2/webhook",
      "https://[::1]/webhook",
      "https://[fc00::1]/webhook",
      "https://[::ffff:127.0.0.1]/webhook",
      "https://rebind.example.test/webhook",
    ]) {
      const check = await t.action(datafestNodeApi.verifyWebhookUrl, { url: badUrl });
      expect(check.ok).toBe(false);
    }

    const okCheck = await t.action(datafestNodeApi.verifyWebhookUrl, {
      url: "https://hooks.example.test/webhook",
    });
    expect(okCheck.ok).toBe(true);
    expect(okCheck.addresses).toEqual(["93.184.216.34"]);

    await t.run(async (ctx) => {
      await ctx.db.insert("hostUsers", {
        userId: "user_owner",
        email: "owner@example.test",
        name: "Owner",
        role: "owner",
      });
    });
    const ownerCtx = t.withIdentity({ subject: "user_owner" });
    const site = await ownerCtx.mutation(datafestApi.createWebsite, {
      domain: "alerts.example.test",
    });

    await expect(
      ownerCtx.action(datafestNodeApi.saveAlert, {
        websiteId: site.websiteId,
        input: {
          websiteId: site.websiteId,
          alertId: "alert_bad",
          name: "Bad Webhook",
          trigger: "capture",
          destinationType: "webhook",
          webhookUrl: "https://127.0.0.1/hook",
          message: "Payment captured",
          enabled: true,
        },
      }),
    ).rejects.toThrow();

    const saved = await ownerCtx.action(datafestNodeApi.saveAlert, {
      websiteId: site.websiteId,
      input: {
        websiteId: site.websiteId,
        alertId: "alert_good",
        name: "Stripe Webhook",
        trigger: "capture",
        destinationType: "webhook",
        webhookUrl: "https://hooks.example.test/webhook",
        webhookSecret: "whsec_super_secret",
        message: "Payment captured",
        enabled: true,
      },
    });
    expect(saved.alertId).toBe("alert_good");
    expect(saved.hasWebhookSecret).toBe(true);

    const listedAlerts = await ownerCtx.query(datafestApi.listAlerts, {
      websiteId: site.websiteId,
    });
    expect(listedAlerts.alerts).toHaveLength(1);
    expect((listedAlerts.alerts[0] as any).webhookSecretEncrypted).toBeUndefined();

    const rec = await t.mutation(datafestApi.recordDeliveryIdempotentInternal, {
      delivery: {
        websiteId: site.websiteId,
        dedupKey: "dedup_node_1",
        kind: "alert",
        alertId: "alert_good",
        alertName: "Stripe Webhook",
        recipient: "ops@example.test",
        subject: "Test",
        body: "Hello",
        status: "pending",
        triggeredAt: Date.now(),
      },
    });
    const emailRes = await t.action(datafestNodeApi.dispatchEmail, {
      to: "ops@example.test",
      subject: "Test",
      text: "Hello",
      deliveryId: rec.delivery.id,
    });
    expect(emailRes.skipped).toBe(false);
    expect(emailRes.providerMessageId).toBe("email_ok_99");
    expect(sentEmails).toHaveLength(1);

    const badWebhookRec = await t.mutation(datafestApi.recordDeliveryIdempotentInternal, {
      delivery: {
        websiteId: site.websiteId,
        dedupKey: "dedup_node_2",
        kind: "alert",
        alertId: "alert_good",
        alertName: "Stripe Webhook",
        recipient: "https://127.0.0.1/hook",
        subject: "Webhook",
        body: "{}",
        status: "pending",
        triggeredAt: Date.now(),
      },
    });
    const hookRes = await t.action(datafestNodeApi.dispatchWebhook, {
      url: "https://127.0.0.1/hook",
      headers: {},
      body: "{}",
      deliveryId: badWebhookRec.delivery.id,
    });
    expect(hookRes.ok).toBe(false);

    const alertsAndDeliveries = await ownerCtx.query(datafestApi.listAlerts, {
      websiteId: site.websiteId,
    });
    expect(alertsAndDeliveries.counts.sent).toBe(1);
    expect(alertsAndDeliveries.counts.failed).toBe(1);
  });

  test("serves Convex HTTP endpoints via httpRouter, tracking script, ingestion, and AccountsAddon", async () => {
    const { t, datafestApi } = createRuntimeHarness();
    await t.run(async (ctx) => {
      await ctx.db.insert("hostUsers", {
        userId: "user_http_owner",
        email: "httpowner@example.test",
        name: "HTTP Owner",
        role: "owner",
      });
    });

    const ownerCtx = t.withIdentity({ subject: "user_http_owner" });
    const site = await ownerCtx.mutation(datafestApi.createWebsite, {
      domain: "http-site.test",
    });

    await t.run(async (ctx) => {
      await ctx.db.insert("hostAccounts", {
        accountId: "acc_http_1",
        websiteId: site.websiteId,
        externalUserId: "ext_http_1",
        displayName: "HTTP Customer",
        email: "customer@http-site.test",
        segment: "paid",
        paidMinor: 4900,
        secondaryCount: 2,
        registeredAt: Date.now(),
      });
    });

    const scriptRes = await t.fetch("/js/script.js");
    expect(scriptRes.status).toBe(200);
    const scriptText = await scriptRes.text();
    expect(scriptText.length).toBeGreaterThan(200);

    const ingestRes = await t.fetch("/api/events", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-website-id": site.websiteId,
        origin: "https://http-site.test",
      },
      body: JSON.stringify({
        type: "pageview",
        websiteId: site.websiteId,
        hostname: "http-site.test",
        url: "https://http-site.test/pricing",
        visitorId: "vis_http_1",
        sessionId: "sess_http_1",
      }),
    });
    expect(ingestRes.status).toBeLessThan(300);

    const websitesRes = await t.fetch("/api/dashboard/websites", {
      headers: {
        "x-test-user": "user_http_owner",
      },
    });
    expect(websitesRes.status).toBe(200);
    const websitesJson = await websitesRes.json();
    expect(Array.isArray(websitesJson.websites ?? websitesJson)).toBe(true);

    const accountsRes = await t.fetch(
      `/api/dashboard/websites/${site.websiteId}/accounts/overview?period=7d`,
      {
        headers: {
          "x-test-user": "user_http_owner",
        },
      },
    );
    expect(accountsRes.status).toBe(200);
    const accountsJson = await accountsRes.json();
    expect(accountsJson.totals.registered).toBe(1);
  });

  test("wires ConvexDashboardClient across Query/Mutation/Action and watchQuery subscriptions", async () => {
    const { t, datafestApi, datafestNodeApi } = createRuntimeHarness({
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("hostUsers", {
        userId: "user_react_owner",
        email: "react@example.test",
        name: "React Owner",
        role: "owner",
      });
    });

    const ownerCtx = t.withIdentity({ subject: "user_react_owner" });
    const dispatches: Array<{ kind: "query" | "mutation" | "action"; ref: unknown }> = [];
    const watchCallbacks = new Set<() => void>();
    let cachedRealtime: any = undefined;

    const fakeReactClient = {
      query(ref: any, args: any) {
        dispatches.push({ kind: "query", ref });
        return ownerCtx.query(ref, args);
      },
      mutation(ref: any, args: any) {
        dispatches.push({ kind: "mutation", ref });
        return ownerCtx.mutation(ref, args);
      },
      action(ref: any, args: any) {
        dispatches.push({ kind: "action", ref });
        return ownerCtx.action(ref, args);
      },
      watchQuery(_ref: any, _args: any) {
        return {
          localQueryResult: () => cachedRealtime,
          onUpdate(cb: () => void) {
            watchCallbacks.add(cb);
            return () => {
              watchCallbacks.delete(cb);
            };
          },
        } as any;
      },
    };

    const client = createConvexDashboardClient({
      client: fakeReactClient,
      functions: datafestApi as any,
      nodeFunctions: datafestNodeApi as any,
    });

    const site = await client.createWebsite({
      ownerUserId: "user_react_owner",
      domain: "react-client.test",
    });
    expect(dispatches[0]?.kind).toBe("mutation");

    const list = await client.listWebsites();
    expect(list.some((s: any) => s.websiteId === site.websiteId)).toBe(true);
    expect(dispatches[1]?.kind).toBe("query");

    const seeded = await client.seedDemoDataset(site.websiteId);
    expect(seeded.seeded).toBe(true);
    expect(dispatches[2]?.kind).toBe("action");

    await client.saveAlert(site.websiteId, {
      websiteId: site.websiteId,
      alertId: "react_alert",
      name: "React Alert",
      trigger: "capture",
      destinationType: "webhook",
      webhookUrl: "https://hooks.example.test/react",
      message: "Captured",
      enabled: true,
    });
    expect(dispatches[dispatches.length - 1]).toEqual({
      kind: "action",
      ref: datafestNodeApi.saveAlert,
    });

    const receivedSnapshots: any[] = [];
    const unsubscribe = client.subscribeRealtimeSnapshot(site.websiteId, 30, (snap) => {
      receivedSnapshots.push(snap);
    });
    const snapshotPayload = {
      at: Date.now(),
      visitors: [{ visitorId: "vis_react_1" }],
      events: [],
      complete: true,
    };
    cachedRealtime = snapshotPayload;
    for (const cb of watchCallbacks) cb();
    expect(receivedSnapshots).toEqual([snapshotPayload]);
    unsubscribe();
    expect(watchCallbacks.size).toBe(0);
  }, 60_000);

  test("enforces auth user count/init, RBAC owner-only endpoints, token caps/prefixes, OAuth sessions, digests, compaction >5000, multi-span breakdowns, and SSRF guards", async () => {
    const sentEmails: Array<{ to: string | string[]; subject: string }> = [];
    const { t, datafestApi, datafestNodeApi } = createRuntimeHarness({
      mailer: {
        async sendEmail(input) {
          sentEmails.push({ to: input.to, subject: input.subject });
          return { providerMessageId: `msg_${sentEmails.length}` };
        },
      },
      dnsLookup: async (hostname) => {
        if (hostname === "rebind.example.test") {
          return [{ address: "10.20.30.40", family: 4 }];
        }
        return [{ address: "93.184.216.34", family: 4 }];
      },
    });

    await t.run(async (ctx) => {
      const authUsers = createConvexAuthUserStore(ctx, { includeAuthUsers: true });
      expect(await authUsers.countAuthUsers()).toBe(0);
      const first = await authUsers.createInitialAuthUser({
        email: "initial@example.test",
        passwordHash: "hash_1",
        name: "Initial Owner",
      });
      expect(first?.email).toBe("initial@example.test");
      expect(await authUsers.countAuthUsers()).toBe(1);
      const secondErr = await authUsers
        .createInitialAuthUser({
          email: "second@example.test",
          passwordHash: "hash_2",
        })
        .catch((err) => err);
      expect(secondErr).toBeInstanceOf(Error);
      expect((secondErr as { status?: number }).status).toBe(403);
      expect((secondErr as { code?: string }).code).toBe("initial_owner_already_exists");
      expect(await authUsers.countAuthUsers()).toBe(1);

      await ctx.db.insert("hostUsers", {
        userId: "u_owner_sec",
        email: "owner@example.test",
        name: "Owner",
        role: "owner",
      });
      await ctx.db.insert("hostUsers", {
        userId: "u_member_sec",
        email: "member@example.test",
        name: "Member",
        role: "member",
      });
      await ctx.db.insert("hostUsers", {
        userId: "u_viewer_sec",
        email: "viewer@example.test",
        name: "Viewer",
        role: "viewer",
      });
    });

    const ownerCtx = t.withIdentity({ subject: "u_owner_sec" });
    const memberCtx = t.withIdentity({ subject: "u_member_sec" });
    const viewerCtx = t.withIdentity({ subject: "u_viewer_sec" });

    const createdSite = await ownerCtx.mutation(datafestApi.createWebsite, {
      domain: "convex-invariants.example.test",
      currency: "EUR",
      timezone: "UTC",
    });
    const websiteId = createdSite.websiteId as string;

    await ownerCtx.action(datafestApi.updateWebsite, {
      websiteId,
      patch: {
        reportConfigJson: JSON.stringify({
          weeklyEnabled: true,
          weeklyRecipients: ["weekly@example.test"],
          spikeEnabled: true,
          spikeThreshold: 1,
          spikeRecipients: ["spike@example.test"],
        }),
      },
    });

    await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      await store.upsertWebsiteMember({
        websiteId,
        userId: "u_member_sec",
        email: "member@example.test",
        role: "member",
        status: "active",
        invitedByUserId: "u_owner_sec",
        joinedAt: 1000,
      });
      await store.upsertWebsiteMember({
        websiteId,
        userId: "u_viewer_sec",
        email: "viewer@example.test",
        role: "viewer",
        status: "active",
        invitedByUserId: "u_owner_sec",
        joinedAt: 1000,
      });
      await store.saveAuthSession({
        userId: "u_owner_sec",
        kind: "oauth_consent",
        tokenHash: "oa_con_1",
        clientId: "cli_1",
        clientName: "MCP Client",
        consentId: "con_1",
        scopesJson: JSON.stringify(["analytics:read", "websites:read"]),
        websiteIdsJson: JSON.stringify([websiteId]),
        expiresAt: Date.now() + 3600_000,
      });
      await store.saveAuthSession({
        userId: "u_owner_sec",
        kind: "oauth_token",
        tokenHash: "oa_tok_1",
        clientId: "cli_1",
        clientName: "MCP Client",
        consentId: "con_1",
        scopesJson: JSON.stringify(["analytics:read"]),
        expiresAt: Date.now() + 3600_000,
      });
    });

    const oauthList = await ownerCtx.query(datafestApi.listOAuthConnections, {});
    expect(oauthList).toHaveLength(1);
    expect(oauthList[0]?.clientName).toBe("MCP Client");
    expect(oauthList[0]?.consentId).toBe("con_1");
    expect(oauthList[0]?.scopes).toContain("analytics:read");
    expect(oauthList[0]?.websiteIds).toEqual([websiteId]);

    await expect(
      viewerCtx.action(datafestApi.getPerson360, {
        websiteId,
        query: { accountId: "acc_1" },
      }),
    ).rejects.toThrow();

    const funnelSaveRes = await ownerCtx.mutation(datafestApi.saveFunnels, {
      websiteId,
      funnels: [
        {
          id: "fun_1",
          name: "Checkout",
          steps: [
            { name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
            { name: "Paid", kind: "goal", value: "@payment", goalCompletionType: "completed" },
          ],
        },
      ],
    });
    const siteAfterFunnel = await ownerCtx.query(datafestApi.listWebsites, {});
    const targetAfterFunnel = siteAfterFunnel.find((s: any) => s.websiteId === websiteId);
    expect(targetAfterFunnel?.preferencesRevision).toBe(funnelSaveRes.revision);
    const secondFunnelSave = await ownerCtx.mutation(datafestApi.saveFunnels, {
      websiteId,
      funnels: [
        {
          id: "fun_1",
          name: "Checkout v2",
          steps: [
            { name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
            { name: "Paid", kind: "goal", value: "@payment", goalCompletionType: "completed" },
          ],
        },
      ],
    });
    expect(secondFunnelSave.revision).toBe(funnelSaveRes.revision + 1);

    const siteKey = await ownerCtx.mutation(datafestApi.createApiToken, {
      websiteId,
      scope: "website",
      name: "Site Key",
    });
    expect(siteKey.plaintext.startsWith("dfst_k_")).toBe(true);
    expect(siteKey.token.permissions).toEqual([
      "goals:write",
      "identify:write",
      "payments:write",
      "analytics:read",
      "visitors:read",
    ]);

    const rotatedKey = await ownerCtx.mutation(datafestApi.rotateSiteApiKey, {
      websiteId,
      tokenId: siteKey.token.id,
    });
    expect(rotatedKey.plaintext.startsWith("dfst_k_")).toBe(true);

    const acctTok = await ownerCtx.mutation(datafestApi.createApiToken, {
      websiteId,
      scope: "account",
      name: "Acct Tok",
      permissions: ["analytics:read"],
    });
    expect(acctTok.plaintext.startsWith("dfst_t_")).toBe(true);

    await expect(
      ownerCtx.mutation(datafestApi.createApiToken, {
        websiteId,
        scope: "account",
        permissions: ["*"],
      }),
    ).rejects.toThrow();

    await expect(
      ownerCtx.mutation(datafestApi.createApiToken, {
        websiteId,
        scope: "website",
        permissions: ["notes:write"],
      }),
    ).rejects.toThrow();

    await expect(
      ownerCtx.mutation(datafestApi.saveBotTrafficSettings, {
        websiteId,
        patch: { requireAuthToken: true },
      }),
    ).rejects.toThrow();

    for (let i = 1; i < 10; i++) {
      await ownerCtx.mutation(datafestApi.createApiToken, {
        websiteId,
        scope: "website",
        name: `Key ${i}`,
      });
    }
    await expect(
      ownerCtx.mutation(datafestApi.createApiToken, {
        websiteId,
        scope: "website",
        name: "Key Over Cap",
      }),
    ).rejects.toThrow();

    for (let i = 1; i < 20; i++) {
      await ownerCtx.mutation(datafestApi.createApiToken, {
        websiteId,
        scope: "account",
        name: `Acct ${i}`,
        permissions: ["analytics:read"],
      });
    }
    await expect(
      ownerCtx.mutation(datafestApi.createApiToken, {
        websiteId,
        scope: "account",
        name: "Acct Over Cap",
        permissions: ["analytics:read"],
      }),
    ).rejects.toThrow();

    const ownerOnlyCalls: Array<() => Promise<unknown>> = [
      () => memberCtx.mutation(datafestApi.rotatePublicShareToken, { websiteId }),
      () => memberCtx.mutation(datafestApi.createApiToken, { websiteId, scope: "website" }),
      () =>
        memberCtx.mutation(datafestApi.rotateSiteApiKey, { websiteId, tokenId: siteKey.token.id }),
      () =>
        memberCtx.mutation(datafestApi.updateApiTokenPermissions, {
          tokenId: siteKey.token.id,
          permissions: ["analytics:read"],
        }),
      () =>
        memberCtx.mutation(datafestApi.updateApiTokenPermissions, {
          websiteId,
          tokenId: siteKey.token.id,
          permissions: ["analytics:read"],
        }),
      () => memberCtx.mutation(datafestApi.revokeApiToken, { websiteId, tokenId: siteKey.token.id }),
      () =>
        memberCtx.mutation(datafestApi.saveBotTrafficSettings, {
          websiteId,
          patch: { trackBots: true },
        }),
      () => memberCtx.mutation(datafestApi.createBotTrafficToken, { websiteId }),
      () => memberCtx.mutation(datafestApi.rotateBotTrafficToken, { websiteId }),
      () => memberCtx.mutation(datafestApi.deleteBotTrafficToken, { websiteId }),
      () =>
        memberCtx.mutation(datafestApi.disconnectIntegration, { websiteId, provider: "plausible" }),
      () =>
        memberCtx.action(datafestApi.startImport, {
          websiteId,
          source: "csv",
          payloadJson: "timestamp,path\n",
        }),
      () => memberCtx.action(datafestApi.deleteImportRunData, { websiteId, importRunId: "imp_fake" }),
      () =>
        memberCtx.action(datafestApi.connectIntegration, {
          websiteId,
          provider: "plausible",
          credentials: { apiKey: "abc" },
        }),
      () => memberCtx.action(datafestApi.syncIntegration, { websiteId, provider: "plausible" }),
      () => memberCtx.query(datafestApi.listApiTokens, { websiteId }),
      () => memberCtx.query(datafestApi.getBotTrafficToken, { websiteId }),
      () => memberCtx.mutation(datafestApi.deleteAlert, { websiteId, alertId: "alt_none" }),
      () =>
        memberCtx.action(datafestApi.updateWebsite, {
          websiteId,
          patch: { name: "Member Forbidden" },
        }),
      () =>
        memberCtx.action(datafestNodeApi.saveAlert, {
          websiteId,
          input: {
            websiteId,
            name: "Member Alert",
            trigger: "traffic_spike",
            destinationType: "email",
            recipientsJson: JSON.stringify(["m@example.test"]),
            message: "x",
            enabled: true,
          },
        }),
    ];
    for (const runCall of ownerOnlyCalls) {
      await expect(runCall()).rejects.toThrow();
    }

    const updatedSiteCheck = await ownerCtx.action(datafestApi.updateWebsite, {
      websiteId,
      patch: {
        name: "Owner Updated Name",
        isPublicDashboardEnabled: true,
        publicShareSlug: "sec-pub-check",
        publicPassword: "secret-pw-change",
        ownerUserId: "u_attacker",
        trackingId: "df_hijack",
      },
    });
    expect(updatedSiteCheck.name).toBe("Owner Updated Name");
    expect(updatedSiteCheck.ownerUserId).toBe("u_owner_sec");
    expect(updatedSiteCheck.trackingId).toBe(createdSite.trackingId);
    expect((updatedSiteCheck as any).publicPasswordHash).toBeUndefined();
    expect((updatedSiteCheck as any).publicShareTokenHash).toBeUndefined();
    expect((updatedSiteCheck as any).botTokenDigest).toBeUndefined();

    const listedSites = await ownerCtx.query(datafestApi.listWebsites, {});
    const sessionStatus = await ownerCtx.query(datafestApi.getSessionStatus, {});
    const goalSavedSite = await ownerCtx.mutation(datafestApi.saveGoalDefinitions, {
      websiteId,
      definitions: [{ eventName: "sec_goal", displayName: "Sec Goal" }],
    });
    const goalResetSite = await ownerCtx.mutation(datafestApi.resetGoalDefinition, {
      websiteId,
      eventName: "sec_goal",
    });
    for (const siteView of [
      createdSite,
      ...listedSites,
      ...sessionStatus.websites,
      goalSavedSite,
      goalResetSite,
    ]) {
      expect((siteView as any).publicPasswordHash).toBeUndefined();
      expect((siteView as any).publicShareTokenHash).toBeUndefined();
      expect((siteView as any).botTokenDigest).toBeUndefined();
    }

    const pubEnd = Date.now() + 86_400_000;
    const pubStart = pubEnd - 7 * 86_400_000;
    await expect(
      t.action(datafestApi.getPublicDashboard, {
        slug: "sec-pub-check",
        query: {
          startAt: pubStart,
          endAtExclusive: pubEnd,
          timezone: "UTC",
          interval: "day",
        },
      }),
    ).rejects.toThrow();
    await expect(
      t.action(datafestApi.getPublicDashboard, {
        slug: "sec-pub-check",
        query: {
          startAt: pubStart,
          endAtExclusive: pubEnd,
          timezone: "UTC",
          interval: "day",
        },
        auth: { password: "wrong-password" },
      }),
    ).rejects.toThrow();
    const pubUnlocked = await t.action(datafestApi.getPublicDashboard, {
      slug: "sec-pub-check",
      query: {
        startAt: pubStart,
        endAtExclusive: pubEnd,
        timezone: "UTC",
        interval: "day",
      },
      auth: { password: "secret-pw-change" },
    });
    expect(pubUnlocked.website.domain).toBe("convex-invariants.example.test");

    const otherSite = await ownerCtx.mutation(datafestApi.createWebsite, {
      domain: "sec-other.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    const otherSiteKey = await ownerCtx.mutation(datafestApi.createApiToken, {
      websiteId: otherSite.websiteId,
      scope: "website",
      name: "Other Site Key",
    });
    const { otherOnlyAcctTokId, allSitesAcctTokId, visibleSiteTokId } = await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      const otherOnly = await store.createApiToken({
        ownerUserId: "u_owner_sec",
        createdByUserId: "u_owner_sec",
        scope: "account",
        websiteIds: [otherSite.websiteId],
        permissions: ["analytics:read"],
        name: "Other Only Acct",
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_oth...1",
        digest: "dig_other_only_acct_sec_1",
      });
      const allSites = await store.createApiToken({
        ownerUserId: "u_owner_sec",
        createdByUserId: "u_owner_sec",
        scope: "account",
        websiteIds: [],
        permissions: ["analytics:read"],
        name: "All Sites Acct",
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_all...1",
        digest: "dig_all_sites_acct_sec_1",
      });
      const visibleSite = await store.createApiToken({
        ownerUserId: "u_owner_sec",
        createdByUserId: "u_owner_sec",
        scope: "website",
        websiteId,
        websiteIds: [websiteId],
        permissions: ["analytics:read"],
        name: "Visible Site Key",
        keyPrefix: "dfst_k_",
        displayKey: "dfst_k_vis...1",
        digest: "dig_visible_site_sec_1",
      });
      await store.createApiToken({
        ownerUserId: "u_owner_sec",
        createdByUserId: "u_owner_sec",
        scope: "website",
        websiteId,
        websiteIds: [websiteId],
        permissions: ["analytics:read"],
        name: "Mobile Hidden Key",
        keyPrefix: "dfst_k_",
        displayKey: "dfst_k_mob...1",
        digest: "dig_mobile_hidden_sec_1",
        isMobile: true,
      });
      await store.createApiToken({
        ownerUserId: "u_owner_sec",
        createdByUserId: "u_owner_sec",
        scope: "website",
        websiteId,
        websiteIds: [websiteId],
        permissions: ["analytics:read"],
        name: "Woo Hidden Key",
        keyPrefix: "dfst_k_",
        displayKey: "dfst_k_woo...1",
        digest: "dig_woo_hidden_sec_1",
        integrationProvider: "woocommerce",
      });
      await store.createApiToken({
        ownerUserId: "u_owner_sec",
        createdByUserId: "u_owner_sec",
        scope: "management",
        websiteId,
        websiteIds: [websiteId],
        permissions: ["websites:read"],
        name: "Mgmt Hidden Key",
        keyPrefix: "dfst_m_",
        displayKey: "dfst_m_mgm...1",
        digest: "dig_mgmt_hidden_sec_1",
      });
      await store.createApiToken({
        ownerUserId: "u_owner_sec",
        createdByUserId: "u_owner_sec",
        scope: "notes",
        websiteId,
        websiteIds: [websiteId],
        permissions: ["notes:write"],
        name: "Notes Hidden Key",
        keyPrefix: "dfst_a_",
        displayKey: "dfst_a_not...1",
        digest: "dig_notes_hidden_sec_1",
      });
      return {
        otherOnlyAcctTokId: otherOnly.id,
        allSitesAcctTokId: allSites.id,
        visibleSiteTokId: visibleSite.id,
      };
    });
    const secTokenBundle = await ownerCtx.query(datafestApi.listApiTokens, { websiteId });
    expect(secTokenBundle.siteKeys.some((k: any) => k.id === visibleSiteTokId)).toBe(true);
    for (const keyRow of [...secTokenBundle.siteKeys, ...secTokenBundle.accountTokens]) {
      expect(typeof keyRow.id).toBe("string");
      expect(keyRow.id.length).toBeGreaterThan(0);
      expect((keyRow as any).digest).toBeUndefined();
    }
    expect(
      secTokenBundle.siteKeys.some((k: any) =>
        ["Mobile Hidden Key", "Woo Hidden Key", "Mgmt Hidden Key", "Notes Hidden Key"].includes(
          k.name,
        ),
      ),
    ).toBe(false);
    expect(secTokenBundle.siteKeys.every((k: any) => k.scope === "website")).toBe(true);

    await expect(
      ownerCtx.mutation(datafestApi.rotateSiteApiKey, {
        websiteId,
        tokenId: otherOnlyAcctTokId,
      }),
    ).rejects.toThrow(/not found/i);
    await expect(
      ownerCtx.mutation(datafestApi.revokeApiToken, {
        websiteId,
        tokenId: otherSiteKey.token.id,
      }),
    ).rejects.toThrow(/not found/i);
    await expect(
      ownerCtx.mutation(datafestApi.revokeApiToken, {
        websiteId,
        tokenId: otherOnlyAcctTokId,
      }),
    ).rejects.toThrow(/not found/i);

    await t.run(async (ctx) => {
      await ctx.db.insert("hostUsers", {
        userId: "u_other_owner_sec",
        email: "otherowner@example.test",
        role: "owner",
      });
    });
    const otherOwnerCtx = t.withIdentity({ subject: "u_other_owner_sec" });
    await otherOwnerCtx.mutation(datafestApi.createWebsite, {
      domain: "other-owner-sec.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    await expect(
      otherOwnerCtx.mutation(datafestApi.updateApiTokenPermissions, {
        tokenId: allSitesAcctTokId,
        permissions: ["analytics:read"],
      }),
    ).rejects.toThrow(/insufficient|forbidden/i);

    await ownerCtx.mutation(datafestApi.revokeApiToken, {
      websiteId,
      tokenId: allSitesAcctTokId,
    });

    await t.run(async (ctx) => {
      await ctx.db.insert("hostUsers", {
        userId: "u_empty_email_sec",
        email: "   ",
        role: "viewer",
      });
      await ctx.db.insert("hostUsers", {
        userId: "u_case_email_sec",
        email: "  casesensitive@example.test  ",
        role: "viewer",
      });
    });
    const emptyEmailCtx = t.withIdentity({ subject: "u_empty_email_sec" });
    const caseEmailCtx = t.withIdentity({ subject: "u_case_email_sec" });
    const { sha256Hex } = await import("@datafest/engine");
    const boundHash = await sha256Hex("conv_bound_invite_tok");
    const expHash = await sha256Hex("conv_expired_invite_tok");
    const nullExpHash = await sha256Hex("conv_null_exp_invite_tok");
    const zeroExpHash = await sha256Hex("conv_zero_exp_invite_tok");
    const blankInviteHash = await sha256Hex("conv_blank_invite_tok");
    const caseHash = await sha256Hex("conv_case_invite_tok");
    await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      await store.upsertWebsiteMember({
        websiteId,
        email: "bound@example.test",
        role: "viewer",
        status: "pending",
        invitedByUserId: "u_owner_sec",
        invitationTokenHash: boundHash,
        invitationExpiresAt: Date.now() + 60_000,
      });
      await store.upsertWebsiteMember({
        websiteId,
        email: "exp-sec@example.test",
        role: "viewer",
        status: "pending",
        invitedByUserId: "u_owner_sec",
        invitationTokenHash: expHash,
        invitationExpiresAt: Date.now() - 10_000,
      });
      await store.upsertWebsiteMember({
        websiteId,
        email: "nullexp-sec@example.test",
        role: "viewer",
        status: "pending",
        invitedByUserId: "u_owner_sec",
        invitationTokenHash: nullExpHash,
        invitationExpiresAt: null,
      });
      await store.upsertWebsiteMember({
        websiteId,
        email: "zeroexp-sec@example.test",
        role: "viewer",
        status: "pending",
        invitedByUserId: "u_owner_sec",
        invitationTokenHash: zeroExpHash,
        invitationExpiresAt: 0,
      });
      await store.upsertWebsiteMember({
        websiteId,
        email: "   ",
        role: "viewer",
        status: "pending",
        invitedByUserId: "u_owner_sec",
        invitationTokenHash: blankInviteHash,
        invitationExpiresAt: Date.now() + 60_000,
      });
      await store.upsertWebsiteMember({
        websiteId,
        email: " CaseSensitive@Example.Test ",
        role: "viewer",
        status: "pending",
        invitedByUserId: "u_owner_sec",
        invitationTokenHash: caseHash,
        invitationExpiresAt: Date.now() + 60_000,
      });
    });
    await expect(
      emptyEmailCtx.mutation(datafestApi.acceptTeamInvitation, {
        token: "conv_bound_invite_tok",
      }),
    ).rejects.toThrow(/email|forbidden/i);
    await expect(
      emptyEmailCtx.mutation(datafestApi.acceptTeamInvitation, {
        token: "conv_expired_invite_tok",
      }),
    ).rejects.toThrow(/expired/i);
    await expect(
      caseEmailCtx.mutation(datafestApi.acceptTeamInvitation, {
        token: "conv_null_exp_invite_tok",
      }),
    ).rejects.toThrow(/expired/i);
    await expect(
      caseEmailCtx.mutation(datafestApi.acceptTeamInvitation, {
        token: "conv_zero_exp_invite_tok",
      }),
    ).rejects.toThrow(/expired/i);
    await expect(
      emptyEmailCtx.mutation(datafestApi.acceptTeamInvitation, {
        token: "conv_blank_invite_tok",
      }),
    ).rejects.toThrow(/email|forbidden/i);
    await expect(
      caseEmailCtx.mutation(datafestApi.acceptTeamInvitation, {
        token: "conv_blank_invite_tok",
      }),
    ).rejects.toThrow(/email|forbidden/i);
    const caseAccepted = await caseEmailCtx.mutation(datafestApi.acceptTeamInvitation, {
      token: "conv_case_invite_tok",
    });
    expect(caseAccepted.role).toBe("viewer");

    const importProbeSite = await ownerCtx.mutation(datafestApi.createWebsite, {
      domain: "convex-import-probe.example.test",
      currency: "USD",
      timezone: "UTC",
    });
    const importWebsiteId = importProbeSite.websiteId as string;

    await expect(
      ownerCtx.action(datafestApi.startImport, {
        websiteId: importWebsiteId,
        source: "invalid_source_kind",
      }),
    ).rejects.toThrow();
    await expect(
      ownerCtx.action(datafestApi.startImport, {
        websiteId: importWebsiteId,
        source: "plausible_zip",
        payload: {},
      }),
    ).rejects.toThrow(/zip|archive|empty|plausible/i);

    const jsonTimeseriesRun = await ownerCtx.action(datafestApi.startImport, {
      websiteId: importWebsiteId,
      source: "json",
      payloadJson: JSON.stringify({
        currency: "USD",
        timeseries: [
          {
            timestamp: "2026-05-01T00:00:00.000Z",
            visitors: 14,
            sessions: 18,
            pageviews: 36,
            revenue: 24,
          },
        ],
      }),
    });
    expect(jsonTimeseriesRun.source).toBe("json");
    expect(jsonTimeseriesRun.status).toBe("complete");

    const archivePage = JSON.stringify([
      {
        kind: "archive_period",
        dateKey: "2026-05-02",
        startAt: Date.UTC(2026, 4, 2),
        endAtExclusive: Date.UTC(2026, 4, 3),
        visitors: 9,
        pageviews: 21,
        grossMinor: 1500,
      },
    ]);
    const pageShaBytes = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(archivePage)),
    );
    const pageSha = Array.from(pageShaBytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const jsonManifestRun = await ownerCtx.action(datafestApi.startImport, {
      websiteId: importWebsiteId,
      source: "json",
      payloadJson: JSON.stringify({
        manifest: {
          version: 1,
          domain: "convex-import-probe.example.test",
          timezone: "UTC",
          currency: "USD",
          startAt: Date.UTC(2026, 4, 2),
          endAtExclusive: Date.UTC(2026, 4, 3),
          pages: [{ path: "page-0.json", sha256: pageSha, kind: "rollups", rows: 1 }],
        },
        pages: { "page-0.json": archivePage },
      }),
    });
    expect(jsonManifestRun.source).toBe("json");
    expect(jsonManifestRun.status).toBe("complete");

    const zipName = new TextEncoder().encode("visitors.csv");
    const zipData = new TextEncoder().encode("date,visitors,visits,pageviews\n2026-05-03,11,13,27\n");
    const lh = new Uint8Array(30 + zipName.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint32(18, zipData.length, true);
    lhv.setUint32(22, zipData.length, true);
    lhv.setUint16(26, zipName.length, true);
    lh.set(zipName, 30);
    const cd = new Uint8Array(46 + zipName.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint32(20, zipData.length, true);
    cdv.setUint32(24, zipData.length, true);
    cdv.setUint16(28, zipName.length, true);
    cd.set(zipName, 46);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, cd.length, true);
    ev.setUint32(16, lh.length + zipData.length, true);
    const zipBytes = new Uint8Array(lh.length + zipData.length + cd.length + eocd.length);
    zipBytes.set(lh, 0);
    zipBytes.set(zipData, lh.length);
    zipBytes.set(cd, lh.length + zipData.length);
    zipBytes.set(eocd, lh.length + zipData.length + cd.length);
    const plausibleRun = await ownerCtx.action(datafestApi.startImport, {
      websiteId: importWebsiteId,
      source: "plausible_zip",
      zipBase64: Buffer.from(zipBytes).toString("base64"),
      currency: "USD",
    });
    expect(plausibleRun.source).toBe("plausible_zip");
    expect(plausibleRun.status).toBe("complete");

    await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      await store.createApiToken({
        ownerUserId: "u_member_sec",
        createdByUserId: "u_member_sec",
        scope: "management",
        websiteId,
        websiteIds: [websiteId],
        permissions: ["websites:read"],
        keyPrefix: "dfst_m_",
        displayKey: "dfst_m_****",
        digest: "dig_member_revoke_1",
        isMobile: false,
      });
      await store.createApiToken({
        ownerUserId: "u_case_email_sec",
        createdByUserId: "u_case_email_sec",
        scope: "management",
        websiteId,
        websiteIds: [websiteId],
        permissions: ["websites:read"],
        keyPrefix: "dfst_m_",
        displayKey: "dfst_m_case",
        digest: "dig_case_revoke_1",
        isMobile: false,
      });
    });
    await ownerCtx.mutation(datafestApi.removeTeamMember, {
      websiteId,
      userIdOrEmail: "u_member_sec",
    });
    await ownerCtx.mutation(datafestApi.removeTeamMember, {
      websiteId,
      userIdOrEmail: "  CaseSensitive@Example.Test  ",
    });
    await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      const remToks = await store.listApiTokens({ ownerUserId: "u_member_sec", websiteId });
      expect(remToks).toHaveLength(0);
      const caseRemToks = await store.listApiTokens({
        ownerUserId: "u_case_email_sec",
        websiteId,
      });
      expect(caseRemToks).toHaveLength(0);
      const remainingMembers = await store.listWebsiteMembers(websiteId);
      expect(remainingMembers.some((m) => m.userId === "u_case_email_sec")).toBe(false);
    });

    const safeFetcher = createConvexNodeSafeFetch(async (hostname) => {
      if (hostname === "rebind.example.test") {
        return [{ address: "10.20.30.40", family: 4 }];
      }
      return [{ address: "93.184.216.34", family: 4 }];
    });
    for (const [idx, blockedBase] of [
      "http://example.test",
      "https://127.0.0.1",
      "https://169.254.169.254",
      "https://100.64.0.1",
      "https://rebind.example.test",
    ].entries()) {
      await expect(
        ownerCtx.action(datafestNodeApi.saveAlert, {
          websiteId,
          input: {
            websiteId,
            alertId: `alt_ssrf_${idx}`,
            name: `SSRF Probe ${idx}`,
            trigger: "capture",
            destinationType: "webhook",
            webhookUrl: `${blockedBase}/hook`,
            message: "blocked",
          },
        }),
      ).rejects.toThrow();
      await expect(safeFetcher({ url: `${blockedBase}/api` })).rejects.toThrow();
    }

    const dayA = Date.UTC(2026, 4, 1, 0, 0, 0);
    const dayB = Date.UTC(2026, 4, 2, 0, 0, 0);
    const dayC = Date.UTC(2026, 4, 3, 0, 0, 0);
    const dayD = Date.UTC(2026, 4, 4, 0, 0, 0);
    const nowCompact = Date.UTC(2026, 4, 10, 12, 0, 0);

    await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      await store.ingestBatch({
        websiteId,
        events: [
          {
            eventKey: "cv_pv_a",
            kind: "pageview",
            occurredAt: dayA + 1_000,
            receivedAt: dayA + 1_000,
            visitorId: "vis_cv_1",
            sessionId: "sess_cv_a",
            visitOrdinal: 1,
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "cv_outbound_a",
            kind: "outbound",
            occurredAt: dayA + 1_500,
            receivedAt: dayA + 1_500,
            visitorId: "vis_cv_1",
            sessionId: "sess_cv_a",
            path: "/pricing",
            metadataJson: JSON.stringify({ protocol: "https", destination: "docs.example.test" }),
            source: "browser",
          },
          {
            eventKey: "cv_bot_meta",
            kind: "crawler",
            occurredAt: dayA + 1_800,
            receivedAt: dayA + 1_800,
            metadataJson: JSON.stringify({
              crawler: "PerplexityBot",
              category: "answer_fetch",
              verification: "ip_verified",
            }),
            source: "crawler",
          },
          {
            eventKey: "cv_goal_a",
            kind: "goal",
            name: "signup",
            occurredAt: dayA + 2_000,
            receivedAt: dayA + 2_000,
            visitorId: "vis_cv_1",
            sessionId: "sess_cv_a",
            path: "/pricing",
            source: "browser",
          },
          {
            eventKey: "cv_crawler_a",
            kind: "crawler",
            occurredAt: dayA + 3_000,
            receivedAt: dayA + 3_000,
            name: "GPTBot",
            metadataJson: JSON.stringify({
              crawlerId: "gptbot",
              category: "training",
              verification: "ip_verified",
            }),
            source: "browser",
          },
          {
            eventKey: "cv_pv_c",
            kind: "pageview",
            occurredAt: dayC + 1_000,
            receivedAt: dayC + 1_000,
            visitorId: "vis_cv_1",
            sessionId: "sess_cv_c",
            visitOrdinal: 2,
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
        ],
      });

      await store.reconcileCapture({
        websiteId,
        eventKey: "cv_cap_a",
        paymentProvider: "stripe",
        paymentId: "pi_cv_a",
        kind: "capture",
        occurredAt: dayA + 5_000,
        receivedAt: dayA + 10_000,
        amountMinor: 2_000,
        currency: "EUR",
        siteAmountMinor: 2_000,
        siteCurrency: "EUR",
        fxRateMicros: 1_000_000,
        fxAt: dayA + 5_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
        attribution: { visitorId: "vis_cv_1", sessionId: "sess_cv_a" },
      });
      await store.reconcileCapture({
        websiteId,
        eventKey: "cv_cap_a",
        paymentProvider: "stripe",
        paymentId: "pi_cv_a",
        kind: "capture",
        occurredAt: dayA + 5_000,
        receivedAt: dayA + 20_000,
        amountMinor: 2_000,
        currency: "EUR",
        siteAmountMinor: 2_000,
        siteCurrency: "EUR",
        fxRateMicros: 1_000_000,
        fxAt: dayA + 5_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: { visitorId: "vis_cv_1", sessionId: "sess_cv_a" },
      });
      await store.reconcileCapture({
        websiteId,
        eventKey: "cv_cap_a",
        paymentProvider: "stripe",
        paymentId: "pi_cv_a",
        kind: "capture",
        occurredAt: dayA + 5_000,
        receivedAt: dayA + 30_000,
        amountMinor: 2_000,
        currency: "EUR",
        siteAmountMinor: 2_000,
        siteCurrency: "EUR",
        fxRateMicros: 1_000_000,
        fxAt: dayA + 5_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          visitorId: "vis_cv_1",
          sessionId: "sess_cv_a",
          dimensionsJson: JSON.stringify({ country: "US" }),
          entryContext: "complete",
        },
      });
      await store.reconcileCapture({
        websiteId,
        eventKey: "cv_ren_c",
        paymentProvider: "stripe",
        paymentId: "pi_cv_ren",
        kind: "capture",
        occurredAt: dayC + 5_000,
        receivedAt: dayC + 5_000,
        amountMinor: 1_500,
        currency: "EUR",
        siteAmountMinor: 1_500,
        siteCurrency: "EUR",
        fxRateMicros: 1_000_000,
        fxAt: dayC + 5_000,
        isRenewal: true,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          visitorId: "vis_cv_1",
          sessionId: "sess_cv_c",
          dimensionsJson: JSON.stringify({ country: "US" }),
        },
      });
    });

    await t.mutation(datafestApi.compactDirtyRollupDayInternal, {
      websiteId,
      dateKey: "2026-05-01",
      nowMs: nowCompact,
    });
    await t.mutation(datafestApi.compactDirtyRollupDayInternal, {
      websiteId,
      dateKey: "2026-05-03",
      nowMs: nowCompact,
    });
    await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      const rollups = await (ctx.db as any)
        .query("dfDailyRollups")
        .withIndex("by_site_kind_date", (q: any) =>
          q.eq("websiteId", websiteId).eq("kind", "site_day").eq("dateKey", "2026-05-03"),
        )
        .first();
      const metrics = JSON.parse(rollups!.metricsJson);
      expect(metrics.grossMinor).toBe(1_500);
      expect(metrics.renewalMinor).toBe(1_500);

      const day1SiteRollup = await (ctx.db as any)
        .query("dfDailyRollups")
        .withIndex("by_site_kind_date", (q: any) =>
          q.eq("websiteId", websiteId).eq("kind", "site_day").eq("dateKey", "2026-05-01"),
        )
        .first();
      expect(JSON.parse(day1SiteRollup!.metricsJson).bounces).toBe(0);

      const crawlerDay = await (ctx.db as any)
        .query("dfDailyRollups")
        .withIndex("by_site_kind_date", (q: any) =>
          q.eq("websiteId", websiteId).eq("kind", "crawler_day").eq("dateKey", "2026-05-01"),
        )
        .first();
      expect(crawlerDay).not.toBeNull();
      const crawlerMetrics = JSON.parse(crawlerDay!.metricsJson);
      expect(crawlerMetrics.trainingRequests).toBe(1);
      expect(crawlerMetrics.aiAnswerRequests).toBe(1);

      await store.updateWebsite(websiteId, { rollupCompactedBeforeAt: dayC });
      await store.upsertDailyRollups(websiteId, [
        {
          kind: "site_day",
          dateKey: "2026-05-02",
          startAt: dayB,
          endAtExclusive: dayC,
          timezone: "UTC",
          siteCurrency: "EUR",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ visitors: 0, pageviews: 0 }),
          importRunId: null,
          updatedAt: dayC,
        },
        {
          kind: "archive_breakdown",
          dateKey: "2026-05-02",
          startAt: dayB,
          endAtExclusive: dayC,
          timezone: "UTC",
          siteCurrency: "USD",
          archiveCurrency: "USD",
          archiveMetricsJson: JSON.stringify({
            visitors: 5,
            customers: 1,
            sessions: 5,
            pageviews: 11,
            payments: 1,
            grossMinor: 3_000,
            refundsMinor: 0,
            renewalMinor: 1_000,
            renewalRefundsMinor: 0,
          }),
          dimensionKey: "country",
          dimensionValue: "UK",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({
            visitors: 5,
            customers: 1,
            sessions: 5,
            pageviews: 11,
            payments: 1,
            grossMinor: 3_000,
            refundsMinor: 0,
            renewalMinor: 1_000,
            renewalRefundsMinor: 0,
          }),
          importRunId: "imp_uk",
          updatedAt: dayC,
        },
        {
          kind: "search_day",
          dateKey: "2026-05-02",
          startAt: dayB,
          endAtExclusive: dayC,
          timezone: "UTC",
          siteCurrency: "EUR",
          dimensionKey: "/pricing",
          dimensionValue: "convex analytics",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ clicks: 15, impressions: 200, position: 2.5 }),
          importRunId: null,
          updatedAt: dayC,
        },
      ]);
      const sc = await store.getSearchConsoleRollups(websiteId, {
        startAt: dayB,
        endAtExclusive: dayC,
        timezone: "UTC",
        searchPath: "/pricing",
      });
      expect(sc.rows[0]?.position).toBe(2.5);
      expect(sc.rows[0]?.ctr).toBe(0.075);

      for (const dk of ["2026-05-01", "2026-05-03"]) {
        const rows = await (ctx.db as any)
          .query("dfDailyRollups")
          .withIndex("by_site_kind_date", (q: any) =>
            q.eq("websiteId", websiteId).eq("kind", "site_day").eq("dateKey", dk),
          )
          .collect();
        for (const r of rows) await ctx.db.delete(r._id);
      }

      const directUnmapped = await store.queryReportWindow({
        websiteId,
        startAt: dayA,
        endAtExclusive: dayD,
        timezone: "UTC",
        currency: "EUR",
        interval: "day",
        fields: ["country"],
        includeRenewalRevenue: false,
        revenueMetric: "gross",
      });
      expect(directUnmapped.unmappedCurrencyDays).toEqual([
        { currency: "USD", dateKey: "2026-05-02" },
      ]);
      const directMapped = await store.queryReportWindow({
        websiteId,
        startAt: dayA,
        endAtExclusive: dayD,
        timezone: "UTC",
        currency: "EUR",
        interval: "day",
        fields: ["country"],
        includeRenewalRevenue: false,
        revenueMetric: "gross",
        fxRatesByCurrencyDay: { "USD:2026-05-02": 900_000 },
      });
      expect(directMapped.unmappedCurrencyDays).toBeUndefined();
      expect(directMapped.breakdowns.country?.find((c) => c.value === "UK")?.revenueMinor).toBe(
        1_800,
      );
    });

    const multiSpanReport = await ownerCtx.action(datafestApi.queryReportWindow, {
      websiteId,
      query: {
        websiteId,
        startAt: dayA,
        endAtExclusive: dayD,
        timezone: "UTC",
        currency: "EUR",
        interval: "day",
        fields: ["page", "country"],
        includeRenewalRevenue: false,
        revenueMetric: "gross",
      },
    });
    expect(multiSpanReport.firstObservedAt).toBe(dayA + 1_000);
    expect(multiSpanReport.goalSeries?.signup?.map((s: any) => s.completions)).toEqual([1, 0, 0]);
    expect(multiSpanReport.goalSeries?.["@payment"]?.map((s: any) => s.completions)).toEqual([
      1, 0, 1,
    ]);
    expect(multiSpanReport.breakdowns.page?.find((p: any) => p.value === "/pricing")?.visitors).toBe(1);
    expect(multiSpanReport.breakdowns.country?.find((c: any) => c.value === "US")?.visitors).toBe(1);
    expect(
      multiSpanReport.breakdowns.country?.find((c: any) => c.value === "US")?.customers,
    ).toBe(1);
    expect(
      multiSpanReport.breakdowns.country?.find((c: any) => c.value === "US")?.revenueMinor,
    ).toBe(2_000);
    expect(multiSpanReport.breakdowns.country?.find((c: any) => c.value === "UK")?.events).toBe(11);

    const fakeReactClient = {
      query: (ref: any, args: any) => ownerCtx.query(ref, args),
      mutation: (ref: any, args: any) => ownerCtx.mutation(ref, args),
      action: (ref: any, args: any) => ownerCtx.action(ref, args),
      watchQuery: () => ({
        localQueryResult: () => undefined,
        onUpdate: () => () => {},
      }),
    };
    const dashboardClient = createConvexDashboardClient({
      client: fakeReactClient as any,
      functions: datafestApi as any,
      nodeFunctions: datafestNodeApi as any,
    });
    const funnelResult = await dashboardClient.getFunnelResults(websiteId, "fun_1", {
      websiteId,
      interval: "day",
      startAt: dayA,
      endAtExclusive: dayD,
      timezone: "UTC",
    });
    expect(funnelResult.currency).toBe("EUR");
    expect(funnelResult.steps[1]?.revenueMinor).toBe(3_500);

    const funnelAtRepair = await ownerCtx.action(datafestApi.queryFunnel, {
      websiteId,
      query: {
        websiteId,
        steps: [
          { name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
          { name: "Paid", kind: "goal", value: "@payment", goalCompletionType: "completed" },
        ],
        startAt: dayA,
        endAtExclusive: dayD,
        timezone: "UTC",
        currency: "EUR",
        asOf: dayA + 19_999,
      },
    });
    expect(funnelAtRepair.steps[1]?.revenueMinor).toBe(0);

    const snap = await ownerCtx.query(datafestApi.liveRealtime, {
      websiteId,
      minutesAgo: 60,
      nowMs: dayC + 10_000,
    });
    expect(snap.visitors.find((v: any) => v.id === "vis_cv_1")?.paid).toBe(true);

    await t.action(datafestApi.runScheduledReports, {
      websiteId,
      kind: "weekly_report",
      nowMs: nowCompact,
    });
    expect(
      sentEmails.some((e) => (Array.isArray(e.to) ? e.to : [e.to]).includes("weekly@example.test")),
    ).toBe(true);
    await t.action(datafestApi.runScheduledReports, {
      websiteId,
      kind: "spike_report",
      nowMs: nowCompact,
    });
    expect(
      sentEmails.some((e) => (Array.isArray(e.to) ? e.to : [e.to]).includes("spike@example.test")),
    ).toBe(true);

    const bulkDay1 = Date.UTC(2026, 5, 1, 12, 0, 0);
    const bulkDay2 = Date.UTC(2026, 5, 2, 12, 0, 0);
    const bulkSite = await ownerCtx.mutation(datafestApi.createWebsite, {
      domain: "convex-bulk-compact.example.test",
      currency: "USD",
      timezone: "UTC",
    });
    const bulkSiteId = bulkSite.websiteId as string;
    const bulkEvents = Array.from({ length: 5050 }, (_, idx) => ({
      eventKey: `bulk_1_${idx}`,
      kind: "pageview" as const,
      occurredAt: bulkDay1 + (idx % 1000),
      receivedAt: bulkDay1 + (idx % 1000),
      visitorId: `bulk_v_${idx % 20}`,
      sessionId: `bulk_s_${idx % 20}`,
      path: "/bulk",
      source: "browser" as const,
    }));
    bulkEvents.push({
      eventKey: "bulk_2_after_5000",
      kind: "pageview" as const,
      occurredAt: bulkDay2 + 100,
      receivedAt: bulkDay2 + 100,
      visitorId: "bulk_v_after",
      sessionId: "bulk_s_after",
      path: "/bulk-day2",
      source: "browser" as const,
    });
    for (let i = 0; i < bulkEvents.length; i += 250) {
      await t.mutation(datafestApi.ingestBatchInternal, {
        batch: {
          websiteId: bulkSiteId,
          events: bulkEvents.slice(i, i + 250),
        },
      });
    }
    const bulkCompacted = await t.action(datafestApi.compactDirtyRollups, {
      websiteId: bulkSiteId,
      maxDirtyDays: 10,
      nowMs: Date.UTC(2026, 5, 5, 0, 0, 0),
    });
    expect(bulkCompacted.compacted[0]?.days).toBe(2);
    const bulkDay2Rollup = await t.run(async (ctx) => {
      return await (ctx.db as any)
        .query("dfDailyRollups")
        .withIndex("by_site_kind_date", (q: any) =>
          q.eq("websiteId", bulkSiteId).eq("kind", "site_day").eq("dateKey", "2026-06-02"),
        )
        .first();
    });
    expect(bulkDay2Rollup).not.toBeNull();

    const journeyRes = await ownerCtx.action(datafestApi.getVisitorJourney, {
      websiteId,
      visitorId: "vis_cv_1",
    });
    expect(journeyRes.visitor.visitorId).toBe("vis_cv_1");
    expect(journeyRes.visitor.pageviews).toBeGreaterThanOrEqual(2);

    const incBot = await ownerCtx.mutation(datafestApi.saveBotTrafficSettings, {
      websiteId,
      patch: {
        showBotTraffic: true,
        disableCompanies: ["OpenAI"],
      },
    });
    expect(incBot.showBotTraffic).toBe(true);
    expect(incBot.excludedCrawlerIds).toContain("GPTBot");

    const reEnableBot = await ownerCtx.mutation(datafestApi.saveBotTrafficSettings, {
      websiteId,
      patch: {
        enableCrawlerIds: ["gptbot"],
      },
    });
    expect(reEnableBot.excludedCrawlerIds).not.toContain("GPTBot");

    const delivFiltered = await ownerCtx.query(datafestApi.listDeliveries, {
      websiteId,
      kind: "weekly_report",
      status: "pending",
      limit: 10,
      cursor: "0",
    });
    expect(delivFiltered.counts).toEqual({ sent: 0, failed: 0, total: 0 });
  }, 45_000);

  test("wires createMcpHandler on createConvexHttpHandlers and uses canonical dashboard auth paths in ConvexDashboardClient", async () => {
    const receivedPaths: string[] = [];
    const seenMcpCtx: Array<{ hasHandler: boolean; hasStore: boolean; hasAuth: boolean }> = [];
    const { t } = createRuntimeHarness({
      createMcpHandler: (mcpCtx) => {
        seenMcpCtx.push({
          hasHandler: typeof mcpCtx.handler === "function",
          hasStore: Boolean(mcpCtx.store),
          hasAuth: Boolean(mcpCtx.auth),
        });
        return async (req) => {
          return new Response(
            JSON.stringify({ ok: true, method: req.method, path: new URL(req.url).pathname }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        };
      },
    });
    const mcpRes = await t.fetch("/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(mcpRes.status).toBe(200);
    const mcpJson = await mcpRes.json();
    expect(mcpJson.ok).toBe(true);
    expect(seenMcpCtx).toEqual([{ hasHandler: true, hasStore: true, hasAuth: true }]);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      receivedPaths.push(new URL(urlStr).pathname);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const noopClient = {
        query: async () => ({}),
        mutation: async () => ({}),
        action: async () => ({}),
        watchQuery: () => ({ localQueryResult: () => undefined, onUpdate: () => () => {} }),
      };
      const dash = createConvexDashboardClient({
        client: noopClient as any,
        functions: {} as any,
        nodeFunctions: {} as any,
        httpBaseUrl: "https://convex.example.test",
      });
      await dash.signIn({ email: "a@example.test", password: "password-123" });
      await dash.signOut();
      await dash.setupInitialWorkspace({
        domain: "example.test",
        timezone: "UTC",
        currency: "USD",
      });
      await dash.getOAuthConsentPreview({
        clientId: "cli_1",
        redirectUri: "https://client.example.test/cb",
      });
      await dash.approveOAuthConsent({
        client_id: "cli_1",
        redirect_uri: "https://client.example.test/cb",
        response_type: "code",
        code_challenge: "challenge_abc",
        code_challenge_method: "S256",
        websiteIds: ["site_1"],
      });
      expect(receivedPaths).toEqual([
        "/api/dashboard/auth/sign-in",
        "/api/dashboard/auth/sign-out",
        "/api/dashboard/onboarding",
        "/api/dashboard/oauth/preview",
        "/api/oauth/authorize",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("scrubs viewer account emails at the Convex router boundary even with a custom userBridge", async () => {
    const leakyBridge: UserBridgeAdapter = {
      capabilities: {
        secondarySeriesLabel: "Secondary",
        columns: [],
      },
      async getOverview() {
        throw new Error("unused");
      },
      async listAccounts() {
        throw new Error("unused");
      },
      async getPerson360() {
        throw new Error("unused");
      },
      async lookupByVisitorIds(_ctx, query) {
        const out: Record<
          string,
          { accountId: string; displayName: string | null; email: string | null; segment: "paid" }
        > = {};
        for (const vid of query.visitorIds) {
          out[vid] = {
            accountId: "acct_leaky_1",
            displayName: "Leaky Account",
            email: "leaked@example.test",
            segment: "paid",
          };
        }
        return out;
      },
    };
    const { t, datafestApi } = createRuntimeHarness({ userBridge: leakyBridge });
    await t.run(async (ctx) => {
      await ctx.db.insert("hostUsers", {
        userId: "u_leak_owner",
        email: "leak-owner@example.test",
        role: "owner",
      });
      await ctx.db.insert("hostUsers", {
        userId: "u_leak_viewer",
        email: "leak-viewer@example.test",
        role: "viewer",
      });
    });
    const ownerCtx = t.withIdentity({ subject: "u_leak_owner" });
    const viewerCtx = t.withIdentity({ subject: "u_leak_viewer" });
    const site = await ownerCtx.mutation(datafestApi.createWebsite, {
      domain: "viewer-scrub.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      await store.upsertWebsiteMember({
        websiteId: site.websiteId,
        userId: "u_leak_viewer",
        email: "leak-viewer@example.test",
        role: "viewer",
        status: "active",
        invitedByUserId: "u_leak_owner",
      });
      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "leak_pv_1",
            kind: "pageview",
            occurredAt: Date.now() - 5_000,
            receivedAt: Date.now() - 5_000,
            visitorId: "vis_leak_1",
            sessionId: "sess_leak_1",
            path: "/",
            source: "browser",
          },
        ],
      });
    });

    const viewerJourney = await viewerCtx.action(datafestApi.getVisitorJourney, {
      websiteId: site.websiteId,
      visitorId: "vis_leak_1",
    });
    expect(viewerJourney.account).toEqual({
      accountId: "acct_leaky_1",
      displayName: "Leaky Account",
      email: null,
      segment: "paid",
    });

    const viewerLookup = await viewerCtx.action(datafestApi.lookupVisitorAccounts, {
      websiteId: site.websiteId,
      visitorIds: ["vis_leak_1"],
    });
    expect(viewerLookup).toEqual({
      vis_leak_1: {
        accountId: "acct_leaky_1",
        displayName: "Leaky Account",
        email: null,
        segment: "paid",
      },
    });

    const ownerJourney = await ownerCtx.action(datafestApi.getVisitorJourney, {
      websiteId: site.websiteId,
      visitorId: "vis_leak_1",
    });
    expect(ownerJourney.account?.email).toBe("leaked@example.test");

    const ownerLookup = await ownerCtx.action(datafestApi.lookupVisitorAccounts, {
      websiteId: site.websiteId,
      visitorIds: ["vis_leak_1"],
    });
    expect(ownerLookup.vis_leak_1?.email).toBe("leaked@example.test");
  });

  test("enforces delegated-owner token scoping in Convex functions, scrubs visitor journey traits, and passes cookielessSalt + fxEndpointBase in http handlers", async () => {
    const seenFxUrls: string[] = [];
    const originalFetch = globalThis.fetch;
    const { t, datafestApi } = createRuntimeHarness({
      cookielessSalt: "cv_http_salt_1",
      fxEndpointBase: "https://fx.custom.test",
    });

    await t.run(async (ctx) => {
      await ctx.db.insert("hostUsers", {
        userId: "u_prim_cv",
        email: "prim-cv@example.test",
        role: "owner",
      });
      await ctx.db.insert("hostUsers", {
        userId: "u_deleg_cv",
        email: "deleg-cv@example.test",
        role: "owner",
      });
    });
    const primCtx = t.withIdentity({ subject: "u_prim_cv" });
    const delegCtx = t.withIdentity({ subject: "u_deleg_cv" });

    const s1 = await primCtx.mutation(datafestApi.createWebsite, {
      domain: "cv-deleg-1.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    const s2 = await primCtx.mutation(datafestApi.createWebsite, {
      domain: "cv-deleg-2.example.test",
      timezone: "UTC",
      currency: "USD",
    });

    const { allSitesId, crossId, s1AcctId, s2AcctId } = await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      await store.upsertWebsiteMember({
        websiteId: s1.websiteId,
        userId: "u_deleg_cv",
        email: "deleg-cv@example.test",
        role: "owner",
        status: "active",
        invitedByUserId: "u_prim_cv",
      });
      const allSites = await store.createApiToken({
        ownerUserId: "u_prim_cv",
        createdByUserId: "u_prim_cv",
        scope: "account",
        websiteIds: [],
        permissions: ["analytics:read"],
        name: "Prim All",
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_all...1",
        digest: "dig_cv_prim_all_1",
      });
      const cross = await store.createApiToken({
        ownerUserId: "u_prim_cv",
        createdByUserId: "u_prim_cv",
        scope: "account",
        websiteIds: [s1.websiteId, s2.websiteId],
        permissions: ["analytics:read"],
        name: "Prim Cross",
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_crs...1",
        digest: "dig_cv_prim_crs_1",
      });
      const s1Acct = await store.createApiToken({
        ownerUserId: "u_prim_cv",
        createdByUserId: "u_prim_cv",
        scope: "account",
        websiteIds: [s1.websiteId],
        permissions: ["analytics:read"],
        name: "Prim S1",
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_s1a...1",
        digest: "dig_cv_prim_s1_1",
      });
      const s2Acct = await store.createApiToken({
        ownerUserId: "u_prim_cv",
        createdByUserId: "u_prim_cv",
        scope: "account",
        websiteIds: [s2.websiteId],
        permissions: ["analytics:read"],
        name: "Prim S2",
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_s2a...1",
        digest: "dig_cv_prim_s2_1",
      });
      await store.linkVisitorToExternalUser({
        websiteId: s1.websiteId,
        visitorId: "vis_cv_scrub_1",
        externalUserId: "ext_cv_scrub_1",
        profileId: "prof_cv_scrub_1",
        traitName: "Ada",
        traitEmail: "ada@example.test",
        traitImage: "https://example.test/ada.png",
        traitsJson: JSON.stringify({
          externalUserId: "ext_cv_scrub_1",
          profileId: "prof_cv_scrub_1",
          email: "leak@example.test",
          name: "Leak",
          image: "https://leak.test/a.png",
          plan: "enterprise",
        }),
        nowMs: Date.now(),
      });
      return {
        allSitesId: allSites.id,
        crossId: cross.id,
        s1AcctId: s1Acct.id,
        s2AcctId: s2Acct.id,
      };
    });

    await expect(
      delegCtx.mutation(datafestApi.createApiToken, {
        websiteId: s1.websiteId,
        scope: "account",
        websiteIds: [],
        permissions: ["analytics:read"],
      }),
    ).rejects.toThrow(/forbidden|cannot mint/i);

    const delegCreated = await delegCtx.mutation(datafestApi.createApiToken, {
      websiteId: s1.websiteId,
      scope: "account",
      permissions: ["analytics:read"],
      name: "Deleg Scoped",
    });
    expect(delegCreated.token.websiteIds).toEqual([s1.websiteId]);
    const delegOwnedTokens = await t.run(async (ctx) =>
      createConvexAnalyticsStore(ctx).listApiTokens({
        ownerUserId: "u_deleg_cv",
        scope: "account",
      }),
    );
    expect(delegOwnedTokens.some((tok) => tok.id === delegCreated.token.id)).toBe(true);

    const delegBundle = await delegCtx.query(datafestApi.listApiTokens, {
      websiteId: s1.websiteId,
    });
    const delegAcctIds = delegBundle.accountTokens.map((tok: any) => tok.id);
    expect(new Set(delegAcctIds).size).toBe(delegAcctIds.length);
    expect(delegAcctIds).toContain(delegCreated.token.id);
    expect(delegAcctIds).toContain(s1AcctId);
    expect(delegAcctIds).not.toContain(allSitesId);
    expect(delegAcctIds).not.toContain(crossId);
    expect(delegAcctIds).not.toContain(s2AcctId);

    await expect(
      delegCtx.mutation(datafestApi.revokeApiToken, {
        websiteId: s1.websiteId,
        tokenId: s1AcctId,
      }),
    ).rejects.toThrow(/insufficient|forbidden/i);

    const journey = await primCtx.action(datafestApi.getVisitorJourney, {
      websiteId: s1.websiteId,
      visitorId: "vis_cv_scrub_1",
    });
    expect(journey.visitor.traits).toEqual({ plan: "enterprise" });

    const cookielessSite = await primCtx.mutation(datafestApi.createWebsite, {
      domain: "cv-salt.example.test",
      timezone: "UTC",
      currency: "GBP",
      isCookieless: true,
    });
    const fxWebhookSiteKey = await primCtx.mutation(datafestApi.createApiToken, {
      websiteId: cookielessSite.websiteId,
      scope: "website",
      permissions: ["analytics:read", "payments:write"],
      name: "FX Key",
    });

    const { t: tSalt2 } = createRuntimeHarness({
      cookielessSalt: "cv_http_salt_2",
      fxEndpointBase: "https://fx.custom.test",
    });
    await t.fetch("/api/events", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "SaltAgent/1.0",
      },
      body: JSON.stringify({ trackingId: cookielessSite.trackingId, path: "/salt-1" }),
    });
    const visSalt1 = await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      return store.queryVisitors({
        websiteId: cookielessSite.websiteId,
        timezone: "UTC",
        currency: "GBP",
        limit: 10,
        offset: 0,
      });
    });
    expect(visSalt1.rows).toHaveLength(1);
    const vHash1 = visSalt1.rows[0]!.visitorId;

    const websiteTableName = resolveConvexTableNames().websites;
    const rawCookielessDoc = await t.run(async (ctx) =>
      (ctx.db as any)
        .query(websiteTableName)
        .withIndex("by_website_id", (q: any) => q.eq("websiteId", cookielessSite.websiteId))
        .first(),
    );
    await tSalt2.run(async (ctx) => {
      const { _id, _creationTime, ...siteFields } = rawCookielessDoc;
      await (ctx.db as any).insert(websiteTableName, siteFields);
    });
    await tSalt2.fetch("/api/events", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "SaltAgent/1.0",
      },
      body: JSON.stringify({ trackingId: cookielessSite.trackingId, path: "/salt-2" }),
    });
    const visSalt2 = await tSalt2.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      return store.queryVisitors({
        websiteId: cookielessSite.websiteId,
        timezone: "UTC",
        currency: "GBP",
        limit: 10,
        offset: 0,
      });
    });
    expect(visSalt2.rows).toHaveLength(1);
    expect(visSalt2.rows[0]!.visitorId).not.toBe(vHash1);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("https://fx.custom.test/")) {
        seenFxUrls.push(urlStr);
        return new Response(JSON.stringify({ rates: { GBP: 0.8 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;
    try {
      const payRes = await t.fetch(`/api/v1/payments?websiteId=${cookielessSite.websiteId}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${fxWebhookSiteKey.plaintext}`,
        },
        body: JSON.stringify({
          transaction_id: "tx_cv_fx_1",
          amount: 10,
          currency: "USD",
        }),
      });
      expect(payRes.status).toBe(200);
      expect(seenFxUrls.some((u) => u.startsWith("https://fx.custom.test/"))).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
