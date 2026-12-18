"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { goalEditorPalette, type GoalDefinitionPatch } from "@datafest/core";
import { createPortal } from "react-dom";
import type { useGoalPreferences } from "./GoalPreferences";
import { Icon } from "./Controls";
import layout from "./Conversions.module.css";
import styles from "./GoalControls.module.css";

export type GoalSetting = GoalDefinitionPatch;
export type GoalControlItem = { id: string; label: string; count: string };

function GoalDialog({
  title,
  close,
  children,
  locked = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  locked?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) close();
      }}
      onClick={(event) => {
        if (!locked && event.target === event.currentTarget) close();
      }}
    >
      <div className={styles.dialogInner}>
        <header>
          <h2>{title}</h2>
          <button
            type="button"
            aria-label={"Close " + title.toLowerCase()}
            disabled={locked}
            onClick={close}
          >
            <svg
              width={16}
              height={16}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

const jsExample = `window.datafest?.("signup_started", {
  plan: "pro",
  source: "pricing",
});`;

const htmlExample = `<button
  data-fest-goal="signup_started"
  data-fest-goal-plan="pro"
>
  Start trial
</button>`;

function GoalHelpIcon({ kind }: { kind: "javascript" | "html" | "api" }) {
  return (
    <span className={styles.helpIcon} aria-hidden="true">
      <svg
        width={16}
        height={16}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {kind === "javascript" ? (
          <>
            <polyline points="16 18 22 12 16 6" />
            <polyline points="8 6 2 12 8 18" />
          </>
        ) : kind === "html" ? (
          <>
            <path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4" />
            <path d="M14 2v4a2 2 0 0 0 2 2h4" />
            <path d="m5 12-3 3 3 3" />
            <path d="m9 18 3-3-3-3" />
          </>
        ) : (
          <>
            <path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1" />
            <path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1" />
          </>
        )}
      </svg>
    </span>
  );
}

export function GoalToolbar({
  websiteId,
  toolbar,
  query,
  setQuery,
  items,
  preferences,
  readOnly = false,
}: {
  websiteId: string;
  toolbar: HTMLDivElement | null;
  query: string;
  setQuery: (value: string) => void;
  items: GoalControlItem[];
  preferences: ReturnType<typeof useGoalPreferences>;
  readOnly?: boolean;
}) {
  const [help, setHelp] = useState(false);
  const [guide, setGuide] = useState(false);
  const [showOther, setShowOther] = useState(false);
  const [draft, setDraft] = useState<GoalDefinitionPatch[] | null>(null);
  const { settings, busy, warning, saveDefinitions } = preferences;
  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://your-host.example";
  const serverExample = `await fetch("${origin}/api/goal", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    websiteId: ${JSON.stringify(websiteId)},
    name: "workspace_created",
    visitorId,
    metadata: { plan: "pro" },
  }),
});`;

  const openDisplay = () => {
    if (busy || readOnly) return;
    setShowOther(false);
    const list: GoalDefinitionPatch[] = [];
    for (const [eventName, entry] of settings.entries()) {
      list.push({
        eventName,
        displayName: entry.displayName,
        color: entry.color,
        description: entry.description,
        hidden: entry.hidden,
        sortOrder: entry.sortOrder,
      });
    }
    setDraft(list);
  };

  const patchDraft = (
    eventName: string,
    patch: Partial<Omit<GoalDefinitionPatch, "eventName">>,
  ) => {
    setDraft((rows) => {
      if (!rows) return rows;
      const copy = rows.slice();
      const index = copy.findIndex((row) => row.eventName === eventName);
      const prev = index < 0 ? { eventName } : copy[index];
      const merged = Object.fromEntries(
        Object.entries({ ...prev, ...patch }).filter(([, v]) => v !== undefined),
      ) as GoalDefinitionPatch;
      if (Object.keys(merged).length === 1) {
        if (index >= 0) copy.splice(index, 1);
      } else if (index < 0) {
        copy.push(merged);
      } else {
        copy[index] = merged;
      }
      return copy;
    });
  };

  const draftMap = new Map((draft ?? []).map((row) => [row.eventName, row]));
  const orderedItems = [...items].sort(
    (a, b) =>
      (draftMap.get(a.id)?.sortOrder ?? Number.MAX_SAFE_INTEGER) -
      (draftMap.get(b.id)?.sortOrder ?? Number.MAX_SAFE_INTEGER),
  );
  const periodIds = new Set(items.map((item) => item.id));
  const otherItems = [...settings.values()]
    .filter((entry) => !periodIds.has(entry.eventName))
    .map((entry) => ({
      id: entry.eventName,
      label: entry.displayName || entry.eventName,
      count: null as string | null,
    }));
  const viewingOther = showOther && otherItems.length > 0;

  const move = (index: number, direction: number) => {
    const next = orderedItems.slice();
    [next[index], next[index + direction]] = [
      next[index + direction],
      next[index],
    ];
    setDraft((rows) => {
      if (!rows) return rows;
      const positions = new Map(next.map((item, pos) => [item.id, pos]));
      const updated = rows.map((row) =>
        positions.has(row.eventName)
          ? { ...row, sortOrder: positions.get(row.eventName) }
          : row,
      );
      for (const item of next) {
        if (!updated.some((row) => row.eventName === item.id)) {
          updated.push({
            eventName: item.id,
            sortOrder: positions.get(item.id),
          });
        }
      }
      return updated;
    });
  };

  const saveDraft = async () => {
    if (!draft) return;
    const allIds = new Set([
      ...settings.keys(),
      ...draft.map((row) => row.eventName),
    ]);
    const payload: GoalDefinitionPatch[] = [...allIds].map((eventName) => {
      const entry = draftMap.get(eventName);
      return entry
        ? entry
        : {
            eventName,
            hidden: false,
            displayName: undefined,
            color: undefined,
            description: undefined,
            sortOrder: undefined,
          };
    });
    const ok = await saveDefinitions(payload);
    if (ok) setDraft(null);
  };

  const close = () => {
    if (!busy) {
      setHelp(false);
      setDraft(null);
    }
  };

  return (
    <>
      {toolbar &&
        createPortal(
          <div className={styles.toolbar}>
            <label className={`${layout.journeySearch} ${layout.goalSearch}`}>
              <Icon name="search" size={14} />
              <input
                aria-label="Search goals"
                type="search"
                placeholder="Search goals"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            {!readOnly && (
              <>
                <button
                  type="button"
                  className={layout.toolButton}
                  disabled={busy}
                  aria-label="Goal display settings"
                  title="Goal display settings"
                  onClick={openDisplay}
                >
                  <Icon name="sliders" size={16} />
                </button>
                <button
                  type="button"
                  className={layout.toolButton}
                  aria-label="Add goals"
                  title="Add goals"
                  onClick={() => {
                    setGuide(false);
                    setHelp(true);
                  }}
                >
                  <Icon name="plus" size={16} />
                </button>
              </>
            )}
          </div>,
          toolbar,
        )}
      {draft && (
        <GoalDialog
          title="Goal display settings"
          close={close}
          locked={busy}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveDraft();
            }}
          >
            <p>
              Customize goal labels, colors, ordering, and visibility for this site. Tracking names and recorded events remain unchanged.
            </p>
            <fieldset disabled={busy} className={styles.displayFields}>
              {otherItems.length > 0 && (
                <div className={styles.editorActions}>
                  <button
                    type="button"
                    aria-pressed={viewingOther}
                    onClick={() => setShowOther(!viewingOther)}
                  >
                    {viewingOther
                      ? `Back to this period (${items.length})`
                      : `Other saved goals (${otherItems.length})`}
                  </button>
                </div>
              )}
              {viewingOther && (
                <p>
                  These saved goals are outside the current window. Changes apply across periods.
                </p>
              )}
              <div
                className={styles.visibilityList}
                key={viewingOther ? "other" : "period"}
              >
                {(viewingOther ? otherItems : orderedItems).map(
                  (item, index) => {
                    const value = draftMap.get(item.id);
                    return (
                      <section
                        key={item.id}
                        data-goal={item.id}
                        className={styles.goalEditor}
                      >
                        <div className={styles.visibilityRow}>
                          <span>
                            {item.label}
                            {item.count !== null && (
                              <>
                                {" "}
                                <small>({item.count})</small>
                                <code>{item.id}</code>
                              </>
                            )}
                          </span>
                          <input
                            aria-label={"Show " + item.id}
                            type="checkbox"
                            checked={!value?.hidden}
                            onChange={(event) =>
                              patchDraft(item.id, {
                                hidden: !event.target.checked,
                              })
                            }
                          />
                        </div>
                        <label>
                          Display name
                          <input
                            aria-label={"Display name for " + item.id}
                            maxLength={80}
                            value={value?.displayName ?? ""}
                            placeholder={item.label}
                            onChange={(event) =>
                              patchDraft(item.id, {
                                displayName: event.target.value || undefined,
                              })
                            }
                          />
                        </label>
                        <label>
                          Color
                          <select
                            aria-label={"Color for " + item.id}
                            value={value?.color ?? ""}
                            onChange={(event) =>
                              patchDraft(item.id, {
                                color: event.target.value || undefined,
                              })
                            }
                          >
                            <option value="">Automatic</option>
                            {goalEditorPalette.map((color) => (
                              <option
                                key={color.color}
                                value={color.color}
                                data-family={color.family}
                              >
                                {color.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Internal description
                          <textarea
                            aria-label={"Description for " + item.id}
                            maxLength={300}
                            value={value?.description ?? ""}
                            onChange={(event) =>
                              patchDraft(item.id, {
                                description: event.target.value || undefined,
                              })
                            }
                          />
                          <small>{value?.description?.length ?? 0}/300</small>
                        </label>
                        <div className={styles.editorActions}>
                          {!viewingOther && (
                            <>
                              <button
                                type="button"
                                aria-label={"Move " + item.id + " up"}
                                disabled={index === 0}
                                onClick={() => move(index, -1)}
                              >
                                <svg
                                  width={14}
                                  height={14}
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth={2}
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="m5 12 7-7 7 7" />
                                  <path d="M12 19V5" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                aria-label={"Move " + item.id + " down"}
                                disabled={index === orderedItems.length - 1}
                                onClick={() => move(index, 1)}
                              >
                                <svg
                                  width={14}
                                  height={14}
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth={2}
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="M12 5v14" />
                                  <path d="m19 12-7 7-7-7" />
                                </svg>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((rows) =>
                                rows
                                  ? rows.filter(
                                      (row) => row.eventName !== item.id,
                                    )
                                  : rows,
                              )
                            }
                          >
                            Reset this goal
                          </button>
                        </div>
                      </section>
                    );
                  },
                )}
                {!viewingOther && !items.length && (
                  <p>No recorded goals in this period.</p>
                )}
              </div>
              <button
                type="button"
                className={styles.reset}
                onClick={() => setDraft((rows) => (rows ? [] : rows))}
              >
                Reset all display preferences
              </button>
            </fieldset>
            {warning && <p role="status">{warning}</p>}
            <footer className={styles.editorActions}>
              <button type="button" disabled={busy} onClick={close}>
                Cancel
              </button>
              <button type="submit" disabled={busy}>
                Save display settings
              </button>
            </footer>
          </form>
        </GoalDialog>
      )}
      {help && (
        <GoalDialog title="Add goals" close={() => setHelp(false)}>
          <p>
            Goals are key actions such as signups, workspace creation, or upgrades. Track them via JavaScript, HTML attributes, or the server endpoint.
          </p>
          <div className={styles.helpCards}>
            <details>
              <summary>
                <GoalHelpIcon kind="javascript" />
                <span className={styles.helpCopy}>
                  <strong>JavaScript</strong>
                  <span>Track actions directly from your app.</span>
                </span>
              </summary>
              <pre>{jsExample}</pre>
            </details>
            <details>
              <summary>
                <GoalHelpIcon kind="html" />
                <span className={styles.helpCopy}>
                  <strong>HTML</strong>
                  <span>Declarative click & scroll goals.</span>
                </span>
              </summary>
              <pre>{htmlExample}</pre>
            </details>
            <details>
              <summary>
                <GoalHelpIcon kind="api" />
                <span className={styles.helpCopy}>
                  <strong>API</strong>
                  <span>Send goals from your server.</span>
                </span>
              </summary>
              <pre>{serverExample}</pre>
            </details>
          </div>
          <footer className={styles.helpFooter}>
            <button
              type="button"
              className={styles.guideButton}
              onClick={() => setGuide(!guide)}
            >
              Open guide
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
                <path d="M15 3h6v6" />
                <path d="M10 14 21 3" />
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
              </svg>
            </button>
          </footer>
          {guide && (
            <section className={styles.guide}>
              <h3>Tracking custom goals</h3>
              <p>
                Goal names are lowercase alphanumeric strings with underscores or hyphens. Optional metadata key/value pairs let you filter and break down conversions inside the Goal Inspector.
              </p>
            </section>
          )}
        </GoalDialog>
      )}
    </>
  );
}

export function GoalCoverage({ message }: { message?: string | null }) {
  return message ? (
    <p role="status" className={styles.coverage}>
      {message}
    </p>
  ) : null;
}
