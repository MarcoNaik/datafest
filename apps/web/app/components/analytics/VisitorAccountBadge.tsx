"use client";

import { useEffect, useMemo, useState } from "react";
import type { VisitorAccountSummary } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import { SEGMENT_LABELS } from "./accountsAddonModel";
import type { Person360Target } from "./Person360Drawer";
import styles from "./AccountsAddon.module.css";

export function useVisitorAccountMap(
  websiteId: string,
  visitorIds: string[],
  onError?: (err: Error) => void,
) {
  const client = useDashboardClient();
  const key = visitorIds.slice(0, 50).join(",");
  const ids = useMemo(() => (key ? key.split(",") : []), [key]);
  const [map, setMap] = useState<Record<string, VisitorAccountSummary> | null>(
    null,
  );

  useEffect(() => {
    if (!websiteId || !ids.length || !client.lookupVisitorAccounts) {
      setMap(null);
      return;
    }
    let current = true;
    void client
      .lookupVisitorAccounts(websiteId, ids)
      .then((res) => {
        if (current) setMap(res ?? null);
      })
      .catch((err: unknown) => {
        if (!current) return;
        setMap(null);
        const normalized =
          err instanceof Error ? err : new Error("Failed to resolve linked accounts.");
        onError?.(normalized);
      });
    return () => {
      current = false;
    };
  }, [client, websiteId, key, ids, onError]);

  return map;
}

export function VisitorAccountBadge({
  summary,
  onOpen,
}: {
  summary: VisitorAccountSummary;
  onOpen: (target: Person360Target) => void;
}) {
  const label = summary.displayName || summary.email || summary.accountId;
  return (
    <button
      type="button"
      className={styles.accountChipButton}
      title={`Inspect ${label} (${SEGMENT_LABELS[summary.segment]})`}
      onClick={(event) => {
        event.stopPropagation();
        onOpen({ accountId: summary.accountId, email: summary.email ?? undefined });
      }}
    >
      <span>{label}</span>
      <span>· {summary.segment === "paid" ? "Paid" : "Free"}</span>
    </button>
  );
}
