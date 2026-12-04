import { useState } from "react";

const inputClass = `
  w-full bg-[#0f0f0f] border border-[#333]
  rounded-lg px-3 py-2 text-white outline-none
  focus:border-emerald-500
`;

export default function ProcessRuleForm({
  rule = null,
  hosts = [],
  onSave,
  onCancel
}) {
  const [processName, setProcessName] = useState(rule?.process_name || "");
  const [metricName, setMetricName] = useState(rule?.metric_name || "cpu");
  const [operator, setOperator] = useState(rule?.operator || ">");
  const [threshold, setThreshold] = useState(String(rule?.threshold ?? 80));
  const [duration, setDuration] = useState(String(rule?.duration ?? 2));
  const [scope, setScope] = useState(rule?.host_id == null ? "global" : "host");
  const [hostId, setHostId] = useState(rule?.host_id == null ? "" : String(rule.host_id));
  const [isActive, setIsActive] = useState(rule?.is_active ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");

    const numericThreshold = Number(threshold);
    const numericDuration = Number(duration);

    if (!processName.trim()) {
      setError("Enter a process name.");
      return;
    }

    if (
      !Number.isFinite(numericThreshold) ||
      threshold.trim() === "" ||
      numericThreshold < 0
    ) {
      setError("Enter a valid non-negative threshold.");
      return;
    }

    if (
      metricName === "cpu" &&
      numericThreshold > 100
    ) {
      setError("CPU threshold must be between 0 and 100.");
      return;
    }

    if (
      !Number.isInteger(numericDuration) ||
      numericDuration < 1 ||
      numericDuration > 120
    ) {
      setError("Duration must be a whole number between 1 and 120.");
      return;
    }

    if (scope === "host" && !hostId) {
      setError("Select a host for this rule.");
      return;
    }

    const payload = {
      process_name: processName.trim(),
      metric_name: metricName,
      operator,
      threshold: numericThreshold,
      duration: numericDuration,
      host_id: scope === "host" ? Number(hostId) : null,
      is_active: isActive
    };

    try {
      setSaving(true);
      await onSave(payload);
    } catch (err) {
      setError(err.message || "Unable to save process rule.");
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
          {rule ? "Edit Watched Process Rule" : "Create Watched Process Rule"}
        </h2>
        <p className="text-sm text-gray-400 mt-1">
          Alert when a process on a host crosses a CPU or memory threshold for several reports in a row.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm text-gray-300">
            Process name
            <input
              value={processName}
              onChange={(event) => setProcessName(event.target.value)}
              placeholder="e.g. chrome.exe, node"
              maxLength={255}
              aria-describedby="process-name-hint"
              className={`${inputClass} mt-2`}
            />
          </label>
          <p id="process-name-hint" className="mt-1 text-xs text-gray-500">
            Matches the full process name, ignoring upper and lower case. Enter
            one name per rule.
          </p>
        </div>

        <label className="block text-sm text-gray-300">
          Resource metric
          <select
            value={metricName}
            onChange={(event) => setMetricName(event.target.value)}
            className={`${inputClass} mt-2`}
          >
            <option value="cpu">CPU usage (%)</option>
            <option value="memory_mb">Memory usage (MB)</option>
          </select>
        </label>

        <label className="block text-sm text-gray-300">
          Condition
          <select
            value={operator}
            onChange={(event) => setOperator(event.target.value)}
            className={`${inputClass} mt-2`}
          >
            <option value=">">Greater than (&gt;)</option>
            <option value=">=">Greater than or equal (&gt;=)</option>
            <option value="<">Less than (&lt;)</option>
            <option value="<=">Less than or equal (&lt;=)</option>
          </select>
        </label>

        <label className="block text-sm text-gray-300">
          Threshold ({metricName === "cpu" ? "%" : "MB"})
          <input
            type="number"
            min="0"
            max={metricName === "cpu" ? "100" : undefined}
            step="any"
            value={threshold}
            onChange={(event) => setThreshold(event.target.value)}
            className={`${inputClass} mt-2`}
          />
        </label>

        <label className="block text-sm text-gray-300">
          Consecutive samples
          <input
            type="number"
            min="1"
            max="120"
            step="1"
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
            className={`${inputClass} mt-2`}
          />
          <span className="block mt-1 text-xs text-gray-500">
            One sample is one process report from the host's agent, every 30
            seconds by default (PROCESS_INTERVAL_MS). With the default, 2
            samples is about 1 minute.
          </span>
        </label>

        <label className="block text-sm text-gray-300">
          Apply rule to
          <select
            value={scope}
            onChange={(event) => setScope(event.target.value)}
            className={`${inputClass} mt-2`}
          >
            <option value="global">All my hosts</option>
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

      <label className="flex items-center gap-3 text-sm text-gray-300">
        <input
          type="checkbox"
          checked={isActive}
          onChange={(event) => setIsActive(event.target.checked)}
          className="accent-emerald-500"
        />
        Enable this rule
      </label>

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}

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