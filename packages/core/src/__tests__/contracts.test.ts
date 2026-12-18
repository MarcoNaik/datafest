import { describe, expect, test } from "bun:test";
import {
  ATTRIBUTION_KEYS,
  CANONICAL_TOKEN_SCOPES,
  assertValidTokenScopes,
  classifyChannel,
  captureEntryContext,
  escapeCsvCell,
  extractAdClickIdsFromUrl,
  isValidAnalyticsPath,
  isWithinClockSkew,
  normalizeGoalName,
  normalizeMentionKeywords,
  normalizeTokenScopes,
  outboundFilterUrl,
  outboundTarget,
  parseAdClickIds,
  parseBrowserEvent,
  parseRichContext,
  IGNORE_COOKIE,
  PUBLIC_RESERVED_TRAIT_KEYS,
  VISITOR_COOKIE,
  isDataFestVirtualUrl,
  reportedTechnology,
  sanitizeCsvCell,
  sanitizeGoalMetadata,
  sanitizeIdentifyPayload,
  sanitizePath,
  sanitizeReferrer,
  stripReservedPublicTraits,
  toCsv,
  UUID_RE,
  validateHttpsImageUrl,
} from "../index";

const makeEvent = (overrides: Record<string, unknown> = {}) => ({
  eventId: crypto.randomUUID(),
  visitorId: crypto.randomUUID(),
  kind: "pageview",
  occurredAt: new Date().toISOString(),
  hostname: "app.example.test",
  path: "/",
  ...overrides,
});

describe("contracts & validation", () => {
  test("UUID_RE accepts valid v4 UUIDs and rejects malformed identifiers", () => {
    expect(UUID_RE.test(crypto.randomUUID())).toBe(true);
    expect(UUID_RE.test("not-a-uuid")).toBe(false);
    expect(UUID_RE.test("00000000-0000-0000-0000-000000000000")).toBe(false);
  });

  test("sanitizePath and isValidAnalyticsPath support web paths and datafest:// virtual URLs", () => {
    expect(VISITOR_COOKIE).toBe("datafest_visitor_id");
    expect(IGNORE_COOKIE).toBe("datafest_ignore");
    expect(sanitizePath("/pricing?plan=pro#faq")).toBe("/pricing");
    expect(sanitizePath("/claim/abcdefghijklmnopqrstuvwxyzABCDEF123456?t=1")).toBe(
      "/claim/[redacted]",
    );
    expect(sanitizePath("/user/alice%2540example.test")).toBe("/user/[redacted]");
    expect(sanitizePath("//evil.test/redirect")).toBe("/");

    expect(sanitizePath("datafest://ios/home?tab=1")).toBe("datafest://ios/home");
    expect(sanitizePath("datafest://android/checkout/step-2#top")).toBe(
      "datafest://android/checkout/step-2",
    );
    expect(sanitizePath("datafest://ios/token/abcdefghijklmnopqrstuvwxyz123456")).toBe(
      "datafest://ios/token/[redacted]",
    );
    expect(sanitizePath("datafest://windows/home")).toBe("/");

    expect(isValidAnalyticsPath("/pricing")).toBe(true);
    expect(isDataFestVirtualUrl("datafest://ios/paywall")).toBe(true);
    expect(isValidAnalyticsPath("datafest://ios/paywall")).toBe(true);
    expect(isValidAnalyticsPath("datafest://android/onboarding")).toBe(true);
    expect(isValidAnalyticsPath("datafest://", { allowPrefixOnly: true })).toBe(true);
    expect(isValidAnalyticsPath("datafest://", { allowPrefixOnly: false })).toBe(false);
    expect(isValidAnalyticsPath("datafest://desktop/app")).toBe(false);
  });

  test("sanitizeReferrer and outboundTarget enforce HTTP(S) without credentials", () => {
    expect(sanitizeReferrer("https://news.ycombinator.com/item?id=1#top")).toBe(
      "https://news.ycombinator.com/item",
    );
    expect(sanitizeReferrer("https://user:pass@example.test/page")).toBeUndefined();
    expect(sanitizeReferrer("javascript:alert(1)")).toBeUndefined();

    expect(outboundTarget("https://docs.example.test/guide?x=1")).toEqual({
      destination: "docs.example.test/guide",
      protocol: "https",
      url: "https://docs.example.test/guide",
    });
    expect(outboundFilterUrl("is:https://docs.example.test/guide")).toBe(
      "https://docs.example.test/guide",
    );
  });

  test("normalizeGoalName lowercases, converts spaces to underscores, and forbids reserved names", () => {
    expect(normalizeGoalName("  Sign Up  ")).toBe("sign_up");
    expect(normalizeGoalName("Checkout:Step-1")).toBe("checkout:step-1");
    expect(normalizeGoalName("Newsletter Signup")).toBe("newsletter_signup");
    expect(normalizeGoalName("purchase")).toBeNull();
    expect(normalizeGoalName("PURCHASE")).toBeNull();
    expect(normalizeGoalName("refund")).toBeNull();
    expect(normalizeGoalName("identify")).toBeNull();
    expect(normalizeGoalName("bad\ngoal")).toBeNull();
    expect(normalizeGoalName("a".repeat(65))).toBeNull();
  });

  test("goal metadata limits to 10 keys while identify allows 20 attrs and strict https image <= 250", () => {
    const tenKeys = Object.fromEntries(
      Array.from({ length: 10 }, (_, idx) => [`Key_${idx}`, idx]),
    );
    const elevenKeys = { ...tenKeys, key_10: "extra" };
    expect(sanitizeGoalMetadata(tenKeys)).toEqual(
      Object.fromEntries(Array.from({ length: 10 }, (_, idx) => [`key_${idx}`, String(idx)])),
    );
    expect(sanitizeGoalMetadata(elevenKeys)).toBeNull();
    expect(
      sanitizeGoalMetadata({
        plan: "pro",
        email: "hidden@example.test",
        note: "reach me at test@example.test",
      }),
    ).toEqual({ plan: "pro" });

    expect(validateHttpsImageUrl("https://cdn.example.test/avatar.png")).toBe(
      "https://cdn.example.test/avatar.png",
    );
    expect(validateHttpsImageUrl("http://cdn.example.test/avatar.png")).toBeNull();
    expect(validateHttpsImageUrl(`https://cdn.example.test/${"a".repeat(240)}`)).toBeNull();

    const twentyAttrs = Object.fromEntries(
      Array.from({ length: 20 }, (_, idx) => [`attr_${idx}`, `val_${idx}`]),
    );
    const identified = sanitizeIdentifyPayload({
      user_id: "acct_123",
      datafest_visitor_id: crypto.randomUUID(),
      name: "Ada Lovelace",
      image: "https://cdn.example.test/ada.png",
      ...twentyAttrs,
    });
    expect(identified?.userId).toBe("acct_123");
    expect(identified?.name).toBe("Ada Lovelace");
    expect(identified?.image).toBe("https://cdn.example.test/ada.png");
    expect(Object.keys(identified?.traits ?? {})).toHaveLength(20);

    const camelVisitorId = crypto.randomUUID();
    expect(
      sanitizeIdentifyPayload({
        user_id: "acct_124",
        visitorId: camelVisitorId,
      })?.visitorId,
    ).toBe(camelVisitorId);
    expect(
      sanitizeIdentifyPayload({
        user_id: "acct_124",
        datafest_visitor_id: camelVisitorId,
        visitorId: crypto.randomUUID(),
      }),
    ).toBeNull();

    expect(
      sanitizeIdentifyPayload({
        user_id: "acct_123",
        datafest_visitor_id: crypto.randomUUID(),
        ...twentyAttrs,
        attr_20: "overflow",
      }),
    ).toBeNull();
  });

  test("parseBrowserEvent enforces clock skew, datafest:// paths, adClickIds, and engagement", () => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    expect(isWithinClockSkew(now - 7 * 86_400_000, now)).toBe(true);
    expect(isWithinClockSkew(now - 7 * 86_400_000 - 1, now)).toBe(false);
    expect(isWithinClockSkew(now + 60_000, now)).toBe(true);
    expect(isWithinClockSkew(now + 60_001, now)).toBe(false);

    const validMobile = makeEvent({
      occurredAt: new Date(now).toISOString(),
      path: "datafest://ios/paywall",
      adClickIds: { gclid: "gclid-abc", fbclid: "fbclid-xyz" },
      clientContext: { version: 1, viewport: { width: 390, height: 844 } },
    });
    expect(parseBrowserEvent(validMobile, now)?.path).toBe("datafest://ios/paywall");

    expect(
      parseBrowserEvent(makeEvent({ occurredAt: new Date(now + 65_000).toISOString() }), now),
    ).toBeNull();
    expect(
      parseBrowserEvent(makeEvent({ metadata: { email: "nope@example.test" } }), now),
    ).toBeNull();

    const pageViewId = crypto.randomUUID();
    expect(
      parseBrowserEvent(
        makeEvent({
          kind: "heartbeat",
          occurredAt: new Date(now).toISOString(),
          metadata: {
            page_view_id: pageViewId,
            scroll_depth: "75",
            elapsed_seconds: "35",
            elapsed_milestone: "30",
          },
        }),
        now,
      ),
    ).not.toBeNull();
  });

  test("attribution, adClickIds, richContext, and UA technology parsers extract clean fields", () => {
    const url =
      "https://example.test/landing?utm_source=x&utm_medium=paid_social&gclid=g1&ttclid=t1&email=skip@example.test";
    const entry = captureEntryContext(url, "https://x.com/post/1?secret=1");
    expect(entry.entryContext).toBe("complete");
    expect(entry.attribution).toEqual({ utm_source: "x", utm_medium: "paid_social" });
    expect(entry.referrer).toBe("https://x.com/post/1");
    expect(ATTRIBUTION_KEYS).toHaveLength(8);

    expect(extractAdClickIdsFromUrl(url)).toEqual({ gclid: "g1", ttclid: "t1" });
    expect(parseAdClickIds({ wbraid: "w1", gbraid: "gb1" })).toEqual({
      wbraid: "w1",
      gbraid: "gb1",
    });
    expect(parseAdClickIds({ bad_key: "1" })).toBeNull();

    const tech = reportedTechnology(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
    );
    expect(tech).toMatchObject({
      device: "mobile",
      browser: "Safari",
      os: "iOS",
      browserVersion: "18.3",
      osVersion: "18.3",
      deviceVendor: "Apple",
      deviceModel: "iPhone",
    });
    expect(
      parseRichContext({
        version: 1,
        browserVersion: tech.browserVersion,
        osVersion: tech.osVersion,
        viewport: { width: 390, height: 844 },
      }),
    ).toEqual({
      version: 1,
      browserVersion: "18.3",
      osVersion: "18.3",
      viewport: { width: 390, height: 844 },
    });
  });

  test("channel classification, token scope normalization, mention keywords, and CSV formula escaping", () => {
    expect(classifyChannel({ utm_medium: "newsletter" })).toBe("Newsletter");
    expect(classifyChannel({ utm_medium: "email" })).toBe("Email");
    expect(classifyChannel({ utm_medium: "affiliate" })).toBe("Affiliate");
    expect(classifyChannel({ utm_medium: "display" })).toBe("Display");
    expect(classifyChannel({ utm_medium: "cpc", utm_source: "facebook" })).toBe("Paid social");
    expect(classifyChannel({ utm_medium: "cpc", utm_source: "google" })).toBe("Paid search");
    expect(classifyChannel({ referrer: "https://www.reddit.com/r/saas" })).toBe("Organic social");
    expect(classifyChannel({ referrer: "https://chatgpt.com/" })).toBe("AI");
    expect(classifyChannel({ referrer: "https://www.google.com/search?q=analytics" })).toBe(
      "Organic search",
    );
    expect(classifyChannel({ hostname: "example.test", referrer: "https://example.test/a" })).toBe(
      "Direct",
    );
    expect(classifyChannel({ referrer: "https://news.ycombinator.com/" })).toBe("Referral");

    expect(
      normalizeTokenScopes([
        "api-keys:read",
        "api-keys:write",
        "bot-credentials:read",
        "bot-credentials:write",
        "settings:read",
        "account-usage:read",
        "settings:write",
      ]),
    ).toEqual([
      "api-keys:read",
      "api-keys:write",
      "bot-credentials:read",
      "bot-credentials:write",
      "settings:read",
      "account-usage:read",
      "settings:write",
    ]);
    expect(CANONICAL_TOKEN_SCOPES).toHaveLength(29);
    expect(CANONICAL_TOKEN_SCOPES).toContain("team:write");
    expect(CANONICAL_TOKEN_SCOPES).not.toContain("*");
    expect(
      normalizeTokenScopes(["*", "analytics:read", "unknown:perm", "  ", "api-keys:read"]),
    ).toEqual(["analytics:read", "api-keys:read"]);
    expect(assertValidTokenScopes(["analytics:read", "api-keys:write"])).toEqual([
      "analytics:read",
      "api-keys:write",
    ]);
    expect(() => assertValidTokenScopes(["invalid:write"])).toThrow();
    expect(() => assertValidTokenScopes(["*"])).toThrow();
    expect(() => assertValidTokenScopes(["analytics:read", "*"])).toThrow();
    expect(() => assertValidTokenScopes(["unknown:scope"])).toThrow();
    expect(() => assertValidTokenScopes(["   "])).toThrow();
    expect(
      assertValidTokenScopes(["analytics:read", "offline_access"], {
        allowlist: [...CANONICAL_TOKEN_SCOPES, "offline_access"],
      }),
    ).toEqual(["analytics:read", "offline_access"]);

    expect(normalizeMentionKeywords(["DataFest", "#analytics", "web_stats"])).toEqual([
      "datafest",
      "#analytics",
      "web_stats",
    ]);
    expect(normalizeMentionKeywords(["abc"])).toBeNull();

    expect(escapeCsvCell("=CMD()")).toBe('"\'=CMD()"');
    expect(escapeCsvCell("+1+1")).toBe('"\'+1+1"');
    expect(escapeCsvCell("-42")).toBe('"\'-42"');
    expect(escapeCsvCell("@SUM(A1)")).toBe('"\'@SUM(A1)"');
    expect(escapeCsvCell("＝1+1")).toBe('"\'＝1+1"');
    expect(escapeCsvCell(-42)).toBe('"-42"');
    expect(sanitizeCsvCell("＝1+1")).toBe("'＝1+1");
    expect(sanitizeCsvCell("＋1+1")).toBe("'＋1+1");
    expect(sanitizeCsvCell("－42")).toBe("'－42");
    expect(sanitizeCsvCell("＠SUM(A1)")).toBe("'＠SUM(A1)");
    expect(sanitizeCsvCell("  =CMD()")).toBe("'  =CMD()");
    expect(sanitizeCsvCell("\t=1")).toBe("'\t=1");
    expect(sanitizeCsvCell(-42)).toBe("-42");
    expect(sanitizeCsvCell(null)).toBe("");
    expect(toCsv([["Name", "Formula"], ['Bob "X"', "=1+1"]])).toBe(
      '"Name","Formula"\r\n"Bob ""X""","\'=1+1"',
    );
    expect(PUBLIC_RESERVED_TRAIT_KEYS).toEqual([
      "externalUserId",
      "profileId",
      "email",
      "name",
      "image",
    ]);
    expect(
      stripReservedPublicTraits({
        externalUserId: "u_1",
        profileId: "p_1",
        email: "user@example.test",
        name: "Ada",
        image: "https://example.test/a.png",
        plan: "pro",
        role: "admin",
      }),
    ).toEqual({
      plan: "pro",
      role: "admin",
    });
  });
});
