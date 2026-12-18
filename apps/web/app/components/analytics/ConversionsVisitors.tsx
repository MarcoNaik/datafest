"use client";

import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type {
  AnalyticsFilter,
  VisitorAccountSummary,
  VisitorJourneyDossier,
  VisitorSummaryRow,
  VisitorTimelineEvent,
} from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import { Icon } from "./Controls";
import { JourneyDrawer } from "./JourneyDrawer";
import {
  BrandTraitIcon,
  VisitorIdentity,
  formatTraitLabel,
} from "./ConversionDirectory";
import { VisitorActivity, activityWindow } from "./VisitorActivity";
import { formatDate, formatMinorMoney } from "./dashboardModel";
import { useVisitorAccountMap } from "./VisitorAccountBadge";
import type { Person360Target } from "./Person360Drawer";
import {
  VisitorAvatar,
  formatSourceLabel,
  formatSpentMoney,
  formatVisitorClock,
  formatVisitorDayHeader,
  formatVisitorStamp,
  visitorDisplayAlias,
} from "./VisitorAvatar";
import styles from "./Conversions.module.css";

const TECHNICAL_KINDS = new Set(["heartbeat", "exit"]);
const PAGE_SIZE = 25;

type VisitorCohort = "all" | "customers" | "linked" | "anonymous";

function formatPaymentLabel(
  amountMinor: number | undefined,
  currency: string,
  verb = "Paid",
) {
  if (amountMinor === undefined) return verb;
  return `${verb} ${formatMinorMoney(Math.abs(amountMinor), currency)}`;
}

const FILTERABLE_FIELDS = new Set([
  "hostname",
  "page",
  "path",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "via",
  "ref",
  "source",
  "referrer",
  "device",
  "browser",
  "os",
  "country",
]);

function ParameterTable({
  entries,
  label,
  prefix,
  onFilter,
}: {
  entries: [string, string][];
  label: string;
  prefix?: string;
  onFilter: (key: string, value: string) => void;
}) {
  return (
    <details className={styles.paramDetails}>
      <summary>{label}</summary>
      <table className={styles.paramTable}>
        <thead>
          <tr>
            <th>PARAMETER</th>
            <th>VALUE</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(([key, value]) => {
            const normalizedKey = key === "path" ? "page" : key;
            const canFilter = prefix
              ? /^[a-z0-9_-]{1,64}$/.test(key)
              : FILTERABLE_FIELDS.has(key);
            return (
              <tr key={key}>
                <td>
                  {key.startsWith("utm_") ? (
                    <span className={styles.paramKeyWithIcon}>
                      <svg
                        width={14}
                        height={14}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                      </svg>
                      <span>{key}</span>
                    </span>
                  ) : (
                    key
                  )}
                </td>
                <td>
                  {canFilter ? (
                    <button
                      type="button"
                      onClick={() =>
                        onFilter(`${prefix ?? ""}${normalizedKey}`, value)
                      }
                      title={`Filter report by ${key}`}
                    >
                      {value || "(empty)"}
                    </button>
                  ) : (
                    value || "(empty)"
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}

function Profile({
  visitor,
  linked,
  timezone,
  currency,
  onFilter,
  onOpenPerson,
}: {
  visitor: VisitorSummaryRow;
  linked?: VisitorAccountSummary | null;
  timezone: string;
  currency: string;
  onFilter: (key: string, value: string) => void;
  onOpenPerson?: (target: Person360Target) => void;
}) {
  const [copiedId, setCopiedId] = useState(false);
  const resolvedUserId = linked?.accountId ?? visitor.externalUserId;
  const displayName = linked
    ? linked.displayName || linked.email || linked.accountId
    : visitor.traitName || visitorDisplayAlias(visitor.visitorId);
  const spent = formatSpentMoney(visitor.revenueMinor, currency);
  const displaySource = formatSourceLabel(
    visitor.referrer || visitor.channel,
  );

  const copyVisitorId = () => {
    void navigator.clipboard?.writeText(visitor.visitorId).then(() => {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1600);
    });
  };

  return (
    <div className={styles.profileDetails}>
      <div className={styles.profileHeader}>
        <div className={styles.drawerAvatar}>
          <VisitorAvatar
            visitorId={visitor.visitorId}
            size={96}
            className={styles.drawerAvatarSvg}
          />
        </div>
        <h3
          className={styles.profileName}
          title={linked?.email || visitor.visitorId}
        >
          {displayName}
        </h3>
        {linked ? (
          <div className={styles.profileSubtitle}>
            {linked.displayName && linked.email && (
              <span className={styles.profileEmail}>{linked.email}</span>
            )}
            <span
              className={
                linked.segment === "paid"
                  ? styles.segmentBadgePaid
                  : styles.segmentBadgeFree
              }
            >
              {linked.segment === "paid"
                ? spent
                  ? `Paid · ${spent}`
                  : "Paid"
                : "Free"}
            </span>
          </div>
        ) : (
          <span className={styles.profileStatus}>
            {resolvedUserId ? "Account linked" : "Anonymous browser"}
          </span>
        )}
        {resolvedUserId && onOpenPerson && (
          <div className={styles.profileAccountActions}>
            <button
              type="button"
              className={styles.openAccountButton}
              onClick={() =>
                onOpenPerson({
                  accountId: resolvedUserId,
                  email: linked?.email ?? undefined,
                  visitorId: visitor.visitorId,
                })
              }
            >
              Open 360° Account
              <svg
                width={12}
                height={12}
                viewBox="0 0 16 16"
                fill="currentColor"
                aria-hidden="true"
              >
                <path
                  fillRule="evenodd"
                  d="M2 8a.75.75 0 0 1 .75-.75h8.69L8.22 4.03a.75.75 0 0 1 1.06-1.06l4.5 4.5a.75.75 0 0 1 0 1.06l-4.5 4.5a.75.75 0 0 1-1.06-1.06l3.22-3.22H2.75A.75.75 0 0 1 2 8Z"
                  clipRule="evenodd"
                />
              </svg>
            </button>
          </div>
        )}
      </div>
      <ul className={styles.profileTraitList}>
        {visitor.country ? (
          <li>
            <button
              type="button"
              className={styles.traitFilterButton}
              onClick={() => onFilter("country", visitor.country!)}
              title={`Filter by ${formatTraitLabel(visitor.country, "country")}`}
            >
              <span className={styles.traitIcon}>
                <BrandTraitIcon kind="country" value={visitor.country} />
              </span>
              <span>{formatTraitLabel(visitor.country, "country")}</span>
            </button>
          </li>
        ) : null}
        {visitor.device ? (
          <li>
            <span className={styles.traitRow}>
              <span className={styles.traitIcon}>
                <BrandTraitIcon kind="device" value={visitor.device} />
              </span>
              <span>{formatTraitLabel(visitor.device, "device")}</span>
            </span>
          </li>
        ) : null}
        {visitor.os ? (
          <li>
            <span className={styles.traitRow}>
              <span className={styles.traitIcon}>
                <BrandTraitIcon kind="os" value={visitor.os} />
              </span>
              <span>{formatTraitLabel(visitor.os, "os")}</span>
            </span>
          </li>
        ) : null}
        {visitor.browser ? (
          <li>
            <span className={styles.traitRow}>
              <span className={styles.traitIcon}>
                <BrandTraitIcon kind="browser" value={visitor.browser} />
              </span>
              <span>{formatTraitLabel(visitor.browser, "browser")}</span>
            </span>
          </li>
        ) : null}
        <li>
          <span className={styles.traitRow}>
            <span className={styles.traitIcon}>
              <BrandTraitIcon kind="referrer" value={displaySource} />
            </span>
            <span>{displaySource}</span>
          </span>
        </li>
        {spent ? (
          <li className={styles.traitMetaRow}>
            <span>Spent</span>
            <strong>{spent}</strong>
          </li>
        ) : null}
        <li className={styles.traitMetaRow}>
          <span>First seen</span>
          <span>{formatVisitorStamp(visitor.firstSeenAt, timezone)}</span>
        </li>
        <li className={styles.traitMetaRow}>
          <span>Last seen</span>
          <span>{formatVisitorStamp(visitor.lastSeenAt, timezone)}</span>
        </li>
      </ul>
      {!resolvedUserId && (
        <button
          type="button"
          className={styles.copyShortId}
          onClick={copyVisitorId}
          title={visitor.visitorId}
        >
          <span>ID · {visitor.visitorId.slice(0, 8)}…</span>
          <span>{copiedId ? "Copied" : "Copy"}</span>
        </button>
      )}
    </div>
  );
}

export function VisitorJourneyModal({
  websiteId,
  siteDomain,
  visitor,
  asOf,
  timezone,
  currency,
  onClose,
  onFilter,
  onOpenPerson,
}: {
  websiteId: string;
  siteDomain?: string;
  visitor: VisitorSummaryRow;
  asOf: number;
  timezone: string;
  currency: string;
  onClose: () => void;
  onFilter: (key: string, value: string) => void;
  onOpenPerson?: (target: Person360Target) => void;
}) {
  const client = useDashboardClient();
  const [dossier, setDossier] = useState<VisitorJourneyDossier | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [sortOrder, setSortOrder] = useState<"newest" | "oldest">("newest");
  const [showTechnical, setShowTechnical] = useState(false);
  const [eventQuery, setEventQuery] = useState("");
  const [copiedJourney, setCopiedJourney] = useState(false);
  const [activeDay, setActiveDay] = useState(() =>
    formatDate(visitor.lastSeenAt || asOf, timezone),
  );
  const [calendarDay, setCalendarDay] = useState(() =>
    formatDate(visitor.lastSeenAt || asOf, timezone),
  );
  const [focusDay, setFocusDay] = useState<{ date: string } | null>(null);
  const timelineElement = useRef<HTMLOListElement>(null);
  const followTimeline = useRef(true);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    void client.getVisitorJourney(websiteId, visitor.visitorId).then(
      (res) => {
        if (!current) return;
        setDossier(res);
        setLoading(false);
      },
      (err) => {
        if (!current) return;
        setError(
          err instanceof Error ? err.message : "Could not load event history.",
        );
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [client, websiteId, visitor.visitorId, retry]);

  const rawEvents = dossier?.timeline.events ?? [];
  const loweredEventQuery = eventQuery.trim().toLowerCase();
  const technicalHidden = !showTechnical && !loweredEventQuery;

  const filteredEvents = rawEvents.filter((ev) => {
    if (technicalHidden && TECHNICAL_KINDS.has(ev.kind)) return false;
    if (!loweredEventQuery) return true;
    return [
      ev.kind,
      ev.name,
      ev.path,
      ev.hostname,
      ev.referrer,
      ev.channel,
      ...Object.entries(ev.metadata ?? {}).flat(),
    ].some((val) => val?.toLowerCase().includes(loweredEventQuery));
  });

  const orderedEvents = [...filteredEvents].sort((a, b) =>
    sortOrder === "oldest"
      ? a.occurredAt - b.occurredAt
      : b.occurredAt - a.occurredAt,
  );

  const groupedDays: {
    day: string;
    label: string;
    items: VisitorTimelineEvent[];
  }[] = [];
  for (const ev of orderedEvents) {
    const day = formatDate(ev.occurredAt, timezone);
    const prev = groupedDays.at(-1);
    if (prev && prev.day === day) prev.items.push(ev);
    else {
      groupedDays.push({
        day,
        label: formatVisitorDayHeader(ev.occurredAt, timezone),
        items: [ev],
      });
    }
  }

  useEffect(() => {
    const list = timelineElement.current;
    if (!list || !groupedDays.length) return;
    const visibleItems = new Set<Element>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visibleItems.add(entry.target);
          else visibleItems.delete(entry.target);
        }
        const first = [...list.children].find((item) => visibleItems.has(item));
        if (first instanceof HTMLElement && first.dataset.day) {
          const date = first.dataset.day;
          setActiveDay(date);
          if (!followTimeline.current) return;
          setCalendarDay((anchor) => {
            const period = activityWindow(anchor);
            return date < period.start || date > period.end ? date : anchor;
          });
        }
      },
      { root: list, threshold: 0 },
    );
    for (const item of list.children) {
      if (item instanceof HTMLElement && item.dataset.day) {
        observer.observe(item);
      }
    }
    return () => observer.disconnect();
  }, [groupedDays.length, sortOrder, showTechnical, eventQuery]);

  const pickDay = (date: string) => {
    setFocusDay(null);
    setActiveDay(date);
    setEventQuery("");
    const target = timelineElement.current?.querySelector<HTMLElement>(
      `[data-day="${date}"]`,
    );
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const filterFromDrawer = (key: string, value: string) => {
    onClose();
    onFilter(key, value);
  };

  const copySummary = () => {
    const lines = [
      `Visitor: ${visitorDisplayAlias(visitor.visitorId)}`,
      ...groupedDays.flatMap((group) => [
        "",
        group.label,
        ...group.items.map((ev) => {
          const clock = formatVisitorClock(ev.occurredAt, timezone);
          if (ev.kind === "capture") {
            return `- ${clock} · ${formatPaymentLabel(ev.siteAmountMinor ?? ev.amountMinor, ev.siteCurrency ?? ev.currency ?? currency)}`;
          }
          if (ev.kind === "refund") {
            return `- ${clock} · ${formatPaymentLabel(ev.siteAmountMinor ?? ev.amountMinor, ev.siteCurrency ?? ev.currency ?? currency, "Refunded")}`;
          }
          if (ev.kind === "goal") {
            return `- ${clock} · Triggered event: ${ev.name ?? "goal"}`;
          }
          if (ev.kind === "pageview") {
            return `- ${clock} · Viewed page ${ev.path || "/"}`;
          }
          return `- ${clock} · ${ev.kind} ${ev.path || ""}`.trim();
        }),
      ]),
    ];
    void navigator.clipboard?.writeText(lines.join("\n")).then(() => {
      setCopiedJourney(true);
      window.setTimeout(() => setCopiedJourney(false), 1800);
    });
  };

  const resolvedVisitor = dossier?.visitor ?? visitor;
  const technicalCount = rawEvents.filter((ev) =>
    TECHNICAL_KINDS.has(ev.kind),
  ).length;
  const firstPageviewKey = [...rawEvents]
    .filter((ev) => ev.kind === "pageview")
    .sort((a, b) => a.occurredAt - b.occurredAt)[0]?.eventKey;

  return (
    <JourneyDrawer
      close={onClose}
      profile={
        <Profile
          visitor={resolvedVisitor}
          linked={dossier?.account}
          timezone={timezone}
          currency={currency}
          onFilter={filterFromDrawer}
          onOpenPerson={onOpenPerson}
        />
      }
      activity={
        <VisitorActivity
          key={visitor.visitorId}
          websiteId={websiteId}
          visitorId={visitor.visitorId}
          asOf={asOf}
          timezone={timezone}
          focusDay={focusDay}
          anchor={calendarDay}
          activeDay={activeDay}
          onDay={pickDay}
          onAnchor={(date) => {
            followTimeline.current = false;
            setFocusDay(null);
            setCalendarDay(date);
          }}
        />
      }
    >
      {error ? (
        <div role="alert" className={styles.warning}>
          {error}{" "}
          <button
            type="button"
            className={styles.textButton}
            onClick={() => setRetry(retry + 1)}
          >
            Retry timeline
          </button>
        </div>
      ) : null}
      {loading ? (
        <p role="status" className={styles.muted}>
          Loading event history…
        </p>
      ) : (
        <>
          <div className={styles.timelineToolbar}>
            <button
              type="button"
              className={styles.timelineActionBtn}
              onClick={() =>
                setSortOrder((order) =>
                  order === "newest" ? "oldest" : "newest",
                )
              }
            >
              <svg
                width={12}
                height={12}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m21 16-4 4-4-4" />
                <path d="M17 20V4" />
                <path d="m3 8 4-4 4 4" />
                <path d="M7 4v16" />
              </svg>
              {sortOrder === "newest" ? "OLDEST FIRST" : "NEWEST FIRST"}
            </button>
            <button
              type="button"
              className={styles.timelineActionBtn}
              onClick={copySummary}
            >
              {copiedJourney ? (
                <svg
                  width={12}
                  height={12}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              ) : (
                <svg
                  width={12}
                  height={12}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                  <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                </svg>
              )}
              {copiedJourney ? "COPIED" : "COPY"}
            </button>
            <label className={styles.timelineSearch}>
              <svg
                width={16}
                height={16}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <input
                type="search"
                aria-label="Search timeline events"
                placeholder="Search events"
                value={eventQuery}
                onChange={(event) => setEventQuery(event.target.value)}
              />
            </label>
          </div>
          <ol
            ref={timelineElement}
            onScroll={() => {
              followTimeline.current = true;
            }}
            className={styles.timeline}
            aria-label="Visitor event timeline"
          >
            {groupedDays.map((group) => (
              <Fragment key={group.day}>
                <li
                  className={styles.timelineDayHeader}
                  role="presentation"
                >
                  <span>{group.label}</span>
                </li>
                {group.items.map((ev) => {
                  const isPayment = ev.kind === "capture";
                  const isRefund = ev.kind === "refund";
                  const isGoal = ev.kind === "goal";
                  const isEntry =
                    ev.kind === "pageview" && ev.eventKey === firstPageviewKey;
                  const isTechnical = TECHNICAL_KINDS.has(ev.kind);
                  const refSource = isEntry
                    ? formatSourceLabel(ev.referrer || ev.channel)
                    : "";
                  const hostLabel = ev.hostname || siteDomain || "this site";
                  const pathLabel = ev.path || "/";
                  const metadataEntries = Object.entries(ev.metadata ?? {});

                  return (
                    <li
                      key={ev.eventKey}
                      className={
                        isPayment
                          ? styles.timelinePayment
                          : isTechnical
                            ? styles.timelineTechnical
                            : undefined
                      }
                      data-day={group.day}
                    >
                      {isEntry ? (
                        <span
                          className={styles.timelineEntryIcon}
                          aria-hidden="true"
                        >
                          <BrandTraitIcon kind="referrer" value={refSource} />
                        </span>
                      ) : isPayment || isRefund ? (
                        <span
                          className={styles.timelineDotPayment}
                          aria-hidden="true"
                        />
                      ) : isGoal ? (
                        <span
                          className={styles.timelineGoalIcon}
                          aria-hidden="true"
                        >
                          <svg
                            width={16}
                            height={16}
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
                      ) : ev.kind === "pageview" ? (
                        <span
                          className={styles.timelineEventIcon}
                          aria-hidden="true"
                        >
                          <svg
                            width={16}
                            height={16}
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
                      ) : (
                        <span
                          className={styles.timelineDot}
                          aria-hidden="true"
                        />
                      )}
                      <div className={styles.timelineRow}>
                        <div className={styles.timelineBody}>
                          {isPayment ? (
                            <strong className={styles.paymentTitle}>
                              {formatPaymentLabel(
                                ev.siteAmountMinor ?? ev.amountMinor,
                                ev.siteCurrency ?? ev.currency ?? currency,
                              )}
                            </strong>
                          ) : isRefund ? (
                            <strong>
                              {formatPaymentLabel(
                                ev.siteAmountMinor ?? ev.amountMinor,
                                ev.siteCurrency ?? ev.currency ?? currency,
                                "Refunded",
                              )}
                            </strong>
                          ) : isGoal ? (
                            <span className={styles.goalLine}>
                              <span>
                                Triggered event:{" "}
                                <strong>{ev.name ?? "goal"}</strong>
                              </span>
                              {ev.name ? (
                                <button
                                  type="button"
                                  className={styles.inlineFilterBtn}
                                  onClick={() =>
                                    filterFromDrawer("goal", ev.name!)
                                  }
                                  title={`Filter report by ${ev.name}`}
                                >
                                  Filter
                                  <svg
                                    width={12}
                                    height={12}
                                    viewBox="0 0 16 16"
                                    fill="currentColor"
                                    aria-hidden="true"
                                  >
                                    <path
                                      fillRule="evenodd"
                                      d="M4.22 11.78a.75.75 0 0 1 0-1.06L9.44 5.5H5.75a.75.75 0 0 1 0-1.5h5.5a.75.75 0 0 1 .75.75v5.5a.75.75 0 0 1-1.5 0V6.56l-5.22 5.22a.75.75 0 0 1-1.06 0Z"
                                      clipRule="evenodd"
                                    />
                                  </svg>
                                </button>
                              ) : null}
                            </span>
                          ) : isEntry ? (
                            <span>
                              Found <strong>{hostLabel}</strong> via referrer{" "}
                              <strong>{refSource}</strong>
                              {pathLabel !== "/" ? (
                                <>
                                  {" "}
                                  on{" "}
                                  <code className={styles.pathCode}>
                                    {pathLabel}
                                  </code>
                                </>
                              ) : null}
                            </span>
                          ) : ev.kind === "pageview" ? (
                            <span>
                              Viewed page{" "}
                              <code className={styles.pathCode}>
                                {ev.hostname &&
                                siteDomain &&
                                ev.hostname.replace(/^www\./, "") !==
                                  siteDomain.replace(/^www\./, "")
                                  ? `${ev.hostname}${pathLabel}`
                                  : pathLabel}
                              </code>
                            </span>
                          ) : (
                            <span>
                              {ev.kind === "heartbeat"
                                ? "Heartbeat"
                                : ev.kind === "exit"
                                  ? "Page exit"
                                  : ev.name ?? ev.kind}
                              {ev.path ? (
                                <>
                                  {" "}
                                  <code className={styles.pathCode}>
                                    {ev.path}
                                  </code>
                                </>
                              ) : null}
                            </span>
                          )}
                          {metadataEntries.length > 0 ? (
                            <ParameterTable
                              entries={metadataEntries}
                              prefix="metadata."
                              label={`(${metadataEntries.length}) ${metadataEntries.length === 1 ? "parameter" : "parameters"}`}
                              onFilter={filterFromDrawer}
                            />
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className={styles.timelineClockBtn}
                          onClick={() => {
                            setActiveDay(group.day);
                            setCalendarDay(group.day);
                            setFocusDay({ date: group.day });
                          }}
                          title="Locate day in activity heatmap"
                        >
                          <time
                            className={styles.timelineClock}
                            dateTime={new Date(ev.occurredAt).toISOString()}
                          >
                            {formatVisitorClock(ev.occurredAt, timezone)}
                          </time>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </Fragment>
            ))}
            {!groupedDays.length && (
              <li className={styles.empty}>No matching events.</li>
            )}
          </ol>
          {technicalCount > 0 && (
            <div className={styles.timelineFooter}>
              <button
                type="button"
                className={styles.timelineTechToggle}
                onClick={() => setShowTechnical(!showTechnical)}
              >
                {showTechnical
                  ? `Hide technical (${technicalCount})`
                  : `Show technical (${technicalCount})`}
              </button>
            </div>
          )}
        </>
      )}
    </JourneyDrawer>
  );
}

export function ConversionVisitors({
  websiteId,
  active,
  toolbar,
  startAt,
  endAtExclusive,
  timezone,
  currency,
  filters,
  asOf,
  onSelect,
  onOpenPerson,
  viewSwitcher,
}: {
  websiteId: string;
  active: boolean;
  toolbar: HTMLDivElement | null;
  startAt: number;
  endAtExclusive: number;
  timezone: string;
  currency: string;
  filters?: AnalyticsFilter[];
  asOf: number;
  onSelect: (visitor: VisitorSummaryRow) => void;
  onOpenPerson?: (target: Person360Target) => void;
  viewSwitcher?: ReactNode;
}) {
  const client = useDashboardClient();
  const [scope, setScope] = useState<"report" | "directory">("report");
  const [cohort, setCohort] = useState<VisitorCohort>("all");
  const [query, setQuery] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const [rows, setRows] = useState<VisitorSummaryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (query.trim() === appliedSearch) return;
    const timer = window.setTimeout(() => {
      setAppliedSearch(query.trim());
      setPage(0);
    }, 350);
    return () => clearTimeout(timer);
  }, [query, appliedSearch]);

  const filterKey = JSON.stringify(filters ?? []);

  useEffect(() => {
    if (!active || !websiteId) return;
    let current = true;
    setLoading(true);
    setError("");
    void client
      .listVisitors(websiteId, {
        websiteId,
        startAt: scope === "report" ? startAt : undefined,
        endAtExclusive: scope === "report" ? endAtExclusive : undefined,
        timezone,
        currency,
        filters: scope === "report" ? filters : undefined,
        isCustomer: cohort === "customers" ? true : undefined,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        asOf,
      })
      .then(
        (res) => {
          if (!current) return;
          setRows(res.rows);
          setTotal(res.total);
          setLoading(false);
        },
        (err) => {
          if (!current) return;
          setError(
            err instanceof Error
              ? err.message
              : "Could not load this visitor page.",
          );
          setLoading(false);
        },
      );
    return () => {
      current = false;
    };
  }, [
    client,
    websiteId,
    active,
    scope,
    cohort,
    startAt,
    endAtExclusive,
    timezone,
    currency,
    filterKey,
    page,
    asOf,
    retry,
    filters,
  ]);

  const accountMap = useVisitorAccountMap(
    websiteId,
    rows.map((v) => v.visitorId),
  );

  const visible = rows.filter((visitor) => {
    const linked = accountMap?.[visitor.visitorId];
    const hasLinked = Boolean(linked || visitor.externalUserId);
    if (cohort === "linked" && !hasLinked) return false;
    if (cohort === "anonymous" && hasLinked) return false;
    if (!appliedSearch) return true;
    const term = appliedSearch.toLowerCase();
    return [
      visitor.visitorId,
      visitorDisplayAlias(visitor.visitorId),
      visitor.referrer,
      visitor.channel,
      visitor.country,
      visitor.traitName,
      visitor.externalUserId,
      linked?.displayName,
      linked?.email,
    ].some((val) => val?.toLowerCase().includes(term));
  });

  const selectControls = (
    <div className={styles.visitorControls}>
      <label className={styles.formLabel}>
        Visitor scope
        <select
          className={styles.field}
          value={scope}
          onChange={(event) => {
            setScope(event.target.value as "report" | "directory");
            setPage(0);
          }}
        >
          <option value="report">Selected report · visitors</option>
          <option value="directory">Known visitor directory</option>
        </select>
      </label>
      <label className={styles.formLabel}>
        Account cohort
        <select
          className={styles.field}
          value={cohort}
          onChange={(event) => {
            setCohort(event.target.value as VisitorCohort);
            setPage(0);
          }}
        >
          <option value="all">All visitors</option>
          <option value="customers">Customers</option>
          <option value="linked">Account linked</option>
          <option value="anonymous">Anonymous</option>
        </select>
      </label>
    </div>
  );

  return (
    <>
      {active &&
        toolbar &&
        createPortal(
          <>
            <form
              role="search"
              className={styles.journeySearch}
              onSubmit={(event) => {
                event.preventDefault();
                setAppliedSearch(query.trim());
                setPage(0);
              }}
            >
              <Icon name="search" size={14} />
              <input
                type="search"
                aria-label="Search visitors"
                placeholder="Search"
                maxLength={128}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </form>
            <details className={styles.directoryFilters}>
              <summary
                className={styles.toolButton}
                aria-label="Visitor filters"
                title="Visitor filters"
              >
                <Icon name="sliders" size={15} />
              </summary>
              <div>
                {viewSwitcher}
                {selectControls}
                <p>
                  {scope === "report"
                    ? "Visitors observed during the selected report range."
                    : "All tracked visitors across your site history."}
                </p>
              </div>
            </details>
          </>,
          toolbar,
        )}
      {error ? (
        <p role="alert" className={styles.warning}>
          {error}{" "}
          <button
            type="button"
            className={styles.textButton}
            onClick={() => setRetry((count) => count + 1)}
          >
            Retry visitors
          </button>
        </p>
      ) : null}
      {loading ? (
        <p role="status" className={styles.muted}>
          Loading visitors…
        </p>
      ) : null}
      {!visible.length && !loading && !error ? (
        <p className={styles.empty}>
          You have no visitors matching this selection.
        </p>
      ) : null}
      <div
        className={styles.journeyScroll}
        role="region"
        aria-label="Visitor directory"
        tabIndex={0}
      >
        <table className={styles.journeyTable} data-users="" data-scope={scope}>
          <thead>
            <tr>
              <th>Visitor</th>
              <th>Source</th>
              {scope === "report" && <th>Spent</th>}
              <th>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((visitor) => {
              const linked = accountMap?.[visitor.visitorId];
              const displaySource = formatSourceLabel(
                visitor.referrer || visitor.channel,
              );
              const spent = formatSpentMoney(visitor.revenueMinor, currency);
              return (
                <tr
                  key={visitor.visitorId}
                  data-visitor-id={visitor.visitorId}
                  onClick={(event) => {
                    if ((event.target as Element).closest("button, a")) return;
                    event.currentTarget
                      .querySelector("button")
                      ?.focus({ preventScroll: true });
                    onSelect(visitor);
                  }}
                >
                  <td data-col="visitor">
                    <VisitorIdentity
                      row={visitor}
                      linked={linked}
                      customer={
                        visitor.paymentsCount > 0 ||
                        visitor.revenueMinor > 0 ||
                        linked?.segment === "paid"
                      }
                      onSelect={() => onSelect(visitor)}
                      onOpenPerson={onOpenPerson}
                    />
                  </td>
                  <td data-col="source">
                    <span
                      className={styles.journeySource}
                      title={
                        visitor.referrer ?? visitor.channel ?? displaySource
                      }
                    >
                      <BrandTraitIcon kind="referrer" value={displaySource} />
                      <span className={styles.sourceText}>{displaySource}</span>
                    </span>
                  </td>
                  {scope === "report" && (
                    <td data-col="spent" className={!spent ? styles.mutedDash : undefined}>
                      {spent ?? "-"}
                    </td>
                  )}
                  <td data-col="last-seen">
                    <time dateTime={new Date(visitor.lastSeenAt).toISOString()}>
                      {formatVisitorStamp(visitor.lastSeenAt, timezone)}
                    </time>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {total > PAGE_SIZE && (
        <div className={styles.loadMoreBar}>
          <button
            type="button"
            className={styles.ghostButton}
            disabled={loading || page === 0}
            onClick={() => setPage(page - 1)}
          >
            Previous visitors
          </button>
          <span className={styles.pageMeta}>Page {page + 1}</span>
          <button
            type="button"
            className={styles.ghostButton}
            disabled={loading || (page + 1) * PAGE_SIZE >= total}
            onClick={() => setPage(page + 1)}
          >
            Next visitors
          </button>
        </div>
      )}
    </>
  );
}
