"use client";

import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { compact, count } from "./dashboardModel";
import { ChartDrillTarget, openFocusedInterval } from "./HourlyVisitors";
import s from "./Dashboard.module.css";

export const crawlerColors = [
  "#757a84",
  "#45a597",
  "#5888d8",
  "#a38ddc",
  "#3da3c4",
  "#d49d5f",
  "#66a868",
  "#7c86d8",
];

export type CrawlerSeries = {
  at: number;
  until: number;
  priorAt?: number;
  [key: string]: number | null | undefined;
};

type Trace = { provider: string; index: number };

export function CrawlerPlot({
  data,
  traces,
  prior,
  format,
  tickFormat,
  hover,
  drill,
  asOf,
  start,
}: {
  data: CrawlerSeries[];
  traces: Trace[];
  prior: boolean;
  format: Intl.DateTimeFormat;
  tickFormat: Intl.DateTimeFormat;
  hover: string;
  asOf: number;
  start: number;
  drill: (start: number, end: number) => void;
}) {
  function zoom(i: number) {
    const row = data[i];
    if (row && row.at <= asOf) {
      drill(Math.max(start, row.at), Math.min(asOf + 1, row.until));
    }
  }

  return (
    <div
      className={s.botPlot}
      role="group"
      aria-label="Crawler requests by interval"
      onKeyDownCapture={(e) => openFocusedInterval(e, drill)}
    >
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <LineChart
          data={data}
          margin={{ top: 10, right: 20, bottom: 8, left: 2 }}
          onClick={(state) => {
            if (state.activeTooltipIndex != null) {
              zoom(Number(state.activeTooltipIndex));
            }
          }}
        >
          <CartesianGrid
            vertical={false}
            stroke="var(--chart-grid)"
            strokeDasharray="3 3"
          />
          <XAxis
            dataKey="at"
            tickFormatter={(at) => tickFormat.format(at)}
            axisLine={false}
            tickLine={false}
            tick={{ fontSize: 12, fill: "var(--chart-tick)" }}
            minTickGap={22}
            tickMargin={8}
          />
          <YAxis
            width={34}
            tickFormatter={compact}
            allowDecimals={false}
            tick={{ fontSize: 12, fill: "var(--chart-tick)" }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            cursor={{
              stroke: "#9ca3af",
              strokeWidth: 1,
              strokeDasharray: "5 8",
              fill: "transparent",
            }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const row = payload?.[0]?.payload as CrawlerSeries | undefined;
              if (!active || !row || row.at > asOf) return null;
              return (
                <div
                  className={s.tip}
                  data-interval-start={Math.max(start, row.at)}
                  data-interval-end={Math.min(row.until, asOf + 1)}
                >
                  <b>{format.format(row.at)}</b>
                  {prior && row.priorAt !== undefined && (
                    <p className={s.tipPrior}>
                      Previous · {format.format(row.priorAt)}
                    </p>
                  )}
                  {traces.map(({ provider, index }) => (
                    <p key={provider}>
                      <i
                        style={{
                          background:
                            crawlerColors[index % crawlerColors.length],
                        }}
                      />
                      <span>{provider}</span>
                      <strong>
                        {row["current" + index] == null
                          ? "–"
                          : count(row["current" + index]!)}
                        {prior &&
                          " / " +
                            (row["prior" + index] == null
                              ? "–"
                              : count(row["prior" + index]!))}
                      </strong>
                    </p>
                  ))}
                </div>
              );
            }}
          />
          {traces.flatMap(({ provider, index }) =>
            (prior ? ["prior", "current"] : ["current"]).map((trace) => (
              <Line
                key={trace + provider}
                type="monotone"
                name={provider}
                dataKey={trace + index}
                stroke={crawlerColors[index % crawlerColors.length]}
                opacity={
                  hover && hover !== provider
                    ? 0.2
                    : trace === "prior"
                      ? 0.55
                      : 1
                }
                strokeDasharray={trace === "prior" ? "4 4" : undefined}
                strokeWidth={hover === provider ? 2.2 : 1.5}
                dot={data.length === 1}
                activeDot={
                  trace === "current"
                    ? {
                        r: 3.5,
                        fill: crawlerColors[index % crawlerColors.length],
                        stroke: "var(--dot-ring)",
                        strokeWidth: 1.5,
                      }
                    : false
                }
                isAnimationActive={false}
              />
            )),
          )}
          <ChartDrillTarget
            open={(at) => zoom(data.findIndex((row) => row.at === at))}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
