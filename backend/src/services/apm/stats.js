const pool = require('../../config/db');

// pg returns numeric / bigint columns as strings; the API sends numbers.
const toNumber = (value) => (value === null || value === undefined ? null : Number(value));

// Error rate counts server errors (5xx) only: a 404 or 401 is the client's
// problem, not the service failing. Client errors are reported separately.
// Aggregates shared by the per-route summary, the overview and the series.
const LATENCY_AND_ERROR_COLUMNS = `
    COUNT(*) AS request_count,
    ROUND(AVG(duration_ms)::numeric, 1) AS avg_duration_ms,
    MAX(duration_ms) AS max_duration_ms,
    ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms))::numeric, 1) AS p50_duration_ms,
    ROUND((percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms))::numeric, 1) AS p95_duration_ms,
    ROUND((percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms))::numeric, 1) AS p99_duration_ms,
    COUNT(*) FILTER (WHERE status_code >= 500) AS error_count,
    COUNT(*) FILTER (WHERE status_code >= 400 AND status_code < 500) AS client_error_count,
    ROUND(100.0 * COUNT(*) FILTER (WHERE status_code >= 500) / NULLIF(COUNT(*), 0), 2) AS error_rate`;

const normalizeStats = (row) => ({
    request_count: toNumber(row.request_count),
    avg_duration_ms: toNumber(row.avg_duration_ms),
    max_duration_ms: toNumber(row.max_duration_ms),
    p50_duration_ms: toNumber(row.p50_duration_ms),
    p95_duration_ms: toNumber(row.p95_duration_ms),
    p99_duration_ms: toNumber(row.p99_duration_ms),
    error_count: toNumber(row.error_count),
    client_error_count: toNumber(row.client_error_count),
    error_rate: toNumber(row.error_rate)
});

// Histogram upper bounds. "overflow" contains durations above 25000ms.
const LATENCY_BUCKETS = [
    1, 5, 10, 25, 50, 100, 250, 500,
    1000, 2000, 2500, 5000, 10000, 25000
];

const percentileFromHistogram = (histogram, durationCount, percentile, maxDuration) => {
    if (!durationCount) return null;

    const target = Math.ceil(durationCount * percentile);
    let cumulative = 0;

    for (const boundary of LATENCY_BUCKETS) {
        cumulative += Number(histogram[String(boundary)] || 0);

        if (cumulative >= target) {
            return boundary;
        }
    }

    cumulative += Number(histogram.overflow || 0);

    return cumulative >= target ? maxDuration : null;
};

const calculateApdex = (histogram, durationCount) => {
    if (!durationCount) return null;

    const satisfied = LATENCY_BUCKETS
        .filter((boundary) => boundary <= 500)
        .reduce((sum, boundary) => sum + Number(histogram[String(boundary)] || 0), 0);

    const tolerating = [1000, 2000]
        .reduce((sum, boundary) => sum + Number(histogram[String(boundary)] || 0), 0);

    return Number(((satisfied + tolerating / 2) / durationCount).toFixed(3));
};

// Long ranges use completed five-minute rollups. Raw traces are used only
// for the partial bucket at the beginning and the currently incomplete bucket.
const fetchLongRangeAggregates = async (hostId, rangeSeconds, service = null) => {
    const result = await pool.query(

        `WITH bounds AS (
            SELECT
                NOW() - make_interval(secs => $2::double precision) AS range_start,
                date_bin(
                    INTERVAL '5 minutes',
                    NOW() - make_interval(secs => $2::double precision),
                    TIMESTAMPTZ '2000-01-01 00:00:00+00'
                ) AS start_bucket,
                date_bin(
                    INTERVAL '5 minutes',
                    NOW(),
                    TIMESTAMPTZ '2000-01-01 00:00:00+00'
                ) AS current_bucket
         ),
         boundaries AS (
            SELECT
                range_start,
                CASE
                    WHEN start_bucket = range_start THEN start_bucket
                    ELSE start_bucket + INTERVAL '5 minutes'
                END AS completed_start,
                current_bucket AS completed_end
            FROM bounds
         ),
         raw AS (
            SELECT
                t.method,
                t.route,
                COUNT(*)::bigint AS request_count,
                COUNT(t.duration_ms)::bigint AS duration_count,
                COALESCE(SUM(t.duration_ms), 0)::numeric AS duration_sum_ms,
                MAX(t.duration_ms) AS max_duration_ms,
                COUNT(*) FILTER (WHERE t.status_code >= 500)::bigint AS error_count,
                COUNT(*) FILTER (
                    WHERE t.status_code >= 400 AND t.status_code < 500
                )::bigint AS client_error_count
            FROM traces t
            CROSS JOIN boundaries b
            WHERE t.host_id = $1
              AND ($3::text IS NULL OR t.service_name = $3)
              AND (
                    (t.timestamp >= b.range_start AND t.timestamp < b.completed_start)
                    OR
                    (t.timestamp >= b.completed_end AND t.timestamp < NOW())
              )
            GROUP BY t.method, t.route
         ),
         rolled AS (
            SELECT
                r.method,
                r.route,
                SUM(r.request_count)::bigint AS request_count,
                SUM(r.duration_count)::bigint AS duration_count,
                SUM(r.duration_sum_ms)::numeric AS duration_sum_ms,
                MAX(r.max_duration_ms) AS max_duration_ms,
                SUM(r.error_count)::bigint AS error_count,
                SUM(r.client_error_count)::bigint AS client_error_count
            FROM apm_rollups r
            CROSS JOIN boundaries b
            WHERE r.host_id = $1
              AND ($3::text IS NULL OR r.service_name = $3)
              AND r.bucket_start >= b.completed_start
              AND r.bucket_start < b.completed_end
            GROUP BY r.method, r.route
         ),
         combined AS (
            SELECT * FROM raw
            UNION ALL
            SELECT * FROM rolled
         ),
         stats AS (
            SELECT
                method,
                route,
                SUM(request_count)::bigint AS request_count,
                SUM(duration_count)::bigint AS duration_count,
                SUM(duration_sum_ms)::numeric AS duration_sum_ms,
                MAX(max_duration_ms) AS max_duration_ms,
                SUM(error_count)::bigint AS error_count,
                SUM(client_error_count)::bigint AS client_error_count
            FROM combined
            GROUP BY method, route
         ),
         raw_histogram AS (
            SELECT
                t.method,
                t.route,
                CASE
                    WHEN t.duration_ms <= 1 THEN '1'
                    WHEN t.duration_ms <= 5 THEN '5'
                    WHEN t.duration_ms <= 10 THEN '10'
                    WHEN t.duration_ms <= 25 THEN '25'
                    WHEN t.duration_ms <= 50 THEN '50'
                    WHEN t.duration_ms <= 100 THEN '100'
                    WHEN t.duration_ms <= 250 THEN '250'
                    WHEN t.duration_ms <= 500 THEN '500'
                    WHEN t.duration_ms <= 1000 THEN '1000'
                    WHEN t.duration_ms <= 2000 THEN '2000'
                    WHEN t.duration_ms <= 2500 THEN '2500'
                    WHEN t.duration_ms <= 5000 THEN '5000'
                    WHEN t.duration_ms <= 10000 THEN '10000'
                    WHEN t.duration_ms <= 25000 THEN '25000'
                    ELSE 'overflow'
                END AS latency_bucket,
                COUNT(*)::bigint AS bucket_count
            FROM traces t
            CROSS JOIN boundaries b
            WHERE t.host_id = $1
              AND t.duration_ms IS NOT NULL
              AND ($3::text IS NULL OR t.service_name = $3)
              AND (
                    (t.timestamp >= b.range_start AND t.timestamp < b.completed_start)
                    OR
                    (t.timestamp >= b.completed_end AND t.timestamp < NOW())
              )
            GROUP BY t.method, t.route, latency_bucket
         ),
         rolled_histogram AS (
            SELECT
                r.method,
                r.route,
                h.key AS latency_bucket,
                SUM(h.value::bigint)::bigint AS bucket_count
            FROM apm_rollups r
            CROSS JOIN boundaries b
            CROSS JOIN LATERAL jsonb_each_text(r.latency_histogram) h
            WHERE r.host_id = $1
              AND ($3::text IS NULL OR r.service_name = $3)
              AND r.bucket_start >= b.completed_start
              AND r.bucket_start < b.completed_end
            GROUP BY r.method, r.route, h.key
         ),
         histogram_parts AS (
            SELECT * FROM raw_histogram
            UNION ALL
            SELECT * FROM rolled_histogram
         ),
         histogram_counts AS (
            SELECT
                method,
                route,
                latency_bucket,
                SUM(bucket_count)::bigint AS bucket_count
            FROM histogram_parts
            GROUP BY method, route, latency_bucket
         ),
         histograms AS (
            SELECT
                method,
                route,
                jsonb_object_agg(latency_bucket, bucket_count) AS latency_histogram
            FROM histogram_counts
            GROUP BY method, route
         )
         SELECT
            s.method,
            s.route,
            s.request_count,
            s.duration_count,
            s.duration_sum_ms,
            s.max_duration_ms,
            s.error_count,
            s.client_error_count,
            COALESCE(h.latency_histogram, '{}'::jsonb) AS latency_histogram
         FROM stats s
         LEFT JOIN histograms h
           ON h.method IS NOT DISTINCT FROM s.method
          AND h.route IS NOT DISTINCT FROM s.route
         ORDER BY s.method, s.route`,
        [hostId, rangeSeconds, service]
    );

    return result.rows;
};

module.exports = {
    toNumber,
    LATENCY_AND_ERROR_COLUMNS,
    normalizeStats,
    percentileFromHistogram,
    calculateApdex,
    fetchLongRangeAggregates
};
