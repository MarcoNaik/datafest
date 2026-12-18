"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type {
  ApiTokenSummary,
  OAuthConnectionSummary,
  WebsiteWithRole,
} from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import s from "./AdminAccessTokens.module.css";

type Preset = "readonly" | "full" | "custom";

type PermissionGroup = {
  label: string;
  read?: string;
  write?: string;
  writeLabel?: string;
};

const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  { label: "Analytics", read: "analytics:read" },
  {
    label: "Visitors",
    read: "visitors:read",
    write: "visitors:details",
    writeLabel: "Details",
  },
  { label: "Goals", read: "goals:read", write: "goals:write" },
  { label: "Identify", write: "identify:write" },
  { label: "Payments", read: "payments:read", write: "payments:write" },
  {
    label: "Access tokens",
    read: "access-tokens:read",
    write: "access-tokens:write",
  },
  { label: "Account", read: "account:read", write: "account:write" },
  { label: "Account usage", read: "account-usage:read" },
  { label: "Websites", read: "websites:read", write: "websites:write" },
  { label: "Settings", read: "settings:read", write: "settings:write" },
  { label: "API keys", read: "api-keys:read", write: "api-keys:write" },
  { label: "Alerts", read: "alerts:read", write: "alerts:write" },
  { label: "Funnels", read: "funnels:read", write: "funnels:write" },
  { label: "Notes", read: "notes:read", write: "notes:write" },
  {
    label: "Bot credentials",
    read: "bot-credentials:read",
    write: "bot-credentials:write",
  },
  { label: "Team", read: "team:read", write: "team:write" },
];

const ALL_PERMISSIONS = PERMISSION_GROUPS.flatMap((group) => [
  ...(group.read ? [group.read] : []),
  ...(group.write ? [group.write] : []),
]);

const READONLY_PERMISSIONS = PERMISSION_GROUPS.flatMap((group) =>
  group.read ? [group.read] : [],
);

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatTimestamp(ms: number | null | undefined) {
  if (!ms) return "Never";
  return dateFormatter.format(ms);
}

function detectPreset(selected: readonly string[]): Preset {
  if (
    selected.length === ALL_PERMISSIONS.length &&
    ALL_PERMISSIONS.every((perm) => selected.includes(perm))
  ) {
    return "full";
  }
  if (
    selected.length === READONLY_PERMISSIONS.length &&
    READONLY_PERMISSIONS.every((perm) => selected.includes(perm))
  ) {
    return "readonly";
  }
  return "custom";
}

function permissionSummary(permissions: readonly string[]) {
  if (
    permissions.length === ALL_PERMISSIONS.length &&
    ALL_PERMISSIONS.every((perm) => permissions.includes(perm))
  ) {
    return {
      label: `Full admin (${permissions.length})`,
      pills: [] as string[],
      extra: 0,
    };
  }
  if (
    permissions.length === READONLY_PERMISSIONS.length &&
    READONLY_PERMISSIONS.every((perm) => permissions.includes(perm))
  ) {
    return {
      label: `Read-only (${permissions.length})`,
      pills: [] as string[],
      extra: 0,
    };
  }
  return {
    label: null,
    pills: permissions.slice(0, 4),
    extra: Math.max(0, permissions.length - 4),
  };
}

function PlusIcon() {
  return (
    <svg
      aria-hidden="true"
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </svg>
  );
}

function CopyIcon({ copied }: { copied: boolean }) {
  return copied ? (
    <svg
      aria-hidden="true"
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  ) : (
    <svg
      aria-hidden="true"
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  );
}

export function AdminAccessTokens({
  websiteId,
  websites,
}: {
  websiteId: string;
  websites: WebsiteWithRole[];
}) {
  const client = useDashboardClient();
  const [tokens, setTokens] = useState<ApiTokenSummary[] | null>(null);
  const [oauthApps, setOauthApps] = useState<OAuthConnectionSummary[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [permissions, setPermissions] = useState<string[]>([
    ...READONLY_PERMISSIONS,
  ]);
  const [scopeMode, setScopeMode] = useState<"all" | "selected">("all");
  const [selectedSiteIds, setSelectedSiteIds] = useState<string[]>([]);
  const [revealed, setRevealed] = useState<{
    id: string;
    name: string | null;
    key: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [confirmOAuthId, setConfirmOAuthId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const copyTimer = useRef<number | undefined>(undefined);
  const fieldId = useId();

  const load = useCallback(async () => {
    setError("");
    const [tokensRes, connectionsRes] = await Promise.allSettled([
      client.listApiTokens(websiteId),
      client.listOAuthConnections(),
    ]);
    const errors: string[] = [];
    if (tokensRes.status === "fulfilled") {
      setTokens(tokensRes.value.accountTokens);
    } else {
      setTokens([]);
      errors.push(
        tokensRes.reason instanceof Error
          ? tokensRes.reason.message
          : "Could not load access tokens.",
      );
    }
    if (connectionsRes.status === "fulfilled") {
      setOauthApps(connectionsRes.value);
    } else {
      setOauthApps([]);
      errors.push(
        connectionsRes.reason instanceof Error
          ? connectionsRes.reason.message
          : "Could not load OAuth connections.",
      );
    }
    if (errors.length > 0) {
      setError(errors.join(" "));
    }
  }, [client, websiteId]);

  useEffect(() => {
    void load();
    return () => {
      window.clearTimeout(copyTimer.current);
      setRevealed(null);
    };
  }, [load]);

  const preset = detectPreset(permissions);
  const endpoint =
    typeof window !== "undefined" ? `${window.location.origin}/api/v1` : "/api/v1";

  function togglePermission(permission: string) {
    setPermissions((current) =>
      current.includes(permission)
        ? current.filter((item) => item !== permission)
        : [...current, permission],
    );
  }

  function applyPreset(nextPreset: "readonly" | "full") {
    setPermissions(
      nextPreset === "full" ? [...ALL_PERMISSIONS] : [...READONLY_PERMISSIONS],
    );
  }

  async function copySecret(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(
        "Clipboard access was blocked. Select the token field to copy it manually.",
      );
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || permissions.length === 0) return;
    if (scopeMode === "selected" && selectedSiteIds.length === 0) {
      setError("Select at least one website or choose all websites.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const trimmed = name.trim();
      const created = await client.createApiToken(websiteId, {
        scope: "account",
        name: trimmed || undefined,
        permissions,
        websiteIds: scopeMode === "selected" ? selectedSiteIds : [],
      });
      setRevealed({
        id: created.token.id,
        name: created.token.name ?? null,
        key: created.plaintext,
      });
      setCopied(false);
      setName("");
      setPermissions([...READONLY_PERMISSIONS]);
      setScopeMode("all");
      setSelectedSiteIds([]);
      setCreating(false);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not create the access token. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(tokenId: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await client.revokeApiToken(websiteId, tokenId);
      setConfirmRevokeId(null);
      setRevealed((current) => (current?.id === tokenId ? null : current));
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not revoke this access token. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeOAuth(consentId: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await client.revokeOAuthConnection(consentId);
      setConfirmOAuthId(null);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not disconnect OAuth application.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={s.section} aria-labelledby={`${fieldId}-heading`}>
      <div className={s.header}>
        <div className={s.headerText}>
          <h3 id={`${fieldId}-heading`}>Scoped admin tokens</h3>
          <p>
            Issue bearer tokens (<code className={s.inlineCode}>dfst_t_</code>)
            with explicit permissions for the Admin REST API and MCP tools.
          </p>
          <div className={s.endpointRow}>
            <span>Endpoint</span>
            <code className={s.code}>{endpoint}</code>
          </div>
        </div>
        {!creating && (
          <button
            type="button"
            className={s.primaryBtn}
            disabled={busy || tokens === null}
            onClick={() => {
              setCreating(true);
              setError("");
            }}
          >
            <PlusIcon />
            New admin token
          </button>
        )}
      </div>

      {revealed && (
        <div
          className={s.secretBanner}
          role="region"
          aria-label="New admin token secret"
        >
          <div className={s.secretHeader}>
            <strong>
              Admin token created{revealed.name ? `: ${revealed.name}` : ""}
            </strong>
            <button
              type="button"
              className={s.secondaryBtn}
              onClick={() => {
                setRevealed(null);
                setCopied(false);
              }}
            >
              Dismiss
            </button>
          </div>
          <p>
            Copy this token now. It is hashed before storage and cannot be
            displayed again once you dismiss or leave this page.
          </p>
          <div className={s.secretRow}>
            <input
              readOnly
              aria-label="New admin token secret value"
              value={revealed.key}
              className={s.secretInput}
              onFocus={(event) => event.target.select()}
            />
            <button
              type="button"
              className={s.primaryBtn}
              onClick={() => void copySecret(revealed.key)}
            >
              <CopyIcon copied={copied} />
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className={s.errorBanner}>
          {error}
        </p>
      )}

      {creating && (
        <form className={s.formCard} onSubmit={(e) => void handleCreate(e)}>
          <div className={s.formHeader}>
            <h4>Create admin access token</h4>
            <button
              type="button"
              className={s.secondaryBtn}
              disabled={busy}
              onClick={() => {
                setCreating(false);
                setError("");
              }}
            >
              Cancel
            </button>
          </div>

          <label className={s.fieldLabel} htmlFor={`${fieldId}-name`}>
            Token name{" "}
            <span className={s.fieldHint}>(optional, up to 100 characters)</span>
            <input
              id={`${fieldId}-name`}
              className={s.input}
              value={name}
              maxLength={100}
              placeholder="CLI automation / Claude Desktop MCP"
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>

          <div className={s.fieldLabel}>
            <span>Preset permissions</span>
            <div className={s.presetGroup} role="group" aria-label="Permission presets">
              <button
                type="button"
                className={s.presetBtn}
                aria-pressed={preset === "readonly"}
                disabled={busy}
                onClick={() => applyPreset("readonly")}
              >
                Read-only
              </button>
              <button
                type="button"
                className={s.presetBtn}
                aria-pressed={preset === "full"}
                disabled={busy}
                onClick={() => applyPreset("full")}
              >
                Full admin
              </button>
            </div>
          </div>

          <div className={s.permGrid}>
            {PERMISSION_GROUPS.map((group) => (
              <div key={group.label} className={s.permCard}>
                <span className={s.permCardTitle}>{group.label}</span>
                <div className={s.permChecks}>
                  {group.read ? (
                    <label className={s.checkLabel}>
                      <input
                        type="checkbox"
                        className={s.checkbox}
                        checked={permissions.includes(group.read)}
                        disabled={busy}
                        onChange={() => togglePermission(group.read!)}
                      />
                      <span>Read</span>
                    </label>
                  ) : null}
                  {group.write ? (
                    <label className={s.checkLabel}>
                      <input
                        type="checkbox"
                        className={s.checkbox}
                        checked={permissions.includes(group.write)}
                        disabled={busy}
                        onChange={() => togglePermission(group.write!)}
                      />
                      <span>{group.writeLabel ?? "Write"}</span>
                    </label>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <div className={s.fieldLabel}>
            <span>Website scope</span>
            <div className={s.scopeList}>
              <label className={s.checkLabel}>
                <input
                  type="radio"
                  name={`${fieldId}-scope`}
                  checked={scopeMode === "all"}
                  disabled={busy}
                  onChange={() => setScopeMode("all")}
                />
                <span>All accessible websites</span>
              </label>
              <label className={s.checkLabel}>
                <input
                  type="radio"
                  name={`${fieldId}-scope`}
                  checked={scopeMode === "selected"}
                  disabled={busy}
                  onChange={() => setScopeMode("selected")}
                />
                <span>Restrict to specific websites</span>
              </label>
              {scopeMode === "selected" && (
                <div className={s.permChecks}>
                  {websites.map((site) => (
                    <label key={site.websiteId} className={s.checkLabel}>
                      <input
                        type="checkbox"
                        className={s.checkbox}
                        checked={selectedSiteIds.includes(site.websiteId)}
                        disabled={busy}
                        onChange={(e) =>
                          setSelectedSiteIds((prev) =>
                            e.target.checked
                              ? [...prev, site.websiteId]
                              : prev.filter((id) => id !== site.websiteId),
                          )
                        }
                      />
                      <span>{site.domain}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className={s.formActions}>
            <button
              type="button"
              className={s.secondaryBtn}
              disabled={busy}
              onClick={() => {
                setCreating(false);
                setError("");
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={s.primaryBtn}
              disabled={busy || permissions.length === 0}
            >
              {busy ? "Creating…" : "Create admin token"}
            </button>
          </div>
        </form>
      )}

      {tokens === null ? (
        <div
          className={s.skeletonList}
          role="status"
          aria-label="Loading admin access tokens"
        >
          <div className={s.skeletonRow} />
          <div className={s.skeletonRow} />
        </div>
      ) : tokens.length === 0 ? (
        <div className={s.empty}>
          <strong>No active admin tokens</strong>
          <p>
            Create a <code className={s.inlineCode}>dfst_t_</code> token to
            connect MCP clients, CLI tools, or external scripts.
          </p>
        </div>
      ) : (
        <div
          className={s.list}
          role="list"
          aria-label="Active admin access tokens"
        >
          {tokens.map((token) => {
            const summary = permissionSummary(token.permissions);
            const confirming = confirmRevokeId === token.id;
            return (
              <article className={s.row} key={token.id} role="listitem">
                <div className={s.rowMain}>
                  <div className={s.rowTop}>
                    <span className={s.rowName}>
                      {token.name ?? "Unnamed token"}
                    </span>
                    <code className={s.code}>{token.displayKey}</code>
                    <span className={`${s.pill} ${s.pillAccent}`}>
                      {token.websiteIds.length
                        ? `${token.websiteIds.length} site${token.websiteIds.length === 1 ? "" : "s"}`
                        : "All sites"}
                    </span>
                  </div>
                  <div className={s.pills}>
                    {summary.label ? (
                      <span className={s.pill}>{summary.label}</span>
                    ) : (
                      <>
                        {summary.pills.map((permission) => (
                          <span className={s.pill} key={permission}>
                            {permission}
                          </span>
                        ))}
                        {summary.extra > 0 && (
                          <span className={s.pill}>
                            +{summary.extra} more
                          </span>
                        )}
                      </>
                    )}
                  </div>
                  <div className={s.meta}>
                    <span>
                      Created{" "}
                      <time dateTime={new Date(token.createdAt).toISOString()}>
                        {formatTimestamp(token.createdAt)}
                      </time>
                    </span>
                    <span>
                      Last used {formatTimestamp(token.lastUsedAt)}
                    </span>
                    <span>
                      {token.usageCount.toLocaleString("en-US")} calls
                    </span>
                  </div>
                </div>
                <div className={s.rowActions}>
                  {confirming ? (
                    <div className={s.confirmBox}>
                      <span className={s.confirmText}>
                        Revoking permanently disables this token.
                      </span>
                      <div className={s.rowActions}>
                        <button
                          type="button"
                          className={s.dangerBtn}
                          disabled={busy}
                          onClick={() => void handleRevoke(token.id)}
                        >
                          Confirm revoke
                        </button>
                        <button
                          type="button"
                          className={s.secondaryBtn}
                          disabled={busy}
                          onClick={() => setConfirmRevokeId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={s.dangerBtn}
                      disabled={busy}
                      onClick={() => setConfirmRevokeId(token.id)}
                    >
                      Revoke
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className={s.header} style={{ marginTop: 22 }}>
        <div className={s.headerText}>
          <h3>Connected OAuth applications</h3>
          <p>
            Manage third-party MCP and analytics integrations authorized with your DataFest account.
          </p>
        </div>
      </div>
      {oauthApps.length === 0 ? (
        <div className={s.empty}>
          <strong>No connected OAuth apps</strong>
          <p>Authorized OAuth 2.1 PKCE applications will appear here.</p>
        </div>
      ) : (
        <div className={s.list} role="list" aria-label="Connected OAuth applications">
          {oauthApps.map((app) => (
            <article className={s.row} key={app.consentId} role="listitem">
              <div className={s.rowMain}>
                <div className={s.rowTop}>
                  <span className={s.rowName}>
                    {app.clientName || app.clientId}
                  </span>
                  <code className={s.code}>{app.clientId}</code>
                </div>
                <div className={s.pills}>
                  {app.scopes.map((scope) => (
                    <span className={s.pill} key={scope}>
                      {scope}
                    </span>
                  ))}
                </div>
                <div className={s.meta}>
                  <span>
                    Authorized {formatTimestamp(app.createdAt)}
                  </span>
                  <span>
                    {app.expiresAt
                      ? `Expires ${formatTimestamp(app.expiresAt)}`
                      : "No fixed expiry"}
                  </span>
                </div>
              </div>
              <div className={s.rowActions}>
                {confirmOAuthId === app.consentId ? (
                  <div className={s.confirmBox}>
                    <span className={s.confirmText}>
                      Disconnect this OAuth application?
                    </span>
                    <div className={s.rowActions}>
                      <button
                        type="button"
                        className={s.dangerBtn}
                        disabled={busy}
                        onClick={() => void handleRevokeOAuth(app.consentId)}
                      >
                        Confirm disconnect
                      </button>
                      <button
                        type="button"
                        className={s.secondaryBtn}
                        disabled={busy}
                        onClick={() => setConfirmOAuthId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={s.dangerBtn}
                    disabled={busy}
                    onClick={() => setConfirmOAuthId(app.consentId)}
                  >
                    Revoke access
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
