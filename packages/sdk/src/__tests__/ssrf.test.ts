import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  createNodePinnedWebhookDispatcher,
  createNodeSafeUrlFetcher,
  createNodeSsrfGuards,
  createNodeWebhookUrlVerifier,
  isPublicRoutableIp,
} from "../ssrf";

describe("@datafest/sdk/ssrf Node SSRF guards", () => {
  test("isPublicRoutableIp blocks loopback, private, CGNAT, link-local, multicast, ULA, and mapped IPv6", () => {
    expect(isPublicRoutableIp("93.184.216.34")).toBe(true);
    expect(isPublicRoutableIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(true);

    expect(isPublicRoutableIp("0.0.0.1")).toBe(false);
    expect(isPublicRoutableIp("10.0.0.1")).toBe(false);
    expect(isPublicRoutableIp("100.64.0.1")).toBe(false);
    expect(isPublicRoutableIp("100.127.255.254")).toBe(false);
    expect(isPublicRoutableIp("100.128.0.1")).toBe(true);
    expect(isPublicRoutableIp("127.0.0.1")).toBe(false);
    expect(isPublicRoutableIp("169.254.169.254")).toBe(false);
    expect(isPublicRoutableIp("172.16.0.1")).toBe(false);
    expect(isPublicRoutableIp("192.168.1.1")).toBe(false);
    expect(isPublicRoutableIp("224.0.0.1")).toBe(false);
    expect(isPublicRoutableIp("255.255.255.255")).toBe(false);

    expect(isPublicRoutableIp("::")).toBe(false);
    expect(isPublicRoutableIp("::1")).toBe(false);
    expect(isPublicRoutableIp("::ffff:127.0.0.1")).toBe(false);
    expect(isPublicRoutableIp("::ffff:100.64.1.2")).toBe(false);
    expect(isPublicRoutableIp("::127.0.0.1")).toBe(false);
    expect(isPublicRoutableIp("fd12:3456::1")).toBe(false);
    expect(isPublicRoutableIp("fe80::1%eth0")).toBe(false);
    expect(isPublicRoutableIp("ff02::1")).toBe(false);
  });

  test("verifier, pinned dispatcher, and safe fetcher block rebinding, internal hostnames, credentials, and HTTP", async () => {
    const dnsLookup = async (hostname: string) => {
      if (hostname === "rebind.example.test") {
        return [{ address: "100.64.5.10", family: 4 as const }];
      }
      if (hostname === "mixed.example.test") {
        return [
          { address: "93.184.216.34", family: 4 as const },
          { address: "::ffff:192.168.0.1", family: 6 as const },
        ];
      }
      if (hostname === "empty.example.test") {
        return [];
      }
      if (hostname === "fail.example.test") {
        throw new Error("ENOTFOUND");
      }
      return [{ address: "93.184.216.34", family: 4 as const }];
    };

    const verifier = createNodeWebhookUrlVerifier({ dnsLookup });
    const dispatcher = createNodePinnedWebhookDispatcher({ dnsLookup });
    const safeFetch = createNodeSafeUrlFetcher(dnsLookup);
    const guards = createNodeSsrfGuards({ dnsLookup });

    expect((await verifier("http://hooks.example.test/webhook")).ok).toBe(false);
    expect((await verifier("https://user:pass@hooks.example.test/webhook")).ok).toBe(false);
    expect((await verifier("https://localhost/webhook")).ok).toBe(false);
    expect((await verifier("https://svc.internal/webhook")).ok).toBe(false);
    expect((await verifier("https://printer.local/webhook")).ok).toBe(false);
    expect((await verifier("https://2130706433/webhook")).ok).toBe(false);
    expect((await verifier("https://0x7f000001/webhook")).ok).toBe(false);
    expect((await verifier("https://0177.0.0.1/webhook")).ok).toBe(false);
    expect((await verifier("https://rebind.example.test/webhook")).ok).toBe(false);
    expect((await verifier("https://mixed.example.test/webhook")).ok).toBe(false);
    expect((await verifier("https://empty.example.test/webhook")).ok).toBe(false);
    expect((await verifier("https://fail.example.test/webhook")).ok).toBe(false);
    expect((await verifier("https://hooks.example.test/webhook")).ok).toBe(true);

    const dispatched = await dispatcher({
      url: "https://rebind.example.test/webhook",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(dispatched.ok).toBe(false);
    expect(dispatched.status).toBe(0);
    expect(dispatched.error).toContain("disallowed");

    await expect(
      safeFetch({ url: "https://mixed.example.test/api/v1/websites" }),
    ).rejects.toThrow(/disallowed/i);
    await expect(
      guards.safeFetch({ url: "http://hooks.example.test/api/v1/websites" }),
    ).rejects.toThrow(/HTTPS/i);
  });

  test("non-Node entrypoints stay free of node:dns, node:https, and node:net", () => {
    const srcDir = path.resolve(import.meta.dir, "..");
    for (const file of ["index.ts", "server.ts", "next.tsx", "react.tsx", "crawler.ts", "assets.ts"]) {
      const content = readFileSync(path.join(srcDir, file), "utf8");
      expect(content).not.toMatch(/node:(dns|https|net)/);
    }
  });
});
