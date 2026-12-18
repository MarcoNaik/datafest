"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type {
  AccountRecord,
  AccountSegment,
  AccountsListResult,
  AccountsOverviewResult,
} from "@datafest/core";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useDashboardClient } from "@/lib/dashboardContext";
import { Icon } from "./Controls";
import { VisitorAvatar } from "./VisitorAvatar";
import { downloadText, type WindowSpec } from "./dashboardModel";
import {
  SEGMENT_LABELS,
  buildAccountChartRows,
  buildAccountsCsv,
  formatCompact,
  formatCount,
  formatDateInZoneShort,
  formatMoneyMinor,
  type AccountPeriodMode,
  type AccountSort,
} from "./accountsAddonModel";
import { Person360Drawer, type Person360Target } from "./Person360Drawer";
import styles from "./AccountsAddon.module.css";

const PAGE_SIZE = 25;
type ChartFocus = "both" | "accounts" | "secondary";

export function AccountsAddon({
  websiteId,
  span,
  timezone = "UTC",
  onFilterAnalytics,
  initialTarget,
  onClearInitialTarget,
}: {
  websiteId: string;
  span?: WindowSpec;
  timezone?: string;
  onFilterAnalytics?: (key: string, value: string) => void;
  initialTarget?: Person360Target | null;
  onClearInitialTarget?: () => void;
}) {
  const client = useDashboardClient();
  const gradientId = useId().replace(/:/g, "");
  const [periodMode, setPeriodMode] = useState<AccountPeriodMode>(
    span ? "sync" : "custom",
  );
  const [segment, setSegment] = useState<AccountSegment>("all");
  const [cumulative, setCumulative] = useState(false);
  const [chartFocus, setChartFocus] = useState<ChartFocus>("both");
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [sort, setSort] = useState<AccountSort>("registeredAt");
  const [page, setPage] = useState(0);
  const [drawerTarget, setDrawerTarget] = useState<Person360Target | null>(
    null,
  );
  const [overview, setOverview] = useState<
    AccountsOverviewResult | null | undefined
  >(undefined);
  const [listResult, setListResult] = useState<AccountsListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);

  const activeDrawerTarget = drawerTarget ?? initialTarget ?? null;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSubmittedSearch(search.trim());
      setPage(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const queryRange = useMemo(() => {
    if (periodMode === "sync" && span) {
      return {
        startAt: Date.parse(span.startAt),
        endAtExclusive: Date.parse(span.endAt),
        label: `${span.from} – ${span.through}`,
      };
    }
    const now = Date.now();
    return {
      startAt: now - 365 * 86_400_000,
      endAtExclusive: now + 1,
      label: "Last 365 days",
    };
  }, [periodMode, span]);

  const loadData = useCallback(async () => {
    if (!websiteId || !client.getAccountsOverview || !client.listAccounts) {
      setError(null);
      setOverview(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [ov, list] = await Promise.all([
        client.getAccountsOverview(websiteId, {
          startAt: queryRange.startAt,
          endAtExclusive: queryRange.endAtExclusive,
          timezone,
        }),
        client.listAccounts(websiteId, {
          segment,
          search: submittedSearch || undefined,
          sortBy: sort,
          sortDir: "desc",
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
        }),
      ]);
      setOverview(ov);
      setListResult(list);
      setError(null);
      setLoadedAt(Date.now());
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load account analytics.",
      );
    } finally {
      setLoading(false);
    }
  }, [
    client,
    websiteId,
    queryRange.startAt,
    queryRange.endAtExclusive,
    timezone,
    segment,
    submittedSearch,
    sort,
    page,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const chartRows = useMemo(
    () =>
      overview
        ? buildAccountChartRows(overview.series ?? [], cumulative, timezone)
        : [],
    [overview, cumulative, timezone],
  );

  if (overview === null && !error) {
    return null;
  }

  const rows: AccountRecord[] = listResult?.rows ?? [];
  const totalRows = listResult?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);

  const totals = overview?.totals ?? {
    registered: 0,
    paid: 0,
    active: 0,
    free: 0,
    secondaryCount: 0,
  };
  const secondaryLabel =
    overview?.capabilities?.secondarySeriesLabel || "Activity";
  const paidRate =
    totals.registered > 0
      ? ((totals.paid / totals.registered) * 100).toFixed(1)
      : "0.0";
  const freeTotal = totals.active + totals.free;
  const freeActivationRate =
    freeTotal > 0 ? ((totals.active / freeTotal) * 100).toFixed(1) : "0.0";

  const closeDrawer = () => {
    setDrawerTarget(null);
    if (initialTarget) onClearInitialTarget?.();
  };

  const exportCsv = () => {
    if (!rows.length) return;
    downloadText(
      buildAccountsCsv(rows, secondaryLabel),
      `datafest-accounts-${segment}.csv`,
    );
  };

  return (
    <section
      id="accounts-addon"
      className={styles.addon}
      aria-label="Accounts and journeys addon"
    >
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h2>Accounts &amp; Journeys</h2>
          <span className={styles.addonPill}>User Bridge</span>
          <p className={styles.subtitle}>{queryRange.label}</p>
        </div>
        <div className={styles.headerActions}>
          {span ? (
            <div
              className={styles.segmented}
              role="group"
              aria-label="Account period mode"
            >
              <button
                type="button"
                aria-pressed={periodMode === "sync"}
                onClick={() => {
                  setPeriodMode("sync");
                  setPage(0);
                }}
              >
                Synced
              </button>
              <button
                type="button"
                aria-pressed={periodMode === "custom"}
                onClick={() => {
                  setPeriodMode("custom");
                  setPage(0);
                }}
              >
                Last 365d
              </button>
            </div>
          ) : null}
          <span className={styles.periodMeta} role="status">
            {loading
              ? "Syncing…"
              : loadedAt
                ? `Updated ${new Date(loadedAt).toLocaleTimeString("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" })}`
                : ""}
          </span>
          <button
            type="button"
            className={styles.btn}
            disabled={loading}
            onClick={() => void loadData()}
            aria-label="Refresh accounts"
            title="Refresh accounts"
          >
            <Icon name="refresh" size={14} />
          </button>
          <button
            type="button"
            className={styles.btn}
            disabled={!rows.length}
            onClick={exportCsv}
            aria-label="Export accounts CSV"
            title="Export CSV"
          >
            <Icon name="download" size={14} />
            CSV
          </button>
        </div>
      </header>

      {error ? (
        <div role="alert" className={styles.alertMessage}>
          <span>{error}</span>{" "}
          <button
            type="button"
            className={styles.filterLink}
            onClick={() => void loadData()}
          >
            Retry
          </button>
        </div>
      ) : null}

      {overview === undefined ? (
        !error ? (
          <p role="status" className={styles.statusMessage}>
            Loading account &amp; journey analytics…
          </p>
        ) : null
      ) : overview === null ? null : (
        <>
          <div className={styles.kpiStrip} role="group" aria-label="Account KPIs">
            <button
              type="button"
              className={styles.kpiTile}
              aria-pressed={segment === "all"}
              onClick={() => {
                setSegment("all");
                setPage(0);
              }}
            >
              <span className={styles.kpiLabel}>
                <span className={styles.kpiDot} />
                Registered accounts
              </span>
              <strong className={styles.kpiValue}>
                {formatCount(totals.registered)}
              </strong>
              <span className={styles.kpiSub}>Unified user directory</span>
            </button>

            <button
              type="button"
              className={styles.kpiTile}
              aria-pressed={segment === "paid"}
              onClick={() => {
                setSegment(segment === "paid" ? "all" : "paid");
                setPage(0);
              }}
            >
              <span className={styles.kpiLabel}>Paid accounts</span>
              <strong className={styles.kpiValue}>
                {formatCount(totals.paid)}
              </strong>
              <span className={styles.kpiSub}>{paidRate}% of registered</span>
            </button>

            <button
              type="button"
              className={styles.kpiTile}
              aria-pressed={segment === "active"}
              onClick={() => {
                setSegment(segment === "active" ? "all" : "active");
                setPage(0);
              }}
            >
              <span className={styles.kpiLabel}>Active · free</span>
              <strong className={styles.kpiValue}>
                {formatCount(totals.active)}
              </strong>
              <span className={styles.kpiSub}>{freeActivationRate}% of free</span>
            </button>

            <button
              type="button"
              className={styles.kpiTile}
              aria-pressed={segment === "free"}
              onClick={() => {
                setSegment(segment === "free" ? "all" : "free");
                setPage(0);
              }}
            >
              <span className={styles.kpiLabel}>Free · signups</span>
              <strong className={styles.kpiValue}>
                {formatCount(totals.free)}
              </strong>
              <span className={styles.kpiSub}>Unupgraded accounts</span>
            </button>

            <button
              type="button"
              className={styles.kpiTile}
              data-accent="cash"
              aria-pressed={chartFocus === "secondary"}
              onClick={() =>
                setChartFocus(
                  chartFocus === "secondary" ? "both" : "secondary",
                )
              }
            >
              <span className={styles.kpiLabel}>
                <span className={`${styles.kpiDot} ${styles.kpiDotCash}`} />
                {secondaryLabel}
              </span>
              <strong className={styles.kpiValue}>
                {formatCount(totals.secondaryCount)}
              </strong>
              <span className={styles.kpiSub}>
                {totals.registered > 0
                  ? `${(totals.secondaryCount / totals.registered).toFixed(1)} avg / account`
                  : "Selected cohort"}
              </span>
            </button>
          </div>

          <section
            className={styles.chartSection}
            aria-label="Accounts and activity timeline"
          >
            <div className={styles.chartToolbar}>
              <div className={styles.chartTitle}>
                <span>
                  {chartFocus === "accounts"
                    ? "Registered accounts"
                    : chartFocus === "secondary"
                      ? secondaryLabel
                      : `Accounts & ${secondaryLabel}`}
                </span>
                <span className={styles.chartLegend}>
                  {chartFocus !== "secondary" ? (
                    <span className={styles.legendItem}>
                      <span className={styles.kpiDot} />
                      Accounts
                    </span>
                  ) : null}
                  {chartFocus !== "accounts" ? (
                    <span className={styles.legendItem}>
                      <span
                        className={`${styles.kpiDot} ${styles.kpiDotCash}`}
                      />
                      {secondaryLabel}
                    </span>
                  ) : null}
                </span>
              </div>
              <div className={styles.headerActions}>
                <div
                  className={styles.segmented}
                  role="group"
                  aria-label="Chart series"
                >
                  {(
                    [
                      ["both", "Both"],
                      ["accounts", "Accounts"],
                      ["secondary", secondaryLabel],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={chartFocus === key}
                      onClick={() => setChartFocus(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div
                  className={styles.segmented}
                  role="group"
                  aria-label="Chart aggregation"
                >
                  <button
                    type="button"
                    aria-pressed={!cumulative}
                    onClick={() => setCumulative(false)}
                  >
                    Per day
                  </button>
                  <button
                    type="button"
                    aria-pressed={cumulative}
                    onClick={() => setCumulative(true)}
                  >
                    Cumulative
                  </button>
                </div>
              </div>
            </div>

            {chartRows.length === 0 ? (
              <div className={styles.chartEmpty}>
                No account trend rows in this selection.
              </div>
            ) : (
              <div className={styles.chartPlot}>
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <ComposedChart
                    data={chartRows}
                    margin={{ top: 10, right: 12, bottom: 0, left: -12 }}
                  >
                    <defs>
                      <linearGradient
                        id={gradientId}
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="1"
                      >
                        <stop
                          offset="0%"
                          stopColor="var(--line, #8dcdff)"
                          stopOpacity={0.28}
                        />
                        <stop
                          offset="100%"
                          stopColor="var(--line, #8dcdff)"
                          stopOpacity={0.0}
                        />
                      </linearGradient>
                    </defs>
                    <CartesianGrid
                      vertical={false}
                      stroke="var(--chart-grid)"
                      strokeDasharray="3 3"
                    />
                    <XAxis
                      dataKey="label"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 11, fill: "var(--chart-tick)" }}
                      minTickGap={24}
                    />
                    <YAxis
                      yAxisId="accounts"
                      axisLine={false}
                      tickLine={false}
                      allowDecimals={false}
                      tickFormatter={formatCompact}
                      tick={{ fontSize: 11, fill: "var(--chart-tick)" }}
                      width={42}
                    />
                    <YAxis
                      yAxisId="secondary"
                      orientation="right"
                      hide={chartFocus === "accounts"}
                      axisLine={false}
                      tickLine={false}
                      allowDecimals={false}
                      tickFormatter={formatCompact}
                      tick={{ fontSize: 11, fill: "var(--chart-tick)" }}
                      width={42}
                    />
                    <Tooltip
                      cursor={{
                        stroke: "#9ca3af",
                        strokeWidth: 1,
                        strokeDasharray: "5 8",
                      }}
                      content={({ active, payload }) => {
                        const row = payload?.[0]?.payload as
                          | (typeof chartRows)[number]
                          | undefined;
                        if (!active || !row) return null;
                        return (
                          <div className={styles.tooltip}>
                            <div className={styles.tooltipTitle}>
                              {row.label} ({row.day})
                            </div>
                            {chartFocus !== "secondary" && (
                              <div className={styles.tooltipRow}>
                                <span>Accounts</span>
                                <strong>{formatCount(row.registered)}</strong>
                              </div>
                            )}
                            {chartFocus !== "accounts" && (
                              <div className={styles.tooltipRow}>
                                <span>{secondaryLabel}</span>
                                <strong>
                                  {formatCount(row.secondaryCount)}
                                </strong>
                              </div>
                            )}
                          </div>
                        );
                      }}
                    />
                    {chartFocus !== "accounts" ? (
                      <Line
                        yAxisId="secondary"
                        type="monotone"
                        dataKey="secondaryCount"
                        stroke="var(--cash, #e78468)"
                        strokeWidth={2.5}
                        dot={
                          chartRows.length === 1
                            ? { r: 4, fill: "var(--cash, #e78468)" }
                            : false
                        }
                        activeDot={{
                          r: 4,
                          fill: "var(--cash, #e78468)",
                          stroke: "var(--addon-surface)",
                          strokeWidth: 2,
                        }}
                        strokeLinecap="round"
                        isAnimationActive={false}
                      />
                    ) : null}
                    {chartFocus !== "secondary" ? (
                      <Area
                        yAxisId="accounts"
                        type="monotone"
                        dataKey="registered"
                        fill={`url(#${gradientId})`}
                        stroke="none"
                        activeDot={false}
                        isAnimationActive={false}
                      />
                    ) : null}
                    {chartFocus !== "secondary" ? (
                      <Line
                        yAxisId="accounts"
                        type="monotone"
                        dataKey="registered"
                        stroke="var(--line, #8dcdff)"
                        strokeWidth={2.5}
                        dot={
                          chartRows.length === 1
                            ? { r: 4, fill: "var(--line, #8dcdff)" }
                            : false
                        }
                        activeDot={{
                          r: 4,
                          fill: "var(--line, #8dcdff)",
                          stroke: "var(--addon-surface)",
                          strokeWidth: 2,
                        }}
                        strokeLinecap="round"
                        isAnimationActive={false}
                      />
                    ) : null}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          <div className={styles.directoryHeader}>
            <div
              className={styles.segmented}
              role="tablist"
              aria-label="Account segment filter"
            >
              {(
                Object.entries(SEGMENT_LABELS) as Array<[AccountSegment, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={segment === key}
                  onClick={() => {
                    setSegment(key);
                    setPage(0);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className={styles.directoryControls}>
              <div className={styles.searchWrap}>
                <Icon name="search" size={14} />
                <input
                  type="search"
                  className={styles.input}
                  aria-label="Search accounts by email, name, or ID"
                  placeholder="Search email, name, ID…"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                  }}
                />
              </div>
              <span className={styles.selectWrap}>
                <select
                  aria-label="Sort accounts"
                  className={styles.select}
                  value={sort}
                  onChange={(event) => {
                    setSort(event.target.value as AccountSort);
                    setPage(0);
                  }}
                >
                  <option value="registeredAt">Newest registered</option>
                  <option value="secondaryCount">
                    Most {secondaryLabel.toLowerCase()}
                  </option>
                  <option value="paidMinor">Highest revenue</option>
                  <option value="lastSeen">Recently active</option>
                </select>
                <Icon name="down" size={14} />
              </span>
            </div>
          </div>

          <div
            className={styles.tableWrap}
            role="region"
            aria-label="Unified accounts directory"
            tabIndex={0}
          >
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Status</th>
                  <th scope="col">Attributes</th>
                  <th scope="col">Revenue</th>
                  <th scope="col">Registered</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className={styles.statusMessage}>
                      No accounts match the active filters.
                    </td>
                  </tr>
                ) : (
                  rows.map((acct) => {
                    const avatarSeed =
                      acct.visitorIds[0] ?? acct.email ?? acct.accountId;
                    const openPerson = () =>
                      setDrawerTarget({
                        accountId: acct.accountId,
                        email: acct.email ?? undefined,
                      });
                    return (
                      <tr
                        key={acct.accountId}
                        tabIndex={0}
                        role="button"
                        onClick={openPerson}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            openPerson();
                          }
                        }}
                        style={{ cursor: "pointer" }}
                      >
                        <td>
                          <div className={styles.personCell}>
                            <span
                              className={styles.avatarWrap}
                              aria-hidden="true"
                            >
                              <VisitorAvatar visitorId={avatarSeed} size={44} />
                            </span>
                            <div className={styles.personMeta}>
                              <div className={styles.personTitle}>
                                {acct.displayName || acct.email || acct.accountId}
                                <span
                                  className={`${styles.badge} ${
                                    acct.segment === "paid"
                                      ? styles.badgePaid
                                      : acct.segment === "active"
                                        ? styles.badgeActive
                                        : styles.badgeMuted
                                  }`}
                                >
                                  {SEGMENT_LABELS[acct.segment]}
                                </span>
                              </div>
                              {acct.email && acct.displayName ? (
                                <span className={styles.personEmail}>
                                  {acct.email}
                                </span>
                              ) : null}
                              <span className={styles.personSub}>
                                {acct.visitorIds.length} linked{" "}
                                {acct.visitorIds.length === 1
                                  ? "browser"
                                  : "browsers"}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className={styles.setupCell}>
                            <span
                              className={`${styles.badge} ${
                                acct.statusTone === "success"
                                  ? styles.badgePaid
                                  : acct.statusTone === "info"
                                    ? styles.badgeActive
                                    : acct.statusTone === "warning"
                                      ? styles.badgeWarn
                                      : styles.badgeMuted
                              }`}
                            >
                              {acct.statusLabel}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className={styles.acqCell}>
                            <div className={styles.sourceMeta}>
                              {Object.entries(acct.customFields ?? {})
                                .slice(0, 3)
                                .map(([k, v]) => (
                                  <span key={k}>
                                    {k}: {String(v ?? "—")}
                                  </span>
                                ))}
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className={styles.activityCell}>
                            <div className={styles.activityPrimary}>
                              {formatMoneyMinor(acct.paidMinor, acct.currency)}
                            </div>
                            <div className={styles.activitySub}>
                              {acct.paymentCount}{" "}
                              {acct.paymentCount === 1 ? "payment" : "payments"}
                            </div>
                          </div>
                        </td>
                        <td>
                          {formatDateInZoneShort(acct.registeredAt, timezone)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {totalRows > PAGE_SIZE && (
            <div className={styles.pagination}>
              <span>
                Showing {safePage * PAGE_SIZE + 1}–
                {Math.min(totalRows, (safePage + 1) * PAGE_SIZE)} of{" "}
                {formatCount(totalRows)} accounts
              </span>
              <div className={styles.paginationButtons}>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={safePage === 0 || loading}
                  onClick={() => setPage(safePage - 1)}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={(safePage + 1) * PAGE_SIZE >= totalRows || loading}
                  onClick={() => setPage(safePage + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <Person360Drawer
        websiteId={websiteId}
        target={activeDrawerTarget}
        timezone={timezone}
        onClose={closeDrawer}
        onFilterAnalytics={onFilterAnalytics}
      />
    </section>
  );
}
