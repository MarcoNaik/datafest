# @datafest/core

Runtime-agnostic domain types, validation contracts, calendar windows, currency math, and adapter seams for DataFest.

## Exports

- `@datafest/core`: re-exports all core modules.
- `@datafest/core/types`: website, event, report, funnel, alert, and dashboard records.
- `@datafest/core/seams`: `AnalyticsStore`, `AuthAdapter`, `AuthUserStore`, `UserBridgeAdapter`, `PaymentAdapter`, `FxRateProvider`, `MailerAdapter`, and `DashboardClient`.
- `@datafest/core/contracts`: `VISITOR_COOKIE`, `IGNORE_COOKIE`, `DATAFEST_VIRTUAL_URL_RE`, `CANONICAL_TOKEN_SCOPES`, `sanitizePath`, and `normalizeTokenScopes`.
- `@datafest/core/calendar`: `calendarRange`, `reportCalendar`, `resolvePeriodWindow`, and `formatDateInZone`.
- `@datafest/core/currency`: `DEFAULT_CURRENCY`, `currencyScale`, `majorToMinor`, and `convertMinorWithRate`.
- `@datafest/core/channels`: `CHANNEL_NAMES` and `classifyChannel`.
- `@datafest/core/crawler`: `CRAWLERS`, `classifyCrawler`, and `detectCrawler`.
- `@datafest/core/funnels`: `evaluateFunnel` and `matchesWildcardPath`.
- `@datafest/core/geo`: `cityKey`, `matchCity`, and `parseCityShardJson`.
- `@datafest/core/colors`: `CHART_PALETTES`, `goalThemePairs`, and `isExcludedEvent`.

## Usage

```ts
import { normalizeTokenScopes, resolvePeriodWindow, sanitizePath } from "@datafest/core";

const window = resolvePeriodWindow("Last 30 days", "UTC");
const cleanPath = sanitizePath("/pricing?ref=nav");
const scopes = normalizeTokenScopes(["analytics:read", "goals:write"]);
```
