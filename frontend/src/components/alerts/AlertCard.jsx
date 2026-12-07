import { severityConfig } from "../../config/alertSeverity";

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

export default function AlertCard({
  alert,
  onAcknowledge,
  isAcknowledging = false,
  acknowledgementError,
}) {
  const severity =
    severityConfig[(alert.severity || "info").toLowerCase()] ||
    severityConfig.info;

  const metricName = alert.metric_name || "";
  const isHostOffline = metricName === "host_offline";
  const isApmAlert = metricName.startsWith("apm_");
  const isProcessAlert = metricName.startsWith("process_");
  const processUnit = PROCESS_UNITS[metricName] || "";
  const apmUnit = APM_UNITS[metricName] || "";
  const metricLabel =
    APM_LABELS[metricName] ||
    PROCESS_LABELS[metricName] ||
    metricName.replace(/_/g, " ").toUpperCase();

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
            px-3 py-1
            rounded-full
            text-xs
            font-semibold
            ${severity.badge}
            `}
          >
            {severity.label}
          </span>

          <h3 className="font-semibold text-lg">
            {isHostOffline ? "HOST OFFLINE" : metricLabel}
          </h3>
        </div>

        <span className="text-gray-500 text-xs">
          {new Date(alert.timestamp).toLocaleString()}
        </span>
      </div>

      <p className="mt-2 text-sm text-gray-400">
        Host:{" "}
        <span className="font-medium text-gray-200">
          {alert.host_name || "Unknown host"}
        </span>
      </p>

      {alert.escalated_at && (
        <p className="mt-1 text-sm text-gray-400">
          Opened as warning, escalated to critical{" · "}
          {new Date(alert.escalated_at).toLocaleString()}
        </p>
      )}

      {isHostOffline ? (
        <div className="mt-4 bg-[#151515] p-4 rounded-lg">
          <p className="text-red-400 font-semibold">
            Host went offline
          </p>
          <p className="text-gray-400 text-sm mt-1">
            No heartbeat received for more than 30 seconds.
          </p>
          <p className={`font-semibold text-sm mt-2 ${statusColor}`}>
            {alert.resolved_at
              ? `Back online · ${new Date(alert.resolved_at).toLocaleString()}`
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
              <p className="text-gray-500 text-xs">Current Value</p>
              <p className="text-xl font-bold">
                {alert.current_value}{isApmAlert ? apmUnit : isProcessAlert ? processUnit : ""}
              </p>
            </div>

            <div className="bg-[#151515] p-3 rounded-lg">
              <p className="text-gray-500 text-xs">Threshold</p>
              <p className="text-xl font-bold">
                {alert.threshold_value}{isApmAlert ? apmUnit : isProcessAlert ? processUnit : ""}
              </p>
            </div>

            <div className="bg-[#151515] p-3 rounded-lg">
              <p className="text-gray-500 text-xs">Status</p>
              <p className={`font-semibold ${statusColor}`}>
                {status}
              </p>
            </div>
          </div>

          {isProcessAlert && (
            <div className="mt-3 text-gray-400 text-sm space-y-1">
              {alert.process_name && <p>Process: {alert.process_name}</p>}
              {alert.process_pid != null && <p>PID: {alert.process_pid}</p>}
              {alert.process_started_at && (
                <p>Started: {new Date(alert.process_started_at).toLocaleString()}</p>
              )}
            </div>
          )}

          {isApmAlert && (alert.service_name || alert.route) && (
            <div className="mt-3 text-gray-400 text-sm space-y-1">
              {alert.service_name && (
                <p>Service: {alert.service_name}</p>
              )}
              {alert.route && <p>Route: {alert.route}</p>}
            </div>
          )}
        </>
      )}

      {acknowledgementError && (
        <p role="alert" className="mt-3 text-red-400 text-sm">
          {acknowledgementError}
        </p>
      )}

      <div className="mt-4 flex items-center justify-end">
        {alert.acknowledged_at ? (
          <span className="text-emerald-400 text-sm">
            Acknowledged
            {alert.acknowledged_by_email
              ? ` by ${alert.acknowledged_by_email}`
              : ""}
            {" · "}
            {new Date(alert.acknowledged_at).toLocaleString()}
          </span>
        ) : (
          <button
            type="button"
            onClick={() => onAcknowledge?.(alert.id)}
            disabled={isAcknowledging}
            className="px-4 py-2 rounded-lg border border-emerald-700 text-emerald-400 text-sm font-medium hover:bg-emerald-950 disabled:opacity-50 disabled:cursor-not-allowed transition"
          >
            {isAcknowledging ? "Acknowledging..." : "Acknowledge"}
          </button>
        )}
      </div>
    </div>
  );
}