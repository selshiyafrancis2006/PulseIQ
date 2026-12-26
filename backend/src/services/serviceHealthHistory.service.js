// Stored history for the Service Health timelines, split into the range's
// buckets. Each loader returns a Map of target -> Map of bucket index
// (0 = oldest) -> { good, total }, leaving out buckets with nothing recorded.
// Time inside a maintenance window is not counted.
const db = require('../config/db');
const {
    LATENCY_AND_ERROR_COLUMNS,
    classifyServiceHealth
} = require('./apm.service');
const { apmStatus } = require('../utils/serviceHealthStatus');

// Which bucket of the range a timestamp falls in. $2 is the start of the
// range. `count` and `bucketMs` come from the fixed RANGES table.
const bucketSql = (column, { count, bucketMs }) =>
    `LEAST(${count - 1}, FLOOR(EXTRACT(EPOCH FROM (${column} - $2::timestamptz)) / ${bucketMs / 1000}))::int`;

function add(map, key, hour, bucket) {
    if (!map.has(key)) map.set(key, new Map());
    map.get(key).set(hour, bucket);
}

// Good = passing checks, the same figure as monitor uptime.
async function loadMonitorHistory(userId, range) {
    const { start, end } = range;
    const result = await db.query(
        `SELECT
             r.monitor_id,
             ${bucketSql('r.checked_at', range)} AS hour,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE r.status = 'UP')::int AS good
         FROM monitor_results r
         JOIN monitors m ON m.id = r.monitor_id AND m.user_id = $1
         WHERE r.checked_at >= $2
           AND r.checked_at <= $3
           AND NOT r.in_maintenance
         GROUP BY 1, 2`,
        [userId, start, end]
    );
    const history = new Map();

    for (const row of result.rows) {
        add(history, row.monitor_id, row.hour, { good: row.good, total: row.total });
    }

    return history;
}

// Good = requests without a 5xx. The hour's status comes from the same rule as
// the current status, so it also reflects latency.
async function loadApmHistory(userId, range) {
    const { start, end } = range;
    const result = await db.query(
        `SELECT
             t.host_id,
             t.service_name,
             ${bucketSql('t.timestamp', range)} AS hour,
             ${LATENCY_AND_ERROR_COLUMNS}
         FROM traces t
         JOIN hosts h ON h.id = t.host_id AND h.user_id = $1
         WHERE t.timestamp >= $2
           AND t.timestamp <= $3
           AND NOT EXISTS (
               SELECT 1
               FROM maintenance_windows w
               WHERE w.user_id = $1
                 AND w.monitor_id IS NULL
                 AND (w.host_id IS NULL OR w.host_id = t.host_id)
                 AND t.timestamp >= w.starts_at
                 AND t.timestamp < w.ends_at
           )
         GROUP BY 1, 2, 3`,
        [userId, start, end]
    );
    const history = new Map();

    for (const row of result.rows) {
        const total = Number(row.request_count);

        add(history, `apm:${row.host_id}:${row.service_name}`, row.hour, {
            good: total - Number(row.error_count),
            total,
            status: apmStatus(classifyServiceHealth(row), false)
        });
    }

    return history;
}

// Counted per minute. A minute is up if a metric sample was collected in it,
// down if a recorded "host offline" outage covers it, and otherwise unknown.
// Raw samples are pruned after a few days, so 5-minute rollups fill in older
// minutes.
async function loadHostHistory(userId, { start, end, count, bucketMs }) {
    const minutes = (count * bucketMs) / 60000;
    const perBucket = bucketMs / 60000;
    const result = await db.query(
        `WITH own AS (
             SELECT id FROM hosts WHERE user_id = $1
         ),
         samples AS (
             SELECT
                 s.host_id,
                 FLOOR(EXTRACT(EPOCH FROM (
                     COALESCE(s.collected_at, s.timestamp)
                 )) / 60)::bigint AS minute
             FROM metrics s
             JOIN own ON own.id = s.host_id
             WHERE FLOOR(EXTRACT(EPOCH FROM (
                 COALESCE(s.collected_at, s.timestamp)
             )) / 60)::bigint >= FLOOR(EXTRACT(EPOCH FROM $2::timestamptz) / 60)::bigint
               AND FLOOR(EXTRACT(EPOCH FROM (
                 COALESCE(s.collected_at, s.timestamp)
             )) / 60)::bigint < FLOOR(EXTRACT(EPOCH FROM $2::timestamptz) / 60)::bigint + ${minutes}
             UNION
             SELECT
                 b.host_id,
                 FLOOR(EXTRACT(EPOCH FROM (
                     b.bucket_start + g.offset_minute * INTERVAL '1 minute'
                 )) / 60)::bigint AS minute
             FROM metric_rollups_5m b
             JOIN own ON own.id = b.host_id
             CROSS JOIN LATERAL generate_series(0, 4) AS g(offset_minute)
             WHERE (
                 COALESCE(b.minute_mask, 0) & (1 << g.offset_minute)
             ) <> 0
               AND FLOOR(EXTRACT(EPOCH FROM (
                   b.bucket_start + g.offset_minute * INTERVAL '1 minute'
               )) / 60)::bigint >= FLOOR(EXTRACT(EPOCH FROM $2::timestamptz) / 60)::bigint
               AND FLOOR(EXTRACT(EPOCH FROM (
                   b.bucket_start + g.offset_minute * INTERVAL '1 minute'
               )) / 60)::bigint < FLOOR(EXTRACT(EPOCH FROM $2::timestamptz) / 60)::bigint + ${minutes}
         ),
         outages AS (
             SELECT
                 o.host_id,
                 o.timestamp AS began,
                 COALESCE(o.resolved_at, (
                     SELECT MIN(r.timestamp)
                     FROM alerts r
                     WHERE r.host_id = o.host_id
                       AND r.metric_name = 'host_recovered'
                       AND r.timestamp > o.timestamp
                 ), $3::timestamptz) AS ended
             FROM alerts o
             JOIN own ON own.id = o.host_id
             WHERE o.metric_name = 'host_offline'
               AND o.timestamp <= $3
         ),
         minutes AS (
             SELECT
                 own.id AS host_id,
                 g.minute,
                 FLOOR(EXTRACT(EPOCH FROM $2::timestamptz) / 60)::bigint
                     + g.minute AS minute_key,
                 $2::timestamptz + g.minute * INTERVAL '1 minute' AS at
             FROM own
             CROSS JOIN generate_series(0, ${minutes - 1}) AS g(minute)
         ),
         counted AS (
             SELECT
                 m.host_id,
                 m.minute / ${perBucket} AS hour,
                 s.minute IS NOT NULL AS up,
                 s.minute IS NULL AND EXISTS (
                     SELECT 1 FROM outages o
                     WHERE o.host_id = m.host_id
                       AND m.at >= o.began
                       AND m.at < o.ended
                 ) AS down
             FROM minutes m
             LEFT JOIN samples s
               ON s.host_id = m.host_id AND s.minute = m.minute_key
             WHERE NOT EXISTS (
                 SELECT 1
                 FROM maintenance_windows w
                 WHERE w.user_id = $1
                   AND w.monitor_id IS NULL
                   AND (w.host_id IS NULL OR w.host_id = m.host_id)
                   AND m.at >= w.starts_at
                   AND m.at < w.ends_at
             )
         )
         SELECT
             host_id,
             hour,
             COUNT(*) FILTER (WHERE up)::int AS good,
             COUNT(*) FILTER (WHERE up OR down)::int AS total
         FROM counted
         GROUP BY host_id, hour
         HAVING COUNT(*) FILTER (WHERE up OR down) > 0`,
        [userId, start, end]
    );
    const history = new Map();

    for (const row of result.rows) {
        add(history, row.host_id, row.hour, { good: row.good, total: row.total });
    }

    return history;
}

module.exports = {
    loadMonitorHistory,
    loadApmHistory,
    loadHostHistory
};
