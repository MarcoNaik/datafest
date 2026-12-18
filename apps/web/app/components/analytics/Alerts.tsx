"use client";

import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import type {
  AlertDestinationType,
  AlertHistoryView,
  AlertTrigger,
  AlertView,
  DeliveryStatus,
} from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import styles from "./Alerts.module.css";

type Draft = {
  alertId?: string;
  name: string;
  trigger: AlertTrigger;
  goalNames: string[];
  destinationType: AlertDestinationType;
  recipientsText: string;
  webhookUrl: string;
  filters: { key: string; value: string }[];
  subject: string;
  message: string;
  enabled: boolean;
};

const emptyDraft = (): Draft => ({
  name: "",
  trigger: "capture",
  goalNames: [],
  destinationType: "email",
  recipientsText: "",
  webhookUrl: "",
  filters: [],
  subject: "",
  message: "A visitor completed a conversion event on your site.",
  enabled: true,
});

const filterOptions = [
  "hostname",
  "page",
  "country",
  "device",
  "browser",
  "os",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "via",
  "ref",
  "source",
  "metadata.plan",
];

const MAX_ALERTS = 25;

const statusLabels: Record<DeliveryStatus, string> = {
  pending: "Queued",
  sending: "Sending",
  sent: "Accepted",
  failed: "Failed",
  skipped: "Skipped",
  uncertain: "Needs review",
};

export default function Alerts({
  websiteId,
  goals,
  timezone,
}: {
  websiteId: string;
  goals: string[];
  timezone: string;
}) {
  const client = useDashboardClient();
  const [alerts, setAlerts] = useState<AlertView[] | null>(null);
  const [history, setHistory] = useState<AlertHistoryView[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [historyAlert, setHistoryAlert] = useState<string>("");
  const prefix = useId();

  const load = useCallback(async () => {
    try {
      const res = await client.listAlerts(websiteId);
      setAlerts(res.alerts);
      setHistory(res.history);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load alerts.");
      setAlerts([]);
    }
  }, [client, websiteId]);

  useEffect(() => {
    void load();
  }, [load]);

  const goalOptions = [
    ...new Set([...goals, ...(draft?.goalNames ?? [])]),
  ].sort();

  const dateFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    dateStyle: "medium",
    timeStyle: "short",
  });

  async function act(operation: () => Promise<unknown>, success = "") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation();
      await load();
      setNotice(success);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Unable to save this change.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    if (
      new Set(draft.filters.map((filter) => filter.key)).size !==
      draft.filters.length
    ) {
      setError("Choose a different field for each filter.");
      return;
    }
    const recipients = draft.recipientsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const filtersRecord: Record<string, string> = {};
    for (const f of draft.filters) {
      if (f.value.trim()) filtersRecord[f.key] = f.value.trim();
    }
    const alertId =
      draft.alertId ??
      `alrt_${
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID().slice(0, 12)
          : Date.now().toString(36)
      }`;

    await act(async () => {
      await client.saveAlert(websiteId, {
        websiteId,
        alertId,
        name: draft.name.trim(),
        trigger: draft.trigger,
        goalNamesJson:
          draft.trigger === "goal" ? JSON.stringify(draft.goalNames) : null,
        filtersJson:
          Object.keys(filtersRecord).length > 0
            ? JSON.stringify(filtersRecord)
            : null,
        destinationType: draft.destinationType,
        recipientsJson:
          draft.destinationType === "email"
            ? JSON.stringify(recipients)
            : null,
        webhookUrl:
          draft.destinationType === "webhook"
            ? draft.webhookUrl.trim() || null
            : null,
        subject: draft.subject.trim() || null,
        message: draft.message.trim(),
        enabled: draft.enabled,
      });
      setDraft(null);
    }, "Alert saved.");
  }

  if (alerts === null) {
    return (
      <div
        className={styles.skeletonWrap}
        aria-busy="true"
        aria-label="Loading alerts"
      >
        <div className={styles.skeletonBar} />
        <div className={styles.skeletonCard} />
      </div>
    );
  }

  const filteredHistory = historyAlert
    ? history.filter((row) => row.alertId === historyAlert)
    : history;

  return (
    <section className={styles.root} aria-label="Analytics alerts">
      <div className={styles.sectionHeader}>
        <div className={styles.headingTop}>
          <div className={styles.titleRow}>
            <h3>Alerts</h3>
            <span className={`${styles.countBadge} ${styles.tabular}`}>
              {alerts.length} / {MAX_ALERTS}
            </span>
          </div>
          <p>Notify email recipients or webhooks when payments or goals convert.</p>
        </div>
        {!draft && (
          <button
            type="button"
            className={styles.primary}
            disabled={busy || alerts.length >= MAX_ALERTS}
            onClick={() => {
              setConfirmDeleteId(null);
              setDraft(emptyDraft());
              setError("");
              setNotice("");
            }}
          >
            Create alert
          </button>
        )}
      </div>

      {error ? (
        <p role="alert" className={styles.errorBanner}>
          {error}
        </p>
      ) : null}

      {notice ? (
        <p role="status" className={styles.noticeBanner}>
          {notice}
        </p>
      ) : null}

      {draft ? (
        <form className={styles.editor} onSubmit={(e) => void submit(e)}>
          <div className={styles.heading}>
            <h4>{draft.alertId ? "Edit alert" : "Create alert"}</h4>
            <button
              type="button"
              className={styles.textButton}
              onClick={() => setDraft(null)}
              disabled={busy}
            >
              Cancel
            </button>
          </div>

          <div className={styles.editorGrid}>
            <label htmlFor={`${prefix}-name`}>
              Name
              <input
                id={`${prefix}-name`}
                value={draft.name}
                maxLength={100}
                required
                placeholder="New sale"
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
              />
            </label>
            <label htmlFor={`${prefix}-trigger`}>
              Trigger
              <select
                id={`${prefix}-trigger`}
                value={draft.trigger}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    trigger: event.target.value as AlertTrigger,
                  })
                }
              >
                <option value="capture">Accepted payment</option>
                <option value="goal">Goal completion</option>
              </select>
            </label>
          </div>

          <div className={styles.editorGrid}>
            <label htmlFor={`${prefix}-dest`}>
              Destination
              <select
                id={`${prefix}-dest`}
                value={draft.destinationType}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    destinationType: event.target
                      .value as AlertDestinationType,
                  })
                }
              >
                <option value="email">Email</option>
                <option value="webhook">Webhook</option>
              </select>
            </label>
            {draft.destinationType === "email" ? (
              <label htmlFor={`${prefix}-recipients`}>
                Recipients (comma-separated)
                <input
                  id={`${prefix}-recipients`}
                  value={draft.recipientsText}
                  placeholder="team@example.com"
                  onChange={(event) =>
                    setDraft({ ...draft, recipientsText: event.target.value })
                  }
                />
              </label>
            ) : (
              <label htmlFor={`${prefix}-webhook`}>
                Webhook URL
                <input
                  id={`${prefix}-webhook`}
                  type="url"
                  value={draft.webhookUrl}
                  placeholder="https://example.com/webhooks/datafest"
                  required
                  onChange={(event) =>
                    setDraft({ ...draft, webhookUrl: event.target.value })
                  }
                />
              </label>
            )}
          </div>

          {draft.trigger === "goal" ? (
            <fieldset className={styles.goals}>
              <legend>
                Goals <span>Match any selected goal</span>
              </legend>
              {goalOptions.length ? (
                goalOptions.map((goal) => (
                  <label key={goal}>
                    <input
                      type="checkbox"
                      checked={draft.goalNames.includes(goal)}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          goalNames: event.target.checked
                            ? [...draft.goalNames, goal]
                            : draft.goalNames.filter((name) => name !== goal),
                        })
                      }
                    />
                    <span>{goal}</span>
                  </label>
                ))
              ) : (
                <p className={styles.muted}>
                  You can choose a goal after tracking its first completion.
                </p>
              )}
            </fieldset>
          ) : null}

          <div className={styles.filters}>
            <div className={styles.heading}>
              <strong>
                Filters <span className={styles.muted}>(optional)</span>
              </strong>
              <button
                type="button"
                className={styles.textButton}
                disabled={draft.filters.length >= 10}
                onClick={() =>
                  setDraft({
                    ...draft,
                    filters: [...draft.filters, { key: "country", value: "" }],
                  })
                }
              >
                Add filter
              </button>
            </div>
            {draft.filters.map((filter, index) => (
              <div className={styles.filter} key={index}>
                <label>
                  Field
                  <select
                    aria-label={`Filter ${index + 1} field`}
                    value={filter.key}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        filters: draft.filters.map((item, position) =>
                          position === index
                            ? { ...item, key: event.target.value }
                            : item,
                        ),
                      })
                    }
                  >
                    {[...new Set([...filterOptions, filter.key])].map((key) => (
                      <option key={key}>{key}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Equals
                  <input
                    aria-label={`Filter ${index + 1} value`}
                    value={filter.value}
                    maxLength={255}
                    required
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        filters: draft.filters.map((item, position) =>
                          position === index
                            ? { ...item, value: event.target.value }
                            : item,
                        ),
                      })
                    }
                  />
                </label>
                <button
                  type="button"
                  className={styles.textButton}
                  aria-label={`Remove filter ${index + 1}`}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      filters: draft.filters.filter(
                        (_, position) => position !== index,
                      ),
                    })
                  }
                >
                  Remove
                </button>
              </div>
            ))}
          </div>

          <label htmlFor={`${prefix}-subject`}>
            Subject <span className={styles.muted}>(optional)</span>
            <input
              id={`${prefix}-subject`}
              value={draft.subject}
              maxLength={150}
              placeholder="New conversion alert"
              onChange={(event) =>
                setDraft({ ...draft, subject: event.target.value })
              }
            />
          </label>

          <label htmlFor={`${prefix}-message`}>
            <span className={styles.labelRow}>
              <span>Message</span>
              <span className={`${styles.muted} ${styles.tabular}`}>
                {draft.message.length.toLocaleString("en-US")} / 2,000
              </span>
            </span>
            <textarea
              id={`${prefix}-message`}
              value={draft.message}
              minLength={5}
              maxLength={2000}
              required
              rows={4}
              onChange={(event) =>
                setDraft({ ...draft, message: event.target.value })
              }
            />
          </label>

          <div className={styles.editorActions}>
            <button type="submit" className={styles.primary} disabled={busy}>
              Save alert
            </button>
            <button
              type="button"
              className={styles.textButton}
              disabled={busy}
              onClick={() => setDraft(null)}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      <div className={styles.rules}>
        {alerts.length ? (
          alerts.map((rule) => {
            const confirming = confirmDeleteId === rule.alertId;
            return (
              <article key={rule.alertId} className={styles.rule}>
                <div className={styles.ruleMain}>
                  <div className={styles.titleRow}>
                    <strong>{rule.name}</strong>
                    <span
                      className={`${styles.badge} ${
                        rule.enabled ? styles.badgeSuccess : styles.badgeMuted
                      }`}
                    >
                      {rule.enabled ? "Active" : "Paused"}
                    </span>
                  </div>
                  <p>
                    {rule.trigger === "capture"
                      ? "Accepted payment"
                      : `Goals: ${rule.goalNames.join(", ") || "All goals"}`}{" "}
                    · {rule.destinationType}
                    {Object.keys(rule.filters).length
                      ? ` · ${Object.entries(rule.filters)
                          .map(([k, v]) => `${k}=${v}`)
                          .join(", ")}`
                      : ""}
                  </p>
                  <p className={styles.tabular}>
                    {rule.triggerCount} triggers · {rule.sentCount} accepted
                    {rule.failedCount ? ` · ${rule.failedCount} failed` : ""}
                  </p>
                </div>
                <div className={styles.actions}>
                  {confirming ? (
                    <>
                      <button
                        type="button"
                        className={styles.danger}
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await client.deleteAlert(websiteId, rule.alertId);
                            setConfirmDeleteId(null);
                          }, "Alert deleted.")
                        }
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void act(
                            () =>
                              client.saveAlert(websiteId, {
                                websiteId,
                                alertId: rule.alertId,
                                name: rule.name,
                                trigger: rule.trigger,
                                goalNamesJson: JSON.stringify(rule.goalNames),
                                filtersJson: JSON.stringify(rule.filters),
                                destinationType: rule.destinationType,
                                recipientsJson: JSON.stringify(rule.recipients),
                                webhookUrl: rule.webhookUrl ?? null,
                                subject: rule.subject ?? null,
                                message: rule.message,
                                enabled: !rule.enabled,
                              }),
                            rule.enabled ? "Alert paused." : "Alert enabled.",
                          )
                        }
                      >
                        {rule.enabled ? "Pause" : "Enable"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setConfirmDeleteId(null);
                          setDraft({
                            alertId: rule.alertId,
                            name: rule.name,
                            trigger: rule.trigger,
                            goalNames: rule.goalNames,
                            destinationType: rule.destinationType,
                            recipientsText: rule.recipients.join(", "),
                            webhookUrl: rule.webhookUrl ?? "",
                            filters: Object.entries(rule.filters).map(
                              ([key, value]) => ({ key, value }),
                            ),
                            subject: rule.subject ?? "",
                            message: rule.message,
                            enabled: rule.enabled,
                          });
                          setError("");
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className={styles.danger}
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(rule.alertId)}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })
        ) : (
          <div className={styles.empty}>
            <strong>You have no alerts.</strong>
            <p>Create one to follow a payment or goal completion.</p>
          </div>
        )}
      </div>

      <div className={styles.heading}>
        <div className={styles.headingText}>
          <h4>Delivery history</h4>
          <p>Review provider acceptance and failures for recent alert triggers.</p>
        </div>
        <label className={styles.historyFilter}>
          Alert
          <select
            aria-label="Filter delivery history by alert"
            value={historyAlert}
            onChange={(event) => setHistoryAlert(event.target.value)}
          >
            <option value="">All alerts</option>
            {alerts.map((rule) => (
              <option key={rule.alertId} value={rule.alertId}>
                {rule.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className={styles.history} aria-live="polite">
        {filteredHistory.length ? (
          filteredHistory.map((row) => (
            <article key={row.id} className={styles.historyRow}>
              <div className={styles.historyMain}>
                <strong>{row.alertName || "Alert"}</strong>
                <p className={styles.tabular}>
                  {row.goalName ?? row.kind} ·{" "}
                  <time dateTime={new Date(row.triggeredAt).toISOString()}>
                    {dateFormatter.format(row.triggeredAt)}
                  </time>
                </p>
                {row.error ? (
                  <p className={styles.error}>{row.error}</p>
                ) : null}
              </div>
              <span
                className={`${styles.badge} ${
                  row.status === "sent"
                    ? styles.badgeSuccess
                    : row.status === "failed" || row.status === "uncertain"
                      ? styles.badgeError
                      : styles.badgeMuted
                }`}
              >
                {statusLabels[row.status]}
              </span>
            </article>
          ))
        ) : (
          <p className={styles.empty}>You have no delivery history yet.</p>
        )}
      </div>
    </section>
  );
}
