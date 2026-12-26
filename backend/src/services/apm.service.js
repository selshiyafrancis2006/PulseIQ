const pool = require('../config/db');

const verifyHostOwnership = async (hostId, userId) => {

    const result = await pool.query(
        'SELECT id FROM hosts WHERE id = $1 AND user_id = $2',
        [hostId, userId]
    );

    return result.rows.length > 0;
};

// Column each sort option orders by. Values come from this map, never from
// the request, so the ORDER BY clause is not injectable.
const SORT_COLUMNS = {
    timestamp: 'timestamp',
    duration: 'duration_ms',
    status: 'status_code'
};

// WHERE fragments for each status filter ("error" is any 4xx or 5xx).
const STATUS_CONDITIONS = {
    '2xx': 'status_code >= 200 AND status_code < 300',
    '3xx': 'status_code >= 300 AND status_code < 400',
    '4xx': 'status_code >= 400 AND status_code < 500',
    '5xx': 'status_code >= 500',
    error: 'status_code >= 400'
};

// Builds the shared WHERE clause and its parameters (host_id is $1).
const buildTraceFilter = (hostId, { rangeSeconds, method, route, status, minDurationMs, service }) => {

    const params = [hostId, rangeSeconds];
    const conditions = [
        'host_id = $1',
        "timestamp >= NOW() - make_interval(secs => $2::double precision)"
    ];

    if (service) {
        params.push(service);
        conditions.push(`service_name = $${params.length}`);
    }

    if (method) {
        params.push(method);
        conditions.push(`method = $${params.length}`);
    }

    if (route) {
        params.push(route);
        conditions.push(`route = $${params.length}`);
    }

    if (status) {
        conditions.push(STATUS_CONDITIONS[status]);
    }

    if (minDurationMs !== null && minDurationMs !== undefined) {
        params.push(minDurationMs);
        conditions.push(`duration_ms >= $${params.length}`);
    }

    return { where: conditions.join(' AND '), params };
};

// One page of requests. Powers "latest", "slowest" (sort=duration) and
// "failing" (status=5xx or error) with the same filters.
const fetchTraces = async (hostId, options = {}) => {

    const {
        rangeSeconds = 3600,
        sort = 'timestamp',
        order = 'desc',
        page = 1,
        pageSize = 25
    } = options;

    const { where, params } = buildTraceFilter(hostId, { ...options, rangeSeconds });

    const direction = order === 'asc' ? 'ASC' : 'DESC';
    const sortColumn = SORT_COLUMNS[sort] || SORT_COLUMNS.timestamp;

    const [rows, count] = await Promise.all([
        pool.query(
            `SELECT id, method, route, status_code, duration_ms, timestamp, trace_id,
                    service_name, environment, service_version
             FROM traces
             WHERE ${where}
             ORDER BY ${sortColumn} ${direction} NULLS LAST, id DESC
             LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, pageSize, (page - 1) * pageSize]
        ),
        pool.query(`SELECT COUNT(*) AS total FROM traces WHERE ${where}`, params)
    ]);

    const total = Number(count.rows[0].total);

    return {
        items: rows.rows,
        page,
        page_size: pageSize,
        total,
        total_pages: Math.max(1, Math.ceil(total / pageSize))
    };
};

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

// Same cut-offs the APM alert rules use (see docs/APM.md): "degraded" is a
// breach of the default alert thresholds, "critical" matches critical severity.
const HEALTH_THRESHOLDS = {
    degraded: { errorRate: 5, p95Ms: 1000 },
    critical: { errorRate: 25, p95Ms: 5000 }
};

// healthy | degraded | critical, from a service's error rate (5xx %) and p95.
const classifyServiceHealth = ({ error_rate: errorRate, p95_duration_ms: p95 }) => {

    const rate = errorRate === null || errorRate === undefined ? 0 : Number(errorRate);
    const latency = p95 === null || p95 === undefined ? 0 : Number(p95);

    if (rate >= HEALTH_THRESHOLDS.critical.errorRate || latency >= HEALTH_THRESHOLDS.critical.p95Ms) {
        return 'critical';
    }

    if (rate > HEALTH_THRESHOLDS.degraded.errorRate || latency > HEALTH_THRESHOLDS.degraded.p95Ms) {
        return 'degraded';
    }

    return 'healthy';
};

// Per-service health over the range: one row per (host, service) that sent
// traces. With no hostId it covers every host the user owns, which is what the
// Service Health page needs. The service name is never trusted from the
// request here; ownership is enforced by the join on hosts.user_id.
// 24h and 7d services use completed five-minute rollups. Raw traces are read
// only for the partial bucket at the start of the range and the bucket still
// being filled, and for each service's newest trace (last seen, environment,
// version), which rollups do not store.
const fetchLongRangeServices = async (userId, { hostId = null, rangeSeconds }) => {
    const result = await pool.query(
        `WITH bounds AS (
            SELECT
                NOW() - make_interval(secs => $3::double precision) AS range_start,
                date_bin(
                    INTERVAL '5 minutes',
                    NOW() - make_interval(secs => $3::double precision),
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
         scoped_hosts AS (
            SELECT id, name
            FROM hosts
            WHERE user_id = $1
              AND ($2::int IS NULL OR id = $2)
         ),
         raw AS (
            SELECT
                t.host_id,
                t.service_name,
                COUNT(*)::bigint AS request_count,
                COUNT(t.duration_ms)::bigint AS duration_count,
                COALESCE(SUM(t.duration_ms), 0)::numeric AS duration_sum_ms,
                MAX(t.duration_ms) AS max_duration_ms,
                COUNT(*) FILTER (WHERE t.status_code >= 500)::bigint AS error_count,
                COUNT(*) FILTER (
                    WHERE t.status_code >= 400 AND t.status_code < 500
                )::bigint AS client_error_count
            FROM traces t
            JOIN scoped_hosts h ON h.id = t.host_id
            CROSS JOIN boundaries b
            WHERE (t.timestamp >= b.range_start AND t.timestamp < b.completed_start)
               OR (t.timestamp >= b.completed_end AND t.timestamp < NOW())
            GROUP BY t.host_id, t.service_name
         ),
         rolled AS (
            SELECT
                r.host_id,
                r.service_name,
                SUM(r.request_count)::bigint AS request_count,
                SUM(r.duration_count)::bigint AS duration_count,
                SUM(r.duration_sum_ms)::numeric AS duration_sum_ms,
                MAX(r.max_duration_ms) AS max_duration_ms,
                SUM(r.error_count)::bigint AS error_count,
                SUM(r.client_error_count)::bigint AS client_error_count
            FROM apm_rollups r
            JOIN scoped_hosts h ON h.id = r.host_id
            CROSS JOIN boundaries b
            WHERE r.bucket_start >= b.completed_start
              AND r.bucket_start < b.completed_end
            GROUP BY r.host_id, r.service_name
         ),
         combined AS (
            SELECT * FROM raw
            UNION ALL
            SELECT * FROM rolled
         ),
         stats AS (
            SELECT
                host_id,
                service_name,
                SUM(request_count)::bigint AS request_count,
                SUM(duration_count)::bigint AS duration_count,
                SUM(duration_sum_ms)::numeric AS duration_sum_ms,
                MAX(max_duration_ms) AS max_duration_ms,
                SUM(error_count)::bigint AS error_count,
                SUM(client_error_count)::bigint AS client_error_count
            FROM combined
            GROUP BY host_id, service_name
         ),
         raw_histogram AS (
            SELECT
                t.host_id,
                t.service_name,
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
            JOIN scoped_hosts h ON h.id = t.host_id
            CROSS JOIN boundaries b
            WHERE t.duration_ms IS NOT NULL
              AND (
                    (t.timestamp >= b.range_start AND t.timestamp < b.completed_start)
                    OR (t.timestamp >= b.completed_end AND t.timestamp < NOW())
              )
            GROUP BY t.host_id, t.service_name, latency_bucket
         ),
         rolled_histogram AS (
            SELECT
                r.host_id,
                r.service_name,
                e.key AS latency_bucket,
                SUM(e.value::bigint)::bigint AS bucket_count
            FROM apm_rollups r
            JOIN scoped_hosts h ON h.id = r.host_id
            CROSS JOIN boundaries b
            CROSS JOIN LATERAL jsonb_each_text(r.latency_histogram) e
            WHERE r.bucket_start >= b.completed_start
              AND r.bucket_start < b.completed_end
            GROUP BY r.host_id, r.service_name, e.key
         ),
         histogram_counts AS (
            SELECT host_id, service_name, latency_bucket,
                   SUM(bucket_count)::bigint AS bucket_count
            FROM (
                SELECT * FROM raw_histogram
                UNION ALL
                SELECT * FROM rolled_histogram
            ) parts
            GROUP BY host_id, service_name, latency_bucket
         ),
         histograms AS (
            SELECT host_id, service_name,
                   jsonb_object_agg(latency_bucket, bucket_count) AS latency_histogram
            FROM histogram_counts
            GROUP BY host_id, service_name
         )
         SELECT
            s.host_id,
            h.name AS host_name,
            s.service_name,
            s.request_count,
            s.duration_count,
            s.duration_sum_ms,
            s.max_duration_ms,
            s.error_count,
            s.client_error_count,
            COALESCE(g.latency_histogram, '{}'::jsonb) AS latency_histogram,
            latest.timestamp AS last_seen,
            latest.environment AS environment,
            latest.service_version AS latest_version
         FROM stats s
         JOIN scoped_hosts h ON h.id = s.host_id
         LEFT JOIN histograms g
           ON g.host_id = s.host_id
          AND g.service_name IS NOT DISTINCT FROM s.service_name
         LEFT JOIN LATERAL (
            SELECT t.timestamp, t.environment, t.service_version
            FROM traces t
            WHERE t.host_id = s.host_id
              AND t.service_name IS NOT DISTINCT FROM s.service_name
            ORDER BY t.timestamp DESC
            LIMIT 1
         ) latest ON true`,
        [userId, hostId, rangeSeconds]
    );

    const byErrorsThenLatency = (a, b) => {
        const aRate = a.error_rate ?? -1;
        const bRate = b.error_rate ?? -1;
        if (aRate !== bRate) return bRate - aRate;

        const aP95 = a.p95_duration_ms ?? -1;
        const bP95 = b.p95_duration_ms ?? -1;
        if (aP95 !== bP95) return bP95 - aP95;

        return String(a.service_name ?? '').localeCompare(String(b.service_name ?? ''));
    };

    return result.rows
        .map((row) => {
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
                client_error_count: toNumber(row.client_error_count) ?? 0,
                error_rate: requestCount
                    ? Number((100 * errorCount / requestCount).toFixed(2))
                    : null
            };

            return {
                host_id: row.host_id,
                host_name: row.host_name,
                service_name: row.service_name,
                environments: row.environment ? [row.environment] : [],
                version: row.latest_version,
                last_seen: row.last_seen,
                ...stats,
                throughput_rpm: Number(((requestCount / rangeSeconds) * 60).toFixed(2)),
                status: classifyServiceHealth(stats)
            };
        })
        .sort(byErrorsThenLatency);
};
const fetchServices = async (userId, { hostId = null, rangeSeconds = 3600 } = {}) => {
    if (rangeSeconds >= 24 * 60 * 60) {
        return fetchLongRangeServices(userId, { hostId, rangeSeconds });
    }

    const result = await pool.query(
        `SELECT
            t.host_id,
            h.name AS host_name,
            t.service_name,
            MAX(t.timestamp) AS last_seen,
            array_remove(array_agg(DISTINCT t.environment), NULL) AS environments,
            (array_agg(t.service_version ORDER BY t.timestamp DESC)
                FILTER (WHERE t.service_version IS NOT NULL))[1] AS latest_version,
            ${LATENCY_AND_ERROR_COLUMNS}
         FROM traces t
         JOIN hosts h ON h.id = t.host_id
         WHERE h.user_id = $1
           AND ($2::int IS NULL OR t.host_id = $2)
           AND t.timestamp >= NOW() - make_interval(secs => $3::double precision)
         GROUP BY t.host_id, h.name, t.service_name
         ORDER BY error_rate DESC NULLS LAST, p95_duration_ms DESC NULLS LAST, t.service_name`,
        [userId, hostId, rangeSeconds]
    );

    return result.rows.map((row) => {
        const stats = normalizeStats(row);

        return {
            host_id: row.host_id,
            host_name: row.host_name,
            service_name: row.service_name,
            environments: row.environments,
            version: row.latest_version,
            last_seen: row.last_seen,
            ...stats,
            throughput_rpm: Number(((stats.request_count / rangeSeconds) * 60).toFixed(2)),
            status: classifyServiceHealth(stats)
        };
    });
};

module.exports = {
    HEALTH_THRESHOLDS,
    LATENCY_AND_ERROR_COLUMNS,
    classifyServiceHealth,
    fetchServices,
    verifyHostOwnership,
    fetchTraces,
    fetchRouteSummary,
    fetchOverview,
    fetchTimeSeries,
    fetchRouteDetail
};