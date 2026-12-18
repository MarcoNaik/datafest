"use client";

import { useEffect, useRef, useState } from "react";
import {
  Map,
  Marker,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import styles from "./LiveMap.module.css";
import type { CityPoint } from "./liveMapLocations";

setWorkerUrl(
  new URL(
    "maplibre-gl/dist/maplibre-gl-worker.mjs",
    import.meta.url,
  ).toString(),
);

export default function CityStreetMap({
  point,
  name,
  onClose,
}: {
  point: CityPoint;
  name: string;
  onClose: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [lng, lat] = point;

  useEffect(() => {
    if (!host.current) return;
    let map: Map;
    try {
      map = new Map({
        container: host.current,
        center: [lng / 100, lat / 100],
        zoom: 11,
        minZoom: 3,
        maxZoom: 18,
        renderWorldCopies: false,
        dragRotate: false,
        touchPitch: false,
        attributionControl: false,
        transformRequest: (url) => ({
          url,
          referrerPolicy: "origin",
          credentials: "same-origin",
        }),
        style: {
          version: 8,
          sources: {
            streets: {
              type: "raster",
              tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
              tileSize: 256,
              maxzoom: 19,
            },
          },
          layers: [{ id: "streets", type: "raster", source: "streets" }],
        },
      });
    } catch {
      setError("Street-map rendering is unavailable in this browser.");
      return;
    }
    map.addControl(
      new NavigationControl({ showCompass: false }),
      "bottom-right",
    );
    map.addControl(
      new ScaleControl({ maxWidth: 100, unit: "metric" }),
      "bottom-right",
    );
    const badge = document.createElement("span");
    badge.className = styles.cityBadge;
    badge.textContent = name ? name + " · city centre" : "Map centre";
    new Marker({ element: badge, anchor: "bottom" })
      .setLngLat([lng / 100, lat / 100])
      .addTo(map);
    map.on("idle", () => setReady(true));
    map.on("error", () => setError("Street tiles could not be loaded."));
    map.on("sourcedata", (event) => {
      if (event.sourceId === "streets" && event.sourceDataType === "content") {
        setError("");
      }
    });
    return () => {
      map.remove();
    };
  }, [lng, lat, name]);

  return (
    <div
      className={styles.streetMap}
      data-ready={ready}
      aria-label={name ? "Street map of " + name : "Street map"}
    >
      <div ref={host} className={styles.streetCanvas} />
      <button type="button" className={styles.leaveStreets} onClick={onClose}>
        <svg
          aria-hidden="true"
          width={14}
          height={14}
          viewBox="0 0 16 16"
          fill="currentColor"
        >
          <path
            fillRule="evenodd"
            d="M14 8a.75.75 0 0 1-.75.75H4.56l1.22 1.22a.75.75 0 1 1-1.06 1.06l-2.5-2.5a.75.75 0 0 1 0-1.06l2.5-2.5a.75.75 0 0 1 1.06 1.06L4.56 7.25h8.69A.75.75 0 0 1 14 8Z"
            clipRule="evenodd"
          />
        </svg>
        World map
      </button>
      {error && (
        <span className={styles.tileError} role="status">
          {error}
        </span>
      )}
      <div className={styles.streetCredit}>
        ©{" "}
        <a
          href="https://www.openstreetmap.org/copyright"
          target="_blank"
          rel="noreferrer"
        >
          OpenStreetMap contributors
        </a>
      </div>
    </div>
  );
}
