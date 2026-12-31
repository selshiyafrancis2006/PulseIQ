const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

let owner;
let other;

const registerHost = async (user, name) => {
    const res = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name });

    expect(res.status).toBe(201);

    return { id: res.body.id, apiKey: res.body.api_key };
};

const readProcessHistory = (id, query = '', user = owner) =>
    request(app)
        .get(`/api/hosts/${id}/processes/history${query}`)
        .set(authHeader(user.token));
const readProcessSparklines = (id, user = owner, query = '') =>
    request(app)
        .get(`/api/hosts/${id}/processes/sparklines${query}`)
        .set(authHeader(user.token));
beforeAll(async () => {
    await resetDb();
    await pool.query('TRUNCATE host_process_events, host_process_samples, host_processes');
    owner = await createUser();
    other = await createUser();

    await registerHost(owner, 'proc-host');
});

afterAll(async () => {
    await pool.end();
});

describe('GET /api/hosts/:id/processes/sparklines', () => {
    test('covers the whole hour with averaged, chronological points per PID', async () => {
        const host = await registerHost(owner, 'sparkline-host');

        await pool.query(
            `INSERT INTO host_process_samples
                (host_id, collected_at, pid, name, cpu, memory_mb)
             SELECT
                $1,
                NOW() - ((16 - n) * INTERVAL '1 minute'),
                101,
                'worker',
                n::DOUBLE PRECISION,
                (n * 10)::INTEGER
             FROM generate_series(1, 15) AS n`,
            [host.id]
        );

        await pool.query(
            `INSERT INTO host_process_samples
                (host_id, collected_at, pid, name, cpu, memory_mb)
             VALUES ($1, NOW() - INTERVAL '5 minutes', 202, 'api', 7.5, 80)`,
            [host.id]
        );

        const res = await readProcessSparklines(host.id);

        expect(res.status).toBe(200);
        expect(res.body.host_id).toBe(host.id);
        expect(res.body.range).toBe('1h');
        expect(res.body.sparklines).toHaveLength(2);

        const worker = res.body.sparklines.find((item) => item.pid === '101' || item.pid === 101);
        expect(worker).toBeDefined();
        // 15 samples a minute apart, averaged into 2 minute points: the whole
        // span is kept, not just the newest 12 samples.
        expect(worker.samples.length).toBeGreaterThanOrEqual(8);
        expect(worker.samples.length).toBeLessThanOrEqual(9);
        expect(worker.samples[0].cpu).toBeLessThanOrEqual(2);
        expect(worker.samples[worker.samples.length - 1].cpu).toBeGreaterThanOrEqual(14);

        const timestamps = worker.samples.map(
            (sample) => new Date(sample.timestamp).getTime()
        );
        expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
    });

    test('reaches back across a longer range and rejects unknown ranges', async () => {
        const host = await registerHost(owner, 'sparkline-range-host');

        await pool.query(
            `INSERT INTO host_process_samples
                (host_id, collected_at, pid, name, cpu, memory_mb)
             VALUES
                ($1, NOW() - INTERVAL '5 hours', 303, 'batch', 10, 100),
                ($1, NOW() - INTERVAL '10 minutes', 303, 'batch', 20, 110)`,
            [host.id]
        );

        const hour = await readProcessSparklines(host.id);
        expect(hour.body.sparklines[0].samples).toHaveLength(1);

        const sixHours = await readProcessSparklines(host.id, owner, '?range=6h');

        expect(sixHours.status).toBe(200);
        expect(sixHours.body.range).toBe('6h');
        expect(sixHours.body.sparklines[0].samples).toHaveLength(2);

        const invalid = await readProcessSparklines(host.id, owner, '?range=7d');

        expect(invalid.status).toBe(400);
    });

    test('returns an empty sparkline list when no recent samples exist', async () => {
        const host = await registerHost(owner, 'empty-sparkline-host');

        const res = await readProcessSparklines(host.id);

        expect(res.status).toBe(200);
        expect(res.body.sparklines).toEqual([]);
    });

    test('enforces host ownership, host existence, and authentication', async () => {
        const host = await registerHost(owner, 'private-sparkline-host');

        expect((await readProcessSparklines(host.id, other)).status).toBe(404);
        expect((await readProcessSparklines(999999)).status).toBe(404);

        expect(
            (await request(app).get(
                `/api/hosts/${host.id}/processes/sparklines`
            )).status
        ).toBe(401);
    });
});
describe('GET /api/hosts/:id/processes/events', () => {
    test('returns lifecycle events newest first', async () => {
        const host = await registerHost(owner, 'process-events-host');

        await pool.query(
            `INSERT INTO host_process_events
                (host_id, event_id, event_type, pid, name, occurred_at)
             VALUES
                ($1, 'a1234567-1234-4234-8234-123456789abc',
                    'PROCESS_STARTED', 101, 'worker.exe', NOW() - INTERVAL '5 minutes'),
                ($1, 'b1234567-1234-4234-8234-123456789abc',
                    'PROCESS_EXITED', 202, 'chrome.exe', NOW() - INTERVAL '1 minute')`,
            [host.id]
        );

        const res = await request(app)
            .get(`/api/hosts/${host.id}/processes/events`)
            .set(authHeader(owner.token));

        expect(res.status).toBe(200);
        expect(res.body.host_id).toBe(host.id);
        expect(res.body.range).toBe('24h');
        expect(res.body.events).toHaveLength(2);
        expect(res.body.events[0]).toMatchObject({
            event_type: 'PROCESS_EXITED',
            pid: '202',
            name: 'chrome.exe'
        });
        expect(res.body.events[1]).toMatchObject({
            event_type: 'PROCESS_STARTED',
            pid: '101',
            name: 'worker.exe'
        });
    });

    test('supports all ranges and custom event limits', async () => {
        const host = await registerHost(owner, 'process-events-range-host');

        for (const range of ['1h', '6h', '24h', '7d']) {
            const res = await request(app)
                .get(`/api/hosts/${host.id}/processes/events?range=${range}`)
                .set(authHeader(owner.token));

            expect(res.status).toBe(200);
            expect(res.body.range).toBe(range);
            expect(res.body.events).toEqual([]);
        }

        const limited = await request(app)
            .get(`/api/hosts/${host.id}/processes/events?limit=5`)
            .set(authHeader(owner.token));

        expect(limited.status).toBe(200);
        expect(limited.body.events).toEqual([]);
    });

    test('rejects invalid ranges and limits', async () => {
        const host = await registerHost(owner, 'process-events-validation-host');
        const base = `/api/hosts/${host.id}/processes/events`;

        for (const query of [
            '?range=30d',
            '?limit=0',
            '?limit=501',
            '?limit=-1',
            '?limit=1.5',
            '?limit=abc'
        ]) {
            const res = await request(app)
                .get(base + query)
                .set(authHeader(owner.token));

            expect(res.status).toBe(400);
        }
    });

    test('enforces host ownership, existence, and authentication', async () => {
        const host = await registerHost(owner, 'private-process-events-host');
        const url = `/api/hosts/${host.id}/processes/events`;

        expect(
            (await request(app).get(url).set(authHeader(other.token))).status
        ).toBe(404);

        expect(
            (await request(app)
                .get('/api/hosts/999999/processes/events')
                .set(authHeader(owner.token))).status
        ).toBe(404);

        expect((await request(app).get(url)).status).toBe(401);
    });
});
describe('GET /api/hosts/:id/processes/history', () => {
    test('returns recent raw history with the default 1h range', async () => {
        const host = await registerHost(owner, 'history-default-host');

        await pool.query(
            `INSERT INTO host_process_samples
                (host_id, collected_at, pid, name, cpu, memory_mb)
             VALUES
                ($1, NOW() - INTERVAL '5 minutes', 101, 'node', 12.5, 120),
                ($1, NOW() - INTERVAL '3 minutes', 202, 'chrome', 25, 350)`,
            [host.id]
        );

        const res = await readProcessHistory(host.id);

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
            host_id: host.id,
            range: '1h',
            pid: null
        });
        expect(res.body.samples).toHaveLength(2);
        expect(res.body.samples[0]).toMatchObject({
            cpu: 12.5,
            memory: 120,
            source: 'raw',
            sample_count: 1
        });
        expect(res.body.samples[0]).toHaveProperty('timestamp');
    });

    test('supports all documented history ranges', async () => {
        const host = await registerHost(owner, 'history-ranges-host');

        for (const range of ['1h', '6h', '24h', '7d']) {
            const res = await readProcessHistory(host.id, '?range=' + range);
            expect(res.status).toBe(200);
            expect(res.body.range).toBe(range);
            expect(res.body.samples).toEqual([]);
        }
    });

    test('filters raw history by PID', async () => {
        const host = await registerHost(owner, 'history-pid-host');

        await pool.query(
            `INSERT INTO host_process_samples
                (host_id, collected_at, pid, name, cpu, memory_mb)
             VALUES
                ($1, NOW() - INTERVAL '2 minutes', 101, 'node', 10, 100),
                ($1, NOW() - INTERVAL '1 minute', 202, 'chrome', 20, 200)`,
            [host.id]
        );

        const res = await readProcessHistory(host.id, '?pid=202');

        expect(res.status).toBe(200);
        expect(res.body.pid).toBe(202);
        expect(res.body.samples).toHaveLength(1);
        expect(res.body.samples[0]).toMatchObject({
            cpu: 20,
            memory: 200,
            source: 'raw'
        });
    });

    test('separates two processes that used the same PID', async () => {
        const host = await registerHost(owner, 'history-reuse-host');

        await pool.query(
            `INSERT INTO host_process_samples
                (host_id, collected_at, pid, name, cpu, memory_mb, started_at)
             VALUES
                ($1, NOW() - INTERVAL '20 minutes', 505, 'old', 90, 900, '2026-12-01T00:00:00Z'),
                ($1, NOW() - INTERVAL '12 minutes', 505, 'new', 5, 50, '2026-12-02T00:00:00Z'),
                ($1, NOW() - INTERVAL '6 minutes', 505, 'new', 6, 60, '2026-12-02T00:00:01Z')`,
            [host.id]
        );

        const res = await readProcessHistory(
            host.id,
            '?pid=505&started_at=2026-12-02T00:00:00.000Z'
        );

        expect(res.body.samples.map((sample) => sample.cpu)).toEqual([5, 6]);

        const sparklines = await readProcessSparklines(host.id);

        expect(sparklines.body.sparklines).toHaveLength(1);
        expect(sparklines.body.sparklines[0].samples.map((sample) => sample.cpu))
            .toEqual([5, 6]);

        const invalid = await readProcessHistory(host.id, '?pid=505&started_at=nope');

        expect(invalid.status).toBe(400);
    });

    test('keeps the newest points when there are too many', async () => {
        const host = await registerHost(owner, 'history-limit-host');

        await pool.query(
            `INSERT INTO host_process_samples
                (host_id, collected_at, pid, name, cpu, memory_mb)
             SELECT $1, NOW() - (n * INTERVAL '100 milliseconds'), 606, 'busy', n, 1
             FROM generate_series(1, 10005) AS n`,
            [host.id]
        );

        const res = await readProcessHistory(host.id, '?pid=606');

        expect(res.body.truncated).toBe(true);
        expect(res.body.samples).toHaveLength(10000);
        expect(res.body.samples.at(-1).cpu).toBe(1);
    });

    test('combines hourly rollups and recent raw samples for 7d', async () => {
        const host = await registerHost(owner, 'history-seven-day-host');

        await pool.query(
            `INSERT INTO host_process_samples
                (host_id, collected_at, pid, name, cpu, memory_mb)
             VALUES
                ($1, NOW() - INTERVAL '2 hours', 303, 'node', 15, 150)`,
            [host.id]
        );

        await pool.query(
            `INSERT INTO host_process_rollups_1h (
                host_id, bucket_start, pid, name,
                avg_cpu, max_cpu, avg_memory_mb, max_memory_mb,
                sample_count, first_seen, last_seen
             )
             VALUES (
                $1,
                date_trunc('hour', NOW() - INTERVAL '2 days'),
                303, 'node', 12, 18, 140, 160, 4,
                NOW() - INTERVAL '2 days 50 minutes',
                NOW() - INTERVAL '2 days 10 minutes'
             )`,
            [host.id]
        );

        const res = await readProcessHistory(host.id, '?range=7d&pid=303');

        expect(res.status).toBe(200);
        expect(res.body.samples).toHaveLength(2);
        expect(res.body.samples.map(sample => sample.source)).toEqual([
            'hourly',
            'raw'
        ]);
        expect(res.body.samples[0]).toMatchObject({
            cpu: 12,
            max_cpu: 18,
            memory: 140,
            max_memory: 160,
            sample_count: 4,
            source: 'hourly'
        });
    });

    test('uses one UTC-hour boundary between hourly rollups and raw samples', async () => {
        const host = await registerHost(owner, 'history-boundary-host');

        await pool.query(
            `INSERT INTO host_process_samples
                (host_id, collected_at, pid, name, cpu, memory_mb)
             VALUES (
                $1,
                date_trunc('hour', NOW() - INTERVAL '24 hours', 'UTC'),
                404, 'boundary-worker', 20, 200
             )`,
            [host.id]
        );

        await pool.query(
            `INSERT INTO host_process_rollups_1h (
                host_id, bucket_start, pid, name,
                avg_cpu, max_cpu, avg_memory_mb, max_memory_mb,
                sample_count, first_seen, last_seen
             )
             VALUES (
                $1,
                date_trunc('hour', NOW() - INTERVAL '24 hours', 'UTC') - INTERVAL '1 hour',
                404, 'boundary-worker',
                10, 15, 100, 150, 2,
                date_trunc('hour', NOW() - INTERVAL '24 hours', 'UTC') - INTERVAL '55 minutes',
                date_trunc('hour', NOW() - INTERVAL '24 hours', 'UTC') - INTERVAL '5 minutes'
             )`,
            [host.id]
        );

        const res = await readProcessHistory(host.id, '?range=7d&pid=404');

        expect(res.status).toBe(200);
        expect(res.body.samples).toHaveLength(2);
        expect(res.body.samples.map(sample => sample.source)).toEqual([
            'hourly',
            'raw'
        ]);
        expect(new Date(res.body.samples[0].timestamp).getTime()).toBeLessThan(
            new Date(res.body.samples[1].timestamp).getTime()
        );
    });
    test('rejects invalid ranges and PIDs', async () => {
        const host = await registerHost(owner, 'history-validation-host');

        expect((await readProcessHistory(host.id, '?range=30d')).status).toBe(400);
        expect((await readProcessHistory(host.id, '?pid=abc')).status).toBe(400);
        expect((await readProcessHistory(host.id, '?pid=-1')).status).toBe(400);
        expect((await readProcessHistory(host.id, '?pid=1.5')).status).toBe(400);
    });

    test('enforces host ownership, host existence, and authentication', async () => {
        const host = await registerHost(owner, 'history-private-host');

        expect((await readProcessHistory(host.id, '', other)).status).toBe(404);
        expect((await readProcessHistory(999999)).status).toBe(404);

        expect(
            (await request(app).get(
                `/api/hosts/${host.id}/processes/history`
            )).status
        ).toBe(401);
    });
});

describe('the old server-wide process list', () => {
    test('is gone, so it cannot leak the backend server processes', async () => {
        const res = await request(app)
            .get('/api/processes')
            .set(authHeader(owner.token));

        expect(res.status).toBe(404);
    });
});
