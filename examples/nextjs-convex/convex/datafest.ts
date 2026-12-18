import { anyApi, internalQueryGeneric } from "convex/server";
import { v } from "convex/values";
import { formatDateInZone, type OperatorIdentity } from "@datafest/core";
import { defineDataFestConvexFunctions } from "@datafest/adapter-convex/functions";
import { hostAuth, hostUserBridge } from "./lib/host";

export const lookupHostOperatorInternal = internalQueryGeneric({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("hostUsers")
      .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
      .first();
    if (!row) return null;
    return {
      userId: row.userId,
      email: row.email,
      name: row.name ?? null,
      imageUrl: row.imageUrl ?? null,
      createdAt: row._creationTime,
    } satisfies OperatorIdentity;
  },
});

export const lookupHostOperatorsManyInternal = internalQueryGeneric({
  args: { userIds: v.array(v.string()) },
  handler: async (ctx, args) => {
    const out: Record<string, OperatorIdentity> = {};
    for (const userId of [...new Set(args.userIds.filter(Boolean))]) {
      const row = await ctx.db
        .query("hostUsers")
        .withIndex("by_user_id", (q) => q.eq("userId", userId))
        .first();
      if (row) {
        out[userId] = {
          userId: row.userId,
          email: row.email,
          name: row.name ?? null,
          imageUrl: row.imageUrl ?? null,
          createdAt: row._creationTime,
        };
      }
    }
    return out;
  },
});

export const hostAccountsOverviewInternal = internalQueryGeneric({
  args: {
    websiteId: v.string(),
    startAt: v.number(),
    endAtExclusive: v.number(),
    timezone: v.string(),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("hostAccounts")
      .withIndex("by_site", (q) => q.eq("websiteId", args.websiteId))
      .collect();
    let paid = 0;
    let active = 0;
    let free = 0;
    let secondaryCount = 0;
    const byDate = new Map<string, { newAccounts: number; secondaryCount: number }>();

    for (const row of rows) {
      if (row.segment === "paid") paid++;
      else if (row.segment === "active") active++;
      else free++;
      secondaryCount += row.secondaryCount;

      if (row.registeredAt >= args.startAt && row.registeredAt < args.endAtExclusive) {
        const key = formatDateInZone(row.registeredAt, args.timezone);
        const bucket = byDate.get(key) ?? { newAccounts: 0, secondaryCount: 0 };
        bucket.newAccounts += 1;
        bucket.secondaryCount += row.secondaryCount;
        byDate.set(key, bucket);
      }
    }

    const series = [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, counts]) => ({
        date,
        newAccounts: counts.newAccounts,
        secondaryCount: counts.secondaryCount,
      }));

    return {
      totals: {
        registered: rows.length,
        paid,
        active,
        free,
        secondaryCount,
      },
      series,
    };
  },
});

export const hostAccountsListInternal = internalQueryGeneric({
  args: {
    websiteId: v.string(),
    segment: v.optional(v.string()),
    search: v.optional(v.string()),
    sortBy: v.optional(v.string()),
    sortDir: v.optional(v.string()),
    limit: v.number(),
    offset: v.number(),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("hostAccounts")
      .withIndex("by_site", (q) => q.eq("websiteId", args.websiteId))
      .collect();
    return rows.map((row) => ({
      accountId: row.accountId,
      email: row.email,
      displayName: row.displayName ?? null,
      registeredAt: row.registeredAt,
      segment: row.segment,
      statusLabel: row.plan,
      statusTone: (row.segment === "paid" ? "success" : "info") as "success" | "info",
      paidMinor: row.paidMinor,
      currency: row.currency,
      paymentCount: row.paymentCount,
      visitorIds: [],
      customFields: {
        plan: row.plan,
        paymentCount: row.paymentCount,
      },
      secondaryCount: row.secondaryCount,
    }));
  },
});

export const hostPerson360Internal = internalQueryGeneric({
  args: {
    websiteId: v.string(),
    accountId: v.optional(v.string()),
    email: v.optional(v.string()),
    visitorId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    let row = args.accountId
      ? await ctx.db
          .query("hostAccounts")
          .withIndex("by_site_account", (q: any) =>
            q.eq("websiteId", args.websiteId).eq("accountId", args.accountId!),
          )
          .first()
      : null;

    if (!row && args.email) {
      const targetEmail = args.email.trim().toLowerCase();
      const all = await ctx.db
        .query("hostAccounts")
        .withIndex("by_site", (q) => q.eq("websiteId", args.websiteId))
        .collect();
      row = all.find((item) => item.email.trim().toLowerCase() === targetEmail) ?? null;
    }

    if (!row) return null;

    return {
      account: {
        accountId: row.accountId,
        email: row.email,
        displayName: row.displayName ?? null,
        registeredAt: row.registeredAt,
        segment: row.segment,
        statusLabel: row.plan,
        statusTone: (row.segment === "paid" ? "success" : "info") as "success" | "info",
        paidMinor: row.paidMinor,
        currency: row.currency,
        paymentCount: row.paymentCount,
        visitorIds: [],
        customFields: {
          plan: row.plan,
          paymentCount: row.paymentCount,
        },
      },
      customSections: [
        {
          title: "Subscription",
          fields: [
            { label: "Plan", value: row.plan, badgeTone: "info" as const },
            { label: "Payments", value: row.paymentCount },
          ],
        },
      ],
      activityTabs: [],
      payments: [],
    };
  },
});

export const hostVisitorAccountsInternal = internalQueryGeneric({
  args: {
    websiteId: v.string(),
    externalUserIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const out: Record<
      string,
      {
        accountId: string;
        displayName: string | null;
        email?: string | null;
        segment: "paid" | "active" | "free";
      }
    > = {};
    for (const extId of args.externalUserIds) {
      const row = await ctx.db
        .query("hostAccounts")
        .withIndex("by_site_external_user", (q: any) =>
          q.eq("websiteId", args.websiteId).eq("externalUserId", extId),
        )
        .first();
      if (row) {
        out[extId] = {
          accountId: row.accountId,
          displayName: row.displayName ?? null,
          email: row.email,
          segment: row.segment,
        };
      }
    }
    return out;
  },
});

const handlers = defineDataFestConvexFunctions({
  authHost: hostAuth,
  userBridge: hostUserBridge,
  internalFunctions: anyApi.datafest,
  nodeInternalFunctions: anyApi.datafestNode,
});

export const {
  storeReadPage,
  storeGetById,
  storeMutate,
  storeReadBatch,
  liveRealtime,
  listNotes,
  listAlerts,
  listDeliveries,
  listWebsites,
  getSessionStatus,
  listTeamMembers,
  listApiTokens,
  listOAuthConnections,
  listFunnels,
  listIntegrations,
  listPaymentIntegrations,
  getBotTrafficSettings,
  getBotTrafficToken,
  listImports,
  queryReportWindow,
  queryFunnel,
  queryBotTraffic,
  queryMentions,
  queryVisitors,
  queryVisitorTimelines,
  queryVisitorActivity,
  queryGoalProperties,
  getDailySummary,
  getSearchConsoleData,
  getRoasData,
  getDashboardReport,
  getPublicDashboard,
  getVisitorJourney,
  getAccountsOverview,
  listAccounts,
  getPerson360,
  lookupVisitorAccounts,
  createWebsite,
  updatePreferences,
  rotatePublicShareToken,
  saveGoalDefinitions,
  resetGoalDefinition,
  saveFunnels,
  createNote,
  updateNote,
  deleteNote,
  deleteAlert,
  createApiToken,
  rotateSiteApiKey,
  updateApiTokenPermissions,
  revokeApiToken,
  revokeOAuthConnection,
  saveBotTrafficSettings,
  createBotTrafficToken,
  rotateBotTrafficToken,
  deleteBotTrafficToken,
  acceptTeamInvitation,
  removeTeamMember,
  disconnectIntegration,
  updateWebsite,
  deleteWebsite,
  seedDemoDataset,
  startImport,
  deleteImportRunData,
  inviteTeamMember,
  updateAccountProfile,
  connectIntegration,
  syncIntegration,
  softDeleteGoals,
  softDeletePayments,
  compactDirtyRollups,
  purgeExpiredAuthSessions,
  purgeExpiredAuthSessionsInternal,
  runScheduledReports,
  saveAlertInternal,
  updateDeliveryStatusInternal,
  recordDeliveryIdempotentInternal,
  upsertDailyRollupsInternal,
  ingestBatchInternal,
  deleteWebsiteChunkInternal,
  updateMemberSnapshotsInternal,
  listWebsitesInternal,
  listDirtyRollupDaysInternal,
  compactDirtyRollupDayInternal,
  advanceRollupWatermarkInternal,
  evaluateAlertsForWebsiteInternal,
} = handlers;
