"use client";

import { useEffect, useRef, useState } from "react";
import { useDashboardClient } from "@/lib/dashboardContext";
import s from "./AdminAccessTokens.module.css";

const scopes = ["notes:read", "notes:write"] as const;
type Scope = (typeof scopes)[number];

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

export function NotesApiKeys({ websiteId }: { websiteId: string }) {
  const client = useDashboardClient();
  const [open, setOpen] = useState(false);
  const [issued, setIssued] = useState<{ scope: Scope; token: string } | null>(
    null,
  );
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

  async function issue(scope: Scope) {
    setBusy(true);
    setError("");
    try {
      const created = await client.createApiToken(websiteId, {
        scope: "notes",
        name: `Notes API (${scope})`,
        permissions: [scope],
        websiteIds: [websiteId],
      });
      setIssued({ scope, token: created.plaintext });
      setCopied(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not issue this key. Try again.",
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
        <span>Notes API keys</span>
        <ChevronDownIcon />
      </summary>
      <div className={s.detailsBody}>
        <p className={s.fieldHint}>
          Issue bearer tokens (<code className={s.inlineCode}>dfst_a_</code>) for
          programmatic chart annotations and deployment markers.
        </p>
        {issued && (
          <div className={s.secretBanner} role="region" aria-label="Issued notes key">
            <div className={s.secretHeader}>
              <strong>Issued key for {issued.scope}</strong>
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
                value={issued.token}
                className={s.secretInput}
                onFocus={(e) => e.target.select()}
              />
              <button
                type="button"
                className={s.primaryBtn}
                onClick={() => void copyIssued(issued.token)}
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
        <div className={s.list}>
          {scopes.map((scope) => (
            <div className={s.row} key={scope}>
              <div className={s.rowMain}>
                <code className={s.code}>{scope}</code>
              </div>
              <div className={s.rowActions}>
                <button
                  type="button"
                  className={s.secondaryBtn}
                  disabled={busy}
                  onClick={() => void issue(scope)}
                >
                  Issue key
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}
