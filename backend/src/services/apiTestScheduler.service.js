const db = require('../config/db');
const { notifyUser } = require('./notification.service');
const { isUserMuted } = require('./metricAlertNotification.service');
const { acquireRunLock, executeAndStore, saveRun } = require('./apiTestExecution.service');
const { buildApiTestEvent } = require('./apiTestEvents');

const configuredConcurrency = Number(process.env.API_TEST_SCHEDULER_CONCURRENCY);

// Each running test holds a database connection for its run lock, so this
// stays well below the pool size.
const MAX_CONCURRENT_RUNS =
    Number.isInteger(configuredConcurrency) &&
    configuredConcurrency >= 1 &&
    configuredConcurrency <= 5
        ? configuredConcurrency
        : 3;

// Claiming moves next_run_at forward in the same statement, so two server
// processes never pick up the same due run.
async function claimDueTests(limit) {
    const result = await db.query(
        `WITH due AS (
             SELECT id FROM api_tests
             WHERE schedule_enabled AND next_run_at <= NOW()
             ORDER BY next_run_at, id
             LIMIT $1
             FOR UPDATE SKIP LOCKED
         )
         UPDATE api_tests t
         SET next_run_at = NOW() + make_interval(secs => t.interval_seconds)
         FROM due
         WHERE t.id = due.id
         RETURNING t.id, t.user_id`,
        [limit]
    );

    return result.rows;
}

// A run that could not start (bad stored definition, unreadable secrets) is
// still recorded as failed, so a scheduled test never goes quietly silent.
function unrunnable(error) {
    const known =
        error.code === 'API_TEST_SECRETS_UNREADABLE' ||
        /^(steps must|Step \d+ )/.test(error.message || '');

    if (!known) return null;

    return {
        status: 'failed',
        durationMs: 0,
        results: [{
            step: 1,
            passed: false,
            assertions: [],
            durationMs: 0,
            errorType: 'CONFIGURATION',
            error: error.message
        }]
    };
}

// Notification state: failure_notified records that the user was told about
// the current outage. It only changes once a message is really delivered, so
// a muted or failed delivery is retried after the next scheduled run.
async function updateAlertState(testId, userId, run) {
    const passed = run.status === 'passed';

    // The test is re-read: it may have been edited while the run was going.
    const updated = await db.query(
        `UPDATE api_tests
         SET consecutive_failures = CASE WHEN $2 THEN 0 ELSE consecutive_failures + 1 END,
             is_failing = CASE
                 WHEN $2 THEN FALSE
                 ELSE is_failing OR consecutive_failures + 1 >= failure_threshold
             END
         WHERE id = $1 AND schedule_enabled
         RETURNING id, name, consecutive_failures, is_failing,
                   failure_notified, notify_enabled`,
        [testId, passed]
    );

    const test = updated.rows[0];
    if (!test || !test.notify_enabled) return;

    const sendFailure = test.is_failing && !test.failure_notified;
    const sendRecovery = passed && test.failure_notified;

    if (!sendFailure && !sendRecovery) return;

    // API tests are not monitors, so account-wide maintenance windows apply.
    if (await isUserMuted(userId)) return;

    const deliveries = await notifyUser(userId, buildApiTestEvent({
        recovered: sendRecovery,
        test,
        run,
        failures: test.consecutive_failures
    }));

    if (!deliveries.some(delivery => delivery.ok)) return;

    await db.query(
        'UPDATE api_tests SET failure_notified = $2 WHERE id = $1',
        [testId, sendFailure]
    );
}

async function runScheduledTest(testId, userId) {
    const release = await acquireRunLock(testId);

    // A manual run is in progress; this slot is skipped.
    if (!release) return null;

    try {
        const result = await db.query(
            `SELECT id, steps, secrets FROM api_tests
             WHERE id = $1 AND user_id = $2 AND schedule_enabled`,
            [testId, userId]
        );

        const test = result.rows[0];
        if (!test) return null;

        let run;

        try {
            ({ run } = await executeAndStore(test, userId, 'schedule'));
        } catch (error) {
            const execution = unrunnable(error);
            if (!execution) throw error;
            run = await saveRun(testId, userId, execution, new Date(), 'schedule');
        }

        await updateAlertState(testId, userId, run);
        return run;
    } finally {
        await release();
    }
}

const inFlight = new Set();

// Starts as many due tests as there are free slots. The returned promise
// settles when the runs started by this call have finished.
async function runDueApiTests() {
    const slots = MAX_CONCURRENT_RUNS - inFlight.size;
    if (slots <= 0) return 0;

    const claimed = await claimDueTests(slots);

    const runs = claimed.map(({ id, user_id: userId }) => {
        const task = runScheduledTest(id, userId)
            .catch(error => {
                console.error(`Scheduled API test failed (api_test_id: ${id}):`, error.message);
            })
            .finally(() => inFlight.delete(task));

        inFlight.add(task);
        return task;
    });

    await Promise.all(runs);
    return claimed.length;
}

module.exports = {
    MAX_CONCURRENT_RUNS,
    claimDueTests,
    runScheduledTest,
    runDueApiTests
};
