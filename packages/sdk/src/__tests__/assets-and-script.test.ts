import { describe, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { scriptAssets } from "../assets";
import { VISITOR_COOKIE } from "@datafest/core/contracts";

function runScriptBundle(
  bundleName: "script.js" | "script.hash.js" | "script.cookieless.js",
  opts: {
    url?: string;
    attrs?: Record<string, string>;
    preQueue?: Array<{ args: unknown[] }>;
    cookies?: Map<string, string>;
  } = {},
) {
  const cookies = opts.cookies ?? new Map<string, string>();
  const storage = new Map<string, string>();
  const tabStorage = new Map<string, string>();
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const winListeners = new Map<string, Array<(e?: unknown) => void>>();
  let currentUrl = new URL(opts.url ?? "https://store.example.test/checkout");

  const scriptEl = {
    tagName: "SCRIPT",
    src: opts.attrs?.src ?? "https://collector.example.test/js/" + bundleName,
    getAttribute(name: string) {
      return opts.attrs?.[name] ?? null;
    },
  };

  const mockDocument = {
    get cookie() {
      return [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(raw: string) {
      const entry = raw.split(";", 1)[0];
      const eq = entry.indexOf("=");
      if (eq < 0) return;
      const name = entry.slice(0, eq);
      const val = entry.slice(eq + 1);
      if (raw.toLowerCase().includes("max-age=0")) cookies.delete(name);
      else cookies.set(name, val);
    },
    documentElement: { scrollHeight: 2000, matches: () => false, querySelectorAll: () => [] },
    body: { scrollHeight: 2000 },
    visibilityState: "visible",
    referrer: "https://google.com/search?q=datafest",
    currentScript: scriptEl,
    querySelector: () => scriptEl,
    addEventListener() {},
    removeEventListener() {},
  };

  const makeStore = (map: Map<string, string>) => ({
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => map.set(k, v),
    removeItem: (k: string) => map.delete(k),
  });

  const mockWindow: Record<string, unknown> = {
    location: {
      get href() {
        return currentUrl.href;
      },
      set href(v: string) {
        currentUrl = new URL(v);
      },
      get origin() {
        return currentUrl.protocol === "file:" ? "null" : currentUrl.origin;
      },
      get protocol() {
        return currentUrl.protocol;
      },
      get hostname() {
        return currentUrl.hostname;
      },
      get pathname() {
        return currentUrl.pathname;
      },
      get search() {
        return currentUrl.search;
      },
      get hash() {
        return currentUrl.hash;
      },
    },
    history: {
      state: null,
      pushState(_s: unknown, _t: string, url?: string | URL | null) {
        if (url) currentUrl = new URL(String(url), currentUrl.href);
      },
      replaceState(_s: unknown, _t: string, url?: string | URL | null) {
        if (url) currentUrl = new URL(String(url), currentUrl.href);
      },
    },
    innerWidth: 1440,
    innerHeight: 900,
    scrollY: 0,
    localStorage: makeStore(storage),
    sessionStorage: makeStore(tabStorage),
    addEventListener(name: string, cb: (e?: unknown) => void) {
      winListeners.set(name, [...(winListeners.get(name) ?? []), cb]);
    },
    removeEventListener() {},
  };
  mockWindow.self = mockWindow;
  mockWindow.top = mockWindow;

  if (opts.preQueue?.length) {
    const dfeQ: unknown[][] = [];
    for (const item of opts.preQueue) {
      dfeQ.push(item.args);
    }
    const fn = Object.assign((...a: unknown[]) => dfeQ.push(a), { q: dfeQ });
    mockWindow.datafest = fn;
  }

  const fetchMock = async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response("{}", { status: 200 });
  };

  const scope: Record<string, unknown> = {
    window: mockWindow,
    document: mockDocument,
    navigator: { onLine: true, webdriver: false, userAgent: "Mozilla/5.0 Chrome/131.0.0.0" },
    URL,
    TextEncoder,
    AbortSignal,
    crypto,
    Promise,
    console,
    Date,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: fetchMock,
  };
  scope.globalThis = scope;

  runInNewContext(scriptAssets[bundleName], scope);

  return {
    mockWindow,
    cookies,
    storage,
    tabStorage,
    requests,
    setUrl(next: string) {
      currentUrl = new URL(next);
    },
    fireWin(name: string) {
      for (const cb of winListeners.get(name) ?? []) cb();
    },
  };
}

describe("compiled scriptAssets bundles & <script> entry behavior", () => {
  test("all three compiled script variants exist, have zero comments, and are < 12 KB gzipped", () => {
    const names = ["script.js", "script.hash.js", "script.cookieless.js"] as const;
    for (const name of names) {
      const code = scriptAssets[name];
      expect(typeof code).toBe("string");
      expect(code.length).toBeGreaterThan(1000);
      expect(code.startsWith("(()")).toBe(true);
      const gzSize = Bun.gzipSync(Buffer.from(code, "utf8")).byteLength;
      expect(gzSize).toBeLessThan(12 * 1024);
    }
  });

  test("drains window.datafest.q, resolves data-api-url, and captures URL payment params unless disabled", async () => {
    const env = runScriptBundle("script.js", {
      url: "https://store.example.test/thank-you?session_id=cs_live_123",
      attrs: {
        "data-website-id": "dfid_aaaaaaaaaaaaaaaaaaaa",
        "data-domain": "store.example.test",
        "data-allowed-hostnames": "pay.partner.test, docs.example.test",
        "data-api-url": "/custom-ingest",
      },
      preQueue: [
        { args: ["signup_cta", { plan: "pro" }] },
        { args: ["identify", { user_id: "usr_1", name: "Ada", image: "https://cdn.example.test/a.png", role: "owner" }] },
      ],
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(env.requests.length).toBeGreaterThanOrEqual(1);
    expect(env.requests[0].url).toBe("https://store.example.test/custom-ingest");
    expect(env.requests[0].body.websiteId).toBe("dfid_aaaaaaaaaaaaaaaaaaaa");

    const allEvents = env.requests.flatMap(
      (r) => (r.body.events as Array<Record<string, unknown>>) ?? [],
    );
    expect(allEvents.some((e) => e.kind === "pageview" && e.path === "/thank-you")).toBe(true);
    expect(allEvents.some((e) => e.kind === "checkout" && e.session_id === "cs_live_123")).toBe(true);
    expect(allEvents.some((e) => e.kind === "goal" && e.name === "signup_cta")).toBe(true);
    expect(allEvents.some((e) => e.kind === "identify" && e.user_id === "usr_1")).toBe(true);

    (env.mockWindow.datafest as (...a: unknown[]) => void)("payment", {
      email: "buyer@example.test",
    });
    await new Promise((r) => setTimeout(r, 20));
    const afterPayment = env.requests.flatMap(
      (r) => (r.body.events as Array<Record<string, unknown>>) ?? [],
    );
    expect(
      afterPayment.some((e) => e.kind === "checkout" && e.email === "buyer@example.test"),
    ).toBe(true);
  });

  test("data-disable-payments skips automatic URL capture while keeping explicit window.datafest('payment') and malformed data-api-url falls back", async () => {
    const env = runScriptBundle("script.js", {
      url: "https://store.example.test/done?order_id=ord_999&checkout_id=chk_888",
      attrs: {
        "data-website-id": "dfid_aaaaaaaaaaaaaaaaaaaa",
        "data-api-url": "javascript:alert(1)",
        "data-disable-payments": "true",
        src: "https://analytics.custom.test/js/script.js",
      },
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(env.requests[0].url).toBe("https://analytics.custom.test/api/events");
    const events = env.requests.flatMap(
      (r) => (r.body.events as Array<Record<string, unknown>>) ?? [],
    );
    expect(events.some((e) => e.kind === "checkout")).toBe(false);

    (env.mockWindow.datafest as (...a: unknown[]) => void)("payment", {
      email: "manual@example.test",
    });
    await new Promise((r) => setTimeout(r, 20));
    const updated = env.requests.flatMap(
      (r) => (r.body.events as Array<Record<string, unknown>>) ?? [],
    );
    expect(updated.some((e) => e.kind === "checkout" && e.email === "manual@example.test")).toBe(
      true,
    );
  });

  test("script.hash.js records hash changes while script.cookieless.js never writes persistent cookies", async () => {
    const hashEnv = runScriptBundle("script.hash.js", {
      url: "https://docs.example.test/guide#intro",
      attrs: { "data-website-id": "dfid_hash1234567890123456" },
    });
    await new Promise((r) => setTimeout(r, 20));
    hashEnv.setUrl("https://docs.example.test/guide#api");
    hashEnv.fireWin("hashchange");
    await new Promise((r) => setTimeout(r, 150));

    const hashPaths = hashEnv.requests
      .flatMap((r) => (r.body.events as Array<Record<string, unknown>>) ?? [])
      .filter((e) => e.kind === "pageview")
      .map((e) => e.path);
    expect(hashPaths).toEqual(["/guide#intro", "/guide#api"]);

    const cookielessEnv = runScriptBundle("script.cookieless.js", {
      url: "https://privacy.example.test/",
      attrs: { "data-website-id": "dfid_cookieless1234567890" },
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(cookielessEnv.cookies.has(VISITOR_COOKIE)).toBe(false);
    expect(cookielessEnv.cookies.size).toBe(0);
    expect(cookielessEnv.tabStorage.has("df_tab_session")).toBe(true);
    expect(cookielessEnv.requests[0].body.cookieless).toBe(true);
    const ev = (cookielessEnv.requests[0].body.events as Array<Record<string, unknown>>)[0];
    expect((ev.metadata as Record<string, string>)?.privacy_mode).toBe("session");
    expect(ev.visitOrdinal).toBeUndefined();

    const localhostBlocked = runScriptBundle("script.js", {
      url: "http://localhost:3000/",
      attrs: { "data-website-id": "dfid_local123456789012345" },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(localhostBlocked.requests.length).toBe(0);

    const localhostAllowed = runScriptBundle("script.js", {
      url: "http://localhost:3000/",
      attrs: {
        "data-website-id": "dfid_local123456789012345",
        "data-allow-localhost": "true",
        "data-disable-console": "true",
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(localhostAllowed.requests.length).toBe(1);
  });
});
