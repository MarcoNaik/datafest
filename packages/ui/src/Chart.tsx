"use client";

import { useId } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  AnalyticsDashboardReport,
  AnalyticsInterval,
  DashboardMetrics,
  DashboardSeriesPoint,
} from "./types";
import {
  formatCompact,
  formatCount,
  formatDurationClock,
  formatMoney,
  formatPct,
  percentDelta,
} from "./model";
import s from "./DataFast.module.css";

export type ChartMetricKey =
  | "visitors"
  | "revenue"
  | "conversion"
  | "rpv"
  | "aov"
  | "bounce"
  | "duration"
  | "online";

interface ChartProps {
  report: AnalyticsDashboardReport;
  currency?: string;
  selected: ChartMetricKey;
  onSelect: (metric: ChartMetricKey) => void;
  compare: boolean;
  onOpenLive: () => void;
  onDrill: (startAtMs: number, endAtMs: number) => void;
}

const TILES: Array<{
  key: ChartMetricKey;
  label: string;
  help: string;
  invert?: boolean;
}> = [
  { key: "visitors", label: "Visitors", help: "Distinct non-bot browser visitors across the selected period." },
  { key: "revenue", label: "Revenue", help: "Net paid order revenue." },
  { key: "conversion", label: "Conversion rate", help: "Unique paying customers divided by visitors." },
  { key: "rpv", label: "Revenue/visitor", help: "Net revenue divided by unique visitors." },
  { key: "aov", label: "AOV", help: "Average order value across paid orders." },
  {
    key: "bounce",
    label: "Bounce rate",
    help: "Single-page sessions with no cart, checkout, or >15s engagement.",
    invert: true,
  },
  { key: "duration", label: "Session time", help: "Average observed duration per session." },
  { key: "online", label: "Online", help: "Visitors active in the last 10 minutes." },
];

function metricNum(t: DashboardMetrics, key: ChartMetricKey): number {
  switch (key) {
    case "visitors":
      return t.visitors;
    case "revenue":
      return t.revenueCents / 100;
    case "conversion":
      return t.conversionRate;
    case "rpv":
      return t.revenuePerVisitorCents / 100;
    case "aov":
      return t.aovCents / 100;
    case "bounce":
      return t.bounceRate;
    case "duration":
      return t.avgSessionDurationMs;
    case "online":
      return 0;
  }
}

function pointNum(p: DashboardSeriesPoint, key: ChartMetricKey): number {
  switch (key) {
    case "visitors":
      return p.visitors;
    case "revenue":
      return p.revenueCents / 100;
    case "conversion":
      return p.conversionRate;
    case "rpv":
      return p.rpvCents / 100;
    case "aov":
      return p.payments > 0 ? p.revenueCents / p.payments / 100 : 0;
    case "bounce":
      return p.bounceRate;
    case "duration":
      return p.avgSessionDurationMs;
    case "online":
      return p.visitors;
  }
}

function displayKpi(
  t: DashboardMetrics,
  key: ChartMetricKey,
  online: number,
  currency: string,
): string {
  switch (key) {
    case "visitors":
      return formatCompact(t.visitors);
    case "revenue":
      return formatMoney(t.revenueCents, currency, t.revenueCents >= 1_000_000);
    case "conversion":
      return t.payments === 0 ? "—" : formatPct(t.conversionRate);
    case "rpv":
      return t.revenueCents === 0 ? "—" : formatMoney(t.revenuePerVisitorCents, currency);
    case "aov":
      return t.payments === 0 ? "—" : formatMoney(t.aovCents, currency);
    case "bounce":
      return t.sessions === 0 ? "—" : formatPct(t.bounceRate);
    case "duration":
      return t.sessions === 0 ? "—" : formatDurationClock(t.avgSessionDurationMs);
    case "online":
      return online === 0 ? "—" : formatCount(online);
  }
}

function formatAxisVal(v: number, key: ChartMetricKey, currency: string): string {
  const sym = currency === "AUD" ? "AU$" : "$";
  if (key === "revenue" || key === "rpv" || key === "aov") return `${sym}${formatCompact(v)}`;
  if (key === "conversion" || key === "bounce") return `${Math.round(v)}%`;
  if (key === "duration") return formatDurationClock(v);
  return formatCompact(v);
}

function formatXAxis(at: number, interval: AnalyticsInterval, timezone: string): string {
  const small = interval === "minute" || interval === "hour";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    ...(small
      ? { hour: "numeric", ...(interval === "minute" ? { minute: "2-digit" } : {}), hour12: true }
      : { day: "numeric", month: "short" }),
  })
    .format(at)
    .replace(/\s?(AM|PM)/i, (_, m: string) => m.toLowerCase());
}

function formatFullTime(at: number, interval: AnalyticsInterval, timezone: string): string {
  const small = interval === "minute" || interval === "hour";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(small ? { hour: "numeric", minute: "2-digit" } : {}),
  }).format(at);
}

export function DataFastChart({
  report,
  currency = "USD",
  selected,
  onSelect,
  compare,
  onOpenLive,
  onDrill,
}: ChartProps) {
  const gradientId = useId().replace(/:/g, "");
  const sym = currency === "AUD" ? "AU$" : "$";
  const dual = selected === "visitors" || selected === "revenue";
  const mainKey: ChartMetricKey = dual ? "visitors" : selected;
  const now = report.asOf;

  let lastIdx = -1;
  for (let i = 0; i < report.series.length; i += 1) {
    if (report.series[i]!.at <= now) lastIdx = i;
  }

  const data = report.series.map((bucket, i) => {
    const future = i > lastIdx;
    const nextAt = report.series[i + 1]?.at ?? report.endAtMs;
    const isPartial = lastIdx > 0 && i === lastIdx && bucket.at <= now && now < nextAt;
    const current = future ? null : pointNum(bucket, mainKey);
    const priorBucket = compare ? report.previousSeries?.[i] : undefined;

    return {
      index: i,
      at: bucket.at,
      nextAt,
      label: formatXAxis(bucket.at, report.interval, report.timezone),
      current,
      solid: isPartial ? null : current,
      partial: lastIdx > 0 && i >= lastIdx - 1 && !future ? current : null,
      revenue: future ? null : bucket.revenueCents / 100,
      prior: priorBucket ? pointNum(priorBucket, mainKey) : null,
      priorRevenue: priorBucket ? priorBucket.revenueCents / 100 : null,
      bucket,
    };
  });

  const hasData = data.some((d) => d.current !== null && d.current > 0);
  const hasRevenue = data.some((d) => (d.revenue ?? 0) > 0 || (d.priorRevenue ?? 0) > 0);
  const useCash = mainKey === "conversion" || mainKey === "rpv" || mainKey === "aov";

  return (
    <section className={s.overview} aria-label="Analytics overview">
      <div className={s.tiles}>
        {TILES.map((tile) => {
          const isOnline = tile.key === "online";
          const cur = isOnline ? report.onlineVisitors : metricNum(report.totals, tile.key);
          const prev =
            !isOnline && report.previousTotals
              ? metricNum(report.previousTotals, tile.key)
              : null;
          const delta = percentDelta(cur, prev);
          const showDelta =
            delta !== null &&
            !(tile.key === "revenue" && cur === 0) &&
            !(tile.key === "conversion" && report.totals.payments === 0) &&
            !(tile.key === "rpv" && report.totals.revenueCents === 0) &&
            !(tile.key === "aov" && report.totals.payments === 0);
          const good = delta !== null ? (tile.invert ? delta <= 0 : delta >= 0) : true;

          return (
            <button
              key={tile.key}
              type="button"
              className={s.metric}
              aria-pressed={!isOnline && selected === tile.key}
              title={tile.help}
              onClick={() => {
                if (isOnline) onOpenLive();
                else onSelect(tile.key);
              }}
            >
              <span>
                {tile.label}
                {isOnline ? <i className={s.dot} /> : null}
              </span>
              <strong>{displayKpi(report.totals, tile.key, report.onlineVisitors, currency)}</strong>
              {showDelta && delta !== null ? (
                <small className={delta === 0 ? undefined : good ? s.gain : s.loss}>
                  {Math.abs(delta)}% {delta > 0 ? "↑" : delta < 0 ? "↓" : ""}
                </small>
              ) : tile.key === "aov" && report.totals.payments === 0 ? (
                <small>No orders</small>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className={s.graph}>
        {!hasData && !hasRevenue ? (
          <div className={s.chartEmpty}>No activity recorded in this period.</div>
        ) : null}

        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <ComposedChart
            data={data}
            margin={{ top: 15, bottom: 6, left: 3, right: 4 }}
            onClick={(state) => {
              const rawIdx = state?.activeTooltipIndex;
              if (rawIdx === undefined || rawIdx === null) return;
              const point = data[Number(rawIdx)];
              if (!point || point.index > lastIdx) return;
              onDrill(point.at, Math.min(point.nextAt, now + 1));
            }}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={useCash ? "var(--cash)" : "#7888b2"} stopOpacity={0.5} />
                <stop offset="25%" stopColor={useCash ? "var(--cash)" : "#7888b2"} stopOpacity={0.22} />
                <stop offset="55%" stopColor={useCash ? "var(--cash)" : "#7888b2"} stopOpacity={0.05} />
                <stop offset="100%" stopColor={useCash ? "var(--cash)" : "#7888b2"} stopOpacity={0} />
              </linearGradient>
            </defs>

            <CartesianGrid
              strokeDasharray="3 3"
              vertical={false}
              stroke="var(--chart-grid)"
              yAxisId="metric"
            />
            <XAxis
              dataKey="index"
              tickFormatter={(idx) => data[Number(idx)]?.label ?? ""}
              tickMargin={9}
              tickLine={false}
              axisLine={false}
              minTickGap={34}
              tick={{ fill: "var(--chart-tick)", fontSize: 12 }}
            />
            <YAxis
              yAxisId="metric"
              width={mainKey === "visitors" ? 34 : 58}
              tickFormatter={(v) => formatAxisVal(Number(v), mainKey, currency)}
              tickMargin={8}
              tickLine={false}
              axisLine={false}
              allowDecimals={mainKey !== "visitors"}
              tick={{ fill: "var(--chart-tick)", fontSize: 12 }}
              domain={[0, "auto"]}
            />
            {dual ? (
              <YAxis
                yAxisId="cash"
                orientation="right"
                width={52}
                tickFormatter={(v) => `${sym}${formatCompact(Number(v))}`}
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
                tick={{ fill: "var(--chart-tick)", fontSize: 12 }}
                domain={
                  hasRevenue
                    ? [0, (max: number) => Math.max(1, Math.ceil(max * 1.3))]
                    : [0, 1]
                }
                ticks={hasRevenue ? undefined : [0]}
              />
            ) : null}

            <Tooltip
              cursor={{ stroke: "#9ca3af", strokeWidth: 1, strokeDasharray: "5 8", fill: "transparent" }}
              isAnimationActive={false}
              content={({ active, label }) => {
                const point = data[Number(label)];
                if (!active || !point || point.index > lastIdx) return null;
                return (
                  <div className={s.tip}>
                    <b>{formatFullTime(point.at, report.interval, report.timezone)}</b>
                    <p>
                      <i style={{ background: useCash ? "var(--cash)" : "var(--line)" }} />
                      <span>{TILES.find((t) => t.key === mainKey)?.label}</span>
                      <strong>
                        {mainKey === "visitors"
                          ? formatCount(point.current ?? 0)
                          : formatAxisVal(point.current ?? 0, mainKey, currency)}
                      </strong>
                    </p>
                    {mainKey === "visitors" ? (
                      <p className={s.tipPrior}>
                        <i style={{ background: "transparent" }} />
                        <span>Pageviews</span>
                        <strong>{formatCount(point.bucket.pageviews)}</strong>
                      </p>
                    ) : null}
                    {compare && point.prior !== null ? (
                      <p className={s.tipPrior}>
                        <i
                          style={{
                            background: "transparent",
                            border: "1.5px dashed rgba(255,255,255,0.45)",
                          }}
                        />
                        <span>Previous</span>
                        <strong>
                          {mainKey === "visitors"
                            ? formatCount(point.prior)
                            : formatAxisVal(point.prior, mainKey, currency)}
                        </strong>
                      </p>
                    ) : null}
                    {dual && ((point.revenue ?? 0) > 0 || (point.priorRevenue ?? 0) > 0) ? (
                      <div className={s.tipSection}>
                        <p>
                          <i style={{ background: "var(--cash)" }} />
                          <span>Revenue</span>
                          <strong>{formatMoney(point.bucket.revenueCents, currency)}</strong>
                        </p>
                        {point.bucket.payments > 0 ? (
                          <p className={s.tipPrior}>
                            <i style={{ background: "transparent" }} />
                            <span>Orders</span>
                            <strong>{formatCount(point.bucket.payments)}</strong>
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              }}
            />

            {compare && dual ? (
              <Bar
                yAxisId="cash"
                dataKey="priorRevenue"
                fill="var(--prior-bar-fill)"
                stroke="var(--prior-bar-stroke)"
                strokeDasharray="3 3"
                radius={[5, 5, 0, 0]}
                maxBarSize={26}
                isAnimationActive={false}
              />
            ) : null}

            {compare ? (
              <Line
                yAxisId="metric"
                dataKey="prior"
                stroke="#888888"
                strokeOpacity={0.6}
                strokeWidth={1.5}
                strokeDasharray="4 4"
                dot={false}
                activeDot={false}
                type="monotone"
                isAnimationActive={false}
              />
            ) : null}

            <Area
              type="monotone"
              yAxisId="metric"
              dataKey="current"
              fill={`url(#${gradientId})`}
              stroke="none"
              activeDot={false}
              isAnimationActive={false}
            />

            {dual ? (
              <Bar
                yAxisId="cash"
                dataKey="revenue"
                maxBarSize={26}
                radius={[5, 5, 0, 0]}
                fill="var(--cash)"
                isAnimationActive={false}
              />
            ) : null}

            <Line
              yAxisId="metric"
              type="monotone"
              dataKey="solid"
              strokeWidth={3}
              stroke={useCash ? "var(--cash)" : "var(--line)"}
              dot={data.length === 1 ? { r: 4 } : false}
              activeDot={{
                r: 4,
                fill: useCash ? "var(--cash)" : "var(--line)",
                stroke: "var(--dot-ring)",
                strokeWidth: 2,
              }}
              strokeLinecap="round"
              isAnimationActive={false}
            />

            {lastIdx > 0 && data[lastIdx]?.solid === null ? (
              <Line
                yAxisId="metric"
                type="monotone"
                dataKey="partial"
                dot={false}
                strokeWidth={3}
                strokeDasharray="4 8"
                strokeLinecap="round"
                stroke={useCash ? "var(--cash)" : "var(--line)"}
                isAnimationActive={false}
              />
            ) : null}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
