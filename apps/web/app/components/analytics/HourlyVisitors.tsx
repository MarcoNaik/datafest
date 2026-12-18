"use client";

import type { KeyboardEvent } from "react";

export function hourTick(at: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    hour12: true,
  })
    .format(at)
    .replace(/\s+/g, "")
    .toLowerCase();
}

export function ChartDrillTarget({
  open,
}: {
  open: (at: number) => void;
}) {
  return (
    <button
      type="button"
      aria-label="Inspect focused chart interval"
      style={{
        position: "absolute",
        width: 1,
        height: 1,
        padding: 0,
        margin: -1,
        overflow: "hidden",
        clip: "rect(0, 0, 0, 0)",
        whiteSpace: "nowrap",
        border: 0,
      }}
      onClick={(event) => {
        const host = event.currentTarget.closest("[data-interval-start]");
        const raw = host?.getAttribute("data-interval-start");
        if (raw && /^\d+$/.test(raw)) {
          open(Number(raw));
        }
      }}
    />
  );
}

export function openFocusedInterval(
  event: KeyboardEvent<HTMLElement>,
  drill: (start: number, end: number) => void,
): void {
  if (event.key !== "Enter") return;
  const target = event.target as HTMLElement | null;
  const tip = target?.querySelector<HTMLElement>("[data-interval-start][data-interval-end]");
  if (!tip) return;
  const start = Number(tip.dataset.intervalStart);
  const end = Number(tip.dataset.intervalEnd);
  if (Number.isFinite(start) && Number.isFinite(end) && start < end) {
    event.preventDefault();
    drill(start, end);
  }
}
