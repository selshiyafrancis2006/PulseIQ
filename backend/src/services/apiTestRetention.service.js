const db = require('../config/db');
const { cleanupRunStats } = require('./apiTestTrends.service');

const intFromEnv = (name, fallback) => {
    const value = Number(process.env[name]);
    return Number.isInteger(value) && value > 0 ? value : fallback;
};

const RUN_RETENTION_DAYS = intFromEnv('API_TEST_RUN_RETENTION_DAYS', 30);
const MAX_RUNS_PER_TEST = intFromEnv('API_TEST_MAX_RUNS_PER_TEST', 200);

// Keeps only the newest runs of one test. Called after every run so a test
// that is run often cannot grow without limit between daily cleanups.
async function trimTestRuns(apiTestId, userId, client = db) {
    const result = await client.query(
        `DELETE FROM api_test_runs
         WHERE api_test_id = $1
           AND user_id = $2
           AND id NOT IN (
               SELECT id FROM api_test_runs
               WHERE api_test_id = $1 AND user_id = $2
               ORDER BY id DESC
               LIMIT $3
           )`,
        [apiTestId, userId, MAX_RUNS_PER_TEST]
    );

    return result.rowCount;
}

// Daily cleanup: drops runs past the retention window, then trims every test
// that is still over its per-test cap.
async function cleanupApiTestRuns() {
    const expired = await db.query(
        `DELETE FROM api_test_runs
         WHERE started_at < NOW() - make_interval(days => $1)`,
        [RUN_RETENTION_DAYS]
    );

    const trimmed = await db.query(
        `DELETE FROM api_test_runs r
         USING (
             SELECT id,
                    ROW_NUMBER() OVER (
                        PARTITION BY api_test_id ORDER BY id DESC
                    ) AS position
             FROM api_test_runs
         ) ranked
         WHERE r.id = ranked.id AND ranked.position > $1`,
        [MAX_RUNS_PER_TEST]
    );

    await cleanupRunStats();

    return { expired: expired.rowCount, trimmed: trimmed.rowCount };
}

module.exports = {
    RUN_RETENTION_DAYS,
    MAX_RUNS_PER_TEST,
    trimTestRuns,
    cleanupApiTestRuns
};
