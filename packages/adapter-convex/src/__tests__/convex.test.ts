import { describe, expect, test } from "bun:test";
import { defineSchema } from "convex/server";
import { v } from "convex/values";
import { defineTestApp } from "convex-test";
import {
  type BotTrafficWindowResult,
  type FunnelWindowResult,
  type GoalPropertiesWindowResult,
  type Person360Dossier,
  type ReportWindowResult,
  type VisitorActivityHeatmap,
  type VisitorTimelineResult,
} from "@datafest/core";
import { sha256Hex } from "../helpers";
import { defineDataFestTables, resolveConvexTableNames } from "../schema";
import {
  ConvexAnalyticsStore,
  ConvexAuthUserStore,
  createConvexAnalyticsStore,
  defineConvexStoreInternalHandlers,
} from "../store";
import { createConvexUserBridge } from "../userBridge";

const schema = defineSchema({
  ...defineDataFestTables({ includeAuthUsers: true }),
});

const app = defineTestApp({ schema });

type BulkRollupsOutput = {
  pagesCount: number;
  totalScanned: number;
  blobLength: number;
  invalidatedCount: number;
  remainingCount: number;
  remainingImportRunId: string | null;
};

type AsOfFunnelOutput = {
  atT1: ReportWindowResult;
  atT2Unmapped: ReportWindowResult;
  atT2Mapped: ReportWindowResult;
  cohortMismatched: ReportWindowResult;
  cohortMatched: ReportWindowResult;
  funnel: FunnelWindowResult;
  goalProps: GoalPropertiesWindowResult;
  visitorsT1: Awaited<ReturnType<ConvexAnalyticsStore["queryVisitors"]>>;
  visitorsT3: Awaited<ReturnType<ConvexAnalyticsStore["queryVisitors"]>>;
  timelineT1: Record<string, VisitorTimelineResult>;
  timelineT3: Record<string, VisitorTimelineResult>;
  activity: VisitorActivityHeatmap;
  botTraffic: BotTrafficWindowResult;
};

type AuthAndDeliveriesOutput = {
  userId: string;
  fetchedId: string | null;
  updatedName: string | null;
  deliveriesBefore: Awaited<ReturnType<ConvexAnalyticsStore["listDeliveries"]>>;
  deliveriesAfterArchive: Awaited<ReturnType<ConvexAnalyticsStore["listDeliveries"]>>;
};

type BridgeOutput = {
  overview: Awaited<ReturnType<ReturnType<typeof createConvexUserBridge>["getOverview"]>>;
  sortedByLastSeen: Awaited<ReturnType<ReturnType<typeof createConvexUserBridge>["listAccounts"]>>;
  personByVisitor: Person360Dossier | null;
  personByEmail: Person360Dossier | null;
  personByForeignVisitor: Person360Dossier | null;
  lookupOwner: Record<
    string,
    { accountId: string; displayName: string | null; email?: string | null; segment: string }
  >;
  lookupViewer: Record<
    string,
    { accountId: string; displayName: string | null; email?: string | null; segment: string }
  >;
  foreignScopeEmpty: Record<string, unknown>;
};

const { api, internal, createTest } = app.defineModules({
  storeInternal: defineConvexStoreInternalHandlers({ includeAuthUsers: true }),
  testActions: {
    runBulkRollupsAndScan: app.action({
      args: {
        websiteId: v.string(),
        count: v.number(),
        dayStart: v.number(),
        dayEnd: v.number(),
      },
      handler: async (ctx, args): Promise<BulkRollupsOutput> => {
        const store = new ConvexAnalyticsStore(ctx, {
          includeAuthUsers: true,
          internalFunctions: internal.storeInternal,
        });
        const rows = [];
        for (let i = 0; i < args.count; i++) {
          rows.push({
            websiteId: args.websiteId,
            kind: "archive_breakdown" as const,
            dateKey: "2026-06-10",
            startAt: args.dayStart,
            endAtExclusive: args.dayEnd,
            timezone: "UTC",
            siteCurrency: "USD",
            dimensionKey: "path",
            dimensionValue: `/page-${String(i).padStart(3, "0")}`,
            shardIndex: 0,
            chunkIndex: 0,
            metricsJson: JSON.stringify({
              visitors: i + 1,
              newVisitors: i + 1,
              returningVisitors: 0,
              sessions: i + 1,
              pageviews: (i + 1) * 2,
              bounces: 0,
              durationMsSum: 1000,
              payments: 0,
              renewalPayments: 0,
              grossMinor: 0,
              refundsMinor: 0,
              renewalMinor: 0,
              renewalRefundsMinor: 0,
              adSpendMinor: 0,
              clicks: 0,
              impressions: 0,
              crawlerCount: 0,
            }),
            blobBytes: null,
            importRunId: i === 0 ? "import_roll_1" : null,
            updatedAt: args.dayStart,
          });
        }
        await store.upsertDailyRollups(args.websiteId, rows);

        const d0 = await sha256Hex("vis-1");
        const d1 = await sha256Hex("vis-2");
        const blob0 = new Uint8Array(32);
        const blob1 = new Uint8Array(32);
        for (let b = 0; b < 32; b++) {
          blob0[b] = parseInt(d0.slice(b * 2, b * 2 + 2), 16);
          blob1[b] = parseInt(d1.slice(b * 2, b * 2 + 2), 16);
        }
        await store.upsertDailyRollups(args.websiteId, [
          {
            kind: "audience_hashes",
            dateKey: "2026-06-10",
            startAt: args.dayStart,
            endAtExclusive: args.dayEnd,
            timezone: "UTC",
            siteCurrency: "USD",
            dimensionKey: "all",
            dimensionValue: "",
            shardIndex: 0,
            chunkIndex: 0,
            metricsJson: "{}",
            blobBytes: blob0,
            importRunId: null,
            updatedAt: args.dayStart,
          },
          {
            kind: "audience_hashes",
            dateKey: "2026-06-10",
            startAt: args.dayStart,
            endAtExclusive: args.dayEnd,
            timezone: "UTC",
            siteCurrency: "USD",
            dimensionKey: "all",
            dimensionValue: "",
            shardIndex: 1,
            chunkIndex: 0,
            metricsJson: "{}",
            blobBytes: blob1,
            importRunId: null,
            updatedAt: args.dayStart,
          },
        ]);

        const pages: Array<{ count: number; isDone: boolean }> = [];
        let cursor: string | null = null;
        let totalScanned = 0;
        let blobLength = 0;
        while (true) {
          const page = await store.scanDailyRollupsPage(
            args.websiteId,
            { kinds: ["archive_breakdown", "audience_hashes"] },
            cursor,
            50,
          );
          pages.push({ count: page.rows.length, isDone: page.isDone });
          totalScanned += page.rows.length;
          for (const row of page.rows) {
            if (row.blobBytes) blobLength += row.blobBytes.byteLength;
          }
          if (page.isDone || !page.nextCursor) break;
          cursor = page.nextCursor;
        }
        const invalidated = await store.invalidateSiteRollups(args.websiteId, {
          kinds: ["archive_breakdown", "audience_hashes"],
          nativeOnly: true,
        });
        const afterInvalidation = await store.scanDailyRollupsPage(
          args.websiteId,
          { kinds: ["archive_breakdown", "audience_hashes"] },
          null,
          50,
        );
        return {
          pagesCount: pages.length,
          totalScanned,
          blobLength,
          invalidatedCount: invalidated.invalidatedCount,
          remainingCount: afterInvalidation.rows.length,
          remainingImportRunId: afterInvalidation.rows[0]?.importRunId ?? null,
        };
      },
    }),

    runAsOfAndFunnelAction: app.action({
      args: {
        websiteId: v.string(),
        startAt: v.number(),
        endAtExclusive: v.number(),
        t1: v.number(),
        t2: v.number(),
        t3: v.number(),
      },
      handler: async (ctx, args): Promise<AsOfFunnelOutput> => {
        const store = new ConvexAnalyticsStore(ctx, {
          internalFunctions: internal.storeInternal,
        });
        const atT1 = await store.queryReportWindow({
          websiteId: args.websiteId,
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          currency: "USD",
          asOf: args.t1 + 6000,
        });
        const atT2Unmapped = await store.queryReportWindow({
          websiteId: args.websiteId,
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          currency: "USD",
          asOf: args.t2,
        });
        const atT2Mapped = await store.queryReportWindow({
          websiteId: args.websiteId,
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          currency: "USD",
          asOf: args.t2,
          fxRatesByCurrencyDay: { "EUR:2026-06-10": 1_100_000 },
        });
        const cohortMismatched = await store.queryReportWindow({
          websiteId: args.websiteId,
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          currency: "USD",
          asOf: args.t2,
          filters: [
            { key: "goal", operator: "is", value: "signup" },
            { key: "metadata.plan", operator: "is", value: "pro" },
          ],
        });
        const cohortMatched = await store.queryReportWindow({
          websiteId: args.websiteId,
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          currency: "USD",
          asOf: args.t2,
          filters: [
            { key: "goal", operator: "is", value: "upgrade" },
            { key: "metadata.plan", operator: "is", value: "pro" },
          ],
        });
        const funnel = await store.queryFunnel({
          websiteId: args.websiteId,
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          currency: "USD",
          fxRatesByCurrencyDay: { "EUR:2026-06-10": 1_100_000 },
          steps: [
            { name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
            { name: "Upgrade", kind: "goal", value: "upgrade", goalCompletionType: "completed" },
            { name: "Paid", kind: "goal", value: "@payment", goalCompletionType: "completed" },
          ],
        });
        const goalProps = await store.queryGoalProperties({
          websiteId: args.websiteId,
          eventName: "upgrade",
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          limit: 10,
          offset: 0,
        });
        const visitorsT1 = await store.queryVisitors({
          websiteId: args.websiteId,
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          currency: "USD",
          asOf: args.t1 + 6000,
          limit: 20,
          offset: 0,
        });
        const visitorsT3 = await store.queryVisitors({
          websiteId: args.websiteId,
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          currency: "USD",
          asOf: args.t3 + 2000,
          limit: 20,
          offset: 0,
        });
        const timelineT1 = await store.queryVisitorTimelines(args.websiteId, ["vis-1"], {
          asOf: args.t1 + 6000,
        });
        const timelineT3 = await store.queryVisitorTimelines(args.websiteId, ["vis-1"], {
          asOf: args.t3 + 2000,
        });
        const activity = await store.queryVisitorActivity(args.websiteId, {
          visitorId: "vis-1",
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          asOf: args.t3 + 2000,
        });
        const botTraffic = await store.queryBotTraffic({
          websiteId: args.websiteId,
          startAt: args.startAt,
          endAtExclusive: args.endAtExclusive,
          timezone: "UTC",
          interval: "day",
          pages: true,
          pageSearch: "/docs/*",
        });
        return {
          atT1,
          atT2Unmapped,
          atT2Mapped,
          cohortMismatched,
          cohortMatched,
          funnel,
          goalProps,
          visitorsT1,
          visitorsT3,
          timelineT1,
          timelineT3,
          activity,
          botTraffic,
        };
      },
    }),

    runDeleteImportAction: app.action({
      args: {
        websiteId: v.string(),
        importRunId: v.string(),
      },
      handler: async (
        ctx,
        args,
      ): Promise<{
        deletedEvents: number;
        deletedSessions: number;
        deletedVisitors: number;
        deletedRollups: number;
      }> => {
        const store = new ConvexAnalyticsStore(ctx, {
          internalFunctions: internal.storeInternal,
        });
        return store.deleteImportRunData(args.websiteId, args.importRunId);
      },
    }),

    runAuthAndDeliveriesAction: app.action({
      args: {
        websiteId: v.string(),
        email: v.string(),
        alertId: v.string(),
      },
      handler: async (ctx, args): Promise<AuthAndDeliveriesOutput> => {
        const store = new ConvexAnalyticsStore(ctx, {
          includeAuthUsers: true,
          internalFunctions: internal.storeInternal,
        });
        const authStore = new ConvexAuthUserStore(ctx, {
          includeAuthUsers: true,
          internalFunctions: internal.storeInternal,
        });
        const user = await authStore.upsertAuthUser({
          email: args.email,
          name: "Action User",
          passwordHash: "hash_1",
        });
        const fetched = await authStore.getAuthUserByEmail(args.email.toUpperCase());
        const updated = await authStore.updateAuthUser(user.id, { name: "Updated Action User" });
        const deliveriesBefore = await store.listDeliveries({
          websiteId: args.websiteId,
          alertId: args.alertId,
          limit: 10,
        });
        await store.deleteAlert(args.websiteId, args.alertId);
        const deliveriesAfterArchive = await store.listDeliveries({
          websiteId: args.websiteId,
          alertId: args.alertId,
          limit: 10,
        });
        return {
          userId: user.id,
          fetchedId: fetched?.id ?? null,
          updatedName: updated?.name ?? null,
          deliveriesBefore,
          deliveriesAfterArchive,
        };
      },
    }),

    runListDeliveriesAction: app.action({
      args: {
        websiteId: v.string(),
        query: v.any(),
      },
      handler: async (
        ctx,
        args,
      ): Promise<Awaited<ReturnType<ConvexAnalyticsStore["listDeliveries"]>>> => {
        const store = new ConvexAnalyticsStore(ctx, {
          internalFunctions: internal.storeInternal,
        });
        return store.listDeliveries({ ...args.query, websiteId: args.websiteId });
      },
    }),

    runGetVisitorsByIdsAction: app.action({
      args: {
        websiteId: v.string(),
        visitorIds: v.array(v.string()),
      },
      handler: async (
        ctx,
        args,
      ): Promise<Awaited<ReturnType<ConvexAnalyticsStore["getVisitorsByIds"]>>> => {
        const store = new ConvexAnalyticsStore(ctx, {
          internalFunctions: internal.storeInternal,
        });
        return store.getVisitorsByIds(args.websiteId, args.visitorIds);
      },
    }),

    runBridgeAction: app.action({
      args: {
        websiteId: v.string(),
        foreignWebsiteId: v.string(),
      },
      handler: async (ctx, args): Promise<BridgeOutput> => {
        const store = new ConvexAnalyticsStore(ctx, {
          internalFunctions: internal.storeInternal,
        });
        const bridge = createConvexUserBridge({
          allowedWebsiteIds: [args.websiteId],
          resolveOverview: async ({ actionCtx }) => {
            expect(typeof actionCtx.runQuery).toBe("function");
            return {
              totals: { registered: 2, paid: 1, active: 1, free: 0, secondaryCount: 3 },
              series: [{ date: "2026-06-10", newAccounts: 2, secondaryCount: 3 }],
            };
          },
          resolveAccounts: async () => [
            {
              accountId: "acct-1",
              email: "alice@example.com",
              displayName: "Alice",
              statusLabel: "Paid",
              statusTone: "success",
              segment: "paid",
              registeredAt: 1_781_049_600_000,
              lastSeenAt: null,
              paidMinor: 5500,
              currency: "USD",
              paymentCount: 1,
              visitorIds: ["vis-1"],
              customFields: {},
              secondaryCount: 3,
            },
            {
              accountId: "acct-2",
              email: "bob@example.com",
              displayName: "Bob",
              statusLabel: "Active",
              statusTone: "info",
              segment: "active",
              registeredAt: 1_781_049_700_000,
              lastSeenAt: null,
              paidMinor: 0,
              currency: "USD",
              paymentCount: 0,
              visitorIds: [],
              customFields: {},
              secondaryCount: 1,
            },
          ],
          resolvePerson360: async ({ query, verifiedVisitor }) => {
            if (!verifiedVisitor && !query.accountId && !query.email) return null;
            return {
              account: {
                accountId: "acct-1",
                email: "alice@example.com",
                displayName: "Alice",
                statusLabel: "Paid",
                statusTone: "success",
                segment: "paid",
                registeredAt: 1_781_049_600_000,
                lastSeenAt: null,
                paidMinor: 5500,
                currency: "USD",
                paymentCount: 1,
                visitorIds: ["vis-1", "vis-foreign"],
                customFields: {},
              },
              payments: [
                {
                  id: "pay_1",
                  provider: "stripe",
                  amountMinor: 5500,
                  currency: "USD",
                  status: "paid",
                  occurredAt: 1_781_056_800_000,
                },
              ],
            };
          },
          resolveVisitorAccounts: async () => ({
            "vis-1": {
              accountId: "acct-1",
              displayName: "Alice",
              email: "alice@example.com",
              segment: "paid",
            },
            "vis-foreign": {
              accountId: "acct-evil",
              displayName: "Evil",
              email: "evil@example.com",
              segment: "paid",
            },
          }),
        });

        const ownerCtx = {
          websiteId: args.websiteId,
          timezone: "UTC",
          currency: "USD",
          store,
          convexActionCtx: ctx,
          operatorRole: "owner" as const,
        };
        const viewerCtx = {
          ...ownerCtx,
          operatorRole: "viewer" as const,
        };

        const overview = await bridge.getOverview(ownerCtx, {
          websiteId: args.websiteId,
          startAt: 1_781_049_600_000,
          endAtExclusive: 1_781_222_400_000,
          timezone: "UTC",
        });
        const sortedByLastSeen = await bridge.listAccounts(ownerCtx, {
          websiteId: args.websiteId,
          sortBy: "lastSeen",
          sortDir: "desc",
          limit: 10,
          offset: 0,
        });
        const personByVisitor = await bridge.getPerson360(ownerCtx, {
          websiteId: args.websiteId,
          visitorId: "vis-1",
        });
        const personByEmail = await bridge.getPerson360(ownerCtx, {
          websiteId: args.websiteId,
          email: "ALICE@example.com",
        });
        const personByForeignVisitor = await bridge.getPerson360(ownerCtx, {
          websiteId: args.websiteId,
          visitorId: "vis-foreign",
        });
        const lookupOwner = await bridge.lookupByVisitorIds(ownerCtx, {
          websiteId: args.websiteId,
          visitorIds: ["vis-1", "vis-foreign"],
        });
        const lookupViewer = await bridge.lookupByVisitorIds(viewerCtx, {
          websiteId: args.websiteId,
          visitorIds: ["vis-1", "vis-foreign"],
        });
        const foreignScopeEmpty = await bridge.lookupByVisitorIds(
          { ...ownerCtx, websiteId: args.foreignWebsiteId },
          {
            websiteId: args.foreignWebsiteId,
            visitorIds: ["vis-foreign"],
          },
        );
        return {
          overview,
          sortedByLastSeen,
          personByVisitor,
          personByEmail,
          personByForeignVisitor,
          lookupOwner,
          lookupViewer,
          foreignScopeEmpty,
        };
      },
    }),
  },
});

describe("@datafest/adapter-convex", () => {
  test("schema defines all 16 mandatory tables + optional authUsers with <= 16 indexes per table", async () => {
    const tables = defineDataFestTables({ includeAuthUsers: true });
    const names = resolveConvexTableNames({ includeAuthUsers: true });
    const expectedKeys = [
      names.authSessions,
      names.websites,
      names.websiteMembers,
      names.apiTokens,
      names.visitors,
      names.visitorSessions,
      names.events,
      names.eventContexts,
      names.checkouts,
      names.funnels,
      names.notes,
      names.alerts,
      names.deliveries,
      names.integrationConnections,
      names.importRuns,
      names.dailyRollups,
      names.authUsers!,
    ];
    expect(expectedKeys.length).toBe(17);
    for (const key of expectedKeys) {
      const def = tables[key];
      expect(def).toBeDefined();
      const exported = (def as unknown as { export: () => { indexes: unknown[] } }).export();
      expect(exported.indexes.length).toBeLessThanOrEqual(16);
    }

    const srcDir = new URL("..", import.meta.url).pathname;
    for (const file of ["schema.ts", "helpers.ts", "store.ts", "userBridge.ts", "index.ts"]) {
      const text = await Bun.file(`${srcDir}${file}`).text();
      expect(text).not.toMatch(/from\s+["']node:/);
    }
  });

  test("atomic ingest, asOf eventContexts fold, cohorts, funnels, FX, rollups & ActionCtx parity", async () => {
    const t = createTest({ transactionLimits: true });
    const day1Start = Date.UTC(2026, 5, 10, 0, 0, 0);
    const day2Start = Date.UTC(2026, 5, 11, 0, 0, 0);
    const day3Start = Date.UTC(2026, 5, 12, 0, 0, 0);
    const t1 = day1Start + 10_000;
    const t2 = day1Start + 20_000;
    const t3 = day2Start + 30_000;

    const setup = await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx, { includeAuthUsers: true });
      const site = await store.createWebsite({
        ownerUserId: "owner-1",
        name: "Convex Test Site",
        domain: "convex.example.com",
        timezone: "UTC",
        currency: "USD",
      });
      await store.updateWebsite(site.websiteId, { rollupCompactedBeforeAt: day2Start });

      const foreignSite = await store.createWebsite({
        ownerUserId: "owner-2",
        name: "Foreign Site",
        domain: "foreign.example.com",
        timezone: "UTC",
        currency: "USD",
      });

      const tok = await store.createApiToken({
        ownerUserId: "owner-1",
        createdByUserId: "owner-1",
        scope: "website",
        websiteId: site.websiteId,
        websiteIds: [site.websiteId],
        name: "ingest",
        keyPrefix: "dfst_k_",
        displayKey: "dfst_k_***",
        digest: "tok_hash_1",
        permissions: ["events:write"],
      });
      const rotated = await store.rotateBotTrafficToken(site.websiteId, {
        previousDigest: null,
        expectedRevision: 0,
        digest: "bot_hash_1",
        displayToken: "dfst_b_***1",
        createdAt: t1,
        createdByUserId: "owner-1",
      });
      expect(rotated).toEqual({ status: "rotated", revision: 1 });
      const rotConflict = await store.rotateBotTrafficToken(site.websiteId, {
        previousDigest: null,
        expectedRevision: 0,
        digest: "bot_hash_2",
        displayToken: "dfst_b_***2",
        createdAt: t2,
        createdByUserId: "owner-1",
      });
      expect(rotConflict).toEqual({ status: "conflict" });

      const batchRes = await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "ev-pv-1",
            kind: "pageview",
            occurredAt: t1,
            receivedAt: t1,
            visitorId: "vis-1",
            sessionId: "sess-1",
            visitOrdinal: 1,
            hostname: "convex.example.com",
            path: "/pricing",
            referrer: "https://google.com/search",
            attributionJson: JSON.stringify({ utm_source: "google", utm_medium: "cpc" }),
            dimensionsJson: JSON.stringify({
              country: "US",
              browser: "Chrome",
              device: "desktop",
              os: "Mac OS",
            }),
            source: "browser",
          },
          {
            eventKey: "ev-pv-1",
            kind: "pageview",
            occurredAt: t1,
            receivedAt: t1,
            visitorId: "vis-1",
            sessionId: "sess-1",
            hostname: "convex.example.com",
            path: "/pricing",
            source: "browser",
          },
          {
            eventKey: "ev-goal-1",
            kind: "goal",
            name: "signup",
            occurredAt: t1 + 2000,
            receivedAt: t1 + 2000,
            visitorId: "vis-1",
            sessionId: "sess-1",
            hostname: "convex.example.com",
            path: "/pricing",
            metadataJson: JSON.stringify({ plan: "free" }),
            source: "public_api",
          },
          {
            eventKey: "ev-goal-2",
            kind: "goal",
            name: "upgrade",
            occurredAt: t1 + 3000,
            receivedAt: t1 + 3000,
            visitorId: "vis-1",
            sessionId: "sess-1",
            hostname: "convex.example.com",
            path: "/pricing",
            metadataJson: JSON.stringify({ plan: "pro" }),
            source: "public_api",
          },
          {
            eventKey: "ev-bot-1",
            kind: "crawler",
            name: "GPTBot",
            occurredAt: t1 + 4000,
            receivedAt: t1 + 4000,
            hostname: "convex.example.com",
            path: "/docs/api",
            metadataJson: JSON.stringify({
              crawlerId: "GPTBot",
              company: "OpenAI",
              userAgent: "GPTBot/1.0",
              category: "training",
              verification: "ip_verified",
              statusCode: "200",
            }),
            source: "crawler",
          },
        ],
      });
      expect(batchRes.accepted).toBe(4);
      expect(batchRes.duplicates).toBe(1);
      expect(batchRes.dirtyDateKeys).toEqual(["2026-06-10"]);

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "capture:stripe:pay_1",
        paymentProvider: "stripe",
        paymentId: "pay_1",
        kind: "capture",
        occurredAt: t1 + 5000,
        receivedAt: t1 + 5000,
        amountMinor: 5000,
        currency: "EUR",
        siteAmountMinor: 5500,
        siteCurrency: "EUR",
        fxRateMicros: 1_000_000,
        fxAt: t1 + 5000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
        attribution: { channel: "Direct" },
      });

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "capture:stripe:pay_1",
        paymentProvider: "stripe",
        paymentId: "pay_1",
        kind: "capture",
        occurredAt: t1 + 5000,
        receivedAt: t2,
        amountMinor: 5000,
        currency: "EUR",
        siteAmountMinor: 5500,
        siteCurrency: "EUR",
        fxRateMicros: 1_000_000,
        fxAt: t1 + 5000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          visitorId: "vis-1",
          sessionId: "sess-1",
          channel: "Paid search",
          hostname: "convex.example.com",
          path: "/checkout",
        },
      });

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "ev-pv-2",
            kind: "pageview",
            occurredAt: t3,
            receivedAt: t3,
            visitorId: "vis-1",
            sessionId: "sess-2",
            visitOrdinal: 2,
            hostname: "convex.example.com",
            path: "/dashboard",
            dimensionsJson: JSON.stringify({ country: "CA", browser: "Firefox" }),
            source: "browser",
          },
        ],
      });

      await store.linkVisitorToExternalUser({
        websiteId: site.websiteId,
        visitorId: "vis-1",
        externalUserId: "acct-1",
        profileId: "prof-1",
        traitName: "Alice",
        nowMs: t3 + 1000,
      });

      const softDelRes = await store.softDeleteGoals({
        websiteId: site.websiteId,
        visitorId: "vis-1",
        name: "signup",
        deletedAt: t3 + 5000,
      });
      expect(softDelRes.deletedCount).toBe(1);

      const replayAfterTombstone = await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "ev-goal-1",
            kind: "goal",
            name: "signup",
            occurredAt: t1 + 2000,
            receivedAt: t3 + 6000,
            visitorId: "vis-1",
            source: "public_api",
          },
        ],
      });
      expect(replayAfterTombstone.tombstonedSkipped).toBe(1);
      expect(replayAfterTombstone.accepted).toBe(0);

      await store.ingestBatch({
        websiteId: foreignSite.websiteId,
        events: [
          {
            eventKey: "ev-foreign-1",
            kind: "pageview",
            occurredAt: t1,
            receivedAt: t1,
            visitorId: "vis-foreign",
            sessionId: "sess-foreign",
            path: "/foreign",
            source: "browser",
          },
        ],
      });

      const alert = await store.saveAlert({
        websiteId: site.websiteId,
        alertId: "alert-1",
        name: "Sale",
        trigger: "capture",
        destinationType: "email",
        recipientsJson: JSON.stringify(["ops@example.com"]),
        message: "New sale",
        enabled: true,
      });
      const d1 = await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        dedupKey: "alert:alert-1:ev-1",
        kind: "alert",
        alertId: alert.alertId,
        alertName: "Sale",
        recipient: "ops@example.com",
        subject: "Sale",
        body: "New sale",
        status: "pending",
        triggeredAt: t3,
      });
      const d1Dup = await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        dedupKey: "alert:alert-1:ev-1",
        kind: "alert",
        alertId: alert.alertId,
        alertName: "Sale",
        recipient: "ops@example.com",
        subject: "Sale",
        body: "New sale",
        status: "pending",
        triggeredAt: t3,
      });
      expect(d1.inserted).toBe(true);
      expect(d1Dup.inserted).toBe(false);
      await store.updateDeliveryStatus(d1.delivery.id, "sent", { providerMessageId: "msg-1" });

      return {
        siteId: site.websiteId,
        foreignSiteId: foreignSite.websiteId,
        tokId: tok.id,
        alertId: alert.alertId,
      };
    });

    const bulkRes = await t.action(api.testActions.runBulkRollupsAndScan, {
      websiteId: setup.siteId,
      count: 135,
      dayStart: day1Start,
      dayEnd: day2Start,
    });
    expect(bulkRes.totalScanned).toBe(137);
    expect(bulkRes.pagesCount).toBe(3);
    expect(bulkRes.blobLength).toBe(64);
    expect(bulkRes.invalidatedCount).toBe(136);
    expect(bulkRes.remainingCount).toBe(1);
    expect(bulkRes.remainingImportRunId).toBe("import_roll_1");

    const analytics = await t.action(api.testActions.runAsOfAndFunnelAction, {
      websiteId: setup.siteId,
      startAt: day1Start,
      endAtExclusive: day3Start,
      t1,
      t2,
      t3,
    });

    expect(analytics.atT1.summary.visitors).toBe(1);
    expect(analytics.atT1.summary.payments).toBe(0);
    expect(analytics.atT1.summary.pageviews).toBe(1);
    expect(analytics.atT1.breakdowns.country[0]?.value).toBe("US");

    expect(analytics.atT2Unmapped.summary.payments).toBe(1);
    expect(analytics.atT2Unmapped.unmappedCurrencyDays).toEqual([
      { currency: "EUR", dateKey: "2026-06-10" },
    ]);
    expect(analytics.atT2Mapped.summary.grossMinor).toBe(5500);
    expect(analytics.atT2Mapped.unmappedCurrencyDays).toBeUndefined();

    expect(analytics.cohortMismatched.summary.visitors).toBe(0);
    expect(analytics.cohortMatched.summary.visitors).toBe(1);

    expect(analytics.funnel.steps.map((s) => s.visitors)).toEqual([1, 1, 1]);
    expect(analytics.funnel.steps[2]?.revenueMinor).toBe(5500);
    expect(analytics.goalProps.rows).toEqual([{ key: "plan", completions: 1, visitors: 1 }]);

    expect(analytics.visitorsT1.rows[0]?.externalUserId).toBeNull();
    expect(analytics.visitorsT1.rows[0]?.goalsCount).toBe(2);
    expect(analytics.visitorsT3.rows[0]?.externalUserId).toBe("acct-1");
    expect(analytics.visitorsT3.rows[0]?.visitCount).toBe(2);

    expect(analytics.timelineT1["vis-1"]?.events.map((e) => e.eventKey)).toEqual([
      "ev-pv-1",
      "ev-goal-1",
      "ev-goal-2",
    ]);
    expect(analytics.timelineT3["vis-1"]?.events.length).toBeGreaterThanOrEqual(4);
    expect(analytics.activity.days.length).toBe(2);
    expect(analytics.botTraffic.summary.requestCount).toBe(1);
    expect(analytics.botTraffic.summary.trainingRequests).toBe(1);
    expect(analytics.botTraffic.pages[0]?.path).toBe("/docs/api");

    const authAndDeliv = await t.action(api.testActions.runAuthAndDeliveriesAction, {
      websiteId: setup.siteId,
      email: "Admin@Example.com",
      alertId: setup.alertId,
    });
    expect(authAndDeliv.fetchedId).toBe(authAndDeliv.userId);
    expect(authAndDeliv.updatedName).toBe("Updated Action User");
    expect(authAndDeliv.deliveriesBefore.counts).toEqual({
      sent: 1,
      failed: 0,
      total: 1,
    });
    expect(authAndDeliv.deliveriesAfterArchive.counts).toEqual({
      sent: 1,
      failed: 0,
      total: 1,
    });

    const bridgeRes = await t.action(api.testActions.runBridgeAction, {
      websiteId: setup.siteId,
      foreignWebsiteId: setup.foreignSiteId,
    });
    expect(bridgeRes.sortedByLastSeen.rows[0]?.accountId).toBe("acct-1");
    expect(bridgeRes.personByVisitor?.account.visitorIds).toEqual(["vis-1"]);
    expect(bridgeRes.personByEmail?.account.accountId).toBe("acct-1");
    expect(bridgeRes.personByForeignVisitor).toBeNull();
    expect(Object.keys(bridgeRes.lookupOwner)).toEqual(["vis-1"]);
    expect(bridgeRes.lookupOwner["vis-1"]?.email).toBe("alice@example.com");
    expect(bridgeRes.lookupViewer["vis-1"]).toBeDefined();
    expect("email" in bridgeRes.lookupViewer["vis-1"]!).toBe(false);
    expect(bridgeRes.foreignScopeEmpty).toEqual({});
  });

  test("deleteImportRunData deletes >200 imported events cleanly and preserves shared visitors", async () => {
    const t = createTest({ transactionLimits: true });
    const dayStart = Date.UTC(2026, 4, 1, 0, 0, 0);
    const dayEnd = dayStart + 86_400_000;

    const { siteId, importRunId } = await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      const site = await store.createWebsite({
        ownerUserId: "owner-imp",
        name: "Import Delete Site",
        domain: "import.example.com",
        timezone: "UTC",
        currency: "USD",
      });
      const run = await store.createImportRun({
        websiteId: site.websiteId,
        source: "json",
        startAt: dayStart,
        endAtExclusive: dayEnd,
        timezone: "UTC",
        manifestJson: "{}",
        cursorJson: "{}",
        checksumSha256: "abc",
        statsJson: "{}",
      });

      const batch1 = [];
      for (let i = 0; i < 110; i++) {
        batch1.push({
          eventKey: `imp_ev_${i}`,
          kind: "pageview" as const,
          source: "import" as const,
          occurredAt: dayStart + i * 1000,
          receivedAt: dayStart + i * 1000,
          visitorId: i < 5 ? "vis_orphan" : "vis_shared",
          sessionId: i < 5 ? "sess_orphan" : "sess_imp_shared",
          path: "/imported",
          importRunId: run.id,
        });
      }
      const batch2 = [];
      for (let i = 110; i < 215; i++) {
        batch2.push({
          eventKey: `imp_ev_${i}`,
          kind: "pageview" as const,
          source: "import" as const,
          occurredAt: dayStart + i * 1000,
          receivedAt: dayStart + i * 1000,
          visitorId: "vis_shared",
          sessionId: "sess_imp_shared",
          path: "/imported",
          importRunId: run.id,
        });
      }
      await store.ingestBatch({ websiteId: site.websiteId, events: batch1 });
      await store.ingestBatch({ websiteId: site.websiteId, events: batch2 });
      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "native_ev_shared",
            kind: "pageview",
            source: "browser",
            occurredAt: dayStart + 400_000,
            receivedAt: dayStart + 400_000,
            visitorId: "vis_shared",
            sessionId: "sess_native_shared",
            path: "/native",
          },
        ],
      });
      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "site_day",
          dateKey: "2026-05-01",
          startAt: dayStart,
          endAtExclusive: dayEnd,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "summary",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ visitors: 2 }),
          importRunId: run.id,
          updatedAt: dayStart,
        },
        {
          kind: "site_day",
          dateKey: "2026-05-02",
          startAt: dayEnd,
          endAtExclusive: dayEnd + 86_400_000,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "summary",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ visitors: 1 }),
          importRunId: null,
          updatedAt: dayStart,
        },
      ]);
      return { siteId: site.websiteId, importRunId: run.id };
    });

    const delRes = await t.action(api.testActions.runDeleteImportAction, {
      websiteId: siteId,
      importRunId,
    });
    expect(delRes.deletedEvents).toBe(215);
    expect(delRes.deletedSessions).toBe(2);
    expect(delRes.deletedVisitors).toBe(1);
    expect(delRes.deletedRollups).toBe(1);

    await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      expect(await store.getVisitor(siteId, "vis_orphan")).toBeNull();
      expect(await store.getVisitor(siteId, "vis_shared")).not.toBeNull();
    });
  });

  test("UserBridge enforces strict ActionCtx and scope configuration", async () => {
    expect(() =>
      createConvexUserBridge({
        resolveOverview: async () => ({
          totals: { registered: 0, paid: 0, active: 0, free: 0, secondaryCount: 0 },
          series: [],
        }),
        resolveAccounts: async () => [],
        resolvePerson360: async () => null,
        resolveVisitorAccounts: async () => ({}),
      }),
    ).toThrow();

    const bridge = createConvexUserBridge({
      allowedWebsiteIds: ["ws_1"],
      resolveOverview: async () => ({
        totals: { registered: 0, paid: 0, active: 0, free: 0, secondaryCount: 0 },
        series: [],
      }),
      resolveAccounts: async () => [],
      resolvePerson360: async () => null,
      resolveVisitorAccounts: async () => ({}),
    });

    const t = createTest({ transactionLimits: true });
    await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      await expect(
        bridge.getOverview(
          {
            websiteId: "ws_1",
            timezone: "UTC",
            currency: "USD",
            store,
          },
          {
            websiteId: "ws_1",
            startAt: 0,
            endAtExclusive: 1000,
            timezone: "UTC",
          },
        ),
      ).rejects.toThrow(/convexActionCtx/i);
    });
  });

  test("enforces site_day breakdown retention, archive events, browser_backfill, refund null safety, multi-goal numeric filters, OAuth cascade, watermark reset, cross-window sessions, visitor revenueMetric, GSC 0..1 CTR, and ActionCtx listDeliveries parity", async () => {
    const t = createTest({ transactionLimits: true });
    const d0 = Date.UTC(2026, 7, 1, 0, 0, 0);
    const d1 = Date.UTC(2026, 7, 2, 0, 0, 0);
    const d2 = Date.UTC(2026, 7, 3, 0, 0, 0);
    const d3 = Date.UTC(2026, 7, 4, 0, 0, 0);
    const d5 = Date.UTC(2026, 7, 6, 0, 0, 0);

    const websiteId = await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      const site = await store.createWebsite({
        ownerUserId: "u_conv_inv",
        domain: "conv-invariants.example.com",
        timezone: "UTC",
        currency: "USD",
      });

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "cv_bf_lim",
            kind: "goal",
            name: "checkout_started",
            occurredAt: d1 + 1_000,
            receivedAt: d1 + 1_000,
            visitorId: "cv_v_bf",
            sessionId: "cv_s_bf",
            requestedSessionId: "cv_s_bf",
            entryContext: "limited",
            source: "server",
          },
        ],
      });
      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "cv_bf_pv",
            kind: "pageview",
            occurredAt: d1 + 2_000,
            receivedAt: d1 + 5_000,
            visitorId: "cv_v_bf",
            sessionId: "cv_s_bf",
            entryContext: "complete",
            hostname: "app.conv.test",
            path: "/app",
            referrer: "https://google.com",
            channel: "Organic search",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
        ],
      });
      const bfTimeline = await store.queryVisitorTimelines(site.websiteId, ["cv_v_bf"]);
      const bfEv = bfTimeline.cv_v_bf?.events.find((e) => e.eventKey === "cv_bf_lim");
      expect(bfEv?.channel).toBe("Organic search");
      const bfDbRow = await (ctx.db as any)
        .query("dfEvents")
        .withIndex("by_site_key", (q: any) =>
          q.eq("websiteId", site.websiteId).eq("eventKey", "cv_bf_lim"),
        )
        .first();
      expect(bfDbRow?.entryContext).toBe("complete");

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "cv_mg_1",
            kind: "goal",
            name: "step_a",
            occurredAt: d2 + 1_000,
            receivedAt: d2 + 1_000,
            visitorId: "cv_v_multi",
            sessionId: "cv_s_multi",
            metadataJson: JSON.stringify({ score: "10" }),
            source: "browser",
          },
          {
            eventKey: "cv_mg_2",
            kind: "goal",
            name: "step_b",
            occurredAt: d2 + 2_000,
            receivedAt: d2 + 2_000,
            visitorId: "cv_v_multi",
            sessionId: "cv_s_multi",
            metadataJson: JSON.stringify({ score: "10" }),
            source: "browser",
          },
          {
            eventKey: "cv_mg_low_1",
            kind: "goal",
            name: "step_a",
            occurredAt: d2 + 3_000,
            receivedAt: d2 + 3_000,
            visitorId: "cv_v_low",
            sessionId: "cv_s_low",
            metadataJson: JSON.stringify({ score: "2" }),
            source: "browser",
          },
          {
            eventKey: "cv_mg_low_2",
            kind: "goal",
            name: "step_b",
            occurredAt: d2 + 3_500,
            receivedAt: d2 + 3_500,
            visitorId: "cv_v_low",
            sessionId: "cv_s_low",
            metadataJson: JSON.stringify({ score: "2" }),
            source: "browser",
          },
          {
            eventKey: "cv_cross_1",
            kind: "pageview",
            occurredAt: d2 - 600_000,
            receivedAt: d2 - 600_000,
            visitorId: "cv_v_cross",
            sessionId: "cv_s_cross",
            path: "/landing",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "cv_cross_2",
            kind: "pageview",
            occurredAt: d2 + 4_000,
            receivedAt: d2 + 4_000,
            visitorId: "cv_v_cross",
            sessionId: "cv_s_cross",
            path: "/inner",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
        ],
      });

      const cohortMulti = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d2,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        filters: [
          { key: "goal", operator: "is", value: "step_a" },
          { key: "goal", operator: "is", value: "step_b" },
          { key: "metadata.score", operator: "gte", value: "9" },
        ],
        fields: ["page"],
      });
      expect(cohortMulti.summary.visitors).toBe(1);

      const crossReport = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d2,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        filters: [{ key: "visitorId", operator: "is", value: "cv_v_cross" }],
        fields: ["page"],
      });
      expect(crossReport.summary.sessions).toBe(1);
      expect(crossReport.summary.bounces).toBe(0);
      expect(crossReport.summary.durationMsSum).toBe(604_000);
      expect(crossReport.breakdowns.page?.[0]?.bounceRatePercent).toBe(0);
      expect(crossReport.breakdowns.page?.[0]?.avgSessionDurationMs).toBe(604_000);

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "cv_cap_inh",
        paymentProvider: "stripe",
        paymentId: "pi_cv_inh",
        kind: "capture",
        occurredAt: d2 + 10_000,
        receivedAt: d2 + 10_000,
        amountMinor: 5_000,
        currency: "USD",
        siteAmountMinor: 5_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d2 + 10_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          visitorId: "cv_v_multi",
          sessionId: "cv_s_multi",
          hostname: "pay.conv.test",
          channel: "Paid search",
        },
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "cv_ref_inh",
        paymentProvider: "stripe",
        paymentId: "pi_cv_inh",
        refundId: "re_cv_inh",
        kind: "refund",
        occurredAt: d2 + 11_000,
        receivedAt: d2 + 11_000,
        amountMinor: 2_000,
        currency: "USD",
        siteAmountMinor: 2_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d2 + 11_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
      });

      const netVis = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: d2,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        revenueMetric: "net",
        filters: [{ key: "visitorId", operator: "is", value: "cv_v_multi" }],
        limit: 10,
        offset: 0,
      });
      expect(netVis.rows[0]?.revenueMinor).toBe(3_000);
      const inhTl = await store.queryVisitorTimelines(site.websiteId, ["cv_v_multi"]);
      const inhRefund = inhTl.cv_v_multi?.events.find((e) => e.eventKey === "cv_ref_inh");
      expect(inhRefund?.hostname).toBe("pay.conv.test");
      expect(inhRefund?.channel).toBe("Paid search");

      const grossVis = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: d2,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        revenueMetric: "gross",
        filters: [{ key: "visitorId", operator: "is", value: "cv_v_multi" }],
        limit: 10,
        offset: 0,
      });
      expect(grossVis.rows[0]?.revenueMinor).toBe(5_000);

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "cv_ref_nullguard",
        paymentProvider: "stripe",
        paymentId: "pi_cv_null",
        refundId: "re_cv_null",
        kind: "refund",
        occurredAt: d2 + 12_000,
        receivedAt: d2 + 12_000,
        amountMinor: 1_000,
        currency: "USD",
        siteAmountMinor: 1_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d2 + 12_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
        attribution: { visitorId: "cv_v_keep", hostname: "keep.conv.test", channel: "Organic" },
      });
      const matchedNull = await store.matchRefundsToCapture(site.websiteId, "pi_cv_null", {
        visitorId: "cv_v_keep",
        hostname: null as unknown as string,
        channel: "Referral",
      });
      expect(matchedNull).toBe(1);
      const keepTl = await store.queryVisitorTimelines(site.websiteId, ["cv_v_keep"]);
      const keptRef = keepTl.cv_v_keep?.events.find((e) => e.eventKey === "cv_ref_nullguard");
      expect(keptRef?.hostname).toBe("keep.conv.test");
      expect(keptRef?.channel).toBe("Referral");

      await store.saveAuthSession({
        userId: "u_conv_inv",
        kind: "oauth_code",
        tokenHash: "cv_code_1",
        clientId: "cli_cv",
        consentId: "con_cv_1",
        tokenFamilyId: "fam_cv_1",
        expiresAt: d5,
      });
      await store.saveAuthSession({
        userId: "u_conv_inv",
        kind: "oauth_token",
        tokenHash: "cv_tok_1",
        clientId: "cli_cv",
        consentId: "con_cv_1",
        tokenFamilyId: "fam_cv_1",
        expiresAt: d5,
      });
      const oaTok = await store.createApiToken({
        ownerUserId: "u_conv_inv",
        createdByUserId: "u_conv_inv",
        oauthConsentId: "con_cv_1",
        scope: "account",
        websiteIds: [],
        permissions: ["analytics:read"],
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_****",
        digest: "dig_cv_oa_1",
        isMobile: false,
      });
      const consumed1 = await store.consumeOAuthCode("cv_code_1", d2);
      expect(consumed1.status).toBe("ok");
      expect(consumed1.consentId).toBe("con_cv_1");
      expect(consumed1.tokenFamilyId).toBe("fam_cv_1");
      const consumedReplay = await store.consumeOAuthCode("cv_code_1", d2 + 100);
      expect(consumedReplay.status).toBe("consumed_reuse");
      const oaSessions = await store.listAuthSessionsByUserOrClient({
        userId: "u_conv_inv",
        kind: "oauth_token",
      });
      expect(oaSessions.find((s) => s.tokenHash === "cv_tok_1")?.revokedAt).not.toBeNull();
      const activeTokens = await store.listApiTokens({ ownerUserId: "u_conv_inv" });
      expect(activeTokens.some((tok) => tok.id === oaTok.id)).toBe(false);

      await store.upsertWebsiteMember({
        websiteId: site.websiteId,
        email: "nullexp-conv@example.test",
        role: "viewer",
        status: "pending",
        invitedByUserId: "u_conv_inv",
        invitationTokenHash: "cv_null_exp_hash",
        invitationExpiresAt: null,
      });
      expect(
        await store.activateWebsiteInvitation({
          tokenHash: "cv_null_exp_hash",
          userId: "u_conv_null",
          nowMs: d2,
        }),
      ).toBeNull();

      await store.upsertWebsiteMember({
        websiteId: site.websiteId,
        email: "zeroexp-conv@example.test",
        role: "viewer",
        status: "pending",
        invitedByUserId: "u_conv_inv",
        invitationTokenHash: "cv_zero_exp_hash",
        invitationExpiresAt: 0,
      });
      expect(
        await store.activateWebsiteInvitation({
          tokenHash: "cv_zero_exp_hash",
          userId: "u_conv_zero",
          nowMs: d2,
        }),
      ).toBeNull();

      await store.updateWebsite(site.websiteId, { rollupCompactedBeforeAt: d2 });
      const digestBf = new Uint8Array(32);
      const hexBf = await sha256Hex(`df:${site.websiteId}:cv_v_bf`);
      for (let i = 0; i < 32; i++) {
        digestBf[i] = parseInt(hexBf.slice(i * 2, i * 2 + 2), 16);
      }
      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "site_day",
          dateKey: "2026-08-02",
          startAt: d1,
          endAtExclusive: d2,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ visitors: 1, sessions: 1, pageviews: 1, events: 2 }),
          importRunId: null,
          updatedAt: d2,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-08-02",
          startAt: d1,
          endAtExclusive: d2,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: digestBf,
          importRunId: null,
          updatedAt: d2,
        },
      ]);
      const withSiteDay = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d1,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        fields: ["page", "country"],
      });
      expect(withSiteDay.breakdowns.page?.find((p) => p.value === "/app")?.visitors).toBe(1);
      expect(withSiteDay.breakdowns.country?.find((c) => c.value === "US")?.visitors).toBe(2);

      await store.invalidateSiteRollups(site.websiteId, { kinds: ["site_day"] });
      const afterInvSite = await store.getWebsiteById(site.websiteId);
      expect(afterInvSite?.rollupCompactedBeforeAt).toBeNull();

      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "archive_period",
          dateKey: "2026-08-01",
          startAt: d0,
          endAtExclusive: d1,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ visitors: 0, sessions: 0, pageviews: 0, payments: 0, events: 9 }),
          importRunId: "imp_cv_hist",
          updatedAt: d5,
        },
        {
          kind: "archive_breakdown",
          dateKey: "2026-08-01",
          startAt: d0,
          endAtExclusive: d1,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "country",
          dimensionValue: "AU",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ visitors: 2, sessions: 2, pageviews: 0, payments: 0, events: 14 }),
          importRunId: "imp_cv_hist",
          updatedAt: d5,
        },
        {
          kind: "search_day",
          dateKey: "2026-08-02",
          startAt: d1,
          endAtExclusive: d2,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "/app",
          dimensionValue: "convex ctr",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ clicks: 12, impressions: 100, position: 1.5 }),
          importRunId: null,
          updatedAt: d2,
        },
      ]);
      const gsc = await store.getSearchConsoleRollups(site.websiteId, {
        startAt: d1,
        endAtExclusive: d2,
        timezone: "UTC",
        searchPath: "/app",
      });
      expect(gsc.rows[0]?.ctr).toBe(0.12);

      const beforeArch = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d0,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        asOf: d3,
      });
      expect(beforeArch.firstObservedAt).toBe(d1 + 1_000);

      const liveArch = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d0,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        fields: ["country"],
      });
      expect(liveArch.firstObservedAt).toBe(d0);
      expect(liveArch.breakdowns.country?.find((c) => c.value === "AU")?.events).toBe(14);

      const alert = await store.saveAlert({
        websiteId: site.websiteId,
        alertId: "alt_deliv_parity",
        name: "Deliv Alert",
        trigger: "capture",
        destinationType: "email",
        recipientsJson: JSON.stringify(["a@b.test"]),
        message: "Spike",
        enabled: true,
      });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        kind: "alert",
        dedupKey: "del_1",
        recipient: "a@b.test",
        subject: "Spike",
        body: "b1",
        status: "sent",
        triggeredAt: 1000,
      });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        kind: "alert",
        dedupKey: "del_2",
        recipient: "a@b.test",
        subject: "Spike",
        body: "b2",
        status: "failed",
        triggeredAt: 2000,
      });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        kind: "alert",
        dedupKey: "del_3",
        recipient: "a@b.test",
        subject: "Spike",
        body: "b3",
        status: "sent",
        triggeredAt: 3000,
      });

      const dbPage1 = await store.listDeliveries({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        status: "sent",
        limit: 2,
        offset: 0,
      });
      expect(dbPage1.rows.map((r) => r.dedupKey)).toEqual(["del_3", "del_1"]);
      expect(dbPage1.hasMore).toBe(false);

      const dbAll1 = await store.listDeliveries({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        limit: 2,
        offset: 0,
      });
      expect(dbAll1.rows.map((r) => r.dedupKey)).toEqual(["del_3", "del_2"]);
      expect(dbAll1.hasMore).toBe(true);
      const dbAll2 = await store.listDeliveries({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        limit: 2,
        offset: 2,
      });
      expect(dbAll2.rows.map((r) => r.dedupKey)).toEqual(["del_1"]);
      expect(dbAll2.hasMore).toBe(false);

      return site.websiteId;
    });

    const actSent = await t.action(api.testActions.runListDeliveriesAction, {
      websiteId,
      query: { status: "sent", limit: 2, offset: 0 },
    });
    expect(actSent.rows.map((r: any) => r.dedupKey)).toEqual(["del_3", "del_1"]);
    expect(actSent.hasMore).toBe(false);

    const actPage1 = await t.action(api.testActions.runListDeliveriesAction, {
      websiteId,
      query: { limit: 2, offset: 0 },
    });
    expect(actPage1.rows.map((r: any) => r.dedupKey)).toEqual(["del_3", "del_2"]);
    expect(actPage1.hasMore).toBe(true);

    const actPage2 = await t.action(api.testActions.runListDeliveriesAction, {
      websiteId,
      query: { limit: 2, offset: 2 },
    });
    expect(actPage2.rows.map((r: any) => r.dedupKey)).toEqual(["del_1"]);
    expect(actPage2.hasMore).toBe(false);
  });

  test("verifies calendar alignment, breakdown bounce mixing, and multi-currency archive parity on Convex", async () => {
    const t = createTest();
    const { websiteId, alertId, expectedTokenHash, d1, d2, d3, d4 } = await t.run(async (ctx) => {
      const store = createConvexAnalyticsStore(ctx);
      const site = await store.createWebsite({
        ownerUserId: "u_parity_cv_owner",
        domain: "cv-parity.example.test",
        timezone: "UTC",
        currency: "USD",
      });

      const d1Ms = Date.UTC(2026, 8, 20, 0, 0, 0);
      const d2Ms = Date.UTC(2026, 8, 21, 0, 0, 0);
      const d3Ms = Date.UTC(2026, 8, 22, 0, 0, 0);
      const d4Ms = Date.UTC(2026, 8, 23, 0, 0, 0);

      const h1 = new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`df:${site.websiteId}:cv_a1`)),
      );
      const h2 = new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`df:${site.websiteId}:cv_a2`)),
      );
      const twoHashes = new Uint8Array(64);
      twoHashes.set(h1, 0);
      twoHashes.set(h2, 32);

      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "archive_period",
          dateKey: "2026-09-20",
          startAt: d1Ms,
          endAtExclusive: d2Ms,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({
            visitors: 2,
            newVisitors: 1,
            returningVisitors: 1,
            customers: 1,
            sessions: 2,
            pageviews: 3,
            bounces: 1,
            durationMsSum: 20_000,
            payments: 1,
            grossMinor: 1_000,
          }),
          importRunId: "imp_cv_mix_1",
          updatedAt: d3Ms,
        },
        {
          kind: "archive_breakdown",
          dateKey: "2026-09-20",
          startAt: d1Ms,
          endAtExclusive: d2Ms,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "country",
          dimensionValue: "US",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({
            visitors: 2,
            customers: 0,
            sessions: 2,
            pageviews: 2,
            events: 2,
            bounces: 1,
            durationMsSum: 20_000,
            payments: 0,
            grossMinor: 0,
          }),
          importRunId: "imp_cv_mix_1",
          updatedAt: d3Ms,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-09-20",
          startAt: d1Ms,
          endAtExclusive: d2Ms,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: twoHashes,
          importRunId: "imp_cv_mix_1",
          updatedAt: d3Ms,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-09-20",
          startAt: d1Ms,
          endAtExclusive: d2Ms,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "customer",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: h1,
          importRunId: "imp_cv_mix_1",
          updatedAt: d3Ms,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-09-20",
          startAt: d1Ms,
          endAtExclusive: d2Ms,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "new_visitor",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: h1,
          importRunId: "imp_cv_mix_1",
          updatedAt: d3Ms,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-09-20",
          startAt: d1Ms,
          endAtExclusive: d2Ms,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "returning_visitor",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: twoHashes,
          importRunId: "imp_cv_mix_1",
          updatedAt: d3Ms,
        },
        {
          kind: "archive_period",
          dateKey: "2026-09-21",
          startAt: d2Ms,
          endAtExclusive: d3Ms,
          timezone: "UTC",
          siteCurrency: "USD",
          archiveCurrency: "EUR",
          archiveMetricsJson: JSON.stringify({
            visitors: 3,
            newVisitors: 1,
            returningVisitors: 0,
            customers: 1,
            sessions: 3,
            pageviews: 4,
            bounces: 1,
            durationMsSum: 30_000,
            payments: 1,
            grossMinor: 5_000,
          }),
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({
            visitors: 3,
            newVisitors: 1,
            returningVisitors: 0,
            customers: 1,
            sessions: 3,
            pageviews: 4,
            bounces: 1,
            durationMsSum: 30_000,
            payments: 1,
            grossMinor: 5_000,
          }),
          importRunId: "imp_cv_mix_2",
          updatedAt: d3Ms,
        },
      ]);

      const exactDay1 = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d1Ms,
        endAtExclusive: d2Ms,
        timezone: "UTC",
        currency: "USD",
      });
      expect(exactDay1.coverage).toEqual({ complete: true, visitorDedup: "exact" });
      expect(exactDay1.summary.returningVisitors).toBe(1);

      const mixed = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d1Ms,
        endAtExclusive: d3Ms,
        timezone: "UTC",
        currency: "USD",
        fxRatesByCurrencyDay: { "EUR:2026-09-21": 1_200_000 },
      });
      expect(mixed.coverage).toEqual({
        complete: false,
        visitorDedup: "approximate",
        visitorRange: [3, 5],
      });
      expect(mixed.summary.grossMinor).toBe(7_000);
      expect(mixed.unmappedCurrencyDays).toBeUndefined();

      const idemNow = Date.UTC(2026, 8, 25, 0, 0, 0);
      const idemRec = await store.recordOAuthWriteIdempotency({
        userId: "u_parity_cv_owner",
        clientId: "cli_cv",
        consentId: "con_cv",
        idempotencyKey: "key_cv_1",
        argsHash: "arg_1",
        cachedResultJson: JSON.stringify({ ok: true }),
        expiresAt: idemNow + 60_000,
        nowMs: idemNow,
      });
      expect(idemRec.status).toBe("recorded");
      const tokenHashExpected = `idem:${await sha256Hex("u_parity_cv_owner:cli_cv:con_cv:key_cv_1")}`;
      const authDocs = await (ctx.db as any).query("dfAuthSessions").collect();
      const matchingAuth = authDocs.find(
        (doc: any) => doc.clientId === "cli_cv" && doc.idempotencyKey === "key_cv_1",
      );
      expect(matchingAuth?.tokenHash).toBe(tokenHashExpected);

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "cv_hb_pv",
            kind: "pageview",
            occurredAt: d3Ms + 1_000,
            receivedAt: d3Ms + 1_000,
            visitorId: "vis_cv_hb",
            sessionId: "sess_cv_hb",
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "cv_hb_ping",
            kind: "heartbeat",
            occurredAt: d3Ms + 1_500,
            receivedAt: d3Ms + 1_500,
            visitorId: "vis_cv_hb",
            sessionId: "sess_cv_hb",
            path: "/pricing",
            metadataJson: JSON.stringify({ elapsed_seconds: 20 }),
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "cv_hb_out",
            kind: "outbound",
            occurredAt: d3Ms + 1_700,
            receivedAt: d3Ms + 1_700,
            visitorId: "vis_cv_hb",
            sessionId: "sess_cv_hb",
            path: "/pricing",
            metadataJson: JSON.stringify({ protocol: "https", destination: "docs.example.test" }),
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "cv_us2_a",
            kind: "pageview",
            occurredAt: d3Ms + 2_000,
            receivedAt: d3Ms + 2_000,
            visitorId: "vis_cv_us2",
            sessionId: "sess_cv_us2",
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "cv_us2_b",
            kind: "pageview",
            occurredAt: d3Ms + 22_000,
            receivedAt: d3Ms + 22_000,
            visitorId: "vis_cv_us2",
            sessionId: "sess_cv_us2",
            path: "/docs",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "cv_v2_pv",
            kind: "pageview",
            occurredAt: d3Ms + 3_000,
            receivedAt: d3Ms + 3_000,
            visitorId: "vis_cv_ref",
            sessionId: "sess_cv_ref",
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "CA" }),
            source: "browser",
          },
          {
            eventKey: "cv_v2_g1",
            kind: "goal",
            name: "signup",
            occurredAt: d3Ms + 3_500,
            receivedAt: d3Ms + 3_500,
            visitorId: "vis_cv_ref",
            sessionId: "sess_cv_ref",
            path: "/pricing",
            metadataJson: JSON.stringify({ score: "12.5" }),
            dimensionsJson: JSON.stringify({ country: "CA" }),
            source: "browser",
          },
          {
            eventKey: "cv_v2_g2",
            kind: "goal",
            name: "upgrade",
            occurredAt: d3Ms + 4_000,
            receivedAt: d3Ms + 4_000,
            visitorId: "vis_cv_ref",
            sessionId: "sess_cv_ref",
            path: "/pricing",
            metadataJson: JSON.stringify({ score: "15" }),
            dimensionsJson: JSON.stringify({ country: "CA" }),
            source: "browser",
          },
        ],
      });

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "cv_cap_full_ref",
        paymentProvider: "stripe",
        paymentId: "pi_cv_full_ref",
        kind: "capture",
        occurredAt: d3Ms + 3_600,
        receivedAt: d3Ms + 3_600,
        amountMinor: 4_000,
        currency: "USD",
        siteAmountMinor: 4_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d3Ms + 3_600,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: { visitorId: "vis_cv_ref", sessionId: "sess_cv_ref" },
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "cv_ref_full_ref",
        paymentProvider: "stripe",
        paymentId: "pi_cv_full_ref",
        refundId: "re_cv_full_ref",
        kind: "refund",
        occurredAt: d3Ms + 3_700,
        receivedAt: d3Ms + 3_700,
        amountMinor: 4_000,
        currency: "USD",
        siteAmountMinor: 4_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d3Ms + 3_700,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
      });

      const blendedMixed = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d1Ms,
        endAtExclusive: d4Ms,
        timezone: "UTC",
        currency: "USD",
        fxRatesByCurrencyDay: { "EUR:2026-09-21": 1_200_000 },
        fields: ["country"],
      });
      const usMixed = blendedMixed.breakdowns.country?.find((c) => c.value === "US");
      expect(usMixed?.sessions).toBe(4);
      expect(usMixed?.bounceRatePercent).toBe(50);
      expect(usMixed?.avgSessionDurationMs).toBe(15_000);

      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "archive_breakdown",
          dateKey: "2026-09-20",
          startAt: d1Ms,
          endAtExclusive: d2Ms,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "country",
          dimensionValue: "US",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({
            visitors: 2,
            customers: 0,
            sessions: 2,
            pageviews: 2,
            events: 2,
            bounces: 1,
            durationMsSum: 20_000,
            payments: 0,
            grossMinor: 0,
          }),
          importRunId: "imp_cv_mix_only",
          updatedAt: d4Ms,
        },
      ]);
      const archBreakdownOnly = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d3Ms,
        endAtExclusive: d4Ms,
        timezone: "UTC",
        currency: "USD",
        fields: ["country"],
      });
      expect(archBreakdownOnly.breakdowns.country?.find((c) => c.value === "US")?.bounceRatePercent).toBe(50);

      const hbAsOf = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d3Ms,
        endAtExclusive: d4Ms,
        timezone: "UTC",
        currency: "USD",
        asOf: d4Ms,
        filters: [{ key: "visitorId", operator: "is", value: "vis_cv_hb" }],
        fields: ["page"],
      });
      expect(hbAsOf.summary.bounces).toBe(1);
      expect(hbAsOf.summary.durationMsSum).toBe(20_000);

      const multiGoalRes = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d3Ms,
        endAtExclusive: d4Ms,
        timezone: "UTC",
        currency: "USD",
        filters: [
          { key: "goal", operator: "is", value: "signup" },
          { key: "goal", operator: "is", value: "upgrade" },
          { key: "metadata.score", operator: "gte", value: "10" },
        ],
        fields: ["country", "page", "goal"],
      });
      expect(multiGoalRes.summary.visitors).toBe(1);
      expect(multiGoalRes.summary.goalVisitors).toBe(1);
      expect(multiGoalRes.summary.goalCompletions).toBe(2);
      expect(multiGoalRes.breakdowns.country?.find((c) => c.value === "CA")).toMatchObject({
        goalVisitors: 1,
        goalCompletions: 2,
      });
      expect(multiGoalRes.breakdowns.page?.find((p) => p.value === "/pricing")).toMatchObject({
        goalVisitors: 1,
        goalCompletions: 2,
      });
      expect(multiGoalRes.breakdowns.goal?.find((g) => g.value === "upgrade")).toMatchObject({
        goalVisitors: 1,
        goalCompletions: 1,
      });

      const netCust = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: d3Ms,
        endAtExclusive: d4Ms,
        timezone: "UTC",
        currency: "USD",
        isCustomer: true,
        revenueMetric: "net",
        limit: 20,
        offset: 0,
      });
      expect(netCust.rows).toHaveLength(0);

      const grossCust = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: d3Ms,
        endAtExclusive: d4Ms,
        timezone: "UTC",
        currency: "USD",
        isCustomer: true,
        revenueMetric: "gross",
        limit: 20,
        offset: 0,
      });
      expect(grossCust.rows.map((r) => r.visitorId)).toEqual(["vis_cv_ref"]);

      const byIdsDb = await store.getVisitorsByIds(site.websiteId, ["vis_cv_hb", "vis_cv_ref", "missing"]);
      expect(Object.keys(byIdsDb).sort()).toEqual(["vis_cv_hb", "vis_cv_ref"]);

      await store.updateWebsite(site.websiteId, { rollupCompactedBeforeAt: d3Ms });
      await store.invalidateSiteRollups(site.websiteId, { kinds: ["site_day"] });
      const siteAfterInv = await store.getWebsiteById(site.websiteId);
      expect(siteAfterInv?.rollupCompactedBeforeAt).toBeNull();

      const alert = await store.saveAlert({
        websiteId: site.websiteId,
        alertId: "alt_cv_parity",
        name: "Cv Parity Alert",
        trigger: "capture",
        destinationType: "email",
        recipientsJson: JSON.stringify(["ops@example.test"]),
        message: "Parity",
        enabled: true,
      });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        kind: "alert",
        dedupKey: "cv_dk_c",
        recipient: "ops@example.test",
        subject: "S",
        body: "B",
        status: "sent",
        triggeredAt: d3Ms + 100,
      });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        kind: "alert",
        dedupKey: "cv_dk_a",
        recipient: "ops@example.test",
        subject: "S",
        body: "B",
        status: "pending",
        triggeredAt: d3Ms + 100,
      });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        kind: "alert",
        dedupKey: "cv_dk_b",
        recipient: "ops@example.test",
        subject: "S",
        body: "B",
        status: "failed",
        triggeredAt: d3Ms + 100,
      });

      return {
        websiteId: site.websiteId,
        alertId: alert.alertId,
        expectedTokenHash: tokenHashExpected,
        d1: d1Ms,
        d2: d2Ms,
        d3: d3Ms,
        d4: d4Ms,
      };
    });

    expect(expectedTokenHash).toMatch(/^idem:[a-f0-9]{64}$/);
    const byIdsAction = await t.action(api.testActions.runGetVisitorsByIdsAction, {
      websiteId,
      visitorIds: ["vis_cv_hb", "vis_cv_ref", "missing"],
    });
    expect(Object.keys(byIdsAction).sort()).toEqual(["vis_cv_hb", "vis_cv_ref"]);

    const tiedAction = await t.action(api.testActions.runListDeliveriesAction, {
      websiteId,
      query: { alertId, limit: 2, cursor: "1" },
    });
    expect(tiedAction.rows.map((r: any) => r.dedupKey)).toEqual(["cv_dk_b", "cv_dk_c"]);

    const pendingAction = await t.action(api.testActions.runListDeliveriesAction, {
      websiteId,
      query: { status: "pending", limit: 10 },
    });
    expect(pendingAction.counts).toEqual({ sent: 0, failed: 0, total: 1 });

    const mismatchAction = await t.action(api.testActions.runListDeliveriesAction, {
      websiteId,
      query: { alertId, kind: "weekly_report", limit: 10 },
    });
    expect(mismatchAction.counts).toEqual({ sent: 0, failed: 0, total: 0 });
    expect(d4).toBeGreaterThan(d3);
    expect(d2).toBeGreaterThan(d1);

    const vcReport = await t.run(async (ctx) => {
      const store = new ConvexAnalyticsStore(ctx);
      const vcSite = await store.createWebsite({
        ownerUserId: "u_cv_vc",
        domain: "cv-vc.example.test",
        timezone: "UTC",
        currency: "USD",
      });
      const vcStart = Date.UTC(2026, 9, 7, 0, 0, 0);
      const vcEnd = Date.UTC(2026, 9, 8, 0, 0, 0);
      await store.ingestBatch({
        websiteId: vcSite.websiteId,
        events: [
          {
            eventKey: "cv-vc-1",
            kind: "pageview",
            occurredAt: vcStart + 1_000,
            receivedAt: vcStart + 1_000,
            visitorId: "vis_cv_vc_1",
            sessionId: "sess_cv_vc_1",
            visitOrdinal: 1,
            path: "/a",
            source: "browser",
          },
          {
            eventKey: "cv-vc-2",
            kind: "pageview",
            occurredAt: vcStart + 2_000,
            receivedAt: vcStart + 2_000,
            visitorId: "vis_cv_vc_2",
            sessionId: "sess_cv_vc_2",
            visitOrdinal: 2,
            path: "/b",
            source: "browser",
          },
          {
            eventKey: "cv-vc-3",
            kind: "pageview",
            occurredAt: vcStart + 3_000,
            receivedAt: vcStart + 3_000,
            visitorId: "vis_cv_vc_3",
            sessionId: "sess_cv_vc_3",
            visitOrdinal: 3,
            path: "/c",
            source: "browser",
          },
          {
            eventKey: "cv-vc-id-1",
            kind: "identify",
            occurredAt: vcStart + 4_000,
            receivedAt: vcStart + 4_000,
            visitorId: "vis_cv_vc_1",
            externalUserId: "ext_cv_vc_1",
            metadataJson: JSON.stringify({
              externalUserId: "ext_cv_vc_1",
              profileId: "prof_cv_vc_1",
              email: "vc@example.test",
              name: "VC",
              image: "https://example.test/vc.png",
              tier: "gold",
            }),
            source: "public_api",
          },
        ],
      });
      await store.upsertDailyRollups(vcSite.websiteId, [
        {
          kind: "archive_breakdown",
          dateKey: "2026-10-07",
          startAt: vcStart,
          endAtExclusive: vcEnd,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "page",
          dimensionValue: "/a",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ visitors: 4, sessions: 2, pageviews: 6 }),
          importRunId: "imp_cv_vc_bd",
          updatedAt: vcEnd,
        },
      ]);

      const multiIs = await store.queryReportWindow({
        websiteId: vcSite.websiteId,
        startAt: vcStart,
        endAtExclusive: vcEnd,
        timezone: "UTC",
        currency: "USD",
        filters: [{ key: "visit_count", operator: "is", value: "1", values: ["1", "3"] }],
      });
      const multiNot = await store.queryReportWindow({
        websiteId: vcSite.websiteId,
        startAt: vcStart,
        endAtExclusive: vcEnd,
        timezone: "UTC",
        currency: "USD",
        filters: [{ key: "visitCount", operator: "is_not", value: "1", values: ["1", "3"] }],
      });
      const floatGte = await store.queryReportWindow({
        websiteId: vcSite.websiteId,
        startAt: vcStart,
        endAtExclusive: vcEnd,
        timezone: "UTC",
        currency: "USD",
        filters: [{ key: "visit_count", operator: "gte", value: "1.9" }],
      });
      const floatLte = await store.queryReportWindow({
        websiteId: vcSite.websiteId,
        startAt: vcStart,
        endAtExclusive: vcEnd,
        timezone: "UTC",
        currency: "USD",
        filters: [{ key: "visitCount", operator: "lte", value: "1.9" }],
      });
      const omittedFieldsArch = await store.queryReportWindow({
        websiteId: vcSite.websiteId,
        startAt: vcStart,
        endAtExclusive: vcEnd,
        timezone: "UTC",
        currency: "USD",
      });
      const explicitFieldsArch = await store.queryReportWindow({
        websiteId: vcSite.websiteId,
        startAt: vcStart,
        endAtExclusive: vcEnd,
        timezone: "UTC",
        currency: "USD",
        fields: ["page"],
      });
      const visitors = await store.queryVisitors({
        websiteId: vcSite.websiteId,
        startAt: vcStart,
        endAtExclusive: vcEnd,
        timezone: "UTC",
        currency: "USD",
        limit: 10,
        offset: 0,
      });
      const visitorsAsOf = await store.queryVisitors({
        websiteId: vcSite.websiteId,
        startAt: vcStart,
        endAtExclusive: vcEnd,
        timezone: "UTC",
        currency: "USD",
        asOf: vcEnd,
        limit: 10,
        offset: 0,
      });
      return {
        multiIs: multiIs.summary.visitors,
        multiNot: multiNot.summary.visitors,
        floatGte: floatGte.summary.visitors,
        floatLte: floatLte.summary.visitors,
        omittedPage: omittedFieldsArch.breakdowns.page?.find((p) => p.value === "/a"),
        explicitPage: explicitFieldsArch.breakdowns.page?.find((p) => p.value === "/a"),
        traitsLive: visitors.rows.find((r) => r.visitorId === "vis_cv_vc_1")?.traits,
        traitsAsOf: visitorsAsOf.rows.find((r) => r.visitorId === "vis_cv_vc_1")?.traits,
      };
    });

    expect(vcReport.multiIs).toBe(2);
    expect(vcReport.multiNot).toBe(1);
    expect(vcReport.floatGte).toBe(3);
    expect(vcReport.floatLte).toBe(1);
    expect(vcReport.omittedPage).toMatchObject({ visitors: 5, pageviews: 7, sessions: 3 });
    expect(vcReport.explicitPage).toMatchObject({ visitors: 5, pageviews: 7, sessions: 3 });
    expect(vcReport.traitsLive).toEqual({ tier: "gold" });
    expect(vcReport.traitsAsOf).toEqual({ tier: "gold" });
  });
});
