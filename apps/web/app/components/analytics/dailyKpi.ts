import type { DailySummary } from "@datafest/core";

export type DailyKpiDay = {
  dateKey: string;
  visitors: number;
  sessions: number;
  pageviews: number;
  payments: number;
  revenueMinor: number;
  revenuePerVisitorMinor: number | null;
};

export type DailyKpiModel = {
  days: DailyKpiDay[];
  totals: {
    visitors: number;
    sessions: number;
    pageviews: number;
    payments: number;
    revenueMinor: number;
    revenuePerVisitorMinor: number | null;
  };
  currency: string;
  timezone: string;
};

export function buildDailyKpiModel(
  summary: DailySummary,
  revenueMetric: "net" | "gross" = "net",
): DailyKpiModel {
  const days = summary.days.map((d) => {
    const rev = revenueMetric === "gross" ? d.grossMinor : d.netFlowMinor;
    return {
      dateKey: d.dateKey,
      visitors: d.visitors,
      sessions: d.sessions,
      pageviews: d.pageviews,
      payments: d.payments,
      revenueMinor: rev,
      revenuePerVisitorMinor: d.visitors > 0 ? Math.round(rev / d.visitors) : null,
    };
  });
  const totalRev =
    revenueMetric === "gross" ? summary.totals.grossMinor : summary.totals.netFlowMinor;
  return {
    days,
    totals: {
      visitors: summary.totals.visitors,
      sessions: summary.totals.sessions,
      pageviews: summary.totals.pageviews,
      payments: summary.totals.payments,
      revenueMinor: totalRev,
      revenuePerVisitorMinor:
        summary.totals.visitors > 0 ? Math.round(totalRev / summary.totals.visitors) : null,
    },
    currency: summary.currency,
    timezone: summary.timezone,
  };
}
