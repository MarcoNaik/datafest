import { afterEach, describe, expect, test } from "bun:test";
import React, { type ReactElement, type ReactNode } from "react";
import { isValidAnalyticsPath } from "@datafest/core/contracts";
import { scriptAssets } from "../assets";
import { getDataFestClient, type OutboundIngestEvent } from "../browser";
import {
  CRAWLERS,
  createCrawlerVerifier,
  createExpressAICrawlerMiddleware,
  detectCrawler,
  parseTrustedProxies,
  verifyCrawlerRequest,
  withAICrawlerTracking,
} from "../crawler";
import { DataFestScript, createDataFestProxy } from "../next";
import { DataFestProvider as WebProvider, useDataFest, useTrackGoal } from "../react";
import {
  DataFestProvider as RNProvider,
  buildMobileScreenPath,
  createAsyncStorageAdapter,
  createMemoryReactNativeStorage,
  createNetInfoAdapter,
  createReactNativeClient,
  useDataFest as useRNClient,
  useDataFestScreen,
  useDataFestTrack,
  type ReactNativeNetInfoState,
} from "../react-native";
import { DataFestServerError, createServerTracker } from "../server";

function mountReactTree(element: ReactNode) {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const hooks = new Map<string, { slots: unknown[]; index: number }>();
  const contextStack = new Map<unknown, unknown[]>();
  const pendingEffects: Array<{ path: string; create: () => void | (() => void); deps?: unknown[] }> = [];
  const cleanups = new Map<string, () => void>();
  const prevEffects = new Map<string, { deps?: unknown[]; cleanup?: () => void }>();

  const makeDispatcher = (path: string) => ({
    useRef<T>(init: T) {
      const state = hooks.get(path)!;
      const idx = state.index++;
      if (!(idx in state.slots)) state.slots[idx] = { current: init };
      return state.slots[idx] as { current: T };
    },
    useMemo<T>(factory: () => T, deps?: unknown[]) {
      const state = hooks.get(path)!;
      const idx = state.index++;
      const prev = state.slots[idx] as { val: T; deps?: unknown[] } | undefined;
      if (!prev || !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps![i]))) {
        const val = factory();
        state.slots[idx] = { val, deps };
        return val;
      }
      return prev.val;
    },
    useCallback<T>(fn: T, deps?: unknown[]) {
      return makeDispatcher(path).useMemo(() => fn, deps);
    },
    useEffect(create: () => void | (() => void), deps?: unknown[]) {
      pendingEffects.push({ path, create, deps });
    },
    useContext<T>(ctx: { _currentValue: T }) {
      const stack = contextStack.get(ctx);
      return stack && stack.length > 0 ? (stack[stack.length - 1] as T) : ctx._currentValue;
    },
  });

  const renderNode = (node: ReactNode, path: string): void => {
    if (node === null || node === undefined || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((child, idx) => renderNode(child, `${path}.${idx}`));
      return;
    }
    if (!React.isValidElement(node)) return;
    const el = node as ReactElement<Record<string, unknown>>;
    if (el.type === React.Fragment) {
      renderNode(el.props.children as ReactNode, path);
      return;
    }
    if (typeof el.type === "object" && el.type !== null && "$$typeof" in (el.type as object)) {
      const ctxObj = el.type as unknown as { $$typeof: symbol; _context?: unknown };
      const ctx = ctxObj._context ?? el.type;
      const stack = contextStack.get(ctx) ?? [];
      stack.push(el.props.value);
      contextStack.set(ctx, stack);
      try {
        renderNode(el.props.children as ReactNode, `${path}.p`);
      } finally {
        stack.pop();
      }
      return;
    }
    if (typeof el.type === "function") {
      if (!hooks.has(path)) hooks.set(path, { slots: [], index: 0 });
      const state = hooks.get(path)!;
      state.index = 0;
      const prevDispatcher = internals.H;
      internals.H = makeDispatcher(path);
      let rendered: ReactNode;
      try {
        rendered = (el.type as (p: Record<string, unknown>) => ReactNode)(el.props);
      } finally {
        internals.H = prevDispatcher;
      }
      renderNode(rendered, `${path}.c`);
      return;
    }
    if (el.props?.children) {
      renderNode(el.props.children as ReactNode, `${path}.h`);
    }
  };

  const render = (nextEl: ReactNode) => {
    pendingEffects.length = 0;
    renderNode(nextEl, "root");
    for (const eff of pendingEffects) {
      const prev = prevEffects.get(eff.path);
      const changed =
        !prev ||
        !eff.deps ||
        !prev.deps ||
        eff.deps.some((d, i) => !Object.is(d, prev.deps![i]));
      if (changed) {
        prev?.cleanup?.();
        const cleanup = eff.create();
        prevEffects.set(eff.path, {
          deps: eff.deps,
          cleanup: typeof cleanup === "function" ? cleanup : undefined,
        });
        if (typeof cleanup === "function") cleanups.set(eff.path, cleanup);
      }
    }
  };

  render(element);

  return {
    rerender: render,
    unmount() {
      for (const fn of cleanups.values()) fn();
      cleanups.clear();
    },
  };
}

let restoreFns: Array<() => void> = [];

afterEach(() => {
  getDataFestClient()?.destroy();
  for (const fn of restoreFns) fn();
  restoreFns = [];
});

describe("@datafest/sdk React, Next.js, React Native, Server & Crawler", () => {
  test("React <DataFestProvider>, useDataFest(), and useTrackGoal() work across renders", async () => {
    const requests: Array<{ body: { events: OutboundIngestEvent[] } }> = [];
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDoc = (globalThis as Record<string, unknown>).document;
    const origNav = (globalThis as Record<string, unknown>).navigator;

    const cookies = new Map<string, string>();
    const storage = new Map<string, string>();
    const mockWin: Record<string, unknown> = {
      location: new URL("https://react.example.test/"),
      history: { state: null, pushState() {}, replaceState() {} },
      innerWidth: 1024,
      innerHeight: 768,
      scrollY: 0,
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => storage.delete(k),
      },
      sessionStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      addEventListener() {},
      removeEventListener() {},
    };
    mockWin.self = mockWin;
    mockWin.top = mockWin;
    (globalThis as Record<string, unknown>).window = mockWin;
    (globalThis as Record<string, unknown>).document = {
      get cookie() {
        return [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
      },
      set cookie(raw: string) {
        const entry = raw.split(";", 1)[0];
        const eq = entry.indexOf("=");
        if (eq > 0) cookies.set(entry.slice(0, eq), entry.slice(eq + 1));
      },
      documentElement: { scrollHeight: 1000 },
      body: { scrollHeight: 1000 },
      visibilityState: "visible",
      referrer: "",
      addEventListener() {},
      removeEventListener() {},
    };
    (globalThis as Record<string, unknown>).navigator = {
      onLine: true,
      webdriver: false,
      userAgent: "Mozilla/5.0 Chrome/131.0.0.0",
    };

    restoreFns.push(() => {
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDoc;
      (globalThis as Record<string, unknown>).navigator = origNav;
    });

    let capturedTrack: ((meta?: Record<string, string>) => void) | null = null;
    let capturedIdentify: ((id: string, traits?: Record<string, unknown>) => void) | null = null;

    function Child() {
      const df = useDataFest();
      const trackSignup = useTrackGoal("signup_clicked");
      capturedTrack = trackSignup;
      capturedIdentify = df.identify;
      return null;
    }

    const fetcher = async (_u: string | URL | Request, init?: RequestInit) => {
      requests.push({ body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response("{}", { status: 200 });
    };

    const tree = mountReactTree(
      React.createElement(
        WebProvider,
        {
          config: {
            websiteId: "dfid_react12345678901234",
            fetch: fetcher as typeof fetch,
          },
        },
        React.createElement(Child),
      ),
    );

    capturedTrack!({ button: "hero" });
    capturedIdentify!("usr_99", { plan: "team" });
    await getDataFestClient()?.flush();

    const events = requests.flatMap((r) => r.body.events);
    expect(events.some((e) => e.kind === "pageview")).toBe(true);
    expect(events.some((e) => e.kind === "goal" && e.name === "signup_clicked")).toBe(true);
    expect(events.some((e) => e.kind === "identify" && e.user_id === "usr_99")).toBe(true);

    tree.unmount();
  });

  test("Next.js <DataFestScript /> renders attributes and createDataFestProxy forwards IP headers and serves scriptAssets", async () => {
    const el = DataFestScript({
      websiteId: "dfid_next123456789012345",
      domain: "app.example.test",
      allowedHostnames: ["pay.example.io", "docs.example.org"],
      hash: true,
      allowLocalhost: true,
      debug: true,
      disablePayments: true,
      nonce: "nonce-123",
    });

    const children = (el.props as { children: Array<ReactElement<Record<string, unknown>>> })
      .children;
    expect(children).toHaveLength(2);
    expect(children[0].props.id).toBe("datafest-queue");
    expect(children[0].props.strategy).toBe("beforeInteractive");
    expect(
      (children[0].props.dangerouslySetInnerHTML as { __html: string }).__html,
    ).toContain("window.datafest");
    expect(children[1].props.src).toBe("/js/script.hash.js");
    expect(children[1].props["data-website-id"]).toBe("dfid_next123456789012345");
    expect(children[1].props["data-domain"]).toBe("app.example.test");
    expect(children[1].props["data-allowed-hostnames"]).toBe("pay.example.io,docs.example.org");
    expect(children[1].props["data-allow-localhost"]).toBe("true");
    expect(children[1].props["data-debug"]).toBe("true");
    expect(children[1].props["data-disable-payments"]).toBe("true");
    expect(children[1].props["data-api-url"]).toBeUndefined();

    const proxiedScriptEl = DataFestScript({
      websiteId: "dfid_next123456789012345",
      domain: "app.example.test",
      baseUrl: "/api/datafest",
    });
    const proxiedChildren = (
      proxiedScriptEl.props as { children: Array<ReactElement<Record<string, unknown>>> }
    ).children;
    expect(proxiedChildren[1].props.src).toBe("/api/datafest/js/script.js");
    expect(proxiedChildren[1].props["data-api-url"]).toBe("/api/datafest/events");

    const trailingSlashEl = DataFestScript({
      websiteId: "dfid_next123456789012345",
      domain: "app.example.test",
      baseUrl: "/api/datafest///",
    });
    const trailingChildren = (
      trailingSlashEl.props as { children: Array<ReactElement<Record<string, unknown>>> }
    ).children;
    expect(trailingChildren[1].props.src).toBe("/api/datafest/js/script.js");
    expect(trailingChildren[1].props["data-api-url"]).toBe("/api/datafest/events");

    const rootSlashEl = DataFestScript({
      websiteId: "dfid_next123456789012345",
      domain: "app.example.test",
      baseUrl: "/",
    });
    const rootChildren = (
      rootSlashEl.props as { children: Array<ReactElement<Record<string, unknown>>> }
    ).children;
    expect(rootChildren[1].props.src).toBe("/js/script.js");
    expect(rootChildren[1].props["data-api-url"]).toBeUndefined();

    const explicitApiEl = DataFestScript({
      websiteId: "dfid_next123456789012345",
      domain: "app.example.test",
      baseUrl: "/api/datafest",
      apiUrl: "/custom/collect",
    });
    const explicitChildren = (
      explicitApiEl.props as { children: Array<ReactElement<Record<string, unknown>>> }
    ).children;
    expect(explicitChildren[1].props.src).toBe("/api/datafest/js/script.js");
    expect(explicitChildren[1].props["data-api-url"]).toBe("/custom/collect");

    const mountedAttrs: Array<Record<string, string>> = [];
    const origDoc = (globalThis as Record<string, unknown>).document;
    const origWin = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      location: new URL("https://app.example.test/"),
    };
    (globalThis as Record<string, unknown>).document = {
      querySelector: () => null,
      createElement: () => {
        const attrs: Record<string, string> = {};
        mountedAttrs.push(attrs);
        return {
          setAttribute(k: string, v: string) {
            attrs[k] = v;
          },
          addEventListener() {},
        };
      },
      body: {
        appendChild() {},
      },
    };
    restoreFns.push(() => {
      (globalThis as Record<string, unknown>).document = origDoc;
      (globalThis as Record<string, unknown>).window = origWin;
    });
    const mountedTree = mountReactTree(
      React.createElement(DataFestScript, {
        websiteId: "dfid_next123456789012345",
        domain: "app.example.test",
        baseUrl: "/api/datafest",
      }),
    );
    expect(mountedAttrs).toHaveLength(1);
    expect(mountedAttrs[0]?.["data-website-id"]).toBe("dfid_next123456789012345");
    expect(mountedAttrs[0]?.["data-domain"]).toBe("app.example.test");
    expect(mountedAttrs[0]?.["data-api-url"]).toBe("/api/datafest/events");
    mountedTree.unmount();

    const localProxy = createDataFestProxy();
    const jsRes = await localProxy.GET(new Request("https://site.test/js/script.cookieless.js"));
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("application/javascript");
    expect(await jsRes.text()).toBe(scriptAssets["script.cookieless.js"]);

    const forwarded: Array<{ url: string; headers: Headers; body: string }> = [];
    const upstreamProxy = createDataFestProxy({
      targetOrigin: "https://analytics.internal.test",
      botToken: "dfst_b_secret_bot",
      fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
        forwarded.push({
          url: String(url),
          headers: new Headers(init?.headers),
          body: init?.body ? new TextDecoder().decode(init.body as ArrayBuffer) : "",
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const evRes = await upstreamProxy.POST(
      new Request("https://site.test/api/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "203.0.113.55",
          "cf-connecting-ip": "203.0.113.77",
          "x-forwarded-for": "198.51.100.1",
        },
        body: JSON.stringify({ events: [] }),
      }),
    );
    expect(evRes.status).toBe(200);
    expect(forwarded[0].url).toBe("https://analytics.internal.test/api/events");
    expect(forwarded[0].headers.get("x-vercel-forwarded-for")).toBe("203.0.113.55");
    expect(forwarded[0].headers.get("cf-connecting-ip")).toBe("203.0.113.77");
    expect(forwarded[0].headers.get("x-forwarded-for")).toBe("198.51.100.1");

    await upstreamProxy(
      new Request("https://site.test/api/crawler", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "/pricing" }),
      }),
    );
    expect(forwarded[1].url).toBe("https://analytics.internal.test/api/crawler");
    expect(forwarded[1].headers.get("authorization")).toBeNull();

    const optionsRes = await upstreamProxy.OPTIONS(
      new Request("https://site.test/api/events", {
        method: "OPTIONS",
        headers: { origin: "https://site.test" },
      }),
    );
    expect(optionsRes.status).toBe(204);
    expect(optionsRes.headers.get("access-control-allow-origin")).toBe("https://site.test");

    const badMethod = await upstreamProxy.handle(
      new Request("https://site.test/api/events", { method: "TRACE" }),
    );
    expect(badMethod.status).toBe(405);

    const missingTarget = await localProxy.POST(
      new Request("https://site.test/api/events", { method: "POST", body: "{}" }),
    );
    expect(missingTarget.status).toBe(400);

    const prefixedRequests: Array<{ method: string; url: string; auth: string | null }> = [];
    const prefixedProxy = createDataFestProxy({
      upstreamUrl: "https://engine.internal.test",
      stripPrefix: "/api/datafest",
      apiKey: "dfst_k_secret",
      fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        prefixedRequests.push({
          method: init?.method ?? "GET",
          url: String(url),
          auth: headers.get("authorization"),
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json", "mcp-session-id": "sess_123" },
        });
      }) as typeof fetch,
    });

    await prefixedProxy.GET(new Request("https://site.test/api/datafest/health"));
    await prefixedProxy.GET(new Request("https://site.test/api/datafest/v1/websites?limit=10"));
    await prefixedProxy.PUT(
      new Request("https://site.test/api/datafest/v1/websites/w1", { method: "PUT", body: "{}" }),
    );
    await prefixedProxy.PATCH(
      new Request("https://site.test/api/datafest/dashboard/sites/w1/events", {
        method: "PATCH",
        body: "{}",
      }),
    );
    await prefixedProxy.DELETE(
      new Request("https://site.test/api/datafest/v1/websites/w1", { method: "DELETE" }),
    );
    await prefixedProxy.POST(
      new Request("https://site.test/api/datafest/webhooks/payments/stripe", {
        method: "POST",
        body: "{}",
      }),
    );
    const mcpRes = await prefixedProxy.POST(
      new Request("https://site.test/api/datafest/mcp", { method: "POST", body: "{}" }),
    );
    expect(mcpRes.headers.get("mcp-session-id")).toBe("sess_123");
    await prefixedProxy.POST(
      new Request("https://site.test/api/datafest/oauth/token", { method: "POST", body: "{}" }),
    );
    await prefixedProxy.GET(
      new Request("https://site.test/api/datafest/.well-known/oauth-authorization-server"),
    );
    await prefixedProxy.GET(new Request("https://site.test/api/datafest/js/script.js"));
    await prefixedProxy.POST(
      new Request("https://site.test/api/datafest/events", { method: "POST", body: "{}" }),
    );
    await prefixedProxy.POST(
      new Request("https://site.test/api/datafest/goal", { method: "POST", body: "{}" }),
    );
    await prefixedProxy.POST(
      new Request("https://site.test/api/datafest/ai-crawls", { method: "POST", body: "{}" }),
    );
    await prefixedProxy.POST(
      new Request("https://site.test/api/datafest/crawler", { method: "POST", body: "{}" }),
    );

    expect(prefixedRequests.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      "GET https://engine.internal.test/api/health",
      "GET https://engine.internal.test/api/v1/websites?limit=10",
      "PUT https://engine.internal.test/api/v1/websites/w1",
      "PATCH https://engine.internal.test/api/dashboard/sites/w1/events",
      "DELETE https://engine.internal.test/api/v1/websites/w1",
      "POST https://engine.internal.test/api/webhooks/payments/stripe",
      "POST https://engine.internal.test/api/mcp",
      "POST https://engine.internal.test/api/oauth/token",
      "GET https://engine.internal.test/.well-known/oauth-authorization-server",
      "GET https://engine.internal.test/js/script.js",
      "POST https://engine.internal.test/api/events",
      "POST https://engine.internal.test/api/goal",
      "POST https://engine.internal.test/api/ai-crawls",
      "POST https://engine.internal.test/api/crawler",
    ]);
    expect(prefixedRequests[1]?.auth).toBeNull();
    expect(prefixedRequests[4]?.auth).toBeNull();

    const guardedRequests: Array<{ url: string; auth: string | null }> = [];
    const guardedProxy = createDataFestProxy({
      upstreamUrl: "https://engine.internal.test",
      stripPrefix: "/api/datafest",
      apiKey: "dfst_k_secret",
      botToken: "dfst_b_secret",
      authorizeRequest: (req) => req.headers.get("x-internal-session") === "ok",
      fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        guardedRequests.push({
          url: String(url),
          auth: headers.get("authorization"),
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const deniedV1 = await guardedProxy.GET(
      new Request("https://site.test/api/datafest/v1/websites"),
    );
    expect(deniedV1.status).toBe(401);
    expect(guardedRequests).toHaveLength(0);

    const allowedV1 = await guardedProxy.GET(
      new Request("https://site.test/api/datafest/v1/websites", {
        headers: { "x-internal-session": "ok" },
      }),
    );
    expect(allowedV1.status).toBe(200);
    expect(guardedRequests[0]?.auth).toBe("Bearer dfst_k_secret");

    const allowedBot = await guardedProxy.POST(
      new Request("https://site.test/api/datafest/crawler", {
        method: "POST",
        headers: { "x-internal-session": "ok" },
        body: "{}",
      }),
    );
    expect(allowedBot.status).toBe(200);
    expect(guardedRequests[1]?.auth).toBe("Bearer dfst_b_secret");
  });

  test("createDataFestProxy forwards all payment webhook signature and topic headers", async () => {
    const captured: Array<{ url: string; headers: Headers }> = [];
    const proxy = createDataFestProxy({
      upstreamUrl: "https://engine.internal.test",
      stripPrefix: "/api/datafest",
      fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
        captured.push({
          url: String(url),
          headers: new Headers(init?.headers),
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const cases: Array<{ provider: string; headers: Record<string, string> }> = [
      {
        provider: "generic",
        headers: { "x-datafest-signature": "t=1700000000,v1=sig_generic" },
      },
      {
        provider: "lemonsqueezy",
        headers: { "x-signature": "sig_lemonsqueezy" },
      },
      {
        provider: "square",
        headers: { "x-square-hmacsha256-signature": "sig_square" },
      },
      {
        provider: "shopify",
        headers: {
          "x-shopify-hmac-sha256": "sig_shopify",
          "x-shopify-topic": "orders/paid",
        },
      },
      {
        provider: "woocommerce",
        headers: {
          "x-wc-webhook-signature": "sig_woo",
          "x-wc-webhook-topic": "order.completed",
        },
      },
      {
        provider: "stripe",
        headers: { "stripe-signature": "t=1700000000,v1=sig_stripe" },
      },
      {
        provider: "paddle",
        headers: { "paddle-signature": "ts=1700000000;h1=sig_paddle" },
      },
      {
        provider: "polar",
        headers: {
          "webhook-id": "msg_polar_1",
          "webhook-timestamp": "1700000000",
          "webhook-signature": "v1,sig_polar",
          "polar-signature": "sig_polar_legacy",
        },
      },
    ];

    for (const [idx, item] of cases.entries()) {
      const res = await proxy.POST(
        new Request(`https://site.test/api/datafest/webhooks/payments/${item.provider}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...item.headers,
          },
          body: JSON.stringify({ ok: true }),
        }),
      );
      expect(res.status).toBe(200);
      expect(captured[idx]?.url).toBe(
        `https://engine.internal.test/api/webhooks/payments/${item.provider}`,
      );
      for (const [headerName, headerValue] of Object.entries(item.headers)) {
        expect(captured[idx]?.headers.get(headerName)).toBe(headerValue);
      }
    }
  });

  test("React Native provider, hooks, AsyncStorage/NetInfo offline queue, EXPO env vars, and datafest:// virtual URLs", async () => {
    expect(buildMobileScreenPath("ios", "HomeScreen")).toBe("datafest://ios/HomeScreen");
    expect(buildMobileScreenPath("android", "/checkout/step-2?t=secret")).toBe(
      "datafest://android/checkout/step-2",
    );
    expect(isValidAnalyticsPath(buildMobileScreenPath("ios", "Paywall"))).toBe(true);
    expect(isValidAnalyticsPath(buildMobileScreenPath("android", "Onboarding"))).toBe(true);

    const prevExpoWebsiteId = process.env.EXPO_PUBLIC_DATAFEST_WEBSITE_ID;
    process.env.EXPO_PUBLIC_DATAFEST_WEBSITE_ID = "dfid_expoenv123456789012";
    restoreFns.push(() => {
      if (prevExpoWebsiteId === undefined) delete process.env.EXPO_PUBLIC_DATAFEST_WEBSITE_ID;
      else process.env.EXPO_PUBLIC_DATAFEST_WEBSITE_ID = prevExpoWebsiteId;
    });

    const backing = createMemoryReactNativeStorage();
    const storage = createAsyncStorageAdapter(backing);
    let onlineState: ReactNativeNetInfoState = { isConnected: false, isInternetReachable: false };
    const netRef: { listener: ((state: ReactNativeNetInfoState) => void) | null } = {
      listener: null,
    };
    const netInfo = createNetInfoAdapter({
      fetch: async () => onlineState,
      addEventListener(cb) {
        netRef.listener = cb;
        return () => {
          netRef.listener = null;
        };
      },
    });

    const sent: Array<{ websiteId?: string; domain?: string; events: Array<Record<string, unknown>> }> = [];
    const client = createReactNativeClient({
      domain: "mobile.example.test",
      platform: "android",
      storage,
      netInfo,
      deviceInfo: { osName: "Android", osVersion: "15", brand: "Google", modelName: "Pixel 9" },
      fetch: async (_u, init) => {
        sent.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response("{}", { status: 200 });
      },
    });

    await client.trackScreen("Paywall");
    await client.track("trial_started", { plan: "annual" });
    await client.identify("mob_user_1", { plan: "annual" });
    expect(sent.length).toBe(0);

    onlineState = { isConnected: true, isInternetReachable: true };
    netRef.listener?.(onlineState);
    await new Promise((r) => setTimeout(r, 30));
    await client.flush();

    expect(sent.length).toBeGreaterThanOrEqual(1);
    expect(sent[0].websiteId).toBe("dfid_expoenv123456789012");
    const events = sent.flatMap((b) => b.events);
    expect(events[0].path).toBe("datafest://android/Paywall");
    expect(events[1].kind).toBe("goal");
    expect(events[1].name).toBe("trial_started");
    expect(events[2].kind).toBe("identify");
    expect(events[2].user_id).toBe("mob_user_1");
    client.destroy();

    process.env.EXPO_PUBLIC_DATAFEST_WEBSITE_ID = "dfid_nativefest12345678";
    const providerSent: Array<{ websiteId?: string; events: Array<Record<string, unknown>> }> = [];
    const rnHolder: {
      track: ((n: string, m?: Record<string, string>) => Promise<void>) | null;
      client: ReturnType<typeof useRNClient>;
    } = { track: null, client: null };

    function ScreenComponent() {
      useDataFestScreen("HomeScreen");
      rnHolder.track = useDataFestTrack();
      rnHolder.client = useRNClient();
      return null;
    }

    const rnTree = mountReactTree(
      React.createElement(
        RNProvider,
        {
          config: {
            domain: "ios.example.test",
            platform: "ios",
            fetch: async (_u, init) => {
              providerSent.push(JSON.parse(String(init?.body ?? "{}")));
              return new Response("{}", { status: 200 });
            },
          },
        },
        React.createElement(ScreenComponent),
      ),
    );
    await new Promise((r) => setTimeout(r, 30));
    await rnHolder.track!("tap_cta", { area: "banner" });
    await rnHolder.client?.flush();

    const rnEvents = providerSent.flatMap((b) => b.events);
    expect(providerSent[0].websiteId).toBe("dfid_nativefest12345678");
    expect(rnEvents.some((e) => e.path === "datafest://ios/HomeScreen")).toBe(true);
    expect(rnEvents.some((e) => e.kind === "goal" && e.name === "tap_cta")).toBe(true);
    rnTree.unmount();
  });

  test("createServerTracker sends Idempotency-Key across retries, respects 429/5xx vs 4xx, and normalizes goals/payments", async () => {
    const calls: Array<{ url: string; key: string | null; body: Record<string, unknown> }> = [];
    let failCount = 2;

    const tracker = createServerTracker({
      apiKey: "dfst_k_testkey",
      botToken: "dfst_b_bottoken",
      websiteId: "dfid_srv1234567890123456",
      baseUrl: "https://analytics.example.test",
      retryDelayMs: 1,
      maxRetries: 3,
      fetcher: async (url, init) => {
        const headers = new Headers(init?.headers);
        calls.push({
          url: String(url),
          key: headers.get("idempotency-key"),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        if (failCount > 0) {
          failCount--;
          return new Response(JSON.stringify({ error: "rate limited" }), {
            status: 429,
            headers: { "retry-after": "0" },
          });
        }
        return new Response(JSON.stringify({ status: "success" }), { status: 200 });
      },
    });

    const vid = crypto.randomUUID();
    const goalRes = await tracker.trackGoal({
      visitorId: vid,
      name: "  Plan Upgraded  ",
      metadata: { Tier: "Pro" },
    });
    expect(goalRes.attempts).toBe(3);
    expect(calls).toHaveLength(3);
    expect(calls[0].key).toBe(calls[1].key);
    expect(calls[1].key).toBe(calls[2].key);
    expect(calls[0].body.name).toBe("plan_upgraded");
    expect(calls[0].body.datafest_visitor_id).toBe(vid);
    expect(calls[0].body.metadata).toEqual({ tier: "Pro" });

    await tracker.trackPayment({
      amount: 49,
      currency: "usd",
      transactionId: "tx_100",
      visitorId: vid,
      isFreeTrial: false,
    });
    expect(calls.at(-1)!.body.currency).toBe("USD");
    expect(calls.at(-1)!.body.amount).toBe(49);
    expect(calls.at(-1)!.body.datafest_visitor_id).toBe(vid);

    await tracker.identify({
      userId: "acct_55",
      visitorId: vid,
      name: "Ada Lovelace",
      image: "https://cdn.example.test/ada.png",
      traits: { plan: "pro" },
    });
    expect(calls.at(-1)!.url).toContain("/api/v1/identify");
    expect(calls.at(-1)!.body.user_id).toBe("acct_55");
    expect(calls.at(-1)!.body.datafest_visitor_id).toBe(vid);
    expect(calls.at(-1)!.body.plan).toBe("pro");

    const botTrack = await tracker.trackCrawler({
      request: new Request("https://app.example.test/llms.txt", {
        headers: { "user-agent": "GPTBot/1.0" },
      }),
      statusCode: 200,
    });
    expect(botTrack?.ok).toBe(true);
    expect(calls.at(-1)!.url).toContain("/api/crawler");

    const humanTrack = await tracker.trackCrawler({
      request: new Request("https://app.example.test/pricing", {
        headers: { "user-agent": "Mozilla/5.0 Chrome/131.0.0.0" },
      }),
    });
    expect(humanTrack).toBeNull();

    const errTracker = createServerTracker({
      apiKey: "dfst_k_testkey",
      baseUrl: "https://analytics.example.test",
      retryDelayMs: 1,
      maxRetries: 3,
      fetcher: async () => new Response(JSON.stringify({ error: "bad" }), { status: 400 }),
    });
    await expect(
      errTracker.trackGoal({ visitorId: vid, name: "valid_goal" }),
    ).rejects.toBeInstanceOf(DataFestServerError);
  });

  test("pure-JS crawler detection, official CIDR feed verification, TRUSTED_PROXIES, and worker/express adapters", async () => {
    expect(CRAWLERS).toHaveLength(62);
    expect(detectCrawler("Mozilla/5.0 Applebot-Extended/1.0")).toEqual({
      provider: "Apple",
      agent: "Applebot-Extended",
      category: "training",
    });

    const req = new Request("https://internal.local:8080/docs/setup.md?token=abc", {
      headers: { "user-agent": "ChatGPT-User/1.0" },
    });
    const detected = detectCrawler(req, {
      publicOrigin: "https://docs.example.test",
      allowedHostnames: ["docs.example.test"],
    });
    expect(detected?.hostname).toBe("docs.example.test");
    expect(detected?.path).toBe("/docs/setup.md");
    expect(
      detectCrawler(req, { disableAnswerFetch: true, allowAllHostnames: true }),
    ).toBeNull();

    let feedFetches = 0;
    const feedVerifier = createCrawlerVerifier({
      fetcher: async () => {
        feedFetches++;
        return new Response(
          JSON.stringify({
            prefixes: [{ ipv4Prefix: "66.249.64.0/19" }, { ipv6Prefix: "2001:4860:4801::/48" }],
          }),
          { status: 200 },
        );
      },
    });

    const spoofingReq = new Request("https://docs.example.test/llms.txt", {
      headers: {
        "user-agent": "Googlebot/2.1",
        "x-forwarded-for": "66.249.66.1",
        "x-vercel-forwarded-for": "66.249.66.1",
      },
    });

    const untrustedDefault = await verifyCrawlerRequest(spoofingReq, {
      verifier: feedVerifier,
      transportMeta: { remoteAddress: "198.51.100.99" },
    });
    expect(untrustedDefault.clientIp).toBe("198.51.100.99");
    expect(untrustedDefault.verification).toBe("unverified");

    const trustedSocket = await verifyCrawlerRequest(
      new Request("https://docs.example.test/llms.txt", {
        headers: {
          "user-agent": "Googlebot/2.1",
          "x-forwarded-for": "198.51.100.1, 66.249.66.5, 10.0.1.5",
        },
      }),
      {
        verifier: feedVerifier,
        trustProxyHeaders: true,
        trustedProxies: parseTrustedProxies("10.0.0.0/8"),
        transportMeta: { remoteAddress: "::ffff:10.0.0.2" },
      },
    );
    expect(trustedSocket.clientIp).toBe("66.249.66.5");
    expect(trustedSocket.verification).toBe("ip_verified");

    const vercelTrusted = await verifyCrawlerRequest(
      new Request("https://docs.example.test/llms.txt", {
        headers: {
          "user-agent": "Googlebot/2.1",
          "x-forwarded-for": "198.51.100.1",
          "x-vercel-forwarded-for": "2001:4860:4801:5::1",
        },
      }),
      {
        verifier: feedVerifier,
        trustProxyHeaders: true,
        trustedProxies: "vercel",
        transportMeta: { remoteAddress: null, trustedPlatformIngress: "vercel" },
      },
    );
    expect(vercelTrusted.clientIp).toBe("2001:4860:4801:5::1");
    expect(vercelTrusted.verification).toBe("ip_verified");
    expect(feedFetches).toBe(1);

    const cloudflareTrusted = await verifyCrawlerRequest(
      new Request("https://docs.example.test/llms.txt", {
        headers: {
          "user-agent": "Googlebot/2.1",
          "x-forwarded-for": "198.51.100.1",
          "cf-connecting-ip": "66.249.66.7",
        },
      }),
      {
        verifier: feedVerifier,
        trustProxyHeaders: true,
        trustedProxies: "cloudflare",
        transportMeta: { remoteAddress: null, trustedPlatformIngress: "cloudflare" },
      },
    );
    expect(cloudflareTrusted.clientIp).toBe("66.249.66.7");
    expect(cloudflareTrusted.verification).toBe("ip_verified");

    const convexFailClosed = await verifyCrawlerRequest(
      new Request("https://docs.example.test/llms.txt", {
        headers: {
          "user-agent": "Googlebot/2.1",
          "x-forwarded-for": "66.249.66.7",
          "x-vercel-forwarded-for": "66.249.66.7",
          "cf-connecting-ip": "66.249.66.7",
        },
      }),
      {
        verifier: feedVerifier,
        trustProxyHeaders: true,
        trustedProxies: "vercel,cloudflare",
        transportMeta: { remoteAddress: null, trustedPlatformIngress: "convex" },
      },
    );
    expect(convexFailClosed.clientIp).toBeNull();
    expect(convexFailClosed.verification).toBe("unverified");

    let currentTime = 1_000_000;
    let timedFetches = 0;
    const timedVerifier = createCrawlerVerifier({
      now: () => currentTime,
      fetcher: async () => {
        timedFetches++;
        return new Response(
          JSON.stringify({ prefixes: [{ ipv4Prefix: "157.55.39.0/24" }] }),
          { status: 200 },
        );
      },
    });
    expect(await timedVerifier({ clientIp: "157.55.39.10", agent: "Bingbot" })).toBe("ip_verified");
    currentTime += 1_800_000;
    expect(await timedVerifier({ clientIp: "157.55.39.10", agent: "Bingbot" })).toBe("ip_verified");
    expect(timedFetches).toBe(1);
    currentTime += 1_800_001;
    expect(await timedVerifier({ clientIp: "157.55.39.10", agent: "Bingbot" })).toBe("ip_verified");
    expect(timedFetches).toBe(2);

    const oversizedVerifier = createCrawlerVerifier({
      fetcher: async () =>
        new Response("x".repeat(260 * 1024), {
          status: 200,
          headers: { "content-length": String(260 * 1024) },
        }),
    });
    expect(await oversizedVerifier({ clientIp: "20.15.133.160", agent: "GPTBot" })).toBe(
      "unverified",
    );

    const claudeResult = await verifyCrawlerRequest(
      new Request("https://docs.example.test/pricing", {
        headers: { "user-agent": "ClaudeBot/1.0" },
      }),
      { verifier: feedVerifier },
    );
    expect(claudeResult.verification).toBe("user_agent_only");

    const crawlerPosts: Array<Record<string, unknown>> = [];
    const waited: Promise<unknown>[] = [];
    const worker = withAICrawlerTracking(
      async () => new Response("ok", { status: 201 }),
      {
        websiteId: "dfid_bot1234567890123456",
        apiUrl: "https://analytics.example.test/api/crawler",
        authToken: "dfst_b_tok",
        fetcher: async (_u, init) => {
          crawlerPosts.push(JSON.parse(String(init?.body ?? "{}")));
          return new Response("{}", { status: 200 });
        },
      },
    );
    const workerRes = await worker(
      new Request("https://docs.example.test/robots.txt", {
        headers: { "user-agent": "OAI-SearchBot/1.0" },
      }),
      {},
      { waitUntil: (p) => waited.push(p) },
    );
    expect(workerRes.status).toBe(201);
    await Promise.all(waited);
    expect(crawlerPosts[0].statusCode).toBe(201);

    let finishHandler: (() => void) | null = null;
    const mw = createExpressAICrawlerMiddleware({
      websiteId: "dfid_bot1234567890123456",
      apiUrl: "https://analytics.example.test/api/crawler",
      fetcher: async (_u, init) => {
        crawlerPosts.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response("{}", { status: 200 });
      },
    });
    let nextCalled = false;
    mw(
      {
        method: "GET",
        originalUrl: "/llms.txt",
        headers: { host: "docs.example.test", "user-agent": "PerplexityBot/1.0" },
        socket: { remoteAddress: "203.0.113.10" },
      },
      {
        statusCode: 200,
        on(_ev, cb) {
          finishHandler = cb;
        },
      },
      () => {
        nextCalled = true;
      },
    );
    expect(nextCalled).toBe(true);
    finishHandler!();
    await new Promise((r) => setTimeout(r, 20));
    expect(crawlerPosts.length).toBe(2);
    expect(crawlerPosts[1].path).toBe("/llms.txt");
  });

  test("React 19 StrictMode: WebProvider and RNProvider perform zero side effects during render and buffer pre-mount calls", async () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDoc = (globalThis as Record<string, unknown>).document;
    const origNav = (globalThis as Record<string, unknown>).navigator;

    const pushStateCalls: unknown[] = [];
    const cookieWrites: string[] = [];
    const listeners: Array<string> = [];
    const requests: Array<{ body: { events: OutboundIngestEvent[] } }> = [];
    const origPushState = () => {
      pushStateCalls.push("called");
    };
    let cookieStore = "";
    const mockWin: Record<string, unknown> = {
      location: new URL("https://strict.example.test/"),
      history: { state: null, pushState: origPushState, replaceState() {} },
      innerWidth: 1024,
      innerHeight: 768,
      scrollY: 0,
      addEventListener(type: string) {
        listeners.push(type);
      },
      removeEventListener() {},
      localStorage: {
        getItem: () => null,
        setItem() {},
        removeItem() {},
      },
      navigator: { sendBeacon: () => true },
    };
    const mockDoc = {
      visibilityState: "visible",
      documentElement: { scrollHeight: 1000 },
      get cookie() {
        return cookieStore;
      },
      set cookie(v: string) {
        cookieWrites.push(v);
        cookieStore = v;
      },
      addEventListener(type: string) {
        listeners.push(type);
      },
      removeEventListener() {},
      querySelectorAll: () => [],
      createElement: () => ({}),
    };
    mockWin.document = mockDoc;
    (globalThis as Record<string, unknown>).window = mockWin;
    (globalThis as Record<string, unknown>).document = mockDoc;
    (globalThis as Record<string, unknown>).navigator = {
      webdriver: false,
      userAgent: "Mozilla/5.0 Chrome/131.0.0.0",
    };
    restoreFns.push(() => {
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDoc;
      (globalThis as Record<string, unknown>).navigator = origNav;
    });

    const internals = (
      React as unknown as {
        __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
      }
    ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const hooks = new Map<string, { slots: unknown[]; index: number }>();
    const contextStack = new Map<unknown, unknown[]>();
    const queuedEffects: Array<{ path: string; create: () => void | (() => void) }> = [];

    const makeDispatcher = (path: string) => ({
      useRef<T>(init: T) {
        const state = hooks.get(path)!;
        const idx = state.index++;
        if (!(idx in state.slots)) state.slots[idx] = { current: init };
        return state.slots[idx] as { current: T };
      },
      useMemo<T>(factory: () => T, deps?: unknown[]) {
        const state = hooks.get(path)!;
        const idx = state.index++;
        const prev = state.slots[idx] as { val: T; deps?: unknown[] } | undefined;
        if (!prev || !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps![i]))) {
          const val = factory();
          state.slots[idx] = { val, deps };
          return val;
        }
        return prev.val;
      },
      useCallback<T>(fn: T, deps?: unknown[]) {
        return makeDispatcher(path).useMemo(() => fn, deps);
      },
      useEffect(create: () => void | (() => void)) {
        queuedEffects.push({ path, create });
      },
      useContext<T>(ctx: { _currentValue: T }) {
        const stack = contextStack.get(ctx);
        return stack && stack.length > 0 ? (stack[stack.length - 1] as T) : ctx._currentValue;
      },
    });

    const renderOnly = (node: ReactNode, path: string): void => {
      if (node === null || node === undefined || typeof node === "boolean") return;
      if (Array.isArray(node)) {
        node.forEach((child, idx) => renderOnly(child, `${path}.${idx}`));
        return;
      }
      if (!React.isValidElement(node)) return;
      const el = node as ReactElement<Record<string, unknown>>;
      if (typeof el.type === "object" && el.type !== null && "$$typeof" in (el.type as object)) {
        const ctxObj = el.type as unknown as { $$typeof: symbol; _context?: unknown };
        const ctx = ctxObj._context ?? el.type;
        const stack = contextStack.get(ctx) ?? [];
        stack.push(el.props.value);
        contextStack.set(ctx, stack);
        try {
          renderOnly(el.props.children as ReactNode, `${path}.p`);
        } finally {
          stack.pop();
        }
        return;
      }
      if (typeof el.type === "function") {
        if (!hooks.has(path)) hooks.set(path, { slots: [], index: 0 });
        const state = hooks.get(path)!;
        state.index = 0;
        const prev = internals.H;
        internals.H = makeDispatcher(path);
        let out: ReactNode;
        try {
          out = (el.type as (p: Record<string, unknown>) => ReactNode)(el.props);
        } finally {
          internals.H = prev;
        }
        renderOnly(out, `${path}.c`);
      }
    };

    let preMountWeb: ReturnType<typeof useDataFest> | null = null;
    function WebChild() {
      preMountWeb = useDataFest();
      return null;
    }

    const webTreeEl = React.createElement(
      WebProvider,
      {
        config: {
          websiteId: "dfid_strict1234567890123",
          fetch: (async (_u: string | URL | Request, init?: RequestInit) => {
            requests.push({ body: JSON.parse(String(init?.body ?? "{}")) });
            return new Response("{}", { status: 200 });
          }) as typeof fetch,
        },
      },
      React.createElement(WebChild),
    );

    renderOnly(webTreeEl, "web");
    queuedEffects.length = 0;
    renderOnly(webTreeEl, "web");

    expect(getDataFestClient()).toBeNull();
    expect(mockWin.history).toBeDefined();
    expect((mockWin.history as { pushState: unknown }).pushState).toBe(origPushState);
    expect(cookieWrites).toHaveLength(0);
    expect(listeners).toHaveLength(0);
    expect(preMountWeb!.isReady).toBe(false);

    preMountWeb!.track("pre_mount_goal", { source: "effect" });

    const cleanups: Array<() => void> = [];
    for (const eff of queuedEffects) {
      const cleanup = eff.create();
      if (typeof cleanup === "function") cleanups.push(cleanup);
    }
    expect(getDataFestClient()).not.toBeNull();
    await getDataFestClient()?.flush();
    expect(
      requests.flatMap((r) => r.body.events).some((e) => e.kind === "goal" && e.name === "pre_mount_goal"),
    ).toBe(true);
    for (const c of cleanups) c();
    expect(getDataFestClient()).toBeNull();

    let netSubscribeCount = 0;
    let netUnsubscribeCount = 0;
    const netInfo = createNetInfoAdapter({
      fetch: async () => ({ isConnected: true, isInternetReachable: true }),
      addEventListener() {
        netSubscribeCount += 1;
        return () => {
          netUnsubscribeCount += 1;
        };
      },
    });
    const rnSent: Array<{ events: Array<Record<string, unknown>> }> = [];
    let preMountRn: ReturnType<typeof useRNClient> = null;
    function RnChild() {
      preMountRn = useRNClient();
      return null;
    }
    const rnStorage = createMemoryReactNativeStorage();
    const rnEl = React.createElement(
      RNProvider,
      {
        config: {
          websiteId: "dfid_rnstrict1234567890",
          domain: "strict.app.test",
          platform: "ios",
          storage: rnStorage,
          netInfo,
          fetch: async (_u, init) => {
            rnSent.push(JSON.parse(String(init?.body ?? "{}")));
            return new Response("{}", { status: 200 });
          },
        },
      },
      React.createElement(RnChild),
    );

    queuedEffects.length = 0;
    renderOnly(rnEl, "rn");
    queuedEffects.length = 0;
    renderOnly(rnEl, "rn");

    expect(netSubscribeCount).toBe(0);
    const queuedTrack = preMountRn!.trackScreen("PreMountScreen");
    const rnCleanups: Array<() => void> = [];
    for (const eff of queuedEffects) {
      const cleanup = eff.create();
      if (typeof cleanup === "function") rnCleanups.push(cleanup);
    }
    await queuedTrack;
    await preMountRn!.flush();
    expect(netSubscribeCount).toBe(1);
    expect(rnSent.flatMap((b) => b.events).some((e) => e.path === "datafest://ios/PreMountScreen")).toBe(true);
    for (const c of rnCleanups) c();
    expect(netUnsubscribeCount).toBe(1);
  });
});
