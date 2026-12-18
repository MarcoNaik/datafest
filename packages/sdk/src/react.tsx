"use client";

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
  getDataFestClient,
  initDataFest,
  type CrossDomainParams,
  type DataFestClient,
  type DataFestConfig,
  type TrackEventData,
} from "./browser";

export type DataFestContextValue = {
  client: DataFestClient | null;
  isReady: boolean;
  track: (name: string, metadata?: TrackEventData) => void;
  trackPageview: (pathOrUrl?: string) => void;
  identify: (userId: string, traits?: Record<string, unknown>) => void;
  flush: () => Promise<void>;
  reset: () => void;
  setConsent: (granted: boolean) => void;
  getTrackingParams: () => CrossDomainParams | null;
  buildCrossDomainUrl: (targetUrl: string) => string;
};

const DataFestContext = createContext<DataFestContextValue | null>(null);

export type DataFestProviderProps = DataFestConfig & {
  config?: DataFestConfig;
  children?: ReactNode;
};

export function DataFestProvider({
  config,
  children,
  ...restConfig
}: DataFestProviderProps) {
  const mergedConfig: DataFestConfig = { ...restConfig, ...(config ?? {}) };
  const latestConfigRef = useRef<DataFestConfig>(mergedConfig);

  const configKey = JSON.stringify({
    websiteId: mergedConfig.websiteId,
    domain: mergedConfig.domain,
    apiUrl: mergedConfig.apiUrl,
    allowedHostnames: mergedConfig.allowedHostnames,
    cookieless: mergedConfig.cookieless,
    trackHashChanges: mergedConfig.trackHashChanges,
    allowLocalhost: mergedConfig.allowLocalhost,
    allowFileProtocol: mergedConfig.allowFileProtocol,
    allowIframe: mergedConfig.allowIframe,
    debug: mergedConfig.debug,
    disableConsole: mergedConfig.disableConsole,
    disablePayments: mergedConfig.disablePayments,
    autoTrack: mergedConfig.autoTrack,
    autoCapturePageviews: mergedConfig.autoCapturePageviews,
    captureInitialPageview: mergedConfig.captureInitialPageview,
    consent: mergedConfig.consent,
  });

  const clientRef = useRef<DataFestClient | null>(null);
  const configKeyRef = useRef<string>("");
  const pendingQueueRef = useRef<Array<(client: DataFestClient) => void>>([]);

  useEffect(() => {
    latestConfigRef.current = mergedConfig;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (
      !clientRef.current ||
      configKeyRef.current !== configKey ||
      getDataFestClient() !== clientRef.current
    ) {
      clientRef.current = initDataFest(latestConfigRef.current);
      configKeyRef.current = configKey;
    }
    const client = clientRef.current;
    if (client && pendingQueueRef.current.length > 0) {
      const queued = pendingQueueRef.current.splice(0);
      for (const task of queued) {
        task(client);
      }
    }
    return () => {
      clientRef.current?.destroy();
      clientRef.current = null;
    };
  }, [configKey]);

  const value = useMemo<DataFestContextValue>(() => {
    const resolveClient = () => clientRef.current ?? getDataFestClient();
    const runOrQueue = (fn: (client: DataFestClient) => void) => {
      const active = resolveClient();
      if (active) {
        fn(active);
      } else {
        pendingQueueRef.current.push(fn);
      }
    };
    return {
      get client() {
        return resolveClient();
      },
      get isReady() {
        return typeof window !== "undefined" && resolveClient() !== null;
      },
      track: (name, metadata) => runOrQueue((client) => client.track(name, metadata)),
      trackPageview: (pathOrUrl) => runOrQueue((client) => client.trackPageview(pathOrUrl)),
      identify: (userId, traits) => runOrQueue((client) => client.identify(userId, traits)),
      flush: async () => {
        await resolveClient()?.flush();
      },
      reset: () => {
        const active = resolveClient();
        if (active) {
          active.reset();
        } else {
          pendingQueueRef.current.length = 0;
          pendingQueueRef.current.push((client) => client.reset());
        }
      },
      setConsent: (granted) => runOrQueue((client) => client.setConsent(granted)),
      getTrackingParams: () => resolveClient()?.getTrackingParams() ?? null,
      buildCrossDomainUrl: (targetUrl) =>
        resolveClient()?.buildCrossDomainUrl(targetUrl) ?? targetUrl,
    };
  }, [configKey]);

  return (
    <DataFestContext.Provider value={value}>
      {children}
    </DataFestContext.Provider>
  );
}

export function useDataFest(): DataFestContextValue {
  const ctx = useContext(DataFestContext);
  if (ctx) return ctx;
  const fallbackClient = getDataFestClient();
  return {
    client: fallbackClient,
    isReady: fallbackClient !== null,
    track: (name, metadata) => getDataFestClient()?.track(name, metadata),
    trackPageview: (pathOrUrl) => getDataFestClient()?.trackPageview(pathOrUrl),
    identify: (userId, traits) => getDataFestClient()?.identify(userId, traits),
    flush: async () => {
      await getDataFestClient()?.flush();
    },
    reset: () => getDataFestClient()?.reset(),
    setConsent: (granted) => getDataFestClient()?.setConsent(granted),
    getTrackingParams: () => getDataFestClient()?.getTrackingParams() ?? null,
    buildCrossDomainUrl: (targetUrl) =>
      getDataFestClient()?.buildCrossDomainUrl(targetUrl) ?? targetUrl,
  };
}

export function useTrackGoal(): (name: string, metadata?: TrackEventData) => void;
export function useTrackGoal(
  defaultGoalName: string,
): (metadata?: TrackEventData) => void;
export function useTrackGoal(defaultGoalName?: string) {
  const { track } = useDataFest();
  return useCallback(
    (nameOrMetadata?: string | TrackEventData, maybeMetadata?: TrackEventData) => {
      if (typeof nameOrMetadata === "string") {
        track(nameOrMetadata, maybeMetadata);
        return;
      }
      if (defaultGoalName) {
        track(defaultGoalName, nameOrMetadata);
      }
    },
    [track, defaultGoalName],
  );
}
