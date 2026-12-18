"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DEFAULT_CURRENCY, type WebsiteRecord } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import { useAdminSession } from "./AdminFrame";
import { Icon } from "./Icons";
import s from "./Onboarding.module.css";

type StackTab =
  | "Next.js"
  | "Astro"
  | "Remix"
  | "Vite"
  | "Expo"
  | "HTML"
  | "Proxy";

const STACK_TABS: readonly StackTab[] = [
  "Next.js",
  "Astro",
  "Remix",
  "Vite",
  "Expo",
  "HTML",
  "Proxy",
];

function getTimeZoneOptions(): string[] {
  try {
    const supported = Intl.supportedValuesOf?.("timeZone");
    if (supported && supported.length > 0) {
      return ["UTC", ...supported.filter((tz) => tz !== "UTC")];
    }
  } catch {
  }
  return ["UTC", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin"];
}

function getCurrencyOptions(): string[] {
  try {
    const supported = Intl.supportedValuesOf?.("currency");
    if (supported && supported.length > 0) {
      return [DEFAULT_CURRENCY, ...supported.filter((c) => c !== DEFAULT_CURRENCY)];
    }
  } catch {
  }
  return ["USD", "EUR", "GBP", "CAD", "CHF", "JPY", "SGD"];
}

function buildInstallSnippet(
  stack: StackTab,
  origin: string,
  website: WebsiteRecord,
): { filename: string; code: string } {
  const safeOrigin = origin || "https://your-datafest-host.example";
  switch (stack) {
    case "Next.js":
      return {
        filename: "app/layout.tsx",
        code: `import Script from "next/script";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <Script
          src="${safeOrigin}/js/script.js"
          data-website-id="${website.websiteId}"
          data-domain="${website.domain}"
          strategy="afterInteractive"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}`,
      };
    case "Astro":
      return {
        filename: "src/layouts/Layout.astro",
        code: `---
---
<html lang="en">
  <head>
    <script
      defer
      data-website-id="${website.websiteId}"
      data-domain="${website.domain}"
      src="${safeOrigin}/js/script.js"
    ></script>
  </head>
  <body>
    <slot />
  </body>
</html>`,
      };
    case "Remix":
      return {
        filename: "app/root.tsx",
        code: `import { Links, Meta, Outlet, Scripts } from "@remix-run/react";

export default function App() {
  return (
    <html lang="en">
      <head>
        <Meta />
        <Links />
        <script
          defer
          data-website-id="${website.websiteId}"
          data-domain="${website.domain}"
          src="${safeOrigin}/js/script.js"
        />
      </head>
      <body>
        <Outlet />
        <Scripts />
      </body>
    </html>
  );
}`,
      };
    case "Vite":
      return {
        filename: "index.html",
        code: `<head>
  <script
    defer
    data-website-id="${website.websiteId}"
    data-domain="${website.domain}"
    src="${safeOrigin}/js/script.js"
  ></script>
</head>`,
      };
    case "Expo":
      return {
        filename: "App.tsx",
        code: `import { createReactNativeClient } from "@datafest/sdk/react-native";

export const tracker = createReactNativeClient({
  websiteId: "${website.websiteId}",
  apiUrl: "${safeOrigin}/api/events",
});

void tracker.trackScreen("/");`,
      };
    case "HTML":
      return {
        filename: "index.html",
        code: `<script
  defer
  data-website-id="${website.websiteId}"
  data-domain="${website.domain}"
  src="${safeOrigin}/js/script.js"
></script>`,
      };
    case "Proxy":
      return {
        filename: "next.config.ts + app/layout.tsx",
        code: `rewrites: async () => [
  { source: "/df/script.js", destination: "${safeOrigin}/js/script.js" },
  { source: "/df/api/events", destination: "${safeOrigin}/api/events" },
]

<script
  defer
  data-website-id="${website.websiteId}"
  data-domain="${website.domain}"
  data-api-url="/df/api/events"
  src="/df/script.js"
></script>`,
      };
  }
}

export function OnboardingClient() {
  const router = useRouter();
  const client = useDashboardClient();
  const { operator, websites, refreshBootstrap } = useAdminSession();

  const browserTz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }, []);

  const timezoneOptions = useMemo(() => getTimeZoneOptions(), []);
  const currencyOptions = useMemo(() => getCurrencyOptions(), []);

  const [domain, setDomain] = useState("");
  const [name, setName] = useState("");
  const [timezone, setTimezone] = useState(browserTz);
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY);
  const [creating, setCreating] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedSite, setSelectedSite] = useState<WebsiteRecord | null>(
    websites[0] ?? null,
  );
  const [showCreateForm, setShowCreateForm] = useState(websites.length === 0);
  const [stack, setStack] = useState<StackTab>("Next.js");
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);
  const [eventReceived, setEventReceived] = useState(false);
  const [liveCount, setLiveCount] = useState(0);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    if (!selectedSite && websites.length > 0) {
      setSelectedSite(websites[0]!);
      setShowCreateForm(false);
    }
  }, [websites, selectedSite]);

  useEffect(() => {
    if (!selectedSite || showCreateForm) return;
    let active = true;
    const siteId = selectedSite.websiteId;

    const poll = async () => {
      try {
        const snap = await client.getRealtimeSnapshot(siteId, 60);
        if (!active) return;
        const count = snap.events.length + snap.visitors.length;
        if (count > 0) {
          setEventReceived(true);
          setLiveCount(count);
          return;
        }
        const now = Date.now();
        const hist = await client.getHistoricalSeries(siteId, {
          startAt: now - 30 * 86_400_000,
          endAtExclusive: now + 60_000,
          timezone: selectedSite.timezone,
          interval: "day",
        });
        if (!active) return;
        if (hist.totals.pageviews > 0 || hist.totals.visitors > 0) {
          setEventReceived(true);
          setLiveCount(hist.totals.pageviews || hist.totals.visitors);
        }
      } catch {
      }
    };

    void poll();
    const id = setInterval(() => {
      void poll();
    }, 3000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [client, selectedSite, showCreateForm]);

  const handleCreateWebsite = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (creating || !operator) return;
    setCreating(true);
    setError(null);
    try {
      const created = await client.createWebsite({
        ownerUserId: operator.userId,
        domain: domain.trim(),
        name: name.trim() || null,
        timezone,
        currency,
      });
      await refreshBootstrap();
      setSelectedSite(created);
      setShowCreateForm(false);
      setEventReceived(false);
      setLiveCount(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create website.");
    } finally {
      setCreating(false);
    }
  };

  const handleLoadDemo = async () => {
    if (seeding) return;
    setSeeding(true);
    setError(null);
    try {
      await client.seedDemoDataset(selectedSite?.websiteId);
      await refreshBootstrap();
      router.push("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load demo dataset.");
      setSeeding(false);
    }
  };

  const snippet = selectedSite
    ? buildInstallSnippet(stack, origin, selectedSite)
    : null;

  const handleCopy = async () => {
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
    }
  };

  return (
    <div className={s.wrap}>
      <header className={s.header}>
        <h1 className={s.title}>Workspace setup</h1>
        <p className={s.subtitle}>
          Add a website to generate your first-party tracking script, verify incoming events, or explore with synthetic demo data.
        </p>
      </header>

      {websites.length > 0 ? (
        <div className={s.sitePills}>
          {websites.map((site) => (
            <button
              key={site.websiteId}
              type="button"
              className={s.sitePill}
              aria-pressed={!showCreateForm && selectedSite?.websiteId === site.websiteId}
              onClick={() => {
                setSelectedSite(site);
                setShowCreateForm(false);
                setEventReceived(false);
              }}
            >
              <Icon name="globe" size={14} />
              {site.name || site.domain}
            </button>
          ))}
          <button
            type="button"
            className={s.sitePill}
            aria-pressed={showCreateForm}
            onClick={() => setShowCreateForm(true)}
          >
            <Icon name="plus" size={14} />
            Add website
          </button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className={s.errorBanner}>
          {error}
        </p>
      ) : null}

      {showCreateForm || !selectedSite ? (
        <section className={s.card}>
          <div className={s.cardHeader}>
            <h2>1. Create website</h2>
            <button
              type="button"
              disabled={seeding}
              onClick={() => void handleLoadDemo()}
              className={s.secondaryBtn}
            >
              {seeding ? "Seeding demo workspace..." : "Load Demo Dataset"}
            </button>
          </div>
          <form onSubmit={handleCreateWebsite} className={s.cardBody}>
            <div className={s.formGrid}>
              <div className={`${s.field} ${s.fieldFull}`}>
                <label htmlFor="onb-domain">Domain</label>
                <input
                  id="onb-domain"
                  type="text"
                  required
                  value={domain}
                  disabled={creating}
                  placeholder="app.example.com"
                  onChange={(e) => setDomain(e.target.value)}
                  className={s.input}
                />
              </div>
              <div className={`${s.field} ${s.fieldFull}`}>
                <label htmlFor="onb-name">Display name (optional)</label>
                <input
                  id="onb-name"
                  type="text"
                  value={name}
                  disabled={creating}
                  placeholder="My SaaS Product"
                  onChange={(e) => setName(e.target.value)}
                  className={s.input}
                />
              </div>
              <div className={s.field}>
                <label htmlFor="onb-timezone">Reporting timezone</label>
                <select
                  id="onb-timezone"
                  value={timezone}
                  disabled={creating}
                  onChange={(e) => setTimezone(e.target.value)}
                  className={s.select}
                >
                  {timezoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
              <div className={s.field}>
                <label htmlFor="onb-currency">Currency</label>
                <select
                  id="onb-currency"
                  value={currency}
                  disabled={creating}
                  onChange={(e) => setCurrency(e.target.value)}
                  className={s.select}
                >
                  {currencyOptions.map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className={s.actions}>
              <span className={s.subtitle}>
                You can update timezone, currency, and hostnames later in Settings.
              </span>
              <button type="submit" disabled={creating} className={s.primaryBtn}>
                {creating ? "Creating..." : "Continue to tracking script"}
              </button>
            </div>
          </form>
        </section>
      ) : (
        <section className={s.card}>
          <div className={s.cardHeader}>
            <h2>2. Install tracking for {selectedSite.domain}</h2>
            <div className={s.actionsGroup}>
              <button
                type="button"
                disabled={seeding}
                onClick={() => void handleLoadDemo()}
                className={s.secondaryBtn}
              >
                {seeding ? "Seeding..." : "Load Demo Dataset"}
              </button>
              <Link href="/" className={s.secondaryBtn}>
                Open Dashboard
              </Link>
            </div>
          </div>
          <div className={s.cardBody}>
            <div role="tablist" aria-label="Framework stack" className={s.tabs}>
              {STACK_TABS.map((item) => (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={stack === item}
                  className={s.tabBtn}
                  onClick={() => setStack(item)}
                >
                  {item}
                </button>
              ))}
            </div>

            {snippet ? (
              <div className={s.snippetWrap}>
                <div className={s.snippetTop}>
                  <span>{snippet.filename}</span>
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className={s.copyBtn}
                  >
                    <Icon name={copied ? "check" : "copy"} size={14} />
                    {copied ? "Copied" : "Copy snippet"}
                  </button>
                </div>
                <pre className={s.code}>
                  <code>{snippet.code}</code>
                </pre>
              </div>
            ) : null}

            <div
              className={`${s.liveBanner} ${eventReceived ? s.liveBannerVerified : ""}`}
            >
              <div className={s.liveStatus}>
                <span
                  aria-hidden="true"
                  className={eventReceived ? s.verifiedDot : s.pulseDot}
                />
                <span>
                  {eventReceived
                    ? `First event received (${liveCount} active signal${liveCount === 1 ? "" : "s"}).`
                    : "Waiting for first event..."}
                </span>
              </div>
              <Link href="/" className={s.primaryBtn}>
                {eventReceived ? "Open Dashboard" : "Continue to Dashboard"}
              </Link>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
