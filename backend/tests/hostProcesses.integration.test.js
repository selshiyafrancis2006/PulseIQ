const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');
const {
    sanitizeProcesses,
    sanitizeSnapshotMeta,
    normalizeState,
    resolveCollectedAt
} = require('../src/services/hostProcesses.service');

let owner;
let other;
let hostId;
let apiKey;

const registerHost = async (user, name) => {
    const res = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name });

    expect(res.status).toBe(201);

    return { id: res.body.id, apiKey: res.body.api_key };
};

const sendProcesses = (body, key = apiKey) =>
    request(app)
        .post('/api/agent/processes')
        .set('x-api-key', key)
        .send(body);

const readProcesses = (id, user = owner) =>
    request(app)
        .get(`/api/hosts/${id}/processes`)
        .set(authHeader(user.token));

beforeAll(async () => {
    await resetDb();
    await pool.query('TRUNCATE host_process_events, host_process_samples, host_processes');
    owner = await createUser();
    other = await createUser();

    const host = await registerHost(owner, 'proc-host');
    hostId = host.id;
    apiKey = host.apiKey;
});

afterAll(async () => {
    await pool.end();
});

describe('sanitizeProcesses', () => {
    test('keeps good entries and rounds values', () => {
        expect(
            sanitizeProcesses([
                { pid: 10, name: ' node ', cpu: 12.3456, memory_mb: 99.6, state: 'Running' }
            ])
        ).toEqual([{ pid: 10, name: 'node', cpu: 12.35, memory_mb: 100, state: 'running' }]);
    });

    test('stores a missing state as unknown and an invented one as other', () => {
        const result = sanitizeProcesses([
            { pid: 1, name: 'old-agent', cpu: 1, memory_mb: 1 },
            { pid: 2, name: 'odd', cpu: 1, memory_mb: 1, state: 'banana' }
        ]);

        expect(result.map((p) => p.state)).toEqual(['unknown', 'other']);
    });

    test('drops malformed, negative and duplicate entries', () => {
        const result = sanitizeProcesses([
            null,
            'x',
            { pid: 1, name: '', cpu: 1, memory_mb: 1 },
            { pid: -1, name: 'neg', cpu: 1, memory_mb: 1 },
            { pid: 2, name: 'bad-cpu', cpu: 'abc', memory_mb: 1 },
            { pid: 3, name: 'null-mem', cpu: 1, memory_mb: null },
            { pid: 4, name: 'ok', cpu: 1, memory_mb: 1 },
            { pid: 4, name: 'dup', cpu: 9, memory_mb: 9 }
        ]);

        expect(result).toEqual([
            { pid: 4, name: 'ok', cpu: 1, memory_mb: 1, state: 'unknown' }
        ]);
    });

    test('limits the list to 50 entries and the name to 255 characters', () => {
        const many = Array.from({ length: 80 }, (_, i) => ({
            pid: i,
            name: 'x'.repeat(400),
            cpu: 1,
            memory_mb: 1
        }));
        const result = sanitizeProcesses(many);

        expect(result).toHaveLength(50);
        expect(result[0].name).toHaveLength(255);
    });

    test('returns an empty list for non-arrays', () => {
        expect(sanitizeProcesses(undefined)).toEqual([]);
        expect(sanitizeProcesses({})).toEqual([]);
    });
});

describe('normalizeState', () => {
    test('keeps the OS state and never derives one from cpu use', () => {
        expect(normalizeState('running')).toBe('running');
        expect(normalizeState(' Sleeping ')).toBe('sleeping');
        expect(normalizeState('zombie')).toBe('zombie');
        expect(normalizeState('paging')).toBe('other');
        expect(normalizeState('')).toBe('unknown');
        expect(normalizeState(undefined)).toBe('unknown');
        expect(normalizeState(7)).toBe('unknown');
    });
});

describe('sanitizeSnapshotMeta', () => {
    const listed = (n) => Array.from({ length: n }, (_, i) => ({ pid: i }));

    test('keeps valid totals, per-state counts and the interval', () => {
        expect(
            sanitizeSnapshotMeta(
                {
                    total_count: 250,
                    state_counts: { running: 3, sleeping: 240, unknown: 7 },
                    interval_ms: 30000
                },
                listed(2)
            )
        ).toEqual({
            totalCount: 250,
            stateCounts: { running: 3, sleeping: 240, unknown: 7 },
            intervalMs: 30000,
            cpuCores: null,
            groups: null
        });
    });

    test('returns nulls when an older agent sends none of it', () => {
        expect(sanitizeSnapshotMeta({ processes: [] }, [])).toEqual({
            totalCount: null,
            stateCounts: null,
            intervalMs: null,
            cpuCores: null,
            groups: null
        });
        expect(sanitizeSnapshotMeta(undefined, [])).toEqual({
            totalCount: null,
            stateCounts: null,
            intervalMs: null,
            cpuCores: null,
            groups: null
        });
    });

    test('never reports fewer processes than were listed', () => {
        expect(sanitizeSnapshotMeta({ total_count: 1 }, listed(5)).totalCount).toBe(5);
    });

    test('drops invalid values and unknown state names', () => {
        const meta = sanitizeSnapshotMeta(
            {
                total_count: 'lots',
                state_counts: { running: 2 },
                interval_ms: 5
            },
            []
        );

        // no valid total, so the per-state counts have nothing to stand on
        expect(meta).toMatchObject({ totalCount: null, stateCounts: null, intervalMs: null });

        const counts = sanitizeSnapshotMeta(
            {
                total_count: 10,
                state_counts: { running: -1, banana: 4, sleeping: 'x', idle: 99 }
            },
            []
        );

        // negative, invented and non-numeric entries are dropped, the rest is
        // capped at the total
        expect(counts.stateCounts).toEqual({ idle: 10 });
    });

    test('rejects an array as state_counts and caps the interval', () => {
        expect(
            sanitizeSnapshotMeta({ total_count: 5, state_counts: [1, 2] }, []).stateCounts
        ).toBeNull();
        expect(sanitizeSnapshotMeta({ interval_ms: 99999999 }, []).intervalMs).toBe(3600000);
    });
});

describe('process details and groups', () => {
    const base = { pid: 1, name: 'node', cpu: 1, memory_mb: 1 };

    test('keeps valid detail fields and cuts long ones', () => {
        const [entry] = sanitizeProcesses([
            {
                ...base,
                ppid: 0,
                user: `deploy\u0000${'x'.repeat(100)}`,
                started_at: '2026-12-02T10:00:00Z',
                threads: 12,
                command: 'c'.repeat(900)
            }
        ]);

        expect(entry).toMatchObject({
            ppid: 0,
            started_at: '2026-12-02T10:00:00.000Z',
            threads: 12
        });
        expect(entry.user).toHaveLength(64);
        expect(entry.user).not.toContain('\u0000');
        expect(entry.command).toHaveLength(300);
    });

    test('leaves invalid detail fields out', () => {
        const [entry] = sanitizeProcesses([
            { ...base, ppid: -1, user: 5, started_at: 'nope', threads: 0, command: null }
        ]);

        expect(Object.keys(entry).sort()).toEqual(
            ['cpu', 'memory_mb', 'name', 'pid', 'state']
        );
    });

    test('stores groups and returns them with the details', async () => {
        const host = await registerHost(owner, 'grouped-host');
        const member = { pid: 5, name: 'chrome', cpu: 2, memory_mb: 100, state: 'sleeping', ppid: 1 };

        const sent = await sendProcesses(
            {
                cpu_cores: 8,
                processes: [member],
                groups: [
                    { name: 'chrome', count: 30, cpu: 40, memory_mb: 3000, processes: [member] },
                    { name: 'chrome', count: 1, cpu: 1, memory_mb: 1 },
                    { name: '', count: 1, cpu: 1, memory_mb: 1 },
                    { name: 'bad', count: 0, cpu: 1, memory_mb: 1 }
                ]
            },
            host.apiKey
        );

        expect(sent.status).toBe(201);

        const res = await readProcesses(host.id);
        const expected = {
            pid: 5, name: 'chrome', cpu: 2, memory: 100, status: 'sleeping', ppid: 1
        };

        expect(res.body.cpu_cores).toBe(8);
        expect(res.body.processes).toEqual([expected]);
        expect(res.body.groups).toEqual([
            { name: 'chrome', count: 30, cpu: 40, memory: 3000, processes: [expected] }
        ]);
    });
});

describe('resolveCollectedAt', () => {
    const now = Date.parse('2026-11-22T10:00:00Z');

    test('uses a valid recent time', () => {
        expect(resolveCollectedAt('2026-11-22T09:59:00Z', now).toISOString())
            .toBe('2026-11-22T09:59:00.000Z');
    });

    test('falls back to now for missing, invalid or far-future times', () => {
        for (const value of [undefined, 'nope', '2026-11-22T11:00:00Z']) {
            expect(resolveCollectedAt(value, now).getTime()).toBe(now);
        }
    });
});

describe('POST /api/agent/processes', () => {
    test('rejects a missing API key', async () => {
        const res = await request(app).post('/api/agent/processes').send({ processes: [] });

        expect(res.status).toBe(401);
    });

    test('rejects a payload without a processes array', async () => {
        expect((await sendProcesses({})).status).toBe(400);
        expect((await sendProcesses({ processes: 'x' })).status).toBe(400);
    });

    test('stores a snapshot and replaces it with the next one', async () => {
        const first = await sendProcesses({
            collected_at: new Date(Date.now() - 20000).toISOString(),
            processes: [{ pid: 1, name: 'old', cpu: 1, memory_mb: 10 }]
        });

        expect(first.status).toBe(201);

        const second = await sendProcesses({
            collected_at: new Date(Date.now() - 10000).toISOString(),
            interval_ms: 30000,
            total_count: 187,
            state_counts: { running: 2, sleeping: 180, unknown: 5 },
            processes: [
                // a busy process that the OS says is sleeping, and an idle one
                // that is running: the state comes from the OS, not from CPU
                { pid: 2, name: 'busy', cpu: 40, memory_mb: 200, state: 'sleeping' },
                { pid: 3, name: 'quiet', cpu: 0, memory_mb: 50, state: 'running' }
            ]
        });

        expect(second.status).toBe(201);
        expect(second.body.count).toBe(2);

        const res = await readProcesses(hostId);

        expect(res.status).toBe(200);
        expect(res.body.interval_ms).toBe(30000);
        expect(res.body.total_count).toBe(187);
        expect(res.body.state_counts).toEqual({ running: 2, sleeping: 180, unknown: 5 });
        expect(res.body.processes).toEqual([
            { pid: 2, name: 'busy', cpu: 40, memory: 200, status: 'sleeping' },
            { pid: 3, name: 'quiet', cpu: 0, memory: 50, status: 'running' }
        ]);
        const history = await pool.query(
            'SELECT COUNT(*)::INTEGER AS count FROM host_process_samples WHERE host_id = $1',
            [hostId]
        );
        expect(history.rows[0].count).toBe(3);
    });

    test('an older agent without totals or states still works', async () => {
        const legacy = await registerHost(owner, 'legacy-agent-host');

        const sent = await sendProcesses(
            { processes: [{ pid: 1, name: 'init', cpu: 9, memory_mb: 4 }] },
            legacy.apiKey
        );

        expect(sent.status).toBe(201);

        const res = await readProcesses(legacy.id);

        expect(res.body.total_count).toBeNull();
        expect(res.body.state_counts).toBeNull();
        expect(res.body.interval_ms).toBeNull();
        expect(res.body.processes).toEqual([
            { pid: 1, name: 'init', cpu: 9, memory: 4, status: 'unknown' }
        ]);
    });

    test('ignores a late retry of an older snapshot', async () => {
        const late = await sendProcesses({
            collected_at: new Date(Date.now() - 600000).toISOString(),
            processes: [{ pid: 9, name: 'stale', cpu: 1, memory_mb: 1 }]
        });

        expect(late.status).toBe(200);
        expect(late.body.stored).toBe(false);

        const res = await readProcesses(hostId);

        expect(res.body.processes.map((p) => p.name)).toEqual(['busy', 'quiet']);

        const history = await pool.query(
            'SELECT COUNT(*)::INTEGER AS count FROM host_process_samples WHERE host_id = $1',
            [hostId]
        );
        expect(history.rows[0].count).toBe(3);
    });
    test('stores process lifecycle events from an accepted snapshot', async () => {
        const occurredAt = new Date().toISOString();
        const eventId = 'a1234567-1234-4234-8234-123456789abc';

        const response = await sendProcesses({
            collected_at: new Date().toISOString(),
            processes: [{ pid: 7001, name: 'worker.exe', cpu: 2, memory_mb: 20 }],
            process_events: [{
                event_id: eventId,
                event_type: 'PROCESS_STARTED',
                pid: 7001,
                name: 'worker.exe',
                started_at: occurredAt,
                occurred_at: occurredAt
            }]
        });

        expect(response.status).toBe(201);
        expect(response.body.stored).toBe(true);

        const result = await pool.query(
            `SELECT event_id, event_type, pid, name
             FROM host_process_events
             WHERE host_id = $1 AND event_id = $2`,
            [hostId, eventId]
        );

        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({
            event_id: eventId,
            event_type: 'PROCESS_STARTED',
            pid: '7001',
            name: 'worker.exe'
        });
    });

    test('does not duplicate a lifecycle event when its UUID is retried', async () => {
        const eventId = 'b1234567-1234-4234-8234-123456789abc';
        const occurredAt = new Date().toISOString();

        const event = {
            event_id: eventId,
            event_type: 'PROCESS_EXITED',
            pid: 7002,
            name: 'worker.exe',
            started_at: occurredAt,
            occurred_at: occurredAt
        };

        const first = await sendProcesses({
            collected_at: new Date().toISOString(),
            processes: [],
            process_events: [event]
        });

        const retry = await sendProcesses({
            collected_at: new Date().toISOString(),
            processes: [],
            process_events: [event]
        });

        expect(first.status).toBe(201);
        expect(retry.status).toBe(201);

        const result = await pool.query(
            `SELECT COUNT(*)::INTEGER AS count
             FROM host_process_events
             WHERE host_id = $1 AND event_id = $2`,
            [hostId, eventId]
        );

        expect(result.rows[0].count).toBe(1);
    });

    test('does not store lifecycle events from a stale snapshot', async () => {
        const eventId = 'c1234567-1234-4234-8234-123456789abc';
        const current = await sendProcesses({
            collected_at: new Date().toISOString(),
            processes: []
        });

        expect(current.status).toBe(201);

        const before = await pool.query(
            'SELECT COUNT(*)::INTEGER AS count FROM host_process_events WHERE host_id = $1',
            [hostId]
        );

        const stale = await sendProcesses({
            collected_at: new Date(Date.now() - 600000).toISOString(),
            processes: [],
            process_events: [{
                event_id: eventId,
                event_type: 'PROCESS_STARTED',
                pid: 7003,
                name: 'stale-worker.exe',
                occurred_at: new Date().toISOString()
            }]
        });

        expect(stale.status).toBe(200);
        expect(stale.body.stored).toBe(false);

        const after = await pool.query(
            'SELECT COUNT(*)::INTEGER AS count FROM host_process_events WHERE host_id = $1',
            [hostId]
        );

        expect(after.rows[0].count).toBe(before.rows[0].count);
    });
});

describe('GET /api/hosts/:id/processes', () => {
    test('returns an empty list for a host that has not reported yet', async () => {
        const fresh = await registerHost(owner, 'silent-host');
        const res = await readProcesses(fresh.id);

        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            host_id: fresh.id,
            collected_at: null,
            interval_ms: null,
            total_count: null,
            state_counts: null,
            cpu_cores: null,
            processes: [],
            groups: null
        });
    });

    test("does not show another user's host", async () => {
        expect((await readProcesses(hostId, other)).status).toBe(404);
    });

    test('rejects a bad id and an unknown host', async () => {
        expect((await readProcesses('abc')).status).toBe(404);
        expect((await readProcesses(999999)).status).toBe(404);
    });

    test('requires a login', async () => {
        expect((await request(app).get(`/api/hosts/${hostId}/processes`)).status).toBe(401);
    });
});
