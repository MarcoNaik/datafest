"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type {
  AnalyticsFilter,
  ExploreRequest,
  VisitorAccountSummary,
  VisitorSummaryRow,
} from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import { downloadText, toCSV } from "./dashboardModel";
import { BreakdownIcon, breakdownLabel } from "./BreakdownValue";
import { Icon } from "./Controls";
import { useVisitorAccountMap } from "./VisitorAccountBadge";
import type { Person360Target } from "./Person360Drawer";
import {
  VisitorAvatar,
  formatSourceLabel,
  formatSpentMoney,
  formatVisitorStamp,
  visitorDisplayAlias,
} from "./VisitorAvatar";
import styles from "./Conversions.module.css";

const PAGE_SIZE = 25;
const counts = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const goalName = (name: string) => (name === "@payment" ? "Payment" : name);

function renderGoalName(name: string) {
  if (name === "@payment") {
    return (
      <span className={styles.goalPaymentLabel}>
        <svg
          className={styles.goalPaymentIcon}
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
          <circle cx="12" cy="12" r="10" />
          <path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" />
          <path d="M12 18V6" />
        </svg>
        Payment
      </span>
    );
  }
  return name;
}

export function formatTraitLabel(value: string, kind: string) {
  const text = breakdownLabel(value, kind);
  if (kind === "device" && text && text !== "Unknown") {
    return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
  }
  return text;
}

export function BrandTraitIcon({
  kind,
  value = "",
}: {
  kind: string;
  value?: string;
}) {
  const gradId = useId().replaceAll(":", "");
  const v = value.toLowerCase().trim();
  const brand = v.replace(/^https?:\/\/(?:www\.)?|^www\./, "").split("/")[0];

  if (kind === "country") {
    return (
      <span className={styles.countryFlag} aria-hidden="true">
        <BreakdownIcon kind="country" value={value} />
      </span>
    );
  }

  if (kind === "referrer") {
    if (!brand || /^(?:direct|none|\(direct\)|direct\/none|—|-)$/.test(v)) {
      return (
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
          className={styles.sourceLinkIcon}
        >
          <path d="M9 17H7A5 5 0 0 1 7 7h2" />
          <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
          <line x1="8" x2="16" y1="12" y2="12" />
        </svg>
      );
    }
    if (/^(?:x|x\.com|t\.co|twitter|twitter\.com)$/.test(brand)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <path
            fill="currentColor"
            d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"
          />
        </svg>
      );
    }
  }

  if (kind === "browser" || kind === "referrer") {
    if (/instagram/.test(brand) || brand === "ig") {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <defs>
            <linearGradient
              id={`ig-${gradId}`}
              x1="0%"
              y1="100%"
              x2="100%"
              y2="0%"
            >
              <stop offset="0%" stopColor="#feda75" />
              <stop offset="30%" stopColor="#fa7e1e" />
              <stop offset="60%" stopColor="#d62976" />
              <stop offset="85%" stopColor="#962fbf" />
              <stop offset="100%" stopColor="#4f5bd5" />
            </linearGradient>
          </defs>
          <rect
            x="2"
            y="2"
            width="20"
            height="20"
            rx="5.5"
            fill={`url(#ig-${gradId})`}
          />
          <circle
            cx="12"
            cy="12"
            r="4.2"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.9"
          />
          <circle cx="17.2" cy="6.8" r="1.3" fill="#ffffff" />
        </svg>
      );
    }
    if (/facebook|^fb$/.test(brand)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <circle cx="12" cy="12" r="11" fill="#1877f2" />
          <path
            fill="#ffffff"
            d="M13.5 23v-8.8h2.9l.45-3.4H13.5V8.6c0-1 .28-1.65 1.7-1.65h1.8V3.9c-.3-.04-1.36-.14-2.6-.14-2.58 0-4.35 1.57-4.35 4.46v2.58H7.1v3.4h2.95V23h3.45Z"
          />
        </svg>
      );
    }
    if (
      /^google(?:\.[a-z]{2,}(?:\.[a-z]{2,})?)?$/.test(brand) ||
      (kind === "referrer" && brand === "google")
    ) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <path
            fill="#4285f4"
            d="M21.6 12.2c0-.7-.1-1.4-.2-2.1H12v4h5.4c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.4Z"
          />
          <path
            fill="#34a853"
            d="M12 22c2.7 0 5-1 6.6-2.4l-3.2-2.5c-.9.6-2 .9-3.4.9-2.6 0-4.8-1.7-5.6-4H3.1v2.6C4.8 19.9 8.1 22 12 22Z"
          />
          <path
            fill="#fbbc05"
            d="M6.4 14a6 6 0 0 1 0-4V7.4H3.1a10 10 0 0 0 0 9.2Z"
          />
          <path
            fill="#ea4335"
            d="M12 6c1.5 0 2.8.5 3.8 1.5l2.8-2.8A9.7 9.7 0 0 0 12 2c-3.9 0-7.2 2.1-8.9 5.4L6.4 10c.8-2.3 3-4 5.6-4Z"
          />
        </svg>
      );
    }
    if (/youtube|youtu\.be/.test(brand)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <rect x="1" y="4" width="22" height="16" rx="5" fill="#ff0000" />
          <path fill="#ffffff" d="M10 8.5v7l6-3.5-6-3.5Z" />
        </svg>
      );
    }
    if (/linkedin|lnkd\.in/.test(brand)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <rect x="2" y="2" width="20" height="20" rx="4" fill="#0a66c2" />
          <path
            fill="#ffffff"
            d="M7.6 10v7.5H5.2V10h2.4Zm-.1-2.5a1.3 1.3 0 1 1-2.6 0 1.3 1.3 0 0 1 2.6 0ZM18.8 13.1v4.4h-2.4v-4.1c0-1-.35-1.7-1.25-1.7-.7 0-1.1.47-1.28.92-.06.16-.08.38-.08.6v4.28h-2.4s.03-6.95 0-7.5h2.4v1.06c.32-.5.9-1.22 2.18-1.22 1.6 0 2.83 1.04 2.83 3.26Z"
          />
        </svg>
      );
    }
  }

  if (kind === "browser") {
    if (/chrome|chromium/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <path
            fill="#ea4335"
            d="M12 2a10 10 0 0 1 8.94 5.5H12a4.5 4.5 0 0 0-3.9 2.25L4.18 5.8A10 10 0 0 1 12 2Z"
          />
          <path
            fill="#34a853"
            d="M4.18 5.8 8.1 12.6A4.5 4.5 0 0 0 12 16.5c.73 0 1.41-.18 2.02-.48l-3.44 5.95A10 10 0 0 1 4.18 5.8Z"
          />
          <path
            fill="#fbbc05"
            d="M12 7.5h8.94a10 10 0 0 1-10.36 14.47l3.44-5.95A4.5 4.5 0 0 0 12 7.5Z"
          />
          <circle cx="12" cy="12" r="4.6" fill="#ffffff" />
          <circle cx="12" cy="12" r="3.6" fill="#4285f4" />
        </svg>
      );
    }
    if (/safari/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <circle cx="12" cy="12" r="10.5" fill="#1b9bf0" />
          <circle
            cx="12"
            cy="12"
            r="8.8"
            fill="none"
            stroke="rgba(255,255,255,0.45)"
            strokeWidth="1"
            strokeDasharray="1.5 2.4"
          />
          <polygon points="12,12 16.8,7.2 13.7,13.7" fill="#ff3b30" />
          <polygon points="12,12 7.2,16.8 10.3,10.3" fill="#ffffff" />
          <circle cx="12" cy="12" r="1.2" fill="#ffffff" />
        </svg>
      );
    }
    if (/firefox/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <circle cx="12" cy="12" r="10" fill="#ff7139" />
          <path
            fill="#ff9500"
            d="M12 2c4.4 0 8.2 2.9 9.5 6.9-1.2-2.2-3.7-3.4-6.4-2.8-2.9.6-4.7 3.3-4.3 6.2.4 2.7 2.8 4.7 5.5 4.5 1.8-.1 3.3-1 4.2-2.3A10 10 0 0 1 2 12C2 6.5 6.5 2 12 2Z"
          />
          <circle cx="12.6" cy="12.4" r="4.6" fill="#592acb" />
          <circle cx="13.4" cy="11.6" r="2.6" fill="#0060df" />
        </svg>
      );
    }
    if (/edge/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <circle cx="12" cy="12" r="10" fill="#0078d4" />
          <path
            fill="#30c9b0"
            d="M12 2a10 10 0 0 1 9.6 7.2c-1.8-1.7-4.5-2.2-7-1.4-2.6.8-4.5 3.1-4.8 5.8-.3 2.5.9 4.9 3 6.2A10 10 0 0 1 12 2Z"
          />
          <circle cx="13.5" cy="14" r="3.4" fill="#1b4d89" />
        </svg>
      );
    }
    if (/samsung/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <circle cx="12" cy="12" r="10" fill="#6d5dfc" />
          <ellipse
            cx="12"
            cy="12"
            rx="9"
            ry="3.4"
            transform="rotate(-24 12 12)"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.9"
          />
        </svg>
      );
    }
    if (/opera/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <circle cx="12" cy="12" r="10" fill="#ff1b2d" />
          <ellipse cx="12" cy="12" rx="3.8" ry="6.2" fill="#262626" />
        </svg>
      );
    }
    if (/webkit/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <circle cx="12" cy="12" r="10" fill="#0ea5e9" />
          <polygon points="12,5 15,12 12,19 9,12" fill="#facc15" />
        </svg>
      );
    }
  }

  if (kind === "os") {
    if (/android/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <path
            fill="#a4c639"
            d="M6 12.5a6 6 0 0 1 12 0v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 18.5v-6Z"
          />
          <path
            stroke="#a4c639"
            strokeWidth="1.8"
            strokeLinecap="round"
            d="m8.2 7.2-1.8-2.7m9.4 2.7 1.8-2.7"
          />
          <circle cx="9.6" cy="11.2" r="1" fill="#1f1f1f" />
          <circle cx="14.4" cy="11.2" r="1" fill="#1f1f1f" />
        </svg>
      );
    }
    if (/ios|mac|apple/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <path
            fill="light-dark(#262626, #f0efee)"
            d="M15.4 3.2c.2 1.5-.8 3-2.3 3.4-.3-1.4.8-3 2.3-3.4Zm3.2 13.7c-.5 1.2-1.1 2.3-2 3.3-.8.9-1.6 1.2-2.6 1.2-.9 0-1.6-.4-2.6-.4-1 0-1.7.4-2.6.4-1 0-1.8-.4-2.6-1.3-1.6-1.8-2.8-5.1-2.8-8.1 0-3.1 1.9-4.8 3.9-4.8 1.1 0 2.1.6 2.9.6.8 0 1.9-.7 3.2-.6.6 0 2.2.2 3.2 1.7-2.8 1.6-2.3 5.5.5 6.6-.2.5-.3.9-.5 1.4Z"
          />
        </svg>
      );
    }
    if (/windows/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <path
            fill="#00a4ef"
            d="M3 5.4 11.2 4.3v7.2H3V5.4Zm9.3-1.3L21 3v8.5h-8.7V4.1ZM3 12.5h8.2v7.2L3 18.6v-6.1Zm9.3 0H21V21l-8.7-1.1v-7.4Z"
          />
        </svg>
      );
    }
  }

  if (kind === "device") {
    if (/mobile|phone/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <rect x="6" y="2.5" width="12" height="19" rx="2.5" fill="#94a3b8" />
          <rect x="7.5" y="4.5" width="9" height="13.5" rx="1" fill="#7cb8f7" />
          <circle cx="12" cy="19.6" r="0.8" fill="#1f1f1f" />
        </svg>
      );
    }
    if (/tablet/.test(v)) {
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
          <rect x="4" y="2.5" width="16" height="19" rx="2.2" fill="#94a3b8" />
          <rect x="5.8" y="4.5" width="12.4" height="13.5" rx="0.8" fill="#7cb8f7" />
          <circle cx="12" cy="19.6" r="0.8" fill="#1f1f1f" />
        </svg>
      );
    }
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.brandIcon}>
        <rect x="2.5" y="3.5" width="19" height="13" rx="2" fill="#94a3b8" />
        <rect x="4" y="5" width="16" height="10" rx="1" fill="#7cb8f7" />
        <path
          fill="#94a3b8"
          d="M9.5 16.5h5v2.5h2.5v1.5h-10V19h2.5v-2.5Z"
        />
      </svg>
    );
  }

  if (kind === "referrer") {
    return (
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
        className={styles.sourceLinkIcon}
      >
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
    );
  }

  return <BreakdownIcon kind={kind} value={value} />;
}

function progressDotCount(row: VisitorSummaryRow, goal: string) {
  const paid =
    goal === "@payment" || row.paymentsCount > 0 || row.revenueMinor > 0;
  let score = 1;
  if (row.firstSeenAt > 0) score += 1;
  if (row.referrer || row.channel) score += 1;
  if (row.lastSeenAt - row.firstSeenAt >= 60_000) score += 1;
  if (paid) score += 3;
  return Math.max(1, Math.min(7, score));
}

function duration(ms: number) {
  for (const [singular, plural, size] of [
    ["a month", "months", 2_592_000_000],
    ["a day", "days", 86_400_000],
    ["an hour", "hours", 3_600_000],
    ["a minute", "minutes", 60_000],
    ["a second", "seconds", 1000],
  ] as const) {
    const count = Math.floor(ms / size);
    if (count > 0) return count === 1 ? singular : `${count} ${plural}`;
  }
  return "Under a second";
}

function JourneyGoalPicker({
  goals,
  selected,
  choose,
}: {
  goals: { name: string; completions: number | null }[];
  selected: string;
  choose: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();

  const choices = [...goals];
  if (!choices.some((item) => item.name === "@payment")) {
    choices.push({ name: "@payment", completions: 0 });
  }
  choices.sort(
    (a, b) =>
      (b.completions ?? -1) - (a.completions ?? -1) ||
      a.name.localeCompare(b.name),
  );
  const visible = choices.filter((item) =>
    goalName(item.name).toLowerCase().includes(query.toLowerCase().trim()),
  );

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    function outside(event: PointerEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const buttons = Array.from(
      container.current?.querySelectorAll<HTMLButtonElement>("[data-choice]") ??
        [],
    );
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      index === -1
        ? event.key === "ArrowDown"
          ? 0
          : buttons.length - 1
        : (index +
            (event.key === "ArrowDown" ? 1 : -1) +
            buttons.length) %
          buttons.length;
    buttons[next].focus();
  }

  const selectedCount = choices.find((item) => item.name === selected)?.completions;

  return (
    <div
      ref={container}
      className={styles.journeyPicker}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        ref={trigger}
        className={styles.goalTrigger}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          setQuery("");
          setOpen(!open);
        }}
      >
        <span>Goal:</span>{" "}
        <strong title={goalName(selected)}>{renderGoalName(selected)}</strong>
        {selectedCount != null && <span>{counts.format(selectedCount)}</span>}
        <svg
          className={styles.goalTriggerChevron}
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
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div id={id} className={styles.goalMenu} onKeyDown={navigate}>
          <label className={styles.journeySearch}>
            <Icon name="search" size={14} />
            <input
              ref={search}
              type="search"
              aria-label="Search goals"
              placeholder="Search goals…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className={styles.goalOptions}>
            {visible.map((item) => (
              <button
                key={item.name}
                type="button"
                data-choice=""
                aria-pressed={item.name === selected}
                onClick={() => {
                  choose(item.name);
                  close();
                }}
              >
                <span title={goalName(item.name)}>
                  {renderGoalName(item.name)}
                </span>
                {item.completions !== null && (
                  <small>{counts.format(item.completions)}</small>
                )}
              </button>
            ))}
            {!visible.length && <p>No matching goals.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

export function VisitorIdentity({
  row,
  customer,
  onSelect,
  linked,
  onOpenPerson,
}: {
  row: Pick<
    VisitorSummaryRow,
    "visitorId" | "country" | "browser" | "os" | "device" | "traitName"
  >;
  customer: boolean;
  onSelect: () => void;
  linked?: VisitorAccountSummary;
  onOpenPerson?: (target: Person360Target) => void;
}) {
  const headline = linked
    ? linked.displayName || linked.email || linked.accountId
    : row.traitName || visitorDisplayAlias(row.visitorId);

  return (
    <div className={styles.journeyVisitor}>
      <span className={styles.journeyAvatar} aria-hidden="true">
        <VisitorAvatar visitorId={row.visitorId} size={48} />
      </span>
      <span className={styles.journeyIdentity}>
        <span className={styles.journeyNameRow}>
          <button
            type="button"
            className={styles.journeyNameButton}
            onClick={onSelect}
            title={row.visitorId}
          >
            {headline}
          </button>
          {customer && <small className={styles.customerBadge}>Customer</small>}
          {linked && onOpenPerson && (
            <button
              type="button"
              className={styles.accountInlineButton}
              title={`Open 360° profile for ${linked.email || linked.displayName || linked.accountId}`}
              onClick={(event) => {
                event.stopPropagation();
                onOpenPerson({
                  accountId: linked.accountId,
                  email: linked.email ?? undefined,
                });
              }}
            >
              {linked.displayName ? (
                linked.email || "360°"
              ) : (
                <>
                  <span>360°</span>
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
                </>
              )}
            </button>
          )}
        </span>
        <span className={styles.journeyTraits}>
          {(["country", "device", "os", "browser"] as const).map((kind) => {
            const value = row[kind];
            return (
              value && (
                <span key={kind}>
                  <BrandTraitIcon kind={kind} value={value} />
                  {formatTraitLabel(value, kind)}
                </span>
              )
            );
          })}
        </span>
      </span>
    </div>
  );
}

export function ConversionDirectory({
  websiteId,
  active,
  toolbar,
  goals,
  timezone,
  currency,
  startAt,
  endAtExclusive,
  filters,
  asOf,
  onSelect,
  onOpenPerson,
}: {
  websiteId: string;
  active: boolean;
  toolbar: HTMLDivElement | null;
  goals: { name: string; completions: number | null }[];
  timezone: string;
  currency: string;
  startAt: number;
  endAtExclusive: number;
  filters?: AnalyticsFilter[];
  asOf: number;
  onSelect?: (row: VisitorSummaryRow) => void;
  onOpenPerson?: (target: Person360Target) => void;
}) {
  const client = useDashboardClient();
  const [selected, setSelected] = useState("@payment");
  const goal = goals.some((item) => item.name === selected)
    ? selected
    : "@payment";
  const paymentView = goal === "@payment";
  const [search, setSearch] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const [rows, setRows] = useState<VisitorSummaryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (search.trim() === submitted) return;
    const timer = window.setTimeout(() => {
      setSubmitted(search.trim());
      setPage(0);
    }, 350);
    return () => clearTimeout(timer);
  }, [search, submitted]);

  const filterKey = JSON.stringify(filters ?? []);

  useEffect(() => {
    if (!active || !websiteId) return;
    let current = true;
    setLoading(true);
    setError("");
    if (viewport.current) viewport.current.scrollTop = 0;

    void client
      .listVisitors(websiteId, {
        websiteId,
        startAt,
        endAtExclusive,
        timezone,
        currency,
        filters,
        completedGoal: goal,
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
            err instanceof Error ? err.message : "Could not load conversions.",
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
    startAt,
    endAtExclusive,
    timezone,
    currency,
    filterKey,
    goal,
    page,
    asOf,
    retry,
    filters,
  ]);

  const accountMap = useVisitorAccountMap(
    websiteId,
    rows.map((r) => r.visitorId),
  );

  const visible = submitted
    ? rows.filter((row) => {
        const term = submitted.toLowerCase();
        const linked = accountMap?.[row.visitorId];
        return [
          row.visitorId,
          visitorDisplayAlias(row.visitorId),
          row.referrer,
          row.channel,
          row.country,
          row.traitName,
          linked?.displayName,
          linked?.email,
        ].some((val) => val?.toLowerCase().includes(term));
      })
    : rows;

  async function exportCsv() {
    if (exporting || !rows.length) return;
    setExporting(true);
    try {
      downloadText(
        toCSV([
          [
            "Visitor",
            "Source",
            paymentView ? `Payment amount (${currency})` : `Spent (${currency})`,
            "First seen (UTC)",
            "Latest completion (UTC)",
          ],
          ...visible.map((row) => [
            row.visitorId,
            formatSourceLabel(row.referrer || row.channel),
            formatSpentMoney(row.revenueMinor, currency) ?? "0",
            new Date(row.firstSeenAt).toISOString(),
            new Date(row.lastSeenAt).toISOString(),
          ]),
        ]),
        "datafest-conversions.csv",
      );
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      {active &&
        toolbar &&
        createPortal(
          <>
            <JourneyGoalPicker
              goals={goals}
              selected={goal}
              choose={(name) => {
                setSelected(name);
                setPage(0);
              }}
            />
            <form
              role="search"
              className={styles.journeySearch}
              onSubmit={(event) => {
                event.preventDefault();
                setSubmitted(search.trim());
                setPage(0);
              }}
            >
              <Icon name="search" size={14} />
              <input
                type="search"
                aria-label="Search conversions by visitor ID or source"
                placeholder="Search"
                maxLength={128}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </form>
            <button
              type="button"
              className={styles.toolButton}
              aria-label="Export conversions CSV"
              title="Export conversions CSV"
              disabled={exporting || loading || !visible.length}
              onClick={() => void exportCsv()}
            >
              <Icon name="download" size={16} />
            </button>
          </>,
          toolbar,
        )}
      <div
        className={styles.journeyScroll}
        ref={viewport}
        role="region"
        aria-label="Goal completions"
        tabIndex={0}
      >
        <table className={styles.journeyTable} data-journeys="">
          <thead>
            <tr>
              <th>Visitor</th>
              <th>Source</th>
              <th>Spent</th>
              <th title="Time since the first recorded visit">
                Time to complete
              </th>
              <th>Completed at</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const displaySource = formatSourceLabel(
                row.referrer || row.channel,
              );
              const spentValue = formatSpentMoney(row.revenueMinor, currency);
              const dots = progressDotCount(row, goal);
              const linked = accountMap?.[row.visitorId];
              return (
                <tr
                  key={row.visitorId}
                  data-visitor-id={row.visitorId}
                  onClick={(event) => {
                    if ((event.target as Element).closest("button, a")) return;
                    event.currentTarget
                      .querySelector("button")
                      ?.focus({ preventScroll: true });
                    onSelect?.(row);
                  }}
                >
                  <td data-col="visitor">
                    <VisitorIdentity
                      row={row}
                      linked={linked}
                      customer={
                        goal === "@payment" ||
                        row.paymentsCount > 0 ||
                        row.revenueMinor > 0 ||
                        linked?.segment === "paid"
                      }
                      onSelect={() => onSelect?.(row)}
                      onOpenPerson={onOpenPerson}
                    />
                  </td>
                  <td data-col="source">
                    <span
                      className={styles.journeySource}
                      title={row.referrer ?? row.channel ?? displaySource}
                    >
                      <BrandTraitIcon kind="referrer" value={displaySource} />
                      <span className={styles.sourceText}>{displaySource}</span>
                    </span>
                  </td>
                  <td
                    data-col="spent"
                    className={spentValue ? styles.spentCell : styles.mutedDash}
                  >
                    {spentValue ?? "-"}
                  </td>
                  <td data-col="duration">{duration(Math.max(0, row.lastSeenAt - row.firstSeenAt))}</td>
                  <td data-col="completed-at">
                    <time
                      dateTime={new Date(row.lastSeenAt).toISOString()}
                      title={
                        new Date(row.lastSeenAt).toLocaleString("en-US", {
                          timeZone: timezone,
                        }) +
                        " · " +
                        timezone
                      }
                    >
                      {formatVisitorStamp(row.lastSeenAt, timezone)}
                    </time>
                    <div className={styles.journeyProgress} aria-hidden="true">
                      {Array.from({ length: 7 }, (_, dotIndex) => (
                        <span
                          key={dotIndex}
                          className={
                            dotIndex === dots - 1
                              ? styles.progressDotActive
                              : dotIndex < dots
                                ? styles.progressDotDone
                                : styles.progressDot
                          }
                        />
                      ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {error ? (
          <p className={styles.journeyStatus} role="alert">
            {error}{" "}
            <button
              type="button"
              className={styles.button}
              onClick={() => setRetry(retry + 1)}
            >
              Retry conversions
            </button>
          </p>
        ) : loading ? (
          <p className={styles.journeyStatus} role="status">
            Loading conversions…
          </p>
        ) : visible.length === 0 ? (
          <p className={styles.journeyStatus}>
            No matching completions with a known visitor in this report.
          </p>
        ) : (
          total > PAGE_SIZE && (
            <div className={styles.pagination}>
              <button
                type="button"
                className={styles.button}
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >
                Previous conversions
              </button>
              <span>
                {page * PAGE_SIZE + 1}–{Math.min(total, (page + 1) * PAGE_SIZE)}{" "}
                of {total}
              </span>
              <button
                type="button"
                className={styles.button}
                disabled={(page + 1) * PAGE_SIZE >= total}
                onClick={() => setPage(page + 1)}
              >
                Next conversions
              </button>
            </div>
          )
        )}
      </div>
    </>
  );
}
