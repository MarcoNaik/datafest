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
import type {
  AnalyticsDashboardReport,
  AnalyticsInterval,
  VisitorJourneyResult,
} from "./types";
import { Icon, countryFlag, countryName } from "./icons";
import {
  formatCount,
  formatDurationClock,
  formatMoney,
  formatPct,
} from "./model";
import s from "./DataFast.module.css";

interface ConversionsProps {
  report: AnalyticsDashboardReport;
  currency?: string;
  loadJourney: (visitorId: string) => Promise<VisitorJourneyResult | null>;
  onFilterGoal: (goalName: string) => void;
}

const GOAL_PALETTE = [
  { stroke: "#8dcdff", fill: "rgba(141, 205, 255, 0.22)" },
  { stroke: "#e78468", fill: "rgba(231, 132, 104, 0.22)" },
  { stroke: "#67e88b", fill: "rgba(103, 232, 139, 0.20)" },
  { stroke: "#b7a1ff", fill: "rgba(183, 161, 255, 0.20)" },
  { stroke: "#f4b391", fill: "rgba(244, 179, 145, 0.20)" },
  { stroke: "#5ad8c3", fill: "rgba(90, 216, 195, 0.20)" },
  { stroke: "#facc15", fill: "rgba(250, 204, 21, 0.18)" },
  { stroke: "#f472b6", fill: "rgba(244, 114, 182, 0.18)" },
];

function formatGoalName(name: string): string {
  return name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
}

function formatTick(at: number, interval: AnalyticsInterval, timezone: string): string {
  const small = interval === "minute" || interval === "hour";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    ...(small
      ? { hour: "numeric", ...(interval === "minute" ? { minute: "2-digit" } : {}), hour12: true }
      : { month: "short", day: "numeric" }),
  })
    .format(at)
    .replace(/\s?(AM|PM)/i, (_, m: string) => m.toLowerCase());
}

function shortId(id: string): string {
  return id.length <= 14 ? id : `${id.slice(0, 6)}…${id.slice(-5)}`;
}

export function DataFastConversions({
  report,
  currency = "USD",
  loadJourney,
  onFilterGoal,
}: ConversionsProps) {
  const [tab, setTab] = useState<"Goal" | "Funnel" | "User" | "Journey">("Goal");
  const [search, setSearch] = useState("");
  const [hoveredGoal, setHoveredGoal] = useState<string | null>(null);
  const [selectedVisitorId, setSelectedVisitorId] = useState<string | null>(null);
  const [journey, setJourney] = useState<VisitorJourneyResult | null>(null);
  const [loadingJourney, setLoadingJourney] = useState(false);

  const visibleGoals = search.trim()
    ? report.goals.filter((g) => g.name.toLowerCase().includes(search.trim().toLowerCase()))
    : report.goals;
  const plottedGoals = visibleGoals.slice(0, 6);
  const maxGoalVisitors = Math.max(1, ...visibleGoals.map((g) => g.visitors));

  const trendData = report.series.map((point) => {
    const row: Record<string, number> = { at: point.at };
    for (const g of plottedGoals) {
      row[g.name] = point.goals?.[g.name] ?? 0;
    }
    return row;
  });

  const maxFunnel = Math.max(1, ...report.funnel.map((step) => step.visitors));

  const visibleVisitors = search.trim()
    ? report.visitors.filter((v) => {
        const q = search.trim().toLowerCase();
        return (
          v.visitorId.toLowerCase().includes(q) ||
          v.channel.toLowerCase().includes(q) ||
          (v.city ?? "").toLowerCase().includes(q) ||
          (v.country ?? "").toLowerCase().includes(q) ||
          (v.utmCampaign ?? "").toLowerCase().includes(q) ||
          (v.utmContent ?? "").toLowerCase().includes(q)
        );
      })
    : report.visitors;

  const inspectVisitor = async (visitorId: string) => {
    setSelectedVisitorId(visitorId);
    setTab("Journey");
    setLoadingJourney(true);
    setJourney(null);
    try {
      const result = await loadJourney(visitorId);
      setJourney(result);
    } finally {
      setLoadingJourney(false);
    }
  };

  return (
    <section className={s.conversionsCard} aria-label="Conversions">
      <div className={s.conversionsHeader}>
        <div className={s.segTabs} role="tablist" aria-label="Conversion views">
          {(["Goal", "Funnel", "User", "Journey"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
            >
              {t}
            </button>
          ))}
        </div>

        <div className={s.goalToolbarRight}>
          {tab === "Goal" || tab === "User" ? (
            <input
              type="search"
              className={s.searchInput}
              placeholder={tab === "Goal" ? "Search goals…" : "Search visitors…"}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          ) : null}
        </div>
      </div>

      {/* TAB 1: GOAL — exact get88 split multi-line LineChart + colored goal ranking */}
      {tab === "Goal" ? (
        <div className={s.goalOverview}>
          <div className={s.goalPlot}>
            {plottedGoals.length === 0 ? (
              <div className={s.empty}>No goals recorded in this period.</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <LineChart data={trendData} margin={{ top: 10, right: 9, bottom: 0, left: -15 }}>
                  <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="at"
                    tickFormatter={(v) => formatTick(Number(v), report.interval, report.timezone)}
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
                    width={46}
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
                      padding: 14,
                      color: "#ffffff",
                      fontSize: 13,
                      boxShadow: "0 18px 40px rgba(0, 0, 0, 0.35)",
                    }}
                    itemStyle={{ color: "#ffffff", padding: "2px 0" }}
                    labelStyle={{
                      color: "rgba(255,255,255,0.75)",
                      marginBottom: 6,
                      paddingBottom: 6,
                      borderBottom: "1px solid rgba(255,255,255,0.12)",
                    }}
                  />
                  {plottedGoals.map((goal, idx) => {
                    const color = GOAL_PALETTE[idx % GOAL_PALETTE.length]!;
                    return (
                      <Line
                        key={goal.name}
                        type="monotone"
                        dataKey={goal.name}
                        name={formatGoalName(goal.name)}
                        stroke={color.stroke}
                        strokeWidth={hoveredGoal === goal.name ? 2.2 : 1.5}
                        strokeOpacity={hoveredGoal ? (hoveredGoal === goal.name ? 1 : 0.25) : 0.88}
                        dot={trendData.length === 1 ? { r: 3 } : false}
                        activeDot={{ r: 4 }}
                        isAnimationActive={false}
                      />
                    );
                  })}
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className={s.goalRanking} aria-label="Goal totals">
            {visibleGoals.length === 0 ? (
              <div className={s.empty}>No matching goals.</div>
            ) : (
              visibleGoals.map((goal, idx) => {
                const color = GOAL_PALETTE[idx % GOAL_PALETTE.length]!;
                const widthPct = Math.max(4, Math.round((goal.visitors / maxGoalVisitors) * 100));
                return (
                  <button
                    key={goal.name}
                    type="button"
                    className={s.goalRow}
                    onMouseEnter={() => setHoveredGoal(goal.name)}
                    onMouseLeave={() => setHoveredGoal(null)}
                    onClick={() => onFilterGoal(goal.name)}
                    title={`Click to filter dashboard by ${goal.name} (${formatCount(goal.completions)} completions)`}
                  >
                    <span
                      className={s.goalRowBg}
                      style={{ width: `${widthPct}%`, backgroundColor: color.fill }}
                      aria-hidden="true"
                    />
                    <strong>{formatGoalName(goal.name)}</strong>
                    <b>{formatCount(goal.visitors)}</b>
                    <small>{formatPct(goal.conversionRate)}</small>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}

      {/* TAB 2: FUNNEL */}
      {tab === "Funnel" ? (
        <div className={s.funnelCanvas}>
          {report.funnel.map((step, idx) => {
            const pctH = Math.max(
              step.visitors > 0 ? 12 : 4,
              Math.round((step.visitors / maxFunnel) * 100),
            );
            return (
              <button
                key={step.key}
                type="button"
                className={s.funnelStepBtn}
                onClick={() => {
                  if (step.key !== "PageView") onFilterGoal(step.key);
                }}
              >
                <div className={s.funnelBarShell}>
                  <div className={s.funnelBarInner} style={{ height: `${pctH}%` }} />
                </div>
                <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  {idx + 1}. {step.label}
                </span>
                <strong style={{ fontSize: 22, fontWeight: 800, color: "var(--text-strong)" }}>
                  {formatCount(step.visitors)}
                </strong>
                <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  {idx === 0
                    ? `${formatCount(step.events)} views`
                    : `${formatPct(step.stepRate)} step · ${formatPct(step.overallRate)} total`}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* TAB 3: USER DIRECTORY */}
      {tab === "User" ? (
        <div className={s.tableScroll} style={{ padding: "8px 0 12px" }}>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Visitor</th>
                <th>Location</th>
                <th>Source / Campaign</th>
                <th>System</th>
                <th style={{ textAlign: "right" }}>Pages</th>
                <th style={{ textAlign: "right" }}>Time</th>
                <th style={{ textAlign: "right" }}>Revenue</th>
              </tr>
            </thead>
            <tbody>
              {visibleVisitors.length === 0 ? (
                <tr>
                  <td colSpan={7} className={s.empty}>
                    No matching visitors.
                  </td>
                </tr>
              ) : (
                visibleVisitors.map((v) => (
                  <tr
                    key={v.visitorId}
                    className={s.clickable}
                    onClick={() => void inspectVisitor(v.visitorId)}
                  >
                    <td>
                      <strong style={{ color: "var(--text-strong)" }}>{shortId(v.visitorId)}</strong>
                      <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                        {new Date(v.lastSeenAt).toLocaleString()}
                      </div>
                    </td>
                    <td>
                      {v.country ? (
                        <>
                          {countryFlag(v.country)} {v.city ? `${v.city}, ` : ""}
                          {countryName(v.country)}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      <span className={s.pill}>{v.channel}</span>
                      {v.utmCampaign ? (
                        <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                          {v.utmCampaign}
                          {v.utmContent ? ` · ${v.utmContent}` : ""}
                        </div>
                      ) : null}
                    </td>
                    <td style={{ color: "var(--text-muted)", fontSize: 12.5 }}>
                      {[v.device, v.browser, v.os].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className={s.num}>{formatCount(v.pageviews)}</td>
                    <td className={s.num}>{formatDurationClock(v.durationMs)}</td>
                    <td className={s.num}>
                      {v.revenueCents > 0 ? formatMoney(v.revenueCents, currency) : "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : null}

      {/* TAB 4: VISITOR JOURNEY */}
      {tab === "Journey" ? (
        <div style={{ padding: "16px 18px 22px" }}>
          {!selectedVisitorId ? (
            <div className={s.empty}>
              <p>Select any visitor in the User tab to inspect their full chronological journey.</p>
              <button
                type="button"
                className={s.secondaryBtn}
                style={{ marginTop: 10 }}
                onClick={() => setTab("User")}
              >
                Browse visitors
              </button>
            </div>
          ) : loadingJourney ? (
            <div className={s.empty}>Loading timeline for {shortId(selectedVisitorId)}…</div>
          ) : !journey?.visitor ? (
            <div className={s.empty}>No recorded events for this visitor.</div>
          ) : (
            <div style={{ display: "grid", gap: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <strong style={{ color: "var(--text-strong)" }}>{journey.visitor.visitorId}</strong>
                  <span className={s.pill}>{journey.visitor.channel}</span>
                  {journey.visitor.country ? (
                    <span className={s.pill}>
                      {countryFlag(journey.visitor.country)}{" "}
                      {journey.visitor.city ? `${journey.visitor.city}, ` : ""}
                      {countryName(journey.visitor.country)}
                    </span>
                  ) : null}
                  {journey.visitor.utmCampaign ? (
                    <span className={s.pill}>Campaign: {journey.visitor.utmCampaign}</span>
                  ) : null}
                  {journey.visitor.utmContent ? (
                    <span className={s.pill}>Ad: {journey.visitor.utmContent}</span>
                  ) : null}
                </div>
                <button type="button" className={s.secondaryBtn} onClick={() => setTab("User")}>
                  <Icon name="left" size={14} /> Back to users
                </button>
              </div>

              <div className={s.timeline}>
                {journey.events.map((ev) => {
                  const kind =
                    ev.eventName === "Purchase"
                      ? "purchase"
                      : ev.eventName === "PageView" || ev.eventName === "Heartbeat" || ev.eventName === "PageExit"
                        ? "page"
                        : "goal";
                  return (
                    <div key={ev.id} className={s.timelineItem} data-kind={kind}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <strong style={{ color: "var(--text-strong)" }}>{ev.eventName}</strong>
                        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                          {new Date(ev.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--text-muted)", marginTop: 2 }}>
                        {ev.path}
                        {ev.valueCents ? ` · ${formatMoney(ev.valueCents, currency)}` : ""}
                        {ev.durationMs ? ` · ${formatDurationClock(ev.durationMs)}` : ""}
                        {ev.scrollDepth !== undefined ? ` · ${ev.scrollDepth}% scroll` : ""}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
