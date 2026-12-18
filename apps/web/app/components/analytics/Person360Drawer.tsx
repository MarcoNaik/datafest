"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Person360Dossier } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import { Icon } from "./Controls";
import { VisitorAvatar } from "./VisitorAvatar";
import {
  SEGMENT_LABELS,
  formatCount,
  formatDateTimeInZone,
  formatDuration,
  formatMoneyMinor,
} from "./accountsAddonModel";
import styles from "./AccountsAddon.module.css";

export type Person360Target = {
  accountId?: string;
  email?: string;
  visitorId?: string;
};

const ATTRIBUTION_KEY_LABELS: Record<string, string> = {
  channel: "Channel",
  referrer: "Referrer",
  source: "Source",
  medium: "Medium",
  campaign: "Campaign",
  term: "Term",
  content: "Content",
  utm_source: "UTM source",
  utm_medium: "UTM medium",
  utm_campaign: "UTM campaign",
  utm_term: "UTM term",
  utm_content: "UTM content",
};

function formatAttributionLabel(key: string): string {
  const mapped = ATTRIBUTION_KEY_LABELS[key.toLowerCase()];
  if (mapped) return mapped;
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!spaced) return key;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}

const TONE_CLASS: Record<"success" | "info" | "warning" | "muted", string> = {
  success: styles.badgePaid,
  info: styles.badgeActive,
  warning: styles.badgeWarn,
  muted: styles.badgeMuted,
};

function ArrowUpRightIcon() {
  return (
    <svg
      aria-hidden="true"
      width={12}
      height={12}
      viewBox="0 0 16 16"
      fill="currentColor"
      style={{ flexShrink: 0 }}
    >
      <path
        fillRule="evenodd"
        d="M4.22 11.78a.75.75 0 0 1 0-1.06L9.44 5.5H5.75a.75.75 0 0 1 0-1.5h5.5a.75.75 0 0 1 .75.75v5.5a.75.75 0 0 1-1.5 0V6.56l-5.22 5.22a.75.75 0 0 1-1.06 0Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function TimelineEventIcon({ kind }: { kind: string }) {
  if (kind === "goal") {
    return (
      <span
        className={`${styles.timelineEventIcon} ${styles.timelineEventIconGoal}`}
        aria-hidden="true"
      >
        <svg
          width={14}
          height={14}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="12" r="6" />
          <circle cx="12" cy="12" r="2" />
        </svg>
      </span>
    );
  }
  if (kind === "capture" || kind === "refund" || kind === "payment") {
    return (
      <span
        className={`${styles.timelineEventIcon} ${styles.timelineEventIconPayment}`}
        aria-hidden="true"
      >
        <svg
          width={14}
          height={14}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect width="20" height="14" x="2" y="5" rx="2" />
          <line x1="2" x2="22" y1="10" y2="10" />
        </svg>
      </span>
    );
  }
  return (
    <span className={styles.timelineEventIcon} aria-hidden="true">
      <svg
        width={14}
        height={14}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    </span>
  );
}

export function Person360Drawer({
  websiteId,
  target,
  timezone,
  onClose,
  onFilterAnalytics,
}: {
  websiteId: string;
  target: Person360Target | null;
  timezone: string;
  onClose: () => void;
  onFilterAnalytics?: (key: string, value: string) => void;
}) {
  const client = useDashboardClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Person360Dossier | null | undefined>(
    undefined,
  );
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [tab, setTab] = useState<string>("journey");
  const [eventFilter, setEventFilter] = useState<
    "all" | "pageview" | "goal" | "payment"
  >("all");
  const [eventSearch, setEventSearch] = useState("");
  const [browserFilter, setBrowserFilter] = useState<string | null>(null);

  useEffect(() => {
    if (!target || !client.getPerson360) {
      setError(null);
      setData(null);
      return;
    }
    let current = true;
    setError(null);
    setData(undefined);
    setTab("journey");
    setBrowserFilter(null);
    void client
      .getPerson360(websiteId, {
        accountId: target.accountId,
        email: target.email,
        ...(target.accountId ? {} : { visitorId: target.visitorId }),
      })
      .then(
        (res) => {
          if (current) {
            setError(null);
            setData(res);
          }
        },
        (err) => {
          if (current) {
            setData(null);
            setError(
              err instanceof Error
                ? err.message
                : "Could not load person details.",
            );
          }
        },
      );
    return () => {
      current = false;
    };
  }, [client, websiteId, target, retryCount]);

  useEffect(() => {
    if (!target) return;
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (dialog?.open) dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [target]);

  const timelineItems = useMemo(() => {
    if (!data) return [];
    const needle = eventSearch.trim().toLowerCase();
    return (data.timelineEvents ?? [])
      .map((ev) => {
        const normalizedKind =
          ev.kind === "capture" || ev.kind === "refund" ? "payment" : ev.kind;
        const title =
          ev.kind === "capture"
            ? "Payment captured"
            : ev.kind === "refund"
              ? "Refund"
              : ev.kind === "goal"
                ? ev.name ?? "Goal"
                : ev.path
                  ? `Viewed ${ev.path}`
                  : ev.kind;
        const path = ev.path ? `${ev.hostname ?? ""}${ev.path}` : null;
        return {
          id: ev.eventKey,
          at: ev.occurredAt,
          kind: normalizedKind,
          rawKind: ev.kind,
          title,
          path,
          amountMinor: ev.siteAmountMinor ?? ev.amountMinor,
          currency: ev.siteCurrency ?? ev.currency,
          source: ev.referrer || ev.channel || "Direct",
          goalName: ev.kind === "goal" ? ev.name : undefined,
        };
      })
      .filter((item) => {
        if (eventFilter !== "all" && item.kind !== eventFilter) return false;
        if (!needle) return true;
        return [item.title, item.path ?? "", item.source, item.rawKind].some(
          (val) => val.toLowerCase().includes(needle),
        );
      })
      .sort((a, b) => b.at - a.at);
  }, [data, eventFilter, eventSearch]);

  if (!target) return null;

  const account = data?.account ?? null;
  const acquisition = data?.acquisition ?? null;
  const displayTitle =
    account?.displayName ||
    account?.email ||
    target.email ||
    target.accountId ||
    target.visitorId ||
    "Person";
  const avatarSeed =
    data?.browsers[0] ??
    account?.email ??
    target.email ??
    target.visitorId ??
    "person";

  const applyFilter = (key: string, value: string) => {
    if (!onFilterAnalytics) return;
    onClose();
    onFilterAnalytics(key === "path" ? "page" : key, value);
  };

  const activeCustomTab = (data?.activityTabs ?? []).find((t) => t.id === tab);

  return (
    <dialog
      ref={dialogRef}
      className={styles.drawer}
      aria-label={`Person 360 profile for ${displayTitle}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.drawerShell}>
        <div className={styles.drawerGrip} aria-hidden="true" />
        <button
          type="button"
          className={styles.drawerClose}
          aria-label="Close person profile"
          onClick={onClose}
        >
          <Icon name="close" size={20} />
        </button>
        <header className={styles.drawerHeader}>
          <div className={styles.drawerIdentity}>
            <span className={styles.drawerAvatar} aria-hidden="true">
              <VisitorAvatar visitorId={avatarSeed} size={80} />
            </span>
            <div style={{ minWidth: 0 }}>
              <h2>{displayTitle}</h2>
              <div className={styles.drawerIdentityMeta}>
                {account?.email && account.displayName ? (
                  <span>{account.email}</span>
                ) : null}
                {account ? (
                  <>
                    <span
                      className={`${styles.badge} ${
                        account.segment === "paid"
                          ? styles.badgePaid
                          : account.segment === "active"
                            ? styles.badgeActive
                            : styles.badgeMuted
                      }`}
                    >
                      {SEGMENT_LABELS[account.segment]}
                    </span>
                    <span
                      className={`${styles.badge} ${TONE_CLASS[account.statusTone]}`}
                    >
                      {account.statusLabel}
                      {account.paidMinor > 0
                        ? ` · ${formatMoneyMinor(account.paidMinor, account.currency)}`
                        : ""}
                    </span>
                  </>
                ) : error ? (
                  <span className={`${styles.badge} ${styles.badgeError}`}>
                    Load failed
                  </span>
                ) : data === null ? (
                  <span className={`${styles.badge} ${styles.badgeMuted}`}>
                    Account unavailable
                  </span>
                ) : null}
              </div>
            </div>
          </div>
        </header>

        {data === undefined ? (
          <p role="status" className={styles.statusMessage}>
            Loading unified account &amp; journey profile…
          </p>
        ) : error ? (
          <div role="alert" className={styles.alertMessage}>
            <span>{error}</span>{" "}
            <button
              type="button"
              className={styles.filterLink}
              onClick={() => setRetryCount((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        ) : data === null ? (
          <p className={styles.statusMessage}>
            No unified account profile found for this selection.
          </p>
        ) : (
          <div className={styles.drawerBody}>
            <aside
              className={styles.drawerRail}
              aria-label="Account and acquisition details"
            >
              <section className={styles.railCard}>
                <div className={styles.railCardHeader}>
                  <h3>Account</h3>
                </div>
                <dl className={styles.kvList}>
                  <div className={styles.kvRow}>
                    <dt>Account ID</dt>
                    <dd className={styles.mono}>{account!.accountId}</dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Registered</dt>
                    <dd>
                      {formatDateTimeInZone(account!.registeredAt, timezone)}
                    </dd>
                  </div>
                  {account!.lastSeenAt ? (
                    <div className={styles.kvRow}>
                      <dt>Last seen</dt>
                      <dd>
                        {formatDateTimeInZone(account!.lastSeenAt, timezone)}
                      </dd>
                    </div>
                  ) : null}
                  <div className={styles.kvRow}>
                    <dt>Revenue</dt>
                    <dd>
                      {formatMoneyMinor(account!.paidMinor, account!.currency)} (
                      {formatCount(account!.paymentCount)}{" "}
                      {account!.paymentCount === 1 ? "payment" : "payments"})
                    </dd>
                  </div>
                </dl>
              </section>

              {(data.customSections ?? []).map((section) => (
                <section key={section.title} className={styles.railCard}>
                  <div className={styles.railCardHeader}>
                    <h3>{section.title}</h3>
                  </div>
                  <dl className={styles.kvList}>
                    {section.fields.map((field) => (
                      <div key={field.label} className={styles.kvRow}>
                        <dt>{field.label}</dt>
                        <dd>
                          {field.badgeTone ? (
                            <span
                              className={`${styles.badge} ${TONE_CLASS[field.badgeTone]}`}
                            >
                              {String(field.value ?? "—")}
                            </span>
                          ) : (
                            String(field.value ?? "—")
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}

              {acquisition && (
                <section className={styles.railCard}>
                  <div className={styles.railCardHeader}>
                    <h3>Acquisition</h3>
                  </div>
                  <dl className={styles.kvList}>
                    <div className={styles.kvRow}>
                      <dt>First seen</dt>
                      <dd>
                        {formatDateTimeInZone(
                          acquisition.firstSeenAt,
                          timezone,
                        )}
                      </dd>
                    </div>
                    {acquisition.timeToRegisterMs !== undefined && (
                      <div className={styles.kvRow}>
                        <dt>Time to register</dt>
                        <dd>{formatDuration(acquisition.timeToRegisterMs)}</dd>
                      </div>
                    )}
                    {acquisition.timeToPurchaseMs !== undefined && (
                      <div className={styles.kvRow}>
                        <dt>Time to purchase</dt>
                        <dd>{formatDuration(acquisition.timeToPurchaseMs)}</dd>
                      </div>
                    )}
                    {Object.entries(acquisition.firstTouchAttribution)
                      .filter(([, val]) => Boolean(val))
                      .map(([key, val]) => (
                        <div key={key} className={styles.kvRow}>
                          <dt>{formatAttributionLabel(key)}</dt>
                          <dd>
                            {onFilterAnalytics ? (
                              <button
                                type="button"
                                className={styles.filterLink}
                                onClick={() => applyFilter(key, String(val))}
                              >
                                {val} <ArrowUpRightIcon />
                              </button>
                            ) : (
                              val
                            )}
                          </dd>
                        </div>
                      ))}
                  </dl>
                </section>
              )}

              <section className={styles.railCard}>
                <div className={styles.railCardHeader}>
                  <h3>Linked browsers ({data.browsers.length})</h3>
                </div>
                {data.browsers.length === 0 ? (
                  <p className={styles.subtitle}>No browser sessions linked.</p>
                ) : (
                  data.browsers.map((visitorId) => (
                    <div key={visitorId} className={styles.browserItem}>
                      <span className={styles.mono}>{visitorId}</span>
                      {browserFilter === visitorId ? (
                        <button
                          type="button"
                          className={styles.filterLink}
                          onClick={() => setBrowserFilter(null)}
                        >
                          Clear
                        </button>
                      ) : null}
                    </div>
                  ))
                )}
              </section>
            </aside>

            <section className={styles.drawerMain} aria-label="Account activity">
              <div className={styles.drawerMainHeader}>
                <div
                  className={styles.segmented}
                  role="tablist"
                  aria-label="Profile sections"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "journey"}
                    onClick={() => setTab("journey")}
                  >
                    Journey ({(data.timelineEvents ?? []).length})
                  </button>
                  {(data.activityTabs ?? []).map((customTab) => (
                    <button
                      key={customTab.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === customTab.id}
                      onClick={() => setTab(customTab.id)}
                    >
                      {customTab.label} ({(customTab.rows ?? []).length})
                    </button>
                  ))}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "payments"}
                    onClick={() => setTab("payments")}
                  >
                    Payments ({(data.payments ?? []).length})
                  </button>
                </div>
              </div>

              {tab === "journey" ? (
                <>
                  <div className={styles.timelineFilters}>
                    <span className={styles.selectWrap}>
                      <select
                        aria-label="Filter journey events"
                        className={styles.select}
                        value={eventFilter}
                        onChange={(event) =>
                          setEventFilter(
                            event.target.value as typeof eventFilter,
                          )
                        }
                      >
                        <option value="all">All activity</option>
                        <option value="pageview">Pageviews</option>
                        <option value="goal">Goals</option>
                        <option value="payment">Payments</option>
                      </select>
                      <Icon name="down" size={14} />
                    </span>
                    <div className={styles.timelineSearchWrap}>
                      <Icon name="search" size={14} />
                      <input
                        type="search"
                        className={styles.input}
                        aria-label="Search timeline events"
                        placeholder="Search paths, goals, sources…"
                        value={eventSearch}
                        onChange={(event) => setEventSearch(event.target.value)}
                      />
                    </div>
                  </div>
                  {timelineItems.length === 0 ? (
                    <p className={styles.statusMessage}>
                      No timeline events match the current filter.
                    </p>
                  ) : (
                    <ol className={styles.timelineList}>
                      {timelineItems.map((item) => (
                        <li key={item.id} className={styles.timelineItem}>
                          <div className={styles.timelineTop}>
                            <div className={styles.timelineTitleWrap}>
                              <TimelineEventIcon kind={item.rawKind} />
                              <strong>{item.title}</strong>
                              {item.amountMinor !== undefined &&
                              item.currency ? (
                                <span
                                  className={`${styles.badge} ${styles.badgePaid}`}
                                >
                                  {formatMoneyMinor(
                                    item.amountMinor,
                                    item.currency,
                                  )}
                                </span>
                              ) : null}
                            </div>
                            <time
                              dateTime={new Date(item.at).toISOString()}
                              className={styles.subtitle}
                            >
                              {formatDateTimeInZone(item.at, timezone)}
                            </time>
                          </div>
                          {item.path ? (
                            <div className={styles.timelinePath}>
                              {item.path}
                            </div>
                          ) : null}
                          <div className={styles.timelineMeta}>
                            <span>{item.rawKind}</span>
                            <span>·</span>
                            <span>{item.source}</span>
                            {item.goalName && onFilterAnalytics ? (
                              <button
                                type="button"
                                className={styles.filterLink}
                                onClick={() =>
                                  applyFilter("goal", item.goalName!)
                                }
                              >
                                Filter this goal <ArrowUpRightIcon />
                              </button>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </>
              ) : null}

              {activeCustomTab ? (
                activeCustomTab.rows.length === 0 ? (
                  <p className={styles.statusMessage}>
                    No {activeCustomTab.label.toLowerCase()} recorded.
                  </p>
                ) : (
                  activeCustomTab.rows.map((row) => (
                    <article key={row.id} className={styles.emailCard}>
                      <div className={styles.emailHeader}>
                        <div>
                          <strong>{row.title}</strong>
                          <div className={styles.timelineMeta}>
                            {row.subtitle ? <span>{row.subtitle}</span> : null}
                            <span>·</span>
                            <span>
                              {formatDateTimeInZone(row.timestamp, timezone)}
                            </span>
                          </div>
                        </div>
                        {row.status && (
                          <span
                            className={`${styles.badge} ${
                              row.status === "sent" ||
                              row.status === "complete" ||
                              row.status === "active"
                                ? styles.badgePaid
                                : row.status === "error" ||
                                    row.status === "failed"
                                  ? styles.badgeError
                                  : styles.badgeMuted
                            }`}
                          >
                            {row.status}
                          </span>
                        )}
                      </div>
                      {row.meta && Object.keys(row.meta).length > 0 && (
                        <div className={styles.timelineMeta}>
                          {Object.entries(row.meta).map(([k, v]) => (
                            <span key={k}>
                              {k}: {v}
                            </span>
                          ))}
                        </div>
                      )}
                    </article>
                  ))
                )
              ) : null}

              {tab === "payments" ? (
                (data.payments ?? []).length === 0 ? (
                  <p className={styles.statusMessage}>
                    No payments recorded for this account.
                  </p>
                ) : (
                  (data.payments ?? []).map((payment) => (
                    <article key={payment.id} className={styles.paymentCard}>
                      <div className={styles.emailHeader}>
                        <div>
                          <strong>
                            {payment.provider} ·{" "}
                            {formatMoneyMinor(
                              payment.amountMinor,
                              payment.currency,
                            )}
                          </strong>
                          <div className={styles.timelineMeta}>
                            <span>
                              {formatDateTimeInZone(payment.occurredAt, timezone)}
                            </span>
                            <span>·</span>
                            <span className={styles.mono}>{payment.id}</span>
                          </div>
                        </div>
                        <span
                          className={`${styles.badge} ${
                            payment.status === "paid"
                              ? styles.badgePaid
                              : payment.status === "refunded"
                                ? styles.badgeError
                                : styles.badgeWarn
                          }`}
                        >
                          {payment.status}
                        </span>
                      </div>
                    </article>
                  ))
                )
              ) : null}
            </section>
          </div>
        )}
      </div>
    </dialog>
  );
}
