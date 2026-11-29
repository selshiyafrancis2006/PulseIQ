const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');
const { classifyServiceHealth } = require('../src/services/apm.service');

let owner;
let stranger;
let hostId;
let otherHostId;

const registerHost = async (token, name) => {
    const res = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(token))
        .send({ name });

    expect(res.status).toBe(201);
    return res.body.id;
};

// `count` requests for one service, durations 1..count ms, the first
// `errors` of them 500s.
const seedService = (host, service, route, { count, errors = 0, environment = null, version = null, ago = '5 minutes' }) =>
    pool.query(
        `INSERT INTO traces
            (host_id, method, route, status_code, duration_ms, timestamp,
             service_name, environment, service_version)
         SELECT $1, 'GET', $3,
                CASE WHEN n <= $4 THEN 500 ELSE 200 END,
                n,
                NOW() - $5::interval,
                $2, $6, $7
         FROM generate_series(1, $8::int) AS n`,
        [host, service, route, errors, ago, environment, version, count]
    );

const get = (path, query, token = owner.token) =>
    request(app).get(`/api/apm${path}`).query(query).set(authHeader(token));

beforeAll(async () => {
    await resetDb();

    owner = await createUser();
    stranger = await createUser();

    hostId = await registerHost(owner.token, 'svc-host');
    otherHostId = await registerHost(owner.token, 'svc-other-host');
});

beforeEach(async () => {
    await pool.query('DELETE FROM traces');

    await seedService(hostId, 'orders', '/orders', {
        count: 100, errors: 2, environment: 'production', version: '1.4.2'
    });
    await seedService(hostId, 'billing', '/invoices', {
        count: 40, errors: 20, environment: 'production', version: '3.0.0'
    });
    await seedService(otherHostId, 'orders', '/orders', {
        count: 10, environment: 'staging', version: '1.5.0-rc1'
    });
    // Outside the default 1h range
    await seedService(hostId, 'legacy', '/old', { count: 5, ago: '3 hours' });
});

afterAll(async () => {
    await pool.end();
});

describe('classifyServiceHealth', () => {
    test.each([
        [{ error_rate: 0, p95_duration_ms: 20 }, 'healthy'],
        [{ error_rate: null, p95_duration_ms: null }, 'healthy'],
        [{ error_rate: 5, p95_duration_ms: 1000 }, 'healthy'],
        [{ error_rate: 5.01, p95_duration_ms: 10 }, 'degraded'],
        [{ error_rate: 0, p95_duration_ms: 1001 }, 'degraded'],
        [{ error_rate: 25, p95_duration_ms: 10 }, 'critical'],
        [{ error_rate: 0, p95_duration_ms: 5000 }, 'critical']
    ])('%j -> %s', (stats, expected) => {
        expect(classifyServiceHealth(stats)).toBe(expected);
    });
});

describe('GET /api/apm/services', () => {
    test('lists each service on a host with latency, errors, environment, version and status', async () => {
        const res = await get('/services', { host_id: hostId });

        expect(res.status).toBe(200);
        expect(res.body.range).toBe('1h');

        const names = res.body.services.map((s) => s.service_name);
        // Worst error rate first; "legacy" is outside the range.
        expect(names).toEqual(['billing', 'orders']);

        const [billing, orders] = res.body.services;

        expect(billing).toMatchObject({
            host_id: hostId,
            host_name: 'svc-host',
            service_name: 'billing',
            request_count: 40,
            error_count: 20,
            error_rate: 50,
            environments: ['production'],
            version: '3.0.0',
            status: 'critical'
        });

        expect(orders).toMatchObject({
            service_name: 'orders',
            request_count: 100,
            error_count: 2,
            error_rate: 2,
            environments: ['production'],
            version: '1.4.2',
            status: 'healthy'
        });
        expect(orders.p95_duration_ms).toBe(95.1);
        expect(orders.throughput_rpm).toBeCloseTo((100 / 3600) * 60, 1);
        expect(typeof orders.last_seen).toBe('string');
    });

    test('without host_id it covers every host the user owns, one row per host and service', async () => {
        const res = await get('/services', {});

        expect(res.status).toBe(200);

        const rows = res.body.services.map((s) => `${s.host_name}/${s.service_name}`);
        expect(rows.sort()).toEqual([
            'svc-host/billing',
            'svc-host/orders',
            'svc-other-host/orders'
        ]);
    });

    test('a wider range includes older services', async () => {
        const res = await get('/services', { host_id: hostId, range: '6h' });

        expect(res.body.services.map((s) => s.service_name).sort()).toEqual([
            'billing',
            'legacy',
            'orders'
        ]);
    });

    test('hosts without traces return an empty list', async () => {
        await pool.query('DELETE FROM traces');

        const res = await get('/services', { host_id: hostId });

        expect(res.status).toBe(200);
        expect(res.body.services).toEqual([]);
    });

    test('another user cannot see the host, and sees nothing without host_id', async () => {
        const forbidden = await get('/services', { host_id: hostId }, stranger.token);
        expect(forbidden.status).toBe(404);

        const own = await get('/services', {}, stranger.token);
        expect(own.status).toBe(200);
        expect(own.body.services).toEqual([]);
    });

    test.each([
        ['range', { range: '2h' }],
        ['host_id', { host_id: 'abc' }],
        ['host_id', { host_id: ['1', '2'] }]
    ])('rejects an invalid %s', async (_field, query) => {
        const res = await get('/services', query);

        expect(res.status).toBe(400);
    });

    test('requires a login', async () => {
        const res = await request(app).get('/api/apm/services');

        expect(res.status).toBe(401);
    });
});

describe('the service filter on the other APM endpoints', () => {
    test('overview, summary, timeseries and traces only count the chosen service', async () => {
        const overview = await get('/traces/overview', { host_id: hostId, service: 'billing' });
        expect(overview.status).toBe(200);
        expect(overview.body).toMatchObject({ service: 'billing', request_count: 40, error_count: 20 });

        const all = await get('/traces/overview', { host_id: hostId });
        expect(all.body.request_count).toBe(140);
        expect(all.body.service).toBeNull();

        const summary = await get('/traces/summary', { host_id: hostId, service: 'orders' });
        expect(summary.body.map((r) => r.route)).toEqual(['/orders']);

        const series = await get('/traces/timeseries', { host_id: hostId, service: 'billing' });
        const total = series.body.points.reduce((sum, p) => sum + p.request_count, 0);
        expect(series.body.service).toBe('billing');
        expect(total).toBe(40);

        const traces = await get('/traces', { host_id: hostId, service: 'orders', page_size: 5 });
        expect(traces.body.total).toBe(100);
        expect(traces.body.items.every((t) => t.service_name === 'orders')).toBe(true);
        expect(traces.body.items[0]).toHaveProperty('environment', 'production');
        expect(traces.body.items[0]).toHaveProperty('service_version', '1.4.2');
    });

    test('route detail is scoped to the service', async () => {
        await seedService(hostId, 'billing', '/orders', { count: 7 });

        const detail = await get('/routes/detail', {
            host_id: hostId,
            method: 'GET',
            route: '/orders',
            service: 'billing'
        });

        expect(detail.status).toBe(200);
        expect(detail.body.request_count).toBe(7);

        const points = detail.body.points.reduce((sum, p) => sum + p.request_count, 0);
        expect(points).toBe(7);
    });

    test('an unknown service is simply empty', async () => {
        const res = await get('/traces/overview', { host_id: hostId, service: 'nope' });

        expect(res.status).toBe(200);
        expect(res.body.request_count).toBe(0);
    });

    test('a service name is data, never SQL', async () => {
        const res = await get('/traces/summary', {
            host_id: hostId,
            service: "orders' OR '1'='1"
        });

        expect(res.status).toBe(200);
        expect(res.body).toEqual([]);
    });

    test.each([
        ['/traces/overview'],
        ['/traces/summary'],
        ['/traces/timeseries'],
        ['/traces'],
        ['/services']
    ])('%s rejects a service that is too long, repeated or has control characters', async (path) => {
        const base = path === '/services' ? {} : { host_id: hostId };

        for (const service of ['x'.repeat(101), ['a', 'b'], 'bad\u0007name']) {
            const res = await get(path, { ...base, service });

            // /services has no service filter; it ignores the parameter.
            expect(res.status).toBe(path === '/services' ? 200 : 400);
        }
    });

    test("another user's host stays hidden even with a service filter", async () => {
        const res = await get('/traces/overview', { host_id: hostId, service: 'orders' }, stranger.token);

        expect(res.status).toBe(404);
    });
});
