import { Link } from "react-router-dom";
import api from "../../services/api";
import usePolledResource from "../../hooks/usePolledResource";
import ApmServiceStatusBadge from "../apm/ApmServiceStatusBadge";
import { formatMs, formatPercent, formatThroughput } from "../../utils/apm";

const RANGE = "1h";
const POLL_INTERVAL_MS = 30000;

async function fetchApmServices(signal) {
  const res = await api.get("/apm/services", {
    params: { range: RANGE },
    signal,
  });

  const services = res.data?.services;

  if (!Array.isArray(services)) {
    throw new Error("Unexpected response from the APM services endpoint");
  }

  return services;
}

// APM health for every service that reported traces in the last hour, across
// all of the user's hosts. Lives on the Service Health page next to the
// system-resource services.
export default function ApmServiceHealth() {
  const { data: services, loading, error, refetch } = usePolledResource(
    fetchApmServices,
    { key: RANGE, intervalMs: POLL_INTERVAL_MS }
  );

  return (
    <section className="space-y-4" aria-labelledby="apm-service-health-title">

      <div className="flex items-center justify-between">
        <div>
          <h2 id="apm-service-health-title" className="text-xl font-semibold">
            Application services (APM)
          </h2>

          <p className="text-gray-400 text-sm mt-1">
            Request latency and error rate over the last hour.
          </p>
        </div>

        <Link to="/apm" className="text-sm text-emerald-400 hover:underline">
          Open APM
        </Link>
      </div>

      {loading ? (
        <p className="text-sm text-gray-500">Loading APM services...</p>
      ) : !services ? (
        <div className="text-sm text-red-400">
          Couldn't load APM services: {error}{" "}
          <button type="button" onClick={refetch} className="underline">
            Retry
          </button>
        </div>
      ) : services.length === 0 ? (
        <p className="text-sm text-gray-500">
          No services have reported requests in the last hour. Add the APM
          middleware to an app to see its health here.
        </p>
      ) : (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {services.map((service) => (
            <div
              key={`${service.host_id}:${service.service_name}`}
              className="bg-[#161B22] border border-gray-800 rounded-xl p-5 hover:border-emerald-500 transition-all duration-200"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-lg font-semibold text-white truncate">
                    {service.service_name}
                  </h3>

                  <p className="text-xs text-gray-500 mt-1 truncate">
                    {service.host_name}
                    {service.environments?.length > 0 && ` · ${service.environments.join(", ")}`}
                    {service.version && ` · v${service.version}`}
                  </p>
                </div>

                <ApmServiceStatusBadge status={service.status} />
              </div>

              <dl className="grid grid-cols-3 gap-3 mt-5 text-sm">
                <div className="bg-[#0D1117] rounded-lg p-3">
                  <dt className="text-gray-500 text-xs">p95</dt>
                  <dd className="mt-1 font-semibold text-white">{formatMs(service.p95_duration_ms)}</dd>
                </div>

                <div className="bg-[#0D1117] rounded-lg p-3">
                  <dt className="text-gray-500 text-xs">Error rate</dt>
                  <dd className={`mt-1 font-semibold ${Number(service.error_count) > 0 ? "text-red-400" : "text-white"}`}>
                    {formatPercent(service.error_rate)}
                  </dd>
                </div>

                <div className="bg-[#0D1117] rounded-lg p-3">
                  <dt className="text-gray-500 text-xs">Throughput</dt>
                  <dd className="mt-1 font-semibold text-white">{formatThroughput(service.throughput_rpm)}</dd>
                </div>
              </dl>
            </div>
          ))}
        </div>
      )}

    </section>
  );
}
