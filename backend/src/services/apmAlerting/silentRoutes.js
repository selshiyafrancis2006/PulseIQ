const {
    routeKey,
    loadRouteTolerances,
    withinTolerance,
    reopenAssignments
} = require('../anomalyFeedback');
const { ANOMALY_WINDOW_MINUTES, BASELINE_MIN_BUCKETS, BASELINE_WINDOWS, FEEDBACK_LOOKBACK_DAYS, FEEDBACK_TOLERANCE_FACTOR, SILENT_CLOSE_MINUTES, SILENT_MIN_ACTIVE_WINDOWS, SILENT_MIN_EXPECTED_REQUESTS, SILENT_THROUGHPUT_CLOSE_MINUTES } = require('./config');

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

module.exports = {
    detectSilentRoutes
};
