"use client";

import { useRef } from "react";
import styles from "./Breakdowns.module.css";

export function BreakdownMetric<K extends string>({
  label,
  columns,
  value,
  primary,
  secondary,
  ascending,
  choose,
  reverse,
}: {
  label: string;
  columns: { key: K; label: string }[];
  value: K;
  primary: K;
  secondary?: K;
  ascending: boolean;
  choose: (key: K) => void;
  reverse: () => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const next = value === primary ? secondary : primary;
  const labelFor = (key: K) =>
    columns.find((column) => column.key === key)?.label ?? key;
  return (
    <div className={styles.metricSort}>
      <button
        type="button"
        className={styles.metricToggle}
        title={
          next
            ? `Show ${labelFor(next).toLowerCase()} for ${label.toLowerCase()}`
            : "Reverse sort order"
        }
        onClick={() => (next ? choose(next) : reverse())}
      >
        {labelFor(value)}
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            d="M13.78 10.47a.75.75 0 0 1 0 1.06l-2.25 2.25a.75.75 0 0 1-1.06 0l-2.25-2.25a.75.75 0 1 1 1.06-1.06l.97.97V5.75a.75.75 0 0 1 1.5 0v5.69l.97-.97a.75.75 0 0 1 1.06 0ZM2.22 5.53a.75.75 0 0 1 0-1.06l2.25-2.25a.75.75 0 0 1 1.06 0l2.25 2.25a.75.75 0 0 1-1.06 1.06l-.97-.97v5.69a.75.75 0 0 1-1.5 0V4.56l-.97.97a.75.75 0 0 1-1.06 0Z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      <details
        className={styles.metricMenu}
        ref={menu}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            event.currentTarget.open = false;
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && menu.current) {
            menu.current.open = false;
            menu.current.querySelector("summary")?.focus();
          }
        }}
      >
        <summary title="Metric options" aria-label={label + " metric options"}>
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="1" />
            <circle cx="19" cy="12" r="1" />
            <circle cx="5" cy="12" r="1" />
          </svg>
        </summary>
        <div>
          <label>
            Metric{" "}
            <select
              aria-label={"Sort " + label + " by metric"}
              value={value}
              onChange={(event) => {
                choose(event.target.value as K);
                if (menu.current) menu.current.open = false;
              }}
            >
              {columns.map((column) => (
                <option value={column.key} key={column.key}>
                  {column.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => {
              reverse();
              if (menu.current) menu.current.open = false;
            }}
          >
            Sort {ascending ? "descending" : "ascending"}
          </button>
        </div>
      </details>
    </div>
  );
}
