import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createPostgresDialect } from "@datafest/adapter-sql";
import { sha256Hex } from "@datafest/engine";
import { runCli, type CliIo } from "../commands";
import { parseEnvText, upsertEnvFile } from "../config";
import { openCliStore, startStandaloneServer } from "../server";
import {
  detectDataFestProject,
  mintTokenOnStore,
  runImportCommand,
  runSetupCommand,
  runSetupRollback,
  runVerifyCommand,
} from "../setup";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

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

async function startEphemeralPostgres(): Promise<{
  databaseUrl: string | undefined;
  stop: () => Promise<void>;
}> {
  const testDbEnv = process.env.TEST_DATABASE_URL?.trim();
  if (testDbEnv) {
    const baseUrl = new URL(testDbEnv);
    const dbName = `datafest_test_cli_${process.pid}`;
    const adminUrl = new URL(baseUrl.toString());
    adminUrl.pathname = "/postgres";
    const adminDialect = await createPostgresDialect({ connectionString: adminUrl.toString() });
    try {
      await adminDialect.execute(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      await adminDialect.execute(`CREATE DATABASE "${dbName}"`);
    } finally {
      await adminDialect.close();
    }
    const targetUrl = new URL(baseUrl.toString());
    targetUrl.pathname = `/${dbName}`;
    return {
      databaseUrl: targetUrl.toString(),
      stop: async () => {
        const dropDialect = await createPostgresDialect({ connectionString: adminUrl.toString() });
        try {
          await dropDialect.execute(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
        } finally {
          await dropDialect.close();
        }
      },
    };
  }

  const bins = resolvePostgresBinaries();
  if (!bins) {
    return {
      databaseUrl: undefined,
      stop: async () => {},
    };
  }

  const freePort = await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const p = typeof addr === "object" && addr ? addr.port : 55436;
      srv.close((err) => (err ? reject(err) : resolve(p)));
    });
  });

  const pgDir = makeTempDir("datafest-cli-pg-");
  const dataDir = path.join(pgDir, "data");
  const logFile = path.join(pgDir, "postgres.log");
  execFileSync(bins.initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8"], {
    stdio: "pipe",
  });
  execFileSync(
    bins.pgCtl,
    ["-D", dataDir, "-l", logFile, "-o", `-p ${freePort} -k ${pgDir} -h 127.0.0.1`, "start"],
    { stdio: "pipe" },
  );

  return {
    databaseUrl: `postgresql://postgres@127.0.0.1:${freePort}/postgres`,
    stop: async () => {
      try {
        execFileSync(bins.pgCtl, ["-D", dataDir, "stop", "-m", "immediate"], {
          stdio: "pipe",
        });
      } catch {
      }
    },
  };
}

function buildStoredZip(files: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localChunks.push(localHeader, dataBytes);
    centralChunks.push(central);
    offset += localHeader.length + dataBytes.length;
  }

  let cdSize = 0;
  for (const c of centralChunks) cdSize += c.length;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const chunk of localChunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  for (const chunk of centralChunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  out.set(eocd, pos);
  return out;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@datafest/cli setup -> import -> verify -> rollback E2E", () => {
  test("detect -> setup -> import (--dry-run, resumable manifest, export.json, plausible_zip, csv) -> verify -> rollback", async () => {
    const fixtureDir = makeTempDir("df-e2e-fixture-");
    const archiveDir = makeTempDir("df-e2e-archive-");
    mkdirSync(path.join(fixtureDir, "app"), { recursive: true });

    const originalLayout = [
      `import Script from "next/script";`,
      `export default function RootLayout({ children }: { children: React.ReactNode }) {`,
      `  return (`,
      `    <html>`,
      `      <head>`,
      `        <Script defer data-website-id="dfid_fixture1234567890ab" data-domain="fixture.example.test" src="/api/datafest/js/script.js" data-api-url="/api/datafest/events" />`,
      `      </head>`,
      `      <body>`,
      `        <button data-fest-goal="signup" onClick={() => window.datafest?.("intent")}>Sign up</button>`,
      `        {children}`,
      `      </body>`,
      `    </html>`,
      `  );`,
      `}`,
      ``,
    ].join("\n");
    const originalEnv = [
      `DATAFEST_WEBSITE_ID=dfid_fixture1234567890ab`,
      `DATAFEST_TOKEN_SCOPES=analytics:read,bot-credentials:read,settings:read,account-usage:read`,
      `STRIPE_SECRET_KEY=sk_test_fixture123`,
      ``,
    ].join("\n");

    writeFileSync(
      path.join(fixtureDir, "package.json"),
      JSON.stringify({ name: "fixture-app", dependencies: { next: "16.2.9", react: "19.2.4" } }),
      "utf8",
    );
    writeFileSync(path.join(fixtureDir, "app", "layout.tsx"), originalLayout, "utf8");
    writeFileSync(path.join(fixtureDir, ".env"), originalEnv, "utf8");

    const detect = detectDataFestProject(fixtureDir);
    expect(detect.recommendation).toBe("standalone");
    expect(detect.frameworks).toContain("nextjs");
    expect(detect.paymentProvidersDetected).toContain("stripe");
    expect(detect.websiteIds).toContain("dfid_fixture1234567890ab");
    expect(detect.domainsDetected).toContain("fixture.example.test");
    expect(detect.hasClientSdkCalls).toBe(true);
    expect(detect.hasDeclarativeAttributes).toBe(true);
    expect(detect.scopesFound).toEqual([
      "account-usage:read",
      "analytics:read",
      "bot-credentials:read",
      "settings:read",
    ]);
    expect(detect.canonicalScopes).toEqual([
      "account-usage:read",
      "analytics:read",
      "bot-credentials:read",
      "settings:read",
    ]);

    const setupRes = await runSetupCommand({
      dir: fixtureDir,
      domain: "fixture.example.test",
      timezone: "UTC",
      currency: "USD",
    });
    expect(setupRes.mode).toBe("standalone");
    expect(setupRes.createdProxyRoute).toBe("app/api/datafest/[...path]/route.ts");
    expect(existsSync(path.join(fixtureDir, "datafest.db"))).toBe(true);
    expect(
      existsSync(path.join(fixtureDir, ".datafest", "backups", setupRes.backupTimestamp, "manifest.json")),
    ).toBe(true);
    expect(existsSync(path.join(fixtureDir, "app", "api", "datafest", "[...path]", "route.ts"))).toBe(true);
    expect(setupRes.webhookEndpoints.some((w) => w.endpoint.includes("/api/webhooks/payments/stripe"))).toBe(
      true,
    );

    const p1 = JSON.stringify([
      {
        kind: "archive_period",
        dateKey: "2026-10-01",
        startAt: Date.parse("2026-10-01T00:00:00.000Z"),
        endAtExclusive: Date.parse("2026-10-02T00:00:00.000Z"),
        metrics: { visitors: 120, sessions: 140, pageviews: 310, payments: 4, grossMinor: 19600 },
      },
    ]);
    const p2 = JSON.stringify([
      {
        kind: "archive_period",
        dateKey: "2026-10-02",
        startAt: Date.parse("2026-10-02T00:00:00.000Z"),
        endAtExclusive: Date.parse("2026-10-03T00:00:00.000Z"),
        metrics: { visitors: 90, sessions: 105, pageviews: 220, payments: 2, grossMinor: 9800 },
      },
    ]);
    writeFileSync(path.join(archiveDir, "page-1.json"), p1, "utf8");
    writeFileSync(path.join(archiveDir, "page-2.json"), p2, "utf8");
    writeFileSync(
      path.join(archiveDir, "manifest.json"),
      JSON.stringify({
        version: 1,
        domain: "fixture.example.test",
        timezone: "UTC",
        currency: "USD",
        startAt: Date.parse("2026-10-01T00:00:00.000Z"),
        endAtExclusive: Date.parse("2026-10-03T00:00:00.000Z"),
        pages: [
          { path: "page-1.json", sha256: await sha256Hex(p1), kind: "rollups", rows: 1 },
          { path: "page-2.json", sha256: await sha256Hex(p2), kind: "rollups", rows: 1 },
        ],
      }),
      "utf8",
    );

    const dryRunRes = await runImportCommand({
      dir: fixtureDir,
      from: archiveDir,
      websiteId: "dfid_fixture1234567890ab",
      domain: "fixture.example.test",
      dryRun: true,
    });
    expect(dryRunRes.status).toBe("dry_run");
    expect(dryRunRes.stats.rows).toBe(2);

    const partialRes = await runImportCommand({
      dir: fixtureDir,
      from: archiveDir,
      websiteId: "dfid_fixture1234567890ab",
      domain: "fixture.example.test",
      maxPagesPerBatch: 1,
    });
    expect(partialRes.status).toBe("incomplete");
    expect(partialRes.importRunId).toBeTruthy();

    const resumedRes = await runImportCommand({
      dir: fixtureDir,
      from: archiveDir,
      websiteId: "dfid_fixture1234567890ab",
      domain: "fixture.example.test",
      resumeRunId: partialRes.importRunId!,
    });
    expect(resumedRes.status).toBe("complete");
    expect(resumedRes.stats.pages).toBe(2);
    expect(resumedRes.stats.visitors).toBe(210);

    const zipPath = path.join(archiveDir, "plausible.zip");
    writeFileSync(
      zipPath,
      buildStoredZip([
        {
          name: "visitors.csv",
          content: "date,visitors,visits,pageviews,bounces,visit_duration\n2026-10-03,30,35,80,10,45\n",
        },
      ]),
    );
    const zipRes = await runImportCommand({
      dir: fixtureDir,
      from: zipPath,
      websiteId: "dfid_fixture1234567890ab",
    });
    expect(zipRes.status).toBe("complete");
    expect(zipRes.stats.visitors).toBe(30);

    const csvPath = path.join(archiveDir, "extra.csv");
    writeFileSync(
      csvPath,
      "date,visitors,sessions,pageviews,payments,revenue\n2026-10-04,15,18,40,1,49\n",
      "utf8",
    );
    const csvRes = await runImportCommand({
      dir: fixtureDir,
      from: csvPath,
      websiteId: "dfid_fixture1234567890ab",
    });
    expect(csvRes.status).toBe("complete");
    expect(csvRes.stats.visitors).toBe(15);

    const exportJsonPath = path.join(archiveDir, "export.json");
    writeFileSync(
      exportJsonPath,
      JSON.stringify({
        currency: "USD",
        timeseries: [
          {
            timestamp: "2026-10-05T00:00:00.000Z",
            visitors: 25,
            sessions: 30,
            pageviews: 65,
            revenue: 98,
            payments: 2,
          },
        ],
      }),
      "utf8",
    );
    const directJsonRes = await runImportCommand({
      dir: fixtureDir,
      source: "json",
      from: exportJsonPath,
      websiteId: "dfid_fixture1234567890ab",
    });
    expect(directJsonRes.status).toBe("complete");
    expect(directJsonRes.stats.visitors).toBe(25);

    const verifyReport = await runVerifyCommand({
      dir: fixtureDir,
      websiteId: "dfid_fixture1234567890ab",
    });
    expect(verifyReport.ok).toBe(true);
    expect(verifyReport.envStatus.hasEncryptionKeys).toBe(true);
    expect(verifyReport.envStatus.hasDatafestKeys).toBe(true);
    expect(verifyReport.checks).toHaveLength(12);
    expect(verifyReport.checks.every((c) => c.ok)).toBe(true);

    const rollbackRes = await runSetupRollback({ dir: fixtureDir });
    expect(rollbackRes.restoredFiles).toContain(".env");
    expect(readFileSync(path.join(fixtureDir, "app", "layout.tsx"), "utf8")).toBe(originalLayout);
    expect(readFileSync(path.join(fixtureDir, ".env"), "utf8")).toBe(originalEnv);
    expect(existsSync(path.join(fixtureDir, "app", "api", "datafest", "[...path]", "route.ts"))).toBe(false);
    expect(existsSync(path.join(fixtureDir, ".env.local"))).toBe(false);
    expect(existsSync(path.join(fixtureDir, "datafest.db"))).toBe(false);
    expect(existsSync(path.join(fixtureDir, ".datafest"))).toBe(false);
  });

  test("embedded Drizzle and Convex detect -> setup -> rollback preserve and restore host schemas cleanly", async () => {
    const drizzleDir = makeTempDir("df-setup-drizzle-");
    mkdirSync(path.join(drizzleDir, "src", "db"), { recursive: true });
    const origDrizzleSchema = `import { pgTable, text } from "drizzle-orm/pg-core";\nexport const users = pgTable("users", { id: text("id").primaryKey() });\n`;
    writeFileSync(
      path.join(drizzleDir, "package.json"),
      JSON.stringify({ dependencies: { "drizzle-orm": "^0.40.0", pg: "^8.13.0" } }),
      "utf8",
    );
    writeFileSync(path.join(drizzleDir, "src", "db", "schema.ts"), origDrizzleSchema, "utf8");

    expect(detectDataFestProject(drizzleDir).recommendation).toBe("embedded-drizzle");
    const setupD = await runSetupCommand({ dir: drizzleDir });
    expect(setupD.mode).toBe("embedded-drizzle");
    const patchedD = readFileSync(path.join(drizzleDir, "src", "db", "schema.ts"), "utf8");
    expect(patchedD).toContain("defineDataFestPgSchema");
    expect(patchedD).toContain(`export const users`);
    expect(existsSync(path.join(drizzleDir, "src", "lib", "datafest.ts"))).toBe(true);
    expect(existsSync(path.join(drizzleDir, "datafest.config.json"))).toBe(true);
    const drizzleCfg = JSON.parse(readFileSync(path.join(drizzleDir, "datafest.config.json"), "utf8")) as {
      mode: string;
      tablePrefix: string;
    };
    expect(drizzleCfg.mode).toBe("embedded-drizzle");
    expect(drizzleCfg.tablePrefix).toBe("df_");
    await runSetupRollback({ dir: drizzleDir });
    expect(readFileSync(path.join(drizzleDir, "src", "db", "schema.ts"), "utf8")).toBe(origDrizzleSchema);
    expect(existsSync(path.join(drizzleDir, "src", "lib", "datafest.ts"))).toBe(false);
    expect(existsSync(path.join(drizzleDir, "datafest.config.json"))).toBe(false);

    const convexDir = makeTempDir("df-setup-convex-");
    mkdirSync(path.join(convexDir, "convex"), { recursive: true });
    const origConvexSchema = `import { defineSchema, defineTable } from "convex/server";\nimport { v } from "convex/values";\nexport default defineSchema({\n  users: defineTable({ email: v.string() }),\n});\n`;
    writeFileSync(
      path.join(convexDir, "package.json"),
      JSON.stringify({ dependencies: { convex: "^1.31.0" } }),
      "utf8",
    );
    writeFileSync(path.join(convexDir, "convex", "schema.ts"), origConvexSchema, "utf8");

    expect(detectDataFestProject(convexDir).recommendation).toBe("embedded-convex");
    let out = "";
    const io: CliIo = {
      stdout: (s) => {
        out += s;
      },
      stderr: () => {},
      env: process.env,
    };
    const code = await runCli(["setup", "apply", "--dir", convexDir, "--json"], io);
    expect(code).toBe(0);
    expect(JSON.parse(out).mode).toBe("embedded-convex");
    const patchedC = readFileSync(path.join(convexDir, "convex", "schema.ts"), "utf8");
    expect(patchedC).toContain("defineDataFestTables");
    expect(patchedC).toContain("users: defineTable");
    expect(existsSync(path.join(convexDir, "convex", "datafest.ts"))).toBe(true);
    expect(existsSync(path.join(convexDir, "convex", "datafestNode.ts"))).toBe(true);
    expect(existsSync(path.join(convexDir, "convex", "http.ts"))).toBe(true);
    expect(existsSync(path.join(convexDir, "convex", "crons.ts"))).toBe(true);
    const parsedConvexEnv = parseEnvText(readFileSync(path.join(convexDir, ".env"), "utf8"));
    expect(parsedConvexEnv.DATAFEST_STORAGE_MODE).toBe("convex");

    expect(await runCli(["setup", "rollback", "--dir", convexDir, "--json"], io)).toBe(0);
    expect(readFileSync(path.join(convexDir, "convex", "schema.ts"), "utf8")).toBe(origConvexSchema);
    expect(existsSync(path.join(convexDir, "convex", "datafest.ts"))).toBe(false);
    expect(existsSync(path.join(convexDir, "convex", "crons.ts"))).toBe(false);
  });

  test("CLI help, bare setup safety, setup website+token minting, tokens mint, relative sqlite path, dry-run zero-mutation, websiteId precedence & verify cleanup", async () => {
    const capture = () => {
      let stdout = "";
      let stderr = "";
      const io: CliIo = {
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        },
        env: process.env,
      };
      return { io, out: () => stdout, err: () => stderr };
    };

    const bareDir = makeTempDir("df-bare-setup-");
    writeFileSync(path.join(bareDir, "index.html"), "<html></html>", "utf8");
    const bareCap = capture();
    expect(await runCli(["setup", "--dir", bareDir], bareCap.io)).toBe(0);
    expect(bareCap.out()).toContain("datafest setup");
    expect(bareCap.out()).toContain("--mint-token");
    expect(bareCap.out()).toContain("--table-prefix");
    expect(existsSync(path.join(bareDir, ".env"))).toBe(false);
    expect(existsSync(path.join(bareDir, "datafest.db"))).toBe(false);

    const setupHelpCap = capture();
    expect(await runCli(["setup", "--help"], setupHelpCap.io)).toBe(0);
    expect(setupHelpCap.out()).toContain("detect");
    expect(setupHelpCap.out()).toContain("apply");
    expect(setupHelpCap.out()).toContain("rollback");
    expect(setupHelpCap.out()).toContain("--force");

    const setupApplyHelpCap = capture();
    expect(await runCli(["setup", "apply", "--help"], setupApplyHelpCap.io)).toBe(0);
    expect(setupApplyHelpCap.out()).toContain("Usage: datafest setup apply");
    expect(setupApplyHelpCap.out()).toContain("--mint-token");
    expect(setupApplyHelpCap.out()).toContain("--table-prefix");

    const importHelpCap = capture();
    expect(await runCli(["import", "--help"], importHelpCap.io)).toBe(0);
    expect(importHelpCap.out()).toContain("--dry-run");
    expect(importHelpCap.out()).toContain("--resume");

    const verifyHelpCap = capture();
    expect(await runCli(["verify", "--help"], verifyHelpCap.io)).toBe(0);
    expect(verifyHelpCap.out()).toContain("--keep-verify-data");

    const tokHelpCap = capture();
    expect(await runCli(["tokens", "--help"], tokHelpCap.io)).toBe(0);
    expect(tokHelpCap.out()).toContain("datafest tokens mint");

    const appDir = makeTempDir("df-coldstart-sq-");
    writeFileSync(
      path.join(appDir, "index.html"),
      `<script defer data-website-id="64f111111111111111111111" data-domain="coldstart.example.test" src="/js/script.js"></script>\n`,
      "utf8",
    );
    writeFileSync(
      path.join(appDir, ".env"),
      `DATAFEST_WEBSITE_ID=64f111111111111111111111\nDATAFEST_SQLITE_PATH=./nested/custom.db\n`,
      "utf8",
    );

    const archiveDir = makeTempDir("df-coldstart-arch-");
    const pageRaw = JSON.stringify([
      {
        kind: "archive_period",
        dateKey: "2026-12-15",
        startAt: Date.parse("2026-12-15T00:00:00.000Z"),
        endAtExclusive: Date.parse("2026-12-16T00:00:00.000Z"),
        metrics: { visitors: 42, sessions: 50, pageviews: 110, payments: 1, grossMinor: 4900 },
      },
    ]);
    writeFileSync(path.join(archiveDir, "page-0000.json"), pageRaw, "utf8");
    writeFileSync(
      path.join(archiveDir, "manifest.json"),
      JSON.stringify({
        version: 1,
        domain: "coldstart.example.test",
        timezone: "UTC",
        currency: "USD",
        startAt: Date.parse("2026-12-15T00:00:00.000Z"),
        endAtExclusive: Date.parse("2026-12-16T00:00:00.000Z"),
        pages: [{ path: "page-0000.json", sha256: await sha256Hex(pageRaw), kind: "rollups", rows: 1 }],
      }),
      "utf8",
    );

    const dryUninitDir = makeTempDir("df-dry-uninit-");
    const dryUninitCap = capture();
    expect(
      await runCli(
        [
          "import",
          "--dir",
          dryUninitDir,
          "--from",
          archiveDir,
          "--website-id",
          "64f999999999999999999999",
          "--dry-run",
          "--json",
        ],
        dryUninitCap.io,
      ),
    ).toBe(0);
    const dryUninitJson = JSON.parse(dryUninitCap.out()) as { status: string; websiteId: string };
    expect(dryUninitJson.status).toBe("dry_run");
    expect(dryUninitJson.websiteId).toBe("64f999999999999999999999");
    expect(existsSync(path.join(dryUninitDir, "datafest.db"))).toBe(false);

    const setupCap = capture();
    expect(
      await runCli(
        [
          "setup",
          "apply",
          "--dir",
          appDir,
          "--mode",
          "standalone",
          "--db",
          "sqlite",
          "--mint-token",
          "--json",
        ],
        setupCap.io,
      ),
    ).toBe(0);
    const setupJson = JSON.parse(setupCap.out()) as {
      websiteId: string;
      domain: string;
      databaseProvisioned: boolean;
      adminToken: string;
    };
    expect(setupJson.websiteId).toBe("64f111111111111111111111");
    expect(setupJson.domain).toBe("coldstart.example.test");
    expect(setupJson.databaseProvisioned).toBe(true);
    expect(setupJson.adminToken.startsWith("dfst_t_")).toBe(true);
    expect(existsSync(path.join(appDir, "nested", "custom.db"))).toBe(true);
    const localEnv = parseEnvText(readFileSync(path.join(appDir, ".env.local"), "utf8"));
    expect(localEnv.DATAFEST_ADMIN_TOKEN).toBe(setupJson.adminToken);

    const openedCheck = await openCliStore({ dir: appDir });
    try {
      const siteInDb = await openedCheck.store.getWebsiteById("64f111111111111111111111");
      expect(siteInDb?.domain).toBe("coldstart.example.test");
    } finally {
      await openedCheck.dialect.close();
    }

    const dryExistingCap = capture();
    expect(
      await runCli(
        [
          "import",
          "--dir",
          appDir,
          "--from",
          archiveDir,
          "--website-id",
          "64f888888888888888888888",
          "--dry-run",
          "--json",
        ],
        dryExistingCap.io,
      ),
    ).toBe(0);

    const openedAfterDry = await openCliStore({ dir: appDir });
    try {
      expect(await openedAfterDry.store.getWebsiteById("64f888888888888888888888")).toBeNull();
      expect(await openedAfterDry.store.listImportRuns("64f111111111111111111111")).toHaveLength(0);
      expect(await openedAfterDry.store.listImportRuns("64f888888888888888888888")).toHaveLength(0);
    } finally {
      await openedAfterDry.dialect.close();
    }

    const explicitImportRes = await runImportCommand({
      dir: appDir,
      from: archiveDir,
      websiteId: "64f777777777777777777777",
      domain: "override.example.test",
    });
    expect(explicitImportRes.websiteId).toBe("64f777777777777777777777");
    const openedAfterExplicit = await openCliStore({ dir: appDir });
    try {
      const overrideSite = await openedAfterExplicit.store.getWebsiteById("64f777777777777777777777");
      expect(overrideSite?.domain).toBe("override.example.test");
      const runsOrig = await openedAfterExplicit.store.listImportRuns("64f111111111111111111111");
      expect(runsOrig).toHaveLength(0);
    } finally {
      await openedAfterExplicit.dialect.close();
    }

    const mintSiteKeyCap = capture();
    expect(
      await runCli(
        [
          "tokens",
          "mint",
          "--dir",
          appDir,
          "--scope",
          "website",
          "--website-id",
          "64f111111111111111111111",
          "--name",
          "CI Key",
          "--json",
        ],
        mintSiteKeyCap.io,
      ),
    ).toBe(0);
    const siteKeyJson = JSON.parse(mintSiteKeyCap.out()) as {
      id: string;
      token: string;
      scope: string;
      websiteId: string;
    };
    expect(siteKeyJson.token.startsWith("dfst_k_")).toBe(true);
    expect(siteKeyJson.scope).toBe("website");
    expect(siteKeyJson.websiteId).toBe("64f111111111111111111111");

    const srv = await startStandaloneServer({
      dir: appDir,
      port: 0,
      noUi: true,
      offlineFx: true,
    });
    try {
      const ovRes = await fetch(
        `${srv.url}/api/v1/analytics/overview?websiteId=64f111111111111111111111`,
        { headers: { authorization: `Bearer ${setupJson.adminToken}` } },
      );
      expect(ovRes.status).toBe(200);
    } finally {
      await srv.stop();
    }

    const verifyClean = await runVerifyCommand({
      dir: appDir,
      websiteId: "64f111111111111111111111",
    });
    expect(verifyClean.ok).toBe(true);
    expect(verifyClean.cleanedUp).toBe(true);

    const openedAfterVerify = await openCliStore({ dir: appDir });
    try {
      const visitorsAfterClean = await openedAfterVerify.store.queryVisitors({
        websiteId: "64f111111111111111111111",
        startAt: 0,
        endAtExclusive: Date.now() + 60_000,
        timezone: "UTC",
        currency: "USD",
        limit: 50,
        offset: 0,
      });
      expect(visitorsAfterClean.rows.some((r) => r.traitName === "Verify Probe")).toBe(false);
      const genericConn = await openedAfterVerify.store.getIntegrationConnection(
        "64f111111111111111111111",
        "generic",
      );
      expect(genericConn).toBeNull();
      const rateRowsLocal = await openedAfterVerify.dialect.queryAll<{ id: string }>(
        `SELECT id FROM auth_sessions WHERE kind = 'rate_limit'`,
      );
      expect(rateRowsLocal).toHaveLength(0);
    } finally {
      await openedAfterVerify.dialect.close();
    }

    const verifyKeep = await runVerifyCommand({
      dir: appDir,
      websiteId: "64f111111111111111111111",
      keepVerifyData: true,
    });
    expect(verifyKeep.ok).toBe(true);
    expect(verifyKeep.cleanedUp).toBe(false);
    const openedAfterKeep = await openCliStore({ dir: appDir });
    try {
      const visitorsAfterKeep = await openedAfterKeep.store.queryVisitors({
        websiteId: "64f111111111111111111111",
        startAt: 0,
        endAtExclusive: Date.now() + 60_000,
        timezone: "UTC",
        currency: "USD",
        limit: 50,
        offset: 0,
      });
      expect(visitorsAfterKeep.rows.some((r) => r.traitName === "Verify Probe")).toBe(true);
    } finally {
      await openedAfterKeep.dialect.close();
    }
  });

  test("embedded Drizzle setup overwrites DATABASE_URL, scaffolds [[...slug]] route, coerces serial/Date & supports PG verify", async () => {
    const nextDrizzleDir = makeTempDir("df-next-drizzle-");
    mkdirSync(path.join(nextDrizzleDir, "db"), { recursive: true });
    mkdirSync(path.join(nextDrizzleDir, "app", "api", "webhooks", "stripe"), { recursive: true });
    mkdirSync(path.join(nextDrizzleDir, "src"), { recursive: true });

    writeFileSync(
      path.join(nextDrizzleDir, "package.json"),
      JSON.stringify({
        name: "next-drizzle-fixture",
        dependencies: { next: "16.2.9", react: "19.2.4", "drizzle-orm": "^0.45.4", pg: "^8.23.1" },
      }),
      "utf8",
    );
    writeFileSync(
      path.join(nextDrizzleDir, ".env"),
      `DATABASE_URL=postgres://stale:stale@localhost:5432/stale\nDATAFEST_WEBSITE_ID=64f222222222222222222222\n`,
      "utf8",
    );
    writeFileSync(
      path.join(nextDrizzleDir, "db", "schema.ts"),
      [
        `import { integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";`,
        `export const users = pgTable("users", {`,
        `  id: serial("id").primaryKey(),`,
        `  email: text("email").notNull(),`,
        `  name: text("name").notNull(),`,
        `  plan: text("plan").notNull(),`,
        `  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),`,
        `});`,
        `export const orders = pgTable("orders", {`,
        `  id: serial("id").primaryKey(),`,
        `  userId: integer("user_id").notNull(),`,
        `  amountMinor: integer("amount_minor").notNull(),`,
        `  currency: text("currency").notNull(),`,
        `  status: text("status").notNull(),`,
        `  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),`,
        `});`,
        ``,
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      path.join(nextDrizzleDir, "app", "layout.tsx"),
      [
        `import Script from "next/script";`,
        `export default function RootLayout({ children }: { children: React.ReactNode }) {`,
        `  return (`,
        `    <html>`,
        `      <body>`,
        `        <Script defer data-website-id="64f222222222222222222222" data-api-url="/api/datafest/events" src="/api/datafest/js/script.js" />`,
        `        {children}`,
        `      </body>`,
        `    </html>`,
        `  );`,
        `}`,
        ``,
      ].join("\n"),
      "utf8",
    );

    const pg = await startEphemeralPostgres();
    const databaseUrl = pg.databaseUrl;

    try {
      const setupRes = await runSetupCommand({
        dir: nextDrizzleDir,
        mode: "drizzle",
        tablePrefix: "df_",
        ...(databaseUrl ? { databaseUrl, mintToken: true } : {}),
      });
      expect(setupRes.mode).toBe("embedded-drizzle");
      expect(setupRes.tablePrefix).toBe("df_");
      expect(setupRes.createdProxyRoute).toBe("app/api/datafest/[[...slug]]/route.ts");
      if (databaseUrl) {
        expect(setupRes.databaseProvisioned).toBe(true);
        expect(setupRes.websiteId).toBe("64f222222222222222222222");
        expect(setupRes.adminToken?.startsWith("dfst_t_")).toBe(true);
        const envMain = parseEnvText(readFileSync(path.join(nextDrizzleDir, ".env"), "utf8"));
        const envLocal = parseEnvText(readFileSync(path.join(nextDrizzleDir, ".env.local"), "utf8"));
        expect(envMain.DATABASE_URL).toBe(databaseUrl);
        expect(envLocal.DATABASE_URL).toBe(databaseUrl);
        expect(statSync(path.join(nextDrizzleDir, ".env")).mode & 0o777).toBe(0o600);
        expect(statSync(path.join(nextDrizzleDir, ".env.local")).mode & 0o777).toBe(0o600);
      }

      const generatedRuntime = readFileSync(path.join(nextDrizzleDir, "src", "lib", "datafest.ts"), "utf8");
      expect(generatedRuntime).toContain("EmbeddedAuthAdapter");
      expect(generatedRuntime).toContain("createDrizzleAnalyticsStore");
      expect(generatedRuntime).toContain("createDrizzleUserBridge");
      expect(generatedRuntime).toContain("createMcpHttpExecutor");
      expect(generatedRuntime).toContain("mcpHandler:");
      expect(generatedRuntime).toContain("parseNumericUserId");
      expect(generatedRuntime).toContain("toTimestampMs");
      expect(generatedRuntime).toContain("export const datafestHandler");
      expect(generatedRuntime).toContain("resolveVerifiedHostUser");
      expect(generatedRuntime).not.toContain("x-host-user-id");

      const catchAllCode = readFileSync(
        path.join(nextDrizzleDir, "app", "api", "datafest", "[[...slug]]", "route.ts"),
        "utf8",
      );
      expect(catchAllCode).toContain("datafestHandler");
      expect(catchAllCode).toContain("resolvePlatformIngress");
      expect(catchAllCode).not.toContain("cf-connecting-ip");
      expect(catchAllCode).not.toContain("x-vercel-forwarded-for");

      if (databaseUrl) {
        const archDir = makeTempDir("df-pg-arch-");
        const pRaw = JSON.stringify([
          {
            kind: "archive_period",
            dateKey: "2026-12-14",
            startAt: Date.parse("2026-12-14T00:00:00.000Z"),
            endAtExclusive: Date.parse("2026-12-15T00:00:00.000Z"),
            metrics: { visitors: 19, sessions: 22, pageviews: 44, payments: 1, grossMinor: 2900 },
          },
        ]);
        writeFileSync(path.join(archDir, "page-0.json"), pRaw, "utf8");
        writeFileSync(
          path.join(archDir, "manifest.json"),
          JSON.stringify({
            version: 1,
            domain: "saas.example.test",
            timezone: "UTC",
            currency: "USD",
            startAt: Date.parse("2026-12-14T00:00:00.000Z"),
            endAtExclusive: Date.parse("2026-12-15T00:00:00.000Z"),
            pages: [{ path: "page-0.json", sha256: await sha256Hex(pRaw), kind: "rollups", rows: 1 }],
          }),
          "utf8",
        );

        const impRes = await runImportCommand({ dir: nextDrizzleDir, from: archDir });
        expect(impRes.status).toBe("complete");
        expect(impRes.websiteId).toBe("64f222222222222222222222");

        const verifyPg = await runVerifyCommand({
          dir: nextDrizzleDir,
          websiteId: "64f222222222222222222222",
        });
        expect(verifyPg.ok).toBe(true);
        expect(verifyPg.cleanedUp).toBe(true);

        const openedPg = await openCliStore({ dir: nextDrizzleDir });
        try {
          expect(openedPg.mode).toBe("embedded-drizzle");
          expect(openedPg.tablePrefix).toBe("df_");
          const visPg = await openedPg.store.queryVisitors({
            websiteId: "64f222222222222222222222",
            startAt: 0,
            endAtExclusive: Date.now() + 60_000,
            timezone: "UTC",
            currency: "USD",
            limit: 50,
            offset: 0,
          });
          expect(visPg.rows.some((r) => r.traitName === "Verify Probe")).toBe(false);
          expect(verifyPg.checks).toHaveLength(12);
          const rateLimitRows = await openedPg.dialect.queryAll<{ id: string }>(
            `SELECT id FROM "df_auth_sessions" WHERE kind = 'rate_limit'`,
          );
          expect(rateLimitRows).toHaveLength(0);
        } finally {
          await openedPg.dialect.close();
        }
      }
    } finally {
      await pg.stop();
    }
  });

  test("regression: dev/start --help, strict setup apply --json stdout, --owner-user-id, verify --url 12 checks + rate_limit cleanup, tracker_config_clean & --root-proxy", async () => {
    const capture = () => {
      let stdout = "";
      let stderr = "";
      const io: CliIo = {
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        },
        env: process.env,
      };
      return { io, out: () => stdout, err: () => stderr };
    };

    const devHelp = capture();
    expect(await runCli(["dev", "--help"], devHelp.io)).toBe(0);
    expect(devHelp.out()).toContain("datafest dev");
    expect(devHelp.out()).toContain("--ui-url");
    expect(devHelp.out()).toContain("--no-ui");
    expect(devHelp.out()).toContain("Examples:");

    const startHelp = capture();
    expect(await runCli(["start", "--help"], startHelp.io)).toBe(0);
    expect(startHelp.out()).toContain("datafest start");
    expect(startHelp.out()).toContain("--database-url");
    expect(startHelp.out()).toContain("--table-prefix");
    expect(startHelp.out()).toContain("Examples:");

    const helpStart = capture();
    expect(await runCli(["help", "start"], helpStart.io)).toBe(0);
    expect(helpStart.out()).toContain("datafest start");

    const cliDir = makeTempDir("df-reg-cli-");
    mkdirSync(path.join(cliDir, "app"), { recursive: true });
    writeFileSync(
      path.join(cliDir, "package.json"),
      JSON.stringify({ name: "reg-next-app", dependencies: { next: "16.2.9", react: "19.2.4" } }),
      "utf8",
    );
    writeFileSync(
      path.join(cliDir, "app", "layout.tsx"),
      [
        `import Script from "next/script";`,
        `export default function RootLayout({ children }: { children: React.ReactNode }) {`,
        `  return <html><body><Script defer data-website-id="67c111111111111111111111" data-api-url="/api/datafest/events" src="/api/datafest/js/script.js" />{children}</body></html>;`,
        `}`,
        ``,
      ].join("\n"),
      "utf8",
    );

    const binPath = path.resolve(import.meta.dir, "..", "bin.ts");
    const setupStdout = execFileSync(
      process.execPath,
      [
        binPath,
        "setup",
        "apply",
        "--dir",
        cliDir,
        "--mode",
        "standalone",
        "--db",
        "sqlite",
        "--domain",
        "reg.example.test",
        "--owner-user-id",
        "42",
        "--mint-token",
        "--json",
      ],
      { encoding: "utf8" },
    );
    expect(setupStdout.trimStart().startsWith("{")).toBe(true);
    const parsedSetup = JSON.parse(setupStdout) as {
      websiteId: string;
      ownerUserId: string;
      adminToken: string;
      databaseProvisioned: boolean;
      createdProxyRoute: string | null;
    };
    expect(parsedSetup.ownerUserId).toBe("42");
    expect(parsedSetup.databaseProvisioned).toBe(true);
    expect(parsedSetup.adminToken.startsWith("dfst_t_")).toBe(true);
    expect(parsedSetup.createdProxyRoute).toBe("app/api/datafest/[...path]/route.ts");

    const openedOwner = await openCliStore({ dir: cliDir });
    try {
      const site = await openedOwner.store.getWebsiteById(parsedSetup.websiteId);
      expect(site?.ownerUserId).toBe("42");
    } finally {
      await openedOwner.dialect.close();
    }

    const defaultOwnerDir = makeTempDir("df-default-owner-");
    const defaultOwnerRes = await runSetupCommand({
      dir: defaultOwnerDir,
      mode: "standalone",
      db: "sqlite",
      domain: "default-owner.example.test",
    });
    expect(defaultOwnerRes.ownerUserId).toBe("setup_owner");

    const updatedOwnerOut = execFileSync(
      process.execPath,
      [
        binPath,
        "setup",
        "apply",
        "--dir",
        cliDir,
        "--mode",
        "standalone",
        "--db",
        "sqlite",
        "--owner-user-id",
        "99",
        "--mint-token",
        "--json",
      ],
      { encoding: "utf8" },
    );
    const updatedSetup = JSON.parse(updatedOwnerOut) as {
      ownerUserId: string;
      adminToken: string;
    };
    expect(updatedSetup.ownerUserId).toBe("99");
    const openedOwnerUpdated = await openCliStore({ dir: cliDir });
    try {
      const site = await openedOwnerUpdated.store.getWebsiteById(parsedSetup.websiteId);
      expect(site?.ownerUserId).toBe("99");
    } finally {
      await openedOwnerUpdated.dialect.close();
    }

    const rootProxyDir = makeTempDir("df-root-proxy-");
    mkdirSync(path.join(rootProxyDir, "app"), { recursive: true });
    writeFileSync(
      path.join(rootProxyDir, "package.json"),
      JSON.stringify({ name: "root-proxy-next", dependencies: { next: "16.2.9" } }),
      "utf8",
    );
    writeFileSync(
      path.join(rootProxyDir, "app", "layout.tsx"),
      `<Script defer data-website-id="67d111111111111111111111" src="/js/script.js" />\n`,
      "utf8",
    );
    const rootSetup = await runSetupCommand({ dir: rootProxyDir, rootProxy: true });
    expect(rootSetup.createdProxyRoute).toBeNull();
    expect(existsSync(path.join(rootProxyDir, "app", "api", "datafest", "[...path]", "route.ts"))).toBe(
      false,
    );

    const srv = await startStandaloneServer({
      dir: cliDir,
      port: 0,
      noUi: true,
      offlineFx: true,
    });
    try {
      const verifyUrlRes = await runVerifyCommand({
        dir: cliDir,
        url: srv.url,
        websiteId: parsedSetup.websiteId,
        token: updatedSetup.adminToken,
      });
      expect(verifyUrlRes.ok).toBe(true);
      expect(verifyUrlRes.cleanedUp).toBe(true);
      expect(verifyUrlRes.checks).toHaveLength(12);
      expect(verifyUrlRes.checks.every((c) => c.ok)).toBe(true);
      expect(
        verifyUrlRes.checks.some((c) => c.name === "tracker_config_clean" && c.ok),
      ).toBe(true);
      expect(
        verifyUrlRes.checks.some((c) => c.name === "payment_webhook_idempotency" && c.ok),
      ).toBe(true);
      expect(verifyUrlRes.checks.some((c) => c.name === "mcp_tool_parity" && c.ok)).toBe(true);
    } finally {
      await srv.stop();
    }

    const openedAfterUrl = await openCliStore({ dir: cliDir });
    try {
      const rateRows = await openedAfterUrl.dialect.queryAll<{ id: string }>(
        `SELECT id FROM auth_sessions WHERE kind = 'rate_limit'`,
      );
      expect(rateRows).toHaveLength(0);
      const genericConn = await openedAfterUrl.store.getIntegrationConnection(
        parsedSetup.websiteId,
        "generic",
      );
      expect(genericConn).toBeNull();
    } finally {
      await openedAfterUrl.dialect.close();
    }
  });

  test("rejects sibling-prefix archive path traversal and writes .env with 0o600 permissions", async () => {
    const baseDir = makeTempDir("df-sec-");
    const appDir = path.join(baseDir, "app");
    const exportDir = path.join(baseDir, "export");
    const siblingDir = path.join(baseDir, "export-sibling");
    mkdirSync(appDir, { recursive: true });
    mkdirSync(exportDir, { recursive: true });
    mkdirSync(siblingDir, { recursive: true });

    const envPath = path.join(appDir, ".env");
    upsertEnvFile(envPath, { DATAFEST_TEST_SECRET: "secret_value" });
    expect(statSync(envPath).mode & 0o777).toBe(0o600);

    const evilRaw = JSON.stringify([
      {
        kind: "archive_period",
        dateKey: "2026-12-14",
        startAt: Date.parse("2026-12-14T00:00:00.000Z"),
        endAtExclusive: Date.parse("2026-12-15T00:00:00.000Z"),
        metrics: { visitors: 1, sessions: 1, pageviews: 1, payments: 0, grossMinor: 0 },
      },
    ]);
    writeFileSync(path.join(siblingDir, "evil.json"), evilRaw, "utf8");
    writeFileSync(
      path.join(exportDir, "manifest.json"),
      JSON.stringify({
        version: 1,
        domain: "sec.example.test",
        timezone: "UTC",
        currency: "USD",
        startAt: Date.parse("2026-12-14T00:00:00.000Z"),
        endAtExclusive: Date.parse("2026-12-15T00:00:00.000Z"),
        pages: [
          {
            path: "../export-sibling/evil.json",
            sha256: await sha256Hex(evilRaw),
            kind: "rollups",
            rows: 1,
          },
        ],
      }),
      "utf8",
    );

    await runSetupCommand({
      dir: appDir,
      mode: "standalone",
      db: "sqlite",
      domain: "sec.example.test",
    });

    await expect(
      runImportCommand({
        dir: appDir,
        from: exportDir,
        source: "json",
      }),
    ).rejects.toThrow(/Invalid archive page path/i);
  });

  test("mintTokenOnStore rejects wildcard '*' and unknown scopes with 400 invalid_scope and accepts canonical scopes", async () => {
    const appDir = makeTempDir("df-mint-scopes-");
    await runSetupCommand({
      dir: appDir,
      mode: "standalone",
      db: "sqlite",
      domain: "scopes.example.test",
    });

    const opened = await openCliStore({ dir: appDir });
    try {
      const sites = await opened.store.listWebsitesForUser("setup_owner");
      const site = sites[0] ?? null;
      expect(site).not.toBeNull();

      for (const badScopes of [
        ["*"],
        ["analytics:read", "*"],
        ["unknown:scope"],
        ["   "],
      ]) {
        let caught: unknown;
        try {
          await mintTokenOnStore(opened.store, {
            ownerUserId: "setup_owner",
            site,
            scope: "account",
            scopes: badScopes,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeDefined();
        expect((caught as { status?: number }).status).toBe(400);
        expect((caught as { code?: string }).code).toBe("invalid_scope");
      }

      let websiteWildcardErr: unknown;
      try {
        await mintTokenOnStore(opened.store, {
          ownerUserId: "setup_owner",
          site,
          scope: "website",
          scopes: ["*"],
        });
      } catch (err) {
        websiteWildcardErr = err;
      }
      expect(websiteWildcardErr).toBeDefined();
      expect((websiteWildcardErr as { status?: number }).status).toBe(400);
      expect((websiteWildcardErr as { code?: string }).code).toBe("invalid_scope");

      const valid = await mintTokenOnStore(opened.store, {
        ownerUserId: "setup_owner",
        site,
        scope: "account",
        scopes: ["analytics:read", "api-keys:read", "bot-credentials:read"],
      });
      expect(valid.permissions).toEqual(["analytics:read", "api-keys:read", "bot-credentials:read"]);
    } finally {
      await opened.dialect.close();
    }
  });
});
