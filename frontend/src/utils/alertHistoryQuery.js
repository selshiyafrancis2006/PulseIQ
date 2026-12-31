import HISTORY_FILTERS from '../config/historyFilters';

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


export {
  NO_FILTERS,
  FILTER_KEYS,
  parseAlertHistoryFilters,
  POLL_MS,
  HISTORY_PAGE_SIZE,
  FULL_REFRESH_MS,
  EMPTY_COUNTS,
  newestTimestamp,
  hasUnknownOption,
};
