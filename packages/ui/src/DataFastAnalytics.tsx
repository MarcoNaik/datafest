"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { isAnalyticsOptedOut, setAnalyticsOptOut } from "./optOut";
import type {
  AnalyticsDashboardQuery,
  AnalyticsDashboardReport,
  AnalyticsInterval,
  BreakdownDimension,
  VisitorJourneyResult,
} from "./types";
import { DataFastChart, type ChartMetricKey } from "./Chart";
import { DataFastBreakdowns } from "./Breakdowns";
import { DataFastConversions } from "./Conversions";
import { DataFastCrawlers } from "./Crawlers";
import { Icon, countryFlag, countryName } from "./icons";
import {
  FILTER_LABELS,
  INTERVAL_LABELS,
  PERIOD_PRESETS,
  downloadCsv,
  formatCount,
  formatDurationClock,
  formatMoney,
  formatPct,
  reportToCsv,
  resolvePeriod,
  toInputDate,
  type PeriodPreset,
} from "./model";
import s from "./DataFast.module.css";

export interface DataFastNavItem {
  id: string;
  label: string;
  render: () => ReactNode;
}

export interface DataFastAnalyticsProps {
  brandName: string;
  brandShortMark: string;
  domain: string;
  currency?: string;
  defaultPeriod?: PeriodPreset;
  extraSections?: DataFastNavItem[];
  onSignOut?: () => void;
  fetchReport: (query: AnalyticsDashboardQuery) => Promise<AnalyticsDashboardReport>;
  fetchJourney: (visitorId: string) => Promise<VisitorJourneyResult | null>;
}

type DockPanel = "live" | "insights" | "settings" | "export" | null;
type OpenMenu = "site" | "period" | "interval" | "filters" | null;

const THEME_KEY = "datafast_theme_v1";

function relativeAgo(ts: number, now: number): string {
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  return `${Math.floor(sec / 60)}m ago`;
}

export function DataFastAnalytics({
  brandName,
  brandShortMark,
  domain,
  currency = "USD",
  defaultPeriod = "Today",
  extraSections = [],
  onSignOut,
  fetchReport,
  fetchJourney,
}: DataFastAnalyticsProps) {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [ignoredBrowser, setIgnoredBrowser] = useState(false);
  const [section, setSection] = useState<string>("analytics");

  const [period, setPeriod] = useState<PeriodPreset>(defaultPeriod);
  const [windowRange, setWindowRange] = useState<{
    startAtMs: number;
    endAtMs: number;
    interval: AnalyticsInterval;
  }>(() => resolvePeriod(defaultPeriod, Date.now()));
  const [customStart, setCustomStart] = useState(() => toInputDate(Date.now()));
  const [customEnd, setCustomEnd] = useState(() => toInputDate(Date.now()));
  const [compare, setCompare] = useState(false);
  const [includeTestOrders, setIncludeTestOrders] = useState(false);
  const [includeBots, setIncludeBots] = useState(false);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [selectedMetric, setSelectedMetric] = useState<ChartMetricKey>("visitors");
  const [timezone] = useState(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  });

  const [menu, setMenu] = useState<OpenMenu>(null);
  const [customMode, setCustomMode] = useState(false);
  const [filterDim, setFilterDim] = useState<BreakdownDimension>("channel");
  const [dockPanel, setDockPanel] = useState<DockPanel>(null);

  const [report, setReport] = useState<AnalyticsDashboardReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const toolbarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") setTheme(saved);
    } catch {
      // ignore
    }
    setIgnoredBrowser(isAnalyticsOptedOut());
  }, []);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setMenu(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await fetchReport({
        startAtMs: windowRange.startAtMs,
        endAtMs: windowRange.endAtMs,
        interval: windowRange.interval,
        timezone,
        compare,
        includeBots,
        includeTestOrders,
        filters: Object.keys(filters).length > 0 ? filters : undefined,
      });
      setReport(next);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load analytics.");
    } finally {
      setLoading(false);
    }
  }, [
    fetchReport,
    windowRange,
    timezone,
    compare,
    includeBots,
    includeTestOrders,
    filters,
  ]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  // Auto-refresh every 15s when Live modal is open or period === "Now"
  useEffect(() => {
    if (dockPanel !== "live" && period !== "Now") return;
    const id = window.setInterval(() => {
      if (period === "Now") {
        setWindowRange(resolvePeriod("Now", Date.now()));
      } else {
        void loadReport();
      }
    }, 15_000);
    return () => window.clearInterval(id);
  }, [dockPanel, period, loadReport]);

  // Sync URL query params like get88 (?period=today&granularity=hourly&compare=none)
  useEffect(() => {
    if (typeof window === "undefined" || section !== "analytics") return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("period", period.toLowerCase().replace(/\s+/g, "_"));
      url.searchParams.set("granularity", INTERVAL_LABELS[windowRange.interval].toLowerCase());
      url.searchParams.set("compare", compare ? "previous" : "none");
      window.history.replaceState(null, "", url.toString());
    } catch {
      // ignore
    }
  }, [period, windowRange.interval, compare, section]);

  // Keyboard shortcuts (exact get88/DataFast: N, T, Y, D, W, 3, Esc)
  useEffect(() => {
    if (section !== "analytics") return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      const k = e.key.toLowerCase();
      const map: Record<string, PeriodPreset> = {
        n: "Now",
        t: "Today",
        y: "Yesterday",
        d: "Last 24 hours",
        w: "Last 7 days",
        "3": "Last 30 days",
      };
      if (map[k]) {
        e.preventDefault();
        const nextP = map[k]!;
        setPeriod(nextP);
        setWindowRange(resolvePeriod(nextP, Date.now(), report?.firstObservedAt));
        setMenu(null);
      } else if (k === "escape") {
        setMenu(null);
        setDockPanel(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [section, report?.firstObservedAt]);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // ignore
    }
  };

  const toggleIgnore = () => {
    const next = !ignoredBrowser;
    setAnalyticsOptOut(next);
    setIgnoredBrowser(next);
  };

  const choosePeriod = (nextP: PeriodPreset) => {
    setPeriod(nextP);
    setWindowRange(
      resolvePeriod(nextP, Date.now(), report?.firstObservedAt, customStart, customEnd),
    );
    setCustomMode(false);
    setMenu(null);
  };

  const shiftWindow = (dir: -1 | 1) => {
    const span = Math.max(60_000, windowRange.endAtMs - windowRange.startAtMs);
    const nextStart = windowRange.startAtMs + dir * span;
    const nextEnd = windowRange.endAtMs + dir * span;
    if (dir === 1 && nextStart > Date.now()) return;
    setPeriod("Custom");
    setCustomStart(toInputDate(nextStart));
    setCustomEnd(toInputDate(Math.max(nextStart, nextEnd - 1)));
    setWindowRange({ ...windowRange, startAtMs: nextStart, endAtMs: nextEnd });
  };

  const toggleFilter = (key: string, value: string) => {
    setFilters((prev) => {
      if (prev[key] === value) {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      }
      return { ...prev, [key]: value };
    });
  };

  const removeFilter = (key: string) => {
    setFilters((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
  };

  const handleDrill = (startAtMs: number, endAtMs: number) => {
    const span = Math.max(60_000, endAtMs - startAtMs);
    const interval: AnalyticsInterval =
      span <= 2 * 3_600_000 ? "minute" : span <= 48 * 3_600_000 ? "hour" : "day";
    setPeriod("Custom");
    setCustomStart(toInputDate(startAtMs));
    setCustomEnd(toInputDate(Math.max(startAtMs, endAtMs - 1)));
    setWindowRange({ startAtMs, endAtMs, interval });
  };

  const periodLabel =
    period === "Custom"
      ? `${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(windowRange.startAtMs)} – ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(Math.max(windowRange.startAtMs, windowRange.endAtMs - 1))}`
      : period;

  const activeExtra = extraSections.find((item) => item.id === section);
  const filterEntries = Object.entries(filters);
  const filterOptions = report?.breakdowns[filterDim]?.slice(0, 14) ?? [];

  return (
    <div className={s.page} data-theme={theme}>
      {/* Exact get88 minimalist top navigation */}
      <header className={s.analyticsNav}>
        <a
          href="#analytics"
          className={s.brandLink}
          onClick={(e) => {
            e.preventDefault();
            setSection("analytics");
          }}
        >
          <span className={s.brandBars} aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          {brandName}
        </a>

        <nav className={s.navLinks} aria-label="Admin sections">
          <button
            type="button"
            className={s.navLink}
            aria-current={section === "analytics" ? "page" : undefined}
            onClick={() => setSection("analytics")}
          >
            Analytics
          </button>
          {extraSections.map((item) => (
            <button
              key={item.id}
              type="button"
              className={s.navLink}
              aria-current={section === item.id ? "page" : undefined}
              onClick={() => setSection(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className={s.navRight}>
          <button
            type="button"
            className={s.themeToggle}
            onClick={toggleTheme}
            aria-label="Toggle light or dark theme"
            title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
          </button>
          {onSignOut ? (
            <button type="button" className={s.signOutBtn} onClick={onSignOut}>
              Sign out
            </button>
          ) : null}
        </div>
      </header>

      {activeExtra ? (
        activeExtra.render()
      ) : (
        <>
          {/* Exact get88 6-control compact toolbar */}
          <div className={s.controls} ref={toolbarRef}>
            <div className={s.toolbar}>
              {/* 1. Site + Gear cluster */}
              <div className={s.anchor}>
                <div className={s.cluster}>
                  <button
                    type="button"
                    aria-expanded={menu === "site"}
                    onClick={() => setMenu(menu === "site" ? null : "site")}
                  >
                    <span className={s.siteMark}>{brandShortMark}</span>
                    {filters.hostname ?? domain}
                    <Icon name="down" size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="Analytics settings"
                    title="Settings & exclusions"
                    onClick={() => {
                      setMenu(null);
                      setDockPanel("settings");
                    }}
                  >
                    <Icon name="gear" size={15} />
                  </button>
                </div>

                {menu === "site" ? (
                  <div className={s.pop}>
                    <small>Website</small>
                    <button
                      type="button"
                      className={s.popBtn}
                      aria-pressed={!filters.hostname}
                      onClick={() => {
                        removeFilter("hostname");
                        setMenu(null);
                      }}
                    >
                      <span>All hosts ({domain})</span>
                      {!filters.hostname ? <Icon name="check" size={14} /> : null}
                    </button>
                    {(report?.breakdowns.hostname ?? []).slice(0, 6).map((h) => (
                      <button
                        key={h.value}
                        type="button"
                        className={s.popBtn}
                        aria-pressed={filters.hostname === h.value}
                        onClick={() => {
                          toggleFilter("hostname", h.value);
                          setMenu(null);
                        }}
                      >
                        <span>{h.value}</span>
                        <span style={{ opacity: 0.6, fontSize: 12 }}>{formatCount(h.visitors)}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              {/* 2. Period cluster (< Today ▾ >) */}
              <div className={s.anchor}>
                <div className={s.cluster}>
                  <button
                    type="button"
                    aria-label="Previous period"
                    disabled={period === "All time"}
                    onClick={() => shiftWindow(-1)}
                  >
                    <Icon name="left" size={15} />
                  </button>
                  <button
                    type="button"
                    aria-expanded={menu === "period"}
                    onClick={() => {
                      setCustomMode(false);
                      setMenu(menu === "period" ? null : "period");
                    }}
                  >
                    {periodLabel}
                    <Icon name="down" size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="Next period"
                    disabled={windowRange.endAtMs >= Date.now()}
                    onClick={() => shiftWindow(1)}
                  >
                    <Icon name="right" size={15} />
                  </button>
                </div>

                {menu === "period" ? (
                  <div className={s.pop}>
                    {customMode ? (
                      <form
                        style={{ display: "grid", gap: 8, padding: 8 }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          choosePeriod("Custom");
                        }}
                      >
                        <label style={{ display: "grid", gap: 3, fontSize: 12, color: "var(--text-muted)" }}>
                          From
                          <input
                            type="date"
                            className={s.gateInput}
                            style={{ height: 32 }}
                            value={customStart}
                            onChange={(e) => setCustomStart(e.target.value)}
                          />
                        </label>
                        <label style={{ display: "grid", gap: 3, fontSize: 12, color: "var(--text-muted)" }}>
                          Through
                          <input
                            type="date"
                            className={s.gateInput}
                            style={{ height: 32 }}
                            value={customEnd}
                            onChange={(e) => setCustomEnd(e.target.value)}
                          />
                        </label>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            type="button"
                            className={s.secondaryBtn}
                            onClick={() => setCustomMode(false)}
                          >
                            Back
                          </button>
                          <button type="submit" className={s.primaryBtn} style={{ flex: 1 }}>
                            Apply
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <small>
                          Current time:{" "}
                          {new Intl.DateTimeFormat("en-US", {
                            timeZone: timezone,
                            hour: "numeric",
                            minute: "2-digit",
                          }).format(Date.now())}
                        </small>
                        {PERIOD_PRESETS.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className={s.popBtn}
                            aria-pressed={period === p.id}
                            onClick={() => choosePeriod(p.id)}
                          >
                            <span>
                              {p.label}
                              {p.id === "Now" ? <i className={s.dot} /> : null}
                            </span>
                            {p.shortcut ? <kbd>{p.shortcut}</kbd> : null}
                          </button>
                        ))}
                        <div className={s.popDivider} />
                        <button
                          type="button"
                          className={s.popBtn}
                          onClick={() => setCustomMode(true)}
                        >
                          <span>Custom</span>
                          <Icon name="calendar" size={14} />
                        </button>
                      </>
                    )}
                  </div>
                ) : null}
              </div>

              {/* 3. Dashed Compare button */}
              <button
                type="button"
                className={s.compareBtn}
                aria-pressed={compare}
                onClick={() => setCompare((c) => !c)}
              >
                <Icon name="compare" size={14} />
                {compare ? "vs Previous period" : "Compare"}
                {compare ? <Icon name="close" size={12} /> : null}
              </button>

              {/* 4. Interval dropdown */}
              {period !== "Now" ? (
                <div className={s.anchor}>
                  <button
                    type="button"
                    className={s.toolBtn}
                    aria-expanded={menu === "interval"}
                    onClick={() => setMenu(menu === "interval" ? null : "interval")}
                  >
                    {INTERVAL_LABELS[windowRange.interval]}
                    <Icon name="down" size={14} />
                  </button>
                  {menu === "interval" ? (
                    <div className={s.pop} style={{ minWidth: 145 }}>
                      {(["minute", "hour", "day", "week", "month"] as AnalyticsInterval[]).map(
                        (intv) => (
                          <button
                            key={intv}
                            type="button"
                            className={s.popBtn}
                            aria-pressed={windowRange.interval === intv}
                            onClick={() => {
                              setWindowRange((prev) => ({ ...prev, interval: intv }));
                              setMenu(null);
                            }}
                          >
                            <span>{INTERVAL_LABELS[intv]}</span>
                            {windowRange.interval === intv ? <Icon name="check" size={14} /> : null}
                          </button>
                        ),
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 5. Filter icon button */}
              <div className={s.anchor}>
                <button
                  type="button"
                  className={`${s.toolBtn} ${s.toolIconBtn}`}
                  aria-label="Add filter"
                  title="Filter"
                  aria-expanded={menu === "filters"}
                  onClick={() => setMenu(menu === "filters" ? null : "filters")}
                >
                  <Icon name="filter" size={15} />
                </button>
                {menu === "filters" ? (
                  <div className={s.pop} style={{ minWidth: 260 }}>
                    <small>Filter by dimension</small>
                    <div style={{ padding: "6px 6px 4px" }}>
                      <select
                        className={s.gateInput}
                        style={{ height: 32 }}
                        value={filterDim}
                        onChange={(e) => setFilterDim(e.target.value as BreakdownDimension)}
                      >
                        {(
                          [
                            ["channel", "Channel"],
                            ["utmCampaign", "Campaign"],
                            ["utmContent", "Ad / Content"],
                            ["utmSource", "UTM Source"],
                            ["referrer", "Referrer"],
                            ["path", "Page"],
                            ["country", "Country"],
                            ["browser", "Browser"],
                            ["os", "OS"],
                            ["device", "Device"],
                          ] as Array<[BreakdownDimension, string]>
                        ).map(([k, lbl]) => (
                          <option key={k} value={k}>
                            {lbl}
                          </option>
                        ))}
                      </select>
                    </div>
                    {filterOptions.length === 0 ? (
                      <div style={{ padding: "8px 10px", fontSize: 12.5, color: "var(--text-muted)" }}>
                        No values in current period
                      </div>
                    ) : (
                      filterOptions.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={s.popBtn}
                          aria-pressed={filters[filterDim] === opt.value}
                          onClick={() => {
                            toggleFilter(filterDim, opt.value);
                            setMenu(null);
                          }}
                        >
                          <span>
                            {filterDim === "country"
                              ? `${countryFlag(opt.value) ?? ""} ${countryName(opt.value)}`
                              : opt.value}
                          </span>
                          <span style={{ opacity: 0.6, fontSize: 12 }}>{formatCount(opt.visitors)}</span>
                        </button>
                      ))
                    )}
                  </div>
                ) : null}
              </div>

              {/* 6. Refresh icon button */}
              <button
                type="button"
                className={`${s.toolBtn} ${s.toolIconBtn}`}
                aria-label="Refresh"
                title="Refresh"
                disabled={loading}
                onClick={() => void loadReport()}
              >
                <span className={loading ? s.spin : undefined}>
                  <Icon name="refresh" size={15} />
                </span>
              </button>
            </div>

            {/* Active cross-filter chips */}
            {filterEntries.length > 0 ? (
              <div className={s.chips}>
                {filterEntries.map(([k, v]) => (
                  <button
                    key={k}
                    type="button"
                    className={s.chipBtn}
                    onClick={() => removeFilter(k)}
                  >
                    <span>
                      {FILTER_LABELS[k] ?? k} ·{" "}
                      {k === "country" ? `${countryFlag(v) ?? ""} ${countryName(v)}` : v}
                    </span>
                    <Icon name="close" size={13} />
                  </button>
                ))}
                <button
                  type="button"
                  className={s.chipBtn}
                  onClick={() => setFilters({})}
                >
                  Clear
                </button>
              </div>
            ) : null}
          </div>

          {error ? (
            <div className={s.overview} style={{ color: "var(--loss)", marginBottom: 16 }}>
              {error}
            </div>
          ) : null}

          {report ? (
            <div className={s.stack} aria-busy={loading}>
              <DataFastChart
                report={report}
                currency={currency}
                selected={selectedMetric}
                onSelect={setSelectedMetric}
                compare={compare}
                onOpenLive={() => setDockPanel("live")}
                onDrill={handleDrill}
              />

              <DataFastBreakdowns
                breakdowns={report.breakdowns}
                siteVisitors={report.totals.visitors}
                currency={currency}
                compare={compare}
                onFilter={toggleFilter}
              />

              <DataFastConversions
                report={report}
                currency={currency}
                loadJourney={fetchJourney}
                onFilterGoal={(goal) => toggleFilter("goal", goal)}
              />

              <DataFastCrawlers report={report} />

              <footer className={s.footer}>
                <button type="button" onClick={() => setDockPanel("export")}>
                  Coverage ·{" "}
                  {new Intl.DateTimeFormat("en-US", {
                    timeZone: timezone,
                    dateStyle: "medium",
                    timeStyle: "short",
                  }).format(report.asOf)}{" "}
                  · {timezone}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv(
                      `${domain}-analytics-${toInputDate(windowRange.startAtMs)}.csv`,
                      reportToCsv(report),
                    )
                  }
                >
                  <Icon name="download" size={14} /> Download selection CSV
                </button>
              </footer>
            </div>
          ) : (
            <div className={s.overview} style={{ minHeight: 440, display: "grid", placeItems: "center", color: "var(--text-muted)" }}>
              Loading analytics…
            </div>
          )}

          {/* Exact get88 centered 4-icon floating bottom dock */}
          <nav className={s.dock} aria-label="Analytics tools">
            <button
              type="button"
              data-dock="live"
              aria-pressed={dockPanel === "live"}
              title="Live visitors"
              aria-label="Live visitors"
              onClick={() => setDockPanel(dockPanel === "live" ? null : "live")}
            >
              <Icon name="globe" size={20} />
            </button>
            <button
              type="button"
              data-dock="insights"
              aria-pressed={dockPanel === "insights"}
              title="Insights"
              aria-label="Insights"
              onClick={() => setDockPanel(dockPanel === "insights" ? null : "insights")}
            >
              <Icon name="insights" size={20} />
            </button>
            <button
              type="button"
              data-dock="settings"
              aria-pressed={dockPanel === "settings"}
              title="Settings & Exclusions"
              aria-label="Settings & Exclusions"
              onClick={() => setDockPanel(dockPanel === "settings" ? null : "settings")}
            >
              <Icon name="bell" size={20} />
            </button>
            <button
              type="button"
              data-dock="export"
              aria-pressed={dockPanel === "export"}
              title="Coverage & Exports"
              aria-label="Coverage & Exports"
              onClick={() => setDockPanel(dockPanel === "export" ? null : "export")}
            >
              <Icon name="note" size={20} />
            </button>
          </nav>

          {/* Dock Modals */}
          {dockPanel && report ? (
            <div
              className={s.backdrop}
              role="dialog"
              aria-modal="true"
              onClick={(e) => {
                if (e.target === e.currentTarget) setDockPanel(null);
              }}
            >
              <div className={`${s.modal} ${dockPanel === "live" ? s.modalWide : ""}`}>
                <div className={s.modalHeader}>
                  <h2>
                    {
                      {
                        live: `Live visitors (${report.onlineVisitors} online)`,
                        insights: "Insights",
                        settings: "Analytics settings & exclusions",
                        export: "Coverage & exports",
                      }[dockPanel]
                    }
                  </h2>
                  <button
                    type="button"
                    className={s.themeToggle}
                    aria-label="Close"
                    onClick={() => setDockPanel(null)}
                  >
                    <Icon name="close" size={16} />
                  </button>
                </div>

                <div className={s.modalBody}>
                  {dockPanel === "live" ? (
                    report.liveVisitors.length === 0 ? (
                      <div className={s.empty}>
                        No visitors active in the last 15 minutes. Auto-refreshes every 15s.
                      </div>
                    ) : (
                      report.liveVisitors.map((lv) => (
                        <div
                          key={lv.visitorId}
                          style={{
                            padding: 12,
                            borderRadius: 10,
                            background: "var(--surface-2)",
                            boxShadow: "0 0 0 1px var(--hairline)",
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 12,
                          }}
                        >
                          <div>
                            <strong style={{ color: "var(--text-strong)" }}>
                              {lv.country ? `${countryFlag(lv.country) ?? ""} ` : ""}
                              {lv.city ? `${lv.city}, ` : ""}
                              {lv.country ? countryName(lv.country) : "Unknown location"}
                            </strong>
                            <div style={{ fontSize: 12.5, color: "var(--text-muted)", marginTop: 2 }}>
                              {lv.currentPath} · {lv.channel}
                              {lv.utmCampaign ? ` · ${lv.utmCampaign}` : ""}
                              {lv.device ? ` · ${lv.device}` : ""}
                              {lv.browser ? ` · ${lv.browser}` : ""}
                            </div>
                          </div>
                          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--gain)" }}>
                            {relativeAgo(lv.lastSeenAt, report.asOf)}
                          </span>
                        </div>
                      ))
                    )
                  ) : null}

                  {dockPanel === "insights" ? (
                    <div style={{ display: "grid", gap: 8 }}>
                      {(
                        [
                          ["Visitors", formatCount(report.totals.visitors)],
                          ["Sessions", formatCount(report.totals.sessions)],
                          ["Pageviews", formatCount(report.totals.pageviews)],
                          ["Paid orders", formatCount(report.totals.payments)],
                          ["Revenue", formatMoney(report.totals.revenueCents, currency)],
                          ["Est. gross profit", formatMoney(report.totals.grossProfitCents, currency)],
                          ["Conversion rate", formatPct(report.totals.conversionRate)],
                          ["Bounce rate", formatPct(report.totals.bounceRate)],
                          ["Avg. session time", formatDurationClock(report.totals.avgSessionDurationMs)],
                        ] as const
                      ).map(([label, val]) => (
                        <div
                          key={label}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            padding: "8px 10px",
                            borderRadius: 8,
                            background: "var(--surface-2)",
                          }}
                        >
                          <span style={{ color: "var(--text-muted)" }}>{label}</span>
                          <strong style={{ color: "var(--text-strong)" }}>{val}</strong>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {dockPanel === "settings" ? (
                    <div style={{ display: "grid", gap: 10 }}>
                      <label
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          padding: 12,
                          borderRadius: 10,
                          background: "var(--surface-2)",
                          cursor: "pointer",
                        }}
                      >
                        <div>
                          <strong style={{ color: "var(--text-strong)" }}>Exclude this browser</strong>
                          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                            Sets <code>localStorage.datafast_ignore=true</code> so your own visits aren’t tracked.
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={ignoredBrowser}
                          onChange={toggleIgnore}
                        />
                      </label>

                      <label
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          padding: 12,
                          borderRadius: 10,
                          background: "var(--surface-2)",
                          cursor: "pointer",
                        }}
                      >
                        <div>
                          <strong style={{ color: "var(--text-strong)" }}>Include test orders</strong>
                          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                            Show E2E test orders (e.g. <code>fn_e2e_stripe</code>) in revenue metrics.
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={includeTestOrders}
                          onChange={(e) => setIncludeTestOrders(e.target.checked)}
                        />
                      </label>

                      <label
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          padding: 12,
                          borderRadius: 10,
                          background: "var(--surface-2)",
                          cursor: "pointer",
                        }}
                      >
                        <div>
                          <strong style={{ color: "var(--text-strong)" }}>Include bot traffic in main chart</strong>
                          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                            Detected bots ({formatCount(report.botSummary.totalEvents)} hits) are shown separately in the Crawlers card by default.
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={includeBots}
                          onChange={(e) => setIncludeBots(e.target.checked)}
                        />
                      </label>
                    </div>
                  ) : null}

                  {dockPanel === "export" ? (
                    <div style={{ display: "grid", gap: 10 }}>
                      <p style={{ margin: 0, color: "var(--text-muted)", fontSize: 13 }}>
                        Active period: {new Date(report.startAtMs).toLocaleString()} –{" "}
                        {new Date(report.endAtMs).toLocaleString()} ({timezone})
                      </p>
                      <p style={{ margin: 0, color: "var(--text-muted)", fontSize: 13 }}>
                        First recorded event:{" "}
                        {report.firstObservedAt
                          ? new Date(report.firstObservedAt).toLocaleString()
                          : "—"}
                      </p>
                      <button
                        type="button"
                        className={s.primaryBtn}
                        onClick={() =>
                          downloadCsv(
                            `${domain}-analytics-${toInputDate(windowRange.startAtMs)}.csv`,
                            reportToCsv(report),
                          )
                        }
                      >
                        <Icon name="download" size={15} /> Download selection CSV
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
