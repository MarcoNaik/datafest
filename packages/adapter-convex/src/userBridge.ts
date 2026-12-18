import {
  type AccountColumnMeta,
  type AccountRecord,
  type AccountSegment,
  type BridgeContext,
  type Person360Dossier,
  type UserBridgeAdapter,
  type VisitorRecord,
  type WebsiteRole,
} from "@datafest/core";

export type ConvexBridgeActionCtx = NonNullable<BridgeContext["convexActionCtx"]>;

export type ConvexBridgeAccountRecord = AccountRecord & {
  secondaryCount?: number;
};

export type ConvexBridgeOverviewResult = {
  totals: {
    registered: number;
    paid: number;
    active: number;
    free: number;
    secondaryCount: number;
  };
  series: Array<{
    date: string;
    newAccounts: number;
    secondaryCount: number;
  }>;
};

export type ConvexBridgeAccountsResult =
  | ConvexBridgeAccountRecord[]
  | {
      rows: ConvexBridgeAccountRecord[];
      total?: number;
      hasMore?: boolean;
      alreadyPaginated?: boolean;
    };

export type ConvexBridgePerson360Resolved = {
  account: AccountRecord;
  browsers?: string[];
  acquisition?: Partial<Person360Dossier["acquisition"]>;
  timelineEvents?: Person360Dossier["timelineEvents"];
  customSections?: Person360Dossier["customSections"];
  activityTabs?: Person360Dossier["activityTabs"];
  payments?: Person360Dossier["payments"];
};

export type ConvexVisitorAccountMatch = {
  accountId: string;
  displayName: string | null;
  email?: string | null;
  segment: AccountRecord["segment"];
};

export type ConvexUserBridgeOptions = {
  allowedWebsiteIds?: readonly string[];
  scopeToWebsite?: (
    ctx: BridgeContext,
    query: Record<string, unknown>,
  ) => boolean | Promise<boolean>;
  capabilities?: {
    secondarySeriesLabel: string;
    columns: AccountColumnMeta[];
  };
  resolveOverview: (input: {
    ctx: BridgeContext;
    actionCtx: ConvexBridgeActionCtx;
    query: {
      websiteId: string;
      startAt: number;
      endAtExclusive: number;
      timezone: string;
    };
  }) => ConvexBridgeOverviewResult | Promise<ConvexBridgeOverviewResult>;
  resolveAccounts: (input: {
    ctx: BridgeContext;
    actionCtx: ConvexBridgeActionCtx;
    query: {
      websiteId: string;
      segment?: AccountSegment;
      search?: string;
      sortBy?: "registeredAt" | "paidMinor" | "secondaryCount" | "lastSeen";
      sortDir?: "asc" | "desc";
      limit: number;
      offset: number;
    };
  }) => ConvexBridgeAccountsResult | Promise<ConvexBridgeAccountsResult>;
  resolvePerson360: (input: {
    ctx: BridgeContext;
    actionCtx: ConvexBridgeActionCtx;
    query: {
      websiteId: string;
      accountId?: string;
      email?: string;
      visitorId?: string;
    };
    verifiedVisitor: VisitorRecord | null;
  }) =>
    | Person360Dossier
    | ConvexBridgePerson360Resolved
    | null
    | Promise<Person360Dossier | ConvexBridgePerson360Resolved | null>;
  resolveVisitorAccounts: (input: {
    ctx: BridgeContext;
    actionCtx: ConvexBridgeActionCtx;
    query: {
      websiteId: string;
      visitorIds: string[];
    };
    visitors: VisitorRecord[];
    externalUserIds: string[];
  }) =>
    | Record<string, ConvexVisitorAccountMatch>
    | Promise<Record<string, ConvexVisitorAccountMatch>>;
};

function parseJsonObjectSafe(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function hydrateAccountWithVisitors(
  mapped: ConvexBridgeAccountRecord,
  visitors: VisitorRecord[],
): ConvexBridgeAccountRecord {
  const verifiedVisitorIds = visitors.map((v) => v.visitorId);
  const visitorIds =
    mapped.visitorIds.length > 0
      ? mapped.visitorIds.filter((id) => verifiedVisitorIds.length === 0 || verifiedVisitorIds.includes(id))
      : verifiedVisitorIds;
  const maxLastSeen = visitors.reduce<number | null>(
    (max, v) => (max === null || v.lastSeenAt > max ? v.lastSeenAt : max),
    null,
  );
  return {
    ...mapped,
    visitorIds: visitorIds.length > 0 ? visitorIds : verifiedVisitorIds,
    lastSeenAt: mapped.lastSeenAt ?? maxLastSeen,
  };
}

function sortAccounts(
  rows: ConvexBridgeAccountRecord[],
  sortBy: "registeredAt" | "paidMinor" | "secondaryCount" | "lastSeen",
  sortDir: "asc" | "desc",
): void {
  const dir = sortDir === "asc" ? 1 : -1;
  rows.sort((a, b) => {
    if (sortBy === "paidMinor") {
      return (a.paidMinor - b.paidMinor) * dir || a.accountId.localeCompare(b.accountId);
    }
    if (sortBy === "secondaryCount") {
      return (
        ((a.secondaryCount ?? 0) - (b.secondaryCount ?? 0)) * dir ||
        a.accountId.localeCompare(b.accountId)
      );
    }
    if (sortBy === "lastSeen") {
      const av = a.lastSeenAt ?? null;
      const bv = b.lastSeenAt ?? null;
      if (av === null && bv === null) return a.accountId.localeCompare(b.accountId);
      if (av === null) return 1;
      if (bv === null) return -1;
      return (av - bv) * dir || a.accountId.localeCompare(b.accountId);
    }
    return (a.registeredAt - b.registeredAt) * dir || a.accountId.localeCompare(b.accountId);
  });
}

export function createConvexUserBridge(options: ConvexUserBridgeOptions): UserBridgeAdapter {
  if (options.allowedWebsiteIds === undefined && options.scopeToWebsite === undefined) {
    throw new Error(
      "createConvexUserBridge requires either allowedWebsiteIds or scopeToWebsite for strict tenant isolation.",
    );
  }

  async function requireActionCtxAndCheckScope(
    ctx: BridgeContext,
    query: Record<string, unknown>,
  ): Promise<ConvexBridgeActionCtx | null> {
    if (typeof query.websiteId === "string" && query.websiteId !== ctx.websiteId) {
      throw new Error(`Cross-website UserBridge query rejected: ${query.websiteId}`);
    }
    if (!ctx.convexActionCtx || typeof ctx.convexActionCtx.runQuery !== "function") {
      throw new Error("ConvexUserBridge requires BridgeContext.convexActionCtx.runQuery.");
    }
    if (options.allowedWebsiteIds !== undefined && !options.allowedWebsiteIds.includes(ctx.websiteId)) {
      return null;
    }
    if (options.scopeToWebsite !== undefined) {
      const ok = await options.scopeToWebsite(ctx, query);
      if (!ok) return null;
    }
    return ctx.convexActionCtx;
  }

  return {
    capabilities: options.capabilities ?? {
      secondarySeriesLabel: "Activity",
      columns: [],
    },

    async getOverview(ctx, query) {
      const actionCtx = await requireActionCtxAndCheckScope(ctx, query);
      if (!actionCtx) {
        return {
          totals: { registered: 0, paid: 0, active: 0, free: 0, secondaryCount: 0 },
          series: [],
        };
      }
      return options.resolveOverview({
        ctx,
        actionCtx,
        query: {
          websiteId: ctx.websiteId,
          startAt: query.startAt,
          endAtExclusive: query.endAtExclusive,
          timezone: query.timezone,
        },
      });
    },

    async listAccounts(ctx, query) {
      const actionCtx = await requireActionCtxAndCheckScope(ctx, query);
      if (!actionCtx) {
        return { rows: [], total: 0, hasMore: false };
      }

      const resolved = await options.resolveAccounts({
        ctx,
        actionCtx,
        query: {
          websiteId: ctx.websiteId,
          segment: query.segment,
          search: query.search,
          sortBy: query.sortBy,
          sortDir: query.sortDir,
          limit: query.limit,
          offset: query.offset,
        },
      });

      const rawRows = Array.isArray(resolved) ? resolved : resolved.rows;
      const accountIds = [
        ...new Set(rawRows.map((row) => row.accountId).filter((id) => typeof id === "string" && id.length > 0)),
      ];
      const linkedVisitors =
        accountIds.length > 0
          ? await ctx.store.findVisitorsByExternalUserIds(ctx.websiteId, accountIds, 10)
          : [];

      const visitorsByAccount = new Map<string, VisitorRecord[]>();
      for (const visitor of linkedVisitors) {
        if (!visitor.externalUserId) continue;
        let list = visitorsByAccount.get(visitor.externalUserId);
        if (!list) {
          list = [];
          visitorsByAccount.set(visitor.externalUserId, list);
        }
        list.push(visitor);
      }

      const hydrated = rawRows.map((row) =>
        hydrateAccountWithVisitors(row, visitorsByAccount.get(row.accountId) ?? []),
      );

      if (!Array.isArray(resolved) && typeof resolved.total === "number") {
        const sortedRows = [...hydrated];
        if (!resolved.alreadyPaginated && resolved.total === sortedRows.length && query.offset === 0) {
          sortAccounts(sortedRows, query.sortBy ?? "registeredAt", query.sortDir ?? "desc");
        }
        const cleanRows = sortedRows.map(({ secondaryCount: _sc, ...rest }) => rest);
        return {
          rows: cleanRows,
          total: resolved.total,
          hasMore: resolved.hasMore ?? query.offset + cleanRows.length < resolved.total,
        };
      }

      const segmentFilter: AccountSegment = query.segment ?? "all";
      const searchTerm = query.search?.trim().toLowerCase() ?? "";
      const filtered = hydrated.filter((account) => {
        if (segmentFilter !== "all" && account.segment !== segmentFilter) return false;
        if (searchTerm) {
          const hay = [
            account.accountId,
            account.email ?? "",
            account.displayName ?? "",
            account.statusLabel,
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(searchTerm)) return false;
        }
        return true;
      });

      sortAccounts(filtered, query.sortBy ?? "registeredAt", query.sortDir ?? "desc");

      const offset = Math.max(0, query.offset);
      const limit = Math.max(1, query.limit);
      const total = filtered.length;
      const slice = filtered
        .slice(offset, offset + limit)
        .map(({ secondaryCount: _sc, ...rest }) => rest);

      return {
        rows: slice,
        total,
        hasMore: offset + slice.length < total,
      };
    },

    async getPerson360(ctx, query) {
      const actionCtx = await requireActionCtxAndCheckScope(ctx, query);
      if (!actionCtx) return null;

      let verifiedVisitor: VisitorRecord | null = null;
      if (query.visitorId) {
        const verifiedMap = await ctx.store.getVisitorsByIds(ctx.websiteId, [query.visitorId]);
        verifiedVisitor = verifiedMap[query.visitorId] ?? null;
        if (!verifiedVisitor && !query.accountId && !query.email) {
          return null;
        }
      }

      const effectiveAccountId = query.accountId ?? verifiedVisitor?.externalUserId ?? undefined;
      const effectiveEmail =
        (query.email ?? verifiedVisitor?.traitEmail ?? undefined)?.trim().toLowerCase();

      if (!effectiveAccountId && !effectiveEmail && !verifiedVisitor) {
        return null;
      }

      const resolved = await options.resolvePerson360({
        ctx,
        actionCtx,
        query: {
          websiteId: ctx.websiteId,
          accountId: effectiveAccountId,
          email: effectiveEmail,
          visitorId: verifiedVisitor?.visitorId,
        },
        verifiedVisitor,
      });
      if (!resolved) return null;

      const linkedVisitors = await ctx.store.findVisitorsByExternalUserIds(
        ctx.websiteId,
        [resolved.account.accountId],
        10,
      );
      const claimedVisitorMap =
        resolved.account.visitorIds.length > 0
          ? await ctx.store.getVisitorsByIds(ctx.websiteId, resolved.account.visitorIds.slice(0, 10))
          : {};

      const visitorMap = new Map<string, VisitorRecord>();
      for (const v of linkedVisitors) visitorMap.set(v.visitorId, v);
      for (const v of Object.values(claimedVisitorMap)) visitorMap.set(v.visitorId, v);
      if (verifiedVisitor && !visitorMap.has(verifiedVisitor.visitorId)) {
        visitorMap.set(verifiedVisitor.visitorId, verifiedVisitor);
      }

      const verifiedVisitors = [...visitorMap.values()].slice(0, 10);
      const verifiedVisitorIds = verifiedVisitors.map((v) => v.visitorId);
      const maxLastSeen = verifiedVisitors.reduce<number | null>(
        (max, v) => (max === null || v.lastSeenAt > max ? v.lastSeenAt : max),
        null,
      );

      const account: AccountRecord = {
        ...resolved.account,
        visitorIds: verifiedVisitorIds,
        lastSeenAt: resolved.account.lastSeenAt ?? maxLastSeen,
      };

      const timelinesByVisitor =
        verifiedVisitorIds.length > 0
          ? await ctx.store.queryVisitorTimelines(ctx.websiteId, verifiedVisitorIds)
          : {};
      const timelineEvents =
        resolved.timelineEvents && resolved.timelineEvents.length > 0
          ? resolved.timelineEvents
          : Object.values(timelinesByVisitor)
              .flatMap((t) => t.events)
              .sort((a, b) => a.occurredAt - b.occurredAt || a.receivedAt - b.receivedAt);

      const browsers =
        resolved.browsers && resolved.browsers.length > 0
          ? resolved.browsers
          : [
              ...new Set(
                verifiedVisitors
                  .map((v) => v.lastBrowser)
                  .filter((b): b is string => typeof b === "string" && b.length > 0),
              ),
            ];

      const firstSeenAt =
        resolved.acquisition?.firstSeenAt ??
        (verifiedVisitors.length > 0
          ? verifiedVisitors.reduce(
              (min, v) => Math.min(min, v.firstSeenAt),
              verifiedVisitors[0].firstSeenAt,
            )
          : account.registeredAt);

      const firstTouchAttribution: Record<string, string | null> =
        resolved.acquisition?.firstTouchAttribution
          ? { ...resolved.acquisition.firstTouchAttribution }
          : {};
      if (Object.keys(firstTouchAttribution).length === 0 && verifiedVisitors.length > 0) {
        const earliest = [...verifiedVisitors].sort((a, b) => a.firstSeenAt - b.firstSeenAt)[0];
        if (earliest.lastChannel) firstTouchAttribution.channel = earliest.lastChannel;
        if (earliest.lastReferrer) firstTouchAttribution.referrer = earliest.lastReferrer;
        const rawClick = parseJsonObjectSafe(earliest.adClickIdsJson);
        for (const [k, v] of Object.entries(rawClick)) {
          if (typeof v === "string") firstTouchAttribution[k] = v;
        }
      }

      const payments = resolved.payments ?? [];
      const paidPayments = payments.filter((p) => p.status === "paid");
      const firstPurchaseAt =
        paidPayments.length > 0
          ? paidPayments.reduce(
              (min, p) => Math.min(min, p.occurredAt),
              paidPayments[0].occurredAt,
            )
          : undefined;

      const timeToRegisterMs =
        resolved.acquisition?.timeToRegisterMs ??
        (account.registeredAt >= firstSeenAt ? account.registeredAt - firstSeenAt : undefined);
      const timeToPurchaseMs =
        resolved.acquisition?.timeToPurchaseMs ??
        (firstPurchaseAt !== undefined && firstPurchaseAt >= firstSeenAt
          ? firstPurchaseAt - firstSeenAt
          : undefined);

      return {
        account,
        browsers,
        acquisition: {
          firstTouchAttribution,
          firstSeenAt,
          ...(timeToRegisterMs !== undefined ? { timeToRegisterMs } : {}),
          ...(timeToPurchaseMs !== undefined ? { timeToPurchaseMs } : {}),
        },
        timelineEvents,
        customSections: resolved.customSections ?? [],
        activityTabs: resolved.activityTabs ?? [],
        payments,
      };
    },

    async lookupByVisitorIds(ctx, query) {
      const actionCtx = await requireActionCtxAndCheckScope(ctx, query);
      if (!actionCtx) return {};

      const verifiedMap = await ctx.store.getVisitorsByIds(ctx.websiteId, query.visitorIds);
      const verifiedVisitors = Object.values(verifiedMap);
      if (verifiedVisitors.length === 0) return {};

      const externalUserIds = [
        ...new Set(
          verifiedVisitors
            .map((v) => v.externalUserId)
            .filter((id): id is string => typeof id === "string" && id.length > 0),
        ),
      ];

      const resolved = await options.resolveVisitorAccounts({
        ctx,
        actionCtx,
        query: {
          websiteId: ctx.websiteId,
          visitorIds: verifiedVisitors.map((v) => v.visitorId),
        },
        visitors: verifiedVisitors,
        externalUserIds,
      });

      const roleCtx = (ctx as BridgeContext & { operatorRole?: WebsiteRole }).operatorRole;
      const roleQuery = (query as { operatorRole?: WebsiteRole }).operatorRole;
      const isViewer = roleCtx === "viewer" || roleQuery === "viewer";

      const out: Record<string, ConvexVisitorAccountMatch> = {};
      for (const visitor of verifiedVisitors) {
        const match =
          resolved[visitor.visitorId] ??
          (visitor.externalUserId ? resolved[visitor.externalUserId] : undefined);
        if (!match) continue;
        out[visitor.visitorId] = {
          accountId: match.accountId,
          displayName: match.displayName,
          ...(isViewer ? {} : { email: match.email ?? null }),
          segment: match.segment,
        };
      }

      return out;
    },
  };
}
