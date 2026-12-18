"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { MentionRecord, NoteRecord } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import type { NoteMarker } from "./dashboardModel";
import { SocialMentions } from "./SocialMentions";
import { GitHubCommits } from "./GitHubCommits";
import { NotesApiKeys } from "./NotesApiKeys";
import styles from "./Dashboard.module.css";

export type NotesLayerProps = {
  websiteId: string;
  enabled: boolean;
  startAt: string;
  endAt: string;
  timezone: string;
  initialNotes: NoteRecord[];
  githubRepo?: string;
  children: (
    markers: NoteMarker[],
    editor: ReactNode,
    selectNote: (note: NoteMarker) => void,
  ) => ReactNode;
};

const control = styles.notesControl;
const utcInput = (time: number) => new Date(time).toISOString().slice(0, 23);

export function PrivateNotes({
  websiteId,
  enabled,
  startAt,
  endAt,
  timezone,
  initialNotes,
  githubRepo,
  children,
}: NotesLayerProps) {
  const client = useDashboardClient();
  const [visible, setVisible] = useState(
    () =>
      typeof window === "undefined" ||
      sessionStorage.getItem("datafest:analytics:notes") !== "hidden",
  );
  const [notes, setNotes] = useState<NoteRecord[]>(initialNotes);
  const [mentions, setMentions] = useState<MentionRecord[]>([]);
  const [mentionsLoading, setMentionsLoading] = useState(false);
  const [commitFilter, setCommitFilter] = useState("");
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [selectedPost, setSelectedPost] = useState<string | null>(null);
  const [platform, setPlatform] = useState("all");
  const [search, setSearch] = useState("");
  const [oldestFirst, setOldestFirst] = useState(false);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [text, setText] = useState("");
  const [time, setTime] = useState("");
  const [error, setError] = useState("");
  const [mentionsError, setMentionsError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  useEffect(() => {
    setNotes(initialNotes);
  }, [initialNotes]);

  const reloadNotes = useCallback(async () => {
    if (!enabled || !websiteId) return;
    try {
      const list = await client.listNotes(
        websiteId,
        Date.parse(startAt),
        Date.parse(endAt),
      );
      setNotes(list);
      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load notes. Try again.",
      );
    }
  }, [client, websiteId, enabled, startAt, endAt]);

  const loadMentions = useCallback(async () => {
    if (!enabled || !websiteId || platform === "none") return;
    if (!client.listMentions) {
      setMentions([]);
      setMentionsError("");
      return;
    }
    setMentionsLoading(true);
    setMentionsError("");
    try {
      const list = await client.listMentions(websiteId, {
        startAt: Date.parse(startAt),
        endAtExclusive: Date.parse(endAt),
        platform:
          platform === "x" || platform === "reddit" ? platform : undefined,
        limit: 100,
        offset: 0,
      });
      setMentions(
        Array.isArray(list) ? list : Array.isArray(list?.rows) ? list.rows : [],
      );
      setMentionsError("");
    } catch (err) {
      setMentions([]);
      setMentionsError(
        err instanceof Error
          ? err.message
          : "Could not load social mentions. Try again.",
      );
    } finally {
      setMentionsLoading(false);
    }
  }, [client, websiteId, enabled, startAt, endAt, platform]);

  useEffect(() => {
    if (!enabled) return;
    void reloadNotes();
    const unsub = client.subscribeLiveUpdates?.(websiteId, "notes", () => {
      void reloadNotes();
    });
    return () => unsub?.();
  }, [enabled, client, websiteId, reloadNotes]);

  useEffect(() => {
    if (enabled && platform !== "none") {
      void loadMentions();
    }
  }, [enabled, platform, loadMentions]);

  const manualNotes = notes.filter((note) => note.source === "manual");
  const githubNotes = notes.filter((note) => note.source === "github");

  const timeLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    dateStyle: "medium",
    timeStyle: "short",
  });

  const listed = manualNotes.filter((note) =>
    note.text.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  if (oldestFirst) listed.reverse();

  const showNotes = (show: boolean) => {
    setVisible(show);
    if (typeof window !== "undefined") {
      sessionStorage.setItem(
        "datafest:analytics:notes",
        show ? "visible" : "hidden",
      );
    }
  };

  const begin = (id: typeof editing, value: string, timestamp: number) => {
    setEditing(id);
    setText(value);
    setTime(utcInput(timestamp));
    setError("");
    setConfirmDelete(null);
  };

  const perform = async (operation: () => Promise<unknown>) => {
    setSaving(true);
    setError("");
    try {
      await operation();
      setEditing(null);
      setConfirmDelete(null);
      await reloadNotes();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not save the change. Try again.",
      );
    } finally {
      setSaving(false);
    }
  };

  const save = () => {
    const timestamp = Date.parse(time + "Z");
    if (!Number.isFinite(timestamp) || !text.trim()) {
      setError("Enter a note and a UTC date and time.");
      return;
    }
    if (editing && editing !== "new") {
      void perform(() =>
        client.updateNote(websiteId, editing, { timestamp, text: text.trim() }),
      );
      return;
    }
    void perform(() =>
      client.createNote(websiteId, { text: text.trim(), timestamp }),
    );
  };

  const socialMarkers: NoteMarker[] = mentions
    .filter((m) => platform === "all" || m.platform === platform)
    .map((m) => ({
      at: m.timestamp,
      label: m.text,
      url: m.externalUrl ?? undefined,
      source: m.platform,
    }));

  const commitMarkers: NoteMarker[] =
    commitFilter === "$hidden"
      ? []
      : githubNotes
          .filter((note) => {
            if (!commitFilter) return true;
            try {
              const parsed = note.metadataJson
                ? (JSON.parse(note.metadataJson) as { type?: string })
                : {};
              return parsed.type === commitFilter;
            } catch {
              return false;
            }
          })
          .map((note) => ({
            at: note.timestamp,
            label:
              note.text.split("\n", 1)[0] || note.externalId || "Commit",
            commitSha: note.externalId ?? undefined,
            source: "github",
          }));

  const manualMarkers: NoteMarker[] = visible
    ? manualNotes.map((note) => ({
        at: note.timestamp,
        label: note.text,
        id: note.id,
        source: "manual",
      }))
    : [];

  return children(
    [...socialMarkers, ...commitMarkers, ...manualMarkers],
    <>
      <div className={styles.notesControlsBetween}>
        <label className={styles.notesInlineCheck}>
          <input
            type="checkbox"
            checked={visible}
            onChange={(event) => showNotes(event.target.checked)}
          />{" "}
          Show private notes
        </label>
        <button
          type="button"
          className={control}
          disabled={saving}
          onClick={() => {
            showNotes(true);
            begin(
              "new",
              "",
              Math.min(
                Date.parse(endAt) - 1000,
                Math.max(Date.parse(startAt), Date.now()),
              ),
            );
          }}
        >
          Add note
        </button>
      </div>
      {error ? (
        <p className={styles.notesError} role="alert">
          {error}{" "}
          <button
            type="button"
            className={control}
            onClick={() => void reloadNotes()}
          >
            Retry
          </button>
        </p>
      ) : null}
      {mentionsError ? (
        <p className={styles.notesError} role="alert">
          {mentionsError}{" "}
          <button
            type="button"
            className={control}
            onClick={() => void loadMentions()}
          >
            Retry
          </button>
        </p>
      ) : null}
      {editing ? (
        <form
          className={styles.notesForm}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <label className={styles.notesFieldGroup}>
            Note
            <textarea
              required
              maxLength={500}
              className={control}
              disabled={saving}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <label className={styles.notesFieldGroup}>
            Date and time (UTC)
            <input
              type="datetime-local"
              step="0.001"
              required
              className={control}
              disabled={saving}
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </label>
          <div className={styles.notesBtnRow}>
            <button className={control} disabled={saving} type="submit">
              Save note
            </button>
            <button
              className={control}
              disabled={saving}
              type="button"
              onClick={() => {
                setEditing(null);
                setError("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
      {visible && manualNotes.length > 0 ? (
        <div className={styles.notesControlsWrap}>
          <label className={styles.notesTextSm}>
            Search notes{" "}
            <input
              type="search"
              maxLength={200}
              className={control}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label className={styles.notesTextSm}>
            Order{" "}
            <select
              className={control}
              value={oldestFirst ? "asc" : "desc"}
              onChange={(event) => setOldestFirst(event.target.value === "asc")}
            >
              <option value="desc">Newest first</option>
              <option value="asc">Oldest first</option>
            </select>
          </label>
        </div>
      ) : null}
      {visible && !listed.length ? (
        <p className={styles.notesMt2TextSm}>
          {search ? "No matching notes." : "No private notes in this period."}
        </p>
      ) : null}
      {visible && listed.length > 0 ? (
        <ul className={styles.notesList} aria-label="Private chart notes">
          {listed.map((note) => (
            <li key={note.id} className={styles.notesListItem}>
              <div className={styles.notesListItemMain}>
                <time
                  className={styles.notesMuted}
                  dateTime={new Date(note.timestamp).toISOString()}
                >
                  {timeLabel.format(note.timestamp)} · {timezone}
                </time>
                <p className={styles.notesItemBodyText}>{note.text}</p>
              </div>
              <button
                className={control}
                type="button"
                disabled={saving}
                onClick={() => begin(note.id, note.text, note.timestamp)}
              >
                Edit
              </button>
              {confirmDelete === note.id ? (
                <>
                  <button
                    type="button"
                    className={control}
                    disabled={saving}
                    onClick={() =>
                      void perform(() => client.deleteNote(websiteId, note.id))
                    }
                  >
                    Confirm delete
                  </button>
                  <button
                    className={control}
                    type="button"
                    disabled={saving}
                    onClick={() => setConfirmDelete(null)}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={control}
                  disabled={saving}
                  onClick={() => setConfirmDelete(note.id)}
                >
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <SocialMentions
        rows={mentions}
        selected={selectedPost}
        platform={platform}
        setPlatform={setPlatform}
        timezone={timezone}
        loading={mentionsLoading}
        refreshReddit={() => void loadMentions()}
      />
      <GitHubCommits
        notes={githubNotes}
        githubRepo={githubRepo}
        filter={commitFilter}
        setFilter={setCommitFilter}
        selected={selectedCommit}
        timezone={timezone}
      />
      <NotesApiKeys websiteId={websiteId} />
    </>,
    (note) => {
      setSelectedPost(note.url ?? null);
      setSelectedCommit(note.commitSha ?? null);
      if (note.id) begin(note.id, note.label, note.at);
    },
  );
}
