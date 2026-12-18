"use client";

import { useEffect, useRef, useState } from "react";
import { useDashboardClient } from "@/lib/dashboardContext";
import s from "./AdminAccessTokens.module.css";

const MANAGEMENT_SCOPES = [
  "websites:read",
  "settings:read",
  "settings:write",
  "funnels:read",
  "funnels:write",
  "analytics:read",
] as const;

function ChevronDownIcon() {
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
      className={s.summaryChevron}
    >
      <path d="m6 9 6 6 6-6" />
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

export function ManagementApiKeys({ websiteId }: { websiteId: string }) {
  const client = useDashboardClient();
  const [open, setOpen] = useState(false);
  const [selectedScopes, setSelectedScopes] = useState<string[]>([
    "settings:read",
    "settings:write",
  ]);
  const [issued, setIssued] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      window.clearTimeout(copyTimer.current);
      setIssued(null);
    };
  }, []);

  async function copyIssued(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(
        "Clipboard access was blocked. Select the key field to copy it manually.",
      );
    }
  }

  async function create() {
    if (busy || !selectedScopes.length) return;
    setBusy(true);
    setError("");
    try {
      const res = await client.createApiToken(websiteId, {
        scope: "management",
        name: "Management API",
        permissions: selectedScopes,
        websiteIds: [websiteId],
      });
      setIssued(res.plaintext);
      setCopied(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not issue management key. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      className={s.details}
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) {
          setIssued(null);
          setCopied(false);
          setError("");
        }
      }}
    >
      <summary className={s.summary}>
        <span>Management API keys</span>
        <ChevronDownIcon />
      </summary>
      <div className={s.detailsBody}>
        <p className={s.fieldHint}>
          Create <code className={s.inlineCode}>dfst_m_</code> bearer keys to automate site configuration and exclusion updates.
        </p>
        {issued && (
          <div className={s.secretBanner} role="region" aria-label="Issued management key">
            <div className={s.secretHeader}>
              <strong>Management API key created</strong>
              <button
                type="button"
                className={s.secondaryBtn}
                onClick={() => setIssued(null)}
              >
                Dismiss
              </button>
            </div>
            <div className={s.secretRow}>
              <input
                readOnly
                value={issued}
                className={s.secretInput}
                onFocus={(e) => e.target.select()}
              />
              <button
                type="button"
                className={s.primaryBtn}
                onClick={() => void copyIssued(issued)}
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
        <div className={s.permChecks} style={{ margin: "10px 0" }}>
          {MANAGEMENT_SCOPES.map((scope) => (
            <label key={scope} className={s.checkLabel}>
              <input
                type="checkbox"
                className={s.checkbox}
                checked={selectedScopes.includes(scope)}
                disabled={busy}
                onChange={(e) =>
                  setSelectedScopes((prev) =>
                    e.target.checked
                      ? [...prev, scope]
                      : prev.filter((item) => item !== scope),
                  )
                }
              />
              <code className={s.inlineCode}>{scope}</code>
            </label>
          ))}
        </div>
        <button
          type="button"
          className={s.primaryBtn}
          disabled={busy || selectedScopes.length === 0}
          onClick={() => void create()}
        >
          {busy ? "Creating…" : "Issue management key"}
        </button>
      </div>
    </details>
  );
}
