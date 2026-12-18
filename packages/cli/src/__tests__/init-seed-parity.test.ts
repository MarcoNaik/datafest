import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSqliteStore } from "@datafest/adapter-sql";
import {
  decryptSecretWithAad,
  encryptSecretWithAad,
  integrationAad,
  parseEncryptionKeyRing,
  sha256Hex,
} from "@datafest/engine";
import { escapeCsvCell, parseEnvText } from "../config";
import { runCli, type CliIo } from "../commands";
import { startStandaloneServer } from "../server";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function captureIo(extraEnv: Record<string, string | undefined> = {}, stdinText?: string): {
  io: CliIo;
  stdout: () => string;
  stderr: () => string;
} {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (chunk) => {
        out += chunk;
      },
      stderr: (chunk) => {
        err += chunk;
      },
      ...(stdinText !== undefined ? { readStdin: async () => stdinText } : {}),
      env: { ...process.env, ...extraEnv },
    },
    stdout: () => out,
    stderr: () => err,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@datafest/cli init, seed & DataFest CLI parity", () => {
  test("init generates valid 32-byte encryption keys, .env/.env.local & starter files for standalone, drizzle & convex", async () => {
    const standaloneDir = makeTempDir("df-init-standalone-");
    writeFileSync(
      path.join(standaloneDir, ".env"),
      "DATAFEST_API_KEY=dfst_k_seeded_123\nDATAFEST_WEBSITE_ID=dfid_seeded01\n",
      "utf8",
    );
    const cap1 = captureIo();
    const code1 = await runCli(
      [
        "init",
        "--mode",
        "standalone",
        "--db",
        "sqlite",
        "--domain",
        "analytics.example.test",
        "--timezone",
        "America/New_York",
        "--currency",
        "EUR",
        "--dir",
        standaloneDir,
        "--json",
      ],
      cap1.io,
    );
    expect(code1).toBe(0);
    const parsedEnv = parseEnvText(readFileSync(path.join(standaloneDir, ".env"), "utf8"));
    const parsedLocal = parseEnvText(readFileSync(path.join(standaloneDir, ".env.local"), "utf8"));
    expect(parsedEnv.DATAFEST_API_KEY).toBe("dfst_k_seeded_123");
    expect(parsedEnv.DATAFEST_WEBSITE_ID).toBe("dfid_seeded01");
    expect(parsedEnv.DATAFEST_DEFAULT_TIMEZONE).toBe("America/New_York");
    expect(parsedEnv.DATAFEST_DEFAULT_CURRENCY).toBe("EUR");
    expect(parsedEnv.DATAFEST_SESSION_SECRET!.length).toBeGreaterThanOrEqual(32);
    expect(parsedLocal.DATAFEST_ENCRYPTION_KEYS).toBe(parsedEnv.DATAFEST_ENCRYPTION_KEYS);

    const ring = parseEncryptionKeyRing(parsedEnv.DATAFEST_ENCRYPTION_KEYS);
    const cipher = await encryptSecretWithAad("test_secret", integrationAad("site1", "stripe"), ring);
    expect(cipher.startsWith("v1:")).toBe(true);
    expect(await decryptSecretWithAad(cipher, integrationAad("site1", "stripe"), ring)).toBe("test_secret");
    expect(existsSync(path.join(standaloneDir, "datafest.config.json"))).toBe(true);

    const drizzleDir = makeTempDir("df-init-drizzle-");
    const cap2 = captureIo();
    const code2 = await runCli(
      ["init", "--mode", "drizzle", "--db", "postgres", "--domain", "app.example.test", "--dir", drizzleDir, "--json"],
      cap2.io,
    );
    expect(code2).toBe(0);
    expect(readFileSync(path.join(drizzleDir, "drizzle.config.ts"), "utf8")).toContain("./src/db/schema.ts");
    expect(readFileSync(path.join(drizzleDir, "src/db/schema.ts"), "utf8")).toContain("defineDataFestPgSchema");
    expect(readFileSync(path.join(drizzleDir, "src/lib/datafest.ts"), "utf8")).toContain("createDrizzleAnalyticsStore");

    const convexDir = makeTempDir("df-init-convex-");
    const cap3 = captureIo();
    const code3 = await runCli(
      ["init", "--mode", "convex", "--domain", "convex.example.test", "--dir", convexDir, "--json"],
      cap3.io,
    );
    expect(code3).toBe(0);
    expect(readFileSync(path.join(convexDir, "convex/schema.ts"), "utf8")).toContain("defineDataFestTables");
    expect(readFileSync(path.join(convexDir, "convex/datafest.ts"), "utf8")).toContain("defineDataFestConvexFunctions");
    expect(readFileSync(path.join(convexDir, "convex/datafestNode.ts"), "utf8")).toContain("defineDataFestConvexNodeActions");
    expect(readFileSync(path.join(convexDir, "convex/http.ts"), "utf8")).toContain("createConvexHttpHandlers");
    expect(readFileSync(path.join(convexDir, "convex/crons.ts"), "utf8")).toContain("compactDirtyRollups");
  });

  test("seed creates deterministic zero-PII synthetic analytics and demo accounts", async () => {
    const dir = makeTempDir("df-seed-");
    const dbPath = path.join(dir, "seed.db");
    const cap = captureIo();
    const code = await runCli(
      [
        "seed",
        "--dir",
        dir,
        "--sqlite-path",
        dbPath,
        "--days",
        "14",
        "--visitors",
        "40",
        "--with-demo-accounts",
        "--domain",
        "seed-demo.example.test",
        "--timezone",
        "UTC",
        "--currency",
        "USD",
        "--json",
      ],
      cap.io,
    );
    expect(code).toBe(0);
    const out = JSON.parse(cap.stdout()) as {
      seeded: boolean;
      visitorCount: number;
      eventCount: number;
      websiteId: string;
      checksumSha256: string;
      demoOwnerEmail: string;
    };
    expect(out.seeded).toBe(true);
    expect(out.visitorCount).toBe(40);
    expect(out.eventCount).toBeGreaterThan(40);
    expect(out.demoOwnerEmail).toBe("demo@datafest.example.test");

    const opened = await createSqliteStore({ filename: dbPath, includeAuthUsers: true });
    try {
      const site = await opened.store.getWebsiteById(out.websiteId);
      expect(site?.domain).toBe("seed-demo.example.test");
      const user = await opened.authUsers.getAuthUserByEmail("demo@datafest.example.test");
      expect(user).not.toBeNull();
    } finally {
      await opened.dialect.close();
    }
  });

  test("login, config, sites, query, export (with CSV injection escape), completion & logout", async () => {
    const workDir = makeTempDir("df-parity-");
    const cfgDir = path.join(workDir, "config");
    const homeDir = path.join(workDir, "home");
    const dbPath = path.join(workDir, "datafest.db");
    const exportDir = path.join(workDir, "export-out");

    const srv = await startStandaloneServer({
      dir: workDir,
      sqlitePath: dbPath,
      port: 0,
      noUi: true,
      offlineFx: true,
      withDemoAccounts: true,
    });

    try {
      const owner = await srv.runtime.auth.signUpInitialOwner({
        email: "cli-owner@example.test",
        password: "super-secret-password",
        name: "CLI Owner",
      });
      const site = await srv.runtime.store.createWebsite({
        ownerUserId: owner.operator.userId,
        domain: "parity.example.test",
        timezone: "UTC",
        currency: "USD",
      });
      const rawToken = "dfst_t_cli_parity_token_0001";
      await srv.runtime.store.createApiToken({
        ownerUserId: owner.operator.userId,
        createdByUserId: owner.operator.userId,
        scope: "account",
        websiteIds: [],
        permissions: [
          "analytics:read",
          "visitors:read",
          "visitors:details",
          "account:read",
          "websites:read",
          "websites:write",
          "settings:write",
        ],
        name: "CLI Parity Token",
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_cli...0001",
        digest: await sha256Hex(rawToken),
      });

      const now = Date.now();
      const visId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      await srv.runtime.store.ingestBatch({
        websiteId: site.websiteId,
        events: [
          {
            eventKey: "cli_inj_1",
            kind: "pageview",
            occurredAt: now - 3600_000,
            receivedAt: now - 3600_000,
            visitorId: visId,
            sessionId: "sess_inj_1",
            hostname: "parity.example.test",
            path: "/pricing",
            referrer: "https://evil.example.test/",
            channel: "Paid Search",
            attributionJson: JSON.stringify({ utm_campaign: "=cmd|'/C calc'!A0" }),
            dimensionsJson: JSON.stringify({ country: "+1+1" }),
            source: "browser",
          },
          {
            eventKey: "cli_inj_2",
            kind: "goal",
            name: "signup",
            occurredAt: now - 1800_000,
            receivedAt: now - 1800_000,
            visitorId: visId,
            sessionId: "sess_inj_1",
            hostname: "parity.example.test",
            path: "/+1+1",
            source: "sdk",
          },
        ],
      });

      const cliEnv = {
        DATAFEST_CONFIG_DIR: cfgDir,
        HOME: homeDir,
      };

      const loginCap = captureIo(cliEnv, `${rawToken}\n`);
      expect(await runCli(["login", "--url", srv.url, "--json"], loginCap.io)).toBe(0);
      const loginJson = JSON.parse(loginCap.stdout()) as { loggedIn: boolean; verifiedVia: string };
      expect(loginJson.loggedIn).toBe(true);
      expect(loginJson.verifiedVia).toBe("account");

      const cfgSetCap = captureIo(cliEnv);
      expect(await runCli(["config", "set-website", site.websiteId, "--json"], cfgSetCap.io)).toBe(0);

      const cfgShowCap = captureIo(cliEnv);
      expect(await runCli(["config", "show", "--json"], cfgShowCap.io)).toBe(0);
      const cfgShowJson = JSON.parse(cfgShowCap.stdout()) as {
        websiteId: string;
        hasToken: boolean;
        tokenPreview: string;
      };
      expect(cfgShowJson.websiteId).toBe(site.websiteId);
      expect(cfgShowJson.hasToken).toBe(true);
      expect(cfgShowJson.tokenPreview).not.toBe(rawToken);

      const whoCap = captureIo(cliEnv);
      expect(await runCli(["whoami", "--json"], whoCap.io)).toBe(0);
      expect(JSON.parse(whoCap.stdout()).account.email).toBe("cli-owner@example.test");

      const sitesListCap = captureIo(cliEnv);
      expect(await runCli(["sites", "list", "--json"], sitesListCap.io)).toBe(0);
      expect(JSON.parse(sitesListCap.stdout()).data).toHaveLength(1);

      const siteCreateCap = captureIo(cliEnv);
      expect(
        await runCli(
          ["sites", "create", "--domain", "second.example.test", "--timezone", "UTC", "--currency", "USD", "--json"],
          siteCreateCap.io,
        ),
      ).toBe(0);
      const createdSite = JSON.parse(siteCreateCap.stdout()).data as { websiteId: string };

      const siteUpdateCap = captureIo(cliEnv);
      expect(
        await runCli(
          ["sites", "update", "--website-id", createdSite.websiteId, "--name", "Second Site", "--json"],
          siteUpdateCap.io,
        ),
      ).toBe(0);
      expect(JSON.parse(siteUpdateCap.stdout()).data.name).toBe("Second Site");

      const ovCap = captureIo(cliEnv);
      expect(await runCli(["query", "overview", "--period", "Last 7 days", "--json"], ovCap.io)).toBe(0);
      expect(JSON.parse(ovCap.stdout()).data.visitors).toBe(1);

      const tsCap = captureIo(cliEnv);
      expect(await runCli(["query", "timeseries", "--period", "Last 7 days", "--json"], tsCap.io)).toBe(0);
      expect(Array.isArray(JSON.parse(tsCap.stdout()).data)).toBe(true);

      const pagesCap = captureIo(cliEnv);
      expect(await runCli(["query", "pages", "--period", "Last 7 days", "--json"], pagesCap.io)).toBe(0);
      const pagesJson = JSON.parse(pagesCap.stdout()) as { data: Array<{ value: string }> };
      expect(pagesJson.data.some((r) => r.value === "/pricing")).toBe(true);

      const fromIso = new Date(now - 2 * 86_400_000).toISOString();
      const toIso = new Date(now + 60_000).toISOString();
      const expCap = captureIo(cliEnv);
      expect(
        await runCli(
          [
            "export",
            "--website-id",
            site.websiteId,
            "--from",
            fromIso,
            "--to",
            toIso,
            "--out",
            exportDir,
            "--json",
          ],
          expCap.io,
        ),
      ).toBe(0);

      const countriesCsv = readFileSync(path.join(exportDir, "countries.csv"), "utf8");
      expect(countriesCsv).toContain("'+1+1");
      expect(escapeCsvCell("=cmd|'/C calc'!A0")).toBe("'=cmd|'/C calc'!A0");
      expect(escapeCsvCell("+1+1")).toBe("'+1+1");
      expect(escapeCsvCell("-2+3")).toBe("'-2+3");
      expect(escapeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
      expect(escapeCsvCell("\t=1")).toBe("'\t=1");
      expect(existsSync(path.join(exportDir, "manifest.json"))).toBe(true);
      expect(existsSync(path.join(exportDir, "export.json"))).toBe(true);

      const compZshInstall = captureIo(cliEnv);
      expect(await runCli(["completion", "install", "zsh", "--json"], compZshInstall.io)).toBe(0);
      expect(readFileSync(path.join(homeDir, ".zshrc"), "utf8")).toContain("datafest completion");

      const compZshUninstall = captureIo(cliEnv);
      expect(await runCli(["completion", "uninstall", "zsh", "--json"], compZshUninstall.io)).toBe(0);
      expect(readFileSync(path.join(homeDir, ".zshrc"), "utf8")).not.toContain("datafest completion");

      const clearCap = captureIo(cliEnv);
      expect(await runCli(["config", "clear-website", "--json"], clearCap.io)).toBe(0);
      expect(JSON.parse(clearCap.stdout()).websiteId).toBeNull();

      const logoutCap = captureIo(cliEnv);
      expect(await runCli(["logout", "--json"], logoutCap.io)).toBe(0);
      const afterLogoutWho = captureIo(cliEnv);
      expect(await runCli(["whoami", "--json"], afterLogoutWho.io)).toBe(1);
    } finally {
      await srv.stop();
    }
  });
});
