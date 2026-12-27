const db = require('../../config/db');
const {
    routeKey,
    loadRouteTolerances,
    withinTolerance,
    reopenAssignments
} = require('../anomalyFeedback');
const { ANOMALY_CRITICAL_Z, ANOMALY_MIN_RATIO, ANOMALY_MIN_REQUESTS, ANOMALY_WINDOW_MINUTES, ANOMALY_Z_THRESHOLD, APM_METRICS, BASELINE_MIN_BUCKETS, FEEDBACK_LOOKBACK_DAYS, FEEDBACK_TOLERANCE_FACTOR, hasServiceColumn } = require('./config');
const { detectSilentRoutes } = require('./silentRoutes');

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
    detectApmAnomalies
};
