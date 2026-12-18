"use client";

import { useEffect, useState } from "react";
import { minorToMajor, type DailySummary } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import { buildDailyKpiModel } from "./dailyKpi";
import { DailyMetricChart } from "./DailyMetricChart";
import { compact, formatMetric, paletteColors } from "./dashboardModel";
import s from "./Dashboard.module.css";

export function DailyOverview({
  websiteId,
  from,
  through,
  timezone,
  currency,
  revenueMetric = "net",
  palette = "Ocean",
  onSelectDay,
}: {
  websiteId: string;
  from: string;
  through: string;
  timezone: string;
  currency: string;
  revenueMetric?: "net" | "gross";
  palette?: "Ocean" | "Lagoon" | "Lavender" | "Sunset";
  onSelectDay?: (dateKey: string) => void;
}) {
  const client = useDashboardClient();
  const [summary, setSummary] = useState<DailySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [primaryColor, cashColor] = paletteColors(palette);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    client
      .getDailySummary(websiteId, from, through)
      .then((res) => {
        if (!active) return;
        setSummary(res);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Could not load daily overview.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, websiteId, from, through]);

  if (loading && !summary) {
    return <p className={s.blank}>Loading daily summary…</p>;
  }
  if (error && !summary) {
    return (
      <p role="alert" className={s.blank}>
        {error}
      </p>
    );
  }
  if (!summary) return null;

  const model = buildDailyKpiModel(summary, revenueMetric);
  const totalRevMajor = minorToMajor(model.totals.revenueMinor, currency);
  const rpvMajor =
    model.totals.revenuePerVisitorMinor !== null
      ? minorToMajor(model.totals.revenuePerVisitorMinor, currency)
      : null;

  const visitorSeries = model.days.map((d) => ({
    dateKey: d.dateKey,
    label: d.dateKey.slice(5),
    value: d.visitors,
  }));
  const revenueSeries = model.days.map((d) => ({
    dateKey: d.dateKey,
    label: d.dateKey.slice(5),
    value: minorToMajor(d.revenueMinor, currency),
  }));

  return (
    <section className={`${s.overview} ${s.card}`} aria-label="Daily overview">
      <div className={s.dailyTiles}>
        <div className={s.metric}>
          <span>Daily visitors</span>
          <strong>{compact(model.totals.visitors)}</strong>
        </div>
        <div className={s.metric}>
          <span>Revenue ({currency})</span>
          <strong>{formatMetric(totalRevMajor, "revenue", currency)}</strong>
        </div>
        <div className={s.metric}>
          <span>Revenue / visitor</span>
          <strong>{rpvMajor !== null ? formatMetric(rpvMajor, "rpv", currency) : "—"}</strong>
        </div>
        <div className={s.metric}>
          <span>Payments</span>
          <strong>{compact(model.totals.payments)}</strong>
        </div>
      </div>

      <div className={s.dailyPlot}>
        <DailyMetricChart
          data={visitorSeries}
          kind="line"
          color={primaryColor}
          formatValue={(v) => `${compact(v)} visitors`}
        />
        <DailyMetricChart
          data={revenueSeries}
          kind="bar"
          color={cashColor}
          formatValue={(v) => formatMetric(v, "revenue", currency)}
        />
      </div>

      <details className={s.dailyDisclosure}>
        <summary>Daily table ({model.days.length} days · {timezone})</summary>
        <div className={s.dailyTable}>
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Visitors</th>
                <th>Pageviews</th>
                <th>Payments</th>
                <th>Revenue</th>
              </tr>
            </thead>
            <tbody>
              {[...model.days].reverse().map((day) => (
                <tr key={day.dateKey}>
                  <th scope="row">
                    {onSelectDay ? (
                      <button
                        type="button"
                        onClick={() => onSelectDay(day.dateKey)}
                      >
                        {day.dateKey}
                      </button>
                    ) : (
                      day.dateKey
                    )}
                  </th>
                  <td>{compact(day.visitors)}</td>
                  <td>{compact(day.pageviews)}</td>
                  <td>{compact(day.payments)}</td>
                  <td>
                    {formatMetric(minorToMajor(day.revenueMinor, currency), "revenue", currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
