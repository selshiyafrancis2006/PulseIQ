import { useEffect, useState } from "react";

import useLogs from "../hooks/useLogs";
import useLogFilters from "../hooks/useLogFilters";
import useLogHistogram from "../hooks/useLogHistogram";
import api from "../services/api";

import LogsToolbar from "../components/logs/LogsToolbar";
import LogsFilters from "../components/logs/LogsFilters";
import LogsHistogram from "../components/logs/LogsHistogram";
import LogsStream from "../components/logs/LogsStream";
import LogDetails from "../components/logs/LogDetails";

// For the host filter. Without it the other filters still work.
function useHosts() {
  const [hosts, setHosts] = useState([]);

  useEffect(() => {
    let active = true;

    api
      .get("/hosts")
      .then(({ data }) => {
        if (active && Array.isArray(data)) setHosts(data);
      })
      .catch((err) => console.error(err));

    return () => {
      active = false;
    };
  }, []);

  return hosts;
}

export default function Logs() {
  const filters = useLogFilters();
  const hosts = useHosts();

  const [liveMode, setLiveMode] = useState(true);
  const [selectedLog, setSelectedLog] = useState(null);

  // New logs cannot appear in a zoomed window, so it is not polled.
  const live = liveMode && !filters.zoomed;

  const toggleLive = () => {
    if (filters.zoomed) filters.resetZoom();
    setLiveMode(!live);
  };

  const histogram = useLogHistogram(filters.params, live);

  const {
    logs,
    error,
    loading,
    hasMore,
    loadingMore,
    loadMore,
    refresh,
  } = useLogs(filters.params, live);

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
        search={filters.search}
        setSearch={filters.setSearch}
        timeRange={filters.range}
        setTimeRange={filters.setRange}
        zoomed={filters.zoomed}
        liveMode={live}
        onToggleLive={toggleLive}
        onRefresh={() => {
          refresh();
          histogram.refresh();
        }}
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

      <LogsHistogram
        data={histogram.data}
        error={histogram.error}
        zoomed={filters.zoomed}
        onZoom={filters.zoom}
        onResetZoom={filters.resetZoom}
      />

      <div className="grid grid-cols-12 gap-6">

        <div className="col-span-3 min-w-0">
          <LogsFilters
            level={filters.level}
            setLevel={filters.setLevel}
            service={filters.service}
            setService={filters.setService}
            source={filters.source}
            setSource={filters.setSource}
            hosts={hosts}
            host={filters.host}
            setHost={filters.setHost}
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