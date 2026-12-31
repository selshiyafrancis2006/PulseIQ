import { Link } from "react-router-dom";
import { formatDateTime } from "../../utils/dateTime";

const AROUND_MS = 5 * 60 * 1000;

// Where to look next: the request's trace, the host, and its other logs.
function related(log) {
  const links = [];

  if (log.trace_id) {
    if (log.host_id) {
      links.push(["Open trace", `/apm/traces/${log.trace_id}?host_id=${log.host_id}`]);
    }
    links.push(["Logs in this trace", `/logs?q=trace_id:${log.trace_id}&range=7d`]);
  }

  if (log.host_id) {
    const at = Date.parse(log.created_at);
    const query = new URLSearchParams({
      host: log.host_id,
      from: new Date(at - AROUND_MS).toISOString(),
      to: new Date(at + AROUND_MS).toISOString(),
    });

    links.push(["Host metrics", `/hosts/${log.host_id}`]);
    links.push(["Host logs ±5 min", `/logs?${query}`]);
  }

  return links;
}

export default function LogDetails({ log }) {
  if (!log) {
    return (
      <div className="flex lg:h-[600px] items-center justify-center rounded-xl border border-zinc-800 bg-[#111111]">
        <p className="text-zinc-500">
          Select a log to inspect its details.
        </p>
      </div>
    );
  }

  const metadata = [
    { label: "Timestamp", value: formatDateTime(log.created_at) },
    { label: "Severity", value: log.level },
    { label: "Service", value: log.service },
    { label: "Source", value: log.source },
    { label: "Host", value: log.host },
    { label: "Trace ID", value: log.trace_id },
    { label: "Method", value: log.method },
    { label: "Endpoint", value: log.endpoint },
    { label: "Status Code", value: log.status_code },
    {
      label: "Response Time",
      value: log.response_time_ms == null ? null : `${log.response_time_ms} ms`,
    },
    { label: "IP Address", value: log.ip_address },
  ];

  return (
    <div className="lg:h-[600px] overflow-y-auto rounded-xl border border-zinc-800 bg-[#111111]">
      {/* Header */}
      <div className="border-b border-zinc-800 p-5">
        <h2 className="text-base font-semibold text-white">
  Log Details
        </h2>
      </div>

      {/* Message */}
      <div className="border-b border-zinc-800 p-5">
        <p className="mb-2 text-xs uppercase tracking-wider text-zinc-500">
          Message
        </p>

        <pre className="whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-3 font-mono text-xs text-emerald-400">
          {log.message}
        </pre>
      </div>

      {related(log).length > 0 && (
        <nav
          aria-label="Related"
          className="flex flex-wrap gap-2 border-b border-zinc-800 p-5"
        >
          {related(log).map(([label, to]) => (
            <Link
              key={label}
              to={to}
              className="rounded-lg border border-zinc-700 px-3 py-1 text-xs text-emerald-400 hover:bg-zinc-800"
            >
              {label}
            </Link>
          ))}
        </nav>
      )}

      {/* Metadata */}
      <div className="p-5">
        <h3 className="mb-4 text-sm font-semibold text-zinc-300">
          Metadata
        </h3>

        <div className="space-y-3">
          {metadata.map((item) => (
            <div
              key={item.label}
              className="flex items-start justify-between gap-4 border-b border-zinc-800 pb-3"
            >
              <span className="text-sm text-zinc-500">
                {item.label}
              </span>

              <span className="break-all text-right text-sm text-white">
                {item.value ?? "-"}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Raw JSON */}
      <div className="border-t border-zinc-800 p-5">
        <h3 className="mb-3 text-sm font-semibold text-zinc-300">
          Raw Log
        </h3>

        <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-4 text-xs text-emerald-400">
          {JSON.stringify(log, null, 2)}
        </pre>
      </div>
    </div>
  );
}