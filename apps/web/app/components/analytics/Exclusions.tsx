"use client";

import { useState } from "react";
import {
  COUNTRY_CODES,
  EXCLUSION_KINDS,
  emptyExclusions,
  normalizeExclusion,
  type ExclusionKind,
  type ExclusionsConfig,
  type WebsiteRecord,
} from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import s from "./Dashboard.module.css";

const names = new Intl.DisplayNames(["en"], { type: "region" });
const countries = [...COUNTRY_CODES]
  .map((code) => ({ code, name: names.of(code) ?? code }))
  .sort((a, b) => a.name.localeCompare(b.name));

function parseExclusions(rawJson: string): ExclusionsConfig {
  try {
    const parsed = JSON.parse(rawJson || "{}") as Partial<ExclusionsConfig>;
    return {
      paths: Array.isArray(parsed.paths) ? parsed.paths : [],
      ips: Array.isArray(parsed.ips) ? parsed.ips : [],
      countries: Array.isArray(parsed.countries) ? parsed.countries : [],
      hostnames: Array.isArray(parsed.hostnames) ? parsed.hostnames : [],
    };
  } catch {
    return emptyExclusions();
  }
}

export function Exclusions({
  website,
  onWebsiteUpdated,
}: {
  website: WebsiteRecord;
  onWebsiteUpdated: (website: WebsiteRecord) => void;
}) {
  const client = useDashboardClient();
  const [values, setValues] = useState({
    paths: "",
    ips: "",
    countries: "",
    hostnames: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [excluded, setExcluded] = useState(() =>
    typeof window !== "undefined"
      ? window.localStorage.getItem("datafest_ignore") === "true"
      : false,
  );

  const rules = parseExclusions(website.exclusionsJson);

  const fields: Record<ExclusionKind, { title: string; sample: string }> = {
    paths: { title: "URL paths", sample: "/preview or /preview/*" },
    ips: { title: "IP addresses", sample: "203.0.113.10" },
    countries: { title: "Countries", sample: "Choose a country" },
    hostnames: { title: "Hostnames", sample: `app.${website.domain}` },
  };

  async function update(kind: ExclusionKind, value: string, remove: boolean) {
    setBusy(true);
    setError("");
    try {
      let nextList: string[];
      if (remove) {
        nextList = rules[kind].filter((item) => item !== value);
      } else {
        const normalized = normalizeExclusion(kind, value);
        if (!normalized) {
          throw new Error(`Invalid ${fields[kind].title.toLowerCase()} rule.`);
        }
        nextList = [...new Set([...rules[kind], normalized])];
      }
      const next: ExclusionsConfig = { ...rules, [kind]: nextList };
      const updated = await client.updateWebsite(website.websiteId, {
        exclusionsJson: JSON.stringify(next),
      });
      onWebsiteUpdated(updated);
      if (!remove) setValues((current) => ({ ...current, [kind]: "" }));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not update the exclusion. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.form}>
      <p>Rules apply immediately to incoming web activity for {website.domain}.</p>
      {error && <p role="alert">{error}</p>}
      {EXCLUSION_KINDS.map((kind) => (
        <section key={kind}>
          <h3>{fields[kind].title}</h3>
          {kind === "paths" && (
            <p>
              An exact path excludes only that page. Add /* to exclude descendants.
            </p>
          )}
          {kind === "hostnames" && (
            <p>Each hostname matches exactly. Add subdomains separately.</p>
          )}
          <form
            className={s.row}
            onSubmit={(event) => {
              event.preventDefault();
              void update(kind, values[kind], false);
            }}
          >
            {kind === "countries" ? (
              <select
                aria-label={fields[kind].title}
                className={s.exclusionSelect}
                value={values[kind]}
                onChange={(event) =>
                  setValues({ ...values, countries: event.target.value })
                }
              >
                <option value="">Choose a country</option>
                {countries
                  .filter(({ code }) => !rules.countries.includes(code))
                  .map(({ code, name }) => (
                    <option value={code} key={code}>
                      {name}
                    </option>
                  ))}
              </select>
            ) : (
              <input
                aria-label={fields[kind].title}
                placeholder={fields[kind].sample}
                value={values[kind]}
                maxLength={
                  kind === "paths" ? 1024 : kind === "hostnames" ? 253 : 45
                }
                onChange={(event) =>
                  setValues({ ...values, [kind]: event.target.value })
                }
              />
            )}
            <button type="submit" disabled={busy || !values[kind].trim()}>
              Add
            </button>
          </form>
          {rules[kind].map((value) => (
            <div className={s.row} key={value}>
              <span className={s.exclusionValue}>
                {kind === "countries" ? names.of(value) ?? value : value}
              </span>
              <button
                disabled={busy}
                type="button"
                aria-label={"Remove " + value}
                onClick={() => void update(kind, value, true)}
              >
                Remove
              </button>
            </div>
          ))}
        </section>
      ))}
      <label className={s.inline}>
        <input
          type="checkbox"
          checked={excluded}
          onChange={(event) => {
            const checked = event.target.checked;
            if (typeof window !== "undefined") {
              if (checked) {
                window.localStorage.setItem("datafest_ignore", "true");
              } else {
                window.localStorage.removeItem("datafest_ignore");
              }
            }
            setExcluded(checked);
          }}
        />
        Exclude my visits on this host
      </label>
      <p>
        For another browser or subdomain, open its console and run{" "}
        <code>localStorage.datafest_ignore=true</code>. To resume tracking, run{" "}
        <code>delete localStorage.datafest_ignore</code>.
      </p>
    </div>
  );
}
