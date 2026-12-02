const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const { rollupApm5Minute } = require('../src/services/apmRollup.service');
const { recomputeApmBaselines } = require('../src/services/apmAlerting.service');

let hostId;

beforeAll(async () => {
    await resetDb();

    const user = await createUser();

    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: 'apm-baseline-test-host' });

    expect(response.status).toBe(201);
    hostId = response.body.id;
});

afterAll(async () => {
    await pool.end();
});

describe('robust APM route metric baselines', () => {
    test('persists p95, error-rate and throughput baselines from hourly rollups', async () => {
        const hourStart = new Date(
            Math.floor(Date.now() / 3600000) * 3600000
        );

        const from = new Date(hourStart.getTime() - 14 * 3600000);

        await pool.query(
            `INSERT INTO traces
                (host_id, method, route, service_name,
                 status_code, duration_ms, timestamp)
             SELECT
                $1,
                'GET',
                '/api/checkout',
                'checkout',
                CASE WHEN request_no <= 3 THEN 500 ELSE 200 END,
                100 + ((hour_no % 5) * 10),
                date_trunc('hour', NOW())
                    - (hour_no * INTERVAL '1 hour')
                    + INTERVAL '5 minutes'
                    + (request_no * INTERVAL '1 second')
             FROM generate_series(2, 13) AS hours(hour_no)
             CROSS JOIN generate_series(1, 30) AS requests(request_no)`,
            [hostId]
        );

        await rollupApm5Minute(pool, {
            from,
            to: hourStart
        });

        const recomputed = await recomputeApmBaselines();
        expect(recomputed).toBe(1);

        const result = await pool.query(
            `SELECT metric_name, season_type, sample_count,
                    median_value, mad, robust_stddev
             FROM apm_route_metric_baselines
             WHERE host_id = $1
               AND service_name = 'checkout'
               AND route = '/api/checkout'
               AND season_type = 'overall'
             ORDER BY metric_name`,
            [hostId]
        );

        expect(result.rows).toHaveLength(3);

        const baselines = Object.fromEntries(
            result.rows.map(row => [row.metric_name, row])
        );

        for (const metric of [
            'apm_p95_ms',
            'apm_error_rate',
            'apm_throughput_drop'
        ]) {
            expect(baselines[metric]).toBeDefined();
            expect(Number(baselines[metric].sample_count)).toBe(12);
            expect(Number(baselines[metric].median_value)).toBeGreaterThan(0);
            expect(Number(baselines[metric].mad)).toBeGreaterThanOrEqual(0);
            expect(Number(baselines[metric].robust_stddev)).toBeGreaterThanOrEqual(0.01);
        }

        expect(Number(baselines.apm_error_rate.median_value)).toBeCloseTo(10, 5);
        expect(Number(baselines.apm_throughput_drop.median_value)).toBeCloseTo(2.5, 5);
    });
});
