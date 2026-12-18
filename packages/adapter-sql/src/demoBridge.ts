import {
  formatDateInZone,
  type AccountColumnMeta,
  type AccountRecord,
  type AccountSegment,
  type BridgeContext,
  type Person360Dossier,
  type UserBridgeAdapter,
  type VisitorRecord,
  type VisitorTimelineEvent,
  type WebsiteRole,
} from "@datafest/core";
import { createHash } from "node:crypto";
import { dateKeysForRange, parseStringRecord } from "./sqlHelpers";

const SYNTHETIC_FIRST_NAMES = [
  "Alex",
  "Morgan",
  "Jordan",
  "Taylor",
  "Casey",
  "Riley",
  "Avery",
  "Quinn",
  "Sage",
  "Rowan",
  "Devon",
  "Hayden",
] as const;

const SYNTHETIC_LAST_NAMES = [
  "Mercer",
  "Patel",
  "Sato",
  "Lindqvist",
  "Kowalski",
  "Alvarez",
  "Okafor",
  "Bauer",
  "Moreau",
  "Silva",
  "Novak",
  "Kim",
] as const;

const PLANS = ["Starter", "Growth", "Scale", "Enterprise"] as const;

function deterministicHash(seed: string): number {
  const digest = createHash("sha256").update(seed).digest();
  return digest.readUInt32BE(0);
}

function syntheticProfile(websiteId: string, accountId: string) {
  const h = deterministicHash(`${websiteId}:${accountId}`);
  const first = SYNTHETIC_FIRST_NAMES[h % SYNTHETIC_FIRST_NAMES.length];
  const last = SYNTHETIC_LAST_NAMES[(h >>> 4) % SYNTHETIC_LAST_NAMES.length];
  const slug = `${first.toLowerCase()}.${last.toLowerCase()}-${(h % 900) + 100}`;
  const plan = PLANS[(h >>> 8) % PLANS.length];
  const seats = 1 + ((h >>> 12) % 12);
  const apiCalls = 250 + ((h >>> 16) % 24_000);
  const mfaEnabled = ((h >>> 24) & 1) === 1;
  return {
    displayName: `${first} ${last}`,
    email: `${slug}@workspace.example.test`,
    plan,
    seats,
    apiCalls,
    mfaEnabled,
  };
}

export type DemoBridgeContext = BridgeContext & {
  operatorRole?: WebsiteRole;
  role?: WebsiteRole;
};

export type DemoUserBridgeOptions = {
  allowedWebsiteIds?: readonly string[];
  defaultOperatorRole?: WebsiteRole;
  syntheticFallbackCount?: number;
};

export class DemoUserBridge implements UserBridgeAdapter {
  private readonly allowedWebsiteIds: Set<string> | null;
  private readonly defaultOperatorRole: WebsiteRole;
  private readonly syntheticFallbackCount: number;

  readonly capabilities: {
    secondarySeriesLabel: string;
    columns: AccountColumnMeta[];
  } = {
    secondarySeriesLabel: "API requests",
    columns: [
      { key: "plan", label: "Plan", kind: "badge", sortable: false },
      { key: "seats", label: "Seats", kind: "number", sortable: false },
      { key: "apiCalls", label: "API requests", kind: "number", sortable: true },
      { key: "mfaEnabled", label: "MFA enabled", kind: "boolean", sortable: false },
    ],
  };

  constructor(opts?: DemoUserBridgeOptions) {
    this.allowedWebsiteIds = opts?.allowedWebsiteIds ? new Set(opts.allowedWebsiteIds) : null;
    this.defaultOperatorRole = opts?.defaultOperatorRole ?? "owner";
    this.syntheticFallbackCount = opts?.syntheticFallbackCount ?? 12;
  }

  private assertWebsiteScope(ctx: BridgeContext, queryWebsiteId: string): boolean {
    if (ctx.websiteId !== queryWebsiteId) {
      const err = new Error("Tenant isolation violation: bridge websiteId mismatch.") as Error & {
        status?: number;
      };
      err.status = 403;
      throw err;
    }
    if (this.allowedWebsiteIds && !this.allowedWebsiteIds.has(ctx.websiteId)) {
      return false;
    }
    return true;
  }

  private async resolveWebsiteAccounts(ctx: BridgeContext): Promise<AccountRecord[]> {
    const visitorPage = await ctx.store.queryVisitors({
      websiteId: ctx.websiteId,
      timezone: ctx.timezone,
      currency: ctx.currency,
      limit: 1000,
      offset: 0,
    });

    const linkedByExt = new Map<
      string,
      {
        externalUserId: string;
        visitors: VisitorRecord[];
        displayName: string | null;
        email: string | null;
        registeredAt: number;
        lastSeenAt: number;
        paidMinor: number;
        paymentCount: number;
      }
    >();

    const extVisitorIds = visitorPage.rows
      .filter((v) => v.externalUserId)
      .map((v) => v.visitorId);

    const persistedMap =
      extVisitorIds.length > 0
        ? await ctx.store.getVisitorsByIds(ctx.websiteId, extVisitorIds)
        : {};

    for (const row of visitorPage.rows) {
      if (!row.externalUserId) continue;
      const ext = row.externalUserId;
      const persisted = persistedMap[row.visitorId];
      const traits = { ...parseStringRecord(persisted?.traitsJson), ...(row.traits ?? {}) };
      const regAt = row.identifiedAt ?? persisted?.identifiedAt ?? row.firstSeenAt;
      let group = linkedByExt.get(ext);
      if (!group) {
        group = {
          externalUserId: ext,
          visitors: [],
          displayName: row.traitName ?? persisted?.traitName ?? null,
          email: persisted?.traitEmail ?? traits.email ?? null,
          registeredAt: regAt,
          lastSeenAt: row.lastSeenAt,
          paidMinor: 0,
          paymentCount: 0,
        };
        linkedByExt.set(ext, group);
      }
      if (persisted) group.visitors.push(persisted);
      if (regAt < group.registeredAt) group.registeredAt = regAt;
      if (row.lastSeenAt > group.lastSeenAt) group.lastSeenAt = row.lastSeenAt;
      group.paidMinor += row.revenueMinor;
      group.paymentCount += row.paymentsCount;
      if (!group.displayName && (row.traitName || persisted?.traitName)) {
        group.displayName = row.traitName ?? persisted?.traitName ?? null;
      }
    }

    if (linkedByExt.size > 0) {
      const accounts: AccountRecord[] = [];
      for (const group of linkedByExt.values()) {
        const synth = syntheticProfile(ctx.websiteId, group.externalUserId);
        const segment: AccountRecord["segment"] =
          group.paidMinor > 0 || group.paymentCount > 0
            ? "paid"
            : group.lastSeenAt >= Date.now() - 14 * 86_400_000
              ? "active"
              : "free";
        const visitorIds = visitorPage.rows
          .filter((r) => r.externalUserId === group.externalUserId)
          .map((r) => r.visitorId);
        accounts.push({
          accountId: group.externalUserId,
          email: group.email ?? synth.email,
          displayName: group.displayName ?? synth.displayName,
          avatarUrl: null,
          registeredAt: group.registeredAt,
          lastSeenAt: group.lastSeenAt,
          segment,
          statusLabel:
            segment === "paid" ? synth.plan : segment === "active" ? "Active trial" : "Free",
          statusTone:
            segment === "paid" ? "success" : segment === "active" ? "info" : "muted",
          paidMinor: group.paidMinor,
          currency: ctx.currency,
          paymentCount: group.paymentCount,
          visitorIds,
          customFields: {
            plan: segment === "paid" ? synth.plan : "Free",
            seats: synth.seats,
            apiCalls: synth.apiCalls,
            secondaryCount: synth.apiCalls,
            mfaEnabled: synth.mfaEnabled,
          },
        });
      }
      return accounts;
    }

    const baseNow = Date.now();
    const synthetic: AccountRecord[] = [];
    for (let i = 0; i < this.syntheticFallbackCount; i++) {
      const accountId = `demo_acct_${String(i + 1).padStart(3, "0")}`;
      const synth = syntheticProfile(ctx.websiteId, accountId);
      const h = deterministicHash(`${ctx.websiteId}:tier:${i}`);
      const isPaid = i % 3 === 0;
      const isActive = !isPaid && i % 2 === 0;
      const segment: AccountRecord["segment"] = isPaid ? "paid" : isActive ? "active" : "free";
      const registeredAt = baseNow - ((i + 2) * 3 + (h % 5)) * 86_400_000;
      const lastSeenAt = baseNow - (i * 4 + (h % 12)) * 3_600_000;
      const baseVis = `demo_vis_${String(i + 1).padStart(3, "0")}`;
      const visitorIds = i % 6 === 0 ? [`${baseVis}_a`, `${baseVis}_b`] : [baseVis];
      synthetic.push({
        accountId,
        email: synth.email,
        displayName: synth.displayName,
        avatarUrl: null,
        registeredAt,
        lastSeenAt,
        segment,
        statusLabel: isPaid ? synth.plan : isActive ? "Active trial" : "Free",
        statusTone: isPaid ? "success" : isActive ? "info" : "muted",
        paidMinor: isPaid ? (synth.plan === "Enterprise" ? 19_900 : 4_900) : 0,
        currency: ctx.currency,
        paymentCount: isPaid ? 1 + (h % 3) : 0,
        visitorIds,
        customFields: {
          plan: isPaid ? synth.plan : "Free",
          seats: synth.seats,
          apiCalls: synth.apiCalls,
          secondaryCount: synth.apiCalls,
          mfaEnabled: synth.mfaEnabled,
        },
      });
    }
    return synthetic;
  }

  async getOverview(
    ctx: BridgeContext,
    query: { websiteId: string; startAt: number; endAtExclusive: number; timezone: string },
  ) {
    if (!this.assertWebsiteScope(ctx, query.websiteId)) {
      return {
        totals: { registered: 0, paid: 0, active: 0, free: 0, secondaryCount: 0 },
        series: [],
      };
    }

    const accounts = await this.resolveWebsiteAccounts(ctx);
    const inWindow = accounts.filter(
      (a) => a.registeredAt >= query.startAt && a.registeredAt < query.endAtExclusive,
    );
    const dateKeys = dateKeysForRange(query.startAt, query.endAtExclusive, query.timezone);
    const seriesMap = new Map<string, { date: string; newAccounts: number; secondaryCount: number }>(
      dateKeys.map((date) => [date, { date, newAccounts: 0, secondaryCount: 0 }]),
    );

    let paid = 0;
    let active = 0;
    let free = 0;
    let secondaryTotal = 0;
    for (const acct of inWindow) {
      if (acct.segment === "paid") paid++;
      else if (acct.segment === "active") active++;
      else free++;
      const sec = Number(acct.customFields.secondaryCount ?? acct.customFields.apiCalls ?? 0);
      secondaryTotal += sec;
      const dk = formatDateInZone(acct.registeredAt, query.timezone);
      const point = seriesMap.get(dk);
      if (point) {
        point.newAccounts += 1;
        point.secondaryCount += sec;
      }
    }

    return {
      totals: {
        registered: inWindow.length,
        paid,
        active,
        free,
        secondaryCount: secondaryTotal,
      },
      series: [...seriesMap.values()],
    };
  }

  async listAccounts(
    ctx: BridgeContext,
    query: {
      websiteId: string;
      segment?: AccountSegment;
      search?: string;
      sortBy?: "registeredAt" | "paidMinor" | "secondaryCount" | "lastSeen";
      sortDir?: "asc" | "desc";
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: AccountRecord[]; total: number; hasMore: boolean }> {
    if (!this.assertWebsiteScope(ctx, query.websiteId)) {
      return { rows: [], total: 0, hasMore: false };
    }

    let accounts = await this.resolveWebsiteAccounts(ctx);
    if (query.segment && query.segment !== "all") {
      accounts = accounts.filter((a) => a.segment === query.segment);
    }
    if (query.search && query.search.trim()) {
      const needle = query.search.trim().toLowerCase();
      accounts = accounts.filter(
        (a) =>
          a.accountId.toLowerCase().includes(needle) ||
          (a.displayName?.toLowerCase().includes(needle) ?? false) ||
          (a.email?.toLowerCase().includes(needle) ?? false),
      );
    }

    const sortBy = query.sortBy ?? "registeredAt";
    const dir = query.sortDir === "asc" ? 1 : -1;
    accounts.sort((a, b) => {
      let cmp = 0;
      if (sortBy === "paidMinor") {
        cmp = a.paidMinor - b.paidMinor;
      } else if (sortBy === "secondaryCount") {
        const sa = Number(a.customFields.secondaryCount ?? a.customFields.apiCalls ?? 0);
        const sb = Number(b.customFields.secondaryCount ?? b.customFields.apiCalls ?? 0);
        cmp = sa - sb;
      } else if (sortBy === "lastSeen") {
        cmp = (a.lastSeenAt ?? 0) - (b.lastSeenAt ?? 0);
      } else {
        cmp = a.registeredAt - b.registeredAt;
      }
      if (cmp !== 0) return cmp * dir;
      return a.accountId.localeCompare(b.accountId);
    });

    const total = accounts.length;
    const sliced = accounts.slice(query.offset, query.offset + query.limit);
    return {
      rows: sliced,
      total,
      hasMore: query.offset + sliced.length < total,
    };
  }

  async getPerson360(
    ctx: BridgeContext,
    query: { websiteId: string; accountId?: string; email?: string; visitorId?: string },
  ): Promise<Person360Dossier | null> {
    if (!this.assertWebsiteScope(ctx, query.websiteId)) {
      return null;
    }

    let verifiedVisitor: VisitorRecord | null = null;
    if (query.visitorId) {
      const visitorMap = await ctx.store.getVisitorsByIds(ctx.websiteId, [query.visitorId]);
      verifiedVisitor = visitorMap[query.visitorId] ?? null;
      if (!verifiedVisitor) return null;
    }

    const accounts = await this.resolveWebsiteAccounts(ctx);
    let matched: AccountRecord | undefined;

    if (query.accountId) {
      matched = accounts.find((a) => a.accountId === query.accountId);
    } else if (query.email) {
      const targetEmail = query.email.trim().toLowerCase();
      matched = accounts.find((a) => a.email?.toLowerCase() === targetEmail);
    } else if (verifiedVisitor) {
      matched = accounts.find(
        (a) =>
          a.visitorIds.includes(verifiedVisitor!.visitorId) ||
          (verifiedVisitor!.externalUserId && a.accountId === verifiedVisitor!.externalUserId),
      );
      if (!matched && verifiedVisitor.externalUserId) {
        const synth = syntheticProfile(ctx.websiteId, verifiedVisitor.externalUserId);
        matched = {
          accountId: verifiedVisitor.externalUserId,
          email: verifiedVisitor.traitEmail ?? synth.email,
          displayName: verifiedVisitor.traitName ?? synth.displayName,
          avatarUrl: null,
          registeredAt: verifiedVisitor.identifiedAt ?? verifiedVisitor.firstSeenAt,
          lastSeenAt: verifiedVisitor.lastSeenAt,
          segment: "active",
          statusLabel: "Active",
          statusTone: "info",
          paidMinor: 0,
          currency: ctx.currency,
          paymentCount: 0,
          visitorIds: [verifiedVisitor.visitorId],
          customFields: {
            plan: synth.plan,
            seats: synth.seats,
            apiCalls: synth.apiCalls,
            secondaryCount: synth.apiCalls,
            mfaEnabled: synth.mfaEnabled,
          },
        };
      }
    }

    if (!matched) return null;

    const linkedVisitors = await ctx.store.findVisitorsByExternalUserIds(
      ctx.websiteId,
      [matched.accountId],
      10,
    );
    const verifiedIdsSet = new Set<string>(linkedVisitors.map((v) => v.visitorId));
    if (verifiedVisitor) verifiedIdsSet.add(verifiedVisitor.visitorId);
    const candidateIds =
      verifiedIdsSet.size > 0
        ? [...verifiedIdsSet].slice(0, 10)
        : matched.visitorIds.slice(0, 10);

    const verifiedVisitorsMap =
      candidateIds.length > 0
        ? await ctx.store.getVisitorsByIds(ctx.websiteId, candidateIds)
        : {};
    const verifiedIds = Object.keys(verifiedVisitorsMap);
    const timelines =
      verifiedIds.length > 0
        ? await ctx.store.queryVisitorTimelines(ctx.websiteId, verifiedIds, { limit: 200 })
        : {};

    const timelineEvents: VisitorTimelineEvent[] = Object.values(timelines)
      .flatMap((t) => t.events)
      .sort(
        (a, b) =>
          a.occurredAt - b.occurredAt ||
          a.receivedAt - b.receivedAt ||
          a.eventKey.localeCompare(b.eventKey),
      );

    let accountVisitorIds = verifiedIds;
    let browsers = [
      ...new Set(
        Object.values(verifiedVisitorsMap)
          .map((v) => v.lastBrowser)
          .filter((b): b is string => Boolean(b)),
      ),
    ];

    let firstSeenAt =
      Object.values(verifiedVisitorsMap).reduce<number>(
        (min, v) => Math.min(min, v.firstSeenAt),
        matched.registeredAt,
      ) ?? matched.registeredAt;

    let firstReferrer =
      Object.values(verifiedVisitorsMap).find((v) => v.lastReferrer)?.lastReferrer ?? null;
    let firstChannel =
      Object.values(verifiedVisitorsMap).find((v) => v.lastChannel)?.lastChannel ?? null;

    if (verifiedIds.length === 0 && matched.accountId.startsWith("demo_acct_")) {
      const synthSeed = deterministicHash(`${ctx.websiteId}:person360:${matched.accountId}`);
      const channels = ["Organic search", "Direct", "Social", "Referral"] as const;
      const referrers = [
        "https://www.google.com",
        null,
        "https://x.com",
        "https://news.ycombinator.com",
      ] as const;
      const browserChoices = ["Chrome", "Safari", "Firefox", "Edge"] as const;
      const chIdx = synthSeed % channels.length;
      firstChannel = channels[chIdx];
      firstReferrer = referrers[chIdx];
      firstSeenAt = matched.registeredAt - (2 + (synthSeed % 18)) * 3_600_000;
      const bIdx = (synthSeed >>> 4) % browserChoices.length;
      accountVisitorIds =
        matched.visitorIds.length > 0 ? matched.visitorIds : [`demo_vis_${matched.accountId}`];
      browsers =
        accountVisitorIds.length > 1
          ? [browserChoices[bIdx], browserChoices[(bIdx + 1) % browserChoices.length]]
          : [browserChoices[bIdx]];

      timelineEvents.push(
        {
          eventKey: `${matched.accountId}_pv_1`,
          kind: "pageview",
          occurredAt: firstSeenAt,
          receivedAt: firstSeenAt,
          path: "/",
          hostname: "app.example.test",
          channel: firstChannel,
          ...(firstReferrer ? { referrer: firstReferrer } : {}),
        },
        {
          eventKey: `${matched.accountId}_pv_2`,
          kind: "pageview",
          occurredAt: firstSeenAt + 90_000,
          receivedAt: firstSeenAt + 90_000,
          path: "/pricing",
          hostname: "app.example.test",
          channel: firstChannel,
        },
        {
          eventKey: `${matched.accountId}_goal_signup`,
          kind: "goal",
          name: "signup",
          occurredAt: matched.registeredAt,
          receivedAt: matched.registeredAt,
          path: "/signup",
          hostname: "app.example.test",
          channel: firstChannel,
        },
      );

      if (matched.segment === "paid" && matched.paymentCount > 0) {
        const count = matched.paymentCount;
        const unitMinor = Math.floor(matched.paidMinor / count);
        const firstMinor = matched.paidMinor - unitMinor * (count - 1);
        const latestAt = matched.lastSeenAt ?? matched.registeredAt + 3_600_000;
        const firstCapAt = Math.min(
          matched.registeredAt + 15 * 60_000,
          Math.max(matched.registeredAt + 60_000, latestAt),
        );
        const span = Math.max(60_000, latestAt - firstCapAt);
        for (let p = 0; p < count; p++) {
          const capAt =
            p === 0
              ? firstCapAt
              : Math.min(latestAt, firstCapAt + Math.round((span * p) / Math.max(1, count - 1)));
          const amt = p === 0 ? firstMinor : unitMinor;
          timelineEvents.push({
            eventKey: `${matched.accountId}_pay_${p + 1}`,
            kind: "capture",
            name: "payment",
            occurredAt: capAt,
            receivedAt: capAt,
            path: "/checkout",
            hostname: "app.example.test",
            channel: firstChannel,
            amountMinor: amt,
            siteAmountMinor: amt,
            currency: matched.currency,
            siteCurrency: matched.currency,
            isRenewal: p > 0,
            isFreeTrial: false,
            conversionEligible: true,
          });
        }
      }

      if (matched.lastSeenAt && matched.lastSeenAt > matched.registeredAt) {
        timelineEvents.push({
          eventKey: `${matched.accountId}_pv_latest`,
          kind: "pageview",
          occurredAt: matched.lastSeenAt,
          receivedAt: matched.lastSeenAt,
          path: "/dashboard",
          hostname: "app.example.test",
          channel: firstChannel,
        });
      }

      timelineEvents.sort(
        (a, b) =>
          a.occurredAt - b.occurredAt ||
          a.receivedAt - b.receivedAt ||
          a.eventKey.localeCompare(b.eventKey),
      );
    }

    const payments = timelineEvents
      .filter((e) => (e.kind === "capture" && e.conversionEligible !== false) || e.kind === "refund")
      .map((e) => ({
        id: e.eventKey,
        provider: "stripe",
        amountMinor: e.siteAmountMinor ?? e.amountMinor ?? 0,
        currency: e.siteCurrency ?? e.currency ?? ctx.currency,
        status: (e.kind === "refund" ? "refunded" : "paid") as "paid" | "refunded",
        occurredAt: e.occurredAt,
      }));

    const firstCapture = payments.find((p) => p.status === "paid");

    return {
      account: {
        ...matched,
        visitorIds: accountVisitorIds,
      },
      browsers,
      acquisition: {
        firstTouchAttribution: {
          channel: firstChannel,
          referrer: firstReferrer,
        },
        firstSeenAt,
        timeToRegisterMs: Math.max(0, matched.registeredAt - firstSeenAt),
        ...(firstCapture
          ? { timeToPurchaseMs: Math.max(0, firstCapture.occurredAt - firstSeenAt) }
          : {}),
      },
      timelineEvents,
      customSections: [
        {
          title: "Workspace subscription",
          fields: [
            {
              label: "Plan",
              value: String(matched.customFields.plan ?? "Free"),
              badgeTone: matched.segment === "paid" ? "success" : "muted",
            },
            {
              label: "Seats",
              value: Number(matched.customFields.seats ?? 1),
            },
            {
              label: "MFA",
              value: Boolean(matched.customFields.mfaEnabled),
            },
          ],
        },
      ],
      activityTabs: [
        {
          id: "api_usage",
          label: "Workspace activity",
          rows: [
            {
              id: `${matched.accountId}_usage`,
              timestamp: matched.lastSeenAt ?? matched.registeredAt,
              title: "API quota usage",
              subtitle: `${String(matched.customFields.apiCalls ?? 0)} requests recorded`,
              status: "healthy",
            },
          ],
        },
      ],
      payments,
    };
  }

  async lookupByVisitorIds(
    ctx: DemoBridgeContext,
    query: { websiteId: string; visitorIds: string[]; operatorRole?: WebsiteRole; role?: WebsiteRole },
  ): Promise<
    Record<
      string,
      {
        accountId: string;
        displayName: string | null;
        email?: string | null;
        segment: AccountRecord["segment"];
      }
    >
  > {
    if (!this.assertWebsiteScope(ctx, query.websiteId)) {
      return {};
    }

    const role =
      ctx.operatorRole ??
      ctx.role ??
      query.operatorRole ??
      query.role ??
      this.defaultOperatorRole;
    const redactEmail = role === "viewer";

    const verifiedVisitors = await ctx.store.getVisitorsByIds(ctx.websiteId, query.visitorIds);
    const out: Record<
      string,
      {
        accountId: string;
        displayName: string | null;
        email?: string | null;
        segment: AccountRecord["segment"];
      }
    > = {};

    for (const visitorId of query.visitorIds) {
      const visitor = verifiedVisitors[visitorId];
      if (!visitor || !visitor.externalUserId) continue;
      const synth = syntheticProfile(ctx.websiteId, visitor.externalUserId);
      const segment: AccountRecord["segment"] =
        visitor.lastSeenAt >= Date.now() - 14 * 86_400_000 ? "active" : "free";
      out[visitorId] = {
        accountId: visitor.externalUserId,
        displayName: visitor.traitName ?? synth.displayName,
        ...(redactEmail ? {} : { email: visitor.traitEmail ?? synth.email }),
        segment,
      };
    }

    return out;
  }
}

export function createDemoUserBridge(opts?: DemoUserBridgeOptions): DemoUserBridge {
  return new DemoUserBridge(opts);
}
