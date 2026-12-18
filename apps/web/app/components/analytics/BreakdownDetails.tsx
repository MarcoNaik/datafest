"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { breakdownCsv, downloadText } from "./dashboardModel";
import { BreakdownIcon, breakdownLabel } from "./BreakdownValue";
import styles from "./Breakdowns.module.css";

export type DetailColumn<K extends string> = {
  key: K;
  label: string;
  help?: string;
  csvLabel?: string;
};

type DetailRow<K extends string> = { value: string; hostname?: string } & Partial<
  Record<K, number | null>
>;

const pageSize = 50;

export function BreakdownDetails<K extends string, R extends DetailRow<K>>({
  dimension,
  label,
  rows,
  columns,
  initialColumns,
  initialSort,
  ascending,
  format,
  onClose,
  onFilter,
  change,
  options,
  rowId,
  cell,
  description,
  csv,
  selectRow,
  coverage,
  canSelect,
  rowAction = "Filter",
  siteDomain,
}: {
  dimension: string;
  label: string;
  rows: R[];
  columns: DetailColumn<K>[];
  initialColumns: K[];
  initialSort: K;
  ascending: boolean;
  format: (value: number | null | undefined, key: K) => string;
  onClose: () => void;
  onFilter?: (key: string, value: string) => void;
  change?: (row: R, key: K) => ReactNode;
  options?: ReactNode;
  coverage?: string;
  rowId?: (row: R) => string;
  cell?: (row: R, key: K) => string;
  description?: (row: R, key: K) => string;
  csv?: (rows: R[], columns: DetailColumn<K>[]) => string;
  selectRow?: (row: R) => void;
  rowAction?: string;
  canSelect?: (row: R) => boolean;
  siteDomain?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const tools = useRef<HTMLDetailsElement>(null);
  const heading = useId();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [visible, setVisible] = useState(initialColumns);
  const [order, setOrder] = useState<{ key: K | "value"; ascending: boolean }>({
    key: initialSort,
    ascending,
  });

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    const hosts = new Map<string, Set<string>>();
    for (const row of rows) {
      const values = hosts.get(row.value) ?? new Set<string>();
      if (row.hostname) values.add(row.hostname);
      hosts.set(row.value, values);
    }
    const cleanSiteDomain = siteDomain?.toLowerCase().replace(/^www\./, "");
    const items = rows
      .map((row) => {
        const cleanHost = row.hostname?.toLowerCase().replace(/^www\./, "");
        const isPageDim = dimension === "page" || dimension === "path";
        const omitHost =
          !row.hostname ||
          (cleanSiteDomain && cleanHost === cleanSiteDomain) ||
          (hosts.get(row.value)?.size ?? 0) <= 1;
        return {
          row,
          name: (row.hostname ?? "") + breakdownLabel(row.value, dimension),
          display:
            (isPageDim && omitHost ? "" : (row.hostname ?? "")) +
            breakdownLabel(row.value, dimension),
        };
      })
      .filter((item) => item.name.toLowerCase().includes(term));

    return items.sort((a, b) => {
      const key = order.key;
      if (key === "value") {
        return a.name.localeCompare(b.name) * (order.ascending ? 1 : -1);
      }
      const left = a.row[key];
      const right = b.row[key];
      if (left == null || right == null) {
        return Number(left == null) - Number(right == null);
      }
      return (
        (left - right) * (order.ascending ? 1 : -1) ||
        a.name.localeCompare(b.name)
      );
    });
  }, [rows, dimension, query, order, siteDomain]);

  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  const shown = columns.filter((column) => visible.includes(column.key));
  const toggleSort = (key: K | "value") => {
    setLimit(pageSize);
    setOrder({
      key,
      ascending: order.key === key ? !order.ascending : key === "value",
    });
  };
  const sortState = (key: K | "value") =>
    order.key === key
      ? order.ascending
        ? "ascending"
        : "descending"
      : "none";

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={heading}
      onCancel={onClose}
      onClick={(event) => {
        if (tools.current?.open && !tools.current.contains(event.target as Node)) {
          tools.current.open = false;
        }
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom
        ) {
          onClose();
        }
      }}
    >
      <header className={styles.dialogHeader}>
        <h2 id={heading}>{label}</h2>
        <input
          className={styles.search}
          type="search"
          value={query}
          placeholder="Search…"
          aria-label={`Search ${label}`}
          onChange={(event) => {
            setQuery(event.target.value);
            setLimit(pageSize);
          }}
          autoFocus
        />
        <details className={styles.columns} ref={tools}>
          <summary aria-label="Metrics and export" title="Metrics and export">
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="1" />
              <circle cx="19" cy="12" r="1" />
              <circle cx="5" cy="12" r="1" />
            </svg>
          </summary>
          <div>
            {coverage && <p className={styles.reportCoverage}>{coverage}</p>}
            {options}
            {columns.map((column) => (
              <label key={column.key} title={column.help}>
                <input
                  type="checkbox"
                  checked={visible.includes(column.key)}
                  onChange={() =>
                    setVisible(
                      visible.includes(column.key)
                        ? visible.filter((key) => key !== column.key)
                        : [...visible, column.key],
                    )
                  }
                />
                {column.label}
              </label>
            ))}
            <button
              type="button"
              className={styles.exportButton}
              onClick={() => {
                downloadText(
                  csv
                    ? csv(
                        filtered.map((item) => item.row),
                        shown,
                      )
                    : breakdownCsv<K>(
                        dimension,
                        shown.map((column) => ({
                          key: column.key,
                          label: column.csvLabel ?? column.label,
                        })),
                        filtered.map(({ row, name }) =>
                          row.hostname ? { ...row, value: name } : row,
                        ),
                        coverage,
                      ),
                  `datafest-${dimension}.csv`,
                );
                if (tools.current) tools.current.open = false;
              }}
            >
              Export CSV
            </button>
          </div>
        </details>
        <button
          type="button"
          className={styles.close}
          onClick={onClose}
          aria-label="Close details"
        >
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>
      </header>
      <div
        className={styles.tableScroll}
        tabIndex={0}
        role="region"
        aria-label={`${label} results`}
      >
        <table>
          <thead>
            <tr>
              <th scope="col" aria-sort={sortState("value")}>
                <button type="button" onClick={() => toggleSort("value")}>
                  {label}
                </button>
              </th>
              {shown.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={sortState(column.key)}
                >
                  <button
                    type="button"
                    title={column.help}
                    onClick={() => toggleSort(column.key)}
                  >
                    {column.label}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.slice(0, limit).map(({ row, name, display }) => (
              <tr
                key={
                  rowId?.(row) ?? JSON.stringify([row.hostname, row.value])
                }
              >
                <td>
                  {onFilter || (selectRow && (!canSelect || canSelect(row))) ? (
                    <button
                      type="button"
                      className={styles.tableValue}
                      title={`${rowAction} ${label}: ${name}`}
                      onClick={() => {
                        if (selectRow) selectRow(row);
                        else onFilter?.(dimension, row.value);
                        onClose();
                      }}
                    >
                      <BreakdownIcon kind={dimension} value={row.value} />
                      <span>{display}</span>
                    </button>
                  ) : (
                    <span className={styles.tableValue} title={name}>
                      <BreakdownIcon kind={dimension} value={row.value} />
                      <span>{display}</span>
                    </span>
                  )}
                  {dimension === "xLink" &&
                    /^https:\/\/x\.com\/(?:i\/web\/status\/\d{1,25}|[a-z0-9_]{1,15})$/.test(
                      row.value,
                    ) && (
                      <a
                        href={row.value}
                        target="_blank"
                        rel="noreferrer"
                        className={styles.externalLink}
                        aria-label={"Open " + name + " on X"}
                      >
                        Open on X
                        <svg
                          aria-hidden="true"
                          width="14"
                          height="14"
                          viewBox="0 0 16 16"
                          fill="currentColor"
                        >
                          <path
                            fillRule="evenodd"
                            d="M4.22 11.78a.75.75 0 0 1 0-1.06L9.44 5.5H5.75a.75.75 0 0 1 0-1.5h5.5a.75.75 0 0 1 .75.75v5.5a.75.75 0 0 1-1.5 0V6.56l-5.22 5.22a.75.75 0 0 1-1.06 0Z"
                            clipRule="evenodd"
                          />
                        </svg>
                      </a>
                    )}
                </td>
                {shown.map((column) => (
                  <td
                    key={column.key}
                    title={description?.(row, column.key) ?? column.help}
                  >
                    {cell
                      ? cell(row, column.key)
                      : format(row[column.key], column.key)}
                    {change?.(row, column.key)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {limit < filtered.length && (
          <button
            type="button"
            className={styles.loadMore}
            onClick={() => setLimit((count) => count + pageSize)}
          >
            Load more ({filtered.length - limit})
          </button>
        )}
        {!filtered.length && (
          <p className={styles.detailEmpty} role="status">
            No matching values.
          </p>
        )}
      </div>
    </dialog>
  );
}
