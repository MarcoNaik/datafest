"use client";

import { useEffect, useRef } from "react";
import type { MentionRecord } from "@datafest/core";
import { isSafeHttpUrl } from "./dashboardModel";
import styles from "./Dashboard.module.css";

export function SocialMentions({
  rows,
  selected,
  platform,
  setPlatform,
  loading,
  refreshReddit,
  timezone,
}: {
  rows: MentionRecord[];
  selected: string | null;
  platform: string;
  setPlatform: (value: string) => void;
  loading?: boolean;
  refreshReddit: () => void;
  timezone: string;
}) {
  const focused = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) focused.current?.focus();
  }, [selected]);

  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    dateStyle: "medium",
    timeStyle: "short",
  });

  return (
    <section className={styles.notesSectionBlock} aria-label="Social mentions">
      <h3>Social mentions</h3>
      <div className={styles.notesControlsRow}>
        <label className={styles.notesInlineLabel}>
          Show{" "}
          <select
            className={styles.notesControl}
            aria-label="Mention platform"
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
          >
            <option value="all">X and Reddit</option>
            <option value="x">X</option>
            <option value="reddit">Reddit</option>
            <option value="none">Hide mentions</option>
          </select>
        </label>
        <button
          type="button"
          className={styles.notesControl}
          disabled={loading}
          onClick={refreshReddit}
        >
          {loading ? "Searching…" : "Refresh mentions"}
        </button>
      </div>
      {platform !== "none" && rows.length === 0 && !loading && (
        <p className={styles.notesTextSm}>No social mentions recorded in this period.</p>
      )}
      {platform !== "none" && rows.length > 0 && (
        <ul className={styles.notesList} aria-label="Social posts">
          {rows.map((row) => (
            <li
              key={row.id}
              ref={
                row.externalUrl && row.externalUrl === selected
                  ? focused
                  : undefined
              }
              aria-current={
                row.externalUrl && row.externalUrl === selected
                  ? true
                  : undefined
              }
              tabIndex={-1}
              className={styles.notesPostItem}
            >
              {isSafeHttpUrl(row.externalUrl) ? (
                <a
                  href={row.externalUrl.trim()}
                  target="_blank"
                  rel="noreferrer"
                  className={styles.notesExternalLink}
                >
                  <span className={styles.notesWrapWords}>{row.text}</span>
                  <svg
                    aria-hidden="true"
                    width={12}
                    height={12}
                    viewBox="0 0 16 16"
                    fill="currentColor"
                    className={styles.notesExternalIcon}
                  >
                    <path
                      fillRule="evenodd"
                      d="M4.22 11.78a.75.75 0 0 1 0-1.06L9.44 5.5H5.75a.75.75 0 0 1 0-1.5h5.5a.75.75 0 0 1 .75.75v5.5a.75.75 0 0 1-1.5 0V6.56l-5.22 5.22a.75.75 0 0 1-1.06 0Z"
                      clipRule="evenodd"
                    />
                  </svg>
                </a>
              ) : (
                <span className={styles.notesWrapWords}>{row.text}</span>
              )}
              <span>
                {row.platform === "reddit" && row.subreddit
                  ? `r/${row.subreddit}${row.score != null ? ` · ${row.score} score` : ""}${row.commentsCount != null ? ` · ${row.commentsCount} comments` : ""}`
                  : row.authorHandle
                    ? `${row.platform.toUpperCase()} · ${row.authorHandle}`
                    : row.platform.toUpperCase()}
              </span>
              <time dateTime={new Date(row.timestamp).toISOString()}>
                {time.format(row.timestamp)} · {timezone}
              </time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
