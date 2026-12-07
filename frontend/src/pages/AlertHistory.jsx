import { useCallback, useEffect, useRef, useState } from "react";
import usePageVisible from "../hooks/usePageVisible";
import {
  acknowledgeAlert,
  fetchAlertFilterOptions,
  fetchAlertHistory,
  fetchAlertHistoryVersion
} from "../services/alertHistory.service";
import AlertList from "../components/alerts/AlertList";
import AlertSummary from "../components/alerts/AlertSummary";
import AlertFilters from "../components/alerts/AlertFilters";
import AlertPagination from "../components/alerts/AlertPagination";

const NO_FILTERS = { severity: "", host: "", metric: "", status: "" };
const POLL_MS = 10000;
// A full reload at least this often covers what the version check cannot see,
// such as alerts removed by retention or a renamed host.
const FULL_REFRESH_MS = 60000;
const EMPTY_COUNTS = { total: 0, active: 0, resolved: 0, warning: 0, critical: 0, info: 0 };

// A new host or metric can raise its first alert while the page is open. When
// the list shows one the filter menus do not know yet, they are refreshed.
function hasUnknownOption(available, alerts) {
  const hostIds = new Set(available.hosts.map((host) => host.id));
  const metrics = new Set(available.metrics);

  return alerts.some(
    (alert) =>
      (alert.host_id != null && !hostIds.has(alert.host_id)) ||
      (alert.metric_name && !metrics.has(alert.metric_name))
  );
}

export default function AlertHistory() {
  const [filters, setFilters] = useState(NO_FILTERS);
  // One entry per page visited: the cursor that loads it (null = newest).
  const [cursors, setCursors] = useState([null]);
  const [nextCursor, setNextCursor] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState(EMPTY_COUNTS);
  const [available, setAvailable] = useState({ hosts: [], metrics: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [acknowledgingIds, setAcknowledgingIds] = useState([]);
  const [acknowledgementErrors, setAcknowledgementErrors] = useState({});

  const page = cursors.length - 1;
  const cursor = cursors[page];
  const visible = usePageVisible();

  // Only the newest request may update the page.
  const requestId = useRef(0);

  // What the last full load saw, to decide when the next one is needed.
  const loaded = useRef({ version: null, at: 0 });

  // The filter menus are loaded once, not with every refresh of the list.
  const availableRef = useRef(available);
  const optionsLoading = useRef(false);

  const loadOptions = useCallback(async () => {
    if (optionsLoading.current) return;

    optionsLoading.current = true;

    try {
      const options = await fetchAlertFilterOptions();

      availableRef.current = options;
      setAvailable(options);
    } catch (err) {
      // The menus keep what they had; the list still works without them.
      console.error("Failed to fetch alert filter options", err);
    } finally {
      optionsLoading.current = false;
    }
  }, []);

  useEffect(() => {
    loadOptions();
  }, [loadOptions]);

  const load = useCallback(async () => {
    const id = ++requestId.current;

    try {
      const data = await fetchAlertHistory({ ...filters, cursor });

      if (id !== requestId.current) return;

      // The page can empty out (alerts were cleaned up, or no longer match a
      // filter): go back one page.
      if (data.alerts.length === 0 && cursor) {
        setCursors((current) => current.slice(0, -1));
        return;
      }

      loaded.current = { version: data.version, at: Date.now() };
      setAlerts(data.alerts);
      setNextCursor(data.nextCursor);
      setTotal(data.total);
      setCounts(data.counts);
      setError("");

      if (hasUnknownOption(availableRef.current, data.alerts)) loadOptions();
    } catch (err) {
      if (id !== requestId.current) return;

      console.error("Failed to fetch alerts", err);
      // Try a full load again on the next poll.
      loaded.current = { version: null, at: 0 };
      // Keep what is on screen; just say the refresh failed.
      setError(err.message || "Could not load alerts.");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [filters, cursor, loadOptions]);

  // Nothing is requested while the tab is hidden. Coming back reloads at once.
  useEffect(() => {
    if (!visible) return undefined;

    let active = true;
    let checking = false;

    const poll = async () => {
      if (checking) return;

      checking = true;

      try {
        let changed = Date.now() - loaded.current.at >= FULL_REFRESH_MS;

        if (!changed) {
          try {
            changed = (await fetchAlertHistoryVersion()) !== loaded.current.version;
          } catch {
            // The full load reports the problem.
            changed = true;
          }
        }

        if (active && changed) await load();
      } finally {
        checking = false;
      }
    };

    load();

    const interval = setInterval(poll, POLL_MS);

    return () => {
      active = false;
      clearInterval(interval);
      requestId.current += 1;
    };
  }, [load, visible]);

  const setFilter = (name, value) => {
    setLoading(true);
    setCursors([null]);
    setNextCursor(null);
    setFilters((current) => ({ ...current, [name]: value }));
  };

  const clearFilters = () => {
    setLoading(true);
    setCursors([null]);
    setNextCursor(null);
    setFilters(NO_FILTERS);
  };

  const showNextPage = () => {
    setLoading(true);
    setCursors((current) => [...current, nextCursor]);
  };

  const showPreviousPage = () => {
    setLoading(true);
    setCursors((current) => current.slice(0, -1));
  };

  const hasActiveFilters = Object.values(filters).some(Boolean);

  const handleAcknowledge = async (alertId) => {
    if (acknowledgingIds.includes(alertId)) return;

    setAcknowledgingIds((current) => [...current, alertId]);
    setAcknowledgementErrors((current) => {
      const next = { ...current };
      delete next[alertId];
      return next;
    });

    try {
      const data = await acknowledgeAlert(alertId);

      setAlerts((current) =>
        current.map((alert) =>
          alert.id === alertId
            ? {
                ...alert,
                acknowledged_at: data.acknowledged_at,
                acknowledged_by: data.acknowledged_by,
                acknowledged_by_email: data.acknowledged_by_email,
              }
            : alert
        )
      );
    } catch (err) {
      console.error("Failed to acknowledge alert", err);
      setAcknowledgementErrors((current) => ({
        ...current,
        [alertId]: "Could not acknowledge this alert. Please try again.",
      }));
    } finally {
      setAcknowledgingIds((current) => current.filter((id) => id !== alertId));
    }
  };

  const firstLoad = loading && alerts.length === 0 && !error;

  return (
    <div className="text-white">
      <h1 className="text-3xl font-bold mb-1">Alert History</h1>

      <p className="text-gray-400 mb-6">
        Monitor system anomalies and triggered alerts
      </p>

      <AlertSummary counts={counts} />

      <AlertFilters
        filters={filters}
        setFilter={setFilter}
        hosts={available.hosts}
        metrics={available.metrics}
        onClear={clearFilters}
        hasActiveFilters={hasActiveFilters}
      />

      {error && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-red-900 bg-red-950/30 px-4 py-3 text-sm text-red-300">
          <span>
            {error}
            {alerts.length > 0 && " Showing the last alerts that loaded."}
          </span>
          <button
            type="button"
            onClick={load}
            className="rounded-lg border border-red-800 px-3 py-1 hover:bg-red-950"
          >
            Retry
          </button>
        </div>
      )}

      {firstLoad ? (
        <p className="text-gray-400" role="status">Loading alerts...</p>
      ) : alerts.length === 0 && !error ? (
        <div className="rounded-xl border border-[#2a2a2a] bg-[#0f0f0f] p-8 text-center">
          <p className="text-gray-300">
            {hasActiveFilters
              ? "No alerts match these filters."
              : "No alerts yet."}
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="mt-3 text-sm text-emerald-400 hover:underline"
            >
              Clear filters
            </button>
          )}
        </div>
      ) : (
        <AlertList
          alerts={alerts}
          onAcknowledge={handleAcknowledge}
          acknowledgingIds={acknowledgingIds}
          acknowledgementErrors={acknowledgementErrors}
        />
      )}

      <AlertPagination
        page={page}
        hasNext={Boolean(nextCursor)}
        total={total}
        onPrevious={showPreviousPage}
        onNext={showNextPage}
        disabled={loading}
      />
    </div>
  );
}
