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
    ack_note: row.ack_note ?? null,
    status: row.resolved_at === null ? 'active' : 'resolved'
});

// A cursor is the (timestamp, id) of the last alert on a page. The timestamp
// is the database's own text, which keeps the microseconds a JavaScript Date
// would drop.
const CURSOR_TIMESTAMP =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2}){0,2}$/;

const encodeCursor = (row, sort = 'newest') => {
    const cursor = {
        v: 2,
        sort,
        timestamp: row.cursor_timestamp,
        id: row.id
    };

    if (sort === 'severity') {
        cursor.rank = row.severity === 'critical' ? 0
            : row.severity === 'warning' ? 1 : 2;
    }

    if (sort === 'longest_open') {
        cursor.activeRank = row.resolved_at == null ? 0 : 1;
    }

    return Buffer.from(JSON.stringify(cursor)).toString('base64url');
};

// Supports the original cursor format for backward compatibility.
function decodeCursor(value) {
    try {
        const parsed = JSON.parse(
            Buffer.from(String(value), 'base64url').toString('utf8')
        );

        const legacy = Array.isArray(parsed);
        const timestamp = legacy ? parsed[0] : parsed.timestamp;
        const id = legacy ? parsed[1] : parsed.id;
        const sort = legacy ? 'newest' : parsed.sort;

        if (
            typeof timestamp !== 'string' ||
            !CURSOR_TIMESTAMP.test(timestamp) ||
            !Number.isInteger(id) ||
            id < 1 ||
            id > 2147483647 ||
            !['newest', 'oldest', 'severity', 'longest_open'].includes(sort)
        ) {
            return null;
        }

        if (!legacy && parsed.v !== 2) return null;

        if (sort === 'severity' &&
            ![0, 1, 2].includes(parsed.rank)) return null;

        if (sort === 'longest_open' &&
            ![0, 1].includes(parsed.activeRank)) return null;

        return {
            sort,
            timestamp,
            id,
            ...(sort === 'severity' ? { rank: parsed.rank } : {}),
            ...(sort === 'longest_open'
                ? { activeRank: parsed.activeRank }
                : {})
        };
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

// Makes user text safe inside LIKE: % and _ match themselves, not "anything".
const escapeLike = (text) => text.replace(/[\\%_]/g, '\\$&');

// Builds the conditions for one history request. Only the filters in use are
// added, and each is written so an index can serve it.
function historyConditions(userId, {
    hostId, metric, status, severity, kind, rule, acknowledgement, search = null
}) {
    const params = [userId];
    const param = (value) => `$${params.push(value)}`;
    const hosts = ['h.user_id = $1'];
    const alerts = ["a.metric_name IS DISTINCT FROM 'host_recovered'"];

    if (hostId !== null) hosts.push(`h.id = ${param(hostId)}`);
    if (metric !== null) alerts.push(`a.metric_name = ${param(metric)}`);

    if (status === 'active') alerts.push('a.resolved_at IS NULL');
    if (status === 'resolved') alerts.push('a.resolved_at IS NOT NULL');
    if (severity !== null) alerts.push(`a.severity = ${param(severity)}`);

    if (kind === 'threshold') {
        alerts.push(`
            a.kind = 'threshold'
            AND a.metric_name <> 'host_offline'
            AND left(a.metric_name, 4) <> 'apm_'
            AND left(a.metric_name, 8) <> 'process_'
        `);
    } else if (kind === 'no_data') {
        alerts.push("a.kind = 'no_data'");
    } else if (kind === 'apm') {
        alerts.push("left(a.metric_name, 4) = 'apm_'");
    } else if (kind === 'process') {
        alerts.push("left(a.metric_name, 8) = 'process_'");
    } else if (kind === 'host_offline') {
        alerts.push("a.metric_name = 'host_offline'");
    }

    if (rule !== null) {
        const [ruleType, ruleId] = rule.split(':');

        if (ruleType === 'process') {
            alerts.push(
                `a.rule_id::text = ${param(ruleId)}
                 AND left(a.metric_name, 8) = 'process_'
                 AND EXISTS (
                     SELECT 1
                     FROM watched_process_rules wpr
                     WHERE wpr.id::text = ${param(ruleId)}
                       AND wpr.user_id = $1
                 )`
            );
        } else {
            alerts.push(
                `a.rule_id::text = ${param(ruleId)}
                 AND left(a.metric_name, 8) <> 'process_'
                 AND EXISTS (
                     SELECT 1
                     FROM alert_rules ar
                     WHERE ar.id::text = ${param(ruleId)}
                       AND ar.user_id = $1
                 )`
            );
        }
    }

    if (acknowledgement === 'acknowledged') {
        alerts.push('a.acknowledged_at IS NOT NULL');
    } else if (acknowledgement === 'unacknowledged') {
        alerts.push('a.acknowledged_at IS NULL');
    }

    if (search !== null) {
        const text = param(`%${escapeLike(search)}%`);
        // Metric names use underscores; allow "cpu usage" to find "cpu_usage".
        const metricText = param(`%${escapeLike(search.replace(/\s+/g, '_'))}%`);

        alerts.push(`(
            h.name ILIKE ${text} ESCAPE '\\'
            OR a.metric_name ILIKE ${metricText} ESCAPE '\\'
            OR a.service_name ILIKE ${text} ESCAPE '\\'
            OR a.route ILIKE ${text} ESCAPE '\\'
            OR a.process_name ILIKE ${text} ESCAPE '\\'
            OR a.ack_note ILIKE ${text} ESCAPE '\\'
        )`);
    }

    return { params, param, hosts, alerts };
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

// Adds the time range.
function addRangeConditions(alerts, param, { range, from, to }) {
    if (range === '1h') alerts.push("a.timestamp >= NOW() - INTERVAL '1 hour'");
    if (range === '24h') alerts.push("a.timestamp >= NOW() - INTERVAL '24 hours'");
    if (range === '7d') alerts.push("a.timestamp >= NOW() - INTERVAL '7 days'");

    if (range === 'custom') {
        alerts.push(`a.timestamp >= ${param(from)}::timestamptz`);
        alerts.push(`a.timestamp < ${param(to)}::timestamptz`);
    }
}

const ORDER_BY = Object.freeze({
    newest: 'a.timestamp DESC, a.id DESC',
    oldest: 'a.timestamp ASC, a.id ASC',
    severity: `CASE a.severity
        WHEN 'critical' THEN 0
        WHEN 'warning' THEN 1
        ELSE 2
    END ASC, a.timestamp DESC, a.id DESC`,
    longest_open: `CASE WHEN a.resolved_at IS NULL THEN 0 ELSE 1 END ASC,
        a.timestamp ASC, a.id ASC`
});

const EXPORT_ROW_CAP = 5000;

// Every alert matching the filters, in the page's sort order, up to the cap.
async function fetchAlertHistoryExport(userId, filters = {}) {
    const {
        hostId = null, metric = null, status = null, severity = null,
        kind = null, rule = null, acknowledgement = null, search = null, range = 'all', from = null, to = null, sort = 'newest'
    } = filters;

    const { params, param, hosts, alerts } = historyConditions(userId, {
        hostId, metric, status, severity, kind, rule, acknowledgement, search
    });

    addRangeConditions(alerts, param, { range, from, to });

    // One extra row tells whether anything was left out.
    const result = await pool.query(`
        SELECT a.*, h.name AS host_name, u.email AS acknowledged_by_email
        FROM alerts a
        JOIN hosts h ON h.id = a.host_id
        LEFT JOIN users u ON u.id = a.acknowledged_by
        WHERE ${[...hosts, ...alerts].join(' AND ')}
        ORDER BY ${ORDER_BY[sort]}
        LIMIT ${param(EXPORT_ROW_CAP + 1)}
    `, params);

    return {
        alerts: result.rows.slice(0, EXPORT_ROW_CAP).map(toHistoryAlert),
        truncated: result.rows.length > EXPORT_ROW_CAP
    };
}

// One page of history, newest first. `cursor` is the decoded next_cursor of
// the page before, so alerts raised meanwhile cannot shift this page.
async function fetchAlertHistory(userId, filters = {}) {
    const {
        hostId = null,
        metric = null,
        status = null,
        severity = null,
        kind = null,
        rule = null,
        acknowledgement = null,
        search = null,
        range = 'all',
        from = null,
        to = null,
        sort = 'newest',
        limit = 20,
        cursor = null
    } = filters;

    const { params, param, hosts, alerts } = historyConditions(userId, { hostId, metric, status, severity, kind, rule, acknowledgement, search });

    addRangeConditions(alerts, param, { range, from, to });

    const filteredWhere = [...hosts, ...alerts].join(' AND ');
    const filteredParams = [...params];

    // The summary cards break the results down by status and severity, so
    // they follow every filter except those two.
    const summary = historyConditions(userId, {
        hostId, metric, status: null, severity: null,
        kind, rule, acknowledgement, search
    });

    addRangeConditions(summary.alerts, summary.param, { range, from, to });

    if (cursor) {
        if (cursor.sort !== sort) {
            const error = new Error('Cursor does not match the selected sort');
            error.code = 'INVALID_CURSOR';
            throw error;
        }

        const timestampParam = param(cursor.timestamp);
        const idParam = param(cursor.id);

        if (sort === 'newest') {
            alerts.push(
                `(a.timestamp, a.id) < (${timestampParam}::timestamptz, ${idParam}::int)`
            );
        } else if (sort === 'oldest') {
            alerts.push(
                `(a.timestamp, a.id) > (${timestampParam}::timestamptz, ${idParam}::int)`
            );
        } else if (sort === 'severity') {
            const rankParam = param(cursor.rank);
            alerts.push(`(
                CASE a.severity
                    WHEN 'critical' THEN 0
                    WHEN 'warning' THEN 1
                    ELSE 2
                END > ${rankParam}::int
                OR (
                    CASE a.severity
                        WHEN 'critical' THEN 0
                        WHEN 'warning' THEN 1
                        ELSE 2
                    END = ${rankParam}::int
                    AND (a.timestamp, a.id) <
                        (${timestampParam}::timestamptz, ${idParam}::int)
                )
            )`);
        } else {
            const rankParam = param(cursor.activeRank);
            alerts.push(`(
                CASE WHEN a.resolved_at IS NULL THEN 0 ELSE 1 END > ${rankParam}::int
                OR (
                    CASE WHEN a.resolved_at IS NULL THEN 0 ELSE 1 END = ${rankParam}::int
                    AND (a.timestamp, a.id) >
                        (${timestampParam}::timestamptz, ${idParam}::int)
                )
            )`);
        }
    }

    const orderBy = ORDER_BY[sort];

    const pageLimit = param(limit + 1);
    const version = await fetchAlertHistoryVersion(userId);

    const [pageResult, totalResult, countsResult] = await Promise.all([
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
                ORDER BY ${orderBy}
                LIMIT ${pageLimit}
            ) a
            LEFT JOIN users u ON u.id = a.acknowledged_by
            WHERE ${hosts.join(' AND ')}
            ORDER BY ${orderBy}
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
            WHERE ${[...summary.hosts, ...summary.alerts].join(' AND ')}
        `, summary.params)
    ]);

    const rows = pageResult.rows.slice(0, limit);

    return {
        alerts: rows.map(toHistoryAlert),
        total: totalResult.rows[0].total,
        limit,
        next_cursor: pageResult.rows.length > limit
            ? encodeCursor(rows[rows.length - 1], sort)
            : null,
        version,
        counts: countsResult.rows[0]
    };
}
// The hosts and metrics that have alerts, for the filter menus. They change
// rarely, so the page asks once instead of with every refresh of the list.
// Filter-menu options are scoped to the signed-in user.
async function fetchAlertFilterOptions(userId) {
    const [hostsResult, metricsResult, alertRulesResult, processRulesResult] =
        await Promise.all([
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
            `, [userId]),

            pool.query(`
                SELECT
                    'alert:' || ar.id::text AS value,
                    concat_ws(
                        ' · ',
                        COALESCE(h.name, 'All hosts'),
                        NULLIF(ar.service_name, ''),
                        NULLIF(ar.route, ''),
                        ar.metric_name,
                        ar.operator || ' ' || ar.threshold::text
                    ) AS label
                FROM alert_rules ar
                LEFT JOIN hosts h ON h.id = ar.host_id AND h.user_id = $1
                WHERE ar.user_id = $1
                ORDER BY label ASC, ar.id ASC
            `, [userId]),

            pool.query(`
                SELECT
                    'process:' || wpr.id::text AS value,
                    concat_ws(
                        ' · ',
                        wpr.process_name,
                        wpr.metric_name,
                        wpr.operator || ' ' || wpr.threshold::text,
                        h.name
                    ) AS label
                FROM watched_process_rules wpr
                LEFT JOIN hosts h ON h.id = wpr.host_id AND h.user_id = $1
                WHERE wpr.user_id = $1
                ORDER BY label ASC, wpr.id ASC
            `, [userId])
        ]);

    return {
        hosts: hostsResult.rows,
        metrics: metricsResult.rows.map(row => row.metric_name),
        rules: [...alertRulesResult.rows, ...processRulesResult.rows]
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
               e.note, e.created_at, u.email AS user_email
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
        note: row.note,
        created_at: row.created_at
    }));
}

async function acknowledgeAlert(alertId, userId, note = null) {
    // Only an open alert can be acknowledged, the same rule the bulk
    // endpoint applies. An alert that is already acknowledged keeps its
    // original acknowledgement and note.
    const result = await pool.query(`
        UPDATE alerts a
        SET acknowledged_at = COALESCE(a.acknowledged_at, NOW()),
            acknowledged_by = COALESCE(a.acknowledged_by, $2),
            -- An existing acknowledgement keeps its own note.
            ack_note = CASE WHEN a.acknowledged_at IS NULL THEN $3 ELSE a.ack_note END
        FROM hosts h
        WHERE a.id = $1
          AND a.host_id = h.id
          AND h.user_id = $2
          AND a.resolved_at IS NULL
        RETURNING
            a.id,
            a.acknowledged_at,
            a.acknowledged_by,
            a.ack_note,
            (SELECT u.email FROM users u WHERE u.id = a.acknowledged_by)
                AS acknowledged_by_email
    `, [alertId, userId, note]);

    if (result.rows[0]) return result.rows[0];

    // Nothing was updated: either the alert is not the user's (null, which
    // the controller reports as 404) or it is already resolved.
    const existing = await pool.query(`
        SELECT a.resolved_at
        FROM alerts a
        JOIN hosts h ON h.id = a.host_id
        WHERE a.id = $1 AND h.user_id = $2
    `, [alertId, userId]);

    if (existing.rows[0]?.resolved_at) {
        const error = new Error('Alert is already resolved');
        error.code = 'ALERT_RESOLVED';
        throw error;
    }

    return null;
}

async function acknowledgeAlerts(alertIds, userId, note = null) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const result = await client.query(`
            UPDATE alerts a
            SET acknowledged_at = NOW(),
                acknowledged_by = $2,
                ack_note = $3
            FROM hosts h
            WHERE a.id = ANY($1::integer[])
              AND a.host_id = h.id
              AND h.user_id = $2
              AND a.resolved_at IS NULL
              AND a.acknowledged_at IS NULL
            RETURNING
                a.id,
                a.acknowledged_at,
                a.acknowledged_by,
                a.ack_note,
                (SELECT u.email FROM users u WHERE u.id = a.acknowledged_by)
                    AS acknowledged_by_email
        `, [alertIds, userId, note]);

        await client.query('COMMIT');
        return result.rows;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}
// Undo. Only the person who acknowledged can take it back; reminders for an
// open alert start again.
async function unacknowledgeAlerts(alertIds, userId) {
    const result = await pool.query(`
        UPDATE alerts a
        SET acknowledged_at = NULL,
            acknowledged_by = NULL
        FROM hosts h
        WHERE a.id = ANY($1::integer[])
          AND a.host_id = h.id
          AND h.user_id = $2
          AND a.acknowledged_by = $2
          AND a.acknowledged_at IS NOT NULL
        RETURNING a.id
    `, [alertIds, userId]);

    return result.rows.map(row => row.id);
}

module.exports = {
    EXPORT_ROW_CAP,
    toHistoryAlert,
    fetchAlertHistoryExport,
    unacknowledgeAlerts,
    decodeCursor,
    fetchAlerts,
    fetchAlertHistory,
    fetchAlertHistoryVersion,
    fetchAlertFilterOptions,
    fetchAlertEvents,
    acknowledgeAlert,
    acknowledgeAlerts
};
