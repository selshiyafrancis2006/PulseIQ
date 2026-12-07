import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../utils/apiFetch";
import { API_BASE_URL } from "../config/api";
import {
  fetchAlertFilterOptions,
  fetchAlertHistory,
  HISTORY_PAGE_SIZE
} from "../services/alertHistory.service";
import AlertList from "../components/alerts/AlertList";
import AlertSummary from "../components/alerts/AlertSummary";
import AlertFilters from "../components/alerts/AlertFilters";
import AlertPagination from "../components/alerts/AlertPagination";

const NO_FILTERS = { severity: "", host: "", metric: "", status: "" };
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
  const [page, setPage] = useState(0);
  const [alerts, setAlerts] = useState([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState(EMPTY_COUNTS);
  const [available, setAvailable] = useState({ hosts: [], metrics: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [acknowledgingIds, setAcknowledgingIds] = useState([]);
  const [acknowledgementErrors, setAcknowledgementErrors] = useState({});

  // Only the newest request may update the page.
  const requestId = useRef(0);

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
      const data = await fetchAlertHistory({ ...filters, page });

      if (id !== requestId.current) return;

      // Filters can leave the current page past the end (alerts were
      // cleaned up, or a refresh found fewer): go back to the last page.
      if (data.alerts.length === 0 && data.total > 0 && page > 0) {
        setPage(Math.ceil(data.total / HISTORY_PAGE_SIZE) - 1);
        return;
      }

      setAlerts(data.alerts);
      setTotal(data.total);
      setCounts(data.counts);
      setError("");

      if (hasUnknownOption(availableRef.current, data.alerts)) loadOptions();
    } catch (err) {
      if (id !== requestId.current) return;

      console.error("Failed to fetch alerts", err);
      // Keep what is on screen; just say the refresh failed.
      setError(err.message || "Could not load alerts.");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [filters, page, loadOptions]);

  useEffect(() => {
    load();

    const interval = setInterval(load, 10000);

    return () => {
      clearInterval(interval);
      requestId.current += 1;
    };
  }, [load]);

  const setFilter = (name, value) => {
    setLoading(true);
    setPage(0);
    setFilters((current) => ({ ...current, [name]: value }));
  };

  const clearFilters = () => {
    setLoading(true);
    setPage(0);
    setFilters(NO_FILTERS);
  };

  const changePage = (next) => {
    setLoading(true);
    setPage(next);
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
      const res = await apiFetch(
        `${API_BASE_URL}/api/alerts/${alertId}/acknowledge`,
        { method: "POST" }
      );

      if (!res.ok) {
        throw new Error("Failed to acknowledge alert");
      }

      const data = await res.json();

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
        pageSize={HISTORY_PAGE_SIZE}
        total={total}
        onPage={changePage}
        disabled={loading}
      />
    </div>
  );
}
