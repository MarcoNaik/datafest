"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import {
  DEFAULT_CURRENCY,
  formatMinorCurrency,
} from "@datafest/core";
import { goalTitle, type ExploreRow } from "./dashboardModel";
import { WORLD_COUNTRIES } from "./worldCountries";
import styles from "./Breakdowns.module.css";
import {
  BreakdownIcon,
  breakdownLabel,
  breakdownScale,
  country,
  flag,
} from "./BreakdownValue";
import { BreakdownMetric } from "./BreakdownMetric";
import { BreakdownDetails } from "./BreakdownDetails";

export type BreakdownRow = ExploreRow & {
  goalVisitors?: number;
  goalCompletions?: number;
  clicks?: number;
  impressions?: number;
  position?: number;
  ctr?: number;
  estimatedMinor?: number | null;
};

type Props = {
  rows: Record<string, BreakdownRow[]>;
  previous?: Record<string, BreakdownRow[]>;
  currency?: string;
  siteDomain?: string;
  keywordNote?: string;
  primaryGoal?: string;
  referrerFilter?: string;
  metaAds?: ReactNode;
  siteVisitors?: number;
  siteCustomers?: number;
  onFilter: (key: string, value: string) => void;
};

type Tab = { key: string; label: string };
type Metric = keyof Pick<
  BreakdownRow,
  | "goalVisitors"
  | "goalCompletions"
  | "visitors"
  | "sessions"
  | "pageviews"
  | "events"
  | "revenueMinor"
  | "payments"
  | "customers"
  | "bounceRatePercent"
  | "avgSessionDurationMs"
  | "conversionRatePercent"
  | "clicks"
  | "impressions"
  | "position"
  | "ctr"
  | "estimatedMinor"
>;

const groups: Tab[][] = [
  [
    { key: "channel", label: "Channel" },
    { key: "referrer", label: "Referrer" },
    { key: "campaign", label: "Campaign" },
    { key: "keyword", label: "Keyword" },
  ],
  [
    { key: "hostname", label: "Hostname" },
    { key: "page", label: "Page" },
    { key: "entryPage", label: "Entry page" },
    { key: "exitLink", label: "Exit link" },
  ],
  [
    { key: "map", label: "Map" },
    { key: "country", label: "Country" },
    { key: "region", label: "Region" },
    { key: "city", label: "City" },
  ],
  [
    { key: "browser", label: "Browser" },
    { key: "os", label: "OS" },
    { key: "device", label: "Device" },
  ],
];

const extraSourceTabs: Tab[] = [
  { key: "utm_source", label: "UTM source" },
  { key: "utm_medium", label: "UTM medium" },
  { key: "utm_campaign", label: "UTM campaign" },
  { key: "utm_term", label: "UTM term" },
  { key: "utm_content", label: "UTM content" },
  { key: "metaAds", label: "Meta Ads" },
];

function baseMetrics(currency: string): { key: Metric; label: string; help: string }[] {
  return [
    {
      key: "visitors",
      label: "Visitors",
      help: "Distinct browser visitors in this group. A visitor can appear in more than one group.",
    },
    {
      key: "sessions",
      label: "Sessions",
      help: "Distinct sessions with activity in this group.",
    },
    {
      key: "pageviews",
      label: "Pageviews",
      help: "Page views recorded for this group.",
    },
    {
      key: "events",
      label: "Events",
      help: "Recorded behavioral events in this group.",
    },
    {
      key: "revenueMinor",
      label: "Revenue",
      help: `Net attributed window revenue in ${currency}.`,
    },
    {
      key: "payments",
      label: "Payments",
      help: "Accepted attributed payments in this group.",
    },
    {
      key: "customers",
      label: "Customers",
      help: "Distinct visitors with an attributed accepted payment.",
    },
    {
      key: "conversionRatePercent",
      label: "Conversion rate",
      help: "Distinct paying browser visitors divided by behavioral visitors.",
    },
    {
      key: "bounceRatePercent",
      label: "Bounce rate",
      help: "Sessions with one pageview and no goal or outbound event.",
    },
    {
      key: "avgSessionDurationMs",
      label: "Session duration",
      help: "Elapsed time between the first and last observed session facts.",
    },
  ];
}

const exitMetrics: { key: Metric; label: string; help: string }[] = [
  { key: "events", label: "Clicks", help: "Outbound clicks recorded for this destination." },
  { key: "visitors", label: "Visitors", help: "Distinct visitors who clicked this destination." },
];

const searchMetrics: { key: Metric; label: string; help: string }[] = [
  {
    key: "position",
    label: "Position",
    help: "Average Google Search position weighted by impressions.",
  },
  {
    key: "impressions",
    label: "Impressions",
    help: "Google Search Console search impressions.",
  },
  {
    key: "clicks",
    label: "Clicks",
    help: "Google Search Console clicks. Search queries do not identify site visitors.",
  },
  {
    key: "ctr",
    label: "CTR",
    help: "Google Search Console click-through rate.",
  },
  {
    key: "estimatedMinor",
    label: "Est. revenue",
    help: "Each landing page’s verified net organic revenue is allocated by its search terms’ share of reported clicks.",
  },
];

function trafficMetrics(currency: string, goal?: string) {
  const list = baseMetrics(currency);
  if (!goal) return list;
  const name = goalTitle(goal);
  return [
    ...list.map((column) =>
      column.key === "conversionRatePercent"
        ? { ...column, help: name + " visitors divided by visitors in this group." }
        : column,
    ),
    {
      key: "goalVisitors" as Metric,
      label: name + " visitors",
      help: "Distinct visitors who completed this goal in this group.",
    },
    {
      key: "goalCompletions" as Metric,
      label: name + " completions",
      help: "Recorded completions of this goal in this group.",
    },
  ];
}

const EMPTY_ROWS: BreakdownRow[] = [];
const shades = ["#365b75", "#4c7596", "#658bb3", "#7a9dcc", "#7fb9e6", "#8ac9fa"];
const n = (value: number) => Math.round(value).toLocaleString("en-US");
const compactNumber = (value: number) =>
  Math.abs(value) >= 1000
    ? (value / 1000).toFixed(1).replace(/\.0$/, "") + "k"
    : n(value);

function classifyReferrerChannel(referrer: string) {
  const source = referrer.trim().toLowerCase();
  if (!source || source === "direct/none" || source === "direct" || source === "(unknown)") {
    return "Direct";
  }
  if (
    /(^|[.])(?:facebook|fb|instagram|ig|tiktok|linkedin|pinterest|youtube|twitter|x|reddit)(?:[.]|$)|^t\.co$/.test(
      source,
    )
  ) {
    return "Organic social";
  }
  if (/chatgpt|perplexity|claude\.ai|gemini\.google/.test(source)) return "AI";
  if (
    /(^|[.])(?:google(?:\.[a-z.]+)?|bing(?:\.com)?|duckduckgo(?:\.com)?|search\.yahoo\.com|ecosia\.org)$/.test(
      source,
    )
  ) {
    return "Organic search";
  }
  if (/mail|outlook|gmail|yahoo/.test(source)) return "Email";
  return "Referral";
}

function formatValue(
  value: number | null | undefined,
  metric: Metric,
  currency: string,
  compactDisplay = false,
): string {
  if (value === null || value === undefined) return "—";
  if (metric === "revenueMinor" || metric === "estimatedMinor") {
    return formatMinorCurrency(value, currency, { compact: compactDisplay });
  }
  if (metric === "bounceRatePercent" || metric === "conversionRatePercent") {
    return `${value.toFixed(1)}%`;
  }
  if (metric === "ctr") return `${(value * 100).toFixed(1)}%`;
  if (metric === "position") return value.toFixed(1);
  if (metric === "avgSessionDurationMs") {
    return value >= 60_000
      ? `${Math.floor(value / 60_000)}m ${Math.round((value % 60_000) / 1000)}s`
      : `${Math.round(value / 1000)}s`;
  }
  return compactDisplay ? compactNumber(value) : n(value);
}

function Change({
  current,
  previous,
  metric,
  currency,
}: {
  current: BreakdownRow;
  previous?: BreakdownRow;
  metric: Metric;
  currency: string;
}) {
  const now = current[metric];
  const before = previous ? previous[metric] : 0;
  if (before === undefined || before === null || now === undefined || now === null) {
    return null;
  }
  const delta = now - before;
  return (
    <span
      className={delta >= 0 ? styles.positive : styles.negative}
      title={`Previous period: ${formatValue(before, metric, currency)}`}
    >
      {before === 0
        ? delta > 0
          ? "New"
          : "0%"
        : `${delta >= 0 ? "+" : ""}${Math.round((delta / before) * 100)}%`}
    </span>
  );
}

function Donut({
  rows,
  onFilter,
  metric,
  currency,
}: {
  rows: BreakdownRow[];
  onFilter: Props["onFilter"];
  metric: Metric;
  currency: string;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const values = rows.filter((row) => (row[metric] ?? 0) > 0);
  const rawTotal = values.reduce((sum, row) => sum + (row[metric] ?? 0), 0);
  const significant = values.filter(
    (row, index) =>
      index < 4 || (rawTotal > 0 && (row[metric] ?? 0) / rawTotal >= 0.03),
  );
  const top = significant.slice(0, 5);
  const kept = new Set(top.map((row) => row.value));
  const other = values
    .filter((row) => !kept.has(row.value))
    .reduce((total, row) => total + (row[metric] ?? 0), 0);
  const pieces = [
    ...top.map((row) => ({ value: row.value, amount: row[metric] ?? 0 })),
    ...(other ? [{ value: "Other", amount: other }] : []),
  ];
  const total = pieces.reduce((sum, row) => sum + row.amount, 0);
  let angle = -90;
  const arcs = pieces.map((row, index) => {
    const portion = total > 0 ? row.amount / total : 0;
    const start = angle;
    angle += portion * 360;
    const mid = (((start + angle) / 2) * Math.PI) / 180;
    const right = Math.cos(mid) >= 0;
    const point = (deg: number, radius: number) =>
      `${260 + Math.cos((deg * Math.PI) / 180) * radius},${151 + Math.sin((deg * Math.PI) / 180) * radius}`;
    const end = angle - 0.8;
    const d =
      portion > 0.999
        ? "M260,43a108,108 0 1,1-.01,0M260,94a57,57 0 1,0 .01,0"
        : `M${point(start, 108)}A108,108 0 ${portion > 0.5 ? 1 : 0},1 ${point(end, 108)}L${point(end, 57)}A57,57 0 ${portion > 0.5 ? 1 : 0},0 ${point(start, 57)}Z`;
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
    const labels = arcs
      .filter((a) => a.right === side)
      .sort((a, b) => a.labelY - b.labelY);
    labels.forEach((arc, index) => {
      arc.labelY = Math.max(
        28,
        Math.min(272 - (labels.length - index - 1) * 34, arc.labelY),
      );
      if (index) {
        arc.labelY = Math.max(labels[index - 1].labelY + 34, arc.labelY);
      }
    });
  }
  const active = arcs.find((arc) => arc.value === hover);
  const availableMetrics = baseMetrics(currency);
  return (
    <div className={styles.donutWrap}>
      <svg
        viewBox="0 0 520 300"
        className={styles.donut}
        aria-label="Channel distribution"
      >
        <circle
          cx="260"
          cy="151"
          r="83"
          fill="none"
          stroke="var(--donut-track)"
          strokeWidth="51"
        />
        {arcs.map((arc) => (
          <g key={arc.value}>
            <title>{`${arc.value} · ${formatValue(arc.amount, metric, currency)} (${total > 0 ? Math.round((arc.amount / total) * 100) : 0}%)`}</title>
            <path
              d={arc.d}
              fill={shades[arc.index % shades.length]}
              fillRule="evenodd"
              opacity={hover && hover !== arc.value ? 0.45 : 1}
              role="button"
              tabIndex={0}
              aria-label={`${arc.value}, ${formatValue(arc.amount, metric, currency)}, ${total > 0 ? Math.round((arc.amount / total) * 100) : 0}%`}
              onMouseEnter={() => setHover(arc.value)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(arc.value)}
              onBlur={() => setHover(null)}
              onClick={() =>
                arc.value === "Other"
                  ? undefined
                  : onFilter("channel", arc.value)
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  if (arc.value !== "Other") onFilter("channel", arc.value);
                }
              }}
            />
            <path
              d={`M${arc.x},${arc.y} L${arc.right ? 388 : 132},${arc.labelY} H${arc.right ? 407 : 113}`}
              stroke="var(--donut-leader)"
              strokeWidth=".9"
              fill="none"
            />
            <text
              x={arc.right ? 414 : 106}
              y={arc.labelY - 3}
              textAnchor={arc.right ? "start" : "end"}
              fill="var(--donut-label)"
              fontSize="11.5"
            >
              {arc.value.length > 16
                ? `${arc.value.slice(0, 15)}…`
                : arc.value}
            </text>
            <text
              x={arc.right ? 414 : 106}
              y={arc.labelY + 12}
              textAnchor={arc.right ? "start" : "end"}
              fill="var(--donut-sub)"
              fontSize="10.5"
            >
              {total > 0 ? Math.round((arc.amount / total) * 100) : 0}%
            </text>
          </g>
        ))}
        <text
          x="260"
          y="146"
          textAnchor="middle"
          fill="var(--donut-total)"
          fontSize="26"
          fontWeight="600"
        >
          {formatValue(active?.amount ?? total, metric, currency, true)}
        </text>
        <text
          x="260"
          y="168"
          textAnchor="middle"
          fill="var(--donut-sub)"
          fontSize="11"
        >
          {active?.value ??
            (metric === "revenueMinor"
              ? `revenue · ${currency}`
              : `${
                  availableMetrics.find((m) => m.key === metric)?.label.toLowerCase() ??
                  (metric === "goalVisitors"
                    ? "goal visitors"
                    : "goal completions")
                } by channel`)}
        </text>
      </svg>
      {!total ? (
        <span className={styles.chartEmpty}>
          No channel activity in this period
        </span>
      ) : null}
    </div>
  );
}

function WorldMap({
  rows,
  onFilter,
  metric,
  currency,
}: {
  rows: BreakdownRow[];
  onFilter: Props["onFilter"];
  metric: Metric;
  currency: string;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const data = rows.map((row) => ({ row, location: country(row.value) }));
  const max = Math.max(1, ...rows.map((row) => row[metric] ?? 0));
  const selected = data.find((item) => item.location?.code === hover);
  const availableMetrics = baseMetrics(currency);

  return (
    <div className={styles.mapWrap}>
      <svg
        className={styles.worldMap}
        viewBox="0 5 360 142"
        aria-label="Visitor country map"
      >
        {WORLD_COUNTRIES.map((location) => {
          const item = data.find((d) => d.location?.code === location.code);
          const amount = item?.row[metric] ?? 0;
          const opacity = amount ? 0.25 + 0.75 * Math.sqrt(amount / max) : 0;
          return (
            <path
              key={location.code}
              d={location.path}
              fill={
                amount
                  ? `rgba(141,205,255,${opacity})`
                  : "var(--map-land)"
              }
              stroke={
                hover === location.code ? "#8dcdff" : "var(--map-border)"
              }
              strokeWidth={hover === location.code ? 1.15 : 0.45}
              vectorEffect="non-scaling-stroke"
              role={item ? "button" : undefined}
              tabIndex={item ? 0 : undefined}
              aria-label={
                item
                  ? `${location.name}: ${formatValue(amount, metric, currency)}. Filter country.`
                  : undefined
              }
              onMouseEnter={() => setHover(location.code)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(location.code)}
              onBlur={() => setHover(null)}
              onClick={() => {
                if (item) onFilter("country", item.row.value);
              }}
              onKeyDown={(event) => {
                if (item && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  onFilter("country", item.row.value);
                }
              }}
            >
              <title>
                {`${location.name}${item ? ` · ${formatValue(amount, metric, currency)}` : " · No recorded activity"}`}
              </title>
            </path>
          );
        })}
      </svg>
      {selected?.location ? (
        <div className={styles.mapHoverPill} role="status">
          <span>
            {flag(selected.row.value) ?? (
              <BreakdownIcon kind="country" value="" />
            )}{" "}
            {selected.location.name}
          </span>
          <strong>
            {formatValue(selected.row[metric], metric, currency, true)}{" "}
            {metric === "revenueMinor"
              ? currency
              : (availableMetrics
                  .find((m) => m.key === metric)
                  ?.label.toLowerCase() ?? "visitors")}
          </strong>
        </div>
      ) : null}
      {!rows.length ? (
        <p className={styles.mapEmpty}>No country activity in this period.</p>
      ) : null}
    </div>
  );
}

function deriveChannelRows(referrers: BreakdownRow[]): BreakdownRow[] {
  const totals = new Map<string, BreakdownRow>();
  for (const row of referrers) {
    const ch = classifyReferrerChannel(row.value);
    const cur = totals.get(ch) ?? {
      value: ch,
      visitors: 0,
      sessions: 0,
      pageviews: 0,
      events: 0,
      revenueMinor: 0,
      payments: 0,
      customers: 0,
      bounceRatePercent: null,
      avgSessionDurationMs: null,
      conversionRatePercent: null,
    };
    cur.visitors += row.visitors ?? 0;
    cur.sessions += row.sessions ?? 0;
    cur.pageviews += row.pageviews ?? 0;
    cur.events += row.events ?? 0;
    cur.revenueMinor += row.revenueMinor ?? 0;
    cur.payments += row.payments ?? 0;
    cur.customers += row.customers ?? 0;
    totals.set(ch, cur);
  }
  return [...totals.values()];
}

function BreakdownCard({
  tabs,
  rows,
  previous,
  currency = DEFAULT_CURRENCY,
  siteDomain,
  onFilter,
  keywordNote,
  metaAds,
  primaryGoal,
  siteVisitors,
  siteCustomers,
  referrerFilter,
}: Props & { tabs: Tab[] }) {
  const [active, setActive] = useState(
    tabs[0].key === "channel" && referrerFilter
      ? "referrer"
      : tabs[0].key === "hostname"
        ? "page"
        : tabs[0].key,
  );
  const panelId = useId();
  const [metric, setMetric] = useState<Metric>("visitors");
  const [ascending, setAscending] = useState(false);
  const [scope, setScope] = useState("all");
  const [details, setDetails] = useState(false);
  const key = active === "map" ? "country" : active;

  const raw = useMemo(() => {
    const directList = rows[key] ?? rows[key === "page" ? "path" : key] ?? EMPTY_ROWS;
    const baseList =
      key === "channel" && !directList.length && (rows.referrer?.length ?? 0) > 0
        ? deriveChannelRows(rows.referrer ?? EMPTY_ROWS)
        : directList;
    if (primaryGoal === "@payment") {
      return baseList.map((row) => ({
        ...row,
        goalVisitors: row.goalVisitors ?? row.customers,
        goalCompletions: row.goalCompletions ?? row.payments,
      }));
    }
    return baseList;
  }, [rows, key, primaryGoal]);

  const isSearch = active === "keyword";
  const availableMetrics = trafficMetrics(currency, primaryGoal);
  const columns = isSearch
    ? searchMetrics
    : active === "exitLink"
      ? exitMetrics
      : active === "channel"
        ? availableMetrics.filter(
            (column) =>
              ![
                "bounceRatePercent",
                "avgSessionDurationMs",
                "conversionRatePercent",
              ].includes(column.key),
          )
        : availableMetrics;
  const currentMetric: Metric = columns.some(
    (column) => column.key === metric,
  )
    ? metric
    : isSearch
      ? "clicks"
      : active === "exitLink"
        ? "events"
        : "visitors";

  const sorted = useMemo(
    () =>
      [
        ...raw.filter(
          (row) =>
            isSearch ||
            scope === "all" ||
            (scope === "customers" ? row.customers > 0 : row.revenueMinor > 0),
        ),
      ].sort(
        (a, b) =>
          ((a[currentMetric] ?? -1) - (b[currentMetric] ?? -1)) *
            (ascending ? 1 : -1) || a.value.localeCompare(b.value),
      ),
    [raw, scope, currentMetric, ascending, isSearch],
  );

  const secondary: Metric = primaryGoal ? "goalVisitors" : "revenueMinor";
  const secondaryLabel = primaryGoal
    ? goalTitle(primaryGoal) + " visitors"
    : "attributed revenue";
  const compareSecondary =
    !isSearch && active !== "exitLink" && currentMetric !== secondary;
  const scale = breakdownScale(
    sorted,
    (row) => row[currentMetric] ?? 0,
    compareSecondary ? (row) => row[secondary] ?? 0 : undefined,
  );
  const allTabs =
    tabs[0].key === "channel" ? [...tabs, ...extraSourceTabs] : tabs;
  const tab = allTabs.find((item) => item.key === active) ?? tabs[0];
  const filterRow = (dimension: string, value: string) => {
    onFilter(dimension === "path" ? "page" : dimension, value);
  };
  const pageDimension = tabs[0].key === "hostname";
  const scopeDescription =
    siteVisitors === undefined
      ? "All matching visitors; the distinct visitor total is unavailable."
      : `${n(siteVisitors)} distinct visitors in this selection.`;

  const scopeControl = !isSearch && active !== "exitLink" && (
    <label className={styles.scope}>
      <select
        aria-label={`${tab.label} row filter`}
        title={scopeDescription}
        value={scope}
        onChange={(event) => setScope(event.target.value)}
      >
        <option value="all">
          All{siteVisitors === undefined ? "" : ` (${compactNumber(siteVisitors)})`}
        </option>
        <option value="customers">
          Customers
          {siteCustomers === undefined ? "" : ` (${compactNumber(siteCustomers)})`}
        </option>
        <option value="revenue">With revenue</option>
      </select>
      <span aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
          <path
            fillRule="evenodd"
            d="M4.22 6.22a.75.75 0 0 1 1.06 0L8 8.94l2.72-2.72a.75.75 0 1 1 1.06 1.06l-3.25 3.25a.75.75 0 0 1-1.06 0L4.22 7.28a.75.75 0 0 1 0-1.06Z"
            clipRule="evenodd"
          />
        </svg>
      </span>
    </label>
  );

  const sourceMoreControl = tabs[0].key === "channel" && (
    <label className={styles.sourceMore}>
      <select
        aria-label="Additional source views"
        value={extraSourceTabs.some((t) => t.key === active) ? active : ""}
        onChange={(event) => {
          const next = event.target.value;
          if (!next) {
            setActive("channel");
            return;
          }
          setActive(next);
          setMetric("visitors");
          setScope("all");
          setAscending(false);
        }}
      >
        <option value="">
          All{siteVisitors === undefined ? "" : ` (${compactNumber(siteVisitors)})`}
        </option>
        {extraSourceTabs.map((extra) => (
          <option key={extra.key} value={extra.key}>
            {extra.label}
          </option>
        ))}
      </select>
      <span aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
          <path
            fillRule="evenodd"
            d="M4.22 6.22a.75.75 0 0 1 1.06 0L8 8.94l2.72-2.72a.75.75 0 1 1 1.06 1.06l-3.25 3.25a.75.75 0 0 1-1.06 0L4.22 7.28a.75.75 0 0 1 0-1.06Z"
            clipRule="evenodd"
          />
        </svg>
      </span>
    </label>
  );

  const defaultColumns: Metric[] = isSearch
    ? searchMetrics.map((column) => column.key)
    : active === "exitLink"
      ? ["visitors"]
      : ["visitors", primaryGoal ? "goalVisitors" : "revenueMinor"];
  if (!defaultColumns.includes(currentMetric)) defaultColumns.push(currentMetric);

  const formatCell = (value: number | null | undefined, m: Metric) =>
    formatValue(value, m, currency);

  return (
    <section
      className={styles.card}
      data-group={tabs[0].key}
      aria-label={`${tabs.map((item) => item.label).join(", ")} breakdown`}
    >
      <div className={styles.cardHeader}>
        <div
          className={styles.tabs}
          role="tablist"
          aria-label={`${tabs[0].label} dimensions`}
        >
          {tabs.map((item) => (
            <button
              type="button"
              role="tab"
              id={`${panelId}-${item.key}`}
              aria-controls={panelId}
              tabIndex={active === item.key ? 0 : -1}
              aria-selected={active === item.key}
              key={item.key}
              onKeyDown={(event) => {
                const index = tabs.findIndex((t) => t.key === item.key);
                const next =
                  event.key === "ArrowRight"
                    ? (index + 1) % tabs.length
                    : event.key === "ArrowLeft"
                      ? (index + tabs.length - 1) % tabs.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? tabs.length - 1
                          : null;
                if (next !== null) {
                  event.preventDefault();
                  setActive(tabs[next].key);
                  setMetric("visitors");
                  setScope("all");
                  setAscending(false);
                  document.getElementById(`${panelId}-${tabs[next].key}`)?.focus();
                }
              }}
              onClick={() => {
                setActive(item.key);
                setMetric("visitors");
                setScope("all");
                setAscending(false);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        {sourceMoreControl}
      </div>
      {isSearch && keywordNote && (
        <small className={styles.detailHint}>{keywordNote}</small>
      )}
      {active === "metaAds" ? (
        <div
          role="tabpanel"
          id={panelId}
          aria-labelledby={`${panelId}-${active}`}
        >
          {metaAds ?? (
            <p className={styles.detailHint}>
              Campaign-level spend is unavailable for this period.
            </p>
          )}
        </div>
      ) : (
        <>
          <div className={styles.cardToolbar}>
            {pageDimension && scopeControl}
            <BreakdownMetric
              label={tab.label}
              columns={columns}
              value={currentMetric}
              primary={isSearch ? "clicks" : "visitors"}
              secondary={
                isSearch
                  ? "impressions"
                  : active === "exitLink"
                    ? "events"
                    : "revenueMinor"
              }
              ascending={ascending}
              choose={(value) => {
                setMetric(value);
                setAscending(false);
              }}
              reverse={() => setAscending(!ascending)}
            />
          </div>
          <div
            role="tabpanel"
            id={panelId}
            aria-labelledby={`${panelId}-${active}`}
            className={styles.cardBody}
          >
            {active === "channel" ? (
              <Donut
                rows={sorted}
                onFilter={onFilter}
                metric={currentMetric}
                currency={currency}
              />
            ) : active === "map" ? (
              <WorldMap
                rows={sorted}
                onFilter={onFilter}
                metric={currentMetric}
                currency={currency}
              />
            ) : (
              <div className={styles.bars}>
                {sorted.slice(0, 10).map((row) => {
                  const old = previous?.[key]?.find(
                    (item) => item.value === row.value,
                  );
                  const attributed = row[secondary];
                  const showSecondary =
                    compareSecondary && attributed !== undefined;
                  const paired = showSecondary && scale.revenue > 0;
                  const metricShare =
                    Math.max(0, row[currentMetric] ?? 0) * scale.metric;
                  const revenueShare = paired
                    ? Math.max(0, attributed) * scale.revenue
                    : 0;
                  const name = breakdownLabel(row.value, key);
                  const measure =
                    columns.find((column) => column.key === currentMetric)
                      ?.label ?? currentMetric;
                  const values =
                    name +
                    " · " +
                    formatValue(row[currentMetric], currentMetric, currency) +
                    " " +
                    measure +
                    (showSecondary
                      ? " · " +
                        formatValue(attributed, secondary, currency) +
                        " " +
                        secondaryLabel
                      : "");
                  const hint = paired ? " Each series uses its own scale." : "";
                  return (
                    <button
                      type="button"
                      className={styles.barRow}
                      key={row.value}
                      disabled={isSearch}
                      title={
                        values +
                        (isSearch
                          ? " · Search Console aggregate"
                          : "." + hint + " Click to filter.")
                      }
                      aria-label={values}
                      onClick={() => filterRow(key, row.value)}
                    >
                      <span aria-hidden="true" className={styles.barTrack}>
                        <span
                          className={
                            currentMetric === "revenueMinor"
                              ? styles.revenueFill
                              : styles.barFill
                          }
                          style={{ width: metricShare + "%" }}
                        />
                        {revenueShare > 0 && (
                          <span
                            className={styles.revenueFill}
                            style={{ width: revenueShare + "%" }}
                          />
                        )}
                      </span>
                      <span className={styles.rowName}>
                        <BreakdownIcon kind={key} value={row.value} />
                        <span title={name}>{name}</span>
                      </span>
                      <span className={styles.rowMetrics}>
                        <strong>
                          {formatValue(
                            row[currentMetric],
                            currentMetric,
                            currency,
                            true,
                          )}
                        </strong>
                        {previous && !isSearch ? (
                          <Change
                            current={row}
                            previous={old}
                            metric={currentMetric}
                            currency={currency}
                          />
                        ) : null}
                      </span>
                    </button>
                  );
                })}
                {!sorted.length ? (
                  <div className={styles.empty}>
                    <BreakdownIcon kind={key} />
                    <p>
                      {active === "keyword"
                        ? "No keyword data available"
                        : `No ${tab.label.toLowerCase()} activity`}
                    </p>
                    <span>
                      {active === "keyword"
                        ? (keywordNote ??
                          "Connect Search Console to view organic search queries.")
                        : "Try another date range or remove a filter."}
                    </span>
                  </div>
                ) : null}
              </div>
            )}
          </div>
          {active !== "map" && (
            <footer className={styles.cardFooter}>
              <button
                type="button"
                className={styles.detailsButton}
                onClick={() => setDetails(true)}
              >
                <BreakdownIcon kind="details" /> DETAILS
              </button>
            </footer>
          )}
          {details ? (
            <BreakdownDetails<Metric, BreakdownRow>
              key={key}
              dimension={key}
              label={active === "map" ? "Country" : tab.label}
              rows={sorted}
              columns={columns}
              initialColumns={defaultColumns}
              initialSort={currentMetric}
              ascending={ascending}
              format={formatCell}
              siteDomain={siteDomain}
              options={
                <>
                  {!pageDimension && scopeControl}
                  {isSearch && <p>{keywordNote ?? searchMetrics[0].help}</p>}
                </>
              }
              change={
                previous && !isSearch
                  ? (row, column) => (
                      <Change
                        current={row}
                        previous={previous[key]?.find(
                          (item) => item.value === row.value,
                        )}
                        metric={column}
                        currency={currency}
                      />
                    )
                  : undefined
              }
              onClose={() => setDetails(false)}
              onFilter={isSearch ? undefined : filterRow}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

export function Breakdowns(props: Props) {
  return (
    <div className={styles.grid}>
      {groups.map((tabs) => (
        <BreakdownCard
          key={tabs[0].key + (props.primaryGoal ?? "")}
          tabs={tabs}
          {...props}
        />
      ))}
    </div>
  );
}
