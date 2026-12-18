"use client";

import type { BreakdownItem, ReportWindowResult, RoasReport } from "@datafest/core";
import {
  formatMetric,
  formatMinorMoney,
  metaCatalog,
  wholeDays,
  type WindowSpec,
} from "./dashboardModel";
import s from "./Breakdowns.module.css";

type Props = {
  report: ReportWindowResult;
  sources: RoasReport | null;
  currency: string;
  span: WindowSpec;
  filters: Record<string, string>;
  selected: string[];
  select: (ids: string[]) => void;
};

export function MetaCampaignPanel({
  report,
  sources,
  currency,
  span,
  filters,
  selected,
  select,
}: Props) {
  if (!sources || !["connected", "manual", "active"].includes(sources.status)) {
    return (
      <p className={s.detailHint}>
        Meta campaign data · {sources?.status.replaceAll("_", " ") ?? "Loading"}
      </p>
    );
  }
  if (Object.keys(filters).length || !wholeDays(span)) {
    return (
      <p className={s.detailHint}>
        Select whole days and clear visitor filters to compare campaign revenue with spend.
      </p>
    );
  }
  const catalog = metaCatalog(sources);
  if (!catalog.length || !sources.spend.every((day) => day.campaigns)) {
    return (
      <p className={s.detailHint}>
        Campaign-level spend is unavailable for these dates.
      </p>
    );
  }
  const totals = new Map(
    catalog.map(({ id }) => [
      id,
      { spend: 0, clicks: 0, impressions: 0, purchase: 0, hasPurchase: false },
    ]),
  );
  for (const day of sources.spend) {
    for (const c of day.campaigns ?? []) {
      const total = totals.get(c.id);
      if (!total) continue;
      total.spend += c.amountMinor;
      total.clicks += c.clicks;
      total.impressions += c.impressions;
      if (c.purchaseValueMinor !== undefined) {
        total.purchase += c.purchaseValueMinor;
        total.hasPurchase = true;
      }
    }
  }
  const campaignRows = (report.breakdowns.campaign ??
    report.breakdowns.utm_campaign ??
    []) as BreakdownItem[];
  const rows = new Map<string, BreakdownItem>();
  for (const row of campaignRows) {
    rows.set(row.value, row);
    if (row.metadata?.campaignId) rows.set(row.metadata.campaignId, row);
  }

  return (
    <>
      <p className={s.detailHint}>
        Select campaigns for the ROAS chart. Website revenue includes matched refunds. Meta purchase value uses Meta’s attribution.
      </p>
      <div className={s.tableScroll}>
        <table aria-label="Meta campaign performance">
          <thead>
            <tr>
              {[
                "Campaign",
                "Spend",
                "Website revenue",
                "ROAS",
                "Visitors",
                "Payments",
                "Clicks",
                "Impressions",
                "Meta purchase value",
              ].map((label) => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {catalog.map(({ id, names }) => {
              const total = totals.get(id)!;
              const matched =
                rows.get(id) ??
                names.map((name) => rows.get(name)).find(Boolean);
              const revenue = matched?.revenueMinor ?? 0;
              return (
                <tr key={id}>
                  <td>
                    <label>
                      <input
                        type="checkbox"
                        checked={selected.includes(id)}
                        onChange={(event) =>
                          select(
                            event.target.checked
                              ? [...selected, id]
                              : selected.filter((value) => value !== id),
                          )
                        }
                      />{" "}
                      {names.at(-1) ?? id}
                    </label>
                  </td>
                  <td>{formatMinorMoney(total.spend, currency)}</td>
                  <td>{formatMinorMoney(revenue, currency)}</td>
                  <td>
                    {formatMetric(
                      total.spend ? revenue / total.spend : null,
                      "roas",
                      currency,
                    )}
                  </td>
                  <td>{matched?.visitors ?? 0}</td>
                  <td>{matched?.payments ?? 0}</td>
                  <td>{total.clicks}</td>
                  <td>{total.impressions}</td>
                  <td>
                    {total.hasPurchase
                      ? formatMinorMoney(total.purchase, currency)
                      : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className={s.detailHint}>
        {selected.length ? (
          <button type="button" onClick={() => select([])}>
            Show account ROAS
          </button>
        ) : (
          "Account ROAS includes paid Meta revenue with an unidentified campaign."
        )}
      </p>
    </>
  );
}
