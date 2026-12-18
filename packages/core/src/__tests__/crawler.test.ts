import { describe, expect, test } from "bun:test";
import {
  canonicalizeIp,
  classifyCrawler,
  CRAWLERS,
  createCrawlerIpVerifier,
  detectIpFamily,
  extractClientIp,
  ipMatchesCidr,
  parseCidr,
  parseCrawlerIpFeed,
  parseCrawlerRequest,
  parseTrustedProxies,
  unwrapMappedIpv4,
} from "../index";

describe("62-crawler catalog & detection", () => {
  test("contains exact 62 tuples, 21 companies, and 4 categories with exact distribution", () => {
    expect(CRAWLERS).toHaveLength(62);
    const companies = new Set(CRAWLERS.map((c) => c[0]));
    expect(companies.size).toBe(21);

    const byCategory = CRAWLERS.reduce<Record<string, number>>((acc, [, , cat]) => {
      acc[cat] = (acc[cat] ?? 0) + 1;
      return acc;
    }, {});
    expect(byCategory).toEqual({
      answer_fetch: 16,
      search_index: 14,
      ai_crawler: 13,
      training: 19,
    });
  });

  test("classifyCrawler enforces longest-match precedence and token boundaries", () => {
    expect(classifyCrawler("Mozilla/5.0 Applebot-Extended/1.0")).toEqual({
      provider: "Apple",
      agent: "Applebot-Extended",
      category: "training",
    });
    expect(classifyCrawler("Mozilla/5.0 Google-CloudVertexBot/1.0")).toEqual({
      provider: "Google",
      agent: "Google-CloudVertexBot",
      category: "training",
    });
    expect(classifyCrawler("ChatGPT-User/1.0")).toEqual({
      provider: "OpenAI",
      agent: "ChatGPT-User",
      category: "answer_fetch",
    });
    expect(classifyCrawler("NotGooglebot/1.0")).toBeNull();
    expect(classifyCrawler("Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36")).toBeNull();
  });

  test("parseCrawlerRequest accepts discovery & pages while excluding static assets", () => {
    const req = (path: string, ua = "OAI-SearchBot/1.0") =>
      new Request(`https://docs.example.test${path}`, { headers: { "user-agent": ua } });

    expect(parseCrawlerRequest(req("/robots.txt"))?.path).toBe("/robots.txt");
    expect(parseCrawlerRequest(req("/llms.txt"))?.path).toBe("/llms.txt");
    expect(parseCrawlerRequest(req("/sitemap.xml"))?.path).toBe("/sitemap.xml");
    expect(parseCrawlerRequest(req("/guides/install?token=secret"))?.path).toBe("/guides/install");
    expect(parseCrawlerRequest(req("/api/events"))).toBeNull();
    expect(parseCrawlerRequest(req("/logo.png"))).toBeNull();
    expect(
      parseCrawlerRequest(
        new Request("https://other.example.test/robots.txt", {
          headers: { "user-agent": "Googlebot/2.1" },
        }),
        { allowedHostnames: ["docs.example.test"] },
      ),
    ).toBeNull();
  });
});

describe("pure-JS IPv4/IPv6 CIDR matching & crawler IP feed verifier", () => {
  test("parses and matches IPv4 and IPv6 addresses and CIDRs without node:net", () => {
    expect(detectIpFamily("192.168.1.5")).toBe(4);
    expect(detectIpFamily("2001:0db8:0000:0000:0000:0000:0000:0001")).toBe(6);
    expect(detectIpFamily("01.02.03.04")).toBe(0);
    expect(detectIpFamily("fe80::1%eth0")).toBe(0);

    expect(canonicalizeIp("2001:0db8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::1");
    expect(canonicalizeIp("::ffff:10.0.0.1")).toBe("::ffff:a00:1");
    expect(unwrapMappedIpv4("::ffff:10.0.0.1")).toBe("10.0.0.1");

    expect(ipMatchesCidr("10.24.55.9", "10.0.0.0/8")).toBe(true);
    expect(ipMatchesCidr("172.16.0.5", "172.16.0.0/12")).toBe(true);
    expect(ipMatchesCidr("172.32.0.1", "172.16.0.0/12")).toBe(false);
    expect(ipMatchesCidr("::ffff:10.1.2.3", "10.0.0.0/8")).toBe(true);

    expect(ipMatchesCidr("2001:4860:4801:10::1", "2001:4860:4801::/48")).toBe(true);
    expect(ipMatchesCidr("2001:4860:4802:10::1", "2001:4860:4801::/48")).toBe(false);
    expect(ipMatchesCidr("2606:4700:4700::1111", "2606:4700::/32")).toBe(true);
    expect(parseCidr("10.0.0.0/33")).toBeNull();
    expect(parseCidr("2001:db8::/129")).toBeNull();
  });

  test("parseCrawlerIpFeed & createCrawlerIpVerifier verify official IP feeds", async () => {
    const feed = parseCrawlerIpFeed({
      prefixes: [{ ipv4Prefix: "66.249.64.0/19" }, { ipv6Prefix: "2001:4860:4801::/48" }],
    });
    expect(feed).toHaveLength(2);
    expect(parseCrawlerIpFeed({ prefixes: [{ ipv4Prefix: "66.249.64.0/19", ipv6Prefix: "::/0" }] })).toBeNull();

    const verifier = createCrawlerIpVerifier({
      fetcher: async () =>
        new Response(
          JSON.stringify({
            prefixes: [{ ipv4Prefix: "66.249.64.0/19" }, { ipv6Prefix: "2001:4860:4801::/48" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    expect(await verifier({ clientIp: "66.249.66.1", agent: "Googlebot" })).toBe("ip_verified");
    expect(await verifier({ clientIp: "2001:4860:4801:4::1", agent: "Googlebot" })).toBe(
      "ip_verified",
    );
    expect(await verifier({ clientIp: "198.51.100.1", agent: "Googlebot" })).toBe("unverified");
  });
});

describe("TRUSTED_PROXIES client IP extraction", () => {
  test("defaults to trustProxyHeaders: false and ignores spoofed headers", () => {
    const req = new Request("https://example.test/api/events", {
      headers: {
        "x-forwarded-for": "198.51.100.99",
        "x-vercel-forwarded-for": "198.51.100.88",
      },
    });
    expect(
      extractClientIp(req, {
        transportMeta: { remoteAddress: "203.0.113.10" },
      }),
    ).toBe("203.0.113.10");
  });

  test("direct-socket mode checks remoteAddress against TRUSTED_PROXIES CIDRs and walks rightmost untrusted x-forwarded-for", () => {
    const trusted = parseTrustedProxies("10.0.0.0/8, 172.16.0.0/12, fc00::/7");
    const req = new Request("https://example.test/api/events", {
      headers: {
        "x-forwarded-for": "198.51.100.7, 203.0.113.42, 10.1.2.3",
      },
    });
    expect(
      extractClientIp(req, {
        trustProxyHeaders: true,
        trustedProxies: trusted,
        transportMeta: { remoteAddress: "::ffff:172.16.0.10" },
      }),
    ).toBe("203.0.113.42");

    expect(
      extractClientIp(req, {
        trustProxyHeaders: true,
        trustedProxies: trusted,
        transportMeta: { remoteAddress: "198.51.100.250" },
      }),
    ).toBe("198.51.100.250");
  });

  test("socketless platform ingress reads only platform-overwritten headers and fails closed on convex/mismatched ingress", () => {
    const req = new Request("https://example.test/api/events", {
      headers: {
        "x-forwarded-for": "198.51.100.1",
        "x-real-ip": "198.51.100.2",
        "x-vercel-forwarded-for": "203.0.113.55",
        "cf-connecting-ip": "203.0.113.77",
      },
    });

    expect(
      extractClientIp(req, {
        trustProxyHeaders: true,
        trustedProxies: "vercel",
        transportMeta: { remoteAddress: null, trustedPlatformIngress: "vercel" },
      }),
    ).toBe("203.0.113.55");

    expect(
      extractClientIp(req, {
        trustProxyHeaders: true,
        trustedProxies: "cloudflare",
        transportMeta: { remoteAddress: null, trustedPlatformIngress: "cloudflare" },
      }),
    ).toBe("203.0.113.77");

    expect(
      extractClientIp(req, {
        trustProxyHeaders: true,
        trustedProxies: "vercel,cloudflare",
        transportMeta: { remoteAddress: null, trustedPlatformIngress: "convex" },
      }),
    ).toBeNull();

    expect(
      extractClientIp(req, {
        trustProxyHeaders: true,
        trustedProxies: "vercel",
        transportMeta: { remoteAddress: null, trustedPlatformIngress: "cloudflare" },
      }),
    ).toBeNull();
  });
});
