"use client";

import { useId, useMemo, useState } from "react";
import { minorToMajor, type ReportWindowResult, type RoasReport } from "@datafest/core";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  compact,
  formatDate,
  formatDurationSeconds,
  formatMetric,
  getGoalSeriesFromReport,
  goalTitle,
  paletteColors,
  type CompareKind,
  type ExploreInterval,
  type Metric,
  type NoteMarker,
  type WindowSpec,
} from "./dashboardModel";
import { ChartDrillTarget, hourTick, openFocusedInterval } from "./HourlyVisitors";
import { MetricComparison } from "./MetricComparison";
import { RoasTile } from "./RoasTile";
import { roasValue } from "./roasModel";
import s from "./Dashboard.module.css";

type SeriesRow = {
  at: number;
  endAtExclusive: number;
  priorAt?: number;
  visitors: number;
  newVisitors: number;
  returningVisitors: number;
  revenue: number;
  sessions: number;
  pageviews: number;
  bounceRate: number;
  sessionDurationSec: number;
  conversionRate: number;
  revenuePerVisitor: number;
  goal: number;
  priorLine?: number | null;
  priorVisitors?: number;
  priorRevenue?: number;
  solidLine?: number | null;
  partialLine?: number | null;
};

type Props = {
  report: ReportWindowResult | null | undefined;
  website: {
    currency: string;
    timezone: string;
    kpiColorScheme?: "Ocean" | "Lagoon" | "Lavender" | "Sunset";
    revenueMetric?: "net" | "gross";
    kpi?: Metric | null;
  };
  span: WindowSpec;
  interval: ExploreInterval;
  compare: CompareKind;
  onlineCount: number;
  selectedMetrics: Set<Metric>;
  focusedMetric: Metric | null;
  primaryGoal?: string | null;
  roas?: RoasReport | null;
  selectedCampaigns?: string[];
  notes?: NoteMarker[];
  asOf: number;
  loading?: boolean;
  onToggleMetric: (metric: Metric) => void;
  onFocusMetric: (metric: Metric | null) => void;
  onSelectNote?: (note: NoteMarker) => void;
  onDrill: (start: number, end: number) => void;
  onOpenLive?: () => void;
};

function revenueMinorFor(
  totals: { netFlowMinor: number; grossMinor: number },
  revenueMetric?: "net" | "gross",
): number {
  return revenueMetric === "gross" ? totals.grossMinor : totals.netFlowMinor;
}

function getLineValueKey(metric: Metric | null): keyof SeriesRow {
  switch (metric) {
    case "bounce":
      return "bounceRate";
    case "duration":
      return "sessionDurationSec";
    case "conversion":
      return "conversionRate";
    case "rpv":
      return "revenuePerVisitor";
    case "pageviews":
      return "pageviews";
    case "sessions":
      return "sessions";
    case "goal":
      return "goal";
    default:
      return "visitors";
  }
}

export function Chart({
  report,
  website,
  span,
  interval,
  compare,
  onlineCount,
  selectedMetrics,
  focusedMetric,
  primaryGoal,
  roas,
  selectedCampaigns,
  notes = [],
  asOf,
  loading = false,
  onToggleMetric,
  onFocusMetric,
  onSelectNote,
  onDrill,
  onOpenLive,
}: Props) {
  const gradId = useId().replaceAll(":", "");
  const [chartWidth, setChartWidth] = useState(0);
  const [primaryColor, cashColor] = paletteColors(website.kpiColorScheme);
  const currency = website.currency || "USD";
  const tz = span.timezone || website.timezone || "UTC";

  const summary = report?.summary;
  const comparisonSummary = report?.comparison?.summary;
  const revMetric = website.revenueMetric ?? "net";

  const currentRevMinor = summary ? revenueMinorFor(summary, revMetric) : 0;
  const currentRevMajor = minorToMajor(currentRevMinor, currency);
  const priorRevMinor = comparisonSummary ? revenueMinorFor(comparisonSummary, revMetric) : null;
  const priorRevMajor = priorRevMinor !== null ? minorToMajor(priorRevMinor, currency) : null;

  const currentRpvMajor = summary?.revenuePerVisitorMinor != null
    ? minorToMajor(summary.revenuePerVisitorMinor, currency)
    : summary && summary.visitors > 0
      ? currentRevMajor / summary.visitors
      : 0;
  const priorRpvMajor = comparisonSummary?.revenuePerVisitorMinor != null
    ? minorToMajor(comparisonSummary.revenuePerVisitorMinor, currency)
    : comparisonSummary && comparisonSummary.visitors > 0 && priorRevMajor !== null
      ? priorRevMajor / comparisonSummary.visitors
      : null;

  const goalItem = useMemo(() => {
    if (!primaryGoal || !report?.breakdowns.goal) return null;
    return report.breakdowns.goal.find((g) => g.value === primaryGoal) ?? null;
  }, [primaryGoal, report]);

  const goalSeriesByAt = useMemo(() => {
    if (!primaryGoal) return new Map<number, number>();
    const gs = getGoalSeriesFromReport(report)[primaryGoal] ?? [];
    return new Map(gs.map((pt) => [pt.at, pt.visitors]));
  }, [primaryGoal, report]);

  const roasSummary = useMemo(
    () => roasValue(roas, currentRevMinor, currency, span, selectedCampaigns),
    [roas, currentRevMinor, currency, span, selectedCampaigns],
  );

  const activeLineMetric: Metric | null =
    focusedMetric && focusedMetric !== "revenue" && focusedMetric !== "online"
      ? focusedMetric
      : selectedMetrics.has("visitors")
        ? "visitors"
        : selectedMetrics.has("pageviews")
          ? "pageviews"
          : selectedMetrics.has("bounce")
            ? "bounce"
            : selectedMetrics.has("duration")
              ? "duration"
              : selectedMetrics.has("conversion")
                ? "conversion"
                : selectedMetrics.has("rpv")
                  ? "rpv"
                  : selectedMetrics.has("goal")
                    ? "goal"
                    : null;

  const showLine = activeLineMetric !== null;
  const showRevenueBars =
    focusedMetric === "revenue" || (focusedMetric === null && selectedMetrics.has("revenue"));
  const lineKey = getLineValueKey(activeLineMetric);

  const rows: SeriesRow[] = useMemo(() => {
    if (!report?.series) return [];
    const priorSeries = report.comparison?.series ?? [];
    let lastActiveIdx = -1;
    for (let i = 0; i < report.series.length; i += 1) {
      if (report.series[i]!.startAt <= asOf) lastActiveIdx = i;
    }
    return report.series.map((pt, idx) => {
      const priorPt = priorSeries[idx];
      const revMinor = revenueMinorFor(pt, revMetric);
      const revMajor = minorToMajor(revMinor, currency);
      const rpvMajor =
        pt.revenuePerVisitorMinor != null
          ? minorToMajor(pt.revenuePerVisitorMinor, currency)
          : pt.visitors > 0
            ? revMajor / pt.visitors
            : 0;
      const priorRevMinor = priorPt ? revenueMinorFor(priorPt, revMetric) : undefined;
      const priorRevMajor =
        priorRevMinor !== undefined ? minorToMajor(priorRevMinor, currency) : undefined;

      const base: SeriesRow = {
        at: pt.startAt,
        endAtExclusive: pt.endAtExclusive,
        priorAt: priorPt?.startAt,
        visitors: pt.visitors,
        newVisitors: pt.newVisitors,
        returningVisitors: pt.returningVisitors,
        revenue: revMajor,
        sessions: pt.sessions,
        pageviews: pt.pageviews,
        bounceRate: pt.bounceRatePercent ?? 0,
        sessionDurationSec: pt.avgSessionDurationMs ? Math.round(pt.avgSessionDurationMs / 1000) : 0,
        conversionRate: pt.conversionRatePercent ?? 0,
        revenuePerVisitor: rpvMajor,
        goal: goalSeriesByAt.get(pt.startAt) ?? pt.goalVisitors ?? 0,
        priorVisitors: priorPt?.visitors,
        priorRevenue: priorRevMajor,
      };
      const isFuture = idx > lastActiveIdx;
      const isPartial =
        lastActiveIdx > 0 &&
        idx === lastActiveIdx &&
        pt.startAt <= asOf &&
        asOf < pt.endAtExclusive;
      const lineValue = Number(base[lineKey] ?? 0);
      base.solidLine = isFuture || isPartial ? null : lineValue;
      base.partialLine =
        lastActiveIdx > 0 &&
        report.series[lastActiveIdx]!.startAt <= asOf &&
        asOf < report.series[lastActiveIdx]!.endAtExclusive &&
        idx >= lastActiveIdx - 1 &&
        !isFuture
          ? lineValue
          : null;
      if (priorPt) {
        const priorVal =
          lineKey === "revenue"
            ? priorRevMajor ?? 0
            : lineKey === "bounceRate"
              ? priorPt.bounceRatePercent ?? 0
              : lineKey === "sessionDurationSec"
                ? priorPt.avgSessionDurationMs
                  ? Math.round(priorPt.avgSessionDurationMs / 1000)
                  : 0
                : lineKey === "conversionRate"
                  ? priorPt.conversionRatePercent ?? 0
                  : lineKey === "revenuePerVisitor"
                    ? priorPt.visitors > 0 && priorRevMajor !== undefined
                      ? priorRevMajor / priorPt.visitors
                      : 0
                    : lineKey === "pageviews"
                      ? priorPt.pageviews
                      : lineKey === "sessions"
                        ? priorPt.sessions
                        : priorPt.visitors;
        base.priorLine = priorVal;
      }
      return base;
    });
  }, [report, revMetric, currency, goalSeriesByAt, lineKey, asOf]);

  const noteMarkersBySlot = useMemo(() => {
    const map = new Map<number, NoteMarker[]>();
    if (!rows.length || !notes.length) return map;
    for (const note of notes) {
      const slot = rows.find((r) => note.at >= r.at && note.at < r.endAtExclusive) ??
        rows.find((r) => formatDate(r.at, tz) === formatDate(note.at, tz));
      if (!slot) continue;
      const list = map.get(slot.at) ?? [];
      list.push(note);
      map.set(slot.at, list);
    }
    return map;
  }, [rows, notes, tz]);

  const tickFormat = useMemo(
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        ...(interval === "hour" || interval === "minute"
          ? { hour: "numeric", hour12: true }
          : interval === "month"
            ? { month: "short", year: "2-digit" }
            : { month: "short", day: "numeric" }),
      }),
    [tz, interval],
  );

  const tooltipFormat = useMemo(
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        month: "short",
        day: "numeric",
        ...(interval === "hour" || interval === "minute"
          ? { hour: "numeric", minute: "2-digit" }
          : { year: "numeric" }),
      }),
    [tz, interval],
  );

  const focusAttr =
    focusedMetric === "revenue"
      ? "revenue"
      : focusedMetric === "conversion"
        ? "conversion"
        : focusedMetric === "rpv"
          ? "rpv"
          : focusedMetric ?? undefined;

  const isSelected = (metric: Metric) =>
    focusedMetric ? focusedMetric === metric : selectedMetrics.has(metric);

  const handleTileClick = (metric: Metric) => {
    if (metric === "online") {
      onOpenLive?.();
      return;
    }
    if (metric === "visitors" || metric === "revenue") {
      onFocusMetric(null);
      onToggleMetric(metric);
      return;
    }
    onFocusMetric(focusedMetric === metric ? null : metric);
  };

  const singleHourlyDay =
    interval === "hour" && Date.parse(span.endAt) - Date.parse(span.startAt) <= 86_400_000;
  const maxTicks = Math.max(2, Math.floor((chartWidth || 800) / 88));
  const step = Math.max(1, Math.ceil(rows.length / maxTicks));
  const ticks =
    singleHourlyDay && rows.length > 0
      ? rows.filter((_, i) => i % step === 0).map((r) => r.at)
      : undefined;

  return (
    <section
      className={`${s.overview} ${s.card} ${s.chart}`}
      style={{
        ["--line" as string]: primaryColor,
        ["--cash" as string]: cashColor,
      }}
      data-focused-metric={focusAttr}
      aria-label="Analytics overview"
    >
      <div className={s.tiles} role="group" aria-label="Key metrics">
        <button
          type="button"
          className={s.metric}
          data-metric="visitors"
          aria-pressed={isSelected("visitors")}
          onClick={() => handleTileClick("visitors")}
        >
          <span>Visitors</span>
          <strong>{summary ? compact(summary.visitors) : "—"}</strong>
          {compare !== "none" && summary && comparisonSummary ? (
            <MetricComparison
              current={summary.visitors}
              previous={comparisonSummary.visitors}
              formatPrevious={(v) => compact(v)}
            />
          ) : null}
        </button>

        <button
          type="button"
          className={s.metric}
          data-metric="revenue"
          aria-pressed={isSelected("revenue")}
          onClick={() => handleTileClick("revenue")}
        >
          <span>Revenue</span>
          <strong>{summary ? formatMetric(currentRevMajor, "revenue", currency) : "—"}</strong>
          {compare !== "none" && summary && priorRevMajor !== null ? (
            <MetricComparison
              current={currentRevMajor}
              previous={priorRevMajor}
              formatPrevious={(v) => formatMetric(v, "revenue", currency)}
            />
          ) : (
            <RoasTile summary={roasSummary} />
          )}
        </button>

        <button
          type="button"
          className={s.metric}
          data-metric="conversion"
          aria-pressed={isSelected("conversion")}
          onClick={() => handleTileClick("conversion")}
        >
          <span>Conversion rate</span>
          <strong>
            {summary && (summary.conversionRatePercent ?? 0) > 0
              ? formatMetric(summary.conversionRatePercent ?? 0, "conversion", currency)
              : "—"}
          </strong>
          {compare !== "none" && summary && comparisonSummary ? (
            <MetricComparison
              current={summary.conversionRatePercent ?? 0}
              previous={comparisonSummary.conversionRatePercent ?? 0}
              formatPrevious={(v) => formatMetric(v, "conversion", currency)}
            />
          ) : null}
        </button>

        <button
          type="button"
          className={s.metric}
          data-metric="rpv"
          aria-pressed={isSelected("rpv")}
          onClick={() => handleTileClick("rpv")}
        >
          <span>Revenue/visitor</span>
          <strong>
            {summary && currentRpvMajor > 0 ? formatMetric(currentRpvMajor, "rpv", currency) : "—"}
          </strong>
          {compare !== "none" && summary && priorRpvMajor !== null ? (
            <MetricComparison
              current={currentRpvMajor}
              previous={priorRpvMajor}
              formatPrevious={(v) => formatMetric(v, "rpv", currency)}
            />
          ) : null}
        </button>

        <button
          type="button"
          className={s.metric}
          data-metric="bounceRate"
          aria-pressed={isSelected("bounce")}
          onClick={() => handleTileClick("bounce")}
        >
          <span>Bounce rate</span>
          <strong>
            {summary ? formatMetric(summary.bounceRatePercent ?? 0, "bounce", currency) : "—"}
          </strong>
          {compare !== "none" && summary && comparisonSummary ? (
            <MetricComparison
              current={summary.bounceRatePercent ?? 0}
              previous={comparisonSummary.bounceRatePercent ?? 0}
              formatPrevious={(v) => formatMetric(v, "bounce", currency)}
              inverse
            />
          ) : null}
        </button>

        <button
          type="button"
          className={s.metric}
          data-metric="sessionDuration"
          aria-pressed={isSelected("duration")}
          onClick={() => handleTileClick("duration")}
        >
          <span>Session time</span>
          <strong>
            {summary && (summary.avgSessionDurationMs ?? 0) > 0
              ? formatMetric(summary.avgSessionDurationMs ?? 0, "duration", currency)
              : "—"}
          </strong>
          {compare !== "none" && summary && comparisonSummary ? (
            <MetricComparison
              current={summary.avgSessionDurationMs ?? 0}
              previous={comparisonSummary.avgSessionDurationMs ?? 0}
              formatPrevious={(v) => formatMetric(v, "duration", currency)}
            />
          ) : null}
        </button>

        <button
          type="button"
          className={s.metric}
          data-metric="pageviews"
          aria-pressed={isSelected("pageviews")}
          onClick={() => handleTileClick("pageviews")}
        >
          <span>Pageviews</span>
          <strong>{summary ? compact(summary.pageviews) : "—"}</strong>
          {compare !== "none" && summary && comparisonSummary ? (
            <MetricComparison
              current={summary.pageviews}
              previous={comparisonSummary.pageviews}
              formatPrevious={(v) => compact(v)}
            />
          ) : null}
        </button>

        <button
          type="button"
          className={s.metric}
          data-metric="online"
          aria-pressed={false}
          onClick={() => handleTileClick("online")}
          title="Open Live Traffic Map"
        >
          <span>
            Online
            <i className={s.dot} aria-hidden="true" />
          </span>
          <strong>{onlineCount > 0 ? compact(onlineCount) : "—"}</strong>
        </button>

        {primaryGoal ? (
          <button
            type="button"
            className={s.metric}
            data-metric="goal"
            aria-pressed={isSelected("goal")}
            onClick={() => handleTileClick("goal")}
          >
            <span>Goal: {goalTitle(primaryGoal)}</span>
            <strong>{goalItem ? compact(goalItem.visitors) : "0"}</strong>
            {goalItem ? (
              <small className={s.metricChange}>
                <span>{compact(goalItem.events)} completions</span>
              </small>
            ) : null}
          </button>
        ) : null}
      </div>

      <div
        className={s.graph}
        role="group"
        aria-label="Primary metrics chart"
        onKeyDownCapture={(event) => openFocusedInterval(event, onDrill)}
      >
        {loading ? <div className={s.progress} aria-hidden="true" /> : null}
        {rows.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%" minWidth={0} onResize={setChartWidth}>
            <ComposedChart
              data={rows}
              margin={{ top: 14, right: 8, bottom: 4, left: -12 }}
              onClick={(state) => {
                if (state?.activeTooltipIndex != null) {
                  const row = rows[Number(state.activeTooltipIndex)];
                  if (row && row.at <= asOf) {
                    onDrill(row.at, Math.min(row.endAtExclusive, asOf + 1));
                  }
                }
              }}
            >
              <defs>
                <linearGradient id={`area-${gradId}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#7888b2" stopOpacity={0.5} />
                  <stop offset="20%" stopColor="#7888b2" stopOpacity={0.25} />
                  <stop offset="40%" stopColor="#7888b2" stopOpacity={0.1} />
                  <stop offset="50%" stopColor="#7888b2" stopOpacity={0.05} />
                  <stop offset="100%" stopColor="#7888b2" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid
                vertical={false}
                stroke="var(--chart-grid)"
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="at"
                ticks={ticks}
                interval={ticks ? 0 : "preserveEnd"}
                minTickGap={26}
                tickMargin={8}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 12, fill: "var(--chart-tick)" }}
                tickFormatter={(val) =>
                  singleHourlyDay ? hourTick(Number(val), tz) : tickFormat.format(Number(val))
                }
              />
              {showLine ? (
                <YAxis
                  yAxisId="primary"
                  width={44}
                  allowDecimals={activeLineMetric === "rpv"}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 12, fill: "var(--chart-tick)" }}
                  tickFormatter={(v) =>
                    activeLineMetric === "bounce" || activeLineMetric === "conversion"
                      ? `${v}%`
                      : activeLineMetric === "duration"
                        ? formatDurationSeconds(Number(v))
                        : compact(Number(v))
                  }
                />
              ) : null}
              {showRevenueBars ? (
                <YAxis
                  yAxisId="cash"
                  orientation={showLine ? "right" : "left"}
                  width={showLine ? 52 : 52}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 12, fill: "var(--chart-tick)" }}
                  tickFormatter={(v) => formatMetric(Number(v), "revenue", currency)}
                />
              ) : null}

              {[...noteMarkersBySlot.keys()].map((slotAt) => (
                <ReferenceLine
                  key={slotAt}
                  yAxisId={showLine ? "primary" : "cash"}
                  x={slotAt}
                  stroke="var(--chart-marker, #44403c)"
                  strokeDasharray="4 4"
                  onClick={() => {
                    const first = noteMarkersBySlot.get(slotAt)?.[0];
                    if (first) onSelectNote?.(first);
                  }}
                />
              ))}

              <Tooltip
                cursor={{
                  stroke: "#9ca3af",
                  strokeWidth: 1,
                  strokeDasharray: "5 8",
                  fill: "transparent",
                }}
                isAnimationActive={false}
                content={({ active, payload }) => {
                  const row = payload?.[0]?.payload as SeriesRow | undefined;
                  if (!active || !row) return null;
                  const slotNotes = noteMarkersBySlot.get(row.at) ?? [];
                  const totalMix = row.newVisitors + row.returningVisitors;
                  const newRatio = totalMix > 0 ? Math.round((row.newVisitors / totalMix) * 100) : 0;
                  return (
                    <div
                      className={s.tip}
                      data-interval-start={row.at}
                      data-interval-end={Math.min(row.endAtExclusive, asOf + 1)}
                    >
                      <b>{tooltipFormat.format(row.at)}</b>
                      {showLine ? (
                        <p>
                          <i style={{ background: primaryColor }} />
                          <span>
                            {activeLineMetric === "visitors"
                              ? "Visitors"
                              : activeLineMetric === "pageviews"
                                ? "Pageviews"
                                : activeLineMetric === "bounce"
                                  ? "Bounce rate"
                                  : activeLineMetric === "duration"
                                    ? "Session duration"
                                    : activeLineMetric === "conversion"
                                      ? "Conversion rate"
                                      : activeLineMetric === "rpv"
                                        ? "Revenue / visitor"
                                        : goalTitle(primaryGoal)}
                          </span>
                          <strong>
                            {activeLineMetric === "bounce" ||
                            activeLineMetric === "conversion"
                              ? formatMetric(Number(row[lineKey]), activeLineMetric, currency)
                              : activeLineMetric === "duration"
                                ? formatDurationSeconds(Number(row[lineKey]))
                                : activeLineMetric === "rpv"
                                  ? formatMetric(Number(row[lineKey]), "rpv", currency)
                                  : compact(Number(row[lineKey]))}
                          </strong>
                        </p>
                      ) : null}
                      {showRevenueBars ? (
                        <p>
                          <i style={{ background: cashColor }} />
                          <span>Revenue</span>
                          <strong>{formatMetric(row.revenue, "revenue", currency)}</strong>
                        </p>
                      ) : null}
                      {compare !== "none" && row.priorAt !== undefined && row.priorLine != null ? (
                        <div className={s.tipSection}>
                          <p className={s.tipPrior}>
                            <i className={s.tipPriorSwatch} />
                            <span>{tooltipFormat.format(row.priorAt)}</span>
                            <strong>{compact(Number(row.priorLine))}</strong>
                          </p>
                        </div>
                      ) : null}
                      {activeLineMetric === "visitors" && totalMix > 0 ? (
                        <>
                          <div className={s.mix}>
                            <div style={{ width: `${newRatio}%` }} />
                          </div>
                          <div className={s.splits}>
                            <span>New {newRatio}%</span>
                            <span>Returning {100 - newRatio}%</span>
                          </div>
                        </>
                      ) : null}
                      {slotNotes.length > 0 ? (
                        <div className={s.tipSection}>
                          {slotNotes.map((n, i) => (
                            <span key={i} className={s.tipNote}>
                              {n.label}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                }}
              />

              {showRevenueBars ? (
                <Bar
                  yAxisId="cash"
                  dataKey="revenue"
                  fill={cashColor}
                  maxBarSize={26}
                  barSize={26}
                  radius={[5, 5, 0, 0]}
                  isAnimationActive={false}
                />
              ) : null}

              {showLine ? (
                <Area
                  yAxisId="primary"
                  type="monotone"
                  dataKey={lineKey}
                  stroke="none"
                  fill={`url(#area-${gradId})`}
                  activeDot={false}
                  isAnimationActive={false}
                />
              ) : null}

              {showLine && compare !== "none" && rows.some((r) => r.priorLine != null) ? (
                <Line
                  yAxisId="primary"
                  type="monotone"
                  dataKey="priorLine"
                  stroke="#888888"
                  strokeWidth={1.6}
                  strokeDasharray="4 4"
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
              ) : null}

              {showLine ? (
                <>
                  <Line
                    yAxisId="primary"
                    type="monotone"
                    dataKey="solidLine"
                    stroke={primaryColor}
                    strokeWidth={2.5}
                    dot={rows.length === 1 ? { r: 4, fill: primaryColor } : false}
                    activeDot={{
                      r: 4,
                      fill: primaryColor,
                      stroke: "var(--dot-ring)",
                      strokeWidth: 2,
                    }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                  {rows.some((r) => r.partialLine != null) ? (
                    <Line
                      yAxisId="primary"
                      type="monotone"
                      dataKey="partialLine"
                      stroke={primaryColor}
                      strokeWidth={2.5}
                      strokeDasharray="6 6"
                      dot={false}
                      activeDot={{
                        r: 4,
                        fill: primaryColor,
                        stroke: "var(--dot-ring)",
                        strokeWidth: 2,
                      }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                  ) : null}
                </>
              ) : null}

              <ChartDrillTarget
                open={(at) => {
                  const found = rows.find((r) => r.at === at);
                  if (found && found.at <= asOf) {
                    onDrill(found.at, Math.min(found.endAtExclusive, asOf + 1));
                  }
                }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <p className={s.chartEmpty}>
            {loading ? "Loading chart data…" : "No recorded traffic in this period."}
          </p>
        )}
      </div>
    </section>
  );
}
