const pool = require('../../config/db');
const { LATENCY_AND_ERROR_COLUMNS, calculateApdex, fetchLongRangeAggregates, normalizeStats, percentileFromHistogram, toNumber } = require('./stats');

// Host-wide totals for the range. Percentiles cannot be rebuilt from the
// per-route rows, so they are computed over every request here.
const fetchOverview = async (hostId, rangeSeconds = 3600, rangeKey = '1h', service = null) => {

    if (rangeKey === '24h' || rangeKey === '7d') {
        const rows = await fetchLongRangeAggregates(hostId, rangeSeconds, service);

        const totals = {
            request_count: 0,
            duration_count: 0,
            duration_sum_ms: 0,
            max_duration_ms: null,
            error_count: 0,
            client_error_count: 0
        };
        const histogram = {};

        for (const row of rows) {
            totals.request_count += toNumber(row.request_count) || 0;
            totals.duration_count += toNumber(row.duration_count) || 0;
            totals.duration_sum_ms += toNumber(row.duration_sum_ms) || 0;
            totals.error_count += toNumber(row.error_count) || 0;
            totals.client_error_count += toNumber(row.client_error_count) || 0;

            const maxDuration = toNumber(row.max_duration_ms);
            if (maxDuration !== null) {
                totals.max_duration_ms = totals.max_duration_ms === null
                    ? maxDuration
                    : Math.max(totals.max_duration_ms, maxDuration);
            }

            for (const [bucket, count] of Object.entries(row.latency_histogram || {})) {
                histogram[bucket] = (histogram[bucket] || 0) + Number(count);
            }
        }

        const requestCount = totals.request_count;
        const durationCount = totals.duration_count;

        return {
            request_count: requestCount,
            avg_duration_ms: durationCount
                ? Number((totals.duration_sum_ms / durationCount).toFixed(1))
                : null,
            max_duration_ms: totals.max_duration_ms,
            p50_duration_ms: percentileFromHistogram(
                histogram, durationCount, 0.50, totals.max_duration_ms
            ),
            p95_duration_ms: percentileFromHistogram(
                histogram, durationCount, 0.95, totals.max_duration_ms
            ),
            p99_duration_ms: percentileFromHistogram(
                histogram, durationCount, 0.99, totals.max_duration_ms
            ),
            error_count: totals.error_count,
            client_error_count: totals.client_error_count,
            error_rate: requestCount
                ? Number((100 * totals.error_count / requestCount).toFixed(2))
                : null,
            apdex: calculateApdex(histogram, durationCount),
            throughput_rpm: Number(((requestCount / rangeSeconds) * 60).toFixed(6))
        };
    }

    const result = await pool.query(
        `SELECT ${LATENCY_AND_ERROR_COLUMNS}
         FROM traces
         WHERE host_id = $1
           AND timestamp >= NOW() - make_interval(secs => $2::double precision)
           AND ($3::text IS NULL OR service_name = $3)`,
        [hostId, rangeSeconds, service]
    );

    const stats = normalizeStats(result.rows[0]);

    return {
        ...stats,
        throughput_rpm: Number(((stats.request_count / rangeSeconds) * 60).toFixed(6))
    };
};

// Latency, throughput and error rate per fixed-width bucket (date_bin).
// Buckets with no traffic are kept (zero requests, null latency) so charts
// show a gap instead of joining the points either side of it.

const fetchLongRangeTimeSeries = async (
    hostId, rangeSeconds, bucketSeconds, route = null, service = null
) => {
    const { method = null, route: routePath = null } = route || {};

    const result = await pool.query(
        `WITH params AS (
            SELECT
                make_interval(secs => $3::double precision) AS width,
                TIMESTAMPTZ '2000-01-01 00:00:00+00' AS origin,
                NOW() - make_interval(secs => $2::double precision) AS range_start
         ),
         bounds AS (
            SELECT
                p.*,
                date_bin(p.width, p.range_start, p.origin) AS start_at,
                date_bin(p.width, NOW(), p.origin) AS end_at,
                date_bin(INTERVAL '5 minutes', p.range_start, p.origin) AS start_bucket,
                date_bin(INTERVAL '5 minutes', NOW(), p.origin) AS current_bucket
            FROM params p
         ),
         boundaries AS (
            SELECT *,
                CASE WHEN start_bucket = range_start
                     THEN start_bucket
                     ELSE start_bucket + INTERVAL '5 minutes'
                END AS completed_start
            FROM bounds
         ),
         buckets AS (
            SELECT generate_series(b.start_at, b.end_at, b.width) AS bucket
            FROM boundaries b
         ),
         raw_metrics AS (
            SELECT
                date_bin(b.width, t.timestamp, b.origin) AS bucket,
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
              AND ($4::text IS NULL OR t.method = $4)
              AND ($5::text IS NULL OR t.route = $5)
              AND ($6::text IS NULL OR t.service_name = $6)
              AND (
                    (t.timestamp >= b.range_start AND t.timestamp < b.completed_start)
                    OR (t.timestamp >= b.current_bucket AND t.timestamp < NOW())
              )
            GROUP BY 1
         ),
         rolled_metrics AS (
            SELECT
                date_bin(b.width, r.bucket_start, b.origin) AS bucket,
                SUM(r.request_count)::bigint AS request_count,
                SUM(r.duration_count)::bigint AS duration_count,
                SUM(r.duration_sum_ms)::numeric AS duration_sum_ms,
                MAX(r.max_duration_ms) AS max_duration_ms,
                SUM(r.error_count)::bigint AS error_count,
                SUM(r.client_error_count)::bigint AS client_error_count
            FROM apm_rollups r
            CROSS JOIN boundaries b
            WHERE r.host_id = $1
              AND ($4::text IS NULL OR r.method = $4)
              AND ($5::text IS NULL OR r.route = $5)
              AND ($6::text IS NULL OR r.service_name = $6)
              AND r.bucket_start >= b.completed_start
              AND r.bucket_start < b.current_bucket
            GROUP BY 1
         ),
         metric_parts AS (
            SELECT * FROM raw_metrics
            UNION ALL
            SELECT * FROM rolled_metrics
         ),
         metrics AS (
            SELECT
                bucket,
                SUM(request_count)::bigint AS request_count,
                SUM(duration_count)::bigint AS duration_count,
                SUM(duration_sum_ms)::numeric AS duration_sum_ms,
                MAX(max_duration_ms) AS max_duration_ms,
                SUM(error_count)::bigint AS error_count,
                SUM(client_error_count)::bigint AS client_error_count
            FROM metric_parts
            GROUP BY bucket
         ),
         raw_histogram AS (
            SELECT
                date_bin(b.width, t.timestamp, b.origin) AS bucket,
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
              AND ($4::text IS NULL OR t.method = $4)
              AND ($5::text IS NULL OR t.route = $5)
              AND ($6::text IS NULL OR t.service_name = $6)
              AND (
                    (t.timestamp >= b.range_start AND t.timestamp < b.completed_start)
                    OR (t.timestamp >= b.current_bucket AND t.timestamp < NOW())
              )
            GROUP BY 1, 2
         ),
         rolled_histogram AS (
            SELECT
                date_bin(b.width, r.bucket_start, b.origin) AS bucket,
                h.key AS latency_bucket,
                SUM(h.value::bigint)::bigint AS bucket_count
            FROM apm_rollups r
            CROSS JOIN boundaries b
            CROSS JOIN LATERAL jsonb_each_text(r.latency_histogram) h
            WHERE r.host_id = $1
              AND ($4::text IS NULL OR r.method = $4)
              AND ($5::text IS NULL OR r.route = $5)
              AND ($6::text IS NULL OR r.service_name = $6)
              AND r.bucket_start >= b.completed_start
              AND r.bucket_start < b.current_bucket
            GROUP BY 1, 2
         ),
         histogram_parts AS (
            SELECT * FROM raw_histogram
            UNION ALL
            SELECT * FROM rolled_histogram
         ),
         histogram_counts AS (
            SELECT bucket, latency_bucket, SUM(bucket_count)::bigint AS bucket_count
            FROM histogram_parts
            GROUP BY bucket, latency_bucket
         ),
         histograms AS (
            SELECT bucket,
                   jsonb_object_agg(latency_bucket, bucket_count) AS latency_histogram
            FROM histogram_counts
            GROUP BY bucket
         )
         SELECT
            b.bucket,
            COALESCE(m.request_count, 0) AS request_count,
            COALESCE(m.duration_count, 0) AS duration_count,
            m.duration_sum_ms,
            m.max_duration_ms,
            COALESCE(m.error_count, 0) AS error_count,
            COALESCE(m.client_error_count, 0) AS client_error_count,
            COALESCE(h.latency_histogram, '{}'::jsonb) AS latency_histogram
         FROM buckets b
         LEFT JOIN metrics m ON m.bucket = b.bucket
         LEFT JOIN histograms h ON h.bucket = b.bucket
         ORDER BY b.bucket`,
        [hostId, rangeSeconds, bucketSeconds, method, routePath, service]
    );

    return result.rows.map((row) => {
        const histogram = row.latency_histogram || {};
        const durationCount = toNumber(row.duration_count) || 0;
        const requestCount = toNumber(row.request_count) || 0;
        const errorCount = toNumber(row.error_count) || 0;
        const maxDuration = toNumber(row.max_duration_ms);

        const stats = {
            request_count: requestCount,
            avg_duration_ms: durationCount
                ? Number((toNumber(row.duration_sum_ms) / durationCount).toFixed(1))
                : null,
            max_duration_ms: maxDuration,
            p50_duration_ms: percentileFromHistogram(histogram, durationCount, 0.50, maxDuration),
            p95_duration_ms: percentileFromHistogram(histogram, durationCount, 0.95, maxDuration),
            p99_duration_ms: percentileFromHistogram(histogram, durationCount, 0.99, maxDuration),
            error_count: errorCount,
            client_error_count: toNumber(row.client_error_count),
            error_rate: requestCount
                ? Number((100 * errorCount / requestCount).toFixed(2))
                : null
        };

        return {
            bucket: row.bucket,
            ...stats,
            throughput_rpm: Number(((requestCount / bucketSeconds) * 60).toFixed(2))
        };
    });
};

// Long-range charts use completed five-minute rollups; short ranges retain raw traces.
const fetchTimeSeries = async (hostId, rangeSeconds, bucketSeconds, route = null, service = null) => {
    if (bucketSeconds === 900 || bucketSeconds === 3600) {
        return fetchLongRangeTimeSeries(
            hostId, rangeSeconds, bucketSeconds, route, service
        );
    }

    const { method = null, route: routePath = null } = route || {};

    const result = await pool.query(
        `WITH params AS (
            SELECT make_interval(secs => $3::double precision) AS width,
                   TIMESTAMPTZ '2000-01-01 00:00:00+00' AS origin
         ),
         bounds AS (
            SELECT date_bin(width, NOW() - make_interval(secs => $2::double precision), origin) AS start_at,
                   date_bin(width, NOW(), origin) AS end_at
            FROM params
         ),
         buckets AS (
            SELECT generate_series(b.start_at, b.end_at, p.width) AS bucket
            FROM bounds b, params p
         ),
         agg AS (
            SELECT date_bin(p.width, t.timestamp, p.origin) AS bucket,
                   ${LATENCY_AND_ERROR_COLUMNS}
            FROM traces t, params p, bounds b
            WHERE t.host_id = $1
              AND t.timestamp >= b.start_at
              AND ($4::text IS NULL OR t.method = $4)
              AND ($5::text IS NULL OR t.route = $5)
              AND ($6::text IS NULL OR t.service_name = $6)
            GROUP BY 1
         )
         SELECT buckets.bucket,
                COALESCE(agg.request_count, 0) AS request_count,
                agg.avg_duration_ms,
                agg.max_duration_ms,
                agg.p50_duration_ms,
                agg.p95_duration_ms,
                agg.p99_duration_ms,
                COALESCE(agg.error_count, 0) AS error_count,
                COALESCE(agg.client_error_count, 0) AS client_error_count,
                agg.error_rate
         FROM buckets
         LEFT JOIN agg ON agg.bucket = buckets.bucket
         ORDER BY buckets.bucket`,
        [hostId, rangeSeconds, bucketSeconds, method, routePath, service]
    );

    return result.rows.map((row) => {
        const stats = normalizeStats(row);
        return {
            bucket: row.bucket,
            ...stats,
            throughput_rpm: Number(((stats.request_count / bucketSeconds) * 60).toFixed(2))
        };
    });
};

module.exports = {
    fetchOverview,
    fetchTimeSeries
};
