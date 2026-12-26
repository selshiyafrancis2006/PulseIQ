const { app, pool, resetDb, createUser, authHeader, request } = require('./helpers');
const { evaluateGroupAlerts } = require('../src/services/serviceGroupAlert.service');

beforeEach(resetDb);
afterAll(() => pool.end());

// A user with one service made of one APM service.
async function setup() {
    const user = await createUser();
    const host = await request(app).post('/api/hosts/register')
        .set(authHeader(user.token)).send({ name: 'web' });
    const hostId = host.body.id;
    await traffic(hostId, 200);
    const group = await request(app).post('/api/service-health/groups')
        .set(authHeader(user.token))
        .send({
            name: 'Shop',
            members: [{ type: 'apm', host_id: hostId, service_name: 'api' }]
        });
    expect(group.status).toBe(201);
    return { user, hostId };
}

async function traffic(hostId, statusCode) {
    await pool.query('DELETE FROM traces');
    await pool.query(
        `INSERT INTO traces (host_id, service_name, method, route, status_code, duration_ms)
         SELECT $1, 'api', 'GET', '/', $2, 100 FROM generate_series(1, 50)`,
        [hostId, statusCode]
    );
}

const outbox = async () => (await pool.query(
    'SELECT event, status, last_error FROM alert_notification_outbox ORDER BY id'
)).rows;

const runTwice = async () => {
    await evaluateGroupAlerts();
    await evaluateGroupAlerts();
};

test('announces a confirmed outage once, then the recovery', async () => {
    const { hostId } = await setup();
    await runTwice();
    expect(await outbox()).toHaveLength(0);

    await traffic(hostId, 500);
    await evaluateGroupAlerts();
    expect(await outbox()).toHaveLength(0);
    await runTwice();
    expect((await outbox()).map(r => r.event.type)).toEqual(['SERVICE_GROUP_ALERT']);

    await traffic(hostId, 200);
    await runTwice();
    expect((await outbox()).map(r => r.event.type))
        .toEqual(['SERVICE_GROUP_ALERT', 'SERVICE_GROUP_RECOVERED']);
});

test('stays quiet during maintenance', async () => {
    const { user, hostId } = await setup();
    await pool.query(
        `INSERT INTO maintenance_windows (user_id, starts_at, ends_at)
         VALUES ($1, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 hour')`,
        [user.id]
    );
    await traffic(hostId, 500);
    await runTwice();
    expect(await outbox()).toHaveLength(0);
});

test('does not repeat a member alert that is already open', async () => {
    const { hostId } = await setup();
    await pool.query(
        `INSERT INTO alerts (metric_name, metric_value, average_value, severity, host_id, service_name)
         VALUES ('apm_error_rate', 100, 5, 'critical', $1, 'api')`,
        [hostId]
    );
    await traffic(hostId, 500);
    await runTwice();

    const rows = await outbox();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('suppressed');
});

test('accepts the three ranges and rejects others', async () => {
    const { user } = await setup();
    const get = range => request(app)
        .get(`/api/service-health?range=${range}`).set(authHeader(user.token));

    for (const [range, buckets] of [['1h', 12], ['24h', 24], ['7d', 28]]) {
        const response = await get(range);
        expect(response.status).toBe(200);
        for (const service of response.body.services) {
            expect(service.timeline).toHaveLength(buckets);
        }
    }

    expect((await get('30d')).status).toBe(400);
    expect((await get('toString')).status).toBe(400);
});

test.each([
    ['another route', '/other', 'apm_error_rate'],
    ['another metric', null, 'apm_p95_ms']
])('is not silenced by an alert for %s', async (_, route, metric) => {
    const { hostId } = await setup();
    await pool.query(
        `INSERT INTO alerts (metric_name, metric_value, average_value, severity, host_id, service_name, route)
         VALUES ($1, 100, 5, 'critical', $2, 'api', $3)`,
        [metric, hostId, route]
    );
    await traffic(hostId, 500);
    await runTwice();

    expect((await outbox()).map(r => r.status)).not.toContain('suppressed');
    expect(await outbox()).toHaveLength(1);
});

test('keeps an existing member whose data expired', async () => {
    const { user, hostId } = await setup();
    const list = await request(app)
        .get('/api/service-health/groups').set(authHeader(user.token));
    const { id } = list.body.groups[0];
    await pool.query('DELETE FROM traces');
    const save = service => request(app)
        .put(`/api/service-health/groups/${id}`).set(authHeader(user.token))
        .send({ name: 'Renamed', members: [{ type: 'apm', host_id: hostId, service_name: service }] });

    expect((await save('api')).status).toBe(200);
    expect((await save('never-seen')).status).toBe(400);
});

test('lists a group with history and serves its detail page', async () => {
    const { user, hostId } = await setup();
    await traffic(hostId, 500);
    const get = path => request(app)
        .get(`/api/service-health${path}`).set(authHeader(user.token));

    const list = await get('?range=1h');
    const group = list.body.services.find(s => s.type === 'group');
    expect(group).toMatchObject({ name: 'Shop', status: 'Down', uptime_percent: 0 });
    expect(group.timeline).toHaveLength(12);
    expect(list.body.summary.total).toBe(list.body.services.length);

    const details = await get(`/${group.id}?range=7d`);
    expect(details.status).toBe(200);
    expect(details.body.members.map(m => m.name)).toEqual(['api']);
    expect(details.body.service.timeline).toHaveLength(28);

    const panel = await get('/groups');
    expect(panel.body.groups[0].timeline.every(b => b.status === 'No data')).toBe(true);

    const other = await createUser();
    const hidden = await request(app)
        .get(`/api/service-health/${group.id}`).set(authHeader(other.token));
    expect(hidden.status).toBe(404);
});

test('does not count a thin rollup bucket as five minutes up', async () => {
    const { user, hostId } = await setup();
    // Two hours ago: one full bucket and one with a single sample, then an outage.
    await pool.query(
        `INSERT INTO metric_rollups_5m (host_id, bucket_start, sample_count, minute_mask)
         VALUES ($1, NOW() - INTERVAL '120 min', 60, 31), ($1, NOW() - INTERVAL '110 min', 1, 1)`,
        [hostId]
    );
    await pool.query(
        `INSERT INTO alerts (metric_name, metric_value, average_value, severity, host_id, timestamp)
         VALUES ('host_offline', 0, 0, 'critical', $1, NOW() - INTERVAL '109 min')`,
        [hostId]
    );
    const response = await request(app)
        .get('/api/service-health').set(authHeader(user.token));
    const host = response.body.services.find(s => s.type === 'host');

    // 6 up minutes (5 + 1) out of 6 + 109 down is about 5%; 10 would be about 8%.
    expect(host.uptime_percent).toBeGreaterThan(4);
    expect(host.uptime_percent).toBeLessThan(6);
});
