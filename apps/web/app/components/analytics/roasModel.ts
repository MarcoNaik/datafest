import { formatMajorCurrency, minorToMajor, type RoasReport } from "@datafest/core";
import type { WindowSpec } from "./dashboardModel";

export type RoasSummary = {
  spendMinor: number;
  revenueMinor: number;
  roas: number | null;
  spendDisplay: string;
  revenueDisplay: string;
};

export function roasValue(
  sources: RoasReport | null | undefined,
  revenueMinor: number,
  currency: string,
  span?: WindowSpec,
  selectedCampaigns?: string[],
): RoasSummary | null {
  if (!sources || !["connected", "manual", "ok", "synced"].includes(sources.status.toLowerCase())) {
    if (!sources?.spend?.length) return null;
  }
  let spendMinor = 0;
  for (const day of sources.spend ?? []) {
    if (selectedCampaigns && selectedCampaigns.length > 0 && day.campaigns) {
      for (const camp of day.campaigns) {
        if (selectedCampaigns.includes(camp.id)) {
          spendMinor += camp.amountMinor;
        }
      }
    } else {
      spendMinor += day.amountMinor;
    }
  }
  if (spendMinor <= 0 && revenueMinor <= 0) return null;
  if (span && span.period === "Now") return null;
  const roas = spendMinor > 0 ? revenueMinor / spendMinor : null;
  return {
    spendMinor,
    revenueMinor,
    roas,
    spendDisplay: formatMajorCurrency(minorToMajor(spendMinor, currency), currency),
    revenueDisplay: formatMajorCurrency(minorToMajor(revenueMinor, currency), currency),
  };
}
