import { useState } from "react";
import api from "../../services/api";

const button =
  "rounded-lg border px-3 py-1.5 text-sm transition focus-visible:outline-2 focus-visible:outline-emerald-400";
const idle = `${button} border-zinc-700 text-zinc-300 hover:bg-zinc-800`;
const active = `${button} border-emerald-500 bg-emerald-500/10 text-emerald-400`;

const STATUS = {
  live: "Live tail connected",
  connecting: "Connecting…",
  reconnecting: "Reconnecting, polling meanwhile",
  unavailable: "Live tail unavailable, polling",
};

async function download(params, format) {
  const { data } = await api.get("/logs/export", {
    params: { ...params, format },
    responseType: "blob",
  });
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");

  link.href = url;
  link.download = `pulseiq-logs.${format}`;
  link.click();
  URL.revokeObjectURL(url);
}

export default function LogsActions({
  params,
  view,
  setView,
  showAlerts,
  setShowAlerts,
  liveStatus,
}) {
  const [failed, setFailed] = useState(false);

  const save = (format) => {
    setFailed(false);
    download(params, format).catch((err) => {
      console.error(err);
      setFailed(true);
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {["logs", "patterns"].map((name) => (
        <button
          key={name}
          type="button"
          aria-pressed={view === name}
          onClick={() => setView(name)}
          className={view === name ? active : idle}
        >
          {name === "logs" ? "Entries" : "Patterns"}
        </button>
      ))}

      <button
        type="button"
        aria-expanded={showAlerts}
        onClick={() => setShowAlerts(!showAlerts)}
        className={showAlerts ? active : idle}
      >
        Alerts
      </button>

      <span role="status" className="text-xs text-zinc-500">
        {STATUS[liveStatus] ?? ""}
      </span>

      <div className="ml-auto flex items-center gap-2">
        {failed && <span className="text-xs text-red-400">Export failed</span>}
        {["csv", "json"].map((format) => (
          <button
            key={format}
            type="button"
            title="Newest 10,000 matching logs"
            onClick={() => save(format)}
            className={idle}
          >
            Export {format.toUpperCase()}
          </button>
        ))}
      </div>
    </div>
  );
}
