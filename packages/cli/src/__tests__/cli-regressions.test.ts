import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createSqliteStore } from "@datafest/adapter-sql";
import {
  escapeCsvCell,
  formatCliError,
  parseEnvText,
  resolveCliSettings,
} from "../config";
import { runCli, runExportCommand, runLoginCommand, runWhoamiCommand, type CliIo } from "../commands";
import { parseCliArgs } from "../config";
import {
  buildConvexDatafestNodeTemplate,
  buildConvexDatafestTemplate,
  buildConvexHttpTemplate,
  buildDrizzleRuntimeTemplate,
  buildNextProxyRouteTemplate,
  detectDataFestProject,
  mintTokenOnStore,
  runSetupCommand,
} from "../setup";
import { createEnvMailerAdapter, startStandaloneServer } from "../server";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function captureIo(extraEnv: Record<string, string | undefined> = {}, fetchFn?: typeof fetch): {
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
      env: { ...process.env, ...extraEnv },
      ...(fetchFn ? { fetchFn } : {}),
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

describe("@datafest/cli regression suite", () => {
  test("login config precedence ignores DATAFEST_PUBLIC_URL/DATAFEST_API_KEY and whoami falls back on 403/404", async () => {
    const homeDir = makeTempDir("df-cli-prec-");
    const envWithLogin = {
      DATAFEST_CONFIG_DIR: homeDir,
      DATAFEST_PUBLIC_URL: "https://public.ignored.example.com",
      DATAFEST_API_KEY: "dfst_k_import_key_ignored",
    };

    const loginMockFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.logged-in.example.com/api/v1/admin/account") {
        return new Response(JSON.stringify({ status: "error", error: "Not found" }), { status: 404 });
      }
      if (url.startsWith("https://api.logged-in.example.com/api/v1/analytics/metadata")) {
        return new Response(
          JSON.stringify({ status: "success", data: { domain: "example.com", timezone: "UTC", currency: "USD" } }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const loginRes = await runLoginCommand(
      parseCliArgs(["login", "--url", "https://api.logged-in.example.com", "--token", "dfst_t_saved_token_123456"]),
      captureIo(envWithLogin, loginMockFetch).io,
    );
    expect(loginRes.loggedIn).toBe(true);
    expect(loginRes.verifiedVia).toBe("metadata");

    const resolved = resolveCliSettings({}, envWithLogin);
    expect(resolved.apiBase).toBe("https://api.logged-in.example.com");
    expect(resolved.token).toBe("dfst_t_saved_token_123456");

    const explicitOverride = resolveCliSettings(
      {},
      {
        ...envWithLogin,
        DATAFEST_API_URL: "https://override.example.com",
        DATAFEST_ADMIN_TOKEN: "dfst_t_admin_env_override",
      },
    );
    expect(explicitOverride.apiBase).toBe("https://override.example.com");
    expect(explicitOverride.token).toBe("dfst_t_admin_env_override");

    const whoamiRes = await runWhoamiCommand(
      parseCliArgs(["whoami"]),
      captureIo(envWithLogin, loginMockFetch).io,
    );
    expect(whoamiRes.authenticated).toBe(true);
    expect(whoamiRes.apiBase).toBe("https://api.logged-in.example.com");
    expect(whoamiRes.scopedData).toEqual({ domain: "example.com", timezone: "UTC", currency: "USD" });
  });

  test("runExportCommand preserves JPY/BHD currency scaling, DST calendar spans, and fullwidth CSV sanitization", async () => {
    const outJpy = makeTempDir("df-exp-jpy-");
    const mockFetchJpy = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/analytics/metadata")) {
        return new Response(
          JSON.stringify({ status: "success", data: { domain: "jp.example.com", timezone: "America/New_York", currency: "JPY" } }),
          { status: 200 },
        );
      }
      if (url.includes("/analytics/overview")) {
        return new Response(JSON.stringify({ status: "success", data: { visitors: 10, revenue: 1500 } }), { status: 200 });
      }
      if (url.includes("/analytics/timeseries")) {
        return new Response(
          JSON.stringify({
            status: "success",
            data: [
              { date: "2026-03-08", visitors: 5, sessions: 5, pageviews: 10, payments: 1, revenue: 1500, bounce_rate: 20, avg_session_duration: 60 },
              { date: "2026-11-01", visitors: 6, sessions: 6, pageviews: 12, payments: 1, revenue: 200, bounce_rate: 0, avg_session_duration: 30 },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/analytics/pages")) {
        return new Response(
          JSON.stringify({ status: "success", data: [{ value: "＝1+1", visitors: 1 }] }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: "success", data: [] }), { status: 200 });
    }) as typeof fetch;

    const expJpy = await runExportCommand(
      parseCliArgs([
        "export",
        "--url",
        "https://export.example.com",
        "--token",
        "dfst_t_export_token",
        "--website-id",
        "dfid_export01",
        "--from",
        "2026-03-08",
        "--to",
        "2026-11-01",
        "--out",
        outJpy,
      ]),
      captureIo({}, mockFetchJpy).io,
    );
    expect(expJpy.timeseriesCount).toBe(2);

    const jpyPage = JSON.parse(readFileSync(path.join(outJpy, "page-001.json"), "utf8")) as Array<{
      dateKey: string;
      startAt: number;
      endAtExclusive: number;
      timezone: string;
      currency: string;
      metrics: { grossMinor: number };
    }>;
    expect(jpyPage[0]!.metrics.grossMinor).toBe(1500);
    expect(jpyPage[0]!.endAtExclusive - jpyPage[0]!.startAt).toBe(23 * 3_600_000);
    expect(jpyPage[1]!.endAtExclusive - jpyPage[1]!.startAt).toBe(25 * 3_600_000);

    const manifestJpy = JSON.parse(readFileSync(path.join(outJpy, "manifest.json"), "utf8")) as {
      startAt: number;
      endAtExclusive: number;
    };
    expect(manifestJpy.startAt).toBe(jpyPage[0]!.startAt);
    expect(manifestJpy.endAtExclusive).toBe(jpyPage[1]!.endAtExclusive);

    const pagesCsv = readFileSync(path.join(outJpy, "pages.csv"), "utf8");
    expect(pagesCsv).toContain("'＝1+1");
    expect(escapeCsvCell("＝SUM(A1)")).toBe("'＝SUM(A1)");

    const outBhd = makeTempDir("df-exp-bhd-");
    const mockFetchBhd = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/analytics/metadata")) {
        return new Response(
          JSON.stringify({ status: "success", data: { domain: "bh.example.com", timezone: "Asia/Bahrain", currency: "BHD" } }),
          { status: 200 },
        );
      }
      if (url.includes("/analytics/timeseries")) {
        return new Response(
          JSON.stringify({
            status: "success",
            data: [{ date: "2026-04-01", visitors: 3, sessions: 3, pageviews: 5, payments: 1, revenue: 12.345 }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: "success", data: [] }), { status: 200 });
    }) as typeof fetch;

    await runExportCommand(
      parseCliArgs([
        "export",
        "--url",
        "https://export.example.com",
        "--token",
        "dfst_t_export_token",
        "--website-id",
        "dfid_export02",
        "--out",
        outBhd,
      ]),
      captureIo({}, mockFetchBhd).io,
    );
    const bhdPage = JSON.parse(readFileSync(path.join(outBhd, "page-001.json"), "utf8")) as Array<{
      metrics: { grossMinor: number };
    }>;
    expect(bhdPage[0]!.metrics.grossMinor).toBe(12345);
  });

  test("tokens list includes account tokens and mintTokenOnStore enforces 20/10 caps", async () => {
    const appDir = makeTempDir("df-tok-caps-");
    const dbPath = path.join(appDir, "datafest.db");
    const opened = await createSqliteStore({ filename: dbPath, includeAuthUsers: true });
    try {
      const siteA = await opened.store.createWebsite({
        domain: "site-a.example.com",
        ownerUserId: "owner_1",
        timezone: "UTC",
        currency: "USD",
      });
      const siteB = await opened.store.createWebsite({
        domain: "site-b.example.com",
        ownerUserId: "owner_1",
        timezone: "UTC",
        currency: "USD",
      });

      const acctAll = await mintTokenOnStore(opened.store, {
        ownerUserId: "owner_1",
        scope: "account",
        name: "Account Global",
      });
      const acctSiteA = await mintTokenOnStore(opened.store, {
        ownerUserId: "owner_1",
        site: siteA,
        scope: "account",
        restrictWebsite: true,
        name: "Account Site A",
      });
      const acctSiteB = await mintTokenOnStore(opened.store, {
        ownerUserId: "owner_1",
        site: siteB,
        scope: "account",
        restrictWebsite: true,
        name: "Account Site B",
      });
      expect(acctAll.websiteId).toBeNull();
      expect(acctSiteA.websiteIds).toEqual([siteA.websiteId]);
      expect(acctSiteB.websiteIds).toEqual([siteB.websiteId]);

      const cap = captureIo();
      const code = await runCli(
        ["tokens", "list", "--dir", appDir, "--website-id", siteA.websiteId, "--json"],
        cap.io,
      );
      expect(code).toBe(0);
      const listJson = JSON.parse(cap.stdout()) as {
        tokens: Array<{ name: string | null; scope: string; websiteIds?: string[] }>;
      };
      const names = listJson.tokens.map((t) => t.name);
      expect(names).toContain("Account Global");
      expect(names).toContain("Account Site A");
      expect(names).not.toContain("Account Site B");

      for (let i = 3; i < 20; i++) {
        await mintTokenOnStore(opened.store, {
          ownerUserId: "owner_1",
          scope: "account",
          name: `Acct ${i}`,
        });
      }
      await expect(
        mintTokenOnStore(opened.store, {
          ownerUserId: "owner_1",
          scope: "account",
          name: "Acct Overflow",
        }),
      ).rejects.toThrow("Maximum of 20 active account tokens reached.");

      for (let i = 0; i < 10; i++) {
        await mintTokenOnStore(opened.store, {
          ownerUserId: "owner_1",
          site: siteA,
          scope: "website",
          name: `SiteKey ${i}`,
        });
      }
      await expect(
        mintTokenOnStore(opened.store, {
          ownerUserId: "owner_1",
          site: siteA,
          scope: "website",
          name: "SiteKey Overflow",
        }),
      ).rejects.toThrow("Maximum of 10 active API keys per website reached.");
    } finally {
      await opened.dialect.close();
    }
  });

  test("Drizzle/Convex templates, setup root-proxy/script-base-url, and embedded-convex scaffolding behavior", async () => {
    const drizzleTemplate = buildDrizzleRuntimeTemplate("../db/schema", {
      tablePrefix: "df_",
      schemaContent: `export const users = pgTable("users", { id: serial("id").primaryKey(), email: text("email") });\nexport const orders = pgTable("orders", { id: serial("id").primaryKey(), userId: integer("user_id"), amountMinor: integer("amount_minor") });`,
    });
    expect(drizzleTemplate).toContain("currency: ctx.currency");
    expect(drizzleTemplate).not.toContain(`currency: "USD"`);
    expect(drizzleTemplate).toContain("({ user, payments, visitors, ctx })");
    expect(drizzleTemplate).toContain("({ user, payments, ctx })");

    const convexNode = buildConvexDatafestNodeTemplate();
    expect(convexNode).toContain("safeFetch");
    const convexHttpNoMcp = buildConvexHttpTemplate();
    expect(convexHttpNoMcp).not.toContain("@datafest/mcp");
    const convexHttpMcp = buildConvexHttpTemplate({ includeMcp: true });
    expect(convexHttpMcp).toContain("@datafest/mcp");
    expect(convexHttpMcp).toContain("createMcpHandler:");

    const nextCfgDir = makeTempDir("df-next-cfg-");
    mkdirSync(path.join(nextCfgDir, "app"), { recursive: true });
    writeFileSync(
      path.join(nextCfgDir, "package.json"),
      JSON.stringify({ name: "next-proxy-cfg-app", dependencies: { next: "16.2.9" } }),
      "utf8",
    );
    const nextCfgSetup = await runSetupCommand({
      dir: nextCfgDir,
      rootProxy: true,
      scriptBaseUrl: "https://analytics.example.com",
    });
    expect(nextCfgSetup.createdProxyRoute).toBeNull();
    const nextCfgEnv = parseEnvText(readFileSync(path.join(nextCfgDir, ".env.local"), "utf8"));
    expect(nextCfgEnv.DATAFEST_PUBLIC_URL).toBe("https://analytics.example.com");

    const convexDir = makeTempDir("df-conv-setup-");
    mkdirSync(path.join(convexDir, "convex"), { recursive: true });
    mkdirSync(path.join(convexDir, "app"), { recursive: true });
    writeFileSync(
      path.join(convexDir, "package.json"),
      JSON.stringify({
        name: "conv-setup",
        dependencies: { next: "16.2.9", convex: "1.43.0", "@datafest/mcp": "^0.1.0" },
      }),
      "utf8",
    );
    writeFileSync(
      path.join(convexDir, "convex", "schema.ts"),
      `import { defineSchema, defineTable } from "convex/server"; export default defineSchema({ users: defineTable({}) });`,
      "utf8",
    );
    writeFileSync(
      path.join(convexDir, "app", "layout.tsx"),
      `<html lang="en"><body><main /></body></html>\n`,
      "utf8",
    );
    expect(detectDataFestProject(convexDir).recommendation).toBe("embedded-convex");
    const setupRes = await runSetupCommand({
      dir: convexDir,
      scriptBaseUrl: "https://demo-app.convex.site",
    });
    expect(setupRes.db).toBe("convex");
    expect(setupRes.createdProxyRoute).toBeNull();
    expect(statSync(path.join(convexDir, ".datafest", "backups")).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(setupRes.backupDir, "files")).mode & 0o777).toBe(0o700);
    expect(readFileSync(path.join(convexDir, "convex", "datafestNode.ts"), "utf8")).toContain("safeFetch");
    expect(readFileSync(path.join(convexDir, "convex", "http.ts"), "utf8")).toContain("createMcpHandler");
    const convEnv = parseEnvText(readFileSync(path.join(convexDir, ".env.local"), "utf8"));
    expect(convEnv.DATAFEST_PUBLIC_URL).toBe("https://demo-app.convex.site");
  });

  test("formatCliError unwraps empty-message AggregateError and startStandaloneServer({ port: 0 }) resolves actual port", async () => {
    const agg = new AggregateError(
      [new Error("connect ECONNREFUSED 127.0.0.1:5432"), new Error("connect ECONNREFUSED ::1:5432")],
      "",
    );
    const formatted = formatCliError(agg);
    expect(formatted).toContain("ECONNREFUSED 127.0.0.1:5432");

    const srvDir = makeTempDir("df-ephem-srv-");
    const srv = await startStandaloneServer({
      dir: srvDir,
      port: 0,
      noUi: true,
      offlineFx: true,
    });
    try {
      expect(srv.port).toBeGreaterThan(0);
      const res = await fetch(`${srv.url}/.well-known/oauth-authorization-server`);
      expect(res.status).toBe(200);
      const meta = (await res.json()) as { issuer: string; authorization_endpoint: string };
      expect(meta.issuer).toBe(srv.url);
      expect(meta.authorization_endpoint).toBe(`${srv.url}/api/oauth/authorize`);
    } finally {
      await srv.stop();
    }
  });

  test("buildNextProxyRouteTemplate emits stripPrefix and all HTTP methods, and generated route proxies /health, /v1/*, and /mcp", async () => {
    const template = buildNextProxyRouteTemplate();
    expect(template).toContain(`stripPrefix: "/api/datafest"`);
    expect(template).toContain("export const GET = proxy.GET;");
    expect(template).toContain("export const POST = proxy.POST;");
    expect(template).toContain("export const PUT = proxy.PUT;");
    expect(template).toContain("export const PATCH = proxy.PATCH;");
    expect(template).toContain("export const DELETE = proxy.DELETE;");
    expect(template).toContain("export const OPTIONS = proxy.OPTIONS;");

    const srvDir = makeTempDir("df-proxy-upstream-");
    const srv = await startStandaloneServer({
      dir: srvDir,
      port: 0,
      noUi: true,
      offlineFx: true,
    });
    const nextDir = makeTempDir("df-proxy-next-");
    const prevPublicUrl = process.env.DATAFEST_PUBLIC_URL;
    try {
      const owner = await srv.runtime.auth.signUpInitialOwner({
        email: "proxy-test@example.test",
        password: "proxy-password-1234",
        name: "Proxy Owner",
      });
      const site = await srv.runtime.store.createWebsite({
        ownerUserId: owner.operator.userId,
        domain: "proxy.example.test",
        timezone: "UTC",
        currency: "USD",
      });
      const tokRes = await mintTokenOnStore(srv.runtime.store, {
        ownerUserId: owner.operator.userId,
        site,
        scope: "account",
        name: "Proxy Token",
      });

      mkdirSync(path.join(nextDir, "app"), { recursive: true });
      writeFileSync(
        path.join(nextDir, "package.json"),
        JSON.stringify({ name: "next-proxy-test", dependencies: { next: "16.2.9" } }),
        "utf8",
      );
      writeFileSync(
        path.join(nextDir, "app", "layout.tsx"),
        `<html lang="en"><body><main /></body></html>\n`,
        "utf8",
      );
      await runSetupCommand({ dir: nextDir, websiteId: site.websiteId });

      const routePath = path.join(nextDir, "app", "api", "datafest", "[...path]", "route.ts");
      expect(existsSync(routePath)).toBe(true);
      const generatedCode = readFileSync(routePath, "utf8");
      expect(generatedCode).toContain(`stripPrefix: "/api/datafest"`);

      mkdirSync(path.join(nextDir, "node_modules", "@datafest"), { recursive: true });
      symlinkSync(
        path.resolve(import.meta.dir, "../../../sdk"),
        path.join(nextDir, "node_modules", "@datafest", "sdk"),
        "dir",
      );
      process.env.DATAFEST_PUBLIC_URL = srv.url;
      const routeMod = (await import(`${pathToFileURL(routePath).href}?t=${Date.now()}`)) as Record<
        string,
        (req: Request) => Promise<Response>
      >;

      const healthRes = await routeMod.GET!(new Request("https://app.example.test/api/datafest/health"));
      expect(healthRes.status).toBe(200);
      expect((await healthRes.json()).ok).toBe(true);

      const optsRes = await routeMod.OPTIONS!(
        new Request("https://app.example.test/api/datafest/events", { method: "OPTIONS" }),
      );
      expect(optsRes.status).toBe(204);

      const v1PutRes = await routeMod.PUT!(
        new Request(`https://app.example.test/api/datafest/v1/admin/websites/${site.websiteId}`, {
          method: "PUT",
          headers: {
            authorization: `Bearer ${tokRes.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ name: "Proxied Site" }),
        }),
      );
      expect(v1PutRes.status).toBe(200);
      expect((await v1PutRes.json()).data.name).toBe("Proxied Site");

      const v1PatchRes = await routeMod.PATCH!(
        new Request(`https://app.example.test/api/datafest/v1/admin/websites/${site.websiteId}`, {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${tokRes.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ name: "Proxied Patch" }),
        }),
      );
      expect(v1PatchRes.status).toBe(200);
      expect((await v1PatchRes.json()).data.name).toBe("Proxied Patch");

      const v1DelRes = await routeMod.DELETE!(
        new Request(`https://app.example.test/api/datafest/v1/goals?websiteId=${site.websiteId}&datafest_visitor_id=11111111-1111-4111-8111-111111111111`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${tokRes.token}` },
        }),
      );
      expect(v1DelRes.status).toBe(200);

      const v1OvRes = await routeMod.GET!(
        new Request(`https://app.example.test/api/datafest/v1/analytics/overview?websiteId=${site.websiteId}`, {
          headers: { authorization: `Bearer ${tokRes.token}` },
        }),
      );
      expect(v1OvRes.status).toBe(200);

      const mcpRes = await routeMod.POST!(
        new Request("https://app.example.test/api/datafest/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokRes.token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
      );
      expect(mcpRes.status).toBe(200);
      const mcpJson = (await mcpRes.json()) as { result?: { tools?: unknown[] } };
      expect(mcpJson.result?.tools?.length).toBeGreaterThanOrEqual(67);
    } finally {
      if (prevPublicUrl === undefined) {
        delete process.env.DATAFEST_PUBLIC_URL;
      } else {
        process.env.DATAFEST_PUBLIC_URL = prevPublicUrl;
      }
      await srv.stop();
    }
  });

  test("sites update honors --website-id then positional <websiteId> before configured default", async () => {
    const requestedPaths: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      requestedPaths.push(url.pathname);
      return new Response(JSON.stringify({ status: "success", data: { websiteId: url.pathname.split("/").pop() } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const env = {
      DATAFEST_API_URL: "https://api.example.test",
      DATAFEST_TOKEN: "dfst_t_sites_test",
      DATAFEST_WEBSITE_ID: "dfid_default_site",
    };

    const posCap = captureIo(env, mockFetch);
    expect(
      await runCli(["sites", "update", "dfid_positional_site", "--name", "Positional", "--json"], posCap.io),
    ).toBe(0);

    const flagCap = captureIo(env, mockFetch);
    expect(
      await runCli(
        ["sites", "update", "dfid_positional_site", "--website-id", "dfid_flag_site", "--name", "Flag", "--json"],
        flagCap.io,
      ),
    ).toBe(0);

    const defCap = captureIo(env, mockFetch);
    expect(
      await runCli(["sites", "update", "--name", "Default", "--json"], defCap.io),
    ).toBe(0);

    expect(requestedPaths).toEqual([
      "/api/v1/admin/websites/dfid_positional_site",
      "/api/v1/admin/websites/dfid_flag_site",
      "/api/v1/admin/websites/dfid_default_site",
    ]);
  });

  test("Drizzle scaffold templates import @datafest/sdk/ssrf and wire SSRF guards", () => {
    const noUsersTemplate = buildDrizzleRuntimeTemplate("../db/schema", {
      tablePrefix: "df_",
    });
    expect(noUsersTemplate).toContain(`import { createNodeSsrfGuards } from "@datafest/sdk/ssrf";`);
    expect(noUsersTemplate).toContain("webhookUrlVerifier: ssrfGuards.webhookUrlVerifier,");
    expect(noUsersTemplate).toContain("webhookDispatcher: ssrfGuards.webhookDispatcher,");
    expect(noUsersTemplate).toContain("safeFetch: ssrfGuards.safeFetch,");

    const withUsersTemplate = buildDrizzleRuntimeTemplate("../db/schema", {
      tablePrefix: "df_",
      schemaContent: `export const users = pgTable("users", { id: serial("id").primaryKey(), email: text("email") });`,
    });
    expect(withUsersTemplate).toContain(`import { createNodeSsrfGuards } from "@datafest/sdk/ssrf";`);
    expect(withUsersTemplate).toContain("webhookUrlVerifier: ssrfGuards.webhookUrlVerifier,");
    expect(withUsersTemplate).toContain("webhookDispatcher: ssrfGuards.webhookDispatcher,");
    expect(withUsersTemplate).toContain("safeFetch: ssrfGuards.safeFetch,");
  });

  test("failed archive import error JSON includes importRunId", async () => {
    const workDir = makeTempDir("df-imp-err-");
    const archiveDir = makeTempDir("df-imp-bad-arc-");
    writeFileSync(
      path.join(archiveDir, "page-001.json"),
      JSON.stringify([{ dateKey: "2026-10-01", startAt: 1790812800000, endAtExclusive: 1790899200000, metrics: { visitors: 5 } }]),
      "utf8",
    );
    writeFileSync(
      path.join(archiveDir, "manifest.json"),
      JSON.stringify({
        version: 1,
        domain: "broken-archive.example.test",
        timezone: "UTC",
        currency: "USD",
        startAt: 1790812800000,
        endAtExclusive: 1790899200000,
        pages: [{ path: "page-001.json", sha256: "0000deadbeef", kind: "rollups", rows: 1 }],
      }),
      "utf8",
    );

    const cap = captureIo();
    const code = await runCli(
      ["import", "--dir", workDir, "--from", archiveDir, "--json"],
      cap.io,
    );
    expect(code).toBe(1);
    const errPayload = JSON.parse(cap.stderr()) as {
      status: string;
      error: string;
      importRunId?: string;
    };
    expect(errPayload.status).toBe("error");
    expect(errPayload.error).toContain("checksum mismatch");
    expect(typeof errPayload.importRunId).toBe("string");
    expect(errPayload.importRunId!.length).toBeGreaterThan(0);
  });

  test("init --db libsql, incompatible dft_* DATAFEST_API_KEY filtering, and subcommand --help", async () => {
    const libsqlDir = makeTempDir("df-init-libsql-");
    const initCap = captureIo({
      DATAFEST_API_KEY: "dft_tracking_not_api_key",
      DATAFEST_WEBSITE_ID: "dfid_libsql01",
    });
    expect(
      await runCli(
        [
          "init",
          "--mode",
          "standalone",
          "--db",
          "libsql",
          "--libsql-url",
          "libsql://example-org.turso.io",
          "--domain",
          "libsql.example.test",
          "--dir",
          libsqlDir,
          "--json",
        ],
        initCap.io,
      ),
    ).toBe(0);
    const parsedEnv = parseEnvText(readFileSync(path.join(libsqlDir, ".env"), "utf8"));
    const parsedLocal = parseEnvText(readFileSync(path.join(libsqlDir, ".env.local"), "utf8"));
    expect(parsedEnv.DATAFEST_STORAGE_MODE).toBe("libsql");
    expect(parsedEnv.LIBSQL_URL).toBe("libsql://example-org.turso.io");
    expect(parsedEnv.DATAFEST_API_KEY).toBeUndefined();
    expect(parsedLocal.DATAFEST_API_KEY).toBeUndefined();
    expect(parsedEnv.DATAFEST_WEBSITE_ID).toBe("dfid_libsql01");

    for (const [args, needle] of [
      [["init", "--help"], "datafest init"],
      [["query", "--help"], "datafest query"],
      [["export", "--help"], "datafest export"],
      [["help", "init"], "--libsql-url"],
      [["help", "query"], "goal-properties"],
      [["help", "export"], "--out <dir>"],
    ] as const) {
      const helpCap = captureIo();
      expect(await runCli([...args], helpCap.io)).toBe(0);
      expect(helpCap.stdout()).toContain(needle);
    }
  });

  test("Convex templates export storeReadBatch + all ConvexDataFestFunctionRefs methods and pass publicBaseUrl", () => {
    const template = buildConvexDatafestTemplate();
    const exportBlockMatch = template.match(/export const \{([\s\S]*?)\} = handlers;/);
    expect(exportBlockMatch).not.toBeNull();
    const exportedNames = new Set(
      exportBlockMatch![1]!
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );

    expect(exportedNames.has("storeReadBatch")).toBe(true);
    for (const requiredRef of [
      "getAccountsOverview",
      "listAccounts",
      "getPerson360",
      "lookupVisitorAccounts",
      "listOAuthConnections",
    ]) {
      expect(exportedNames.has(requiredRef)).toBe(true);
    }

    const reactSource = readFileSync(
      path.resolve(import.meta.dir, "../../../adapter-convex/src/react.ts"),
      "utf8",
    );
    const ifaceMatch = reactSource.match(/export interface ConvexDataFestFunctionRefs \{([\s\S]*?)\}/);
    expect(ifaceMatch).not.toBeNull();
    const refMethods = ifaceMatch![1]!
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes(":"))
      .map((line) => line.split(":")[0]!.trim());
    expect(refMethods.length).toBeGreaterThan(40);
    for (const method of refMethods) {
      expect(exportedNames.has(method)).toBe(true);
    }

    const httpNoMcp = buildConvexHttpTemplate();
    expect(httpNoMcp).toContain("publicBaseUrl: process.env.DATAFEST_PUBLIC_URL?.trim() || undefined");
    const httpWithMcp = buildConvexHttpTemplate({ includeMcp: true });
    expect(httpWithMcp.match(/publicBaseUrl: process\.env\.DATAFEST_PUBLIC_URL\?\.trim\(\) \|\| undefined/g)?.length).toBe(2);

    const exampleDatafest = readFileSync(
      path.resolve(import.meta.dir, "../../../../examples/nextjs-convex/convex/datafest.ts"),
      "utf8",
    );
    expect(exampleDatafest).toContain("storeReadBatch");
    const exampleHttp = readFileSync(
      path.resolve(import.meta.dir, "../../../../examples/nextjs-convex/convex/http.ts"),
      "utf8",
    );
    expect(exampleHttp.match(/publicBaseUrl: process\.env\.DATAFEST_PUBLIC_URL\?\.trim\(\) \|\| undefined/g)?.length).toBe(2);
  });

  test("sites update --public-dashboard keeps positional <explicitId> ahead of configured default", async () => {
    const parsedBare = parseCliArgs(["sites", "update", "--public-dashboard", "dfid_explicit_site"]);
    expect(parsedBare.positionals).toEqual(["sites", "update", "dfid_explicit_site"]);
    expect(parsedBare.flags.get("public-dashboard")).toBe(true);

    const requests: Array<{ path: string; body: unknown }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const rawBody = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ path: url.pathname, body: rawBody });
      return new Response(JSON.stringify({ status: "success", data: { websiteId: url.pathname.split("/").pop() } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const env = {
      DATAFEST_API_URL: "https://api.example.test",
      DATAFEST_TOKEN: "dfst_t_sites_test",
      DATAFEST_WEBSITE_ID: "dfid_default_site",
    };

    expect(
      await runCli(
        ["sites", "update", "--public-dashboard", "dfid_explicit_site", "--json"],
        captureIo(env, mockFetch).io,
      ),
    ).toBe(0);
    expect(
      await runCli(
        ["sites", "update", "--public-dashboard=false", "dfid_explicit_site", "--json"],
        captureIo(env, mockFetch).io,
      ),
    ).toBe(0);

    expect(requests).toEqual([
      {
        path: "/api/v1/admin/websites/dfid_explicit_site",
        body: { isPublicDashboardEnabled: true },
      },
      {
        path: "/api/v1/admin/websites/dfid_explicit_site",
        body: { isPublicDashboardEnabled: false },
      },
    ]);
  });

  test("boolean flags consume explicit true/false/1/0/yes/no/on/off, sites --help works, and tokens revoke bot:<websiteId>", async () => {
    const parsedSpaceFalse = parseCliArgs([
      "sites",
      "update",
      "dfid_explicit_site",
      "--public-dashboard",
      "false",
      "--cookieless",
      "false",
    ]);
    expect(parsedSpaceFalse.positionals).toEqual(["sites", "update", "dfid_explicit_site"]);
    expect(parsedSpaceFalse.flags.get("public-dashboard")).toBe("false");
    expect(parsedSpaceFalse.flags.get("cookieless")).toBe("false");

    const parsedEqFalse = parseCliArgs([
      "sites",
      "update",
      "--public-dashboard=false",
      "dfid_explicit_site",
    ]);
    expect(parsedEqFalse.positionals).toEqual(["sites", "update", "dfid_explicit_site"]);
    expect(parsedEqFalse.flags.get("public-dashboard")).toBe("false");

    const parsedExplicitPositional = parseCliArgs([
      "sites",
      "update",
      "--public-dashboard",
      "dfid_explicit_site",
    ]);
    expect(parsedExplicitPositional.positionals).toEqual([
      "sites",
      "update",
      "dfid_explicit_site",
    ]);
    expect(parsedExplicitPositional.flags.get("public-dashboard")).toBe(true);

    const requests: Array<{ path: string; body: unknown }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      const rawBody = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ path: url.pathname, body: rawBody });
      return new Response(
        JSON.stringify({ status: "success", data: { websiteId: url.pathname.split("/").pop() } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const env = {
      DATAFEST_API_URL: "https://api.example.test",
      DATAFEST_TOKEN: "dfst_t_sites_test",
      DATAFEST_WEBSITE_ID: "dfid_default_site",
    };

    expect(
      await runCli(
        [
          "sites",
          "update",
          "dfid_explicit_site",
          "--public-dashboard",
          "false",
          "--cookieless",
          "false",
          "--json",
        ],
        captureIo(env, mockFetch).io,
      ),
    ).toBe(0);
    expect(
      await runCli(
        ["sites", "update", "--public-dashboard=false", "dfid_explicit_site", "--json"],
        captureIo(env, mockFetch).io,
      ),
    ).toBe(0);
    expect(
      await runCli(
        [
          "sites",
          "update",
          "--public-dashboard",
          "on",
          "--cookieless",
          "off",
          "dfid_explicit_site",
          "--json",
        ],
        captureIo(env, mockFetch).io,
      ),
    ).toBe(0);
    expect(
      await runCli(
        ["sites", "update", "--public-dashboard", "dfid_explicit_site", "--json"],
        captureIo(env, mockFetch).io,
      ),
    ).toBe(0);

    expect(requests).toEqual([
      {
        path: "/api/v1/admin/websites/dfid_explicit_site",
        body: { isCookieless: false, isPublicDashboardEnabled: false },
      },
      {
        path: "/api/v1/admin/websites/dfid_explicit_site",
        body: { isPublicDashboardEnabled: false },
      },
      {
        path: "/api/v1/admin/websites/dfid_explicit_site",
        body: { isCookieless: false, isPublicDashboardEnabled: true },
      },
      {
        path: "/api/v1/admin/websites/dfid_explicit_site",
        body: { isPublicDashboardEnabled: true },
      },
    ]);

    const sitesHelpCap = captureIo();
    expect(await runCli(["sites", "--help"], sitesHelpCap.io)).toBe(0);
    expect(sitesHelpCap.stdout()).toContain("--public-dashboard");
    expect(sitesHelpCap.stdout()).toContain("--cookieless");

    const setupHelpCap = captureIo();
    expect(await runCli(["setup", "--help"], setupHelpCap.io)).toBe(0);
    expect(setupHelpCap.stdout()).toContain("sqlite | postgres");

    const setupApplyHelpCap = captureIo();
    expect(await runCli(["setup", "apply", "--help"], setupApplyHelpCap.io)).toBe(0);
    expect(setupApplyHelpCap.stdout()).toContain("--root-proxy");

    const importHelpCap = captureIo();
    expect(await runCli(["import", "--help"], importHelpCap.io)).toBe(0);
    expect(importHelpCap.stdout()).toContain("plausible_zip");

    const verifyHelpCap = captureIo();
    expect(await runCli(["verify", "--help"], verifyHelpCap.io)).toBe(0);
    expect(verifyHelpCap.stdout()).toContain("--keep-verify-data");

    const initHelpCap = captureIo();
    expect(await runCli(["init", "--help"], initHelpCap.io)).toBe(0);
    expect(initHelpCap.stdout()).toContain("sqlite | libsql | postgres");

    const botDir = makeTempDir("df-bot-tok-");
    const botDbPath = path.join(botDir, "datafest.db");
    const opened = await createSqliteStore({ filename: botDbPath, includeAuthUsers: true });
    let botSiteId = "";
    try {
      const site = await opened.store.createWebsite({
        domain: "bot-revoke.example.test",
        ownerUserId: "bot_owner",
        timezone: "UTC",
        currency: "USD",
      });
      botSiteId = site.websiteId;
    } finally {
      await opened.dialect.close();
    }

    const mintCap = captureIo();
    expect(
      await runCli(
        [
          "tokens",
          "mint",
          "--dir",
          botDir,
          "--scope",
          "bot",
          "--website-id",
          botSiteId,
          "--json",
        ],
        mintCap.io,
      ),
    ).toBe(0);
    const mintJson = JSON.parse(mintCap.stdout()) as { id: string; token: string };
    expect(mintJson.id).toBe(`bot:${botSiteId}`);
    expect(mintJson.token.startsWith("dfst_b_")).toBe(true);

    const listBeforeCap = captureIo();
    expect(
      await runCli(
        ["tokens", "list", "--dir", botDir, "--website-id", botSiteId, "--json"],
        listBeforeCap.io,
      ),
    ).toBe(0);
    const listBefore = JSON.parse(listBeforeCap.stdout()) as {
      tokens: Array<{ id: string; scope: string; active: boolean; displayKey: string }>;
    };
    const activeBot = listBefore.tokens.find((t) => t.id === `bot:${botSiteId}`);
    expect(activeBot).toBeDefined();
    expect(activeBot?.scope).toBe("bot");
    expect(activeBot?.active).toBe(true);

    const revokeCap = captureIo();
    expect(
      await runCli(
        ["tokens", "revoke", `bot:${botSiteId}`, "--dir", botDir, "--json"],
        revokeCap.io,
      ),
    ).toBe(0);
    const revokeJson = JSON.parse(revokeCap.stdout()) as {
      tokenId: string;
      revoked: boolean;
    };
    expect(revokeJson).toMatchObject({ tokenId: `bot:${botSiteId}`, revoked: true });

    const listAfterCap = captureIo();
    expect(
      await runCli(
        ["tokens", "list", "--dir", botDir, "--website-id", botSiteId, "--json"],
        listAfterCap.io,
      ),
    ).toBe(0);
    const listAfter = JSON.parse(listAfterCap.stdout()) as {
      tokens: Array<{ id: string }>;
    };
    expect(listAfter.tokens.some((t) => t.id === `bot:${botSiteId}`)).toBe(false);

    const revokeAgainCap = captureIo();
    expect(
      await runCli(
        ["tokens", "revoke", `bot:${botSiteId}`, "--dir", botDir, "--json"],
        revokeAgainCap.io,
      ),
    ).toBe(0);
    const revokeAgainJson = JSON.parse(revokeAgainCap.stdout()) as { revoked: boolean };
    expect(revokeAgainJson.revoked).toBe(false);
  });

  test("CLI Resend mailer enforces redirect:error and example configs stay standalone-clean", async () => {
    let seenRedirect: RequestRedirect | undefined;
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenRedirect = init?.redirect;
      return new Response(JSON.stringify({ id: "msg_1" }), { status: 200 });
    }) as typeof fetch;

    const mailer = createEnvMailerAdapter({ RESEND_API_KEY: "re_test_key" }, mockFetch);
    expect(mailer).toBeDefined();
    await mailer!.sendEmail({
      to: "user@example.test",
      subject: "Hello",
      text: "Body",
    });
    expect(seenRedirect).toBe("error");

    const convexHttpExample = readFileSync(
      path.resolve(import.meta.dir, "../../../../examples/nextjs-convex/convex/http.ts"),
      "utf8",
    );
    expect(convexHttpExample).toContain("cookielessSalt: process.env.DATAFEST_COOKIELESS_SALT?.trim() || undefined");
    expect(convexHttpExample).toContain("fxEndpointBase: process.env.DATAFEST_FX_API_URL?.trim() || undefined");

    const dockerEnvExample = readFileSync(
      path.resolve(import.meta.dir, "../../../../examples/standalone-docker/.env.example"),
      "utf8",
    );
    expect(dockerEnvExample).not.toMatch(/^DATAFEST_ENCRYPTION_KEYS=/m);
    expect(dockerEnvExample).not.toMatch(/^DATAFEST_SESSION_SECRET=/m);
    expect(dockerEnvExample).not.toMatch(/^DATAFEST_COOKIELESS_SALT=/m);
    expect(dockerEnvExample).toContain("# DATAFEST_ENCRYPTION_KEYS=");
    expect(dockerEnvExample).toContain("# DATAFEST_SESSION_SECRET=");
    expect(dockerEnvExample).toContain("# DATAFEST_COOKIELESS_SALT=");
  });
});
