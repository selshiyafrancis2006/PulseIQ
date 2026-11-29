const pool = require('../config/db');

const TRACE_RETENTION_DAYS = (() => {
    const value = Number.parseInt(process.env.TRACE_RETENTION_DAYS, 10);
    return Number.isInteger(value) && value >= 1 ? value : 7;
})();
const APM_ROLLUP_RETENTION_DAYS = (() => {
    const value = Number.parseInt(process.env.APM_ROLLUP_RETENTION_DAYS, 10);
    const configured = Number.isInteger(value) && value >= 1 ? value : 8;
    return Math.max(TRACE_RETENTION_DAYS, configured);
})();

async function cleanupApmRollups(client = pool) {
    const result = await client.query(
        `DELETE FROM apm_rollups
         WHERE bucket_start < NOW() - ($1 * INTERVAL '1 day')`,
        [APM_ROLLUP_RETENTION_DAYS]
    );

    return result.rowCount;
}

async function rollupApm5Minute(client = pool, requestedRange = null) {
    if (requestedRange !== null) {
        const from = new Date(requestedRange.from);
        const to = new Date(requestedRange.to);

        if (
            !Number.isFinite(from.getTime()) ||
            !Number.isFinite(to.getTime()) ||
            from >= to
        ) {
            throw new TypeError('APM rollup requires a valid from/to range');
        }
    }

    const from = requestedRange?.from ?? null;
    const to = requestedRange?.to ?? null;

    const result = await client.query(`
        INSERT INTO apm_rollups (
            host_id,
            bucket_start,
            method,
            route,
            service_name,
            request_count,
            duration_count,
            duration_sum_ms,
            max_duration_ms,
            error_count,
            client_error_count,
            status_code_counts,
            latency_histogram
        )
        WITH latest_rollups AS MATERIALIZED (
            SELECT
                host_id,
                method,
                route,
                service_name,
                MAX(bucket_start) AS latest_bucket
            FROM apm_rollups
            GROUP BY host_id, method, route, service_name
        ),
        scoped AS MATERIALIZED (
            SELECT
                t.host_id,
                date_bin(
                    INTERVAL '5 minutes',
                    t.timestamp,
                    TIMESTAMPTZ '2000-01-01 00:00:00+00'
                ) AS bucket_start,
                t.method,
                t.route,
                t.service_name,
                t.duration_ms,
                t.status_code
            FROM traces t
            LEFT JOIN latest_rollups lr
                ON lr.host_id = t.host_id
                AND lr.method = t.method
                AND lr.route = t.route
                AND lr.service_name IS NOT DISTINCT FROM t.service_name
            WHERE (
                $1::timestamptz IS NOT NULL
                AND t.timestamp >= $1::timestamptz
                AND t.timestamp < $2::timestamptz
            ) OR (
                $1::timestamptz IS NULL
                AND t.timestamp >= GREATEST(
                    date_bin(
                        INTERVAL '5 minutes',
                        NOW() - INTERVAL '${TRACE_RETENTION_DAYS} days',
                        TIMESTAMPTZ '2000-01-01 00:00:00+00'
                    ) + INTERVAL '5 minutes',
                    date_bin(
                        INTERVAL '5 minutes',
                        LEAST(
                            NOW() - INTERVAL '2 hours',
                            COALESCE(
                                lr.latest_bucket - INTERVAL '5 minutes',
                                NOW() - INTERVAL '${TRACE_RETENTION_DAYS} days'
                            )
                        ),
                        TIMESTAMPTZ '2000-01-01 00:00:00+00'
                    )
                )
            )
        ),
        aggregates AS (
            SELECT
                host_id,
                bucket_start,
                method,
                route,
                service_name,
                COUNT(*)::bigint AS request_count,
                COUNT(duration_ms)::bigint AS duration_count,
                COALESCE(SUM(duration_ms), 0)::bigint AS duration_sum_ms,
                MAX(duration_ms) AS max_duration_ms,
                COUNT(*) FILTER (WHERE status_code >= 500)::bigint AS error_count,
                COUNT(*) FILTER (
                    WHERE status_code >= 400 AND status_code < 500
                )::bigint AS client_error_count
            FROM scoped
            GROUP BY host_id, bucket_start, method, route, service_name
        ),
        status_code_counts AS (
            SELECT
                host_id,
                bucket_start,
                method,
                route,
                service_name,
                jsonb_object_agg(
                    COALESCE(status_code::text, 'null'),
                    status_count
                ) AS status_code_counts
            FROM (
                SELECT
                    host_id,
                    bucket_start,
                    method,
                    route,
                    service_name,
                    status_code,
                    COUNT(*)::bigint AS status_count
                FROM scoped
                GROUP BY host_id, bucket_start, method, route, service_name, status_code
            ) status_counts
            GROUP BY host_id, bucket_start, method, route, service_name
        ),
        histogram_counts AS (
            SELECT
                host_id,
                bucket_start,
                method,
                route,
                service_name,
                CASE
                    WHEN duration_ms <= 1 THEN '1'
                    WHEN duration_ms <= 5 THEN '5'
                    WHEN duration_ms <= 10 THEN '10'
                    WHEN duration_ms <= 25 THEN '25'
                    WHEN duration_ms <= 50 THEN '50'
                    WHEN duration_ms <= 100 THEN '100'
                    WHEN duration_ms <= 250 THEN '250'
                    WHEN duration_ms <= 500 THEN '500'
                    WHEN duration_ms <= 1000 THEN '1000'
                    WHEN duration_ms <= 2000 THEN '2000'
                    WHEN duration_ms <= 2500 THEN '2500'
                    WHEN duration_ms <= 5000 THEN '5000'
                    WHEN duration_ms <= 10000 THEN '10000'
                    WHEN duration_ms <= 25000 THEN '25000'
                    ELSE 'overflow'
                END AS latency_bucket,
                COUNT(*)::bigint AS bucket_count
            FROM scoped
            WHERE duration_ms IS NOT NULL
            GROUP BY
                host_id,
                bucket_start,
                method,
                route,
                service_name,
                latency_bucket
        ),
        histograms AS (
            SELECT
                host_id,
                bucket_start,
                method,
                route,
                service_name,
                jsonb_object_agg(latency_bucket, bucket_count) AS latency_histogram
            FROM histogram_counts
            GROUP BY host_id, bucket_start, method, route, service_name
        )
        SELECT
            a.host_id,
            a.bucket_start,
            a.method,
            a.route,
            a.service_name,
            a.request_count,
            a.duration_count,
            a.duration_sum_ms,
            a.max_duration_ms,
            a.error_count,
            a.client_error_count,
            COALESCE(s.status_code_counts, '{}'::jsonb),
            COALESCE(h.latency_histogram, '{}'::jsonb)
        FROM aggregates a
        LEFT JOIN status_code_counts s
            ON s.host_id = a.host_id
            AND s.bucket_start = a.bucket_start
            AND s.method = a.method
            AND s.route = a.route
            AND s.service_name IS NOT DISTINCT FROM a.service_name
        LEFT JOIN histograms h
            ON h.host_id = a.host_id
            AND h.bucket_start = a.bucket_start
            AND h.method = a.method
            AND h.route = a.route
            AND h.service_name IS NOT DISTINCT FROM a.service_name
        ON CONFLICT ON CONSTRAINT uq_apm_rollups_bucket
        DO UPDATE SET
            request_count = EXCLUDED.request_count,
            duration_count = EXCLUDED.duration_count,
            duration_sum_ms = EXCLUDED.duration_sum_ms,
            max_duration_ms = EXCLUDED.max_duration_ms,
            error_count = EXCLUDED.error_count,
            client_error_count = EXCLUDED.client_error_count,
            status_code_counts = EXCLUDED.status_code_counts,
            latency_histogram = EXCLUDED.latency_histogram
    `, [from, to]);

    return result.rowCount;
}

module.exports = {
    rollupApm5Minute,
    cleanupApmRollups,
    APM_ROLLUP_RETENTION_DAYS,
    TRACE_RETENTION_DAYS
};
