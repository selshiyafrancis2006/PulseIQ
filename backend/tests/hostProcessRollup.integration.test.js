const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const {
    rollupAndCleanupHostProcesses
} = require('../src/services/hostProcessRollup.service');

let hostId;

function completedBucket(hoursAgo = 3) {
    const date = new Date();
    date.setUTCHours(date.getUTCHours() - hoursAgo, 0, 0, 0);
    return date;
}

async function insertSample({
    pid,
    collectedAt,
    cpu = 10,
    memoryMb = 100,
    startedAt = null,
    name = 'test-process'
}) {
    await pool.query(
        `INSERT INTO host_process_samples
            (host_id, collected_at, pid, name, cpu, memory_mb, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [hostId, collectedAt, pid, name, cpu, memoryMb, startedAt]
    );
}

beforeAll(async () => {
    await resetDb();

    await pool.query(
        'TRUNCATE host_process_rollups_1h, host_process_samples'
    );

    const user = await createUser();

    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: 'process-rollup-test-host' });

    expect(response.status).toBe(201);
    hostId = response.body.id;
});

afterAll(async () => {
    await pool.end();
});

describe('host process hourly rollups', () => {
    test('aggregates CPU and memory statistics and is idempotent', async () => {
        const bucket = completedBucket(3);
        const firstSeen = new Date(bucket.getTime() + 5 * 60 * 1000);
        const lastSeen = new Date(bucket.getTime() + 35 * 60 * 1000);
        const startedAt = new Date(Date.now() - 24 * 60 * 60 * 1000);

        await insertSample({
            pid: 91001,
            collectedAt: firstSeen,
            cpu: 10,
            memoryMb: 100,
            startedAt,
            name: 'worker.exe'
        });

        await insertSample({
            pid: 91001,
            collectedAt: lastSeen,
            cpu: 30,
            memoryMb: 200,
            startedAt,
            name: 'worker.exe'
        });

        const firstRun = await rollupAndCleanupHostProcesses();

        expect(firstRun.rolledUpRows).toBeGreaterThanOrEqual(1);

        const query = `
            SELECT
                avg_cpu,
                max_cpu,
                avg_memory_mb,
                max_memory_mb,
                sample_count,
                first_seen,
                last_seen
            FROM host_process_rollups_1h
            WHERE host_id = $1
              AND pid = $2
              AND bucket_start = $3
              AND started_at_key = $4
        `;

        const params = [hostId, 91001, bucket, startedAt];

        const first = await pool.query(query, params);

        expect(first.rows).toHaveLength(1);
        expect(Number(first.rows[0].avg_cpu)).toBeCloseTo(20, 5);
        expect(Number(first.rows[0].max_cpu)).toBe(30);
        expect(Number(first.rows[0].avg_memory_mb)).toBe(150);
        expect(first.rows[0].max_memory_mb).toBe(200);
        expect(first.rows[0].sample_count).toBe(2);
        expect(new Date(first.rows[0].first_seen).getTime())
            .toBe(firstSeen.getTime());
        expect(new Date(first.rows[0].last_seen).getTime())
            .toBe(lastSeen.getTime());

        await rollupAndCleanupHostProcesses();

        const second = await pool.query(query, params);

        expect(second.rows).toHaveLength(1);
        expect(second.rows[0].sample_count).toBe(2);
        expect(Number(second.rows[0].avg_cpu)).toBeCloseTo(20, 5);
    });

    test('does not roll up samples from the current UTC hour', async () => {
        const currentHour = new Date();
        currentHour.setUTCMinutes(0, 0, 0);

        // A minute ago, but never before this hour began.
        const collectedAt = new Date(
            Math.max(currentHour.getTime() + 1, Date.now() - 60 * 1000)
        );

        await insertSample({
            pid: 91002,
            collectedAt,
            cpu: 15,
            memoryMb: 120
        });

        await rollupAndCleanupHostProcesses();

        const rollup = await pool.query(
            `SELECT COUNT(*)::int AS count
             FROM host_process_rollups_1h
             WHERE host_id = $1
               AND pid = $2`,
            [hostId, 91002]
        );

        const raw = await pool.query(
            `SELECT COUNT(*)::int AS count
             FROM host_process_samples
             WHERE host_id = $1
               AND pid = $2`,
            [hostId, 91002]
        );

        expect(rollup.rows[0].count).toBe(0);
        expect(raw.rows[0].count).toBe(1);
        expect(collectedAt.getTime()).toBeGreaterThan(currentHour.getTime());
    });

    test('rolls up old raw samples before deleting them and keeps recent samples', async () => {
        const oldSample = new Date(Date.now() - 30 * 60 * 60 * 1000);
        const recentSample = new Date(Date.now() - 3 * 60 * 60 * 1000);

        await insertSample({
            pid: 91003,
            collectedAt: oldSample,
            cpu: 40,
            memoryMb: 400
        });

        await insertSample({
            pid: 91004,
            collectedAt: recentSample,
            cpu: 20,
            memoryMb: 200
        });

        await insertSample({
            pid: 91005,
            collectedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
            cpu: 15,
            memoryMb: 150
        });

        const result = await rollupAndCleanupHostProcesses();

        expect(result.rawDeleted).toBeGreaterThanOrEqual(1);

        const oldRaw = await pool.query(
            `SELECT COUNT(*)::int AS count
             FROM host_process_samples
             WHERE host_id = $1 AND pid = $2`,
            [hostId, 91003]
        );

        const recentRaw = await pool.query(
            `SELECT COUNT(*)::int AS count
             FROM host_process_samples
             WHERE host_id = $1 AND pid = $2`,
            [hostId, 91004]
        );

        const oldRollup = await pool.query(
            `SELECT sample_count
             FROM host_process_rollups_1h
             WHERE host_id = $1 AND pid = $2`,
            [hostId, 91003]
        );

        expect(oldRaw.rows[0].count).toBe(0);
        expect(recentRaw.rows[0].count).toBe(1);
        expect(oldRollup.rows).toHaveLength(1);
        expect(oldRollup.rows[0].sample_count).toBe(1);

        const boundaryRaw = await pool.query(
            `SELECT COUNT(*)::int AS count
             FROM host_process_samples
             WHERE host_id = $1 AND pid = $2`,
            [hostId, 91005]
        );

        expect(boundaryRaw.rows[0].count).toBe(1);
    });

    const rollupOf = async (pid) => (await pool.query(
        `SELECT sample_count, max_cpu FROM host_process_rollups_1h
         WHERE host_id = $1 AND pid = $2`,
        [hostId, pid]
    )).rows;

    test('cleanup removes whole hours only, so a rollup keeps every sample', async () => {
        // The hour that the 26-hour retention limit falls inside.
        const bucket = new Date(Date.now() - 26 * 60 * 60 * 1000);
        bucket.setUTCMinutes(0, 0, 0);

        await insertSample({ pid: 91008, collectedAt: bucket, cpu: 90 });
        await insertSample({
            pid: 91008,
            collectedAt: new Date(bucket.getTime() + 60 * 60 * 1000 - 1000),
            cpu: 10
        });

        await rollupAndCleanupHostProcesses();
        await rollupAndCleanupHostProcesses();

        expect(await rollupOf(91008)).toEqual([{ sample_count: 2, max_cpu: 90 }]);
    });

    test('late samples never shrink an existing rollup', async () => {
        const collectedAt = new Date(Date.now() - 40 * 60 * 60 * 1000);
        collectedAt.setUTCMinutes(10, 0, 0);

        await insertSample({ pid: 91009, collectedAt, cpu: 90 });
        await insertSample({
            pid: 91009,
            collectedAt: new Date(collectedAt.getTime() + 1000),
            cpu: 80
        });
        await rollupAndCleanupHostProcesses();

        await insertSample({
            pid: 91009,
            collectedAt: new Date(collectedAt.getTime() + 2000),
            cpu: 10
        });
        await rollupAndCleanupHostProcesses();

        expect(await rollupOf(91009)).toEqual([{ sample_count: 2, max_cpu: 90 }]);
    });

    test('deletes process events past the retention period', async () => {
        await pool.query(
            `INSERT INTO host_process_events
                (host_id, event_id, event_type, pid, name, occurred_at)
             VALUES
                ($1, gen_random_uuid(), 'PROCESS_STARTED', 1, 'old', NOW() - INTERVAL '31 days'),
                ($1, gen_random_uuid(), 'PROCESS_STARTED', 2, 'recent', NOW() - INTERVAL '8 days')`,
            [hostId]
        );

        const result = await rollupAndCleanupHostProcesses();
        const left = await pool.query(
            'SELECT name FROM host_process_events WHERE host_id = $1',
            [hostId]
        );

        expect(result.eventsDeleted).toBe(1);
        expect(left.rows).toEqual([{ name: 'recent' }]);
    });

    test('deletes hourly rollups older than 90 days', async () => {
        const oldBucket = completedBucket(24 * 91);
        const oldSeen = new Date(oldBucket.getTime() + 5 * 60 * 1000);

        await pool.query(
            `INSERT INTO host_process_rollups_1h (
                host_id,
                bucket_start,
                pid,
                started_at,
                started_at_key,
                name,
                avg_cpu,
                max_cpu,
                avg_memory_mb,
                max_memory_mb,
                sample_count,
                first_seen,
                last_seen
            )
            VALUES (
                $1, $2, $3, NULL, 'epoch'::timestamptz,
                'old-process', 10, 20, 100, 200, 1, $4, $4
            )`,
            [hostId, oldBucket, 91007, oldSeen]
        );

        await insertSample({
            pid: 91006,
            collectedAt: new Date(Date.now() - 3 * 60 * 60 * 1000)
        });

        const result = await rollupAndCleanupHostProcesses();

        expect(result.rollupsDeleted).toBeGreaterThanOrEqual(1);

        const oldRow = await pool.query(
            `SELECT COUNT(*)::int AS count
             FROM host_process_rollups_1h
             WHERE host_id = $1 AND pid = $2`,
            [hostId, 91007]
        );

        expect(oldRow.rows[0].count).toBe(0);
    });
});
