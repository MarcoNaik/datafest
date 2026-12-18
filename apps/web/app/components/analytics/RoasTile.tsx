"use client";

import type { RoasSummary } from "./roasModel";
import s from "./Dashboard.module.css";

export function RoasTile({ summary }: { summary: RoasSummary | null }) {
  if (!summary || summary.spendMinor <= 0) return null;
  return (
    <>
      <small className={s.metricChange}>
        <span>
          ROAS {summary.roas !== null ? `${summary.roas.toFixed(2)}x` : "—"}
        </span>
      </small>
      <span className={s.spendNote}>
        Ad spend: {summary.spendDisplay}
      </span>
    </>
  );
}
