// Everything the detail drawer shows about one alert.
const pool = require('../config/db');
const { isBuiltInMetric, getMetric } = require('../config/metricRegistry');
const { toHistoryAlert } = require('./alertHistory.service');

// The chart covers this long before and after the alert opened.
const CHART_MINUTES = 30;

const AROUND = (column) => `
    ${column} >= a.timestamp - make_interval(mins => $2)
    AND ${column} <= a.timestamp + make_interval(mins => $2)`;

const toPoints = (rows) => rows
    .filter(row => row.v !== null)
    .map(row => ({ t: row.t, v: Math.round(Number(row.v) * 100) / 100 }));

// Host metrics: the value in each 30 seconds that came closest to breaching.
// Older alerts fall back to the five-minute rollups once raw samples are gone.
async function hostSeries(alert, lower) {
    const pick = lower ? 'MIN' : 'MAX';

    const raw = await pool.query(`
        SELECT date_bin('30 seconds', o.collected_at, a.timestamp) AS t,
               ${pick}(o.value) AS v
        FROM alerts a
        JOIN metric_observations o
          ON o.host_id = a.host_id AND o.metric_name = a.metric_name
        WHERE a.id = $1 AND o.tags = '{}'::jsonb AND ${AROUND('o.collected_at')}
        GROUP BY 1 ORDER BY 1
    `, [alert.id, CHART_MINUTES]);

    if (raw.rows.length > 0) return toPoints(raw.rows);

    const rolled = await pool.query(`
        SELECT r.bucket_start AS t,
               ${pick}(r.${lower ? 'value_min' : 'value_max'}) AS v
        FROM alerts a
        JOIN metric_rollups_5m_generic r
          ON r.host_id = a.host_id AND r.metric_name = a.metric_name
        WHERE a.id = $1 AND r.tags = '{}'::jsonb AND ${AROUND('r.bucket_start')}
        GROUP BY 1 ORDER BY 1
    `, [alert.id, CHART_MINUTES]);

    return toPoints(rolled.rows);
}

async function processSeries(alert) {
    const column = alert.metric_name === 'process_cpu' ? 'cpu' : 'memory_mb';

    const result = await pool.query(`
        SELECT s.collected_at AS t, s.${column} AS v
        FROM alerts a
        JOIN host_process_samples s
          ON s.host_id = a.host_id
         AND s.pid = a.process_pid
         AND s.name = a.process_name
         AND (a.process_started_at IS NULL OR s.started_at = a.process_started_at)
        WHERE a.id = $1 AND ${AROUND('s.collected_at')}
        ORDER BY s.collected_at
        LIMIT 1000
    `, [alert.id, CHART_MINUTES]);

    return toPoints(result.rows);
}

// APM metrics, per minute, from the same traces the rule reads.
async function apmSeries(alert) {
    const value = {
        apm_p95_ms: 'percentile_cont(0.95) WITHIN GROUP (ORDER BY t.duration_ms)',
        apm_error_rate: '100.0 * COUNT(*) FILTER (WHERE t.status_code >= 500) / COUNT(*)',
        apm_throughput_drop: 'COUNT(*)'
    }[alert.metric_name];

    if (!value) return [];

    const result = await pool.query(`
        SELECT date_bin('1 minute', t.timestamp, a.timestamp) AS t,
               ${value} AS v
        FROM alerts a
        JOIN traces t
          ON t.host_id = a.host_id
         AND (a.route IS NULL OR t.route = a.route)
         AND (a.service_name IS NULL OR t.service_name = a.service_name)
        WHERE a.id = $1 AND ${AROUND('t.timestamp')}
        GROUP BY 1 ORDER BY 1
    `, [alert.id, CHART_MINUTES]);

    return toPoints(result.rows);
}

async function buildChart(alert, rule) {
    const name = alert.metric_name || '';
    const chart = (label, unit, points, threshold = alert.average_value) =>
        ({ label, unit, points, threshold, triggered_at: alert.timestamp });

    if (name.startsWith('process_')) {
        return chart(
            name === 'process_cpu' ? 'Process CPU' : 'Process memory',
            name === 'process_cpu' ? '%' : 'MB',
            await processSeries(alert)
        );
    }

    if (name.startsWith('apm_')) {
        const points = await apmSeries(alert);

        // The throughput threshold is a drop in percent, not a request count.
        if (name === 'apm_throughput_drop') {
            return chart('Requests per minute', '', points, null);
        }

        return name === 'apm_p95_ms'
            ? chart('p95 latency per minute', 'ms', points)
            : chart('Error rate per minute', '%', points);
    }

    if (!isBuiltInMetric(name)) return null;

    const lower = String(rule?.operator || '').startsWith('<');
    const metric = getMetric(name);

    return chart(
        metric.label,
        metric.unit,
        await hostSeries(alert, lower),
        // A "no data" threshold is a number of minutes.
        alert.kind === 'no_data' ? null : alert.average_value
    );
}

// The rule as it was when the alert opened. Alerts from before snapshots were
// kept show the current rule, and say so.
async function findRule(alert, userId) {
    if (alert.rule_snapshot) {
        return { rule: alert.rule_snapshot, source: 'snapshot' };
    }

    if (alert.rule_id === null) return { rule: null, source: null };

    const table = String(alert.metric_name).startsWith('process_')
        ? 'watched_process_rules'
        : 'alert_rules';
    const result = await pool.query(
        `SELECT to_jsonb(r) - 'user_id' AS rule
         FROM ${table} r WHERE r.id = $1 AND r.user_id = $2`,
        [alert.rule_id, userId]
    );

    return result.rows[0]
        ? { rule: result.rows[0].rule, source: 'current' }
        : { rule: null, source: null };
}

// Null when the alert is not the user's.
async function fetchAlertDetails(alertId, userId) {
    const owned = await pool.query(`
        SELECT a.*,
               h.name AS host_name,
               u.email AS acknowledged_by_email,
               (SELECT e.created_at
                FROM alert_events e
                WHERE e.alert_id = a.id AND e.event_type = 'escalate'
                ORDER BY e.id
                LIMIT 1) AS escalated_at
        FROM alerts a
        JOIN hosts h ON h.id = a.host_id
        LEFT JOIN users u ON u.id = a.acknowledged_by
        WHERE a.id = $1 AND h.user_id = $2
    `, [alertId, userId]);

    const alert = owned.rows[0];

    if (!alert) return null;

    const { rule, source } = await findRule(alert, userId);

    const [chart, deliveries] = await Promise.all([
        buildChart(alert, rule),
        pool.query(`
            SELECT id, event->>'type' AS type, status, attempts, last_error,
                   created_at, finished_at
            FROM alert_notification_outbox
            WHERE alert_id = $1 AND user_id = $2
            ORDER BY id
        `, [alertId, userId])
    ]);

    const name = alert.metric_name || '';

    return {
        alert: toHistoryAlert(alert),
        rule,
        rule_source: source,
        chart,
        // Host offline and process notifications are sent without the outbox.
        delivery_tracked: name !== 'host_offline' && !name.startsWith('process_'),
        deliveries: deliveries.rows
    };
}

module.exports = { fetchAlertDetails };
