"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { VisitorActivityHeatmap } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import { dateSpan, formatDate } from "./dashboardModel";
import styles from "./VisitorActivity.module.css";

const DAY = 86_400_000;
const shifted = (date: string, n: number) =>
  new Date(Date.parse(date + "T00:00Z") + n * DAY).toISOString().slice(0, 10);

export function activityWindow(anchor: string) {
  const weekday = (new Date(anchor + "T00:00Z").getUTCDay() + 6) % 7;
  return {
    start: shifted(anchor, -84 - weekday),
    end: shifted(anchor, 6 - weekday),
  };
}

export function VisitorActivity({
  websiteId,
  visitorId,
  asOf,
  timezone,
  anchor,
  activeDay,
  focusDay,
  onDay,
  onAnchor,
}: {
  websiteId: string;
  focusDay: { date: string } | null;
  visitorId: string;
  asOf: number;
  timezone: string;
  anchor: string;
  activeDay: string;
  onDay: (date: string) => void;
  onAnchor: (date: string) => void;
}) {
  const client = useDashboardClient();
  const { start, end } = activityWindow(anchor);
  const [retry, setRetry] = useState(0);
  const [tooltip, setTooltip] = useState<{
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const key = JSON.stringify({ websiteId, visitorId, asOf, timezone, start, end });
  const [state, setState] = useState<{
    key: string;
    data?: VisitorActivityHeatmap;
  }>();

  useEffect(() => {
    setTooltip(null);
    let current = true;
    const period = dateSpan(start, end, timezone);
    void client
      .getVisitorActivity(websiteId, {
        visitorId,
        asOf,
        timezone,
        startAt: Date.parse(period.startAt),
        endAtExclusive: Math.min(Date.parse(period.endAt), asOf + 1),
      })
      .then(
        (data) => {
          if (current) setState({ key, data });
        },
        () => {
          if (current) setState({ key });
        },
      );
    return () => {
      current = false;
    };
  }, [client, websiteId, key, start, end, timezone, asOf, visitorId, retry]);

  const data = state?.key === key ? state.data : undefined;
  const focusCell = useCallback(
    (cell: HTMLButtonElement | null) => {
      if (!cell || cell.id !== "activity-" + focusDay?.date) return;
      cell.focus({ preventScroll: true });
      cell.scrollIntoView({ block: "center" });
    },
    [focusDay],
  );
  const showTooltip = (cell: HTMLButtonElement, label: string) => {
    const container = sectionRef.current;
    if (!container) return;
    const containerRect = container.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    const rawX = cellRect.left - containerRect.left + cellRect.width / 2;
    const clampedX = Math.max(72, Math.min(containerRect.width - 72, rawX));
    setTooltip({ label, x: clampedX, y: cellRect.top - containerRect.top });
  };
  const counts = new Map(data?.days.map((day) => [day.date, day]));
  const today = formatDate(asOf, timezone);
  const dateLabel = (date: string) =>
    new Date(date + "T12:00Z").toLocaleDateString("en-US", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });

  return (
    <section
      ref={sectionRef}
      className={styles.activity}
      aria-label="Daily visitor activity"
    >
      <header>
        <div className={styles.heading}>
          <h3>Activity</h3>
          <span>
            {dateLabel(start)} – {dateLabel(end)}
          </span>
        </div>
        <div className={styles.nav}>
          <button
            type="button"
            aria-label="Earlier activity"
            onClick={() => onAnchor(shifted(anchor, -91))}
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
              aria-hidden="true"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="Later activity"
            disabled={end >= today}
            onClick={() =>
              onAnchor(shifted(anchor, 91) < today ? shifted(anchor, 91) : today)
            }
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
              aria-hidden="true"
            >
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        </div>
      </header>
      {tooltip && (
        <div
          className={styles.tooltip}
          style={{ left: tooltip.x, top: tooltip.y }}
          role="tooltip"
        >
          {tooltip.label}
        </div>
      )}
      {data ? (
        <>
          <div className={styles.scroller}>
            <div className={styles.calendar}>
              <div className={styles.weekdays} aria-hidden="true">
                <span>Mon</span>
                <span>Wed</span>
                <span>Fri</span>
                <span>Sun</span>
              </div>
              <div
                className={styles.grid}
                role="group"
                aria-label="Activity by day"
              >
                {Array.from({ length: 91 }, (_, i) => {
                  const date = shifted(start, i);
                  const count = counts.get(date);
                  const label =
                    date +
                    (count
                      ? ` · ${count.events} ${count.events === 1 ? "event" : "events"}${count.goals ? ` · ${count.goals} ${count.goals === 1 ? "goal" : "goals"}` : ""}`
                      : " · no activity");
                  return (
                    <button
                      key={date}
                      ref={focusDay?.date === date ? focusCell : undefined}
                      id={"activity-" + date}
                      type="button"
                      className={styles.day}
                      data-level={
                        count?.goals
                          ? "goal"
                          : count
                            ? Math.min(4, 1 + Math.floor(Math.log2(count.events)))
                            : "empty"
                      }
                      disabled={!count}
                      aria-pressed={activeDay === date}
                      aria-label={label}
                      onMouseEnter={(event) => {
                        if (count) showTooltip(event.currentTarget, label);
                      }}
                      onMouseLeave={() => setTooltip(null)}
                      onFocus={(event) => {
                        if (count) showTooltip(event.currentTarget, label);
                      }}
                      onBlur={() => setTooltip(null)}
                      onClick={() => onDay(date)}
                    />
                  );
                })}
              </div>
            </div>
          </div>
          <div className={styles.legend}>
            <span>Less</span>
            <i data-level="empty" />
            <i data-level="1" />
            <i data-level="2" />
            <i data-level="3" />
            <i data-level="4" />
            <span>More</span>
            <span className={styles.legendGoal}>
              <i data-level="goal" />
              Goal
            </span>
          </div>
        </>
      ) : state?.key === key ? (
        <p role="alert" className={styles.status}>
          Activity unavailable.{" "}
          <button
            type="button"
            className={styles.retry}
            onClick={() => setRetry(retry + 1)}
          >
            Retry
          </button>
        </p>
      ) : (
        <p role="status" className={styles.status}>
          Loading activity…
        </p>
      )}
    </section>
  );
}
