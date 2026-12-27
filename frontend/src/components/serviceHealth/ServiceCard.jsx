import { Activity, AppWindow, Globe, Layers, Server } from "lucide-react";
import { Link } from "react-router-dom";
import ServiceStatusBadge from "./ServiceStatusBadge";
import ServiceTimeline from "./ServiceTimeline";
import { formatMs, formatPercent } from "../../utils/apm";
import { formatDateTime } from "../../utils/dateTime";

const TYPES = {
  group: { label: "Group", icon: Layers, timeLabel: "Last seen" },
  monitor: { label: "Monitor", icon: Globe, timeLabel: "Last check", responseLabel: "Response" },
  apm: { label: "APM", icon: AppWindow, timeLabel: "Last request", responseLabel: "p95 (1h)" },
  host: { label: "Host", icon: Server, timeLabel: "Last heartbeat" },
};

function Metric({ label, value }) {
  return (
    <div className="bg-[#0D1117] rounded-lg p-4">
      <dt className="text-gray-400 text-sm">{label}</dt>
      <dd className="text-lg font-semibold text-white mt-2">{value}</dd>
    </div>
  );
}

export default function ServiceCard({ service, range = "24h" }) {
  const type = TYPES[service.type] || { label: service.type, icon: Activity, timeLabel: "Last seen" };
  const Icon = type.icon;

  return (
    <Link
      to={`/service-health/${encodeURIComponent(service.id)}`}
      aria-label={`View details for ${service.name}`}
      className="block bg-[#161B22] border border-gray-800 rounded-xl p-6 hover:border-emerald-500 transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2 rounded-lg bg-emerald-500/10">
            <Icon className="w-5 h-5 text-emerald-400" />
          </div>

          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-white truncate">{service.name}</h2>
            <p className="text-sm text-gray-400 truncate">
              {type.label} · {service.description}
            </p>
          </div>
        </div>

        <ServiceStatusBadge status={service.status} />
      </div>

      {service.reason && (
        <p className="mt-4 text-sm text-gray-300">
          {service.reason}
          {service.maintenance_ends_at &&
            ` until ${formatDateTime(service.maintenance_ends_at)}`}
        </p>
      )}

      <dl className="grid grid-cols-1 sm:grid-cols-4 gap-4 mt-6">
        <Metric
          label={service.type === "group" ? `Lowest member uptime (${range})` : service.type === "apm" ? `Success rate (${range})` : `Uptime (${range})`}
          value={formatPercent(service.uptime_percent)}
        />

        {type.responseLabel && (
          <Metric label={type.responseLabel} value={formatMs(service.response_time_ms)} />
        )}

        {service.type === "apm" && (
          <Metric label="Error rate (1h)" value={formatPercent(service.error_rate)} />
        )}

        <Metric
          label={type.timeLabel}
          value={service.last_seen_at ? formatDateTime(service.last_seen_at) : "Never"}
        />
      </dl>

      <div className="mt-6">
        <ServiceTimeline timeline={service.timeline} range={range} />
      </div>

      <p className="mt-4 text-xs text-emerald-400">View service details →</p>
    </Link>
  );
}
