"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  LiveEvent,
  LiveResult,
  LiveVisitor,
} from "@datafest/core";
import type { ThemeMode } from "./dashboardModel";
import dynamic from "next/dynamic";
import {
  LiveMapDisplay,
  avatarPath,
  avatarStyles,
  mapStyles,
  nickname,
  type MapStyle,
} from "./LiveMapDisplay";
import {
  countryName,
  placeKey,
  useCityPlaces,
  type CityPoint,
} from "./liveMapLocations";
import styles from "./LiveMap.module.css";

const CityStreetMap = dynamic(() => import("./CityStreetMap"), { ssr: false });

const darkScheme = "(prefers-color-scheme: dark)";
const subscribeScheme = (notify: () => void) => {
  const media = window.matchMedia(darkScheme);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};
const readScheme = () => window.matchMedia(darkScheme).matches;
const serverScheme = () => false;

type Props = {
  theme: ThemeMode;
  domain: string;
  timezone?: string;
  result: LiveResult | null;
  minutesAgo: number;
  onReplay: (minutes: number) => void;
  onFilter: (key: string, value: string) => void;
  loading: boolean;
};

const source = (v: LiveVisitor) => {
  if (!v.referrer || /^(direct|none|unknown)/i.test(v.referrer)) {
    return "Direct";
  }
  try {
    return new URL(v.referrer).hostname.replace(/^www\./, "");
  } catch {
    return v.referrer;
  }
};

const formatClock = (at: number, timezone: string) =>
  new Date(at).toLocaleTimeString("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

type ToolIconName =
  | "link"
  | "map"
  | "globe"
  | "replay"
  | "visitors"
  | "fullscreen"
  | "skip-back"
  | "skip-forward"
  | "play"
  | "pause"
  | "music"
  | "volume-x"
  | "info"
  | "close"
  | "arrow-up-right";

function ToolIcon({ name, size = 16 }: { name: ToolIconName; size?: number }) {
  if (name === "arrow-up-right") {
    return (
      <svg
        width={size}
        height={size}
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
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === "link" && (
        <>
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </>
      )}
      {name === "map" && (
        <>
          <path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z" />
          <path d="M15 5.764v15" />
          <path d="M9 3.236v15" />
        </>
      )}
      {name === "globe" && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
          <path d="M2 12h20" />
        </>
      )}
      {name === "replay" && (
        <>
          <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
          <path d="M3 3v5h5" />
        </>
      )}
      {name === "visitors" && (
        <>
          <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </>
      )}
      {name === "fullscreen" && (
        <>
          <path d="M8 3H5a2 2 0 0 0-2 2v3" />
          <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
          <path d="M3 16v3a2 2 0 0 0 2 2h3" />
          <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
        </>
      )}
      {name === "skip-back" && (
        <>
          <polygon points="19 20 9 12 19 4 19 20" />
          <line x1="5" x2="5" y1="19" y2="5" />
        </>
      )}
      {name === "skip-forward" && (
        <>
          <polygon points="5 4 15 12 5 20 5 4" />
          <line x1="19" x2="19" y1="5" y2="19" />
        </>
      )}
      {name === "play" && <polygon points="6 3 20 12 6 21 6 3" />}
      {name === "pause" && (
        <>
          <rect x="14" y="4" width="4" height="16" rx="1" />
          <rect x="6" y="4" width="4" height="16" rx="1" />
        </>
      )}
      {name === "music" && (
        <>
          <path d="M9 18V5l12-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="18" cy="16" r="3" />
        </>
      )}
      {name === "volume-x" && (
        <>
          <path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" />
          <line x1="22" x2="16" y1="9" y2="15" />
          <line x1="16" x2="22" y1="9" y2="15" />
        </>
      )}
      {name === "info" && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 16v-4" />
          <path d="M12 8h.01" />
        </>
      )}
      {name === "close" && (
        <>
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </>
      )}
    </svg>
  );
}

const eventLabels = {
  pageview: "Page view",
  goal: "Goal",
  payment: "Payment",
  outbound: "Outbound click",
};
const tracks = ["Coastal morning", "Evening light"];
const rankings = [
  { title: "Referrers", key: "referrer", value: source },
  {
    title: "Countries",
    key: "country",
    value: (v: LiveVisitor) => countryName(v.country),
  },
  { title: "Devices", key: "device", value: (v: LiveVisitor) => v.device },
];

function MusicPlayer({
  domain,
  visible,
}: {
  domain: string;
  visible: boolean;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [track, setTrack] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState(false);
  const resume = useRef(false);

  function toggle() {
    const el = audio.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => setError(true));
    } else el.pause();
  }

  function shift(delta: number) {
    resume.current = playing;
    setError(false);
    setTrack((v) => (v + delta + tracks.length) % tracks.length);
  }

  useEffect(() => {
    if (!visible) return;
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.code !== "Space" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        (event.target as Element | null)?.closest(
          "input,select,textarea,button,[role=button]",
        )
      ) {
        return;
      }
      event.preventDefault();
      toggle();
    };
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [visible]);

  return (
    <div hidden={!visible} className={styles.player}>
      <audio
        ref={audio}
        src={"/analytics-map/track-" + track + ".mp3"}
        preload="metadata"
        muted={muted}
        onPlay={() => {
          setPlaying(true);
          setError(false);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          resume.current = true;
          setTrack((track + 1) % tracks.length);
        }}
        onLoadedMetadata={() => {
          if (resume.current) {
            resume.current = false;
            void audio.current?.play().catch(() => setError(true));
          }
        }}
      />
      <strong>{tracks[track]}</strong>
      <small>{domain} · Ambient</small>
      <div>
        <button
          type="button"
          title="Previous track"
          aria-label="Previous track"
          onClick={() => shift(-1)}
        >
          <ToolIcon name="skip-back" size={14} />
        </button>
        <button
          type="button"
          title={playing ? "Pause (press space)" : "Play (press space)"}
          aria-label={playing ? "Pause music" : "Play music"}
          onClick={toggle}
        >
          <ToolIcon name={playing ? "pause" : "play"} size={14} />
        </button>
        <button
          type="button"
          title="Next track"
          aria-label="Next track"
          onClick={() => shift(1)}
        >
          <ToolIcon name="skip-forward" size={14} />
        </button>
        <button
          type="button"
          title={muted ? "Unmute" : "Mute"}
          aria-label={muted ? "Unmute" : "Mute"}
          onClick={() => setMuted(!muted)}
        >
          <ToolIcon name={muted ? "volume-x" : "music"} size={14} />
        </button>
      </div>
      {error && <small role="alert">Audio unavailable.</small>}
    </div>
  );
}

export function LiveMap({
  theme,
  domain,
  timezone = "UTC",
  result,
  minutesAgo,
  onReplay,
  onFilter,
  loading,
}: Props) {
  const systemDark = useSyncExternalStore(
    subscribeScheme,
    readScheme,
    serverScheme,
  );
  const resolvedTheme =
    theme === "system" ? (systemDark ? "dark" : "light") : theme;
  const [selectedMapStyle, setMapStyle] = useState<MapStyle | null>(null);
  const mapStyle =
    selectedMapStyle ?? (resolvedTheme === "light" ? "Outdoors" : "Dark");
  const [avatar, setAvatar] = useState("open-peeps");
  const [flat, setFlat] = useState(false);
  const [menu, setMenu] = useState("");
  const [playing, setPlaying] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [eventId, setEventId] = useState("");
  const [filterPerson, setFilterPerson] = useState(false);
  const [kind, setKind] = useState("");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [limit, setLimit] = useState(25);
  const [street, setStreet] = useState<{
    visitor: string;
    location: string;
    point: CityPoint;
    name: string;
  } | null>(null);
  const [notice, setNotice] = useState("");

  async function copyLink() {
    const url = new URL(window.location.href);
    url.searchParams.set("realtime", "1");
    try {
      await navigator.clipboard.writeText(url.toString());
      setNotice("Live map link copied.");
    } catch {
      setNotice(url.toString());
    }
  }

  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setNotice("Fullscreen is unavailable in this browser.");
    }
  }

  const visitors = result?.complete && !loading ? result.visitors : [];
  const places = useCityPlaces(visitors);
  const visible = visitors.filter((v) =>
    rankings.every((r) => !filters[r.key] || r.value(v) === filters[r.key]),
  );
  const online = visible.filter((v) => v.active);
  const visibleById = new Map(visible.map((v) => [v.id, v]));
  const selected = visibleById.get(selectedId);
  const selectedPlace = selected && places.get(selected.id);
  const selectedLocation = selected
    ? JSON.stringify([placeKey(selected), selected.region])
    : "";
  if (
    street &&
    (street.visitor !== (selected?.id ?? "") ||
      street.location !== selectedLocation)
  ) {
    setStreet(null);
  }

  const enterStreets = (point: CityPoint) => {
    if (selected) {
      setStreet({
        visitor: selected.id,
        location: selectedLocation,
        point,
        name: selected.city,
      });
    }
  };

  const events =
    result?.complete && !loading
      ? result.events.filter(
          (e) =>
            visibleById.has(e.visitorId) &&
            (!kind || kind === e.kind) &&
            (!filterPerson || !selected || e.visitorId === selected.id),
        )
      : [];

  const replay = useRef(onReplay);
  useEffect(() => {
    replay.current = onReplay;
  }, [onReplay]);
  useEffect(() => {
    if (!playing || loading) return;
    const timer = window.setTimeout(() => {
      const next = Math.max(0, minutesAgo - 15);
      if (!next) setPlaying(false);
      replay.current(next);
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [minutesAgo, playing, loading]);

  const open = (name: string) => setMenu((v) => (v === name ? "" : name));
  const select = (v: LiveVisitor) => {
    setMenu("");
    setStreet(null);
    setSelectedId(v.id);
    setEventId("");
    setFilterPerson(true);
    setLimit(25);
  };
  const clear = () => {
    setSelectedId("");
    setEventId("");
    setFilterPerson(false);
  };
  const eventSelect = (e: LiveEvent) => {
    setMenu("");
    setStreet(null);
    setSelectedId(e.visitorId);
    setEventId(e.id);
  };
  const at = result?.at ?? 0;
  const duration =
    selected?.sessionStartedAt == null
      ? null
      : Math.floor(Math.max(0, selected.at - selected.sessionStartedAt) / 1000);

  return (
    <section
      className={styles.live}
      data-theme={theme}
      aria-label="Live traffic map"
    >
      {street ? (
        <CityStreetMap
          point={street.point}
          name={street.name}
          onClose={() => setStreet(null)}
        />
      ) : (
        <LiveMapDisplay
          onStreetZoom={([lng, lat]) =>
            setStreet({
              visitor: selected?.id ?? "",
              location: selectedLocation,
              point: [Math.round(lng * 100), Math.round(lat * 100), "", ""],
              name: "",
            })
          }
          places={places}
          focusEvent={eventId}
          visitors={
            selected && !selected.active ? [...online, selected] : online
          }
          selected={selected}
          onSelect={select}
          onClear={clear}
          flat={flat}
          mapStyle={mapStyle}
          avatar={avatar}
        />
      )}
      <section className={styles.summary} aria-label="Map controls">
        <header className={styles.tools}>
          <strong className={styles.brand}>
            <i aria-hidden="true">
              <b />
              <b />
              <b />
            </i>
            DataFest
          </strong>
          <button
            type="button"
            title="Avatar style"
            aria-label="Avatar style"
            aria-expanded={menu === "avatar"}
            onClick={() => open("avatar")}
          >
            <img alt="" src={"/analytics-map/" + avatar + "-0.svg"} />
          </button>
          <button
            type="button"
            title="Map style"
            aria-label="Map style"
            aria-expanded={menu === "map"}
            onClick={() => open("map")}
          >
            <i className={styles.styleSwatch} data-style={mapStyle} />
          </button>
          <button
            type="button"
            title="Copy private map link"
            aria-label="Copy private map link"
            onClick={() => void copyLink()}
          >
            <ToolIcon name="link" />
          </button>
          <button
            type="button"
            title="Music"
            aria-label="Music"
            aria-expanded={menu === "music"}
            onClick={() => open("music")}
          >
            <ToolIcon name="music" />
          </button>
          <button
            type="button"
            title={flat ? "Show globe" : "Show 2D map"}
            aria-label={flat ? "Show globe" : "Show 2D map"}
            aria-pressed={flat}
            onClick={() => {
              setStreet(null);
              setFlat(!flat);
            }}
          >
            <ToolIcon name={flat ? "globe" : "map"} />
          </button>
          <button
            type="button"
            title="Replay the last 8 hours"
            aria-label="Replay the last 8 hours"
            aria-expanded={menu === "replay"}
            onClick={() => open("replay")}
          >
            <ToolIcon name="replay" />
          </button>
          <button
            type="button"
            title="Visitors"
            aria-label="Visitors"
            aria-expanded={menu === "visitors"}
            onClick={() => open("visitors")}
          >
            <ToolIcon name="visitors" />
          </button>
          <button
            type="button"
            title="Toggle fullscreen"
            aria-label="Toggle fullscreen"
            onClick={() => void fullscreen()}
          >
            <ToolIcon name="fullscreen" />
          </button>
          <button
            type="button"
            title="Map credits"
            aria-label="Map credits"
            aria-expanded={menu === "credits"}
            onClick={() => open("credits")}
          >
            <ToolIcon name="info" />
          </button>
        </header>
        {notice && (
          <div className={styles.notice} role="status">
            {notice}
            <button
              type="button"
              aria-label="Dismiss notice"
              onClick={() => setNotice("")}
            >
              <ToolIcon name="close" size={14} />
            </button>
          </div>
        )}
        <div className={styles.online}>
          <i data-replay={Boolean(minutesAgo)} />
          <strong>{result?.complete && !loading ? online.length : "—"}</strong>{" "}
          {online.length === 1 ? "visitor" : "visitors"} on <b>{domain}</b>
          {minutesAgo > 0 && <span> · {minutesAgo}m ago</span>}
        </div>
        <div className={styles.rankings}>
          {rankings.map((r) => {
            const counts = new Map<string, number>();
            for (const v of visitors
              .filter((v) => v.active)
              .filter((v) =>
                rankings.every(
                  (other) =>
                    other.key === r.key ||
                    !filters[other.key] ||
                    other.value(v) === filters[other.key],
                ),
              )) {
              const value = r.value(v);
              counts.set(value, (counts.get(value) ?? 0) + 1);
            }
            return (
              <div key={r.key}>
                <span>{r.title}</span>
                <div>
                  {[...counts]
                    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                    .map(([value, n]) => (
                      <button
                        type="button"
                        key={value}
                        aria-pressed={filters[r.key] === value}
                        onClick={() =>
                          setFilters({
                            ...filters,
                            [r.key]: filters[r.key] === value ? "" : value,
                          })
                        }
                      >
                        {value} <b>{n}</b>
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
        </div>
        {menu === "avatar" && (
          <div className={styles.options} aria-label="Visitor avatars">
            {Object.entries(avatarStyles).map(([name, value]) => (
              <button
                type="button"
                key={value}
                aria-pressed={avatar === value}
                onClick={() => {
                  setAvatar(value);
                  setMenu("");
                }}
              >
                <img alt="" src={"/analytics-map/" + value + "-0.svg"} />
                {name}
              </button>
            ))}
          </div>
        )}
        {menu === "map" && (
          <div className={styles.options} aria-label="Base maps">
            {mapStyles.map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={mapStyle === name}
                onClick={() => {
                  setStreet(null);
                  setMapStyle(name);
                  setMenu("");
                }}
              >
                <i className={styles.styleSwatch} data-style={name} />
                {name}
              </button>
            ))}
          </div>
        )}
        <MusicPlayer domain={domain} visible={menu === "music"} />
        {menu === "visitors" && (
          <div className={styles.directory} aria-label="Visitor directory">
            {visible.length
              ? visible.map((v) => (
                  <button
                    type="button"
                    key={v.id}
                    onClick={() => {
                      select(v);
                      setMenu("");
                    }}
                  >
                    <img alt="" src={avatarPath(v, avatar)} />
                    {nickname(v)} · {v.city || countryName(v.country)}
                  </button>
                ))
              : "No active visitors in this 10-minute window."}
          </div>
        )}
        {menu === "replay" && (
          <div className={styles.replay}>
            <div>
              <strong>Replay the last 8 hours</strong>
              <button
                type="button"
                aria-label={playing ? "Pause replay" : "Play replay"}
                onClick={() => {
                  if (!playing && !minutesAgo) onReplay(480);
                  setPlaying(!playing);
                }}
              >
                <ToolIcon name={playing ? "pause" : "play"} size={14} />
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  onReplay(0);
                }}
              >
                Go live
              </button>
            </div>
            <input
              aria-label="Live traffic replay time"
              aria-valuetext={
                minutesAgo ? minutesAgo + " minutes ago" : "Live now"
              }
              type="range"
              min={0}
              max={480}
              step={15}
              value={480 - minutesAgo}
              onChange={(e) => {
                setPlaying(false);
                onReplay(480 - Number(e.target.value));
              }}
            />
            <small>
              {minutesAgo
                ? formatClock(at, timezone) + " · " + minutesAgo + " minutes ago"
                : "Live now"}{" "}
              · 10-minute activity window
            </small>
          </div>
        )}
        {menu === "credits" && (
          <div className={styles.credits}>
            City markers use approximate public locality centres from GeoNames.
            Visitors at the same centre are spaced apart. Satellite imagery by
            NASA Blue Marble. Relief by NOAA ETOPO1.{" "}
            <a href="https://github.com/mledoze/countries">Countries · ODbL</a>{" "}
            ·{" "}
            <a
              href="/analytics-map/credits.txt"
              target="_blank"
              rel="noreferrer"
            >
              Map and avatar credits
            </a>
          </div>
        )}
      </section>
      <div className={styles.panels}>
        {selected && (
          <aside className={styles.detail} aria-label="Selected visitor">
            <header>
              <img alt="" src={avatarPath(selected, avatar)} />
              <strong>{nickname(selected)}</strong>
              <button
                type="button"
                onClick={clear}
                aria-label="Clear visitor selection"
              >
                <ToolIcon name="close" size={16} />
              </button>
            </header>
            <small>
              {selectedPlace?.status === "city"
                ? "Approximate city centre · GeoNames"
                : selectedPlace?.status === "ambiguous"
                  ? "Several localities match. The marker shows the country centre."
                  : selectedPlace?.status === "conflict"
                    ? "City and region do not match. The marker shows the country centre."
                    : selectedPlace?.status === "loading"
                      ? "Looking up the city in the local map index…"
                      : selectedPlace?.status === "unavailable"
                        ? "City index unavailable. Country-level location only."
                        : selectedPlace?.point
                          ? "Country-level location only."
                          : "No mapped location."}
            </small>
            {selectedPlace?.city && !street && (
              <button
                type="button"
                onClick={() => enterStreets(selectedPlace.city!)}
              >
                Open city street map
              </button>
            )}
            {selectedPlace?.choices.length ? (
              <label className={styles.cityChoice}>
                Explore a possible locality
                <select
                  aria-label="Explore a possible locality"
                  value={
                    street
                      ? String(selectedPlace.choices.indexOf(street.point))
                      : ""
                  }
                  onChange={(e) => {
                    if (e.target.value === "") setStreet(null);
                    else {
                      enterStreets(selectedPlace.choices[Number(e.target.value)]);
                    }
                  }}
                >
                  <option value="">Choose locality</option>
                  {selectedPlace.choices.map((p, i) => (
                    <option key={i} value={i}>
                      {selected.city} · {p[3] || p[2]} ({p[1] / 100}°,{" "}
                      {p[0] / 100}°)
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <dl>
              {Object.entries({
                Location: [
                  selected.city,
                  selected.region,
                  countryName(selected.country),
                ]
                  .filter(Boolean)
                  .join(", "),
                Browser: selected.browser || "Unknown",
                Device: selected.device,
                Page: selected.path || "Unknown",
                Referrer: source(selected),
                "Visit number": selected.visitOrdinal ?? "Unknown",
                "Session duration":
                  duration === null
                    ? "Unknown"
                    : Math.floor(duration / 60) + "m " + (duration % 60) + "s",
              }).map(([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd title={String(value)}>{value}</dd>
                </div>
              ))}
            </dl>
            <div className={styles.detailFilters}>
              {selected.country && (
                <button
                  type="button"
                  onClick={() => onFilter("country", selected.country)}
                >
                  Filter dashboard by country{" "}
                  <ToolIcon name="arrow-up-right" size={12} />
                </button>
              )}
              {source(selected) !== "Direct" && (
                <button
                  type="button"
                  onClick={() => onFilter("referrer", source(selected))}
                >
                  Filter by referrer{" "}
                  <ToolIcon name="arrow-up-right" size={12} />
                </button>
              )}
              {selected.device && (
                <button
                  type="button"
                  onClick={() => onFilter("device", selected.device)}
                >
                  Filter by device{" "}
                  <ToolIcon name="arrow-up-right" size={12} />
                </button>
              )}
              {selected.path && (
                <button
                  type="button"
                  onClick={() => onFilter("page", selected.path)}
                >
                  Filter by page{" "}
                  <ToolIcon name="arrow-up-right" size={12} />
                </button>
              )}
            </div>
          </aside>
        )}
        <section className={styles.log} aria-label="Event log">
          {(events.length > 0 ||
            kind ||
            selected ||
            Object.values(filters).some(Boolean)) && (
            <header>
              <strong>Event logs</strong>
              <select
                aria-label="Filter event type"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value);
                  setLimit(25);
                }}
              >
                <option value="">All events</option>
                {Object.entries(eventLabels).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
              {selected && filterPerson && (
                <button
                  type="button"
                  onClick={() => setFilterPerson(false)}
                  title="Show all visitors"
                >
                  All visitors <ToolIcon name="close" size={14} />
                </button>
              )}
              {Object.values(filters).some(Boolean) && (
                <button type="button" onClick={() => setFilters({})}>
                  Clear filters
                </button>
              )}
            </header>
          )}
          <div className={styles.entries}>
            {events.slice(0, limit).map((e) => {
              const eventTitle = eventLabels[e.kind];
              const detailLabel = e.label
                .toLowerCase()
                .startsWith(eventTitle.toLowerCase())
                ? e.label.slice(eventTitle.length).trimStart()
                : e.label;
              const visitor = visibleById.get(e.visitorId);
              if (!visitor) return null;
              return (
                <button
                  type="button"
                  key={e.id}
                  aria-pressed={eventId === e.id}
                  onClick={() => eventSelect(e)}
                >
                  <img alt="" src={avatarPath(visitor, avatar)} />
                  <span title={e.label}>
                    <strong>{eventTitle}</strong>
                    {detailLabel ? " " + detailLabel : ""}
                    <small>{nickname(visitor)}</small>
                  </span>
                  <time>{formatClock(e.at, timezone)}</time>
                </button>
              );
            })}
            {events.length > limit && (
              <button type="button" onClick={() => setLimit(limit + 25)}>
                Show more events
              </button>
            )}
          </div>
          {!events.length && (
            <p role="status">
              {loading
                ? "Loading activity…"
                : !result?.complete
                  ? "No complete live data available."
                  : kind || filterPerson || Object.values(filters).some(Boolean)
                    ? "No events match these filters."
                    : minutesAgo
                      ? "No events in this replay window."
                      : "Waiting for events..."}
            </p>
          )}
        </section>
      </div>
      <span className={styles.powered}>
        <svg aria-hidden="true" width={14} height={14} viewBox="0 0 14 14">
          <rect
            x="0.5"
            y="4.5"
            width="3.2"
            height="9"
            rx="1.2"
            fill="#f0c3b3"
          />
          <rect
            x="5.4"
            y="1"
            width="3.2"
            height="12.5"
            rx="1.2"
            fill="#e78468"
          />
          <rect
            x="10.3"
            y="6.2"
            width="3.2"
            height="7.3"
            rx="1.2"
            fill="#f0c3b3"
          />
        </svg>
        Powered by DataFest
      </span>
    </section>
  );
}
