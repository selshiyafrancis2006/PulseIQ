const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const { rollupApm5Minute } = require('../src/services/apmRollup.service');

let token;
let hostId;

beforeAll(async () => {
    await resetDb();

    const user = await createUser();
    token = user.token;

    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(token))
        .send({ name: 'apm-rollup-test-host' });

    expect(response.status).toBe(201);
    hostId = response.body.id;
});

beforeEach(async () => {
    await pool.query('DELETE FROM apm_rollups');
    await pool.query('DELETE FROM traces');
});

afterAll(async () => {
    await pool.end();
});

describe('APM five-minute rollup', () => {
    test('groups by service, handles missing durations, and safely reprocesses late traces', async () => {
        const bucketStart = new Date(
            Math.floor(Date.now() / 300000) * 300000 - 300000
        );
        const range = {
            from: bucketStart,
            to: new Date(bucketStart.getTime() + 300000)
        };

        await pool.query(
            `INSERT INTO traces
                (host_id, method, route, service_name, status_code, duration_ms, timestamp)
             VALUES
                ($1, 'GET', '/orders', NULL, 200, 100, $2::timestamptz + INTERVAL '10 seconds'),
                ($1, 'GET', '/orders', NULL, 500, NULL, $2::timestamptz + INTERVAL '20 seconds'),
                ($1, 'GET', '/orders', 'checkout', 200, 500, $2::timestamptz + INTERVAL '30 seconds'),
                ($1, 'GET', '/orders', 'billing', 404, 1000, $2::timestamptz + INTERVAL '40 seconds')`,
            [hostId, bucketStart]
        );

        await rollupApm5Minute(pool, range);

        let result = await pool.query(
            `SELECT service_name AS service, request_count, duration_count,
                    duration_sum_ms, max_duration_ms,
                    error_count, client_error_count, latency_histogram
             FROM apm_rollups
             WHERE host_id = $1 AND bucket_start = $2
             ORDER BY service_name NULLS FIRST`,
            [hostId, bucketStart]
        );

        expect(result.rows).toHaveLength(3);

        const [unassigned, billing, checkout] = result.rows;

        expect(unassigned).toMatchObject({
            service: 'apm-rollup-test-host',
            request_count: '2',
            duration_count: '1',
            duration_sum_ms: '100',
            max_duration_ms: 100,
            error_count: '1',
            client_error_count: '0',
            latency_histogram: { '100': 1 }
        });

        expect(billing).toMatchObject({
            service: 'billing',
            request_count: '1',
            duration_count: '1',
            client_error_count: '1',
            latency_histogram: { '1000': 1 }
        });

        expect(checkout).toMatchObject({
            service: 'checkout',
            request_count: '1',
            duration_count: '1',
            latency_histogram: { '500': 1 }
        });

        // Reprocessing the same range must not double the aggregates.
        await rollupApm5Minute(pool, range);

        result = await pool.query(
            `SELECT request_count FROM apm_rollups
             WHERE host_id = $1 AND service_name = 'apm-rollup-test-host'`,
            [hostId]
        );

        expect(result.rows[0].request_count).toBe('2');

        // A late trace in the same bucket must update the existing row.
        await pool.query(
            `INSERT INTO traces
                (host_id, method, route, service_name, status_code, duration_ms, timestamp)
             VALUES ($1, 'GET', '/orders', NULL, 200, 5,
                     $2::timestamptz + INTERVAL '50 seconds')`,
            [hostId, bucketStart]
        );

        await rollupApm5Minute(pool, range);

        result = await pool.query(
            `SELECT request_count, duration_count, latency_histogram
             FROM apm_rollups
             WHERE host_id = $1 AND service_name = 'apm-rollup-test-host'`,
            [hostId]
        );

        expect(result.rows[0]).toMatchObject({
            request_count: '3',
            duration_count: '2',
            latency_histogram: { '5': 1, '100': 1 }
        });
    });

    test('separates latency histogram buckets at the 2000ms Apdex threshold', async () => {
        const bucketStart = new Date(
            Math.floor(Date.now() / 300000) * 300000 - 300000
        );
        const range = {
            from: bucketStart,
            to: new Date(bucketStart.getTime() + 300000)
        };

        await pool.query(
            `INSERT INTO traces
                (host_id, method, route, status_code, duration_ms, timestamp)
             SELECT $1, 'GET', '/apdex', 200, duration_ms,
                    $2::timestamptz + (ordinality * INTERVAL '10 seconds')
             FROM unnest(ARRAY[500, 501, 1000, 1001, 2000, 2001]::integer[])
                  WITH ORDINALITY AS samples(duration_ms, ordinality)`,
            [hostId, bucketStart]
        );

        await rollupApm5Minute(pool, range);

        const result = await pool.query(
            `SELECT latency_histogram
             FROM apm_rollups
             WHERE host_id = $1 AND route = '/apdex'`,
            [hostId]
        );

        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].latency_histogram).toEqual({
            '500': 1,
            '1000': 2,
            '2000': 2,
            '2500': 1
        });
    });
});
