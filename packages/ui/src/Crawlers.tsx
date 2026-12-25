"use client";

import { useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AnalyticsDashboardReport, AnalyticsInterval, CrawlerGroup } from "./types";
import { CrawlerProviderIcon, Icon } from "./icons";
import { buildCsv, downloadCsv, formatCompact, formatCount } from "./model";
import s from "./DataFast.module.css";

interface CrawlersProps {
  report: AnalyticsDashboardReport;
}

const GROUPS: Array<{ key: CrawlerGroup; label: string }> = [
  { key: "answer_fetch", label: "AI answers" },
  { key: "search_index", label: "Indexing" },
  { key: "training", label: "Training" },
  { key: "ai_crawler", label: "Other" },
];

const COLORS = ["#8dcdff", "#e78468", "#67e88b", "#b7a1ff", "#f4b391", "#5ad8c3"];

function tickLabel(at: number, interval: AnalyticsInterval, timezone: string): string {
  const small = interval === "minute" || interval === "hour";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    ...(small
      ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
      : { day: "numeric", month: "short" }),
  }).format(at);
}

export function DataFastCrawlers({ report }: CrawlersProps) {
  const { botSummary } = report;
  const defaultGroup: CrawlerGroup =
    GROUPS.find((g) => (botSummary.groupTotals?.[g.key] ?? 0) > 0)?.key ?? "ai_crawler";

  const [group, setGroup] = useState<CrawlerGroup>(defaultGroup);
  const [mode, setMode] = useState<"providers" | "paths">("providers");
  const [hovered, setHovered] = useState<string | null>(null);

  const providers = (botSummary.bots ?? []).filter((b) => b.group === group);
  const slots = botSummary.slots ?? [];

  const chartData = slots.map((at, i) => {
    const row: Record<string, number> = { at };
    for (const p of providers.slice(0, 6)) {
      row[p.name] = p.series?.[i] ?? 0;
    }
    return row;
  });

  const pathTotals = new Map<string, number>();
  for (const p of providers) {
    for (const entry of p.topPaths ?? []) {
      pathTotals.set(entry.path, (pathTotals.get(entry.path) ?? 0) + entry.events);
    }
  }
  const topPaths = Array.from(pathTotals.entries())
    .map(([path, events]) => ({ path, events }))
    .sort((a, b) => b.events - a.events)
    .slice(0, 15);

  const maxProviderEvents = Math.max(1, ...providers.map((p) => p.events));

  const exportCsv = () => {
    downloadCsv(
      `crawler-requests-${group}.csv`,
      buildCsv([
        ["Category", "Provider", "Requests", "Unique Paths"],
        ...providers.map((p) => [p.group, p.name, p.events, p.paths]),
      ]),
    );
  };

  return (
    <section className={s.crawlersCard} aria-label="Crawler traffic">
      <div className={s.crawlersHeader}>
        <div className={s.crawlerTabs}>
          {GROUPS.map((g) => (
            <button
              key={g.key}
              type="button"
              aria-pressed={group === g.key}
              onClick={() => setGroup(g.key)}
            >
              <span>{g.label}</span>
              <small>{formatCompact(botSummary.groupTotals?.[g.key] ?? 0)}</small>
            </button>
          ))}
        </div>

        <div className={s.crawlerActions}>
          <button
            type="button"
            aria-pressed={mode === "providers"}
            onClick={() => setMode("providers")}
          >
            <Icon name="bot" size={13} /> Crawlers
          </button>
          <button
            type="button"
            aria-pressed={mode === "paths"}
            title="Crawled pages"
            onClick={() => setMode("paths")}
          >
            <Icon name="note" size={14} />
          </button>
          <button type="button" title="Download crawlers CSV" onClick={exportCsv}>
            <Icon name="download" size={14} />
          </button>
        </div>
      </div>

      <div className={s.crawlerBody}>
        <div className={s.crawlerPlot}>
          {providers.length === 0 ? (
            <div className={s.empty}>No crawler requests in this category.</div>
          ) : (
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <LineChart data={chartData} margin={{ top: 10, right: 10, bottom: 0, left: -16 }}>
                <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="at"
                  tickFormatter={(v) => tickLabel(Number(v), report.interval, report.timezone)}
                  tick={{ fill: "var(--chart-tick)", fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={34}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: "var(--chart-tick)", fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                  width={44}
                />
                <Tooltip
                  labelFormatter={(v) =>
                    new Date(Number(v)).toLocaleString("en-US", {
                      timeZone: report.timezone,
                      dateStyle: "medium",
                      timeStyle: "short",
                    })
                  }
                  contentStyle={{
                    background: "var(--tip-bg)",
                    border: "none",
                    borderRadius: 12,
                    padding: 12,
                    color: "#ffffff",
                    fontSize: 13,
                  }}
                />
                {providers.slice(0, 6).map((p, idx) => (
                  <Line
                    key={p.name}
                    type="monotone"
                    dataKey={p.name}
                    stroke={COLORS[idx % COLORS.length]}
                    strokeWidth={hovered === p.name ? 2.2 : 1.5}
                    strokeOpacity={hovered ? (hovered === p.name ? 1 : 0.25) : 0.85}
                    dot={false}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>

        <div className={s.crawlerList}>
          {mode === "providers" ? (
            providers.length === 0 ? (
              <div className={s.empty}>No crawlers detected.</div>
            ) : (
              providers.map((p, idx) => {
                const color = COLORS[idx % COLORS.length]!;
                const widthPct = Math.max(8, Math.round((p.events / maxProviderEvents) * 100));
                return (
                  <button
                    key={p.name}
                    type="button"
                    className={s.barRow}
                    style={{ borderRadius: 8 }}
                    onMouseEnter={() => setHovered(p.name)}
                    onMouseLeave={() => setHovered(null)}
                  >
                    <span className={s.barTrack} aria-hidden="true">
                      <span
                        className={s.barFill}
                        style={{ width: `${widthPct}%`, background: "rgba(255,255,255,0.06)" }}
                      />
                    </span>
                    <span className={s.rowName}>
                      <CrawlerProviderIcon name={p.name} color={color} />
                      <span>{p.name}</span>
                    </span>
                    <span className={s.rowMetrics}>
                      <strong>{formatCount(p.events)}</strong>
                    </span>
                  </button>
                );
              })
            )
          ) : topPaths.length === 0 ? (
            <div className={s.empty}>No crawled paths recorded.</div>
          ) : (
            topPaths.map((entry) => (
              <div key={entry.path} className={s.barRow}>
                <span className={s.rowName}>
                  <span>{entry.path}</span>
                </span>
                <span className={s.rowMetrics}>
                  <strong>{formatCount(entry.events)}</strong>
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
