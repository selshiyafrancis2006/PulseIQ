import { useCallback, useState } from "react";
import { Link, useParams } from "react-router-dom";
import api from "../services/api";
import usePolledResource from "../hooks/usePolledResource";
import ServiceStatusBadge from "../components/serviceHealth/ServiceStatusBadge";
import ServiceTimeline from "../components/serviceHealth/ServiceTimeline";
import { formatMs, formatPercent } from "../utils/apm";
import { formatDateTime } from "../utils/dateTime";

function formatDate(value) {
  return value ? formatDateTime(value) : "—";
}

function Section({ title, children }) {
  return (
    <section className="rounded-xl border border-gray-800 bg-[#161B22] p-5 space-y-4">
      <h2 className="text-lg font-semibold text-white">{title}</h2>
      {children}
    </section>
  );
}

function Empty({ children }) {
  return <p className="text-sm text-gray-500">{children}</p>;
}

function EventList({ items }) {
  if (!items?.length) return <Empty>No recent events.</Empty>;

  return (
    <div className="divide-y divide-gray-800">
      {items.map((item) => (
        <div key={item.id} className="py-3 first:pt-0 last:pb-0">
          <div className="flex flex-wrap justify-between gap-2">
            <span className="font-medium text-gray-200">{item.type || item.metric_name || "Event"}</span>
            <span className="text-xs text-gray-500">{formatDate(item.created_at || item.timestamp)}</span>
          </div>
          {item.message && <p className="mt-1 text-sm text-gray-400">{item.message}</p>}
          {item.route && <p className="mt-1 text-xs text-gray-500">{item.route}</p>}
          {item.severity && <p className="mt-1 text-xs text-gray-400">Severity: {item.severity}</p>}
        </div>
      ))}
    </div>
  );
}

export default function ServiceHealthDetails() {
  const { serviceId } = useParams();
  const [range, setRange] = useState("24h");

  const fetchDetails = useCallback(
    async (signal) => {
      try {
        const { data } = await api.get(
          `/service-health/${encodeURIComponent(serviceId)}`,
          { signal, params: { range } }
        );
        return data;
      } catch (err) {
        if (err.response?.status === 404) return { notFound: true };
        throw err;
      }
    },
    [serviceId, range]
  );

  const { data, error } = usePolledResource(fetchDetails, {
    key: `service-health:${serviceId}:${range}`,
    intervalMs: 30000,
  });

  // Keep the previous range on screen until the new one arrives.
  const [last, setLast] = useState({ data: null });
  if (data && data !== last.data) setLast({ data, serviceId, range });

  const shown = data
    ? { data, range }
    : last.serviceId === serviceId
      ? last
      : null;
  const details = shown?.data;
  const loading = !details && !error;

  if (loading) {
    return (
      <div className="space-y-4 text-gray-400">
        <Link to="/service-health" className="text-sm hover:text-white">← Service Health</Link>
        <div className="rounded-xl border border-gray-800 bg-[#111] p-6">Loading service details...</div>
      </div>
    );
  }

  if (!details?.service) {
    return (
      <div className="space-y-4">
        <Link to="/service-health" className="text-sm text-gray-400 hover:text-white">← Service Health</Link>
        <div role="alert" className="rounded-xl border border-red-900 bg-red-950/20 p-5 text-red-300">
          {details?.notFound
            ? "Service not found or you do not have access to it."
            : "Failed to load service details."}
        </div>
      </div>
    );
  }

  const { service, recent_events, recent_alerts, anomalies, links } = details;

  return (
    <div className="space-y-6 text-white">
      <div>
        <Link to="/service-health" className="text-sm text-gray-400 hover:text-white">
          ← Service Health
        </Link>

        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-sm uppercase tracking-wide text-emerald-400">{service.type}</p>
            <h1 className="mt-1 text-3xl font-bold">{service.name}</h1>
            <p className="mt-2 text-sm text-gray-400">{service.description}</p>
          </div>
          <div className="flex items-center gap-3">
            <select
              aria-label="Time range"
              value={range}
              onChange={(e) => setRange(e.target.value)}
              className="bg-[#161B22] border border-gray-700 rounded-lg px-4 py-2 text-white"
            >
              <option value="1h">Last hour</option>
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
            </select>
            <ServiceStatusBadge status={service.status} />
          </div>
        </div>

        {error && (
          <p role="status" className="mt-4 text-sm text-yellow-200">
            Could not refresh. Showing the last successful data.
          </p>
        )}

        {service.reason && (
          <p className="mt-4 rounded-lg border border-gray-800 bg-[#111] p-4 text-sm text-gray-300">
            {service.reason}
            {service.maintenance_ends_at &&
              ` until ${formatDate(service.maintenance_ends_at)}`}
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-gray-800 bg-[#161B22] p-4">
          <p className="text-sm text-gray-400">
            {service.type === "group" ? "Lowest member uptime" : "Uptime"} ({shown.range})
          </p>
          <p className="mt-2 text-2xl font-semibold">{formatPercent(service.uptime_percent)}</p>
        </div>
        <div className="rounded-xl border border-gray-800 bg-[#161B22] p-4">
          <p className="text-sm text-gray-400">{service.type === "apm" ? "p95 response" : "Response time"}</p>
          <p className="mt-2 text-2xl font-semibold">{formatMs(service.response_time_ms)}</p>
        </div>
        <div className="rounded-xl border border-gray-800 bg-[#161B22] p-4">
          <p className="text-sm text-gray-400">Error rate</p>
          <p className="mt-2 text-2xl font-semibold">{formatPercent(service.error_rate)}</p>
        </div>
        <div className="rounded-xl border border-gray-800 bg-[#161B22] p-4">
          <p className="text-sm text-gray-400">Last seen</p>
          <p className="mt-2 text-sm font-semibold">{formatDate(service.last_seen_at)}</p>
        </div>
      </div>

      <Section title="Status history">
        <ServiceTimeline timeline={service.timeline} range={shown.range} />
      </Section>

      {details.members && (
        <Section title="Members">
          {details.members.length === 0 && <Empty>No members with data.</Empty>}
          {details.members.map((member) => (
            <div key={member.id} className="flex items-center justify-between gap-3">
              <Link className="text-emerald-400 hover:underline" to={`/service-health/${encodeURIComponent(member.id)}`}>
                {member.name} ({member.type})
              </Link>
              <ServiceStatusBadge status={member.status} />
            </div>
          ))}
        </Section>
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Recent alerts">
          <EventList items={recent_alerts} />
        </Section>
        <Section title="Recent anomalies">
          <EventList items={anomalies} />
        </Section>
        {(service.type === "monitor" || recent_events.length > 0) && (
          <Section title="Recent monitor events">
            <EventList items={recent_events} />
          </Section>
        )}
      </div>

      <Section title="Related resources">
        <div className="flex flex-wrap gap-3">
          {links.monitor && (
            <Link className="rounded-lg border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:border-emerald-500" to={links.monitor}>
              Open monitor
            </Link>
          )}
          {links.host && (
            <Link className="rounded-lg border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:border-emerald-500" to={links.host}>
              Open host
            </Link>
          )}
          {links.apm && (
            <Link className="rounded-lg border border-gray-700 px-4 py-2 text-sm text-gray-200 hover:border-emerald-500" to={links.apm}>
              Open APM service
            </Link>
          )}
        </div>
      </Section>
    </div>
  );
}
