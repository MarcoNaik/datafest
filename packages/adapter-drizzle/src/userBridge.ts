import { and, eq, inArray, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import {
  formatDateInZone,
  type AccountColumnMeta,
  type AccountRecord,
  type AccountSegment,
  type BridgeContext,
  type Person360Dossier,
  type UserBridgeAdapter,
  type VisitorRecord,
  type WebsiteRole,
} from "@datafest/core";
import { parseJsonObject } from "./helpers";
import type { DrizzlePgDatabase } from "./store";

export type DrizzleMappedAccount = AccountRecord & {
  secondaryCount?: number;
};

export type DrizzlePerson360Mapping = {
  customSections?: Person360Dossier["customSections"];
  activityTabs?: Person360Dossier["activityTabs"];
  payments?: Person360Dossier["payments"];
};

export type DrizzleUserBridgeOptions<
  TUser extends Record<string, unknown> = Record<string, unknown>,
  TPayment extends Record<string, unknown> = Record<string, unknown>,
  TActivity extends Record<string, unknown> = Record<string, unknown>,
> = {
  db: DrizzlePgDatabase;
  allowedWebsiteIds?: readonly string[];
  scopeToWebsite?: (
    ctx: BridgeContext,
    query: Record<string, unknown>,
  ) => boolean | Promise<boolean>;
  usersTable: PgTable<any>;
  paymentsTable?: PgTable<any>;
  activityTable?: PgTable<any>;
  capabilities?: {
    secondarySeriesLabel: string;
    columns: AccountColumnMeta[];
  };
  columns?: {
    userId?: string;
    userEmail?: string;
    userWebsiteId?: string;
    userCreatedAt?: string;
    paymentUserId?: string;
    paymentWebsiteId?: string;
    paymentOccurredAt?: string;
    activityUserId?: string;
    activityWebsiteId?: string;
    activityTimestamp?: string;
  };
  mapAccount: (input: {
    user: TUser;
    payments: TPayment[];
    activity: TActivity[];
    visitors: VisitorRecord[];
    ctx: BridgeContext;
  }) => DrizzleMappedAccount | Promise<DrizzleMappedAccount>;
  mapPerson360: (input: {
    user: TUser;
    account: AccountRecord;
    payments: TPayment[];
    activity: TActivity[];
    visitors: VisitorRecord[];
    ctx: BridgeContext;
  }) => DrizzlePerson360Mapping | Promise<DrizzlePerson360Mapping>;
  mapActivity?: (input: {
    user: TUser;
    activity: TActivity[];
    ctx: BridgeContext;
  }) => Person360Dossier["activityTabs"] | Promise<Person360Dossier["activityTabs"]>;
};

function getTableColumn(table: PgTable<any>, name: string): AnyPgColumn | null {
  const record = table as unknown as Record<string, unknown>;
  const col = record[name];
  if (col && typeof col === "object") {
    return col as AnyPgColumn;
  }
  return null;
}

function isNumericColumn(col: AnyPgColumn | null): boolean {
  return Boolean(col && (col as { dataType?: string }).dataType === "number");
}

function parsePositiveIntForColumn(col: AnyPgColumn, raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || !Number.isSafeInteger(n) || n <= 0) return null;
  const columnType = (col as { columnType?: string }).columnType;
  if ((columnType === "PgSerial" || columnType === "PgInteger") && n > 2_147_483_647) {
    return null;
  }
  if (columnType === "PgSmallInt" && n > 32_767) {
    return null;
  }
  return n;
}

function coerceSingleColumnId(col: AnyPgColumn, raw: string): string | number | null {
  if (!isNumericColumn(col)) return raw;
  return parsePositiveIntForColumn(col, raw);
}

function coerceColumnIdList(col: AnyPgColumn, ids: string[]): Array<string | number> {
  if (!isNumericColumn(col)) {
    return [...new Set(ids.filter((id) => id.length > 0))];
  }
  const out = new Set<number>();
  for (const id of ids) {
    const parsed = parsePositiveIntForColumn(col, id);
    if (parsed !== null) out.add(parsed);
  }
  return [...out];
}

function readField(row: Record<string, unknown>, key: string): unknown {
  return row[key];
}

function readTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function createDrizzleUserBridge<
  TUser extends Record<string, unknown> = Record<string, unknown>,
  TPayment extends Record<string, unknown> = Record<string, unknown>,
  TActivity extends Record<string, unknown> = Record<string, unknown>,
>(options: DrizzleUserBridgeOptions<TUser, TPayment, TActivity>): UserBridgeAdapter {
  if (options.allowedWebsiteIds === undefined && options.scopeToWebsite === undefined) {
    throw new Error(
      "createDrizzleUserBridge requires either allowedWebsiteIds or scopeToWebsite for strict tenant isolation.",
    );
  }

  const userIdColName = options.columns?.userId ?? "id";
  const userEmailColName = options.columns?.userEmail ?? "email";
  const userWebsiteColName = options.columns?.userWebsiteId ?? "websiteId";
  const userCreatedAtColName = options.columns?.userCreatedAt ?? "createdAt";
  const paymentUserIdColName = options.columns?.paymentUserId ?? "userId";
  const paymentWebsiteColName = options.columns?.paymentWebsiteId ?? "websiteId";
  const activityUserIdColName = options.columns?.activityUserId ?? "userId";
  const activityWebsiteColName = options.columns?.activityWebsiteId ?? "websiteId";
  const activityTsColName = options.columns?.activityTimestamp ?? "createdAt";

  async function assertAndCheckScope(
    ctx: BridgeContext,
    query: Record<string, unknown>,
  ): Promise<boolean> {
    if (typeof query.websiteId === "string" && query.websiteId !== ctx.websiteId) {
      throw new Error(`Cross-website UserBridge query rejected: ${query.websiteId}`);
    }
    if (options.allowedWebsiteIds !== undefined && !options.allowedWebsiteIds.includes(ctx.websiteId)) {
      return false;
    }
    if (options.scopeToWebsite !== undefined) {
      return Boolean(await options.scopeToWebsite(ctx, query));
    }
    return true;
  }

  async function loadScopedUsers(websiteId: string): Promise<TUser[]> {
    const websiteCol = getTableColumn(options.usersTable, userWebsiteColName);
    const rows = websiteCol
      ? await options.db
          .select()
          .from(options.usersTable)
          .where(eq(websiteCol, websiteId))
      : await options.db.select().from(options.usersTable);
    return rows as TUser[];
  }

  async function loadScopedPayments(websiteId: string, userIds: string[]): Promise<Map<string, TPayment[]>> {
    const out = new Map<string, TPayment[]>();
    if (!options.paymentsTable || userIds.length === 0) return out;
    const uidCol = getTableColumn(options.paymentsTable, paymentUserIdColName);
    const wsCol = getTableColumn(options.paymentsTable, paymentWebsiteColName);
    const conds = [];
    if (wsCol) conds.push(eq(wsCol, websiteId));
    if (uidCol) {
      const lookupIds = coerceColumnIdList(uidCol, userIds);
      if (lookupIds.length === 0) return out;
      conds.push(inArray(uidCol, lookupIds));
    }
    const rows = (conds.length
      ? await options.db.select().from(options.paymentsTable).where(and(...conds))
      : await options.db.select().from(options.paymentsTable)) as TPayment[];
    for (const row of rows) {
      const uid = String(readField(row, paymentUserIdColName) ?? "");
      if (!uid) continue;
      let list = out.get(uid);
      if (!list) {
        list = [];
        out.set(uid, list);
      }
      list.push(row);
    }
    return out;
  }

  async function loadScopedActivity(websiteId: string, userIds: string[]): Promise<Map<string, TActivity[]>> {
    const out = new Map<string, TActivity[]>();
    if (!options.activityTable || userIds.length === 0) return out;
    const uidCol = getTableColumn(options.activityTable, activityUserIdColName);
    const wsCol = getTableColumn(options.activityTable, activityWebsiteColName);
    const conds = [];
    if (wsCol) conds.push(eq(wsCol, websiteId));
    if (uidCol) {
      const lookupIds = coerceColumnIdList(uidCol, userIds);
      if (lookupIds.length === 0) return out;
      conds.push(inArray(uidCol, lookupIds));
    }
    const rows = (conds.length
      ? await options.db.select().from(options.activityTable).where(and(...conds))
      : await options.db.select().from(options.activityTable)) as TActivity[];
    for (const row of rows) {
      const uid = String(readField(row, activityUserIdColName) ?? "");
      if (!uid) continue;
      let list = out.get(uid);
      if (!list) {
        list = [];
        out.set(uid, list);
      }
      list.push(row);
    }
    return out;
  }

  async function loadVisitorsByExternalId(
    ctx: BridgeContext,
    userIds: string[],
  ): Promise<Map<string, VisitorRecord[]>> {
    const out = new Map<string, VisitorRecord[]>();
    if (userIds.length === 0) return out;
    const visitors = await ctx.store.findVisitorsByExternalUserIds(ctx.websiteId, userIds, 10);
    for (const v of visitors) {
      if (!v.externalUserId) continue;
      let list = out.get(v.externalUserId);
      if (!list) {
        list = [];
        out.set(v.externalUserId, list);
      }
      list.push(v);
    }
    return out;
  }

  function hydrateAccountWithVisitors(
    mapped: DrizzleMappedAccount,
    visitors: VisitorRecord[],
  ): DrizzleMappedAccount {
    const visitorIds =
      mapped.visitorIds.length > 0
        ? mapped.visitorIds
        : visitors.map((v) => v.visitorId);
    const maxLastSeen = visitors.reduce<number | null>(
      (max, v) => (max === null || v.lastSeenAt > max ? v.lastSeenAt : max),
      null,
    );
    return {
      ...mapped,
      visitorIds,
      lastSeenAt: mapped.lastSeenAt ?? maxLastSeen,
    };
  }

  return {
    capabilities: options.capabilities ?? {
      secondarySeriesLabel: "Activity events",
      columns: [],
    },

    async getOverview(ctx, query) {
      const allowed = await assertAndCheckScope(ctx, query);
      if (!allowed) {
        return {
          totals: { registered: 0, paid: 0, active: 0, free: 0, secondaryCount: 0 },
          series: [],
        };
      }

      const users = await loadScopedUsers(ctx.websiteId);
      const userIds = users
        .map((u) => String(readField(u, userIdColName) ?? ""))
        .filter(Boolean);
      const [paymentsByUser, activityByUser, visitorsByUser] = await Promise.all([
        loadScopedPayments(ctx.websiteId, userIds),
        loadScopedActivity(ctx.websiteId, userIds),
        loadVisitorsByExternalId(ctx, userIds),
      ]);

      let registered = 0;
      let paid = 0;
      let active = 0;
      let free = 0;
      let secondaryCount = 0;
      const dateMap = new Map<string, { newAccounts: number; secondaryCount: number }>();

      for (const user of users) {
        const uid = String(readField(user, userIdColName) ?? "");
        const payments = paymentsByUser.get(uid) ?? [];
        const activity = activityByUser.get(uid) ?? [];
        const visitors = visitorsByUser.get(uid) ?? [];
        const account = hydrateAccountWithVisitors(
          await options.mapAccount({ user, payments, activity, visitors, ctx }),
          visitors,
        );

        const regAt = account.registeredAt || readTimestamp(readField(user, userCreatedAtColName)) || 0;
        const inWindow = regAt >= query.startAt && regAt < query.endAtExclusive;
        if (inWindow) {
          registered++;
          if (account.segment === "paid") paid++;
          else if (account.segment === "active") active++;
          else free++;

          const dateKey = formatDateInZone(regAt, query.timezone);
          const bucket = dateMap.get(dateKey) ?? { newAccounts: 0, secondaryCount: 0 };
          bucket.newAccounts += 1;
          dateMap.set(dateKey, bucket);
        }

        if (options.activityTable) {
          for (const act of activity) {
            const ts = readTimestamp(readField(act, activityTsColName)) ?? 0;
            if (ts >= query.startAt && ts < query.endAtExclusive) {
              secondaryCount += 1;
              const dateKey = formatDateInZone(ts, query.timezone);
              const bucket = dateMap.get(dateKey) ?? { newAccounts: 0, secondaryCount: 0 };
              bucket.secondaryCount += 1;
              dateMap.set(dateKey, bucket);
            }
          }
        } else if (inWindow && typeof account.secondaryCount === "number") {
          secondaryCount += account.secondaryCount;
          const dateKey = formatDateInZone(regAt, query.timezone);
          const bucket = dateMap.get(dateKey) ?? { newAccounts: 0, secondaryCount: 0 };
          bucket.secondaryCount += account.secondaryCount;
          dateMap.set(dateKey, bucket);
        }
      }

      const series = [...dateMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, counts]) => ({
          date,
          newAccounts: counts.newAccounts,
          secondaryCount: counts.secondaryCount,
        }));

      return {
        totals: {
          registered,
          paid,
          active,
          free,
          secondaryCount,
        },
        series,
      };
    },

    async listAccounts(ctx, query) {
      const allowed = await assertAndCheckScope(ctx, query);
      if (!allowed) {
        return { rows: [], total: 0, hasMore: false };
      }

      const users = await loadScopedUsers(ctx.websiteId);
      const userIds = users
        .map((u) => String(readField(u, userIdColName) ?? ""))
        .filter(Boolean);
      const [paymentsByUser, activityByUser, visitorsByUser] = await Promise.all([
        loadScopedPayments(ctx.websiteId, userIds),
        loadScopedActivity(ctx.websiteId, userIds),
        loadVisitorsByExternalId(ctx, userIds),
      ]);

      const searchTerm = query.search?.trim().toLowerCase() ?? "";
      const segmentFilter: AccountSegment = query.segment ?? "all";
      const mappedRows: DrizzleMappedAccount[] = [];

      for (const user of users) {
        const uid = String(readField(user, userIdColName) ?? "");
        const payments = paymentsByUser.get(uid) ?? [];
        const activity = activityByUser.get(uid) ?? [];
        const visitors = visitorsByUser.get(uid) ?? [];
        const account = hydrateAccountWithVisitors(
          await options.mapAccount({ user, payments, activity, visitors, ctx }),
          visitors,
        );

        if (segmentFilter !== "all" && account.segment !== segmentFilter) continue;
        if (searchTerm) {
          const hay = [
            account.accountId,
            account.email ?? "",
            account.displayName ?? "",
            account.statusLabel,
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(searchTerm)) continue;
        }
        mappedRows.push({
          ...account,
          secondaryCount: account.secondaryCount ?? activity.length,
        });
      }

      const sortBy = query.sortBy ?? "registeredAt";
      const dir = query.sortDir === "asc" ? 1 : -1;

      mappedRows.sort((a, b) => {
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

      const offset = Math.max(0, query.offset);
      const limit = Math.max(1, query.limit);
      const total = mappedRows.length;
      const slice = mappedRows.slice(offset, offset + limit).map(({ secondaryCount: _sc, ...rest }) => rest);

      return {
        rows: slice,
        total,
        hasMore: offset + slice.length < total,
      };
    },

    async getPerson360(ctx, query) {
      const allowed = await assertAndCheckScope(ctx, query);
      if (!allowed) return null;

      let targetUser: TUser | null = null;
      let targetVisitor: VisitorRecord | null = null;

      if (query.visitorId) {
        const verifiedMap = await ctx.store.getVisitorsByIds(ctx.websiteId, [query.visitorId]);
        targetVisitor = verifiedMap[query.visitorId] ?? null;
        if (!targetVisitor && !query.accountId && !query.email) {
          return null;
        }
      }

      const effectiveAccountId = query.accountId ?? targetVisitor?.externalUserId ?? undefined;
      const effectiveEmail = (query.email ?? targetVisitor?.traitEmail ?? undefined)?.trim().toLowerCase();

      if (effectiveAccountId) {
        const idCol = getTableColumn(options.usersTable, userIdColName);
        const wsCol = getTableColumn(options.usersTable, userWebsiteColName);
        if (idCol) {
          const lookupId = coerceSingleColumnId(idCol, effectiveAccountId);
          if (lookupId !== null) {
            const rows = await options.db
              .select()
              .from(options.usersTable)
              .where(
                wsCol
                  ? and(eq(wsCol, ctx.websiteId), eq(idCol, lookupId))
                  : eq(idCol, lookupId),
              )
              .limit(1);
            targetUser = (rows[0] as TUser | undefined) ?? null;
          }
        }
      }

      if (!targetUser && effectiveEmail) {
        const emailCol = getTableColumn(options.usersTable, userEmailColName);
        const wsCol = getTableColumn(options.usersTable, userWebsiteColName);
        if (emailCol) {
          const rows = await options.db
            .select()
            .from(options.usersTable)
            .where(
              wsCol
                ? and(
                    eq(wsCol, ctx.websiteId),
                    sql`LOWER(${emailCol}) = ${effectiveEmail}`,
                  )
                : sql`LOWER(${emailCol}) = ${effectiveEmail}`,
            )
            .limit(1);
          targetUser = (rows[0] as TUser | undefined) ?? null;
        }
      }

      if (!targetUser) return null;
      const uid = String(readField(targetUser, userIdColName) ?? "");

      const [paymentsByUser, activityByUser, linkedVisitors] = await Promise.all([
        loadScopedPayments(ctx.websiteId, [uid]),
        loadScopedActivity(ctx.websiteId, [uid]),
        ctx.store.findVisitorsByExternalUserIds(ctx.websiteId, [uid], 10),
      ]);

      const visitorMap = new Map<string, VisitorRecord>();
      for (const v of linkedVisitors) visitorMap.set(v.visitorId, v);
      if (targetVisitor && !visitorMap.has(targetVisitor.visitorId)) {
        visitorMap.set(targetVisitor.visitorId, targetVisitor);
      }
      const visitors = [...visitorMap.values()].slice(0, 10);
      const payments = paymentsByUser.get(uid) ?? [];
      const activity = activityByUser.get(uid) ?? [];

      const { secondaryCount: _sc, ...account } = hydrateAccountWithVisitors(
        await options.mapAccount({ user: targetUser, payments, activity, visitors, ctx }),
        visitors,
      );

      const dossierPart = await options.mapPerson360({
        user: targetUser,
        account,
        payments,
        activity,
        visitors,
        ctx,
      });

      const visitorIds = account.visitorIds.slice(0, 10);
      const timelinesByVisitor =
        visitorIds.length > 0
          ? await ctx.store.queryVisitorTimelines(ctx.websiteId, visitorIds)
          : {};

      const timelineEvents = Object.values(timelinesByVisitor)
        .flatMap((t) => t.events)
        .sort((a, b) => a.occurredAt - b.occurredAt || a.receivedAt - b.receivedAt);

      const browsers = [
        ...new Set(
          visitors
            .map((v) => v.lastBrowser)
            .filter((b): b is string => typeof b === "string" && b.length > 0),
        ),
      ];

      const firstSeenAt =
        visitors.length > 0
          ? visitors.reduce((min, v) => Math.min(min, v.firstSeenAt), visitors[0].firstSeenAt)
          : account.registeredAt;

      const firstTouchAttribution: Record<string, string | null> = {};
      if (visitors.length > 0) {
        const earliest = [...visitors].sort((a, b) => a.firstSeenAt - b.firstSeenAt)[0];
        if (earliest.lastChannel) firstTouchAttribution.channel = earliest.lastChannel;
        if (earliest.lastReferrer) firstTouchAttribution.referrer = earliest.lastReferrer;
        const rawClick = parseJsonObject(earliest.adClickIdsJson);
        for (const [k, v] of Object.entries(rawClick)) {
          if (typeof v === "string") firstTouchAttribution[k] = v;
        }
      }

      const personPayments = dossierPart.payments ?? [];
      const paidPayments = personPayments.filter((p) => p.status === "paid");
      const firstPurchaseAt =
        paidPayments.length > 0
          ? paidPayments.reduce((min, p) => Math.min(min, p.occurredAt), paidPayments[0].occurredAt)
          : undefined;

      const activityTabs =
        dossierPart.activityTabs ??
        (options.mapActivity
          ? await options.mapActivity({ user: targetUser, activity, ctx })
          : []);

      return {
        account,
        browsers,
        acquisition: {
          firstTouchAttribution,
          firstSeenAt,
          ...(account.registeredAt >= firstSeenAt
            ? { timeToRegisterMs: account.registeredAt - firstSeenAt }
            : {}),
          ...(firstPurchaseAt !== undefined && firstPurchaseAt >= firstSeenAt
            ? { timeToPurchaseMs: firstPurchaseAt - firstSeenAt }
            : {}),
        },
        timelineEvents,
        customSections: dossierPart.customSections ?? [],
        activityTabs,
        payments: personPayments,
      };
    },

    async lookupByVisitorIds(ctx, query) {
      const allowed = await assertAndCheckScope(ctx, query);
      if (!allowed) return {};

      const verifiedMap = await ctx.store.getVisitorsByIds(ctx.websiteId, query.visitorIds);
      const verifiedVisitors = Object.values(verifiedMap);
      if (verifiedVisitors.length === 0) return {};

      const extIds = [
        ...new Set(
          verifiedVisitors
            .map((v) => v.externalUserId)
            .filter((id): id is string => typeof id === "string" && id.length > 0),
        ),
      ];
      if (extIds.length === 0) return {};

      const idCol = getTableColumn(options.usersTable, userIdColName);
      const wsCol = getTableColumn(options.usersTable, userWebsiteColName);
      const lookupIds = idCol ? coerceColumnIdList(idCol, extIds) : [];
      if (idCol && lookupIds.length === 0) return {};
      const userRows = (idCol
        ? await options.db
            .select()
            .from(options.usersTable)
            .where(
              wsCol
                ? and(eq(wsCol, ctx.websiteId), inArray(idCol, lookupIds))
                : inArray(idCol, lookupIds),
            )
        : []) as TUser[];

      const userMap = new Map<string, TUser>();
      for (const u of userRows) {
        const uid = String(readField(u, userIdColName) ?? "");
        if (uid) userMap.set(uid, u);
      }

      const foundUids = [...userMap.keys()];
      const [paymentsByUser, activityByUser] = await Promise.all([
        loadScopedPayments(ctx.websiteId, foundUids),
        loadScopedActivity(ctx.websiteId, foundUids),
      ]);

      const roleCtx = (ctx as BridgeContext & { operatorRole?: WebsiteRole }).operatorRole;
      const roleQuery = (query as { operatorRole?: WebsiteRole }).operatorRole;
      const isViewer = roleCtx === "viewer" || roleQuery === "viewer";

      const accountByUid = new Map<string, AccountRecord>();
      for (const uid of foundUids) {
        const user = userMap.get(uid)!;
        const visitors = verifiedVisitors.filter((v) => v.externalUserId === uid);
        const mapped = hydrateAccountWithVisitors(
          await options.mapAccount({
            user,
            payments: paymentsByUser.get(uid) ?? [],
            activity: activityByUser.get(uid) ?? [],
            visitors,
            ctx,
          }),
          visitors,
        );
        accountByUid.set(uid, mapped);
      }

      const out: Record<
        string,
        {
          accountId: string;
          displayName: string | null;
          email?: string | null;
          segment: AccountRecord["segment"];
        }
      > = {};

      for (const visitor of verifiedVisitors) {
        if (!visitor.externalUserId) continue;
        const account = accountByUid.get(visitor.externalUserId);
        if (!account) continue;
        out[visitor.visitorId] = {
          accountId: account.accountId,
          displayName: account.displayName,
          ...(isViewer ? {} : { email: account.email ?? null }),
          segment: account.segment,
        };
      }

      return out;
    },
  };
}
