import { WORLD_COUNTRIES } from "./worldCountries";
import s from "./DataFast.module.css";

export type IconName =
  | "down"
  | "left"
  | "right"
  | "close"
  | "plus"
  | "compare"
  | "filter"
  | "gear"
  | "refresh"
  | "download"
  | "globe"
  | "note"
  | "bell"
  | "calendar"
  | "insights"
  | "bot"
  | "sliders"
  | "check"
  | "search"
  | "sun"
  | "moon"
  | "sort"
  | "details";

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  if (name === "refresh") {
    return (
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="currentColor">
        <path
          fillRule="evenodd"
          d="M13.836 2.477a.75.75 0 0 1 .75.75v3.182a.75.75 0 0 1-.75.75h-3.182a.75.75 0 0 1 0-1.5h1.37l-.84-.841a4.5 4.5 0 0 0-7.08.932.75.75 0 0 1-1.3-.75 6 6 0 0 1 9.44-1.242l.842.84V3.227a.75.75 0 0 1 .75-.75Zm-.911 7.5A.75.75 0 0 1 13.199 10a6 6 0 0 1-9.44 1.241l-.84-.84v1.371a.75.75 0 0 1-1.5 0V8.591a.75.75 0 0 1 .75-.75H5.35a.75.75 0 0 1 0 1.5H3.98l.841.841a4.5 4.5 0 0 0 7.08-.932.75.75 0 0 1 1.025-.273Z"
          clipRule="evenodd"
        />
      </svg>
    );
  }
  if (name === "sort") {
    return (
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="currentColor">
        <path
          fillRule="evenodd"
          d="M13.78 10.47a.75.75 0 0 1 0 1.06l-2.25 2.25a.75.75 0 0 1-1.06 0l-2.25-2.25a.75.75 0 1 1 1.06-1.06l.97.97V5.75a.75.75 0 0 1 1.5 0v5.69l.97-.97a.75.75 0 0 1 1.06 0ZM2.22 5.53a.75.75 0 0 1 0-1.06l2.25-2.25a.75.75 0 0 1 1.06 0l2.25 2.25a.75.75 0 0 1-1.06 1.06l-.97-.97v5.69a.75.75 0 0 1-1.5 0V4.56l-.97.97a.75.75 0 0 1-1.06 0Z"
          clipRule="evenodd"
        />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === "down" && <path d="m6 9 6 6 6-6" />}
      {name === "left" && <path d="m15 18-6-6 6-6" />}
      {name === "right" && <path d="m9 18 6-6-6-6" />}
      {name === "close" && (
        <>
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </>
      )}
      {name === "plus" && (
        <>
          <path d="M5 12h14" />
          <path d="M12 5v14" />
        </>
      )}
      {name === "compare" && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M8 12h8" />
          <path d="M12 8v8" />
        </>
      )}
      {name === "filter" && (
        <path d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z" />
      )}
      {name === "gear" && (
        <>
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
      {name === "download" && (
        <>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" x2="12" y1="15" y2="3" />
        </>
      )}
      {name === "globe" && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
          <path d="M2 12h20" />
        </>
      )}
      {name === "note" && (
        <>
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4" />
          <path d="M10 9H8" />
          <path d="M16 13H8" />
          <path d="M16 17H8" />
        </>
      )}
      {name === "bell" && (
        <>
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </>
      )}
      {name === "calendar" && (
        <>
          <path d="M8 2v4" />
          <path d="M16 2v4" />
          <rect width="18" height="18" x="3" y="4" rx="2" />
          <path d="M3 10h18" />
        </>
      )}
      {name === "insights" && (
        <>
          <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
          <path d="M9 18h6" />
          <path d="M10 22h4" />
        </>
      )}
      {name === "bot" && (
        <>
          <path d="M12 8V4H8" />
          <rect width="16" height="12" x="4" y="8" rx="2" />
          <path d="M2 14h2" />
          <path d="M20 14h2" />
          <path d="M15 13v2" />
          <path d="M9 13v2" />
        </>
      )}
      {name === "sliders" && (
        <>
          <path d="M20 7h-9" />
          <path d="M14 17H5" />
          <circle cx="17" cy="17" r="3" />
          <circle cx="7" cy="7" r="3" />
        </>
      )}
      {name === "check" && <path d="M20 6 9 17l-5-5" />}
      {name === "search" && (
        <>
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </>
      )}
      {name === "sun" && (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" />
          <path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" />
          <path d="m19.07 4.93-1.41 1.41" />
        </>
      )}
      {name === "moon" && <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />}
      {name === "details" && (
        <>
          <path d="M3 7V5a2 2 0 0 1 2-2h2" />
          <path d="M17 3h2a2 2 0 0 1 2 2v2" />
          <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
          <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
        </>
      )}
    </svg>
  );
}

const COUNTRY_BY_CODE = new Map(WORLD_COUNTRIES.map((c) => [c.code.toUpperCase(), c]));

export function countryFlag(code: string): string | null {
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return null;
  return String.fromCodePoint(
    0x1f1e6 + (upper.charCodeAt(0) - 65),
    0x1f1e6 + (upper.charCodeAt(1) - 65),
  );
}

export function countryName(code: string): string {
  const upper = code.trim().toUpperCase();
  if (!upper || upper === "UNKNOWN") return "Unknown";
  return COUNTRY_BY_CODE.get(upper)?.name ?? upper;
}

export function BreakdownIcon({ kind, value = "" }: { kind: string; value?: string }) {
  const v = value.toLowerCase();
  if (kind === "country") {
    const emoji = countryFlag(value);
    if (emoji) return <span className={s.flag} aria-hidden="true">{emoji}</span>;
    return <Icon name="globe" size={16} />;
  }
  if (["path", "entryPage", "hostname", "utmCampaign", "utmContent", "utmSource"].includes(kind)) {
    return null;
  }

  const brand = v.replace(/^https?:\/\/(?:www\.)?|^www\./, "").split("/")[0] ?? "";

  if (kind === "browser") {
    if (/chrome/.test(v) && !/edge|opera|samsung/.test(v)) {
      return <span aria-hidden="true" className={s.chromeIcon} />;
    }
    if (/safari/.test(v)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="11" fill="#1b8bf9" />
          <circle cx="12" cy="12" r="9.5" fill="none" stroke="#ffffff" strokeWidth="1" opacity="0.4" />
          <path d="M16.5 7.5L13.5 13.5L7.5 16.5L10.5 10.5Z" fill="#ef4444" />
          <path d="M7.5 16.5L10.5 10.5L13.5 13.5Z" fill="#ffffff" />
          <circle cx="12" cy="12" r="1.1" fill="#e5e7eb" />
        </svg>
      );
    }
    if (/instagram/.test(v)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <defs>
            <linearGradient id="df-ig-b" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stopColor="#feda75" />
              <stop offset="35%" stopColor="#fa7e1e" />
              <stop offset="65%" stopColor="#d62976" />
              <stop offset="100%" stopColor="#4f5bd5" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill="url(#df-ig-b)" />
          <rect x="6.5" y="6.5" width="11" height="11" rx="3.2" fill="none" stroke="#ffffff" strokeWidth="1.8" />
          <circle cx="12" cy="12" r="2.6" fill="none" stroke="#ffffff" strokeWidth="1.8" />
          <circle cx="15.8" cy="8.2" r="1" fill="#ffffff" />
        </svg>
      );
    }
    if (/facebook|^fb$/.test(v)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="11" fill="#1877f2" />
          <path fill="#ffffff" d="M13.6 23v-8.8h2.9l.5-3.4h-3.4V8.6c0-1 .3-1.7 1.7-1.7h1.8V3.9a23 23 0 0 0-2.6-.2c-2.6 0-4.4 1.6-4.4 4.6v2.5H7.2v3.4h2.9V23z" />
        </svg>
      );
    }
    if (/edge/.test(v)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10.5" fill="#0078d4" />
          <path d="M5 10.5C7 5.5 13.5 3.5 18 6.5c-3-1.2-7-.2-8.5 2.6-1.2 2.2-.8 5.2 1.2 6.9-3.6-.3-6.4-2.6-5.7-5.5Z" fill="#22c55e" />
          <circle cx="13.5" cy="13.5" r="4" fill="#38bdf8" />
        </svg>
      );
    }
    if (/firefox/.test(v)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10.5" fill="#ff7139" />
          <circle cx="12" cy="13" r="4" fill="#6366f1" />
        </svg>
      );
    }
    if (/opera/.test(v)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10.5" fill="#ff1b2d" />
          <ellipse cx="12" cy="12" rx="4.2" ry="6.8" fill="#262626" />
        </svg>
      );
    }
    if (/samsung/.test(v)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10.5" fill="#7c6cf6" />
          <circle cx="12" cy="12" r="4.5" fill="#ffffff" />
          <ellipse cx="12" cy="12" rx="9.5" ry="3.2" transform="rotate(-24 12 12)" fill="none" stroke="#ffffff" strokeWidth="1.8" />
        </svg>
      );
    }
  }

  if (kind === "referrer") {
    if (/instagram/.test(brand)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill="#d62976" />
          <rect x="6.5" y="6.5" width="11" height="11" rx="3.2" fill="none" stroke="#ffffff" strokeWidth="1.8" />
          <circle cx="12" cy="12" r="2.6" fill="none" stroke="#ffffff" strokeWidth="1.8" />
        </svg>
      );
    }
    if (/google/.test(brand)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <path fill="#4285f4" d="M21.6 12.2c0-.7-.1-1.4-.2-2.1H12v4h5.4c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.4Z" />
          <path fill="#34a853" d="M12 22c2.7 0 5-1 6.6-2.4l-3.2-2.5c-.9.6-2 .9-3.4.9-2.6 0-4.8-1.7-5.6-4H3.1v2.6C4.8 19.9 8.1 22 12 22Z" />
          <path fill="#fbbc05" d="M6.4 14a6 6 0 0 1 0-4V7.4H3.1a10 10 0 0 0 0 9.2Z" />
          <path fill="#ea4335" d="M12 6c1.5 0 2.8.5 3.8 1.5l2.8-2.8A9.7 9.7 0 0 0 12 2c-3.9 0-7.2 2.1-8.9 5.4L6.4 10c.8-2.3 3-4 5.6-4Z" />
        </svg>
      );
    }
    if (/facebook/.test(brand)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="11" fill="#1877f2" />
          <path fill="#ffffff" d="M13.6 23v-8.8h2.9l.5-3.4h-3.4V8.6c0-1 .3-1.7 1.7-1.7h1.8V3.9a23 23 0 0 0-2.6-.2c-2.6 0-4.4 1.6-4.4 4.6v2.5H7.2v3.4h2.9V23z" />
        </svg>
      );
    }
    if (/^(?:x|twitter)\.com$|^t\.co$/.test(brand)) {
      return (
        <svg aria-hidden="true" className={s.iconSvg} viewBox="0 0 24 24">
          <rect width="24" height="24" rx="4" fill="#111111" />
          <path fill="#ffffff" d="M17.2 5.2h2.3l-5 5.7 5.9 7.9h-4.6l-3.6-4.7-4.1 4.7H5.8l5.3-6.1L5.5 5.2h4.7l3.2 4.3 3.8-4.3Zm-.8 12.2h1.3L9.4 6.5H8l8.4 10.9Z" />
        </svg>
      );
    }
  }

  let path = "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 8v4l3 3";
  let color = "#8b8b8b";
  if (kind === "os") {
    if (/mac|ios|apple/.test(v)) {
      path = "M15 3c0 2-1 3-3 3 0-2 1-3 3-3M17 8c-2-1-3 0-5 0s-3-1-5 0C2 11 6 21 9 21l3-1 3 1c2 0 4-4 4-5-4-1-4-6-2-8";
      color = "currentColor";
    } else if (/windows/.test(v)) {
      path = "M3 5l8-1v8H3zm10-1 8-1v9h-8zM3 14h8v7l-8-1zm10 0h8v9l-8-1z";
      color = "#58b8f8";
    } else if (/android/.test(v)) {
      path = "M5 10h14v10H5zm0 0a7 7 0 0 1 14 0M7 4 5 1m12 3 2-3";
      color = "#a4ca70";
    }
  } else if (kind === "device") {
    path = /mobile|phone/.test(v)
      ? "M7 2h10v20H7zM10 18h4"
      : /tablet/.test(v)
        ? "M4 2h16v20H4zM11 18h2"
        : "M2 3h20v14H2zm10 14v5m-5 0h10";
    color = "#8dcdff";
  } else if (kind === "region" || kind === "city") {
    path = "M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13M12 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6";
  } else if (kind === "referrer" || kind === "channel") {
    if (/direct|none/.test(v)) path = "M9 17H7A5 5 0 0 1 7 7h2m6 0h2a5 5 0 1 1 0 10h-2m-7-5h8";
    else path = "M10 14l4-4m-6 7-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m2-1 2-2a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0";
  }

  return (
    <svg
      className={s.iconSvg}
      viewBox="0 0 24 24"
      aria-hidden="true"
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

export function CrawlerProviderIcon({ name, color }: { name: string; color: string }) {
  const key = name.toLowerCase();
  if (/openai|chatgpt|gptbot|oai/.test(key)) {
    return (
      <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="currentColor" style={{ flexShrink: 0 }}>
        <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073z" />
      </svg>
    );
  }
  if (/claude|anthropic/.test(key)) {
    return (
      <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="#d97757" style={{ flexShrink: 0 }}>
        <path d="M12 2.2c.5 0 .92.37.98.87l.72 5.79 4.5-3.68a1 1 0 0 1 1.4.14 1 1 0 0 1-.13 1.4l-4.56 3.73 5.79.72a1 1 0 0 1 0 1.98l-5.79.72 4.56 3.73a1 1 0 0 1-1.27 1.54l-4.5-3.68-.72 5.79a1 1 0 0 1-1.96 0l-.72-5.79-4.5 3.68a1 1 0 0 1-1.27-1.54l4.56-3.73-5.79-.72a1 1 0 0 1 0-1.98l5.79-.72-4.56-3.73a1 1 0 1 1 1.27-1.54l4.5 3.68.72-5.79c.06-.5.48-.87.98-.87Z" />
      </svg>
    );
  }
  if (/google/.test(key)) {
    return (
      <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
        <path fill="#4285f4" d="M21.6 12.2c0-.7-.1-1.4-.2-2.1H12v4h5.4c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.4Z" />
        <path fill="#34a853" d="M12 22c2.7 0 5-1 6.6-2.4l-3.2-2.5c-.9.6-2 .9-3.4.9-2.6 0-4.8-1.7-5.6-4H3.1v2.6C4.8 19.9 8.1 22 12 22Z" />
        <path fill="#fbbc05" d="M6.4 14a6 6 0 0 1 0-4V7.4H3.1a10 10 0 0 0 0 9.2Z" />
        <path fill="#ea4335" d="M12 6c1.5 0 2.8.5 3.8 1.5l2.8-2.8A9.7 9.7 0 0 0 12 2c-3.9 0-7.2 2.1-8.9 5.4L6.4 10c.8-2.3 3-4 5.6-4Z" />
      </svg>
    );
  }
  if (/duckduck/.test(key)) {
    return (
      <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
        <circle cx="12" cy="12" r="10" fill="#de5833" />
        <path fill="#ffffff" d="M9.2 14.5c0-2.7 1.4-5.7 3.7-5.7 1.9 0 2.7 1.7 2.9 3.6l2.4.7c.4.1.4.7 0 .9l-2.6.8c-.3 1.4-1.3 2.7-2.8 2.7-2.1 0-3.6-1.2-3.6-3Z" />
      </svg>
    );
  }
  if (/meta|facebook/.test(key)) {
    return (
      <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="#0081fb" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
        <path d="M18.2 17c-2.5 0-4.2-3.5-6.2-6.5C10 7.5 8.3 7 6.5 7 4 7 2.5 9.2 2.5 12s1.5 5 4 5c2.2 0 3.7-2 5.5-5 1.8-3 3.3-5 5.5-5 2.5 0 4 2.2 4 5s-1.5 5-3.3 5Z" />
      </svg>
    );
  }
  if (/perplexity/.test(key)) {
    return (
      <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="#20b8cd" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
        <path d="M12 3v18M5 6.5l7 5.5 7-5.5M5 17.5l7-5.5 7 5.5M5 6.5v11M19 6.5v11" />
      </svg>
    );
  }
  return (
    <span style={{ color, display: "inline-flex", flexShrink: 0 }} aria-hidden="true">
      <Icon name="bot" size={14} />
    </span>
  );
}
