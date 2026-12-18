"use client";

import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { useDashboardClient } from "@/lib/dashboardContext";
import type {
  OAuthConsentPreview,
  WebSessionBootstrapStatus,
} from "@/lib/fetchDashboardClient";
import { DataFestLogoMark, Icon } from "./Icons";
import s from "./OAuthConsent.module.css";

const SCOPE_LABELS: Record<string, string> = {
  "analytics:read": "Read aggregate analytics reports, breakdowns, and metrics",
  "visitors:read": "List visitor activity and attribution summaries",
  "visitors:details": "Inspect detailed visitor session timelines",
  "goals:read": "Read goal definitions and property breakdowns",
  "goals:write": "Create and update goal definitions",
  "identify:write": "Link visitor identifiers to user traits",
  "payments:read": "Read revenue and payment attribution metrics",
  "payments:write": "Record payment and refund events",
  "websites:read": "List workspace websites and configuration",
  "websites:write": "Create and update website settings",
  "funnels:read": "Read funnel definitions and conversions",
  "funnels:write": "Save and archive funnel workflows",
  "notes:read": "Read timeline annotations and notes",
  "notes:write": "Create and edit timeline annotations",
  "alerts:read": "Read alert rules and delivery history",
  "alerts:write": "Create and edit alert rules",
  "access-tokens:read": "List API token metadata",
  "access-tokens:write": "Manage API tokens",
  "account:read": "Read operator identity profile",
  "account:write": "Update operator profile",
  offline_access: "Maintain long-lived refresh token access",
};

function getParam(
  params: Record<string, string | string[] | undefined>,
  key: string,
): string {
  const val = params[key];
  if (Array.isArray(val)) return val[0]?.trim() ?? "";
  return typeof val === "string" ? val.trim() : "";
}

function isSafeRedirectTarget(rawUri: string, registeredUris: string[]): boolean {
  if (!registeredUris.includes(rawUri)) return false;
  try {
    const u = new URL(rawUri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    return (
      u.protocol === "http:" &&
      (u.hostname === "localhost" ||
        u.hostname === "127.0.0.1" ||
        u.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

export function OAuthConsentClient({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const client = useDashboardClient();
  const formId = useId();

  const clientId = getParam(searchParams, "client_id");
  const redirectUri = getParam(searchParams, "redirect_uri");
  const responseType = getParam(searchParams, "response_type") || "code";
  const codeChallenge = getParam(searchParams, "code_challenge");
  const codeChallengeMethod = getParam(searchParams, "code_challenge_method");
  const state = getParam(searchParams, "state");
  const resource = getParam(searchParams, "resource");
  const hasExplicitScope = "scope" in searchParams;
  const rawScope = hasExplicitScope
    ? getParam(searchParams, "scope")
    : "analytics:read offline_access";
  const requestedScopes = useMemo(
    () => rawScope.split(/\s+/).filter(Boolean),
    [rawScope],
  );

  const paramError = useMemo(() => {
    if (!clientId) return "Missing OAuth client_id.";
    if (!redirectUri) return "Missing OAuth redirect_uri.";
    if (responseType !== "code") return "Only response_type=code is supported.";
    if (!codeChallenge || codeChallengeMethod !== "S256") {
      return "PKCE S256 code_challenge and code_challenge_method=S256 are required.";
    }
    if (
      requestedScopes.length === 0 ||
      requestedScopes.some((sc) => !Object.prototype.hasOwnProperty.call(SCOPE_LABELS, sc))
    ) {
      return "Requested OAuth scope is invalid.";
    }
    return null;
  }, [clientId, redirectUri, responseType, codeChallenge, codeChallengeMethod, requestedScopes]);

  const [bootstrap, setBootstrap] = useState<WebSessionBootstrapStatus | null>(null);
  const [preview, setPreview] = useState<OAuthConsentPreview | null>(null);
  const [selectedSiteIds, setSelectedSiteIds] = useState<string[]>([]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [deniedNotice, setDeniedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    client
      .getSessionStatus()
      .then((res) => {
        if (!active) return;
        setBootstrap(res);
        setSelectedSiteIds(res.websites.map((w) => w.websiteId));
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load session.");
      });
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(() => {
    if (!bootstrap?.authenticated || paramError) return;
    if (typeof client.getOAuthConsentPreview !== "function") {
      setError("OAuth consent preview is not configured for this workspace.");
      return;
    }
    let active = true;
    client
      .getOAuthConsentPreview({ clientId, redirectUri })
      .then((res) => {
        if (!active) return;
        if (!isSafeRedirectTarget(redirectUri, res.redirectUris)) {
          setError("redirect_uri is not a safe registered callback URL.");
          return;
        }
        setPreview(res);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Invalid OAuth client request.");
      });
    return () => {
      active = false;
    };
  }, [bootstrap?.authenticated, client, clientId, redirectUri, paramError]);

  const handleAuthSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || !bootstrap) return;
    setBusy(true);
    setError(null);
    try {
      const normalized = email.trim().toLowerCase();
      const next =
        bootstrap.needsInitialOwnerSetup && client.signUpInitialOwner
          ? await client.signUpInitialOwner({
              email: normalized,
              password,
              name: name.trim() || undefined,
            })
          : await client.signIn({ email: normalized, password });
      setBootstrap(next);
      setSelectedSiteIds(next.websites.map((w) => w.websiteId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async (e?: FormEvent<HTMLFormElement>) => {
    e?.preventDefault();
    if (busy || !preview) return;
    if (!isSafeRedirectTarget(redirectUri, preview.redirectUris)) {
      setError("redirect_uri is not registered for this client.");
      return;
    }
    if (typeof client.approveOAuthConsent !== "function") {
      setError("OAuth consent approval is not configured for this workspace.");
      return;
    }
    if (bootstrap && bootstrap.websites.length > 0 && selectedSiteIds.length === 0) {
      setError("Select at least one website to authorize this application.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await client.approveOAuthConsent({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: responseType,
        code_challenge: codeChallenge,
        code_challenge_method: codeChallengeMethod,
        ...(state ? { state } : {}),
        scope: requestedScopes.join(" "),
        ...(resource ? { resource } : {}),
        websiteIds: selectedSiteIds,
      });
      const targetUrl = new URL(res.redirect_to);
      const registeredUrl = new URL(redirectUri);
      if (
        targetUrl.origin !== registeredUrl.origin ||
        targetUrl.pathname !== registeredUrl.pathname
      ) {
        throw new Error("Invalid OAuth callback redirect target.");
      }
      window.location.assign(targetUrl.toString());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authorization failed.");
      setBusy(false);
    }
  };

  const handleDeny = () => {
    if (preview && isSafeRedirectTarget(redirectUri, preview.redirectUris)) {
      const target = new URL(redirectUri);
      target.searchParams.set("error", "access_denied");
      if (state) target.searchParams.set("state", state);
      window.location.assign(target.toString());
      return;
    }
    setDeniedNotice(true);
  };

  const toggleWebsite = (websiteId: string) => {
    setSelectedSiteIds((prev) =>
      prev.includes(websiteId)
        ? prev.filter((id) => id !== websiteId)
        : [...prev, websiteId],
    );
  };

  const redirectOrigin = useMemo(() => {
    try {
      return new URL(redirectUri).origin;
    } catch {
      return redirectUri;
    }
  }, [redirectUri]);

  return (
    <main className={s.page}>
      <section className={s.card}>
        <div className={s.header}>
          <div className={s.brandRow}>
            <span className={s.brand}>
              <DataFestLogoMark size={18} />
              <span>DataFest</span>
            </span>
            <span className={s.shieldPill}>
              <Icon name="shield" size={13} />
              OAuth 2.1 + PKCE
            </span>
          </div>
          <h1>
            {preview ? `Authorize ${preview.clientName}` : "Authorize application"}
          </h1>
          <p>
            Review requested permissions carefully before granting access to your analytics workspace.
          </p>
        </div>

        <div className={s.body}>
          {paramError ? (
            <p role="alert" className={s.error}>
              {paramError}
            </p>
          ) : deniedNotice ? (
            <p role="status" className={s.status}>
              Authorization request denied. You may close this window safely.
            </p>
          ) : !bootstrap ? (
            <p role="status" className={s.status}>
              Checking operator session...
            </p>
          ) : !bootstrap.authenticated ? (
            <form onSubmit={handleAuthSubmit} className={s.form}>
              <p className={s.status}>
                {bootstrap.needsInitialOwnerSetup
                  ? "Create the initial workspace owner account to authorize this client."
                  : "Sign in to continue authorizing this application."}
              </p>
              {bootstrap.needsInitialOwnerSetup ? (
                <div className={s.field}>
                  <label htmlFor={`${formId}-name`}>Name (optional)</label>
                  <input
                    id={`${formId}-name`}
                    type="text"
                    value={name}
                    disabled={busy}
                    onChange={(e) => setName(e.target.value)}
                    className={s.input}
                  />
                </div>
              ) : null}
              <div className={s.field}>
                <label htmlFor={`${formId}-email`}>Email</label>
                <input
                  id={`${formId}-email`}
                  type="email"
                  required
                  value={email}
                  disabled={busy}
                  onChange={(e) => setEmail(e.target.value)}
                  className={s.input}
                />
              </div>
              <div className={s.field}>
                <label htmlFor={`${formId}-password`}>Password</label>
                <input
                  id={`${formId}-password`}
                  type="password"
                  required
                  value={password}
                  disabled={busy}
                  onChange={(e) => setPassword(e.target.value)}
                  className={s.input}
                />
              </div>
              {error ? (
                <p role="alert" className={s.error}>
                  {error}
                </p>
              ) : null}
              <button type="submit" disabled={busy} className={s.approveBtn}>
                {busy ? "Continuing..." : "Continue"}
              </button>
            </form>
          ) : error ? (
            <>
              <p role="alert" className={s.error}>
                {error}
              </p>
              <button type="button" onClick={handleDeny} className={s.denyBtn}>
                Cancel
              </button>
            </>
          ) : !preview ? (
            <p role="status" className={s.status}>
              Validating client registration...
            </p>
          ) : (
            <>
              <div className={s.metaRow}>
                <span className={s.metaKey}>Signed in as</span>
                <span className={s.metaVal}>{bootstrap.operator?.email}</span>
              </div>
              <div className={s.metaRow}>
                <span className={s.metaKey}>Callback origin</span>
                <span className={s.metaVal}>{redirectOrigin}</span>
              </div>

              <div>
                <h2 className={s.sectionLabel}>Requested permissions</h2>
                <ul className={s.scopeList}>
                  {requestedScopes.map((scope) => (
                    <li key={scope} className={s.scopeItem}>
                      <span className={s.scopeIcon} aria-hidden="true">
                        <Icon name="check" size={15} />
                      </span>
                      <div>
                        <span className={s.scopeTitle}>{scope}</span>
                        <span className={s.scopeDesc}>
                          {SCOPE_LABELS[scope] ?? "Workspace access permission"}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>

              {bootstrap.websites.length > 0 ? (
                <div>
                  <h2 className={s.sectionLabel}>Accessible websites</h2>
                  <div className={s.siteList}>
                    {bootstrap.websites.map((site) => (
                      <label key={site.websiteId} className={s.siteOption}>
                        <span className={s.siteOptionLeft}>
                          <input
                            type="checkbox"
                            checked={selectedSiteIds.includes(site.websiteId)}
                            onChange={() => toggleWebsite(site.websiteId)}
                          />
                          <span>{site.name || site.domain}</span>
                        </span>
                        <span className={s.siteDomain}>{site.domain}</span>
                      </label>
                    ))}
                  </div>
                </div>
              ) : null}

              <form onSubmit={(e) => void handleApprove(e)} className={s.actions}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDeny}
                  className={s.denyBtn}
                >
                  Deny
                </button>
                <button
                  type="submit"
                  disabled={
                    busy || (bootstrap.websites.length > 0 && selectedSiteIds.length === 0)
                  }
                  className={s.approveBtn}
                >
                  {busy ? "Authorizing..." : "Approve"}
                </button>
              </form>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
