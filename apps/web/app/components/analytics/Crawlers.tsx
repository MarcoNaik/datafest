"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  BotTrafficResult,
  CrawlerCategory,
  ReportInterval,
} from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import {
  compact,
  count,
  downloadText,
  toCSV,
  type ExploreInterval,
  type WindowSpec,
} from "./dashboardModel";
import {
  CRAWLER_GROUPS,
  aggregateCrawlerProviders,
  filterCrawlerPages,
} from "./crawlerModel";
import { CrawlerPlot, crawlerColors, type CrawlerSeries } from "./CrawlerPlot";
import { Icon } from "./Controls";
import s from "./Dashboard.module.css";
import c from "./Crawlers.module.css";

function GroupIcon({ group }: { group: CrawlerCategory }) {
  return (
    <svg
      aria-hidden="true"
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {group === "answer_fetch" && (
        <>
          <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
          <path d="M20 3v4" />
          <path d="M22 5h-4" />
          <path d="M4 17v2" />
          <path d="M5 18H3" />
        </>
      )}
      {group === "search_index" && (
        <>
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </>
      )}
      {group === "training" && (
        <>
          <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
          <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
          <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
          <path d="M17.599 6.5a3 3 0 0 0 .399-1.375" />
          <path d="M6.003 5.125A3 3 0 0 0 6.401 6.5" />
          <path d="M3.477 10.896a4 4 0 0 1 .585-.396" />
          <path d="M19.938 10.5a4 4 0 0 1 .585.396" />
          <path d="M6 18a4 4 0 0 1-1.967-.516" />
          <path d="M19.967 17.484A4 4 0 0 1 18 18" />
        </>
      )}
      {group === "ai_crawler" && (
        <>
          <path d="M10.1 2.182a10 10 0 0 1 3.8 0" />
          <path d="M13.9 21.818a10 10 0 0 1-3.8 0" />
          <path d="M17.609 3.721a10 10 0 0 1 2.69 2.7" />
          <path d="M2.182 13.9a10 10 0 0 1 0-3.8" />
          <path d="M20.279 17.609a10 10 0 0 1-2.7 2.69" />
          <path d="M21.818 10.1a10 10 0 0 1 0 3.8" />
          <path d="M3.721 6.391a10 10 0 0 1 2.7-2.69" />
          <path d="M6.391 20.279a10 10 0 0 1-2.69-2.7" />
        </>
      )}
    </svg>
  );
}

function ProviderIcon({ name, color }: { name: string; color: string }) {
  const key = name.toLowerCase();
  if (/openai|chatgpt|gptbot|oai-/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill="currentColor"
        style={{ flexShrink: 0 }}
      >
        <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z" />
      </svg>
    );
  }
  if (/claude|anthropic/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill="#d97757"
        style={{ flexShrink: 0 }}
      >
        <path d="M12 2.2c.5 0 .92.37.98.87l.72 5.79 4.5-3.68a1 1 0 0 1 1.4.14 1 1 0 0 1-.13 1.4l-4.56 3.73 5.79.72a1 1 0 0 1 0 1.98l-5.79.72 4.56 3.73a1 1 0 0 1-1.27 1.54l-4.5-3.68-.72 5.79a1 1 0 0 1-1.96 0l-.72-5.79-4.5 3.68a1 1 0 0 1-1.27-1.54l4.56-3.73-5.79-.72a1 1 0 0 1 0-1.98l5.79-.72-4.56-3.73a1 1 0 0 1 1.27-1.54l4.5 3.68.72-5.79c.06-.5.48-.87.98-.87Z" />
      </svg>
    );
  }
  if (/gemini/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill="#4285f4"
        style={{ flexShrink: 0 }}
      >
        <path d="M12 2a10 10 0 0 0 10 10 10 10 0 0 0-10 10A10 10 0 0 0 2 12 10 10 0 0 0 12 2Z" />
      </svg>
    );
  }
  if (/google/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        style={{ flexShrink: 0 }}
      >
        <path
          fill="#4285f4"
          d="M21.6 12.2c0-.7-.1-1.4-.2-2.1H12v4h5.4c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.4Z"
        />
        <path
          fill="#34a853"
          d="M12 22c2.7 0 5-1 6.6-2.4l-3.2-2.5c-.9.6-2 .9-3.4.9-2.6 0-4.8-1.7-5.6-4H3.1v2.6C4.8 19.9 8.1 22 12 22Z"
        />
        <path
          fill="#fbbc05"
          d="M6.4 14a6 6 0 0 1 0-4V7.4H3.1a10 10 0 0 0 0 9.2Z"
        />
        <path
          fill="#ea4335"
          d="M12 6c1.5 0 2.8.5 3.8 1.5l2.8-2.8A9.7 9.7 0 0 0 12 2c-3.9 0-7.2 2.1-8.9 5.4L6.4 10c.8-2.3 3-4 5.6-4Z"
        />
      </svg>
    );
  }
  if (/perplexity/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill="none"
        stroke="#20b8cd"
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ flexShrink: 0 }}
      >
        <path d="M12 3v18M5 6.5l7 5.5 7-5.5M5 17.5l7-5.5 7 5.5M5 6.5v11M19 6.5v11" />
      </svg>
    );
  }
  if (/duckduck/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        style={{ flexShrink: 0 }}
      >
        <circle cx="12" cy="12" r="10" fill="#de5833" />
        <path
          fill="#ffffff"
          d="M9.2 14.5c0-2.7 1.4-5.7 3.7-5.7 1.9 0 2.7 1.7 2.9 3.6l2.4.7c.4.1.4.7 0 .9l-2.6.8c-.3 1.4-1.3 2.7-2.8 2.7-2.1 0-3.6-1.2-3.6-3Z"
        />
        <circle cx="13.5" cy="11.2" r="0.9" fill="#262626" />
      </svg>
    );
  }
  if (/apple/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill="currentColor"
        style={{ flexShrink: 0 }}
      >
        <path d="M16.37 1.43c0 1.14-.49 2.21-1.29 2.95-.82.77-1.95 1.24-3.03 1.16-.1-1.08.44-2.21 1.21-2.99.83-.83 2.09-1.43 3.11-1.48.01.12.01.24 0 .36ZM20.23 17.24c-.57 1.28-.85 1.85-1.59 2.98-1.03 1.56-2.48 3.51-4.28 3.52-1.6.02-2.01-1.04-4.18-1.03-2.17.01-2.63 1.05-4.23 1.03-1.8-.01-3.17-1.77-4.2-3.33C-.94 16.3-.95 11.46 1.57 8.46c1.21-1.44 3.12-2.28 4.91-2.28 1.83 0 2.98 1.04 4.49 1.04 1.47 0 2.36-1.04 4.48-1.04 1.59 0 3.28.87 4.49 2.37-3.95 2.16-3.31 7.8.29 8.69Z" />
      </svg>
    );
  }
  if (/bing|microsoft/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        style={{ flexShrink: 0 }}
      >
        <rect x="2" y="2" width="9.2" height="9.2" rx="1" fill="#f25022" />
        <rect x="12.8" y="2" width="9.2" height="9.2" rx="1" fill="#7fba00" />
        <rect x="2" y="12.8" width="9.2" height="9.2" rx="1" fill="#00a4ef" />
        <rect x="12.8" y="12.8" width="9.2" height="9.2" rx="1" fill="#ffb900" />
      </svg>
    );
  }
  if (/meta|facebook/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill="none"
        stroke="#0081fb"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ flexShrink: 0 }}
      >
        <path d="M18.2 17c-2.5 0-4.2-3.5-6.2-6.5C10 7.5 8.3 7 6.5 7 4 7 2.5 9.2 2.5 12s1.5 5 4 5c2.2 0 3.7-2 5.5-5 1.8-3 3.3-5 5.5-5 2.5 0 4 2.2 4 5s-1.5 5-3.3 5Z" />
      </svg>
    );
  }
  if (/byte|tiktok/.test(key)) {
    return (
      <svg
        aria-hidden="true"
        width={16}
        height={16}
        viewBox="0 0 24 24"
        style={{ flexShrink: 0 }}
      >
        <rect x="3" y="8" width="3" height="10" rx="1.5" fill="#325ab4" />
        <rect x="8" y="5" width="3" height="14" rx="1.5" fill="#3c8cff" />
        <rect x="13" y="9" width="3" height="9" rx="1.5" fill="#00c8d2" />
        <rect x="18" y="4" width="3" height="15" rx="1.5" fill="#78e6dc" />
      </svg>
    );
  }
  return (
    <span
      style={{ color, display: "inline-flex", flexShrink: 0 }}
      aria-hidden="true"
    >
      <Icon name="bot" size={14} />
    </span>
  );
}

type Props = {
  websiteId: string;
  span: WindowSpec;
  comparison?: WindowSpec | null;
  interval: ExploreInterval;
  filtered: boolean;
  asOf: number;
  drill: (start: number, end: number) => void;
};

export function Crawlers(props: Props) {
  if (props.filtered) {
    return (
      <section className={s.crawlers} aria-label="Crawler traffic">
        <p className={c.coverage}>
          Clear visitor filters to view crawler traffic.
        </p>
      </section>
    );
  }
  return (
    <CrawlerCard
      key={props.websiteId + props.span.startAt + props.span.endAt + props.interval}
      {...props}
    />
  );
}

function CrawlerCard({
  websiteId,
  span,
  comparison,
  interval,
  asOf,
  drill,
}: Props) {
  const client = useDashboardClient();
  const [group, setGroup] = useState<CrawlerCategory>("answer_fetch");
  const [provider, setProvider] = useState("");
  const [mode, setMode] = useState<"providers" | "paths" | "settings">(
    "providers",
  );
  const [search, setSearch] = useState("");
  const [hidden, setHidden] = useState<string[]>([]);
  const [hover, setHover] = useState("");
  const [botReport, setBotReport] = useState<BotTrafficResult | null>(null);
  const [priorReport, setPriorReport] = useState<BotTrafficResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);

  const reportInterval: ReportInterval =
    interval === "minute" ? "hour" : interval;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const startAt = Date.parse(span.startAt);
    const endAtExclusive = Date.parse(span.endAt);
    const loadCurrent = client.getBotTraffic(websiteId, {
      startAt,
      endAtExclusive,
      timezone: span.timezone,
      interval: reportInterval,
      asOf,
    });
    const loadPrior = comparison
      ? client.getBotTraffic(websiteId, {
          startAt: Date.parse(comparison.startAt),
          endAtExclusive: Date.parse(comparison.endAt),
          timezone: comparison.timezone,
          interval: reportInterval,
          asOf,
        })
      : Promise.resolve(null);

    void Promise.all([loadCurrent, loadPrior]).then(
      ([curr, prev]) => {
        if (!active) return;
        setBotReport(curr);
        setPriorReport(prev);
        setError("");
        setLoading(false);
      },
      (err) => {
        if (!active) return;
        setBotReport(null);
        setPriorReport(null);
        setError(
          err instanceof Error
            ? err.message
            : "Could not load crawler traffic.",
        );
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [client, websiteId, span, comparison, reportInterval, asOf, retryCount]);

  const currentList = useMemo(
    () => aggregateCrawlerProviders(botReport, group),
    [botReport, group],
  );
  const priorList = useMemo(
    () => aggregateCrawlerProviders(priorReport, group),
    [priorReport, group],
  );

  const currentRows = new Map(currentList.map((row) => [row.provider, row]));
  const priorRows = new Map(priorList.map((row) => [row.provider, row]));
  const items = [...new Set([...currentRows.keys(), ...priorRows.keys()])].sort(
    (a, b) =>
      (currentRows.get(b)?.events ?? 0) - (currentRows.get(a)?.events ?? 0) ||
      a.localeCompare(b),
  );
  const visible = items.flatMap((name, index) =>
    !hidden.includes(name) && (!provider || name === provider)
      ? [{ provider: name, index }]
      : [],
  );
  const selected = new Set(visible.map((v) => v.provider));
  const pathRows =
    mode === "paths"
      ? filterCrawlerPages(botReport, group, selected, search)
      : [];

  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: span.timezone,
    day: "numeric",
    month: "short",
    ...(interval === "minute" || interval === "hour"
      ? { hour: "2-digit", minute: "2-digit" }
      : {}),
  });
  const tickFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: span.timezone,
    ...(interval === "minute" || interval === "hour"
      ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
      : { day: "numeric", month: "short" }),
  });

  const seriesBuckets = botReport?.series ?? [];
  const priorBuckets = priorReport?.series ?? [];
  const data: CrawlerSeries[] = seriesBuckets.map((bucket, i) => {
    const nextStart =
      seriesBuckets[i + 1]?.startAt ?? Date.parse(span.endAt);
    const row: CrawlerSeries = {
      at: bucket.startAt,
      until: nextStart,
      priorAt: priorBuckets[i]?.startAt,
    };
    for (const { provider: prov, index } of visible) {
      row["current" + index] = currentRows.get(prov)?.series[i] ?? 0;
      row["prior" + index] = priorReport
        ? priorRows.get(prov)?.series[i] ?? 0
        : undefined;
    }
    return row;
  });

  const groupTotal = (key: CrawlerCategory, res: BotTrafficResult | null) => {
    if (!res) return 0;
    if (key === "answer_fetch") return res.summary.aiAnswerRequests;
    if (key === "search_index") return res.summary.indexingRequests;
    if (key === "training") return res.summary.trainingRequests;
    return res.summary.otherCrawlerRequests;
  };

  const requests = groupTotal(group, botReport);
  const fileScope =
    span.startAt + " – " + span.endAt + " (end exclusive) · " + span.timezone;

  const exportChart = () =>
    downloadText(
      toCSV([
        [
          "Category",
          "Provider",
          "Interval start UTC",
          "Requests",
          ...(priorReport
            ? ["Previous interval start UTC", "Previous requests"]
            : []),
          "Selection",
        ],
        ...data.flatMap((row) =>
          visible.map(({ provider: prov, index }) => [
            group,
            prov,
            new Date(row.at).toISOString(),
            row["current" + index] ?? "",
            ...(priorReport
              ? [
                  row.priorAt === undefined
                    ? ""
                    : new Date(row.priorAt).toISOString(),
                  row["prior" + index] ?? "",
                ]
              : []),
            fileScope,
          ]),
        ),
        ...(!visible.length
          ? [
              [
                group,
                null,
                null,
                null,
                ...(priorReport ? [null, null] : []),
                fileScope,
              ],
            ]
          : []),
      ]),
      "crawler-requests.csv",
    );

  return (
    <section className={s.crawlers} aria-label="Crawler traffic">
      <div className={s.row + " " + c.header}>
        <div className={s.tabset + " " + c.tabs}>
          {CRAWLER_GROUPS.map(({ key, label }) => {
            const totalForGroup = groupTotal(key, botReport);
            if (
              key === "ai_crawler" &&
              !totalForGroup &&
              !groupTotal(key, priorReport)
            ) {
              return null;
            }
            return (
              <button
                type="button"
                key={key}
                aria-pressed={group === key}
                onClick={() => {
                  setGroup(key);
                  setProvider("");
                  setSearch("");
                  setHover("");
                }}
              >
                <span className={c.tabIcon} aria-hidden="true">
                  <GroupIcon group={key} />
                </span>
                {label} <small>{compact(totalForGroup)}</small>
              </button>
            );
          })}
        </div>
        <div className={s.botActions + " " + c.actions}>
          <button
            type="button"
            aria-pressed={mode === "providers"}
            onClick={() => setMode("providers")}
          >
            <Icon name="bot" size={12} />
            Crawlers
          </button>
          <button
            type="button"
            aria-label="Crawler pages"
            title="Pages"
            aria-pressed={mode === "paths"}
            onClick={() => setMode("paths")}
          >
            <Icon name="note" size={14} />
          </button>
          <button
            type="button"
            aria-label="Manage crawlers"
            title="Chart settings"
            aria-pressed={mode === "settings"}
            onClick={() => setMode("settings")}
          >
            <Icon name="sliders" size={14} />
          </button>
          <button
            type="button"
            aria-label="Export crawler requests CSV"
            title="Export crawler requests CSV"
            onClick={exportChart}
          >
            <Icon name="download" size={14} />
          </button>
        </div>
      </div>

      {error ? (
        <div role="alert" className={s.errorBanner}>
          <span>{error}</span>
          <button
            type="button"
            className={s.errorRetry}
            onClick={() => setRetryCount((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      ) : null}

      <div className={s.botGrid + " " + c.grid}>
        {visible.length && data.length ? (
          <CrawlerPlot
            data={data}
            traces={visible}
            prior={!!priorReport}
            format={format}
            tickFormat={tickFormat}
            start={Date.parse(span.startAt)}
            hover={hover}
            drill={drill}
            asOf={asOf}
          />
        ) : (
          <div className={s.botPlot}>
            <p className={s.blank}>
              {loading
                ? "Loading crawler activity…"
                : error
                  ? "Crawler traffic could not be loaded."
                  : items.length
                    ? "Select a crawler to display its traffic."
                    : "No requests for this category in this period."}
            </p>
          </div>
        )}
        <div className={s.botList}>
          {mode === "settings" && (
            <>
              <b>Visible providers</b>
              {botReport && (
                <p>
                  IP verification matched{" "}
                  {count(
                    [...currentRows.values()].reduce(
                      (acc, row) => acc + row.verified,
                      0,
                    ),
                  )}{" "}
                  of {count(requests)} observed requests in this category.
                </p>
              )}
              {items.map((name) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    checked={!hidden.includes(name)}
                    onChange={() => {
                      setProvider("");
                      setHidden((v) =>
                        v.includes(name)
                          ? v.filter((p) => p !== name)
                          : [...v, name],
                      );
                    }}
                  />
                  {name}
                </label>
              ))}
              <button
                type="button"
                onClick={() => {
                  setHidden([]);
                  setProvider("");
                  setMode("providers");
                }}
              >
                Show all providers
              </button>
            </>
          )}
          {mode === "paths" && (
            <>
              <input
                placeholder="Search paths, e.g. /docs/*"
                aria-label="Search crawler paths"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {provider && (
                <button type="button" onClick={() => setProvider("")}>
                  {provider}
                  <Icon name="close" size={12} />
                </button>
              )}
              {pathRows.map((row) => (
                <div key={row.path}>
                  <span title={row.path}>{row.path}</span>
                  <b>{count(row.requests)}</b>
                </div>
              ))}
              {!pathRows.length && <p>No matching pages</p>}
              <button
                type="button"
                onClick={() =>
                  downloadText(
                    toCSV([
                      ["Page", "Observed requests", "Verified requests", "Selection"],
                      ...pathRows.map((row) => [
                        row.path,
                        row.requests,
                        row.verified,
                        fileScope,
                      ]),
                    ]),
                    "crawler-pages.csv",
                  )
                }
              >
                <Icon name="download" size={14} /> Export CSV
              </button>
            </>
          )}
          {mode === "providers" &&
            items.map((name, i) => (
              <button
                type="button"
                key={name}
                className={s.provider}
                aria-pressed={provider === name}
                onMouseEnter={() => setHover(name)}
                onMouseLeave={() => setHover("")}
                onClick={() => {
                  setProvider(provider === name ? "" : name);
                  setHidden((h) => h.filter((p) => p !== name));
                }}
                title={"Isolate " + name}
              >
                <span
                  style={{
                    width:
                      (100 * (currentRows.get(name)?.events ?? 0)) /
                        Math.max(1, currentRows.get(items[0])?.events ?? 0) +
                      "%",
                    background: crawlerColors[i % crawlerColors.length],
                  }}
                />
                <ProviderIcon
                  name={name}
                  color={crawlerColors[i % crawlerColors.length]}
                />
                {name}
                <strong>
                  {compact(currentRows.get(name)?.events ?? 0)}
                </strong>
                {priorReport && (
                  <small className={c.priorPill} title="Previous period">
                    Prev {compact(priorRows.get(name)?.events ?? 0)}
                  </small>
                )}
              </button>
            ))}
          {mode === "providers" && !items.length && !loading && !error && (
            <p>No active crawlers</p>
          )}
        </div>
      </div>
    </section>
  );
}
