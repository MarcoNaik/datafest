"use client";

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

export type DailyMetricDatum = {
  dateKey: string;
  label: string;
  value: number;
};

export function DailyMetricChart({
  data,
  kind,
  color,
  formatValue,
}: {
  data: DailyMetricDatum[];
  kind: "bar" | "line";
  color: string;
  formatValue: (val: number) => string;
}) {
  return (
    <div style={{ width: "100%", height: 148 }}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <ComposedChart data={data} margin={{ top: 8, right: 6, left: -12, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" strokeDasharray="3 3" />
          <XAxis
            dataKey="label"
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 11, fill: "var(--chart-tick)" }}
            minTickGap={24}
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            width={44}
            tick={{ fontSize: 11, fill: "var(--chart-tick)" }}
          />
          <Tooltip
            cursor={{ stroke: "#9ca3af", strokeDasharray: "5 8", strokeWidth: 1, fill: "transparent" }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const row = payload?.[0]?.payload as DailyMetricDatum | undefined;
              if (!active || !row) return null;
              return (
                <div
                  style={{
                    background: "#4d4d4d",
                    color: "#fff",
                    padding: "8px 12px",
                    borderRadius: 10,
                    fontSize: 12,
                  }}
                >
                  <div>{row.label}</div>
                  <strong>{formatValue(row.value)}</strong>
                </div>
              );
            }}
          />
          {kind === "bar" ? (
            <Bar
              dataKey="value"
              fill={color}
              maxBarSize={22}
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
            />
          ) : (
            <Area
              type="monotone"
              dataKey="value"
              stroke={color}
              strokeWidth={2}
              fill={color}
              fillOpacity={0.14}
              dot={false}
              isAnimationActive={false}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
