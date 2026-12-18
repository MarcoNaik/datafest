import type { OperatorIdentity, UserBridgeAdapter } from "@datafest/core";
import type { ConvexAuthHost } from "@datafest/adapter-convex";
import { createConvexUserBridge } from "@datafest/adapter-convex/user-bridge";
import { anyApi } from "convex/server";

export const hostAuth: ConvexAuthHost = {
  async resolveOperator(ctx) {
    const identity = await ctx.convexAuth?.getUserIdentity();
    if (!identity?.subject) {
      return null;
    }
    if (ctx.kind === "query" || ctx.kind === "mutation") {
      const row = (await (ctx.db as any)
        .query("hostUsers")
        .withIndex("by_user_id", (q: any) => q.eq("userId", identity.subject))
        .first()) as {
        userId: string;
        email: string;
        name?: string | null;
        imageUrl?: string | null;
        _creationTime?: number;
      } | null;
      if (row) {
        return {
          userId: row.userId,
          email: row.email,
          name: row.name ?? null,
          imageUrl: row.imageUrl ?? null,
          createdAt: row._creationTime ?? 0,
        };
      }
      return {
        userId: identity.subject,
        email: identity.email ?? `${identity.subject}@users.local`,
        name: identity.name ?? null,
        imageUrl: identity.pictureUrl ?? null,
        createdAt: 0,
      };
    }
    const lookedUp = (await ctx.runQuery(anyApi.datafest.lookupHostOperatorInternal, {
      userId: identity.subject,
    })) as OperatorIdentity | null;
    return (
      lookedUp ?? {
        userId: identity.subject,
        email: identity.email ?? `${identity.subject}@users.local`,
        name: identity.name ?? null,
        imageUrl: identity.pictureUrl ?? null,
        createdAt: 0,
      }
    );
  },

  async readOperatorsFromDb(db, userIds) {
    const out: Record<string, OperatorIdentity> = {};
    for (const userId of [...new Set(userIds.filter(Boolean))]) {
      const row = (await (db as any)
        .query("hostUsers")
        .withIndex("by_user_id", (q: any) => q.eq("userId", userId))
        .first()) as {
        userId: string;
        email: string;
        name?: string | null;
        imageUrl?: string | null;
        _creationTime?: number;
      } | null;
      if (row) {
        out[userId] = {
          userId: row.userId,
          email: row.email,
          name: row.name ?? null,
          imageUrl: row.imageUrl ?? null,
          createdAt: row._creationTime ?? 0,
        };
      }
    }
    return out;
  },

  async getOperatorsByIds(ctx, userIds) {
    return (await ctx.runQuery(anyApi.datafest.lookupHostOperatorsManyInternal, {
      userIds,
    })) as Record<string, OperatorIdentity>;
  },
};

export const hostUserBridge: UserBridgeAdapter = createConvexUserBridge({
  scopeToWebsite: (ctx) => Boolean(ctx.websiteId),
  capabilities: {
    secondarySeriesLabel: "Workspace events",
    columns: [
      { key: "plan", label: "Plan", kind: "badge", sortable: true },
      { key: "paymentCount", label: "Payments", kind: "number", sortable: true },
    ],
  },
  resolveOverview: async ({ actionCtx, query }) => {
    return (await actionCtx.runQuery(anyApi.datafest.hostAccountsOverviewInternal, query)) as any;
  },
  resolveAccounts: async ({ actionCtx, query }) => {
    return (await actionCtx.runQuery(anyApi.datafest.hostAccountsListInternal, query)) as any;
  },
  resolvePerson360: async ({ actionCtx, query, verifiedVisitor }) => {
    return (await actionCtx.runQuery(anyApi.datafest.hostPerson360Internal, {
      websiteId: query.websiteId,
      accountId: query.accountId,
      email: query.email,
      visitorId: verifiedVisitor?.visitorId ?? query.visitorId,
    })) as any;
  },
  resolveVisitorAccounts: async ({ actionCtx, query, externalUserIds }) => {
    return (await actionCtx.runQuery(anyApi.datafest.hostVisitorAccountsInternal, {
      websiteId: query.websiteId,
      externalUserIds,
    })) as any;
  },
});
