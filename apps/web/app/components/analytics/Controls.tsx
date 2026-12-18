"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  PERIODS,
  type Period,
  type WebsiteWithRole,
} from "@datafest/core";
import {
  clampWindow,
  shiftWindow,
  windowIntervals,
  type CompareKind,
  type ExploreInterval,
  type WindowSpec,
} from "./dashboardModel";
import { formatFilterChipValue } from "./filteredHistory";
import s from "./Dashboard.module.css";

export type IconName =
  | "left"
  | "right"
  | "down"
  | "close"
  | "search"
  | "sliders"
  | "download"
  | "refresh"
  | "plus"
  | "settings"
  | "bot"
  | "globe"
  | "note"
  | "calendar"
  | "filter"
  | "compare"
  | "check"
  | "sparkles"
  | "bell"
  | "pin"
  | "host"
  | "live";

export function Icon({
  name,
  size = 14,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={{ flexShrink: 0 }}
    >
      {name === "left" && <path d="m15 18-6-6 6-6" />}
      {name === "right" && <path d="m9 18 6-6-6-6" />}
      {name === "down" && <path d="m6 9 6 6 6-6" />}
      {name === "close" && (
        <>
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </>
      )}
      {name === "search" && (
        <>
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </>
      )}
      {name === "sliders" && (
        <>
          <line x1="4" x2="4" y1="21" y2="14" />
          <line x1="4" x2="4" y1="10" y2="3" />
          <line x1="12" x2="12" y1="21" y2="12" />
          <line x1="12" x2="12" y1="8" y2="3" />
          <line x1="20" x2="20" y1="21" y2="16" />
          <line x1="20" x2="20" y1="12" y2="3" />
          <line x1="2" x2="6" y1="14" y2="14" />
          <line x1="10" x2="14" y1="8" y2="8" />
          <line x1="18" x2="22" y1="16" y2="16" />
        </>
      )}
      {name === "download" && (
        <>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" x2="12" y1="15" y2="3" />
        </>
      )}
      {name === "refresh" && (
        <>
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
          <path d="M21 3v5h-5" />
        </>
      )}
      {name === "plus" && (
        <>
          <path d="M5 12h14" />
          <path d="M12 5v14" />
        </>
      )}
      {name === "settings" && (
        <>
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
      {name === "bot" && (
        <>
          <path d="M12 8V4H8" />
          <rect width="16" height="12" x="4" y="8" rx="2" />
          <path d="M2 14h2" />
          <path d="M20 14h2" />
          <path d="M15 13v2" />
          <path d="M9 13v2" />
        </>
      )}
      {name === "globe" && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
          <path d="M2 12h20" />
        </>
      )}
      {name === "note" && (
        <>
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4" />
          <path d="M8 13h8" />
          <path d="M8 17h6" />
        </>
      )}
      {name === "calendar" && (
        <>
          <path d="M8 2v4" />
          <path d="M16 2v4" />
          <rect width="18" height="18" x="3" y="4" rx="2" />
          <path d="M3 10h18" />
        </>
      )}
      {name === "filter" && <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />}
      {name === "compare" && (
        <>
          <path d="M16 3h5v5" />
          <path d="M8 3H3v5" />
          <path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3" />
          <path d="m15 9 6-6" />
        </>
      )}
      {name === "check" && <path d="M20 6 9 17l-5-5" />}
      {name === "sparkles" && (
        <>
          <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
        </>
      )}
      {name === "bell" && (
        <>
          <path d="M10.268 21a2 2 0 0 0 3.464 0" />
          <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
        </>
      )}
      {name === "pin" && (
        <>
          <path d="M12 17v5" />
          <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
        </>
      )}
      {name === "host" && (
        <>
          <rect width="20" height="8" x="2" y="2" rx="2" ry="2" />
          <rect width="20" height="8" x="2" y="14" rx="2" ry="2" />
          <line x1="6" x2="6.01" y1="6" y2="6" />
          <line x1="6" x2="6.01" y1="18" y2="18" />
        </>
      )}
      {name === "live" && (
        <>
          <circle cx="12" cy="12" r="2" />
          <path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14" />
        </>
      )}
    </svg>
  );
}

const COMPARE_LABELS: Record<CompareKind, string> = {
  none: "Compare",
  previous: "Previous period",
  year: "Previous year",
  custom: "Previous period",
};

const INTERVAL_LABELS: Record<ExploreInterval, string> = {
  minute: "Minute",
  hour: "Hourly",
  day: "Daily",
  week: "Weekly",
  month: "Monthly",
};

const QUICK_FILTER_FIELDS = [
  { key: "country", label: "Country" },
  { key: "channel", label: "Channel" },
  { key: "referrer", label: "Referrer" },
  { key: "page", label: "Page" },
  { key: "goal", label: "Goal" },
  { key: "device", label: "Device" },
  { key: "browser", label: "Browser" },
  { key: "os", label: "OS" },
  { key: "campaign", label: "Campaign" },
  { key: "hostname", label: "Hostname" },
];

export function Controls({
  websites,
  activeWebsite,
  allowedHostnames,
  span,
  interval,
  compare,
  filters,
  pinnedPeriods,
  suggestedFilters = [],
  readOnly = false,
  busy = false,
  onSelectWebsite,
  onCreateWebsite,
  onSpan,
  onPeriod,
  onInterval,
  onCompare,
  onFilter,
  onRemoveFilter,
  onClearFilters,
  onPinPeriod,
  onRefresh,
  onExport,
  onOpenSettings,
}: {
  websites: WebsiteWithRole[];
  activeWebsite: { websiteId: string; domain: string; name?: string | null; timezone: string; currency: string };
  allowedHostnames: string[];
  span: WindowSpec;
  interval: ExploreInterval;
  compare: CompareKind;
  filters: Record<string, string>;
  pinnedPeriods: Period[];
  suggestedFilters?: Array<{ key: string; label: string; value: string }>;
  readOnly?: boolean;
  busy?: boolean;
  onSelectWebsite: (websiteId: string) => void;
  onCreateWebsite?: (input: { domain: string; name?: string; timezone: string; currency: string }) => Promise<void>;
  onSpan: (next: WindowSpec) => void;
  onPeriod: (period: Period) => void;
  onInterval: (next: ExploreInterval) => void;
  onCompare: (next: CompareKind) => void;
  onFilter: (key: string, value: string) => void;
  onRemoveFilter: (key: string) => void;
  onClearFilters: () => void;
  onPinPeriod?: (period: Period) => void;
  onRefresh?: () => void;
  onExport?: () => void;
  onOpenSettings?: () => void;
}) {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [customRangeMode, setCustomRangeMode] = useState(false);
  const [customFrom, setCustomFrom] = useState(span.from);
  const [customThrough, setCustomThrough] = useState(span.through);
  const [addSiteOpen, setAddSiteOpen] = useState(false);
  const [newDomain, setNewDomain] = useState("");
  const [newName, setNewName] = useState("");
  const [newTz, setNewTz] = useState(DEFAULT_TIMEZONE);
  const [newCurrency, setNewCurrency] = useState(DEFAULT_CURRENCY);
  const [creatingSite, setCreatingSite] = useState(false);
  const [createError, setCreateError] = useState("");
  const [filterField, setFilterField] = useState<string | null>(null);
  const [filterValueDraft, setFilterValueDraft] = useState("");

  const containerRef = useRef<HTMLDivElement>(null);
  const addDialogRef = useRef<HTMLDialogElement>(null);
  const addFormId = useId();

  useEffect(() => {
    setCustomFrom(span.from);
    setCustomThrough(span.through);
  }, [span.from, span.through]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpenMenu(null);
        setCustomRangeMode(false);
        setFilterField(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenMenu(null);
        setCustomRangeMode(false);
        setFilterField(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  useEffect(() => {
    const dialog = addDialogRef.current;
    if (!dialog) return;
    if (addSiteOpen && !dialog.open) dialog.showModal();
    if (!addSiteOpen && dialog.open) dialog.close();
  }, [addSiteOpen]);

  const intervals = windowIntervals(span);
  const activeFilterEntries = Object.entries(filters).filter(([, value]) => Boolean(value));
  const toggleMenu = (name: string) => {
    setOpenMenu((prev) => (prev === name ? null : name));
    setCustomRangeMode(false);
    setFilterField(null);
    setFilterValueDraft("");
  };

  const handleCustomSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!customFrom || !customThrough) return;
    onSpan(clampWindow(customFrom, customThrough, span.timezone));
    setOpenMenu(null);
    setCustomRangeMode(false);
  };

  const handleAddWebsite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!onCreateWebsite || creatingSite) return;
    const cleanedDomain = newDomain.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0] ?? "";
    if (!cleanedDomain) {
      setCreateError("Enter a domain name.");
      return;
    }
    setCreatingSite(true);
    setCreateError("");
    try {
      await onCreateWebsite({
        domain: cleanedDomain,
        name: newName.trim() || undefined,
        timezone: newTz,
        currency: newCurrency,
      });
      setAddSiteOpen(false);
      setNewDomain("");
      setNewName("");
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Could not add website.");
    } finally {
      setCreatingSite(false);
    }
  };

  const activeHostFilter = filters.hostname;
  const hostOptions = [...new Set([activeWebsite.domain, ...allowedHostnames].filter(Boolean))];

  return (
    <section ref={containerRef} className={s.controls} aria-label="Dashboard controls">
      <div className={s.toolbar}>
        <div className={s.anchor} data-menu="site">
          <div className={s.cluster}>
            <button
              type="button"
              className={readOnly && websites.length <= 1 ? s.siteStatic : undefined}
              aria-expanded={openMenu === "site"}
              aria-label={`Active website ${activeWebsite.domain}`}
              onClick={() => !readOnly && websites.length > 0 && toggleMenu("site")}
              disabled={readOnly && websites.length <= 1}
            >
              <span className={s.siteMark} aria-hidden="true">
                <svg width={14} height={14} viewBox="0 0 14 14">
                  <rect x="0.5" y="7.5" width="3.2" height="6" rx="1.6" fill="#e78468" />
                  <rect x="5.4" y="4.2" width="3.2" height="9.3" rx="1.6" fill="#f0c3b3" />
                  <rect x="10.3" y="1" width="3.2" height="12.5" rx="1.6" fill="#e78468" />
                </svg>
              </span>
              <span className={s.truncate}>{activeWebsite.domain}</span>
              {!readOnly && <Icon name="down" size={14} />}
            </button>
            {!readOnly && onOpenSettings ? (
              <button
                type="button"
                aria-label="Analytics settings"
                title="Website settings"
                onClick={onOpenSettings}
              >
                <Icon name="settings" size={14} />
              </button>
            ) : null}
          </div>
          {openMenu === "site" && !readOnly ? (
            <div className={s.pop} role="menu" aria-label="Switch website">
              <small>Websites ({websites.length})</small>
              {websites.map((site) => (
                <button
                  key={site.websiteId}
                  type="button"
                  role="menuitemradio"
                  aria-checked={site.websiteId === activeWebsite.websiteId}
                  aria-pressed={site.websiteId === activeWebsite.websiteId}
                  onClick={() => {
                    onSelectWebsite(site.websiteId);
                    setOpenMenu(null);
                  }}
                >
                  <span className={s.truncate}>{site.domain}</span>
                  {site.websiteId === activeWebsite.websiteId ? (
                    <Icon name="check" size={13} />
                  ) : null}
                </button>
              ))}
              {onCreateWebsite ? (
                <button
                  type="button"
                  className={s.endItem}
                  onClick={() => {
                    setOpenMenu(null);
                    setAddSiteOpen(true);
                  }}
                >
                  <Icon name="plus" size={13} />
                  Add website
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className={s.anchor}>
          <div className={s.cluster}>
            <button
              type="button"
              aria-label="Previous period"
              title="Previous period"
              onClick={() => onSpan(shiftWindow(span, -1))}
            >
              <Icon name="left" size={14} />
            </button>
            <button
              type="button"
              aria-expanded={openMenu === "period"}
              onClick={() => toggleMenu("period")}
            >
              <Icon name="calendar" size={14} />
              <span className={s.truncate}>
                {span.period === "Custom" ? `${span.from} – ${span.through}` : span.period}
              </span>
              <Icon name="down" size={14} />
            </button>
            <button
              type="button"
              aria-label="Next period"
              title="Next period"
              onClick={() => onSpan(shiftWindow(span, 1))}
            >
              <Icon name="right" size={14} />
            </button>
          </div>
          {openMenu === "period" ? (
            <div className={s.pop} data-name="period" role="dialog" aria-label="Select date range">
              {customRangeMode ? (
                <form className={s.dateGrid} onSubmit={handleCustomSubmit}>
                  <small>Custom dates ({span.timezone})</small>
                  <label>
                    From
                    <input
                      type="date"
                      value={customFrom}
                      max={customThrough}
                      required
                      onChange={(event) => setCustomFrom(event.target.value)}
                    />
                  </label>
                  <label>
                    Through
                    <input
                      type="date"
                      value={customThrough}
                      min={customFrom}
                      required
                      onChange={(event) => setCustomThrough(event.target.value)}
                    />
                  </label>
                  <div className={s.dateActions}>
                    <button type="submit" className={s.primary}>
                      Apply range
                    </button>
                    <button type="button" onClick={() => setCustomRangeMode(false)}>
                      Back to presets
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <small>{span.timezone}</small>
                  {PERIODS.map((period) => {
                    const isPinned = pinnedPeriods.includes(period);
                    const active = span.period === period;
                    return (
                      <div key={period} className={s.periodRow}>
                        <button
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            if (period === "Custom") {
                              setCustomRangeMode(true);
                            } else {
                              onPeriod(period);
                              setOpenMenu(null);
                            }
                          }}
                        >
                          <span>{period}</span>
                        </button>
                        {onPinPeriod && period !== "Custom" && !readOnly ? (
                          <button
                            type="button"
                            className={s.periodPin}
                            aria-label={isPinned ? `Unpin ${period}` : `Pin ${period}`}
                            title={isPinned ? "Unpin quick preset" : "Pin quick preset"}
                            onClick={(event) => {
                              event.stopPropagation();
                              onPinPeriod(period);
                            }}
                          >
                            <Icon name="pin" size={12} />
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          ) : null}
        </div>

        <div className={`${s.inline} ${s.extraControls}`}>
          <div className={s.anchor}>
            <button
              type="button"
              className={s.compare}
              aria-pressed={compare !== "none"}
              aria-expanded={openMenu === "compare"}
              onClick={() => toggleMenu("compare")}
            >
              <Icon name={compare === "none" ? "plus" : "compare"} size={13} />
              <span>
                {compare === "none" ? "Compare" : `vs ${COMPARE_LABELS[compare]}`}
              </span>
            </button>
            {openMenu === "compare" ? (
              <div className={s.pop} role="menu" aria-label="Comparison period">
                <small>Compare against</small>
                {(["none", "previous", "year"] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={compare === kind}
                    onClick={() => {
                      onCompare(kind);
                      setOpenMenu(null);
                    }}
                  >
                    <span>{kind === "none" ? "No comparison" : COMPARE_LABELS[kind]}</span>
                    {compare === kind ? <Icon name="check" size={13} /> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className={s.anchor}>
            <button
              type="button"
              aria-label="Chart frequency"
              aria-expanded={openMenu === "interval"}
              onClick={() => toggleMenu("interval")}
            >
              <span>{INTERVAL_LABELS[interval]}</span>
              <Icon name="down" size={13} />
            </button>
            {openMenu === "interval" ? (
              <div className={s.pop} data-name="interval" role="menu" aria-label="Chart frequency">
                <small>Interval</small>
                {intervals.map((item) => (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={interval === item}
                    onClick={() => {
                      onInterval(item);
                      setOpenMenu(null);
                    }}
                  >
                    <span>{INTERVAL_LABELS[item]}</span>
                    {interval === item ? <Icon name="check" size={13} /> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {hostOptions.length > 1 ? (
            <div className={s.anchor}>
              <button
                type="button"
                aria-label="Hostname selector"
                aria-expanded={openMenu === "hostname"}
                onClick={() => toggleMenu("hostname")}
              >
                <Icon name="host" size={13} />
                <span className={s.truncate}>{activeHostFilter || "All hostnames"}</span>
                <Icon name="down" size={13} />
              </button>
              {openMenu === "hostname" ? (
                <div className={s.pop} role="menu" aria-label="Filter by hostname">
                  <small>Hostname</small>
                  <button
                    type="button"
                    aria-pressed={!activeHostFilter}
                    onClick={() => {
                      onRemoveFilter("hostname");
                      setOpenMenu(null);
                    }}
                  >
                    <span>All hostnames</span>
                  </button>
                  {hostOptions.map((host) => (
                    <button
                      key={host}
                      type="button"
                      aria-pressed={activeHostFilter === host}
                      onClick={() => {
                        onFilter("hostname", host);
                        setOpenMenu(null);
                      }}
                    >
                      <span className={s.truncate}>{host}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className={s.anchor}>
            <button
              type="button"
              aria-label="Filters and segments"
              title="Add filter"
              aria-expanded={openMenu === "filters"}
              onClick={() => toggleMenu("filters")}
            >
              <Icon name="filter" size={14} />
            </button>
            {openMenu === "filters" ? (
              <div className={s.pop} data-name="filters" role="dialog" aria-label="Filters">
                {filterField ? (
                  <form
                    className={s.form}
                    onSubmit={(event) => {
                      event.preventDefault();
                      const val = filterValueDraft.trim();
                      if (val) {
                        onFilter(filterField, val);
                        setOpenMenu(null);
                        setFilterField(null);
                      }
                    }}
                  >
                    <button
                      type="button"
                      className={s.filterBack}
                      onClick={() => setFilterField(null)}
                    >
                      <Icon name="left" size={13} />
                      {QUICK_FILTER_FIELDS.find((f) => f.key === filterField)?.label ?? filterField}
                    </button>
                    <label>
                      Match value (prefix ! to exclude, contains: for substring)
                      <input
                        autoFocus
                        value={filterValueDraft}
                        placeholder="e.g. /pricing or US"
                        onChange={(event) => setFilterValueDraft(event.target.value)}
                      />
                    </label>
                    <button type="submit" className={s.primary}>
                      Apply filter
                    </button>
                  </form>
                ) : (
                  <>
                    <div className={s.filterColumns}>
                      <section>
                        <h3>Filter by</h3>
                        {QUICK_FILTER_FIELDS.slice(0, 5).map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => {
                              setFilterField(item.key);
                              setFilterValueDraft(filters[item.key] ?? "");
                            }}
                          >
                            <span>{item.label}</span>
                            <Icon name="right" size={12} />
                          </button>
                        ))}
                      </section>
                      <section>
                        <h3>Attributes</h3>
                        {QUICK_FILTER_FIELDS.slice(5).map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => {
                              setFilterField(item.key);
                              setFilterValueDraft(filters[item.key] ?? "");
                            }}
                          >
                            <span>{item.label}</span>
                            <Icon name="right" size={12} />
                          </button>
                        ))}
                      </section>
                    </div>
                    {suggestedFilters.length > 0 ? (
                      <div className={s.suggestedFilters}>
                        <h3>
                          <Icon name="sparkles" size={12} />
                          Quick filters
                        </h3>
                        <div className={s.suggestedChips}>
                          {suggestedFilters.slice(0, 6).map((item) => (
                            <button
                              key={`${item.key}:${item.value}`}
                              type="button"
                              onClick={() => {
                                onFilter(item.key, item.value);
                                setOpenMenu(null);
                              }}
                            >
                              <span>{item.label}:</span>
                              <strong>{item.value}</strong>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
          </div>

          {onRefresh ? (
            <button
              type="button"
              aria-label="Refresh analytics"
              title="Refresh"
              disabled={busy}
              onClick={onRefresh}
            >
              <Icon name="refresh" size={14} className={busy ? s.spin : undefined} />
            </button>
          ) : null}

          {onExport && !readOnly ? (
            <button
              type="button"
              aria-label="Export CSV report"
              title="Export CSV"
              onClick={onExport}
            >
              <Icon name="download" size={14} />
            </button>
          ) : null}
        </div>
      </div>

      {activeFilterEntries.length > 0 ? (
        <div className={s.chips} role="region" aria-label="Active filters">
          {activeFilterEntries.map(([key, raw]) => {
            const parsed = formatFilterChipValue(raw);
            return (
              <button
                key={key}
                type="button"
                aria-label={`Remove ${key} filter`}
                onClick={() => onRemoveFilter(key)}
              >
                <span>{key}</span>
                <small>{parsed.operatorLabel}</small>
                <strong>{parsed.display}</strong>
                <Icon name="close" size={12} />
              </button>
            );
          })}
          {activeFilterEntries.length > 1 ? (
            <button type="button" onClick={onClearFilters}>
              Clear all
            </button>
          ) : null}
        </div>
      ) : null}

      <dialog
        ref={addDialogRef}
        className={s.modal}
        aria-labelledby={`${addFormId}-title`}
        onCancel={(event) => {
          event.preventDefault();
          setAddSiteOpen(false);
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) setAddSiteOpen(false);
        }}
      >
        <div className={s.modalInner}>
          <div className={s.row} style={{ justifyContent: "space-between" }}>
            <h2 id={`${addFormId}-title`}>Add website</h2>
            <button
              type="button"
              className={s.iconBtn}
              aria-label="Close add website dialog"
              onClick={() => setAddSiteOpen(false)}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
          <form className={s.form} onSubmit={handleAddWebsite}>
            <label htmlFor={`${addFormId}-domain`}>
              Domain
              <input
                id={`${addFormId}-domain`}
                required
                placeholder="example.com"
                value={newDomain}
                disabled={creatingSite}
                onChange={(event) => setNewDomain(event.target.value)}
              />
            </label>
            <label htmlFor={`${addFormId}-name`}>
              Display name (optional)
              <input
                id={`${addFormId}-name`}
                placeholder="My SaaS App"
                value={newName}
                disabled={creatingSite}
                onChange={(event) => setNewName(event.target.value)}
              />
            </label>
            <label htmlFor={`${addFormId}-tz`}>
              Timezone
              <select
                id={`${addFormId}-tz`}
                value={newTz}
                disabled={creatingSite}
                onChange={(event) => setNewTz(event.target.value)}
              >
                {[DEFAULT_TIMEZONE, "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Australia/Sydney", "Asia/Tokyo"].map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={`${addFormId}-currency`}>
              Currency
              <select
                id={`${addFormId}-currency`}
                value={newCurrency}
                disabled={creatingSite}
                onChange={(event) => setNewCurrency(event.target.value)}
              >
                {["USD", "EUR", "GBP", "AUD", "CAD", "JPY", "SGD"].map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
            </label>
            {createError ? <p role="alert">{createError}</p> : null}
            <button type="submit" className={s.primary} disabled={creatingSite}>
              {creatingSite ? "Creating…" : "Create website"}
            </button>
          </form>
        </div>
      </dialog>
    </section>
  );
}
