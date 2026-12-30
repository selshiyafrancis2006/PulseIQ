// Runs a background job on one backend instance at a time.
//
// Two things are needed: a session advisory lock, so runs never overlap (and
// the lock is freed by PostgreSQL if the instance dies), and a record of the
// last schedule tick, so an instance that fires a moment later does not repeat
// a run that has already finished.
const { sharedStateEnabled } = require('../config/sharedState');

// Advisory-lock namespace (first key of pg_try_advisory_lock).
const JOB_LOCK_NAMESPACE = 7400;
// A timer may fire a little before its boundary.
const EARLY_MS = 2000;

const running = new Set();

const tickOf = (periodMs, now) =>
    Math.floor((now + Math.min(EARLY_MS, periodMs / 10)) / periodMs);

async function claimAndRun(name, job, periodMs) {
    const lockDb = require('../config/jobLockDb');
    let client;

    try {
        client = await lockDb.connect();

        const { rows } = await client.query(
            'SELECT pg_try_advisory_lock($1, hashtext($2)) AS locked',
            [JOB_LOCK_NAMESPACE, name]
        );

        if (!rows[0].locked) {
            client.release();
            return null;
        }
    } catch (error) {
        console.error(`Could not lock job "${name}":`, error.message);
        client?.release(true);
        return null;
    }

    try {
        if (periodMs) {
            const claimed = await client.query(
                `INSERT INTO job_leases (job_name, last_slot)
                 VALUES ($1, $2)
                 ON CONFLICT (job_name) DO UPDATE SET last_slot = EXCLUDED.last_slot
                 WHERE job_leases.last_slot < EXCLUDED.last_slot
                 RETURNING job_name`,
                [name, tickOf(periodMs, Date.now())]
            );

            if (!claimed.rowCount) return null;
        }

        return await job();
    } finally {
        try {
            await client.query(
                'SELECT pg_advisory_unlock($1, hashtext($2))',
                [JOB_LOCK_NAMESPACE, name]
            );
            client.release();
        } catch {
            // Destroying the connection also drops the lock.
            client.release(true);
        }
    }
}

// periodMs is the schedule interval. Leave it out for startup runs.
// Resolves to null when another instance has the job.
function runExclusive(name, job, { periodMs } = {}) {
    if (!sharedStateEnabled()) return job();

    const run = claimAndRun(name, job, periodMs);
    running.add(run);
    run.finally(() => running.delete(run)).catch(() => {});

    return run;
}

// Used at shutdown.
function waitForJobs() {
    return Promise.allSettled([...running]);
}

module.exports = { runExclusive, waitForJobs, tickOf };
