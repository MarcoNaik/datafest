"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { resolvePeriodWindow, type PublicDashboardResult } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import type { DashboardHttpError } from "@/lib/fetchDashboardClient";
import { AnalyticsClient } from "./analytics/AnalyticsClient";
import { DataFestLogoMark, Icon } from "./Icons";
import s from "./PublicShare.module.css";

function extractShareTokenFromHash(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const token = params.get("token")?.trim() || params.get("shareToken")?.trim();
  return token || null;
}

function stripShareTokenFromHash(): void {
  const raw = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  if (!raw) return;
  const params = new URLSearchParams(raw);
  if (!params.has("token") && !params.has("shareToken")) return;
  params.delete("token");
  params.delete("shareToken");
  const rest = params.toString();
  const cleanUrl = `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ""}`;
  window.history.replaceState(null, "", cleanUrl);
}

export function PublicShareClient({
  slug,
}: {
  slug: string;
}) {
  const client = useDashboardClient();
  const [password, setPassword] = useState("");
  const [submittedPassword, setSubmittedPassword] = useState<string | undefined>();
  const [shareToken, setShareToken] = useState("");
  const [submittedToken, setSubmittedToken] = useState<string | undefined>();
  const [hashChecked, setHashChecked] = useState(false);
  const [requiresPassword, setRequiresPassword] = useState(false);
  const [requiresToken, setRequiresToken] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<PublicDashboardResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const cur = document.documentElement.dataset.theme;
    setTheme(cur === "light" ? "light" : "dark");

    const tokenFromHash = extractShareTokenFromHash(window.location.hash);
    if (tokenFromHash) {
      setShareToken(tokenFromHash);
      setSubmittedToken(tokenFromHash);
      stripShareTokenFromHash();
    }
    setHashChecked(true);
  }, []);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      window.localStorage.setItem("datafest.theme", next);
    } catch {
    }
    window.dispatchEvent(new CustomEvent("datafest:theme-sync", { detail: next }));
  };

  const handleAuthError = useCallback((err: unknown) => {
    const e = err as DashboardHttpError;
    if (
      e.requiresPassword ||
      e.code === "password_required" ||
      e.code === "invalid_password"
    ) {
      setRequiresPassword(true);
      setData(null);
      setError(
        e.code === "invalid_password" ? "Incorrect password. Try again." : null,
      );
    } else if (
      e.code === "share_token_required" ||
      e.code === "invalid_share_token"
    ) {
      setRequiresToken(true);
      setData(null);
      setError(
        e.code === "invalid_share_token" ? "Invalid share token." : null,
      );
    } else {
      setError(e.message || "Public dashboard is unavailable.");
    }
  }, []);

  const publicAuth = useMemo(
    () => ({
      ...(submittedPassword ? { password: submittedPassword } : {}),
      ...(submittedToken ? { shareToken: submittedToken } : {}),
    }),
    [submittedPassword, submittedToken],
  );

  const loadShare = useCallback(async () => {
    setLoading(true);
    setError(null);
    const win = resolvePeriodWindow("Last 7 days", "UTC");
    try {
      const result = await client.getPublicDashboard(
        slug,
        {
          websiteId: slug,
          startAt: Date.parse(win.startAt),
          endAtExclusive: Date.parse(win.endAt),
          timezone: "UTC",
          interval: "day",
        },
        publicAuth,
      );
      setData(result);
      setRequiresPassword(false);
      setRequiresToken(false);
    } catch (err) {
      handleAuthError(err);
    } finally {
      setLoading(false);
    }
  }, [client, slug, publicAuth, handleAuthError]);

  useEffect(() => {
    if (!hashChecked) return;
    void loadShare();
  }, [hashChecked, loadShare]);

  const handleUnlock = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (requiresPassword) {
      setSubmittedPassword(password);
    } else if (requiresToken) {
      setSubmittedToken(shareToken.trim());
    }
  };

  return (
    <main className={s.page} data-theme={theme}>
      <header className={s.header}>
        <div className={s.brandGroup}>
          <span className={s.brand}>
            <DataFestLogoMark size={19} />
            <span>DataFest</span>
          </span>
          <span className={s.siteBadge}>
            {data?.website.name || data?.website.domain || slug}
          </span>
        </div>

        <div className={s.controls}>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle color theme"
            className={s.themeBtn}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
          </button>
        </div>
      </header>

      {requiresPassword || requiresToken ? (
        <div className={s.centerCardWrap}>
          <form onSubmit={handleUnlock} className={s.promptCard}>
            <div className={s.promptTitleRow}>
              <Icon name="lock" size={18} />
              <h1>
                {requiresPassword ? "Protected dashboard" : "Share token required"}
              </h1>
            </div>
            <p className={s.promptDesc}>
              {requiresPassword
                ? "Enter the share password to view this read-only analytics report."
                : "Provide a valid access token to unlock this shared dashboard."}
            </p>
            <input
              type={requiresPassword ? "password" : "text"}
              required
              autoFocus
              value={requiresPassword ? password : shareToken}
              placeholder={requiresPassword ? "Enter password" : "Share token"}
              onChange={(e) =>
                requiresPassword
                  ? setPassword(e.target.value)
                  : setShareToken(e.target.value)
              }
              className={s.input}
            />
            {error ? (
              <p role="alert" className={s.error}>
                {error}
              </p>
            ) : null}
            <button type="submit" disabled={loading} className={s.submitBtn}>
              {loading ? "Unlocking..." : "Unlock dashboard"}
            </button>
          </form>
        </div>
      ) : loading && !data ? (
        <p role="status" className={s.status}>
          Loading shared analytics...
        </p>
      ) : error && !data ? (
        <p role="alert" className={s.error}>
          {error}
        </p>
      ) : data ? (
        <AnalyticsClient
          readOnly
          publicSlug={slug}
          publicAuth={publicAuth}
          initialPublicResult={data}
          initialTheme={theme}
          onPublicAuthError={handleAuthError}
        />
      ) : (
        <p role="status" className={s.status}>
          No analytics report available for this period.
        </p>
      )}
    </main>
  );
}
