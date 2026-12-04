const db = require('../config/db');
const lockDb = require('../config/apiTestLockDb');
const { runApiTest } = require('./apiTestRunner.service');
const { decryptSecrets } = require('./apiTestSecrets.service');
const { trimTestRuns } = require('./apiTestRetention.service');
const { recordRunStats } = require('./apiTestTrends.service');

// Advisory-lock namespace (first key of pg_advisory_lock).
const RUN_LOCK_NAMESPACE = 7301;

// Only one run of a test may be in progress at a time, across all server
// processes. A session-level advisory lock is held on its own connection and
// is released automatically if the process dies.
async function acquireRunLock(testId) {
    const client = await lockDb.connect();

    try {
        const result = await client.query(
            'SELECT pg_try_advisory_lock($1, $2) AS locked',
            [RUN_LOCK_NAMESPACE, testId]
        );

        if (!result.rows[0].locked) {
            client.release();
            return null;
        }
    } catch (error) {
        client.release(true);
        throw error;
    }

    return async function releaseRunLock() {
        try {
            await client.query(
                'SELECT pg_advisory_unlock($1, $2)',
                [RUN_LOCK_NAMESPACE, testId]
            );
            client.release();
        } catch {
            // Destroying the connection also drops the lock.
            client.release(true);
        }
    };
}

function loadSecrets(test, userId) {
    try {
        return decryptSecrets(test.secrets, userId);
    } catch {
        const error = new Error(
            'Secret variables could not be decrypted. Check the server encryption key.'
        );
        error.code = 'API_TEST_SECRETS_UNREADABLE';
        throw error;
    }
}

async function saveRun(testId, userId, execution, startedAt, trigger) {
    const saved = await db.query(
        `INSERT INTO api_test_runs
            (api_test_id, user_id, status, results,
             started_at, finished_at, duration_ms, trigger_type)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)
         RETURNING id, api_test_id, status, results,
                   started_at, finished_at, duration_ms, trigger_type`,
        [
            testId,
            userId,
            execution.status,
            JSON.stringify(execution.results),
            startedAt,
            new Date(),
            execution.durationMs,
            trigger
        ]
    );

    // Best effort: neither may fail a run that already happened.
    try {
        await recordRunStats(testId, startedAt, execution.status, execution.durationMs);
    } catch (error) {
        console.error('API test statistics update failed:', error.message);
    }

    try {
        await trimTestRuns(testId, userId);
    } catch (error) {
        console.error('API test run trim failed:', error.message);
    }

    return saved.rows[0];
}

// The caller must hold the run lock.
async function executeAndStore(test, userId, trigger) {
    const secrets = loadSecrets(test, userId);
    const startedAt = new Date();
    const execution = await runApiTest(test, { secrets });
    const run = await saveRun(test.id, userId, execution, startedAt, trigger);

    return { run, execution };
}

module.exports = { acquireRunLock, executeAndStore, saveRun };
