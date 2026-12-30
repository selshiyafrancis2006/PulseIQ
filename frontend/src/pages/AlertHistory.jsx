import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import usePageVisible from "../hooks/usePageVisible";
import {
  acknowledgeAlert,
  acknowledgeAlerts,
  fetchAlertDetails,
  fetchAlertFilterOptions,
  fetchAlertHistory,
  fetchAlertHistoryVersion,
  unacknowledgeAlerts,
  exportAlertHistory
} from "../services/alertHistory.service";
import AlertList from "../components/alerts/AlertList";
import AlertSummary from "../components/alerts/AlertSummary";
import AlertFilters from "../components/alerts/AlertFilters";
import AlertPagination from "../components/alerts/AlertPagination";
import AlertDetailDrawer from "../components/alerts/AlertDetailDrawer";
import AlertSkeleton from "../components/alerts/AlertSkeleton";
import HISTORY_FILTERS from "../config/historyFilters";
import { formatTime } from "../utils/dateTime";
import WriteOnly from '../components/WriteOnly'

const NO_FILTERS = { severity: "", host: "", metric: "", status: "", range: "all", from: "", to: "", sort: "newest", kind: "", rule: "", acknowledgement: "", search: "" };
const FILTER_KEYS = Object.keys(NO_FILTERS);

function parseAlertHistoryFilters(params) {
  const severity = params.get("severity") || "";
  const status = params.get("status") || "";
  const range = params.get("range") || "all";
  const sort = params.get("sort") || "newest";
  const kind = params.get("kind") || "";
  const rule = params.get("rule") || "";
  const acknowledgement = params.get("acknowledgement") || "";
  const search = (params.get("search") || "").trim().slice(0, 100);

  return {
    severity: HISTORY_FILTERS.severity.includes(severity) ? severity : "",
    host: params.get("host") || "",
    metric: params.get("metric") || "",
    status: HISTORY_FILTERS.status.includes(status) ? status : "",
    range: HISTORY_FILTERS.range.includes(range) ? range : "all",
    from: range === "custom" ? (params.get("from") || "") : "",
    to: range === "custom" ? (params.get("to") || "") : "",
    sort: HISTORY_FILTERS.sort.includes(sort) ? sort : "newest",
    kind: HISTORY_FILTERS.kind.includes(kind) ? kind : "",
    rule: /^(alert|process):[1-9]\d*$/.test(rule) ? rule : "",
    acknowledgement: HISTORY_FILTERS.acknowledgement.includes(acknowledgement) ? acknowledgement : "",
    search,
  };
}
const POLL_MS = 10000;
// Matches HISTORY_PAGE_SIZE in the history service.
const HISTORY_PAGE_SIZE = 20;
// A full reload at least this often covers what the version check cannot see,
// such as alerts removed by retention or a renamed host.
const FULL_REFRESH_MS = 60000;
const EMPTY_COUNTS = { total: 0, active: 0, resolved: 0, warning: 0, critical: 0, info: 0 };

const newestTimestamp = (alerts) =>
  alerts.reduce((newest, alert) => Math.max(newest, Date.parse(alert.timestamp) || 0), 0);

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
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(
    () => parseAlertHistoryFilters(searchParams),
    [searchParams]
  );
  // One entry per page visited: the cursor that loads it (null = newest).
  const [cursors, setCursors] = useState([null]);
  const [nextCursor, setNextCursor] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState(EMPTY_COUNTS);
  const [available, setAvailable] = useState({ hosts: [], metrics: [], rules: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [acknowledgingIds, setAcknowledgingIds] = useState([]);
  const [acknowledgementErrors, setAcknowledgementErrors] = useState({});
  const [unacknowledgingIds, setUnacknowledgingIds] = useState([]);
  const [unacknowledgementErrors, setUnacknowledgementErrors] = useState({});
  const unacknowledgingRef = useRef(new Set());
  const [selectedAlertIds, setSelectedAlertIds] = useState([]);
  const [bulkAcknowledging, setBulkAcknowledging] = useState(false);
  const [bulkAcknowledgementResult, setBulkAcknowledgementResult] = useState("");
  const [bulkAcknowledgementError, setBulkAcknowledgementError] = useState("");
  const [note, setNote] = useState("");
  // The ids of the last acknowledgement, while it can still be undone.
  const [undoIds, setUndoIds] = useState([]);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState("");
  const [detailAlert, setDetailAlert] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState("");
  const page = cursors.length - 1;
  const cursor = cursors[page];
  const visible = usePageVisible();

  // Only the newest request may update the page.
  const requestId = useRef(0);

  // What the last full load saw, to decide when the next one is needed.
  const loaded = useRef({ version: null, at: 0 });

  // What is on screen: which view (filters and page) it belongs to, and the
  // newest alert in it. A refresh of the same view must not move cards around.
  const viewKey = JSON.stringify([filters, cursor]);
  const shown = useRef({ view: null, alerts: [], newest: 0 });

  useEffect(() => {
    shown.current.alerts = alerts;
  }, [alerts]);

    // ?alert=<id> keeps the open alert in the URL, so it can be linked to.
  const [detailError, setDetailError] = useState("");
  const detailId = useMemo(() => {
    const raw = searchParams.get("alert") || "";

    return /^[1-9]\d*$/.test(raw) && Number(raw) <= 2147483647
      ? Number(raw)
      : null;
  }, [searchParams]);
  const detailAlertRef = useRef(null);

  useEffect(() => {
    detailAlertRef.current = detailAlert;
  }, [detailAlert]);

  const setAlertParam = useCallback((id) => {
    setSearchParams((current) => {
      const params = new URLSearchParams(current);

      if (id == null) params.delete("alert");
      else params.set("alert", String(id));

      return params;
    }, { replace: true });
  }, [setSearchParams]);

  const openDetails = (alert) => {
    setDetailError("");
    setDetailAlert(alert);
    setAlertParam(alert.id);
  };

  const closeDetails = useCallback(() => {
    setDetailAlert(null);
    setAlertParam(null);
  }, [setAlertParam]);

  // The URL decides what is open: a link, or the browser's Back button.
  useEffect(() => {
    if (detailId === null) {
      setDetailAlert(null);
      return undefined;
    }

    if (detailAlertRef.current?.id === detailId) return undefined;

    // Let the initial list load finish before requesting an individual alert.
    if (loading) return undefined;

    const known = alerts.find((alert) => Number(alert.id) === detailId);

    if (known) {
      setDetailError("");
      setDetailAlert(known);
      return undefined;
    }

    let active = true;

    fetchAlertDetails(detailId)
      .then((details) => {
        if (!active) return;

        if (!details?.alert) {
          throw new Error("Could not load the alert.");
        }

        setDetailError("");
        setDetailAlert(details.alert);
      })
      .catch((err) => {
        if (!active) return;

        setDetailError(err.message || "Could not load the alert.");
        setAlertParam(null);
      });

    return () => {
      active = false;
    };
  }, [alerts, detailId, loading, setAlertParam]);
  // New alerts that are waiting for the user to ask for them.
  const [pending, setPending] = useState({ view: null, count: 0 });
  const [lastUpdated, setLastUpdated] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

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

  // `force` shows new alerts at once instead of announcing them.
  const load = useCallback(async ({ force = false } = {}) => {

      if (filters.range === 'custom' && (!filters.from || !filters.to)) {
        // Drop any request still in flight for the previous view.
        requestId.current += 1;
        shown.current = { view: null, alerts: [], newest: 0 };
        setLoading(false);
        setLastUpdated(null);
        setAlerts([]);
        setSelectedAlertIds([]);
        setTotal(0);
        setCounts(EMPTY_COUNTS);
        setNextCursor(null);
        setError('Choose both a start and end date for the custom range.');
        return;
      }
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

      // Only page one can gain alerts: later pages start at a fixed cursor.
      const current = shown.current;
      const onScreen = new Set(current.alerts.map((alert) => alert.id));
      const arrived =
        !force && !cursor && current.view === viewKey && onScreen.size > 0
          ? data.alerts.filter(
              (alert) => !onScreen.has(alert.id) && Date.parse(alert.timestamp) > current.newest
            )
          : [];
      let next = data.alerts;

      if (arrived.length > 0) {
        // Update the cards already shown, in place, and hold the new ones.
        const fresh = new Map(data.alerts.map((alert) => [alert.id, alert]));
        next = current.alerts.map((alert) => fresh.get(alert.id) ?? alert);
      } else {
        current.view = viewKey;
        current.newest = newestTimestamp(data.alerts);
        setNextCursor(data.nextCursor);
      }

      current.alerts = next;
      setPending({ view: viewKey, count: arrived.length });
      setLastUpdated(new Date());
      setAlerts(next);
      setSelectedAlertIds((current) =>
        current.filter((selectedId) =>
          next.some((alert) =>
            alert.id === selectedId &&
            !alert.acknowledged_at &&
            !alert.resolved_at
          )
        )
      );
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
  }, [filters, cursor, viewKey, loadOptions]);

  const refresh = async () => {
    setRefreshing(true);
    await load({ force: true });
    setRefreshing(false);
  };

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
        else if (active) setLastUpdated(new Date());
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

    // The open alert is in the URL but is not part of the view: opening or
  // closing the drawer must not send the list back to page one.
  const searchParamsKey = useMemo(() => {
    const params = new URLSearchParams(searchParams);
    params.delete("alert");
    return params.toString();
  }, [searchParams]);

  const previousSearchParamsKey = useRef(searchParamsKey);

  // Browser Back/Forward restores URL filters and starts from page one.
  useEffect(() => {
    if (previousSearchParamsKey.current === searchParamsKey) return;

    previousSearchParamsKey.current = searchParamsKey;
    setLoading(true);
    setCursors([null]);
    setNextCursor(null);
    setSelectedAlertIds([]);
    setBulkAcknowledgementResult("");
    setBulkAcknowledgementError("");
  }, [searchParamsKey]);

  const setFilter = (name, value) => {
    if (!FILTER_KEYS.includes(name)) return;

    setLoading(true);
    setCursors([null]);
    setNextCursor(null);
    setSelectedAlertIds([]);
    setBulkAcknowledgementResult("");
    setBulkAcknowledgementError("");

    setSearchParams((current) => {
      const params = new URLSearchParams(current);

      if (value === "" || value == null || value === NO_FILTERS[name]) {
        params.delete(name);
      } else {
        params.set(name, String(value));
      }

      if (name === "range" && value !== "custom") {
        params.delete("from");
        params.delete("to");
      }

      return params;
    }, { replace: name === 'search' });
  };

  const clearFilters = () => {
    setLoading(true);
    setCursors([null]);
    setNextCursor(null);
    setSelectedAlertIds([]);
    setBulkAcknowledgementResult("");
    setBulkAcknowledgementError("");

    setSearchParams((current) => {
      const params = new URLSearchParams(current);
      FILTER_KEYS.forEach((key) => params.delete(key));
      return params;
    });
  };

  const showNextPage = () => {
    setLoading(true);
    setSelectedAlertIds([]);
    setBulkAcknowledgementResult("");
    setBulkAcknowledgementError("");
    setCursors((current) => [...current, nextCursor]);
  };

  const showPreviousPage = () => {
    setLoading(true);
    setSelectedAlertIds([]);
    setBulkAcknowledgementResult("");
    setBulkAcknowledgementError("");
    setCursors((current) => current.slice(0, -1));
  };

  const hasActiveFilters = Boolean(
    filters.search ||
    filters.severity ||
    filters.host ||
    filters.metric ||
    filters.status ||
    filters.kind ||
    filters.rule ||
    filters.acknowledgement ||
    (filters.range && filters.range !== 'all') ||
    (filters.sort && filters.sort !== 'newest') ||
    filters.from ||
    filters.to
  );

  const handleAcknowledge = async (alertId) => {
    if (acknowledgingIds.includes(alertId)) return;

    setAcknowledgingIds((current) => [...current, alertId]);
    setAcknowledgementErrors((current) => {
      const next = { ...current };
      delete next[alertId];
      return next;
    });

    try {
      const trimmed = note.trim();
      const data = trimmed
        ? await acknowledgeAlert(alertId, trimmed)
        : await acknowledgeAlert(alertId);

      setNote("");
      setUndoError("");
      setUndoIds([alertId]);

      setAlerts((current) =>
        current.map((alert) =>
          alert.id === alertId
            ? {
                ...alert,
                acknowledged_at: data.acknowledged_at,
                acknowledged_by: data.acknowledged_by,
                acknowledged_by_email: data.acknowledged_by_email,
                ack_note: data.ack_note,
              }
            : alert
        )
      );
      setDetailAlert((current) =>
        current?.id === alertId
          ? {
              ...current,
              acknowledged_at: data.acknowledged_at,
              acknowledged_by: data.acknowledged_by,
              acknowledged_by_email: data.acknowledged_by_email,
              ack_note: data.ack_note,
            }
          : current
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

  const eligibleVisibleAlerts = alerts.filter(
    (alert) => !alert.acknowledged_at && !alert.resolved_at
  );

  const selectedVisibleIds = eligibleVisibleAlerts
    .filter((alert) => selectedAlertIds.includes(alert.id))
    .map((alert) => alert.id);

  const handleSelectAlert = (alertId, checked) => {
    setSelectedAlertIds((current) => {
      if (checked) return current.includes(alertId) ? current : [...current, alertId];
      return current.filter((id) => id !== alertId);
    });
    setBulkAcknowledgementResult("");
    setBulkAcknowledgementError("");
  };

  const handleSelectAllVisible = () => {
    setSelectedAlertIds(eligibleVisibleAlerts.map((alert) => alert.id));
    setBulkAcknowledgementResult("");
    setBulkAcknowledgementError("");
  };

  const handleBulkAcknowledge = async () => {
    if (bulkAcknowledging || selectedVisibleIds.length === 0) return;
    const ids = [...selectedVisibleIds];
    setBulkAcknowledging(true);
    setBulkAcknowledgementResult("");
    setBulkAcknowledgementError("");

    try {
      const trimmed = note.trim();
      const data = trimmed
        ? await acknowledgeAlerts(ids, trimmed)
        : await acknowledgeAlerts(ids);
      const updatedAlerts = Array.isArray(data.alerts) ? data.alerts : [];
      const updatedById = new Map(updatedAlerts.map((alert) => [alert.id, alert]));

      setAlerts((current) =>
        current.map((alert) =>
          updatedById.has(alert.id) ? { ...alert, ...updatedById.get(alert.id) } : alert
        )
      );
      setSelectedAlertIds((current) => current.filter((id) => !ids.includes(id)));
      setNote("");
      setUndoError("");
      setUndoIds(updatedAlerts.map((alert) => alert.id));
      setBulkAcknowledgementResult(
        `Acknowledged ${data.acknowledgedCount} of ${data.requestedCount}. Skipped ${data.skippedCount}.`
      );
    } catch (err) {
      console.error("Failed to bulk acknowledge alerts", err);
      setBulkAcknowledgementError(
        err.message || "Could not acknowledge the selected alerts. Please try again."
      );
    } finally {
      setBulkAcknowledging(false);
    }
  };

  const handleUnacknowledge = async (alertId) => {
    if (unacknowledgingRef.current.has(alertId)) return;

    unacknowledgingRef.current.add(alertId);
    setUnacknowledgingIds((current) => [...current, alertId]);
    setUnacknowledgementErrors((current) => {
      const next = { ...current };
      delete next[alertId];
      return next;
    });

    try {
      const reverted = new Set(await unacknowledgeAlerts([alertId]));

      if (!reverted.has(alertId)) {
        throw new Error(
          "This acknowledgement could not be undone. It may belong to another user or may already have changed."
        );
      }

      const updateAlert = (alert) => ({
        ...alert,
        acknowledged_at: null,
        acknowledged_by: null,
        acknowledged_by_email: null,
        ack_note: null,
      });

      setAlerts((current) =>
        current.map((alert) =>
          reverted.has(alert.id) ? updateAlert(alert) : alert
        )
      );
      setDetailAlert((current) =>
        current && reverted.has(current.id) ? updateAlert(current) : current
      );
      setUndoIds((current) => current.filter((id) => !reverted.has(id)));
    } catch (err) {
      console.error("Failed to unacknowledge alert", err);
      setUnacknowledgementErrors((current) => ({
        ...current,
        [alertId]: err.message || "Could not unacknowledge this alert. Please try again.",
      }));
    } finally {
      unacknowledgingRef.current.delete(alertId);
      setUnacknowledgingIds((current) =>
        current.filter((id) => id !== alertId)
      );
    }
  };

  const handleUndo = async () => {
    if (undoing) return;

    const idsToUndo = undoIds.filter(
      (id) => !unacknowledgingRef.current.has(id)
    );

    if (idsToUndo.length === 0) return;

    idsToUndo.forEach((id) => unacknowledgingRef.current.add(id));
    setUnacknowledgingIds((current) => [
      ...new Set([...current, ...idsToUndo]),
    ]);
    setUndoing(true);
    setUndoError("");

    try {
      const reverted = new Set(await unacknowledgeAlerts(idsToUndo));

      const updateAlert = (alert) => ({
        ...alert,
        acknowledged_at: null,
        acknowledged_by: null,
        acknowledged_by_email: null,
        ack_note: null,
      });

      setAlerts((current) =>
        current.map((alert) =>
          reverted.has(alert.id) ? updateAlert(alert) : alert
        )
      );
      setDetailAlert((current) =>
        current && reverted.has(current.id) ? updateAlert(current) : current
      );
      setUndoIds((current) => current.filter((id) => !reverted.has(id)));
      if (reverted.size > 0) setBulkAcknowledgementResult("");
    } catch (err) {
      console.error("Failed to undo acknowledgement", err);
      setUndoError(err.message || "Could not undo the acknowledgement.");
    } finally {
      idsToUndo.forEach((id) => unacknowledgingRef.current.delete(id));
      setUnacknowledgingIds((current) =>
        current.filter((id) => !idsToUndo.includes(id))
      );
      setUndoing(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    setExportMessage("");

    try {
      const { blob, truncated } = await exportAlertHistory(filters);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");

      link.href = url;
      link.download = "alert-history.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);

      if (truncated) {
        setExportMessage("Only the first 5,000 alerts were exported. Narrow the filters to get the rest.");
      }
    } catch (err) {
      console.error("Failed to export alerts", err);
      setExportMessage(err.message || "Could not export the alerts.");
    } finally {
      setExporting(false);
    }
  };

  const customRangeIncomplete =
    filters.range === "custom" && (!filters.from || !filters.to);

  const firstLoad = loading && alerts.length === 0 && !error;
  const newCount = pending.view === viewKey ? pending.count : 0;
  // The card numbers ignore status and severity, so they are only announced
  // when neither is set and they describe the same alerts as the total.
  const breakdown =
    filters.status || filters.severity
      ? ""
      : ` ${counts.active} active, ${counts.resolved} resolved.`;
  const announcement = lastUpdated ? `${total} matching alerts.${breakdown}` : "";
  return (
    <div className="text-white">
      <h1 className="text-3xl font-bold mb-1">Alert History</h1>

      <p className="text-gray-400 mb-6">
        Monitor system anomalies and triggered alerts
      </p>

      <div className="mb-3 flex flex-wrap items-center justify-end gap-3 text-sm text-gray-400">
        {lastUpdated && <span>Last updated {formatTime(lastUpdated)}</span>}
        <button
          type="button"
          onClick={refresh}
          disabled={refreshing || customRangeIncomplete}
          className="rounded-lg border border-[#2a2a2a] px-3 py-1 text-gray-200 disabled:opacity-50"
        >
          {refreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {/* Read out by screen readers when the numbers change. */}
      <p aria-live="polite" className="sr-only">{announcement}</p>

      <AlertSummary counts={counts} />

      <AlertFilters
        filters={filters}
        setFilter={setFilter}
        hosts={available.hosts}
        metrics={available.metrics}
        rules={available.rules}
        onClear={clearFilters}
        hasActiveFilters={hasActiveFilters}
      />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-1 flex-col gap-1 text-sm text-gray-400">
          Note for the next acknowledgement (optional)
          <input
            type="text"
            value={note}
            maxLength={500}
            onChange={(event) => setNote(event.target.value)}
            className="rounded-lg border border-[#2a2a2a] bg-[#151515] px-3 py-2 text-gray-200"
          />
        </label>
        <button
          type="button"
          onClick={handleExport}
          disabled={exporting || customRangeIncomplete}
          className="rounded-lg border border-[#2a2a2a] px-3 py-2 text-sm text-gray-200 disabled:opacity-50"
        >
          {exporting ? "Exporting..." : "Export CSV"}
        </button>
      </div>

      {exportMessage && <p role="status" className="mb-4 text-sm text-amber-400">{exportMessage}</p>}
      {detailError && <p role="alert" className="mb-4 text-sm text-red-400">{detailError}</p>}
      {undoIds.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-emerald-900 px-4 py-3 text-sm">
          <span aria-live="polite">
            {undoIds.length === 1 ? "1 alert acknowledged." : `${undoIds.length} alerts acknowledged.`}
          </span>
          <button
            type="button"
            onClick={handleUndo}
            disabled={undoing}
            className="text-emerald-400 underline disabled:opacity-50"
          >
            {undoing ? "Undoing..." : "Undo"}
          </button>
          <button type="button" onClick={() => setUndoIds([])} className="text-gray-400">
            Dismiss
          </button>
          {undoError && <span role="alert" className="text-red-400">{undoError}</span>}
        </div>
      )}

      {error && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-red-900 bg-red-950/30 px-4 py-3 text-sm text-red-300">
          <span>
            {error}
            {alerts.length > 0 && " Showing the last alerts that loaded."}
          </span>
          <button
            type="button"
            onClick={() => load({ force: true })}
            className="rounded-lg border border-red-800 px-3 py-1 hover:bg-red-950"
          >
            Retry
          </button>
        </div>
      )}

      <div aria-live="polite">
        {newCount > 0 && (
          <button
            type="button"
            onClick={() => load({ force: true })}
            className="mb-4 w-full rounded-lg border border-emerald-700 bg-emerald-950/30 px-4 py-2 text-sm text-emerald-300"
          >
            {newCount >= HISTORY_PAGE_SIZE ? `${HISTORY_PAGE_SIZE}+` : newCount}{" "}
            new {newCount === 1 ? "alert" : "alerts"}. Show
          </button>
        )}
      </div>

      {firstLoad ? (
        <AlertSkeleton />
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
        <>
          <div className="mb-4 rounded-lg border border-[#2a2a2a] bg-[#0f0f0f] p-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-gray-300">
                {selectedVisibleIds.length} selected · {eligibleVisibleAlerts.length} eligible on this page
              </span>
              <WriteOnly>
                <button type="button" onClick={handleSelectAllVisible}
                  disabled={eligibleVisibleAlerts.length === 0 || bulkAcknowledging}
                  className="text-sm text-emerald-400 hover:underline disabled:opacity-50">
                  Select all eligible visible
                </button>
              </WriteOnly>
              <WriteOnly>
                <button type="button" onClick={() => setSelectedAlertIds([])}
                  disabled={selectedVisibleIds.length === 0 || bulkAcknowledging}
                  className="text-sm text-gray-400 hover:text-white disabled:opacity-50">
                  Clear selection
                </button>
              </WriteOnly>
              <WriteOnly>
                <button type="button" onClick={handleBulkAcknowledge}
                  disabled={selectedVisibleIds.length === 0 || bulkAcknowledging}
                  className="rounded-lg border border-emerald-700 px-3 py-2 text-sm text-emerald-400 disabled:opacity-50">
                  {bulkAcknowledging ? "Acknowledging..." : `Acknowledge selected (${selectedVisibleIds.length})`}
                </button>
              </WriteOnly>
            </div>
            {bulkAcknowledgementResult && <p role="status" className="mt-3 text-sm text-emerald-400">{bulkAcknowledgementResult}</p>}
            {bulkAcknowledgementError && <p role="alert" className="mt-3 text-sm text-red-400">{bulkAcknowledgementError}</p>}
          </div>
          <h2 className="sr-only">Alerts</h2>
          <AlertList
            alerts={alerts}
            onAcknowledge={handleAcknowledge}
            acknowledgingIds={acknowledgingIds}
            acknowledgementErrors={acknowledgementErrors}
            onUnacknowledge={handleUnacknowledge}
            unacknowledgingIds={unacknowledgingIds}
            unacknowledgementErrors={unacknowledgementErrors}
            selectedAlertIds={selectedAlertIds}
            onSelectAlert={handleSelectAlert}
            onViewDetails={openDetails}
          />
        </>
      )}

      <AlertPagination
        page={page}
        hasNext={Boolean(nextCursor)}
        total={total}
        onPrevious={showPreviousPage}
        onNext={showNextPage}
        disabled={loading}
      />

      {detailAlert && (
        <AlertDetailDrawer
          alert={detailAlert}
          onClose={closeDetails}
          onAcknowledge={handleAcknowledge}
          isAcknowledging={acknowledgingIds.includes(detailAlert.id)}
          acknowledgementError={acknowledgementErrors[detailAlert.id]}
          onUnacknowledge={handleUnacknowledge}
          isUnacknowledging={unacknowledgingIds.includes(detailAlert.id)}
          unacknowledgementError={unacknowledgementErrors[detailAlert.id]}
        />
      )}
    </div>
  );
}
