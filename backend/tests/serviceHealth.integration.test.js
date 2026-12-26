const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const {
    isInMaintenance,
    monitorStatus,
    apmStatus,
    hostStatus
} = require('../src/utils/serviceHealthStatus');

beforeEach(async () => {
    await resetDb();
});

afterAll(async () => {
    await pool.end();
});

describe('status rules', () => {
    const monitor = {
        isActive: true, status: 'UP', ageSeconds: 10, intervalSeconds: 30
    };

    test.each([
        ['a passing check', {}, 'Healthy'],
        ['a confirmed outage', { status: 'DOWN' }, 'Down'],
        ['a check exactly three intervals old', { ageSeconds: 90 }, 'Healthy'],
        ['a stale check', { ageSeconds: 91 }, 'No data'],
        ['no check yet', { status: null, ageSeconds: null }, 'No data'],
        ['a paused monitor', { isActive: false }, 'No data']
    ])('monitor with %s', (_, change, expected) => {
        expect(monitorStatus({ ...monitor, ...change }, false)).toBe(expected);
    });

    test('APM classifications and host states use the shared words', () => {
        expect(['healthy', 'degraded', 'critical', undefined]
            .map(value => apmStatus(value, false)))
            .toEqual(['Healthy', 'Degraded', 'Down', 'No data']);
        expect(['online', 'offline', 'pending']
            .map(value => hostStatus(value, false)))
            .toEqual(['Healthy', 'Down', 'No data']);
    });

    test('maintenance outranks every other status', () => {
        expect(monitorStatus({ ...monitor, status: 'DOWN' }, true)).toBe('Maintenance');
        expect(apmStatus('critical', true)).toBe('Maintenance');
        expect(hostStatus('offline', true)).toBe('Maintenance');
    });

    test('a window covers only its own target, or everything', () => {
        const monitorOnly = [{ monitor_id: 1, host_id: null }];
        const hostOnly = [{ monitor_id: null, host_id: 2 }];
        const everything = [{ monitor_id: null, host_id: null }];

        expect(isInMaintenance(monitorOnly, { monitorId: 1 })).toBe(true);
        expect(isInMaintenance(monitorOnly, { hostId: 1 })).toBe(false);
        expect(isInMaintenance(hostOnly, { hostId: 2 })).toBe(true);
        expect(isInMaintenance(hostOnly, { monitorId: 2 })).toBe(false);
        expect(isInMaintenance(everything, { hostId: 9 })).toBe(true);
    });
});

// One monitor (DOWN), one online host and one failing APM service.
async function seed(label) {
    const user = await createUser();

    const monitor = await request(app)
        .post('/api/monitors')
        .set(authHeader(user.token))
        .send({ name: `${label}-monitor`, url: 'https://example.com' });
    expect(monitor.status).toBe(201);

    const host = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `${label}-host` });
    expect(host.status).toBe(201);

    const monitorId = monitor.body.id;
    const hostId = host.body.id;

    await pool.query(
        `INSERT INTO monitor_results (monitor_id, status, response_time_ms)
         VALUES ($1, 'DOWN', 42)`,
        [monitorId]
    );
    await pool.query('UPDATE hosts SET last_seen_at = NOW() WHERE id = $1', [hostId]);
    await pool.query(
        `INSERT INTO traces
            (host_id, service_name, method, route, status_code, duration_ms)
         VALUES ($1, $2, 'GET', '/pay', 500, 120)`,
        [hostId, `${label}-api`]
    );

    return { user, monitorId, hostId };
}

const getHealth = user => request(app)
    .get('/api/service-health')
    .set(authHeader(user.token));

const statuses = body =>
    Object.fromEntries(body.services.map(s => [s.name, s.status]));

describe('GET /api/service-health', () => {
    test('needs authentication', async () => {
        expect((await request(app).get('/api/service-health')).status).toBe(401);
    });

    test('returns all three sources in one shape', async () => {
        const { user } = await seed('mine');

        const response = await getHealth(user);

        expect(response.status).toBe(200);
        expect(statuses(response.body)).toEqual({
            'mine-monitor': 'Down',
            'mine-api': 'Down',
            'mine-host': 'Healthy'
        });
        expect(response.body.summary).toEqual({
            total: 3, healthy: 1, degraded: 0, down: 2,
            no_data: 0, maintenance: 0
        });

        const keys = response.body.services.map(s => Object.keys(s).sort());
        expect(new Set(keys.map(String)).size).toBe(1);
    });

    test('never shows another user anything, or applies their windows', async () => {
        const mine = await seed('mine');
        const theirs = await seed('theirs');

        await pool.query(
            `INSERT INTO maintenance_windows (user_id, starts_at, ends_at)
             SELECT user_id, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 hour'
             FROM hosts WHERE id = $1`,
            [theirs.hostId]
        );

        const response = await getHealth(mine.user);

        expect(response.body.services.map(s => s.name).sort())
            .toEqual(['mine-api', 'mine-host', 'mine-monitor']);
        expect(response.body.summary.maintenance).toBe(0);
    });

    test('a host window covers the host and its APM services only', async () => {
        const { user, hostId } = await seed('mine');

        await pool.query(
            `INSERT INTO maintenance_windows (user_id, host_id, starts_at, ends_at)
             SELECT user_id, id, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 hour'
             FROM hosts WHERE id = $1`,
            [hostId]
        );

        expect(statuses((await getHealth(user)).body)).toEqual({
            'mine-monitor': 'Down',
            'mine-api': 'Maintenance',
            'mine-host': 'Maintenance'
        });
    });

    test('a new account gets an empty list', async () => {
        const response = await getHealth(await createUser());

        expect(response.body.services).toEqual([]);
        expect(response.body.summary.total).toBe(0);
    });
});
