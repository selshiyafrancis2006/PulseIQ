const db = require('../../config/db');
const { ANOMALY_MIN_REQUESTS, BASELINE_MIN_BUCKETS } = require('./config');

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

module.exports = {
    recomputeApmBaselines
};
