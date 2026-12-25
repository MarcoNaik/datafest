# `@datafest/ui`

Reusable, embeddable React analytics dashboard UI library for DataFest with full dark/light parity to the flagship DataFest dashboard.

## What's included

- `DataFestAnalytics` (`DataFastAnalytics`): full analytics dashboard shell with top navigation, compact 6-control toolbar (`site`, `period`, `compare`, `interval`, `filter`, `refresh`), URL query sync, keyboard shortcuts (`T`, `Y`, `D`, `W`, `3`, `N`, `R`), and floating bottom dock (`Live`, `Insights`, `Settings`, `Export`).
- `DataFastChart`: 8-column KPI strip with always-on previous-period `% ↑/↓` deltas, smooth spline chart with dashed partial current bucket, and revenue bars.
- `DataFastBreakdowns`: 4-card breakdown grid with steel-blue Channel Donut (radial leader lines), full-bleed bar tables with sibling hover dim, interactive equirectangular World Map, brand icons, and searchable Details modal.
- `DataFastConversions`: `Goal | Funnel | User | Journey` card with split multi-line goal chart, visual funnel drop-off bars, searchable visitor directory, and timeline journey drawer.
- `DataFastCrawlers`: `AI answers | Indexing | Training | Other` crawler analytics card with time-series plot, provider icons, top crawled paths, and CSV export.

## Quick usage

```tsx
"use client";

import { DataFestAnalytics } from "@datafest/ui";

export function AdminAnalytics() {
  return (
    <DataFestAnalytics
      brandName="MyApp"
      brandShortMark="MA"
      domain="myapp.com"
      currency="USD"
      fetchReport={async (query) => {
        const res = await fetch("/api/admin/analytics", {
          method: "POST",
          body: JSON.stringify(query),
        });
        return res.json();
      }}
      fetchJourney={async (visitorId) => {
        const res = await fetch(`/api/admin/analytics/journey?visitorId=${visitorId}`);
        return res.json();
      }}
      extraSections={[
        { id: "orders", label: "Orders", render: () => <OrdersPanel /> },
      ]}
    />
  );
}
```
