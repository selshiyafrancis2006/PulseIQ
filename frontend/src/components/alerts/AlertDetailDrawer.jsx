import { useEffect, useRef, useState } from "react";
import { fetchAlertDetails } from "../../services/alertHistory.service";
import AlertMetricChart from "./AlertMetricChart";
import { formatDateTime } from "../../utils/dateTime";
import WriteOnly from '../WriteOnly'

const EVENT_LABELS = {
  trigger: "Triggered",
  escalate: "Escalated",
  acknowledge: "Acknowledged",
  unacknowledge: "Acknowledgement undone",
  resolve: "Resolved",
};

const STATUS_COLORS = {
  sent: "text-emerald-400",
  failed: "text-red-400",
  suppressed: "text-gray-400",
  pending: "text-amber-400",
};

const RULE_ROWS = [
  ["process_name", "Process"],
  ["service_name", "Service"],
  ["route", "Route"],
  ["metric_name", "Metric"],
  ["operator", "Operator"],
  ["threshold", "Threshold"],
  ["critical_threshold", "Critical threshold"],
  ["recovery_threshold", "Recovery threshold"],
  ["duration", "Consecutive samples"],
  ["duration_seconds", "Duration (seconds)"],
  ["window_minutes", "Window (minutes)"],
  ["min_requests", "Minimum requests"],
  ["severity", "Severity"],
  ["renotify_minutes", "Repeat every (minutes)"],
  ["no_data_minutes", "No-data after (minutes)"],
];

const formatTime = (value) => (value ? formatDateTime(value) : "");

function Section({ title, children }) {
  return (
    <section className="mt-6">
      <h3 className="mb-2 font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Rule({ rule, source }) {
  if (!rule) {
    return <p className="text-sm text-gray-400">No rule is recorded for this alert.</p>;
  }

  return (
    <>
      {source === "current" && (
        <p className="mb-2 text-sm text-amber-400">
          This alert is older than rule snapshots. These are the current settings,
          which may have changed since.
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        {RULE_ROWS.filter(([key]) => rule[key] !== null && rule[key] !== undefined)
          .map(([key, label]) => (
            <div key={key} className="contents">
              <dt className="text-gray-400">{label}</dt>
              <dd className="break-words">{String(rule[key])}</dd>
            </div>
          ))}
      </dl>
    </>
  );
}

function Deliveries({ deliveries, tracked }) {
  if (!tracked) {
    return (
      <p className="text-sm text-gray-400">
        Delivery status is not recorded for host offline and process notifications.
      </p>
    );
  }

  if (deliveries.length === 0) {
    return (
      <p className="text-sm text-gray-400">
        No delivery records. Old records are cleaned up, and alerts from before
        this feature have none.
      </p>
    );
  }

  return (
    <ul className="space-y-2 text-sm">
      {deliveries.map((delivery) => (
        <li key={delivery.id}>
          <span className={`font-semibold ${STATUS_COLORS[delivery.status] || ""}`}>
            {delivery.status}
          </span>
          {" · "}
          {String(delivery.type || "notification").replace(/_/g, " ").toLowerCase()}
          {" · "}
          {formatTime(delivery.finished_at || delivery.created_at)}
          {delivery.attempts > 1 && ` · ${delivery.attempts} attempts`}
          {delivery.last_error && (
            <p className="break-words text-gray-400">{delivery.last_error}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

export default function AlertDetailDrawer({
  alert,
  onClose,
  onAcknowledge,
  isAcknowledging = false,
  acknowledgementError = "",
  onUnacknowledge,
  isUnacknowledging = false,
  unacknowledgementError = "",
}) {
  const [result, setResult] = useState({ id: null, data: null, error: "" });
  const [attempt, setAttempt] = useState(0);
  const closeButton = useRef(null);
  const dialogRef = useRef(null);
  const closeRef = useRef(onClose);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  // Keep keyboard focus inside the drawer and restore it when the drawer closes.
  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus();

    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        closeRef.current();
        return;
      }

      if (event.key !== "Tab") return;

      const focusable = dialogRef.current?.querySelectorAll(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      const elements = Array.from(focusable || []).filter(
        (element) => element.getAttribute("aria-hidden") !== "true"
      );

      if (elements.length === 0) {
        event.preventDefault();
        dialogRef.current?.focus();
        return;
      }

      const first = elements[0];
      const last = elements[elements.length - 1];
      const active = document.activeElement;

      if (!dialogRef.current?.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && (active === first || active === dialogRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus?.();
    };
  }, []);

  useEffect(() => {
    let active = true;

    fetchAlertDetails(alert.id)
      .then((data) => active && setResult({ id: alert.id, data, error: "" }))
      .catch((err) => active && setResult({ id: alert.id, data: null, error: err.message }));

    return () => {
      active = false;
    };
  }, [alert.id, attempt]);

  const { data, error } = result.id === alert.id ? result : { data: null, error: "" };
  const title = String(alert.metric_name || "Alert").replace(/_/g, " ").toUpperCase();

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label="Alert details"
        onClick={(event) => event.stopPropagation()}
        className="h-full w-full max-w-xl overflow-y-auto border-l border-[#2a2a2a] bg-[#0f0f0f] p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold">{title}</h2>
            <p className="text-sm text-gray-400">
              {alert.severity} · {alert.host_name || "Unknown host"} · {formatTime(alert.timestamp)}
            </p>
            {!alert.acknowledged_at && !alert.resolved_at && (
              <div className="mt-3">
                <WriteOnly>
                  <button
                    type="button"
                    onClick={() => onAcknowledge?.(alert.id)}
                    disabled={isAcknowledging}
                    className="rounded-lg border border-emerald-700 px-3 py-2 text-sm text-emerald-400 hover:bg-emerald-950 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isAcknowledging ? "Acknowledging..." : "Acknowledge alert"}
                  </button>
                </WriteOnly>
                {acknowledgementError && (
                  <p role="alert" className="mt-2 text-sm text-red-400">
                    {acknowledgementError}
                  </p>
                )}
              </div>
            )}

            {alert.acknowledged_at && !alert.resolved_at && (
              <div className="mt-3">
                <WriteOnly>
                  <button
                    type="button"
                    onClick={() => onUnacknowledge?.(alert.id)}
                    disabled={isUnacknowledging}
                    className="rounded-lg border border-gray-700 px-3 py-2 text-sm text-gray-300 hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isUnacknowledging ? "Unacknowledging..." : "Unacknowledge alert"}
                  </button>
                </WriteOnly>
                {unacknowledgementError && (
                  <p role="alert" className="mt-2 text-sm text-red-400">
                    {unacknowledgementError}
                  </p>
                )}
              </div>
            )}
          </div>
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#2a2a2a] px-3 py-1 text-sm"
          >
            Close
          </button>
        </div>

        {!data && !error && <p role="status" className="mt-6 text-gray-400">Loading details...</p>}

        {error && (
          <div role="alert" className="mt-6 text-sm text-red-400">
            {error}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => {
                setResult({ id: null, data: null, error: "" });
                setAttempt((current) => current + 1);
              }}
            >
              Retry
            </button>
          </div>
        )}

        {data && (
          <>
            <Section title="Metric around the trigger">
              {data.chart ? (
                <AlertMetricChart chart={data.chart} />
              ) : (
                <p className="text-sm text-gray-400">This kind of alert has no metric chart.</p>
              )}
            </Section>
            <Section title="Rule at the time">
              <Rule rule={data.rule} source={data.rule_source} />
            </Section>
            <Section title="Notifications">
              <Deliveries deliveries={data.deliveries} tracked={data.delivery_tracked} />
            </Section>
            <Section title="Timeline">
              <ol className="space-y-2 text-sm">
                {data.events.map((event, index) => (
                  <li key={index}>
                    <span className="font-semibold">{EVENT_LABELS[event.type] || event.type}</span>
                    {event.user_email && ` by ${event.user_email}`}
                    {" · "}
                    {formatTime(event.created_at)}
                    {event.note && <p className="break-words text-gray-400">Note: {event.note}</p>}
                  </li>
                ))}
              </ol>
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
