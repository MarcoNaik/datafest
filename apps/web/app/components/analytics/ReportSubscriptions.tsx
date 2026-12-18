"use client";

import { useState } from "react";
import type { ReportConfig, WebsiteRecord } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import s from "./SiteSettings.module.css";

function parseReportConfig(rawJson: string): ReportConfig {
  try {
    const parsed = JSON.parse(rawJson || "{}") as Partial<ReportConfig>;
    return {
      weeklyEnabled: Boolean(parsed.weeklyEnabled),
      weeklyRecipients: Array.isArray(parsed.weeklyRecipients)
        ? parsed.weeklyRecipients
        : [],
      spikeEnabled: Boolean(parsed.spikeEnabled),
      spikeThreshold:
        typeof parsed.spikeThreshold === "number" ? parsed.spikeThreshold : 50,
      spikeRecipients: Array.isArray(parsed.spikeRecipients)
        ? parsed.spikeRecipients
        : [],
    };
  } catch {
    return {
      weeklyEnabled: false,
      weeklyRecipients: [],
      spikeEnabled: false,
      spikeThreshold: 50,
      spikeRecipients: [],
    };
  }
}

export function ReportSubscriptions({
  website,
  onWebsiteUpdated,
}: {
  website: WebsiteRecord;
  onWebsiteUpdated: (website: WebsiteRecord) => void;
}) {
  const client = useDashboardClient();
  const [selected, setSelected] = useState<"weekly" | "spike" | null>(null);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");

  const config = parseReportConfig(website.reportConfigJson);

  const reports = [
    {
      key: "weekly" as const,
      name: "Weekly summary",
      enabled: config.weeklyEnabled,
      description: `Mondays at 09:00 (${website.timezone}). Last week’s pageviews, payments and revenue with top sources and countries.`,
      previewSubject: `${website.domain}: Weekly analytics summary`,
      previewDetail: `Scheduled weekly digest evaluated in ${website.timezone}.`,
    },
    {
      key: "spike" as const,
      name: "Traffic spike",
      enabled: config.spikeEnabled,
      description: `Notifies when daily pageviews exceed ${config.spikeThreshold} and reach 3x the trailing 7-day average (${website.timezone}).`,
      previewSubject: `${website.domain}: Traffic spike alert`,
      previewDetail: `Evaluated hourly in ${website.timezone} when pageviews cross ${config.spikeThreshold}.`,
    },
  ];

  async function toggleReport(key: "weekly" | "spike", enabled: boolean) {
    setPending(key);
    setError("");
    try {
      const next: ReportConfig =
        key === "weekly"
          ? { ...config, weeklyEnabled: enabled }
          : { ...config, spikeEnabled: enabled };
      const updated = await client.updateWebsite(website.websiteId, {
        reportConfigJson: JSON.stringify(next),
      });
      onWebsiteUpdated(updated);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Couldn’t update the report subscription. Try again.",
      );
    } finally {
      setPending("");
    }
  }

  return (
    <>
      <p>Configure scheduled summaries and spike digests for {website.domain}.</p>
      {reports.map(
        ({ key, name, enabled, description, previewSubject, previewDetail }) => (
          <section key={key} className={s.report} aria-label={name}>
            <div className={s.field}>
              <div>
                <strong>{name}</strong>
                <p id={key + "-report-description"}>{description}</p>
              </div>
              <div className={s.reportSwitch}>
                <span aria-hidden="true">{enabled ? "On" : "Off"}</span>
                <button
                  type="button"
                  role="switch"
                  aria-label={name}
                  aria-describedby={key + "-report-description"}
                  aria-checked={enabled}
                  className={s.switch}
                  disabled={!!pending}
                  onClick={() => void toggleReport(key, !enabled)}
                >
                  <span />
                </button>
              </div>
            </div>
            <button
              type="button"
              className={s.action}
              aria-expanded={selected === key}
              aria-controls={selected === key ? key + "-preview" : undefined}
              onClick={() => setSelected(selected === key ? null : key)}
            >
              {selected === key
                ? "Close preview"
                : key === "weekly"
                  ? "Preview weekly summary"
                  : "Preview traffic spike"}
            </button>
            {selected === key && (
              <div
                id={key + "-preview"}
                className={s.reportPreview}
                role="region"
                aria-label={name + " preview"}
              >
                <strong>{previewSubject}</strong>
                <p role="status">{previewDetail}</p>
              </div>
            )}
          </section>
        ),
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
