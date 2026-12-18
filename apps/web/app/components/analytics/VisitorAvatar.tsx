"use client";

import { DEFAULT_CURRENCY, formatMinorCurrency } from "@datafest/core";

const ADJECTIVES = [
  "Amber", "Coral", "Silver", "Golden", "Cedar", "Misty", "Velvet", "Indigo",
  "Sunny", "Breezy", "Copper", "Cobalt", "Pebble", "Saffron", "Opal", "Ruby",
  "Harbor", "Tidal", "Canyon", "Meadow", "Alpine", "Solstice", "Dusk", "Dawn",
  "Maple", "Linen", "Quartz", "Ochre", "Sage", "Rustic", "Ivory", "Azure",
] as const;

const NOUNS = [
  "Koala", "Harbor", "Reef", "Finch", "Falcon", "Dune", "Bay", "Crest",
  "Otter", "Kestrel", "Breeze", "Cove", "Heron", "Grove", "Plover", "Ridge",
  "Lark", "Lagoon", "Fox", "Spruce", "Drift", "Swift", "Robin", "Shore",
  "Crane", "Acacia", "Fern", "Creek", "Osprey", "Peak", "Inlet", "Glade",
] as const;

const BACKGROUNDS = [
  "#fde4d8", "#d7eefc", "#e4dbfc", "#d6f2e2", "#fce0eb",
  "#fdf0c7", "#d9e6ff", "#f8dfd1", "#d4f0ee", "#efe3d6",
] as const;

const SKINS = [
  "#f8d9c6", "#f0c09a", "#dfa276", "#c48451", "#9b6038", "#74472b",
] as const;

const HAIRS = [
  "#2a221e", "#4d3527", "#874e2d", "#c7883a", "#d66840", "#3d4654",
] as const;

const SHIRTS = [
  "#e78468", "#5da9e9", "#5eb886", "#957ad9",
  "#e69b49", "#d86b8d", "#48a4a6", "#5b72b0",
] as const;

function hashSeed(input: string) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function nextSeed(seed: number) {
  let x = (seed + 0x6d2b79f5) >>> 0;
  x = Math.imul(x ^ (x >>> 15), x | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  return (x ^ (x >>> 14)) >>> 0;
}

export function visitorDisplayAlias(visitorId: string) {
  const h1 = hashSeed(visitorId);
  const h2 = nextSeed(h1);
  return `${ADJECTIVES[h1 % ADJECTIVES.length]} ${NOUNS[h2 % NOUNS.length]}`;
}

export function formatSourceLabel(source?: string | null) {
  const raw = (source ?? "").trim();
  if (!raw) return "Direct/None";
  const lower = raw.toLowerCase();
  if (
    lower === "direct" ||
    lower === "(direct)" ||
    lower === "none" ||
    lower === "direct/none" ||
    lower === "—"
  ) {
    return "Direct/None";
  }
  const clean = lower
    .replace(/^https?:\/\/(?:www\.)?|^www\./, "")
    .split("/")[0];
  if (
    clean === "ig" ||
    clean === "instagram" ||
    clean === "instagram.com" ||
    clean === "l.instagram.com"
  ) {
    return "Instagram";
  }
  if (
    clean === "fb" ||
    clean === "facebook" ||
    clean === "facebook.com" ||
    clean === "m.facebook.com" ||
    clean === "lm.facebook.com" ||
    clean === "l.facebook.com"
  ) {
    return "Facebook";
  }
  if (clean === "yt" || clean === "youtube" || clean === "youtube.com" || clean === "youtu.be") {
    return "YouTube";
  }
  if (clean === "x" || clean === "x.com" || clean === "t.co" || clean === "twitter.com") {
    return "X";
  }
  if (clean === "linkedin" || clean === "linkedin.com" || clean === "lnkd.in") {
    return "LinkedIn";
  }
  if (/^google(?:\.[a-z]{2,}(?:\.[a-z]{2,})?)?$/.test(clean)) {
    return "Google";
  }
  return raw;
}

function ordinal(day: number) {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
  if (day % 10 === 1) return `${day}st`;
  if (day % 10 === 2) return `${day}nd`;
  if (day % 10 === 3) return `${day}rd`;
  return `${day}th`;
}

export function formatVisitorStamp(at: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(at);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const day = Number(pick("day"));
  const month = pick("month");
  const hour = pick("hour");
  const minute = pick("minute");
  const period = pick("dayPeriod").toUpperCase();
  return `${month} ${ordinal(day)} at ${hour}:${minute} ${period}`;
}

export function formatVisitorDayHeader(at: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).formatToParts(at);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const day = Number(pick("day"));
  return `${pick("weekday")}, ${pick("month")} ${ordinal(day)} ${pick("year")}`;
}

export function formatVisitorClock(at: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(at);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("hour")}:${pick("minute")} ${pick("dayPeriod").toUpperCase()}`;
}

export function formatSpentMoney(
  minor?: number | null,
  currency = DEFAULT_CURRENCY,
): string | null {
  if (minor === undefined || minor === null || minor <= 0) return null;
  return formatMinorCurrency(minor, currency);
}

export function VisitorAvatar({
  visitorId,
  size = 48,
  className,
}: {
  visitorId: string;
  size?: number;
  className?: string;
}) {
  const s1 = hashSeed(visitorId);
  const s2 = nextSeed(s1);
  const s3 = nextSeed(s2);
  const s4 = nextSeed(s3);
  const s5 = nextSeed(s4);

  const bg = BACKGROUNDS[s1 % BACKGROUNDS.length];
  const skin = SKINS[s2 % SKINS.length];
  const hair = HAIRS[s3 % HAIRS.length];
  const shirt = SHIRTS[s4 % SHIRTS.length];
  const hairStyle = s5 % 6;
  const glasses = (s1 >>> 8) % 4 === 0;
  const smileStyle = (s2 >>> 8) % 3;
  const stripe = (s3 >>> 8) % 3 === 0;

  return (
    <svg
      viewBox="0 0 120 120"
      width={size}
      height={size}
      aria-hidden="true"
      className={className}
      style={{ display: "block", borderRadius: "50%", flexShrink: 0 }}
    >
      <rect width="120" height="120" rx="60" fill={bg} />
      <circle cx="92" cy="28" r="24" fill="#ffffff" fillOpacity="0.28" />
      {hairStyle === 3 && (
        <path
          d="M29 56c0-20 13-33 31-33s31 13 31 33v23c0 5-4 9-9 9H38c-5 0-9-4-9-9V56Z"
          fill={hair}
        />
      )}
      {hairStyle === 2 && (
        <g fill={hair}>
          <circle cx="38" cy="40" r="14" />
          <circle cx="82" cy="40" r="14" />
          <circle cx="48" cy="28" r="14" />
          <circle cx="72" cy="28" r="14" />
          <circle cx="60" cy="24" r="15" />
          <circle cx="32" cy="54" r="11" />
          <circle cx="88" cy="54" r="11" />
        </g>
      )}
      {hairStyle === 4 && <circle cx="60" cy="18" r="13" fill={hair} />}
      <path d="M20 122c3-24 19-36 40-36s37 12 40 36Z" fill={shirt} />
      {stripe && (
        <path
          d="M31 108h58M25 117h70"
          stroke="#ffffff"
          strokeOpacity="0.26"
          strokeWidth="4"
        />
      )}
      <path
        d="M49 87c3 7 8 10 11 10s8-3 11-10"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.35"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <rect x="51" y="72" width="18" height="20" rx="9" fill={skin} />
      <path
        d="M51 79c5 4 13 4 18 0v4c-5 4-13 4-18 0Z"
        fill="#000000"
        fillOpacity="0.08"
      />
      <circle cx="35" cy="58" r="6" fill={skin} />
      <circle cx="85" cy="58" r="6" fill={skin} />
      <rect x="36" y="30" width="48" height="51" rx="24" fill={skin} />
      <circle cx="46" cy="63" r="4.5" fill="#e78468" fillOpacity="0.24" />
      <circle cx="74" cy="63" r="4.5" fill="#e78468" fillOpacity="0.24" />
      <circle cx="49" cy="55" r="3" fill="#231f20" />
      <circle cx="71" cy="55" r="3" fill="#231f20" />
      <circle cx="50" cy="54" r="1" fill="#ffffff" />
      <circle cx="72" cy="54" r="1" fill="#ffffff" />
      <path
        d="M44 48c3-2 7-2 10 0M66 48c3-2 7-2 10 0"
        fill="none"
        stroke={hair}
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      {glasses && (
        <g fill="none" stroke="#262626" strokeWidth="2.2">
          <circle cx="49" cy="55" r="7.5" />
          <circle cx="71" cy="55" r="7.5" />
          <path d="M56.5 55h7" />
        </g>
      )}
      {smileStyle === 0 && (
        <path
          d="M52 67c3 4.5 13 4.5 16 0"
          fill="none"
          stroke="#231f20"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      )}
      {smileStyle === 1 && (
        <path
          d="M51 66c3 6 15 6 18 0Z"
          fill="#ffffff"
          stroke="#231f20"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      )}
      {smileStyle === 2 && (
        <path
          d="M54 68c3 2.5 9 2.5 12 0"
          fill="none"
          stroke="#231f20"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      )}
      {hairStyle === 0 && (
        <path
          d="M35 50c1-17 11-26 25-26 15 0 25 9 25 26-4-9-11-12-19-12-8 0-12 5-20 5-5 0-8-1-11 7Z"
          fill={hair}
        />
      )}
      {hairStyle === 1 && (
        <path
          d="M35 51c0-18 11-28 26-28 14 0 24 9 24 27-6-8-16-14-31-12-8 1-14 5-19 13Z"
          fill={hair}
        />
      )}
      {hairStyle === 2 && (
        <path
          d="M36 46c3-13 12-20 24-20s21 7 24 20c-6-5-14-7-24-7s-18 2-24 7Z"
          fill={hair}
        />
      )}
      {hairStyle === 3 && (
        <path
          d="M35 49c2-15 11-23 25-23s23 8 25 23c-7-7-14-10-25-10s-18 3-25 10Z"
          fill={hair}
        />
      )}
      {hairStyle === 4 && (
        <path
          d="M35 50c1-16 11-25 25-25s24 9 25 25c-8-9-16-12-25-12s-17 3-25 12Z"
          fill={hair}
        />
      )}
      {hairStyle === 5 && (
        <path
          d="M35 49c0-16 10-27 25-27 8 0 15 3 19 8l6-3c-1 8-1 15 0 22-5-8-13-11-23-11-10 0-19 3-27 11Z"
          fill={hair}
        />
      )}
    </svg>
  );
}
