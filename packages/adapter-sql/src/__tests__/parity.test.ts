import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { VisitorOwnershipConflictError } from "@datafest/core";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  MANDATORY_TABLE_NAMES,
  createLibsqlDialect,
  createPostgresDialect,
  createSqliteDialect,
  type SqlDialect,
} from "../index";
import { SqlAnalyticsStore, SqlAuthUserStore } from "../store";

type DialectTarget = {
  name: string;
  setup: () => Promise<{ dialect: SqlDialect; cleanup: () => Promise<void> }>;
};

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
      const port = typeof addr === "object" && addr ? addr.port : 55432;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function dropDatabaseIfExists(adminDialect: SqlDialect, dbName: string): Promise<void> {
  try {
    await adminDialect.execute(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  } catch {
    await adminDialect.execute(`DROP DATABASE IF EXISTS "${dbName}"`);
  }
}

function sha256DigestBytes(websiteId: string, visitorId: string): Uint8Array {
  return new Uint8Array(
    createHash("sha256").update(`df:${websiteId}:${visitorId.toLowerCase()}`).digest(),
  );
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

const targets: DialectTarget[] = [
  {
    name: "sqlite (bun:sqlite)",
    setup: async () => {
      const dialect = createSqliteDialect({ filename: ":memory:", runtime: "bun" });
      await dialect.ensureSchema({ includeAuthUsers: true });
      return {
        dialect,
        cleanup: async () => {
          await dialect.close();
        },
      };
    },
  },
  {
    name: "libsql (@libsql/client)",
    setup: async () => {
      const dialect = await createLibsqlDialect({ url: ":memory:" });
      await dialect.ensureSchema({ includeAuthUsers: true });
      return {
        dialect,
        cleanup: async () => {
          await dialect.close();
        },
      };
    },
  },
];

const TEST_DB_URL = process.env.TEST_DATABASE_URL?.trim();
const PG_BINS = TEST_DB_URL ? null : resolvePostgresBinaries();

if (TEST_DB_URL || PG_BINS) {
  targets.push({
    name: "postgres",
    setup: async () => {
      if (TEST_DB_URL) {
        const ephemeralDbName = `datafest_test_sql_${process.pid}`;
        const adminDialect = createPostgresDialect({ connectionString: TEST_DB_URL });
        try {
          await dropDatabaseIfExists(adminDialect, ephemeralDbName);
          await adminDialect.execute(`CREATE DATABASE "${ephemeralDbName}"`);
        } finally {
          await adminDialect.close();
        }
        const targetUrl = new URL(TEST_DB_URL);
        targetUrl.pathname = `/${ephemeralDbName}`;
        const dialect = createPostgresDialect({ connectionString: targetUrl.toString() });
        await dialect.ensureSchema({ includeAuthUsers: true });
        return {
          dialect,
          cleanup: async () => {
            try {
              await dialect.close();
            } finally {
              const dropAdmin = createPostgresDialect({ connectionString: TEST_DB_URL });
              try {
                await dropDatabaseIfExists(dropAdmin, ephemeralDbName);
              } finally {
                await dropAdmin.close();
              }
            }
          },
        };
      }

      const pgBins = PG_BINS!;
      const pgPort = await getFreePort();
      const pgDir = mkdtempSync("/tmp/datafest-pg-sql-");
      let started = false;
      try {
        const initRes = Bun.spawnSync(
          [pgBins.initdb, "-D", pgDir, "-U", "postgres", "--auth=trust", "--no-sync"],
          { stdout: "pipe", stderr: "pipe" },
        );
        if (initRes.exitCode !== 0) {
          throw new Error(
            `initdb failed: ${new TextDecoder().decode(initRes.stderr)}`,
          );
        }

        const logFile = path.join(pgDir, "postgres.log");
        const startRes = Bun.spawnSync(
          [
            pgBins.pgCtl,
            "-D",
            pgDir,
            "-l",
            logFile,
            "-w",
            "-o",
            `-p ${pgPort} -k ${pgDir} -h 127.0.0.1`,
            "start",
          ],
          { stdout: "pipe", stderr: "pipe" },
        );
        if (startRes.exitCode !== 0) {
          throw new Error(
            `pg_ctl start failed: ${new TextDecoder().decode(startRes.stderr)}`,
          );
        }
        started = true;

        const dialect = createPostgresDialect({
          connectionString: `postgresql://postgres@127.0.0.1:${pgPort}/postgres`,
        });
        await dialect.ensureSchema({ includeAuthUsers: true });

        return {
          dialect,
          cleanup: async () => {
            try {
              await dialect.close();
            } finally {
              if (started) {
                Bun.spawnSync([pgBins.pgCtl, "-D", pgDir, "-m", "immediate", "stop"], {
                  stdout: "pipe",
                  stderr: "pipe",
                });
              }
              rmSync(pgDir, { recursive: true, force: true });
            }
          },
        };
      } catch (err) {
        if (started) {
          Bun.spawnSync([pgBins.pgCtl, "-D", pgDir, "-m", "immediate", "stop"], {
            stdout: "pipe",
            stderr: "pipe",
          });
        }
        rmSync(pgDir, { recursive: true, force: true });
        throw err;
      }
    },
  });
}

for (const target of targets) {
  describe(`AnalyticsStore & AuthUserStore parity on ${target.name}`, () => {
    let dialect!: SqlDialect;
    let store!: SqlAnalyticsStore;
    let authUsers!: SqlAuthUserStore;
    let cleanup!: () => Promise<void>;

    beforeAll(async () => {
      const env = await target.setup();
      dialect = env.dialect;
      cleanup = env.cleanup;
      store = new SqlAnalyticsStore(dialect);
      authUsers = new SqlAuthUserStore(dialect);
    });

    afterAll(async () => {
      if (cleanup) await cleanup();
    });

    test("verifies all 16 mandatory tables, auth_users, canonical indexes, and ping()", async () => {
      const ping = await store.ping();
      expect(ping.ok).toBe(true);

      if (dialect.flavor === "sqlite") {
        const tables = await dialect.queryAll<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        );
        const names = new Set(tables.map((t) => t.name));
        for (const tbl of MANDATORY_TABLE_NAMES) expect(names.has(tbl)).toBe(true);
        expect(names.has("auth_users")).toBe(true);

        const indexes = await dialect.queryAll<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'index'",
        );
        const idxNames = new Set(indexes.map((i) => i.name));
        for (const expectedIdx of [
          "idx_deliveries_by_site_dedup",
          "idx_visitors_by_site_import_run",
          "idx_visitor_sessions_by_site_import_run",
          "idx_events_by_site_import_run",
          "idx_events_by_site_received",
          "idx_daily_rollups_by_site_import_run",
          "idx_event_contexts_by_site_visitor_received",
          "idx_deliveries_by_site_alert_status",
          "idx_deliveries_by_site_kind_status",
          "idx_daily_rollups_by_site_rollup_key",
          "idx_alerts_by_site_archived",
        ]) {
          expect(idxNames.has(expectedIdx)).toBe(true);
        }
      } else {
        const tables = await dialect.queryAll<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
        );
        const names = new Set(tables.map((t) => t.tablename));
        for (const tbl of MANDATORY_TABLE_NAMES) expect(names.has(tbl)).toBe(true);
        expect(names.has("auth_users")).toBe(true);

        const indexes = await dialect.queryAll<{ indexname: string }>(
          "SELECT indexname FROM pg_indexes WHERE schemaname = 'public'",
        );
        const idxNames = new Set(indexes.map((i) => i.indexname));
        expect(idxNames.has("idx_deliveries_by_site_dedup")).toBe(true);
        expect(idxNames.has("idx_events_metadata_gin")).toBe(true);
        expect(idxNames.has("idx_events_dimensions_gin")).toBe(true);
      }
    });

    test("websites, members, invitations, tokens, CAS bot rotation, and OAuth reuse cascade", async () => {
      const owner = await authUsers.upsertAuthUser({
        email: "Owner@Example.test",
        name: "Owner One",
        passwordHash: "scrypt$abc$def",
      });
      expect(owner.email).toBe("owner@example.test");
      expect((await authUsers.getAuthUserById(owner.id))?.email).toBe("owner@example.test");

      const site = await store.createWebsite({
        ownerUserId: owner.id,
        domain: "App.Example.Test",
        name: "App",
        timezone: "UTC",
        currency: "USD",
      });
      expect(site.domain).toBe("app.example.test");
      expect((await store.getWebsiteByTrackingId(site.trackingId))?.websiteId).toBe(site.websiteId);
      expect((await store.getWebsiteByDomain("app.example.test"))?.websiteId).toBe(site.websiteId);

      const updatedSite = await store.updateWebsite(
        site.websiteId,
        { publicShareSlug: "public-app", isPublicDashboardEnabled: true },
        0,
      );
      expect(updatedSite.preferencesRevision).toBe(1);
      expect((await store.getWebsiteBySlug("public-app"))?.websiteId).toBe(site.websiteId);
      await expect(
        store.updateWebsite(site.websiteId, { name: "Stale" }, 0),
      ).rejects.toThrow();

      const now = Date.now();
      const nullExpiryHash = "inv_hash_null_exp";
      await store.upsertWebsiteMember({
        websiteId: site.websiteId,
        email: "nullexp@example.test",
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
          nowMs: now + 1000,
        }),
      ).toBeNull();

      const zeroExpiryHash = "inv_hash_zero_exp";
      await store.upsertWebsiteMember({
        websiteId: site.websiteId,
        email: "zeroexp@example.test",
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
          nowMs: now + 1000,
        }),
      ).toBeNull();

      const inviteHash = "inv_hash_001";
      await store.upsertWebsiteMember({
        websiteId: site.websiteId,
        email: "Member@Example.test",
        role: "member",
        status: "pending",
        invitedByUserId: owner.id,
        invitationTokenHash: inviteHash,
        invitationExpiresAt: now + 60_000,
      });
      expect((await store.findWebsiteInvitationByTokenHash(inviteHash))?.email).toBe(
        "member@example.test",
      );

      const memberUser = await authUsers.upsertAuthUser({
        email: "member@example.test",
        name: "Member One",
        passwordHash: "scrypt$111$222",
      });
      const activated = await store.activateWebsiteInvitation({
        tokenHash: inviteHash,
        userId: memberUser.id,
        nowMs: now + 1000,
      });
      expect(activated?.status).toBe("active");
      expect(activated?.userId).toBe(memberUser.id);
      expect((await store.listWebsitesForUser(memberUser.id)).map((w) => w.role)).toEqual(["member"]);

      const r1 = await store.rotateBotTrafficToken(site.websiteId, {
        expectedRevision: 0,
        previousDigest: null,
        digest: "bot_digest_1",
        displayToken: "dfst_b_...1",
        createdAt: now,
        createdByUserId: owner.id,
      });
      expect(r1).toEqual({ status: "rotated", revision: 1 });

      const conflictRev = await store.rotateBotTrafficToken(site.websiteId, {
        expectedRevision: 0,
        previousDigest: "bot_digest_1",
        digest: "bot_digest_2",
        displayToken: "dfst_b_...2",
        createdAt: now + 10,
        createdByUserId: owner.id,
      });
      expect(conflictRev).toEqual({ status: "conflict" });

      const conflictDigest = await store.rotateBotTrafficToken(site.websiteId, {
        expectedRevision: 1,
        previousDigest: "wrong_digest",
        digest: "bot_digest_2",
        displayToken: "dfst_b_...2",
        createdAt: now + 10,
        createdByUserId: owner.id,
      });
      expect(conflictDigest).toEqual({ status: "conflict" });

      const oauthToken = await store.createApiToken({
        ownerUserId: owner.id,
        createdByUserId: owner.id,
        oauthConsentId: "consent_1",
        scope: "account",
        websiteIds: [site.websiteId],
        permissions: ["analytics:read"],
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_...abc",
        digest: "tok_digest_oauth",
      });

      const rl1 = await store.consumeRateLimitBucket("ip:1.2.3.4", 2, 60_000, now);
      const rl2 = await store.consumeRateLimitBucket("ip:1.2.3.4", 2, 60_000, now + 100);
      const rl3 = await store.consumeRateLimitBucket("ip:1.2.3.4", 2, 60_000, now + 200);
      expect(rl1.allowed).toBe(true);
      expect(rl2.allowed).toBe(true);
      expect(rl3.allowed).toBe(false);

      await store.saveAuthSession({
        userId: owner.id,
        kind: "oauth_code",
        tokenHash: "code_hash_1",
        clientId: "client_1",
        consentId: "consent_1",
        tokenFamilyId: "fam_1",
        expiresAt: now + 60_000,
      });
      const codeUse1 = await store.consumeOAuthCode("code_hash_1", now + 100);
      expect(codeUse1.status).toBe("ok");
      const codeUse2 = await store.consumeOAuthCode("code_hash_1", now + 200);
      expect(codeUse2.status).toBe("consumed_reuse");
      const revokedToken = await store.findApiTokenByDigest(oauthToken.digest);
      expect(revokedToken?.active).toBe(false);

      const idem1 = await store.recordOAuthWriteIdempotency({
        userId: owner.id,
        clientId: "client_1",
        consentId: "consent_2",
        idempotencyKey: "idem_k_1",
        argsHash: "args_a",
        cachedResultJson: '{"ok":true}',
        expiresAt: now + 86_400_000,
        nowMs: now,
      });
      expect(idem1.status).toBe("recorded");
      const idemReplay = await store.recordOAuthWriteIdempotency({
        userId: owner.id,
        clientId: "client_1",
        consentId: "consent_2",
        idempotencyKey: "idem_k_1",
        argsHash: "args_a",
        cachedResultJson: '{"ok":true}',
        expiresAt: now + 86_400_000,
        nowMs: now + 50,
      });
      expect(idemReplay.status).toBe("replay");
      const idemConflict = await store.recordOAuthWriteIdempotency({
        userId: owner.id,
        clientId: "client_1",
        consentId: "consent_2",
        idempotencyKey: "idem_k_1",
        argsHash: "args_b",
        cachedResultJson: '{"ok":false}',
        expiresAt: now + 86_400_000,
        nowMs: now + 100,
      });
      expect(idemConflict.status).toBe("conflict");
    });

    test("monotonic asOf isolation across context repairs, visitor reassignment, soft deletes & 32-repair cap", async () => {
      const site = await store.createWebsite({
        ownerUserId: "user_asof",
        domain: "asof.example.test",
        timezone: "UTC",
        currency: "USD",
      });

      const baseTime = Date.UTC(2026, 4, 10, 12, 0, 0);

      const batch1 = await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "srv_goal_1",
            kind: "goal",
            name: "lead_created",
            occurredAt: baseTime + 100,
            receivedAt: baseTime + 1000,
            visitorId: "v_pre",
            requestedSessionId: "s_repair",
            hostname: "asof.example.test",
            channel: "Direct",
            entryContext: "limited",
            source: "public_api",
            metadataJson: JSON.stringify({ "plan-tier": "starter" }),
          },
          {
            eventKey: "pv_early",
            kind: "pageview",
            occurredAt: baseTime + 50,
            receivedAt: baseTime + 1000,
            visitorId: "v_pre",
            sessionId: "s_early",
            visitOrdinal: 1,
            hostname: "asof.example.test",
            path: "/landing",
            channel: "Organic search",
            dimensionsJson: JSON.stringify({ country: "US", browser: "Chrome" }),
            entryContext: "complete",
            source: "browser",
          },
        ],
      });
      expect(batch1.accepted).toBe(2);

      const dupBatch = await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "pv_early",
            kind: "pageview",
            occurredAt: baseTime + 50,
            receivedAt: baseTime + 1200,
            visitorId: "v_pre",
            sessionId: "s_early",
            path: "/landing",
            source: "browser",
          },
        ],
      });
      expect(dupBatch.duplicates).toBe(1);
      expect(dupBatch.accepted).toBe(0);

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "pv_repair_trigger",
            kind: "pageview",
            occurredAt: baseTime + 200,
            receivedAt: baseTime + 2000,
            visitorId: "v_pre",
            sessionId: "s_repair",
            visitOrdinal: 2,
            hostname: "asof.example.test",
            path: "/pricing",
            referrer: "https://ads.example.test/click",
            channel: "Paid search",
            attributionJson: JSON.stringify({ utm_source: "google", utm_medium: "cpc" }),
            dimensionsJson: JSON.stringify({ country: "CA", browser: "Safari" }),
            entryContext: "complete",
            source: "browser",
          },
        ],
      });

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "cap_repaired",
        paymentProvider: "stripe",
        paymentId: "pi_100",
        kind: "capture",
        occurredAt: baseTime + 300,
        receivedAt: baseTime + 3000,
        amountMinor: 4900,
        currency: "USD",
        siteAmountMinor: 4900,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: baseTime + 300,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
        attribution: {
          visitorId: "v_old_owner",
          sessionId: "s_early",
          channel: "Organic search",
          dimensionsJson: JSON.stringify({ country: "US" }),
        },
      });

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "cap_repaired",
        paymentProvider: "stripe",
        paymentId: "pi_100",
        kind: "capture",
        occurredAt: baseTime + 300,
        receivedAt: baseTime + 4000,
        amountMinor: 4900,
        currency: "USD",
        siteAmountMinor: 4900,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: baseTime + 300,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          visitorId: "v_new_owner",
          sessionId: "s_early",
          channel: "Organic search",
          dimensionsJson: JSON.stringify({ country: "US" }),
        },
      });

      await store.linkVisitorToExternalUser({
        websiteId: site.websiteId,
        visitorId: "v_pre",
        externalUserId: "acct_future",
        profileId: "prof_future",
        traitName: "Future Name",
        traitsJson: JSON.stringify({ tier: "enterprise" }),
        nowMs: baseTime + 5000,
      });

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "pv_future_5000",
            kind: "pageview",
            occurredAt: baseTime + 400,
            receivedAt: baseTime + 5000,
            visitorId: "v_pre",
            sessionId: "s_future",
            visitOrdinal: 3,
            hostname: "asof.example.test",
            path: "/dashboard",
            channel: "Direct",
            source: "browser",
          },
        ],
      });

      await store.softDeleteGoals({
        websiteId: site.websiteId,
        visitorId: "v_pre",
        name: "lead_created",
        deletedAt: baseTime + 5000,
      });

      const replayDeleted = await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "srv_goal_1",
            kind: "goal",
            name: "lead_created",
            occurredAt: baseTime + 100,
            receivedAt: baseTime + 5500,
            visitorId: "v_pre",
            source: "public_api",
          },
        ],
      });
      expect(replayDeleted.tombstonedSkipped).toBe(1);

      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "site_day",
          dateKey: "2026-05-10",
          startAt: baseTime - 12 * 3_600_000,
          endAtExclusive: baseTime + 12 * 3_600_000,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "site",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({
            visitors: 9999,
            newVisitors: 9999,
            returningVisitors: 0,
            customers: 999,
            sessions: 9999,
            pageviews: 9999,
            bounces: 0,
            durationMsSum: 0,
            payments: 999,
            renewalPayments: 0,
            grossMinor: 9999999,
            refundsMinor: 0,
            renewalMinor: 0,
            renewalRefundsMinor: 0,
            adSpendMinor: 0,
            clicks: 0,
            impressions: 0,
            crawlerCount: 0,
          }),
          updatedAt: baseTime + 6000,
        },
      ]);

      const snap1500 = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: baseTime - 12 * 3_600_000,
        endAtExclusive: baseTime + 12 * 3_600_000,
        timezone: "UTC",
        currency: "USD",
        asOf: baseTime + 1500,
        fields: ["channel"],
      });
      expect(snap1500.summary.visitors).toBe(1);
      expect(snap1500.summary.pageviews).toBe(1);
      expect(snap1500.summary.payments).toBe(0);
      expect(snap1500.summary.grossMinor).toBe(0);
      expect(snap1500.breakdowns.channel?.find((c) => c.value === "Paid search")).toBeUndefined();
      expect(snap1500.breakdowns.channel?.find((c) => c.value === "Direct")?.events).toBe(1);

      const visitorsAt1500 = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: baseTime - 12 * 3_600_000,
        endAtExclusive: baseTime + 12 * 3_600_000,
        timezone: "UTC",
        currency: "USD",
        asOf: baseTime + 1500,
        limit: 50,
        offset: 0,
      });
      const vPre1500 = visitorsAt1500.rows.find((v) => v.visitorId === "v_pre");
      expect(vPre1500).toBeDefined();
      expect(vPre1500?.externalUserId).toBeNull();
      expect(vPre1500?.identifiedAt).toBeNull();
      expect(vPre1500?.visitCount).toBe(1);
      expect(vPre1500?.goalsCount).toBe(1);

      const snap3500 = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: baseTime - 12 * 3_600_000,
        endAtExclusive: baseTime + 12 * 3_600_000,
        timezone: "UTC",
        currency: "USD",
        asOf: baseTime + 3500,
        fields: ["channel"],
      });
      expect(snap3500.summary.payments).toBe(0);
      expect(snap3500.summary.visitors).toBe(2);
      expect(snap3500.breakdowns.channel?.find((c) => c.value === "Paid search")?.events).toBe(2);

      const tlOldAt3500 = await store.queryVisitorTimelines(
        site.websiteId,
        ["v_old_owner", "v_new_owner"],
        { asOf: baseTime + 3500 },
      );
      expect(tlOldAt3500["v_old_owner"].events.map((e) => e.eventKey)).toEqual(["cap_repaired"]);
      expect(tlOldAt3500["v_new_owner"].events).toEqual([]);

      const actOldAt3500 = await store.queryVisitorActivity(site.websiteId, {
        visitorId: "v_old_owner",
        startAt: baseTime - 12 * 3_600_000,
        endAtExclusive: baseTime + 12 * 3_600_000,
        timezone: "UTC",
        asOf: baseTime + 3500,
      });
      expect(actOldAt3500.days.reduce((s, d) => s + d.events, 0)).toBe(1);

      const tlAt4500 = await store.queryVisitorTimelines(
        site.websiteId,
        ["v_old_owner", "v_new_owner"],
        { asOf: baseTime + 4500 },
      );
      expect(tlAt4500["v_old_owner"].events).toEqual([]);
      expect(tlAt4500["v_new_owner"].events.map((e) => e.eventKey)).toEqual(["cap_repaired"]);

      const snap5500 = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: baseTime - 12 * 3_600_000,
        endAtExclusive: baseTime + 12 * 3_600_000,
        timezone: "UTC",
        currency: "USD",
        asOf: baseTime + 5500,
      });
      expect(snap5500.summary.payments).toBe(1);
      expect(snap5500.summary.grossMinor).toBe(4900);

      const visitorsAt5500 = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: baseTime - 12 * 3_600_000,
        endAtExclusive: baseTime + 12 * 3_600_000,
        timezone: "UTC",
        currency: "USD",
        asOf: baseTime + 5500,
        limit: 50,
        offset: 0,
      });
      const vPre5500 = visitorsAt5500.rows.find((v) => v.visitorId === "v_pre");
      expect(vPre5500?.externalUserId).toBe("acct_future");
      expect(vPre5500?.goalsCount).toBe(0);
      expect(vPre5500?.visitCount).toBe(3);

      for (let seq = 1; seq <= 34; seq++) {
        await store.reconcileCapture({
          websiteId: site.websiteId,
          eventKey: "cap_max_repairs",
          paymentProvider: "stripe",
          paymentId: "pi_max_32",
          kind: "capture",
          occurredAt: baseTime + 350,
          receivedAt: baseTime + 3500 + seq,
          amountMinor: 1000,
          currency: "USD",
          siteAmountMinor: 1000,
          siteCurrency: "USD",
          fxRateMicros: 1_000_000,
          fxAt: baseTime + 350,
          isRenewal: false,
          isFreeTrial: false,
          conversionEligible: seq % 2 === 1,
          attribution: { visitorId: "v_max_rep" },
        });
      }
      const seqCountRow = await dialect.queryOne<{ cnt: unknown }>(
        "SELECT COUNT(*) AS cnt FROM event_contexts WHERE website_id = ? AND event_key = 'cap_max_repairs'",
        [site.websiteId],
      );
      expect(Number(seqCountRow?.cnt)).toBe(33);
      const delCap = await store.softDeletePayments({
        websiteId: site.websiteId,
        paymentId: "pi_max_32",
        deletedAt: baseTime + 9000,
      });
      expect(delCap.deletedCount).toBe(1);

      await expect(
        store.linkVisitorToExternalUser({
          websiteId: site.websiteId,
          visitorId: "v_pre",
          externalUserId: "acct_other",
          profileId: "prof_other",
          nowMs: baseTime + 6000,
        }),
      ).rejects.toThrow(VisitorOwnershipConflictError);
    });

    test("same-event-row cohorts, hyphenated SQLite json_extract, FX unmappedCurrencyDays, archive FX & sharded audience_hashes", async () => {
      const site = await store.createWebsite({
        ownerUserId: "user_fx",
        domain: "fx.example.test",
        timezone: "UTC",
        currency: "USD",
      });

      const dayStart = Date.UTC(2026, 6, 1, 0, 0, 0);
      const dayEnd = Date.UTC(2026, 6, 2, 0, 0, 0);

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "c1_pv",
            kind: "pageview",
            occurredAt: dayStart + 1000,
            receivedAt: dayStart + 1000,
            visitorId: "v_mismatch",
            sessionId: "s_m1",
            visitOrdinal: 1,
            path: "/pricing",
            source: "browser",
          },
          {
            eventKey: "c1_g1",
            kind: "goal",
            name: "signup",
            occurredAt: dayStart + 2000,
            receivedAt: dayStart + 2000,
            visitorId: "v_mismatch",
            sessionId: "s_m1",
            metadataJson: JSON.stringify({ "plan-tier": "free" }),
            source: "public_api",
          },
          {
            eventKey: "c1_g2",
            kind: "goal",
            name: "upgrade",
            occurredAt: dayStart + 3000,
            receivedAt: dayStart + 3000,
            visitorId: "v_mismatch",
            sessionId: "s_m1",
            metadataJson: JSON.stringify({ "plan-tier": "pro" }),
            source: "public_api",
          },
          {
            eventKey: "c2_pv",
            kind: "pageview",
            occurredAt: dayStart + 4000,
            receivedAt: dayStart + 4000,
            visitorId: "v_match",
            sessionId: "s_m2",
            visitOrdinal: 1,
            path: "/pricing",
            source: "browser",
          },
          {
            eventKey: "c2_g1",
            kind: "goal",
            name: "signup",
            occurredAt: dayStart + 5000,
            receivedAt: dayStart + 5000,
            visitorId: "v_match",
            sessionId: "s_m2",
            metadataJson: JSON.stringify({ "plan-tier": "pro" }),
            source: "public_api",
          },
          {
            eventKey: "c2_cap_eur",
            kind: "capture",
            occurredAt: dayStart + 6000,
            receivedAt: dayStart + 6000,
            visitorId: "v_match",
            sessionId: "s_m2",
            paymentProvider: "stripe",
            paymentId: "pi_eur_1",
            amountMinor: 10000,
            currency: "EUR",
            siteAmountMinor: 10000,
            siteCurrency: "EUR",
            fxRateMicros: 1_000_000,
            fxAt: dayStart + 6000,
            conversionEligible: true,
            source: "payment_webhook",
          },
        ],
      });

      const cohortMismatch = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: dayStart,
        endAtExclusive: dayEnd,
        timezone: "UTC",
        currency: "USD",
        filters: [
          { key: "goal", operator: "is", value: "signup" },
          { key: "metadata.plan-tier", operator: "is", value: "pro" },
        ],
      });
      expect(cohortMismatch.summary.visitors).toBe(1);
      expect(cohortMismatch.summary.goalVisitors).toBe(1);
      expect(cohortMismatch.summary.goalCompletions).toBe(1);
      expect(cohortMismatch.unmappedCurrencyDays).toEqual([
        { currency: "EUR", dateKey: "2026-07-01" },
      ]);

      const cohortWithFx = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: dayStart,
        endAtExclusive: dayEnd,
        timezone: "UTC",
        currency: "USD",
        filters: [
          { key: "goal", operator: "is", value: "signup" },
          { key: "metadata.plan-tier", operator: "is", value: "pro" },
        ],
        fxRatesByCurrencyDay: { "EUR:2026-07-01": 1_100_000 },
      });
      expect(cohortWithFx.summary.grossMinor).toBe(11_000);
      expect(cohortWithFx.unmappedCurrencyDays).toBeUndefined();

      const visPass1 = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: dayStart,
        endAtExclusive: dayEnd,
        timezone: "UTC",
        currency: "USD",
        completedGoal: "signup",
        isCustomer: true,
        limit: 50,
        offset: 0,
      });
      expect(visPass1.unmappedCurrencyDays).toEqual([
        { currency: "EUR", dateKey: "2026-07-01" },
      ]);

      const visPass2 = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: dayStart,
        endAtExclusive: dayEnd,
        timezone: "UTC",
        currency: "USD",
        completedGoal: "signup",
        isCustomer: true,
        limit: 50,
        offset: 0,
        fxRatesByCurrencyDay: { "EUR:2026-07-01": 1_100_000 },
      });
      expect(visPass2.rows).toHaveLength(1);
      expect(visPass2.rows[0].visitorId).toBe("v_match");
      expect(visPass2.rows[0].revenueMinor).toBe(11_000);
      expect(visPass2.unmappedCurrencyDays).toBeUndefined();

      const goalProps = await store.queryGoalProperties({
        websiteId: site.websiteId,
        eventName: "signup",
        propertyName: "plan-tier",
        startAt: dayStart,
        endAtExclusive: dayEnd,
        timezone: "UTC",
        limit: 10,
        offset: 0,
      });
      expect(goalProps.rows).toEqual([
        { key: "free", completions: 1, visitors: 1 },
        { key: "pro", completions: 1, visitors: 1 },
      ]);

      const archStart = Date.UTC(2026, 5, 1, 0, 0, 0);
      const archEnd = Date.UTC(2026, 5, 2, 0, 0, 0);
      const archMetrics = JSON.stringify({
        visitors: 3,
        newVisitors: 2,
        returningVisitors: 1,
        customers: 1,
        sessions: 4,
        pageviews: 10,
        bounces: 1,
        durationMsSum: 20_000,
        payments: 1,
        renewalPayments: 0,
        grossMinor: 10_000,
        refundsMinor: 0,
        renewalMinor: 0,
        renewalRefundsMinor: 0,
        adSpendMinor: 0,
        clicks: 0,
        impressions: 0,
        crawlerCount: 0,
      });

      const d1 = sha256DigestBytes(site.websiteId, "arch_v1");
      const d2 = sha256DigestBytes(site.websiteId, "arch_v2");
      const d3 = sha256DigestBytes(site.websiteId, "arch_v3");
      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "archive_period",
          dateKey: "2026-06-01",
          startDateKey: "2026-06-01",
          endDateKey: "2026-06-02",
          startAt: archStart,
          endAtExclusive: archEnd,
          timezone: "UTC",
          siteCurrency: "EUR",
          archiveCurrency: "EUR",
          archiveMetricsJson: archMetrics,
          dimensionKey: "period",
          dimensionValue: "day",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: archMetrics,
          importRunId: "imp_arch",
          updatedAt: archEnd,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-06-01",
          startDateKey: "2026-06-01",
          endDateKey: "2026-06-02",
          startAt: archStart,
          endAtExclusive: archEnd,
          timezone: "UTC",
          siteCurrency: "EUR",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: concatBytes([d1, d2]),
          importRunId: "imp_arch",
          updatedAt: archEnd,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-06-01",
          startDateKey: "2026-06-01",
          endDateKey: "2026-06-02",
          startAt: archStart,
          endAtExclusive: archEnd,
          timezone: "UTC",
          siteCurrency: "EUR",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 1,
          metricsJson: "{}",
          blobBytes: d3,
          importRunId: "imp_arch",
          updatedAt: archEnd,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-06-01",
          startDateKey: "2026-06-01",
          endDateKey: "2026-06-02",
          startAt: archStart,
          endAtExclusive: archEnd,
          timezone: "UTC",
          siteCurrency: "EUR",
          dimensionKey: "customer",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: d1,
          importRunId: "imp_arch",
          updatedAt: archEnd,
        },
      ]);

      const archJpy = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: Date.UTC(2026, 5, 1, 4, 0, 0),
        endAtExclusive: Date.UTC(2026, 5, 2, 4, 0, 0),
        timezone: "America/New_York",
        currency: "JPY",
        fxRatesByCurrencyDay: { "EUR:2026-06-01": 165_000_000 },
      });
      expect(archJpy.coverage).toEqual({ complete: true, visitorDedup: "exact" });
      expect(archJpy.summary.visitors).toBe(3);
      expect(archJpy.summary.customers).toBe(1);
      expect(archJpy.summary.grossMinor).toBe(16_500);
    });

    test("alerts, archivedAt cap exclusion, O(1) delivery counters, funnels, bot traffic & deleteImportRunData", async () => {
      const site = await store.createWebsite({
        ownerUserId: "user_ops",
        domain: "ops.example.test",
        timezone: "UTC",
        currency: "USD",
      });

      const alert = await store.saveAlert({
        websiteId: site.websiteId,
        alertId: "alert_1",
        name: "Big Sale",
        trigger: "capture",
        destinationType: "webhook",
        webhookUrl: "https://hooks.example.test/df",
        message: "New sale",
        enabled: true,
      });

      const d1 = await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        dedupKey: "alert:alert_1:evt_1",
        kind: "alert",
        alertId: alert.alertId,
        alertName: alert.name,
        eventKey: "evt_1",
        recipient: "https://hooks.example.test/df",
        subject: "Sale",
        body: "New sale",
        status: "pending",
        triggeredAt: 1000,
      });
      expect(d1.inserted).toBe(true);
      const d1Dup = await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        dedupKey: "alert:alert_1:evt_1",
        kind: "alert",
        alertId: alert.alertId,
        alertName: alert.name,
        eventKey: "evt_1",
        recipient: "https://hooks.example.test/df",
        subject: "Sale",
        body: "New sale",
        status: "pending",
        triggeredAt: 1000,
      });
      expect(d1Dup.inserted).toBe(false);

      await store.updateDeliveryStatus(d1.delivery.id, "sent", { providerMessageId: "msg_1" });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        dedupKey: "alert:alert_1:evt_2",
        kind: "alert",
        alertId: alert.alertId,
        alertName: alert.name,
        eventKey: "evt_2",
        recipient: "https://hooks.example.test/df",
        subject: "Sale 2",
        body: "New sale 2",
        status: "failed",
        triggeredAt: 2000,
      });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        dedupKey: "weekly:2026-W20:ops@example.test",
        kind: "weekly_report",
        recipient: "ops@example.test",
        subject: "Weekly",
        body: "Summary",
        status: "sent",
        triggeredAt: 3000,
      });

      await store.deleteAlert(site.websiteId, alert.alertId);
      expect(await store.listAlerts(site.websiteId)).toEqual([]);

      const delivAlert = await store.listDeliveries({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        limit: 1,
      });
      expect(delivAlert.rows).toHaveLength(1);
      expect(delivAlert.hasMore).toBe(true);
      expect(delivAlert.counts).toEqual({ sent: 1, failed: 1, total: 2 });

      const delivSite = await store.listDeliveries({
        websiteId: site.websiteId,
        limit: 10,
      });
      expect(delivSite.counts).toEqual({ sent: 2, failed: 1, total: 3 });

      const t0 = Date.UTC(2026, 7, 1, 10, 0, 0);
      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "imp_pv_1",
            kind: "pageview",
            occurredAt: t0,
            receivedAt: t0,
            visitorId: "v_imp_only",
            sessionId: "s_imp_1",
            path: "/home",
            source: "import",
            importRunId: "run_1",
          },
          {
            eventKey: "nat_pv_1",
            kind: "pageview",
            occurredAt: t0 + 1000,
            receivedAt: t0 + 1000,
            visitorId: "v_mixed",
            sessionId: "s_nat_1",
            path: "/pricing",
            source: "browser",
          },
          {
            eventKey: "bot_1",
            kind: "crawler",
            occurredAt: t0 + 2000,
            receivedAt: t0 + 2000,
            hostname: "ops.example.test",
            path: "/docs/api",
            metadataJson: JSON.stringify({
              company: "OpenAI",
              agent: "GPTBot",
              crawlerId: "GPTBot",
              category: "training",
              verification: "ip_verified",
              statusCode: 200,
            }),
            source: "crawler",
          },
        ],
      });

      const botRes = await store.queryBotTraffic({
        websiteId: site.websiteId,
        startAt: t0,
        endAtExclusive: t0 + 86_400_000,
        timezone: "UTC",
        interval: "day",
        pageSearch: "/docs/*",
      });
      expect(botRes.summary.requestCount).toBe(1);
      expect(botRes.summary.trainingRequests).toBe(1);
      expect(botRes.summary.ipVerifiedRequests).toBe(1);
      expect(botRes.pages[0]?.path).toBe("/docs/api");

      const cleaned = await store.deleteImportRunData(site.websiteId, "run_1");
      expect(cleaned.deletedEvents).toBe(1);
      expect(cleaned.deletedSessions).toBe(1);
      expect(cleaned.deletedVisitors).toBe(1);
      expect(await store.getVisitor(site.websiteId, "v_imp_only")).toBeNull();
      expect(await store.getVisitor(site.websiteId, "v_mixed")).not.toBeNull();

      const funnel = await store.saveFunnel({
        websiteId: site.websiteId,
        funnelId: "550e8400-e29b-41d4-a716-446655440000",
        name: "Mobile Paywall",
        slug: "mobile-paywall",
        stepsJson: JSON.stringify([
          { name: "Pricing", kind: "pageview", value: "/pricing" },
          { name: "Pay", kind: "goal", value: "@payment" },
        ]),
      });
      expect(funnel.funnelId).toBe("550e8400-e29b-41d4-a716-446655440000");

      const funnelRes = await store.queryFunnel({
        websiteId: site.websiteId,
        funnelId: funnel.funnelId,
        steps: JSON.parse(funnel.stepsJson),
        startAt: t0,
        endAtExclusive: t0 + 86_400_000,
        timezone: "UTC",
        currency: "USD",
      });
      expect(funnelRes.steps.map((s) => s.visitors)).toEqual([1, 0]);
    });

    test("full method coverage: checkouts, refund matching, dirty_day, nativeOnly invalidation, 25-alert cap, mentions, notes, realtime, integrations, rollups, imports & deleteWebsite", async () => {
      const site = await store.createWebsite({
        ownerUserId: "user_full",
        domain: "full.example.test",
        timezone: "UTC",
        currency: "USD",
      });

      const t0 = Date.UTC(2026, 8, 10, 12, 0, 0);
      await store.updateWebsite(site.websiteId, {
        rollupCompactedBeforeAt: t0 + 86_400_000,
      });

      const lateIngest = await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "full_pv_1",
            kind: "pageview",
            occurredAt: t0,
            receivedAt: t0,
            visitorId: "v_full_1",
            sessionId: "s_full_1",
            visitOrdinal: 1,
            hostname: "full.example.test",
            path: "/landing",
            channel: "Paid social",
            attributionJson: JSON.stringify({ utm_source: "x", utm_medium: "paid_social" }),
            dimensionsJson: JSON.stringify({ country: "GB", browser: "Firefox" }),
            source: "browser",
          },
          {
            eventKey: "full_out_1",
            kind: "outbound",
            occurredAt: t0 + 500,
            receivedAt: t0 + 500,
            visitorId: "v_full_1",
            sessionId: "s_full_1",
            metadataJson: JSON.stringify({ protocol: "https", destination: "docs.example.test/start" }),
            source: "browser",
          },
          {
            eventKey: "full_goal_pub",
            kind: "goal",
            name: "trial_start",
            occurredAt: t0 + 1000,
            receivedAt: t0 + 1000,
            visitorId: "v_full_1",
            sessionId: "s_full_1",
            source: "public_api",
          },
          {
            eventKey: "full_goal_srv",
            kind: "goal",
            name: "trial_start",
            occurredAt: t0 + 1200,
            receivedAt: t0 + 1200,
            visitorId: "v_full_1",
            sessionId: "s_full_1",
            source: "server",
          },
        ],
      });
      expect(lateIngest.dirtyDateKeys).toEqual(["2026-09-10"]);

      const dirtyPage = await store.scanDailyRollupsPage(site.websiteId, {
        kinds: ["dirty_day"],
      });
      expect(dirtyPage.rows).toHaveLength(1);
      expect(dirtyPage.rows[0].dateKey).toBe("2026-09-10");

      const sessBeforeDel = await dialect.queryOne<{ bounced: unknown; goals_count: unknown }>(
        "SELECT bounced, goals_count FROM visitor_sessions WHERE website_id = ? AND session_id = 's_full_1'",
        [site.websiteId],
      );
      expect(Boolean(sessBeforeDel?.bounced)).toBe(false);
      expect(Number(sessBeforeDel?.goals_count)).toBe(2);

      const softDelRes = await store.softDeleteGoals({
        websiteId: site.websiteId,
        visitorId: "v_full_1",
        name: "trial_start",
        deletedAt: t0 + 5000,
      });
      expect(softDelRes.deletedCount).toBe(1);

      const sessAfterDel = await dialect.queryOne<{ goals_count: unknown }>(
        "SELECT goals_count FROM visitor_sessions WHERE website_id = ? AND session_id = 's_full_1'",
        [site.websiteId],
      );
      expect(Number(sessAfterDel?.goals_count)).toBe(1);

      const checkout = await store.createCheckoutSnapshot({
        websiteId: site.websiteId,
        checkoutId: "chk_001",
        externalCheckoutRef: "cs_live_001",
        visitorId: "v_full_1",
        sessionId: "s_full_1",
        channel: "Paid social",
        attributionJson: JSON.stringify({ utm_source: "x" }),
        dimensionsJson: JSON.stringify({ country: "GB" }),
        createdAt: t0 + 2000,
        expiresAt: t0 + 86_400_000,
      });
      expect((await store.findCheckoutSnapshot(site.websiteId, "cs_live_001"))?.checkoutId).toBe(
        checkout.checkoutId,
      );

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "refund:stripe:re_late",
        paymentProvider: "stripe",
        paymentId: "pi_late_match",
        refundId: "re_late",
        kind: "refund",
        occurredAt: t0 + 4000,
        receivedAt: t0 + 4000,
        amountMinor: 1000,
        currency: "USD",
        siteAmountMinor: 1000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: t0 + 4000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
      });

      const capRec = await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "capture:stripe:pi_late_match",
        paymentProvider: "stripe",
        paymentId: "pi_late_match",
        checkoutId: "chk_001",
        kind: "capture",
        occurredAt: t0 + 3000,
        receivedAt: t0 + 6000,
        amountMinor: 4900,
        currency: "USD",
        siteAmountMinor: 4900,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: t0 + 3000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
      });
      expect(capRec.matchedRefunds).toBe(1);

      const repComp = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: t0 - 3_600_000,
        endAtExclusive: t0 + 86_400_000,
        timezone: "UTC",
        currency: "USD",
        fields: ["country", "utm_source", "exitLink"],
        comparison: {
          startAt: t0 - 2 * 86_400_000,
          endAtExclusive: t0 - 86_400_000,
        },
      });
      expect(repComp.comparison?.summary.visitors).toBe(0);
      expect(repComp.breakdowns.country?.[0]?.value).toBe("GB");
      expect(repComp.breakdowns.utm_source?.[0]?.value).toBe("x");
      expect(repComp.breakdowns.exitLink?.[0]?.value).toBe("https://docs.example.test/start");
      expect(repComp.summary.netFlowMinor).toBe(3900);

      const rt = await store.queryRealtimeSnapshot(site.websiteId, t0 - 1000);
      expect(rt.visitors.some((v) => v.id === "v_full_1" && v.paid)).toBe(true);
      expect(rt.events.length).toBeGreaterThanOrEqual(2);

      const mNote = await store.upsertNoteIdempotent({
        websiteId: site.websiteId,
        authorUserId: "user_full",
        source: "manual",
        timestamp: t0 + 100,
        text: "Launch v1",
        idempotencyKey: "note_idem_1",
      });
      expect(mNote.created).toBe(true);
      expect(
        (
          await store.upsertNoteIdempotent({
            websiteId: site.websiteId,
            authorUserId: "user_full",
            source: "manual",
            timestamp: t0 + 100,
            text: "Launch v1",
            idempotencyKey: "note_idem_1",
          })
        ).created,
      ).toBe(false);
      await expect(
        store.upsertNoteIdempotent({
          websiteId: site.websiteId,
          authorUserId: "user_full",
          source: "manual",
          timestamp: t0 + 100,
          text: "Different text",
          idempotencyKey: "note_idem_1",
        }),
      ).rejects.toThrow();

      await store.upsertNoteIdempotent({
        websiteId: site.websiteId,
        authorUserId: "system",
        source: "x",
        externalId: "tweet_1",
        timestamp: t0 + 200,
        text: "Great analytics tool",
        metadataJson: JSON.stringify({ authorHandle: "@dev", relevant: true }),
      });
      const mentions = await store.queryMentions({
        websiteId: site.websiteId,
        platform: "x",
        limit: 10,
        offset: 0,
      });
      expect(mentions.total).toBe(1);
      expect(mentions.relevantTotal).toBe(1);

      for (let i = 0; i < 25; i++) {
        await store.saveAlert({
          websiteId: site.websiteId,
          alertId: `cap_alert_${i}`,
          name: `Alert ${i}`,
          trigger: "goal",
          destinationType: "email",
          recipientsJson: JSON.stringify(["ops@example.test"]),
          message: "Ping",
          enabled: true,
        });
      }
      await expect(
        store.saveAlert({
          websiteId: site.websiteId,
          alertId: "cap_alert_overflow",
          name: "Overflow",
          trigger: "goal",
          destinationType: "email",
          recipientsJson: JSON.stringify(["ops@example.test"]),
          message: "Ping",
          enabled: true,
        }),
      ).rejects.toThrow();
      await store.deleteAlert(site.websiteId, "cap_alert_0");
      await store.saveAlert({
        websiteId: site.websiteId,
        alertId: "cap_alert_replacement",
        name: "Replacement",
        trigger: "goal",
        destinationType: "email",
        recipientsJson: JSON.stringify(["ops@example.test"]),
        message: "Ping",
        enabled: true,
      });

      await store.upsertIntegrationConnection({
        websiteId: site.websiteId,
        provider: "meta_ads",
        category: "source",
        connected: true,
        credentialsEncryptedJson: "v1:k1:iv:tag:ct",
        currency: "USD",
      });
      expect(
        (await store.listIntegrationConnections(site.websiteId, { category: "source" })).length,
      ).toBe(1);

      const dateKey = "2026-09-10";
      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "search_day",
          dateKey,
          startAt: t0,
          endAtExclusive: t0 + 86_400_000,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "/",
          dimensionValue: "web analytics",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ clicks: 40, impressions: 400, position: 3.2 }),
          updatedAt: t0,
        },
        {
          kind: "roas_day",
          dateKey,
          startAt: t0,
          endAtExclusive: t0 + 86_400_000,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "campaign",
          dimensionValue: "cmp_1",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ adSpendMinor: 2500, clicks: 50, impressions: 1000 }),
          importRunId: "imp_keep",
          updatedAt: t0,
        },
      ]);
      const gsc = await store.getSearchConsoleRollups(site.websiteId, {
        startAt: t0,
        endAtExclusive: t0 + 86_400_000,
        timezone: "UTC",
      });
      expect(gsc.rows[0]?.clicks).toBe(40);
      const roas = await store.getRoasRollups(site.websiteId, {
        startAt: t0,
        endAtExclusive: t0 + 86_400_000,
        timezone: "UTC",
        currency: "USD",
      });
      expect(roas.spend[0]?.amountMinor).toBe(2500);

      await store.invalidateSiteRollups(site.websiteId, {
        kinds: ["site_day", "dirty_day", "roas_day"],
        nativeOnly: true,
      });
      expect(
        (await store.scanDailyRollupsPage(site.websiteId, { kinds: ["roas_day"] })).rows,
      ).toHaveLength(1);

      const impRun = await store.createImportRun({
        websiteId: site.websiteId,
        source: "csv",
        startAt: t0,
        endAtExclusive: t0 + 86_400_000,
        timezone: "UTC",
        manifestJson: "{}",
        cursorJson: "{}",
        checksumSha256: "abc",
        statsJson: JSON.stringify({ pages: 1, rows: 10, events: 10, visitors: 5, duplicates: 0 }),
      });
      const impUpd = await store.updateImportRun(impRun.id, {
        status: "complete",
        completedAt: t0 + 100,
      });
      expect(impUpd.status).toBe("complete");
      expect((await store.listImportRuns(site.websiteId)).length).toBe(1);

      const tok = await store.createApiToken({
        ownerUserId: "user_full",
        createdByUserId: "user_full",
        scope: "website",
        websiteId: site.websiteId,
        websiteIds: [site.websiteId],
        permissions: ["analytics:read"],
        keyPrefix: "dfst_k_",
        displayKey: "dfst_k_...1",
        digest: "dig_1",
      });
      const rotated = await store.rotateApiToken(site.websiteId, tok.id, "user_full", {
        keyPrefix: "dfst_k_",
        displayKey: "dfst_k_...2",
        digest: "dig_2",
        rotatedByUserId: "user_full",
        nowMs: t0 + 10,
      });
      expect(rotated?.digest).toBe("dig_2");
      const lim = await store.consumeTokenRateLimit(tok.id, 2, t0);
      expect(lim.remaining).toBe(1);

      await store.saveAuthSession({
        userId: "user_full",
        kind: "oauth_refresh",
        tokenHash: "rt_1",
        clientId: "cl_1",
        consentId: "con_rt",
        tokenFamilyId: "fam_rt",
        expiresAt: t0 + 86_400_000,
      });
      const rtRot = await store.rotateOAuthRefreshToken({
        refreshTokenHash: "rt_1",
        newAccessTokenHash: "at_2",
        newRefreshTokenHash: "rt_2",
        accessExpiresAt: t0 + 3600_000,
        refreshExpiresAt: t0 + 86_400_000,
        nowMs: t0 + 100,
      });
      expect(rtRot.status).toBe("ok");
      const rtReuse = await store.rotateOAuthRefreshToken({
        refreshTokenHash: "rt_1",
        newAccessTokenHash: "at_3",
        newRefreshTokenHash: "rt_3",
        accessExpiresAt: t0 + 3600_000,
        refreshExpiresAt: t0 + 86_400_000,
        nowMs: t0 + 200,
      });
      expect(rtReuse.status).toBe("reused_revoked");

      const delSite = await store.deleteWebsite(site.websiteId);
      expect(delSite.deleted).toBe(true);
      expect(await store.getWebsiteById(site.websiteId)).toBeNull();
    });

    test("cold-start archive blending, archive_breakdown + live merge, and visitorId filter summary", async () => {
      const site = await store.createWebsite({
        ownerUserId: "user_blend",
        domain: "blend.example.test",
        timezone: "UTC",
        currency: "USD",
      });

      const d14 = Date.UTC(2026, 11, 14, 0, 0, 0);
      const d15 = Date.UTC(2026, 11, 15, 0, 0, 0);
      const d16 = Date.UTC(2026, 11, 16, 0, 0, 0);
      const d17 = Date.UTC(2026, 11, 17, 0, 0, 0);
      const d18 = Date.UTC(2026, 11, 18, 0, 0, 0);

      const makeMetrics = (overrides: Record<string, number>) =>
        JSON.stringify({
          visitors: 0,
          newVisitors: 0,
          returningVisitors: 0,
          customers: 0,
          sessions: 0,
          pageviews: 0,
          bounces: 0,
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
          ...overrides,
        });

      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "archive_period",
          dateKey: "2026-12-14",
          startAt: d14,
          endAtExclusive: d15,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: makeMetrics({
            visitors: 180,
            newVisitors: 135,
            returningVisitors: 45,
            customers: 4,
            sessions: 210,
            pageviews: 490,
            bounces: 84,
            durationMsSum: 26_460_000,
            payments: 4,
            grossMinor: 11_600,
          }),
          importRunId: "imp_cold",
          updatedAt: d16,
        },
        {
          kind: "archive_period",
          dateKey: "2026-12-15",
          startAt: d15,
          endAtExclusive: d16,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: makeMetrics({
            visitors: 215,
            newVisitors: 162,
            returningVisitors: 53,
            customers: 6,
            sessions: 252,
            pageviews: 610,
            bounces: 96,
            durationMsSum: 31_752_000,
            payments: 6,
            grossMinor: 20_400,
          }),
          importRunId: "imp_cold",
          updatedAt: d16,
        },
        {
          kind: "archive_period",
          dateKey: "2026-12-16",
          startAt: d16,
          endAtExclusive: d17,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: makeMetrics({
            visitors: 240,
            newVisitors: 180,
            returningVisitors: 60,
            customers: 7,
            sessions: 280,
            pageviews: 680,
            bounces: 105,
            durationMsSum: 35_000_000,
            payments: 7,
            grossMinor: 25_300,
          }),
          importRunId: "imp_cold",
          updatedAt: d16,
        },
        {
          kind: "archive_breakdown",
          dateKey: "2026-12-14",
          startAt: d14,
          endAtExclusive: d15,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "page",
          dimensionValue: "/",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: makeMetrics({
            visitors: 150,
            sessions: 170,
            pageviews: 250,
            bounces: 56,
            durationMsSum: 14_200_000,
          }),
          importRunId: "imp_cold",
          updatedAt: d16,
        },
        {
          kind: "archive_breakdown",
          dateKey: "2026-12-14",
          startAt: d14,
          endAtExclusive: d15,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "page",
          dimensionValue: "/pricing",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: makeMetrics({
            visitors: 78,
            sessions: 88,
            pageviews: 145,
            bounces: 18,
            durationMsSum: 8_100_000,
          }),
          importRunId: "imp_cold",
          updatedAt: d16,
        },
        {
          kind: "archive_breakdown",
          dateKey: "2026-12-14",
          startAt: d14,
          endAtExclusive: d15,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "country",
          dimensionValue: "US",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: makeMetrics({
            visitors: 96,
            customers: 2,
            sessions: 112,
            pageviews: 265,
            payments: 2,
            grossMinor: 6_800,
          }),
          importRunId: "imp_cold",
          updatedAt: d16,
        },
        {
          kind: "archive_breakdown",
          dateKey: "2026-12-14",
          startAt: d14,
          endAtExclusive: d15,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "country",
          dimensionValue: "GB",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: makeMetrics({
            visitors: 48,
            customers: 1,
            sessions: 56,
            pageviews: 130,
            payments: 1,
            grossMinor: 2_900,
          }),
          importRunId: "imp_cold",
          updatedAt: d16,
        },
      ]);

      const v1 = "11111111-1111-4111-8111-111111111111";
      const v2 = "22222222-2222-4222-8222-222222222222";
      const v3 = "33333333-3333-4333-8333-333333333333";
      const v4 = "44444444-4444-4444-8444-444444444444";

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "live_pv_1a",
            kind: "pageview",
            occurredAt: d17 + 1_000,
            receivedAt: d17 + 1_000,
            visitorId: v1,
            sessionId: "s_live_1",
            visitOrdinal: 1,
            path: "/",
            dimensionsJson: JSON.stringify({ country: "US", browser: "Chrome", device: "desktop" }),
            source: "browser",
          },
          {
            eventKey: "live_pv_1b",
            kind: "pageview",
            occurredAt: d17 + 6_000,
            receivedAt: d17 + 6_000,
            visitorId: v1,
            sessionId: "s_live_1",
            visitOrdinal: 1,
            path: "/checkout",
            dimensionsJson: JSON.stringify({ country: "US", browser: "Chrome", device: "desktop" }),
            source: "browser",
          },
          {
            eventKey: "live_goal_1",
            kind: "goal",
            name: "signup_started",
            occurredAt: d17 + 8_000,
            receivedAt: d17 + 8_000,
            visitorId: v1,
            sessionId: "s_live_1",
            path: "/checkout",
            dimensionsJson: JSON.stringify({ country: "US", browser: "Chrome", device: "desktop" }),
            source: "browser",
          },
          {
            eventKey: "live_id_1",
            kind: "identify",
            occurredAt: d17 + 9_000,
            receivedAt: d17 + 9_000,
            visitorId: v1,
            externalUserId: "acct_live_1",
            metadataJson: JSON.stringify({ name: "Live Buyer" }),
            source: "public_api",
          },
          {
            eventKey: "live_pv_2",
            kind: "pageview",
            occurredAt: d17 + 2_000,
            receivedAt: d17 + 2_000,
            visitorId: v2,
            sessionId: "s_live_2",
            visitOrdinal: 1,
            path: "/",
            dimensionsJson: JSON.stringify({ country: "JP", browser: "Safari", device: "mobile" }),
            source: "browser",
          },
          {
            eventKey: "live_pv_3",
            kind: "pageview",
            occurredAt: d17 + 3_000,
            receivedAt: d17 + 3_000,
            visitorId: v3,
            sessionId: "s_live_3",
            visitOrdinal: 1,
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "US", browser: "Chrome", device: "desktop" }),
            source: "browser",
          },
          {
            eventKey: "live_pv_4",
            kind: "pageview",
            occurredAt: d17 + 4_000,
            receivedAt: d17 + 4_000,
            visitorId: v4,
            sessionId: "s_live_4",
            visitOrdinal: 2,
            path: "/",
            dimensionsJson: JSON.stringify({ country: "AU", browser: "Firefox", device: "desktop" }),
            source: "browser",
          },
        ],
      });

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "live_cap_1",
        paymentProvider: "stripe",
        paymentId: "pi_live_1",
        kind: "capture",
        occurredAt: d17 + 10_000,
        receivedAt: d17 + 10_000,
        amountMinor: 4_900,
        currency: "USD",
        siteAmountMinor: 4_900,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d17 + 10_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          visitorId: v1,
          sessionId: "s_live_1",
          dimensionsJson: JSON.stringify({ country: "US", browser: "Chrome", device: "desktop" }),
        },
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "live_cap_2",
        paymentProvider: "stripe",
        paymentId: "pi_live_2",
        kind: "capture",
        occurredAt: d17 + 12_000,
        receivedAt: d17 + 12_000,
        amountMinor: 1_900,
        currency: "USD",
        siteAmountMinor: 1_900,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d17 + 12_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          visitorId: v2,
          sessionId: "s_live_2",
          dimensionsJson: JSON.stringify({ country: "JP", browser: "Safari", device: "mobile" }),
        },
      });

      const blended = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d14,
        endAtExclusive: d18,
        timezone: "UTC",
        currency: "USD",
        interval: "day",
        fields: ["page", "country", "browser", "goal"],
      });

      expect(blended.coverage).toEqual({
        complete: false,
        visitorDedup: "approximate",
        visitorRange: [240, 639],
      });
      expect(blended.summary.visitors).toBe(244);
      expect(blended.summary.newVisitors).toBe(3);
      expect(blended.summary.returningVisitors).toBe(1);
      expect(blended.summary.unknownVisitors).toBe(240);
      expect(blended.summary.customers).toBe(19);
      expect(blended.summary.payments).toBe(19);
      expect(blended.summary.grossMinor).toBe(64_100);
      expect(blended.summary.conversionRatePercent).toBe(7.79);
      expect(blended.summary.revenuePerVisitorMinor).toBe(Math.round(64_100 / 244));
      expect(blended.series.map((pt) => pt.visitors)).toEqual([180, 215, 240, 4]);

      const pageRows = blended.breakdowns.page ?? [];
      expect(pageRows.find((r) => r.value === "/")?.pageviews).toBe(253);
      expect(pageRows.find((r) => r.value === "/")?.visitors).toBe(153);
      expect(pageRows.find((r) => r.value === "/pricing")?.pageviews).toBe(146);
      expect(pageRows.find((r) => r.value === "/checkout")?.pageviews).toBe(1);

      const countryRows = blended.breakdowns.country ?? [];
      expect(countryRows.find((r) => r.value === "US")?.visitors).toBe(98);
      expect(countryRows.find((r) => r.value === "US")?.revenueMinor).toBe(11_700);
      expect(countryRows.find((r) => r.value === "GB")?.visitors).toBe(48);
      expect(countryRows.find((r) => r.value === "JP")?.visitors).toBe(1);
      expect(countryRows.find((r) => r.value === "JP")?.revenueMinor).toBe(1_900);

      const browserRows = blended.breakdowns.browser ?? [];
      expect(browserRows.find((r) => r.value === "Chrome")?.visitors).toBe(2);
      expect(browserRows.find((r) => r.value === "Safari")?.visitors).toBe(1);
      expect(browserRows.find((r) => r.value === "Firefox")?.visitors).toBe(1);

      const goalRows = blended.breakdowns.goal ?? [];
      expect(goalRows.find((r) => r.value === "signup_started")?.visitors).toBe(1);
      expect(goalRows.find((r) => r.value === "@payment")?.payments).toBe(2);

      const visList = await store.queryVisitors({
        websiteId: site.websiteId,
        timezone: "UTC",
        currency: "USD",
        limit: 50,
        offset: 0,
      });
      const listRow = visList.rows.find((r) => r.visitorId === v1);
      expect(listRow).toBeDefined();
      expect(listRow?.pageviews).toBe(2);
      expect(listRow?.goalsCount).toBe(1);
      expect(listRow?.paymentsCount).toBe(1);
      expect(listRow?.revenueMinor).toBe(4_900);

      const filteredVis = await store.queryVisitors({
        websiteId: site.websiteId,
        timezone: "UTC",
        currency: "USD",
        limit: 1,
        offset: 0,
        filters: [{ key: "visitorId", operator: "is", value: v1 }],
      });
      expect(filteredVis.rows).toHaveLength(1);
      expect(filteredVis.rows[0]?.pageviews).toBe(2);
      expect(filteredVis.rows[0]?.goalsCount).toBe(1);
      expect(filteredVis.rows[0]?.paymentsCount).toBe(1);
      expect(filteredVis.rows[0]?.revenueMinor).toBe(4_900);

      const d10 = Date.UTC(2026, 11, 10, 0, 0, 0);
      const d11 = Date.UTC(2026, 11, 11, 0, 0, 0);
      const d12 = Date.UTC(2026, 11, 12, 0, 0, 0);
      const hV1 = sha256DigestBytes(site.websiteId, v1);
      const hV2 = sha256DigestBytes(site.websiteId, v2);

      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "archive_period",
          dateKey: "2026-12-10",
          startAt: d10,
          endAtExclusive: d11,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: makeMetrics({
            visitors: 2,
            newVisitors: 2,
            returningVisitors: 0,
            customers: 1,
            sessions: 2,
            pageviews: 4,
            payments: 1,
            grossMinor: 3_000,
          }),
          importRunId: "imp_exact",
          updatedAt: d11,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-12-10",
          startAt: d10,
          endAtExclusive: d11,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: concatBytes([hV1, hV2]),
          importRunId: "imp_exact",
          updatedAt: d11,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-12-10",
          startAt: d10,
          endAtExclusive: d11,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "customer",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: hV1,
          importRunId: "imp_exact",
          updatedAt: d11,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-12-10",
          startAt: d10,
          endAtExclusive: d11,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "new_visitor",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: concatBytes([hV1, hV2]),
          importRunId: "imp_exact",
          updatedAt: d11,
        },
      ]);

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "exact_ret_v1",
            kind: "pageview",
            occurredAt: d11 + 1_000,
            receivedAt: d11 + 1_000,
            visitorId: v1,
            sessionId: "s_ex_1",
            visitOrdinal: 2,
            path: "/home",
            source: "browser",
          },
          {
            eventKey: "exact_new_v3",
            kind: "pageview",
            occurredAt: d11 + 2_000,
            receivedAt: d11 + 2_000,
            visitorId: v3,
            sessionId: "s_ex_3",
            visitOrdinal: 1,
            path: "/home",
            source: "browser",
          },
        ],
      });

      const exactBlended = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d10,
        endAtExclusive: d12,
        timezone: "UTC",
        currency: "USD",
        interval: "day",
      });
      expect(exactBlended.coverage).toEqual({ complete: true, visitorDedup: "exact" });
      expect(exactBlended.summary.visitors).toBe(3);
      expect(exactBlended.summary.customers).toBe(1);
      expect(exactBlended.summary.newVisitors).toBe(3);
      expect(exactBlended.summary.returningVisitors).toBe(0);
      expect(exactBlended.summary.unknownVisitors).toBe(0);

      const d20 = Date.UTC(2026, 11, 20, 0, 0, 0);
      const d21 = Date.UTC(2026, 11, 21, 0, 0, 0);
      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "archive_breakdown",
          dateKey: "2026-12-20",
          startAt: d20,
          endAtExclusive: d21,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "page",
          dimensionValue: "/docs",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: makeMetrics({
            visitors: 10,
            sessions: 12,
            pageviews: 25,
          }),
          importRunId: "imp_bd_only",
          updatedAt: d20,
        },
      ]);
      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "bd_only_live_docs",
            kind: "pageview",
            occurredAt: d20 + 5_000,
            receivedAt: d20 + 5_000,
            visitorId: v1,
            sessionId: "s_bd_1",
            visitOrdinal: 1,
            path: "/docs",
            source: "browser",
          },
          {
            eventKey: "bd_only_live_new",
            kind: "pageview",
            occurredAt: d20 + 6_000,
            receivedAt: d20 + 6_000,
            visitorId: v2,
            sessionId: "s_bd_2",
            visitOrdinal: 1,
            path: "/changelog",
            source: "browser",
          },
        ],
      });
      const bdOnlyReport = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d20,
        endAtExclusive: d21,
        timezone: "UTC",
        currency: "USD",
        fields: ["page"],
      });
      expect(bdOnlyReport.breakdowns.page?.find((r) => r.value === "/docs")?.pageviews).toBe(26);
      expect(bdOnlyReport.breakdowns.page?.find((r) => r.value === "/docs")?.visitors).toBe(11);
      expect(bdOnlyReport.breakdowns.page?.find((r) => r.value === "/changelog")?.pageviews).toBe(1);
    });

    test("enforces OAuth atomic consume/rotate, goalSeries, firstObservedAt, monotonic eligibility, renewal breakdown filters, and multi-span breakdown dedup", async () => {
      const userCountBefore = await authUsers.countAuthUsers();
      expect(userCountBefore).toBeGreaterThanOrEqual(1);
      const blockedErr = await authUsers
        .createInitialAuthUser({
          email: "late-owner@example.test",
          passwordHash: "scrypt$late$hash",
        })
        .catch((e) => e);
      expect(blockedErr).toBeInstanceOf(Error);
      expect((blockedErr as { status?: number }).status).toBe(403);
      expect((blockedErr as { code?: string }).code).toBe("initial_owner_already_exists");

      const now = Date.UTC(2026, 7, 1, 12, 0, 0);
      const codeOwner = await authUsers.upsertAuthUser({
        email: "oauth-race@example.test",
        passwordHash: "scrypt$race$hash",
      });
      await store.saveAuthSession({
        userId: codeOwner.id,
        kind: "oauth_code",
        tokenHash: "race-code-1",
        clientId: "client-race",
        consentId: "consent-race",
        expiresAt: now + 60_000,
      });
      const codeRace = await Promise.all([
        store.consumeOAuthCode("race-code-1", now + 100),
        store.consumeOAuthCode("race-code-1", now + 100),
      ]);
      expect(codeRace.filter((r) => r.status === "ok")).toHaveLength(1);
      expect(codeRace.filter((r) => r.status === "consumed_reuse")).toHaveLength(1);

      await store.saveAuthSession({
        userId: codeOwner.id,
        kind: "oauth_refresh",
        tokenHash: "race-rt-1",
        clientId: "client-race",
        consentId: "consent-race",
        tokenFamilyId: "fam-race",
        expiresAt: now + 3600_000,
      });
      const rtRace = await Promise.all([
        store.rotateOAuthRefreshToken({
          refreshTokenHash: "race-rt-1",
          newAccessTokenHash: "race-at-a",
          newRefreshTokenHash: "race-rt-a",
          accessExpiresAt: now + 600_000,
          refreshExpiresAt: now + 3600_000,
          nowMs: now + 200,
        }),
        store.rotateOAuthRefreshToken({
          refreshTokenHash: "race-rt-1",
          newAccessTokenHash: "race-at-b",
          newRefreshTokenHash: "race-rt-b",
          accessExpiresAt: now + 600_000,
          refreshExpiresAt: now + 3600_000,
          nowMs: now + 200,
        }),
      ]);
      expect(rtRace.filter((r) => r.status === "ok")).toHaveLength(1);
      expect(rtRace.filter((r) => r.status === "reused_revoked")).toHaveLength(1);

      const site = await store.createWebsite({
        ownerUserId: codeOwner.id,
        domain: "sql-invariants.example.test",
        timezone: "UTC",
        currency: "USD",
      });

      const d1 = Date.UTC(2026, 8, 1, 0, 0, 0);
      const d2 = Date.UTC(2026, 8, 2, 0, 0, 0);
      const d3 = Date.UTC(2026, 8, 3, 0, 0, 0);
      const d4 = Date.UTC(2026, 8, 4, 0, 0, 0);

      const vRepeat = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const tInit = d1 + 10_000;
      const tEligible = d1 + 20_000;
      const tRepair = d1 + 30_000;

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "inv_deleted_early",
            kind: "goal",
            name: "early_goal",
            occurredAt: d1 - 86_400_000,
            receivedAt: d1 - 86_400_000,
            visitorId: vRepeat,
            sessionId: "s_del",
            path: "/deleted",
            source: "public_api",
          },
          {
            eventKey: "inv_pv_d1",
            kind: "pageview",
            occurredAt: d1 + 1_000,
            receivedAt: d1 + 1_000,
            visitorId: vRepeat,
            sessionId: "s_d1",
            visitOrdinal: 1,
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "inv_goal_d1",
            kind: "goal",
            name: "signup",
            occurredAt: d1 + 2_000,
            receivedAt: d1 + 2_000,
            visitorId: vRepeat,
            sessionId: "s_d1",
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "inv_pv_d3",
            kind: "pageview",
            occurredAt: d3 + 1_000,
            receivedAt: d3 + 1_000,
            visitorId: vRepeat,
            sessionId: "s_d3",
            visitOrdinal: 2,
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
        ],
      });
      await store.softDeleteGoals({
        websiteId: site.websiteId,
        visitorId: vRepeat,
        endAtExclusive: d1,
        deletedAt: d1 + 500,
      });

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "inv_cap_mono",
        paymentProvider: "stripe",
        paymentId: "pi_mono",
        kind: "capture",
        occurredAt: d1 + 5_000,
        receivedAt: tInit,
        amountMinor: 3_000,
        currency: "USD",
        siteAmountMinor: 3_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d1 + 5_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
        attribution: { visitorId: vRepeat, sessionId: "s_d1" },
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "inv_cap_mono",
        paymentProvider: "stripe",
        paymentId: "pi_mono",
        kind: "capture",
        occurredAt: d1 + 5_000,
        receivedAt: tEligible,
        amountMinor: 3_000,
        currency: "USD",
        siteAmountMinor: 3_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d1 + 5_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: { visitorId: vRepeat, sessionId: "s_d1" },
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "inv_cap_mono",
        paymentProvider: "stripe",
        paymentId: "pi_mono",
        kind: "capture",
        occurredAt: d1 + 5_000,
        receivedAt: tRepair,
        amountMinor: 3_000,
        currency: "USD",
        siteAmountMinor: 3_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d1 + 5_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          visitorId: vRepeat,
          sessionId: "s_d1",
          dimensionsJson: JSON.stringify({ country: "US" }),
          entryContext: "complete",
        },
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "inv_cap_ren_d3",
        paymentProvider: "stripe",
        paymentId: "pi_ren_d3",
        kind: "capture",
        occurredAt: d3 + 5_000,
        receivedAt: d3 + 5_000,
        amountMinor: 2_000,
        currency: "USD",
        siteAmountMinor: 2_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d3 + 5_000,
        isRenewal: true,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: { visitorId: vRepeat, sessionId: "s_d3", dimensionsJson: JSON.stringify({ country: "US" }) },
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "inv_ref_d3",
        paymentProvider: "stripe",
        paymentId: "pi_mono",
        refundId: "re_mono",
        kind: "refund",
        occurredAt: d3 + 6_000,
        receivedAt: d3 + 6_000,
        amountMinor: 500,
        currency: "USD",
        siteAmountMinor: 500,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d3 + 6_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
      });

      const funnelBeforeElig = await store.queryFunnel({
        websiteId: site.websiteId,
        steps: [
          { name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
          { name: "Paid", kind: "goal", value: "@payment", goalCompletionType: "completed" },
        ],
        startAt: d1,
        endAtExclusive: d4,
        timezone: "UTC",
        currency: "USD",
        asOf: tEligible - 1,
      });
      expect(funnelBeforeElig.steps[1]?.revenueMinor).toBe(0);

      const funnelAfterRepair = await store.queryFunnel({
        websiteId: site.websiteId,
        steps: [
          { name: "Pricing", kind: "pageview", value: "/pricing", urlMatchType: "exact" },
          { name: "Paid", kind: "goal", value: "@payment", goalCompletionType: "completed" },
        ],
        startAt: d1,
        endAtExclusive: d4,
        timezone: "UTC",
        currency: "USD",
        asOf: tEligible,
      });
      expect(funnelAfterRepair.steps[1]?.visitors).toBe(1);
      expect(funnelAfterRepair.steps[1]?.revenueMinor).toBe(3_000);

      await store.updateWebsite(site.websiteId, { rollupCompactedBeforeAt: d3 });
      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "site_day",
          dateKey: "2026-09-02",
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
          kind: "archive_breakdown",
          dateKey: "2026-09-02",
          startAt: d2,
          endAtExclusive: d3,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "country",
          dimensionValue: "CA",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({
            visitors: 4,
            customers: 1,
            sessions: 4,
            pageviews: 9,
            payments: 1,
            grossMinor: 4_000,
            refundsMinor: 1_000,
            renewalPayments: 1,
            renewalMinor: 1_500,
            renewalRefundsMinor: 500,
          }),
          importRunId: "imp_ca",
          updatedAt: d3,
        },
      ]);

      const reportExclRenewGross = await store.queryReportWindow({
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
      expect(reportExclRenewGross.firstObservedAt).toBe(d1 + 1_000);
      expect(reportExclRenewGross.goalSeries?.signup?.map((s) => s.completions)).toEqual([1, 0, 0]);
      expect(reportExclRenewGross.goalSeries?.["@payment"]?.map((s) => s.completions)).toEqual([
        1, 0, 1,
      ]);

      const pricingPage = reportExclRenewGross.breakdowns.page?.find((p) => p.value === "/pricing");
      expect(pricingPage?.visitors).toBe(1);
      expect(pricingPage?.pageviews).toBe(2);

      const usRow = reportExclRenewGross.breakdowns.country?.find((c) => c.value === "US");
      expect(usRow?.visitors).toBe(1);
      expect(usRow?.customers).toBe(1);
      expect(usRow?.revenueMinor).toBe(3_000);

      const caRow = reportExclRenewGross.breakdowns.country?.find((c) => c.value === "CA");
      expect(caRow?.events).toBe(9);
      expect(caRow?.revenueMinor).toBe(2_500);

      const asOfDeletedReport = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d1 - 86_400_000,
        endAtExclusive: d4,
        timezone: "UTC",
        currency: "USD",
        asOf: d1,
      });
      expect(asOfDeletedReport.firstObservedAt).toBe(d1 - 86_400_000);
    });

    test("preserves site_day breakdowns across spans, archive events, firstObservedAt updatedAt cutoff, non-visitorId refund matching, cross-window sessions, and visitor revenueMetric", async () => {
      const site = await store.createWebsite({
        ownerUserId: "u_sql_new_inv",
        domain: "sql-new-invariants.example.test",
        timezone: "UTC",
        currency: "USD",
      });

      const d0 = Date.UTC(2026, 7, 10, 0, 0, 0);
      const d1 = Date.UTC(2026, 7, 11, 0, 0, 0);
      const d2 = Date.UTC(2026, 7, 12, 0, 0, 0);
      const d3 = Date.UTC(2026, 7, 13, 0, 0, 0);
      const d5 = Date.UTC(2026, 7, 15, 0, 0, 0);

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "sql_s_d1_v1",
            kind: "pageview",
            occurredAt: d1 + 1_000,
            receivedAt: d1 + 1_000,
            visitorId: "sql_v_shared",
            sessionId: "sql_sess_1",
            path: "/home",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "sql_s_d1_v1_hb",
            kind: "heartbeat",
            occurredAt: d1 + 11_000,
            receivedAt: d1 + 11_000,
            visitorId: "sql_v_shared",
            sessionId: "sql_sess_1",
            path: "/home",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "sql_s_d1_v2",
            kind: "pageview",
            occurredAt: d1 + 2_000,
            receivedAt: d1 + 2_000,
            visitorId: "sql_v_only1",
            sessionId: "sql_sess_2",
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "UK" }),
            source: "browser",
          },
          {
            eventKey: "sql_s_d2_v1",
            kind: "pageview",
            occurredAt: d2 + 1_000,
            receivedAt: d2 + 1_000,
            visitorId: "sql_v_shared",
            sessionId: "sql_sess_3",
            path: "/home",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "sql_s_d2_cross_start",
            kind: "pageview",
            occurredAt: d2 - 600_000,
            receivedAt: d2 - 600_000,
            visitorId: "sql_v_cross",
            sessionId: "sql_sess_cross",
            path: "/landing",
            dimensionsJson: JSON.stringify({ country: "CA" }),
            source: "browser",
          },
          {
            eventKey: "sql_s_d2_cross_end",
            kind: "pageview",
            occurredAt: d2 + 30_000,
            receivedAt: d2 + 30_000,
            visitorId: "sql_v_cross",
            sessionId: "sql_sess_cross",
            path: "/docs",
            dimensionsJson: JSON.stringify({ country: "CA" }),
            source: "browser",
          },
        ],
      });

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "sql_cap_rev",
        paymentProvider: "stripe",
        paymentId: "pi_sql_rev",
        kind: "capture",
        occurredAt: d2 + 5_000,
        receivedAt: d2 + 5_000,
        amountMinor: 5_000,
        currency: "USD",
        siteAmountMinor: 5_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d2 + 5_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: { visitorId: "sql_v_shared", sessionId: "sql_sess_3" },
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "sql_ref_rev",
        paymentProvider: "stripe",
        paymentId: "pi_sql_rev",
        refundId: "re_sql_rev",
        kind: "refund",
        occurredAt: d2 + 6_000,
        receivedAt: d2 + 6_000,
        amountMinor: 2_000,
        currency: "USD",
        siteAmountMinor: 2_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d2 + 6_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
      });

      const netVis = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: d1,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        revenueMetric: "net",
        filters: [{ key: "visitorId", operator: "is", value: "sql_v_shared" }],
        limit: 10,
        offset: 0,
      });
      expect(netVis.rows[0]?.revenueMinor).toBe(3_000);
      const grossVis = await store.queryVisitors({
        websiteId: site.websiteId,
        startAt: d1,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        revenueMetric: "gross",
        filters: [{ key: "visitorId", operator: "is", value: "sql_v_shared" }],
        limit: 10,
        offset: 0,
      });
      expect(grossVis.rows[0]?.revenueMinor).toBe(5_000);

      await store.updateWebsite(site.websiteId, { rollupCompactedBeforeAt: d2 });
      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "site_day",
          dateKey: "2026-08-11",
          startAt: d1,
          endAtExclusive: d2,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({
            visitors: 3,
            newVisitors: 3,
            returningVisitors: 0,
            customers: 0,
            sessions: 3,
            pageviews: 3,
            bounces: 1,
            durationMsSum: 10_000,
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
            events: 4,
          }),
          importRunId: null,
          updatedAt: d2,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-08-11",
          startAt: d1,
          endAtExclusive: d2,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: concatBytes([
            sha256DigestBytes(site.websiteId, "sql_v_shared"),
            sha256DigestBytes(site.websiteId, "sql_v_only1"),
            sha256DigestBytes(site.websiteId, "sql_v_cross"),
          ]),
          importRunId: null,
          updatedAt: d2,
        },
      ]);

      const withSiteDayReport = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d1,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        fields: ["page", "country"],
      });
      const homeBd = withSiteDayReport.breakdowns.page?.find((p) => p.value === "/home");
      expect(homeBd?.visitors).toBe(1);
      expect(homeBd?.pageviews).toBe(2);
      expect(homeBd?.bounceRatePercent).toBe(50);
      expect(withSiteDayReport.breakdowns.page?.find((p) => p.value === "/pricing")?.visitors).toBe(1);

      const d2Only = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d2,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        fields: ["page"],
      });
      expect(d2Only.summary.sessions).toBe(2);

      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "archive_period",
          dateKey: "2026-08-10",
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
            events: 7,
          }),
          importRunId: "imp_hist",
          updatedAt: d5,
        },
        {
          kind: "archive_breakdown",
          dateKey: "2026-08-10",
          startAt: d0,
          endAtExclusive: d1,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "country",
          dimensionValue: "JP",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({
            visitors: 2,
            sessions: 2,
            pageviews: 0,
            payments: 0,
            events: 11,
          }),
          importRunId: "imp_hist",
          updatedAt: d5,
        },
      ]);

      const reportBeforeImport = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d0,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        asOf: d3,
        fields: ["country"],
      });
      expect(reportBeforeImport.firstObservedAt).toBe(d1);

      const reportLiveArchive = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d0,
        endAtExclusive: d3,
        timezone: "UTC",
        currency: "USD",
        fields: ["country"],
      });
      expect(reportLiveArchive.firstObservedAt).toBe(d0);
      expect(reportLiveArchive.breakdowns.country?.find((c) => c.value === "JP")?.events).toBe(11);

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "sql_standalone_ref",
        paymentProvider: "stripe",
        paymentId: "pi_no_vis",
        refundId: "re_no_vis",
        kind: "refund",
        occurredAt: d2 + 20_000,
        receivedAt: d2 + 20_000,
        amountMinor: 1_000,
        currency: "USD",
        siteAmountMinor: 1_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d2 + 20_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
        attribution: { hostname: "keep.example.test", path: "/kept" },
      });
      const recAttrOnly = await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "sql_cap_no_vis",
        paymentProvider: "stripe",
        paymentId: "pi_no_vis",
        kind: "capture",
        occurredAt: d2 + 19_000,
        receivedAt: d2 + 19_000,
        amountMinor: 2_000,
        currency: "USD",
        siteAmountMinor: 2_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d2 + 19_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          hostname: "shop.example.test",
          path: "/checkout",
          referrer: "https://partner.example.test",
          channel: "Referral",
        },
      });
      expect(recAttrOnly.matchedRefunds).toBe(1);

      const capUpdated = await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "sql_cap_no_vis",
        paymentProvider: "stripe",
        paymentId: "pi_no_vis",
        kind: "capture",
        occurredAt: d2 + 19_000,
        receivedAt: d2 + 25_000,
        amountMinor: 2_000,
        currency: "USD",
        siteAmountMinor: 2_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d2 + 19_000,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: {
          hostname: "next.example.test",
          path: "/checkout-v2",
          referrer: "https://search.example.test",
          channel: "Organic search",
        },
      });
      expect(capUpdated.updated).toBe(true);
    });

    test("verifies calendar alignment and multi-currency archive parity", async () => {
      const site = await store.createWebsite({
        ownerUserId: "u_parity_sql",
        domain: "sql-parity.example.test",
        timezone: "UTC",
        currency: "USD",
      });

      const d1 = Date.UTC(2026, 8, 1, 0, 0, 0);
      const d2 = Date.UTC(2026, 8, 2, 0, 0, 0);
      const d3 = Date.UTC(2026, 8, 3, 0, 0, 0);
      const d4 = Date.UTC(2026, 8, 4, 0, 0, 0);

      await store.upsertDailyRollups(site.websiteId, [
        {
          kind: "archive_period",
          dateKey: "2026-09-01",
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
          importRunId: "imp_mix_1",
          updatedAt: d3,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-09-01",
          startAt: d1,
          endAtExclusive: d2,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "all",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: concatBytes([
            sha256DigestBytes(site.websiteId, "v_arch_1"),
            sha256DigestBytes(site.websiteId, "v_arch_2"),
          ]),
          importRunId: "imp_mix_1",
          updatedAt: d3,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-09-01",
          startAt: d1,
          endAtExclusive: d2,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "customer",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: sha256DigestBytes(site.websiteId, "v_arch_1"),
          importRunId: "imp_mix_1",
          updatedAt: d3,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-09-01",
          startAt: d1,
          endAtExclusive: d2,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "new_visitor",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: sha256DigestBytes(site.websiteId, "v_arch_1"),
          importRunId: "imp_mix_1",
          updatedAt: d3,
        },
        {
          kind: "audience_hashes",
          dateKey: "2026-09-01",
          startAt: d1,
          endAtExclusive: d2,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "returning_visitor",
          dimensionValue: "all",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: "{}",
          blobBytes: concatBytes([
            sha256DigestBytes(site.websiteId, "v_arch_1"),
            sha256DigestBytes(site.websiteId, "v_arch_2"),
          ]),
          importRunId: "imp_mix_1",
          updatedAt: d3,
        },
        {
          kind: "archive_period",
          dateKey: "2026-09-02",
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
          importRunId: "imp_mix_2",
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
        fxRatesByCurrencyDay: { "EUR:2026-09-02": 1_200_000 },
      });
      expect(mixedReport.coverage).toEqual({
        complete: false,
        visitorDedup: "approximate",
        visitorRange: [3, 5],
      });
      expect(mixedReport.summary.grossMinor).toBe(7_000);
      expect(mixedReport.unmappedCurrencyDays).toBeUndefined();

      const idemNow = Date.UTC(2026, 8, 5, 0, 0, 0);
      const idemRec = await store.recordOAuthWriteIdempotency({
        userId: "u_parity_sql",
        clientId: "cli_sql",
        consentId: "con_sql",
        idempotencyKey: "key_sql_1",
        argsHash: "arg_1",
        cachedResultJson: JSON.stringify({ ok: true }),
        expiresAt: idemNow + 60_000,
        nowMs: idemNow,
      });
      expect(idemRec.status).toBe("recorded");
      const expectedTokenHash = `idem:${createHash("sha256")
        .update("u_parity_sql:cli_sql:con_sql:key_sql_1")
        .digest("hex")}`;
      const authRow = await dialect.queryOne<{ token_hash: string }>(
        "SELECT token_hash FROM auth_sessions WHERE client_id = ? AND idempotency_key = ?",
        ["cli_sql", "key_sql_1"],
      );
      expect(authRow?.token_hash).toBe(expectedTokenHash);

      await store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "s_ev_1",
            kind: "pageview",
            occurredAt: d3 + 1_000,
            receivedAt: d3 + 1_000,
            visitorId: "vis_hb",
            sessionId: "sess_hb",
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "s_ev_hb",
            kind: "heartbeat",
            occurredAt: d3 + 1_500,
            receivedAt: d3 + 1_500,
            visitorId: "vis_hb",
            sessionId: "sess_hb",
            path: "/pricing",
            metadataJson: JSON.stringify({ elapsed_seconds: 18 }),
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "s_ev_exit",
            kind: "exit",
            occurredAt: d3 + 1_600,
            receivedAt: d3 + 1_600,
            visitorId: "vis_hb",
            sessionId: "sess_hb",
            path: "/pricing",
            metadataJson: JSON.stringify({ elapsed_seconds: 12 }),
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "s_ev_out",
            kind: "outbound",
            occurredAt: d3 + 1_700,
            receivedAt: d3 + 1_700,
            visitorId: "vis_hb",
            sessionId: "sess_hb",
            path: "/pricing",
            metadataJson: JSON.stringify({ protocol: "https", destination: "docs.example.test" }),
            dimensionsJson: JSON.stringify({ country: "US" }),
            source: "browser",
          },
          {
            eventKey: "s_ev_v2_pv",
            kind: "pageview",
            occurredAt: d3 + 2_000,
            receivedAt: d3 + 2_000,
            visitorId: "vis_refunded",
            sessionId: "sess_ref",
            path: "/pricing",
            dimensionsJson: JSON.stringify({ country: "CA" }),
            source: "browser",
          },
          {
            eventKey: "s_ev_v2_g1",
            kind: "goal",
            name: "signup",
            occurredAt: d3 + 2_500,
            receivedAt: d3 + 2_500,
            visitorId: "vis_refunded",
            sessionId: "sess_ref",
            path: "/pricing",
            metadataJson: JSON.stringify({ score: "12.5" }),
            dimensionsJson: JSON.stringify({ country: "CA" }),
            source: "browser",
          },
          {
            eventKey: "s_ev_v2_g2",
            kind: "goal",
            name: "upgrade",
            occurredAt: d3 + 3_000,
            receivedAt: d3 + 3_000,
            visitorId: "vis_refunded",
            sessionId: "sess_ref",
            path: "/pricing",
            metadataJson: JSON.stringify({ score: "15" }),
            dimensionsJson: JSON.stringify({ country: "CA" }),
            source: "browser",
          },
          {
            eventKey: "s_ev_v3_pv",
            kind: "pageview",
            occurredAt: d3 + 4_000,
            receivedAt: d3 + 4_000,
            visitorId: "vis_bad_num",
            sessionId: "sess_bad",
            path: "/home",
            dimensionsJson: JSON.stringify({ country: "DE" }),
            source: "browser",
          },
          {
            eventKey: "s_ev_v3_g1",
            kind: "goal",
            name: "signup",
            occurredAt: d3 + 4_500,
            receivedAt: d3 + 4_500,
            visitorId: "vis_bad_num",
            sessionId: "sess_bad",
            path: "/home",
            metadataJson: JSON.stringify({ score: "not-a-number" }),
            dimensionsJson: JSON.stringify({ country: "DE" }),
            source: "browser",
          },
          {
            eventKey: "s_ev_v3_g2",
            kind: "goal",
            name: "upgrade",
            occurredAt: d3 + 4_600,
            receivedAt: d3 + 4_600,
            visitorId: "vis_bad_num",
            sessionId: "sess_bad",
            path: "/home",
            metadataJson: JSON.stringify({ score: true }),
            dimensionsJson: JSON.stringify({ country: "DE" }),
            source: "browser",
          },
        ],
      });

      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "s_cap_ref",
        paymentProvider: "stripe",
        paymentId: "pi_s_ref",
        kind: "capture",
        occurredAt: d3 + 2_600,
        receivedAt: d3 + 2_600,
        amountMinor: 4_000,
        currency: "USD",
        siteAmountMinor: 4_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d3 + 2_600,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: { visitorId: "vis_refunded", sessionId: "sess_ref" },
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "s_ref_ref",
        paymentProvider: "stripe",
        paymentId: "pi_s_ref",
        refundId: "re_s_ref",
        kind: "refund",
        occurredAt: d3 + 2_700,
        receivedAt: d3 + 2_700,
        amountMinor: 4_000,
        currency: "USD",
        siteAmountMinor: 4_000,
        siteCurrency: "USD",
        fxRateMicros: 1_000_000,
        fxAt: d3 + 2_700,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: false,
      });
      await store.reconcileCapture({
        websiteId: site.websiteId,
        eventKey: "s_cap_unmapped",
        paymentProvider: "stripe",
        paymentId: "pi_s_unmap",
        kind: "capture",
        occurredAt: d3 + 4_700,
        receivedAt: d3 + 4_700,
        amountMinor: 5_000,
        currency: "JPY",
        siteAmountMinor: 5_000,
        siteCurrency: "JPY",
        fxRateMicros: 1_000_000,
        fxAt: d3 + 4_700,
        isRenewal: false,
        isFreeTrial: false,
        conversionEligible: true,
        attribution: { visitorId: "vis_bad_num", sessionId: "sess_bad" },
      });

      const hbLive = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d3,
        endAtExclusive: d4,
        timezone: "UTC",
        currency: "USD",
        filters: [{ key: "visitorId", operator: "is", value: "vis_hb" }],
        fields: ["page", "goal"],
      });
      expect(hbLive.summary.bounces).toBe(1);
      expect(hbLive.summary.durationMsSum).toBe(18_000);
      expect(hbLive.breakdowns.page?.[0]?.bounceRatePercent).toBe(100);
      expect(hbLive.breakdowns.page?.[0]?.avgSessionDurationMs).toBe(18_000);

      const hbAsOf = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d3,
        endAtExclusive: d4,
        timezone: "UTC",
        currency: "USD",
        asOf: d4,
        filters: [{ key: "visitorId", operator: "is", value: "vis_hb" }],
        fields: ["page"],
      });
      expect(hbAsOf.summary.bounces).toBe(1);
      expect(hbAsOf.summary.durationMsSum).toBe(18_000);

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

      const goalBreakdownOnly = await store.queryReportWindow({
        websiteId: site.websiteId,
        startAt: d3,
        endAtExclusive: d4,
        timezone: "UTC",
        currency: "USD",
        fields: ["goal"],
      });
      expect(goalBreakdownOnly.breakdowns.goal?.find((g) => g.value === "signup")).toMatchObject({
        goalVisitors: 2,
        goalCompletions: 2,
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
      expect(grossCust.rows.map((r) => r.visitorId)).toEqual(["vis_refunded"]);

      const alert = await store.saveAlert({
        websiteId: site.websiteId,
        alertId: "alt_sql_tie",
        name: "Tie Break",
        trigger: "capture",
        destinationType: "email",
        recipientsJson: JSON.stringify(["ops@example.test"]),
        message: "Tie",
        enabled: true,
      });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        kind: "alert",
        dedupKey: "dk_c",
        recipient: "ops@example.test",
        subject: "S",
        body: "B",
        status: "sent",
        triggeredAt: d3 + 100,
      });
      await store.recordDeliveryIdempotent({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        kind: "alert",
        dedupKey: "dk_a",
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
        dedupKey: "dk_b",
        recipient: "ops@example.test",
        subject: "S",
        body: "B",
        status: "failed",
        triggeredAt: d3 + 100,
      });

      const tiedPage = await store.listDeliveries({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        limit: 2,
        cursor: "1",
      });
      expect(tiedPage.rows.map((r) => r.dedupKey)).toEqual(["dk_b", "dk_c"]);

      const pendingPage = await store.listDeliveries({
        websiteId: site.websiteId,
        status: "pending",
        limit: 10,
      });
      expect(pendingPage.counts).toEqual({ sent: 0, failed: 0, total: 1 });

      const mismatchCounts = await store.listDeliveries({
        websiteId: site.websiteId,
        alertId: alert.alertId,
        kind: "weekly_report",
        limit: 10,
      });
      expect(mismatchCounts.counts).toEqual({ sent: 0, failed: 0, total: 0 });

      const bdOmittedSite = await store.createWebsite({
        ownerUserId: "u_sql_bd_omitted",
        domain: "sql-bd-omitted.example.test",
        timezone: "UTC",
        currency: "USD",
      });
      const bdOmittedDay0 = Date.UTC(2026, 9, 5, 0, 0, 0);
      const bdOmittedDay1 = Date.UTC(2026, 9, 6, 0, 0, 0);
      await store.ingestBatch({
        websiteId: bdOmittedSite.websiteId,
        events: [
          {
            eventKey: "sql-bd-omit-1",
            kind: "pageview",
            occurredAt: bdOmittedDay0 + 5_000,
            receivedAt: bdOmittedDay0 + 5_000,
            visitorId: "vis_sql_bd_1",
            sessionId: "sess_sql_bd_1",
            path: "/landing",
            source: "browser",
          },
          {
            eventKey: "sql-bd-omit-id-1",
            kind: "identify",
            occurredAt: bdOmittedDay0 + 6_000,
            receivedAt: bdOmittedDay0 + 6_000,
            visitorId: "vis_sql_bd_1",
            externalUserId: "ext_sql_bd_1",
            metadataJson: JSON.stringify({
              externalUserId: "ext_sql_bd_1",
              profileId: "prof_sql_bd_1",
              email: "secret@example.test",
              name: "Ada",
              image: "https://example.test/ada.png",
              plan: "pro",
            }),
            source: "public_api",
          },
        ],
      });
      await store.upsertDailyRollups(bdOmittedSite.websiteId, [
        {
          kind: "archive_breakdown",
          dateKey: "2026-10-05",
          startAt: bdOmittedDay0,
          endAtExclusive: bdOmittedDay1,
          timezone: "UTC",
          siteCurrency: "USD",
          dimensionKey: "page",
          dimensionValue: "/landing",
          shardIndex: 0,
          chunkIndex: 0,
          metricsJson: JSON.stringify({ visitors: 4, sessions: 2, pageviews: 6 }),
          importRunId: "imp_sql_bd_omit",
          updatedAt: bdOmittedDay1,
        },
      ]);
      const bdOmittedRes = await store.queryReportWindow({
        websiteId: bdOmittedSite.websiteId,
        startAt: bdOmittedDay0,
        endAtExclusive: bdOmittedDay1,
        timezone: "UTC",
        currency: "USD",
        interval: "day",
      });
      expect(bdOmittedRes.breakdowns.page?.find((p) => p.value === "/landing")).toMatchObject({
        visitors: 5,
        pageviews: 7,
        sessions: 3,
      });
      const bdOmittedVisitors = await store.queryVisitors({
        websiteId: bdOmittedSite.websiteId,
        startAt: bdOmittedDay0,
        endAtExclusive: bdOmittedDay1,
        timezone: "UTC",
        currency: "USD",
        limit: 10,
        offset: 0,
      });
      expect(bdOmittedVisitors.rows[0]?.traits).toEqual({ plan: "pro" });
    });
  });
}
