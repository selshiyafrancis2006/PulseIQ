import { useEffect, useState } from "react";
import api from "../../services/api";
import { createAlertRule } from "../../services/alert.service";
import { METRICS } from "../../config/metricNames";

const APM_METRICS = Object.keys(METRICS).filter((key) => METRICS[key].apm);

const DEFAULTS = {
  metric_name: "apm_p95_ms",
  host_id: "",
  service_name: "",
  route: "",
  operator: ">",
  threshold: "500",
  window_minutes: "5",
  duration: "1",
  min_requests: "20",
};

const inputClass =
  "w-full bg-[#0f0f0f] border border-[#2a2a2a] rounded-lg px-3 py-2 " +
  "outline-none focus:border-emerald-400";

export default function ApmRuleForm({ onCreated, onCancel }) {
  const [form, setForm] = useState(DEFAULTS);
  const [hosts, setHosts] = useState([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;

    api
      .get("/hosts")
      .then(({ data }) => {
        if (!cancelled && Array.isArray(data)) setHosts(data);
      })
      .catch(() => {
        if (!cancelled) setHosts([]);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const isDrop = form.metric_name === "apm_throughput_drop";
  const unit = METRICS[form.metric_name]?.unit || "";

  function update(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  async function submit(event) {
    event.preventDefault();
    setError("");
    setSaving(true);

    try {
      const payload = {
        metric_name: form.metric_name,
        threshold: Number(form.threshold),
        window_minutes: Number(form.window_minutes),
        duration: Number(form.duration),
        min_requests: Number(form.min_requests),
      };

      if (!isDrop) payload.operator = form.operator;
      if (form.host_id) payload.host_id = Number(form.host_id);
      if (form.service_name.trim()) payload.service_name = form.service_name.trim();
      if (form.route.trim()) payload.route = form.route.trim();

      const rule = await createAlertRule(payload);
      onCreated(rule);
    } catch (err) {
      setError(err.message || "Failed to create alert rule");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      aria-label="New APM alert rule"
      className="bg-[#161616] border border-[#2a2a2a] rounded-xl p-5 mb-6"
    >
      <h2 className="text-lg font-semibold mb-4">New APM alert rule</h2>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <label className="text-sm text-gray-400">
          Metric
          <select
            className={inputClass}
            value={form.metric_name}
            onChange={(e) => update("metric_name", e.target.value)}
          >
            {APM_METRICS.map((key) => (
              <option key={key} value={key}>
                {METRICS[key].name}
              </option>
            ))}
          </select>
        </label>

        <label className="text-sm text-gray-400">
          Host
          <select
            className={inputClass}
            value={form.host_id}
            onChange={(e) => update("host_id", e.target.value)}
          >
            <option value="">All my hosts</option>
            {hosts.map((host) => (
              <option key={host.id} value={host.id}>
                {host.name}
              </option>
            ))}
          </select>
        </label>

        <label className="text-sm text-gray-400">
          Service (optional)
          <input
            className={inputClass}
            value={form.service_name}
            maxLength={255}
            onChange={(e) => update("service_name", e.target.value)}
          />
        </label>

        <label className="text-sm text-gray-400">
          Route (optional)
          <input
            className={inputClass}
            value={form.route}
            maxLength={255}
            placeholder="/api/orders"
            onChange={(e) => update("route", e.target.value)}
          />
        </label>

        {!isDrop && (
          <label className="text-sm text-gray-400">
            Condition
            <select
              className={inputClass}
              value={form.operator}
              onChange={(e) => update("operator", e.target.value)}
            >
              <option value=">">Greater than</option>
              <option value=">=">Greater than or equal</option>
              <option value="<">Less than</option>
              <option value="<=">Less than or equal</option>
            </select>
          </label>
        )}

        <label className="text-sm text-gray-400">
          Threshold ({unit})
          <input
            type="number"
            min={0}
            className={inputClass}
            value={form.threshold}
            onChange={(e) => update("threshold", e.target.value)}
          />
        </label>

        <label className="text-sm text-gray-400">
          Window (minutes)
          <input
            type="number"
            min={1}
            max={60}
            className={inputClass}
            value={form.window_minutes}
            onChange={(e) => update("window_minutes", e.target.value)}
          />
        </label>

        <label className="text-sm text-gray-400">
          Consecutive checks
          <input
            type="number"
            min={1}
            max={60}
            className={inputClass}
            value={form.duration}
            onChange={(e) => update("duration", e.target.value)}
          />
        </label>

        <label className="text-sm text-gray-400">
          Minimum requests
          <input
            type="number"
            min={1}
            className={inputClass}
            value={form.min_requests}
            onChange={(e) => update("min_requests", e.target.value)}
          />
        </label>
      </div>

      <p className="text-xs text-gray-500 mt-3">
        Rules are checked every minute. Windows with fewer requests than the
        minimum are skipped so quiet routes do not trigger alerts.
      </p>

      {error && (
        <p role="alert" className="mt-3 text-red-400 text-sm">
          {error}
        </p>
      )}

      <div className="mt-4 flex gap-3">
        <button
          type="submit"
          disabled={saving}
          className="px-5 py-2 rounded-lg text-sm font-semibold bg-emerald-900 text-emerald-300 hover:bg-emerald-800 disabled:opacity-50"
        >
          {saving ? "Creating..." : "Create rule"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-5 py-2 rounded-lg text-sm bg-[#2a2a2a] text-gray-300 hover:bg-[#3a3a3a]"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

