import {
  initDataFest,
  type DataFestClient,
  type TrackEventData,
} from "./browser";

declare const __DF_HASH__: boolean;
declare const __DF_COOKIELESS__: boolean;

type QueueFn = ((...args: unknown[]) => void) & { q?: ArrayLike<unknown>[] };

type DataFestGlobalWindow = Window & {
  datafest?: QueueFn;
  __DF_DISABLE_AUTO_INIT__?: boolean;
};

function findScriptElement(): HTMLScriptElement | null {
  if (typeof document === "undefined") return null;
  if (document.currentScript && document.currentScript.tagName === "SCRIPT") {
    return document.currentScript as HTMLScriptElement;
  }
  return document.querySelector<HTMLScriptElement>(
    "script[data-website-id], script[data-domain]",
  );
}

function defaultScriptApiUrl(scriptEl: HTMLScriptElement | null): string {
  const pageOrigin =
    typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? window.location.origin
      : "";
  const rawSrc = scriptEl?.getAttribute("src") ?? scriptEl?.src ?? "";
  if (rawSrc && typeof window !== "undefined") {
    try {
      const parsedSrc = new URL(rawSrc, pageOrigin || "https://localhost");
      if (
        (parsedSrc.protocol === "http:" || parsedSrc.protocol === "https:") &&
        parsedSrc.origin !== pageOrigin
      ) {
        return new URL("/api/events", parsedSrc.origin).href;
      }
    } catch {}
  }
  return pageOrigin ? `${pageOrigin}/api/events` : "/api/events";
}

function resolveScriptApiUrl(
  rawAttr: string | null | undefined,
  scriptEl: HTMLScriptElement | null,
): string {
  const fallback = defaultScriptApiUrl(scriptEl);
  if (!rawAttr) return fallback;
  const trimmed = rawAttr.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    const pageOrigin =
      typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
        ? window.location.origin
        : "";
    if (!pageOrigin) return trimmed;
    try {
      return new URL(trimmed, pageOrigin).href;
    } catch {
      return fallback;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {}
  return fallback;
}

function parseBoolAttr(el: HTMLScriptElement | null, name: string): boolean {
  return el?.getAttribute(name) === "true";
}

function dispatchCommand(client: DataFestClient, args: unknown[]): void {
  const command = args[0];
  if (typeof command !== "string" || !command.trim()) return;
  const payload =
    args[1] && typeof args[1] === "object" && !Array.isArray(args[1])
      ? (args[1] as Record<string, unknown>)
      : undefined;

  if (command === "identify") {
    const userId = payload?.user_id ?? payload?.userId;
    if (typeof userId === "string" && userId.trim()) {
      client.identify(userId, payload);
    }
    return;
  }

  if (command === "payment") {
    if (payload) {
      client.trackPayment({
        email: typeof payload.email === "string" ? payload.email : undefined,
        sessionId: typeof payload.session_id === "string" ? payload.session_id : undefined,
        orderId: typeof payload.order_id === "string" ? payload.order_id : undefined,
        checkoutId: typeof payload.checkout_id === "string" ? payload.checkout_id : undefined,
      });
    }
    return;
  }

  client.track(command, payload as TrackEventData | undefined);
}

export function bootstrapTrackerScript(opts?: {
  hash?: boolean;
  cookieless?: boolean;
  scriptElement?: HTMLScriptElement | null;
}): DataFestClient | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  const scriptEl = opts?.scriptElement !== undefined ? opts.scriptElement : findScriptElement();
  const websiteId = scriptEl?.getAttribute("data-website-id")?.trim() || undefined;
  const domain = scriptEl?.getAttribute("data-domain")?.trim() || undefined;
  const allowedHostnamesRaw = scriptEl?.getAttribute("data-allowed-hostnames") ?? "";
  const allowedHostnames = allowedHostnamesRaw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const apiUrl = resolveScriptApiUrl(scriptEl?.getAttribute("data-api-url"), scriptEl);
  const trackHashChanges =
    opts?.hash ?? (typeof __DF_HASH__ !== "undefined" ? __DF_HASH__ : false);
  const cookieless =
    opts?.cookieless ?? (typeof __DF_COOKIELESS__ !== "undefined" ? __DF_COOKIELESS__ : false);

  const client = initDataFest({
    websiteId,
    domain,
    allowedHostnames,
    apiUrl,
    allowLocalhost: parseBoolAttr(scriptEl, "data-allow-localhost"),
    allowFileProtocol: parseBoolAttr(scriptEl, "data-allow-file-protocol"),
    debug: parseBoolAttr(scriptEl, "data-debug"),
    disableConsole: parseBoolAttr(scriptEl, "data-disable-console"),
    disablePayments: parseBoolAttr(scriptEl, "data-disable-payments"),
    trackHashChanges,
    cookieless,
    autoCapturePageviews: {
      enabled: true,
      trackHashChanges,
      captureInitialPageview: true,
      debounceMs: 100,
    },
  });

  const win = window as DataFestGlobalWindow;
  const preQueued: unknown[][] = [];
  const queueFn = win.datafest;
  if (queueFn && Array.isArray(queueFn.q)) {
    for (const item of queueFn.q) {
      if (item && typeof (item as ArrayLike<unknown>).length === "number") {
        preQueued.push(Array.from(item as ArrayLike<unknown>));
      }
    }
  }

  const liveHandler: QueueFn = (...args: unknown[]) => {
    dispatchCommand(client, args);
  };
  liveHandler.q = [];
  win.datafest = liveHandler;

  for (const entry of preQueued) {
    dispatchCommand(client, entry);
  }

  return client;
}

if (
  typeof window !== "undefined" &&
  typeof document !== "undefined" &&
  !(window as DataFestGlobalWindow).__DF_DISABLE_AUTO_INIT__
) {
  bootstrapTrackerScript();
}
