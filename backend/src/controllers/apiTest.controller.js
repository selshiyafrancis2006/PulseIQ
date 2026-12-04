const db = require('../config/db');
const { validateTest } = require('../services/apiTestRunner.service');
const {
    mergeSecrets,
    findSecretConflict,
    findPlainSecretWarnings
} = require('../services/apiTestSecrets.service');
const { acquireRunLock, executeAndStore } = require('../services/apiTestExecution.service');
const { RANGES, getTrend } = require('../services/apiTestTrends.service');

// Advisory-lock namespace (first key of pg_advisory_xact_lock).
const CREATE_LOCK_NAMESPACE = 7302;

const MAX_TESTS_PER_USER = (() => {
    const value = Number(process.env.API_TEST_MAX_PER_USER);
    return Number.isInteger(value) && value > 0 ? value : 50;
})();

const DEFAULT_RUN_PAGE_SIZE = 20;
const MAX_RUN_PAGE_SIZE = 100;

const INT4_MAX = 2147483647;

// Test IDs are 32-bit integers in the database; a larger value would make
// PostgreSQL fail with a 500 instead of a clean 400.
const validId = value =>
    typeof value === 'string' &&
    /^\d{1,10}$/.test(value) &&
    Number(value) > 0 &&
    Number(value) <= INT4_MAX;

const validRunCursor = value =>
    typeof value === 'string' &&
    /^\d{1,15}$/.test(value) &&
    Number.isSafeInteger(Number(value)) &&
    Number(value) > 0;

const SCHEDULE_COLUMNS = [
    'schedule_enabled', 'interval_seconds', 'notify_enabled', 'failure_threshold'
];

const TEST_COLUMNS = [
    'id', 'name', 'steps', 'secrets', 'created_at', 'updated_at',
    ...SCHEDULE_COLUMNS,
    'next_run_at', 'is_failing', 'consecutive_failures'
].join(', ');

const SCHEDULE_DEFAULTS = {
    schedule_enabled: false,
    interval_seconds: 300,
    notify_enabled: true,
    failure_threshold: 1
};

const isIntegerBetween = (value, min, max) =>
    Number.isInteger(value) && value >= min && value <= max;

// Returns an error message for the schedule settings that were sent, or null.
function validateSchedule(body) {
    for (const key of ['schedule_enabled', 'notify_enabled']) {
        if (body[key] !== undefined && typeof body[key] !== 'boolean') {
            return `${key} must be true or false`;
        }
    }

    if (
        body.interval_seconds !== undefined &&
        !isIntegerBetween(body.interval_seconds, 60, 86400)
    ) {
        return 'interval_seconds must be a whole number between 60 and 86400';
    }

    if (
        body.failure_threshold !== undefined &&
        !isIntegerBetween(body.failure_threshold, 1, 10)
    ) {
        return 'failure_threshold must be a whole number between 1 and 10';
    }

    return null;
}

const scheduleFrom = (body, current) => Object.fromEntries(
    SCHEDULE_COLUMNS.map(key => [key, body[key] === undefined ? current[key] : body[key]])
);

// Secrets never leave the server: clients only see their names.
function toPublic(row) {
    const { secrets, ...rest } = row;

    return {
        ...rest,
        secret_names: Object.keys(secrets || {}).sort(),
        warnings: findPlainSecretWarnings(row.steps)
    };
}

function validateDefinition(name, steps) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
        return 'name must be a non-empty string of at most 100 characters';
    }

    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 10) {
        return 'steps must contain between 1 and 10 steps';
    }

    let serializedSteps;
    try {
        serializedSteps = JSON.stringify(steps);
    } catch {
        return 'steps must be valid JSON data';
    }

    if (typeof serializedSteps !== 'string' ||
        Buffer.byteLength(serializedSteps, 'utf8') > 100 * 1024) {
        return 'steps definition must not exceed 100 KB';
    }

    return null;
}

// Validate definitions without executing any outbound requests.
function validateStepsOnly(steps) {
    try {
        validateTest({ steps });
    } catch (error) {
        error.code = 'INVALID_API_TEST';
        throw error;
    }
}

function sendKnownError(res, error, fallback) {
    if (error?.code === 'INVALID_API_TEST') {
        return res.status(400).json({ error: error.message });
    }

    if (error?.code === 'SECRETS_NOT_CONFIGURED') {
        return res.status(503).json({
            error: 'Secret variables are unavailable: encryption is not configured on the server'
        });
    }

    if (error?.code === 'API_TEST_LIMIT') {
        return res.status(409).json({ error: error.message });
    }

    return res.status(500).json({ error: fallback });
}

async function inTransaction(work) {
    const client = await db.connect();

    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try {
            await client.query('ROLLBACK');
        } catch {
            // The original error is the one worth reporting.
        }
        throw error;
    } finally {
        client.release();
    }
}

async function listApiTests(req, res) {
    try {
        const result = await db.query(
            `SELECT ${TEST_COLUMNS}
             FROM api_tests
             WHERE user_id = $1
             ORDER BY updated_at DESC`,
            [req.user.id]
        );

        return res.json(result.rows.map(toPublic));
    } catch {
        return res.status(500).json({ error: 'Failed to list API tests' });
    }
}

async function getApiTest(req, res) {
    if (!validId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid API test ID' });
    }

    try {
        const result = await db.query(
            `SELECT ${TEST_COLUMNS}
             FROM api_tests
             WHERE id = $1 AND user_id = $2`,
            [Number(req.params.id), req.user.id]
        );

        if (!result.rows.length) {
            return res.status(404).json({ error: 'API test not found' });
        }

        return res.json(toPublic(result.rows[0]));
    } catch {
        return res.status(500).json({ error: 'Failed to fetch API test' });
    }
}

async function createApiTest(req, res) {
    const { name, steps, secrets } = req.body || {};
    const validationError =
        validateDefinition(name, steps) || validateSchedule(req.body || {});

    if (validationError) {
        return res.status(400).json({ error: validationError });
    }

    try {
        // No outbound requests are made during validation.
        validateStepsOnly(steps);

        const storedSecrets = mergeSecrets({}, secrets, req.user.id);
        const conflict = findSecretConflict(steps, Object.keys(storedSecrets));

        if (conflict) {
            return res.status(400).json({ error: conflict });
        }

        const created = await inTransaction(async client => {
            // Serialise creates per user so the cap cannot be beaten by
            // two requests arriving together.
            await client.query(
                'SELECT pg_advisory_xact_lock($1, $2)',
                [CREATE_LOCK_NAMESPACE, req.user.id]
            );

            const count = await client.query(
                'SELECT COUNT(*)::int AS total FROM api_tests WHERE user_id = $1',
                [req.user.id]
            );

            if (count.rows[0].total >= MAX_TESTS_PER_USER) {
                const error = new Error(
                    `You can have at most ${MAX_TESTS_PER_USER} API tests. ` +
                    'Delete one before creating another.'
                );
                error.code = 'API_TEST_LIMIT';
                throw error;
            }

            const schedule = scheduleFrom(req.body || {}, SCHEDULE_DEFAULTS);

            return client.query(
                `INSERT INTO api_tests
                    (user_id, name, steps, secrets, schedule_enabled,
                     interval_seconds, notify_enabled, failure_threshold, next_run_at)
                 VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8,
                         CASE WHEN $5 THEN NOW() END)
                 RETURNING ${TEST_COLUMNS}`,
                [
                    req.user.id,
                    name.trim(),
                    JSON.stringify(steps),
                    JSON.stringify(storedSecrets),
                    ...SCHEDULE_COLUMNS.map(key => schedule[key])
                ]
            );
        });

        return res.status(201).json(toPublic(created.rows[0]));
    } catch (error) {
        return sendKnownError(res, error, 'Failed to create API test');
    }
}

async function updateApiTest(req, res) {
    if (!validId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid API test ID' });
    }

    const { name, steps, secrets } = req.body || {};

    if (
        [name, steps, secrets, ...SCHEDULE_COLUMNS.map(key => req.body?.[key])]
            .every(value => value === undefined)
    ) {
        return res.status(400).json({
            error: 'Provide a name, steps or secrets to update, or schedule settings'
        });
    }

    const scheduleError = validateSchedule(req.body);

    if (scheduleError) {
        return res.status(400).json({ error: scheduleError });
    }

    if (
        name !== undefined &&
        (typeof name !== 'string' || !name.trim() || name.trim().length > 100)
    ) {
        return res.status(400).json({
            error: 'name must be a non-empty string of at most 100 characters'
        });
    }

    if (steps !== undefined) {
        const definitionError = validateDefinition(
            name === undefined ? 'Existing API test' : name,
            steps
        );

        if (definitionError) {
            return res.status(400).json({ error: definitionError });
        }

        try {
            validateStepsOnly(steps);
        } catch (error) {
            return sendKnownError(res, error, 'Failed to validate API test');
        }
    }

    try {
        const updated = await inTransaction(async client => {
            const current = await client.query(
                `SELECT ${TEST_COLUMNS}
                 FROM api_tests
                 WHERE id = $1 AND user_id = $2
                 FOR UPDATE`,
                [Number(req.params.id), req.user.id]
            );

            if (!current.rows.length) {
                return null;
            }

            const existing = current.rows[0];
            const nextSecrets = mergeSecrets(existing.secrets, secrets, req.user.id);
            const conflict = findSecretConflict(
                steps === undefined ? existing.steps : steps,
                Object.keys(nextSecrets)
            );

            if (conflict) {
                const error = new Error(conflict);
                error.code = 'INVALID_API_TEST';
                throw error;
            }

            const schedule = scheduleFrom(req.body, existing);
            // Turning the schedule on or changing the interval runs soon.
            // Turning it off forgets the outage, so no stale alert follows.
            const reschedule =
                schedule.schedule_enabled !== existing.schedule_enabled ||
                schedule.interval_seconds !== existing.interval_seconds;

            return client.query(
                `UPDATE api_tests
                 SET name = $1,
                     steps = $2::jsonb,
                     secrets = $3::jsonb,
                     schedule_enabled = $6,
                     interval_seconds = $7,
                     notify_enabled = $8,
                     failure_threshold = $9,
                     next_run_at = CASE
                         WHEN NOT $6 THEN NULL
                         WHEN $10 THEN NOW()
                         ELSE next_run_at
                     END,
                     consecutive_failures = CASE WHEN $6 THEN consecutive_failures ELSE 0 END,
                     is_failing = $6 AND is_failing,
                     failure_notified = $6 AND failure_notified,
                     updated_at = NOW()
                 WHERE id = $4 AND user_id = $5
                 RETURNING ${TEST_COLUMNS}`,
                [
                    name === undefined ? existing.name : name.trim(),
                    JSON.stringify(steps === undefined ? existing.steps : steps),
                    JSON.stringify(nextSecrets),
                    existing.id,
                    req.user.id,
                    ...SCHEDULE_COLUMNS.map(key => schedule[key]),
                    reschedule
                ]
            );
        });

        if (!updated || !updated.rows.length) {
            return res.status(404).json({ error: 'API test not found' });
        }

        return res.json(toPublic(updated.rows[0]));
    } catch (error) {
        return sendKnownError(res, error, 'Failed to update API test');
    }
}

async function deleteApiTest(req, res) {
    if (!validId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid API test ID' });
    }

    try {
        const result = await db.query(
            'DELETE FROM api_tests WHERE id = $1 AND user_id = $2 RETURNING id',
            [Number(req.params.id), req.user.id]
        );

        if (!result.rows.length) {
            return res.status(404).json({ error: 'API test not found' });
        }

        return res.status(204).send();
    } catch {
        return res.status(500).json({ error: 'Failed to delete API test' });
    }
}

async function executeApiTest(req, res) {
    if (!validId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid API test ID' });
    }

    const testId = Number(req.params.id);
    let release = null;

    try {
        const testResult = await db.query(
            'SELECT id, steps, secrets FROM api_tests WHERE id = $1 AND user_id = $2',
            [testId, req.user.id]
        );

        if (!testResult.rows.length) {
            return res.status(404).json({ error: 'API test not found' });
        }

        release = await acquireRunLock(testId);

        if (!release) {
            return res.status(409).json({
                error: 'This test is already running. Wait for it to finish.'
            });
        }

        let outcome;

        try {
            outcome = await executeAndStore(testResult.rows[0], req.user.id, 'manual');
        } catch (error) {
            if (error?.code === 'API_TEST_SECRETS_UNREADABLE') {
                return res.status(500).json({ error: error.message });
            }

            if (
                error?.message?.startsWith('steps must') ||
                error?.message?.startsWith('Step ')
            ) {
                return res.status(400).json({ error: error.message });
            }

            throw error;
        }

        return res.status(200).json({
            ...outcome.run,
            failed_step: outcome.execution.failedStep
        });
    } catch {
        return res.status(500).json({ error: 'Failed to execute API test' });
    } finally {
        if (release) {
            await release();
        }
    }
}

// Newest first. `before` is the id of the last run already received; the
// response carries `next_cursor` (null on the last page).
async function listApiTestRuns(req, res) {
    if (!validId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid API test ID' });
    }

    const { limit: rawLimit, before } = req.query;
    let limit = DEFAULT_RUN_PAGE_SIZE;

    if (rawLimit !== undefined) {
        if (
            typeof rawLimit !== 'string' ||
            !/^\d{1,3}$/.test(rawLimit) ||
            Number(rawLimit) < 1 ||
            Number(rawLimit) > MAX_RUN_PAGE_SIZE
        ) {
            return res.status(400).json({
                error: `limit must be between 1 and ${MAX_RUN_PAGE_SIZE}`
            });
        }

        limit = Number(rawLimit);
    }

    if (before !== undefined && !validRunCursor(before)) {
        return res.status(400).json({ error: 'Invalid before cursor' });
    }

    try {
        const owner = await db.query(
            'SELECT id FROM api_tests WHERE id = $1 AND user_id = $2',
            [Number(req.params.id), req.user.id]
        );

        if (!owner.rows.length) {
            return res.status(404).json({ error: 'API test not found' });
        }

        const result = await db.query(
            `SELECT id, api_test_id, status, results,
                    started_at, finished_at, duration_ms, trigger_type
             FROM api_test_runs
             WHERE api_test_id = $1
               AND user_id = $2
               AND ($3::bigint IS NULL OR id < $3::bigint)
             ORDER BY id DESC
             LIMIT $4`,
            [
                Number(req.params.id),
                req.user.id,
                before === undefined ? null : before,
                limit + 1
            ]
        );

        const hasMore = result.rows.length > limit;
        const runs = hasMore ? result.rows.slice(0, limit) : result.rows;

        return res.json({
            runs,
            next_cursor: hasMore ? String(runs[runs.length - 1].id) : null
        });
    } catch {
        return res.status(500).json({ error: 'Failed to fetch API test history' });
    }
}

async function getApiTestTrend(req, res) {
    if (!validId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid API test ID' });
    }

    const range = req.query.range ?? '24h';

    if (typeof range !== 'string' || !Object.hasOwn(RANGES, range)) {
        return res.status(400).json({ error: 'range must be 24h, 7d or 30d' });
    }

    try {
        const owner = await db.query(
            'SELECT id FROM api_tests WHERE id = $1 AND user_id = $2',
            [Number(req.params.id), req.user.id]
        );

        if (!owner.rows.length) {
            return res.status(404).json({ error: 'API test not found' });
        }

        return res.json(await getTrend(owner.rows[0].id, range));
    } catch {
        return res.status(500).json({ error: 'Failed to fetch API test trend' });
    }
}

module.exports = {
    getApiTestTrend,
    listApiTests,
    getApiTest,
    createApiTest,
    updateApiTest,
    deleteApiTest,
    executeApiTest,
    listApiTestRuns
};
