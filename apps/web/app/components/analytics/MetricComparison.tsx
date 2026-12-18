"use client";

import s from "./Dashboard.module.css";

export function MetricComparison({
  current,
  previous,
  formatPrevious,
  inverse = false,
}: {
  current: number | null;
  previous: number | null;
  formatPrevious: (value: number) => string;
  inverse?: boolean;
}) {
  if (current === null || previous === null) return null;
  const delta = current - previous;
  const pct =
    previous === 0
      ? current === 0
        ? 0
        : 100
      : (delta / Math.abs(previous)) * 100;
  const good = inverse ? delta <= 0 : delta >= 0;
  const rounded = Math.round(Math.abs(pct));
  const direction = delta > 0 ? "up" : delta < 0 ? "down" : null;
  const cls = delta === 0 ? undefined : good ? s.gain : s.loss;

  return (
    <small
      className={s.metricChange}
      title={`Previous period: ${formatPrevious(previous)}`}
    >
      <span className={cls}>
        {direction && (
          <svg
            width={11}
            height={11}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.25}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {direction === "up" ? (
              <path d="M12 19V5m0 0l-6 6m6-6l6 6" />
            ) : (
              <path d="M12 5v14m0 0l6-6m-6 6l-6-6" />
            )}
          </svg>
        )}
        {rounded}%
      </span>
    </small>
  );
}
