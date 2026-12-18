"use client";

import { useEffect, useRef } from "react";
import type { NoteRecord } from "@datafest/core";
import { isSafeHttpUrl } from "./dashboardModel";
import styles from "./Dashboard.module.css";

export function GitHubCommits({
  notes,
  githubRepo,
  filter,
  setFilter,
  selected,
  timezone,
}: {
  notes: NoteRecord[];
  githubRepo?: string;
  filter: string;
  setFilter: (type: string) => void;
  selected: string | null;
  timezone: string;
}) {
  const active = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) active.current?.focus();
  }, [selected]);

  const parsed = notes.map((note) => {
    let meta: { type?: string; author?: string; branches?: string[] } = {};
    if (note.metadataJson) {
      try {
        meta = JSON.parse(note.metadataJson) as typeof meta;
      } catch {
      }
    }
    return {
      note,
      commitType: meta.type || "commit",
      author: meta.author || note.authorName || "Repository commit",
      branches: meta.branches ?? [],
    };
  });

  const types = new Set(parsed.map((item) => item.commitType));
  if (filter && filter !== "$hidden") types.add(filter);

  const visible =
    filter === "$hidden"
      ? []
      : parsed.filter((item) => !filter || item.commitType === filter);

  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    dateStyle: "medium",
    timeStyle: "short",
  });

  return (
    <section className={styles.notesSectionBlock} aria-label="GitHub commits">
      <h3>GitHub commits</h3>
      {notes.length > 0 && (
        <label className={styles.notesTextSm}>
          Commit type{" "}
          <select
            className={styles.notesControl}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">All commits</option>
            {[...types].sort().map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
            <option value="$hidden">Hide commits</option>
          </select>
        </label>
      )}
      {notes.length === 0 && (
        <p className={styles.notesTextSm}>
          {githubRepo
            ? `No synced commits for ${githubRepo} in this period.`
            : "Connect GitHub in Settings > Integrations to annotate deploys and commits."}
        </p>
      )}
      {visible.length > 0 && (
        <ul aria-label="Commit history" className={styles.notesList}>
          {visible.map(({ note, author, branches }) => {
            const sha = note.externalId ?? undefined;
            const rawHref =
              note.externalUrl ||
              (githubRepo && sha
                ? `https://github.com/${githubRepo}/commit/${sha}`
                : undefined);
            const href = isSafeHttpUrl(rawHref) ? rawHref.trim() : null;
            return (
              <li
                key={note.id}
                ref={sha === selected ? active : undefined}
                tabIndex={-1}
                className={styles.notesPostItem}
                aria-current={sha === selected || undefined}
              >
                {href ? (
                  <a
                    className={styles.notesWrapPre}
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {note.text || sha?.slice(0, 7) || "Commit"}
                  </a>
                ) : (
                  <span className={styles.notesWrapPre}>
                    {note.text || sha?.slice(0, 7) || "Commit"}
                  </span>
                )}
                <span>{author}</span>
                {branches.length > 0 && (
                  <span className={styles.notesWrapWords}>
                    {branches.join(", ")}
                  </span>
                )}
                <time dateTime={new Date(note.timestamp).toISOString()}>
                  {format.format(note.timestamp)} · {timezone}
                </time>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
