const db = require('../config/db');

// Hourly totals are kept separately from run history, which is capped per
// test and would otherwise cover only a few hours of a frequent schedule.
const STATS_RETENTION_DAYS = 90;

const RANGES = {
    '24h': { hours: 24, bucket: 'hour' },
    '7d': { hours: 24 * 7, bucket: 'day' },
    '30d': { hours: 24 * 30, bucket: 'day' }
};

async function recordRunStats(testId, startedAt, status, durationMs) {
    await db.query(
        `INSERT INTO api_test_run_hourly
            (api_test_id, bucket, total_runs, passed_runs,
             duration_sum_ms, duration_max_ms)
         VALUES ($1, date_trunc('hour', $2::timestamptz, 'UTC'), 1, $3,
                 $4::integer, $4::integer)
         ON CONFLICT (api_test_id, bucket) DO UPDATE SET
             total_runs = api_test_run_hourly.total_runs + 1,
             passed_runs = api_test_run_hourly.passed_runs + EXCLUDED.passed_runs,
             duration_sum_ms =
                 api_test_run_hourly.duration_sum_ms + EXCLUDED.duration_sum_ms,
             duration_max_ms =
                 GREATEST(api_test_run_hourly.duration_max_ms, EXCLUDED.duration_max_ms)`,
        [testId, startedAt, status === 'passed' ? 1 : 0, Math.max(0, Math.round(durationMs || 0))]
    );
}

const percent = (passed, total) =>
    total ? Math.round((passed / total) * 1000) / 10 : null;

const average = (sum, total) => (total ? Math.round(sum / total) : null);

async function getTrend(testId, range) {
    const { hours, bucket } = RANGES[range];

    const result = await db.query(
        `SELECT date_trunc($2, bucket, 'UTC') AS period,
                SUM(total_runs)::int AS total,
                SUM(passed_runs)::int AS passed,
                SUM(duration_sum_ms)::float8 AS duration_sum,
                MAX(duration_max_ms)::int AS duration_max
         FROM api_test_run_hourly
         WHERE api_test_id = $1
           AND bucket >= date_trunc('hour', NOW(), 'UTC') - make_interval(hours => $3)
         GROUP BY period
         ORDER BY period`,
        [testId, bucket, hours - 1]
    );

    let total = 0;
    let passed = 0;
    let durationSum = 0;

    const points = result.rows.map(row => {
        total += row.total;
        passed += row.passed;
        durationSum += row.duration_sum;

        return {
            start: row.period,
            total: row.total,
            passed: row.passed,
            pass_rate: percent(row.passed, row.total),
            avg_duration_ms: average(row.duration_sum, row.total),
            max_duration_ms: row.duration_max
        };
    });

    return {
        range,
        bucket,
        total_runs: total,
        passed_runs: passed,
        pass_rate: percent(passed, total),
        avg_duration_ms: average(durationSum, total),
        points
    };
}

async function cleanupRunStats() {
    const result = await db.query(
        `DELETE FROM api_test_run_hourly
         WHERE bucket < NOW() - make_interval(days => $1)`,
        [STATS_RETENTION_DAYS]
    );

    return result.rowCount;
}

module.exports = { RANGES, recordRunStats, getTrend, cleanupRunStats };
