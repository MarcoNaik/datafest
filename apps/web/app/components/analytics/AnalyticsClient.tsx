"use client";

import {
  DEFAULT_CURRENCY,
  formatDateInZone,
  formatMinorCurrency,
  minorToMajor,
  type AnalyticsInterval,
  type DashboardResult,
  type ExploreRequest,
  type FunnelRecord,
  type FunnelWindowResult,
  type GoalDefinitionEntry,
  type LiveResult,
  type NoteRecord,
  type OperatorPreferences,
  type Period,
  type PublicDashboardResult,
  type ReportInterval,
  type RoasReport,
  type SearchConsoleReport,
  type WebsiteRecord,
  type WebsiteWithRole,
} from "@datafest/core";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useDashboardClient } from "@/lib/dashboardContext";
import { AccountsAddon } from "./AccountsAddon";
import Alerts from "./Alerts";
import {
  readFiltersUrl,
  readPeriodUrl,
  readSettingsSection,
  writeFiltersUrl,
  writePeriodUrl,
  writeSettingsSection,
} from "./analyticsPeriodUrl";
import { Breakdowns, type BreakdownRow } from "./Breakdowns";
import { Chart } from "./Chart";
import { Controls, Icon } from "./Controls";
import { Conversions } from "./Conversions";
import { Crawlers } from "./Crawlers";
import s from "./Dashboard.module.css";
import {
  clampWindow,
  comparePeriod,
  downloadText,
  formatMetric,
  goalTitle,
  metrics,
  paletteColors,
  shiftWindow,
  toCSV,
  wholeDays,
  windowIntervals,
  windowRange,
  type CompareKind,
  type ExploreInterval,
  type Metric,
  type NoteMarker,
  type ThemeMode,
  type WindowSpec,
} from "./dashboardModel";
import { recordToAnalyticsFilters } from "./filteredHistory";
import { GoalPreferencesProvider } from "./GoalPreferences";
import { LiveMap } from "./LiveMap";
import { MetaCampaignPanel } from "./MetaCampaignPanel";
import type { Person360Target } from "./Person360Drawer";
import { SiteSettings, type SettingsSection } from "./SiteSettings";
import { PrivateNotes } from "./TrafficNotes";

const THEME_STORAGE_KEY = "datafest.theme";
const ACTIVE_SITE_STORAGE_KEY = "datafest.activeWebsiteId";

function isNotConnectedIntegrationError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: unknown; code?: unknown };
  return (
    e.status === 404 ||
    e.code === "integration_not_connected" ||
    e.code === "not_connected"
  );
}
const THEME_SYNC_EVENT = "datafest:theme-sync";
const THEME_REQUEST_EVENT = "datafest:theme-request";
const DEFAULT_PINNED_PERIODS: Period[] = ["Today", "Last 7 days", "Last 30 days"];

type Panel = "live" | "notes" | "alerts" | "insights" | "export" | null;

export type AnalyticsClientProps = {
  readOnly?: boolean;
  publicSlug?: string;
  publicAuth?: { password?: string; shareToken?: string };
  initialPublicResult?: PublicDashboardResult | null;
  initialTheme?: ThemeMode;
  onPublicAuthError?: (err: Error) => void;
};

function parsePreferences(raw?: string | null): OperatorPreferences {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as OperatorPreferences)
      : {};
  } catch {
    return {};
  }
}

function parseGoalDefinitions(
  raw?: string | null,
): Record<string, GoalDefinitionEntry> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, GoalDefinitionEntry>)
      : {};
  } catch {
    return {};
  }
}

function parseAllowedHostnames(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function parseGithubRepo(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.githubRepo === "string" && parsed.githubRepo.trim()) {
      return parsed.githubRepo.trim();
    }
    if (typeof parsed.githubRepository === "string" && parsed.githubRepository.trim()) {
      return parsed.githubRepository.trim();
    }
    const gh = parsed.github as { repo?: unknown } | undefined;
    if (gh && typeof gh.repo === "string" && gh.repo.trim()) {
      return gh.repo.trim();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function resolveSystemTheme(): "dark" | "light" {
  if (typeof window === "undefined") return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

function readStoredTheme(fallback: ThemeMode = "dark"): ThemeMode {
  if (typeof window === "undefined") return fallback;
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light" || stored === "system") {
      return stored;
    }
    const docTheme = document.documentElement.dataset.theme;
    if (docTheme === "dark" || docTheme === "light") {
      return docTheme;
    }
  } catch {
  }
  return fallback;
}

function displayTime(at: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(at);
  } catch {
    return new Date(at).toISOString();
  }
}

function OverviewSkeleton({ label = "Loading analytics" }: { label?: string }) {
  return (
    <div className={s.skeleton} role="status" aria-label={label}>
      <div className={s.skeletonTiles} aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className={s.skeletonTile}>
            <span />
            <strong />
          </div>
        ))}
      </div>
      <div className={s.skeletonPlot} aria-hidden="true" />
    </div>
  );
}

function Dialog({
  title,
  children,
  close,
  wide,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.focus({ preventScroll: true });
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={s.modal}
      data-wide={wide ? "true" : undefined}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className={s.modalInner}>
        <div className={s.row}>
          <h2>{title}</h2>
          <button
            type="button"
            aria-label="Close"
            className={s.iconBtn}
            onClick={close}
          >
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function syntheticPublicWebsite(
  res: PublicDashboardResult,
): WebsiteWithRole {
  return {
    id: res.website.websiteId,
    websiteId: res.website.websiteId,
    ownerUserId: "",
    domain: res.website.domain,
    name: res.website.name ?? null,
    logoUrl: null,
    trackingId: "",
    timezone: res.website.timezone,
    currency: res.website.currency,
    kpi: res.website.kpi ?? "visitors",
    kpiColorScheme: res.website.kpiColorScheme,
    revenueMetric: res.website.revenueMetric,
    includeRenewalRevenue: res.website.includeRenewalRevenue,
    isPublicDashboardEnabled: true,
    publicShareSlug: null,
    publicPasswordHash: null,
    publicShareTokenHash: null,
    isPublicDataEnabled: true,
    isCookieless: false,
    isAttackModeEnabled: false,
    allowedHostnamesJson: "[]",
    isAllHostnamesAllowed: true,
    exclusionsJson: "{}",
    botSettingsJson: "{}",
    botTokenDigest: null,
    botDisplayToken: null,
    botTokenCreatedAt: null,
    botTokenRevision: 0,
    showBotTraffic: res.website.showBotTraffic,
    reportConfigJson: "{}",
    goalDefinitionsJson: JSON.stringify(res.goalDefinitions ?? {}),
    mentionKeywordsJson: "[]",
    integrationPreferencesJson: "{}",
    deliveryCountersJson: "{}",
    rollupCompactedBeforeAt: null,
    preferencesJson: "{}",
    preferencesRevision: 0,
    createdAt: 0,
    updatedAt: 0,
    role: "viewer",
  };
}

export function AnalyticsClient({
  readOnly = false,
  publicSlug,
  publicAuth,
  initialPublicResult = null,
  initialTheme = "dark",
  onPublicAuthError,
}: AnalyticsClientProps) {
  const client = useDashboardClient();
  const router = useRouter();

  const [websites, setWebsites] = useState<WebsiteWithRole[]>(() =>
    readOnly && initialPublicResult
      ? [syntheticPublicWebsite(initialPublicResult)]
      : [],
  );
  const [websitesLoading, setWebsitesLoading] = useState(!readOnly);
  const [websitesError, setWebsitesError] = useState("");
  const [selectedWebsiteId, setSelectedWebsiteId] = useState<string>(() => {
    if (readOnly && initialPublicResult) {
      return initialPublicResult.website.websiteId;
    }
    if (typeof window === "undefined") return "";
    const urlId = new URL(window.location.href).searchParams.get("websiteId");
    if (urlId) return urlId;
    try {
      return window.localStorage.getItem(ACTIVE_SITE_STORAGE_KEY) ?? "";
    } catch {
      return "";
    }
  });

  const [theme, setTheme] = useState<ThemeMode>(() =>
    readOnly ? initialTheme : readStoredTheme("dark"),
  );
  const [systemScheme, setSystemScheme] = useState<"dark" | "light">(() =>
    resolveSystemTheme(),
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const syncMedia = () => setSystemScheme(media.matches ? "light" : "dark");
    syncMedia();
    media.addEventListener("change", syncMedia);
    return () => media.removeEventListener("change", syncMedia);
  }, []);

  useEffect(() => {
    if (readOnly) {
      setTheme(initialTheme);
    }
  }, [readOnly, initialTheme]);

  const resolvedTheme: "dark" | "light" =
    theme === "system" ? systemScheme : theme;

  useEffect(() => {
    if (typeof window === "undefined") return;
    document.documentElement.dataset.theme = resolvedTheme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
    }
    window.dispatchEvent(new CustomEvent(THEME_SYNC_EVENT, { detail: resolvedTheme }));
  }, [theme, resolvedTheme]);

  useEffect(() => {
    if (typeof window === "undefined" || readOnly) return;
    const onThemeRequest = (event: Event) => {
      const next = (event as CustomEvent<unknown>).detail;
      if (next === "dark" || next === "light" || next === "system") {
        setTheme(next);
      }
    };
    window.addEventListener(THEME_REQUEST_EVENT, onThemeRequest);
    return () => window.removeEventListener(THEME_REQUEST_EVENT, onThemeRequest);
  }, [readOnly]);

  const loadWebsites = useCallback(async () => {
    if (readOnly) return;
    try {
      const list = await client.listWebsites();
      if (list.length === 0) {
        router.replace("/onboarding");
        return;
      }
      setWebsites(list);
      setWebsitesError("");
      setSelectedWebsiteId((prev) => {
        if (prev && list.some((w) => w.websiteId === prev)) return prev;
        return list[0].websiteId;
      });
    } catch (err) {
      setWebsitesError(
        err instanceof Error ? err.message : "Couldn't load websites.",
      );
    } finally {
      setWebsitesLoading(false);
    }
  }, [client, readOnly, router]);

  useEffect(() => {
    void loadWebsites();
  }, [loadWebsites]);

  const activeWebsite = useMemo(() => {
    if (!websites.length) return null;
    return (
      websites.find((item) => item.websiteId === selectedWebsiteId) ??
      websites[0]
    );
  }, [websites, selectedWebsiteId]);

  const timezone = activeWebsite?.timezone || "UTC";
  const currency = activeWebsite?.currency || DEFAULT_CURRENCY;

  const [period, setPeriod] = useState<Period>(() => {
    if (typeof window === "undefined") return "Last 7 days";
    const parsed = readPeriodUrl(new URL(window.location.href));
    return parsed.period ?? "Last 7 days";
  });
  const [customFrom, setCustomFrom] = useState<string | undefined>(() => {
    if (typeof window === "undefined") return undefined;
    return readPeriodUrl(new URL(window.location.href)).from;
  });
  const [customThrough, setCustomThrough] = useState<string | undefined>(() => {
    if (typeof window === "undefined") return undefined;
    return readPeriodUrl(new URL(window.location.href)).through;
  });
  const [interval, setIntervalValue] = useState<ExploreInterval>(() => {
    if (typeof window === "undefined") return "day";
    const raw = new URL(window.location.href).searchParams.get("interval");
    if (
      raw === "minute" ||
      raw === "hour" ||
      raw === "day" ||
      raw === "week" ||
      raw === "month"
    ) {
      return raw;
    }
    return "day";
  });
  const [compare, setCompare] = useState<CompareKind>(() => {
    if (typeof window === "undefined") return "none";
    const raw = new URL(window.location.href).searchParams.get("compare");
    if (raw === "previous" || raw === "year" || raw === "custom") return raw;
    return "none";
  });
  const [filters, setFiltersState] = useState<Record<string, string>>(() => {
    if (typeof window === "undefined") return {};
    return readFiltersUrl(new URL(window.location.href));
  });
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(
    () => {
      if (readOnly || typeof window === "undefined") return null;
      return readSettingsSection(new URL(window.location.href));
    },
  );
  const [panel, setPanel] = useState<Panel>(() => {
    if (readOnly || typeof window === "undefined") return null;
    const url = new URL(window.location.href);
    if (url.searchParams.get("realtime") === "1" && !readSettingsSection(url)) {
      return "live";
    }
    return null;
  });
  const [personTarget, setPersonTarget] = useState<Person360Target | null>(
    () => {
      if (readOnly || typeof window === "undefined") return null;
      const accountId = new URL(window.location.href).searchParams
        .get("account")
        ?.trim();
      return accountId ? { accountId } : null;
    },
  );
  const [rev, setRev] = useState(0);
  const [waitingDismissed, setWaitingDismissed] = useState(false);

  const [dashboardResult, setDashboardResult] = useState<
    DashboardResult | PublicDashboardResult | null
  >(() => (readOnly ? initialPublicResult : null));
  const [reportLoading, setReportLoading] = useState(!readOnly || !initialPublicResult);
  const [reportError, setReportError] = useState("");
  const [statusNotice, setStatusNotice] = useState("");
  const [statusError, setStatusError] = useState("");
  const [integrationError, setIntegrationError] = useState("");

  const [preferences, setPreferences] = useState<OperatorPreferences>(() =>
    parsePreferences(activeWebsite?.preferencesJson),
  );
  const [preferencesRevision, setPreferencesRevision] = useState<number>(
    activeWebsite?.preferencesRevision ?? 0,
  );
  const [goalDefinitions, setGoalDefinitions] = useState<
    Record<string, GoalDefinitionEntry>
  >(() => parseGoalDefinitions(activeWebsite?.goalDefinitionsJson));

  useEffect(() => {
    if (!activeWebsite) return;
    setPreferences(parsePreferences(activeWebsite.preferencesJson));
    setPreferencesRevision(activeWebsite.preferencesRevision ?? 0);
    setGoalDefinitions(parseGoalDefinitions(activeWebsite.goalDefinitionsJson));
    setWaitingDismissed(false);
  }, [activeWebsite]);

  const [selectedMetrics, setSelectedMetrics] = useState<Set<Metric>>(
    () => new Set<Metric>(["visitors", "revenue"]),
  );
  const [focusedMetric, setFocusedMetric] = useState<Metric | null>(null);
  const [campaignIds, setCampaignIds] = useState<string[]>([]);
  const [candidate, setCandidate] = useState<{
    primary: Metric;
    goal: string;
    fromSettings: boolean;
  } | null>(null);
  const [savingKpi, setSavingKpi] = useState(false);
  const [kpiError, setKpiError] = useState(false);

  const [roasReport, setRoasReport] = useState<RoasReport | null>(null);
  const [keywordReport, setKeywordReport] = useState<SearchConsoleReport | null>(
    null,
  );
  const [liveSnapshot, setLiveSnapshot] = useState<LiveResult | null>(null);
  const [liveError, setLiveError] = useState(false);
  const [minutesAgo, setMinutesAgo] = useState(0);
  const [replaying, setReplaying] = useState(false);

  const span: WindowSpec = useMemo(() => {
    if (period === "Custom" && customFrom && customThrough) {
      return clampWindow(customFrom, customThrough, timezone);
    }
    return windowRange(period, timezone);
  }, [period, customFrom, customThrough, timezone]);

  const activeInterval: ExploreInterval = useMemo(() => {
    const allowed = windowIntervals(span);
    if (allowed.includes(interval)) return interval;
    return allowed.includes("day") ? "day" : (allowed[0] ?? "day");
  }, [span, interval]);

  const reportInterval: ReportInterval =
    activeInterval === "minute" ? "hour" : activeInterval;

  const analyticsFilters = useMemo(
    () => recordToAnalyticsFilters(filters),
    [filters],
  );

  const comparisonBounds = useMemo(
    () => comparePeriod(span, compare),
    [span, compare],
  );

  const primaryGoal = useMemo(() => {
    if (activeWebsite?.kpi === "goal" && preferences.primaryGoal) {
      return preferences.primaryGoal;
    }
    if (preferences.primary === "goal" && preferences.primaryGoal) {
      return preferences.primaryGoal;
    }
    return undefined;
  }, [activeWebsite?.kpi, preferences.primary, preferences.primaryGoal]);

  const updateTheme = useCallback(
    async (next: ThemeMode) => {
      const previous = theme;
      setTheme(next);
      if (readOnly || !activeWebsite) return;
      setStatusError("");
      try {
        await client.updatePreferences(
          activeWebsite.websiteId,
          { theme: next },
          preferencesRevision,
        );
        setPreferences((prev) => ({ ...prev, theme: next }));
        setPreferencesRevision((r) => r + 1);
      } catch (err) {
        setTheme(previous);
        setStatusError(
          err instanceof Error ? err.message : "Couldn’t save color theme preference.",
        );
      }
    },
    [client, readOnly, activeWebsite, preferencesRevision, theme],
  );

  useEffect(() => {
    if (readOnly) return;
    const onThemeRequest = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail === "dark" || detail === "light" || detail === "system") {
        event.preventDefault();
        void updateTheme(detail);
      }
    };
    window.addEventListener(THEME_REQUEST_EVENT, onThemeRequest);
    return () => {
      window.removeEventListener(THEME_REQUEST_EVENT, onThemeRequest);
    };
  }, [readOnly, updateTheme]);

  useEffect(() => {
    if (readOnly || typeof window === "undefined") return;
    const view = new URL(window.location.href).searchParams.get("view");
    if (view !== "accounts") return;
    const timer = window.setTimeout(() => {
      document
        .getElementById("accounts-addon")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [readOnly]);

  const clearPersonTarget = useCallback(() => {
    setPersonTarget(null);
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("account")) {
      url.searchParams.delete("account");
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);

  const syncPeriodToUrl = useCallback(
    (
      nextSpan: WindowSpec,
      nextInterval: ExploreInterval,
      nextCompare: CompareKind,
    ) => {
      if (typeof window === "undefined") return;
      const url = new URL(window.location.href);
      writePeriodUrl(url, nextSpan.period, nextSpan.from, nextSpan.through);
      url.searchParams.set("interval", nextInterval);
      if (nextCompare === "none") url.searchParams.delete("compare");
      else url.searchParams.set("compare", nextCompare);
      if (url.href !== window.location.href) {
        window.history.pushState(window.history.state, "", url);
      }
    },
    [],
  );

  const handleSelectWebsite = useCallback((websiteId: string) => {
    setSelectedWebsiteId(websiteId);
    setSettingsSection(null);
    setPanel(null);
    setCampaignIds([]);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(ACTIVE_SITE_STORAGE_KEY, websiteId);
      } catch {
      }
      const url = new URL(window.location.href);
      url.searchParams.set("websiteId", websiteId);
      writeSettingsSection(url, null);
      window.history.pushState(window.history.state, "", url);
    }
  }, []);

  const handleCreateWebsite = useCallback(
    async (input: {
      domain: string;
      name?: string;
      timezone: string;
      currency: string;
    }) => {
      const created = await client.createWebsite({
        ...input,
        ownerUserId: activeWebsite?.ownerUserId ?? "",
      });
      const createdWithRole: WebsiteWithRole =
        "role" in created
          ? (created as WebsiteWithRole)
          : { ...(created as WebsiteRecord), role: "owner" };
      setWebsites((prev) => [...prev, createdWithRole]);
      handleSelectWebsite(created.websiteId);
    },
    [client, activeWebsite?.ownerUserId, handleSelectWebsite],
  );

  const handleSpan = useCallback(
    (next: WindowSpec) => {
      const allowed = windowIntervals(next);
      const nextInterval = allowed.includes(activeInterval)
        ? activeInterval
        : allowed.includes("day")
          ? "day"
          : (allowed[0] ?? "day");
      setPeriod(next.period);
      if (next.period === "Custom") {
        setCustomFrom(next.from);
        setCustomThrough(next.through);
      } else {
        setCustomFrom(undefined);
        setCustomThrough(undefined);
      }
      setIntervalValue(nextInterval);
      syncPeriodToUrl(next, nextInterval, compare);
    },
    [activeInterval, compare, syncPeriodToUrl],
  );

  const handlePeriod = useCallback(
    (nextPeriod: Period) => {
      const nextSpan = windowRange(nextPeriod, timezone);
      const allowed = windowIntervals(nextSpan);
      const defaultGranularity: ExploreInterval =
        nextPeriod === "Now" ||
        nextPeriod === "Today" ||
        nextPeriod === "Yesterday" ||
        nextPeriod === "Last 24 hours"
          ? "hour"
          : "day";
      const nextInterval = allowed.includes(defaultGranularity)
        ? defaultGranularity
        : (allowed[0] ?? "day");
      setPeriod(nextPeriod);
      setCustomFrom(undefined);
      setCustomThrough(undefined);
      setIntervalValue(nextInterval);
      syncPeriodToUrl(nextSpan, nextInterval, compare);
    },
    [timezone, compare, syncPeriodToUrl],
  );

  const handleInterval = useCallback(
    (nextInterval: ExploreInterval) => {
      setIntervalValue(nextInterval);
      syncPeriodToUrl(span, nextInterval, compare);
    },
    [span, compare, syncPeriodToUrl],
  );

  const handleCompare = useCallback(
    (nextCompare: CompareKind) => {
      setCompare(nextCompare);
      syncPeriodToUrl(span, activeInterval, nextCompare);
    },
    [span, activeInterval, syncPeriodToUrl],
  );

  const setFilters = useCallback((next: Record<string, string>) => {
    setFiltersState(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.delete("realtime");
      writeFiltersUrl(url, next);
      if (url.href !== window.location.href) {
        window.history.pushState(window.history.state, "", url);
      }
    }
  }, []);

  const handleFilter = useCallback(
    (key: string, value: string) => {
      const normalized =
        /^(?:=|!|~|\[|contains:|is:|is_not:|does_not_contain:|gte:|lte:)/.test(
          value,
        )
          ? value
          : value;
      setFilters({ ...filters, [key]: normalized });
      setMinutesAgo(0);
      setPanel((cur) => (cur === "live" || cur === "insights" ? null : cur));
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    },
    [filters, setFilters],
  );

  const handleRemoveFilter = useCallback(
    (key: string) => {
      const copy = { ...filters };
      delete copy[key];
      setFilters(copy);
    },
    [filters, setFilters],
  );

  const handleClearFilters = useCallback(() => {
    setFilters({});
  }, [setFilters]);

  const handlePinPeriod = useCallback(
    async (targetPeriod: Period) => {
      if (readOnly || !activeWebsite) return;
      const previousPinned = preferences.pinnedPeriods;
      const currentPinned =
        previousPinned && previousPinned.length > 0
          ? previousPinned
          : DEFAULT_PINNED_PERIODS;
      const exists = currentPinned.includes(targetPeriod);
      const nextPinned = exists
        ? currentPinned.filter((item) => item !== targetPeriod)
        : [...currentPinned, targetPeriod];
      setPreferences((prev) => ({ ...prev, pinnedPeriods: nextPinned }));
      setStatusError("");
      try {
        await client.updatePreferences(
          activeWebsite.websiteId,
          { pinnedPeriods: nextPinned },
          preferencesRevision,
        );
        setPreferencesRevision((r) => r + 1);
      } catch (err) {
        setPreferences((prev) => ({ ...prev, pinnedPeriods: previousPinned }));
        setStatusError(
          err instanceof Error ? err.message : "Couldn’t save pinned periods.",
        );
      }
    },
    [readOnly, activeWebsite, preferences.pinnedPeriods, client, preferencesRevision],
  );

  const navigateSettings = useCallback((section: SettingsSection) => {
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      const entering = !readSettingsSection(url);
      writeSettingsSection(url, section);
      if (entering) {
        window.history.pushState(
          { ...window.history.state, dfSettings: true },
          "",
          url,
        );
      } else {
        window.history.replaceState(window.history.state, "", url);
      }
      window.scrollTo({ top: 0 });
    }
    setPanel(null);
    setSettingsSection(section);
  }, []);

  const leaveSettings = useCallback(() => {
    if (typeof window !== "undefined") {
      if (window.history.state?.dfSettings) {
        window.history.back();
      } else {
        const url = new URL(window.location.href);
        writeSettingsSection(url, null);
        window.history.replaceState(window.history.state, "", url);
      }
    }
    setSettingsSection(null);
  }, []);

  const openPanel = useCallback(
    (next: Panel | "settings") => {
      if (next === "settings") {
        if (!readOnly) navigateSettings("general");
        return;
      }
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        if (next === "live" && url.searchParams.get("realtime") !== "1") {
          url.searchParams.set("realtime", "1");
          window.history.pushState({ dfLiveMap: true }, "", url);
        } else if (next !== "live" && url.searchParams.get("realtime") === "1") {
          url.searchParams.delete("realtime");
          if (window.history.state?.dfLiveMap) window.history.back();
          else window.history.replaceState(window.history.state, "", url);
        }
      }
      if (next !== "live") setMinutesAgo(0);
      setPanel(next);
    },
    [readOnly, navigateSettings],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncFromLocation = () => {
      const url = new URL(window.location.href);
      const parsedPeriod = readPeriodUrl(url);
      if (parsedPeriod.period) {
        setPeriod(parsedPeriod.period);
        setCustomFrom(parsedPeriod.from);
        setCustomThrough(parsedPeriod.through);
      }
      setFiltersState(readFiltersUrl(url));
      const rawCompare = url.searchParams.get("compare");
      setCompare(
        rawCompare === "previous" ||
          rawCompare === "year" ||
          rawCompare === "custom"
          ? rawCompare
          : "none",
      );
      if (!readOnly) {
        const sec = readSettingsSection(url);
        setSettingsSection(sec);
        const showLive = url.searchParams.get("realtime") === "1" && !sec;
        setPanel((cur) => (showLive ? "live" : cur === "live" ? null : cur));
        if (!showLive) setMinutesAgo(0);
      }
    };
    window.addEventListener("popstate", syncFromLocation);
    return () => window.removeEventListener("popstate", syncFromLocation);
  }, [readOnly]);

  useEffect(() => {
    if (readOnly) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "m" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        document.querySelector("dialog[open]") ||
        (event.target instanceof Element &&
          event.target.closest("input,textarea,select,[contenteditable]"))
      ) {
        return;
      }
      if (settingsSection) return;
      event.preventDefault();
      openPanel("live");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [readOnly, settingsSection, openPanel]);

  const exploreQuery: ExploreRequest | null = useMemo(() => {
    if (!activeWebsite) return null;
    return {
      websiteId: activeWebsite.websiteId,
      startAt: Date.parse(span.startAt),
      endAtExclusive: Date.parse(span.endAt),
      timezone,
      interval: reportInterval,
      ...(analyticsFilters.length ? { filters: analyticsFilters } : {}),
      ...(comparisonBounds ? { comparison: comparisonBounds } : {}),
      ...(primaryGoal ? { primaryGoal } : {}),
      ...(period === "All time" ? { allTime: true } : {}),
    };
  }, [
    activeWebsite,
    span.startAt,
    span.endAt,
    timezone,
    reportInterval,
    analyticsFilters,
    comparisonBounds,
    primaryGoal,
    period,
  ]);

  useEffect(() => {
    if (!exploreQuery) return;
    let active = true;
    setReportLoading(true);
    setReportError("");
    const loadPromise =
      readOnly && publicSlug
        ? client.getPublicDashboard(publicSlug, exploreQuery, publicAuth)
        : client.getDashboardReport(exploreQuery);

    void loadPromise.then(
      (res) => {
        if (!active) return;
        setDashboardResult(res);
        setGoalDefinitions(res.goalDefinitions ?? {});
        if ("preferences" in res && res.preferences) {
          setPreferences(res.preferences);
        }
        if ("preferencesRevision" in res && typeof res.preferencesRevision === "number") {
          setPreferencesRevision(res.preferencesRevision);
        }
        setReportLoading(false);
      },
      (err: unknown) => {
        if (!active) return;
        setReportLoading(false);
        const errorObj =
          err instanceof Error ? err : new Error("Failed to load analytics.");
        setReportError(errorObj.message);
        if (readOnly && onPublicAuthError) {
          onPublicAuthError(errorObj);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [client, exploreQuery, readOnly, publicSlug, publicAuth, rev, onPublicAuthError]);

  useEffect(() => {
    if (readOnly || !activeWebsite) return;
    let active = true;
    const unsubscribe = client.subscribeRealtimeSnapshot(
      activeWebsite.websiteId,
      panel === "live" ? minutesAgo : 0,
      (snapshot) => {
        if (!active) return;
        setLiveSnapshot(snapshot);
        setReplaying(false);
        setLiveError(false);
      },
      () => {
        if (!active) return;
        setReplaying(false);
        setLiveError(true);
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, readOnly, activeWebsite, panel, minutesAgo, rev]);

  useEffect(() => {
    if (readOnly || !activeWebsite || !client.subscribeLiveUpdates) return;
    const unsubNotes = client.subscribeLiveUpdates(
      activeWebsite.websiteId,
      "notes",
      () => setRev((n) => n + 1),
    );
    const unsubWebsites = client.subscribeLiveUpdates(
      activeWebsite.websiteId,
      "websites",
      () => void loadWebsites(),
    );
    return () => {
      unsubNotes();
      unsubWebsites();
    };
  }, [client, readOnly, activeWebsite, loadWebsites]);

  useEffect(() => {
    if (readOnly || !activeWebsite) return;
    let active = true;
    setIntegrationError("");
    const startAt = Date.parse(span.startAt);
    const endAtExclusive = Date.parse(span.endAt);
    void client
      .getRoasData(activeWebsite.websiteId, {
        startAt,
        endAtExclusive,
        timezone,
        currency,
        ...(campaignIds.length ? { campaignIds } : {}),
      })
      .then(
        (res) => {
          if (active) setRoasReport(res);
        },
        (err) => {
          if (!active) return;
          setRoasReport(null);
          if (!isNotConnectedIntegrationError(err)) {
            setIntegrationError((prev) =>
              prev ||
              (err instanceof Error
                ? err.message
                : "Could not load ROAS integration data."),
            );
          }
        },
      );
    void client
      .getSearchConsoleData(activeWebsite.websiteId, {
        startAt,
        endAtExclusive,
        timezone,
      })
      .then(
        (res) => {
          if (active) setKeywordReport(res);
        },
        (err) => {
          if (!active) return;
          setKeywordReport(null);
          if (!isNotConnectedIntegrationError(err)) {
            setIntegrationError((prev) =>
              prev ||
              (err instanceof Error
                ? err.message
                : "Could not load Search Console data."),
            );
          }
        },
      );
    return () => {
      active = false;
    };
  }, [client, readOnly, activeWebsite, span.startAt, span.endAt, timezone, currency, campaignIds, rev]);

  const confirmKpi = useCallback(async () => {
    if (!candidate || savingKpi || !activeWebsite || readOnly) return;
    setSavingKpi(true);
    setKpiError(false);
    try {
      const nextGoal = candidate.primary === "goal" ? candidate.goal : null;
      const expectedRev = preferencesRevision;
      const updatedPrefs = await client.updatePreferences(
        activeWebsite.websiteId,
        {
          primary: candidate.primary,
          primaryGoal: nextGoal,
        },
        expectedRev,
      );
      const nextRev = expectedRev + 1;
      setPreferences(updatedPrefs);
      setPreferencesRevision(nextRev);
      if (activeWebsite.role === "owner") {
        const updatedSite = await client.updateWebsite(
          activeWebsite.websiteId,
          { kpi: candidate.primary },
          nextRev,
        );
        setPreferencesRevision(updatedSite.preferencesRevision);
        setWebsites((prev) =>
          prev.map((w) =>
            w.websiteId === updatedSite.websiteId
              ? { ...w, ...updatedSite, role: w.role }
              : w,
          ),
        );
      }
      if (candidate.primary === "goal") {
        setFocusedMetric("goal");
      } else if (candidate.primary === "visitors" || candidate.primary === "revenue") {
        setFocusedMetric(null);
        setSelectedMetrics((prev) => {
          const next = new Set(prev);
          next.add(candidate.primary);
          return next;
        });
      } else {
        setFocusedMetric(candidate.primary);
      }
      setCandidate(null);
    } catch {
      setKpiError(true);
    } finally {
      setSavingKpi(false);
    }
  }, [candidate, savingKpi, activeWebsite, readOnly, client, preferencesRevision]);

  const report = dashboardResult?.report ?? null;
  const asOf = dashboardResult?.asOf ?? Date.now();
  const funnels: FunnelRecord[] = dashboardResult?.funnels ?? [];
  const funnelResults: FunnelWindowResult[] = dashboardResult?.funnelResults ?? [];
  const notes: NoteRecord[] =
    !readOnly && dashboardResult && "notes" in dashboardResult
      ? dashboardResult.notes
      : [];

  const mergedRows = useMemo(() => {
    const out: Record<string, BreakdownRow[]> = {};
    for (const [k, items] of Object.entries(report?.breakdowns ?? {})) {
      out[k] = items.map((item) => ({ ...item }));
    }
    if (keywordReport?.rows?.length) {
      out.keyword = keywordReport.rows.map((kw) => ({
        value: kw.value,
        visitors: 0,
        sessions: 0,
        pageviews: 0,
        events: 0,
        payments: 0,
        customers: 0,
        revenueMinor: 0,
        bounceRatePercent: null,
        avgSessionDurationMs: null,
        conversionRatePercent: null,
        clicks: kw.clicks,
        impressions: kw.impressions,
        ctr: kw.ctr,
        position: kw.position,
        estimatedMinor: kw.estimatedMinor ?? null,
      }));
    }
    return out;
  }, [report?.breakdowns, keywordReport]);

  const suggestedFilters = useMemo(() => {
    const out: Array<{ key: string; label: string; value: string }> = [];
    const pick = (key: string, label: string, limit: number) => {
      for (const row of (mergedRows[key] ?? []).slice(0, limit)) {
        if (row.value && row.value !== "Unknown") {
          out.push({ key, label, value: row.value });
        }
      }
    };
    pick("country", "Country", 2);
    pick("channel", "Channel", 2);
    pick("page", "Page", 2);
    return out;
  }, [mergedRows]);

  const onlineCount = useMemo(() => {
    if (!liveSnapshot) return 0;
    return liveSnapshot.visitors.filter((v) => v.active).length;
  }, [liveSnapshot]);

  const comparisonSpan: WindowSpec | null = useMemo(() => {
    if (compare === "none") return null;
    if (compare === "previous") return shiftWindow(span, -1);
    if (compare === "year" && comparisonBounds) {
      return {
        ...span,
        startAt: new Date(comparisonBounds.startAt).toISOString(),
        endAt: new Date(comparisonBounds.endAtExclusive).toISOString(),
      };
    }
    return shiftWindow(span, -1);
  }, [compare, span, comparisonBounds]);

  const exportSelectionCsv = useCallback(() => {
    if (!activeWebsite) return;
    const rows: Array<Array<string | number | null | undefined>> = [
      ["Website", activeWebsite.domain],
      ["Period", span.period, span.from, span.through, timezone],
      ["Interval", activeInterval],
      ...Object.entries(filters).map(([key, value]) => ["Filter", key, value]),
    ];
    if (report) {
      rows.push(
        ["Visitors", report.summary.visitors],
        ["Sessions", report.summary.sessions],
        ["Pageviews", report.summary.pageviews],
        ["Customers", report.summary.customers],
        ["Payments", report.summary.payments],
        [
          `Net revenue (${currency})`,
          minorToMajor(report.summary.netFlowMinor, currency),
        ],
        [
          `Gross revenue (${currency})`,
          minorToMajor(report.summary.grossMinor, currency),
        ],
      );
      for (const pt of report.series) {
        rows.push([
          "Series",
          pt.dateKey,
          pt.visitors,
          pt.sessions,
          pt.pageviews,
          minorToMajor(pt.netFlowMinor, currency),
        ]);
      }
    }
    downloadText(
      toCSV(rows),
      `datafest-${activeWebsite.domain}-${span.from}-${span.through}.csv`,
    );
  }, [activeWebsite, span, timezone, activeInterval, filters, report, currency]);

  const palette = (preferences.palette ?? activeWebsite?.kpiColorScheme ?? "Ocean");
  const [lineColor, cashColor] = paletteColors(palette);

  if (websitesLoading) {
    return (
      <div
        data-theme={resolvedTheme}
        className={s.workspace}
        style={{ "--line": lineColor, "--cash": cashColor } as CSSProperties}
      >
        <OverviewSkeleton label="Loading workspace" />
      </div>
    );
  }

  if (websitesError && !activeWebsite) {
    return (
      <div data-theme={resolvedTheme} className={s.workspace}>
        <section className={s.unavailable} role="status">
          <Icon name="calendar" size={26} />
          <h2>Couldn&apos;t load workspace</h2>
          <p>{websitesError}</p>
          <button type="button" onClick={() => void loadWebsites()}>
            Retry
          </button>
        </section>
      </div>
    );
  }

  if (!activeWebsite) {
    return null;
  }

  const allowedHostnames = parseAllowedHostnames(activeWebsite.allowedHostnamesJson);
  const githubRepo = parseGithubRepo(activeWebsite.integrationPreferencesJson);
  const pinnedPeriods =
    preferences.pinnedPeriods && preferences.pinnedPeriods.length > 0
      ? preferences.pinnedPeriods
      : DEFAULT_PINNED_PERIODS;

  const isEmpty =
    !readOnly &&
    !waitingDismissed &&
    dashboardResult &&
    report &&
    report.summary.visitors === 0 &&
    report.summary.pageviews === 0 &&
    report.summary.payments === 0;

  const allGoalNames = [
    ...(report?.breakdowns.goal ?? []).map((g) => g.value),
    ...Object.keys(goalDefinitions),
  ].filter((value, idx, arr) => value && arr.indexOf(value) === idx);
  const nonPaymentGoals = allGoalNames.filter((g) => g !== "@payment");

  const keywordStatus = keywordReport?.status ?? "unavailable";
  const keywordNote =
    keywordReport && keywordReport.status !== "unavailable"
      ? `Google Search Console · ${span.from} – ${span.through} · ${keywordStatus.replaceAll("_", " ")}`
      : undefined;

  const dockItems = readOnly
    ? ([
        [
          "insights",
          "Insights",
          "M12 18v-5.25m0 0a6.01 6.01 0 0 0 1.5-.189m-1.5.189a6.01 6.01 0 0 1-1.5-.189m3.75 7.478a12.06 12.06 0 0 1-4.5 0m3.75 2.383a14.406 14.406 0 0 1-3 0M14.25 18v-.192c0-.983.658-1.823 1.508-2.316a7.5 7.5 0 1 0-7.517 0c.85.493 1.509 1.333 1.509 2.316V18",
        ],
      ] as const)
    : ([
        [
          "live",
          "Live visitors",
          "M12 21a9.004 9.004 0 0 0 8.716-6.747M12 21a9.004 9.004 0 0 1-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 0 1 7.843 4.582M12 3a8.997 8.997 0 0 0-7.843 4.582m15.686 0A11.953 11.953 0 0 1 12 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0 1 21 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0 1 12 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 0 1 3 12c0-1.605.42-3.113 1.157-4.418",
        ],
        [
          "insights",
          "Insights",
          "M12 18v-5.25m0 0a6.01 6.01 0 0 0 1.5-.189m-1.5.189a6.01 6.01 0 0 1-1.5-.189m3.75 7.478a12.06 12.06 0 0 1-4.5 0m3.75 2.383a14.406 14.406 0 0 1-3 0M14.25 18v-.192c0-.983.658-1.823 1.508-2.316a7.5 7.5 0 1 0-7.517 0c.85.493 1.509 1.333 1.509 2.316V18",
        ],
        [
          "alerts",
          "Alerts",
          "M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0",
        ],
        [
          "notes",
          "Activity notes",
          "M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z",
        ],
      ] as const);

  const renderWorkspace = (
    markers: NoteMarker[],
    notesEditor: ReactNode,
    selectNote: (note: NoteMarker) => void,
  ) => (
    <div
      data-theme={resolvedTheme}
      className={s.workspace}
      style={{ "--line": lineColor, "--cash": cashColor } as CSSProperties}
    >
      {statusNotice && (
        <div className={s.notice} role="status">
          {statusNotice}
        </div>
      )}
      {(statusError || integrationError) && (
        <div className={s.errorBanner} role="alert">
          <span>{statusError || integrationError}</span>
          {integrationError && !statusError ? (
            <button
              type="button"
              className={s.errorRetry}
              onClick={() => setRev((n) => n + 1)}
            >
              Retry
            </button>
          ) : null}
        </div>
      )}

      {!readOnly && settingsSection ? (
        <SiteSettings
          section={settingsSection}
          websites={websites}
          website={activeWebsite}
          theme={theme}
          primaryGoal={primaryGoal ?? ""}
          goals={allGoalNames}
          alerts={
            <Alerts
              websiteId={activeWebsite.websiteId}
              goals={nonPaymentGoals}
              timezone={timezone}
            />
          }
          navigate={navigateSettings}
          back={leaveSettings}
          onWebsiteUpdated={(updated: WebsiteRecord) => {
            setWebsites((prev) =>
              prev.map((w) =>
                w.websiteId === updated.websiteId
                  ? { ...w, ...updated, role: w.role }
                  : w,
              ),
            );
            setStatusNotice("Website settings saved");
            window.setTimeout(() => setStatusNotice(""), 2400);
          }}
          onWebsiteDeleted={(deletedId) => {
            const remaining = websites.filter((w) => w.websiteId !== deletedId);
            setWebsites(remaining);
            setSettingsSection(null);
            if (remaining.length === 0) {
              router.replace("/onboarding");
            } else {
              handleSelectWebsite(remaining[0].websiteId);
            }
          }}
          onThemeChange={(next) => void updateTheme(next)}
          onPrimaryGoalChange={(metric, goalName) => {
            setKpiError(false);
            setCandidate({ primary: metric, goal: goalName, fromSettings: true });
          }}
          open={(p) => openPanel(p)}
        />
      ) : (
        <>
          <h1 className={s.sr}>Analytics</h1>
          <Controls
            websites={websites}
            activeWebsite={{
              websiteId: activeWebsite.websiteId,
              domain: activeWebsite.domain,
              name: activeWebsite.name,
              timezone,
              currency,
            }}
            allowedHostnames={allowedHostnames}
            span={span}
            interval={activeInterval}
            compare={compare}
            filters={filters}
            pinnedPeriods={pinnedPeriods}
            suggestedFilters={suggestedFilters}
            readOnly={readOnly}
            busy={reportLoading}
            onSelectWebsite={handleSelectWebsite}
            onCreateWebsite={readOnly ? undefined : handleCreateWebsite}
            onSpan={handleSpan}
            onPeriod={handlePeriod}
            onInterval={handleInterval}
            onCompare={handleCompare}
            onFilter={handleFilter}
            onRemoveFilter={handleRemoveFilter}
            onClearFilters={handleClearFilters}
            onPinPeriod={readOnly ? undefined : (p) => void handlePinPeriod(p)}
            onRefresh={() => setRev((n) => n + 1)}
            onExport={exportSelectionCsv}
            onOpenSettings={
              readOnly ? undefined : () => navigateSettings("general")
            }
          />

          {reportLoading && (
            <div className={s.progress} role="status">
              <span className={s.sr}>Loading analytics</span>
            </div>
          )}

          <div className={s.stack}>
            {isEmpty && (
              <div className={s.waitingBanner} role="status">
                <div className={s.waitingBannerText}>
                  <span>
                    Waiting for first event on <strong>{activeWebsite.domain}</strong> — add the tracking script to your site to see live traffic and conversions.
                  </span>
                </div>
                <div className={s.waitingBannerActions}>
                  <button
                    type="button"
                    className={s.waitingBannerLink}
                    onClick={() => navigateSettings("widgets")}
                  >
                    Install tracking
                  </button>
                  <button
                    type="button"
                    className={s.waitingBannerDismiss}
                    aria-label="Dismiss waiting notice"
                    onClick={() => setWaitingDismissed(true)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              </div>
            )}

            {reportLoading && !report ? (
              <OverviewSkeleton label="Loading analytics" />
            ) : reportError && !report ? (
              <section className={s.unavailable} role="status">
                <Icon name="calendar" size={26} />
                <h2>Couldn&apos;t load report</h2>
                <p>{reportError}</p>
                <button type="button" onClick={() => setRev((n) => n + 1)}>
                  Retry
                </button>
              </section>
            ) : (
              <>
                <Chart
                  report={report}
                  website={{
                    currency,
                    timezone,
                    kpiColorScheme: palette,
                    revenueMetric: activeWebsite.revenueMetric,
                    kpi: activeWebsite.kpi ?? null,
                  }}
                  span={span}
                  interval={activeInterval}
                  compare={compare}
                  onlineCount={onlineCount}
                  selectedMetrics={selectedMetrics}
                  focusedMetric={focusedMetric}
                  primaryGoal={primaryGoal}
                  roas={roasReport}
                  selectedCampaigns={campaignIds}
                  notes={markers}
                  asOf={asOf}
                  loading={reportLoading}
                  onToggleMetric={(metric) => {
                    setSelectedMetrics((prev) => {
                      const next = new Set(prev);
                      if (next.has(metric)) {
                        if (next.size > 1) next.delete(metric);
                      } else {
                        next.add(metric);
                      }
                      return next;
                    });
                  }}
                  onFocusMetric={(metric) => setFocusedMetric(metric)}
                  onSelectNote={(note) => {
                    if (!readOnly) {
                      selectNote(note);
                      openPanel("notes");
                    }
                  }}
                  onDrill={(start, end) => {
                    const fromDate = formatDateInZone(start, timezone);
                    const throughDate = formatDateInZone(
                      Math.max(start, end - 1),
                      timezone,
                    );
                    handleSpan(clampWindow(fromDate, throughDate, timezone));
                  }}
                  onOpenLive={readOnly ? undefined : () => openPanel("live")}
                />

                <Breakdowns
                  rows={mergedRows}
                  currency={currency}
                  siteDomain={activeWebsite.domain}
                  keywordNote={keywordNote}
                  primaryGoal={primaryGoal}
                  referrerFilter={filters.referrer}
                  metaAds={
                    report && !readOnly ? (
                      <MetaCampaignPanel
                        report={report}
                        sources={roasReport}
                        currency={currency}
                        span={span}
                        filters={filters}
                        selected={campaignIds}
                        select={(ids) => {
                          setCampaignIds(ids);
                        }}
                      />
                    ) : undefined
                  }
                  siteVisitors={report?.summary.visitors}
                  siteCustomers={report?.summary.customers}
                  onFilter={handleFilter}
                />

                <Conversions
                  websiteId={activeWebsite.websiteId}
                  siteDomain={activeWebsite.domain}
                  currency={currency}
                  timezone={timezone}
                  asOf={asOf}
                  startAt={Date.parse(span.startAt)}
                  endAtExclusive={Date.parse(span.endAt)}
                  interval={reportInterval as AnalyticsInterval}
                  filters={analyticsFilters}
                  report={report}
                  funnels={funnels}
                  funnelResults={funnelResults}
                  preferencesRevision={preferencesRevision}
                  primaryGoal={primaryGoal}
                  readOnly={readOnly}
                  onFilter={handleFilter}
                  onPrimaryGoalChange={
                    readOnly
                      ? undefined
                      : (goal) => {
                          setKpiError(false);
                          setCandidate({
                            primary: goal ? "goal" : "visitors",
                            goal,
                            fromSettings: false,
                          });
                        }
                  }
                  onFunnelsSaved={
                    readOnly ? undefined : () => setRev((n) => n + 1)
                  }
                  onOpenPerson={
                    readOnly ? undefined : (target) => setPersonTarget(target)
                  }
                />

                {!readOnly && activeWebsite.showBotTraffic !== false && (
                  <Crawlers
                    websiteId={activeWebsite.websiteId}
                    span={span}
                    comparison={comparisonSpan}
                    interval={activeInterval}
                    filtered={Object.keys(filters).length > 0}
                    asOf={asOf}
                    drill={(start, end) => {
                      const fromDate = formatDateInZone(start, timezone);
                      const throughDate = formatDateInZone(
                        Math.max(start, end - 1),
                        timezone,
                      );
                      handleSpan(clampWindow(fromDate, throughDate, timezone));
                    }}
                  />
                )}

                {!readOnly && (
                  <AccountsAddon
                    websiteId={activeWebsite.websiteId}
                    span={span}
                    timezone={timezone}
                    onFilterAnalytics={handleFilter}
                    initialTarget={personTarget}
                    onClearInitialTarget={clearPersonTarget}
                  />
                )}

                {report && (
                  <div className={s.footer}>
                    <div className={s.footerMeta}>
                      <button
                        type="button"
                        onClick={() => openPanel("export")}
                      >
                        Coverage · {displayTime(asOf, timezone)} · {timezone}
                      </button>
                    </div>
                    <button type="button" onClick={exportSelectionCsv}>
                      <Icon name="download" />
                      Download selection CSV
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <nav className={s.dock} aria-label="Analytics tools">
            {dockItems.map(([key, label, d]) => (
              <button
                key={key}
                type="button"
                data-dock={key}
                aria-pressed={panel === key}
                title={label}
                aria-label={label}
                onClick={() => openPanel(panel === key ? null : key)}
              >
                <svg
                  aria-hidden="true"
                  width={22}
                  height={22}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d={d} />
                </svg>
              </button>
            ))}
          </nav>
        </>
      )}

      {candidate && (
        <Dialog
          title="Confirm #1 KPI"
          close={() => {
            if (!savingKpi) setCandidate(null);
          }}
        >
          <p>
            Use{" "}
            {candidate.primary === "goal"
              ? `${goalTitle(candidate.goal)} visitors`
              : metrics[candidate.primary]}{" "}
            as your primary dashboard metric?
          </p>
          {kpiError && (
            <p role="alert">
              Couldn&apos;t save this KPI. Check your connection and retry.
            </p>
          )}
          <button
            type="button"
            className={s.primary}
            disabled={savingKpi}
            onClick={() => void confirmKpi()}
          >
            {savingKpi ? "Saving…" : "Confirm KPI"}
          </button>
        </Dialog>
      )}

      {panel && (
        <Dialog
          title={
            {
              live: "Live visitors",
              notes: "Activity notes",
              alerts: "Alerts",
              insights: "Insights",
              export: "Coverage and exports",
            }[panel]
          }
          close={() => openPanel(null)}
          wide={panel === "live" || panel === "alerts"}
        >
          {panel === "live" && !readOnly && (
            <>
              {liveError && <p role="alert">Couldn&apos;t load live activity.</p>}
              <LiveMap
                theme={resolvedTheme}
                domain={activeWebsite.domain}
                timezone={timezone}
                result={liveSnapshot}
                minutesAgo={minutesAgo}
                onReplay={(n) => {
                  if (n !== minutesAgo) setReplaying(true);
                  setMinutesAgo(n);
                }}
                onFilter={handleFilter}
                loading={replaying}
              />
            </>
          )}

          {panel === "notes" && !readOnly && notesEditor}

          {panel === "alerts" && !readOnly && (
            <Alerts
              websiteId={activeWebsite.websiteId}
              goals={nonPaymentGoals}
              timezone={timezone}
            />
          )}

          {panel === "insights" && (
            <div className={s.form}>
              {report ? (
                <>
                  <h3>Traffic and revenue</h3>
                  {(
                    [
                      ["visitors", formatMetric(report.summary.visitors, "visitors", currency)],
                      ["sessions", formatMetric(report.summary.sessions, "sessions", currency)],
                      ["pageviews", formatMetric(report.summary.pageviews, "pageviews", currency)],
                      ["customers", formatMetric(report.summary.customers, "count", currency)],
                      ["payments", formatMetric(report.summary.payments, "count", currency)],
                      [
                        "revenue",
                        formatMinorCurrency(
                          activeWebsite.revenueMetric === "gross"
                            ? report.summary.grossMinor
                            : report.summary.netFlowMinor,
                          currency,
                        ),
                      ],
                      [
                        "conversion",
                        formatMetric(report.summary.conversionRatePercent, "conversion", currency),
                      ],
                      [
                        "rpv",
                        formatMetric(
                          report.summary.revenuePerVisitorMinor != null
                            ? minorToMajor(report.summary.revenuePerVisitorMinor, currency)
                            : report.summary.visitors > 0
                              ? minorToMajor(report.summary.netFlowMinor, currency) /
                                report.summary.visitors
                              : 0,
                          "rpv",
                          currency,
                        ),
                      ],
                      [
                        "bounce",
                        formatMetric(report.summary.bounceRatePercent, "bounce", currency),
                      ],
                      [
                        "duration",
                        formatMetric(report.summary.avgSessionDurationMs, "duration", currency),
                      ],
                    ] as Array<[string, string]>
                  ).map(([key, formatted]) => (
                    <button
                      type="button"
                      className={s.row}
                      key={key}
                      onClick={() => {
                        if (key in metrics) {
                          setFocusedMetric(key as Metric);
                        }
                        openPanel(null);
                        window.scrollTo({ top: 0 });
                      }}
                    >
                      <span>{metrics[key as Metric] ?? key}</span>
                      <strong>{formatted}</strong>
                    </button>
                  ))}

                  <h3>Top sources by revenue</h3>
                  {[...(report.breakdowns.channel ?? [])]
                    .sort((a, b) => b.revenueMinor - a.revenueMinor)
                    .slice(0, 6)
                    .map((row) => (
                      <button
                        type="button"
                        key={row.value}
                        className={s.row}
                        title={row.value}
                        onClick={() => handleFilter("channel", row.value)}
                      >
                        <span className={s.truncate}>{row.value}</span>
                        <strong>{formatMinorCurrency(row.revenueMinor, currency)}</strong>
                      </button>
                    ))}
                </>
              ) : (
                <p>No report loaded for this selection yet.</p>
              )}
            </div>
          )}

          {panel === "export" && (
            <div className={s.form}>
              <p>
                {displayTime(Date.parse(span.startAt), timezone)} –{" "}
                {displayTime(Math.min(Date.parse(span.endAt), asOf), timezone)} ·{" "}
                {timezone}
              </p>
              {report && (
                <>
                  <h3>Revenue reconciliation</h3>
                  <dl aria-label="Revenue reconciliation">
                    <div className={s.row}>
                      <dt>Gross captured</dt>
                      <dd>{formatMinorCurrency(report.summary.grossMinor, currency)}</dd>
                    </div>
                    <div className={s.row}>
                      <dt>Refunds</dt>
                      <dd>{formatMinorCurrency(report.summary.refundsMinor, currency)}</dd>
                    </div>
                    <div className={s.row}>
                      <dt>Net revenue</dt>
                      <dd>{formatMinorCurrency(report.summary.netFlowMinor, currency)}</dd>
                    </div>
                    <div className={s.row}>
                      <dt>Renewals</dt>
                      <dd>{formatMinorCurrency(report.summary.renewalMinor, currency)}</dd>
                    </div>
                  </dl>
                  <p>
                    Visitor deduplication: {report.coverage.visitorDedup}
                    {wholeDays(span) ? " · whole calendar days" : " · partial day"}
                  </p>
                </>
              )}
              <button
                type="button"
                className={s.primary}
                onClick={exportSelectionCsv}
              >
                <Icon name="download" />
                Download selection CSV
              </button>
            </div>
          )}
        </Dialog>
      )}
    </div>
  );

  return (
    <GoalPreferencesProvider
      websiteId={activeWebsite.websiteId}
      definitions={goalDefinitions}
      onDefinitionsChange={setGoalDefinitions}
      readOnly={readOnly}
    >
      {readOnly ? (
        renderWorkspace([], null, () => {})
      ) : (
        <PrivateNotes
          websiteId={activeWebsite.websiteId}
          enabled
          startAt={span.startAt}
          endAt={span.endAt}
          timezone={timezone}
          initialNotes={notes}
          githubRepo={githubRepo}
        >
          {(markers, editor, selectNote) =>
            renderWorkspace(markers, editor, selectNote)
          }
        </PrivateNotes>
      )}
    </GoalPreferencesProvider>
  );
}
