"use client";

import { WORLD_COUNTRIES } from "./worldCountries";
import styles from "./Breakdowns.module.css";

export function country(value: string) {
  return WORLD_COUNTRIES.find(
    (item) =>
      item.code === value.toUpperCase() ||
      item.name.toLowerCase() === value.toLowerCase(),
  );
}

export function breakdownLabel(value: string, key: string) {
  if (key === "xLink" && value.startsWith("https://x.com/")) {
    const path = value.slice("https://x.com/".length);
    return path.startsWith("i/web/status/")
      ? "X post " + path.slice(13)
      : "@" + path + " · profile";
  }
  if (key === "campaign" && value.includes("utm_")) return "?" + value;
  return key === "country"
    ? (country(value)?.name ?? value)
    : value === "(unknown)" || !value
      ? "Unknown"
      : value;
}

export function flag(value: string) {
  const code = country(value)?.code ?? value;
  return /^[A-Z]{2}$/.test(code)
    ? String.fromCodePoint(
        ...[...code].map((char) => char.charCodeAt(0) + 127397),
      )
    : null;
}

export function BreakdownIcon({
  kind,
  value = "",
}: {
  kind: string;
  value?: string;
}) {
  const v = value.toLowerCase();
  if (kind === "country") {
    const emoji = flag(value);
    if (emoji) {
      return (
        <span className={styles.flag} aria-hidden>
          {emoji}
        </span>
      );
    }
    return (
      <svg
        aria-hidden
        width="16"
        height="16"
        className={styles.icon}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="10" />
        <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
        <path d="M2 12h20" />
      </svg>
    );
  }
  if (
    ["page", "path", "entryPage", "hostname", "campaign"].includes(kind) &&
    value
  ) {
    return null;
  }
  const brand = v.replace(/^https?:\/\/(?:www\.)?|^www\./, "").split("/")[0];
  if (kind === "browser") {
    if (/chrome/.test(v) && !/edge|opera|samsung/.test(v)) {
      return <span aria-hidden className={`${styles.icon} ${styles.chrome}`} />;
    }
    if (/safari/.test(v) && !/webkit/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="11" fill="#1b8bf9" />
          <circle
            cx="12"
            cy="12"
            r="9.5"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1"
            opacity="0.4"
          />
          <path d="M16.5 7.5L13.5 13.5L7.5 16.5L10.5 10.5Z" fill="#ef4444" />
          <path d="M7.5 16.5L10.5 10.5L13.5 13.5Z" fill="#ffffff" />
          <circle cx="12" cy="12" r="1.1" fill="#e5e7eb" />
        </svg>
      );
    }
    if (/instagram|^ig$/.test(brand) || /instagram/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <defs>
            <linearGradient id="ig-b" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stopColor="#feda75" />
              <stop offset="35%" stopColor="#fa7e1e" />
              <stop offset="65%" stopColor="#d62976" />
              <stop offset="100%" stopColor="#4f5bd5" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill="url(#ig-b)" />
          <rect
            x="6.5"
            y="6.5"
            width="11"
            height="11"
            rx="3.2"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.8"
          />
          <circle
            cx="12"
            cy="12"
            r="2.6"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.8"
          />
          <circle cx="15.8" cy="8.2" r="1" fill="#ffffff" />
        </svg>
      );
    }
    if (/webkit/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10.5" fill="#38bdf8" />
          <path d="M12 2.5A9.5 9.5 0 0 1 21.5 12H12Z" fill="#0284c7" />
          <path d="M12 12H2.5A9.5 9.5 0 0 0 12 21.5Z" fill="#f59e0b" />
          <circle cx="12" cy="12" r="4" fill="#ffffff" />
          <circle cx="12" cy="12" r="2" fill="#0ea5e9" />
        </svg>
      );
    }
    if (/samsung/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10.5" fill="#7c6cf6" />
          <circle cx="12" cy="12" r="5" fill="#ffffff" />
          <ellipse
            cx="12"
            cy="12"
            rx="9.5"
            ry="3.2"
            transform="rotate(-24 12 12)"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.8"
          />
        </svg>
      );
    }
    if (/edge/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10.5" fill="#0078d4" />
          <path
            d="M3.5 13c1.5-5.5 6.5-8.5 12-7 3.5 1 5.5 4 5.5 7.5 0 2.5-1.5 4.2-4 4.2-3 0-4.2-2-4.2-4.2 0-1.6 1-2.8 2.4-2.8-1-2-3.5-2.6-5.5-1.6-2.4 1.2-3.4 4.2-2.2 7 1.2 2.8 4.4 4.3 7.8 3.6-4.5 2-10.2.2-11.8-6.7Z"
            fill="#38bdf8"
          />
          <path
            d="M5 10.5C7 5.5 13.5 3.5 18 6.5c-3-1.2-7-.2-8.5 2.6-1.2 2.2-.8 5.2 1.2 6.9-3.6-.3-6.4-2.6-5.7-5.5Z"
            fill="#22c55e"
          />
        </svg>
      );
    }
    if (/facebook|^fb$/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="11" fill="#1877f2" />
          <path
            fill="#ffffff"
            d="M13.6 23v-8.8h2.9l.5-3.4h-3.4V8.6c0-1 .3-1.7 1.7-1.7h1.8V3.9a23 23 0 0 0-2.6-.2c-2.6 0-4.4 1.6-4.4 4.6v2.5H7.2v3.4h2.9V23z"
          />
        </svg>
      );
    }
    if (/firefox/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10.5" fill="#ff7139" />
          <path
            d="M16.8 6.5c1.8 2 2.4 5 1.3 7.8-1.2 3.1-4.5 5-7.8 4.4-3.2-.6-5.6-3.4-5.6-6.7 0-2.1 1-4.1 2.6-5.3-.5 1.8.2 3.8 1.8 4.7 1.8 1 4 .2 4.8-1.6.6-1.2.4-2.7-.5-3.7 1.3-.3 2.5 0 3.4.4Z"
            fill="#ffbe2e"
          />
          <circle cx="12" cy="13" r="3.4" fill="#6366f1" />
        </svg>
      );
    }
    if (/opera/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10.5" fill="#ff1b2d" />
          <ellipse cx="12" cy="12" rx="4.2" ry="6.8" fill="#262626" />
        </svg>
      );
    }
    if (/^gsa$|google/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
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
    if (/brave/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <path fill="#fb542b" d="M12 2L4 5.5 5.5 16 12 22l6.5-6L20 5.5Z" />
          <path
            fill="#ffffff"
            d="M12 7l-3.5 3 1.2 4.8L12 17l2.3-2.2L15.5 10Z"
          />
        </svg>
      );
    }
    if (/android/.test(v)) {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <path
            fill="#3ddc84"
            d="M6 11a6 6 0 0 1 12 0v7a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-7Z"
          />
          <circle cx="9.5" cy="9.5" r="1" fill="#ffffff" />
          <circle cx="14.5" cy="9.5" r="1" fill="#ffffff" />
        </svg>
      );
    }
  }
  if (kind === "referrer" && /(?:instagram|^ig$)/.test(brand)) {
    return (
      <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
        <defs>
          <linearGradient id="ig-r" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="#feda75" />
            <stop offset="35%" stopColor="#fa7e1e" />
            <stop offset="65%" stopColor="#d62976" />
            <stop offset="100%" stopColor="#4f5bd5" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="20" height="20" rx="5.5" fill="url(#ig-r)" />
        <rect
          x="6.5"
          y="6.5"
          width="11"
          height="11"
          rx="3.2"
          fill="none"
          stroke="#ffffff"
          strokeWidth="1.8"
        />
        <circle
          cx="12"
          cy="12"
          r="2.6"
          fill="none"
          stroke="#ffffff"
          strokeWidth="1.8"
        />
        <circle cx="15.8" cy="8.2" r="1" fill="#ffffff" />
      </svg>
    );
  }
  if (
    kind === "keyword" ||
    (kind === "referrer" &&
      /^(?:google|google\.[a-z]{2,}(?:\.[a-z]{2,})?)$/.test(brand))
  ) {
    return (
      <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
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
  if (
    kind === "referrer" &&
    /^(facebook|linkedin|youtube|x|twitter)(?:\.com)?$/.test(brand)
  ) {
    const platform = brand.split(".")[0];
    if (platform === "youtube") {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <rect x="0" y="4" width="24" height="16" rx="5" fill="#f03" />
          <path fill="white" d="M10 8.5v7l6-3.5z" />
        </svg>
      );
    }
    if (platform === "facebook") {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="12" fill="#1877f2" />
          <path
            fill="white"
            d="M13.7 24v-9.5h3.1l.5-3.6h-3.6V8.7c0-1 .3-1.8 1.8-1.8h1.9V3.7a24 24 0 0 0-2.8-.2c-2.8 0-4.8 1.7-4.8 5V11H6.7v3.6h3.1V24z"
          />
        </svg>
      );
    }
    if (platform === "linkedin") {
      return (
        <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
          <rect width="24" height="24" rx="4" fill="#0a66c2" />
          <path
            fill="#ffffff"
            d="M7.5 9.8H4.8v9.4h2.7V9.8ZM6.15 5.4a1.57 1.57 0 1 0 0 3.14 1.57 1.57 0 0 0 0-3.14ZM19.2 13.7c0-2.6-1.4-4.1-3.6-4.1-1.6 0-2.4.9-2.8 1.5V9.8h-2.7c0 .7 0 9.4 0 9.4h2.7v-5.2c0-.3 0-.6.1-.8.2-.6.8-1.2 1.7-1.2 1.2 0 1.7.9 1.7 2.2v5H19.2v-5.5Z"
          />
        </svg>
      );
    }
    return (
      <svg aria-hidden className={styles.icon} viewBox="0 0 24 24">
        <rect width="24" height="24" rx="4" fill="#111111" />
        <path
          fill="#ffffff"
          d="M17.2 5.2h2.3l-5 5.7 5.9 7.9h-4.6l-3.6-4.7-4.1 4.7H5.8l5.3-6.1L5.5 5.2h4.7l3.2 4.3 3.8-4.3Zm-.8 12.2h1.3L9.4 6.5H8l8.4 10.9Z"
        />
      </svg>
    );
  }
  if (kind === "details") {
    return (
      <svg
        className={styles.icon}
        width="14"
        height="14"
        viewBox="0 0 24 24"
        aria-hidden
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 7V5a2 2 0 0 1 2-2h2" />
        <path d="M17 3h2a2 2 0 0 1 2 2v2" />
        <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
        <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
      </svg>
    );
  }
  let path = "M3 5h18v14H3zM3 9h18M8 5v14";
  let color = "var(--breakdown-icon, #808080)";
  if (kind === "channel" || kind === "referrer") {
    if (/search|google|bing/.test(v)) {
      path = "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14m5 12 6 6";
      color = "#8dc8f1";
    } else if (/social|instagram|facebook/.test(v)) {
      path =
        "M8 3h8a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5m4 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8m5-2h.01";
      color = "#d4a6e8";
    } else if (/direct|none/.test(v)) {
      path = "M9 17H7A5 5 0 0 1 7 7h2m6 0h2a5 5 0 1 1 0 10h-2m-7-5h8";
    } else if (/email/.test(v)) {
      path = "M3 5h18v14H3zM3 5l9 8 9-8";
    } else {
      path =
        "M10 14l4-4m-6 7-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m2-1 2-2a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0";
    }
  } else if (kind === "os" && /mac|ios|apple/.test(v)) {
    path =
      "M15 3c0 2-1 3-3 3 0-2 1-3 3-3M17 8c-2-1-3 0-5 0s-3-1-5 0C2 11 6 21 9 21l3-1 3 1c2 0 4-4 4-5-4-1-4-6-2-8";
    color = "currentColor";
  } else if (kind === "os" && /windows/.test(v)) {
    path = "M3 5l8-1v8H3zm10-1 8-1v9h-8zM3 14h8v7l-8-1zm10 0h8v9l-8-1z";
    color = "#58b8f8";
  } else if (kind === "os" && /android/.test(v)) {
    path =
      "M5 10h14v10H5zm0 0a7 7 0 0 1 14 0M7 4 5 1m12 3 2-3M8 7h.01M16 7h.01M2 11v7m20-7v7M8 20v3m8-3v3";
    color = "#a4ca70";
  } else if (kind === "browser") {
    path = /safari/.test(v)
      ? "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M8 16l3-7 5-1-3 7z"
      : "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 8h9M8 14l-4-8m10 10-5 6";
    color = /firefox/.test(v)
      ? "#f5aa66"
      : /safari/.test(v)
        ? "#74bff5"
        : "#b2cddc";
  } else if (kind === "device") {
    path = /mobile|phone/.test(v)
      ? "M7 2h10v20H7zM10 18h4"
      : /tablet/.test(v)
        ? "M4 2h16v20H4zM11 18h2"
        : "M2 3h20v14H2zm10 14v5m-5 0h10";
  } else if (kind === "region" || kind === "city") {
    path =
      "M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13M12 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6";
  } else if (
    kind === "page" ||
    kind === "path" ||
    kind === "entryPage" ||
    kind === "exitLink"
  ) {
    path = "M5 2h9l5 5v15H5zM14 2v6h5M8 12h8m-8 4h6";
  }
  return (
    <svg
      className={styles.icon}
      viewBox="0 0 24 24"
      aria-hidden
      fill="none"
      stroke={color}
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

export function breakdownScale<T>(
  rows: T[],
  measure: (row: T) => number,
  revenue?: (row: T) => number,
) {
  const largestMetric = Math.max(1, ...rows.map(measure));
  const largestRevenue = revenue ? Math.max(0, ...rows.map(revenue)) : 0;
  if (!revenue || !largestRevenue) {
    return { metric: 100 / largestMetric, revenue: 0 };
  }
  const metricScale = 75 / largestMetric;
  const revenueScale = 50 / largestRevenue;
  const peak = Math.max(
    100,
    ...rows.map(
      (row) =>
        Math.max(0, measure(row)) * metricScale +
        Math.max(0, revenue(row)) * revenueScale,
    ),
  );
  return {
    metric: (metricScale * 100) / peak,
    revenue: (revenueScale * 100) / peak,
  };
}
