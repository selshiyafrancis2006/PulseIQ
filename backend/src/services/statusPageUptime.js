const db = require('../config/db');

const UPTIME_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

// Rounded down, so one failed check can never be shown as 100%.
const percentage = (up, total) =>
    total ? Math.floor((up * 10000) / total) / 100 : null;

// Daily uptime (UTC days, oldest first) from the hourly rollups. The rollup job
// runs once an hour, so the latest hours are read from the raw results instead.
// Maintenance checks are left out of both.
async function loadUptime(monitorIds, now = new Date()) {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const dates = Array.from({ length: UPTIME_DAYS }, (_, index) =>
        new Date(today - (UPTIME_DAYS - 1 - index) * DAY_MS).toISOString().slice(0, 10));

    if (!monitorIds.length) return new Map();

    const rawFrom = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    rawFrom.setUTCMinutes(0, 0, 0);

    const result = await db.query(
        `SELECT monitor_id,
                to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                SUM(total)::int AS total,
                SUM(up)::int AS up
         FROM (
            SELECT monitor_id, bucket_start AS at, total_checks AS total, up_checks AS up
            FROM monitor_rollups_1h
            WHERE monitor_id = ANY($1::int[])
              AND bucket_start >= $2 AND bucket_start < $3
            UNION ALL
            SELECT monitor_id, checked_at,
                   CASE WHEN in_maintenance THEN 0 ELSE 1 END,
                   CASE WHEN NOT in_maintenance AND status = 'UP' THEN 1 ELSE 0 END
            FROM monitor_results
            WHERE monitor_id = ANY($1::int[]) AND checked_at >= $3
         ) checks
         GROUP BY monitor_id, day`,
        [monitorIds, new Date(`${dates[0]}T00:00:00Z`), rawFrom]
    );

    const byMonitor = new Map(monitorIds.map(id => [id, new Map()]));
    for (const row of result.rows) byMonitor.get(row.monitor_id).set(row.day, row);

    return new Map([...byMonitor].map(([id, days]) => {
        let up = 0;
        let total = 0;
        const values = dates.map((date) => {
            const row = days.get(date);
            if (!row || !row.total) return null;
            up += row.up;
            total += row.total;
            return percentage(row.up, row.total);
        });

        return [id, { from: dates[0], percent: percentage(up, total), days: values }];
    }));
}

module.exports = { loadUptime, UPTIME_DAYS };
