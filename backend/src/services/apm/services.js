const pool = require('../../config/db');
const { LATENCY_AND_ERROR_COLUMNS, normalizeStats, percentileFromHistogram, toNumber } = require('./stats');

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
    classifyServiceHealth,
    fetchServices
};
