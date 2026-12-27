const pool = require('../../config/db');
const { LATENCY_AND_ERROR_COLUMNS, calculateApdex, fetchLongRangeAggregates, normalizeStats, percentileFromHistogram, toNumber } = require('./stats');
const { fetchTimeSeries } = require('./overview');

// Per-route latency percentiles and error rate over the last `rangeSeconds`.
// Slowest routes (by p95) come first.
const fetchRouteSummary = async (hostId, rangeSeconds = 3600, rangeKey = '1h', service = null) => {

    if (rangeKey === '24h' || rangeKey === '7d') {
        const rows = await fetchLongRangeAggregates(hostId, rangeSeconds, service);

        return rows.map((row) => {
            const histogram = row.latency_histogram || {};
            const durationCount = toNumber(row.duration_count) || 0;
            const requestCount = toNumber(row.request_count) || 0;
            const errorCount = toNumber(row.error_count) || 0;

            return {
                method: row.method,
                route: row.route,
                request_count: requestCount,
                avg_duration_ms: durationCount
                    ? Number((toNumber(row.duration_sum_ms) / durationCount).toFixed(1))
                    : null,
                max_duration_ms: toNumber(row.max_duration_ms),
                p50_duration_ms: percentileFromHistogram(
                    histogram, durationCount, 0.50, toNumber(row.max_duration_ms)
                ),
                p95_duration_ms: percentileFromHistogram(
                    histogram, durationCount, 0.95, toNumber(row.max_duration_ms)
                ),
                p99_duration_ms: percentileFromHistogram(
                    histogram, durationCount, 0.99, toNumber(row.max_duration_ms)
                ),
                error_count: errorCount,
                client_error_count: toNumber(row.client_error_count),
                error_rate: requestCount
                    ? Number((100 * errorCount / requestCount).toFixed(2))
                    : null,
                apdex: calculateApdex(histogram, durationCount)
            };
        }).sort((a, b) =>
            (b.p95_duration_ms ?? -1) - (a.p95_duration_ms ?? -1) ||
            b.request_count - a.request_count
        );
    }

    const result = await pool.query(
        `SELECT
            method,
            route,
            ${LATENCY_AND_ERROR_COLUMNS}
         FROM traces
         WHERE host_id = $1
           AND timestamp >= NOW() - make_interval(secs => $2::double precision)
           AND ($3::text IS NULL OR service_name = $3)
         GROUP BY method, route
         ORDER BY p95_duration_ms DESC NULLS LAST, request_count DESC`,
        [hostId, rangeSeconds, service]
    );

    return result.rows.map((row) => ({
        method: row.method,
        route: row.route,
        ...normalizeStats(row)
    }));
};

const fetchLongRangeStatusCodes = async (hostId, method, route, rangeSeconds, service) => {
    const result = await pool.query(
        `WITH bounds AS (
            SELECT
                NOW() - make_interval(secs => $4::double precision) AS range_start,
                date_bin(
                    INTERVAL '5 minutes',
                    NOW() - make_interval(secs => $4::double precision),
                    TIMESTAMPTZ '2000-01-01 00:00:00+00'
                ) AS start_bucket,
                date_bin(
                    INTERVAL '5 minutes',
                    NOW(),
                    TIMESTAMPTZ '2000-01-01 00:00:00+00'
                ) AS current_bucket
         ),
         boundaries AS (
            SELECT range_start,
                CASE WHEN start_bucket = range_start
                     THEN start_bucket
                     ELSE start_bucket + INTERVAL '5 minutes'
                END AS completed_start,
                current_bucket AS completed_end
            FROM bounds
         ),
         raw_status AS (
            SELECT COALESCE(t.status_code::text, 'null') AS status_key,
                   COUNT(*)::bigint AS request_count
            FROM traces t
            CROSS JOIN boundaries b
            WHERE t.host_id = $1
              AND t.method = $2
              AND t.route = $3
              AND ($5::text IS NULL OR t.service_name = $5)
              AND (
                    (t.timestamp >= b.range_start AND t.timestamp < b.completed_start)
                    OR (t.timestamp >= b.completed_end AND t.timestamp < NOW())
              )
            GROUP BY 1
         ),
         rolled_status AS (
            SELECT s.key AS status_key,
                   SUM(s.value::bigint)::bigint AS request_count
            FROM apm_rollups r
            CROSS JOIN boundaries b
            CROSS JOIN LATERAL jsonb_each_text(r.status_code_counts) s
            WHERE r.host_id = $1
              AND r.method = $2
              AND r.route = $3
              AND ($5::text IS NULL OR r.service_name = $5)
              AND r.bucket_start >= b.completed_start
              AND r.bucket_start < b.completed_end
            GROUP BY s.key
         ),
         parts AS (
            SELECT * FROM raw_status
            UNION ALL
            SELECT * FROM rolled_status
         )
         SELECT status_key, SUM(request_count)::bigint AS request_count
         FROM parts
         GROUP BY status_key
         ORDER BY CASE WHEN status_key = 'null' THEN 1 ELSE 0 END,
                  CASE WHEN status_key = 'null' THEN NULL ELSE status_key::integer END`,
        [hostId, method, route, rangeSeconds, service]
    );

    return result.rows.map((row) => ({
        status_code: row.status_key === "null" ? null : Number(row.status_key),
        request_count: toNumber(row.request_count)
    }));
};

// Everything the route drill-down shows: stats, a status-code breakdown and
// the route's own time series.

const fetchRouteDetail = async (hostId, method, route, rangeSeconds, bucketSeconds, service = null) => {
    if (bucketSeconds === 900 || bucketSeconds === 3600) {
        const [rows, statuses, points] = await Promise.all([
            fetchLongRangeAggregates(hostId, rangeSeconds, service),
            fetchLongRangeStatusCodes(hostId, method, route, rangeSeconds, service),
            fetchTimeSeries(hostId, rangeSeconds, bucketSeconds, { method, route }, service)
        ]);

        const row = rows.find((item) => item.method === method && item.route === route);
        const histogram = row?.latency_histogram || {};
        const durationCount = toNumber(row?.duration_count) || 0;
        const requestCount = toNumber(row?.request_count) || 0;
        const errorCount = toNumber(row?.error_count) || 0;
        const maxDuration = toNumber(row?.max_duration_ms);

        const summary = {
            request_count: requestCount,
            avg_duration_ms: durationCount
                ? Number((toNumber(row.duration_sum_ms) / durationCount).toFixed(1))
                : null,
            max_duration_ms: maxDuration,
            p50_duration_ms: percentileFromHistogram(histogram, durationCount, 0.50, maxDuration),
            p95_duration_ms: percentileFromHistogram(histogram, durationCount, 0.95, maxDuration),
            p99_duration_ms: percentileFromHistogram(histogram, durationCount, 0.99, maxDuration),
            error_count: errorCount,
            client_error_count: toNumber(row?.client_error_count) ?? 0,
            error_rate: requestCount
                ? Number((100 * errorCount / requestCount).toFixed(2))
                : null
        };

        return {
            method,
            route,
            ...summary,
            throughput_rpm: Number(((requestCount / rangeSeconds) * 60).toFixed(2)),
            status_codes: statuses,
            points
        };
    }

    const [stats, statuses, points] = await Promise.all([
        pool.query(
            `SELECT ${LATENCY_AND_ERROR_COLUMNS}
             FROM traces
             WHERE host_id = $1
               AND method = $3
               AND route = $4
               AND timestamp >= NOW() - make_interval(secs => $2::double precision)
               AND ($5::text IS NULL OR service_name = $5)`,
            [hostId, rangeSeconds, method, route, service]
        ),
        pool.query(
            `SELECT status_code, COUNT(*) AS request_count
             FROM traces
             WHERE host_id = $1
               AND method = $3
               AND route = $4
               AND timestamp >= NOW() - make_interval(secs => $2::double precision)
               AND ($5::text IS NULL OR service_name = $5)
             GROUP BY status_code
             ORDER BY status_code NULLS LAST`,
            [hostId, rangeSeconds, method, route, service]
        ),
        fetchTimeSeries(hostId, rangeSeconds, bucketSeconds, { method, route }, service)
    ]);

    const summary = normalizeStats(stats.rows[0]);

    return {
        method,
        route,
        ...summary,
        throughput_rpm: Number(((summary.request_count / rangeSeconds) * 60).toFixed(2)),
        status_codes: statuses.rows.map((row) => ({
            status_code: row.status_code,
            request_count: toNumber(row.request_count)
        })),
        points
    };
};

module.exports = {
    fetchRouteSummary,
    fetchRouteDetail
};
