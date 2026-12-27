const db = require('../config/db');

const DAYS = 7;

// Hourly average response time per monitor, oldest first, as [ISO time, ms].
// Hours without a successful measurement are left out, so the chart can break
// its line there.
async function loadResponseTimes(monitorIds) {
    if (!monitorIds.length) return new Map();

    const result = await db.query(
        `SELECT monitor_id, bucket_start, ROUND(avg_response_ms)::int AS ms
         FROM monitor_rollups_1h
         WHERE monitor_id = ANY($1::int[])
           AND bucket_start >= NOW() - ($2::int * INTERVAL '1 day')
           AND avg_response_ms IS NOT NULL
         ORDER BY monitor_id, bucket_start`,
        [monitorIds, DAYS]
    );

    const series = new Map(monitorIds.map(id => [id, []]));
    for (const row of result.rows) {
        series.get(row.monitor_id).push([row.bucket_start.toISOString(), row.ms]);
    }
    return series;
}

module.exports = { loadResponseTimes };
