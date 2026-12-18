import { createHmac, timingSafeEqual } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type {
  AnalyticsStore,
  AuthAdapter,
  OperatorIdentity,
  WebsiteRole,
} from "@datafest/core";
import {
  createDrizzleAnalyticsStore,
  createDrizzleUserBridge,
} from "@datafest/adapter-drizzle";
import {
  CachedHttpFxRateProvider,
  StubFxRateProvider,
  createDataFestHandler,
  createPbkdf2PasswordHasher,
  type DataFestFetchHandler,
} from "@datafest/engine";
import { createMcpHttpExecutor, type McpHttpExecutor } from "@datafest/mcp";
import { scriptAssets } from "@datafest/sdk/assets";
import { createCrawlerIpVerifier } from "@datafest/sdk/crawler";
import { createNodeSsrfGuards } from "@datafest/sdk/ssrf";
import { datafestSchema, orders, schema, users } from "../db/schema";

const ROLE_RANK: Record<WebsiteRole, number> = {
  viewer: 1,
  member: 2,
  owner: 3,
};

export type HostSessionResolver = (request: Request) => Promise<OperatorIdentity | null>;

function parseNumericUserId(raw: string): number | null {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function toTimestampMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export class EmbeddedAuthAdapter implements AuthAdapter {
  readonly mode = "embedded" as const;

  constructor(
    private readonly store: AnalyticsStore,
    private readonly dbInstance: ReturnType<typeof drizzle<typeof schema>>,
    private readonly resolveHostOperator: HostSessionResolver,
  ) {}

  async resolveOperator(request: Request): Promise<OperatorIdentity | null> {
    return await this.resolveHostOperator(request);
  }

  async authorizeSiteAccess(
    operator: OperatorIdentity,
    websiteId: string,
    minRole: WebsiteRole,
  ): Promise<{ allowed: boolean; role: WebsiteRole | null }> {
    const website = await this.store.getWebsiteById(websiteId);
    if (!website) {
      return { allowed: false, role: null };
    }
    if (website.ownerUserId === operator.userId) {
      return { allowed: true, role: "owner" };
    }
    const members = await this.store.listWebsiteMembers(websiteId);
    const active = members.find(
      (m) => m.status === "active" && m.userId === operator.userId,
    );
    if (!active) {
      return { allowed: false, role: null };
    }
    return {
      allowed: ROLE_RANK[active.role] >= ROLE_RANK[minRole],
      role: active.role,
    };
  }

  async getOperatorById(userId: string): Promise<OperatorIdentity | null> {
    const numericId = parseNumericUserId(userId);
    if (numericId === null) return null;
    const rows = await this.dbInstance
      .select()
      .from(users)
      .where(eq(users.id, numericId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      userId: String(row.id),
      email: row.email,
      name: row.name,
      imageUrl: null,
      createdAt: toTimestampMs(row.createdAt),
    };
  }

  async getOperatorsByIds(userIds: string[]): Promise<Record<string, OperatorIdentity>> {
    const unique = [
      ...new Set(
        userIds
          .map((id) => parseNumericUserId(id))
          .filter((id): id is number => id !== null),
      ),
    ];
    if (unique.length === 0) return {};
    const rows = await this.dbInstance
      .select()
      .from(users)
      .where(inArray(users.id, unique));
    const out: Record<string, OperatorIdentity> = {};
    for (const row of rows) {
      const uid = String(row.id);
      out[uid] = {
        userId: uid,
        email: row.email,
        name: row.name,
        imageUrl: null,
        createdAt: toTimestampMs(row.createdAt),
      };
    }
    return out;
  }

  async updateOperatorProfile(
    userId: string,
    patch: { name?: string | null; imageUrl?: string | null },
  ): Promise<OperatorIdentity | null> {
    const numericId = parseNumericUserId(userId);
    if (numericId === null) return null;
    if (patch.name !== undefined) {
      await this.dbInstance
        .update(users)
        .set({ name: patch.name })
        .where(eq(users.id, numericId));
    }
    return await this.getOperatorById(userId);
  }
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/app",
});

export const db = drizzle(pool, { schema });

export const store = createDrizzleAnalyticsStore(db, {
  schema: datafestSchema,
  tablePrefix: "df_",
});

const HOST_SESSION_COOKIE = "host_session";

function readCookieValue(request: Request, cookieName: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    if (part.slice(0, eqIdx).trim() === cookieName) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function verifyHostSessionCookie(token: string, secret: string): string | null {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64 || sigB64.includes(".")) return null;
  const expectedSig = createHmac("sha256", secret).update(payloadB64).digest();
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sigB64, "base64url");
  } catch {
    return null;
  }
  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      sub?: unknown;
      userId?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.exp === "number" && parsed.exp <= Date.now()) {
      return null;
    }
    const rawId =
      typeof parsed.sub === "string"
        ? parsed.sub
        : typeof parsed.userId === "string" || typeof parsed.userId === "number"
          ? String(parsed.userId)
          : "";
    return rawId.trim() || null;
  } catch {
    return null;
  }
}

export async function resolveVerifiedHostUser(request: Request): Promise<OperatorIdentity | null> {
  const secret = process.env.HOST_SESSION_SECRET?.trim() || process.env.DATAFEST_SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) return null;
  const token = readCookieValue(request, HOST_SESSION_COOKIE);
  if (!token) return null;
  const hostUserId = verifyHostSessionCookie(token, secret);
  if (!hostUserId) return null;
  const numericId = parseNumericUserId(hostUserId);
  if (numericId === null) return null;
  const rows = await db.select().from(users).where(eq(users.id, numericId)).limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    userId: String(row.id),
    email: row.email,
    name: row.name,
    imageUrl: null,
    createdAt: toTimestampMs(row.createdAt),
  };
}

export const auth = new EmbeddedAuthAdapter(store, db, resolveVerifiedHostUser);

type HostUserRow = typeof users.$inferSelect;
type HostOrderRow = typeof orders.$inferSelect;

export const userBridge = createDrizzleUserBridge<HostUserRow, HostOrderRow>({
  db,
  scopeToWebsite: (ctx) => Boolean(ctx.websiteId),
  usersTable: users,
  paymentsTable: orders,
  capabilities: {
    secondarySeriesLabel: "Orders",
    columns: [
      { key: "plan", label: "Plan", kind: "badge", sortable: true },
      { key: "ordersCount", label: "Orders", kind: "number", sortable: true },
    ],
  },
  mapAccount: ({ user, payments, visitors }) => {
    const paidMinor = payments
      .filter((p) => p.status === "paid")
      .reduce((sum, p) => sum + p.amountMinor, 0);
    return {
      accountId: String(user.id),
      email: user.email,
      displayName: user.name,
      registeredAt: toTimestampMs(user.createdAt),
      segment: paidMinor > 0 ? "paid" : visitors.length > 0 ? "active" : "free",
      statusLabel: user.plan,
      statusTone: paidMinor > 0 ? "success" : "info",
      paidMinor,
      currency: "USD",
      paymentCount: payments.length,
      visitorIds: visitors.map((v) => v.visitorId),
      customFields: {
        plan: user.plan,
        ordersCount: payments.length,
      },
      secondaryCount: payments.length,
    };
  },
  mapPerson360: ({ user, payments }) => ({
    customSections: [
      {
        title: "Account Plan",
        fields: [
          { label: "Plan", value: user.plan, badgeTone: "info" },
          { label: "Orders", value: payments.length },
        ],
      },
    ],
    payments: payments.map((p) => ({
      id: String(p.id),
      provider: "stripe",
      amountMinor: p.amountMinor,
      currency: p.currency,
      status: p.status === "refunded" ? "refunded" : "paid",
      occurredAt: toTimestampMs(p.createdAt),
    })),
  }),
});

const ssrfGuards = createNodeSsrfGuards();

let mcpExecutor!: McpHttpExecutor;

export const datafestHandler: DataFestFetchHandler = createDataFestHandler({
  store,
  auth,
  userBridge,
  scriptAssets,
  passwordHasher: createPbkdf2PasswordHasher(),
  fxRates: new CachedHttpFxRateProvider({
    endpointBase: process.env.DATAFEST_FX_API_URL?.trim() || undefined,
    staticFallback: new StubFxRateProvider(),
  }),
  crawlerVerifier: createCrawlerIpVerifier(),
  webhookUrlVerifier: ssrfGuards.webhookUrlVerifier,
  webhookDispatcher: ssrfGuards.webhookDispatcher,
  safeFetch: ssrfGuards.safeFetch,
  mcpHandler: (req, meta) => mcpExecutor(req, meta),
  encryptionKeys: process.env.DATAFEST_ENCRYPTION_KEYS,
  cookielessSalt: process.env.DATAFEST_COOKIELESS_SALT?.trim() || undefined,
  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",
});

mcpExecutor = createMcpHttpExecutor({
  handler: datafestHandler,
  store,
  auth,
  userBridge,
  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL ?? "http://localhost:3000",
});
