import { useState } from "react";
import { METRICS } from "../../config/metricNames";
import { OPERATORS } from "../../config/operators";
import ThresholdPreview from "./ThresholdPreview";

const SUPPORTED_OPERATORS = [">", "<", ">=", "<="];

// APM rules have their own form: they need a window and a minimum traffic level.
const HOST_METRICS = Object.entries(METRICS).filter(([, value]) => !value.apm);

const RENOTIFY_OPTIONS = [5, 15, 30, 60, 240, 1440];

const optionalNumber = (text) =>
  text.trim() === "" ? null : Number(text);

const inputClass = `
  w-full bg-[#0f0f0f] border border-[#333]
  rounded-lg px-3 py-2 text-white outline-none
  focus:border-emerald-500
`;

export default function AlertRuleForm({
  rule = null,
  hosts = [],
  channels = [],
  onSave,
  onCancel
}) {
  const [metricName, setMetricName] = useState(
    rule?.metric_name || "cpu_usage"
  );
  const [operator, setOperator] = useState(
    rule?.operator || ">"
  );
  const [threshold, setThreshold] = useState(
    String(rule?.threshold ?? 80)
  );
  const [duration, setDuration] = useState(
    String(rule?.duration ?? 1)
  );
  const [scope, setScope] = useState(
    rule?.host_id == null ? "global" : "host"
  );
  const [hostId, setHostId] = useState(
    rule?.host_id == null ? "" : String(rule.host_id)
  );
  const [isActive, setIsActive] = useState(
    rule?.is_active ?? true
  );
  const [severity, setSeverity] = useState(
    rule?.severity || "warning"
  );
  const [criticalThreshold, setCriticalThreshold] = useState(
    rule?.critical_threshold == null ? "" : String(rule.critical_threshold)
  );
  const [recoveryThreshold, setRecoveryThreshold] = useState(
    rule?.recovery_threshold == null ? "" : String(rule.recovery_threshold)
  );
  const [durationMode, setDurationMode] = useState(
    rule?.duration_seconds ? "time" : "samples"
  );
  const [durationMinutes, setDurationMinutes] = useState(
    rule?.duration_seconds ? String(rule.duration_seconds / 60) : "5"
  );
  const [routing, setRouting] = useState(
    rule?.notification_routing || "ALL"
  );
  const [channelIds, setChannelIds] = useState(
    Array.isArray(rule?.channel_ids) ? rule.channel_ids : []
  );
  const [renotify, setRenotify] = useState(
    rule?.renotify_minutes == null ? "" : String(rule.renotify_minutes)
  );
  const [noDataEnabled, setNoDataEnabled] = useState(
    rule?.no_data_minutes != null
  );
  const [noDataMinutes, setNoDataMinutes] = useState(
    String(rule?.no_data_minutes ?? 10)
  );
  const [previewRule, setPreviewRule] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const metric = METRICS[metricName];
  const numericThreshold = Number(threshold);
  const numericDuration = Number(duration);
  const upward = operator === ">" || operator === ">=";
  const hasCritical = criticalThreshold.trim() !== "";

  // Checks the form and returns { error } or { payload, preview }. The preview
  // holds only the fields that decide when the rule fires.
  function build() {

    if (!Number.isFinite(numericThreshold) || threshold.trim() === "") {
      return { error: "Enter a valid threshold." };
    }

    if (
      metric?.unit === "%" &&
      (numericThreshold < 0 || numericThreshold > 100)
    ) {
      return { error: "Percentage thresholds must be between 0 and 100." };
    }

    if (metric?.unit !== "%" && numericThreshold < 0) {
      return { error: "Threshold cannot be negative." };
    }

    if (
      !Number.isInteger(numericDuration) ||
      numericDuration < 1 ||
      numericDuration > 3600
    ) {
      return { error: "Duration must be a whole number between 1 and 3600." };
    }

    if (scope === "host" && !hostId) {
      return { error: "Select a host for this rule." };
    }

    const critical = optionalNumber(criticalThreshold);
    const recovery = optionalNumber(recoveryThreshold);
    const limit = (value) =>
      Number.isFinite(value) &&
      value >= 0 &&
      (metric?.unit !== "%" || value <= 100);

    if (critical !== null) {
      if (!limit(critical)) {
        return { error: "Enter a valid critical threshold." };
      }

      if (upward ? critical <= numericThreshold : critical >= numericThreshold) {
        return {
          error: `The critical threshold must be ${upward ? "higher" : "lower"} than the warning threshold.`
        };
      }
    }

    if (recovery !== null) {
      if (!limit(recovery)) {
        return { error: "Enter a valid recovery threshold." };
      }

      if (upward ? recovery >= numericThreshold : recovery <= numericThreshold) {
        return {
          error: `The recovery threshold must be ${upward ? "lower" : "higher"} than the warning threshold.`
        };
      }
    }

    let durationSeconds = null;

    if (durationMode === "time") {
      durationSeconds = Math.round(Number(durationMinutes) * 60);

      if (
        !Number.isFinite(durationSeconds) ||
        durationSeconds < 1 ||
        durationSeconds > 86400
      ) {
        return { error: "Duration must be between 1 second and 24 hours." };
      }
    }

    const renotifyMinutes = renotify === "" ? null : Number(renotify);

    if (routing === "SELECTED" && channelIds.length === 0) {
      return { error: "Select at least one notification channel." };
    }

    let noData = null;

    if (noDataEnabled) {
      noData = Number(noDataMinutes);

      if (!Number.isInteger(noData) || noData < 1 || noData > 1440) {
        return { error: "No-data limit must be a whole number of minutes from 1 to 1440." };
      }
    }

    const payload = {
      metric_name: metricName,
      operator,
      threshold: numericThreshold,
      duration: numericDuration,
      severity: hasCritical ? "warning" : severity,
      is_active: isActive,
      host_id: scope === "host" ? Number(hostId) : null
    };

    // Optional settings are sent when set, or when an edit has to clear one.
    const optional = (key, value) => {
      if (value !== null || rule?.[key] != null) payload[key] = value;
    };

    optional("critical_threshold", critical);
    optional("recovery_threshold", recovery);
    optional("duration_seconds", durationSeconds);
    optional("renotify_minutes", renotifyMinutes);
    optional("no_data_minutes", noData);

    if (routing === "SELECTED") {
      payload.notification_routing = "SELECTED";
      payload.channel_ids = channelIds;
    } else if (rule?.notification_routing === "SELECTED") {
      payload.notification_routing = "ALL";
    }

    const preview = {
      metric_name: payload.metric_name,
      operator: payload.operator,
      threshold: payload.threshold,
      duration: payload.duration,
      severity: payload.severity,
      host_id: payload.host_id,
      critical_threshold: critical,
      recovery_threshold: recovery,
      duration_seconds: durationSeconds
    };

    return { payload, preview };
  }

  function handlePreview() {
    setError("");
    const result = build();

    if (result.error) {
      setError(result.error);
      return;
    }

    setPreviewRule(result.preview);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");

    const result = build();

    if (result.error) {
      setError(result.error);
      return;
    }

    const { payload } = result;

    try {
      setSaving(true);
      await onSave(payload);
    } catch (err) {
      setError(err.message || "Unable to save alert rule.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-[#111] border border-[#333] rounded-xl p-5 space-y-5"
    >
      <div>
        <h2 className="text-lg font-semibold text-white">
          {rule ? "Edit Alert Rule" : "Create Alert Rule"}
        </h2>
        <p className="text-sm text-gray-400 mt-1">
          Configure the metric condition and where it should apply.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <label className="block text-sm text-gray-300">
          Metric
          <select
            value={metricName}
            onChange={(event) => setMetricName(event.target.value)}
            className={`${inputClass} mt-2`}
          >
            {HOST_METRICS.map(([key, value]) => (
              <option key={key} value={key}>
                {value.name}
              </option>
            ))}
          </select>
        </label>

        <label className="block text-sm text-gray-300">
          Operator
          <select
            value={operator}
            onChange={(event) => setOperator(event.target.value)}
            className={`${inputClass} mt-2`}
          >
            {SUPPORTED_OPERATORS.map((value) => (
              <option key={value} value={value}>
                {OPERATORS[value]}
              </option>
            ))}
          </select>
        </label>

        <label className="block text-sm text-gray-300">
          {hasCritical ? "Warning threshold" : "Threshold"} ({metric?.unit || "units"})
          <input
            type="number"
            step="any"
            value={threshold}
            onChange={(event) => setThreshold(event.target.value)}
            className={`${inputClass} mt-2`}
          />
        </label>

        <label className="block text-sm text-gray-300">
          Critical threshold (optional)
          <input
            type="number"
            step="any"
            placeholder="none"
            value={criticalThreshold}
            onChange={(event) => setCriticalThreshold(event.target.value)}
            className={`${inputClass} mt-2`}
          />
          <span className="block mt-1 text-xs text-gray-500">
            The alert opens as Warning and escalates to Critical here.
          </span>
        </label>

        <label className="block text-sm text-gray-300">
          Recovery threshold (optional)
          <input
            type="number"
            step="any"
            placeholder="same as threshold"
            value={recoveryThreshold}
            onChange={(event) => setRecoveryThreshold(event.target.value)}
            className={`${inputClass} mt-2`}
          />
          <span className="block mt-1 text-xs text-gray-500">
            The alert closes only once the value is {upward ? "at or below" : "at or above"} this, which stops flapping.
          </span>
        </label>

        <label className="block text-sm text-gray-300">
          Condition must hold for
          <select
            value={durationMode}
            onChange={(event) => setDurationMode(event.target.value)}
            className={`${inputClass} mt-2`}
          >
            <option value="samples">A number of consecutive samples</option>
            <option value="time">A length of time</option>
          </select>
        </label>

        {durationMode === "time" ? (
          <label className="block text-sm text-gray-300">
            Minutes
            <input
              type="number"
              min="0.1"
              step="any"
              value={durationMinutes}
              onChange={(event) => setDurationMinutes(event.target.value)}
              className={`${inputClass} mt-2`}
            />
          </label>
        ) : (
          <label className="block text-sm text-gray-300">
            Consecutive samples
            <input
              type="number"
              min="1"
              max="3600"
              step="1"
              value={duration}
              onChange={(event) => setDuration(event.target.value)}
              className={`${inputClass} mt-2`}
            />
          </label>
        )}

        {!hasCritical && (
          <label className="block text-sm text-gray-300 md:col-span-2">
            Severity
            <select
              value={severity}
              onChange={(event) => setSeverity(event.target.value)}
              className={`${inputClass} mt-2`}
            >
              <option value="warning">Warning</option>
              <option value="critical">Critical</option>
            </select>
          </label>
        )}

        <label className="block text-sm text-gray-300 md:col-span-2">
          Apply rule to
          <select
            value={scope}
            onChange={(event) => setScope(event.target.value)}
            className={`${inputClass} mt-2`}
          >
            <option value="global">All my hosts (global)</option>
            <option value="host" disabled={hosts.length === 0}>
              One specific host
            </option>
          </select>
        </label>

        {scope === "host" && (
          <label className="block text-sm text-gray-300 md:col-span-2">
            Host
            <select
              value={hostId}
              onChange={(event) => setHostId(event.target.value)}
              className={`${inputClass} mt-2`}
            >
              <option value="">Select a host</option>
              {hosts.map((host) => (
                <option key={host.id} value={host.id}>
                  {host.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <fieldset className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-[#2a2a2a] pt-4">
        <legend className="text-sm text-gray-400 px-1">Notifications</legend>

        <label className="block text-sm text-gray-300">
          Send to
          <select
            value={routing}
            onChange={(event) => setRouting(event.target.value)}
            className={`${inputClass} mt-2`}
          >
            <option value="ALL">All my notification channels</option>
            <option value="SELECTED">Selected channels only</option>
          </select>
        </label>

        <label className="block text-sm text-gray-300">
          Remind me while it is still firing
          <select
            value={renotify}
            onChange={(event) => setRenotify(event.target.value)}
            className={`${inputClass} mt-2`}
          >
            <option value="">Never</option>
            {[...new Set([
              ...RENOTIFY_OPTIONS,
              ...(renotify ? [Number(renotify)] : [])
            ])]
              .sort((a, b) => a - b)
              .map((minutes) => (
                <option key={minutes} value={minutes}>
                  Every {minutes >= 60 && minutes % 60 === 0
                    ? `${minutes / 60} h`
                    : `${minutes} min`}
                </option>
              ))}
          </select>
        </label>

        {routing === "SELECTED" && (
          <div className="md:col-span-2 space-y-2">
            {channels.length === 0 ? (
              <p className="text-sm text-gray-400">
                You have no notification channels yet. Add one in Settings.
              </p>
            ) : (
              channels.map((channel) => (
                <label
                  key={channel.id}
                  className="flex items-center gap-3 text-sm text-gray-300"
                >
                  <input
                    type="checkbox"
                    checked={channelIds.includes(channel.id)}
                    onChange={(event) =>
                      setChannelIds((current) =>
                        event.target.checked
                          ? [...current, channel.id]
                          : current.filter((id) => id !== channel.id)
                      )
                    }
                    className="accent-emerald-500"
                  />
                  {channel.name} ({channel.type})
                </label>
              ))
            )}
          </div>
        )}

        <div className="md:col-span-2 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-3 text-sm text-gray-300">
            <input
              type="checkbox"
              checked={noDataEnabled}
              onChange={(event) => setNoDataEnabled(event.target.checked)}
              className="accent-emerald-500"
            />
            Also alert when this metric sends no data while the host is online
          </label>

          {noDataEnabled && (
            <label className="text-sm text-gray-300">
              for{" "}
              <input
                type="number"
                min="1"
                max="1440"
                step="1"
                aria-label="No-data minutes"
                value={noDataMinutes}
                onChange={(event) => setNoDataMinutes(event.target.value)}
                className={`${inputClass} !w-24 inline-block`}
              />{" "}
              minutes
            </label>
          )}
        </div>
      </fieldset>

      {previewRule && <ThresholdPreview rule={previewRule} />}

      <label className="flex items-center gap-3 text-sm text-gray-300">
        <input
          type="checkbox"
          checked={isActive}
          onChange={(event) => setIsActive(event.target.checked)}
          className="accent-emerald-500"
        />
        Enable this rule
      </label>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          disabled={saving}
          className="px-5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white font-semibold"
        >
          {saving ? "Saving..." : rule ? "Save Changes" : "Create Rule"}
        </button>

        <button
          type="button"
          onClick={handlePreview}
          disabled={saving}
          className="px-5 py-2 rounded-lg border border-emerald-700 text-emerald-400 hover:bg-emerald-950"
        >
          Preview last 24h
        </button>

        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="px-5 py-2 rounded-lg bg-[#292929] hover:bg-[#383838] text-gray-200"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
