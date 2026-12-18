import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sha256Hex } from "@datafest/engine";
import { DATAFEST_TOOL_NAMES } from "@datafest/mcp";
import { createNodeSsrfGuards, startMcpHttpServer, startStandaloneServer } from "../server";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@datafest/cli Bun.serve ingress, SSRF guards & /api/mcp 69-tool delegation", () => {
  test("Bun.serve ingress routes /api/*, /js/*, /.well-known/* with socket remoteAddress, delegates /api/mcp to 69 tools & proxies UI routes", async () => {
    const workDir = makeTempDir("df-ingress-");
    const dbPath = path.join(workDir, "ingress.db");

    const seenProxyHeaders: Array<{ host: string | null; xff: string | null; path: string }> = [];
    const mockUi = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => {
        const u = new URL(req.url);
        seenProxyHeaders.push({
          host: req.headers.get("x-forwarded-host"),
          xff: req.headers.get("x-forwarded-for"),
          path: u.pathname,
        });
        return new Response(`<html><body>Mock DataFest UI: ${u.pathname}</body></html>`, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });

    const srv = await startStandaloneServer({
      dir: workDir,
      sqlitePath: dbPath,
      port: 0,
      hostname: "127.0.0.1",
      uiUrl: `http://127.0.0.1:${mockUi.port}`,
      withDemoAccounts: true,
      offlineFx: true,
    });

    try {
      const owner = await srv.runtime.auth.signUpInitialOwner({
        email: "ingress@example.test",
        password: "password-1234",
        name: "Ingress Owner",
      });
      const site = await srv.runtime.store.createWebsite({
        ownerUserId: owner.operator.userId,
        domain: "ingress.example.test",
        timezone: "UTC",
        currency: "USD",
      });
      const rawToken = "dfst_t_ingress_full_001";
      await srv.runtime.store.createApiToken({
        ownerUserId: owner.operator.userId,
        createdByUserId: owner.operator.userId,
        scope: "account",
        websiteIds: [],
        permissions: [
          "analytics:read",
          "visitors:read",
          "visitors:details",
          "websites:read",
          "websites:write",
          "account:read",
        ],
        name: "Ingress Full",
        keyPrefix: "dfst_t_",
        displayKey: "dfst_t_ing...001",
        digest: await sha256Hex(rawToken),
      });

      const uiRes = await fetch(`${srv.url}/dashboard/overview`);
      expect(uiRes.status).toBe(200);
      expect(await uiRes.text()).toContain("Mock DataFest UI: /dashboard/overview");
      expect(seenProxyHeaders[0]?.xff).toBe("127.0.0.1");

      const scriptRes = await fetch(`${srv.url}/js/script.js`);
      expect(scriptRes.status).toBe(200);
      expect(scriptRes.headers.get("content-type")).toContain("javascript");

      const wkRes = await fetch(`${srv.url}/.well-known/oauth-authorization-server`);
      expect(wkRes.status).toBe(200);
      expect((await wkRes.json()).code_challenge_methods_supported).toEqual(["S256"]);

      const unauthMcp = await fetch(`${srv.url}/api/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(unauthMcp.status).toBe(401);
      expect(unauthMcp.headers.get("www-authenticate")).toContain("oauth-protected-resource");

      const listRes = await fetch(`${srv.url}/api/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${rawToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      expect(listJson.result.tools.length).toBe(DATAFEST_TOOL_NAMES.length);
      expect(listJson.result.tools.length).toBe(69);
      expect(listJson.result.tools.some((t) => t.name === "datafest_accounts_list")).toBe(true);

      const chatgptCall = await fetch(`${srv.url}/api/chatgpt/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${rawToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "datafest_accounts_list",
            arguments: { websiteId: site.websiteId, limit: 5 },
          },
        }),
      });
      expect(chatgptCall.status).toBe(200);
      const chatgptJson = (await chatgptCall.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      expect(chatgptJson.result.isError).not.toBe(true);
      const parsedAcct = JSON.parse(chatgptJson.result.content[0]!.text) as {
        status: string;
        data: { rows: unknown[] };
      };
      expect(parsedAcct.data.rows.length).toBe(5);

      const initMcp = await fetch(`${srv.url}/api/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${rawToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "cli-test", version: "1.0.0" },
          },
        }),
      });
      expect(initMcp.status).toBe(200);
      const sid = initMcp.headers.get("mcp-session-id");
      expect(sid).toBeTruthy();
      const delMcp = await fetch(`${srv.url}/api/mcp`, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${rawToken}`,
          "mcp-session-id": sid!,
        },
      });
      expect(delMcp.status).toBe(200);

      await srv.runtime.store.updateWebsite(site.websiteId, { isAttackModeEnabled: true });
      let hitRateLimit = false;
      for (let i = 0; i < 25; i++) {
        const res = await fetch(`${srv.url}/api/events`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": `203.0.113.${i + 1}`,
          },
          body: JSON.stringify({
            websiteId: site.websiteId,
            cookieless: true,
            events: [
              {
                eventId: `ingress_ip_ev_${i}`,
                kind: "pageview",
                path: "/",
                hostname: "ingress.example.test",
              },
            ],
          }),
        });
        if (res.status === 429) {
          hitRateLimit = true;
          break;
        }
        expect(res.status).toBe(200);
      }
      expect(hitRateLimit).toBe(true);

      const mcpStandalone = await startMcpHttpServer({
        baseUrl: srv.url,
        token: rawToken,
        port: 0,
      });
      try {
        const proxyMcp = await fetch(`${mcpStandalone.url}/api/mcp`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${rawToken}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: {
              name: "datafest_analytics_metadata",
              arguments: { websiteId: site.websiteId },
            },
          }),
        });
        expect(proxyMcp.status).toBe(200);
        const proxyJson = (await proxyMcp.json()) as {
          result: { content: Array<{ text: string }> };
        };
        expect(JSON.parse(proxyJson.result.content[0]!.text).data.domain).toBe("ingress.example.test");
      } finally {
        await mcpStandalone.stop();
      }
    } finally {
      await srv.stop();
      mockUi.stop(true);
    }
  });

  test("Node SSRF DNS guard blocks private, loopback, link-local, ULA & IPv4-mapped targets", async () => {
    const guards = createNodeSsrfGuards({
      dnsLookup: async (hostname) => {
        if (hostname === "rebind.example.test") {
          return [{ address: "10.0.0.8", family: 4 }];
        }
        if (hostname === "mapped.example.test") {
          return [{ address: "::ffff:192.168.1.10", family: 6 }];
        }
        return [{ address: "93.184.216.34", family: 4 }];
      },
    });

    expect((await guards.webhookUrlVerifier("http://example.test/hook")).ok).toBe(false);
    expect((await guards.webhookUrlVerifier("https://127.0.0.1/hook")).ok).toBe(false);
    expect((await guards.webhookUrlVerifier("https://169.254.169.254/latest")).ok).toBe(false);
    expect((await guards.webhookUrlVerifier("https://[::1]/hook")).ok).toBe(false);
    expect((await guards.webhookUrlVerifier("https://rebind.example.test/hook")).ok).toBe(false);
    expect((await guards.webhookUrlVerifier("https://mapped.example.test/hook")).ok).toBe(false);
    expect((await guards.webhookUrlVerifier("https://webhook.example.test/hook")).ok).toBe(true);

    const blockedDispatch = await guards.webhookDispatcher({
      url: "https://rebind.example.test/hook",
      headers: {},
      body: "{}",
    });
    expect(blockedDispatch.ok).toBe(false);
    expect(blockedDispatch.error).toContain("disallowed");

    await expect(
      guards.safeFetch({ url: "https://rebind.example.test/api/v1/analytics" }),
    ).rejects.toThrow();
    await expect(
      guards.safeFetch({ url: "https://mapped.example.test/api/v1/analytics" }),
    ).rejects.toThrow();
    await expect(
      guards.safeFetch({ url: "http://example.com/api/v1/analytics" }),
    ).rejects.toThrow();
  });
});
