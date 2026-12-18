import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  MAX_EVENT_BYTES,
  UUID_RE,
  byteLength,
  normalizeGoalName,
  sanitizeGoalMetadata,
  sanitizeIdentifyPayload,
  sanitizePath,
} from "@datafest/core/contracts";
import type { FetchLike } from "@datafest/core/crawler";

export interface ReactNativeStorageAdapter {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

export interface ReactNativeNetInfoState {
  isConnected: boolean | null;
  isInternetReachable?: boolean | null;
}

export interface ReactNativeNetInfoAdapter {
  fetch?(): Promise<ReactNativeNetInfoState>;
  addEventListener?(listener: (state: ReactNativeNetInfoState) => void): () => void;
}

export type ReactNativeDeviceInfo = {
  osName?: string;
  osVersion?: string;
  brand?: string;
  modelName?: string;
  appVersion?: string;
};

export type ReactNativeConfig = {
  websiteId?: string;
  domain?: string;
  apiUrl?: string;
  platform?: "ios" | "android";
  debug?: boolean;
  flushInterval?: number;
  storage?: ReactNativeStorageAdapter;
  netInfo?: ReactNativeNetInfoAdapter;
  deviceInfo?: ReactNativeDeviceInfo;
  fetch?: FetchLike;
};

type ReactNativeEventPayload = {
  eventId: string;
  kind: "pageview" | "goal" | "identify";
  occurredAt: string;
  visitorId: string;
  sessionId?: string;
  hostname: string;
  path: string;
  name?: string;
  user_id?: string;
  image?: string;
  metadata?: Record<string, string>;
  richContext?: {
    version: 1;
    osVersion?: string;
    deviceVendor?: string;
    deviceModel?: string;
  };
};

type QueuedRnItem = {
  event: ReactNativeEventPayload;
  attempts: number;
  nextAttempt: number;
};

type RnSessionState = {
  id: string;
  touchedAt: number;
};

export type ReactNativeDataFestClient = {
  track(name: string, metadata?: Record<string, string | number | boolean>): Promise<void>;
  trackScreen(
    screenName: string,
    metadata?: Record<string, string | number | boolean>,
  ): Promise<void>;
  identify(userId: string, traits?: Record<string, unknown>): Promise<void>;
  flush(): Promise<void>;
  reset(): Promise<void>;
  getVisitorId(): Promise<string>;
  getPlatform(): "ios" | "android";
  destroy(): void;
};

const IDLE_MS = 30 * 60_000;
const RN_VISITOR_KEY = "df_rn_visitor_id";
const RN_SESSION_KEY = "df_rn_session";
const RN_QUEUE_KEY = "df_rn_queue";

function readEnvSafe(name: string): string | undefined {
  try {
    return typeof process !== "undefined" && process.env ? process.env[name] : undefined;
  } catch {
    return undefined;
  }
}

export function createMemoryReactNativeStorage(): ReactNativeStorageAdapter {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

export function createAsyncStorageAdapter(
  asyncStorage: ReactNativeStorageAdapter,
): ReactNativeStorageAdapter {
  return {
    getItem: (key) => asyncStorage.getItem(key),
    setItem: (key, value) => asyncStorage.setItem(key, value),
    removeItem: (key) => asyncStorage.removeItem(key),
  };
}

export function createNetInfoAdapter(
  netInfo: ReactNativeNetInfoAdapter,
): ReactNativeNetInfoAdapter {
  return {
    fetch: netInfo.fetch ? () => netInfo.fetch!() : undefined,
    addEventListener: netInfo.addEventListener
      ? (listener) => netInfo.addEventListener!(listener)
      : undefined,
  };
}

function detectPlatform(config?: ReactNativeConfig): "ios" | "android" {
  if (config?.platform === "ios" || config?.platform === "android") {
    return config.platform;
  }
  const osName = config?.deviceInfo?.osName?.toLowerCase() ?? "";
  if (osName.includes("android")) return "android";
  if (osName.includes("ios") || osName.includes("iphone") || osName.includes("ipad")) return "ios";
  if (typeof navigator !== "undefined" && /android/i.test(navigator.userAgent ?? "")) {
    return "android";
  }
  return "ios";
}

export function buildMobileScreenPath(
  platform: "ios" | "android",
  screenName: string,
): string {
  const trimmed = screenName.trim();
  if (trimmed.startsWith("datafest://")) {
    const clean = sanitizePath(trimmed);
    if (clean.startsWith(`datafest://${platform}`)) return clean;
  }
  const withoutLeadingSlash = trimmed.replace(/^\/+/, "");
  const raw = withoutLeadingSlash
    ? `datafest://${platform}/${withoutLeadingSlash}`
    : `datafest://${platform}/`;
  return sanitizePath(raw);
}

export function createReactNativeClient(
  config: ReactNativeConfig = {},
): ReactNativeDataFestClient {
  const websiteId =
    config.websiteId ??
    readEnvSafe("EXPO_PUBLIC_DATAFEST_WEBSITE_ID");
  const domain = (
    config.domain ??
    readEnvSafe("EXPO_PUBLIC_DATAFEST_DOMAIN") ??
    "app.local"
  )
    .trim()
    .toLowerCase();
  const apiUrl =
    config.apiUrl ??
    readEnvSafe("EXPO_PUBLIC_DATAFEST_API_URL") ??
    "/api/events";
  const platform = detectPlatform(config);
  const storage = config.storage ?? createMemoryReactNativeStorage();
  const netInfo = config.netInfo;
  const fetcher: FetchLike | undefined =
    config.fetch ?? (typeof fetch !== "undefined" ? fetch.bind(globalThis) : undefined);
  const flushIntervalMs = Math.max(500, config.flushInterval ?? 5_000);

  let visitorId = "";
  let session: RnSessionState | null = null;
  let queue: QueuedRnItem[] = [];
  let initialized = false;
  let initPromise: Promise<void> | null = null;
  let delivering = false;
  let isOnline = true;
  let lastPath = `datafest://${platform}/`;
  let destroyed = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let flushTimer: ReturnType<typeof setInterval> | undefined;
  let unsubscribeNetInfo: (() => void) | undefined;

  const isStateConnected = (state: ReactNativeNetInfoState): boolean =>
    state.isConnected !== false && state.isInternetReachable !== false;

  const persistQueue = async () => {
    try {
      await storage.setItem(RN_QUEUE_KEY, JSON.stringify(queue));
    } catch {}
  };

  const ensureInitialized = async (): Promise<void> => {
    if (initialized) return;
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        const storedVid = await storage.getItem(RN_VISITOR_KEY);
        if (storedVid && UUID_RE.test(storedVid)) {
          visitorId = storedVid;
        } else {
          visitorId = crypto.randomUUID();
          await storage.setItem(RN_VISITOR_KEY, visitorId);
        }
      } catch {
        visitorId = visitorId || crypto.randomUUID();
      }

      try {
        const rawSess = await storage.getItem(RN_SESSION_KEY);
        if (rawSess) {
          const parsed = JSON.parse(rawSess) as RnSessionState;
          if (
            parsed &&
            UUID_RE.test(parsed.id) &&
            Number.isFinite(parsed.touchedAt) &&
            Date.now() - parsed.touchedAt < IDLE_MS
          ) {
            session = parsed;
          }
        }
      } catch {}

      try {
        const rawQueue = await storage.getItem(RN_QUEUE_KEY);
        if (rawQueue) {
          const parsed: unknown = JSON.parse(rawQueue);
          if (Array.isArray(parsed)) {
            for (const entry of parsed.slice(-100)) {
              if (
                entry &&
                typeof entry === "object" &&
                "event" in entry &&
                Number.isInteger((entry as QueuedRnItem).attempts) &&
                (entry as QueuedRnItem).attempts < 6
              ) {
                queue.push(entry as QueuedRnItem);
              }
            }
          }
        }
      } catch {}

      if (netInfo?.fetch) {
        try {
          const state = await netInfo.fetch();
          isOnline = isStateConnected(state);
        } catch {}
      }

      if (netInfo?.addEventListener) {
        unsubscribeNetInfo = netInfo.addEventListener((state) => {
          const nextOnline = isStateConnected(state);
          const becameOnline = !isOnline && nextOnline;
          isOnline = nextOnline;
          if (becameOnline && !destroyed) {
            void flushInternal();
          }
        });
      }

      initialized = true;
    })();
    return initPromise;
  };

  const ensureSessionId = async (): Promise<string> => {
    await ensureInitialized();
    const now = Date.now();
    if (!session || now - session.touchedAt >= IDLE_MS) {
      session = { id: crypto.randomUUID(), touchedAt: now };
    } else {
      session.touchedAt = now;
    }
    try {
      await storage.setItem(RN_SESSION_KEY, JSON.stringify(session));
    } catch {}
    return session.id;
  };

  const buildEnvelope = (events: ReactNativeEventPayload[]): string =>
    JSON.stringify({
      ...(websiteId ? { websiteId } : {}),
      domain,
      events,
    });

  const flushInternal = async (): Promise<void> => {
    await ensureInitialized();
    if (destroyed || delivering || !fetcher || !isOnline || queue.length === 0) {
      return;
    }
    delivering = true;
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    try {
      while (!destroyed && isOnline) {
        const now = Date.now();
        const ready = queue.filter((entry) => entry.nextAttempt <= now);
        if (ready.length === 0) break;

        const batch: QueuedRnItem[] = [];
        for (const item of ready) {
          if (batch.length >= 20) break;
          const candidate = buildEnvelope([...batch.map((b) => b.event), item.event]);
          if (byteLength(candidate) > MAX_EVENT_BYTES) {
            if (batch.length === 0) {
              queue = queue.filter((q) => q !== item);
              await persistQueue();
              continue;
            }
            break;
          }
          batch.push(item);
        }

        if (batch.length === 0) continue;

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
            body: buildEnvelope(batch.map((b) => b.event)),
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

        const batchSet = new Set(batch);
        if (!retry || permanentFail) {
          queue = queue.filter((entry) => !batchSet.has(entry));
        } else {
          const failNow = Date.now();
          const dropSet = new Set<QueuedRnItem>();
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
        await persistQueue();
        if (retry) break;
      }
    } finally {
      delivering = false;
      if (!destroyed && queue.length > 0 && isOnline) {
        const soonest = Math.min(...queue.map((entry) => entry.nextAttempt));
        retryTimer = setTimeout(() => {
          void flushInternal();
        }, Math.max(250, soonest - Date.now()));
      }
    }
  };

  const enqueueEvent = async (event: ReactNativeEventPayload, priorityGoal = false) => {
    if (destroyed) return;
    if (byteLength(buildEnvelope([event])) > MAX_EVENT_BYTES) return;
    await ensureInitialized();
    if (queue.length >= 100) {
      if (!priorityGoal) return;
      queue.shift();
    }
    queue.push({ event, attempts: 0, nextAttempt: 0 });
    await persistQueue();
    await flushInternal();
  };

  flushTimer = setInterval(() => {
    void flushInternal();
  }, flushIntervalMs);

  const buildRichContext = () => {
    const info = config.deviceInfo;
    if (!info) return undefined;
    const hasFields = info.osVersion || info.brand || info.modelName;
    if (!hasFields) return undefined;
    return {
      version: 1 as const,
      ...(info.osVersion ? { osVersion: info.osVersion } : {}),
      ...(info.brand ? { deviceVendor: info.brand } : {}),
      ...(info.modelName ? { deviceModel: info.modelName } : {}),
    };
  };

  return {
    async trackScreen(
      screenName: string,
      metadata?: Record<string, string | number | boolean>,
    ): Promise<void> {
      const sessionId = await ensureSessionId();
      const path = buildMobileScreenPath(platform, screenName);
      lastPath = path;
      const cleanMeta = metadata ? sanitizeGoalMetadata(metadata) ?? undefined : undefined;
      const richContext = buildRichContext();
      await enqueueEvent({
        eventId: crypto.randomUUID(),
        kind: "pageview",
        occurredAt: new Date().toISOString(),
        visitorId,
        sessionId,
        hostname: domain,
        path,
        ...(cleanMeta && Object.keys(cleanMeta).length > 0 ? { metadata: cleanMeta } : {}),
        ...(richContext ? { richContext } : {}),
      });
    },

    async track(
      name: string,
      metadata?: Record<string, string | number | boolean>,
    ): Promise<void> {
      const normalized = normalizeGoalName(name);
      if (!normalized) return;
      const cleanMeta = metadata ? sanitizeGoalMetadata(metadata) : {};
      if (!cleanMeta) return;
      const sessionId = await ensureSessionId();
      await enqueueEvent(
        {
          eventId: crypto.randomUUID(),
          kind: "goal",
          occurredAt: new Date().toISOString(),
          visitorId,
          sessionId,
          hostname: domain,
          path: lastPath,
          name: normalized,
          ...(Object.keys(cleanMeta).length > 0 ? { metadata: cleanMeta } : {}),
        },
        true,
      );
    },

    async identify(userId: string, traits?: Record<string, unknown>): Promise<void> {
      const sessionId = await ensureSessionId();
      const parsed = sanitizeIdentifyPayload({
        ...(traits ?? {}),
        user_id: userId,
        datafest_visitor_id: visitorId,
      });
      if (!parsed) return;
      await enqueueEvent(
        {
          eventId: crypto.randomUUID(),
          kind: "identify",
          occurredAt: new Date().toISOString(),
          visitorId: parsed.visitorId,
          sessionId,
          hostname: domain,
          path: lastPath,
          user_id: parsed.userId,
          ...(parsed.name ? { name: parsed.name } : {}),
          ...(parsed.image ? { image: parsed.image } : {}),
          ...(Object.keys(parsed.traits).length > 0 ? { metadata: parsed.traits } : {}),
        },
        true,
      );
    },

    async flush(): Promise<void> {
      await flushInternal();
    },

    async reset(): Promise<void> {
      await ensureInitialized();
      visitorId = crypto.randomUUID();
      session = null;
      queue = [];
      try {
        await storage.setItem(RN_VISITOR_KEY, visitorId);
        await storage.removeItem(RN_SESSION_KEY);
        await storage.removeItem(RN_QUEUE_KEY);
      } catch {}
    },

    async getVisitorId(): Promise<string> {
      await ensureInitialized();
      return visitorId;
    },

    getPlatform(): "ios" | "android" {
      return platform;
    },

    destroy(): void {
      destroyed = true;
      unsubscribeNetInfo?.();
      unsubscribeNetInfo = undefined;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      if (flushTimer !== undefined) clearInterval(flushTimer);
    },
  };
}

const ReactNativeContext = createContext<ReactNativeDataFestClient | null>(null);

export type ReactNativeProviderProps = {
  config?: ReactNativeConfig;
  children?: ReactNode;
};

export function DataFestProvider({ config, children }: ReactNativeProviderProps) {
  const latestConfigRef = useRef<ReactNativeConfig | undefined>(config);
  const clientRef = useRef<ReactNativeDataFestClient | null>(null);
  const pendingQueueRef = useRef<Array<(client: ReactNativeDataFestClient) => Promise<void>>>([]);
  const configKey = JSON.stringify({
    websiteId: config?.websiteId,
    domain: config?.domain,
    apiUrl: config?.apiUrl,
    platform: config?.platform,
  });
  const keyRef = useRef<string>("");

  const ensureClient = (): ReactNativeDataFestClient => {
    if (!clientRef.current || keyRef.current !== configKey) {
      clientRef.current?.destroy();
      clientRef.current = createReactNativeClient(latestConfigRef.current);
      keyRef.current = configKey;
    }
    return clientRef.current;
  };

  useEffect(() => {
    latestConfigRef.current = config;
  });

  useEffect(() => {
    const client = ensureClient();
    if (pendingQueueRef.current.length > 0) {
      const queued = pendingQueueRef.current.splice(0);
      void (async () => {
        for (const task of queued) {
          await task(client);
        }
      })();
    }
    return () => {
      clientRef.current?.destroy();
      clientRef.current = null;
    };
  }, [configKey]);

  const value = useMemo<ReactNativeDataFestClient>(() => {
    const runOrQueue = <T,>(fn: (client: ReactNativeDataFestClient) => Promise<T>): Promise<T> => {
      if (clientRef.current) {
        return fn(clientRef.current);
      }
      return new Promise<T>((resolve, reject) => {
        pendingQueueRef.current.push(async (client) => {
          try {
            resolve(await fn(client));
          } catch (err) {
            reject(err);
          }
        });
      });
    };
    return {
      track: (name, metadata) => runOrQueue((client) => client.track(name, metadata)),
      trackScreen: (screenName, metadata) =>
        runOrQueue((client) => client.trackScreen(screenName, metadata)),
      identify: (userId, traits) => runOrQueue((client) => client.identify(userId, traits)),
      flush: () => runOrQueue((client) => client.flush()),
      reset: () => {
        if (clientRef.current) {
          return clientRef.current.reset();
        }
        pendingQueueRef.current.length = 0;
        return runOrQueue((client) => client.reset());
      },
      getVisitorId: () => runOrQueue((client) => client.getVisitorId()),
      getPlatform: () =>
        clientRef.current?.getPlatform() ?? latestConfigRef.current?.platform ?? "ios",
      destroy: () => {
        pendingQueueRef.current.length = 0;
        clientRef.current?.destroy();
        clientRef.current = null;
      },
    };
  }, [configKey]);

  return (
    <ReactNativeContext.Provider value={value}>
      {children}
    </ReactNativeContext.Provider>
  );
}

export function useDataFest(): ReactNativeDataFestClient | null {
  return useContext(ReactNativeContext);
}

export function useDataFestScreen(
  screenName: string,
  metadata?: Record<string, string | number | boolean>,
): void {
  const client = useDataFest();
  const serializedMeta = metadata ? JSON.stringify(metadata) : "";
  useEffect(() => {
    if (!client || !screenName) return;
    void client.trackScreen(screenName, metadata);
  }, [client, screenName, serializedMeta]);
}

export function useDataFestTrack(): (
  name: string,
  metadata?: Record<string, string | number | boolean>,
) => Promise<void> {
  const client = useDataFest();
  return useCallback(
    async (name: string, metadata?: Record<string, string | number | boolean>) => {
      if (!client) return;
      await client.track(name, metadata);
    },
    [client],
  );
}
