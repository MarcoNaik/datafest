import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { accessSync, constants as fsConstants, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { bigint, integer, pgTable, serial, text } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { VisitorOwnershipConflictError } from "@datafest/core";
import {
  createDrizzleAnalyticsStore,
  createDrizzleAuthUserStore,
  createDrizzleUserBridge,
  defineDataFestPgSchema,
  ensureDataFestPgSchema,
} from "../index";
import { sha256Bytes, sha256Hex } from "../helpers";

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolvePostgresBinaries(): { initdb: string; pgCtl: string } | null {
  const dirs: string[] = [];
  const envDir = process.env.PG_BIN_DIR?.trim();
  if (envDir) dirs.push(envDir);

  const whichInitdb = Bun.which("initdb");
  const whichPgCtl = Bun.which("pg_ctl");
  const whichPostgres = Bun.which("postgres");
  if (
    whichInitdb &&
    whichPgCtl &&
    whichPostgres &&
    isExecutableFile(whichInitdb) &&
    isExecutableFile(whichPgCtl) &&
    isExecutableFile(whichPostgres)
  ) {
    return { initdb: whichInitdb, pgCtl: whichPgCtl };
  }

  if (existsSync("/usr/lib/postgresql")) {
    try {
      const versions = readdirSync("/usr/lib/postgresql").sort((a, b) =>
        b.localeCompare(a, undefined, { numeric: true }),
      );
      for (const ver of versions) {
        dirs.push(path.join("/usr/lib/postgresql", ver, "bin"));
      }
    } catch {
    }
  }
  dirs.push("/usr/bin", "/usr/local/bin");

  if (process.platform === "darwin") {
    const brewPrefixes = new Set<string>();
    const envPrefix = process.env.HOMEBREW_PREFIX?.trim();
    if (envPrefix) brewPrefixes.add(envPrefix);
    try {
      const res = Bun.spawnSync(["brew", "--prefix"], { stdout: "pipe", stderr: "pipe" });
      if (res.exitCode === 0) {
        const prefix = new TextDecoder().decode(res.stdout).trim();
        if (prefix) brewPrefixes.add(prefix);
      }
    } catch {
    }
    for (const prefix of brewPrefixes) {
      const optDir = path.join(prefix, "opt");
      if (existsSync(optDir)) {
        try {
          const pgDirs = readdirSync(optDir)
            .filter((name) => name.startsWith("postgresql"))
            .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
          for (const pgDirName of pgDirs) {
            dirs.push(path.join(optDir, pgDirName, "bin"));
          }
        } catch {
        }
      }
      dirs.push(path.join(prefix, "bin"));
    }
  }

  for (const dir of dirs) {
    const initdb = path.join(dir, "initdb");
    const pgCtl = path.join(dir, "pg_ctl");
    const postgres = path.join(dir, "postgres");
    if (isExecutableFile(initdb) && isExecutableFile(pgCtl) && isExecutableFile(postgres)) {
      return { initdb, pgCtl };
    }
  }
  return null;
}

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 55433;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function dropDatabaseIfExists(adminPool: Pool, dbName: string): Promise<void> {
  try {
    await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  } catch {
    await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  }
}

const TEST_DB_URL = process.env.TEST_DATABASE_URL?.trim();
const PG_BINS = TEST_DB_URL ? null : resolvePostgresBinaries();
const HAS_PG = Boolean(TEST_DB_URL || PG_BINS);

const hostUsersTable = pgTable("host_users", {
  id: text("id").primaryKey(),
  websiteId: text("website_id").notNull(),
  email: text("email").notNull(),
  name: text("name"),
  plan: text("plan").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});

const hostPaymentsTable = pgTable("host_payments", {
  id: text("id").primaryKey(),
  websiteId: text("website_id").notNull(),
  userId: text("user_id").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  currency: text("currency").notNull(),
  status: text("status").notNull(),
  occurredAt: bigint("occurred_at", { mode: "number" }).notNull(),
});

const hostActivityTable = pgTable("host_activity", {
  id: text("id").primaryKey(),
  websiteId: text("website_id").notNull(),
  userId: text("user_id").notNull(),
  action: text("action").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});

function shaDigest(label: string): Uint8Array {
  const bytes = new Uint8Array(32);
  const enc = new TextEncoder().encode(label);
  for (let i = 0; i < enc.length && i < 32; i++) {
    bytes[i] = enc[i];
  }
  return bytes;
}

const describePg = HAS_PG ? describe : describe.skip;

describePg("adapter-drizzle on live PostgreSQL", () => {
  let pgDir = "";
  let ephemeralDbName = "";
  let pool: Pool;
  const schema = defineDataFestPgSchema({ tablePrefix: "df_", includeAuthUsers: true });

  const cleanupPgDir = () => {
    if (!pgDir) return;
    const dirToClean = pgDir;
    pgDir = "";
    try {
      if (PG_BINS) {
        execFileSync(PG_BINS.pgCtl, ["-D", path.join(dirToClean, "data"), "-m", "immediate", "stop"], {
          stdio: "pipe",
        });
      }
    } catch {
    }
    rmSync(dirToClean, { recursive: true, force: true });
  };

  beforeAll(async () => {
    if (TEST_DB_URL) {
      ephemeralDbName = `datafest_test_drizzle_${process.pid}`;
      const adminPool = new Pool({ connectionString: TEST_DB_URL });
      try {
        await dropDatabaseIfExists(adminPool, ephemeralDbName);
        await adminPool.query(`CREATE DATABASE "${ephemeralDbName}"`);
      } finally {
        await adminPool.end();
      }
      const targetUrl = new URL(TEST_DB_URL);
      targetUrl.pathname = `/${ephemeralDbName}`;
      pool = new Pool({ connectionString: targetUrl.toString() });
      await ensureDataFestPgSchema(pool, { tablePrefix: "df_", includeAuthUsers: true });
    } else {
      if (!PG_BINS) return;
      const pgPort = await getFreePort();
      pgDir = mkdtempSync(path.join(tmpdir(), "datafest-pg-drizzle-"));
      const dataDir = path.join(pgDir, "data");
      const logFile = path.join(pgDir, "postgres.log");

      try {
        execFileSync(PG_BINS.initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8"], {
          stdio: "pipe",
        });
        execFileSync(
          PG_BINS.pgCtl,
          [
            "-D",
            dataDir,
            "-l",
            logFile,
            "-o",
            `-p ${pgPort} -k ${pgDir} -h 127.0.0.1`,
            "start",
          ],
          { stdio: "pipe" },
        );

        pool = new Pool({
          host: "127.0.0.1",
          port: pgPort,
          user: "postgres",
          database: "postgres",
        });

        await ensureDataFestPgSchema(pool, { tablePrefix: "df_", includeAuthUsers: true });
      } catch (err) {
        cleanupPgDir();
        throw err;
      }
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS "host_users" (
        "id" text PRIMARY KEY,
        "website_id" text NOT NULL,
        "email" text NOT NULL,
        "name" text,
        "plan" text NOT NULL,
        "created_at" bigint NOT NULL
      );
      CREATE TABLE IF NOT EXISTS "host_payments" (
        "id" text PRIMARY KEY,
        "website_id" text NOT NULL,
        "user_id" text NOT NULL,
        "amount_minor" integer NOT NULL,
        "currency" text NOT NULL,
        "status" text NOT NULL,
        "occurred_at" bigint NOT NULL
      );
      CREATE TABLE IF NOT EXISTS "host_activity" (
        "id" text PRIMARY KEY,
        "website_id" text NOT NULL,
        "user_id" text NOT NULL,
        "action" text NOT NULL,
        "created_at" bigint NOT NULL
      );
    `);
  });

  afterAll(async () => {
    try {
      await pool?.end();
    } finally {
      if (TEST_DB_URL && ephemeralDbName) {
        const adminPool = new Pool({ connectionString: TEST_DB_URL });
        try {
          await dropDatabaseIfExists(adminPool, ephemeralDbName);
        } finally {
          await adminPool.end();
        }
      } else {
        cleanupPgDir();
      }
    }
  });

  it("handles websites, members, tokens, OAuth sessions, rate limits, and authUsers", async () => {
    const db = drizzle(pool, { schema });
    const store = createDrizzleAnalyticsStore(db, { schema, tablePrefix: "df_" });
    const authUsers = createDrizzleAuthUserStore(db, { schema, tablePrefix: "df_" });

    expect(await store.ping()).toEqual({ ok: true, dialect: "drizzle" });

    const owner = await authUsers.upsertAuthUser({
      email: "Owner@Example.com",
      name: "Owner One",
      passwordHash: "scrypt$salt$hash",
    });
    expect(owner.email).toBe("owner@example.com");
    expect((await authUsers.getAuthUserByEmail("OWNER@example.com"))?.id).toBe(owner.id);
    expect((await authUsers.updateAuthUser(owner.id, { name: "Updated Owner" }))?.name).toBe(
      "Updated Owner",
    );

    const site = await store.createWebsite({
      ownerUserId: owner.id,
      domain: "Example.com",
      name: "Example",
    });
    expect(site.timezone).toBe("UTC");
    expect(site.currency).toBe("USD");
    expect((await store.getWebsiteByTrackingId(site.trackingId))?.websiteId).toBe(site.websiteId);
    expect((await store.getWebsiteByDomain("example.com"))?.websiteId).toBe(site.websiteId);

    const updatedSite = await store.updateWebsite(
      site.websiteId,
      { timezone: "America/New_York", currency: "EUR", publicShareSlug: "share-ex" },
      0,
    );
    expect(updatedSite.preferencesRevision).toBe(1);
    expect((await store.getWebsiteBySlug("share-ex"))?.websiteId).toBe(site.websiteId);
    await expect(store.updateWebsite(site.websiteId, { name: "Fail" }, 0)).rejects.toThrow();

    const rot1 = await store.rotateBotTrafficToken(site.websiteId, {
      previousDigest: null,
      expectedRevision: 0,
      digest: "bot-digest-1",
      displayToken: "dfst_b_***1",
      createdAt: 1000,
      createdByUserId: owner.id,
    });
    expect(rot1).toEqual({ status: "rotated", revision: 1 });
    const rotConflict = await store.rotateBotTrafficToken(site.websiteId, {
      previousDigest: null,
      expectedRevision: 0,
      digest: "bot-digest-2",
      displayToken: "dfst_b_***2",
      createdAt: 1001,
      createdByUserId: owner.id,
    });
    expect(rotConflict).toEqual({ status: "conflict" });

    const nullExpiryHash = "inv-hash-null-exp";
    await store.upsertWebsiteMember({
      websiteId: site.websiteId,
      email: "nullexp@example.com",
      role: "member",
      status: "pending",
      invitedByUserId: owner.id,
      invitationTokenHash: nullExpiryHash,
      invitationExpiresAt: null,
    });
    expect(
      await store.activateWebsiteInvitation({
        tokenHash: nullExpiryHash,
        userId: "u_null_exp",
        nowMs: 40_000,
      }),
    ).toBeNull();

    const zeroExpiryHash = "inv-hash-zero-exp";
    await store.upsertWebsiteMember({
      websiteId: site.websiteId,
      email: "zeroexp@example.com",
      role: "member",
      status: "pending",
      invitedByUserId: owner.id,
      invitationTokenHash: zeroExpiryHash,
      invitationExpiresAt: 0,
    });
    expect(
      await store.activateWebsiteInvitation({
        tokenHash: zeroExpiryHash,
        userId: "u_zero_exp",
        nowMs: 40_000,
      }),
    ).toBeNull();

    const invite = await store.upsertWebsiteMember({
      websiteId: site.websiteId,
      email: "Teammate@Example.com",
      role: "member",
      status: "pending",
      invitedByUserId: owner.id,
      invitationTokenHash: "inv-hash-1",
      invitationExpiresAt: 50_000,
    });
    expect(invite.status).toBe("pending");
    expect(await store.activateWebsiteInvitation({ tokenHash: "inv-hash-1", userId: "u2", nowMs: 60_000 })).toBeNull();
    const activated = await store.activateWebsiteInvitation({
      tokenHash: "inv-hash-1",
      userId: "u2",
      nowMs: 40_000,
    });
    expect(activated?.status).toBe("active");
    expect((await store.listWebsitesForUser("u2")).map((w) => w.role)).toEqual(["member"]);

    const tok = await store.createApiToken({
      ownerUserId: owner.id,
      createdByUserId: owner.id,
      oauthConsentId: "consent-1",
      scope: "website",
      websiteId: site.websiteId,
      websiteIds: [site.websiteId],
      permissions: ["api-keys:read", "analytics:read"],
      name: "Site Key",
      keyPrefix: "dfst_k_",
      displayKey: "dfst_k_***",
      digest: "tok-digest-1",
    });
    expect(JSON.parse(tok.permissionsJson)).toEqual(["api-keys:read", "analytics:read"]);

    const rl1 = await store.consumeTokenRateLimit(tok.id, 1, 120_000);
    const rl2 = await store.consumeTokenRateLimit(tok.id, 1, 120_500);
    expect(rl1.allowed).toBe(true);
    expect(rl2.allowed).toBe(false);

    const b1 = await store.consumeRateLimitBucket("ip:1.2.3.4", 2, 60_000, 10_000);
    const b2 = await store.consumeRateLimitBucket("ip:1.2.3.4", 2, 60_000, 11_000);
    const b3 = await store.consumeRateLimitBucket("ip:1.2.3.4", 2, 60_000, 12_000);
    expect(b1.allowed).toBe(true);
    expect(b2.allowed).toBe(true);
    expect(b3.allowed).toBe(false);

    await store.saveAuthSession({
      userId: owner.id,
      kind: "oauth_code",
      tokenHash: "code-hash-1",
      clientId: "client-1",
      consentId: "consent-1",
      expiresAt: 100_000,
    });
    const code1 = await store.consumeOAuthCode("code-hash-1", 50_000);
    const code2 = await store.consumeOAuthCode("code-hash-1", 51_000);
    expect(code1.status).toBe("ok");
    expect(code2.status).toBe("consumed_reuse");

    await store.saveAuthSession({
      userId: owner.id,
      kind: "oauth_refresh",
      tokenHash: "ref-1",
      clientId: "client-1",
      consentId: "consent-1",
      tokenFamilyId: "fam-1",
      expiresAt: 200_000,
    });
    const rotOk = await store.rotateOAuthRefreshToken({
      refreshTokenHash: "ref-1",
      newAccessTokenHash: "acc-2",
      newRefreshTokenHash: "ref-2",
      accessExpiresAt: 150_000,
      refreshExpiresAt: 250_000,
      nowMs: 60_000,
    });
    expect(rotOk.status).toBe("ok");
    const rotReuse = await store.rotateOAuthRefreshToken({
      refreshTokenHash: "ref-1",
      newAccessTokenHash: "acc-3",
      newRefreshTokenHash: "ref-3",
      accessExpiresAt: 150_000,
      refreshExpiresAt: 250_000,
      nowMs: 61_000,
    });
    expect(rotReuse.status).toBe("reused_revoked");
    expect((await store.findApiTokenByDigest("tok-digest-1"))?.active).toBe(false);

    const idem1 = await store.recordOAuthWriteIdempotency({
      userId: owner.id,
      clientId: "client-1",
      consentId: "consent-1",
      idempotencyKey: "idem-1",
      argsHash: "args-a",
      cachedResultJson: '{"ok":true}',
      expiresAt: 999_999,
      nowMs: 1000,
    });
    const idem2 = await store.recordOAuthWriteIdempotency({
      userId: owner.id,
      clientId: "client-1",
      consentId: "consent-1",
      idempotencyKey: "idem-1",
      argsHash: "args-a",
      cachedResultJson: '{"ok":true}',
      expiresAt: 999_999,
      nowMs: 1001,
    });
    const idem3 = await store.recordOAuthWriteIdempotency({
      userId: owner.id,
      clientId: "client-1",
      consentId: "consent-1",
      idempotencyKey: "idem-1",
      argsHash: "args-b",
      cachedResultJson: '{"ok":false}',
      expiresAt: 999_999,
      nowMs: 1002,
    });
    expect(idem1.status).toBe("recorded");
    expect(idem2.status).toBe("replay");
    expect(idem3.status).toBe("conflict");
  });

  it("enforces atomic ingest, asOf monotonic snapshot isolation, cohorts, FX, rollups, and import cleanup", async () => {
    const db = drizzle(pool, { schema });
    const store = createDrizzleAnalyticsStore(db, { schema, tablePrefix: "df_" });

    const site = await store.createWebsite({
      ownerUserId: "owner-analytics",
      domain: "analytics.example.com",
      timezone: "UTC",
      currency: "USD",
    });

    const day1Start = Date.UTC(2026, 5, 10, 0, 0, 0);
    const day2Start = Date.UTC(2026, 5, 11, 0, 0, 0);
    const day3Start = Date.UTC(2026, 5, 12, 0, 0, 0);

    await store.updateWebsite(site.websiteId, { rollupCompactedBeforeAt: day2Start });

    const t1 = day1Start + 10_000;
    const t2 = day1Start + 20_000;
    const t3 = day2Start + 30_000;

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
          hostname: "analytics.example.com",
          path: "/pricing",
          referrer: "https://google.com/search",
          attributionJson: JSON.stringify({ utm_source: "google", utm_medium: "cpc" }),
          dimensionsJson: JSON.stringify({ country: "US", browser: "Chrome", device: "desktop", os: "Mac OS" }),
          source: "browser",
        },
        {
          eventKey: "ev-pv-1",
          kind: "pageview",
          occurredAt: t1,
          receivedAt: t1,
          visitorId: "vis-1",
          sessionId: "sess-1",
          hostname: "analytics.example.com",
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
          hostname: "analytics.example.com",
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
          hostname: "analytics.example.com",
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
          hostname: "analytics.example.com",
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
      attribution: {
        channel: "Direct",
      },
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
        hostname: "analytics.example.com",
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
          hostname: "analytics.example.com",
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
    await expect(
      store.linkVisitorToExternalUser({
        websiteId: site.websiteId,
        visitorId: "vis-1",
        externalUserId: "acct-2",
        profileId: "prof-2",
        nowMs: t3 + 2000,
      }),
    ).rejects.toThrow(VisitorOwnershipConflictError);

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

    const reportAsOfT1 = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      currency: "USD",
      asOf: t1 + 6000,
    });
    expect(reportAsOfT1.summary.visitors).toBe(1);
    expect(reportAsOfT1.summary.payments).toBe(0);
    expect(reportAsOfT1.summary.sessions).toBe(1);
    expect(reportAsOfT1.summary.bounces).toBe(0);
    expect(reportAsOfT1.summary.pageviews).toBe(1);

    const reportAsOfT2Unmapped = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      currency: "USD",
      asOf: t2,
    });
    expect(reportAsOfT2Unmapped.summary.payments).toBe(1);
    expect(reportAsOfT2Unmapped.unmappedCurrencyDays).toEqual([
      { currency: "EUR", dateKey: "2026-06-10" },
    ]);

    const reportAsOfT2Mapped = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      currency: "USD",
      asOf: t2,
      fxRatesByCurrencyDay: { "EUR:2026-06-10": 1_100_000 },
    });
    expect(reportAsOfT2Mapped.summary.grossMinor).toBe(5500);
    expect(reportAsOfT2Mapped.unmappedCurrencyDays).toBeUndefined();

    const sameRowMismatch = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      currency: "USD",
      asOf: t2,
      filters: [
        { key: "goal", operator: "is", value: "signup" },
        { key: "metadata.plan", operator: "is", value: "pro" },
      ],
    });
    expect(sameRowMismatch.summary.visitors).toBe(0);

    const sameRowMatch = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      currency: "USD",
      asOf: t2,
      filters: [
        { key: "goal", operator: "is", value: "upgrade" },
        { key: "metadata.plan", operator: "is", value: "pro" },
      ],
    });
    expect(sameRowMatch.summary.visitors).toBe(1);

    const visitorsAtT1 = await store.queryVisitors({
      websiteId: site.websiteId,
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      currency: "USD",
      limit: 10,
      offset: 0,
      asOf: t1 + 6000,
    });
    expect(visitorsAtT1.rows.length).toBe(1);
    expect(visitorsAtT1.rows[0].visitCount).toBe(1);
    expect(visitorsAtT1.rows[0].externalUserId).toBeNull();
    expect(visitorsAtT1.rows[0].goalsCount).toBe(2);

    const visitorsAtT3AfterIdentify = await store.queryVisitors({
      websiteId: site.websiteId,
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      currency: "USD",
      limit: 10,
      offset: 0,
      asOf: t3 + 2000,
    });
    expect(visitorsAtT3AfterIdentify.rows[0].externalUserId).toBe("acct-1");
    expect(visitorsAtT3AfterIdentify.rows[0].visitCount).toBe(2);
    expect(visitorsAtT3AfterIdentify.unmappedCurrencyDays).toEqual([
      { currency: "EUR", dateKey: "2026-06-10" },
    ]);

    const timelineAtT1 = await store.queryVisitorTimelines(site.websiteId, ["vis-1"], {
      asOf: t1 + 6000,
    });
    expect(timelineAtT1["vis-1"].events.map((e) => e.eventKey)).toEqual([
      "ev-pv-1",
      "ev-goal-1",
      "ev-goal-2",
    ]);

    const activity = await store.queryVisitorActivity(site.websiteId, {
      visitorId: "vis-1",
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      asOf: t3 + 2000,
    });
    expect(activity.days.length).toBe(2);

    const funnel = await store.queryFunnel({
      websiteId: site.websiteId,
      steps: [
        { name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
        { name: "Upgrade", kind: "goal", value: "upgrade", goalCompletionType: "completed" },
        { name: "Paid", kind: "goal", value: "@payment", goalCompletionType: "completed" },
      ],
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      currency: "USD",
      fxRatesByCurrencyDay: { "EUR:2026-06-10": 1_100_000 },
    });
    expect(funnel.steps.map((s) => s.visitors)).toEqual([1, 1, 1]);
    expect(funnel.steps[2].revenueMinor).toBe(5500);

    const goalProps = await store.queryGoalProperties({
      websiteId: site.websiteId,
      eventName: "upgrade",
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      limit: 10,
      offset: 0,
    });
    expect(goalProps.rows).toEqual([{ key: "plan", completions: 1, visitors: 1 }]);

    const bots = await store.queryBotTraffic({
      websiteId: site.websiteId,
      startAt: day1Start,
      endAtExclusive: day3Start,
      timezone: "UTC",
      interval: "day",
      pages: true,
      pageSearch: "/docs/*",
    });
    expect(bots.summary.requestCount).toBe(1);
    expect(bots.summary.trainingRequests).toBe(1);
    expect(bots.summary.ipVerifiedRequests).toBe(1);
    expect(bots.pages[0]?.path).toBe("/docs/api");

    const impRun = await store.createImportRun({
      websiteId: site.websiteId,
      source: "json",
      startAt: Date.UTC(2026, 4, 1),
      endAtExclusive: Date.UTC(2026, 4, 2),
      timezone: "UTC",
      manifestJson: "{}",
      cursorJson: "{}",
      checksumSha256: "abc",
      statsJson: "{}",
    });
    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "imp-ev-1",
          kind: "pageview",
          occurredAt: Date.UTC(2026, 4, 1, 12),
          receivedAt: Date.UTC(2026, 4, 1, 12),
          visitorId: "imp-vis-only",
          sessionId: "imp-sess-1",
          hostname: "analytics.example.com",
          path: "/old",
          source: "import",
          importRunId: impRun.id,
        },
      ],
    });
    await store.upsertDailyRollups(site.websiteId, [
      {
        kind: "archive_period",
        dateKey: "2026-05-01",
        startAt: Date.UTC(2026, 4, 1),
        endAtExclusive: Date.UTC(2026, 4, 2),
        timezone: "UTC",
        siteCurrency: "USD",
        archiveCurrency: "USD",
        archiveMetricsJson: JSON.stringify({ visitors: 5, pageviews: 10 }),
        dimensionKey: "summary",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({
          visitors: 5,
          newVisitors: 5,
          returningVisitors: 0,
          sessions: 5,
          pageviews: 10,
          bounces: 2,
          durationMsSum: 0,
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
        importRunId: impRun.id,
        updatedAt: Date.now(),
      },
      {
        kind: "audience_hashes",
        dateKey: "2026-05-01",
        startAt: Date.UTC(2026, 4, 1),
        endAtExclusive: Date.UTC(2026, 4, 2),
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "all",
        dimensionValue: "",
        shardIndex: 1,
        chunkIndex: 1,
        metricsJson: "{}",
        blobBytes: shaDigest("imp-hash-1"),
        importRunId: impRun.id,
        updatedAt: Date.now(),
      },
      {
        kind: "site_day",
        dateKey: "2026-05-02",
        startAt: Date.UTC(2026, 4, 2),
        endAtExclusive: Date.UTC(2026, 4, 3),
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "summary",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: "{}",
        importRunId: null,
        updatedAt: Date.now(),
      },
    ]);

    const inv = await store.invalidateSiteRollups(site.websiteId, {
      kinds: ["site_day", "archive_period"],
      nativeOnly: true,
    });
    expect(inv.invalidatedCount).toBe(1);

    const page1 = await store.scanDailyRollupsPage(
      site.websiteId,
      { kinds: ["archive_period", "audience_hashes"] },
      null,
      1,
    );
    expect(page1.rows.length).toBe(1);
    expect(page1.isDone).toBe(false);
    const page2 = await store.scanDailyRollupsPage(
      site.websiteId,
      { kinds: ["archive_period", "audience_hashes"] },
      page1.nextCursor,
      5,
    );
    expect(page2.rows.length).toBe(1);
    expect(page2.isDone).toBe(true);
    expect(page2.rows[0].chunkIndex).toBe(1);

    const delImport = await store.deleteImportRunData(site.websiteId, impRun.id);
    expect(delImport).toEqual({
      deletedEvents: 1,
      deletedSessions: 1,
      deletedVisitors: 1,
      deletedRollups: 2,
    });
    expect(await store.getVisitor(site.websiteId, "imp-vis-only")).toBeNull();
    expect(await store.getVisitor(site.websiteId, "vis-1")).not.toBeNull();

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
    expect(alert.definitionRevision).toBe(1);
    const d1 = await store.recordDeliveryIdempotent({
      websiteId: site.websiteId,
      dedupKey: "alert:alert-1:ev-1",
      kind: "alert",
      alertId: "alert-1",
      alertName: "Sale",
      recipient: "ops@example.com",
      subject: "Sale",
      body: "New sale",
      status: "pending",
      triggeredAt: 1000,
    });
    const d1Dup = await store.recordDeliveryIdempotent({
      websiteId: site.websiteId,
      dedupKey: "alert:alert-1:ev-1",
      kind: "alert",
      alertId: "alert-1",
      alertName: "Sale",
      recipient: "ops@example.com",
      subject: "Sale",
      body: "New sale",
      status: "pending",
      triggeredAt: 1000,
    });
    expect(d1.inserted).toBe(true);
    expect(d1Dup.inserted).toBe(false);
    await store.updateDeliveryStatus(d1.delivery.id, "sent", { providerMessageId: "msg-1" });
    await store.deleteAlert(site.websiteId, "alert-1");
    expect(await store.listAlerts(site.websiteId)).toEqual([]);

    const hist = await store.listDeliveries({
      websiteId: site.websiteId,
      alertId: "alert-1",
      limit: 1,
    });
    expect(hist.counts).toEqual({ sent: 1, failed: 0, total: 1 });
    expect(hist.rows.length).toBe(1);
  });

  it("enforces DrizzleUserBridge tenant scoping, visitor membership verification, viewer email redaction, and lastSeen sorting", async () => {
    const db = drizzle(pool, { schema });
    const store = createDrizzleAnalyticsStore(db, { schema, tablePrefix: "df_" });

    expect(() =>
      createDrizzleUserBridge({
        db,
        usersTable: hostUsersTable,
        mapAccount: ({ user }) => ({
          accountId: String(user.id),
          email: String(user.email),
          displayName: user.name ? String(user.name) : null,
          registeredAt: Number(user.createdAt),
          segment: "free",
          statusLabel: "Free",
          statusTone: "muted",
          paidMinor: 0,
          currency: "USD",
          paymentCount: 0,
          visitorIds: [],
          customFields: {},
        }),
        mapPerson360: () => ({ customSections: [], payments: [] }),
      }),
    ).toThrow();

    const siteA = await store.createWebsite({ ownerUserId: "u1", domain: "bridge-a.example.com" });
    const siteB = await store.createWebsite({ ownerUserId: "u1", domain: "bridge-b.example.com" });

    await db.insert(hostUsersTable).values([
      {
        id: "user-a1",
        websiteId: siteA.websiteId,
        email: "alice@example.com",
        name: "Alice",
        plan: "pro",
        createdAt: 1000,
      },
      {
        id: "user-a2",
        websiteId: siteA.websiteId,
        email: "bob@example.com",
        name: "Bob",
        plan: "free",
        createdAt: 2000,
      },
    ]);
    await db.insert(hostPaymentsTable).values({
      id: "pay-a1",
      websiteId: siteA.websiteId,
      userId: "user-a1",
      amountMinor: 4900,
      currency: "USD",
      status: "paid",
      occurredAt: 3000,
    });
    await db.insert(hostActivityTable).values({
      id: "act-a1",
      websiteId: siteA.websiteId,
      userId: "user-a1",
      action: "exported_report",
      createdAt: 4000,
    });

    await store.ingestBatch({
      websiteId: siteA.websiteId,
      events: [
        {
          eventKey: "ba-1",
          kind: "pageview",
          occurredAt: 2500,
          receivedAt: 2500,
          visitorId: "v-a1",
          sessionId: "s-a1",
          path: "/home",
          dimensionsJson: JSON.stringify({ browser: "Chrome" }),
          source: "browser",
        },
        {
          eventKey: "ba-2",
          kind: "pageview",
          occurredAt: 9000,
          receivedAt: 9000,
          visitorId: "v-a2",
          sessionId: "s-a2",
          path: "/home",
          dimensionsJson: JSON.stringify({ browser: "Safari" }),
          source: "browser",
        },
      ],
    });
    await store.ingestBatch({
      websiteId: siteB.websiteId,
      events: [
        {
          eventKey: "bb-1",
          kind: "pageview",
          occurredAt: 5000,
          receivedAt: 5000,
          visitorId: "v-b1",
          sessionId: "s-b1",
          path: "/home",
          source: "browser",
        },
      ],
    });

    await store.linkVisitorToExternalUser({
      websiteId: siteA.websiteId,
      visitorId: "v-a1",
      externalUserId: "user-a1",
      profileId: "p-a1",
      nowMs: 2600,
    });
    await store.linkVisitorToExternalUser({
      websiteId: siteA.websiteId,
      visitorId: "v-a2",
      externalUserId: "user-a2",
      profileId: "p-a2",
      nowMs: 9100,
    });
    await store.linkVisitorToExternalUser({
      websiteId: siteB.websiteId,
      visitorId: "v-b1",
      externalUserId: "user-a1",
      profileId: "p-b1",
      nowMs: 5100,
    });

    const bridge = createDrizzleUserBridge({
      db,
      allowedWebsiteIds: [siteA.websiteId],
      usersTable: hostUsersTable,
      paymentsTable: hostPaymentsTable,
      activityTable: hostActivityTable,
      mapAccount: ({ user, payments, activity }) => {
        const paidMinor = payments.reduce((sum, p) => sum + Number(p.amountMinor), 0);
        return {
          accountId: String(user.id),
          email: String(user.email),
          displayName: user.name ? String(user.name) : null,
          registeredAt: Number(user.createdAt),
          segment: paidMinor > 0 ? "paid" : activity.length > 0 ? "active" : "free",
          statusLabel: paidMinor > 0 ? "Pro" : "Free",
          statusTone: paidMinor > 0 ? "success" : "muted",
          paidMinor,
          currency: "USD",
          paymentCount: payments.length,
          visitorIds: [],
          customFields: { plan: String(user.plan) },
          secondaryCount: activity.length,
        };
      },
      mapPerson360: ({ payments }) => ({
        customSections: [{ title: "Billing", fields: [{ label: "Tier", value: "Pro" }] }],
        payments: payments.map((p) => ({
          id: String(p.id),
          provider: "stripe",
          amountMinor: Number(p.amountMinor),
          currency: String(p.currency),
          status: "paid",
          occurredAt: Number(p.occurredAt),
        })),
      }),
      mapActivity: ({ activity }) => [
        {
          id: "activity",
          label: "Activity",
          rows: activity.map((a) => ({
            id: String(a.id),
            timestamp: Number(a.createdAt),
            title: String(a.action),
          })),
        },
      ],
    });

    const ctxA = { websiteId: siteA.websiteId, timezone: "UTC", currency: "USD", store };
    const ctxB = { websiteId: siteB.websiteId, timezone: "UTC", currency: "USD", store };

    expect(
      await bridge.listAccounts(ctxB, {
        websiteId: siteB.websiteId,
        limit: 10,
        offset: 0,
      }),
    ).toEqual({ rows: [], total: 0, hasMore: false });

    const sorted = await bridge.listAccounts(ctxA, {
      websiteId: siteA.websiteId,
      sortBy: "lastSeen",
      sortDir: "desc",
      limit: 10,
      offset: 0,
    });
    expect(sorted.rows.map((r) => r.accountId)).toEqual(["user-a2", "user-a1"]);

    const pByAccount = await bridge.getPerson360(ctxA, {
      websiteId: siteA.websiteId,
      accountId: "user-a1",
    });
    const pByEmail = await bridge.getPerson360(ctxA, {
      websiteId: siteA.websiteId,
      email: "ALICE@example.com",
    });
    const pByVisitor = await bridge.getPerson360(ctxA, {
      websiteId: siteA.websiteId,
      visitorId: "v-a1",
    });
    expect(pByAccount?.account.accountId).toBe("user-a1");
    expect(pByEmail?.account.accountId).toBe("user-a1");
    expect(pByVisitor?.account.accountId).toBe("user-a1");
    expect(pByVisitor?.browsers).toEqual(["Chrome"]);
    expect(pByVisitor?.timelineEvents.length).toBeGreaterThanOrEqual(2);
    expect(pByVisitor?.activityTabs[0]?.rows[0]?.title).toBe("exported_report");

    const lookupMember = await bridge.lookupByVisitorIds(ctxA, {
      websiteId: siteA.websiteId,
      visitorIds: ["v-a1", "v-b1"],
    });
    expect(Object.keys(lookupMember)).toEqual(["v-a1"]);
    expect(lookupMember["v-a1"].email).toBe("alice@example.com");

    const lookupViewer = await bridge.lookupByVisitorIds(
      { ...ctxA, operatorRole: "viewer" } as typeof ctxA,
      {
        websiteId: siteA.websiteId,
        visitorIds: ["v-a1"],
      },
    );
    expect(lookupViewer["v-a1"].email).toBeUndefined();
  });

  it("verifies countAuthUsers, goalSeries, firstObservedAt, monotonic eligibilityReceivedAt, malformed statusCode guard, search position, and FX/renewal breakdown merge", async () => {
    const db = drizzle(pool, { schema });
    const store = createDrizzleAnalyticsStore(db, { schema, tablePrefix: "df_" });
    const authUsers = createDrizzleAuthUserStore(db, { schema, tablePrefix: "df_" });

    expect(await authUsers.countAuthUsers()).toBeGreaterThanOrEqual(1);
    const blockedErr = await authUsers
      .createInitialAuthUser({
        email: "second-owner@example.com",
        passwordHash: "hash-2",
      })
      .catch((e) => e);
    expect(blockedErr).toBeInstanceOf(Error);
    expect((blockedErr as { status?: number }).status).toBe(403);
    expect((blockedErr as { code?: string }).code).toBe("initial_owner_already_exists");

    const site = await store.createWebsite({
      ownerUserId: "u-inv",
      domain: "drizzle-invariants.example.com",
      timezone: "UTC",
      currency: "USD",
    });

    const d1 = Date.UTC(2026, 9, 1, 0, 0, 0);
    const d2 = Date.UTC(2026, 9, 2, 0, 0, 0);
    const d3 = Date.UTC(2026, 9, 3, 0, 0, 0);
    const d4 = Date.UTC(2026, 9, 4, 0, 0, 0);

    const tInit = d1 + 10_000;
    const tElig = d1 + 20_000;
    const tRepair = d1 + 30_000;

    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "dz_pv_1",
          kind: "pageview",
          occurredAt: d1 + 1_000,
          receivedAt: d1 + 1_000,
          visitorId: "vis-dz-1",
          sessionId: "sess-dz-1",
          visitOrdinal: 1,
          path: "/pricing",
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "dz_goal_1",
          kind: "goal",
          name: "signup",
          occurredAt: d1 + 2_000,
          receivedAt: d1 + 2_000,
          visitorId: "vis-dz-1",
          sessionId: "sess-dz-1",
          path: "/pricing",
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "dz_pv_d3",
          kind: "pageview",
          occurredAt: d3 + 1_000,
          receivedAt: d3 + 1_000,
          visitorId: "vis-dz-1",
          sessionId: "sess-dz-3",
          visitOrdinal: 2,
          path: "/pricing",
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "dz_bot_bad_status",
          kind: "crawler",
          occurredAt: d1 + 3_000,
          receivedAt: d1 + 3_000,
          path: "/docs/bad",
          metadataJson: JSON.stringify({
            crawlerId: "gptbot",
            category: "training",
            verification: "ip_verified",
            statusCode: "not-a-number",
          }),
          source: "browser",
        },
      ],
    });

    const bots = await store.queryBotTraffic({
      websiteId: site.websiteId,
      startAt: d1,
      endAtExclusive: d4,
      timezone: "UTC",
      interval: "day",
      pages: true,
    });
    expect(bots.summary.requestCount).toBe(1);
    expect(bots.pages[0]?.statusCodes[0]?.statusCode).toBe(200);

    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "dz_cap_1",
      paymentProvider: "stripe",
      paymentId: "pi_dz_1",
      kind: "capture",
      occurredAt: d1 + 5_000,
      receivedAt: tInit,
      amountMinor: 4_000,
      currency: "USD",
      siteAmountMinor: 4_000,
      siteCurrency: "USD",
      fxRateMicros: 1_000_000,
      fxAt: d1 + 5_000,
      isRenewal: false,
      isFreeTrial: false,
      conversionEligible: false,
      attribution: { visitorId: "vis-dz-1", sessionId: "sess-dz-1" },
    });
    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "dz_cap_1",
      paymentProvider: "stripe",
      paymentId: "pi_dz_1",
      kind: "capture",
      occurredAt: d1 + 5_000,
      receivedAt: tElig,
      amountMinor: 4_000,
      currency: "USD",
      siteAmountMinor: 4_000,
      siteCurrency: "USD",
      fxRateMicros: 1_000_000,
      fxAt: d1 + 5_000,
      isRenewal: false,
      isFreeTrial: false,
      conversionEligible: true,
      attribution: { visitorId: "vis-dz-1", sessionId: "sess-dz-1" },
    });
    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "dz_cap_1",
      paymentProvider: "stripe",
      paymentId: "pi_dz_1",
      kind: "capture",
      occurredAt: d1 + 5_000,
      receivedAt: tRepair,
      externalUserId: "ext-dz-1",
      amountMinor: 4_000,
      currency: "USD",
      siteAmountMinor: 4_000,
      siteCurrency: "USD",
      fxRateMicros: 1_000_000,
      fxAt: d1 + 5_000,
      isRenewal: false,
      isFreeTrial: false,
      conversionEligible: true,
      attribution: {
        visitorId: "vis-dz-1",
        sessionId: "sess-dz-1",
        dimensionsJson: JSON.stringify({ country: "US" }),
        entryContext: "complete",
      },
    });
    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "dz_ren_d3",
      paymentProvider: "stripe",
      paymentId: "pi_dz_ren",
      kind: "capture",
      occurredAt: d3 + 5_000,
      receivedAt: d3 + 5_000,
      amountMinor: 2_500,
      currency: "USD",
      siteAmountMinor: 2_500,
      siteCurrency: "USD",
      fxRateMicros: 1_000_000,
      fxAt: d3 + 5_000,
      isRenewal: true,
      isFreeTrial: false,
      conversionEligible: true,
      attribution: {
        visitorId: "vis-dz-1",
        sessionId: "sess-dz-3",
        dimensionsJson: JSON.stringify({ country: "US" }),
      },
    });

    const funnelBefore = await store.queryFunnel({
      websiteId: site.websiteId,
      steps: [
        { name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
        { name: "Paid", kind: "goal", value: "@payment", goalCompletionType: "completed" },
      ],
      startAt: d1,
      endAtExclusive: d4,
      timezone: "UTC",
      currency: "USD",
      asOf: tElig - 1,
    });
    expect(funnelBefore.steps[1]?.revenueMinor).toBe(0);

    const funnelAfter = await store.queryFunnel({
      websiteId: site.websiteId,
      steps: [
        { name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
        { name: "Paid", kind: "goal", value: "@payment", goalCompletionType: "completed" },
      ],
      startAt: d1,
      endAtExclusive: d4,
      timezone: "UTC",
      currency: "USD",
      asOf: tElig,
    });
    expect(funnelAfter.steps[1]?.visitors).toBe(1);
    expect(funnelAfter.steps[1]?.revenueMinor).toBe(4_000);

    await store.updateWebsite(site.websiteId, { rollupCompactedBeforeAt: d3 });
    await store.upsertDailyRollups(site.websiteId, [
      {
        kind: "site_day",
        dateKey: "2026-10-02",
        startAt: d2,
        endAtExclusive: d3,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "all",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({ visitors: 0, pageviews: 0 }),
        importRunId: null,
        updatedAt: d3,
      },
      {
        kind: "archive_period",
        dateKey: "2026-10-02",
        startAt: d2,
        endAtExclusive: d3,
        timezone: "UTC",
        siteCurrency: "EUR",
        archiveCurrency: "EUR",
        archiveMetricsJson: JSON.stringify({
          visitors: 3,
          customers: 1,
          sessions: 3,
          pageviews: 6,
          payments: 1,
          grossMinor: 1_000,
          refundsMinor: 0,
          renewalPayments: 0,
          renewalMinor: 0,
          renewalRefundsMinor: 0,
        }),
        dimensionKey: "all",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({
          visitors: 3,
          customers: 1,
          sessions: 3,
          pageviews: 6,
          payments: 1,
          grossMinor: 1_000,
          refundsMinor: 0,
        }),
        importRunId: "imp_dz_fx",
        updatedAt: d3,
      },
      {
        kind: "archive_breakdown",
        dateKey: "2026-10-02",
        startAt: d2,
        endAtExclusive: d3,
        timezone: "UTC",
        siteCurrency: "EUR",
        archiveCurrency: "EUR",
        archiveMetricsJson: JSON.stringify({
          visitors: 3,
          customers: 1,
          sessions: 3,
          pageviews: 6,
          payments: 1,
          grossMinor: 1_000,
          refundsMinor: 0,
        }),
        dimensionKey: "country",
        dimensionValue: "FR",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({
          visitors: 3,
          customers: 1,
          sessions: 3,
          pageviews: 6,
          payments: 1,
          grossMinor: 1_000,
          refundsMinor: 0,
        }),
        importRunId: "imp_dz_fx",
        updatedAt: d3,
      },
      {
        kind: "search_day",
        dateKey: "2026-10-02",
        startAt: d2,
        endAtExclusive: d3,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "/pricing",
        dimensionValue: "analytics tool",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({ clicks: 12, impressions: 100, position: 3.4 }),
        importRunId: null,
        updatedAt: d3,
      },
    ]);

    const searchRes = await store.getSearchConsoleRollups(site.websiteId, {
      startAt: d2,
      endAtExclusive: d3,
      timezone: "UTC",
      searchPath: "/pricing",
    });
    expect(searchRes.rows[0]?.position).toBe(3.4);

    const unmappedReport = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d1,
      endAtExclusive: d4,
      timezone: "UTC",
      currency: "USD",
      interval: "day",
      fields: ["page", "country"],
      includeRenewalRevenue: false,
      revenueMetric: "gross",
    });
    expect(unmappedReport.unmappedCurrencyDays).toEqual([
      { currency: "EUR", dateKey: "2026-10-02" },
    ]);
    expect(unmappedReport.firstObservedAt).toBe(d1 + 1_000);
    expect(unmappedReport.goalSeries?.signup?.map((s) => s.completions)).toEqual([1, 0, 0]);
    expect(unmappedReport.goalSeries?.["@payment"]?.map((s) => s.completions)).toEqual([1, 0, 1]);

    const pricingBd = unmappedReport.breakdowns.page?.find((p) => p.value === "/pricing");
    expect(pricingBd?.visitors).toBe(1);
    expect(pricingBd?.pageviews).toBe(2);

    const usBd = unmappedReport.breakdowns.country?.find((c) => c.value === "US");
    expect(usBd?.visitors).toBe(1);
    expect(usBd?.customers).toBe(1);
    expect(usBd?.revenueMinor).toBe(4_000);

    const frBd = unmappedReport.breakdowns.country?.find((c) => c.value === "FR");
    expect(frBd?.events).toBe(6);

    const mappedReport = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d1,
      endAtExclusive: d4,
      timezone: "UTC",
      currency: "USD",
      interval: "day",
      fields: ["country"],
      fxRatesByCurrencyDay: { "EUR:2026-10-02": 1_200_000 },
    });
    expect(mappedReport.unmappedCurrencyDays).toBeUndefined();
    expect(mappedReport.breakdowns.country?.find((c) => c.value === "FR")?.revenueMinor).toBe(1_200);
  });

  it("verifies site_day breakdown retention, archive events, browser_backfill, refund null safety, multi-goal numeric filters, OAuth reuse cascade, watermark reset, cross-window sessions, CTR ratio, visitor revenueMetric, and DrizzleUserBridge cohort math", async () => {
    const db = drizzle(pool, { schema });
    const store = createDrizzleAnalyticsStore(db, { schema, tablePrefix: "df_" });

    const site = await store.createWebsite({
      ownerUserId: "u_dz_all_inv",
      domain: "drizzle-full-invariants.example.com",
      timezone: "UTC",
      currency: "USD",
    });

    const d0 = Date.UTC(2026, 10, 9, 0, 0, 0);
    const d1 = Date.UTC(2026, 10, 10, 0, 0, 0);
    const d2 = Date.UTC(2026, 10, 11, 0, 0, 0);
    const d3 = Date.UTC(2026, 10, 12, 0, 0, 0);
    const d5 = Date.UTC(2026, 10, 14, 0, 0, 0);

    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "dz_bf_lim",
          kind: "goal",
          name: "checkout_started",
          occurredAt: d1 + 1_000,
          receivedAt: d1 + 1_000,
          visitorId: "dz_v_bf",
          sessionId: "dz_sess_bf",
          requestedSessionId: "dz_sess_bf",
          entryContext: "limited",
          source: "server",
        },
      ],
    });
    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "dz_bf_pv",
          kind: "pageview",
          occurredAt: d1 + 2_000,
          receivedAt: d1 + 5_000,
          visitorId: "dz_v_bf",
          sessionId: "dz_sess_bf",
          entryContext: "complete",
          hostname: "app.drizzle.test",
          path: "/app",
          referrer: "https://google.com",
          channel: "Organic search",
          dimensionsJson: JSON.stringify({ country: "DE" }),
          source: "browser",
        },
      ],
    });
    const bfTimeline = await store.queryVisitorTimelines(site.websiteId, ["dz_v_bf"]);
    const bfEvent = bfTimeline.dz_v_bf?.events.find((e) => e.eventKey === "dz_bf_lim");
    expect(bfEvent?.channel).toBe("Organic search");
    const [bfDbRow] = await db
      .select({ entryContext: schema.events.entryContext })
      .from(schema.events)
      .where(and(eq(schema.events.websiteId, site.websiteId), eq(schema.events.eventKey, "dz_bf_lim")))
      .limit(1);
    expect(bfDbRow?.entryContext).toBe("complete");

    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "dz_mg_1",
          kind: "goal",
          name: "step_a",
          occurredAt: d2 + 1_000,
          receivedAt: d2 + 1_000,
          visitorId: "dz_v_multi",
          sessionId: "dz_s_multi",
          metadataJson: JSON.stringify({ score: "10" }),
          source: "browser",
        },
        {
          eventKey: "dz_mg_2",
          kind: "goal",
          name: "step_b",
          occurredAt: d2 + 2_000,
          receivedAt: d2 + 2_000,
          visitorId: "dz_v_multi",
          sessionId: "dz_s_multi",
          metadataJson: JSON.stringify({ score: "10" }),
          source: "browser",
        },
        {
          eventKey: "dz_mg_low",
          kind: "goal",
          name: "step_a",
          occurredAt: d2 + 3_000,
          receivedAt: d2 + 3_000,
          visitorId: "dz_v_low",
          sessionId: "dz_s_low",
          metadataJson: JSON.stringify({ score: "2" }),
          source: "browser",
        },
        {
          eventKey: "dz_mg_low2",
          kind: "goal",
          name: "step_b",
          occurredAt: d2 + 3_500,
          receivedAt: d2 + 3_500,
          visitorId: "dz_v_low",
          sessionId: "dz_s_low",
          metadataJson: JSON.stringify({ score: "2" }),
          source: "browser",
        },
        {
          eventKey: "dz_cross_1",
          kind: "pageview",
          occurredAt: d2 - 600_000,
          receivedAt: d2 - 600_000,
          visitorId: "dz_v_cross",
          sessionId: "dz_s_cross",
          path: "/entry",
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "dz_cross_2",
          kind: "pageview",
          occurredAt: d2 + 4_000,
          receivedAt: d2 + 4_000,
          visitorId: "dz_v_cross",
          sessionId: "dz_s_cross",
          path: "/inner",
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
      ],
    });

    const cohortMultiNum = await store.queryReportWindow({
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
    expect(cohortMultiNum.summary.visitors).toBe(1);

    const crossWinReport = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d2,
      endAtExclusive: d3,
      timezone: "UTC",
      currency: "USD",
      filters: [{ key: "visitorId", operator: "is", value: "dz_v_cross" }],
      fields: ["page"],
    });
    expect(crossWinReport.summary.sessions).toBe(1);
    expect(crossWinReport.summary.bounces).toBe(0);
    expect(crossWinReport.summary.durationMsSum).toBe(604_000);
    expect(crossWinReport.breakdowns.page?.[0]?.bounceRatePercent).toBe(0);
    expect(crossWinReport.breakdowns.page?.[0]?.avgSessionDurationMs).toBe(604_000);

    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "dz_cap_inherit",
      paymentProvider: "stripe",
      paymentId: "pi_dz_inh",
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
        visitorId: "dz_v_multi",
        sessionId: "dz_s_multi",
        hostname: "pay.drizzle.test",
        channel: "Paid search",
      },
    });
    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "dz_ref_inherit",
      paymentProvider: "stripe",
      paymentId: "pi_dz_inh",
      refundId: "re_dz_inh",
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
      filters: [{ key: "visitorId", operator: "is", value: "dz_v_multi" }],
      limit: 10,
      offset: 0,
    });
    expect(netVis.rows[0]?.revenueMinor).toBe(3_000);
    const inhTl = await store.queryVisitorTimelines(site.websiteId, ["dz_v_multi"]);
    const inhRefund = inhTl.dz_v_multi?.events.find((e) => e.eventKey === "dz_ref_inherit");
    expect(inhRefund?.hostname).toBe("pay.drizzle.test");
    expect(inhRefund?.channel).toBe("Paid search");

    const grossVis = await store.queryVisitors({
      websiteId: site.websiteId,
      startAt: d2,
      endAtExclusive: d3,
      timezone: "UTC",
      currency: "USD",
      revenueMetric: "gross",
      filters: [{ key: "visitorId", operator: "is", value: "dz_v_multi" }],
      limit: 10,
      offset: 0,
    });
    expect(grossVis.rows[0]?.revenueMinor).toBe(5_000);

    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "dz_ref_nullguard",
      paymentProvider: "stripe",
      paymentId: "pi_dz_nullguard",
      refundId: "re_dz_nullguard",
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
      attribution: { visitorId: "dz_v_keep", hostname: "keep.drizzle.test", channel: "Organic" },
    });
    const matchedNull = await store.matchRefundsToCapture(site.websiteId, "pi_dz_nullguard", {
      visitorId: "dz_v_keep",
      hostname: null as unknown as string,
      channel: "Referral",
    });
    expect(matchedNull).toBe(1);
    const keptTimeline = await store.queryVisitorTimelines(site.websiteId, ["dz_v_keep"]);
    const nullRef = keptTimeline.dz_v_keep?.events.find((e) => e.eventKey === "dz_ref_nullguard");
    expect(nullRef?.hostname).toBe("keep.drizzle.test");
    expect(nullRef?.channel).toBe("Referral");

    await store.saveAuthSession({
      userId: "u_dz_all_inv",
      kind: "oauth_code",
      tokenHash: "dz_code_h1",
      clientId: "cli_dz",
      consentId: "con_dz_1",
      tokenFamilyId: "fam_dz_1",
      expiresAt: d5,
    });
    await store.saveAuthSession({
      userId: "u_dz_all_inv",
      kind: "oauth_token",
      tokenHash: "dz_tok_h1",
      clientId: "cli_dz",
      consentId: "con_dz_1",
      tokenFamilyId: "fam_dz_1",
      expiresAt: d5,
    });
    const oaTok = await store.createApiToken({
      ownerUserId: "u_dz_all_inv",
      createdByUserId: "u_dz_all_inv",
      oauthConsentId: "con_dz_1",
      scope: "account",
      websiteIds: [],
      permissions: ["analytics:read"],
      keyPrefix: "dfst_t_",
      displayKey: "dfst_t_****",
      digest: "dig_dz_oa_1",
      isMobile: false,
    });
    const firstConsume = await store.consumeOAuthCode("dz_code_h1", d2);
    expect(firstConsume.status).toBe("ok");
    expect(firstConsume.consentId).toBe("con_dz_1");
    expect(firstConsume.tokenFamilyId).toBe("fam_dz_1");
    const replayConsume = await store.consumeOAuthCode("dz_code_h1", d2 + 100);
    expect(replayConsume.status).toBe("consumed_reuse");
    const tokSessions = await store.listAuthSessionsByUserOrClient({
      userId: "u_dz_all_inv",
      kind: "oauth_token",
    });
    expect(tokSessions.find((s) => s.tokenHash === "dz_tok_h1")?.revokedAt).not.toBeNull();
    const activeTokens = await store.listApiTokens({ ownerUserId: "u_dz_all_inv" });
    expect(activeTokens.some((t) => t.id === oaTok.id)).toBe(false);

    await store.updateWebsite(site.websiteId, { rollupCompactedBeforeAt: d2 });
    await store.upsertDailyRollups(site.websiteId, [
      {
        kind: "site_day",
        dateKey: "2026-11-10",
        startAt: d1,
        endAtExclusive: d2,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "all",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({
          visitors: 1,
          sessions: 1,
          pageviews: 1,
          events: 2,
        }),
        importRunId: null,
        updatedAt: d2,
      },
      {
        kind: "audience_hashes",
        dateKey: "2026-11-10",
        startAt: d1,
        endAtExclusive: d2,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "all",
        dimensionValue: "",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: "{}",
        blobBytes: shaDigest("dz_v_bf"),
        importRunId: null,
        updatedAt: d2,
      },
    ]);

    const siteDayReport = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d1,
      endAtExclusive: d3,
      timezone: "UTC",
      currency: "USD",
      fields: ["page", "country"],
    });
    expect(siteDayReport.breakdowns.page?.find((p) => p.value === "/app")?.visitors).toBe(1);
    expect(siteDayReport.breakdowns.country?.find((c) => c.value === "DE")?.visitors).toBe(1);

    await store.invalidateSiteRollups(site.websiteId, { kinds: ["site_day"] });
    const siteAfterInv = await store.getWebsiteById(site.websiteId);
    expect(siteAfterInv?.rollupCompactedBeforeAt).toBeNull();

    await store.upsertDailyRollups(site.websiteId, [
      {
        kind: "archive_period",
        dateKey: "2026-11-09",
        startAt: d0,
        endAtExclusive: d1,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "all",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({
          visitors: 0,
          sessions: 0,
          pageviews: 0,
          payments: 0,
          events: 5,
        }),
        importRunId: "imp_dz_arch",
        updatedAt: d5,
      },
      {
        kind: "archive_breakdown",
        dateKey: "2026-11-09",
        startAt: d0,
        endAtExclusive: d1,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "country",
        dimensionValue: "CA",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({
          visitors: 2,
          sessions: 2,
          pageviews: 0,
          payments: 0,
          events: 13,
        }),
        importRunId: "imp_dz_arch",
        updatedAt: d5,
      },
      {
        kind: "search_day",
        dateKey: "2026-11-10",
        startAt: d1,
        endAtExclusive: d2,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "/app",
        dimensionValue: "drizzle ctr",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({ clicks: 12, impressions: 100, position: 2.1 }),
        importRunId: null,
        updatedAt: d2,
      },
    ]);
    const gscRes = await store.getSearchConsoleRollups(site.websiteId, {
      startAt: d1,
      endAtExclusive: d2,
      timezone: "UTC",
      searchPath: "/app",
    });
    expect(gscRes.rows[0]?.ctr).toBe(0.12);

    const beforeArchReport = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d0,
      endAtExclusive: d3,
      timezone: "UTC",
      currency: "USD",
      asOf: d3,
    });
    expect(beforeArchReport.firstObservedAt).toBe(d1 + 1_000);

    const withArchReport = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d0,
      endAtExclusive: d3,
      timezone: "UTC",
      currency: "USD",
      fields: ["country"],
    });
    expect(withArchReport.firstObservedAt).toBe(d0);
    expect(withArchReport.breakdowns.country?.find((c) => c.value === "CA")?.events).toBe(13);

    const bridgeSite = await store.createWebsite({
      ownerUserId: "u_dz_cohort_bridge",
      domain: "dz-cohort-bridge.example.com",
      timezone: "UTC",
      currency: "USD",
    });
    await db.insert(hostUsersTable).values([
      {
        id: "dz_cu_1",
        websiteId: bridgeSite.websiteId,
        email: "inwin@dz.test",
        name: "InWin",
        plan: "paid",
        createdAt: d1 + 1_000,
      },
      {
        id: "dz_cu_2",
        websiteId: bridgeSite.websiteId,
        email: "outwin@dz.test",
        name: "OutWin",
        plan: "paid",
        createdAt: d0 + 1_000,
      },
    ]);
    const cohortBridge = createDrizzleUserBridge({
      db,
      allowedWebsiteIds: [bridgeSite.websiteId],
      usersTable: hostUsersTable,
      mapAccount: ({ user }) => ({
        accountId: String(user.id),
        email: String(user.email),
        displayName: user.name ? String(user.name) : null,
        statusLabel: "Paid",
        statusTone: "success",
        segment: "paid",
        registeredAt: Number(user.createdAt),
        lastSeenAt: Number(user.createdAt),
        paidMinor: 4_000,
        currency: "USD",
        paymentCount: 1,
        visitorIds: [],
        customFields: {},
        secondaryCount: 3,
      }),
      mapPerson360: ({ account }) => ({ account, payments: [] }),
    });
    const ov = await cohortBridge.getOverview(
      { websiteId: bridgeSite.websiteId, timezone: "UTC", currency: "USD", store },
      { websiteId: bridgeSite.websiteId, startAt: d1, endAtExclusive: d2, timezone: "UTC" },
    );
    expect(ov.totals.registered).toBe(1);
    expect(ov.totals.paid).toBe(1);
    expect(ov.totals.paid + ov.totals.active + ov.totals.free).toBe(ov.totals.registered);
    expect(ov.totals.secondaryCount).toBe(3);
  });

  it("verifies calendar alignment, breakdown bounce mixing, and multi-currency archive parity", async () => {
    const db = drizzle(pool, { schema });
    const store = createDrizzleAnalyticsStore(db, { schema, tablePrefix: "df_" });
    const site = await store.createWebsite({
      ownerUserId: "u_parity_dz",
      domain: "dz-parity.example.test",
      timezone: "UTC",
      currency: "USD",
    });

    const d1 = Date.UTC(2026, 8, 10, 0, 0, 0);
    const d2 = Date.UTC(2026, 8, 11, 0, 0, 0);
    const d3 = Date.UTC(2026, 8, 12, 0, 0, 0);
    const d4 = Date.UTC(2026, 8, 13, 0, 0, 0);

    const h1 = await sha256Bytes(`df:${site.websiteId}:dz_a1`);
    const h2 = await sha256Bytes(`df:${site.websiteId}:dz_a2`);
    const combinedTwo = new Uint8Array(64);
    combinedTwo.set(h1, 0);
    combinedTwo.set(h2, 32);

    await store.upsertDailyRollups(site.websiteId, [
      {
        kind: "archive_period",
        dateKey: "2026-09-10",
        startAt: d1,
        endAtExclusive: d2,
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
        importRunId: "imp_dz_mix_1",
        updatedAt: d3,
      },
      {
        kind: "archive_breakdown",
        dateKey: "2026-09-10",
        startAt: d1,
        endAtExclusive: d2,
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
        importRunId: "imp_dz_mix_1",
        updatedAt: d3,
      },
      {
        kind: "audience_hashes",
        dateKey: "2026-09-10",
        startAt: d1,
        endAtExclusive: d2,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "all",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: "{}",
        blobBytes: combinedTwo,
        importRunId: "imp_dz_mix_1",
        updatedAt: d3,
      },
      {
        kind: "audience_hashes",
        dateKey: "2026-09-10",
        startAt: d1,
        endAtExclusive: d2,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "customer",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: "{}",
        blobBytes: h1,
        importRunId: "imp_dz_mix_1",
        updatedAt: d3,
      },
      {
        kind: "audience_hashes",
        dateKey: "2026-09-10",
        startAt: d1,
        endAtExclusive: d2,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "new_visitor",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: "{}",
        blobBytes: h1,
        importRunId: "imp_dz_mix_1",
        updatedAt: d3,
      },
      {
        kind: "audience_hashes",
        dateKey: "2026-09-10",
        startAt: d1,
        endAtExclusive: d2,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "returning_visitor",
        dimensionValue: "all",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: "{}",
        blobBytes: combinedTwo,
        importRunId: "imp_dz_mix_1",
        updatedAt: d3,
      },
      {
        kind: "archive_period",
        dateKey: "2026-09-11",
        startAt: d2,
        endAtExclusive: d3,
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
        importRunId: "imp_dz_mix_2",
        updatedAt: d3,
      },
    ]);

    const exactDay1 = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d1,
      endAtExclusive: d2,
      timezone: "UTC",
      currency: "USD",
    });
    expect(exactDay1.coverage).toEqual({ complete: true, visitorDedup: "exact" });
    expect(exactDay1.summary.returningVisitors).toBe(1);

    const mixedReport = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d1,
      endAtExclusive: d3,
      timezone: "UTC",
      currency: "USD",
      fxRatesByCurrencyDay: { "EUR:2026-09-11": 1_200_000 },
    });
    expect(mixedReport.coverage).toEqual({
      complete: false,
      visitorDedup: "approximate",
      visitorRange: [3, 5],
    });
    expect(mixedReport.summary.grossMinor).toBe(7_000);
    expect(mixedReport.unmappedCurrencyDays).toBeUndefined();

    const idemNow = Date.UTC(2026, 8, 15, 0, 0, 0);
    const idemRec = await store.recordOAuthWriteIdempotency({
      userId: "u_parity_dz",
      clientId: "cli_dz",
      consentId: "con_dz",
      idempotencyKey: "key_dz_1",
      argsHash: "arg_1",
      cachedResultJson: JSON.stringify({ ok: true }),
      expiresAt: idemNow + 60_000,
      nowMs: idemNow,
    });
    expect(idemRec.status).toBe("recorded");
    const expectedTokenHash = `idem:${await sha256Hex("u_parity_dz:cli_dz:con_dz:key_dz_1")}`;
    const [authRow] = await db
      .select({ tokenHash: schema.authSessions.tokenHash })
      .from(schema.authSessions)
      .where(
        and(
          eq(schema.authSessions.clientId, "cli_dz"),
          eq(schema.authSessions.idempotencyKey, "key_dz_1"),
        ),
      )
      .limit(1);
    expect(authRow?.tokenHash).toBe(expectedTokenHash);

    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "dz_hb_pv",
          kind: "pageview",
          occurredAt: d3 + 1_000,
          receivedAt: d3 + 1_000,
          visitorId: "vis_dz_hb",
          sessionId: "sess_dz_hb",
          path: "/pricing",
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "dz_hb_ping",
          kind: "heartbeat",
          occurredAt: d3 + 1_500,
          receivedAt: d3 + 1_500,
          visitorId: "vis_dz_hb",
          sessionId: "sess_dz_hb",
          path: "/pricing",
          metadataJson: JSON.stringify({ elapsed_seconds: 20 }),
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "dz_hb_out",
          kind: "outbound",
          occurredAt: d3 + 1_700,
          receivedAt: d3 + 1_700,
          visitorId: "vis_dz_hb",
          sessionId: "sess_dz_hb",
          path: "/pricing",
          metadataJson: JSON.stringify({ protocol: "https", destination: "docs.example.test" }),
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "dz_us_2_a",
          kind: "pageview",
          occurredAt: d3 + 2_000,
          receivedAt: d3 + 2_000,
          visitorId: "vis_dz_us2",
          sessionId: "sess_dz_us2",
          path: "/pricing",
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "dz_us_2_b",
          kind: "pageview",
          occurredAt: d3 + 22_000,
          receivedAt: d3 + 22_000,
          visitorId: "vis_dz_us2",
          sessionId: "sess_dz_us2",
          path: "/docs",
          dimensionsJson: JSON.stringify({ country: "US" }),
          source: "browser",
        },
        {
          eventKey: "dz_v2_pv",
          kind: "pageview",
          occurredAt: d3 + 3_000,
          receivedAt: d3 + 3_000,
          visitorId: "vis_dz_ref",
          sessionId: "sess_dz_ref",
          path: "/pricing",
          dimensionsJson: JSON.stringify({ country: "CA" }),
          source: "browser",
        },
        {
          eventKey: "dz_v2_g1",
          kind: "goal",
          name: "signup",
          occurredAt: d3 + 3_500,
          receivedAt: d3 + 3_500,
          visitorId: "vis_dz_ref",
          sessionId: "sess_dz_ref",
          path: "/pricing",
          metadataJson: JSON.stringify({ score: "12.5" }),
          dimensionsJson: JSON.stringify({ country: "CA" }),
          source: "browser",
        },
        {
          eventKey: "dz_v2_g2",
          kind: "goal",
          name: "upgrade",
          occurredAt: d3 + 4_000,
          receivedAt: d3 + 4_000,
          visitorId: "vis_dz_ref",
          sessionId: "sess_dz_ref",
          path: "/pricing",
          metadataJson: JSON.stringify({ score: "15" }),
          dimensionsJson: JSON.stringify({ country: "CA" }),
          source: "browser",
        },
      ],
    });

    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "dz_cap_full_ref",
      paymentProvider: "stripe",
      paymentId: "pi_dz_full_ref",
      kind: "capture",
      occurredAt: d3 + 3_600,
      receivedAt: d3 + 3_600,
      amountMinor: 4_000,
      currency: "USD",
      siteAmountMinor: 4_000,
      siteCurrency: "USD",
      fxRateMicros: 1_000_000,
      fxAt: d3 + 3_600,
      isRenewal: false,
      isFreeTrial: false,
      conversionEligible: true,
      attribution: { visitorId: "vis_dz_ref", sessionId: "sess_dz_ref" },
    });
    await store.reconcileCapture({
      websiteId: site.websiteId,
      eventKey: "dz_ref_full_ref",
      paymentProvider: "stripe",
      paymentId: "pi_dz_full_ref",
      refundId: "re_dz_full_ref",
      kind: "refund",
      occurredAt: d3 + 3_700,
      receivedAt: d3 + 3_700,
      amountMinor: 4_000,
      currency: "USD",
      siteAmountMinor: 4_000,
      siteCurrency: "USD",
      fxRateMicros: 1_000_000,
      fxAt: d3 + 3_700,
      isRenewal: false,
      isFreeTrial: false,
      conversionEligible: false,
    });

    const blendedMixed = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d1,
      endAtExclusive: d4,
      timezone: "UTC",
      currency: "USD",
      fxRatesByCurrencyDay: { "EUR:2026-09-11": 1_200_000 },
      fields: ["country"],
    });
    const usMixed = blendedMixed.breakdowns.country?.find((c) => c.value === "US");
    expect(usMixed?.sessions).toBe(4);
    expect(usMixed?.bounceRatePercent).toBe(50);
    expect(usMixed?.avgSessionDurationMs).toBe(15_000);

    const hbAsOf = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d3,
      endAtExclusive: d4,
      timezone: "UTC",
      currency: "USD",
      asOf: d4,
      filters: [{ key: "visitorId", operator: "is", value: "vis_dz_hb" }],
      fields: ["page"],
    });
    expect(hbAsOf.summary.bounces).toBe(1);
    expect(hbAsOf.summary.durationMsSum).toBe(20_000);

    const multiGoalRes = await store.queryReportWindow({
      websiteId: site.websiteId,
      startAt: d3,
      endAtExclusive: d4,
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
      startAt: d3,
      endAtExclusive: d4,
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
      startAt: d3,
      endAtExclusive: d4,
      timezone: "UTC",
      currency: "USD",
      isCustomer: true,
      revenueMetric: "gross",
      limit: 20,
      offset: 0,
    });
    expect(grossCust.rows.map((r) => r.visitorId)).toEqual(["vis_dz_ref"]);

    const alert = await store.saveAlert({
      websiteId: site.websiteId,
      alertId: "alt_dz_parity",
      name: "Dz Parity Alert",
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
      dedupKey: "dz_dk_b",
      recipient: "ops@example.test",
      subject: "S",
      body: "B",
      status: "pending",
      triggeredAt: d3 + 100,
    });
    await store.recordDeliveryIdempotent({
      websiteId: site.websiteId,
      alertId: alert.alertId,
      kind: "alert",
      dedupKey: "dz_dk_a",
      recipient: "ops@example.test",
      subject: "S",
      body: "B",
      status: "sent",
      triggeredAt: d3 + 100,
    });
    const pendingRes = await store.listDeliveries({
      websiteId: site.websiteId,
      status: "pending",
      limit: 10,
    });
    expect(pendingRes.counts).toEqual({ sent: 0, failed: 0, total: 1 });

    const mismatchRes = await store.listDeliveries({
      websiteId: site.websiteId,
      alertId: alert.alertId,
      kind: "weekly_report",
      limit: 10,
    });
    expect(mismatchRes.counts).toEqual({ sent: 0, failed: 0, total: 0 });
  });

  it("short-circuits non-numeric externalUserId/accountId on serial/integer UserBridge tables without 22P02 and merges archive_breakdown-only rollups into breakdowns without inflating summary", async () => {
    const db = drizzle(pool, { schema });
    const store = createDrizzleAnalyticsStore(db, { schema, tablePrefix: "df_" });

    await pool.query(`
      CREATE TABLE IF NOT EXISTS "host_int_users" (
        "id" SERIAL PRIMARY KEY,
        "website_id" TEXT NOT NULL,
        "email" TEXT NOT NULL,
        "name" TEXT,
        "created_at" BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS "host_int_payments" (
        "id" SERIAL PRIMARY KEY,
        "website_id" TEXT NOT NULL,
        "user_id" INTEGER NOT NULL,
        "amount_minor" INTEGER NOT NULL,
        "occurred_at" BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS "host_int_activity" (
        "id" SERIAL PRIMARY KEY,
        "website_id" TEXT NOT NULL,
        "user_id" INTEGER NOT NULL,
        "action" TEXT NOT NULL,
        "created_at" BIGINT NOT NULL
      );
    `);

    const hostIntUsers = pgTable("host_int_users", {
      id: serial("id").primaryKey(),
      websiteId: text("website_id").notNull(),
      email: text("email").notNull(),
      name: text("name"),
      createdAt: bigint("created_at", { mode: "number" }).notNull(),
    });
    const hostIntPayments = pgTable("host_int_payments", {
      id: serial("id").primaryKey(),
      websiteId: text("website_id").notNull(),
      userId: integer("user_id").notNull(),
      amountMinor: integer("amount_minor").notNull(),
      occurredAt: bigint("occurred_at", { mode: "number" }).notNull(),
    });
    const hostIntActivity = pgTable("host_int_activity", {
      id: serial("id").primaryKey(),
      websiteId: text("website_id").notNull(),
      userId: integer("user_id").notNull(),
      action: text("action").notNull(),
      createdAt: bigint("created_at", { mode: "number" }).notNull(),
    });

    const site = await store.createWebsite({
      ownerUserId: "u_dz_int",
      domain: "int-bridge.example.test",
      timezone: "UTC",
      currency: "USD",
    });

    const [insertedUser] = await db
      .insert(hostIntUsers)
      .values({
        websiteId: site.websiteId,
        email: "int-alice@example.test",
        name: "Int Alice",
        createdAt: 1000,
      })
      .returning();
    const numericUid = insertedUser!.id;

    await db.insert(hostIntPayments).values({
      websiteId: site.websiteId,
      userId: numericUid,
      amountMinor: 2500,
      occurredAt: 2000,
    });
    await db.insert(hostIntActivity).values({
      websiteId: site.websiteId,
      userId: numericUid,
      action: "created_project",
      createdAt: 3000,
    });

    await store.ingestBatch({
      websiteId: site.websiteId,
      events: [
        {
          eventKey: "int-pv-1",
          kind: "pageview",
          occurredAt: 1500,
          receivedAt: 1500,
          visitorId: "v-int-nonnum",
          sessionId: "s-int-1",
          path: "/start",
          source: "browser",
        },
        {
          eventKey: "int-pv-2",
          kind: "pageview",
          occurredAt: 1600,
          receivedAt: 1600,
          visitorId: "v-int-email-fallback",
          sessionId: "s-int-2",
          path: "/pricing",
          source: "browser",
        },
        {
          eventKey: "int-pv-3",
          kind: "pageview",
          occurredAt: 1700,
          receivedAt: 1700,
          visitorId: "v-int-valid",
          sessionId: "s-int-3",
          path: "/app",
          source: "browser",
        },
      ],
    });
    await store.linkVisitorToExternalUser({
      websiteId: site.websiteId,
      visitorId: "v-int-nonnum",
      externalUserId: "verify_user_nonnum",
      profileId: "p-int-1",
      nowMs: 1550,
    });
    await store.linkVisitorToExternalUser({
      websiteId: site.websiteId,
      visitorId: "v-int-email-fallback",
      externalUserId: "usr_abc",
      profileId: "p-int-2",
      traitEmail: "int-alice@example.test",
      nowMs: 1650,
    });
    await store.linkVisitorToExternalUser({
      websiteId: site.websiteId,
      visitorId: "v-int-valid",
      externalUserId: String(numericUid),
      profileId: "p-int-3",
      nowMs: 1750,
    });

    const intBridge = createDrizzleUserBridge({
      db,
      allowedWebsiteIds: [site.websiteId],
      usersTable: hostIntUsers,
      paymentsTable: hostIntPayments,
      activityTable: hostIntActivity,
      mapAccount: ({ user, payments, activity }) => ({
        accountId: String(user.id),
        email: String(user.email),
        displayName: user.name ? String(user.name) : null,
        registeredAt: Number(user.createdAt),
        segment: payments.length > 0 ? "paid" : activity.length > 0 ? "active" : "free",
        statusLabel: payments.length > 0 ? "Paid" : "Free",
        statusTone: payments.length > 0 ? "success" : "muted",
        paidMinor: payments.reduce((sum, p) => sum + Number(p.amountMinor), 0),
        currency: "USD",
        paymentCount: payments.length,
        visitorIds: [],
        customFields: {},
        secondaryCount: activity.length,
      }),
      mapPerson360: ({ payments }) => ({
        customSections: [],
        payments: payments.map((p) => ({
          id: String(p.id),
          provider: "stripe",
          amountMinor: Number(p.amountMinor),
          currency: "USD",
          status: "paid",
          occurredAt: Number(p.occurredAt),
        })),
      }),
    });

    const ctx = { websiteId: site.websiteId, timezone: "UTC", currency: "USD", store };

    expect(
      await intBridge.getPerson360(ctx, {
        websiteId: site.websiteId,
        accountId: "usr_abc",
      }),
    ).toBeNull();
    expect(
      await intBridge.getPerson360(ctx, {
        websiteId: site.websiteId,
        accountId: "0",
      }),
    ).toBeNull();
    expect(
      await intBridge.getPerson360(ctx, {
        websiteId: site.websiteId,
        accountId: "99999999999999",
      }),
    ).toBeNull();
    expect(
      await intBridge.getPerson360(ctx, {
        websiteId: site.websiteId,
        visitorId: "v-int-nonnum",
      }),
    ).toBeNull();

    const fallbackPerson = await intBridge.getPerson360(ctx, {
      websiteId: site.websiteId,
      visitorId: "v-int-email-fallback",
    });
    expect(fallbackPerson?.account.accountId).toBe(String(numericUid));
    expect(fallbackPerson?.payments).toHaveLength(1);

    const directPerson = await intBridge.getPerson360(ctx, {
      websiteId: site.websiteId,
      accountId: String(numericUid),
    });
    expect(directPerson?.account.paidMinor).toBe(2500);

    expect(
      await intBridge.lookupByVisitorIds(ctx, {
        websiteId: site.websiteId,
        visitorIds: ["v-int-nonnum"],
      }),
    ).toEqual({});

    const mixedLookup = await intBridge.lookupByVisitorIds(ctx, {
      websiteId: site.websiteId,
      visitorIds: ["v-int-nonnum", "v-int-valid"],
    });
    expect(Object.keys(mixedLookup)).toEqual(["v-int-valid"]);
    expect(mixedLookup["v-int-valid"]?.accountId).toBe(String(numericUid));

    const textWithIntPayBridge = createDrizzleUserBridge({
      db,
      allowedWebsiteIds: [site.websiteId],
      usersTable: hostUsersTable,
      paymentsTable: hostIntPayments,
      activityTable: hostIntActivity,
      mapAccount: ({ user, payments, activity }) => ({
        accountId: String(user.id),
        email: String(user.email),
        displayName: null,
        registeredAt: Number(user.createdAt),
        segment: payments.length > 0 ? "paid" : "free",
        statusLabel: "Free",
        statusTone: "muted",
        paidMinor: payments.reduce((sum, p) => sum + Number(p.amountMinor), 0),
        currency: "USD",
        paymentCount: payments.length,
        visitorIds: [],
        customFields: {},
        secondaryCount: activity.length,
      }),
      mapPerson360: () => ({ customSections: [], payments: [] }),
    });
    await db.insert(hostUsersTable).values({
      id: "verify_user_text_only",
      websiteId: site.websiteId,
      email: "textonly@example.test",
      name: "TextOnly",
      plan: "free",
      createdAt: 2000,
    });
    const ovMixed = await textWithIntPayBridge.getOverview(ctx, {
      websiteId: site.websiteId,
      startAt: 0,
      endAtExclusive: 10_000,
      timezone: "UTC",
    });
    expect(ovMixed.totals.registered).toBe(1);
    const listMixed = await textWithIntPayBridge.listAccounts(ctx, {
      websiteId: site.websiteId,
      limit: 10,
      offset: 0,
    });
    expect(listMixed.rows.map((r) => r.accountId)).toEqual(["verify_user_text_only"]);

    const bdOnlySite = await store.createWebsite({
      ownerUserId: "u_dz_bd_only",
      domain: "bd-only.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    const bdDayStart = Date.UTC(2026, 9, 5, 0, 0, 0);
    const bdDayEnd = Date.UTC(2026, 9, 6, 0, 0, 0);
    await store.ingestBatch({
      websiteId: bdOnlySite.websiteId,
      events: [
        {
          eventKey: "bd-only-ev-1",
          kind: "pageview",
          occurredAt: bdDayStart + 5_000,
          receivedAt: bdDayStart + 5_000,
          visitorId: "v-bd-only-1",
          sessionId: "s-bd-only-1",
          path: "/landing",
          source: "browser",
        },
      ],
    });
    await store.upsertDailyRollups(bdOnlySite.websiteId, [
      {
        kind: "archive_breakdown",
        dateKey: "2026-10-05",
        startAt: bdDayStart,
        endAtExclusive: bdDayEnd,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "page",
        dimensionValue: "/stale",
        shardIndex: 0,
        chunkIndex: 0,
        metricsJson: JSON.stringify({ visitors: 99, pageviews: 99 }),
        importRunId: "imp_bd_only",
        updatedAt: bdDayEnd,
      },
      {
        kind: "archive_breakdown",
        dateKey: "2026-10-05",
        startAt: bdDayStart,
        endAtExclusive: bdDayEnd,
        timezone: "UTC",
        siteCurrency: "USD",
        dimensionKey: "page",
        dimensionValue: "/landing",
        shardIndex: 0,
        chunkIndex: 1,
        metricsJson: JSON.stringify({
          visitors: 4,
          sessions: 2,
          pageviews: 6,
          bounces: 1,
          durationMsSum: 20_000,
        }),
        importRunId: "imp_bd_only",
        updatedAt: bdDayEnd,
      },
      {
        kind: "archive_breakdown",
        dateKey: "2026-10-05",
        startAt: bdDayStart,
        endAtExclusive: bdDayEnd,
        timezone: "UTC",
        siteCurrency: "EUR",
        dimensionKey: "page",
        dimensionValue: "/fx-page",
        shardIndex: 0,
        chunkIndex: 2,
        metricsJson: JSON.stringify({
          visitors: 2,
          sessions: 2,
          pageviews: 2,
          payments: 1,
          customers: 1,
          grossMinor: 1_000,
        }),
        importRunId: "imp_bd_only",
        updatedAt: bdDayEnd,
      },
    ]);
    const bdReport = await store.queryReportWindow({
      websiteId: bdOnlySite.websiteId,
      startAt: bdDayStart,
      endAtExclusive: bdDayEnd,
      timezone: "UTC",
      currency: "USD",
      interval: "day",
      fields: ["page"],
    });
    expect(bdReport.summary.visitors).toBe(1);
    expect(bdReport.summary.pageviews).toBe(1);
    expect(bdReport.coverage).toEqual({ complete: true, visitorDedup: "exact" });
    expect(bdReport.breakdowns.page?.find((p) => p.value === "/stale")).toMatchObject({
      visitors: 99,
      pageviews: 99,
    });
    expect(bdReport.breakdowns.page?.find((p) => p.value === "/landing")).toMatchObject({
      visitors: 5,
      pageviews: 7,
      sessions: 3,
    });
    expect(bdReport.unmappedCurrencyDays).toEqual([{ currency: "EUR", dateKey: "2026-10-05" }]);

    const bdReportFx = await store.queryReportWindow({
      websiteId: bdOnlySite.websiteId,
      startAt: bdDayStart,
      endAtExclusive: bdDayEnd,
      timezone: "UTC",
      currency: "USD",
      interval: "day",
      fields: ["page"],
      fxRatesByCurrencyDay: { "EUR:2026-10-05": 1_200_000 },
    });
    expect(bdReportFx.summary.visitors).toBe(1);
    expect(bdReportFx.unmappedCurrencyDays).toBeUndefined();
    expect(bdReportFx.breakdowns.page?.find((p) => p.value === "/fx-page")).toMatchObject({
      visitors: 2,
      revenueMinor: 1_200,
    });

    const bdOmittedFieldsReport = await store.queryReportWindow({
      websiteId: bdOnlySite.websiteId,
      startAt: bdDayStart,
      endAtExclusive: bdDayEnd,
      timezone: "UTC",
      currency: "USD",
      interval: "day",
    });
    expect(bdOmittedFieldsReport.breakdowns.page?.find((p) => p.value === "/landing")).toMatchObject({
      visitors: 5,
      pageviews: 7,
      sessions: 3,
    });
    expect(bdOmittedFieldsReport.breakdowns.page?.find((p) => p.value === "/stale")).toMatchObject({
      visitors: 99,
      pageviews: 99,
    });

    const vcSite = await store.createWebsite({
      ownerUserId: "u_dz_vc",
      domain: "dz-vc.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    const vcStart = Date.UTC(2026, 9, 7, 0, 0, 0);
    const vcEnd = Date.UTC(2026, 9, 8, 0, 0, 0);
    await store.ingestBatch({
      websiteId: vcSite.websiteId,
      events: [
        {
          eventKey: "dz-vc-1",
          kind: "pageview",
          occurredAt: vcStart + 1_000,
          receivedAt: vcStart + 1_000,
          visitorId: "vis_vc_1",
          sessionId: "sess_vc_1",
          visitOrdinal: 1,
          path: "/a",
          source: "browser",
        },
        {
          eventKey: "dz-vc-2",
          kind: "pageview",
          occurredAt: vcStart + 2_000,
          receivedAt: vcStart + 2_000,
          visitorId: "vis_vc_2",
          sessionId: "sess_vc_2",
          visitOrdinal: 2,
          path: "/b",
          source: "browser",
        },
        {
          eventKey: "dz-vc-3",
          kind: "pageview",
          occurredAt: vcStart + 3_000,
          receivedAt: vcStart + 3_000,
          visitorId: "vis_vc_3",
          sessionId: "sess_vc_3",
          visitOrdinal: 3,
          path: "/c",
          source: "browser",
        },
        {
          eventKey: "dz-vc-id-1",
          kind: "identify",
          occurredAt: vcStart + 4_000,
          receivedAt: vcStart + 4_000,
          visitorId: "vis_vc_1",
          externalUserId: "ext_vc_1",
          metadataJson: JSON.stringify({
            externalUserId: "ext_vc_1",
            profileId: "prof_vc_1",
            email: "vc@example.test",
            name: "VC",
            image: "https://example.test/vc.png",
            tier: "gold",
          }),
          source: "public_api",
        },
      ],
    });
    const vcMultiIs = await store.queryReportWindow({
      websiteId: vcSite.websiteId,
      startAt: vcStart,
      endAtExclusive: vcEnd,
      timezone: "UTC",
      currency: "USD",
      filters: [{ key: "visit_count", operator: "is", value: "1", values: ["1", "3"] }],
    });
    expect(vcMultiIs.summary.visitors).toBe(2);
    const vcMultiNot = await store.queryReportWindow({
      websiteId: vcSite.websiteId,
      startAt: vcStart,
      endAtExclusive: vcEnd,
      timezone: "UTC",
      currency: "USD",
      filters: [{ key: "visitCount", operator: "is_not", value: "1", values: ["1", "3"] }],
    });
    expect(vcMultiNot.summary.visitors).toBe(1);
    const vcFloatGte = await store.queryReportWindow({
      websiteId: vcSite.websiteId,
      startAt: vcStart,
      endAtExclusive: vcEnd,
      timezone: "UTC",
      currency: "USD",
      filters: [{ key: "visit_count", operator: "gte", value: "1.9" }],
    });
    expect(vcFloatGte.summary.visitors).toBe(3);
    const vcFloatLte = await store.queryReportWindow({
      websiteId: vcSite.websiteId,
      startAt: vcStart,
      endAtExclusive: vcEnd,
      timezone: "UTC",
      currency: "USD",
      filters: [{ key: "visitCount", operator: "lte", value: "1.9" }],
    });
    expect(vcFloatLte.summary.visitors).toBe(1);
    const vcVisitors = await store.queryVisitors({
      websiteId: vcSite.websiteId,
      startAt: vcStart,
      endAtExclusive: vcEnd,
      timezone: "UTC",
      currency: "USD",
      limit: 10,
      offset: 0,
    });
    const v1Row = vcVisitors.rows.find((r) => r.visitorId === "vis_vc_1");
    expect(v1Row?.traits).toEqual({ tier: "gold" });
  });
});
