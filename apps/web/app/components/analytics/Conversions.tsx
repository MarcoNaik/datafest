"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import {
  DEFAULT_CURRENCY,
  FUNNEL_URL_MATCH_TYPES,
  FunnelValidationError,
  goalDisplayColors,
  validateFunnelSteps,
  type AnalyticsFilter,
  type AnalyticsInterval,
  type ExploreFunnel,
  type FunnelRecord,
  type FunnelResult,
  type FunnelStep,
  type FunnelUrlMatchType,
  type FunnelWindowResult,
  type GoalPropertiesResult,
  type ReportWindowResult,
  type VisitorSummaryRow,
} from "@datafest/core";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useDashboardClient } from "@/lib/dashboardContext";
import { hourTick } from "./HourlyVisitors";
import {
  formatMinorMoney,
  getGoalSeriesFromReport,
  goalTitle,
} from "./dashboardModel";
import { GoalToolbar } from "./GoalControls";
import { ConversionDirectory } from "./ConversionDirectory";
import {
  ConversionVisitors,
  VisitorJourneyModal,
} from "./ConversionsVisitors";
import type { Person360Target } from "./Person360Drawer";
import { useGoalPreferences } from "./GoalPreferences";
import styles from "./Conversions.module.css";

type Tab = "Goal" | "Funnel" | "User" | "Journey";

export type ConversionProps = {
  websiteId: string;
  siteDomain?: string;
  currency?: string;
  timezone: string;
  asOf: number;
  startAt: number;
  endAtExclusive: number;
  interval: AnalyticsInterval;
  filters?: AnalyticsFilter[];
  report: ReportWindowResult | null;
  funnels: FunnelRecord[];
  funnelResults: FunnelWindowResult[];
  preferencesRevision: number;
  primaryGoal?: string;
  readOnly?: boolean;
  onFilter: (key: string, value: string) => void;
  onPrimaryGoalChange?: (goal: string) => void;
  onFunnelsSaved?: () => void;
  onOpenPerson?: (target: Person360Target) => void;
};

type FunnelSession = {
  id: number;
  draft: ExploreFunnel;
  editing: boolean;
  error: string;
};

const tabs: Tab[] = ["Goal", "Funnel", "User", "Journey"];
const funnelBandStops = [
  "#365b75",
  "#4c7596",
  "#658bb3",
  "#7a9dcc",
  "#7fb9e6",
  "#8ac9fa",
] as const;

const n = (value: number) => Math.round(value).toLocaleString("en-US");
const percent = (value: number | null) =>
  value === null ? "—" : (Math.round(value * 100) / 100).toFixed(1).replace(/\.0$/, "") + "%";
const compactCount = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const formatStepVisitors = (count: number) => {
  const value =
    count >= 1000 ? compactCount.format(count).toLowerCase() : n(count);
  return `${value} ${count === 1 ? "visitor" : "visitors"}`;
};
const formatDropBadge = (drop: number | null) => {
  if (drop === null || Math.abs(drop) < 0.05) return "0%";
  return `−${drop.toFixed(1)}%`;
};

function ArrowRightMini({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        d="M2 8a.75.75 0 0 1 .75-.75h8.69L8.22 4.03a.75.75 0 0 1 1.06-1.06l4.5 4.5a.75.75 0 0 1 0 1.06l-4.5 4.5a.75.75 0 0 1-1.06-1.06l3.22-3.22H2.75A.75.75 0 0 1 2 8Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function ArrowUpRightMini({
  size = 12,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        d="M4.22 11.78a.75.75 0 0 1 0-1.06L9.44 5.5H5.75a.75.75 0 0 1 0-1.5h5.5a.75.75 0 0 1 .75.75v5.5a.75.75 0 0 1-1.5 0V6.56l-5.22 5.22a.75.75 0 0 1-1.06 0Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function LucidePlus({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </svg>
  );
}

function LucideX({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

function PaymentGoalIcon() {
  return (
    <svg
      className={styles.goalPaymentIcon}
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" />
      <path d="M12 18V6" />
    </svg>
  );
}

function LucideArrow({ dir, size = 14 }: { dir: "up" | "down"; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {dir === "up" ? (
        <>
          <path d="m5 12 7-7 7 7" />
          <path d="M12 19V5" />
        </>
      ) : (
        <>
          <path d="M12 5v14" />
          <path d="m19 12-7 7-7-7" />
        </>
      )}
    </svg>
  );
}

function parseFunnelSteps(stepsJson: string): FunnelStep[] {
  try {
    const parsed = JSON.parse(stepsJson) as unknown;
    return Array.isArray(parsed) ? (parsed as FunnelStep[]) : [];
  } catch {
    return [];
  }
}

export function Conversions({
  websiteId,
  siteDomain,
  currency = DEFAULT_CURRENCY,
  timezone,
  asOf,
  startAt,
  endAtExclusive,
  interval,
  filters,
  report,
  funnels,
  funnelResults,
  preferencesRevision,
  primaryGoal,
  readOnly = false,
  onFilter,
  onPrimaryGoalChange,
  onFunnelsSaved,
  onOpenPerson,
}: ConversionProps) {
  const client = useDashboardClient();
  const [tab, setTab] = useState<Tab>("Goal");
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [drawerVisitor, setDrawerVisitor] = useState<VisitorSummaryRow | null>(
    null,
  );
  const id = useId();

  const [funnelId, setFunnelId] = useState<string | null>(null);
  const [session, setSession] = useState<FunnelSession | null>(null);
  const [savingFunnel, setSavingFunnel] = useState(false);

  const visibleTabs = readOnly
    ? tabs.filter((name) => name === "Goal" || name === "Funnel")
    : tabs;

  const navigate = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (savingFunnel) return;
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % visibleTabs.length
        : event.key === "ArrowLeft"
          ? (index + visibleTabs.length - 1) % visibleTabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? visibleTabs.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    setTab(visibleTabs[next]);
    document.getElementById(`${id}-${visibleTabs[next]}`)?.focus();
  };

  const goalSummaryItems = useMemo(() => {
    const rawGoals = report?.breakdowns.goal ?? [];
    const list: { name: string; completions: number | null }[] = rawGoals.map(
      (g) => ({
        name: g.value,
        completions: g.events,
      }),
    );
    if (!list.some((g) => g.name === "@payment")) {
      list.push({
        name: "@payment",
        completions: report?.summary.payments ?? 0,
      });
    }
    return list;
  }, [report]);

  const parsedFunnels: ExploreFunnel[] = useMemo(
    () =>
      [...funnels]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((record) => ({
          id: record.funnelId || record.id,
          name: record.name,
          steps: parseFunnelSteps(record.stepsJson),
        })),
    [funnels],
  );

  return (
    <section
      className={styles.card}
      aria-label="Conversions and visitor journeys"
    >
      <div className={styles.cardHeader}>
        <div className={styles.tabs} role="tablist" aria-label="Conversion view">
          {visibleTabs.map((name, index) => (
            <button
              type="button"
              id={`${id}-${name}`}
              key={name}
              role="tab"
              disabled={savingFunnel}
              aria-selected={tab === name}
              aria-controls={`${id}-panel`}
              tabIndex={tab === name ? 0 : -1}
              onClick={() => setTab(name)}
              onKeyDown={(event) => navigate(event, index)}
            >
              {name}
            </button>
          ))}
        </div>
        <div
          className={styles.conversionTools}
          ref={setToolbar}
          hidden={tab === "Funnel"}
        />
      </div>
      <div
        id={`${id}-panel`}
        className={styles.panel}
        role="tabpanel"
        aria-labelledby={`${id}-${tab}`}
      >
        {tab === "Goal" ? (
          <GoalOverview
            websiteId={websiteId}
            toolbar={toolbar}
            currency={currency}
            timezone={timezone}
            asOf={asOf}
            startAt={startAt}
            endAtExclusive={endAtExclusive}
            filters={filters}
            report={report}
            primaryGoal={primaryGoal}
            readOnly={readOnly}
            onFilter={onFilter}
            onPrimaryGoalChange={onPrimaryGoalChange}
          />
        ) : tab === "Funnel" ? (
          <FunnelPanel
            websiteId={websiteId}
            currency={currency}
            timezone={timezone}
            asOf={asOf}
            startAt={startAt}
            endAtExclusive={endAtExclusive}
            interval={interval}
            filters={filters}
            funnels={parsedFunnels}
            funnelResults={funnelResults}
            goalNames={goalSummaryItems.map((g) => g.name)}
            funnelId={funnelId}
            setFunnelId={setFunnelId}
            session={session}
            setSession={setSession}
            saving={savingFunnel}
            readOnly={readOnly}
            onFilter={onFilter}
            onSaveFunnels={async (nextFunnels, nextSelectedId) => {
              setSavingFunnel(true);
              try {
                await client.saveFunnels(
                  websiteId,
                  nextFunnels,
                  preferencesRevision,
                );
                setSession(null);
                setFunnelId(nextSelectedId);
                onFunnelsSaved?.();
                return null;
              } catch (err) {
                return err instanceof Error
                  ? err.message
                  : "Couldn’t save funnel changes. Please try again.";
              } finally {
                setSavingFunnel(false);
              }
            }}
          />
        ) : tab === "User" ? (
          <ConversionVisitors
            websiteId={websiteId}
            active={tab === "User"}
            toolbar={toolbar}
            startAt={startAt}
            endAtExclusive={endAtExclusive}
            timezone={timezone}
            currency={currency}
            filters={filters}
            asOf={asOf}
            onSelect={setDrawerVisitor}
            onOpenPerson={onOpenPerson}
          />
        ) : (
          <ConversionDirectory
            websiteId={websiteId}
            active={tab === "Journey"}
            toolbar={toolbar}
            goals={goalSummaryItems}
            timezone={timezone}
            currency={currency}
            startAt={startAt}
            endAtExclusive={endAtExclusive}
            filters={filters}
            asOf={asOf}
            onSelect={setDrawerVisitor}
            onOpenPerson={onOpenPerson}
          />
        )}
      </div>
      {drawerVisitor && (
        <VisitorJourneyModal
          websiteId={websiteId}
          siteDomain={siteDomain}
          visitor={drawerVisitor}
          asOf={asOf}
          timezone={timezone}
          currency={currency}
          onClose={() => setDrawerVisitor(null)}
          onFilter={onFilter}
          onOpenPerson={onOpenPerson}
        />
      )}
    </section>
  );
}

type GoalTrendPoint = {
  at: number;
  values: number[];
};

function buildGoalTrend(
  plotted: ReadonlyArray<{ name: string }>,
  goalSeriesMap: Record<
    string,
    Array<{ at: number; visitors: number; completions: number }>
  >,
  fallbackSeries: ReadonlyArray<{ startAt: number }> | undefined,
  trendMetric: "visitors" | "completions",
): GoalTrendPoint[] {
  if (!plotted.length) return [];
  const slotKey =
    Object.keys(goalSeriesMap).find((k) => goalSeriesMap[k]?.length) ?? null;
  const baseTimes = slotKey
    ? goalSeriesMap[slotKey].map((pt) => pt.at)
    : (fallbackSeries ?? []).map((pt) => pt.startAt);
  return baseTimes.map((at, idx) => ({
    at,
    values: plotted.map((goal) => {
      const series = goalSeriesMap[goal.name];
      const pt =
        series?.[idx]?.at === at
          ? series[idx]
          : (series?.find((entry) => entry.at === at) ?? series?.[idx]);
      return pt ? pt[trendMetric] : 0;
    }),
  }));
}

function GoalTrendChart({
  trend,
  plotted,
  settings,
  goalColour,
  timezone,
  plotWidth,
  onResize,
  hoveredGoal,
  onInspectGoal,
  highlightPrimary = false,
  compact = false,
  ariaLabel,
  emptyMessage,
}: {
  trend: GoalTrendPoint[];
  plotted: ReadonlyArray<{ name: string }>;
  settings: ReturnType<typeof useGoalPreferences>["settings"];
  goalColour: (name: string) => string;
  timezone: string;
  plotWidth: number;
  onResize: (width: number) => void;
  hoveredGoal?: string | null;
  onInspectGoal?: (name: string) => void;
  highlightPrimary?: boolean;
  compact?: boolean;
  ariaLabel: string;
  emptyMessage: string;
}) {
  if (!trend.length || !plotted.length) {
    return <p className={styles.empty}>{emptyMessage}</p>;
  }

  const bucketDuration = trend.length > 1 ? trend[1].at - trend[0].at : 0;
  const singleHourlyDay =
    bucketDuration === 3_600_000 && trend.length >= 23 && trend.length <= 25;
  const hourStep = Math.ceil(
    trend.length / Math.max(1, Math.floor(plotWidth / 54)),
  );
  const ticks =
    singleHourlyDay && plotWidth > 0
      ? trend
          .filter((_, index) => (index + 1) % hourStep === 0)
          .map((row) => row.at)
      : undefined;
  const trendDate = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    ...(bucketDuration > 0 && bucketDuration < 86_400_000
      ? ({ hour: "2-digit", minute: "2-digit" } as const)
      : {}),
  });
  const trendTick = (at: number) =>
    singleHourlyDay ? hourTick(at, timezone) : trendDate.format(at);

  return (
    <div className={styles.trendChart} role="img" aria-label={ariaLabel}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} onResize={onResize}>
        <LineChart
          data={trend}
          margin={
            compact
              ? { top: 8, right: 8, bottom: 0, left: -16 }
              : { top: 10, right: 9, bottom: 0, left: -15 }
          }
          accessibilityLayer
        >
          <CartesianGrid
            stroke="var(--chart-grid)"
            strokeDasharray="3 3"
            vertical={false}
          />
          <XAxis
            dataKey="at"
            tickFormatter={trendTick}
            ticks={ticks}
            interval={ticks ? 0 : "preserveEnd"}
            tick={{ fill: "var(--chart-tick, #595d64)", fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            minTickGap={plotWidth > 0 && plotWidth < 440 ? 48 : 35}
          />
          <YAxis
            allowDecimals={false}
            domain={[0, (max: number) => Math.max(1, max)]}
            tick={{ fill: "var(--chart-tick, #595d64)", fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            width={compact ? 42 : 48}
          />
          <Tooltip
            labelFormatter={(value) =>
              new Date(Number(value)).toLocaleString("en-US", {
                timeZone: timezone,
                dateStyle: "medium",
                timeStyle: "short",
              })
            }
            contentStyle={{
              minWidth: compact ? 200 : 256,
              maxWidth: compact ? 260 : 288,
              background: "light-dark(#282828, #4d4d4d)",
              border: "none",
              borderRadius: 12,
              padding: compact ? "10px 12px" : "16px",
              color: "#ffffff",
              fontSize: compact ? 12 : 14,
              fontVariantNumeric: "tabular-nums",
              boxShadow:
                "0 18px 50px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(255, 255, 255, 0.1)",
            }}
            itemStyle={{
              color: "#ffffff",
              fontSize: compact ? 12 : 14,
              padding: "2px 0",
            }}
            labelStyle={{
              color: "rgba(255, 255, 255, 0.78)",
              paddingBottom: compact ? 6 : 8,
              marginBottom: compact ? 6 : 8,
              borderBottom: "1px solid rgba(255, 255, 255, 0.1)",
              fontWeight: 500,
              fontSize: compact ? 12 : 13,
            }}
            formatter={(value, name) => [n(Number(value)), String(name)]}
          />
          {plotted.map((goal, index) => (
            <Line
              key={goal.name}
              data-goal={goal.name}
              type="monotone"
              name={
                settings.get(goal.name)?.displayName || goalTitle(goal.name)
              }
              dataKey={(point) => point.values[index]}
              stroke={goalColour(goal.name)}
              strokeWidth={
                hoveredGoal === goal.name
                  ? 2
                  : highlightPrimary && index === 0
                    ? 2.25
                    : 1.5
              }
              strokeOpacity={
                hoveredGoal
                  ? hoveredGoal === goal.name
                    ? 1
                    : 0.25
                  : highlightPrimary && index > 0
                    ? 0.72
                    : 0.86
              }
              dot={trend.length === 1 ? { r: 3 } : false}
              activeDot={
                onInspectGoal
                  ? { r: 4, onClick: () => onInspectGoal(goal.name) }
                  : { r: 4 }
              }
              onClick={onInspectGoal ? () => onInspectGoal(goal.name) : undefined}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function GoalOverview({
  websiteId,
  toolbar,
  currency,
  timezone,
  asOf,
  startAt,
  endAtExclusive,
  filters,
  report,
  primaryGoal,
  readOnly,
  onFilter,
  onPrimaryGoalChange,
}: {
  websiteId: string;
  toolbar: HTMLDivElement | null;
  currency: string;
  timezone: string;
  asOf: number;
  startAt: number;
  endAtExclusive: number;
  filters?: AnalyticsFilter[];
  report: ReportWindowResult | null;
  primaryGoal?: string;
  readOnly: boolean;
  onFilter: (key: string, value: string) => void;
  onPrimaryGoalChange?: (goal: string) => void;
}) {
  const client = useDashboardClient();
  const preferences = useGoalPreferences();
  const { settings } = preferences;
  const [query, setQuery] = useState("");
  const [selectedGoal, setSelectedGoal] = useState<string>("");
  const [hoveredGoal, setHoveredGoal] = useState<string | null>(null);
  const [trendMetric, setTrendMetric] = useState<"visitors" | "completions">(
    "visitors",
  );
  const [compareGoals, setCompareGoals] = useState<string[] | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [plotWidth, setPlotWidth] = useState(0);
  const [modalPlotWidth, setModalPlotWidth] = useState(0);
  const detailsRef = useRef<HTMLDialogElement>(null);
  const goalOpenerRef = useRef<Element | null>(null);

  const siteVisitors = report?.summary.visitors ?? 0;

  const ordered = useMemo(() => {
    const rawGoals = report?.breakdowns.goal ?? [];
    const seen = new Set(rawGoals.map((g) => g.value));
    const list = rawGoals.map((g) => ({
      name: g.value,
      visitors: g.visitors,
      completions: g.events,
      payments: g.payments,
      revenueMinor: g.revenueMinor,
      visitorRatePercent:
        siteVisitors > 0 ? (g.visitors / siteVisitors) * 100 : null,
    }));
    if (
      !seen.has("@payment") &&
      ((report?.summary.payments ?? 0) > 0 || settings.has("@payment"))
    ) {
      list.push({
        name: "@payment",
        visitors: report?.summary.customers ?? 0,
        completions: report?.summary.payments ?? 0,
        payments: report?.summary.payments ?? 0,
        revenueMinor: report?.summary.netFlowMinor ?? 0,
        visitorRatePercent:
          siteVisitors > 0 && report
            ? (report.summary.customers / siteVisitors) * 100
            : null,
      });
    }
    for (const entry of settings.values()) {
      if (!seen.has(entry.eventName) && entry.eventName !== "@payment") {
        list.push({
          name: entry.eventName,
          visitors: 0,
          completions: 0,
          payments: 0,
          revenueMinor: 0,
          visitorRatePercent: 0,
        });
      }
    }
    return list.sort((a, b) => {
      const orderDiff =
        (settings.get(a.name)?.sortOrder ?? Number.MAX_SAFE_INTEGER) -
        (settings.get(b.name)?.sortOrder ?? Number.MAX_SAFE_INTEGER);
      if (orderDiff !== 0) return orderDiff;
      return b[trendMetric] - a[trendMetric] || a.name.localeCompare(b.name);
    });
  }, [report, settings, siteVisitors, trendMetric]);

  const term = query.trim().toLowerCase();
  const visible = ordered.filter((goal) => {
    const pref = settings.get(goal.name);
    if (pref?.hidden) return false;
    if (!term) return true;
    return [goal.name, goalTitle(goal.name), pref?.displayName].some((val) =>
      val?.toLowerCase().includes(term),
    );
  });

  const colours = goalDisplayColors(
    ordered.map((g) => g.name),
    new Map(
      [...settings.entries()].map(([k, v]) => [k, { color: v.color }]),
    ),
  );
  const choices = ordered.filter((goal) => !settings.get(goal.name)?.hidden);
  const currentGoal =
    choices.find((goal) => goal.name === selectedGoal) ?? choices[0];
  const alternatives = choices.filter(
    (goal) => goal.name !== currentGoal?.name,
  );
  const compared =
    compareGoals === null
      ? alternatives.slice(0, 11)
      : alternatives.filter((goal) => compareGoals.includes(goal.name));
  const plotted = term
    ? visible.slice(0, 12)
    : currentGoal
      ? [currentGoal, ...compared]
      : [];

  const modalPlotted = useMemo(
    () => (currentGoal ? [currentGoal, ...compared] : []),
    [currentGoal, compared],
  );
  const goalSeriesMap = getGoalSeriesFromReport(report);
  const trend = useMemo(
    () => buildGoalTrend(plotted, goalSeriesMap, report?.series, trendMetric),
    [plotted, goalSeriesMap, report?.series, trendMetric],
  );
  const modalTrend = useMemo(
    () =>
      buildGoalTrend(modalPlotted, goalSeriesMap, report?.series, trendMetric),
    [modalPlotted, goalSeriesMap, report?.series, trendMetric],
  );

  const goalColour = (name: string) => colours.get(name)?.stroke ?? "#8dcdff";
  const goalFill = (name: string) =>
    colours.get(name)?.fill ?? "rgba(141, 205, 255, 0.14)";
  const largest = Math.max(1, ...visible.map((g) => g[trendMetric]));

  const inspectGoal = (name: string) => {
    goalOpenerRef.current = document.activeElement;
    setSelectedGoal(name);
    setInspecting(true);
    detailsRef.current?.showModal();
  };

  const [goalProperties, setGoalProperties] =
    useState<GoalPropertiesResult | null>(null);
  const [selectedProperty, setSelectedProperty] = useState<string | null>(null);
  const [propertyValues, setPropertyValues] =
    useState<GoalPropertiesResult | null>(null);
  const [propertiesError, setPropertiesError] = useState("");
  const filterKey = JSON.stringify(filters ?? []);

  useEffect(() => {
    if (!inspecting || !currentGoal) return;
    let active = true;
    setSelectedProperty(null);
    setPropertyValues(null);
    setPropertiesError("");
    void client
      .getGoalProperties(websiteId, currentGoal.name, {
        websiteId,
        eventName: currentGoal.name,
        startAt,
        endAtExclusive,
        timezone,
        filters,
        limit: 20,
        offset: 0,
        asOf,
      })
      .then(
        (res) => {
          if (active) {
            setGoalProperties(res);
            setPropertiesError("");
          }
        },
        (err) => {
          if (active) {
            setGoalProperties(null);
            setPropertiesError(
              err instanceof Error
                ? err.message
                : "Could not load goal properties.",
            );
          }
        },
      );
    return () => {
      active = false;
    };
  }, [
    client,
    websiteId,
    inspecting,
    currentGoal,
    startAt,
    endAtExclusive,
    timezone,
    filterKey,
    filters,
    asOf,
  ]);

  useEffect(() => {
    if (!inspecting || !currentGoal || !selectedProperty) return;
    let active = true;
    setPropertiesError("");
    void client
      .getGoalProperties(websiteId, currentGoal.name, {
        websiteId,
        eventName: currentGoal.name,
        propertyName: selectedProperty,
        startAt,
        endAtExclusive,
        timezone,
        filters,
        limit: 50,
        offset: 0,
        asOf,
      })
      .then(
        (res) => {
          if (active) {
            setPropertyValues(res);
            setPropertiesError("");
          }
        },
        (err) => {
          if (active) {
            setPropertyValues(null);
            setPropertiesError(
              err instanceof Error
                ? err.message
                : "Could not load property values.",
            );
          }
        },
      );
    return () => {
      active = false;
    };
  }, [
    client,
    websiteId,
    inspecting,
    currentGoal,
    selectedProperty,
    startAt,
    endAtExclusive,
    timezone,
    filterKey,
    filters,
    asOf,
  ]);

  return (
    <>
      <GoalToolbar
        websiteId={websiteId}
        toolbar={toolbar}
        query={query}
        setQuery={setQuery}
        preferences={preferences}
        readOnly={readOnly}
        items={ordered.map((goal) => ({
          id: goal.name,
          label: goalTitle(goal.name),
          count: n(goal[trendMetric]),
        }))}
      />
      <div className={styles.goalOverview}>
        <div className={styles.goalPlot}>
          <GoalTrendChart
            trend={trend}
            plotted={plotted}
            settings={settings}
            goalColour={goalColour}
            timezone={timezone}
            plotWidth={plotWidth}
            onResize={setPlotWidth}
            hoveredGoal={hoveredGoal}
            onInspectGoal={inspectGoal}
            ariaLabel={`Goal ${trendMetric} over time in ${timezone}`}
            emptyMessage={
              plotted.length
                ? "You have no trend values for this goal."
                : "No recorded goals in this period."
            }
          />
        </div>
        <div className={styles.goalRanking} aria-label="Goal totals">
          {visible.map((goal) => {
            const customLabel = settings.get(goal.name)?.displayName;
            const isPayment = goal.name === "@payment";
            const name = customLabel || goalTitle(goal.name);
            const valueCount = n(goal[trendMetric]);
            const rate = percent(goal.visitorRatePercent);
            const description =
              goal.visitorRatePercent === null
                ? "Share of site visitors unavailable for this period."
                : rate + " of site visitors completed this goal.";
            return (
              <button
                type="button"
                key={goal.name}
                data-goal={goal.name}
                onClick={() => inspectGoal(goal.name)}
                onMouseEnter={() => setHoveredGoal(goal.name)}
                onMouseLeave={() =>
                  setHoveredGoal((curr) => (curr === goal.name ? null : curr))
                }
                onFocus={() => setHoveredGoal(goal.name)}
                onBlur={() =>
                  setHoveredGoal((curr) => (curr === goal.name ? null : curr))
                }
                aria-label={name + " " + valueCount}
                title={description}
                aria-expanded={inspecting && currentGoal?.name === goal.name}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: (100 * goal[trendMetric]) / largest + "%",
                    backgroundColor: goalFill(goal.name),
                  }}
                />
                <strong title={name}>
                  {isPayment && !customLabel && <PaymentGoalIcon />}
                  {name}
                </strong>
                <b>{valueCount}</b>
                <small>{rate}</small>
              </button>
            );
          })}
          {!visible.length && (
            <p className={styles.empty}>
              {currentGoal
                ? "No matching goals."
                : "No visible goals in this period."}
            </p>
          )}
        </div>
      </div>

      {currentGoal && (
        <dialog
          ref={detailsRef}
          className={styles.goalInspector}
          aria-label="Goal details"
          onClose={() => {
            setInspecting(false);
            if (
              goalOpenerRef.current instanceof HTMLElement &&
              goalOpenerRef.current.isConnected
            ) {
              goalOpenerRef.current.focus({ preventScroll: true });
            }
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) detailsRef.current?.close();
          }}
        >
          <div className={styles.goalInspectorInner}>
            <div className={styles.sectionHeader}>
              <h2>
                {settings.get(currentGoal.name)?.displayName ||
                  goalTitle(currentGoal.name)}
              </h2>
              <button
                className={styles.button}
                type="button"
                onClick={() => detailsRef.current?.close()}
              >
                Close details
              </button>
            </div>
            <p>
              <code>{currentGoal.name}</code>
            </p>
            {settings.get(currentGoal.name)?.description && (
              <p>{settings.get(currentGoal.name)!.description}</p>
            )}
            <div className={styles.goalTrendHeader}>
              <label className={styles.goalSelector}>
                Goal
                <select
                  className={styles.field}
                  aria-label="Goal"
                  value={currentGoal.name}
                  onChange={(event) => setSelectedGoal(event.target.value)}
                >
                  {choices.map((goal) => (
                    <option key={goal.name} value={goal.name}>
                      {settings.get(goal.name)?.displayName ||
                        goalTitle(goal.name)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className={styles.textButton}
                onClick={() => {
                  detailsRef.current?.close();
                  onFilter("goal", currentGoal.name);
                }}
              >
                Filter goal
                <ArrowUpRightMini size={12} />
              </button>
              {onPrimaryGoalChange && (
                <button
                  type="button"
                  className={styles.textButton}
                  disabled={primaryGoal === currentGoal.name}
                  onClick={() => {
                    detailsRef.current?.close();
                    onPrimaryGoalChange(currentGoal.name);
                  }}
                >
                  {primaryGoal === currentGoal.name
                    ? "#1 KPI"
                    : "Set as #1 KPI"}
                </button>
              )}
            </div>
            <div className={styles.goalKpis}>
              <div>
                <span>Visitors</span>
                <strong>{n(currentGoal.visitors)}</strong>
              </div>
              <div>
                <span>Completions</span>
                <strong>{n(currentGoal.completions)}</strong>
              </div>
              <div>
                <span>Visitor rate</span>
                <strong>{percent(currentGoal.visitorRatePercent)}</strong>
              </div>
            </div>
            <dl className={styles.goalMoney}>
              <div>
                <dt>Net revenue</dt>
                <dd>{formatMinorMoney(currentGoal.revenueMinor, currency)}</dd>
              </div>
              <div>
                <dt>Payments</dt>
                <dd>{n(currentGoal.payments)}</dd>
              </div>
            </dl>
            <div className={styles.goalTrend}>
              <div className={styles.trendHeading}>
                <h3>
                  {settings.get(currentGoal.name)?.displayName ||
                    goalTitle(currentGoal.name)}{" "}
                  over time
                </h3>
                {alternatives.length > 0 && (
                  <details className={styles.compareDetails}>
                    <summary>Compare goals ({compared.length})</summary>
                    <div className={styles.compareMenu}>
                      {alternatives.map((goal) => (
                        <label className={styles.goalSelector} key={goal.name}>
                          <input
                            type="checkbox"
                            checked={compared.some(
                              (item) => item.name === goal.name,
                            )}
                            onChange={(event) => {
                              const names = compared.map((item) => item.name);
                              setCompareGoals(
                                event.target.checked
                                  ? [...names, goal.name]
                                  : names.filter((name) => name !== goal.name),
                              );
                            }}
                          />
                          <span
                            className={styles.goalDot}
                            style={{ backgroundColor: goalColour(goal.name) }}
                            aria-hidden="true"
                          />
                          {settings.get(goal.name)?.displayName ||
                            goalTitle(goal.name)}
                        </label>
                      ))}
                    </div>
                  </details>
                )}
                <div
                  className={styles.metricToggle}
                  aria-label="Goal trend metric"
                >
                  {(["visitors", "completions"] as const).map((metric) => (
                    <button
                      type="button"
                      key={metric}
                      aria-pressed={trendMetric === metric}
                      onClick={() => setTrendMetric(metric)}
                    >
                      {metric === "visitors" ? "Visitors" : "Completions"}
                    </button>
                  ))}
                </div>
              </div>
              {inspecting && (
                <>
                  <GoalTrendChart
                    trend={modalTrend}
                    plotted={modalPlotted}
                    settings={settings}
                    goalColour={goalColour}
                    timezone={timezone}
                    plotWidth={modalPlotWidth}
                    onResize={setModalPlotWidth}
                    highlightPrimary
                    compact
                    ariaLabel={`${settings.get(currentGoal.name)?.displayName || goalTitle(currentGoal.name)} ${trendMetric} over time in ${timezone}`}
                    emptyMessage="You have no trend values for this goal."
                  />
                  {modalPlotted.length > 0 && (
                    <div className={styles.trendLegend}>
                      {modalPlotted.map((goal, idx) => (
                        <span
                          key={goal.name}
                          className={
                            idx === 0
                              ? `${styles.trendLegendItem} ${styles.trendLegendPrimary}`
                              : styles.trendLegendItem
                          }
                        >
                          <span
                            className={styles.goalDot}
                            style={{ backgroundColor: goalColour(goal.name) }}
                            aria-hidden="true"
                          />
                          {settings.get(goal.name)?.displayName ||
                            goalTitle(goal.name)}
                        </span>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
            <h3>Properties</h3>
            {propertiesError ? (
              <p role="alert" className={styles.warning}>
                {propertiesError}
              </p>
            ) : null}
            {goalProperties?.rows.length ? (
              <div className={styles.properties}>
                {goalProperties.rows.map((prop) => (
                  <div key={prop.key}>
                    <button
                      type="button"
                      className={`${styles.textButton} ${styles.propertyToggle}`}
                      onClick={() =>
                        setSelectedProperty(
                          selectedProperty === prop.key ? null : prop.key,
                        )
                      }
                    >
                      <span>{prop.key}</span>
                      <span>
                        {n(prop.visitors)} visitors · {n(prop.completions)}{" "}
                        completions
                      </span>
                    </button>
                    {selectedProperty === prop.key && propertyValues?.rows.length ? (
                      <ul>
                        {propertyValues.rows.map((valRow) => (
                          <li key={valRow.key}>
                            <button
                              type="button"
                              onClick={() => {
                                detailsRef.current?.close();
                                onFilter(
                                  `metadata.${prop.key}`,
                                  valRow.key,
                                );
                              }}
                            >
                              <span>{valRow.key || "(empty)"}</span>
                              <span>
                                {n(valRow.visitors)} visitors ·{" "}
                                {n(valRow.completions)} completions
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : !propertiesError ? (
              <p className={styles.muted}>
                No collected properties for this goal in this period.
              </p>
            ) : null}
          </div>
        </dialog>
      )}
    </>
  );
}

function FunnelPanel({
  websiteId,
  currency,
  timezone,
  asOf,
  startAt,
  endAtExclusive,
  interval,
  filters,
  funnels,
  funnelResults,
  goalNames,
  funnelId,
  setFunnelId,
  session,
  setSession,
  saving,
  readOnly,
  onFilter,
  onSaveFunnels,
}: {
  websiteId: string;
  currency: string;
  timezone: string;
  asOf: number;
  startAt: number;
  endAtExclusive: number;
  interval: AnalyticsInterval;
  filters?: AnalyticsFilter[];
  funnels: ExploreFunnel[];
  funnelResults: FunnelWindowResult[];
  goalNames: string[];
  funnelId: string | null;
  setFunnelId: (id: string | null) => void;
  session: FunnelSession | null;
  setSession: (session: FunnelSession | null) => void;
  saving: boolean;
  readOnly: boolean;
  onFilter: (key: string, value: string) => void;
  onSaveFunnels: (
    funnels: ExploreFunnel[],
    nextId: string | null,
  ) => Promise<string | null>;
}) {
  const client = useDashboardClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [funnelError, setFunnelError] = useState("");
  const [funnelRetry, setFunnelRetry] = useState(0);
  const [fetched, setFetched] = useState<Record<string, FunnelResult>>({});
  const [funnelListOverflowing, setFunnelListOverflowing] = useState(false);
  const manage = useRef<HTMLDetailsElement>(null);
  const funnelListRef = useRef<HTMLDivElement>(null);

  const selected =
    funnels.find((item) => item.id === funnelId) ?? funnels[0] ?? null;
  const embeddedResult = selected
    ? funnelResults.find((item) => item.funnelId === selected.id)
    : undefined;

  const queryKey = JSON.stringify({
    websiteId,
    funnelId: selected?.id,
    startAt,
    endAtExclusive,
    filters,
    asOf,
  });

  useEffect(() => {
    if (!selected || embeddedResult) {
      setFunnelError("");
      return;
    }
    let active = true;
    setFunnelError("");
    void client
      .getFunnelResults(websiteId, selected.id, {
        websiteId,
        startAt,
        endAtExclusive,
        timezone,
        interval: interval === "minute" ? "hour" : interval,
        filters,
        asOf,
      })
      .then(
        (res) => {
          if (active) {
            setFetched((prev) => ({ ...prev, [queryKey]: res }));
            setFunnelError("");
          }
        },
        (err) => {
          if (active) {
            setFunnelError(
              err instanceof Error
                ? err.message
                : "Could not load funnel results.",
            );
          }
        },
      );
    return () => {
      active = false;
    };
  }, [
    client,
    websiteId,
    selected,
    embeddedResult,
    queryKey,
    startAt,
    endAtExclusive,
    timezone,
    interval,
    filters,
    asOf,
    funnelRetry,
  ]);

  const activeResult: FunnelWindowResult | null =
    embeddedResult ??
    fetched[queryKey] ??
    (selected
      ? {
          funnelId: selected.id,
          steps: selected.steps.map((s) => ({
            id: s.id,
            name: s.name || s.value,
            kind: s.kind,
            visitors: 0,
            ratePercent: null,
            dropoff: 0,
            dropoffPercent: 0,
            revenueMinor: 0,
            bestCountry: null,
            bestReferrer: null,
          })),
        }
      : null);

  const editing = !!session;

  useEffect(() => {
    const el = funnelListRef.current;
    if (!el || editing) {
      setFunnelListOverflowing(false);
      return;
    }
    const measure = () => {
      setFunnelListOverflowing(el.scrollWidth > el.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [funnels, editing, selected?.id]);

  const nextId = () =>
    "funnel-" +
    (typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Date.now().toString(36));

  const add = () => {
    setSaveError("");
    setConfirmDelete(false);
    setSession({
      id: Date.now(),
      editing: false,
      error: "",
      draft: {
        id: nextId(),
        name: "",
        steps: [
          { name: "Landing page", kind: "pageview", value: "/" },
          {
            name: goalNames[0] ? goalTitle(goalNames[0]) : "Signup",
            kind: "goal",
            value: goalNames[0] ?? "signup_started",
          },
        ],
      },
    });
  };

  const edit = () => {
    if (!selected) return;
    if (manage.current) manage.current.open = false;
    setSaveError("");
    setConfirmDelete(false);
    setSession({
      id: Date.now(),
      editing: true,
      error: "",
      draft: structuredClone(selected),
    });
  };

  const move = (direction: -1 | 1) => {
    if (!selected) return;
    const index = funnels.findIndex((item) => item.id === selected.id);
    if (index < 0) return;
    const next = [...funnels];
    [next[index], next[index + direction]] = [
      next[index + direction],
      next[index],
    ];
    if (manage.current) manage.current.open = false;
    setSaveError("");
    void onSaveFunnels(next, selected.id).then((err) => {
      if (err) setSaveError(err);
    });
  };

  const selectedIndex = selected
    ? funnels.findIndex((item) => item.id === selected.id)
    : -1;

  return editing && session ? (
    <FunnelEditor
      draft={session.draft}
      editing={session.editing}
      error={session.error}
      saveError={saveError}
      saving={saving}
      goalNames={goalNames}
      setDraft={(draft) => setSession({ ...session, draft })}
      setError={(error) => setSession({ ...session, error })}
      onCancel={() => {
        setSession(null);
        setSaveError("");
      }}
      onSave={async (normalized) => {
        setSaveError("");
        const exists = funnels.some((f) => f.id === normalized.id);
        const nextFunnels = exists
          ? funnels.map((f) => (f.id === normalized.id ? normalized : f))
          : [...funnels, normalized];
        const err = await onSaveFunnels(nextFunnels, normalized.id);
        if (err) {
          setSaveError(err);
        }
      }}
    />
  ) : (
    <div className={styles.funnelLayout}>
      <div className={styles.funnelMain}>
        {saveError && (
          <p
            className={`${styles.warning} ${styles.funnelBanner} ${styles.saveError}`}
            role="alert"
          >
            {saveError}
          </p>
        )}
        {funnelError && (
          <div className={`${styles.warning} ${styles.funnelBanner}`} role="alert">
            <span>{funnelError}</span>{" "}
            <button
              type="button"
              className={styles.textButton}
              onClick={() => setFunnelRetry((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        )}
        {selected && activeResult ? (
          <FunnelSegment
            key={selected.id}
            startAt={startAt}
            endAtExclusive={endAtExclusive}
            timezone={timezone}
            currency={currency}
            funnel={activeResult}
            definition={selected}
            onFilter={onFilter}
          />
        ) : (
          <p className={styles.empty}>
            No funnels configured yet. Create a funnel to inspect step conversion.
          </p>
        )}
      </div>
      <aside className={styles.funnelChooser} aria-label="Choose funnel">
        {!readOnly && selected && (
          <details
            ref={manage}
            className={styles.funnelOptions}
            onKeyDown={(event) => {
              if (event.key === "Escape" && manage.current) {
                manage.current.open = false;
              }
            }}
            onBlur={(event) => {
              if (
                manage.current &&
                !manage.current.contains(event.relatedTarget)
              ) {
                manage.current.open = false;
              }
            }}
          >
            <summary aria-label="Manage funnel" title="Manage funnel">
              <svg
                width={16}
                height={16}
                viewBox="0 0 16 16"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="3.5" cy="8" r="1.25" />
                <circle cx="8" cy="8" r="1.25" />
                <circle cx="12.5" cy="8" r="1.25" />
              </svg>
            </summary>
            <div className={styles.funnelActions}>
              <button
                type="button"
                className={styles.textButton}
                disabled={saving}
                onClick={edit}
              >
                Edit funnel
              </button>
              <button
                type="button"
                className={styles.textButton}
                disabled={saving || selectedIndex <= 0}
                onClick={() => move(-1)}
              >
                Move up
                <LucideArrow dir="up" size={14} />
              </button>
              <button
                type="button"
                className={styles.textButton}
                disabled={saving || selectedIndex >= funnels.length - 1}
                onClick={() => move(1)}
              >
                Move down
                <LucideArrow dir="down" size={14} />
              </button>
              <button
                type="button"
                className={styles.dangerButton}
                disabled={saving || funnels.length <= 1}
                aria-expanded={confirmDelete}
                onClick={() => setConfirmDelete(!confirmDelete)}
              >
                Delete funnel
              </button>
            </div>
          </details>
        )}
        {confirmDelete && selected && (
          <div className={styles.deleteConfirm}>
            <p>Delete “{selected.name}”?</p>
            <button
              type="button"
              className={styles.dangerButton}
              disabled={saving}
              onClick={() => {
                setConfirmDelete(false);
                setSaveError("");
                const next = funnels.filter((f) => f.id !== selected.id);
                void onSaveFunnels(next, next[0]?.id ?? null).then((err) => {
                  if (err) setSaveError(err);
                });
              }}
            >
              Delete saved funnel
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={saving}
              onClick={() => setConfirmDelete(false)}
            >
              Cancel
            </button>
          </div>
        )}
        <span className={styles.chooserTitle}>Your funnels</span>
        <div
          ref={funnelListRef}
          className={styles.funnelList}
          data-overflowing={funnelListOverflowing ? "true" : "false"}
        >
          {funnels.map((item) => (
            <button
              type="button"
              key={item.id}
              className={
                selected?.id === item.id
                  ? styles.chosenFunnel
                  : styles.funnelChoice
              }
              aria-label={item.name + ", " + item.steps.length + " steps"}
              aria-pressed={selected?.id === item.id}
              disabled={saving}
              onClick={() => {
                setConfirmDelete(false);
                setFunnelId(item.id);
              }}
            >
              <strong title={item.name}>{item.name}</strong>
              <span className={styles.funnelMeta}>
                {item.steps.length} {item.steps.length === 1 ? "step" : "steps"}
              </span>
            </button>
          ))}
        </div>
        {!readOnly && (
          <button
            type="button"
            className={styles.addFunnel}
            aria-label="Add funnel"
            disabled={saving || funnels.length >= 20}
            title={
              funnels.length >= 20
                ? "You can save up to 20 custom funnels."
                : undefined
            }
            onClick={add}
          >
            <LucidePlus size={14} />
            <strong>Funnel</strong>
          </button>
        )}
      </aside>
    </div>
  );
}

function FunnelSegment({
  startAt,
  endAtExclusive,
  timezone,
  currency,
  funnel,
  definition,
  onFilter,
}: {
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  currency: string;
  funnel: FunnelWindowResult;
  definition: ExploreFunnel;
  onFilter: (key: string, value: string) => void;
}) {
  const [stepIndex, setStepIndex] = useState<number | null>(null);
  const step = stepIndex === null ? null : funnel.steps[stepIndex];
  const rangeFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
  });

  return (
    <section
      aria-label={definition.name + " funnel results"}
      className={styles.funnelSegment}
    >
      <div className={styles.funnelScope}>
        <div className={styles.conversion}>
          <strong>
            {percent(funnel.steps.at(-1)?.ratePercent ?? null)} conversion rate
          </strong>
          <span>
            {rangeFormat.formatRange(startAt, Math.max(startAt, endAtExclusive - 1))}
          </span>
        </div>
      </div>
      {funnel.steps.length ? (
        <FunnelChart
          name={definition.name}
          funnel={funnel}
          selectedStep={stepIndex}
          onStep={(index) => setStepIndex(stepIndex === index ? null : index)}
        />
      ) : (
        <p className={styles.empty}>You have no funnel results in this window.</p>
      )}
      {step && stepIndex !== null ? (
        <div className={styles.stepDetail}>
          <div>
            <h3>
              {stepIndex + 1}. {step.name}
            </h3>
            <p>
              {n(step.visitors)}{" "}
              {step.visitors === 1 ? "visitor" : "visitors"} reached this step
              {stepIndex > 0 ? ` · ${n(step.dropoff)} dropped before it` : ""}.
            </p>
            <p>
              Net revenue from this cohort ·{" "}
              {formatMinorMoney(step.revenueMinor, currency)}
              {step.bestReferrer &&
                " · Top referrer: " + step.bestReferrer}
              {step.bestCountry && " · Top country: " + step.bestCountry}
            </p>
          </div>
          <div className={styles.stepDetailActions}>
            {definition.steps[stepIndex] &&
            !(
              definition.steps[stepIndex].kind === "pageview" &&
              definition.steps[stepIndex].value.includes("*")
            ) ? (
              <button
                type="button"
                className={styles.stepFilterBtn}
                onClick={() => {
                  const def = definition.steps[stepIndex];
                  onFilter(
                    def.kind === "goal"
                      ? "goal"
                      : def.kind === "outbound"
                        ? "exitLink"
                        : "page",
                    def.value,
                  );
                }}
              >
                Filter{" "}
                {definition.steps[stepIndex].kind === "goal"
                  ? "goal"
                  : definition.steps[stepIndex].kind === "outbound"
                    ? "destination"
                    : "page"}
                <ArrowUpRightMini size={12} />
              </button>
            ) : null}
            <button
              type="button"
              className={styles.stepCloseBtn}
              aria-label="Close step details"
              onClick={() => setStepIndex(null)}
            >
              <LucideX size={16} />
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function FunnelChart({
  name,
  funnel,
  selectedStep,
  onStep,
}: {
  name: string;
  funnel: FunnelWindowResult;
  selectedStep: number | null;
  onStep: (index: number) => void;
}) {
  const gradient = useId().replaceAll(":", "");
  const count = funnel.steps.length;
  const width = Math.max(680, count * 135);
  const column = width / count;
  const first = funnel.steps[0]?.visitors ?? 0;
  const half = (index: number) =>
    first
      ? Math.max(
          5,
          Math.max(0, Math.min(1, funnel.steps[index].visitors / first)) * 158,
        )
      : 0;
  const center = 172;
  let top = `M0 ${center - half(0)}`;
  let bottom = `L${width} ${center + half(count - 1)}`;
  const segments: { d: string; fill: string }[] = [];

  for (let index = 0; index < count; index++) {
    const start = index * column;
    const end = (index + 1) * column;
    const right = index < count - 1 ? end + 0.6 : end;
    const h0 = half(index);
    const h1 = index < count - 1 ? half(index + 1) : h0;
    const segD =
      index < count - 1
        ? `M${start} ${center - h0} L${start + column * 0.04} ${center - h0} C${start + column * 0.5} ${center - h0} ${start + column * 0.52} ${center - h1} ${end} ${center - h1} L${right} ${center - h1} L${right} ${center + h1} L${end} ${center + h1} C${start + column * 0.52} ${center + h1} ${start + column * 0.5} ${center + h0} ${start + column * 0.04} ${center + h0} L${start} ${center + h0} Z`
        : `M${start} ${center - h0} L${end} ${center - h0} L${end} ${center + h0} L${start} ${center + h0} Z`;
    segments.push({
      d: segD,
      fill: funnelBandStops[Math.min(index, funnelBandStops.length - 1)],
    });
    if (index < count - 1) {
      top += ` L${start + column * 0.04} ${center - h0} C${start + column * 0.5} ${center - h0} ${start + column * 0.52} ${center - h1} ${end} ${center - h1}`;
    }
  }
  top += ` L${width} ${center - half(count - 1)}`;
  for (let index = count - 2; index >= 0; index--) {
    const start = index * column;
    const end = (index + 1) * column;
    bottom += ` C${start + column * 0.52} ${center + half(index + 1)} ${start + column * 0.5} ${center + half(index)} ${start + column * 0.04} ${center + half(index)} L${start} ${center + half(index)}`;
    if (index === count - 2) {
      bottom =
        `L${width} ${center + half(count - 1)} L${end} ${center + half(count - 1)}` +
        bottom.slice(`L${width} ${center + half(count - 1)}`.length);
    }
  }
  const path = `${top} ${bottom} Z`;

  return (
    <div
      className={styles.funnelScroll}
      aria-label={`${name} ordered funnel`}
    >
      <div
        className={styles.funnelCanvas}
        style={{ "--funnel-steps": count } as CSSProperties}
      >
        <svg
          viewBox={`0 0 ${width} 344`}
          width="100%"
          height="344"
          preserveAspectRatio="none"
          className={styles.flow}
          role="img"
          aria-label={
            first
              ? `${n(first)} visitors at the first step; ${n(funnel.steps.at(-1)?.visitors ?? 0)} reached the final step.`
              : "No visitors reached the first step."
          }
        >
          <defs>
            <linearGradient id={gradient} x1="0" x2="1">
              {funnelBandStops.map((stopColor, stopIndex) => (
                <stop
                  key={stopColor}
                  offset={`${(stopIndex * 100) / (funnelBandStops.length - 1)}%`}
                  stopColor={stopColor}
                />
              ))}
            </linearGradient>
          </defs>
          {first ? (
            <>
              <path
                d={path}
                fill="none"
                stroke={`url(#${gradient})`}
                strokeWidth={10}
                strokeOpacity={0.66}
                strokeLinejoin="round"
              />
              {segments.map((segment, segmentIndex) => (
                <path key={segmentIndex} d={segment.d} fill={segment.fill} />
              ))}
            </>
          ) : (
            <line
              x1="0"
              x2={width}
              y1={center}
              y2={center}
              stroke="light-dark(rgba(38,38,38,0.16), rgba(222,221,220,0.16))"
              strokeDasharray="4 5"
            />
          )}
        </svg>
        <div
          className={styles.stepGrid}
          style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
        >
          {funnel.steps.map((step, index) => {
            const previous = funnel.steps[index - 1];
            const drop = previous?.visitors
              ? (step.dropoff / previous.visitors) * 100
              : null;
            return (
              <div className={styles.stepColumn} key={`${step.name}-${index}`}>
                {index > 0 ? (
                  <button
                    type="button"
                    className={styles.dropBadge}
                    onClick={() => onStep(index)}
                    aria-label={
                      drop === null
                        ? `Drop percentage unavailable before ${step.name}; ${n(step.dropoff)} visitors dropped`
                        : `${percent(drop)} dropped before ${step.name}; ${n(step.dropoff)} visitors`
                    }
                    aria-pressed={selectedStep === index}
                  >
                    <span>{formatDropBadge(drop)}</span>
                    <ArrowRightMini size={12} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className={
                    selectedStep === index
                      ? styles.selectedStep
                      : styles.stepButton
                  }
                  aria-pressed={selectedStep === index}
                  aria-label={`${n(step.visitors)} ${percent(step.ratePercent)} ${step.name} Step ${index + 1}`}
                  onClick={() => onStep(index)}
                >
                  <ArrowUpRightMini
                    size={14}
                    className={styles.stepHoverIcon}
                  />
                  <span className={styles.stepCount}>
                    {formatStepVisitors(step.visitors)}
                  </span>
                  <strong title={step.name}>{step.name}</strong>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function FunnelEditor({
  draft,
  editing,
  error,
  saveError,
  saving,
  goalNames,
  setDraft,
  setError,
  onCancel,
  onSave,
}: {
  draft: ExploreFunnel;
  editing: boolean;
  error: string;
  saveError: string;
  saving: boolean;
  goalNames: string[];
  setDraft: (draft: ExploreFunnel) => void;
  setError: (error: string) => void;
  onCancel: () => void;
  onSave: (funnel: ExploreFunnel) => void | Promise<void>;
}) {
  const listId = useId();
  const updateStep = (
    index: number,
    patch: Partial<ExploreFunnel["steps"][number]>,
  ) =>
    setDraft({
      ...draft,
      steps: draft.steps.map((step, i) =>
        i === index ? { ...step, ...patch } : step,
      ),
    });

  const move = (index: number, direction: number) => {
    const steps = [...draft.steps];
    [steps[index], steps[index + direction]] = [
      steps[index + direction],
      steps[index],
    ];
    setDraft({ ...draft, steps });
  };

  return (
    <form
      className={styles.editor}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !saving) {
          event.preventDefault();
          onCancel();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (saving) return;
        const name = draft.name.trim();
        if (!name || name.length > 80) {
          setError("Funnel name must be 1 to 80 characters.");
          return;
        }
        try {
          const preparedSteps = draft.steps.map((step) => ({
            ...step,
            name: (step.name || step.value || "Step").trim(),
            urlMatchType:
              step.kind === "pageview"
                ? step.urlMatchType ??
                  (step.value.includes("*") ? "wildcard" : "exact")
                : undefined,
          }));
          const steps = validateFunnelSteps(preparedSteps);
          setError("");
          void onSave({ id: draft.id, name, steps });
        } catch (err) {
          setError(
            err instanceof FunnelValidationError
              ? err.message
              : "Review the funnel definition.",
          );
        }
      }}
    >
      <fieldset disabled={saving} className={styles.editorFields}>
        <div className={styles.sectionHeader}>
          <h3>{editing ? "Edit funnel" : "Create funnel"}</h3>
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Close funnel editor"
            onClick={onCancel}
          >
            <LucideX size={16} />
          </button>
        </div>
        <label className={styles.formLabel}>
          Funnel name
          <input
            autoFocus
            className={styles.field}
            required
            maxLength={80}
            placeholder="e.g. Signup to upgrade"
            value={draft.name}
            onChange={(event) =>
              setDraft({ ...draft, name: event.target.value })
            }
          />
        </label>
        <datalist id={listId}>
          {goalNames.map((goal) => (
            <option
              value={goal}
              label={goal === "@payment" ? "Payment · revenue capture" : goal}
              key={goal}
            />
          ))}
        </datalist>
        <ol className={styles.editorSteps}>
          {draft.steps.map((step, index) => (
            <li key={index}>
              <span className={styles.editorNumber}>{index + 1}</span>
              <div className={styles.editorStepFields}>
                <label className={styles.formLabel}>
                  Type
                  <select
                    className={styles.field}
                    value={step.kind}
                    onChange={(event) =>
                      updateStep(index, {
                        kind: event.target.value as FunnelStep["kind"],
                      })
                    }
                  >
                    <option value="goal">Goal</option>
                    <option value="pageview">Pageview</option>
                    <option value="outbound">Outbound</option>
                  </select>
                </label>
                <label className={styles.formLabel}>
                  {step.kind === "pageview"
                    ? "Page path"
                    : step.kind === "outbound"
                      ? "Exact destination URL"
                      : "Exact goal name"}
                  <input
                    className={styles.field}
                    required
                    maxLength={1024}
                    list={step.kind === "goal" ? listId : undefined}
                    placeholder={
                      step.kind === "pageview"
                        ? "/pricing"
                        : step.kind === "outbound"
                          ? "https://example.com/docs"
                          : "signup_started"
                    }
                    value={step.value}
                    onChange={(event) =>
                      updateStep(index, { value: event.target.value })
                    }
                  />
                </label>
                <label className={styles.formLabel}>
                  Display label
                  <input
                    className={styles.field}
                    maxLength={80}
                    placeholder="Optional"
                    value={step.name}
                    onChange={(event) =>
                      updateStep(index, { name: event.target.value })
                    }
                  />
                </label>
                {step.kind === "pageview" ? (
                  <>
                    <label className={styles.formLabel}>
                      Match type
                      <select
                        className={styles.field}
                        value={
                          step.urlMatchType ??
                          (step.value.includes("*") ? "wildcard" : "exact")
                        }
                        onChange={(event) =>
                          updateStep(index, {
                            urlMatchType: event.target
                              .value as FunnelUrlMatchType,
                          })
                        }
                      >
                        {FUNNEL_URL_MATCH_TYPES.map((m) => (
                          <option key={m} value={m}>
                            {m.replaceAll("_", " ")}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className={styles.formLabel}>
                      Hostname
                      <input
                        className={styles.field}
                        maxLength={255}
                        placeholder="Any hostname"
                        value={step.hostname ?? ""}
                        onChange={(event) =>
                          updateStep(index, { hostname: event.target.value })
                        }
                      />
                    </label>
                  </>
                ) : null}
              </div>
              <div className={styles.reorder}>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={`Move step ${index + 1} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <LucideArrow dir="up" size={14} />
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={`Move step ${index + 1} down`}
                  disabled={index === draft.steps.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <LucideArrow dir="down" size={14} />
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={`Remove step ${index + 1}`}
                  disabled={draft.steps.length <= 2}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      steps: draft.steps.filter((_, i) => i !== index),
                    })
                  }
                >
                  <LucideX size={16} />
                </button>
              </div>
            </li>
          ))}
        </ol>
        {error || saveError ? (
          <p role="alert" className={`${styles.warning} ${styles.saveError}`}>
            {error || saveError}
          </p>
        ) : null}
        <div className={styles.funnelActions}>
          <button
            type="button"
            className={styles.button}
            disabled={draft.steps.length >= 20}
            onClick={() =>
              setDraft({
                ...draft,
                steps: [
                  ...draft.steps,
                  { name: "", kind: "goal", value: "" },
                ],
              })
            }
          >
            <LucidePlus size={14} />
            Add step
          </button>
          <button type="submit" className={styles.primaryButton}>
            Save funnel
          </button>
          <button
            type="button"
            className={styles.textButton}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
        <p className={styles.footnote}>
          Steps evaluate sequentially per visitor across the selected date window. Pageview patterns support wildcards such as /docs/*.
        </p>
      </fieldset>
    </form>
  );
}
