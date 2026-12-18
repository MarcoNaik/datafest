# @datafest/sdk

Client, framework, server, AI crawler, and SSRF guard SDKs for DataFest, including prebuilt browser tracker bundles.

## Exports

- `@datafest/sdk`: re-exports browser, crawler, server, and asset entrypoints.
- `@datafest/sdk/browser`: `initDataFest`, `track`, `trackPageview`, `identify`, `buildCrossDomainUrl`, and `setConsent`.
- `@datafest/sdk/react`: `DataFestProvider` and `useDataFest`.
- `@datafest/sdk/next`: `DataFestScript`, `NextPageviewTracker`, and `createDataFestProxy`.
- `@datafest/sdk/react-native`: `DataFestProvider`, `createReactNativeClient`, `buildMobileScreenPath`, `useDataFest`, `useDataFestScreen`, and `useDataFestTrack`.
- `@datafest/sdk/server`: `createServerTracker` and `DataFestServerError`.
- `@datafest/sdk/crawler`: `detectCrawler`, `createCrawlerIpVerifier`, and `trackAICrawlerRequest`.
- `@datafest/sdk/assets`: `scriptAssets` (`script.js`, `script.hash.js`, `script.cookieless.js`).
- `@datafest/sdk/ssrf`: `createNodeSsrfGuards` and `isPublicRoutableIp`.

## Usage

```ts
import { identify, initDataFest, track } from "@datafest/sdk/browser";

initDataFest({ websiteId: "dfid_your_site_id", apiUrl: "/api/events" });
track("signup_started", { plan: "pro" });
identify("usr_42", { name: "Alex Taylor" });
```
