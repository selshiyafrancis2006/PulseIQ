// Routes that stop receiving requests, and baseline slot selection.
const {
    app,
    pool,
    request,
    resetDb,
    createUser,
    authHeader
} = require('./helpers');

const { detectApmAnomalies } = require('../src/services/apmAlerting.service');

const MINUTE = 60 * 1000;
const ROUTE = '/api/orders';

let hostId;

beforeEach(async () => {
    await resetDb();

    const user = await createUser();
    const response = await request(app)
        .post('/api/hosts/register')
        .set(authHeader(user.token))
        .send({ name: `apm-silent-${Math.random().toString(36).slice(2, 8)}` });

    expect(response.status).toBe(201);
    hostId = response.body.id;
});

afterAll(async () => {
    await pool.end();
});

async function addBaseline(metric, median, spread, samples = 168, season = 'overall', key = 0) {
    await pool.query(
        `INSERT INTO apm_route_metric_baselines
            (host_id, service_name, route, metric_name, season_type,
             season_key, median_value, mad, robust_stddev, sample_count)
         VALUES ($1, 'shop', $2, $3, $4, $5, $6, 0, $7, $8)`,
        [hostId, ROUTE, metric, season, key, median, spread, samples]
    );
}

// `perWindow` requests in each of the given 5-minute windows before `now`
// (window 0 is the current one).
async function addTraffic(now, windows, perWindow, duration = 100) {
    for (const index of windows) {
        const at = new Date(now.getTime() - (index * 5 + 2) * MINUTE);

        await pool.query(
            `INSERT INTO traces
                (host_id, method, route, service_name,
                 status_code, duration_ms, timestamp)
             SELECT $1, 'GET', $2, 'shop', 200, $3::int, $4::timestamptz
             FROM generate_series(1, $5::int)`,
            [hostId, ROUTE, duration, at, perWindow]
        );
    }
}

async function incidents() {
    const result = await pool.query(
        `SELECT metric_name, value, baseline_mean, severity, ended_at
         FROM anomalies
         WHERE host_id = $1
         ORDER BY id`,
        [hostId]
    );

    return result.rows;
}

const later = (now, minutes) => new Date(now.getTime() + minutes * MINUTE);
const RECENT = [1, 2, 3, 4, 5, 6];

describe('APM routes with no requests', () => {
    test('opens one outage incident and closes it when traffic returns', async () => {
        const now = new Date();
        await addBaseline('apm_throughput_drop', 40, 5);
        await addTraffic(now, RECENT, 40);

        expect(await detectApmAnomalies(now)).toBe(1);
        expect(await detectApmAnomalies(later(now, 1))).toBe(0);

        let rows = await incidents();
        expect(rows).toHaveLength(1);
        expect(rows[0].metric_name).toBe('apm_throughput_drop');
        expect(rows[0].severity).toBe('critical');
        expect(Number(rows[0].value)).toBe(0);
        expect(Number(rows[0].baseline_mean)).toBe(40);
        expect(rows[0].ended_at).toBeNull();

        const back = later(now, 10);
        await addTraffic(back, [0], 40);
        await detectApmAnomalies(back);

        rows = await incidents();
        expect(rows[0].ended_at).not.toBeNull();
    });

    test('ignores a route that was quiet before it stopped', async () => {
        const now = new Date();
        await addBaseline('apm_throughput_drop', 40, 5);
        await addTraffic(now, RECENT, 3);

        expect(await detectApmAnomalies(now)).toBe(0);
    });

    test('ignores a single burst', async () => {
        const now = new Date();
        await addBaseline('apm_throughput_drop', 40, 5);
        await addTraffic(now, [3], 500);

        expect(await detectApmAnomalies(now)).toBe(0);
    });

    test('ignores a route without an established baseline', async () => {
        const now = new Date();
        await addTraffic(now, RECENT, 40);

        expect(await detectApmAnomalies(now)).toBe(0);
    });

    test('closes latency after an hour of silence and throughput after a day', async () => {
        const now = new Date();
        await addBaseline('apm_p95_ms', 100, 10);
        await addBaseline('apm_throughput_drop', 40, 5);
        await addTraffic(now, [0], 40, 2000);
        await addTraffic(now, RECENT, 40);

        expect(await detectApmAnomalies(now)).toBe(1);
        // The route stops: the outage opens, the latency incident stays.
        expect(await detectApmAnomalies(later(now, 10))).toBe(1);

        await detectApmAnomalies(later(now, 70));
        let rows = await incidents();
        expect(rows[0].metric_name).toBe('apm_p95_ms');
        expect(rows[0].ended_at).not.toBeNull();
        expect(rows[1].ended_at).toBeNull();

        expect(await detectApmAnomalies(later(now, 25 * 60))).toBe(0);
        rows = await incidents();
        expect(rows).toHaveLength(2);
        expect(rows[1].ended_at).not.toBeNull();
    });

    test('uses the overall baseline when the hour slot is too small', async () => {
        const now = new Date();
        await addBaseline('apm_p95_ms', 100, 10);
        await addBaseline('apm_p95_ms', 100, 10, 7, 'hour_of_day', now.getUTCHours());
        await addTraffic(now, [0], 30, 2000);

        expect(await detectApmAnomalies(now)).toBe(1);
    });
});
