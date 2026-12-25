"use client";

import { useMemo, useState } from "react";
import type { BreakdownDimension, BreakdownRow } from "./types";
import { WORLD_COUNTRIES } from "./worldCountries";
import { BreakdownIcon, Icon, countryFlag, countryName } from "./icons";
import {
  buildCsv,
  downloadCsv,
  formatCompact,
  formatCount,
  formatDurationClock,
  formatMoney,
  formatPct,
  percentDelta,
} from "./model";
import s from "./DataFast.module.css";

type RowMetric = "visitors" | "revenueCents" | "conversionRate" | "bounceRate" | "avgSessionDurationMs";

interface BreakdownsProps {
  breakdowns: Record<BreakdownDimension, BreakdownRow[]>;
  siteVisitors: number;
  currency?: string;
  compare: boolean;
  onFilter: (key: string, value: string) => void;
}

const DONUT_SHADES = ["#365b75", "#4c7596", "#658bb3", "#7a9dcc", "#7fb9e6", "#8ac9fa"];

function formatMetricVal(row: BreakdownRow, metric: RowMetric, currency: string, compact = false): string {
  switch (metric) {
    case "visitors":
      return compact ? formatCompact(row.visitors) : formatCount(row.visitors);
    case "revenueCents":
      return formatMoney(row.revenueCents, currency, compact);
    case "conversionRate":
      return formatPct(row.conversionRate);
    case "bounceRate":
      return formatPct(row.bounceRate);
    case "avgSessionDurationMs":
      return formatDurationClock(row.avgSessionDurationMs);
  }
}

function metricLabel(metric: RowMetric): string {
  switch (metric) {
    case "visitors":
      return "Visitors";
    case "revenueCents":
      return "Revenue";
    case "conversionRate":
      return "Conv.";
    case "bounceRate":
      return "Bounce";
    case "avgSessionDurationMs":
      return "Time";
  }
}

function breakdownScale(rows: BreakdownRow[], metric: RowMetric) {
  const largestMetric = Math.max(1, ...rows.map((r) => r[metric]));
  const largestRevenue =
    metric === "revenueCents" ? 0 : Math.max(0, ...rows.map((r) => r.revenueCents));
  if (!largestRevenue) return { metric: 100 / largestMetric, revenue: 0 };
  const metricScale = 75 / largestMetric;
  const revenueScale = 50 / largestRevenue;
  const peak = Math.max(
    100,
    ...rows.map((r) => Math.max(0, r[metric]) * metricScale + Math.max(0, r.revenueCents) * revenueScale),
  );
  return { metric: (metricScale * 100) / peak, revenue: (revenueScale * 100) / peak };
}

/* Exact get88 Channel Donut with radial leader lines and monochrome steel-blue arcs */
function ChannelDonut({
  rows,
  metric,
  currency,
  onFilter,
}: {
  rows: BreakdownRow[];
  metric: RowMetric;
  currency: string;
  onFilter: (key: string, value: string) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const values = rows.filter((row) => row[metric] > 0);
  const rawTotal = values.reduce((sum, row) => sum + row[metric], 0);
  const significant = values.filter(
    (row, idx) => idx < 4 || (rawTotal > 0 && row[metric] / rawTotal >= 0.03),
  );
  const top = significant.slice(0, 5);
  const kept = new Set(top.map((r) => r.value));
  const other = values
    .filter((r) => !kept.has(r.value))
    .reduce((sum, r) => sum + r[metric], 0);

  const pieces = [
    ...top.map((r) => ({ value: r.value, amount: r[metric] })),
    ...(other > 0 ? [{ value: "Other", amount: other }] : []),
  ];
  const total = pieces.reduce((sum, p) => sum + p.amount, 0);

  let angle = -90;
  const arcs = pieces.map((row, index) => {
    const portion = total > 0 ? row.amount / total : 0;
    const start = angle;
    angle += portion * 360;
    const mid = (((start + angle) / 2) * Math.PI) / 180;
    const right = Math.cos(mid) >= 0;
    const pt = (deg: number, radius: number) =>
      `${260 + Math.cos((deg * Math.PI) / 180) * radius},${151 + Math.sin((deg * Math.PI) / 180) * radius}`;
    const end = angle - 0.8;
    const d =
      portion > 0.999
        ? "M260,43a108,108 0 1,1-.01,0M260,94a57,57 0 1,0 .01,0"
        : `M${pt(start, 108)}A108,108 0 ${portion > 0.5 ? 1 : 0},1 ${pt(end, 108)}L${pt(end, 57)}A57,57 0 ${portion > 0.5 ? 1 : 0},0 ${pt(start, 57)}Z`;
    return {
      ...row,
      index,
      d,
      right,
      x: 260 + Math.cos(mid) * 113,
      y: 151 + Math.sin(mid) * 113,
      labelY: 151 + Math.sin(mid) * 130,
    };
  });

  for (const side of [true, false]) {
    const labels = arcs.filter((a) => a.right === side).sort((a, b) => a.labelY - b.labelY);
    labels.forEach((arc, idx) => {
      arc.labelY = Math.max(28, Math.min(272 - (labels.length - idx - 1) * 34, arc.labelY));
      if (idx) arc.labelY = Math.max(labels[idx - 1]!.labelY + 34, arc.labelY);
    });
  }

  const active = arcs.find((a) => a.value === hover);
  const centerDisplay =
    metric === "revenueCents"
      ? formatMoney(active?.amount ?? total, currency, true)
      : formatCompact(active?.amount ?? total);

  return (
    <div className={s.donutWrap}>
      <svg viewBox="0 0 520 300" className={s.donutSvg} aria-label="Channel distribution">
        <circle cx="260" cy="151" r="83" fill="none" stroke="var(--donut-track)" strokeWidth="51" />
        {arcs.map((arc) => (
          <g key={arc.value}>
            <path
              d={arc.d}
              fill={DONUT_SHADES[arc.index % DONUT_SHADES.length]}
              fillRule="evenodd"
              opacity={hover && hover !== arc.value ? 0.45 : 1}
              role="button"
              tabIndex={0}
              onMouseEnter={() => setHover(arc.value)}
              onMouseLeave={() => setHover(null)}
              onClick={() => {
                if (arc.value !== "Other") onFilter("channel", arc.value);
              }}
            >
              <title>
                {arc.value} · {Math.round((arc.amount / Math.max(1, total)) * 100)}%
              </title>
            </path>
            <path
              d={`M${arc.x},${arc.y} L${arc.right ? 388 : 132},${arc.labelY} H${arc.right ? 407 : 113}`}
              stroke="var(--donut-leader)"
              strokeWidth="0.9"
              fill="none"
            />
            <text
              x={arc.right ? 414 : 106}
              y={arc.labelY - 3}
              textAnchor={arc.right ? "start" : "end"}
              fill="var(--text)"
              fontSize="11.5"
            >
              {arc.value.length > 16 ? `${arc.value.slice(0, 15)}…` : arc.value}
            </text>
            <text
              x={arc.right ? 414 : 106}
              y={arc.labelY + 12}
              textAnchor={arc.right ? "start" : "end"}
              fill="var(--text-muted)"
              fontSize="10.5"
            >
              {Math.round((arc.amount / Math.max(1, total)) * 100)}%
            </text>
          </g>
        ))}
        <text
          x="260"
          y="146"
          textAnchor="middle"
          fill="var(--text-strong)"
          fontSize="26"
          fontWeight="600"
        >
          {centerDisplay}
        </text>
        <text x="260" y="168" textAnchor="middle" fill="var(--text-muted)" fontSize="11">
          {active?.value ?? `${metricLabel(metric).toLowerCase()} by channel`}
        </text>
      </svg>
    </div>
  );
}

/* Exact get88 World Map */
function WorldMap({
  rows,
  metric,
  currency,
  onFilter,
}: {
  rows: BreakdownRow[];
  metric: RowMetric;
  currency: string;
  onFilter: (key: string, value: string) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const byCode = useMemo(() => {
    const map = new Map<string, BreakdownRow>();
    for (const r of rows) {
      if (r.value && r.value !== "Unknown") map.set(r.value.toUpperCase(), r);
    }
    return map;
  }, [rows]);

  const max = Math.max(1, ...Array.from(byCode.values()).map((r) => r[metric]));
  const selectedCountry = hover
    ? WORLD_COUNTRIES.find((c) => c.code.toUpperCase() === hover.toUpperCase())
    : null;
  const selectedRow = hover ? byCode.get(hover.toUpperCase()) : undefined;

  return (
    <div className={s.mapWrap}>
      <svg className={s.worldMap} viewBox="0 5 360 142" aria-label="Visitor country map">
        {WORLD_COUNTRIES.map((loc) => {
          const row = byCode.get(loc.code.toUpperCase());
          const amount = row ? row[metric] : 0;
          const opacity = amount ? 0.25 + 0.75 * Math.sqrt(amount / max) : 0;
          const isHover = hover === loc.code;
          return (
            <path
              key={loc.code}
              d={loc.path}
              fill={amount ? `rgba(141,205,255,${opacity})` : "var(--map-land)"}
              stroke={isHover ? "#8dcdff" : "var(--map-border)"}
              strokeWidth={isHover ? 1.15 : 0.45}
              vectorEffect="non-scaling-stroke"
              style={{ cursor: row ? "pointer" : "default" }}
              onMouseEnter={() => setHover(loc.code)}
              onMouseLeave={() => setHover(null)}
              onClick={() => {
                if (row) onFilter("country", row.value);
              }}
            >
              <title>
                {loc.name}
                {row ? ` · ${formatMetricVal(row, metric, currency)}` : " · No recorded activity"}
              </title>
            </path>
          );
        })}
      </svg>

      {selectedCountry && selectedRow ? (
        <div className={s.mapHoverPill} role="status">
          <span>
            {countryFlag(selectedCountry.code)} {selectedCountry.name}
          </span>
          <strong>
            {formatMetricVal(selectedRow, metric, currency, true)}{" "}
            {metricLabel(metric).toLowerCase()}
          </strong>
        </div>
      ) : null}
    </div>
  );
}

interface CardConfig {
  tabs: Array<{ key: BreakdownDimension | "map"; label: string }>;
  defaultTab: BreakdownDimension | "map";
  showScope?: boolean;
}

const CARDS: CardConfig[] = [
  {
    tabs: [
      { key: "channel", label: "Channel" },
      { key: "referrer", label: "Referrer" },
      { key: "utmCampaign", label: "Campaign" },
      { key: "utmContent", label: "Ad" },
      { key: "utmSource", label: "Source" },
    ],
    defaultTab: "channel",
    showScope: true,
  },
  {
    tabs: [
      { key: "hostname", label: "Hostname" },
      { key: "path", label: "Page" },
      { key: "entryPage", label: "Entry page" },
      { key: "exitLink", label: "Exit link" },
    ],
    defaultTab: "path",
    showScope: true,
  },
  {
    tabs: [
      { key: "map", label: "Map" },
      { key: "country", label: "Country" },
      { key: "region", label: "Region" },
      { key: "city", label: "City" },
    ],
    defaultTab: "map",
  },
  {
    tabs: [
      { key: "browser", label: "Browser" },
      { key: "os", label: "OS" },
      { key: "device", label: "Device" },
    ],
    defaultTab: "browser",
  },
];

function BreakdownCard({
  config,
  breakdowns,
  siteVisitors,
  currency,
  compare,
  onFilter,
}: {
  config: CardConfig;
  breakdowns: Record<BreakdownDimension, BreakdownRow[]>;
  siteVisitors: number;
  currency: string;
  compare: boolean;
  onFilter: (key: string, value: string) => void;
}) {
  const [active, setActive] = useState<BreakdownDimension | "map">(config.defaultTab);
  const [metric, setMetric] = useState<RowMetric>("visitors");
  const [scope, setScope] = useState<"all" | "revenue">("all");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailSearch, setDetailSearch] = useState("");

  const dim: BreakdownDimension = active === "map" ? "country" : active;
  const raw = breakdowns[dim] ?? [];
  const filtered = useMemo(
    () =>
      raw
        .filter((r) => scope === "all" || r.revenueCents > 0)
        .sort((a, b) => b[metric] - a[metric] || b.visitors - a.visitors || a.value.localeCompare(b.value)),
    [raw, scope, metric],
  );

  const scale = breakdownScale(filtered, metric);
  const topRows = filtered.slice(0, 10);

  const cycleMetric = () => {
    setMetric((cur) => (cur === "visitors" ? "revenueCents" : "visitors"));
  };

  const detailRows = detailSearch.trim()
    ? filtered.filter((r) => {
        const q = detailSearch.trim().toLowerCase();
        const label = dim === "country" ? countryName(r.value) : r.value;
        return label.toLowerCase().includes(q) || r.value.toLowerCase().includes(q);
      })
    : filtered;

  return (
    <>
      <section className={s.bCard}>
        <div className={s.bCardHeader}>
          <div className={s.segTabs} role="tablist">
            {config.tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active === tab.key}
                onClick={() => setActive(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className={s.bHeaderRight}>
            {config.showScope ? (
              <label className={s.inlineSelectWrap}>
                <select
                  aria-label="Scope filter"
                  value={scope}
                  onChange={(e) => setScope(e.target.value as "all" | "revenue")}
                >
                  <option value="all">All ({formatCompact(siteVisitors)})</option>
                  <option value="revenue">With revenue</option>
                </select>
                <span aria-hidden="true">
                  <Icon name="down" size={12} />
                </span>
              </label>
            ) : null}

            <button
              type="button"
              className={s.metricToggleBtn}
              onClick={cycleMetric}
              title="Toggle Visitors / Revenue"
            >
              {metricLabel(metric)}
              <Icon name="sort" size={13} />
            </button>
          </div>
        </div>

        <div className={s.bCardBody}>
          {active === "channel" ? (
            <ChannelDonut rows={filtered} metric={metric} currency={currency} onFilter={onFilter} />
          ) : active === "map" ? (
            <WorldMap rows={filtered} metric={metric} currency={currency} onFilter={onFilter} />
          ) : topRows.length === 0 ? (
            <div className={s.empty}>No {active} data recorded yet.</div>
          ) : (
            <div className={s.bars}>
              {topRows.map((row) => {
                const primaryW = Math.min(100, Math.max(0, row[metric] * scale.metric));
                const revW =
                  scale.revenue > 0 && row.revenueCents > 0
                    ? Math.min(100 - primaryW, row.revenueCents * scale.revenue)
                    : 0;
                const delta =
                  compare && metric === "visitors"
                    ? percentDelta(row.visitors, row.previousVisitors)
                    : compare && metric === "revenueCents"
                      ? percentDelta(row.revenueCents, row.previousRevenueCents)
                      : null;
                const label = dim === "country" ? countryName(row.value) : row.value;

                return (
                  <button
                    key={row.value}
                    type="button"
                    className={s.barRow}
                    onClick={() => onFilter(dim, row.value)}
                    title={`Filter by ${label}`}
                  >
                    <span className={s.barTrack} aria-hidden="true">
                      {primaryW > 0 ? (
                        <span className={s.barFill} style={{ width: `${primaryW}%` }} />
                      ) : null}
                      {revW > 0 ? (
                        <span className={s.revenueFill} style={{ width: `${revW}%` }} />
                      ) : null}
                    </span>
                    <span className={s.rowName}>
                      <BreakdownIcon kind={dim} value={row.value} />
                      <span>{label}</span>
                    </span>
                    <span className={s.rowMetrics}>
                      {delta !== null ? (
                        <span className={delta >= 0 ? s.gain : s.loss}>
                          {delta > 0 ? `+${delta}%` : `${delta}%`}
                        </span>
                      ) : null}
                      <strong>{formatMetricVal(row, metric, currency)}</strong>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className={s.bCardFooter}>
          <button
            type="button"
            className={s.detailsBtn}
            onClick={() => {
              setDetailSearch("");
              setDetailsOpen(true);
            }}
          >
            <Icon name="details" size={14} />
            Details
          </button>
        </div>
      </section>

      {detailsOpen ? (
        <div
          className={s.backdrop}
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDetailsOpen(false);
          }}
        >
          <div className={`${s.modal} ${s.modalWide}`}>
            <div className={s.modalHeader}>
              <h2>{config.tabs.find((t) => t.key === active)?.label ?? dim}</h2>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="search"
                  className={s.searchInput}
                  placeholder="Search…"
                  value={detailSearch}
                  onChange={(e) => setDetailSearch(e.target.value)}
                />
                <button
                  type="button"
                  className={s.secondaryBtn}
                  onClick={() =>
                    downloadCsv(
                      `breakdown-${dim}.csv`,
                      buildCsv([
                        [dim, "Visitors", "Sessions", "Pageviews", "Revenue", "Payments", "Conversion %"],
                        ...detailRows.map((r) => [
                          r.value,
                          r.visitors,
                          r.sessions,
                          r.pageviews,
                          (r.revenueCents / 100).toFixed(2),
                          r.payments,
                          r.conversionRate.toFixed(1),
                        ]),
                      ]),
                    )
                  }
                >
                  <Icon name="download" size={14} /> CSV
                </button>
                <button
                  type="button"
                  className={s.themeToggle}
                  aria-label="Close"
                  onClick={() => setDetailsOpen(false)}
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
            </div>
            <div className={s.modalBody} style={{ padding: 0 }}>
              <div className={s.tableScroll}>
                <table className={s.table}>
                  <thead>
                    <tr>
                      <th>Value</th>
                      <th style={{ textAlign: "right" }}>Visitors</th>
                      <th style={{ textAlign: "right" }}>Revenue</th>
                      <th style={{ textAlign: "right" }}>Orders</th>
                      <th style={{ textAlign: "right" }}>Conv.</th>
                      <th style={{ textAlign: "right" }}>Bounce</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detailRows.length === 0 ? (
                      <tr>
                        <td colSpan={6} className={s.empty}>
                          No matching rows.
                        </td>
                      </tr>
                    ) : (
                      detailRows.map((row) => (
                        <tr
                          key={row.value}
                          className={s.clickable}
                          onClick={() => {
                            onFilter(dim, row.value);
                            setDetailsOpen(false);
                          }}
                        >
                          <td>
                            <span className={s.rowName}>
                              <BreakdownIcon kind={dim} value={row.value} />
                              <span>{dim === "country" ? countryName(row.value) : row.value}</span>
                            </span>
                          </td>
                          <td className={s.num}>{formatCount(row.visitors)}</td>
                          <td className={s.num}>{formatMoney(row.revenueCents, currency)}</td>
                          <td className={s.num}>{formatCount(row.payments)}</td>
                          <td className={s.num}>{formatPct(row.conversionRate)}</td>
                          <td className={s.num}>{formatPct(row.bounceRate)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function DataFastBreakdowns({
  breakdowns,
  siteVisitors,
  currency = "USD",
  compare,
  onFilter,
}: BreakdownsProps) {
  return (
    <div className={s.breakdownGrid}>
      {CARDS.map((config) => (
        <BreakdownCard
          key={config.defaultTab}
          config={config}
          breakdowns={breakdowns}
          siteVisitors={siteVisitors}
          currency={currency}
          compare={compare}
          onFilter={onFilter}
        />
      ))}
    </div>
  );
}
