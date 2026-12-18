import { describe, expect, test } from "bun:test";
import {
  CHART_PALETTES,
  cityKey,
  cityPointCoordinates,
  cityShardRelativePath,
  emptyExclusions,
  evaluateFunnel,
  excludedPath,
  getChartPalette,
  goalDisplayColors,
  goalEditorPalette,
  isExcludedEvent,
  isSafeFunnelRegex,
  matchCity,
  matchesPageviewUrl,
  normalizeExclusion,
  parseCityShardBytes,
  placeShard,
  REST_CREATE_MAX_FUNNEL_STEPS,
  REST_UPDATE_MAX_FUNNEL_STEPS,
  validateFunnelSteps,
  type FunnelEvaluatableEvent,
} from "../index";

describe("funnel validation & chronological traversal", () => {
  test("validates 2..20 steps, REST limits, datafest:// URLs, negative match types, and outbound steps", () => {
    const valid = validateFunnelSteps([
      { name: "Landing", kind: "pageview", value: "/pricing", urlMatchType: "equals" },
      { name: "iOS Paywall", kind: "pageview", value: "datafest://ios/paywall", urlMatchType: "starts_with" },
      { name: "Not Blog", kind: "pageview", value: "/blog", urlMatchType: "not_contains" },
      { name: "No Churn", kind: "goal", value: "cancel_trial", goalCompletionType: "not_completed" },
      { name: "Checkout", kind: "outbound", value: "https://buy.example.test/start" },
      { name: "Paid", kind: "goal", value: "payment" },
    ]);
    expect(valid).toHaveLength(6);
    expect(valid[5]?.value).toBe("@payment");

    expect(() =>
      validateFunnelSteps([{ name: "Only one", kind: "pageview", value: "/" }]),
    ).toThrow();
    expect(() =>
      validateFunnelSteps(
        Array.from({ length: 9 }, (_, i) => ({
          name: `Step ${i}`,
          kind: "pageview",
          value: `/${i}`,
        })),
        { maxSteps: REST_CREATE_MAX_FUNNEL_STEPS },
      ),
    ).toThrow();
    expect(
      validateFunnelSteps(
        Array.from({ length: 10 }, (_, i) => ({
          name: `Step ${i}`,
          kind: "pageview",
          value: `/${i}`,
        })),
        { maxSteps: REST_UPDATE_MAX_FUNNEL_STEPS },
      ),
    ).toHaveLength(10);

    expect(matchesPageviewUrl("datafest://android/home", "datafest://android/home", "exact")).toBe(
      true,
    );
    expect(matchesPageviewUrl("/docs/auth", "/docs/*", "wildcard")).toBe(true);
    expect(matchesPageviewUrl("/pricing", "/blog", "not_equals")).toBe(true);
    expect(matchesPageviewUrl("/blog/post", "/blog", "not_contains")).toBe(false);

    expect(isSafeFunnelRegex("^/(signup|onboarding)(/.*)?$")).toBe(true);
    expect(isSafeFunnelRegex("^/blog/([a-z0-9-]+)$")).toBe(true);
    expect(isSafeFunnelRegex("^/(en|fr)/pricing(/.*)?$")).toBe(true);
    expect(isSafeFunnelRegex("^/([a+])+$")).toBe(true);
    expect(matchesPageviewUrl("/signup/step-1", "^/(signup|onboarding)(/.*)?$", "regex")).toBe(true);

    for (const unsafe of [
      "(a+)+",
      "(a+){2,}",
      "(a{1,5}){1,5}",
      "(a*){1,4}",
      "(?:a+){2,}",
      "((a+))+",
      "(a+|b)+",
      "(a|a)+",
      "(a|aa)*",
      "(ab|a)+",
      "([a-z]|a)+",
      "(a?b|b)+",
      "(.|a)+",
      "([a-z]+){2,}",
      "(a)\\1+",
      "(a?){2,}",
      "a+a+b",
      "^(?i:a|A)+$",
      "^/(?:a)+(?:a)+(?:a)+$",
      "^[a-z]+[a-m]+$",
      "^a{1,30}a{1,30}$",
      "^a+b?a+$",
    ]) {
      expect(isSafeFunnelRegex(unsafe)).toBe(false);
      expect(() =>
        validateFunnelSteps([
          { name: "Bad Regex", kind: "pageview", value: unsafe, urlMatchType: "regex" },
          { name: "Paid", kind: "goal", value: "@payment" },
        ]),
      ).toThrow();
    }
  });

  test("evaluates positive, negative not_completed, not_equals/not_contains, overlapping revenue, and origin coverage", () => {
    const events: FunnelEvaluatableEvent[] = [
      {
        eventKey: "v1-1",
        kind: "pageview",
        occurredAt: 100,
        receivedAt: 100,
        visitorId: "v1",
        path: "/pricing",
        country: "US",
        referrer: "https://google.com/search?q=data",
      },
      {
        eventKey: "v1-2",
        kind: "pageview",
        occurredAt: 200,
        receivedAt: 200,
        visitorId: "v1",
        path: "datafest://ios/paywall",
        country: "CA",
        referrer: "https://x.com/post",
      },
      {
        eventKey: "v1-3",
        kind: "capture",
        occurredAt: 300,
        receivedAt: 300,
        visitorId: "v1",
        siteAmountMinor: 4900,
        conversionEligible: true,
      },
      {
        eventKey: "v2-1",
        kind: "pageview",
        occurredAt: 110,
        receivedAt: 110,
        visitorId: "v2",
        path: "/pricing",
        country: "GB",
        referrer: "https://reddit.com/r/saas",
      },
      {
        eventKey: "v2-2",
        kind: "goal",
        name: "dismissed_offer",
        occurredAt: 150,
        receivedAt: 150,
        visitorId: "v2",
      },
      {
        eventKey: "v2-3",
        kind: "pageview",
        occurredAt: 220,
        receivedAt: 220,
        visitorId: "v2",
        path: "datafest://ios/paywall",
      },
      {
        eventKey: "v3-1",
        kind: "pageview",
        occurredAt: 120,
        receivedAt: 120,
        visitorId: "v3",
        path: "/pricing",
        country: "AU",
        referrer: "https://news.ycombinator.com/",
      },
      {
        eventKey: "v3-2",
        kind: "pageview",
        occurredAt: 180,
        receivedAt: 180,
        visitorId: "v3",
        path: "/blog/guide",
      },
    ];

    const funnelSteps = validateFunnelSteps([
      { name: "Pricing", kind: "pageview", value: "/pricing" },
      { name: "No Dismiss", kind: "goal", value: "dismissed_offer", goalCompletionType: "not_completed" },
      { name: "Not Blog", kind: "pageview", value: "/blog", urlMatchType: "not_contains" },
      { name: "Paid", kind: "goal", value: "@payment" },
    ]);

    const result = evaluateFunnel(funnelSteps, events);
    expect(result.steps.map((s) => s.visitors)).toEqual([3, 2, 1, 1]);
    expect(result.steps.map((s) => s.revenueMinor)).toEqual([4900, 4900, 4900, 4900]);
    expect(result.steps[0]?.bestCountry).toBe("US");
    expect(result.steps[0]?.bestReferrer).toBe("google.com");
    expect(result.steps[3]?.ratePercent).toBe(33.33);
    expect(result.steps[1]?.dropoff).toBe(1);
  });
});

describe("geo shards, binary gazetteer, palettes, and exclusions", () => {
  test("computes FNV-1a shards and parses gzipped city binary shards in pure Web JS", async () => {
    const key = cityKey("AU", "Perth");
    expect(key).toBe("AU|perth");
    const shard = placeShard(key);
    expect(shard).toMatch(/^[0-9a-f]{2}$/);
    expect(cityShardRelativePath(shard)).toBe(`/analytics-map/cities/${shard}.bin`);

    const sample = {
      [key]: [[11586, -3195, "08", "Western Australia"]],
    };
    const jsonBytes = new TextEncoder().encode(JSON.stringify(sample));
    const gzipStream = new Blob([jsonBytes]).stream().pipeThrough(new CompressionStream("gzip"));
    const gzipped = new Uint8Array(await new Response(gzipStream).arrayBuffer());

    const parsed = await parseCityShardBytes(gzipped);
    expect(parsed[key]).toEqual([[11586, -3195, "08", "Western Australia"]]);

    const matched = matchCity("AU", "Western Australia", parsed[key]);
    expect(matched.status).toBe("city");
    expect(cityPointCoordinates(matched.city!)).toEqual([115.86, -31.95]);
    expect(matchCity("US", "Texas", [[ -7400, 4071, "NY", "New York" ]]).status).toBe("conflict");
  });

  test("exposes DataFest palettes, 18-color goal editor palette, and exclusions matchers", () => {
    expect(Object.keys(CHART_PALETTES)).toEqual(["Ocean", "Lagoon", "Lavender", "Sunset"]);
    expect(getChartPalette("Ocean")).toEqual(["#8dcdff", "#e78468"]);
    expect(goalEditorPalette).toHaveLength(18);

    const colors = goalDisplayColors(["signup", "trial"], new Map([["signup", { color: "#22c55e" }]]));
    expect(colors.get("signup")?.stroke).toContain("#22c55e");

    expect(normalizeExclusion("paths", "/admin/*")).toBe("/admin/*");
    expect(normalizeExclusion("paths", "/checkout?token=1")).toBeNull();
    expect(normalizeExclusion("countries", "au")).toBe("AU");
    expect(normalizeExclusion("ips", "10.0.0.0/8")).toBe("10.0.0.0/8");
    expect(normalizeExclusion("hostnames", "preview.example.test.")).toBe("preview.example.test");

    const rules = {
      ...emptyExclusions(),
      paths: ["/internal/*"],
      ips: ["10.0.0.0/8"],
      countries: ["XX"],
      hostnames: ["staging.example.test"],
    };
    expect(excludedPath(rules.paths, "/internal/health")).toBe(true);
    expect(isExcludedEvent(rules, { ip: "10.1.2.3" })).toBe(true);
    expect(isExcludedEvent(rules, { hostname: "staging.example.test" })).toBe(true);
    expect(isExcludedEvent(rules, { path: "/pricing", ip: "198.51.100.1", country: "US" })).toBe(
      false,
    );
  });
});

describe("hard constraints: zero node:* in core src, zero legacy defaults", () => {
  test("packages/core/src has 0 node:* imports or legacy defaults", async () => {
    const coreSrcDir = new URL("../", import.meta.url).pathname;
    const glob = new Bun.Glob("**/*.ts");
    const coreFiles = [...glob.scanSync({ cwd: coreSrcDir })];
    expect(coreFiles.length).toBeGreaterThanOrEqual(11);

    for (const rel of coreFiles) {
      const text = await Bun.file(new URL(rel, new URL("../", import.meta.url))).text();
      expect(text).not.toMatch(/["']node:/);
      if (!rel.startsWith("__tests__/")) {
        const lower = text.toLowerCase();
        const bannedBrandDigest =
          "1b7dc227a631499fc81c1e07ca9d24294ec0de7b5081284cbc138e52a7f641a0";
        const brandCandidates = new Set(lower.match(/[a-z]{3}\d{2}/g) ?? []);
        for (const candidate of brandCandidates) {
          const digest = new Bun.CryptoHasher("sha256").update(candidate).digest("hex");
          expect(digest).not.toBe(bannedBrandDigest);
        }
        expect(text).not.toContain("Asia/Tokyo");
        expect(text).not.toContain("Australia/Brisbane");
        expect(text).not.toMatch(/["']AUD["']/);
      }
    }
  });
});
