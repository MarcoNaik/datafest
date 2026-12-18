"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { SITE_KEY_DEFAULT_SCOPES, type ApiTokenSummary } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import s from "./AdminAccessTokens.module.css";

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatTimestamp(ms: number | null | undefined) {
  if (!ms) return "Never";
  return dateFormatter.format(ms);
}

type PendingConfirm = {
  id: string;
  action: "rotate" | "revoke";
};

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

function RotateIcon() {
  return (
    <svg
      aria-hidden="true"
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

export function SiteApiKeys({
  websiteId,
  domain,
}: {
  websiteId: string;
  domain: string;
}) {
  const client = useDashboardClient();
  const [keys, setKeys] = useState<ApiTokenSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [revealed, setRevealed] = useState<{
    id: string;
    name: string | null;
    key: string;
    kind: "created" | "rotated";
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmAction, setConfirmAction] = useState<PendingConfirm | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const copyTimer = useRef<number | undefined>(undefined);
  const fieldId = useId();

  const load = useCallback(async () => {
    try {
      const bundle = await client.listApiTokens(websiteId);
      setKeys(bundle.siteKeys);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load site API keys.",
      );
      setKeys([]);
    }
  }, [client, websiteId]);

  useEffect(() => {
    void load();
    return () => {
      window.clearTimeout(copyTimer.current);
      setRevealed(null);
    };
  }, [load]);

  async function copySecret(secret: string) {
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

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const trimmed = name.trim();
      const res = await client.createApiToken(websiteId, {
        scope: "website",
        name: trimmed || undefined,
        permissions: [...SITE_KEY_DEFAULT_SCOPES],
        websiteIds: [websiteId],
      });
      setRevealed({
        id: res.token.id,
        name: res.token.name ?? null,
        key: res.plaintext,
        kind: "created",
      });
      setCopied(false);
      setName("");
      setCreating(false);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not create the site API key. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRotate(tokenId: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await client.rotateSiteApiKey(websiteId, tokenId);
      setConfirmAction(null);
      setRevealed({
        id: res.token.id,
        name: res.token.name ?? null,
        key: res.plaintext,
        kind: "rotated",
      });
      setCopied(false);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not rotate this site API key. Try again.",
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
      setConfirmAction(null);
      setRevealed((current) => (current?.id === tokenId ? null : current));
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not revoke this site API key. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={s.section} aria-labelledby={`${fieldId}-heading`}>
      <div className={s.header}>
        <div className={s.headerText}>
          <h3 id={`${fieldId}-heading`}>Website API keys</h3>
          <p>
            Manage <code className={s.inlineCode}>dfst_k_</code> keys scoped to{" "}
            <strong>{domain}</strong> for collection, goals, payments, and read queries.
          </p>
        </div>
        {!creating && (
          <button
            type="button"
            className={s.primaryBtn}
            disabled={busy || keys === null}
            onClick={() => {
              setCreating(true);
              setError("");
            }}
          >
            <PlusIcon />
            New site API key
          </button>
        )}
      </div>

      {revealed && (
        <div
          className={s.secretBanner}
          role="region"
          aria-label="New site API key secret"
        >
          <div className={s.secretHeader}>
            <strong>
              {revealed.kind === "rotated"
                ? "Site API key rotated"
                : "Site API key created"}
              {revealed.name ? `: ${revealed.name}` : ""}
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
            Copy this key now.{" "}
            {revealed.kind === "rotated"
              ? "The previous secret is no longer valid. "
              : ""}
            It will never be shown again after you dismiss or leave this page.
          </p>
          <div className={s.secretRow}>
            <input
              readOnly
              aria-label="New site API key secret value"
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
            <h4>Create site API key</h4>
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
            Key name{" "}
            <span className={s.fieldHint}>(optional, up to 100 characters)</span>
            <input
              id={`${fieldId}-name`}
              className={s.input}
              value={name}
              maxLength={100}
              placeholder="Production ingestion"
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>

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
            <button type="submit" className={s.primaryBtn} disabled={busy}>
              {busy ? "Creating…" : "Create site key"}
            </button>
          </div>
        </form>
      )}

      {keys === null ? (
        <div
          className={s.skeletonList}
          role="status"
          aria-label="Loading site API keys"
        >
          <div className={s.skeletonRow} />
        </div>
      ) : keys.length === 0 ? (
        <div className={s.empty}>
          <strong>No active site API keys</strong>
          <p>
            Create a <code className={s.inlineCode}>dfst_k_</code> key for
            website-scoped analytics access on {domain}.
          </p>
        </div>
      ) : (
        <div className={s.list} role="list" aria-label="Active site API keys">
          {keys.map((apiKey) => {
            const pending =
              confirmAction?.id === apiKey.id ? confirmAction.action : null;
            return (
              <article className={s.row} key={apiKey.id} role="listitem">
                <div className={s.rowMain}>
                  <div className={s.rowTop}>
                    <span className={s.rowName}>
                      {apiKey.name ?? "Unnamed key"}
                    </span>
                    <code className={s.code}>{apiKey.displayKey}</code>
                  </div>
                  <div className={s.meta}>
                    <span>
                      Created{" "}
                      <time dateTime={new Date(apiKey.createdAt).toISOString()}>
                        {formatTimestamp(apiKey.createdAt)}
                      </time>
                    </span>
                    <span>
                      Last used {formatTimestamp(apiKey.lastUsedAt)}
                    </span>
                    <span>
                      {apiKey.usageCount.toLocaleString("en-US")} calls
                    </span>
                  </div>
                </div>
                <div className={s.rowActions}>
                  {pending === "rotate" ? (
                    <div className={s.confirmBox}>
                      <span className={s.confirmText}>
                        Rotating replaces the secret immediately and invalidates the old key.
                      </span>
                      <div className={s.rowActions}>
                        <button
                          type="button"
                          className={s.primaryBtn}
                          disabled={busy}
                          onClick={() => void handleRotate(apiKey.id)}
                        >
                          Confirm rotate
                        </button>
                        <button
                          type="button"
                          className={s.secondaryBtn}
                          disabled={busy}
                          onClick={() => setConfirmAction(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : pending === "revoke" ? (
                    <div className={s.confirmBox}>
                      <span className={s.confirmText}>
                        Revoking permanently disables this key.
                      </span>
                      <div className={s.rowActions}>
                        <button
                          type="button"
                          className={s.dangerBtn}
                          disabled={busy}
                          onClick={() => void handleRevoke(apiKey.id)}
                        >
                          Confirm revoke
                        </button>
                        <button
                          type="button"
                          className={s.secondaryBtn}
                          disabled={busy}
                          onClick={() => setConfirmAction(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={s.secondaryBtn}
                        disabled={busy}
                        onClick={() =>
                          setConfirmAction({ id: apiKey.id, action: "rotate" })
                        }
                      >
                        <RotateIcon />
                        Rotate
                      </button>
                      <button
                        type="button"
                        className={s.dangerBtn}
                        disabled={busy}
                        onClick={() =>
                          setConfirmAction({ id: apiKey.id, action: "revoke" })
                        }
                      >
                        Revoke
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
