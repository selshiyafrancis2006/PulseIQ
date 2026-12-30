import { severityConfig } from "../../config/alertSeverity";
import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
import { formatMetricValue } from "../../utils/metricFormatting";
import { formatDateTime } from "../../utils/dateTime";
import WriteOnly from '../WriteOnly'

function formatAlertDuration(startTimestamp, endTimestamp) {
  const start = Date.parse(startTimestamp);
  const end =
    typeof endTimestamp === "number"
      ? endTimestamp
      : Date.parse(endTimestamp);

  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return "";
  }

  const totalMinutes = Math.floor((end - start) / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return "<1m";
}

const APM_LABELS = {
  apm_p95_ms: "APM P95 LATENCY",
  apm_p95_latency: "APM P95 LATENCY",
  apm_error_rate: "APM ERROR RATE",
  apm_throughput_drop: "APM THROUGHPUT DROP",
};

const APM_UNITS = {
  apm_p95_ms: "ms",
  apm_p95_latency: "ms",
  apm_error_rate: "%",
  apm_throughput_drop: "%",
};

const PROCESS_LABELS = {
  process_cpu: "PROCESS CPU",
  process_memory_mb: "PROCESS MEMORY",
};

const PROCESS_UNITS = {
  process_cpu: "%",
  process_memory_mb: "MB",
};

function getSafePositiveId(value) {
  if (value === null || value === undefined || value === '') return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
export default function AlertCard({
  alert,
  onAcknowledge,
  isAcknowledging = false,
  acknowledgementError,
  onUnacknowledge,
  isUnacknowledging = false,
  unacknowledgementError,
  selectable = false,
  selected = false,
  onSelect,
  onViewDetails,
}) {
  const timestampMs = Date.parse(alert.timestamp);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (alert.resolved_at || !Number.isFinite(timestampMs)) {
      return undefined;
    }

    const interval = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(interval);
  }, [alert.resolved_at, timestampMs]);

  const resolvedAtMs = alert.resolved_at
    ? Date.parse(alert.resolved_at)
    : null;
  const duration = formatAlertDuration(
    alert.timestamp,
    alert.resolved_at ? resolvedAtMs : now
  );
  const resolvedAtLabel =
    Number.isFinite(resolvedAtMs)
      ? formatDateTime(resolvedAtMs)
      : "";

  const severity =
    severityConfig[(alert.severity || "info").toLowerCase()] ||
    severityConfig.info;

  const SeverityIcon = severity.Icon;
  const metricName = alert.metric_name || "";
  const hostId = getSafePositiveId(alert.host_id);
  const processPid = getSafePositiveId(alert.process_pid);
  const ruleId = getSafePositiveId(alert.rule_id);
  const ruleKind = metricName.startsWith("process_") ? "process" : "alert";
  const isHostOffline = metricName === "host_offline";
  const isApmAlert = metricName.startsWith("apm_");
  const isProcessAlert = metricName.startsWith("process_");
  const processUnit = PROCESS_UNITS[metricName] || "";
  const apmUnit = APM_UNITS[metricName] || "";
  const metricLabel =
    APM_LABELS[metricName] ||
    PROCESS_LABELS[metricName] ||
    metricName.replace(/_/g, " ").toUpperCase();

  const formatValue = (value) => {
    if (isApmAlert) return `${value}${apmUnit}`;
    if (isProcessAlert) return `${value}${processUnit}`;
    return formatMetricValue(metricName, value);
  };

  const status = alert.resolved_at ? "Resolved" : "Triggered";
  const isNoData = alert.kind === "no_data";
  const statusColor = alert.resolved_at ? "text-emerald-400" : severity.text;

  return (
    <div
      className="
      border border-[#2a2a2a]
      bg-[#0f0f0f]
      rounded-xl
      p-5
      hover:border-[#444]
      transition
      "
    >
      <div className="flex justify-between">
        <div className="flex gap-3 items-center">
          <span
            className={`
            inline-flex items-center gap-1
            px-3 py-1
            rounded-full
            text-xs
            font-semibold
            ${severity.badge}
            `}
          >
            <SeverityIcon aria-hidden="true" className="h-3.5 w-3.5" />
            {severity.label}
          </span>

          <h3 className="font-semibold text-lg">
            {isHostOffline ? "HOST OFFLINE" : metricLabel}
          </h3>
        </div>

        <span className="text-gray-400 text-xs">
          {formatDateTime(alert.timestamp)}
        </span>
      </div>

      {duration && (
        <p className="mt-2 text-sm text-gray-400">
          {alert.resolved_at ? `Duration: ${duration}` : `Open for ${duration}`}
        </p>
      )}

      {alert.resolved_at && resolvedAtLabel && (
        <p className="mt-1 text-sm text-gray-400">
          Resolved: {resolvedAtLabel}
        </p>
      )}
      <p className="mt-2 text-sm text-gray-400">
        Host:{" "}
        {hostId ? (
          <Link
            to={`/hosts/${hostId}`}
            className="font-medium text-gray-200 hover:text-emerald-400 underline underline-offset-2"
          >
            {alert.host_name || "Unknown host"}
          </Link>
        ) : (
          <span className="font-medium text-gray-200">
            {alert.host_name || "Unknown host"}
          </span>
        )}
      </p>
      {ruleId && (
        <p className="mt-1 text-sm text-gray-400">
          Rule:{" "}
          <Link
            to={`/alerts?rule=${ruleKind}:${ruleId}`}
            className="text-gray-200 hover:text-emerald-400 underline underline-offset-2"
          >
            Rule #{ruleId}
          </Link>
        </p>
      )}

      {alert.escalated_at && (
        <p className="mt-1 text-sm text-gray-400">
          Opened as warning, escalated to critical{" · "}
          {formatDateTime(alert.escalated_at)}
        </p>
      )}

      {isHostOffline ? (
        <div className="mt-4 bg-[#151515] p-4 rounded-lg">
          <p className="text-red-400 font-semibold">
            Host went offline
          </p>
          <p className="text-gray-400 text-sm mt-1">
            The host stopped sending heartbeats.
          </p>
          <p className={`font-semibold text-sm mt-2 ${statusColor}`}>
            {alert.resolved_at
              ? "Back online"
              : "Still offline"}
          </p>
        </div>
      ) : isNoData ? (
        <div className="mt-4 bg-[#151515] p-4 rounded-lg">
          <p className="text-amber-400 font-semibold">
            No data received
          </p>
          <p className="text-gray-400 text-sm mt-1">
            This metric sent nothing for {alert.current_value} minutes
            (limit: {alert.threshold_value} minutes) while the host stayed online.
          </p>
          <p className={`font-semibold text-sm mt-2 ${statusColor}`}>
            {status}
          </p>
        </div>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-3 gap-4">
            <div className="bg-[#151515] p-3 rounded-lg">
              <p className="text-gray-400 text-xs">Current Value</p>
              <p className="text-xl font-bold">
                {formatValue(alert.current_value)}
              </p>
            </div>

            <div className="bg-[#151515] p-3 rounded-lg">
              <p className="text-gray-400 text-xs">Threshold</p>
              <p className="text-xl font-bold">
                {formatValue(alert.threshold_value)}
              </p>
            </div>

            <div className="bg-[#151515] p-3 rounded-lg">
              <p className="text-gray-400 text-xs">Status</p>
              <p className={`font-semibold ${statusColor}`}>
                {status}
              </p>
            </div>
          </div>

          {isProcessAlert && (
            <div className="mt-3 text-gray-400 text-sm space-y-1">
              {alert.process_name && (
                <p>
                  Process:{" "}
                  {hostId && processPid ? (
                    <Link
                      to={`/processes?host=${hostId}&pid=${processPid}`}
                      className="text-gray-200 hover:text-emerald-400 underline underline-offset-2"
                    >
                      {alert.process_name}
                    </Link>
                  ) : (
                    alert.process_name
                  )}
                </p>
              )}
              {alert.process_pid != null && <p>PID: {alert.process_pid}</p>}
              {alert.process_started_at && (
                <p>Started: {formatDateTime(alert.process_started_at)}</p>
              )}
            </div>
          )}

          {isApmAlert && (alert.service_name || alert.route) && (
            <div className="mt-3 text-gray-400 text-sm space-y-1">
              {alert.service_name && (
                <p>
                  Service:{" "}
                  {hostId ? (
                    <Link
                      to={`/apm?host=${hostId}&service=${encodeURIComponent(alert.service_name)}`}
                      className="text-gray-200 hover:text-emerald-400 underline underline-offset-2"
                    >
                      {alert.service_name}
                    </Link>
                  ) : (
                    alert.service_name
                  )}
                </p>
              )}
              {alert.route && <p>Route: {alert.route}</p>}
            </div>
          )}
        </>
      )}

      {alert.ack_note && (
        <p className="mt-3 text-sm text-gray-300 break-words">
          Note: {alert.ack_note}
        </p>
      )}

      {onViewDetails && (
        <button
          type="button"
          onClick={() => onViewDetails(alert)}
          aria-label={`View details of alert ${alert.id}`}
          className="mt-3 text-sm text-emerald-400 hover:underline"
        >
          View details
        </button>
      )}

      {acknowledgementError && (
        <p role="alert" className="mt-3 text-red-400 text-sm">
          {acknowledgementError}
        </p>
      )}

      {unacknowledgementError && (
        <p role="alert" className="mt-3 text-red-400 text-sm">
          {unacknowledgementError}
        </p>
      )}

      <div className="mt-4 flex items-center justify-between gap-3">
        {selectable && !alert.acknowledged_at && !alert.resolved_at && (
          <label className="flex items-center gap-2 text-sm text-gray-300">
            <input
              type="checkbox"
              aria-label={`Select alert ${alert.id}`}
              checked={selected}
              onChange={(event) => onSelect?.(alert.id, event.target.checked)}
              className="h-4 w-4 accent-emerald-500"
            />
            Select
          </label>
        )}
        {alert.acknowledged_at ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-emerald-400 text-sm">
              Acknowledged
              {alert.acknowledged_by_email
                ? ` by ${alert.acknowledged_by_email}`
                : ""}
              {" · "}
              {formatDateTime(alert.acknowledged_at)}
            </span>
            {!alert.resolved_at && (
              <WriteOnly>
                <button
                  type="button"
                  onClick={() => onUnacknowledge?.(alert.id)}
                  disabled={isUnacknowledging}
                  className="rounded-lg border border-gray-700 px-3 py-2 text-sm text-gray-300 hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isUnacknowledging ? "Unacknowledging..." : "Unacknowledge"}
                </button>
              </WriteOnly>
            )}
          </div>
        ) : !alert.resolved_at && (
          <WriteOnly>
            <button
              type="button"
              onClick={() => onAcknowledge?.(alert.id)}
              disabled={isAcknowledging}
              className="px-4 py-2 rounded-lg border border-emerald-700 text-emerald-400 text-sm font-medium hover:bg-emerald-950 disabled:opacity-50 disabled:cursor-not-allowed transition"
            >
              {isAcknowledging ? "Acknowledging..." : "Acknowledge"}
            </button>
          </WriteOnly>
        )}
      </div>
    </div>
  );
}