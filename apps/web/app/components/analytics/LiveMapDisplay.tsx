"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { LiveVisitor } from "@datafest/core";
import { countryName, type Place } from "./liveMapLocations";
import geography from "./liveMapGeography.json";
import { WORLD_COUNTRIES } from "./worldCountries";
import styles from "./LiveMap.module.css";

export const mapStyles = ["Dark", "Light", "Outdoors", "Satellite"] as const;
export type MapStyle = (typeof mapStyles)[number];
export const avatarStyles = {
  "Open Peeps": "open-peeps",
  Croodles: "croodles",
  "Pixel Art": "pixel-art",
  Bottts: "bottts",
  "Avataaars Neutral": "avataaars-neutral",
  Notionists: "notionists",
  Dylan: "dylan",
  Thumbs: "thumbs",
};

function hash(id: string) {
  let value = 2166136261;
  for (const ch of id) value = Math.imul(value ^ ch.charCodeAt(0), 16777619);
  return value >>> 0;
}

export const nickname = (visitor: LiveVisitor) =>
  "Visitor " + hash(visitor.id).toString(36).slice(-5).toUpperCase();

export const avatarPath = (visitor: LiveVisitor, style: string) =>
  "/analytics-map/" + style + "-" + (hash(visitor.id) % 4) + ".svg";

const radians = Math.PI / 180;
const coordinate = (value: number) => Number(value.toFixed(6));

const outlines = WORLD_COUNTRIES.filter((country) => country.path).map(
  (country) => ({
    ...country,
    rings: country.path
      .split("Z")
      .filter(Boolean)
      .map((ring) =>
        [...ring.matchAll(/[ML]([\d.-]+),([\d.-]+)/g)].map(
          (point) =>
            [
              (Number(point[1]) - 180) * radians,
              (90 - Number(point[2])) * radians,
            ] as [number, number],
        ),
      ),
  }),
);

type Projection = { x: number; y: number; z: number };

function project(
  lon: number,
  lat: number,
  centerLon: number,
  centerLat: number,
): Projection {
  const d = lon - centerLon;
  const c = Math.cos(lat);
  const s = Math.sin(lat);
  const cx = Math.cos(centerLat);
  const sx = Math.sin(centerLat);
  return {
    x: c * Math.sin(d),
    y: -(cx * s - sx * c * Math.cos(d)),
    z: sx * s + cx * c * Math.cos(d),
  };
}

function clipRing(points: Projection[]): string {
  if (!points.length) return "";
  const clipped: { x: number; y: number }[] = [];
  for (let i = 0; i < points.length; i++) {
    const current = points[i];
    const previous = points[(i + points.length - 1) % points.length];
    if (current.z >= 0 !== previous.z >= 0) {
      const t = previous.z / (previous.z - current.z);
      const x = previous.x + t * (current.x - previous.x);
      const y = previous.y + t * (current.y - previous.y);
      const magnitude = Math.hypot(x, y) || 1;
      clipped.push({ x: x / magnitude, y: y / magnitude });
    }
    if (current.z >= 0) clipped.push(current);
  }
  return clipped.length > 2
    ? clipped
        .map(
          (p, index) =>
            `${index ? "L" : "M"}${(300 + p.x * 190).toFixed(1)},${(205 + p.y * 190).toFixed(1)}`,
        )
        .join("") + "Z"
    : "";
}

const textures = {
  Satellite: "/analytics-map/bmng.webp",
  Outdoors: "/analytics-map/etopo1.webp",
};

function GlobeTexture({
  url,
  lon,
  lat,
}: {
  url: string;
  lon: number;
  lat: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [texture, setTexture] = useState<ImageData | null>(null);
  useEffect(() => {
    let active = true;
    const image = new Image();
    image.onload = () => {
      if (!active) return;
      const source = document.createElement("canvas");
      source.width = image.width;
      source.height = image.height;
      const ctx = source.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(image, 0, 0);
      setTexture(ctx.getImageData(0, 0, source.width, source.height));
    };
    image.src = url;
    return () => {
      active = false;
    };
  }, [url]);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !texture) return;
    const size = ctx.canvas.width;
    const output = ctx.createImageData(size, size);
    const cos = Math.cos(lat);
    const sin = Math.sin(lat);
    for (let y = 0; y < size; y++) {
      const north = 1 - ((y + 0.5) * 2) / size;
      for (let x = 0; x < size; x++) {
        const east = ((x + 0.5) * 2) / size - 1;
        const depth = 1 - east * east - north * north;
        if (depth < 0) continue;
        const front = Math.sqrt(depth);
        const lng = lon + Math.atan2(east, front * cos - north * sin);
        const phi = Math.asin(
          Math.max(-1, Math.min(1, north * cos + front * sin)),
        );
        const u =
          ((Math.floor((lng / (2 * Math.PI) + 0.5) * texture.width) %
            texture.width) +
            texture.width) %
          texture.width;
        const v = Math.min(
          texture.height - 1,
          Math.floor((0.5 - phi / Math.PI) * texture.height),
        );
        const pos = 4 * (v * texture.width + u);
        const dest = 4 * (y * size + x);
        output.data[dest] = texture.data[pos];
        output.data[dest + 1] = texture.data[pos + 1];
        output.data[dest + 2] = texture.data[pos + 2];
        output.data[dest + 3] = 255;
      }
    }
    ctx.putImageData(output, 0, 0);
  }, [texture, lon, lat]);

  return (
    <foreignObject x="110" y="15" width="380" height="380" pointerEvents="none">
      <canvas ref={canvas} width={380} height={380} />
    </foreignObject>
  );
}

type DisplayProps = {
  onStreetZoom: (center: [number, number]) => void;
  places: Map<string, Place>;
  focusEvent: string;
  visitors: LiveVisitor[];
  selected: LiveVisitor | undefined;
  onSelect: (v: LiveVisitor) => void;
  onClear: () => void;
  flat: boolean;
  mapStyle: MapStyle;
  avatar: string;
};

export function LiveMapDisplay({
  onStreetZoom,
  places,
  focusEvent,
  visitors,
  selected,
  onSelect,
  onClear,
  flat,
  mapStyle,
  avatar,
}: DisplayProps) {
  const id = useId().replaceAll(":", "");
  const initial = visitors.length ? places.get(visitors[0].id)?.point : null;
  const [centered, setCentered] = useState(Boolean(initial));
  const [rotation, setRotation] = useState<[number, number]>(
    () => initial ?? [-51, 15],
  );
  if (!centered && initial) {
    setCentered(true);
    setRotation(initial);
  }
  const [spinning, setSpinning] = useState(false);
  const [zoom, setZoom] = useState(1);
  const drag = useRef<{
    x: number;
    y: number;
    lon: number;
    lat: number;
  } | null>(null);
  const selectedPoint = selected ? places.get(selected.id)?.point : null;
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const focus = selected
    ? JSON.stringify([selected.id, selectedPoint, focusEvent])
    : null;
  if (focus !== focusKey) {
    setFocusKey(focus);
    if (selectedPoint) {
      setRotation(selectedPoint);
      if (focusEvent || (selected && places.get(selected.id)?.city)) {
        setZoom((current) => Math.max(current, 1.7));
      }
      setSpinning(false);
    }
  }
  useEffect(() => {
    if (!spinning || flat) return;
    const timer = window.setInterval(
      () => setRotation(([lng, phi]) => [(lng + 0.5) % 360, phi]),
      120,
    );
    return () => window.clearInterval(timer);
  }, [spinning, flat]);

  const [lon, lat] = rotation.map((value) => value * radians);
  const texture =
    mapStyle === "Satellite" || mapStyle === "Outdoors"
      ? textures[mapStyle]
      : null;

  const paths = useMemo(
    () =>
      flat
        ? []
        : outlines.map((country) => ({
            code: country.code,
            d: country.rings
              .map((ring) =>
                clipRing(ring.map(([lng, phi]) => project(lng, phi, lon, lat))),
              )
              .join(""),
          })),
    [flat, lon, lat],
  );

  const groups = useMemo(() => {
    const result = new Map<
      string,
      { point: [number, number]; members: LiveVisitor[] }
    >();
    for (const v of visitors) {
      const point = places.get(v.id)?.point;
      if (!point) continue;
      const key = point.join(",");
      const group = result.get(key) ?? { point, members: [] };
      group.members.push(v);
      result.set(key, group);
    }
    for (const group of result.values()) {
      group.members.sort((a, b) => a.id.localeCompare(b.id));
    }
    return [...result.values()];
  }, [visitors, places]);

  const factor = flat ? 0.56 : 1;
  const svg = useRef<SVGSVGElement>(null);
  const [mapScale, setMapScale] = useState(1);

  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const scale = element.getScreenCTM()?.a;
      if (scale && scale > 0) setMapScale(scale);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [flat]);

  const flatCenter = [
    Math.max(180 / zoom, Math.min(360 - 180 / zoom, 180 + rotation[0])),
    Math.max(90 / zoom, Math.min(180 - 90 / zoom, 90 - rotation[1])),
  ];

  const detail = useMemo(() => {
    const point = (lng: number, phi: number) => {
      if (flat) return { x: 180 + lng, y: 90 - phi, z: 1 };
      const p = project(lng * radians, phi * radians, lon, lat);
      return { x: 300 + p.x * 190, y: 205 + p.y * 190, z: p.z };
    };
    const lines = geography.lines
      .map((line) => {
        let visible = false;
        return line
          .map(([lng, phi]) => {
            const p = point(lng, phi);
            if (p.z <= 0) {
              visible = false;
              return "";
            }
            const command = visible ? "L" : "M";
            visible = true;
            return command + p.x.toFixed(1) + "," + p.y.toFixed(1);
          })
          .join("");
      })
      .join("");
    const cities: { name: string; x: number; y: number }[] = [];
    for (const [name, lng, phi, rank] of geography.cities) {
      if (Number(rank) > (zoom > 1 ? 5 : 2)) continue;
      const p = point(Number(lng), Number(phi));
      if (
        p.z < 0.4 ||
        cities.some(
          (c) =>
            Math.abs(c.x - p.x) < (flat ? 14 : 24) / zoom &&
            Math.abs(c.y - p.y) < (flat ? 4 : 7) / zoom,
        )
      ) {
        continue;
      }
      cities.push({ name: String(name), x: p.x, y: p.y });
    }
    return { lines, cities };
  }, [flat, lon, lat, zoom]);

  const rotationDirection = (dx: number, dy: number) => {
    setSpinning(false);
    setRotation(([lng, phi]) => [
      lng + dx,
      Math.max(-85, Math.min(85, phi + dy)),
    ]);
  };

  return (
    <div className={styles.cartography} data-map-style={mapStyle}>
      <svg
        ref={svg}
        role="group"
        aria-label={
          flat
            ? "2D visitor map"
            : "Visitor globe. Drag or use arrow keys to rotate."
        }
        tabIndex={0}
        className={styles.mapSvg}
        viewBox={flat ? "0 0 360 180" : "25 0 534 410"}
        onKeyDown={(e) => {
          if (flat && zoom === 1) return;
          const delta: Record<string, [number, number]> = {
            ArrowLeft: [-10, 0],
            ArrowRight: [10, 0],
            ArrowUp: [0, 10],
            ArrowDown: [0, -10],
          };
          if (delta[e.key]) {
            e.preventDefault();
            rotationDirection(...delta[e.key]);
          }
        }}
        onPointerDown={(e) => {
          if ((e.target as Element).closest("[data-pin]")) return;
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            lon: rotation[0],
            lat: rotation[1],
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          setSpinning(false);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d && (!flat || zoom !== 1)) {
            setRotation([
              d.lon - (e.clientX - d.x) * 0.35,
              Math.max(-85, Math.min(85, d.lat + (e.clientY - d.y) * 0.3)),
            ]);
          }
        }}
        onPointerUp={(e) => {
          const start = drag.current;
          drag.current = null;
          if (
            start &&
            Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4
          ) {
            onClear();
          }
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        <defs>
          <clipPath id={id + "-globe"}>
            <circle cx="300" cy="205" r="190" />
          </clipPath>
          <radialGradient id={id + "-shade"} cx="36%" cy="30%" r="74%">
            <stop offset=".55" stopColor="#000" stopOpacity="0" />
            <stop offset="1" stopColor="#000" stopOpacity=".33" />
          </radialGradient>
        </defs>
        <g
          transform={
            flat
              ? "translate(180 90) scale(" +
                zoom +
                ") translate(-" +
                (zoom === 1 ? 180 : flatCenter[0]) +
                " -" +
                (zoom === 1 ? 90 : flatCenter[1]) +
                ")"
              : "translate(300 205) scale(" + zoom + ") translate(-300 -205)"
          }
        >
          {flat ? (
            <rect width="360" height="180" fill="var(--sea)" />
          ) : (
            <circle
              cx="300"
              cy="205"
              r="190"
              fill="var(--sea)"
              stroke="var(--border)"
            />
          )}
          {texture &&
            (flat ? (
              <image href={texture} width="360" height="180" />
            ) : (
              <GlobeTexture key={texture} url={texture} lon={lon} lat={lat} />
            ))}
          <g
            clipPath={flat ? undefined : "url(#" + id + "-globe)"}
            fill={texture ? "none" : "var(--land)"}
            stroke={texture ? "#ffffff45" : "var(--border)"}
            strokeWidth={flat ? 0.35 : 0.65}
          >
            {flat
              ? WORLD_COUNTRIES.map((c) => <path d={c.path} key={c.code} />)
              : paths.map((c) => <path d={c.d} key={c.code} />)}
          </g>
          <path
            d={detail.lines}
            fill="none"
            stroke={texture ? "#ffffff40" : "var(--border)"}
            strokeWidth={flat ? 0.22 : 0.35}
          />
          {detail.cities.map((c) => (
            <text
              key={c.name}
              className={styles.mapLabel}
              x={coordinate(c.x)}
              y={coordinate(c.y)}
              textAnchor="middle"
              fontSize={flat ? 1.75 : 2.7}
            >
              {c.name}
            </text>
          ))}
          {WORLD_COUNTRIES.filter((c) => c.pin && c.path.length > 380).map(
            (c) => {
              const [x, y] = c.pin!;
              const p = project(
                (x - 180) * radians,
                (90 - y) * radians,
                lon,
                lat,
              );
              if (!flat && p.z < 0.35) return null;
              return (
                <text
                  key={c.code}
                  className={styles.mapLabel}
                  x={coordinate(flat ? x : 300 + p.x * 190)}
                  y={coordinate(flat ? y : 205 + p.y * 190)}
                  fontSize={flat ? 2.2 : 3.8}
                  textAnchor="middle"
                >
                  {c.name}
                </text>
              );
            },
          )}
          {!flat && (
            <circle
              cx="300"
              cy="205"
              r="190"
              fill={"url(#" + id + "-shade)"}
              pointerEvents="none"
            />
          )}
          {groups.map(({ point: [lng, phi], members }) => {
            const [u, v] = [180 + lng, 90 - phi];
            const p = project(lng * radians, phi * radians, lon, lat);
            if (!flat && p.z < 0.025) return null;
            const cx = flat ? u : 300 + p.x * 190;
            const cy = flat ? v : 205 + p.y * 190;
            return members.map((member, i) => {
              const ring = Math.floor(Math.sqrt(i));
              const spread =
                members.length === 1 ? 0 : (ring + 0.7) * 15 * factor;
              const angle = i * 2.399963;
              const x = cx + (Math.cos(angle) * spread) / zoom;
              const y = cy + (Math.sin(angle) * spread) / zoom;
              const place = places.get(member.id);
              const label =
                nickname(member) +
                " · " +
                (place?.city ? member.city + ", " : "") +
                countryName(member.country);

              const active = selected?.id === member.id;
              const strokeWidth = active ? 2.5 : 1.2;
              const radius = active
                ? (59 / mapScale - strokeWidth) / 2
                : flat
                  ? 7
                  : 12;
              const avatarRadius = (radius - 1) * 0.85;
              return (
                <g
                  key={member.id}
                  data-pin
                  data-location={place?.status}
                  role="button"
                  tabIndex={0}
                  aria-label={label}
                  aria-pressed={active}
                  transform={
                    "translate(" +
                    coordinate(x) +
                    " " +
                    coordinate(y) +
                    ") scale(" +
                    1 / zoom +
                    ")"
                  }
                  className={styles.pin}
                  onClick={() => onSelect(member)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      onSelect(member);
                    }
                  }}
                >
                  <title>{label}</title>
                  <circle
                    r={radius}
                    fill="#eeece6"
                    stroke={
                      active ? "#ffb327" : member.paid ? "#91de99" : "#5d636e"
                    }
                    strokeWidth={strokeWidth}
                  />
                  <image
                    href={avatarPath(member, avatar)}
                    x={-avatarRadius}
                    y={-avatarRadius}
                    width={avatarRadius * 2}
                    height={avatarRadius * 2}
                  />
                </g>
              );
            });
          })}
        </g>
      </svg>
      <div className={styles.mapTools}>
        <button
          type="button"
          aria-label={zoom >= 3 ? "Zoom into street map" : "Zoom in"}
          title={zoom >= 3 ? "Open OpenStreetMap here" : "Zoom in"}
          onClick={() =>
            zoom >= 3
              ? onStreetZoom(
                  flat
                    ? [flatCenter[0] - 180, 90 - flatCenter[1]]
                    : [
                        ((((rotation[0] + 180) % 360) + 360) % 360) - 180,
                        rotation[1],
                      ],
                )
              : setZoom((v) => Math.min(3, v + 0.5))
          }
        >
          <svg
            aria-hidden="true"
            width={16}
            height={16}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 12h14" />
            <path d="M12 5v14" />
          </svg>
        </button>
        <button
          type="button"
          aria-label="Zoom out"
          disabled={zoom <= 1}
          onClick={() => setZoom((v) => Math.max(1, v - 0.5))}
        >
          <svg
            aria-hidden="true"
            width={16}
            height={16}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 12h14" />
          </svg>
        </button>
        {!flat && (
          <button
            type="button"
            aria-label={spinning ? "Pause globe rotation" : "Rotate globe"}
            aria-pressed={spinning}
            onClick={() => setSpinning(!spinning)}
          >
            <svg
              aria-hidden="true"
              width={16}
              height={16}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
