import {
  ELAPSED_MILESTONES,
  IGNORE_COOKIE,
  MAX_EVENT_BYTES,
  MAX_GOAL_METADATA_KEYS,
  MAX_REFERRER_ENCODED_BYTES,
  MAX_SESSION_COOKIE_BYTES,
  SESSION_COOKIE,
  UUID_RE,
  VISITOR_COOKIE,
  byteLength,
  captureEntryContext,
  encodedLength,
  extractAdClickIdsFromUrl,
  normalizeGoalName,
  outboundTarget,
  parseAttribution,
  parseViewport,
  sanitizeGoalMetadata,
  sanitizeIdentifyPayload,
  sanitizeMetadata,
  sanitizePath,
  sanitizeReferrer,
  type EntryContextResult,
} from "@datafest/core/contracts";
import type { AdClickIds, AttributionContext, ClientContext } from "@datafest/core/types";
import { observeSectionGoals } from "./sectionGoals";

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type TrackEventData = Record<string, string | number | boolean>;

export type AutoCapturePageviewsOptions = {
  enabled?: boolean;
  trackHashChanges?: boolean;
  captureInitialPageview?: boolean;
  debounceMs?: number;
};

export type DataFestConfig = {
  websiteId?: string;
  domain?: string;
  allowedHostnames?: string[];
  apiUrl?: string;
  autoCapturePageviews?: boolean | AutoCapturePageviewsOptions;
  autoTrack?: boolean;
  captureInitialPageview?: boolean;
  trackHashChanges?: boolean;
  debounceMs?: number;
  flushInterval?: number;
  maxQueueSize?: number;
  cookieless?: boolean;
  consent?: boolean;
  debug?: boolean;
  disableConsole?: boolean;
  disablePayments?: boolean;
  allowLocalhost?: boolean;
  allowFileProtocol?: boolean;
  allowIframe?: boolean;
  storage?: StorageAdapter;
  fetch?: typeof fetch;
  sectionGoals?: {
    accepts?: (name: string) => boolean;
    version?: string;
  };
};

export type DataFestWebConfig = DataFestConfig;

export type CrossDomainParams = {
  _df_vid: string;
  _df_sid: string;
};

export type OutboundIngestEvent = {
  eventId: string;
  kind: "pageview" | "heartbeat" | "exit" | "outbound" | "goal" | "identify" | "checkout";
  occurredAt: string;
  visitorId: string;
  sessionId?: string;
  visitOrdinal?: number;
  hostname: string;
  path: string;
  referrer?: string;
  attribution?: AttributionContext;
  adClickIds?: AdClickIds;
  metadata?: Record<string, string>;
  name?: string;
  clientContext?: ClientContext;
  user_id?: string;
  image?: string;
  email?: string;
  checkoutId?: string;
  session_id?: string;
  order_id?: string;
  checkout_id?: string;
};

export type DataFestClient = {
  track(name: string, metadata?: TrackEventData): void;
  trackPageview(pathOrUrl?: string): void;
  identify(userId: string, traits?: Record<string, unknown>): void;
  trackPayment(input: { email?: string; sessionId?: string; orderId?: string; checkoutId?: string }): void;
  flush(): Promise<void>;
  reset(): void;
  setConsent(granted: boolean): void;
  setOptOut(optedOut: boolean): void;
  isOptedOut(): boolean;
  getTrackingParams(): CrossDomainParams | null;
  buildCrossDomainUrl(targetUrl: string): string;
  destroy(): void;
};

type SessionState = {
  id: string;
  visitorId: string;
  touchedAt: number;
  visitOrdinal?: number;
} & EntryContextResult;

type QueuedItem = {
  event: OutboundIngestEvent;
  attempts: number;
  nextAttempt: number;
};

type PageState = {
  reportedSections: WeakSet<Element>;
  id: string;
  path: string;
  elapsedMs: number;
  visibleSince?: number;
  scroll: number;
  scrollMilestone: number;
  elapsedMilestone: number;
};

const IDLE_MS = 30 * 60_000;
const QUEUE_KEY = "df_analytics_queue";
const VISIT_SEQUENCE_COOKIE = "df_visit_sequence";
const TAB_SESSION_KEY = "df_tab_session";
const CAPTURED_CHECKOUT_KEY = "df_captured_checkouts";
const IGNORE_KEY = "datafest_ignore";
const GOAL_PREFIX = "data-fest-goal-";
const PAYMENT_PARAM_KEYS = ["session_id", "order_id", "checkout_id"] as const;
const LOCALHOST_NAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

export function createLocalStorageAdapter(): StorageAdapter {
  return {
    getItem(key: string): string | null {
      try {
        return typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      try {
        if (typeof window !== "undefined") window.localStorage.setItem(key, value);
      } catch {}
    },
    removeItem(key: string): void {
      try {
        if (typeof window !== "undefined") window.localStorage.removeItem(key);
      } catch {}
    },
  };
}

export function createMemoryStorageAdapter(): StorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

export const localStorageAdapter: StorageAdapter = createLocalStorageAdapter();
export const memoryStorageAdapter: StorageAdapter = createMemoryStorageAdapter();

function createSessionStorageAdapter(): StorageAdapter {
  return {
    getItem(key: string): string | null {
      try {
        return typeof window !== "undefined" ? window.sessionStorage.getItem(key) : null;
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      try {
        if (typeof window !== "undefined") window.sessionStorage.setItem(key, value);
      } catch {}
    },
    removeItem(key: string): void {
      try {
        if (typeof window !== "undefined") window.sessionStorage.removeItem(key);
      } catch {}
    },
  };
}

function generateId(): string | undefined {
  try {
    return crypto.randomUUID();
  } catch {
    return undefined;
  }
}

function isLocalhostHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return LOCALHOST_NAMES.has(lower) || lower.endsWith(".localhost");
}

function isHeadlessBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  if ((navigator as Navigator & { webdriver?: boolean }).webdriver === true) return true;
  const ua = navigator.userAgent ?? "";
  if (/HeadlessChrome|PhantomJS/i.test(ua)) return true;
  if (
    typeof window !== "undefined" &&
    ("_phantom" in window || "callPhantom" in window)
  ) {
    return true;
  }
  return false;
}

function isInsideIframe(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\.+/, "").replace(/:\d+$/, "");
}

function resolveApiUrl(raw?: string): string {
  if (raw) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
      if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
        try {
          return new URL(trimmed, window.location.origin).href;
        } catch {
          return "/api/events";
        }
      }
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
    } catch {
      return "/api/events";
    }
  }
  return "/api/events";
}

function readCookie(name: string): string {
  if (typeof document === "undefined") return "";
  try {
    const entry = document.cookie
      .split(/;\s*/)
      .find((part) => part.startsWith(`${name}=`));
    if (!entry) return "";
    return decodeURIComponent(entry.slice(name.length + 1));
  } catch {
    return "";
  }
}

function cookieDomainAttribute(domainConfig: string | undefined, hostname: string): string {
  if (!domainConfig || !hostname || isLocalhostHost(hostname)) return "";
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":")) return "";
  const normalized = normalizeHostname(domainConfig);
  if (!normalized) return "";
  const host = hostname.toLowerCase();
  if (host === normalized || host.endsWith("." + normalized)) {
    return `; domain=.${normalized}`;
  }
  return "";
}

function writeCookie(
  name: string,
  value: string,
  maxAgeSeconds: number,
  domainAttr = "",
): void {
  if (typeof document === "undefined") return;
  try {
    const secure =
      typeof window !== "undefined" && window.location?.protocol === "https:" ? "; Secure" : "";
    const encoded = encodeURIComponent(value);
    const cookie = `${name}=${encoded}; path=/; max-age=${maxAgeSeconds}; SameSite=Lax${domainAttr}${secure}`;
    if (cookie.length > MAX_SESSION_COOKIE_BYTES) return;
    document.cookie = cookie;
  } catch {}
}

function stripUnsafeHtmlChars(value: string): string {
  return value.replace(/<[^>]*>/g, "").replace(/[<>`"'\\\u0000-\u001f\u007f]/g, "").trim();
}

function sanitizeTrackPath(urlObj: URL, trackHashChanges: boolean): string {
  const base = sanitizePath(urlObj.pathname || "/");
  if (!trackHashChanges || !urlObj.hash || urlObj.hash.length <= 1) {
    return base;
  }
  const rawFrag = urlObj.hash.slice(1).replace(/[\u0000-\u001f\u007f]/g, "");
  if (!rawFrag) return base;
  const cleanFrag = rawFrag
    .split("/")
    .map((segment) => (segment.includes("@") ? "[redacted]" : segment))
    .join("/")
    .slice(0, 511);
  if (!cleanFrag) return base;
  return `${base}#${cleanFrag}`.slice(0, 1024);
}

function safeCurrentHostname(allowFileProtocol: boolean): string {
  if (typeof window === "undefined") return "";
  const host = (window.location?.hostname ?? "").toLowerCase();
  if (host && /^[a-z0-9.-]{1,253}$/.test(host)) return host;
  if (allowFileProtocol && window.location?.protocol === "file:") {
    return "localhost";
  }
  return "";
}

function cleanGoalMetadata(
  input: Record<string, unknown> | undefined,
): Record<string, string> | null {
  if (!input) return {};
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "string") {
      cleaned[k] = stripUnsafeHtmlChars(v).replaceAll("@", "");
    } else if (typeof v === "number" || typeof v === "boolean") {
      cleaned[k] = v;
    } else {
      return null;
    }
  }
  return sanitizeGoalMetadata(cleaned);
}

let activeClient: DataFestClient | null = null;

export function createDataFestClient(config: DataFestConfig = {}): DataFestClient {
  const autoOpts =
    typeof config.autoCapturePageviews === "object"
      ? config.autoCapturePageviews
      : undefined;
  const autoCaptureEnabled =
    config.autoTrack !== undefined
      ? config.autoTrack
      : typeof config.autoCapturePageviews === "boolean"
        ? config.autoCapturePageviews
        : autoOpts?.enabled ?? true;
  const trackHashChanges =
    config.trackHashChanges ?? autoOpts?.trackHashChanges ?? false;
  const captureInitialPageview =
    config.captureInitialPageview ?? autoOpts?.captureInitialPageview ?? true;
  const debounceMs = Math.max(0, config.debounceMs ?? autoOpts?.debounceMs ?? 100);
  const flushIntervalMs = Math.max(250, config.flushInterval ?? 5_000);
  const cookieless = Boolean(config.cookieless);
  const debug = Boolean(config.debug);
  const disableConsole = Boolean(config.disableConsole);
  const disablePayments = Boolean(config.disablePayments);
  const allowLocalhost = Boolean(config.allowLocalhost);
  const allowFileProtocol = Boolean(config.allowFileProtocol);
  const allowIframe = Boolean(config.allowIframe) || debug;
  const apiUrl = resolveApiUrl(config.apiUrl);
  const allowedHostnames = (config.allowedHostnames ?? [])
    .map(normalizeHostname)
    .filter(Boolean);
  const fetcher =
    config.fetch ??
    (typeof fetch !== "undefined" ? fetch.bind(globalThis) : undefined);

  const tabStorage = createSessionStorageAdapter();
  const persistentStorage = config.storage ?? localStorageAdapter;
  const activeStorage = cookieless ? tabStorage : persistentStorage;

  let consent = config.consent ?? true;
  let manualIgnore = false;
  let syncedIgnore: boolean | undefined;
  let visitor = "";
  let session: SessionState | undefined;
  let queue: QueuedItem[] = [];
  let queueLoaded = false;
  let delivering = false;
  let inFlightIds = new Set<string>();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let flushTimer: ReturnType<typeof setInterval> | undefined;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let page: PageState | undefined;
  let lastNavigation = "";
  let stopSections: (() => void) | undefined;
  let suppressNextHistory = false;
  let destroyed = false;
  let cleanupListeners: (() => void) | undefined;
  const capturedCheckouts = new Set<string>();

  const logDebug = (...args: unknown[]) => {
    if (debug && !disableConsole && typeof console !== "undefined") {
      console.debug("[datafest]", ...args);
    }
  };

  const getCookieDomain = (): string => {
    if (typeof window === "undefined") return "";
    return cookieDomainAttribute(config.domain, window.location?.hostname ?? "");
  };

  const isOptedOutInternal = (): boolean => {
    if (manualIgnore) return true;
    try {
      if (typeof window !== "undefined" && window.localStorage?.getItem(IGNORE_KEY) === "true") {
        return true;
      }
    } catch {}
    if (readCookie(IGNORE_COOKIE) === "true") {
      return true;
    }
    return false;
  };

  const syncIgnoreCookie = (excluded: boolean) => {
    if (cookieless || typeof document === "undefined" || syncedIgnore === excluded) return;
    syncedIgnore = excluded;
    if ((readCookie(IGNORE_COOKIE) === "true") === excluded) return;
    writeCookie(IGNORE_COOKIE, excluded ? "true" : "", excluded ? 31_536_000 : 0, "");
  };

  const environmentPermitted = (): boolean => {
    if (destroyed || typeof window === "undefined") return false;
    const protocol = window.location?.protocol ?? "";
    if (protocol === "file:" && !allowFileProtocol) return false;
    if (protocol !== "http:" && protocol !== "https:" && !(allowFileProtocol && protocol === "file:")) {
      return false;
    }
    const host = (window.location?.hostname ?? "").toLowerCase();
    if (host && isLocalhostHost(host) && !allowLocalhost) return false;
    if (!allowIframe && isInsideIframe()) return false;
    if (!debug && isHeadlessBrowser()) return false;
    return true;
  };

  const isEnabled = (): boolean => {
    if (!consent || !environmentPermitted()) return false;
    const excluded = isOptedOutInternal();
    syncIgnoreCookie(excluded);
    return !excluded;
  };

  const stopSectionTracking = () => {
    stopSections?.();
    stopSections = undefined;
  };

  const persistQueue = () => {
    try {
      activeStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    } catch {}
  };

  const loadQueue = () => {
    if (queueLoaded) return;
    queueLoaded = true;
    try {
      const raw = activeStorage.getItem(QUEUE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const currentHost = safeCurrentHostname(allowFileProtocol);
      const vid = ensureVisitorId();
      for (const item of parsed.slice(-100)) {
        if (!item || typeof item !== "object") continue;
        const entry = item as { event?: unknown; attempts?: unknown; nextAttempt?: unknown };
        const ev = entry.event as OutboundIngestEvent | undefined;
        if (
          !ev ||
          typeof ev !== "object" ||
          typeof ev.eventId !== "string" ||
          !UUID_RE.test(ev.eventId) ||
          typeof ev.visitorId !== "string" ||
          !UUID_RE.test(ev.visitorId) ||
          (currentHost && ev.hostname !== currentHost) ||
          (vid && ev.visitorId !== vid) ||
          !Number.isInteger(entry.attempts) ||
          (entry.attempts as number) >= 6 ||
          !Number.isFinite(entry.nextAttempt)
        ) {
          continue;
        }
        queue.push({
          event: ev,
          attempts: entry.attempts as number,
          nextAttempt: entry.nextAttempt as number,
        });
      }
    } catch {}
  };

  const clearQueuedAndTrackingState = () => {
    stopSectionTracking();
    queue = [];
    queueLoaded = false;
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    try {
      activeStorage.removeItem(QUEUE_KEY);
    } catch {}
    try {
      tabStorage.removeItem(QUEUE_KEY);
      tabStorage.removeItem(TAB_SESSION_KEY);
    } catch {}
    page = undefined;
    lastNavigation = "";
  };

  const startVisitSequence = (visitorId: string) => {
    if (cookieless) return;
    const next = generateId();
    if (next) {
      writeCookie(
        VISIT_SEQUENCE_COOKIE,
        [visitorId, "", 0, 0, next].join("|"),
        365 * 86_400,
        getCookieDomain(),
      );
    }
  };

  const ensureVisitorId = (): string => {
    if (!consent || isOptedOutInternal() || !environmentPermitted()) return "";
    if (cookieless) {
      if (!visitor) {
        try {
          const stored = JSON.parse(tabStorage.getItem(TAB_SESSION_KEY) ?? "null") as {
            visitorId?: string;
            id?: string;
          } | null;
          if (stored && UUID_RE.test(stored.visitorId ?? "") && UUID_RE.test(stored.id ?? "")) {
            visitor = stored.visitorId!;
          }
        } catch {}
      }
      if (!visitor) {
        const fresh = generateId();
        if (!fresh) return "";
        visitor = fresh;
      }
      return visitor;
    }

    const dfCookie = readCookie(VISITOR_COOKIE);
    if (UUID_RE.test(dfCookie)) {
      visitor = dfCookie;
    }
    if (!visitor && config.storage) {
      const storedVid = config.storage.getItem(VISITOR_COOKIE);
      if (storedVid && UUID_RE.test(storedVid)) {
        visitor = storedVid;
      }
    }
    if (!visitor) {
      const fresh = generateId();
      if (!fresh) return "";
      visitor = fresh;
      startVisitSequence(visitor);
    }
    if (dfCookie !== visitor) {
      writeCookie(VISITOR_COOKIE, visitor, 365 * 86_400, getCookieDomain());
      if (config.storage) {
        config.storage.setItem(VISITOR_COOKIE, visitor);
      }
    }
    return visitor;
  };

  const newSessionIdentity = (
    visitorId: string,
    now: number,
  ): { id: string; visitOrdinal?: number } | undefined => {
    if (!cookieless && readCookie(VISITOR_COOKIE) === visitorId) {
      const seqParts = readCookie(VISIT_SEQUENCE_COOKIE).split("|");
      if (seqParts.length >= 5) {
        const [owner, currentId, rawOrdinal, rawTime, nextId] = seqParts;
        const ordinal = Number(rawOrdinal);
        const startedAt = Number(rawTime);
        if (
          owner === visitorId &&
          UUID_RE.test(nextId) &&
          Number.isSafeInteger(ordinal) &&
          ordinal >= 0 &&
          ordinal < Number.MAX_SAFE_INTEGER
        ) {
          if (ordinal > 0 && UUID_RE.test(currentId) && startedAt <= now && now - startedAt < IDLE_MS) {
            return { id: currentId, visitOrdinal: ordinal };
          }
          const nextOrdinal = ordinal + 1;
          const followingId = generateId();
          if (!followingId) return undefined;
          writeCookie(
            VISIT_SEQUENCE_COOKIE,
            [visitorId, nextId, nextOrdinal, now, followingId].join("|"),
            365 * 86_400,
            getCookieDomain(),
          );
          const confirmed = readCookie(VISIT_SEQUENCE_COOKIE).split("|");
          if (
            confirmed[0] === visitorId &&
            confirmed[1] === nextId &&
            confirmed[2] === String(nextOrdinal)
          ) {
            return { id: nextId, visitOrdinal: nextOrdinal };
          }
        }
      }
    }
    const id = generateId();
    return id ? { id } : undefined;
  };

  const readStoredSession = (visitorId: string, now: number): SessionState | undefined => {
    try {
      const raw = cookieless
        ? tabStorage.getItem(TAB_SESSION_KEY)
        : readCookie(SESSION_COOKIE) || (config.storage ? config.storage.getItem(SESSION_COOKIE) : "");
      if (!raw) return undefined;
      const stored = JSON.parse(raw) as SessionState;
      if (
        !stored ||
        typeof stored !== "object" ||
        !UUID_RE.test(stored.id) ||
        stored.visitorId !== visitorId ||
        !Number.isFinite(stored.touchedAt) ||
        stored.touchedAt > now ||
        now - stored.touchedAt >= IDLE_MS ||
        !["complete", "limited"].includes(stored.entryContext) ||
        !parseAttribution(stored.attribution)
      ) {
        return undefined;
      }
      if (
        stored.visitOrdinal !== undefined &&
        (!Number.isSafeInteger(stored.visitOrdinal) || stored.visitOrdinal < 1)
      ) {
        return undefined;
      }
      if (
        stored.referrer !== undefined &&
        (sanitizeReferrer(stored.referrer) !== stored.referrer ||
          encodedLength(stored.referrer) > MAX_REFERRER_ENCODED_BYTES)
      ) {
        return undefined;
      }
      return stored;
    } catch {
      return undefined;
    }
  };

  const persistSession = (sess: SessionState) => {
    const serialized = JSON.stringify(sess);
    if (cookieless) {
      try {
        tabStorage.setItem(TAB_SESSION_KEY, serialized);
      } catch {}
    } else {
      writeCookie(SESSION_COOKIE, serialized, 1800, getCookieDomain());
      if (config.storage) {
        config.storage.setItem(SESSION_COOKIE, serialized);
      }
    }
  };

  const ensureSession = (activity = true): { visitorId: string; sessionId: string } => {
    const visitorId = ensureVisitorId();
    if (!visitorId) return { visitorId: "", sessionId: "" };
    const now = Date.now();
    const fromStorage = readStoredSession(visitorId, now);
    if (fromStorage) session = fromStorage;
    if (!session || session.visitorId !== visitorId || now - session.touchedAt >= IDLE_MS) {
      const identity = newSessionIdentity(visitorId, now);
      if (!identity) return { visitorId: "", sessionId: "" };
      const href = typeof window !== "undefined" ? window.location?.href ?? "" : "";
      const ref = typeof document !== "undefined" ? document.referrer ?? "" : "";
      session = {
        ...identity,
        visitorId,
        touchedAt: now,
        ...captureEntryContext(href, ref),
      };
    }
    if (activity) session.touchedAt = now;
    persistSession(session);
    return { visitorId, sessionId: session.id };
  };

  const absorbCrossDomainParams = () => {
    if (typeof window === "undefined" || !window.location?.href) return;
    let url: URL;
    try {
      url = new URL(window.location.href);
    } catch {
      return;
    }
    const vid = url.searchParams.get("_df_vid");
    const sid = url.searchParams.get("_df_sid");
    if (vid === null && sid === null) return;

    if (!cookieless && consent && !isOptedOutInternal() && environmentPermitted()) {
      if (vid && UUID_RE.test(vid)) {
        visitor = vid;
        writeCookie(VISITOR_COOKIE, vid, 365 * 86_400, getCookieDomain());
        if (config.storage) {
          config.storage.setItem(VISITOR_COOKIE, vid);
        }
        const now = Date.now();
        if (sid && UUID_RE.test(sid)) {
          const ref = typeof document !== "undefined" ? document.referrer ?? "" : "";
          const restored: SessionState = {
            id: sid,
            visitorId: vid,
            touchedAt: now,
            ...captureEntryContext(url.href, ref),
          };
          session = restored;
          persistSession(restored);
        }
        if (!readCookie(VISIT_SEQUENCE_COOKIE)) {
          startVisitSequence(vid);
        }
      }
    }

    url.searchParams.delete("_df_vid");
    url.searchParams.delete("_df_sid");
    const cleaned = url.pathname + url.search + url.hash;
    try {
      if (window.history?.replaceState) {
        suppressNextHistory = true;
        window.history.replaceState(window.history.state, "", cleaned);
        suppressNextHistory = false;
      }
    } catch {
      suppressNextHistory = false;
    }
  };

  const isAllowedTargetHost = (hostname: string): boolean => {
    const normalized = hostname.toLowerCase();
    const current =
      typeof window !== "undefined" ? (window.location?.hostname ?? "").toLowerCase() : "";
    if (!normalized || normalized === current) return false;
    return allowedHostnames.some(
      (allowed) => normalized === allowed || normalized.endsWith("." + allowed),
    );
  };

  const deliver = async (): Promise<void> => {
    if (
      delivering ||
      !fetcher ||
      !isEnabled() ||
      (typeof navigator !== "undefined" && navigator.onLine === false)
    ) {
      return;
    }
    loadQueue();
    if (!queue.length) return;
    delivering = true;
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    try {
      while (isEnabled()) {
        const now = Date.now();
        const ready = queue.filter((entry) => entry.nextAttempt <= now);
        if (!ready.length) break;

        const batch: QueuedItem[] = [];
        for (const item of ready) {
          if (batch.length >= 20) break;
          const candidateEvents = [...batch.map((b) => b.event), item.event];
          const envelope = buildEnvelope(candidateEvents);
          if (byteLength(envelope) > MAX_EVENT_BYTES) {
            if (batch.length === 0) {
              queue = queue.filter((q) => q !== item);
              persistQueue();
              continue;
            }
            break;
          }
          batch.push(item);
        }

        if (!batch.length) continue;

        const body = buildEnvelope(batch.map((b) => b.event));
        inFlightIds = new Set(batch.map((b) => b.event.eventId));
        let retry = false;
        let permanentFail = false;

        try {
          const signal =
            typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
              ? AbortSignal.timeout(5000)
              : undefined;
          const response = await fetcher(apiUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: true,
            ...(signal ? { signal } : {}),
          });
          if (response.status === 429 || response.status >= 500) {
            retry = true;
          } else if (!response.ok) {
            permanentFail = true;
          }
        } catch {
          retry = true;
        }

        inFlightIds = new Set();
        const batchSet = new Set(batch);
        if (!retry || permanentFail) {
          queue = queue.filter((entry) => !batchSet.has(entry));
        } else {
          const failNow = Date.now();
          const dropSet = new Set<QueuedItem>();
          for (const item of batch) {
            item.attempts += 1;
            if (item.attempts >= 6) {
              dropSet.add(item);
            } else {
              item.nextAttempt = failNow + Math.min(60_000, 1000 * 2 ** item.attempts);
            }
          }
          if (dropSet.size > 0) {
            queue = queue.filter((entry) => !dropSet.has(entry));
          }
        }
        persistQueue();
        if (retry) break;
      }
    } finally {
      delivering = false;
      inFlightIds = new Set();
      if (queue.length && isEnabled()) {
        const soonest = Math.min(...queue.map((entry) => entry.nextAttempt));
        const waitMs = Math.max(250, soonest - Date.now());
        retryTimer = setTimeout(() => {
          void deliver();
        }, waitMs);
      }
    }
  };

  const buildEnvelope = (events: OutboundIngestEvent[]): string => {
    const payload: Record<string, unknown> = { events };
    if (config.websiteId) payload.websiteId = config.websiteId;
    if (config.domain) payload.domain = config.domain;
    if (cookieless) payload.cookieless = true;
    return JSON.stringify(payload);
  };

  const pushToQueue = (event: OutboundIngestEvent, priorityGoal = false) => {
    if (byteLength(buildEnvelope([event])) > MAX_EVENT_BYTES) {
      logDebug("dropped oversized event", event.kind);
      return;
    }
    loadQueue();
    if (queue.length >= 100) {
      if (!priorityGoal) return;
      const idx = queue.findIndex((entry) => !inFlightIds.has(entry.event.eventId));
      if (idx < 0) return;
      queue.splice(idx, 1);
    }
    queue.push({ event, attempts: 0, nextAttempt: 0 });
    persistQueue();
    void deliver();
  };

  const enqueueStandard = (
    kind: Extract<OutboundIngestEvent["kind"], "pageview" | "heartbeat" | "exit" | "outbound" | "goal">,
    name?: string,
    rawMetadata?: Record<string, string>,
    overridePath?: string,
  ) => {
    if (!isEnabled()) return;
    const hostname = safeCurrentHostname(allowFileProtocol);
    if (!hostname) return;
    if (
      (kind === "heartbeat" || kind === "exit") &&
      session &&
      Date.now() - session.touchedAt >= IDLE_MS
    ) {
      return;
    }
    const ctx = ensureSession(kind !== "heartbeat" && kind !== "exit");
    if (!ctx.sessionId || !session) return;
    const eventId = generateId();
    if (!eventId) return;

    const cleanMeta = rawMetadata
      ? kind === "goal"
        ? sanitizeGoalMetadata(rawMetadata)
        : sanitizeMetadata(rawMetadata, 20)
      : {};
    if (!cleanMeta) return;

    const maxMeta = kind === "goal" ? MAX_GOAL_METADATA_KEYS : 20;
    if (cookieless) {
      if (Object.keys(cleanMeta).length < maxMeta) {
        cleanMeta.privacy_mode = "session";
      } else {
        const keys = Object.keys(cleanMeta);
        delete cleanMeta[keys[keys.length - 1]];
        cleanMeta.privacy_mode = "session";
      }
    }
    if (Object.keys(cleanMeta).length < maxMeta) {
      cleanMeta.entry_context = session.entryContext;
    }

    const href = typeof window !== "undefined" ? window.location?.href ?? "" : "";
    const adClicks = href ? extractAdClickIdsFromUrl(href) : {};
    const viewport =
      kind === "pageview" && typeof window !== "undefined"
        ? parseViewport({ width: window.innerWidth, height: window.innerHeight })
        : null;

    let pathValue = overridePath;
    if (!pathValue) {
      try {
        pathValue = sanitizeTrackPath(new URL(href), trackHashChanges);
      } catch {
        pathValue = "/";
      }
    }

    const event: OutboundIngestEvent = {
      eventId,
      kind,
      occurredAt: new Date().toISOString(),
      visitorId: ctx.visitorId,
      sessionId: ctx.sessionId,
      ...(!cookieless && session.visitOrdinal ? { visitOrdinal: session.visitOrdinal } : {}),
      hostname,
      path: pathValue,
      ...(session.referrer ? { referrer: session.referrer } : {}),
      ...(Object.keys(session.attribution).length > 0
        ? { attribution: session.attribution }
        : {}),
      ...(Object.keys(adClicks).length > 0 ? { adClickIds: adClicks } : {}),
      ...(Object.keys(cleanMeta).length > 0 ? { metadata: cleanMeta } : {}),
      ...(name ? { name } : {}),
      ...(viewport ? { clientContext: { version: 1, viewport } } : {}),
    };

    pushToQueue(event, kind === "goal");
  };

  const sampleScroll = (): boolean => {
    if (!page || !isEnabled() || typeof document === "undefined" || document.visibilityState !== "visible") {
      return false;
    }
    const height = Math.max(
      document.documentElement?.scrollHeight ?? 0,
      document.body?.scrollHeight ?? 0,
    );
    const viewport = typeof window !== "undefined" ? window.innerHeight : 0;
    if (!Number.isFinite(height) || height <= 0 || !Number.isFinite(viewport) || viewport <= 0) {
      return false;
    }
    const scrollY = typeof window !== "undefined" ? window.scrollY || 0 : 0;
    const depth = Math.max(0, Math.min(100, Math.floor(((scrollY + viewport) / height) * 100)));
    page.scroll = Math.max(page.scroll, depth);
    const milestone = Math.floor(page.scroll / 25) * 25;
    if (milestone <= page.scrollMilestone) return false;
    page.scrollMilestone = milestone;
    return true;
  };

  const emitPageLifecycleEvent = (kind: "heartbeat" | "exit", sample = true) => {
    if (!page || !isEnabled()) return;
    if (sample) sampleScroll();
    const now = Date.now();
    if (page.visibleSince !== undefined) {
      page.elapsedMs += Math.max(0, now - page.visibleSince);
    }
    page.visibleSince =
      typeof document !== "undefined" &&
      document.visibilityState === "visible" &&
      kind !== "exit"
        ? now
        : undefined;
    const seconds = Math.min(86_400, Math.floor(page.elapsedMs / 1000));
    page.elapsedMilestone =
      ELAPSED_MILESTONES.filter((milestone) => milestone <= seconds).at(-1) ?? 0;
    enqueueStandard(
      kind,
      undefined,
      {
        page_view_id: page.id,
        scroll_depth: String(page.scroll),
        elapsed_seconds: String(seconds),
        elapsed_milestone: String(page.elapsedMilestone),
      },
      page.path,
    );
  };

  const refreshSectionTracking = () => {
    stopSectionTracking();
    if (
      !autoCaptureEnabled ||
      !page ||
      !isEnabled() ||
      typeof document === "undefined" ||
      document.visibilityState !== "visible"
    ) {
      return;
    }
    const accepts = config.sectionGoals?.accepts ?? (() => true);
    const version = config.sectionGoals?.version;
    const navKey = lastNavigation;
    stopSections = observeSectionGoals(page.reportedSections, accepts, (goalName, metadata) => {
      const currentKey = currentNavKey();
      if (currentKey === navKey) {
        const merged = version && Object.keys(metadata).length < 9
          ? { ...metadata, analytics_version: version }
          : metadata;
        enqueueStandard("goal", goalName, merged);
      }
    });
  };

  const currentNavKey = (): string => {
    if (typeof window === "undefined" || !window.location?.href) return "";
    try {
      const u = new URL(window.location.href);
      return trackHashChanges ? u.origin + u.pathname + u.search + u.hash : u.origin + u.pathname + u.search;
    } catch {
      return window.location.href;
    }
  };

  const captureUrlPaymentParams = (rawUrl: string) => {
    if (disablePayments || !isEnabled()) return;
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return;
    }
    const found: Record<string, string> = {};
    let primaryCheckoutId = "";
    for (const key of PAYMENT_PARAM_KEYS) {
      const val = url.searchParams.get(key)?.trim();
      if (val && val.length <= 255 && !/[\u0000-\u001f\u007f\s]/.test(val)) {
        found[key] = val;
        if (!primaryCheckoutId) primaryCheckoutId = val;
      }
    }
    if (!primaryCheckoutId) return;
    const dedupKey = Object.entries(found)
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
    if (capturedCheckouts.has(dedupKey)) return;
    try {
      const storedRaw = tabStorage.getItem(CAPTURED_CHECKOUT_KEY);
      const storedList: string[] = storedRaw ? JSON.parse(storedRaw) : [];
      if (Array.isArray(storedList) && storedList.includes(dedupKey)) {
        capturedCheckouts.add(dedupKey);
        return;
      }
      capturedCheckouts.add(dedupKey);
      tabStorage.setItem(
        CAPTURED_CHECKOUT_KEY,
        JSON.stringify([...storedList.slice(-19), dedupKey]),
      );
    } catch {
      capturedCheckouts.add(dedupKey);
    }

    const hostname = safeCurrentHostname(allowFileProtocol);
    const ctx = ensureSession(true);
    const eventId = generateId();
    if (!hostname || !ctx.sessionId || !eventId || !session) return;

    const event: OutboundIngestEvent = {
      eventId,
      kind: "checkout",
      occurredAt: new Date().toISOString(),
      visitorId: ctx.visitorId,
      sessionId: ctx.sessionId,
      hostname,
      path: sanitizeTrackPath(url, trackHashChanges),
      checkoutId: primaryCheckoutId,
      ...found,
      ...(session.referrer ? { referrer: session.referrer } : {}),
      ...(Object.keys(session.attribution).length > 0
        ? { attribution: session.attribution }
        : {}),
    };
    pushToQueue(event, true);
  };

  const trackNavigationInternal = (rawUrl: string, force = false) => {
    if (!isEnabled()) {
      stopSectionTracking();
      lastNavigation = "";
      page = undefined;
      return;
    }
    let urlObj: URL;
    try {
      const base =
        typeof window !== "undefined" && window.location?.href ? window.location.href : "https://localhost";
      urlObj = new URL(rawUrl, base);
    } catch {
      return;
    }
    const navKey = trackHashChanges
      ? urlObj.origin + urlObj.pathname + urlObj.search + urlObj.hash
      : urlObj.origin + urlObj.pathname + urlObj.search;
    if (!force && navKey === lastNavigation) return;
    const id = generateId();
    if (!id) return;
    if (page) emitPageLifecycleEvent("exit", false);
    lastNavigation = navKey;
    const trackedPath = sanitizeTrackPath(urlObj, trackHashChanges);
    page = {
      reportedSections: new WeakSet(),
      id,
      path: trackedPath,
      elapsedMs: 0,
      ...(typeof document !== "undefined" && document.visibilityState === "visible"
        ? { visibleSince: Date.now() }
        : {}),
      scroll: 0,
      scrollMilestone: 0,
      elapsedMilestone: 0,
    };
    enqueueStandard("pageview", undefined, { page_view_id: page.id }, page.path);
    sampleScroll();
    refreshSectionTracking();
    captureUrlPaymentParams(urlObj.href);
  };

  const scheduleRouteCheck = () => {
    if (suppressNextHistory || typeof window === "undefined") return;
    const targetHref = window.location?.href ?? "";
    if (!targetHref) return;
    if (debounceMs === 0) {
      trackNavigationInternal(targetHref);
      return;
    }
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      if (typeof window !== "undefined" && window.location?.href) {
        trackNavigationInternal(window.location.href);
      }
    }, debounceMs);
  };

  const setupLifecycleListeners = () => {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const origPushState = window.history?.pushState;
    const origReplaceState = window.history?.replaceState;

    if (autoCaptureEnabled) {
      if (window.history && typeof origPushState === "function") {
        window.history.pushState = function (
          data: unknown,
          unused: string,
          url?: string | URL | null,
        ) {
          origPushState.call(this, data, unused, url);
          scheduleRouteCheck();
        };
      }
      if (window.history && typeof origReplaceState === "function") {
        window.history.replaceState = function (
          data: unknown,
          unused: string,
          url?: string | URL | null,
        ) {
          origReplaceState.call(this, data, unused, url);
          scheduleRouteCheck();
        };
      }
    }

    const onPopState = () => scheduleRouteCheck();
    const onHashChange = () => {
      if (trackHashChanges) scheduleRouteCheck();
    };
    const onHeartbeat = () => {
      if (document.visibilityState === "visible") emitPageLifecycleEvent("heartbeat");
    };
    const onVisibility = () => {
      refreshSectionTracking();
      if (page && document.visibilityState === "visible") {
        page.visibleSince = Date.now();
      }
      emitPageLifecycleEvent(document.visibilityState === "hidden" ? "exit" : "heartbeat");
    };
    const onExit = () => {
      stopSectionTracking();
      emitPageLifecycleEvent("exit");
    };
    const onScroll = () => {
      if (sampleScroll()) emitPageLifecycleEvent("heartbeat");
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === IGNORE_KEY) {
        syncIgnoreCookie(isOptedOutInternal());
        if (event.newValue === "true") clearQueuedAndTrackingState();
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && window.location?.href) {
        lastNavigation = "";
        trackNavigationInternal(window.location.href, true);
      }
    };
    const onOnline = () => {
      void deliver();
    };
    const onInteraction = () => {
      if (isEnabled()) ensureSession(true);
    };

    const decorateCrossDomainLink = (link: HTMLAnchorElement) => {
      if (cookieless || !allowedHostnames.length || !isEnabled()) return;
      const rawHref = link.getAttribute?.("href") ?? link.href;
      if (!rawHref) return;
      try {
        const parsed = new URL(rawHref, window.location?.href);
        if (!["http:", "https:"].includes(parsed.protocol)) return;
        if (!isAllowedTargetHost(parsed.hostname)) return;
        const decorated = client.buildCrossDomainUrl(parsed.href);
        if (decorated !== parsed.href) {
          link.href = decorated;
        }
      } catch {}
    };

    const onFocusIn = (event: Event) => {
      const link = (event.target as Element | null)?.closest?.("a[href]") as
        | HTMLAnchorElement
        | null;
      if (link) decorateCrossDomainLink(link);
    };

    const onClick = (event: Event) => {
      const target = event.target as Element | null;
      if (!target) return;

      const link = target.closest?.("a[href]") as HTMLAnchorElement | null;
      if (link) {
        decorateCrossDomainLink(link);
        try {
          const url = new URL(link.href, window.location?.href);
          const outbound = outboundTarget(url.href);
          if (url.origin !== window.location?.origin && outbound) {
            enqueueStandard("outbound", undefined, {
              destination: outbound.destination,
              protocol: outbound.protocol,
            });
          }
        } catch {}
      }

      if (autoCaptureEnabled) {
        const goalEl = target.closest?.("[data-fest-goal]");
        if (goalEl) {
          const rawName = goalEl.getAttribute("data-fest-goal");
          const normalized = rawName ? normalizeGoalName(rawName) : null;
          if (normalized) {
            const props: Record<string, unknown> = Object.create(null);
            for (const attr of Array.from(goalEl.attributes)) {
              if (!attr.name.startsWith(GOAL_PREFIX)) continue;
              const key = attr.name.slice(GOAL_PREFIX.length).replaceAll("-", "_").toLowerCase();
              props[key] = attr.value;
            }
            const cleanProps = cleanGoalMetadata(props);
            if (cleanProps) {
              enqueueStandard("goal", normalized, cleanProps);
            }
          }
        }
      }
    };

    heartbeatTimer = setInterval(onHeartbeat, 15_000);
    flushTimer = setInterval(() => {
      void deliver();
    }, flushIntervalMs);

    document.addEventListener("pointerdown", onInteraction, { passive: true });
    document.addEventListener("keydown", onInteraction);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("click", onClick);
    if (autoCaptureEnabled) {
      window.addEventListener("popstate", onPopState);
      if (trackHashChanges) window.addEventListener("hashchange", onHashChange);
    }
    window.addEventListener("pagehide", onExit);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    window.addEventListener("storage", onStorage);

    cleanupListeners = () => {
      if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
      if (flushTimer !== undefined) clearInterval(flushTimer);
      if (autoCaptureEnabled) {
        if (window.history && origPushState) window.history.pushState = origPushState;
        if (window.history && origReplaceState) window.history.replaceState = origReplaceState;
        window.removeEventListener("popstate", onPopState);
        if (trackHashChanges) window.removeEventListener("hashchange", onHashChange);
      }
      document.removeEventListener("pointerdown", onInteraction);
      document.removeEventListener("keydown", onInteraction);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("click", onClick);
      window.removeEventListener("pagehide", onExit);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("storage", onStorage);
    };
  };

  const client: DataFestClient = {
    track(name: string, metadata?: TrackEventData): void {
      const normalized = normalizeGoalName(name);
      if (!normalized) {
        logDebug("invalid goal name", name);
        return;
      }
      const clean = cleanGoalMetadata(metadata);
      if (!clean) {
        logDebug("invalid goal metadata", name);
        return;
      }
      enqueueStandard("goal", normalized, clean);
    },

    trackPageview(pathOrUrl?: string): void {
      if (typeof window === "undefined") return;
      if (!pathOrUrl) {
        trackNavigationInternal(window.location?.href ?? "/", true);
        return;
      }
      try {
        const resolved = new URL(pathOrUrl, window.location?.href ?? "https://localhost");
        trackNavigationInternal(resolved.href, true);
      } catch {
        const clean = sanitizePath(pathOrUrl);
        trackNavigationInternal(
          `${window.location?.origin ?? "https://localhost"}${clean}`,
          true,
        );
      }
    },

    identify(userId: string, traits?: Record<string, unknown>): void {
      if (!isEnabled()) return;
      const hostname = safeCurrentHostname(allowFileProtocol);
      if (!hostname) return;
      const ctx = ensureSession(true);
      if (!ctx.visitorId || !ctx.sessionId) return;
      const payload = sanitizeIdentifyPayload({
        ...(traits ?? {}),
        user_id: userId,
        datafest_visitor_id: ctx.visitorId,
      });
      if (!payload) {
        logDebug("invalid identify payload");
        return;
      }
      const eventId = generateId();
      if (!eventId) return;
      const pathValue =
        page?.path ??
        (typeof window !== "undefined" && window.location?.href
          ? sanitizeTrackPath(new URL(window.location.href), trackHashChanges)
          : "/");

      const event: OutboundIngestEvent = {
        eventId,
        kind: "identify",
        occurredAt: new Date().toISOString(),
        visitorId: payload.visitorId,
        sessionId: ctx.sessionId,
        hostname,
        path: pathValue,
        user_id: payload.userId,
        ...(payload.name ? { name: payload.name } : {}),
        ...(payload.image ? { image: payload.image } : {}),
        ...(Object.keys(payload.traits).length > 0 ? { metadata: payload.traits } : {}),
      };
      pushToQueue(event, true);
    },

    trackPayment(input: {
      email?: string;
      sessionId?: string;
      orderId?: string;
      checkoutId?: string;
    }): void {
      if (!isEnabled()) return;
      const hostname = safeCurrentHostname(allowFileProtocol);
      if (!hostname) return;
      const ctx = ensureSession(true);
      const eventId = generateId();
      if (!ctx.visitorId || !ctx.sessionId || !eventId || !session) return;

      const email =
        typeof input.email === "string" &&
        input.email.trim().length <= 255 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())
          ? input.email.trim().toLowerCase()
          : undefined;
      const sessionRef = input.sessionId?.trim() || undefined;
      const orderRef = input.orderId?.trim() || undefined;
      const checkoutRef =
        input.checkoutId?.trim() || sessionRef || orderRef || undefined;
      if (!email && !checkoutRef) return;

      const pathValue =
        page?.path ??
        (typeof window !== "undefined" && window.location?.href
          ? sanitizeTrackPath(new URL(window.location.href), trackHashChanges)
          : "/");

      const event: OutboundIngestEvent = {
        eventId,
        kind: "checkout",
        occurredAt: new Date().toISOString(),
        visitorId: ctx.visitorId,
        sessionId: ctx.sessionId,
        hostname,
        path: pathValue,
        ...(email ? { email } : {}),
        ...(checkoutRef ? { checkoutId: checkoutRef } : {}),
        ...(sessionRef ? { session_id: sessionRef } : {}),
        ...(orderRef ? { order_id: orderRef } : {}),
        ...(input.checkoutId?.trim() ? { checkout_id: input.checkoutId.trim() } : {}),
        ...(session.referrer ? { referrer: session.referrer } : {}),
        ...(Object.keys(session.attribution).length > 0
          ? { attribution: session.attribution }
          : {}),
      };
      pushToQueue(event, true);
    },

    async flush(): Promise<void> {
      await deliver();
    },

    reset(): void {
      clearQueuedAndTrackingState();
      visitor = "";
      session = undefined;
      const domainAttr = getCookieDomain();
      writeCookie(VISITOR_COOKIE, "", 0, domainAttr);
      writeCookie(SESSION_COOKIE, "", 0, domainAttr);
      writeCookie(VISIT_SEQUENCE_COOKIE, "", 0, domainAttr);
      try {
        config.storage?.removeItem(VISITOR_COOKIE);
        config.storage?.removeItem(SESSION_COOKIE);
      } catch {}
    },

    setConsent(granted: boolean): void {
      consent = granted;
      if (!granted) {
        clearQueuedAndTrackingState();
        visitor = "";
        session = undefined;
        const domainAttr = getCookieDomain();
        writeCookie(VISITOR_COOKIE, "", 0, domainAttr);
        writeCookie(SESSION_COOKIE, "", 0, domainAttr);
        writeCookie(VISIT_SEQUENCE_COOKIE, "", 0, domainAttr);
      } else if (typeof window !== "undefined" && window.location?.href) {
        trackNavigationInternal(window.location.href, true);
      }
    },

    setOptOut(optedOut: boolean): void {
      manualIgnore = optedOut;
      syncIgnoreCookie(optedOut);
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          if (optedOut) window.localStorage.setItem(IGNORE_KEY, "true");
          else window.localStorage.removeItem(IGNORE_KEY);
        }
      } catch {}
      if (optedOut) {
        clearQueuedAndTrackingState();
        visitor = "";
        session = undefined;
      } else if (typeof window !== "undefined" && window.location?.href && autoCaptureEnabled) {
        trackNavigationInternal(window.location.href, true);
      }
    },

    isOptedOut(): boolean {
      return isOptedOutInternal();
    },

    getTrackingParams(): CrossDomainParams | null {
      if (cookieless || !isEnabled()) return null;
      const ctx = ensureSession(false);
      if (!ctx.visitorId || !ctx.sessionId) return null;
      return { _df_vid: ctx.visitorId, _df_sid: ctx.sessionId };
    },

    buildCrossDomainUrl(targetUrl: string): string {
      const params = client.getTrackingParams();
      if (!params) return targetUrl;
      try {
        const base =
          typeof window !== "undefined" && window.location?.href ? window.location.href : undefined;
        const url = new URL(targetUrl, base);
        if (!["http:", "https:"].includes(url.protocol)) return targetUrl;
        if (allowedHostnames.length > 0 && !isAllowedTargetHost(url.hostname)) {
          return targetUrl;
        }
        url.searchParams.set("_df_vid", params._df_vid);
        url.searchParams.set("_df_sid", params._df_sid);
        return url.toString();
      } catch {
        return targetUrl;
      }
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      stopSectionTracking();
      cleanupListeners?.();
      cleanupListeners = undefined;
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      if (activeClient === client) {
        activeClient = null;
      }
    },
  };

  absorbCrossDomainParams();
  if (isEnabled()) {
    ensureVisitorId();
    loadQueue();
    void deliver();
  }
  setupLifecycleListeners();
  if (autoCaptureEnabled && captureInitialPageview && typeof window !== "undefined" && window.location?.href) {
    trackNavigationInternal(window.location.href);
  } else if (typeof window !== "undefined" && window.location?.href) {
    captureUrlPaymentParams(window.location.href);
  }

  return client;
}

export function initDataFest(config: DataFestConfig = {}): DataFestClient {
  if (activeClient) {
    activeClient.destroy();
  }
  activeClient = createDataFestClient(config);
  return activeClient;
}

export function getDataFestClient(): DataFestClient | null {
  return activeClient;
}

export function track(name: string, metadata?: TrackEventData): void {
  activeClient?.track(name, metadata);
}

export function trackPageview(pathOrUrl?: string): void {
  activeClient?.trackPageview(pathOrUrl);
}

export function identify(userId: string, traits?: Record<string, unknown>): void {
  activeClient?.identify(userId, traits);
}

export async function flush(): Promise<void> {
  await activeClient?.flush();
}

export function reset(): void {
  activeClient?.reset();
}

export function setConsent(granted: boolean): void {
  activeClient?.setConsent(granted);
}

export function setOptOut(optedOut: boolean): void {
  activeClient?.setOptOut(optedOut);
}

export function isOptedOut(): boolean {
  return activeClient?.isOptedOut() ?? false;
}

export function getTrackingParams(): CrossDomainParams | null {
  return activeClient?.getTrackingParams() ?? null;
}

export function buildCrossDomainUrl(targetUrl: string): string {
  return activeClient?.buildCrossDomainUrl(targetUrl) ?? targetUrl;
}
