const db = require('../config/db');
const { notifyUser } = require('./notification.service');

const APM_METRICS = Object.freeze([
    'apm_p95_ms',
    'apm_error_rate',
    'apm_throughput_drop'
]);

const OPERATORS = Object.freeze(['>', '<', '>=', '<=']);

// A throughput drop is compared against the average of this many windows
// immediately before the current one.
const BASELINE_WINDOWS = 6;

// Route anomaly detection.
const ANOMALY_Z_THRESHOLD = Number(process.env.APM_ANOMALY_Z_THRESHOLD) || 3;
const ANOMALY_MIN_RATIO = Number(process.env.APM_ANOMALY_MIN_RATIO) || 1.5;
// z-score at or above which a route anomaly is stored as 'critical'.
const ANOMALY_CRITICAL_Z = Number(process.env.APM_ANOMALY_CRITICAL_Z) || 5;
const ANOMALY_COOLDOWN_MINUTES =
    Number(process.env.APM_ANOMALY_COOLDOWN_MINUTES) || 30;
const ANOMALY_WINDOW_MINUTES = 5;
const ANOMALY_MIN_REQUESTS = 20;
const BASELINE_MIN_BUCKETS = 12;

const METRIC_LABELS = {
    apm_p95_ms: 'p95 latency',
    apm_error_rate: 'Error rate',
    apm_throughput_drop: 'Throughput drop'
};

const METRIC_UNITS = {
    apm_p95_ms: 'ms',
    apm_error_rate: '%',
    apm_throughput_drop: '%'
};

// traces.service_name only exists once the service model migration is in.
// Checked once and cached.
let serviceColumnPromise = null;

function hasServiceColumn() {
    if (!serviceColumnPromise) {
        serviceColumnPromise = db.query(
            `SELECT 1
             FROM information_schema.columns
             WHERE table_name = 'traces'
               AND column_name = 'service_name'
               AND table_schema = current_schema()`
        ).then((result) => result.rows.length > 0)
            .catch((error) => {
                serviceColumnPromise = null;
                throw error;
            });
    }

    return serviceColumnPromise;
}

function resetServiceColumnCache() {
    serviceColumnPromise = null;
}

function compare(value, operator, threshold) {
    switch (operator) {
        case '>': return value > threshold;
        case '<': return value < threshold;
        case '>=': return value >= threshold;
        case '<=': return value <= threshold;
        default: return false;
    }
}

function getApmSeverity(metricName, operator, threshold, value) {
    if (metricName === 'apm_throughput_drop') {
        return value >= 90 ? 'Critical' : 'Warning';
    }

    const upward = operator === '>' || operator === '>=';

    if (upward && threshold > 0 && value >= threshold * 2) {
        return 'Critical';
    }

    return 'Warning';
}

// Requests, 5xx count and p95 for one host over the window ending at `endAt`.
async function fetchWindowStats(
    hostId,
    { service, route, minutes, endAt, offsetMinutes = 0 },
    client = db
) {
    const params = [hostId, endAt, minutes, offsetMinutes];
    let filters = '';

    if (route) {
        params.push(route);
        filters += ` AND route = $${params.length}`;
    }

    if (service) {
        params.push(service);
        filters += ` AND service_name = $${params.length}`;
    }

    const result = await client.query(
        `SELECT
            COUNT(*)::int AS requests,
            COUNT(*) FILTER (WHERE status_code >= 500)::int AS errors,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95
         FROM traces
         WHERE host_id = $1
           AND timestamp >  $2::timestamptz
                             - (($3::int + $4::int) * INTERVAL '1 minute')
           AND timestamp <= $2::timestamptz
                             - ($4::int * INTERVAL '1 minute')
           ${filters}`,
        params
    );

    const row = result.rows[0];

    return {
        requests: row.requests,
        errors: row.errors,
        p95: row.p95 === null ? null : Number(row.p95)
    };
}

// Returns { evaluable, value, requests } for one rule on one host.
// evaluable = false means there is not enough traffic to judge, so the
// caller must leave the alert state alone.
async function measureRule(rule, hostId, endAt, includeService, client = db) {
    const scope = {
        route: rule.route || null,
        service: includeService ? rule.service_name || null : null,
        minutes: rule.window_minutes,
        endAt
    };

    const current = await fetchWindowStats(hostId, scope, client);

    if (rule.metric_name === 'apm_throughput_drop') {
        const earlier = await fetchWindowStats(
            hostId,
            {
                ...scope,
                minutes: rule.window_minutes * BASELINE_WINDOWS,
                offsetMinutes: rule.window_minutes
            },
            client
        );

        const baselinePerWindow = earlier.requests / BASELINE_WINDOWS;

        if (baselinePerWindow < rule.min_requests) {
            return {
                evaluable: false,
                requests: current.requests
            };
        }

        const drop = Math.max(
            0,
            ((baselinePerWindow - current.requests) / baselinePerWindow) * 100
        );

        return {
            evaluable: true,
            value: Math.round(drop * 10) / 10,
            requests: current.requests,
            baselineRequests: Math.round(baselinePerWindow)
        };
    }

    if (current.requests < rule.min_requests) {
        return { evaluable: false, requests: current.requests };
    }

    if (rule.metric_name === 'apm_p95_ms') {
        return {
            evaluable: true,
            value: Math.round(current.p95 * 10) / 10,
            requests: current.requests
        };
    }

    return {
        evaluable: true,
        value: Math.round((current.errors / current.requests) * 1000) / 10,
        requests: current.requests
    };
}

async function isUserInMaintenance(userId, client = db) {
    // A window with no monitor_id covers everything the user owns.
    const result = await client.query(
        `SELECT 1
         FROM maintenance_windows
         WHERE user_id = $1
           AND monitor_id IS NULL
           AND starts_at <= NOW()
           AND ends_at > NOW()
         LIMIT 1`,
        [userId]
    );

    return result.rows.length > 0;
}

function buildApmEvent(type, rule, host, measurement, severity) {
    const label = METRIC_LABELS[rule.metric_name];
    const unit = METRIC_UNITS[rule.metric_name];
    const scopeText = [
        host.name,
        rule.service_name ? `service ${rule.service_name}` : null,
        rule.route ? `route ${rule.route}` : null
    ].filter(Boolean).join(' / ');

    const message = type === 'APM_ALERT'
        ? `${label} is ${measurement.value}${unit} ` +
          `(rule: ${rule.operator} ${rule.threshold}${unit} ` +
          `over ${rule.window_minutes}m) on ${scopeText}`
        : `${label} is back to normal (${measurement.value}${unit}) ` +
          `on ${scopeText}`;

    return {
        type,
        message,
        severity,
        occurredAt: new Date().toISOString(),
        apm: {
            metric: rule.metric_name,
            label,
            unit,
            value: measurement.value,
            threshold: rule.threshold,
            operator: rule.operator,
            windowMinutes: rule.window_minutes,
            requests: measurement.requests,
            hostId: host.id,
            hostName: host.name,
            service: rule.service_name || null,
            route: rule.route || null
        }
    };
}

function dispatch(userId, event) {
    return notifyUser(userId, event).catch((error) => {
        console.error('APM alert notification failed:', error.message);
        return [];
    });
}

// One rule on one host. Runs in its own transaction so a failure on one
// pair cannot block the rest.
async function evaluatePair(rule, host, endAt, includeService) {
    const client = await db.connect();
    let notification = null;
    let outcome = 'unchanged';

    try {
        await client.query('BEGIN');

        await client.query(
            `INSERT INTO alert_rule_states
                (host_id, rule_id, consecutive_breaches, is_breaching, updated_at)
             VALUES ($1, $2, 0, false, NOW())
             ON CONFLICT (host_id, rule_id) DO NOTHING`,
            [host.id, rule.id]
        );

        const stateResult = await client.query(
            `SELECT consecutive_breaches, is_breaching, open_alert_id
             FROM alert_rule_states
             WHERE host_id = $1 AND rule_id = $2
             FOR UPDATE`,
            [host.id, rule.id]
        );

        const state = stateResult.rows[0];
        const measurement = await measureRule(
            rule,
            host.id,
            endAt,
            includeService,
            client
        );

        if (!measurement.evaluable) {
            await client.query('COMMIT');
            return { outcome: 'insufficient_data' };
        }

        const breaching = compare(
            measurement.value,
            rule.operator,
            Number(rule.threshold)
        );
        const muted = await isUserInMaintenance(rule.user_id, client);

        if (breaching) {
            if (state.is_breaching) {
                await client.query(
                    `UPDATE alert_rule_states
                     SET last_value = $3, updated_at = NOW()
                     WHERE host_id = $1 AND rule_id = $2`,
                    [host.id, rule.id, measurement.value]
                );
            } else if (muted) {
                // Do not build up breaches while muted.
                outcome = 'muted';
            } else {
                const count = state.consecutive_breaches + 1;

                if (count >= Math.max(1, rule.duration || 1)) {
                    const severity = getApmSeverity(
                        rule.metric_name,
                        rule.operator,
                        Number(rule.threshold),
                        measurement.value
                    );

                    const alertResult = await client.query(
                        `INSERT INTO alerts
                            (metric_name, metric_value, average_value, severity,
                             host_id, rule_id, service_name, route, timestamp)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
                         RETURNING id`,
                        [
                            rule.metric_name,
                            measurement.value,
                            rule.threshold,
                            severity,
                            host.id,
                            rule.id,
                            rule.service_name || null,
                            rule.route || null
                        ]
                    );

                    await client.query(
                        `UPDATE alert_rule_states
                         SET consecutive_breaches = 0,
                             is_breaching = true,
                             open_alert_id = $3,
                             last_value = $4,
                             last_notified_at = NOW(),
                             updated_at = NOW()
                         WHERE host_id = $1 AND rule_id = $2`,
                        [host.id, rule.id, alertResult.rows[0].id, measurement.value]
                    );

                    notification = buildApmEvent(
                        'APM_ALERT',
                        rule,
                        host,
                        measurement,
                        severity
                    );
                    outcome = 'fired';
                } else {
                    await client.query(
                        `UPDATE alert_rule_states
                         SET consecutive_breaches = $3, updated_at = NOW()
                         WHERE host_id = $1 AND rule_id = $2`,
                        [host.id, rule.id, count]
                    );
                    outcome = 'pending';
                }
            }
        } else if (state.is_breaching) {
            if (state.open_alert_id) {
                await client.query(
                    `UPDATE alerts
                     SET resolved_at = COALESCE(resolved_at, NOW())
                     WHERE id = $1`,
                    [state.open_alert_id]
                );
            }

            await client.query(
                `UPDATE alert_rule_states
                 SET consecutive_breaches = 0,
                     is_breaching = false,
                     open_alert_id = NULL,
                     last_value = $3,
                     last_notified_at = NOW(),
                     updated_at = NOW()
                 WHERE host_id = $1 AND rule_id = $2`,
                [host.id, rule.id, measurement.value]
            );

            // A recovery that happens during maintenance is recorded but
            // not announced.
            if (!muted) {
                notification = buildApmEvent(
                    'APM_RECOVERED',
                    rule,
                    host,
                    measurement,
                    'Info'
                );
            }

            outcome = muted ? 'recovered_muted' : 'recovered';
        } else if (state.consecutive_breaches !== 0) {
            await client.query(
                `UPDATE alert_rule_states
                 SET consecutive_breaches = 0, updated_at = NOW()
                 WHERE host_id = $1 AND rule_id = $2`,
                [host.id, rule.id]
            );
        }

        await client.query('COMMIT');
    } catch (error) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            console.error('APM alert rollback failed:', rollbackError.message);
        }

        throw error;
    } finally {
        client.release();
    }

    // State is saved first. At worst a crash drops one message; it never
    // sends the same alert twice.
    if (notification) {
        await dispatch(rule.user_id, notification);
    }

    return { outcome };
}

// Evaluates every active APM rule. `now` can be injected for tests.
async function evaluateApmRules(now = new Date()) {
    const includeService = await hasServiceColumn();
    const summary = {
        evaluated: 0,
        fired: 0,
        recovered: 0,
        muted: 0,
        insufficientData: 0,
        errors: 0
    };

    const pairs = await db.query(
        `SELECT
            ar.id, ar.user_id, ar.metric_name, ar.operator, ar.threshold,
            ar.duration, ar.service_name, ar.route, ar.window_minutes,
            ar.min_requests,
            h.id AS host_id, h.name AS host_name
         FROM alert_rules ar
         JOIN hosts h
           ON h.user_id = ar.user_id
          AND (ar.host_id IS NULL OR h.id = ar.host_id)
         WHERE ar.is_active = true
           AND ar.metric_name = ANY($1::text[])
         ORDER BY ar.id, h.id`,
        [APM_METRICS]
    );

    for (const row of pairs.rows) {
        if (row.service_name && !includeService) {
            // The rule needs traces.service_name, which does not exist yet.
            continue;
        }

        try {
            const result = await evaluatePair(
                row,
                { id: row.host_id, name: row.host_name },
                now,
                includeService
            );

            summary.evaluated += 1;

            if (result.outcome === 'fired') summary.fired += 1;
            if (result.outcome.startsWith('recovered')) summary.recovered += 1;
            if (result.outcome === 'muted') summary.muted += 1;
            if (result.outcome === 'insufficient_data') {
                summary.insufficientData += 1;
            }
        } catch (error) {
            summary.errors += 1;
            console.error(
                `APM rule evaluation failed (rule ${row.id}, host ${row.host_id}):`,
                error.message
            );
        }
    }

    return summary;
}

// Recomputes each route's normal p95 from hourly p95 values over 7 days.
async function recomputeApmBaselines() {
    const includeService = await hasServiceColumn();
    const serviceExpr = includeService ? `COALESCE(service_name, '')` : `''`;

    const result = await db.query(
        `INSERT INTO apm_route_baselines
            (host_id, service_name, route, mean_p95, stddev_p95,
             sample_count, updated_at)
         SELECT host_id, service_name, route,
                AVG(p95), COALESCE(STDDEV(p95), 0), COUNT(*)::int, NOW()
         FROM (
             SELECT host_id,
                    ${serviceExpr} AS service_name,
                    route,
                    date_trunc('hour', timestamp) AS bucket,
                    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95
             FROM traces
             WHERE timestamp >= NOW() - INTERVAL '7 days'
               AND duration_ms IS NOT NULL
             GROUP BY 1, 2, 3, 4
             HAVING COUNT(*) >= $1
         ) hourly
         GROUP BY host_id, service_name, route
         HAVING COUNT(*) >= $2
         ON CONFLICT (host_id, service_name, route) DO UPDATE SET
            mean_p95 = EXCLUDED.mean_p95,
            stddev_p95 = EXCLUDED.stddev_p95,
            sample_count = EXCLUDED.sample_count,
            updated_at = NOW()`,
        [ANOMALY_MIN_REQUESTS, BASELINE_MIN_BUCKETS]
    );

    return result.rowCount;
}

// Flags routes whose current p95 is far above their normal p95.
// Each (host, service, route) is flagged at most once per cooldown.
async function detectApmAnomalies(now = new Date()) {
    const includeService = await hasServiceColumn();
    const serviceExpr = includeService ? `COALESCE(t.service_name, '')` : `''`;

    const result = await db.query(
        `WITH current_p95 AS (
             SELECT t.host_id,
                    ${serviceExpr} AS service_name,
                    t.route,
                    COUNT(*)::int AS requests,
                    percentile_cont(0.95) WITHIN GROUP (ORDER BY t.duration_ms) AS p95
             FROM traces t
             WHERE t.timestamp >  $1::timestamptz - ($2::int * INTERVAL '1 minute')
               AND t.timestamp <= $1::timestamptz
               AND t.duration_ms IS NOT NULL
             GROUP BY 1, 2, 3
             HAVING COUNT(*) >= $3
         ),
         scored AS (
             SELECT c.host_id, c.service_name, c.route, c.p95,
                    b.mean_p95, b.stddev_p95,
                    (c.p95 - b.mean_p95) / NULLIF(b.stddev_p95, 0) AS z
             FROM current_p95 c
             JOIN apm_route_baselines b
               ON b.host_id = c.host_id
              AND b.service_name = c.service_name
              AND b.route = c.route
             WHERE b.stddev_p95 >= 0.01
         )
         INSERT INTO anomalies
            (host_id, metric_name, value, baseline_mean, baseline_stddev,
             deviation_score, service_name, route, timestamp, severity)
         SELECT s.host_id, 'apm_p95_ms', s.p95, s.mean_p95, s.stddev_p95,
                s.z, NULLIF(s.service_name, ''), s.route, $1::timestamptz,
                CASE WHEN s.z >= $7::float8 THEN 'critical' ELSE 'warning' END
         FROM scored s
         WHERE s.z > $4
           AND s.p95 > s.mean_p95 * $5
           AND NOT EXISTS (
               SELECT 1
               FROM anomalies a
               WHERE a.host_id = s.host_id
                 AND a.metric_name = 'apm_p95_ms'
                 AND a.route = s.route
                 AND COALESCE(a.service_name, '') = s.service_name
                 AND a.timestamp > $1::timestamptz
                                   - ($6::int * INTERVAL '1 minute')
           )`,
        [
            now,
            ANOMALY_WINDOW_MINUTES,
            ANOMALY_MIN_REQUESTS,
            ANOMALY_Z_THRESHOLD,
            ANOMALY_MIN_RATIO,
            ANOMALY_COOLDOWN_MINUTES,
            Math.max(ANOMALY_CRITICAL_Z, ANOMALY_Z_THRESHOLD)
        ]
    );

    return result.rowCount;
}

module.exports = {
    APM_METRICS,
    OPERATORS,
    METRIC_LABELS,
    evaluateApmRules,
    recomputeApmBaselines,
    detectApmAnomalies,
    hasServiceColumn,
    resetServiceColumnCache,
    getApmSeverity
};
