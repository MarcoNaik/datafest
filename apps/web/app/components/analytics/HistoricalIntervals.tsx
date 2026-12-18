"use client";

import { useEffect, useState } from "react";
import { minorToMajor, type AnalyticsFilter, type HistoricalSeriesResult } from "@datafest/core";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useDashboardClient } from "@/lib/dashboardContext";
import { compact, formatMetric, paletteColors, type ExploreInterval } from "./dashboardModel";
import s from "./Dashboard.module.css";

export function HistoricalIntervals({
  websiteId,
  startAt,
  endAtExclusive,
  timezone,
  currency,
  interval,
  filters,
  palette = "Ocean",
  revenueMetric = "net",
}: {
  websiteId: string;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  currency: string;
  interval: Exclude<ExploreInterval, "minute">;
  filters?: AnalyticsFilter[];
  palette?: "Ocean" | "Lagoon" | "Lavender" | "Sunset";
  revenueMetric?: "net" | "gross";
}) {
  const client = useDashboardClient();
  const [data, setData] = useState<HistoricalSeriesResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [primaryColor, cashColor] = paletteColors(palette);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    client
      .getHistoricalSeries(websiteId, {
        startAt,
        endAtExclusive,
        timezone,
        interval,
        filters,
      })
      .then((res) => {
        if (active) {
          setData(res);
          setError("");
        }
      })
      .catch((err) => {
        if (active) {
          setData(null);
          setError(
            err instanceof Error
              ? err.message
              : "Could not load historical interval series.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, websiteId, startAt, endAtExclusive, timezone, interval, filters, retryCount]);

  if (loading && !data) {
    return <p className={s.blank}>Loading historical intervals…</p>;
  }
  if (error) {
    return (
      <div role="alert" className={s.errorBanner}>
        <span>{error}</span>{" "}
        <button
          type="button"
          className={s.errorRetry}
          onClick={() => setRetryCount((n) => n + 1)}
        >
          Retry
        </button>
      </div>
    );
  }
  if (!data || data.series.length === 0) {
    return <p className={s.blank}>No historical interval series available.</p>;
  }

  const rows = data.series.map((pt) => ({
    at: pt.startAt,
    label: pt.dateKey,
    visitors: pt.visitors,
    revenue: minorToMajor(revenueMetric === "gross" ? pt.grossMinor : pt.netFlowMinor, currency),
  }));

  return (
    <div className={s.historicalPlot}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <ComposedChart data={rows} margin={{ top: 10, right: 10, left: -10, bottom: 4 }}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" strokeDasharray="3 3" />
          <XAxis
            dataKey="label"
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 11, fill: "var(--chart-tick)" }}
            minTickGap={26}
          />
          <YAxis
            yAxisId="v"
            width={40}
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 11, fill: "var(--chart-tick)" }}
            tickFormatter={compact}
          />
          <YAxis
            yAxisId="r"
            orientation="right"
            width={50}
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 11, fill: "var(--chart-tick)" }}
            tickFormatter={(v) => formatMetric(Number(v), "revenue", currency)}
          />
          <Tooltip
            cursor={{ stroke: "#9ca3af", strokeWidth: 1, strokeDasharray: "5 8", fill: "transparent" }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const row = payload?.[0]?.payload as (typeof rows)[number] | undefined;
              if (!active || !row) return null;
              return (
                <div className={s.tip}>
                  <b>{row.label}</b>
                  <p>
                    <i style={{ background: primaryColor }} />
                    <span>Visitors</span>
                    <strong>{compact(row.visitors)}</strong>
                  </p>
                  <p>
                    <i style={{ background: cashColor }} />
                    <span>Revenue</span>
                    <strong>{formatMetric(row.revenue, "revenue", currency)}</strong>
                  </p>
                </div>
              );
            }}
          />
          <Bar
            yAxisId="r"
            dataKey="revenue"
            fill={cashColor}
            maxBarSize={26}
            barSize={26}
            radius={[5, 5, 0, 0]}
            isAnimationActive={false}
          />
          <Area
            yAxisId="v"
            type="monotone"
            dataKey="visitors"
            stroke={primaryColor}
            strokeWidth={2.2}
            fill={primaryColor}
            fillOpacity={0.14}
            dot={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
