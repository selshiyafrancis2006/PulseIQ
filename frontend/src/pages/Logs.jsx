import { useEffect, useState } from "react";

import useLogs from "../hooks/useLogs";

import LogsToolbar from "../components/logs/LogsToolbar";
import LogsFilters from "../components/logs/LogsFilters";
import LogsStream from "../components/logs/LogsStream";
import LogDetails from "../components/logs/LogDetails";

// Waits for typing to stop before a text filter is sent to the server.
function useDebounced(value, delayMs = 300) {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);

    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

export default function Logs() {
  const [search, setSearch] = useState("");
  const [timeRange, setTimeRange] = useState("15m");
  const [liveMode, setLiveMode] = useState(true);

  const [level, setLevel] = useState("ALL");
  const [service, setService] = useState("");
  const [source, setSource] = useState("");

  const [selectedLog, setSelectedLog] = useState(null);

  const textFilters = useDebounced(
    JSON.stringify({ search, service, source })
  );

  const params = { range: timeRange };

  if (level !== "ALL") params.level = level;

  Object.entries(JSON.parse(textFilters)).forEach(([name, value]) => {
    if (value.trim()) params[name] = value.trim();
  });

  const {
    logs,
    error,
    loading,
    hasMore,
    loadingMore,
    loadMore,
    refresh,
  } = useLogs(params, liveMode);

  // A live refresh would replace older pages, so loading them pauses.
  const loadOlder = () => {
    setLiveMode(false);
    loadMore();
  };

  return (
    <div className="space-y-6 text-white">

      <div>
        <h1 className="text-3xl font-bold">
          Logs Explorer
        </h1>

        <p className="mt-1 text-gray-400">
          Search and inspect logs across your services.
        </p>
      </div>

      <LogsToolbar
        search={search}
        setSearch={setSearch}
        timeRange={timeRange}
        setTimeRange={setTimeRange}
        liveMode={liveMode}
        setLiveMode={setLiveMode}
        onRefresh={refresh}
      />

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300"
        >
          {error}
          {logs.length > 0 && " Showing the last results that loaded."}
        </div>
      )}

      <div className="grid grid-cols-12 gap-6">

        <div className="col-span-3 min-w-0">
          <LogsFilters
            level={level}
            setLevel={setLevel}
            service={service}
            setService={setService}
            source={source}
            setSource={setSource}
          />
        </div>

        <div className="col-span-6 min-w-0">
          <LogsStream
            logs={logs}
            loading={loading}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={loadOlder}
            selectedLog={selectedLog}
            onSelect={setSelectedLog}
          />
        </div>

        <div className="col-span-3 min-w-0">
          <LogDetails
            log={selectedLog}
          />
        </div>

      </div>
    </div>
  );
}