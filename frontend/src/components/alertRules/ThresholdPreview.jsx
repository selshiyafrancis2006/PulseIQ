import { useEffect, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { previewAlertRule } from "../../services/alert.service";
import { formatDateTime } from "../../utils/dateTime";

const HOURS_OPTIONS = [6, 24, 72];

const formatTime = (ms) =>
  formatDateTime(ms, undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

// A chart of the metric over the last hours with the rule's thresholds drawn
// on it, and how many times the rule would have fired. `rule` holds only the
// fields that decide when a rule fires (the backend preview accepts nothing
// else).
export default function ThresholdPreview({ rule }) {
  const [hours, setHours] = useState(24);
  const [chartHostId, setChartHostId] = useState(null);
  const [state, setState] = useState({ status: "loading", data: null, error: "" });

  const ruleKey = JSON.stringify(rule);

  useEffect(() => {
    let active = true;

    previewAlertRule({
      ...JSON.parse(ruleKey),
      hours,
      ...(chartHostId ? { chart_host_id: chartHostId } : {})
    })
      .then((data) => {
        if (active) setState({ status: "ready", data, error: "" });
      })
      .catch((err) => {
        if (active) {
          setState({
            status: "error",
            data: null,
            error: err.message || "Unable to load the preview."
          });
        }
      });

    return () => {
      active = false;
    };
  }, [ruleKey, hours, chartHostId]);

  if (state.status === "loading") {
    return <p className="text-sm text-gray-400">Loading preview...</p>;
  }

  if (state.status === "error") {
    return (
      <p role="alert" className="text-sm text-red-400">
        {state.error}
      </p>
    );
  }

  const { data } = state;
  const unit = data.unit === "%" ? "%" : data.unit ? ` ${data.unit}` : "";
  const { warning, critical, recovery } = data.thresholds;
  const chart = data.chart;
  const hasSamples = data.samples > 0;

  return (
    <div className="rounded-lg border border-[#2a2a2a] bg-[#0f0f0f] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-white" data-testid="preview-summary">
          {hasSamples
            ? <>
                Would have fired{" "}
                <strong>{plural(data.total_fires, "time")}</strong> in the last{" "}
                {data.hours} hours
                {data.critical_fires > 0 && ` (${data.critical_fires} critical)`}
                {data.host_count > 1 &&
                  ` across ${plural(data.host_count, "host")}`}
                .
              </>
            : `No samples for this metric in the last ${data.hours} hours.`}
        </p>

        <div className="flex gap-2">
          {HOURS_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setHours(option)}
              className={`px-3 py-1 rounded-lg text-xs ${
                hours === option
                  ? "bg-emerald-700 text-white"
                  : "bg-[#292929] text-gray-300 hover:bg-[#383838]"
              }`}
            >
              {option}h
            </button>
          ))}
        </div>
      </div>

      {data.host_count > 1 && chart && (
        <label className="block text-xs text-gray-400">
          Chart host
          <select
            value={chart.host_id}
            onChange={(event) => setChartHostId(Number(event.target.value))}
            className="ml-2 bg-[#0f0f0f] border border-[#333] rounded px-2 py-1 text-white"
          >
            {data.hosts.map((host) => (
              <option key={host.host_id} value={host.host_id}>
                {host.host_name} ({plural(host.fires, "firing")})
              </option>
            ))}
          </select>
        </label>
      )}

      {data.truncated_hosts && (
        <p className="text-xs text-amber-400">
          Only the most recently seen hosts are included in the count.
        </p>
      )}

      {hasSamples && chart && (
        <div style={{ width: "100%", height: 220 }}>
          <ResponsiveContainer>
            <LineChart data={chart.points} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="#222" />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={[new Date(data.from).getTime(), new Date(data.to).getTime()]}
                tickFormatter={formatTime}
                stroke="#666"
                tick={{ fontSize: 11 }}
              />
              <YAxis stroke="#666" tick={{ fontSize: 11 }} unit={unit.trim()} />
              <Tooltip
                labelFormatter={formatTime}
                formatter={(value) => [`${value}${unit}`, data.metric_name]}
                contentStyle={{ background: "#111", border: "1px solid #333" }}
              />

              {chart.firings.map((firing, index) => (
                <ReferenceArea
                  key={index}
                  x1={new Date(firing.opened_at).getTime()}
                  x2={new Date(firing.resolved_at || data.to).getTime()}
                  fill={firing.severity === "critical" ? "#ef4444" : "#f59e0b"}
                  fillOpacity={0.15}
                />
              ))}

              <ReferenceLine y={warning} stroke="#f59e0b" strokeDasharray="4 4" />
              {critical != null && (
                <ReferenceLine y={critical} stroke="#ef4444" strokeDasharray="4 4" />
              )}
              {recovery != null && (
                <ReferenceLine y={recovery} stroke="#10b981" strokeDasharray="2 4" />
              )}

              <Line
                type="monotone"
                dataKey="v"
                stroke="#38bdf8"
                dot={false}
                strokeWidth={1.5}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {hasSamples && (
        <p className="text-xs text-gray-500">
          Orange: warning {warning}{unit}
          {critical != null && ` · Red: critical ${critical}${unit}`}
          {recovery != null && ` · Green: recovery ${recovery}${unit}`}.
          Shaded areas are the periods the alert would have been open.
        </p>
      )}
    </div>
  );
}
