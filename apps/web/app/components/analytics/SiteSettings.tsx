"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  CHART_PALETTES,
  DEFAULT_CURRENCY,
  type BotTrafficSettingsView,
  type ExternalSourceProviderId,
  type ImportRunRecord,
  type ImportSource,
  type IntegrationConnectionStatus,
  type IntegrationPreferences,
  type IntegrationProviderId,
  type KpiColorScheme,
  type PaymentProviderId,
  type RevenueMetric,
  type WebsiteMemberRecord,
  type WebsiteRecord,
  type WebsiteWithRole,
  type DashboardClient,
} from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import { Exclusions } from "./Exclusions";
import { ReportSubscriptions } from "./ReportSubscriptions";
import { NotesApiKeys } from "./NotesApiKeys";
import { ManagementApiKeys } from "./ManagementApiKeys";
import { AdminAccessTokens } from "./AdminAccessTokens";
import { SiteApiKeys } from "./SiteApiKeys";
import {
  goalTitle,
  metrics,
  palettes,
  type Metric,
  type ThemeMode,
} from "./dashboardModel";
import s from "./SiteSettings.module.css";
import tok from "./AdminAccessTokens.module.css";

const sections = [
  ["general", "General"],
  ["dashboard", "Dashboard"],
  ["revenue", "Revenue"],
  ["team", "Team"],
  ["import", "Import"],
  ["reports", "Reports"],
  ["alerts", "Alerts"],
  ["widgets", "Widgets"],
  ["integrations", "Integrations"],
  ["api", "API / MCP"],
  ["exclusions", "Exclusions"],
  ["security", "Security"],
] as const;

export type SettingsSection = (typeof sections)[number][0];

function parseAllowedHostsText(rawJson: string | undefined): string {
  try {
    const parsed = JSON.parse(rawJson || "[]") as unknown;
    return Array.isArray(parsed) ? parsed.join(", ") : "";
  } catch {
    return "";
  }
}

const sectionIcons: Record<
  SettingsSection,
  { vb: string; paths: readonly { d: string; evenodd?: boolean }[] }
> = {
  general: {
    vb: "0 0 20 20",
    paths: [
      {
        d: "M7.84 1.804A1 1 0 0 1 8.82 1h2.36a1 1 0 0 1 .98.804l.331 1.652a6.993 6.993 0 0 1 1.929 1.115l1.598-.54a1 1 0 0 1 1.186.447l1.18 2.044a1 1 0 0 1-.205 1.251l-1.267 1.113a7.047 7.047 0 0 1 0 2.228l1.267 1.113a1 1 0 0 1 .206 1.25l-1.18 2.045a1 1 0 0 1-1.187.447l-1.598-.54a6.993 6.993 0 0 1-1.929 1.115l-.33 1.652a1 1 0 0 1-.98.804H8.82a1 1 0 0 1-.98-.804l-.331-1.652a6.993 6.993 0 0 1-1.929-1.115l-1.598.54a1 1 0 0 1-1.186-.447l-1.18-2.044a1 1 0 0 1 .205-1.251l1.267-1.114a7.05 7.05 0 0 1 0-2.227L1.821 7.773a1 1 0 0 1-.206-1.25l1.18-2.045a1 1 0 0 1 1.187-.447l1.598.54A6.992 6.992 0 0 1 7.51 3.456l.33-1.652ZM10 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
        evenodd: true,
      },
    ],
  },
  dashboard: {
    vb: "0 0 20 20",
    paths: [
      {
        d: "M2 4.25A2.25 2.25 0 0 1 4.25 2h3.5A2.25 2.25 0 0 1 10 4.25v3.5A2.25 2.25 0 0 1 7.75 10h-3.5A2.25 2.25 0 0 1 2 7.75v-3.5ZM12 4.25A2.25 2.25 0 0 1 14.25 2h1.5A2.25 2.25 0 0 1 18 4.25v1.5A2.25 2.25 0 0 1 15.75 8h-1.5A2.25 2.25 0 0 1 12 5.75v-1.5ZM12 12.25A2.25 2.25 0 0 1 14.25 10h1.5A2.25 2.25 0 0 1 18 12.25v3.5A2.25 2.25 0 0 1 15.75 18h-1.5A2.25 2.25 0 0 1 12 15.75v-3.5ZM2 14.25A2.25 2.25 0 0 1 4.25 12h3.5A2.25 2.25 0 0 1 10 14.25v1.5A2.25 2.25 0 0 1 7.75 18h-3.5A2.25 2.25 0 0 1 2 15.75v-1.5Z",
      },
    ],
  },
  revenue: {
    vb: "0 0 20 20",
    paths: [
      {
        d: "M10.75 10.818v2.614A3.13 3.13 0 0 0 11.888 13c.482-.315.612-.648.612-.875 0-.227-.13-.56-.612-.875a3.13 3.13 0 0 0-1.138-.432ZM8.33 8.62c.053.055.115.11.184.164.208.16.46.284.736.363V6.603a2.45 2.45 0 0 0-.35.13c-.14.065-.27.143-.386.233-.377.292-.514.627-.514.909 0 .184.058.39.202.592.037.051.08.102.128.152Z",
      },
      {
        d: "M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-8-6a.75.75 0 0 1 .75.75v.316a3.78 3.78 0 0 1 1.653.713c.426.33.744.74.925 1.2a.75.75 0 0 1-1.395.55 1.35 1.35 0 0 0-.447-.563 2.187 2.187 0 0 0-.736-.363V9.3c.698.093 1.383.32 1.959.696.787.514 1.29 1.27 1.29 2.13 0 .86-.504 1.616-1.29 2.13-.576.377-1.261.603-1.96.696v.299a.75.75 0 1 1-1.5 0v-.3c-.697-.092-1.382-.318-1.958-.695-.482-.315-.857-.717-1.078-1.188a.75.75 0 1 1 1.359-.636c.08.173.245.376.54.569.313.205.706.353 1.138.432v-2.748a3.782 3.782 0 0 1-1.653-.713C6.9 9.433 6.5 8.681 6.5 7.875c0-.805.4-1.558 1.097-2.096a3.78 3.78 0 0 1 1.653-.713V4.75A.75.75 0 0 1 10 4Z",
        evenodd: true,
      },
    ],
  },
  team: {
    vb: "0 0 20 20",
    paths: [
      {
        d: "M10 9a3 3 0 100-6 3 3 0 000 6zM6 8a2 2 0 11-4 0 2 2 0 014 0zM1.49 15.326a.78.78 0 01-.358-.442 3 3 0 014.308-3.516 6.484 6.484 0 00-1.905 3.959c-.023.222-.014.442.025.654a4.97 4.97 0 01-2.07-.655zM16.44 15.98a4.97 4.97 0 002.07-.654.78.78 0 00.357-.442 3 3 0 00-4.308-3.517 6.484 6.484 0 011.907 3.96 2.32 2.32 0 01-.026.654zM18 8a2 2 0 11-4 0 2 2 0 014 0zM5.304 16.19a.844.844 0 01-.277-.71 5 5 0 019.947 0 .843.843 0 01-.277.71A6.975 6.975 0 0110 18a6.974 6.974 0 01-4.696-1.81z",
      },
    ],
  },
  import: {
    vb: "0 0 20 20",
    paths: [
      {
        d: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm.75-11.25a.75.75 0 0 0-1.5 0v2.5h-2.5a.75.75 0 0 0 0 1.5h2.5v2.5a.75.75 0 0 0 1.5 0v-2.5h2.5a.75.75 0 0 0 0-1.5h-2.5v-2.5Z",
        evenodd: true,
      },
    ],
  },
  reports: {
    vb: "0 0 20 20",
    paths: [
      {
        d: "M3 3.5A1.5 1.5 0 0 1 4.5 2h6.879a1.5 1.5 0 0 1 1.06.44l4.122 4.12A1.5 1.5 0 0 1 17 7.622V16.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 16.5v-13ZM13.25 9a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-1.5 0v-4.5a.75.75 0 0 1 .75-.75Zm-6.5 4a.75.75 0 0 1 .75.75v.5a.75.75 0 0 1-1.5 0v-.5a.75.75 0 0 1 .75-.75Zm4-1.25a.75.75 0 0 0-1.5 0v2.5a.75.75 0 0 0 1.5 0v-2.5Z",
        evenodd: true,
      },
    ],
  },
  alerts: {
    vb: "0 0 20 20",
    paths: [
      {
        d: "M10 2a6 6 0 0 0-6 6c0 1.887-.454 3.665-1.257 5.234a.75.75 0 0 0 .515 1.076 32.91 32.91 0 0 0 3.256.508 3.5 3.5 0 0 0 6.972 0 32.903 32.903 0 0 0 3.256-.508.75.75 0 0 0 .515-1.076A11.448 11.448 0 0 1 16 8a6 6 0 0 0-6-6ZM8.05 14.943a33.54 33.54 0 0 0 3.9 0 2 2 0 0 1-3.9 0Z",
        evenodd: true,
      },
    ],
  },
  widgets: {
    vb: "0 0 20 20",
    paths: [
      {
        d: "M2 4.25A2.25 2.25 0 0 1 4.25 2h2.5A2.25 2.25 0 0 1 9 4.25v2.5A2.25 2.25 0 0 1 6.75 9h-2.5A2.25 2.25 0 0 1 2 6.75v-2.5ZM2 13.25A2.25 2.25 0 0 1 4.25 11h2.5A2.25 2.25 0 0 1 9 13.25v2.5A2.25 2.25 0 0 1 6.75 18h-2.5A2.25 2.25 0 0 1 2 15.75v-2.5ZM11 4.25A2.25 2.25 0 0 1 13.25 2h2.5A2.25 2.25 0 0 1 18 4.25v2.5A2.25 2.25 0 0 1 15.75 9h-2.5A2.25 2.25 0 0 1 11 6.75v-2.5ZM15.25 11.75a.75.75 0 0 0-1.5 0v2h-2a.75.75 0 0 0 0 1.5h2v2a.75.75 0 0 0 1.5 0v-2h2a.75.75 0 0 0 0-1.5h-2v-2Z",
      },
    ],
  },
  integrations: {
    vb: "0 0 24 24",
    paths: [
      {
        d: "M12 5.25c1.213 0 2.415.046 3.605.135a3.256 3.256 0 0 1 3.01 3.01c.044.583.077 1.17.1 1.759L17.03 8.47a.75.75 0 1 0-1.06 1.06l3 3a.75.75 0 0 0 1.06 0l3-3a.75.75 0 0 0-1.06-1.06l-1.752 1.751c-.023-.65-.06-1.296-.108-1.939a4.756 4.756 0 0 0-4.392-4.392 49.422 49.422 0 0 0-7.436 0A4.756 4.756 0 0 0 3.89 8.282c-.017.224-.033.447-.046.672a.75.75 0 1 0 1.497.092c.013-.217.028-.434.044-.651a3.256 3.256 0 0 1 3.01-3.01c1.19-.09 2.392-.135 3.605-.135Zm-6.97 6.22a.75.75 0 0 0-1.06 0l-3 3a.75.75 0 1 0 1.06 1.06l1.752-1.751c.023.65.06 1.296.108 1.939a4.756 4.756 0 0 0 4.392 4.392 49.413 49.413 0 0 0 7.436 0 4.756 4.756 0 0 0 4.392-4.392c.017-.223.032-.447.046-.672a.75.75 0 0 0-1.497-.092c-.013.217-.028.434-.044.651a3.256 3.256 0 0 1-3.01 3.01 47.953 47.953 0 0 1-7.21 0 3.256 3.256 0 0 1-3.01-3.01 47.759 47.759 0 0 1-.1-1.759L6.97 15.53a.75.75 0 0 0 1.06-1.06l-3-3Z",
        evenodd: true,
      },
    ],
  },
  api: {
    vb: "0 0 24 24",
    paths: [
      {
        d: "M14.447 3.026a.75.75 0 0 1 .527.921l-4.5 16.5a.75.75 0 0 1-1.448-.394l4.5-16.5a.75.75 0 0 1 .921-.527ZM16.72 6.22a.75.75 0 0 1 1.06 0l5.25 5.25a.75.75 0 0 1 0 1.06l-5.25 5.25a.75.75 0 1 1-1.06-1.06L21.44 12l-4.72-4.72a.75.75 0 0 1 0-1.06Zm-9.44 0a.75.75 0 0 1 0 1.06L2.56 12l4.72 4.72a.75.75 0 0 1-1.06 1.06L.97 12.53a.75.75 0 0 1 0-1.06l5.25-5.25a.75.75 0 0 1 1.06 0Z",
        evenodd: true,
      },
    ],
  },
  exclusions: {
    vb: "0 0 20 20",
    paths: [
      {
        d: "M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM8.28 7.22a.75.75 0 0 0-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 1 0 1.06 1.06L10 11.06l1.72 1.72a.75.75 0 1 0 1.06-1.06L11.06 10l1.72-1.72a.75.75 0 0 0-1.06-1.06L10 8.94 8.28 7.22Z",
        evenodd: true,
      },
    ],
  },
  security: {
    vb: "0 0 24 24",
    paths: [
      {
        d: "M12.516 2.17a.75.75 0 0 0-1.032 0 11.209 11.209 0 0 1-7.877 3.08.75.75 0 0 0-.722.515A12.74 12.74 0 0 0 2.25 9.75c0 5.942 4.064 10.933 9.563 12.348a.749.749 0 0 0 .374 0c5.499-1.415 9.563-6.406 9.563-12.348 0-1.39-.223-2.73-.635-3.985a.75.75 0 0 0-.722-.516l-.143.001c-2.996 0-5.717-1.17-7.734-3.08Zm3.094 8.016a.75.75 0 1 0-1.22-.872l-3.236 4.53L9.53 12.22a.75.75 0 0 0-1.06 1.06l2.25 2.25a.75.75 0 0 0 1.14-.094l3.75-5.25Z",
        evenodd: true,
      },
    ],
  },
};

export const readSettingsSection = (url: URL) =>
  sections.find(([key]) => key === url.searchParams.get("settings"))?.[0] ??
  null;

const zones = [
  ...new Set([
    "UTC",
    "America/New_York",
    "America/Los_Angeles",
    "Europe/London",
    "Europe/Berlin",
    ...Intl.supportedValuesOf("timeZone"),
  ]),
];

const currencies = [
  ...new Set([
    DEFAULT_CURRENCY,
    "USD",
    "EUR",
    "GBP",
    "CAD",
    "AUD",
    "JPY",
    "SGD",
    "CHF",
  ]),
];

const PAYMENT_PROVIDERS: readonly {
  id: PaymentProviderId;
  label: string;
  keyLabel: string;
  placeholder: string;
  webhookOnly?: boolean;
  webhookPlaceholder: string;
}[] = [
  { id: "stripe", label: "Stripe", keyLabel: "Restricted API key", placeholder: "rk_live_...", webhookPlaceholder: "whsec_..." },
  { id: "lemonsqueezy", label: "LemonSqueezy", keyLabel: "API key", placeholder: "ls_...", webhookPlaceholder: "Signing secret" },
  { id: "polar", label: "Polar", keyLabel: "Organization token", placeholder: "polar_oat_...", webhookPlaceholder: "Webhook secret" },
  { id: "paddle", label: "Paddle", keyLabel: "API key", placeholder: "pdl_...", webhookPlaceholder: "pdl_ntfset_..." },
  { id: "square", label: "Square", keyLabel: "Access token", placeholder: "sq0atp-...", webhookPlaceholder: "Signature key" },
  { id: "shopify", label: "Shopify", keyLabel: "Admin token", placeholder: "shpat_...", webhookPlaceholder: "Webhook secret" },
  { id: "woocommerce", label: "WooCommerce", keyLabel: "Webhook secret", placeholder: "wc_secret_...", webhookOnly: true, webhookPlaceholder: "wc_secret_..." },
  { id: "generic", label: "Generic webhook", keyLabel: "Signing secret", placeholder: "whsec_...", webhookOnly: true, webhookPlaceholder: "whsec_..." },
];

type SourceProviderField = {
  key: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  required?: boolean;
};

const SOURCE_PROVIDERS: readonly {
  id: ExternalSourceProviderId;
  label: string;
  summaryLabel: string;
  summaryKey: string;
  fields: readonly SourceProviderField[];
}[] = [
  {
    id: "gsc",
    label: "Google Search Console",
    summaryLabel: "Property URL / sc-domain",
    summaryKey: "siteUrl",
    fields: [
      { key: "siteUrl", label: "Property URL / sc-domain", placeholder: "sc-domain:example.com", required: true },
      { key: "accessToken", label: "OAuth access token", placeholder: "ya29....", secret: true, required: true },
    ],
  },
  {
    id: "meta_ads",
    label: "Meta Ads",
    summaryLabel: "Ad account ID",
    summaryKey: "adAccountId",
    fields: [
      { key: "adAccountId", label: "Ad account ID", placeholder: "act_123456789", required: true },
      { key: "accessToken", label: "Access token", placeholder: "EAAG...", secret: true, required: true },
    ],
  },
  {
    id: "github",
    label: "GitHub deployments",
    summaryLabel: "Repository (owner/repo)",
    summaryKey: "repo",
    fields: [
      { key: "repo", label: "Repository (owner/repo)", placeholder: "acme/web-app", required: true },
      { key: "token", label: "GitHub token", placeholder: "ghp_...", secret: true, required: true },
    ],
  },
  {
    id: "x",
    label: "X mentions",
    summaryLabel: "Search query / handle",
    summaryKey: "query",
    fields: [
      { key: "bearerToken", label: "Bearer token", placeholder: "AAAA...", secret: true, required: true },
      { key: "query", label: "Search query / handle", placeholder: "@acme" },
    ],
  },
  {
    id: "reddit",
    label: "Reddit mentions",
    summaryLabel: "Brand keyword",
    summaryKey: "query",
    fields: [
      { key: "accessToken", label: "Access token", placeholder: "Reddit bearer token", secret: true, required: true },
      { key: "query", label: "Brand keyword", placeholder: "acme analytics" },
    ],
  },
];

function Field({
  title,
  children,
  detail,
  wide,
}: {
  title: string;
  children: ReactNode;
  detail?: string;
  wide?: boolean;
}) {
  return (
    <div className={s.field}>
      <div className={s.fieldText}>
        <strong>{title}</strong>
        {detail && <p>{detail}</p>}
      </div>
      <div className={wide ? `${s.value} ${s.valueWide}` : s.value}>{children}</div>
    </div>
  );
}

export function SiteSettings({
  section,
  websites,
  website,
  theme,
  primaryGoal,
  goals,
  alerts,
  navigate,
  back,
  onWebsiteUpdated,
  onWebsiteDeleted,
  onThemeChange,
  onPrimaryGoalChange,
  open,
}: {
  section: SettingsSection;
  websites: WebsiteWithRole[];
  website: WebsiteRecord;
  theme: ThemeMode;
  primaryGoal: string;
  goals: string[];
  alerts: ReactNode;
  navigate: (section: SettingsSection) => void;
  back: () => void;
  onWebsiteUpdated: (website: WebsiteRecord) => void;
  onWebsiteDeleted: (websiteId: string) => void;
  onThemeChange: (theme: ThemeMode) => void;
  onPrimaryGoalChange: (metric: Metric, goalName: string) => void;
  open: (panel: "notes" | "export") => void;
}) {
  const client = useDashboardClient();
  const [primary, setPrimary] = useState<Metric>(
    (website.kpi as Metric) ?? "visitors",
  );
  const [goal, setGoal] = useState(primaryGoal);
  const [siteName, setSiteName] = useState(website.name ?? "");
  const [hostsText, setHostsText] = useState(() =>
    parseAllowedHostsText(website.allowedHostnamesJson),
  );
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retryLoad, setRetryLoad] = useState<(() => void) | null>(null);
  const [saving, setSaving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    setPrimary((website.kpi as Metric) ?? "visitors");
    setGoal(primaryGoal);
    setSiteName(website.name ?? "");
    setHostsText(parseAllowedHostsText(website.allowedHostnamesJson));
  }, [website, primaryGoal]);

  const persistWebsite = useCallback(
    async (
      patch: Parameters<typeof client.updateWebsite>[1] & {
        publicPassword?: string | null;
      },
      message?: string,
    ): Promise<boolean> => {
      setError("");
      setNotice("");
      setSaving(true);
      try {
        const updated = await client.updateWebsite(
          website.websiteId,
          patch as Parameters<typeof client.updateWebsite>[1],
        );
        onWebsiteUpdated(updated);
        if (message) setNotice(message);
        return true;
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Couldn’t update site settings.",
        );
        return false;
      } finally {
        setSaving(false);
      }
    },
    [client, website.websiteId, onWebsiteUpdated],
  );

  const [botSettings, setBotSettings] = useState<BotTrafficSettingsView | null>(
    null,
  );
  const loadBotSettings = useCallback(async () => {
    setError("");
    setRetryLoad(null);
    try {
      const res = await client.getBotTrafficSettings(website.websiteId);
      setBotSettings(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load bot traffic settings.",
      );
      setRetryLoad(() => () => {
        void loadBotSettings();
      });
    }
  }, [client, website.websiteId]);

  useEffect(() => {
    if (section === "dashboard") {
      void loadBotSettings();
    }
  }, [section, loadBotSettings]);

  const [integrations, setIntegrations] = useState<
    IntegrationConnectionStatus[]
  >([]);
  const [providerInputs, setProviderInputs] = useState<Record<string, string>>(
    {},
  );
  const loadIntegrations = useCallback(async () => {
    setError("");
    setRetryLoad(null);
    try {
      const list = await client.listIntegrations(website.websiteId);
      setIntegrations(list);
    } catch (err) {
      setIntegrations([]);
      setError(
        err instanceof Error ? err.message : "Could not load integrations.",
      );
      setRetryLoad(() => () => {
        void loadIntegrations();
      });
    }
  }, [client, website.websiteId]);

  useEffect(() => {
    if (section === "revenue" || section === "integrations") {
      void loadIntegrations();
    }
  }, [section, loadIntegrations]);

  const [members, setMembers] = useState<WebsiteMemberRecord[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"member" | "viewer">("member");
  const loadTeam = useCallback(async () => {
    setError("");
    setRetryLoad(null);
    try {
      const list = await client.listTeamMembers(website.websiteId);
      setMembers(list);
    } catch (err) {
      setMembers([]);
      setError(
        err instanceof Error ? err.message : "Could not load team members.",
      );
      setRetryLoad(() => () => {
        void loadTeam();
      });
    }
  }, [client, website.websiteId]);

  useEffect(() => {
    if (section === "team") {
      void loadTeam();
    }
  }, [section, loadTeam]);

  const [imports, setImports] = useState<ImportRunRecord[]>([]);
  const [importSource, setImportSource] = useState<ImportSource>("json");
  const [importPayload, setImportPayload] = useState("");
  const loadImports = useCallback(async () => {
    setError("");
    setRetryLoad(null);
    try {
      const list = await client.listImports(website.websiteId);
      setImports(list);
    } catch (err) {
      setImports([]);
      setError(
        err instanceof Error ? err.message : "Could not load import history.",
      );
      setRetryLoad(() => () => {
        void loadImports();
      });
    }
  }, [client, website.websiteId]);

  useEffect(() => {
    if (section === "import") {
      void loadImports();
    }
  }, [section, loadImports]);

  const [shareSlug, setShareSlug] = useState(website.publicShareSlug ?? "");
  const [sharePassword, setSharePassword] = useState("");
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const [deleteConfirmDomain, setDeleteConfirmDomain] = useState("");

  useEffect(() => {
    setShareSlug(website.publicShareSlug ?? "");
  }, [website.publicShareSlug]);

  const integrationByProvider = new Map(
    integrations.map((item) => [item.provider, item]),
  );

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://your-host.example";
  const snippet = `<script defer data-website-id="${website.websiteId}" data-domain="${website.domain}" src="${origin}/js/script.js"></script>`;
  const shareUrl = website.publicShareSlug
    ? `${origin}/share/${encodeURIComponent(website.publicShareSlug)}`
    : null;

  const parseIntPrefs = (): IntegrationPreferences => {
    try {
      return JSON.parse(
        website.integrationPreferencesJson || "{}",
      ) as IntegrationPreferences;
    } catch {
      return {};
    }
  };

  async function handleConnectProvider(
    provider: IntegrationProviderId,
    payload: Record<string, string>,
  ): Promise<boolean> {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await client.connectIntegration(website.websiteId, provider, payload);
      await loadIntegrations();
      setNotice(`Connected ${provider}.`);
      return true;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Failed to connect ${provider}.`,
      );
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSyncProvider(provider: IntegrationProviderId) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await client.syncIntegration(website.websiteId, provider);
      await loadIntegrations();
      setNotice(`Synced ${res.syncedCount} items (${res.status}).`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Sync failed for ${provider}.`,
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleDisconnectProvider(provider: IntegrationProviderId) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await client.disconnectIntegration(website.websiteId, provider);
      await loadIntegrations();
      setNotice(`Disconnected ${provider}.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Failed to disconnect ${provider}.`,
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={s.page} aria-labelledby="site-settings-title">
      <button type="button" className={s.back} onClick={back}>
        <svg
          aria-hidden="true"
          width={16}
          height={16}
          viewBox="0 0 16 16"
          fill="currentColor"
        >
          <path
            fillRule="evenodd"
            d="M14 8a.75.75 0 0 1-.75.75H4.56l1.22 1.22a.75.75 0 1 1-1.06 1.06l-2.5-2.5a.75.75 0 0 1 0-1.06l2.5-2.5a.75.75 0 0 1 1.06 1.06L4.56 7.25h8.69A.75.75 0 0 1 14 8Z"
            clipRule="evenodd"
          />
        </svg>
        Back
      </button>
      <h1 id="site-settings-title" tabIndex={-1} ref={heading}>
        Settings for <span>{website.domain}</span>
      </h1>
      <div className={s.layout}>
        <nav aria-label="Website settings sections" className={s.nav}>
          {sections.map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-current={section === key ? "page" : undefined}
              onClick={() => {
                setError("");
                setNotice("");
                setRetryLoad(null);
                navigate(key);
              }}
            >
              <svg
                width={20}
                height={20}
                viewBox={sectionIcons[key].vb}
                fill="currentColor"
                aria-hidden="true"
              >
                {sectionIcons[key].paths.map((item, idx) => (
                  <path
                    key={idx}
                    d={item.d}
                    fillRule={item.evenodd ? "evenodd" : undefined}
                    clipRule={item.evenodd ? "evenodd" : undefined}
                  />
                ))}
              </svg>
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <label className={s.mobileNav}>
          Section
          <select
            aria-label="Section"
            value={section}
            onChange={(event) => {
              setError("");
              setNotice("");
              setRetryLoad(null);
              navigate(event.target.value as SettingsSection);
            }}
          >
            {sections.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <section
          className={`${s.content} ${tok.tokensRoot}`}
          aria-labelledby="active-settings-section"
        >
          <h2 id="active-settings-section">
            {sections.find(([key]) => key === section)?.[1]}
          </h2>
          {notice && (
            <p className={tok.noteBanner} role="status">
              {notice}
            </p>
          )}
          {error && (
            <div role="alert" className={s.error}>
              <span>{error}</span>
              {retryLoad ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className={s.action}
                    onClick={retryLoad}
                  >
                    Retry
                  </button>
                </>
              ) : null}
            </div>
          )}

          {section === "general" && (
            <>
              <Field title="Domain">{website.domain}</Field>
              <Field title="Display name" wide>
                <input
                  aria-label="Display name"
                  className={`${tok.input} ${s.fieldInput}`}
                  value={siteName}
                  placeholder={website.domain}
                  onChange={(e) => setSiteName(e.target.value)}
                />
              </Field>
              <Field
                title="Allowed hostnames"
                detail="Comma-separated hostnames accepted alongside the primary domain."
                wide
              >
                <input
                  aria-label="Allowed hostnames"
                  className={`${tok.input} ${s.fieldInput}`}
                  value={hostsText}
                  placeholder={`www.${website.domain}`}
                  onChange={(e) => setHostsText(e.target.value)}
                />
              </Field>
              <Field title="Website timezone">
                <select
                  aria-label="Website timezone"
                  value={website.timezone}
                  disabled={saving}
                  onChange={(event) =>
                    void persistWebsite(
                      { timezone: event.target.value },
                      "Timezone saved.",
                    )
                  }
                >
                  {zones.map((zone) => (
                    <option key={zone}>{zone}</option>
                  ))}
                </select>
              </Field>
              <Field title="#1 KPI">
                <select
                  aria-label="#1 KPI"
                  value={primary}
                  onChange={(event) =>
                    setPrimary(event.target.value as Metric)
                  }
                >
                  {Object.entries(metrics)
                    .filter(([key]) => key !== "online")
                    .map(([key, name]) => (
                      <option key={key} value={key}>
                        {key === "goal" ? "Goal" : name}
                      </option>
                    ))}
                </select>
              </Field>
              {primary === "goal" && (
                <Field title="KPI goal">
                  <select
                    aria-label="KPI goal"
                    value={goal}
                    onChange={(event) => setGoal(event.target.value)}
                  >
                    <option value="">Choose a goal</option>
                    {[...new Set(["@payment", primaryGoal, ...goals])]
                      .filter((name): name is string => !!name)
                      .map((name) => (
                        <option value={name} key={name}>
                          {goalTitle(name)}
                        </option>
                      ))}
                  </select>
                </Field>
              )}
              <div className={s.actionRow}>
                <button
                  type="button"
                  className={s.primaryAction}
                  disabled={saving}
                  onClick={async () => {
                    const list = hostsText
                      .split(",")
                      .map((h) => h.trim())
                      .filter(Boolean);
                    const effectivePrimary: Metric =
                      primary === "online" ? "visitors" : primary;
                    const currentKpi: Metric =
                      (website.kpi as Metric | null) ?? "visitors";
                    const kpiChanged =
                      effectivePrimary !== currentKpi ||
                      (effectivePrimary === "goal" && goal !== primaryGoal);
                    const saved = await persistWebsite(
                      {
                        name: siteName.trim() || null,
                        allowedHostnamesJson: JSON.stringify(list),
                        kpi: effectivePrimary,
                      },
                      "General settings saved.",
                    );
                    if (saved && kpiChanged) {
                      onPrimaryGoalChange(effectivePrimary, goal);
                    }
                  }}
                >
                  Save changes
                </button>
              </div>
            </>
          )}

          {section === "dashboard" && (
            <>
              <Field
                title="Bot traffic card"
                detail="Show AI & search crawler activity on the dashboard."
              >
                <button
                  className={s.switch}
                  type="button"
                  role="switch"
                  aria-label="Bot traffic card"
                  aria-checked={
                    botSettings?.showBotTraffic ?? website.showBotTraffic
                  }
                  disabled={saving}
                  onClick={() => {
                    const next = !(
                      botSettings?.showBotTraffic ?? website.showBotTraffic
                    );
                    void client
                      .saveBotTrafficSettings(website.websiteId, {
                        showBotTraffic: next,
                      })
                      .then((res) => {
                        setBotSettings(res);
                        onWebsiteUpdated({
                          ...website,
                          showBotTraffic: res.showBotTraffic,
                        });
                      })
                      .catch((err) =>
                        setError(
                          err instanceof Error
                            ? err.message
                            : "Could not save bot setting.",
                        ),
                      );
                  }}
                >
                  <span />
                </button>
              </Field>
              <Field title="Appearance">
                <select
                  aria-label="Appearance"
                  value={theme}
                  disabled={saving}
                  onChange={(event) =>
                    onThemeChange(event.target.value as ThemeMode)
                  }
                >
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                  <option value="system">System</option>
                </select>
              </Field>
              <Field title="Chart colours">
                <select
                  aria-label="Chart colours"
                  value={website.kpiColorScheme}
                  disabled={saving}
                  onChange={(event) =>
                    void persistWebsite(
                      { kpiColorScheme: event.target.value as KpiColorScheme },
                      "Chart palette saved.",
                    )
                  }
                >
                  {(Object.keys(CHART_PALETTES) as KpiColorScheme[]).map(
                    (name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ),
                  )}
                </select>
              </Field>
              <Field title="Revenue metric">
                <select
                  aria-label="Revenue metric"
                  value={website.revenueMetric}
                  disabled={saving}
                  onChange={(event) =>
                    void persistWebsite(
                      { revenueMetric: event.target.value as RevenueMetric },
                      "Revenue metric updated.",
                    )
                  }
                >
                  <option value="net">Net (after refunds)</option>
                  <option value="gross">Gross</option>
                </select>
              </Field>
              <Field
                title="Include renewal revenue"
                detail="Count recurring subscription renewals in attributed revenue totals."
              >
                <button
                  className={s.switch}
                  type="button"
                  role="switch"
                  aria-label="Include renewal revenue"
                  aria-checked={website.includeRenewalRevenue}
                  disabled={saving}
                  onClick={() =>
                    void persistWebsite({
                      includeRenewalRevenue: !website.includeRenewalRevenue,
                    })
                  }
                >
                  <span />
                </button>
              </Field>
              <Field
                title="Cookieless mode"
                detail="Disable persistent visitor storage while counting pageviews and goals."
              >
                <button
                  className={s.switch}
                  type="button"
                  role="switch"
                  aria-label="Cookieless mode"
                  aria-checked={website.isCookieless}
                  disabled={saving}
                  onClick={() =>
                    void persistWebsite({ isCookieless: !website.isCookieless })
                  }
                >
                  <span />
                </button>
              </Field>
            </>
          )}

          {section === "revenue" && (
            <>
              <Field
                title="Reporting currency"
                detail="All revenue tiles, charts, and breakdowns convert dynamically using FX rates."
              >
                <select
                  aria-label="Reporting currency"
                  value={website.currency}
                  disabled={saving}
                  onChange={(e) =>
                    void persistWebsite(
                      { currency: e.target.value },
                      `Currency switched to ${e.target.value}.`,
                    )
                  }
                >
                  {currencies.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </Field>
              <div className={tok.list} style={{ marginTop: 14 }}>
                {PAYMENT_PROVIDERS.map((prov) => {
                  const status = integrationByProvider.get(prov.id);
                  const apiKeyVal = providerInputs[`${prov.id}:apiKey`] ?? "";
                  const webhookSecretVal = providerInputs[`${prov.id}:webhookSecret`] ?? "";
                  const canConnect = prov.webhookOnly
                    ? Boolean(webhookSecretVal.trim())
                    : Boolean(apiKeyVal.trim() || webhookSecretVal.trim());
                  return (
                    <article key={prov.id} className={tok.row}>
                      <div className={tok.rowMain}>
                        <div className={tok.rowTop}>
                          <span className={tok.rowName}>{prov.label}</span>
                          <span
                            className={`${tok.pill} ${status?.connected ? tok.pillAccent : ""}`}
                          >
                            {status?.connected ? "Connected" : "Not connected"}
                          </span>
                        </div>
                        <div className={tok.meta}>
                          <span>
                            Webhook:{" "}
                            <code>
                              {origin}/api/webhooks/payments/{prov.id}?websiteId={website.websiteId}
                            </code>
                          </span>
                          {status?.lastSyncStatus && (
                            <span>Last sync: {status.lastSyncStatus}</span>
                          )}
                        </div>
                      </div>
                      <div className={tok.rowActions}>
                        {status?.connected ? (
                          <>
                            <button
                              type="button"
                              className={tok.secondaryBtn}
                              disabled={saving}
                              onClick={() => void handleSyncProvider(prov.id)}
                            >
                              Resync
                            </button>
                            <button
                              type="button"
                              className={tok.dangerBtn}
                              disabled={saving}
                              onClick={() =>
                                void handleDisconnectProvider(prov.id)
                              }
                            >
                              Disconnect
                            </button>
                          </>
                        ) : (
                          <>
                            {!prov.webhookOnly && (
                              <input
                                className={tok.input}
                                style={{ width: 150 }}
                                type="password"
                                aria-label={`${prov.label} ${prov.keyLabel}`}
                                placeholder={prov.placeholder}
                                value={apiKeyVal}
                                onChange={(e) =>
                                  setProviderInputs((prev) => ({
                                    ...prev,
                                    [`${prov.id}:apiKey`]: e.target.value,
                                  }))
                                }
                              />
                            )}
                            <input
                              className={tok.input}
                              style={{ width: 150 }}
                              type="password"
                              aria-label={`${prov.label} webhook secret`}
                              placeholder={prov.webhookPlaceholder}
                              value={webhookSecretVal}
                              onChange={(e) =>
                                setProviderInputs((prev) => ({
                                  ...prev,
                                  [`${prov.id}:webhookSecret`]: e.target.value,
                                }))
                              }
                            />
                            <button
                              type="button"
                              className={tok.primaryBtn}
                              disabled={saving || !canConnect}
                              onClick={() => {
                                const payload: Record<string, string> = {};
                                if (!prov.webhookOnly && apiKeyVal.trim()) {
                                  payload.apiKey = apiKeyVal.trim();
                                }
                                if (webhookSecretVal.trim()) {
                                  payload.webhookSecret = webhookSecretVal.trim();
                                }
                                void handleConnectProvider(prov.id, payload);
                              }}
                            >
                              Connect
                            </button>
                          </>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
              <div className={s.actionRow}>
                <button
                  type="button"
                  className={s.action}
                  onClick={() => open("export")}
                >
                  View reconciliation CSV
                </button>
              </div>
            </>
          )}

          {section === "team" && (
            <>
              <p className={s.lead}>
                Invite team members to collaborate on {website.domain}.
              </p>
              <form
                className={tok.formCard}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!inviteEmail.trim() || saving) return;
                  setSaving(true);
                  setError("");
                  void client
                    .inviteTeamMember(website.websiteId, {
                      email: inviteEmail.trim(),
                      role: inviteRole,
                    })
                    .then(() => {
                      setInviteEmail("");
                      setNotice("Invitation sent.");
                      return loadTeam();
                    })
                    .catch((err) =>
                      setError(
                        err instanceof Error
                          ? err.message
                          : "Could not invite team member.",
                      ),
                    )
                    .finally(() => setSaving(false));
                }}
              >
                <div className={tok.rowActions}>
                  <input
                    type="email"
                    required
                    className={`${tok.input} ${tok.teamEmailInput}`}
                    aria-label="Teammate email"
                    placeholder="teammate@example.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                  />
                  <select
                    aria-label="Teammate role"
                    value={inviteRole}
                    onChange={(e) =>
                      setInviteRole(e.target.value as "member" | "viewer")
                    }
                    className={tok.input}
                    style={{ width: 130, flex: "0 0 auto" }}
                  >
                    <option value="member">Member</option>
                    <option value="viewer">Viewer</option>
                  </select>
                  <button
                    type="submit"
                    className={tok.primaryBtn}
                    disabled={saving || !inviteEmail.trim()}
                  >
                    Invite
                  </button>
                </div>
              </form>
              <div className={tok.list}>
                {members.length === 0 ? (
                  <div className={tok.empty}>
                    <strong>Owner access only</strong>
                    <p>Invite a teammate above to share dashboard access.</p>
                  </div>
                ) : (
                  members.map((member) => (
                    <article key={member.id} className={tok.row}>
                      <div className={tok.rowMain}>
                        <div className={tok.rowTop}>
                          <span className={tok.rowName}>
                            {member.memberName || member.email}
                          </span>
                          <span className={tok.pill}>{member.role}</span>
                          <span
                            className={`${tok.pill} ${member.status === "active" ? tok.pillAccent : ""}`}
                          >
                            {member.status}
                          </span>
                        </div>
                        <div className={tok.meta}>
                          <span>{member.email}</span>
                        </div>
                      </div>
                      {member.role !== "owner" && (
                        <div className={tok.rowActions}>
                          <button
                            type="button"
                            className={tok.dangerBtn}
                            disabled={saving}
                            onClick={() => {
                              setSaving(true);
                              void client
                                .removeTeamMember(
                                  website.websiteId,
                                  member.userId || member.email,
                                )
                                .then(() => loadTeam())
                                .catch((err) =>
                                  setError(
                                    err instanceof Error
                                      ? err.message
                                      : "Could not remove member.",
                                  ),
                                )
                                .finally(() => setSaving(false));
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </article>
                  ))
                )}
              </div>
            </>
          )}

          {section === "import" && (
            <>
              <p className={s.lead}>
                Import historical visits, goals, and payments into {website.domain}.
              </p>
              <form
                className={tok.formCard}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (saving) return;
                  setSaving(true);
                  setError("");
                  const trimmedPayload = importPayload.trim();
                  void client
                    .startImport(website.websiteId, {
                      source: importSource,
                      ...(importSource === "json"
                        ? { payloadJson: trimmedPayload || undefined }
                        : importSource === "plausible_zip"
                          ? { zipBase64: trimmedPayload || undefined }
                          : { csvText: trimmedPayload || undefined }),
                    })
                    .then(() => {
                      setNotice("Import started.");
                      setImportPayload("");
                      return loadImports();
                    })
                    .catch((err) =>
                      setError(
                        err instanceof Error
                          ? err.message
                          : "Import failed to start.",
                      ),
                    )
                    .finally(() => setSaving(false));
                }}
              >
                <label className={tok.fieldLabel}>
                  Import source
                  <div className={s.value}>
                    <select
                      aria-label="Import source"
                      value={importSource}
                      onChange={(e) =>
                        setImportSource(e.target.value as ImportSource)
                      }
                    >
                      <option value="json">JSON Archive / Rows</option>
                      <option value="plausible_zip">Plausible ZIP</option>
                      <option value="csv">CSV</option>
                    </select>
                  </div>
                </label>
                <label className={tok.fieldLabel}>
                  Payload (JSON, Base64 ZIP, or CSV)
                  <textarea
                    rows={3}
                    className={tok.input}
                    placeholder="Payload (JSON, Base64 ZIP, or CSV)"
                    value={importPayload}
                    onChange={(e) => setImportPayload(e.target.value)}
                  />
                </label>
                <div className={tok.formActions}>
                  <button
                    type="submit"
                    className={tok.primaryBtn}
                    disabled={saving}
                  >
                    {saving ? "Starting…" : "Start import"}
                  </button>
                </div>
              </form>
              <div className={tok.list}>
                {imports.length === 0 ? (
                  <div className={tok.empty}>
                    <strong>No imports yet</strong>
                    <p>Completed and running imports will appear here.</p>
                  </div>
                ) : (
                  imports.map((run) => (
                    <article key={run.id} className={tok.row}>
                      <div className={tok.rowMain}>
                        <div className={tok.rowTop}>
                          <span className={tok.rowName}>{run.source}</span>
                          <span
                            className={`${tok.pill} ${run.status === "complete" ? tok.pillAccent : ""}`}
                          >
                            {run.status}
                          </span>
                        </div>
                        <div className={tok.meta}>
                          <span>
                            Started{" "}
                            {new Date(run.startedAt).toLocaleString("en-US")}
                          </span>
                          {run.error && <span>{run.error}</span>}
                        </div>
                      </div>
                      {client.rollbackImport && (
                        <div className={tok.rowActions}>
                          <button
                            type="button"
                            className={tok.dangerBtn}
                            disabled={saving}
                            onClick={() => {
                              const rollback = client.rollbackImport;
                              if (!rollback) return;
                              setSaving(true);
                              void rollback(website.websiteId, run.id)
                                .then(() => {
                                  setNotice("Import rolled back.");
                                  return loadImports();
                                })
                                .catch((err: unknown) =>
                                  setError(
                                    err instanceof Error
                                      ? err.message
                                      : "Rollback failed.",
                                  ),
                                )
                                .finally(() => setSaving(false));
                            }}
                          >
                            Rollback
                          </button>
                        </div>
                      )}
                    </article>
                  ))
                )}
              </div>
            </>
          )}

          {section === "reports" && (
            <>
              <ReportSubscriptions
                website={website}
                onWebsiteUpdated={onWebsiteUpdated}
              />
              <Field
                title="Dashboard report"
                detail="See coverage and download a CSV for the selected reporting period."
              >
                <button
                  type="button"
                  className={s.action}
                  onClick={() => open("export")}
                >
                  Export and coverage
                </button>
              </Field>
            </>
          )}

          {section === "alerts" && alerts}

          {section === "widgets" && (
            <>
              <Field
                title="Tracking script"
                detail="Paste inside your site’s <head> to start receiving events."
              >
                <button
                  type="button"
                  className={s.action}
                  onClick={() => {
                    void navigator.clipboard.writeText(snippet);
                    setCopiedSnippet(true);
                    window.setTimeout(() => setCopiedSnippet(false), 1800);
                  }}
                >
                  {copiedSnippet ? "Copied snippet" : "Copy snippet"}
                </button>
              </Field>
              <code
                className={tok.code}
                style={{ display: "block", marginBottom: 16, whiteSpace: "pre-wrap" }}
              >
                {snippet}
              </code>
              <Field
                title="Public dashboard"
                detail="Publish a read-only dashboard at a custom share URL."
              >
                <button
                  type="button"
                  role="switch"
                  aria-label="Public dashboard"
                  aria-checked={website.isPublicDashboardEnabled}
                  className={s.switch}
                  disabled={saving}
                  onClick={() =>
                    void persistWebsite({
                      isPublicDashboardEnabled:
                        !website.isPublicDashboardEnabled,
                    })
                  }
                >
                  <span />
                </button>
              </Field>
              <Field title="Share slug">
                <div className={tok.rowActions}>
                  <input
                    className={tok.input}
                    style={{ width: 180 }}
                    aria-label="Public share slug"
                    value={shareSlug}
                    placeholder="my-public-stats"
                    onChange={(e) => setShareSlug(e.target.value)}
                  />
                  <button
                    type="button"
                    className={tok.primaryBtn}
                    disabled={saving}
                    onClick={() =>
                      void persistWebsite(
                        { publicShareSlug: shareSlug.trim() || null },
                        "Share slug saved.",
                      )
                    }
                  >
                    Save slug
                  </button>
                </div>
              </Field>
              <Field title="Share password (optional)">
                <div className={tok.rowActions}>
                  <input
                    type="password"
                    className={tok.input}
                    style={{ width: 180 }}
                    aria-label="Public share password"
                    value={sharePassword}
                    placeholder="Optional passcode"
                    onChange={(e) => setSharePassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className={tok.secondaryBtn}
                    disabled={saving}
                    onClick={async () => {
                      const trimmed = sharePassword.trim();
                      const ok = await persistWebsite(
                        {
                          publicPassword: trimmed || null,
                        },
                        trimmed
                          ? "Share password updated."
                          : "Share password cleared.",
                      );
                      if (ok) {
                        setSharePassword("");
                      }
                    }}
                  >
                    {sharePassword.trim() ? "Set password" : "Clear"}
                  </button>
                </div>
              </Field>
              <Field
                title="Share access token"
                detail="Issue or rotate a bearer share token for protected embed links."
              >
                <div className={tok.rowActions}>
                  <button
                    type="button"
                    className={tok.secondaryBtn}
                    disabled={saving}
                    onClick={() => {
                      setSaving(true);
                      void client
                        .rotatePublicShareToken(website.websiteId)
                        .then((res) => {
                          setShareToken(res.plaintext);
                          setNotice("Share token rotated.");
                        })
                        .catch((err) =>
                          setError(
                            err instanceof Error
                              ? err.message
                              : "Could not rotate share token.",
                          ),
                        )
                        .finally(() => setSaving(false));
                    }}
                  >
                    Rotate share token
                  </button>
                  {shareUrl && (
                    <a
                      className={s.action}
                      href={
                        shareToken
                          ? `${shareUrl}#token=${encodeURIComponent(shareToken)}`
                          : shareUrl
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open share link
                    </a>
                  )}
                </div>
              </Field>
              {shareToken && (
                <div className={tok.secretBanner} role="region">
                  <strong>New share token</strong>
                  <input
                    readOnly
                    className={tok.secretInput}
                    value={shareToken}
                    onFocus={(e) => e.target.select()}
                  />
                </div>
              )}
            </>
          )}

          {section === "integrations" && (
            <>
              <div className={tok.list}>
                {SOURCE_PROVIDERS.map((prov) => {
                  const status = integrationByProvider.get(prov.id);
                  const intPrefs = parseIntPrefs();
                  const existingVal =
                    prov.id === "github"
                      ? (status?.config?.repo ??
                        status?.config?.repository ??
                        intPrefs.githubRepository ??
                        "")
                      : (status?.config?.[prov.summaryKey] ?? "");
                  const fieldValues: Record<string, string> = {};
                  for (const field of prov.fields) {
                    const stateKey = `${prov.id}:${field.key}`;
                    const fallback =
                      field.key === prov.summaryKey && !field.secret
                        ? existingVal
                        : "";
                    fieldValues[field.key] = providerInputs[stateKey] ?? fallback;
                  }
                  const canSubmit = prov.fields.every(
                    (field) => !field.required || Boolean(fieldValues[field.key]?.trim()),
                  );

                  return (
                    <article key={prov.id} className={tok.row}>
                      <div className={tok.rowMain}>
                        <div className={tok.rowTop}>
                          <span className={tok.rowName}>{prov.label}</span>
                          <span
                            className={`${tok.pill} ${status?.connected ? tok.pillAccent : ""}`}
                          >
                            {status?.connected ? "Connected" : "Not connected"}
                          </span>
                        </div>
                        <div className={tok.meta}>
                          <span>
                            {prov.summaryLabel}:{" "}
                            {existingVal || "Not configured"}
                          </span>
                        </div>
                      </div>
                      <div className={tok.rowActions}>
                        {prov.fields.map((field) => (
                          <input
                            key={field.key}
                            className={tok.input}
                            style={{ width: 150 }}
                            type={field.secret ? "password" : "text"}
                            aria-label={`${prov.label} ${field.label}`}
                            placeholder={field.placeholder}
                            value={fieldValues[field.key] ?? ""}
                            onChange={(e) =>
                              setProviderInputs((prev) => ({
                                ...prev,
                                [`${prov.id}:${field.key}`]: e.target.value,
                              }))
                            }
                          />
                        ))}
                        <button
                          type="button"
                          className={tok.primaryBtn}
                          disabled={saving || !canSubmit}
                          onClick={async () => {
                            const payload: Record<string, string> = {};
                            for (const field of prov.fields) {
                              const trimmed = (fieldValues[field.key] ?? "").trim();
                              if (trimmed) payload[field.key] = trimmed;
                            }
                            const connected = await handleConnectProvider(prov.id, payload);
                            if (connected && prov.id === "github" && payload.repo) {
                              await persistWebsite({
                                integrationPreferencesJson: JSON.stringify({
                                  ...intPrefs,
                                  githubRepo: payload.repo,
                                  githubRepository: payload.repo,
                                }),
                              });
                            }
                          }}
                        >
                          {status?.connected ? "Update" : "Connect"}
                        </button>
                        {status?.connected && (
                          <>
                            <button
                              type="button"
                              className={tok.secondaryBtn}
                              disabled={saving}
                              onClick={() => void handleSyncProvider(prov.id)}
                            >
                              Sync
                            </button>
                            <button
                              type="button"
                              className={tok.dangerBtn}
                              disabled={saving}
                              onClick={() =>
                                void handleDisconnectProvider(prov.id)
                              }
                            >
                              Disconnect
                            </button>
                          </>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
              <div className={s.actionRow}>
                <button
                  type="button"
                  className={s.action}
                  onClick={() => open("notes")}
                >
                  Open activity notes & commits
                </button>
              </div>
            </>
          )}

          {section === "api" && (
            <>
              <p className={s.lead}>
                Manage scoped admin tokens, website API keys, and connected MCP applications for{" "}
                <strong>{website.domain}</strong>.
              </p>
              <AdminAccessTokens
                websiteId={website.websiteId}
                websites={websites}
              />
              <SiteApiKeys
                websiteId={website.websiteId}
                domain={website.domain}
              />
              <div className={s.apiDisclosures}>
                <NotesApiKeys websiteId={website.websiteId} />
                <ManagementApiKeys websiteId={website.websiteId} />
              </div>
            </>
          )}

          {section === "exclusions" && (
            <Exclusions
              website={website}
              onWebsiteUpdated={onWebsiteUpdated}
            />
          )}

          {section === "security" && (
            <>
              <Field
                title="Dashboard authentication"
                detail="Access requires an authenticated operator session or scoped bearer token."
              >
                Required
              </Field>
              <Field
                title="Public benchmark data"
                detail="Allow anonymized aggregate site metrics to be queried by public status endpoints."
              >
                <button
                  className={s.switch}
                  type="button"
                  role="switch"
                  aria-label="Public benchmark data"
                  aria-checked={website.isPublicDataEnabled}
                  disabled={saving}
                  onClick={() =>
                    void persistWebsite({
                      isPublicDataEnabled: !website.isPublicDataEnabled,
                    })
                  }
                >
                  <span />
                </button>
              </Field>
              <Field
                title="Delete website"
                detail={`Permanently delete ${website.domain} and all recorded events, funnels, goals, and API keys.`}
              >
                <div className={`${tok.rowActions} ${s.deleteActions}`}>
                  <input
                    className={`${tok.input} ${tok.deleteDomainInput}`}
                    aria-label="Confirm website domain to delete"
                    placeholder={website.domain}
                    value={deleteConfirmDomain}
                    onChange={(e) => setDeleteConfirmDomain(e.target.value)}
                  />
                  <button
                    type="button"
                    className={tok.dangerBtn}
                    disabled={
                      saving ||
                      deleteConfirmDomain.trim().toLowerCase() !==
                        website.domain.toLowerCase()
                    }
                    onClick={() => {
                      setSaving(true);
                      setError("");
                      void client
                        .deleteWebsite(website.websiteId)
                        .then(() => {
                          onWebsiteDeleted(website.websiteId);
                        })
                        .catch((err) => {
                          setError(
                            err instanceof Error
                              ? err.message
                              : "Could not delete website.",
                          );
                          setSaving(false);
                        });
                    }}
                  >
                    Delete website
                  </button>
                </div>
              </Field>
            </>
          )}
        </section>
      </div>
    </section>
  );
}
