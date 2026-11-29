const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');
const {
    fetchOverview,
    fetchRouteDetail,
    fetchServices
} = require('../src/services/apm.service');
const { rollupApm5Minute } = require('../src/services/apmRollup.service');
const {
    backfillApmRollups,
    countRollupsMissingStatusCodes
} = require('../src/services/apmRollupBackfill.service');

const DAY = 24 * 60 * 60;

let owner;
let ownerId;
let stranger;
let hostId;

const registerHost = async (token, name) => {
    const res = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(token))
        .send({ name });

    expect(res.status).toBe(201);
    return res.body.id;
};

const userId = async (user) => {
    const result = await pool.query('SELECT id FROM users WHERE email = $1', [user.email]);
    return result.rows[0].id;
};

// One trace per status code, all `ago` in the past.
const seed = (statusCodes, { route = '/orders', service = 'orders', ago = '3 hours', environment = 'production', version = '2.0.0' } = {}) =>
    pool.query(
        `INSERT INTO traces
            (host_id, method, route, status_code, duration_ms, timestamp,
             service_name, environment, service_version)
         SELECT $1, 'GET', $2, code, 20 + n, NOW() - $4::interval, $3, $5, $6
         FROM unnest($7::int[]) WITH ORDINALITY AS u(code, n)`,
        [hostId, route, service, ago, environment, version, statusCodes]
    );

// Roll up every completed five-minute bucket of the last `hours` hours.
const rollupRecent = (hours = 4) =>
    rollupApm5Minute(pool, {
        from: new Date(Math.floor((Date.now() - hours * 3600e3) / 300e3) * 300e3),
        to: new Date(Math.floor(Date.now() / 300e3) * 300e3)
    });

// What raw-trace retention does to old data: only rollups remain.
const dropRawOlderThan = (interval) =>
    pool.query(
        `DELETE FROM traces WHERE host_id = $1 AND timestamp < NOW() - $2::interval`,
        [hostId, interval]
    );

const rollupRows = () =>
    pool.query(
        `SELECT request_count::int, error_count::int, client_error_count::int, status_code_counts
           FROM apm_rollups WHERE host_id = $1 ORDER BY bucket_start`,
        [hostId]
    );

beforeAll(async () => {
    await resetDb();

    owner = await createUser();
    stranger = await createUser();
    ownerId = await userId(owner);

    hostId = await registerHost(owner.token, 'long-range-host');
});

beforeEach(async () => {
    await pool.query('DELETE FROM traces');
    await pool.query('DELETE FROM apm_rollups');
});

afterAll(async () => {
    await pool.end();
});

describe('rollup status-code histogram', () => {
    test('stores request, error and per-status counts for each bucket', async () => {
        await seed([200, 200, 404, 500]);
        await rollupRecent();

        const rows = (await rollupRows()).rows;

        expect(rows).toHaveLength(1);
        expect(rows[0].request_count).toBe(4);
        expect(rows[0].error_count).toBe(1);
        expect(rows[0].client_error_count).toBe(1);
        expect(rows[0].status_code_counts).toEqual({ '200': 2, '404': 1, '500': 1 });
    });

    test('running the same range twice does not double count', async () => {
        await seed([200, 500]);
        await rollupRecent();
        await rollupRecent();

        const rows = (await rollupRows()).rows;

        expect(rows).toHaveLength(1);
        expect(rows[0].request_count).toBe(2);
        expect(rows[0].status_code_counts).toEqual({ '200': 1, '500': 1 });
    });

    test('requests without a status code are counted under "null"', async () => {
        await pool.query(
            `INSERT INTO traces (host_id, method, route, status_code, duration_ms, timestamp)
             VALUES ($1, 'GET', '/x', NULL, 5, NOW() - INTERVAL '3 hours')`,
            [hostId]
        );
        await rollupRecent();

        expect((await rollupRows()).rows[0].status_code_counts).toEqual({ null: 1 });
    });
});

describe('24h reads come from rollups once raw traces are gone', () => {
    beforeEach(async () => {
        await seed([200, 200, 404, 500]);
        await rollupRecent();
        await dropRawOlderThan('1 hour');
    });

    test('route detail status-code breakdown', async () => {
        const detail = await fetchRouteDetail(hostId, 'GET', '/orders', DAY, 3600);

        expect(detail.request_count).toBe(4);
        expect(detail.error_count).toBe(1);
        expect(detail.status_codes).toEqual([
            { status_code: 200, request_count: 2 },
            { status_code: 404, request_count: 1 },
            { status_code: 500, request_count: 1 }
        ]);
    });

    test('overview totals and error rate', async () => {
        const overview = await fetchOverview(hostId, DAY, '24h');

        expect(overview.request_count).toBe(4);
        expect(overview.error_rate).toBe(25);
        expect(overview.p95_duration_ms).not.toBeNull();
    });
});

describe('services list over long ranges', () => {
    beforeEach(async () => {
        await seed([200, 200, 404, 500]);
        await seed([200], { ago: '10 seconds' });
        await rollupRecent();
        // Keep only the newest trace, as retention would for old data.
        await dropRawOlderThan('1 minute');
    });

    test.each([
        ['24h', DAY],
        ['7d', 7 * DAY]
    ])('%s combines rollups with the live bucket', async (_label, seconds) => {
        const services = await fetchServices(ownerId, { rangeSeconds: seconds });

        expect(services).toHaveLength(1);

        const [orders] = services;

        expect(orders.service_name).toBe('orders');
        expect(orders.host_name).toBe('long-range-host');
        expect(orders.request_count).toBe(5);
        expect(orders.error_count).toBe(1);
        expect(orders.client_error_count).toBe(1);
        expect(orders.error_rate).toBe(20);
        expect(orders.p95_duration_ms).not.toBeNull();
        expect(orders.environments).toEqual(['production']);
        expect(orders.version).toBe('2.0.0');
        expect(orders.last_seen).toBeTruthy();
        expect(orders.status).toBeTruthy();
    });

    test('filters by host and never shows another user\'s services', async () => {
        expect(
            await fetchServices(ownerId, { hostId: hostId + 999, rangeSeconds: DAY })
        ).toEqual([]);

        const strangerId = await userId(stranger);
        expect(await fetchServices(strangerId, { rangeSeconds: DAY })).toEqual([]);
    });

    test('the API serves the rollup-backed list for ?range=24h', async () => {
        const res = await request(app)
            .get('/api/apm/services')
            .query({ range: '24h' })
            .set(authHeader(owner.token));

        expect(res.status).toBe(200);
        expect(res.body.services[0].request_count).toBe(5);
    });

    test('short ranges still read raw traces', async () => {
        await seed([200, 200], { ago: '5 minutes', service: 'fresh' });

        const services = await fetchServices(ownerId, { rangeSeconds: 3600 });

        expect(services.map((s) => s.service_name)).toContain('fresh');
    });
});

describe('rollup backfill', () => {
    test('fills in status codes for buckets written before they existed', async () => {
        await seed([200, 404, 500]);
        await rollupRecent();

        // Simulate a row from before the status-code migration.
        await pool.query(`UPDATE apm_rollups SET status_code_counts = '{}'::jsonb`);
        expect(await countRollupsMissingStatusCodes()).toBe(1);

        const result = await backfillApmRollups();

        expect(result.chunks).toBeGreaterThan(0);
        expect(await countRollupsMissingStatusCodes()).toBe(0);
        expect((await rollupRows()).rows[0].status_code_counts).toEqual({
            '200': 1,
            '404': 1,
            '500': 1
        });
    });

    test('never shrinks a bucket whose raw traces are already gone', async () => {
        await pool.query(
            `INSERT INTO apm_rollups
                (host_id, bucket_start, method, route, service_name,
                 request_count, duration_count, duration_sum_ms, status_code_counts)
             VALUES ($1,
                     date_bin(INTERVAL '5 minutes', NOW() - INTERVAL '7 days 10 minutes',
                              TIMESTAMPTZ '2000-01-01 00:00:00+00'),
                     'GET', '/old', 'orders', 50, 50, 1000, '{"200": 50}')`,
            [hostId]
        );

        await backfillApmRollups();

        const rows = (await rollupRows()).rows;

        expect(rows).toHaveLength(1);
        expect(rows[0].request_count).toBe(50);
        expect(rows[0].status_code_counts).toEqual({ '200': 50 });
    });

    test('does nothing harmful on an empty database', async () => {
        await expect(backfillApmRollups()).resolves.toMatchObject({ chunks: expect.any(Number) });
    });
});