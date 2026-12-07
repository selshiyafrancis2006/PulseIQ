// Reading and acknowledging alerts. Rules are evaluated in alert.service.js.
const pool = require('../config/db');

// Severity is stored lowercase; the API keeps returning these labels.
const SEVERITY_LABELS = Object.freeze({
    critical: 'Critical',
    warning: 'Warning',
    info: 'Info'
});

function toAlert(row) {
    return {
        id: row.id,
        metric_name: row.metric_name,
        host_id: row.host_id,
        host_name: row.host_name,
        current_value: row.metric_value,
        threshold_value: row.average_value,
        severity: SEVERITY_LABELS[row.severity],
        kind: row.kind,
        timestamp: row.timestamp,
        acknowledged_at: row.acknowledged_at,
        acknowledged_by: row.acknowledged_by,
        rule_id: row.rule_id ?? null,
        service_name: row.service_name ?? null,
        route: row.route ?? null,
        resolved_at: row.resolved_at ?? null,
        process_name: row.process_name ?? null,
        process_pid: row.process_pid ?? null,
        process_started_at: row.process_started_at ?? null
    };
}

const toHistoryAlert = (row) => ({
    ...toAlert(row),
    acknowledged_by_email: row.acknowledged_by_email ?? null,
    escalated_at: row.escalated_at ?? null,
    status: row.resolved_at === null ? 'active' : 'resolved'
});

// A cursor is the (timestamp, id) of the last alert on a page. The timestamp
// is the database's own text, which keeps the microseconds a JavaScript Date
// would drop.
const CURSOR_TIMESTAMP =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2}){0,2}$/;

const encodeCursor = (row) =>
    Buffer.from(JSON.stringify([row.cursor_timestamp, row.id]))
        .toString('base64url');

// Returns null for anything that is not a cursor this service issued.
function decodeCursor(value) {
    try {
        const [timestamp, id] = JSON.parse(
            Buffer.from(String(value), 'base64url').toString('utf8')
        );

        if (!CURSOR_TIMESTAMP.test(timestamp) ||
            !Number.isInteger(id) || id < 1 || id > 2147483647) {
            return null;
        }

        return { timestamp, id };
    } catch {
        return null;
    }
}

// The newest alerts of a user's hosts. Used by the dashboard and host pages.
async function fetchAlerts(hostId, userId, limit = 20, offset = 0) {
    const result = await pool.query(`
        SELECT a.*, h.name AS host_name
        FROM alerts a
        JOIN hosts h ON h.id = a.host_id
        WHERE h.user_id = $1
          AND ($2::int IS NULL OR h.id = $2)
        ORDER BY a.timestamp DESC, a.id DESC
        LIMIT $3 OFFSET $4
    `, [userId, hostId, limit, offset]);

    return result.rows.map(toAlert);
}

// Builds the conditions for one history request. Only the filters in use are
// added, and each is written so an index can serve it.
function historyConditions(userId, { hostId, metric, status, severity }) {
    const params = [userId];
    const param = (value) => `$${params.push(value)}`;
    const hosts = ['h.user_id = $1'];
    // A recovery closes the host_offline row (resolved_at), so the separate
    // host_recovered event is not listed or counted as an alert of its own.
    const alerts = ["a.metric_name IS DISTINCT FROM 'host_recovered'"];

    if (hostId !== null) hosts.push(`h.id = ${param(hostId)}`);
    if (metric !== null) alerts.push(`a.metric_name = ${param(metric)}`);

    // The summary counts follow the host and metric filters only.
    const base = {
        where: [...hosts, ...alerts].join(' AND '),
        params: [...params]
    };

    if (status === 'active') alerts.push('a.resolved_at IS NULL');
    if (status === 'resolved') alerts.push('a.resolved_at IS NOT NULL');
    if (severity !== null) alerts.push(`a.severity = ${param(severity)}`);

    return { params, param, hosts, alerts, base };
}

// A short token that changes when any of the user's alerts is triggered,
// escalated, acknowledged or resolved. It reads one index entry per host, so
// the page can poll it instead of reloading the list.
async function fetchAlertHistoryVersion(userId) {
    const result = await pool.query(`
        SELECT md5(COALESCE(
            string_agg(h.id || ':' || COALESCE(e.id, 0), ',' ORDER BY h.id),
            ''
        )) AS version
        FROM hosts h
        LEFT JOIN LATERAL (
            SELECT id
            FROM alert_events
            WHERE host_id = h.id
            ORDER BY id DESC
            LIMIT 1
        ) e ON TRUE
        WHERE h.user_id = $1
    `, [userId]);

    return result.rows[0].version;
}

// One page of history, newest first. `cursor` is the decoded next_cursor of
// the page before, so alerts raised meanwhile cannot shift this page.
async function fetchAlertHistory(userId, filters = {}) {
    const {
        hostId = null,
        metric = null,
        status = null,
        severity = null,
        limit = 20,
        cursor = null
    } = filters;

    const { params, param, hosts, alerts, base } = historyConditions(
        userId,
        { hostId, metric, status, severity }
    );
    const filteredWhere = [...hosts, ...alerts].join(' AND ');
    const filteredParams = [...params];

    if (cursor) {
        alerts.push(
            `(a.timestamp, a.id) < (${param(cursor.timestamp)}::timestamptz, ${param(cursor.id)}::int)`
        );
    }

    // One extra row tells whether there is a next page.
    const pageLimit = param(limit + 1);

    // Read before the list: a change that lands in between is then seen by the
    // next version check instead of being missed.
    const version = await fetchAlertHistoryVersion(userId);

    const [pageResult, totalResult, countsResult] = await Promise.all([
        // LATERAL takes at most one page from each host's index, so the cost
        // does not grow with the length of the history.
        pool.query(`
            SELECT a.*,
                   a.timestamp::text AS cursor_timestamp,
                   h.name AS host_name,
                   u.email AS acknowledged_by_email,
                   (SELECT e.created_at
                    FROM alert_events e
                    WHERE e.alert_id = a.id AND e.event_type = 'escalate'
                    ORDER BY e.id
                    LIMIT 1) AS escalated_at
            FROM hosts h
            CROSS JOIN LATERAL (
                SELECT *
                FROM alerts a
                WHERE a.host_id = h.id AND ${alerts.join(' AND ')}
                ORDER BY a.timestamp DESC, a.id DESC
                LIMIT ${pageLimit}
            ) a
            LEFT JOIN users u ON u.id = a.acknowledged_by
            WHERE ${hosts.join(' AND ')}
            ORDER BY a.timestamp DESC, a.id DESC
            LIMIT ${pageLimit}
        `, params),

        pool.query(`
            SELECT COUNT(*)::int AS total
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE ${filteredWhere}
        `, filteredParams),

        pool.query(`
            SELECT
                COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE a.resolved_at IS NULL)::int AS active,
                COUNT(*) FILTER (WHERE a.resolved_at IS NOT NULL)::int AS resolved,
                COUNT(*) FILTER (WHERE a.severity = 'warning')::int AS warning,
                COUNT(*) FILTER (WHERE a.severity = 'critical')::int AS critical,
                COUNT(*) FILTER (WHERE a.severity = 'info')::int AS info
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE ${base.where}
        `, base.params)
    ]);

    const rows = pageResult.rows.slice(0, limit);

    return {
        alerts: rows.map(toHistoryAlert),
        total: totalResult.rows[0].total,
        limit,
        next_cursor: pageResult.rows.length > limit
            ? encodeCursor(rows[rows.length - 1])
            : null,
        version,
        counts: countsResult.rows[0]
    };
}

// The hosts and metrics that have alerts, for the filter menus. They change
// rarely, so the page asks once instead of with every refresh of the list.
async function fetchAlertFilterOptions(userId) {
    const [hostsResult, metricsResult] = await Promise.all([
        pool.query(`
            SELECT DISTINCT h.id, h.name
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE h.user_id = $1
              AND a.metric_name IS DISTINCT FROM 'host_recovered'
            ORDER BY h.name ASC, h.id ASC
        `, [userId]),

        pool.query(`
            SELECT DISTINCT a.metric_name
            FROM alerts a
            JOIN hosts h ON h.id = a.host_id
            WHERE h.user_id = $1
              AND a.metric_name IS NOT NULL
              AND a.metric_name <> 'host_recovered'
            ORDER BY a.metric_name ASC
        `, [userId])
    ]);

    return {
        hosts: hostsResult.rows,
        metrics: metricsResult.rows.map(row => row.metric_name)
    };
}

// The timeline of one alert, oldest first. Null when the alert is not the
// user's.
async function fetchAlertEvents(alertId, userId) {
    const owned = await pool.query(`
        SELECT a.id
        FROM alerts a
        JOIN hosts h ON h.id = a.host_id
        WHERE a.id = $1 AND h.user_id = $2
    `, [alertId, userId]);

    if (owned.rows.length === 0) return null;

    const result = await pool.query(`
        SELECT e.event_type, e.severity, e.metric_value, e.threshold_value,
               e.created_at, u.email AS user_email
        FROM alert_events e
        LEFT JOIN users u ON u.id = e.user_id
        WHERE e.alert_id = $1
        ORDER BY e.id
    `, [alertId]);

    return result.rows.map(row => ({
        type: row.event_type,
        severity: SEVERITY_LABELS[row.severity] ?? null,
        value: row.metric_value,
        threshold: row.threshold_value,
        user_email: row.user_email,
        created_at: row.created_at
    }));
}

async function acknowledgeAlert(alertId, userId) {
    const result = await pool.query(`
        UPDATE alerts a
        SET acknowledged_at = COALESCE(a.acknowledged_at, NOW()),
            acknowledged_by = COALESCE(a.acknowledged_by, $2)
        FROM hosts h
        WHERE a.id = $1
          AND a.host_id = h.id
          AND h.user_id = $2
        RETURNING
            a.id,
            a.acknowledged_at,
            a.acknowledged_by,
            (SELECT u.email FROM users u WHERE u.id = a.acknowledged_by)
                AS acknowledged_by_email
    `, [alertId, userId]);

    return result.rows[0] || null;
}

module.exports = {
    decodeCursor,
    fetchAlerts,
    fetchAlertHistory,
    fetchAlertHistoryVersion,
    fetchAlertFilterOptions,
    fetchAlertEvents,
    acknowledgeAlert
};
