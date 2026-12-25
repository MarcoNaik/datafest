const OPT_OUT_KEYS = ["datafest_ignore", "datafast_ignore"] as const;

export function isAnalyticsOptedOut(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return OPT_OUT_KEYS.some((key) => window.localStorage.getItem(key) === "true");
  } catch {
    return false;
  }
}

export function setAnalyticsOptOut(ignored: boolean): void {
  if (typeof window === "undefined") return;
  try {
    for (const key of OPT_OUT_KEYS) {
      if (ignored) {
        window.localStorage.setItem(key, "true");
      } else {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // ignore storage errors in restricted contexts
  }
}
