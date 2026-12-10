const db = require('../config/db');
const {
    enqueueAlertNotification,
    processAlertNotificationOutbox
} = require('./alertNotificationOutbox.service');
const { loadAnomalyConfig } = require('../config/anomalyConfig');
const {
    routeKey,
    loadRouteTolerances,
    withinTolerance,
    reopenAssignments
} = require('./anomalyFeedback');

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
// Days a status of expected / not_anomaly keeps holding back similar readings
// of the same route (the same setting as for host metrics).
const FEEDBACK_CONFIG = loadAnomalyConfig().feedback;
const FEEDBACK_LOOKBACK_DAYS = FEEDBACK_CONFIG.lookbackDays;
const FEEDBACK_TOLERANCE_FACTOR = FEEDBACK_CONFIG.toleranceFactor;
const ANOMALY_WINDOW_MINUTES = 5;
const ANOMALY_MIN_REQUESTS = 20;
const BASELINE_MIN_BUCKETS = 12;

// A route with no requests in the window counts as an outage only if it was
// busy just before: this many requests per window on average, seen in at least
// SILENT_MIN_ACTIVE_WINDOWS of the BASELINE_WINDOWS windows before it.
const SILENT_MIN_EXPECTED_REQUESTS = 10;
const SILENT_MIN_ACTIVE_WINDOWS = 4;
// How long a route must have had no requests before its open incident is
// closed. A throughput incident is the outage itself, so it stays open longer.
const SILENT_CLOSE_MINUTES = 60;
const SILENT_THROUGHPUT_CLOSE_MINUTES = 24 * 60;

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

// One rule on one host. Runs in its own transaction so a failure on one
// pair cannot block the rest.
async function evaluatePair(rule, host, endAt, includeService) {
    const client = await db.connect();
    let notification = null;
    let notificationAlertId = null;
    let outcome = 'unchanged';
    let committed = false;

    try {
        await client.query('BEGIN');

        // The rule may have been disabled or deleted since the list was read.
        // Holding this lock also makes such a change wait, so it sees (and
        // resolves) any alert opened here.
        const live = await client.query(
            `SELECT id FROM alert_rules
             WHERE id = $1 AND is_active = true
             FOR SHARE`,
            [rule.id]
        );

        if (live.rows.length === 0) {
            await client.query('COMMIT');
            return { outcome: 'unchanged' };
        }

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
                    const severity = rule.severity === 'critical'
                        ? 'Critical'
                        : getApmSeverity(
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

                    notificationAlertId = alertResult.rows[0].id;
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
                notificationAlertId = state.open_alert_id;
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

        if (notification) {
            await enqueueAlertNotification(client, {
                userId: rule.user_id,
                groupKey: `apm:${host.id}:rule:${rule.id}`,
                event: notification,
                alertId: notificationAlertId
            });
        }

        await client.query('COMMIT');
        committed = true;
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

    if (committed) {
        const delivery = processAlertNotificationOutbox();

        if (process.env.NODE_ENV === 'test') {
            await delivery;
        } else {
            void delivery;
        }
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
            ar.min_requests, ar.severity,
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

// Recomputes robust route/service baselines from completed hourly APM rollups.
// Returns the number of routes that have an overall baseline.
async function recomputeApmBaselines() {
    const result = await db.query(`
        WITH hourly AS (
            SELECT
                host_id,
                COALESCE(service_name, '') AS service_name,
                route,
                date_trunc('hour', bucket_start) AS hour_start,
                SUM(request_count)::bigint AS requests,
                SUM(error_count)::bigint AS errors,
                SUM(
                    request_count -
                    COALESCE((status_code_counts ->> 'null')::bigint, 0)
                )::bigint AS known_status_count,
                SUM(duration_count)::bigint AS duration_count,
                MAX(max_duration_ms) AS max_duration_ms
            FROM apm_rollups
            WHERE bucket_start >=
                    date_trunc('hour', NOW()) - $2::int * INTERVAL '1 day'
              AND bucket_start < date_trunc('hour', NOW())
            GROUP BY
                host_id,
                COALESCE(service_name, ''),
                route,
                date_trunc('hour', bucket_start)
        ),
        histogram_counts AS (
            SELECT
                r.host_id,
                COALESCE(r.service_name, '') AS service_name,
                r.route,
                date_trunc('hour', r.bucket_start) AS hour_start,
                h.key AS latency_bucket,
                SUM(h.value::bigint)::bigint AS bucket_count
            FROM apm_rollups r
            CROSS JOIN LATERAL jsonb_each_text(
                COALESCE(r.latency_histogram, '{}'::jsonb)
            ) h
            WHERE r.bucket_start >=
                    date_trunc('hour', NOW()) - $2::int * INTERVAL '1 day'
              AND r.bucket_start < date_trunc('hour', NOW())
            GROUP BY
                r.host_id,
                COALESCE(r.service_name, ''),
                r.route,
                date_trunc('hour', r.bucket_start),
                h.key
        ),
        histogram_ranked AS (
            SELECT
                h.*,
                SUM(bucket_count) OVER (
                    PARTITION BY host_id, service_name, route, hour_start
                    ORDER BY CASE
                        WHEN latency_bucket = 'overflow' THEN 999999
                        ELSE latency_bucket::int
                    END
                ) AS cumulative_count
            FROM histogram_counts h
        ),
        hourly_p95 AS (
            SELECT DISTINCT ON (
                h.host_id, h.service_name, h.route, h.hour_start
            )
                h.host_id,
                h.service_name,
                h.route,
                h.hour_start,
                CASE
                    WHEN h.latency_bucket = 'overflow'
                    THEN b.max_duration_ms::double precision
                    ELSE h.latency_bucket::double precision
                END AS p95
            FROM histogram_ranked h
            JOIN hourly b
              ON b.host_id = h.host_id
             AND b.service_name = h.service_name
             AND b.route = h.route
             AND b.hour_start = h.hour_start
            WHERE h.cumulative_count >= CEIL(b.duration_count * 0.95)
              AND b.duration_count > 0
            ORDER BY
                h.host_id,
                h.service_name,
                h.route,
                h.hour_start,
                CASE
                    WHEN h.latency_bucket = 'overflow' THEN 999999
                    ELSE h.latency_bucket::int
                END
        ),
        metric_samples AS (
            SELECT
                p.host_id,
                p.service_name,
                p.route,
                'apm_p95_ms'::varchar AS metric_name,
                p.hour_start,
                p.p95 AS sample_value
            FROM hourly_p95 p
            JOIN hourly h
              ON h.host_id = p.host_id
             AND h.service_name = p.service_name
             AND h.route = p.route
             AND h.hour_start = p.hour_start
            WHERE h.duration_count >= $3::int
              AND p.p95 IS NOT NULL

            UNION ALL

            SELECT
                host_id,
                service_name,
                route,
                'apm_error_rate',
                hour_start,
                errors::double precision /
                    NULLIF(known_status_count, 0) * 100
            FROM hourly
            WHERE known_status_count >= $3::int

            UNION ALL

            SELECT
                host_id,
                service_name,
                route,
                'apm_throughput_drop',
                hour_start,
                requests::double precision / 12
            FROM hourly
            WHERE requests > 0
        ),
        seasonal_samples AS (
            SELECT
                host_id,
                service_name,
                route,
                metric_name,
                'overall'::varchar AS season_type,
                0::smallint AS season_key,
                sample_value
            FROM metric_samples

            UNION ALL

            SELECT
                host_id,
                service_name,
                route,
                metric_name,
                'hour_of_day',
                EXTRACT(HOUR FROM hour_start AT TIME ZONE 'UTC')::smallint,
                sample_value
            FROM metric_samples
        ),
        centers AS (
            SELECT
                host_id,
                service_name,
                route,
                metric_name,
                season_type,
                season_key,
                percentile_cont(0.5)
                    WITHIN GROUP (ORDER BY sample_value) AS median_value,
                percentile_cont(0.05)
                    WITHIN GROUP (ORDER BY sample_value) AS p05,
                percentile_cont(0.95)
                    WITHIN GROUP (ORDER BY sample_value) AS p95,
                COUNT(*)::int AS sample_count
            FROM seasonal_samples
            WHERE sample_value IS NOT NULL
              AND sample_value >= 0
              AND sample_value < 'Infinity'::double precision
            GROUP BY
                host_id,
                service_name,
                route,
                metric_name,
                season_type,
                season_key
            HAVING COUNT(*) >= CASE
                WHEN season_type = 'overall' THEN $1::int
                ELSE $4::int
            END
        ),
        deviations AS (
            SELECT
                c.*,
                (
                    SELECT percentile_cont(0.5)
                        WITHIN GROUP (
                            ORDER BY ABS(s.sample_value - c.median_value)
                        )
                    FROM seasonal_samples s
                    WHERE s.host_id = c.host_id
                      AND s.service_name = c.service_name
                      AND s.route = c.route
                      AND s.metric_name = c.metric_name
                      AND s.season_type = c.season_type
                      AND s.season_key = c.season_key
                ) AS mad,
                (
                    SELECT STDDEV(s.sample_value)
                    FROM seasonal_samples s
                    WHERE s.host_id = c.host_id
                      AND s.service_name = c.service_name
                      AND s.route = c.route
                      AND s.metric_name = c.metric_name
                      AND s.season_type = c.season_type
                      AND s.season_key = c.season_key
                      AND s.sample_value BETWEEN c.p05 AND c.p95
                ) AS trimmed_stddev
            FROM centers c
        ),
        upserted AS (
        INSERT INTO apm_route_metric_baselines (
            host_id,
            service_name,
            route,
            metric_name,
            season_type,
            season_key,
            median_value,
            mad,
            robust_stddev,
            sample_count,
            updated_at
        )
        SELECT
            host_id,
            service_name,
            route,
            metric_name,
            season_type,
            season_key,
            median_value,
            COALESCE(mad, 0),
            GREATEST(
                COALESCE(
                    NULLIF(mad * 1.4826, 0),
                    trimmed_stddev,
                    0.01
                ),
                0.01
            ),
            sample_count,
            NOW()
        FROM deviations
        ON CONFLICT (
            host_id,
            service_name,
            route,
            metric_name,
            season_type,
            season_key
        )
        DO UPDATE SET
            median_value = EXCLUDED.median_value,
            mad = EXCLUDED.mad,
            robust_stddev = EXCLUDED.robust_stddev,
            sample_count = EXCLUDED.sample_count,
            updated_at = NOW()
        RETURNING host_id, service_name, route, season_type
        )
        SELECT COUNT(DISTINCT (host_id, service_name, route))::int AS routes
        FROM upserted
        WHERE season_type = 'overall'
    `, [
        BASELINE_MIN_BUCKETS,
        7,
        ANOMALY_MIN_REQUESTS,
        3
    ]);

    return result.rows[0].routes;
}

// Handles routes with no requests, which the per-route loop never sees.
// Returns the number of outage incidents opened.
async function detectSilentRoutes(client, now, serviceExpr) {
    // Close incidents of routes that have been silent too long to still judge.
    await client.query(
        `UPDATE anomalies a
         SET ended_at = $1::timestamptz
         FROM (
             VALUES ('apm_p95_ms', $2::int),
                    ('apm_error_rate', $2::int),
                    ('apm_throughput_drop', $3::int)
         ) AS limits(metric_name, minutes)
         WHERE a.metric_name = limits.metric_name
           AND a.route IS NOT NULL
           AND a.ended_at IS NULL
           AND a.timestamp <= $1::timestamptz
                              - limits.minutes * INTERVAL '1 minute'
           AND NOT EXISTS (
               SELECT 1
               FROM traces t
               WHERE t.host_id = a.host_id
                 AND t.route = a.route
                 AND ${serviceExpr} = COALESCE(a.service_name, '')
                 AND t.timestamp > $1::timestamptz
                                   - limits.minutes * INTERVAL '1 minute'
                 AND t.timestamp <= $1::timestamptz
           )`,
        [now, SILENT_CLOSE_MINUTES, SILENT_THROUGHPUT_CLOSE_MINUTES]
    );

    // An open throughput incident now shows that nothing is arriving at all.
    await client.query(
        `UPDATE anomalies a
         SET value = 0,
             deviation_score = a.baseline_mean /
                               GREATEST(a.baseline_stddev, 0.01),
             severity = CASE WHEN a.baseline_mean >= $3
                             THEN 'critical' ELSE a.severity END,
             -- A drop the user marked expected / not_anomaly that now
             -- became a full outage is beyond that feedback: reopen it.
             ${reopenAssignments(
                 'a',
                 'AND a.baseline_mean > (a.baseline_mean - a.value) * $4::double precision'
             )}
         WHERE a.metric_name = 'apm_throughput_drop'
           AND a.route IS NOT NULL
           AND a.ended_at IS NULL
           AND NOT EXISTS (
               SELECT 1
               FROM traces t
               WHERE t.host_id = a.host_id
                 AND t.route = a.route
                 AND ${serviceExpr} = COALESCE(a.service_name, '')
                 AND t.timestamp > $1::timestamptz
                                   - ($2::int * INTERVAL '1 minute')
                 AND t.timestamp <= $1::timestamptz
           )`,
        [
            now,
            ANOMALY_WINDOW_MINUTES,
            SILENT_MIN_EXPECTED_REQUESTS,
            FEEDBACK_TOLERANCE_FACTOR
        ]
    );

    // Open an incident for an established, busy route that has just stopped.
    // The expected value is its recent traffic, not the 7-day median, so a
    // quiet night is not compared with a busy day. The spread is that of a
    // Poisson count.
    const opened = await client.query(
        `WITH silent AS (
             SELECT
                 t.host_id,
                 ${serviceExpr} AS service_name,
                 t.route,
                 COUNT(*)::double precision / $3::int AS expected
             FROM traces t
             WHERE t.timestamp > $1::timestamptz
                   - (($3::int + 1) * $2::int * INTERVAL '1 minute')
               AND t.timestamp <= $1::timestamptz
               AND t.route IS NOT NULL
             GROUP BY t.host_id, ${serviceExpr}, t.route
             HAVING COUNT(*) FILTER (
                        WHERE t.timestamp > $1::timestamptz
                              - ($2::int * INTERVAL '1 minute')
                    ) = 0
                AND COUNT(*) >= $3::int * $4::int
                AND COUNT(DISTINCT FLOOR(
                        EXTRACT(EPOCH FROM ($1::timestamptz - t.timestamp)) /
                        ($2::int * 60)
                    )) >= $5::int
         )
         INSERT INTO anomalies (
             host_id, metric_name, value, baseline_mean, baseline_stddev,
             deviation_score, service_name, route, timestamp, severity, source
         )
         SELECT
             s.host_id, 'apm_throughput_drop', 0, s.expected, SQRT(s.expected),
             SQRT(s.expected), NULLIF(s.service_name, ''), s.route,
             $1::timestamptz, 'critical', 'hourly'
         FROM silent s
         WHERE EXISTS (
                   SELECT 1
                   FROM apm_route_metric_baselines b
                   WHERE b.host_id = s.host_id
                     AND b.service_name = s.service_name
                     AND b.route = s.route
                     AND b.metric_name = 'apm_throughput_drop'
                     AND b.season_type = 'overall'
                     AND b.sample_count >= $6::int
               )
           AND NOT EXISTS (
                   SELECT 1
                   FROM anomalies a
                   WHERE a.host_id = s.host_id
                     AND a.metric_name = 'apm_throughput_drop'
                     AND COALESCE(a.service_name, '') = s.service_name
                     AND a.route = s.route
                     AND a.ended_at IS NULL
               )
           -- A full outage no bigger than a drop the user already marked
           -- expected / not_anomaly is held back.
           AND NOT EXISTS (
                   SELECT 1
                   FROM anomalies f
                   WHERE f.host_id = s.host_id
                     AND f.metric_name = 'apm_throughput_drop'
                     AND COALESCE(f.service_name, '') = s.service_name
                     AND f.route = s.route
                     AND f.status IN ('expected', 'not_anomaly')
                     AND f.status_updated_at >=
                           NOW() - ($7::int * INTERVAL '1 day')
                     AND f.value < f.baseline_mean
                     AND s.expected <=
                           (f.baseline_mean - f.value) * $8::double precision
               )
         RETURNING id`,
        [
            now,
            ANOMALY_WINDOW_MINUTES,
            BASELINE_WINDOWS,
            SILENT_MIN_EXPECTED_REQUESTS,
            SILENT_MIN_ACTIVE_WINDOWS,
            BASELINE_MIN_BUCKETS,
            FEEDBACK_LOOKBACK_DAYS,
            FEEDBACK_TOLERANCE_FACTOR
        ]
    );

    return opened.rows.length;
}

// Detects p95, 5xx error-rate and throughput anomalies using robust baselines.
// A transaction lock serializes detector runs and protects incident lifecycle.
async function detectApmAnomalies(now = new Date()) {
    const includeService = await hasServiceColumn();
    const serviceExpr = includeService
        ? `COALESCE(t.service_name, '')`
        : `''`;

    const client = await db.connect();
    let opened = 0;

    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(7003, 1)');

        const tolerances = await loadRouteTolerances(
            client,
            FEEDBACK_LOOKBACK_DAYS,
            FEEDBACK_TOLERANCE_FACTOR
        );

        const currentResult = await client.query(
            `SELECT
                t.host_id,
                ${serviceExpr} AS service_name,
                t.route,
                COUNT(*)::int AS requests,
                COUNT(t.duration_ms)::int AS duration_count,
                percentile_cont(0.95) WITHIN GROUP (
                    ORDER BY t.duration_ms
                ) FILTER (WHERE t.duration_ms IS NOT NULL) AS p95,
                COUNT(t.status_code)::int AS known_status_count,
                COUNT(*) FILTER (
                    WHERE t.status_code >= 500
                )::int AS server_errors
             FROM traces t
             WHERE t.timestamp > $1::timestamptz
                                      - ($2::int * INTERVAL '1 minute')
               AND t.timestamp <= $1::timestamptz
               AND t.route IS NOT NULL
             GROUP BY t.host_id, ${serviceExpr}, t.route`,
            [now, ANOMALY_WINDOW_MINUTES]
        );

        const hourOfDay = Number(
            new Intl.DateTimeFormat('en-US', {
                timeZone: 'UTC',
                hour: '2-digit',
                hourCycle: 'h23'
            }).format(now)
        );

        for (const route of currentResult.rows) {
            const baselineResult = await client.query(
                `SELECT DISTINCT ON (metric_name)
                    metric_name,
                    median_value,
                    robust_stddev,
                    sample_count
                 FROM apm_route_metric_baselines
                 WHERE host_id = $1
                   AND service_name = $2
                   AND route = $3
                   AND metric_name = ANY($4::text[])
                   AND sample_count >= $6
                   AND (
                       (season_type = 'hour_of_day' AND season_key = $5)
                       OR
                       (season_type = 'overall' AND season_key = 0)
                   )
                 ORDER BY metric_name,
                    CASE WHEN season_type = 'hour_of_day' THEN 0 ELSE 1 END`,
                [
                    route.host_id,
                    route.service_name,
                    route.route,
                    APM_METRICS,
                    hourOfDay,
                    BASELINE_MIN_BUCKETS
                ]
            );

            const baselines = new Map(
                baselineResult.rows.map(row => [row.metric_name, row])
            );

            const measurements = [
                {
                    metric: 'apm_p95_ms',
                    value: Number(route.p95),
                    sufficient: Number(route.duration_count) >= ANOMALY_MIN_REQUESTS,
                    highIsBad: true,
                    ratio: true
                },
                {
                    metric: 'apm_error_rate',
                    value: Number(route.known_status_count) > 0
                        ? Number(route.server_errors) /
                            Number(route.known_status_count) * 100
                        : 0,
                    sufficient: Number(route.known_status_count) >= ANOMALY_MIN_REQUESTS,
                    highIsBad: true,
                    ratio: false
                },
                {
                    metric: 'apm_throughput_drop',
                    value: Number(route.requests),
                    sufficient: Number(route.requests) > 0,
                    highIsBad: false,
                    ratio: true
                }
            ];

            for (const measurement of measurements) {
                if (!measurement.sufficient) continue;

                const baseline = baselines.get(measurement.metric);
                if (!baseline) continue;

                const mean = Number(baseline.median_value);
                const stddev = Math.max(Number(baseline.robust_stddev), 0.01);
                if (!Number.isFinite(mean) || !Number.isFinite(stddev) || stddev <= 0) {
                    continue;
                }

                const z = measurement.highIsBad
                    ? (measurement.value - mean) / stddev
                    : (mean - measurement.value) / stddev;

                const ratioPassed = !measurement.ratio || (
                    measurement.highIsBad
                        ? measurement.value > mean * ANOMALY_MIN_RATIO
                        : mean > measurement.value * ANOMALY_MIN_RATIO
                );

                // A reading no worse than one the user marked expected or
                // not_anomaly is treated as normal. If it was an open
                // incident, that incident ends like on any normal reading.
                const heldByFeedback = withinTolerance(
                    tolerances.get(routeKey(
                        route.host_id,
                        measurement.metric,
                        route.service_name,
                        route.route
                    )),
                    measurement.value,
                    mean
                );

                const anomalous = z > ANOMALY_Z_THRESHOLD &&
                    ratioPassed &&
                    !heldByFeedback &&
                    (measurement.highIsBad
                        ? measurement.value > mean
                        : measurement.value < mean);

                const activeResult = await client.query(
                    `SELECT id
                     FROM anomalies
                     WHERE host_id = $1
                       AND metric_name = $2
                       AND COALESCE(service_name, '') = $3
                       AND route = $4
                       AND ended_at IS NULL
                     ORDER BY timestamp DESC, id DESC
                     LIMIT 1
                     FOR UPDATE`,
                    [
                        route.host_id,
                        measurement.metric,
                        route.service_name,
                        route.route
                    ]
                );

                const active = activeResult.rows[0];

                if (anomalous) {
                    const severity = z >= Math.max(
                        ANOMALY_CRITICAL_Z,
                        ANOMALY_Z_THRESHOLD
                    ) ? 'critical' : 'warning';

                    if (active) {
                        // Only a reading beyond the user's feedback gets
                        // here, so an incident marked expected / not_anomaly
                        // is reopened and sent again.
                        await client.query(
                            `UPDATE anomalies a
                             SET value = $2,
                                 baseline_mean = $3,
                                 baseline_stddev = $4,
                                 deviation_score = $5,
                                 severity = $6,
                                 ${reopenAssignments('a')}
                             WHERE a.id = $1`,
                            [
                                active.id,
                                measurement.value,
                                mean,
                                stddev,
                                z,
                                severity
                            ]
                        );
                    } else {
                        await client.query(
                            `INSERT INTO anomalies (
                                host_id,
                                metric_name,
                                value,
                                baseline_mean,
                                baseline_stddev,
                                deviation_score,
                                service_name,
                                route,
                                timestamp,
                                severity,
                                source
                            )
                            VALUES (
                                $1, $2, $3, $4, $5, $6,
                                NULLIF($7, ''), $8, $9, $10, 'hourly'
                            )`,
                            [
                                route.host_id,
                                measurement.metric,
                                measurement.value,
                                mean,
                                stddev,
                                z,
                                route.service_name,
                                route.route,
                                now,
                                severity
                            ]
                        );
                        opened += 1;
                    }
                } else if (active) {
                    await client.query(
                        `UPDATE anomalies
                         SET ended_at = $2
                         WHERE id = $1
                           AND ended_at IS NULL`,
                        [active.id, now]
                    );
                }
            }
        }

        opened += await detectSilentRoutes(client, now, serviceExpr);

        await client.query('COMMIT');
        return opened;
    } catch (error) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            console.error('APM anomaly rollback failed:', rollbackError.message);
        }
        throw error;
    } finally {
        client.release();
    }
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
