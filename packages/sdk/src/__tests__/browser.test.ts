import { afterEach, describe, expect, test } from "bun:test";
import {
  buildCrossDomainUrl,
  createDataFestClient,
  createMemoryStorageAdapter,
  flush,
  getDataFestClient,
  getTrackingParams,
  identify,
  initDataFest,
  isOptedOut,
  localStorageAdapter,
  memoryStorageAdapter,
  reset,
  setConsent,
  setOptOut,
  track,
  trackPageview,
  type DataFestConfig,
  type OutboundIngestEvent,
} from "../browser";
import { ELAPSED_MILESTONES, IGNORE_COOKIE, VISITOR_COOKIE } from "@datafest/core/contracts";

type MockAttr = { name: string; value: string };

class MockElement {
  tagName: string;
  attributes: MockAttr[] = [];
  isConnected = true;
  href = "";
  children: MockElement[] = [];
  parentElement: MockElement | null = null;

  constructor(tagName = "DIV", attrs: Record<string, string> = {}) {
    this.tagName = tagName.toUpperCase();
    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }
    if (attrs.href) this.href = attrs.href;
  }

  getAttribute(name: string): string | null {
    const found = this.attributes.find((a) => a.name === name);
    return found ? found.value : null;
  }

  setAttribute(name: string, value: string): void {
    const idx = this.attributes.findIndex((a) => a.name === name);
    if (idx >= 0) this.attributes[idx].value = value;
    else this.attributes.push({ name, value });
    if (name === "href") this.href = value;
  }

  matches(selector: string): boolean {
    if (selector === "[data-fest-goal]") return this.getAttribute("data-fest-goal") !== null;
    if (selector === "[data-fest-scroll]") return this.getAttribute("data-fest-scroll") !== null;
    if (selector === "a[href]") return this.tagName === "A" && Boolean(this.getAttribute("href") || this.href);
    return false;
  }

  closest(selector: string): MockElement | null {
    let cur: MockElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const walk = (el: MockElement) => {
      for (const child of el.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

type MockObserverEntry = {
  target: MockElement;
  isIntersecting: boolean;
  intersectionRatio: number;
};

function createDomEnvironment(opts: {
  url?: string;
  referrer?: string;
  cookies?: Map<string, string>;
  storage?: Map<string, string>;
  tabStorage?: Map<string, string>;
  blocked?: boolean;
  webdriver?: boolean;
  userAgent?: string;
  inIframe?: boolean;
} = {}) {
  const cookies = opts.cookies ?? new Map<string, string>();
  const storage = opts.storage ?? new Map<string, string>();
  const tabStorage = opts.tabStorage ?? new Map<string, string>();
  const cookieWrites: string[] = [];
  const requests: Array<{
    url: string;
    body: {
      websiteId?: string;
      domain?: string;
      cookieless?: boolean;
      events: OutboundIngestEvent[];
    };
  }> = [];
  let statusCode = 200;
  let networkError = false;
  let currentUrl = new URL(opts.url ?? "https://app.example.test/?utm_source=x&gclid=g123");
  const docListeners = new Map<string, Array<(e?: unknown) => void>>();
  const winListeners = new Map<string, Array<(e?: unknown) => void>>();
  const intersectionObservers: Array<{
    callback: (entries: MockObserverEntry[]) => void;
    threshold: number;
    elements: Set<MockElement>;
    pending: MockObserverEntry[];
  }> = [];
  const mutationObservers: Array<{
    callback: (records: unknown[]) => void;
  }> = [];

  const rootEl = new MockElement("HTML");

  const origGlobals = {
    window: (globalThis as Record<string, unknown>).window,
    document: (globalThis as Record<string, unknown>).document,
    navigator: (globalThis as Record<string, unknown>).navigator,
    Element: (globalThis as Record<string, unknown>).Element,
    IntersectionObserver: (globalThis as Record<string, unknown>).IntersectionObserver,
    MutationObserver: (globalThis as Record<string, unknown>).MutationObserver,
  };

  const makeStorage = (backing: Map<string, string>) => ({
    getItem(key: string) {
      if (opts.blocked) throw new Error("storage disabled");
      return backing.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (opts.blocked) throw new Error("storage disabled");
      backing.set(key, value);
    },
    removeItem(key: string) {
      if (opts.blocked) throw new Error("storage disabled");
      backing.delete(key);
    },
  });

  const locationProxy = {
    get href() {
      return currentUrl.href;
    },
    set href(val: string) {
      currentUrl = new URL(val);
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
    set pathname(val: string) {
      currentUrl.pathname = val;
    },
    get search() {
      return currentUrl.search;
    },
    set search(val: string) {
      currentUrl.search = val;
    },
    get hash() {
      return currentUrl.hash;
    },
    set hash(val: string) {
      currentUrl.hash = val;
    },
    get searchParams() {
      return currentUrl.searchParams;
    },
  };

  const historyState = {
    state: null as unknown,
    pushState(state: unknown, _title: string, url?: string | URL | null) {
      historyState.state = state;
      if (url !== undefined && url !== null) {
        currentUrl = new URL(String(url), currentUrl.href);
      }
    },
    replaceState(state: unknown, _title: string, url?: string | URL | null) {
      historyState.state = state;
      if (url !== undefined && url !== null) {
        currentUrl = new URL(String(url), currentUrl.href);
      }
    },
  };

  const mockDocument = {
    get cookie() {
      if (opts.blocked) throw new Error("cookie disabled");
      return [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(raw: string) {
      cookieWrites.push(raw);
      if (opts.blocked) throw new Error("cookie disabled");
      const entry = raw.split(";", 1)[0];
      const eq = entry.indexOf("=");
      if (eq < 0) return;
      const name = entry.slice(0, eq);
      const val = entry.slice(eq + 1);
      if (raw.toLowerCase().includes("max-age=0")) {
        cookies.delete(name);
      } else {
        cookies.set(name, val);
      }
    },
    documentElement: Object.assign(rootEl, { scrollHeight: 4000 }),
    body: { scrollHeight: 4000 },
    visibilityState: "visible",
    referrer: opts.referrer ?? "https://news.ycombinator.com/item?id=1",
    currentScript: null as unknown,
    querySelector: () => null,
    addEventListener(name: string, cb: (e?: unknown) => void) {
      docListeners.set(name, [...(docListeners.get(name) ?? []), cb]);
    },
    removeEventListener(name: string, cb: (e?: unknown) => void) {
      docListeners.set(
        name,
        (docListeners.get(name) ?? []).filter((item) => item !== cb),
      );
    },
  };

  const mockWindow: Record<string, unknown> = {
    location: locationProxy,
    history: historyState,
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    localStorage: makeStorage(storage),
    sessionStorage: makeStorage(tabStorage),
    addEventListener(name: string, cb: (e?: unknown) => void) {
      winListeners.set(name, [...(winListeners.get(name) ?? []), cb]);
    },
    removeEventListener(name: string, cb: (e?: unknown) => void) {
      winListeners.set(
        name,
        (winListeners.get(name) ?? []).filter((item) => item !== cb),
      );
    },
  };
  mockWindow.self = mockWindow;
  mockWindow.top = opts.inIframe ? {} : mockWindow;

  const mockNavigator = {
    onLine: true,
    webdriver: opts.webdriver ?? false,
    userAgent:
      opts.userAgent ??
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
  };

  class MockIntersectionObserver {
    record: {
      callback: (entries: MockObserverEntry[]) => void;
      threshold: number;
      elements: Set<MockElement>;
      pending: MockObserverEntry[];
    };
    constructor(
      callback: (entries: MockObserverEntry[]) => void,
      options?: { threshold?: number },
    ) {
      this.record = {
        callback,
        threshold: options?.threshold ?? 0,
        elements: new Set(),
        pending: [],
      };
      intersectionObservers.push(this.record);
    }
    observe(el: MockElement) {
      this.record.elements.add(el);
    }
    disconnect() {
      this.record.elements.clear();
    }
    takeRecords() {
      return this.record.pending;
    }
  }

  class MockMutationObserver {
    record: { callback: (records: unknown[]) => void };
    constructor(callback: (records: unknown[]) => void) {
      this.record = { callback };
      mutationObservers.push(this.record);
    }
    observe() {}
    disconnect() {}
  }

  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).document = mockDocument;
  (globalThis as Record<string, unknown>).navigator = mockNavigator;
  (globalThis as Record<string, unknown>).Element = MockElement;
  (globalThis as Record<string, unknown>).IntersectionObserver = MockIntersectionObserver;
  (globalThis as Record<string, unknown>).MutationObserver = MockMutationObserver;

  const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
    if (networkError) {
      throw new Error("Network failure");
    }
    requests.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? "{}")),
    });
    return new Response(JSON.stringify({ ok: statusCode < 400 }), { status: statusCode });
  };

  return {
    cookies,
    cookieWrites,
    storage,
    tabStorage,
    requests,
    rootEl,
    mockWindow,
    mockDocument,
    mockNavigator,
    locationProxy,
    historyState,
    mockFetch,
    setStatus(code: number) {
      statusCode = code;
    },
    setNetworkError(flag: boolean) {
      networkError = flag;
    },
    fireDoc(name: string, event?: unknown) {
      for (const cb of docListeners.get(name) ?? []) cb(event);
    },
    fireWin(name: string, event?: unknown) {
      for (const cb of winListeners.get(name) ?? []) cb(event);
    },
    triggerIntersect(el: MockElement, ratio: number, isIntersecting = true) {
      for (const obs of intersectionObservers) {
        if (obs.elements.has(el)) {
          const entry = { target: el, isIntersecting, intersectionRatio: ratio };
          obs.pending = [entry];
          obs.callback([entry]);
        }
      }
    },
    triggerMutationAdd(el: MockElement) {
      rootEl.children.push(el);
      for (const obs of mutationObservers) {
        obs.callback([{ type: "childList", addedNodes: [el], removedNodes: [] }]);
      }
    },
    restore() {
      for (const [key, val] of Object.entries(origGlobals)) {
        if (val === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          (globalThis as Record<string, unknown>)[key] = val;
        }
      }
    },
  };
}

let activeCleanups: Array<() => void> = [];

afterEach(() => {
  getDataFestClient()?.destroy();
  for (const fn of activeCleanups) fn();
  activeCleanups = [];
});

function setup(
  domOpts?: Parameters<typeof createDomEnvironment>[0],
  cfg: DataFestConfig = {},
) {
  const env = createDomEnvironment(domOpts);
  activeCleanups.push(() => env.restore());
  const client = initDataFest({
    websiteId: "dfid_0123456789abcdef0123",
    domain: "example.test",
    debounceMs: 0,
    fetch: env.mockFetch as typeof fetch,
    ...cfg,
  });
  return { env, client };
}

describe("@datafest/sdk browser client", () => {
  test("initializes persistent datafest_visitor_id cookie and supports singleton helpers", async () => {
    const existingVid = crypto.randomUUID();
    const { env } = setup({
      cookies: new Map([[VISITOR_COOKIE, existingVid]]),
    });
    await flush();

    expect(getDataFestClient()).not.toBeNull();
    expect(VISITOR_COOKIE).toBe("datafest_visitor_id");
    expect(env.cookies.get(VISITOR_COOKIE)).toBe(existingVid);
    expect(env.cookieWrites.some((w) => w.includes("domain=.example.test"))).toBe(true);
    expect(env.cookieWrites.some((w) => w.includes("SameSite=Lax"))).toBe(true);
    expect(env.requests.length).toBe(1);
    const pv = env.requests[0].body.events[0];
    expect(pv.kind).toBe("pageview");
    expect(pv.visitorId).toBe(existingVid);
    expect(pv.adClickIds).toEqual({ gclid: "g123" });
    expect(pv.attribution).toEqual({ utm_source: "x" });
    expect(pv.clientContext).toEqual({ version: 1, viewport: { width: 1280, height: 800 } });

    track("Sign Up", { plan: "pro" });
    trackPageview("/pricing");
    identify("user_42", { name: "Ada", image: "https://cdn.example.test/ada.png", tier: "pro" });
    await flush();

    const allEvents = env.requests.flatMap((r) => r.body.events);
    const goal = allEvents.find((e) => e.kind === "goal")!;
    expect(goal.name).toBe("sign_up");
    expect(goal.metadata?.plan).toBe("pro");
    expect(goal.clientContext).toBeUndefined();

    const pvPricing = allEvents.filter((e) => e.kind === "pageview").at(-1)!;
    expect(pvPricing.path).toBe("/pricing");

    const idEv = allEvents.find((e) => e.kind === "identify")!;
    expect(idEv.user_id).toBe("user_42");
    expect(idEv.name).toBe("Ada");
    expect(idEv.image).toBe("https://cdn.example.test/ada.png");
    expect(idEv.metadata).toEqual({ tier: "pro" });
  });

  test("handles SPA History API pushState/replaceState/popstate and trackHashChanges", async () => {
    const { env } = setup(
      { url: "https://app.example.test/docs" },
      { trackHashChanges: true },
    );
    await flush();

    env.historyState.pushState(null, "", "/docs#auth");
    await flush();

    env.locationProxy.href = "https://app.example.test/docs#billing";
    env.fireWin("hashchange");
    await flush();

    env.locationProxy.href = "https://app.example.test/pricing";
    env.fireWin("popstate");
    await flush();

    const events = env.requests.flatMap((r) => r.body.events);
    const pageviews = events.filter((e) => e.kind === "pageview").map((e) => e.path);
    const exits = events.filter((e) => e.kind === "exit").map((e) => e.path);
    expect(pageviews).toEqual(["/docs", "/docs#auth", "/docs#billing", "/pricing"]);
    expect(exits).toEqual(["/docs", "/docs#auth", "/docs#billing"]);
  });

  test("disables automatic History capture when autoCapturePageviews is false", async () => {
    const { env } = setup(
      { url: "https://app.example.test/" },
      { autoCapturePageviews: false },
    );
    await flush();
    expect(env.requests.length).toBe(0);

    env.historyState.pushState(null, "", "/dashboard");
    await flush();
    expect(env.requests.length).toBe(0);

    trackPageview("/dashboard");
    await flush();
    expect(env.requests.length).toBe(1);
    expect(env.requests[0].body.events[0].path).toBe("/dashboard");
  });

  test("supports cross-domain _df_vid/_df_sid link decoration, buildCrossDomainUrl, and landing URL cleanup", async () => {
    const { env, client } = setup(
      { url: "https://app.example.test/start" },
      { allowedHostnames: ["checkout.partner.io"] },
    );
    await flush();

    const params = getTrackingParams();
    expect(params?._df_vid).toBeTruthy();
    expect(params?._df_sid).toBeTruthy();

    expect(buildCrossDomainUrl("https://checkout.partner.io/pay")).toBe(
      `https://checkout.partner.io/pay?_df_vid=${params!._df_vid}&_df_sid=${params!._df_sid}`,
    );
    expect(buildCrossDomainUrl("https://untrusted.other.org/")).toBe(
      "https://untrusted.other.org/",
    );

    const link = new MockElement("A", { href: "https://checkout.partner.io/upgrade" });
    env.fireDoc("focusin", { target: link });
    expect(link.href).toBe(
      `https://checkout.partner.io/upgrade?_df_vid=${params!._df_vid}&_df_sid=${params!._df_sid}`,
    );
    env.fireDoc("click", { target: link });
    await flush();
    const outbound = env.requests.flatMap((r) => r.body.events).find((e) => e.kind === "outbound")!;
    expect(outbound.metadata?.destination).toBe("checkout.partner.io/upgrade");

    client.destroy();
    const dest = setup({
      url: `https://checkout.partner.io/pay?plan=pro&_df_vid=${params!._df_vid}&_df_sid=${params!._df_sid}`,
    });
    await dest.client.flush();
    expect(dest.env.locationProxy.href).toBe("https://checkout.partner.io/pay?plan=pro");
    const destParams = getTrackingParams();
    expect(destParams?._df_vid).toBe(params!._df_vid);
    expect(destParams?._df_sid).toBe(params!._df_sid);
  });

  test("batches queued offline events <=20 per request and <=16_384 B with exponential retries up to 6 attempts", async () => {
    const { env, client } = setup({ url: "https://app.example.test/" });
    await flush();
    env.requests.length = 0;

    env.mockNavigator.onLine = false;
    for (let i = 0; i < 45; i++) {
      client.track("item_view", { idx: i });
    }
    expect(env.requests.length).toBe(0);
    const queuedBefore = JSON.parse(env.storage.get("df_analytics_queue") ?? "[]");
    expect(queuedBefore.length).toBe(45);

    env.mockNavigator.onLine = true;
    await client.flush();
    expect(env.requests.length).toBe(3);
    expect(env.requests[0].body.events.length).toBe(20);
    expect(env.requests[1].body.events.length).toBe(20);
    expect(env.requests[2].body.events.length).toBe(5);
    expect(JSON.parse(env.storage.get("df_analytics_queue") ?? "[]")).toHaveLength(0);

    env.requests.length = 0;
    env.setStatus(503);
    client.track("retry_goal");
    await flush();
    expect(env.requests.length).toBe(1);
    const afterFirstFail = JSON.parse(env.storage.get("df_analytics_queue") ?? "[]");
    expect(afterFirstFail).toHaveLength(1);
    expect(afterFirstFail[0].attempts).toBe(1);
    expect(afterFirstFail[0].nextAttempt).toBeGreaterThan(Date.now());

    const origNow = Date.now;
    let offsetMs = 0;
    Date.now = () => origNow() + offsetMs;
    try {
      for (let attempt = 2; attempt <= 6; attempt++) {
        offsetMs += 70_000;
        await client.flush();
      }
      expect(env.requests.length).toBe(6);
      expect(JSON.parse(env.storage.get("df_analytics_queue") ?? "[]")).toHaveLength(0);
    } finally {
      Date.now = origNow;
    }
  });

  test("caps offline queue at 100 prioritizing goals, supports consent, reset, opt-out, and memoryStorageAdapter", async () => {
    const { env, client } = setup({ url: "https://app.example.test/" });
    await flush();
    env.requests.length = 0;

    env.mockNavigator.onLine = false;
    for (let i = 0; i < 120; i++) {
      client.track("bulk_goal", { seq: i });
    }
    const retained = JSON.parse(env.storage.get("df_analytics_queue") ?? "[]");
    expect(retained).toHaveLength(100);
    expect(retained[0].event.metadata.seq).toBe("20");

    setOptOut(true);
    expect(isOptedOut()).toBe(true);
    expect(env.storage.get("datafest_ignore")).toBe("true");
    expect(env.cookies.get(IGNORE_COOKIE)).toBe("true");
    expect(env.storage.get("df_analytics_queue")).toBeUndefined();

    setOptOut(false);
    expect(isOptedOut()).toBe(false);
    env.mockNavigator.onLine = true;
    await flush();

    const beforeReset = getTrackingParams()!._df_vid;
    reset();
    const afterReset = getTrackingParams()!._df_vid;
    expect(afterReset).not.toBe(beforeReset);

    setConsent(false);
    expect(getTrackingParams()).toBeNull();
    client.track("blocked_by_consent");
    await flush();
    const countBeforeConsent = env.requests.length;
    setConsent(true);
    await flush();
    expect(env.requests.length).toBeGreaterThan(countBeforeConsent);

    const mem = createMemoryStorageAdapter();
    mem.setItem("k", "v");
    expect(mem.getItem("k")).toBe("v");
    mem.removeItem("k");
    expect(mem.getItem("k")).toBeNull();

    memoryStorageAdapter.setItem("a", "b");
    expect(memoryStorageAdapter.getItem("a")).toBe("b");
    memoryStorageAdapter.removeItem("a");
    expect(localStorageAdapter.getItem("nonexistent_key_xyz")).toBeNull();

    const beforeInvalid = env.requests.length;
    client.track("purchase");
    client.track("refund");
    client.track("identify");
    client.track("too_many", Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, "v"])));
    client.identify("u_bad", { image: "http://insecure.example.test/avatar.png" });
    await flush();
    expect(env.requests.length).toBe(beforeInvalid);
  });

  test("splits batches exceeding 16_384 B UTF-8 payload limit", async () => {
    const { env, client } = setup({ url: "https://app.example.test/" });
    await flush();
    env.requests.length = 0;

    env.mockNavigator.onLine = false;
    const big = "x".repeat(240);
    for (let i = 0; i < 12; i++) {
      client.track("large_goal", {
        a: big,
        b: big,
        c: big,
        d: big,
        e: big,
        f: big,
        g: big,
        h: big,
      });
    }
    env.mockNavigator.onLine = true;
    await client.flush();
    expect(env.requests.length).toBeGreaterThanOrEqual(2);
    for (const req of env.requests) {
      expect(new TextEncoder().encode(JSON.stringify(req.body)).byteLength).toBeLessThanOrEqual(
        16_384,
      );
    }
  });

  test("supports [data-fest-scroll-delay] timer cancellation and completion", async () => {
    const { env } = setup({ url: "https://app.example.test/delayed" });
    await flush();
    env.requests.length = 0;

    const delayedSection = new MockElement("SECTION", {
      "data-fest-scroll": "read_faq",
      "data-fest-scroll-threshold": "0.5",
      "data-fest-scroll-delay": "30",
    });
    env.triggerMutationAdd(delayedSection);
    env.triggerIntersect(delayedSection, 0.8, true);
    env.triggerIntersect(delayedSection, 0.2, false);
    await new Promise((r) => setTimeout(r, 45));
    expect(env.requests.length).toBe(0);

    env.triggerIntersect(delayedSection, 0.8, true);
    await new Promise((r) => setTimeout(r, 45));
    expect(env.requests.length).toBe(1);
    expect(env.requests[0].body.events[0].name).toBe("read_faq");
  });

  test("triggers declarative [data-fest-goal-*] clicks and [data-fest-scroll-*] visibility once with IntersectionObserver/MutationObserver", async () => {
    const { env } = setup({ url: "https://app.example.test/landing" });
    await flush();
    env.requests.length = 0;

    const btn = new MockElement("DIV", {
      "data-fest-goal": "checkout_started",
      "data-fest-goal-plan-tier": "pro",
      "data-fest-goal-label": "<b>Start</b> Now",
    });
    env.fireDoc("click", { target: btn });
    await flush();

    const goalEv = env.requests.flatMap((r) => r.body.events).find((e) => e.kind === "goal")!;
    expect(goalEv.name).toBe("checkout_started");
    expect(goalEv.metadata?.plan_tier).toBe("pro");
    expect(goalEv.metadata?.label).toBe("Start Now");

    env.requests.length = 0;
    const section = new MockElement("SECTION", {
      "data-fest-scroll": "pricing_viewed",
      "data-fest-scroll-threshold": "0.6",
      "data-fest-scroll-delay": "0",
      "data-fest-scroll-section-name": "pricing",
    });
    env.triggerMutationAdd(section);
    env.triggerIntersect(section, 0.4, true);
    await flush();
    expect(env.requests.length).toBe(0);

    env.triggerIntersect(section, 0.7, true);
    await flush();
    expect(env.requests.length).toBe(1);
    const scrollGoal = env.requests[0].body.events[0];
    expect(scrollGoal.name).toBe("pricing_viewed");
    expect(scrollGoal.metadata?.section_name).toBe("pricing");

    env.triggerIntersect(section, 0.9, true);
    await flush();
    expect(env.requests.length).toBe(1);
  });

  test("enforces headless, localhost, file://, and iframe gates unless explicitly permitted", async () => {
    const headless = setup({ webdriver: true });
    await headless.client.flush();
    expect(headless.env.requests.length).toBe(0);
    headless.client.destroy();

    const headlessChrome = setup({ userAgent: "Mozilla/5.0 HeadlessChrome/130.0.0.0" });
    await headlessChrome.client.flush();
    expect(headlessChrome.env.requests.length).toBe(0);
    headlessChrome.client.destroy();

    const phantom = setup({ userAgent: "PhantomJS/2.1.1" });
    await phantom.client.flush();
    expect(phantom.env.requests.length).toBe(0);
    phantom.client.destroy();

    const debugHeadless = setup({ webdriver: true }, { debug: true });
    await debugHeadless.client.flush();
    expect(debugHeadless.env.requests.length).toBe(1);
    debugHeadless.client.destroy();

    const localDefault = setup({ url: "http://localhost:3000/" });
    await localDefault.client.flush();
    expect(localDefault.env.requests.length).toBe(0);
    localDefault.client.destroy();

    const localAllowed = setup({ url: "http://localhost:3000/" }, { allowLocalhost: true });
    await localAllowed.client.flush();
    expect(localAllowed.env.requests.length).toBe(1);
    localAllowed.client.destroy();

    const fileDefault = setup({ url: "file:///tmp/index.html" });
    await fileDefault.client.flush();
    expect(fileDefault.env.requests.length).toBe(0);
    fileDefault.client.destroy();

    const fileAllowed = setup({ url: "file:///tmp/index.html" }, { allowFileProtocol: true });
    await fileAllowed.client.flush();
    expect(fileAllowed.env.requests.length).toBe(1);
    fileAllowed.client.destroy();

    const iframeBlocked = setup({ inIframe: true });
    await iframeBlocked.client.flush();
    expect(iframeBlocked.env.requests.length).toBe(0);
    iframeBlocked.client.destroy();

    const iframeDebug = setup({ inIframe: true }, { debug: true });
    await iframeDebug.client.flush();
    expect(iframeDebug.env.requests.length).toBe(1);
  });

  test("renews 30m idle session, tracks 25% scroll steps and ELAPSED_MILESTONES", async () => {
    const { env, client } = setup({ url: "https://app.example.test/" });
    await flush();
    const initialSid = getTrackingParams()!._df_sid;
    const origNow = Date.now;
    let fakeOffset = 0;
    Date.now = () => origNow() + fakeOffset;
    try {
      env.mockWindow.scrollY = 2000;
      env.fireWin("scroll");
      await flush();
      const hb = env.requests.flatMap((r) => r.body.events).find((e) => e.kind === "heartbeat")!;
      expect(hb.metadata?.scroll_depth).toBe("70");
      expect(ELAPSED_MILESTONES.includes(Number(hb.metadata?.elapsed_milestone) as 0)).toBe(true);

      fakeOffset = 31 * 60_000;
      const renewedSid = getTrackingParams()!._df_sid;
      expect(renewedSid).not.toBe(initialSid);
      client.destroy();
    } finally {
      Date.now = origNow;
    }
  });

  test("createDataFestClient isolates storage with memoryStorageAdapter", async () => {
    const env = createDomEnvironment({ url: "https://app.example.test/" });
    activeCleanups.push(() => env.restore());
    const mem = createMemoryStorageAdapter();
    const isolated = createDataFestClient({
      websiteId: "dfid_0123456789abcdef0123",
      storage: mem,
      fetch: env.mockFetch as typeof fetch,
    });
    await isolated.flush();
    expect(env.requests.length).toBe(1);
    isolated.destroy();
  });
});
